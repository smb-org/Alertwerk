import { openView, openScene } from "./navigation";
import { pickFormat } from "./scene-controls";
import { Buffer } from "node:buffer";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { recordWebm } from "./recorded-video";
import { channelPickerPath, settingsPath, type E2ESession } from "./session";

let e2eSession: E2ESession;

interface SettingsState {
  config: { config: Record<string, unknown>; block_terms: string[]; revision: number };
  voice: string;
  lists: Array<{ id: number }>;
  rules: Array<{ id: number; record_id: string; revision: number }>;
  media: Array<{ id: number }>;
}

const settingsStateByPage = new WeakMap<Page, SettingsState>();

/** Hält alle Webschriften zurück, bis `release()` gerufen wird, damit die Ersatzschrift sicher zuerst gemessen wird. */
async function holdFonts(page: Page): Promise<() => void> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/fonts/*.woff2", async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", { headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const data = JSON.parse(body) as E2ESession;
  e2eSession = data;
  await page.goto(settingsPath(data));
  await expect(page.locator("[data-current-section]")).toHaveText("Regeln");
  const state = await page.evaluate(async () => {
    const responses = await Promise.all([
      fetch("/api/c/4567/config"), fetch("/api/c/4567/voices"), fetch("/api/c/4567/lists"),
      fetch("/api/c/4567/rules"), fetch("/api/c/4567/media")
    ]);
    for (const response of responses) if (!response.ok) throw new Error(`Could not capture settings state: ${response.status}`);
    const [config, voice, lists, rules, media] = await Promise.all(responses.map((response) => response.json())) as [
      SettingsState["config"], { voice: string }, { lists: SettingsState["lists"] },
      { rules: SettingsState["rules"] }, { media: SettingsState["media"] }
    ];
    return { config, voice: voice.voice, lists: lists.lists, rules: rules.rules, media: media.media };
  });
  settingsStateByPage.set(page, state);
});

test.afterEach(async ({ page }) => {
  const baseline = settingsStateByPage.get(page);
  if (!baseline || page.isClosed() || !new URL(page.url()).pathname.startsWith("/settings/")) return;
  settingsStateByPage.delete(page);
  await page.evaluate(async (baseline) => {
    const checked = async (response: Response): Promise<void> => {
      if (!response.ok) throw new Error(`Could not restore settings state: ${response.status} ${await response.text()}`);
    };
    const responses = await Promise.all([
      fetch("/api/c/4567/config"), fetch("/api/c/4567/voices"), fetch("/api/c/4567/lists"),
      fetch("/api/c/4567/rules"), fetch("/api/c/4567/media")
    ]);
    for (const response of responses) await checked(response);
    const [config, voice, lists, rules, media] = await Promise.all(responses.map((response) => response.json())) as [
      SettingsState["config"], { voice: string }, { lists: Array<{ id: number; record_id: string; revision: number }> },
      { rules: SettingsState["rules"] }, { media: Array<{ id: number }> }
    ];
    const baselineRuleIds = new Set(baseline.rules.map((rule) => rule.id));
    for (const rule of rules.rules) {
      if (baselineRuleIds.has(rule.id)) continue;
      const response = await fetch(`/api/c/4567/rules/${String(rule.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id })
      });
      await checked(response);
    }
    const baselineListIds = new Set(baseline.lists.map((list) => list.id));
    for (const list of lists.lists) {
      if (baselineListIds.has(list.id)) continue;
      const response = await fetch(`/api/c/4567/lists/${String(list.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: list.revision, expected_record_id: list.record_id })
      });
      await checked(response);
    }
    const baselineMediaIds = new Set(baseline.media.map((item) => item.id));
    for (const item of media.media) {
      if (baselineMediaIds.has(item.id)) continue;
      const response = await fetch(`/api/c/4567/media/${String(item.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({})
      });
      await checked(response);
      // Im Papierkorb zählte es weiter zur Grenze von 100 Medien, und der Lauf dauert keine 30 Tage.
      const trashResponse = await fetch("/api/c/4567/media/trash");
      await checked(trashResponse);
      const trash = await trashResponse.json() as
        { media: Array<{ id: number; trashed_at: number }> };
      await checked(await fetch(`/api/c/4567/media/${String(item.id)}/purge`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ trashed_at: trash.media.find((entry) => entry.id === item.id)?.trashed_at })
      }));
    }

    const baselineBackground = baseline.config.config.scene_bg ?? { kind: "checker" };
    const currentBackground = config.config.scene_bg ?? { kind: "checker" };
    if (JSON.stringify(config.config.alert_box) !== JSON.stringify(baseline.config.config.alert_box) ||
        JSON.stringify(currentBackground) !== JSON.stringify(baselineBackground) ||
        JSON.stringify(config.block_terms) !== JSON.stringify(baseline.config.block_terms)) {
      const response = await fetch("/api/c/4567/config", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: config.revision, alert_box: baseline.config.config.alert_box,
          scene_bg: baselineBackground, block_terms: baseline.config.block_terms })
      });
      await checked(response);
    }
    if (voice.voice !== baseline.voice) {
      const response = await fetch("/api/c/4567/voices", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ voice: baseline.voice })
      });
      await checked(response);
    }
  }, baseline);
});

test("settings navigation, media, lists, alert-box sizing, and fixed save controls", async ({ page }) => {
  await expect(page.getByRole("navigation", { name: "Einstellungsbereiche" }).locator("[data-place]"))
    .toHaveText(["Live", "Regeln", "Szenen", "Alerts", "Widgets", "Material", "Kanal", "Änderungen"]);
  const savebar = page.locator(".savebar");
  const saveBefore = await savebar.boundingBox();

  await openView(page, "media");
  await expect(page.locator("[data-panel=media]")).toBeVisible();
  const saveAfter = await savebar.boundingBox();
  expect(saveAfter?.x).toBe(saveBefore?.x);
  expect(saveAfter?.y).toBe(saveBefore?.y);

  await page.locator("[data-media-upload]").setInputFiles({
    name: "fixture.png", mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });
  await pickMedium(page, "fixture.png");
  await page.getByRole("button", { name: "Umbenennen: fixture.png" }).click();
  const uploadedMedia = page.getByRole("textbox", { name: "Name von fixture.png" }).first();
  await expect(uploadedMedia).toHaveValue("fixture.png");
  await expect(page.locator(".media-card:visible")).toContainText("Bild");
  await expect(page.locator("[data-media-status]")).toHaveText("Medium hochgeladen.");
  await expect(page.locator("[data-upload-progress]")).toBeHidden();

  await openView(page, "lists");
  const listName = `E2E Crew ${Math.random().toString(36).slice(2, 8)}`;
  await page.locator("[data-list-name]").fill(listName);
  await page.locator("[data-list-create]").click();
  await expect(page.locator("[data-list-items]")).toContainText(listName);
  await expect(page.locator("[data-member-items]")).toContainText("Keine passenden Mitglieder");
  await expect(savebar).toBeVisible();
  const saveAfterList = await savebar.boundingBox();
  expect(saveAfterList?.y).toBe(saveBefore?.y);

  await openView(page, "alerts");
  await expect(page.locator("[data-alert-list] .alert-tile").first()).toBeVisible();
  await openScene(page);
  const pageScrollBeforePreset = await page.evaluate(() => window.scrollY);
  await expect(page.locator('[data-add-layer="image"]')).toBeEnabled();
  const initialWidth = Number(await page.locator("[data-box-width]").inputValue());
  const initialHeight = Number(await page.locator("[data-box-height]").inputValue());
  const initialPreset = await page.locator("[data-box-preset]").inputValue();
  const initialObsSize = await page.locator("[data-obs-size]").textContent();
  const customWidth = initialWidth === 4096 ? initialWidth - 1 : initialWidth + 1;
  const customHeight = initialHeight === 4096 ? initialHeight - 1 : initialHeight + 1;
  await pickFormat(page, "9:16");
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScrollBeforePreset);
  await expect(page.locator("[data-obs-size]")).toHaveText("1080 × 1920");
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-discard]").click();
  await expect(page.locator("[data-box-preset]")).toHaveValue(initialPreset);
  await expect(page.locator("[data-obs-size]")).toHaveText(initialObsSize!);
  await expect(page.locator("[data-page-save]")).toBeDisabled();

  await pickFormat(page, "custom");
  await expect(page.locator("[data-custom-size]")).toBeVisible();
  await page.locator("[data-box-width]").fill("");
  await page.locator("[data-box-width]").press("Tab");
  await expect(page.locator("[data-box-width]")).toHaveValue(String(initialWidth));
  await expect(page.locator("[data-toast]")).toContainText("zwischen 200 und 4096");
  await page.locator("[data-box-width]").fill(String(customWidth));
  await page.locator("[data-box-height]").fill(String(customHeight));
  await page.locator("[data-box-height]").press("Tab");
  await expect(page.locator("[data-obs-size]")).toHaveText(`${customWidth} × ${customHeight}`);
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");

  await openView(page, "topfi");
  const delegation = page.getByRole("checkbox", { name: "Delegation aktiv" });
  await expect(delegation).toBeDisabled();
  await expect(page.locator("[data-panel=topfi]")).toContainText("Zugangsdaten werden für die Delegation benötigt.");
  const unavailableTopfi = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/topfi", { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, embed: { x: 100, foot: 200, size: 300, subtitles: true } }) });
    return { status: response.status, body: await response.json() as { error: string } };
  });
  expect(unavailableTopfi).toEqual({ status: 409, body: { error: "topfi_not_configured" } });
});

test("keeps the event details heading clear of header, tabs and save bar after the jump from Topfi", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 450 });
  const seq = await page.evaluate(async () => {
    const sent = await fetch("/api/c/4567/test", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow" }) });
    if (!sent.ok) throw new Error(`test event: ${sent.status}`);
    const listed = await fetch("/api/c/4567/events?limit=1");
    const { events } = await listed.json() as { events: Array<{ seq: number }> };
    return events[0]!.seq;
  });
  await page.route("**/api/c/4567/topfi/status", async (route) => {
    await route.fulfill({ status: 200, json: { configured: true, enabled: false, checking: false, ready: false, reason: null, busy: false,
      budget: { available: false }, last: null, warning: null,
      last_delegation: { seq, at: Date.now(), type: "channel.follow", outcome: "delegated" } } });
  });
  await openView(page, "topfi");
  const link = page.getByRole("link", { name: "Bei den Ereignissen ansehen" });
  await expect(link).toBeVisible();
  // Die Seite ist kurz, der Link steht schon oben im Bild: Ein kleiner Scrollweg genügt als Ausgangslage.
  await page.evaluate(() => { window.scrollTo(0, 60); });
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await link.click();
  const heading = page.locator("[data-event-log-detail-heading]");
  await expect(heading).toBeFocused();
  const box = await heading.boundingBox();
  const header = await page.locator(".global-header").boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
});

test("settings sections and composition editor do not cause horizontal page overflow", async ({ page }) => {
  const viewports = [
    { width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1280, height: 800 },
    { width: 1024, height: 768 }, { width: 800, height: 900 }, { width: 320, height: 568 }
  ];
  const sections = ["rules", "alerts", "scene", "lists", "counters", "media", "voice", "topfi", "connection", "team", "event-log"] as const;
  // Die Zähleransicht mit langem Namen prüfen, nicht leer.
  const counterLabel = await page.evaluate(async () => {
    const label = `Satz layout ${crypto.randomUUID()}`;
    const response = await fetch("/api/c/4567/counters", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label })
    });
    if (!response.ok) throw new Error(`Could not create layout counter: ${response.status}`);
    return label;
  });
  await page.reload();
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const section of sections) {
      await openView(page, section);
      await expect(page.locator(`[data-panel="${section}"]`)).toBeVisible();
      if (section === "counters") await expect(page.locator(`[data-panel="${section}"]`)).toContainText(counterLabel);
      const pageWidth = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
      expect(pageWidth.scroll, `${section} at ${viewport.width}px`).toBeLessThanOrEqual(pageWidth.viewport);
      if (section === "media") {
        const usage = await page.locator("[data-media-usage]").evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
        expect(usage.scroll, `Belegung at ${viewport.width}px`).toBeLessThanOrEqual(usage.client);
      }
    }
  }
});

test("channel picker fits 360 px without horizontal overflow or post-load jumps", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const releaseFonts = await holdFonts(page);
  await page.goto(channelPickerPath(), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "Deine Kanäle" })).toBeVisible();
  const settingsLink = page.getByRole("link", { name: "Einstellungen öffnen" });
  await expect(settingsLink).toBeVisible();
  await expect(settingsLink).toHaveAttribute("href", e2eSession.settings);
  const geometry = async () => page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    cardHeight: document.querySelector(".ch-row")?.getBoundingClientRect().height,
    cardCount: document.querySelectorAll(".ch-row").length
  }));
  const beforeFonts = await geometry();
  releaseFonts();
  await page.evaluate(async () => { await document.fonts.ready; });
  const after = await geometry();

  expect(beforeFonts.width).toBeLessThanOrEqual(beforeFonts.viewport);
  expect(after.width).toBeLessThanOrEqual(after.viewport);
  expect(beforeFonts.cardCount).toBeGreaterThan(0);
  expect(after.cardCount).toBe(beforeFonts.cardCount);
  expect(after.cardHeight).toBe(beforeFonts.cardHeight);
});

test("channel picker keeps the cards in place at 407 px when the fonts arrive", async ({ page }) => {
  // Bei dieser Breite liegt die Einleitung knapp an der Umbruchkante: mit Ersatzschrift und mit Webschrift kann sie verschieden umbrechen.
  for (const width of [380, 395, 407, 416, 430, 440]) {
    await page.setViewportSize({ width, height: 800 });
    const releaseFonts = await holdFonts(page);
    await page.goto(channelPickerPath(), { waitUntil: "commit" });
    await expect(page.locator(".ch-row").first()).toBeVisible();
    const geometry = () => page.evaluate(() => {
      const box = document.querySelector(".ch-row")!.getBoundingClientRect();
      return { top: box.top, height: box.height, width: document.documentElement.scrollWidth, viewport: window.innerWidth };
    });
    const before = await geometry();
    releaseFonts();
    await page.evaluate(async () => { await document.fonts.ready; });
    const after = await geometry();
    expect(after, `Breite ${width} px`).toEqual(before);
    expect(after.width).toBeLessThanOrEqual(after.viewport);
    await page.unroute("**/fonts/*.woff2");
  }
});

test("failed logout toasts do not block retry clicks on settings or the channel picker", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let logoutPosts = 0;
  await page.route("**/auth/logout", async (route) => {
    logoutPosts += 1;
    await route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"temporary_failure"}' });
  });

  for (const [path, toastSelector] of [[
    settingsPath(e2eSession), "[data-toast]"
  ], [channelPickerPath(), "[data-channel-toast]"]] as const) {
    await page.goto(path);
    // In den Einstellungen liegt „Abmelden“ im Kanalmenü, in der Kanalliste steht der Knopf frei.
    if (path !== channelPickerPath()) await page.locator("[data-channel-identity]").click();
    const button = page.getByRole("button", { name: "Abmelden" });
    const startingPosts = logoutPosts;
    await button.click();
    await expect(page.locator(toastSelector)).toContainText("Abmelden fehlgeschlagen");
    await button.click();
    await expect.poll(() => logoutPosts).toBe(startingPosts + 2);
  }
});

test("test sessions expose only SPA settings and removed legacy UI paths are not served", async ({ page }) => {
  const response = await page.context().request.post("/__test/session", {
    headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` }
  });
  expect(response.ok()).toBeTruthy();
  const session = await response.json() as { settings: string };
  expect(Object.keys(session).sort()).toEqual(["settings"]);
  const channelId = session.settings.split("/").at(-1);
  expect(channelId).toBeTruthy();

  const oldSettings = await page.context().request.get(`/legacy/settings/${channelId}`);
  const oldChannels = await page.context().request.get("/legacy/channels");
  expect(oldSettings.status()).toBe(404);
  expect(oldChannels.status()).toBe(404);
});

test("SPA shell serves a strict CSP and keeps growing lists below their controls", async ({ page }) => {
  const response = await page.reload();
  const policy = response?.headers()["content-security-policy"] ?? "";
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("script-src 'self'");
  expect(policy).toContain("style-src 'self'");
  expect(policy).not.toContain("unsafe-inline");
  expect(policy).not.toContain("nonce-");

  await openView(page, "lists");
  await page.getByRole("button", { name: "Sperrliste", exact: true }).click();
  const controlsInOrder = await page.evaluate(() => [
    [".member-add-row", "[data-member-search]"], ["[data-member-search]", "[data-member-items]"],
    ["[data-block-term-input]", "[data-block-term-chips]"]
  ].map(([first, second]) => Boolean(document.querySelector(first!)!
    .compareDocumentPosition(document.querySelector(second!)!) & Node.DOCUMENT_POSITION_FOLLOWING)));
  expect(controlsInOrder).toEqual([true, true, true]);
});

test("logout stays on the current SPA page until the request succeeds", async ({ page }) => {
  let releaseRequest!: () => void;
  let markRequestStarted!: () => void;
  const pendingRequest = new Promise<void>((resolve) => { releaseRequest = resolve; });
  const requestStarted = new Promise<void>((resolve) => { markRequestStarted = resolve; });
  const settingsUrl = page.url();
  await page.route("**/auth/logout", async (route) => {
    markRequestStarted();
    await pendingRequest;
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
  });

  try {
    await page.locator("[data-channel-identity]").click();
    await page.getByRole("button", { name: "Abmelden" }).click();
    await requestStarted;
    expect(page.url()).toBe(settingsUrl);
    releaseRequest();
    await page.waitForURL(/\/channels$/u);
  } finally {
    releaseRequest();
    await page.unroute("**/auth/logout");
  }
});

test("settings header links to Kanäle and fits 360 px without a layout jump", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const releaseFonts = await holdFonts(page);
  await page.reload({ waitUntil: "commit" });
  const header = page.locator(".global-header");
  const channels = page.locator("[data-channel-identity]");
  await expect(channels).toBeVisible();
  const geometry = () => page.evaluate(() => {
    const headerBox = document.querySelector(".global-header")!.getBoundingClientRect();
    const channelsBox = document.querySelector("[data-channel-identity]")!.getBoundingClientRect();
    return {
      pageWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      headerHeight: headerBox.height,
      headerTop: headerBox.top,
      channelsLeft: channelsBox.left,
      channelsRight: channelsBox.right
    };
  });
  const beforeFonts = await geometry();
  releaseFonts();
  await page.evaluate(async () => { await document.fonts.ready; });
  const afterFonts = await geometry();

  expect(beforeFonts.pageWidth).toBeLessThanOrEqual(beforeFonts.viewport);
  expect(afterFonts.pageWidth).toBeLessThanOrEqual(afterFonts.viewport);
  expect(afterFonts.headerHeight).toBe(beforeFonts.headerHeight);
  expect(afterFonts.headerTop).toBe(beforeFonts.headerTop);
  expect(afterFonts.channelsLeft).toBe(beforeFonts.channelsLeft);
  expect(afterFonts.channelsRight).toBeLessThanOrEqual(afterFonts.viewport);
  expect(await header.isVisible()).toBe(true);
  await channels.click();
  await expect(page.getByRole("link", { name: "Alle Kanäle" })).toHaveAttribute("href", "/channels");
});

test("the saved default voice is used for newly created alerts", async ({ page }) => {
  await openView(page, "voice");
  await page.getByRole("button", { name: "Als Standard: Deutsch, Stimme C" }).click();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Änderungen gespeichert.");
  await openView(page, "alerts");
  await page.locator("[data-alert-create]").first().click();
  const menu = page.locator(".layer-add-menu details");
  await menu.locator("summary").click();
  await page.locator('[data-add-layer="text"]').click();
  await page.getByRole("tab", { name: "Alert", exact: true }).click();
  await page.locator('[data-properties] [data-property="tts.enabled"]').check();
  await expect(page.locator('[data-properties] [data-property="tts.voice"]')).toHaveValue("de-DE-Neural2-C");
});

test("event log filters a test event, opens its trace, and replays its stored scene", async ({ page }) => {
  const setup = await page.evaluate(async () => {
    const alertsResponse = await fetch("/api/c/4567/alerts");
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.test", name: `Event Log Replay ${Date.now()}`,
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }],
        expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id?: number; error?: string };
    const linksResponse = await fetch("/api/c/4567/links");
    const links = await linksResponse.json() as { links?: { overlay?: string } };
    return { ruleStatus: ruleResponse.status, ruleId: rule.id, overlay: links.links?.overlay };
  });
  expect(setup.ruleStatus).toBe(201);
  expect(setup.ruleId).toBeTruthy();
  expect(setup.overlay).toBeTruthy();
  const overlay = await page.context().newPage();
  await overlay.goto(setup.overlay!);
  await page.waitForTimeout(200);
  const sent = await page.evaluate(async (ruleId) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "alertwerk.test", force_rule_id: ruleId, run_fx: false })
    });
    return { status: response.status, body: await response.json() as { error?: string; message_id?: string } };
  }, setup.ruleId!);
  expect(sent.status, sent.body.error).toBe(202);
  await expect.poll(async () => page.evaluate(async (messageId) => {
    const list = await fetch("/api/c/4567/events?type=alertwerk.test&test=test&limit=100").then((response) => response.json()) as {
      events: Array<{ seq: number; message_id: string }>;
    };
    const event = list.events.find((entry) => entry.message_id === messageId);
    if (!event) return false;
    const detail = await fetch(`/api/c/4567/events/${String(event.seq)}`).then((response) => response.json()) as {
      playback?: { scene?: unknown };
    };
    return Boolean(detail.playback?.scene);
  }, sent.body.message_id), { timeout: 15_000 }).toBe(true);
  const source = await page.evaluate(async (messageId) => {
    const list = await fetch("/api/c/4567/events?type=alertwerk.test&test=test&limit=100").then((response) => response.json()) as {
      events: Array<{ seq: number; message_id: string; received_at: number }>;
    };
    const event = list.events.find((entry) => entry.message_id === messageId);
    return event ? { seq: event.seq, received_at: event.received_at } : null;
  }, sent.body.message_id);
  expect(source).not.toBeNull();
  await expect.poll(() => page.evaluate(async (seq) => {
    const list = await fetch("/api/c/4567/events?type=alertwerk.test&test=test&limit=100").then((response) => response.json()) as {
      events: Array<{ seq: number; status: string }>;
    };
    return list.events.find((entry) => entry.seq === seq)?.status;
  }, source!.seq), { timeout: 15_000 }).toBe("done");

  // Ein Vergleichsereignis mit anderem Typ und Status, das der Filter ausblenden muss.
  const otherSeq = await page.evaluate(async () => {
    const sent = await fetch("/api/c/4567/test", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.shoutout.create" }) });
    if (!sent.ok) throw new Error(`test event: ${sent.status}`);
    const listed = await fetch("/api/c/4567/events?type=channel.shoutout.create&limit=1");
    const { events } = await listed.json() as { events: Array<{ seq: number }> };
    return events[0]!.seq;
  });

  await openView(page, "event-log");
  const otherRow = page.locator(`[data-event-log-list] .event-log-row[data-event-seq="${String(otherSeq)}"]`);
  await expect(otherRow).toBeVisible();
  await page.locator("[data-log-type]").selectOption("alertwerk.test");
  await page.locator("[data-log-status]").selectOption("done");
  await page.locator("[data-log-origin]").selectOption("test");
  const eventMinute = new Date(source!.received_at);
  const localMinute = new Date(eventMinute.getTime() - eventMinute.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const filterBoxBefore = await page.locator("[data-event-log-filters]").boundingBox();
  const scrollBeforeFilter = await page.evaluate(() => window.scrollY);
  await page.locator("[data-log-period]").selectOption("custom");
  await page.locator("[data-log-from]").fill(localMinute);
  await page.locator("[data-log-to]").fill(localMinute);
  await page.locator("[data-log-to]").press("Tab");
  await expect(page.locator("[data-log-reset]")).toBeVisible();
  await expect(page.locator('[data-event-log-filters] button[type="submit"]')).toHaveCount(0);
  const filterBoxAfter = await page.locator("[data-event-log-filters]").boundingBox();
  expect(filterBoxAfter?.x).toBe(filterBoxBefore?.x);
  expect(filterBoxAfter?.y).toBe(filterBoxBefore?.y);
  expect(filterBoxAfter?.width).toBe(filterBoxBefore?.width);
  expect(filterBoxAfter?.height).toBe(filterBoxBefore?.height);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollBeforeFilter);
  const row = page.locator(`[data-event-log-list] .event-log-row[data-event-seq="${String(source!.seq)}"]`);
  await expect(row).toBeVisible();
  await expect(otherRow).toHaveCount(0);
  await row.click();
  await expect(page.locator("[data-event-log-detail]")).toContainText("So wurde entschieden");
  await expect(page.locator("[data-log-replay]")).toBeEnabled();
  await page.locator("[data-log-replay]").click();
  await expect(page.locator("[data-toast]")).toContainText("Wiedergabe wurde eingereiht.");
  await expect(page.locator("[data-event-log-detail]")).toContainText("Wiederholung von");
  await overlay.close();
});

async function openMedia(page: Page): Promise<void> {
  await openView(page, "media");
  await expect(page.locator("[data-panel=media]")).toBeVisible();
}

/** Name, Löschen und Zuschnitt stehen im Detail der gewählten Datei. */
async function pickMedium(page: Page, name: string): Promise<void> {
  await page.locator(".mt-pick").filter({ hasText: name }).first().click();
}

test("a media name is saved only with the button or Enter", async ({ page }) => {
  await openMedia(page);
  const usage = page.locator("[data-media-usage]");
  await expect(usage).toContainText(/\d+ von 100 eigenen Medien/u);
  const count = Number.parseInt((await usage.textContent())!, 10);
  // Das Aufräumen nach jedem Test löscht alle Medien, die es vorher nicht gab.
  await page.locator("[data-media-upload]").setInputFiles({
    name: "umbenennen.png", mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });
  await pickMedium(page, "umbenennen.png");
  const card = page.locator(".media-card").filter({ has: page.getByRole("button", { name: "Medium umbenennen.png löschen" }) });
  const patches: string[] = [];
  page.on("request", (request) => { if (request.method() === "PATCH") patches.push(request.postData() ?? ""); });
  const field = page.getByRole("textbox", { name: "Name von umbenennen.png" });
  const save = page.getByRole("button", { name: "Speichern: Name von" });
  const cancel = page.getByRole("button", { name: "Abbrechen: Name von" });
  await page.getByRole("button", { name: "Umbenennen: umbenennen.png" }).click();
  await expect(field).toHaveValue("umbenennen.png");
  await expect(usage).toContainText(`${String(count + 1)} von 100 eigenen Medien`);
  const id = await page.evaluate(async () => ((await (await fetch("/api/c/4567/media")).json()) as
    { media: Array<{ id: number; name: string }> }).media.find((item) => item.name === "umbenennen.png")!.id);
  const storedName = () => page.evaluate(async (id) => ((await (await fetch("/api/c/4567/media")).json()) as
    { media: Array<{ id: number; name: string }> }).media.find((item) => item.id === id)?.name, id);
  const height = (await card.boundingBox())!.height;

  await field.fill("verlassen.png");
  await expect(save).toBeVisible();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Ungespeicherte Änderungen");
  expect((await card.boundingBox())!.height, "Die Karte springt nicht").toBe(height);
  // Klick ins Freie: Die Bereichsüberschrift ist unsichtbar, sichtbar steht der Ortsname.
  await page.locator(".place-name").click();
  await expect(field).not.toBeFocused();
  await openView(page, "lists");
  await openMedia(page);
  await expect(field).toHaveValue("verlassen.png");
  expect(await storedName()).toBe("umbenennen.png");

  await field.press("Escape");
  await expect(field).toHaveCount(0);
  const open = page.getByRole("button", { name: "Umbenennen: umbenennen.png" });
  await expect(open).toBeFocused();
  await expect(save).toHaveCount(0);
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
  await open.click();
  await field.fill("abgebrochen.png");
  await cancel.click();
  await expect(open).toBeFocused();
  await open.click();
  await expect(field).toHaveValue("umbenennen.png");
  await field.press("Enter");
  expect(patches).toEqual([]);

  await open.click();
  await field.fill("mit-knopf.png");
  await save.click();
  await expect(page.locator("[data-toast]")).toContainText("Medienname gespeichert.");
  const reopen = page.getByRole("button", { name: "Umbenennen: mit-knopf.png" });
  await expect(reopen).toBeFocused();
  await expect(save).toHaveCount(0);
  expect(await storedName()).toBe("mit-knopf.png");

  await reopen.click();
  const renamed = page.getByRole("textbox", { name: "Name von mit-knopf.png" });
  await renamed.fill("mit-enter.png");
  await renamed.press("Enter");
  await expect(page.getByRole("button", { name: "Umbenennen: mit-enter.png" })).toBeVisible();
  expect(await storedName()).toBe("mit-enter.png");
  expect(patches).toHaveLength(2);
});

test("Mediathek: ein Video zuschneiden und zurücksetzen", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openMedia(page);
  // Das Aufräumen nach jedem Test löscht das hochgeladene Video wieder.
  const { body } = await recordWebm(page);
  await page.locator("[data-media-upload]").setInputFiles({ name: "zuschnitt.webm", mimeType: "video/webm", buffer: body });
  await expect(page.locator("[data-media-status]")).toHaveText("Medium hochgeladen.");
  await pickMedium(page, "zuschnitt.webm");
  const trigger = page.getByRole("button", { name: "zuschnitt.webm: Zuschnitt und Ton" });
  const card = page.locator(".media-card").filter({ has: trigger });
  const label = card.locator("[data-trim-label]");
  const stored = () => page.evaluate(async () => ((await (await fetch("/api/c/4567/media")).json()) as
    { media: Array<{ name: string; trim_start_ms: number | null; trim_end_ms: number | null }> }).media
    .filter((item) => item.name === "zuschnitt.webm").map(({ trim_start_ms, trim_end_ms }) => ({ trim_start_ms, trim_end_ms })));
  await expect(label).toHaveCount(0);

  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Zuschnitt und Ton" });
  const start = dialog.getByRole("spinbutton", { name: "Start bei" });
  const end = dialog.getByRole("spinbutton", { name: "Ende bei" });
  await expect(dialog).toBeVisible();
  await expect(start).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Aktuelle Stelle als Start übernehmen" })).toBeEnabled();
  expect(await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { inside: box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
      innerScroll: element.scrollHeight - element.clientHeight, page: document.documentElement.scrollWidth - innerWidth };
  }), "Dialog ganz sichtbar, ohne eigenen Scroll").toEqual({ inside: true, innerScroll: 0, page: 0 });

  await dialog.locator("video").evaluate(async (video: HTMLVideoElement) => {
    const seeked = new Promise((done) => { video.addEventListener("seeked", done, { once: true }); });
    video.currentTime = 0.3;
    await seeked;
  });
  await dialog.getByRole("button", { name: "Aktuelle Stelle als Start übernehmen" }).click();
  await expect(start).toHaveValue("0.3");
  // Das Video nennt seine Länge; ein offenes Ende läuft bis dorthin.
  await expect(dialog).toContainText("Video: 1,5 s");
  await expect(dialog).toContainText("Ausschnitt: 1,2 s");
  await end.fill("0.8");
  await expect(dialog.locator("[data-trim-error-line]")).toHaveText("Der Ausschnitt muss mindestens 1 Sekunde lang sein.");
  await expect(dialog.getByRole("button", { name: "Speichern" })).toBeDisabled();
  await end.fill("1.3");
  await expect(dialog).toContainText("Ausschnitt: 1,0 s");
  await expect(dialog.locator("[data-trim-error-line]")).toHaveText("");
  await end.press("Enter");
  await expect(page.locator("[data-toast]")).toContainText("Zuschnitt gespeichert.");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(label).toHaveText("0:00,3–0:01,3 · zugeschnitten");
  expect(await stored()).toEqual([{ trim_start_ms: 300, trim_end_ms: 1_300 }]);

  // Escape bricht ab, ohne etwas zu speichern.
  await trigger.click();
  await expect(start).toHaveValue("0.3");
  await end.fill("1.2");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await stored()).toEqual([{ trim_start_ms: 300, trim_end_ms: 1_300 }]);

  await trigger.click();
  await dialog.getByRole("button", { name: "Zuschnitt zurücksetzen" }).click();
  await expect(start).toHaveValue("");
  await expect(end).toHaveValue("");
  await expect(dialog).toContainText("Ausschnitt: ganzes Video");
  expect(await stored(), "Zurücksetzen wirkt erst mit „Speichern“").toEqual([{ trim_start_ms: 300, trim_end_ms: 1_300 }]);
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Zuschnitt entfernt.");
  await expect(dialog).toHaveCount(0);
  await expect(label).toHaveCount(0);
  expect(await stored()).toEqual([{ trim_start_ms: null, trim_end_ms: null }]);
});

test("Mediathek: der Papierkorb steht im Seitenfluss, holt zurück und leert", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await openMedia(page);
  const names = ["korb-eins.png", "korb-zwei.png"];
  // Ein gültiges Bild mit 1 × 1 px, sonst ließe sich nicht prüfen, ob die Vorschau es zeigt.
  const buffer = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.locator("[data-media-upload]").setInputFiles(names.map((name) => ({ name, mimeType: "image/png", buffer })));
  const card = page.getByRole("region", { name: "Papierkorb" });
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.accept(); });
  for (const name of names) {
    await pickMedium(page, name);
    await page.getByRole("button", { name: `Medium ${name} löschen` }).click();
    await expect(card.getByRole("heading", { name })).toBeVisible();
  }
  expect(dialogs[0]).toContain("In den Papierkorb legen? 30 Tage zurückholbar");
  const item = card.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "korb-eins.png" }) });
  await expect(item).toContainText("Gelöscht von: e2e_channel · Besitzer");
  await expect(item).toContainText("Noch 30 Tage");
  await item.scrollIntoViewIfNeeded();
  // Die Vorschau kommt über die eigene Route und lädt wirklich.
  // `complete` wäre auch nach einem Fehler wahr.
  await expect.poll(() => item.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

  const layout = () => page.evaluate(() => {
    const panel = document.querySelector("[data-panel=media]")!;
    const trash = panel.querySelector("[data-media-trash]")!;
    const library = panel.querySelector(".mt-split")!;
    const inner = [panel.closest(".workspace-main")!, panel, ...panel.querySelectorAll("*")].filter((element) =>
      /auto|scroll/u.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1);
    const sticky = [trash, ...trash.querySelectorAll("*")].filter((element) =>
      /sticky|fixed/u.test(getComputedStyle(element).position));
    return { inner: inner.length, sticky: sticky.length,
      flush: [trash.getBoundingClientRect().left - library.getBoundingClientRect().left,
        trash.getBoundingClientRect().width - library.getBoundingClientRect().width],
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  expect(await layout()).toEqual({ inner: 0, sticky: 0, flush: [0, 0], sideways: 0 });
  await page.setViewportSize({ width: 320, height: 568 });
  expect(await layout()).toEqual({ inner: 0, sticky: 0, flush: [0, 0], sideways: 0 });
  await page.setViewportSize({ width: 1519, height: 739 });

  await page.getByRole("button", { name: /^Papierkorb \(\d+\)$/u }).click();
  await expect(page.getByRole("heading", { name: "Papierkorb" })).toBeFocused();
  await card.getByRole("button", { name: "Zurückholen: korb-eins.png" }).click();
  await expect(card.getByRole("heading", { name: "korb-eins.png" })).toHaveCount(0);
  await expect(page.locator(":focus"), "Der Tastaturfokus bleibt im Papierkorb").toHaveText(/^(korb-zwei\.png|Papierkorb)$/u);
  await pickMedium(page, "korb-eins.png");
  await expect(page.getByRole("button", { name: "Medium korb-eins.png löschen" })).toBeVisible();

  await card.getByRole("button", { name: "Endgültig löschen: korb-zwei.png" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Der Platz wird gleich frei");
  await expect(card.getByRole("heading", { name: "korb-zwei.png" })).toHaveCount(0);
  // Der nächste Alarm löscht die Datei, die Belegung folgt ohne Neuladen.
  await expect(page.locator("[data-media-usage]")).not.toContainText("noch gelöscht", { timeout: 20_000 });
});

test.describe("media library length", () => {
  test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });
  // Läuft vor dem allgemeinen Aufräumen, das die echte Medienliste braucht.

  const limits = { deleting: 0, trashed: { count: 0, bytes: 0 }, max_count: 100, max_bytes: 500 * 1024 * 1024 };
  const item = (id: number, kind: "video" | "image" | "audio", url: string) => ({
    id, name: `medium-${String(id)}`, kind, mime: { video: "video/mp4", image: "image/png", audio: "audio/mpeg" }[kind],
    bytes: 1024, duration_ms: null, url, used_by: []
  });

  // Nur die Seite scrollt: 1519 × 739 ist ein 4K-Fernseher bei 250 % Skalierung.
  for (const [width, height] of [[1519, 739], [1440, 900], [360, 740]] as const) {
    test(`100 media scroll with the page and load late at ${String(width)} × ${String(height)}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const requested = new Set<string>();
      await page.route("**/__library/*", async (route) => {
        requested.add(new URL(route.request().url()).pathname);
        await route.fulfill({ status: 404 });
      });
      const media = Array.from({ length: 100 }, (_, index) => item(index + 1, "video", `/__library/${String(index + 1)}`));
      await page.route("**/api/c/4567/media", (route) =>
        route.fulfill({ json: { media, usage: { count: 100, bytes: 100 * 1024, ...limits } } }));
      await page.reload();
      await expect(page.locator(".media-tile")).toHaveCount(100);
      expect(requested.size, "Ein geschlossener Bereich lädt keine Videos").toBe(0);

      await openMedia(page);
      await expect.poll(() => requested.has("/__library/100")).toBe(true);
      expect(requested.size).toBeLessThan(60);
      expect(await page.evaluate(() => {
        const panel = document.querySelector("[data-panel=media]")!;
        const inner = [panel.closest(".workspace-main")!, panel, ...panel.querySelectorAll("*")].filter((element) =>
          /auto|scroll/u.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1);
        return { inner: inner.map((element) => element.className), page: document.documentElement.scrollHeight > 2 * innerHeight,
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      })).toEqual({ inner: [], page: true, sideways: 0 });

      await page.locator(".media-tile").last().scrollIntoViewIfNeeded();
      await expect.poll(() => requested.has("/__library/1")).toBe(true);
    });
  }

  test("the usage text wraps at 320 × 568 with larger text, also while the usage is unknown", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    for (const answer of [
      { status: 503, json: { error: "down" } },
      { status: 200, json: { media: [], usage: { count: 100, bytes: 499 * 1024 * 1024, ...limits, deleting: 2 } } },
      // Der längste Hinweis: voll, mit Papierkorb und laufenden Löschungen.
      { status: 200, json: { media: [], usage: { count: 100, bytes: 499 * 1024 * 1024, ...limits, deleting: 2,
        trashed: { count: 97, bytes: 488 * 1024 * 1024 } } } }
    ]) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.route("**/api/c/4567/media", (route) => route.fulfill(answer));
      await page.reload();
      await openMedia(page);
      await expect(page.locator("[data-media-usage]")).toContainText(/Medien/u);
      if (answer.json.usage?.deleting) await expect(page.locator("[data-media-usage]")).toContainText("2 davon werden noch gelöscht");
      // Andere Schrift oder größere Textdarstellung machen die Zeilen länger als die Spalte.
      await page.locator(".media-usage-text").evaluate((element) => { element.style.fontSize = "18px"; });
      // Die Belegung wächst sonst über ihre Spalte hinaus und schiebt die Seite oder die Karte breit.
      expect(await page.locator("[data-media-usage]").evaluate((element) =>
        element.getBoundingClientRect().width - element.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
      expect(await page.locator("[data-media-usage]").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    }
  });

  test("an almost empty library fits 1519 × 739 without a page scrollbar", async ({ page }) => {
    await page.setViewportSize({ width: 1519, height: 739 });
    const used = { used_by: [{ name: "Standard" }, { name: "Raid mit vielen Zuschauern" }, { name: "Follow" }] };
    const media = [{ ...item(1, "image", "/media/default%2Fstandard.png"), ...used }, item(2, "audio", "/media/default%2Fstandard.mp3")];
    await page.route("**/api/c/4567/media", (route) => route.fulfill({ json: { media, usage: { count: 0, bytes: 0, ...limits } } }));
    await page.reload();
    await openMedia(page);
    await expect(page.locator(".media-tile")).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(739);
  });
});
