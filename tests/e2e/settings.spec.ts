import { Buffer } from "node:buffer";
import { expect, test } from "@playwright/test";
import { channelPickerPath, settingsPath, type E2ESession } from "./session";

let e2eSession: E2ESession;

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
});

test("settings navigation, media, lists, alert-box sizing, and fixed save controls", async ({ page }) => {
  const sectionTabs = page.getByRole("tablist", { name: "Einstellungsbereiche" }).getByRole("tab");
  await expect(sectionTabs).toHaveCount(8);
  const savebar = page.locator(".savebar");
  const saveBefore = await savebar.boundingBox();

  const alertsTab = page.getByRole("tab", { name: "Alerts" });
  await alertsTab.click();
  await alertsTab.press("ArrowRight");
  const nextTab = sectionTabs.nth((await sectionTabs.evaluateAll((tabs) =>
    tabs.findIndex((tab) => tab.getAttribute("data-section") === "alerts"))) + 1);
  await expect(nextTab).toHaveAttribute("aria-selected", "true");
  await nextTab.press("ArrowLeft");
  await expect(alertsTab).toHaveAttribute("aria-selected", "true");

  await page.getByRole("tab", { name: "Medien" }).click();
  await expect(page.locator("[data-panel=media]")).toBeVisible();
  const saveAfter = await savebar.boundingBox();
  expect(saveAfter?.x).toBe(saveBefore?.x);
  expect(saveAfter?.y).toBe(saveBefore?.y);

  await page.locator("[data-media-upload]").setInputFiles({
    name: "fixture.png", mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });
  const uploadedMedia = page.getByRole("textbox", { name: "Name von fixture.png" }).first();
  await expect(uploadedMedia).toHaveValue("fixture.png");
  await expect(uploadedMedia.locator("xpath=..")).toContainText("Bild");
  await expect(page.locator("[data-media-status]")).toHaveText("Medium hochgeladen.");
  await expect(page.locator("[data-upload-progress]")).toBeHidden();

  await page.getByRole("tab", { name: "Listen" }).click();
  await page.locator("[data-list-name]").fill("E2E Crew");
  await page.locator("[data-list-create]").click();
  await expect(page.locator("[data-list-items]")).toContainText("E2E Crew");
  await expect(page.locator("[data-member-items]")).toContainText("Keine passenden Mitglieder");
  await expect(savebar).toBeVisible();
  const saveAfterList = await savebar.boundingBox();
  expect(saveAfterList?.y).toBe(saveBefore?.y);

  await page.getByRole("tab", { name: "Alerts" }).click();
  await expect(page.locator("[data-alert-list] .alert-tile").first()).toBeVisible();
  const pageScrollBeforePreset = await page.evaluate(() => window.scrollY);
  await expect(page.locator('[data-add-layer="image"]')).toBeEnabled();
  const initialWidth = Number(await page.locator("[data-box-width]").inputValue());
  const initialHeight = Number(await page.locator("[data-box-height]").inputValue());
  const initialPreset = await page.locator("[data-box-preset]").inputValue();
  const initialObsSize = await page.locator("[data-obs-size]").textContent();
  const customWidth = initialWidth === 4096 ? initialWidth - 1 : initialWidth + 1;
  const customHeight = initialHeight === 4096 ? initialHeight - 1 : initialHeight + 1;
  await page.locator("[data-box-preset]").selectOption("9:16");
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScrollBeforePreset);
  await expect(page.locator("[data-obs-size]")).toHaveText("1080 × 1920 px");
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-discard]").click();
  await expect(page.locator("[data-box-preset]")).toHaveValue(initialPreset);
  await expect(page.locator("[data-obs-size]")).toHaveText(initialObsSize!);
  await expect(page.locator("[data-page-save]")).toBeDisabled();

  await page.locator("[data-box-preset]").selectOption("custom");
  await expect(page.locator("[data-custom-size]")).toBeVisible();
  await page.locator("[data-box-width]").fill("");
  await page.locator("[data-box-width]").press("Tab");
  await expect(page.locator("[data-box-width]")).toHaveValue(String(initialWidth));
  await expect(page.locator("[data-toast]")).toContainText("zwischen 200 und 4096");
  await page.locator("[data-box-width]").fill(String(customWidth));
  await page.locator("[data-box-height]").fill(String(customHeight));
  await page.locator("[data-box-height]").press("Tab");
  await expect(page.locator("[data-obs-size]")).toHaveText(`${customWidth} × ${customHeight} px`);
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("gespeichert");

  await page.getByRole("tab", { name: "Topfi" }).click();
  const delegation = page.getByRole("checkbox", { name: "Delegation aktiv" });
  await expect(delegation).toBeDisabled();
  await expect(page.locator("[data-panel=topfi]")).toContainText("Verfügbar, sobald Topfi verbunden ist.");
  const unavailableTopfi = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/topfi", { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, embed: { x: 100, foot: 200, size: 300, subtitles: true } }) });
    return { status: response.status, body: await response.json() as { error: string } };
  });
  expect(unavailableTopfi).toEqual({ status: 409, body: { error: "topfi_integration_unavailable" } });
});

test("settings sections and composition editor do not cause horizontal page overflow", async ({ page }) => {
  const viewports = [
    { width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1280, height: 800 },
    { width: 1024, height: 768 }, { width: 800, height: 900 }
  ];
  const sections = await page.locator("[role=tab][data-section]").evaluateAll((tabs) =>
    tabs.map((tab) => tab.getAttribute("data-section")).filter((section): section is string => section !== null));
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const section of sections) {
      await page.locator(`[role=tab][data-section="${section}"]`).click();
      await expect(page.locator(`[data-panel="${section}"]`)).toBeVisible();
      const pageWidth = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, viewport: innerWidth }));
      expect(pageWidth.scroll, `${section} at ${viewport.width}px`).toBeLessThanOrEqual(pageWidth.viewport);
    }
  }
});

test("channel picker fits 360 px without horizontal overflow or post-load jumps", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(channelPickerPath());
  await expect(page.getByRole("heading", { name: "Deine Kanäle" })).toBeVisible();
  const settingsLink = page.getByRole("link", { name: "Einstellungen öffnen" });
  await expect(settingsLink).toBeVisible();
  await expect(settingsLink).toHaveAttribute("href", settingsPath(e2eSession));
  const geometry = async () => page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    cardHeight: document.querySelector(".channel-card")?.getBoundingClientRect().height,
    cardCount: document.querySelectorAll(".channel-card").length
  }));
  const beforeFonts = await geometry();
  await page.evaluate(async () => { await document.fonts.ready; });
  const after = await geometry();

  expect(beforeFonts.width).toBeLessThanOrEqual(beforeFonts.viewport);
  expect(after.width).toBeLessThanOrEqual(after.viewport);
  expect(after.cardCount).toBe(beforeFonts.cardCount);
  expect(after.cardHeight).toBe(beforeFonts.cardHeight);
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

  await page.getByRole("tab", { name: "Listen" }).click();
  const controlsInOrder = await page.evaluate(() => {
    const memberRows = document.querySelector("[data-member-items]")!;
    const addMembers = document.querySelector(".member-add-row")!;
    const blockTerms = document.querySelector("[data-block-terms]")!;
    return [
      Boolean(memberRows.compareDocumentPosition(addMembers) & Node.DOCUMENT_POSITION_FOLLOWING),
      Boolean(addMembers.compareDocumentPosition(blockTerms) & Node.DOCUMENT_POSITION_FOLLOWING)
    ];
  });
  expect(controlsInOrder).toEqual([true, true]);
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

  await page.getByRole("button", { name: "Abmelden" }).click();
  await requestStarted;
  expect(page.url()).toBe(settingsUrl);
  releaseRequest();
  await page.waitForURL(/\/channels$/u);
});

test("settings header links to Kanäle and fits 360 px without a layout jump", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const header = page.locator(".global-header");
  const channels = page.getByRole("link", { name: "Kanäle" });
  await expect(channels).toBeVisible();
  await expect(channels).toHaveAttribute("href", "/channels");
  const geometry = () => page.evaluate(() => {
    const headerBox = document.querySelector(".global-header")!.getBoundingClientRect();
    const channelsBox = document.querySelector('.global-header a[href="/channels"]')!.getBoundingClientRect();
    const logoutBox = document.querySelector(".global-header [data-logout]")!.getBoundingClientRect();
    return {
      pageWidth: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      headerHeight: headerBox.height,
      headerTop: headerBox.top,
      channelsLeft: channelsBox.left,
      channelsRight: channelsBox.right,
      logoutLeft: logoutBox.left,
      logoutRight: logoutBox.right
    };
  });
  const beforeFonts = await geometry();
  await page.evaluate(async () => { await document.fonts.ready; });
  const afterFonts = await geometry();

  expect(beforeFonts.pageWidth).toBeLessThanOrEqual(beforeFonts.viewport);
  expect(afterFonts.pageWidth).toBeLessThanOrEqual(afterFonts.viewport);
  expect(afterFonts.headerHeight).toBe(beforeFonts.headerHeight);
  expect(afterFonts.headerTop).toBe(beforeFonts.headerTop);
  expect(afterFonts.channelsLeft).toBe(beforeFonts.channelsLeft);
  expect(afterFonts.channelsRight).toBeLessThanOrEqual(afterFonts.viewport);
  expect(afterFonts.logoutLeft).toBe(beforeFonts.logoutLeft);
  expect(afterFonts.logoutRight).toBeLessThanOrEqual(afterFonts.viewport);
  expect(await header.isVisible()).toBe(true);
});

test("the saved default voice is used for newly created alerts", async ({ page }) => {
  await page.getByRole("tab", { name: "Stimme" }).click();
  await page.locator("[data-default-voice]").selectOption("de-DE-Neural2-C");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Änderungen gespeichert.");
  await page.getByRole("tab", { name: "Alerts" }).click();
  await page.locator("[data-alert-create]").first().click();
  const menu = page.locator(".layer-add-menu details");
  await menu.locator("summary").click();
  await page.locator('[data-add-layer="text"]').click();
  const alertSettings = page.locator("[data-alert-settings]");
  if (!(await alertSettings.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await alertSettings.locator("summary").click();
  }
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
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }],
        choices: [], expected_revision: 0 })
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

  await page.getByRole("tab", { name: "Event-Log" }).click();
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
  await row.click();
  await expect(page.locator("[data-event-log-detail]")).toContainText("Routing");
  await expect(page.locator("[data-log-replay]")).toBeEnabled();
  await page.locator("[data-log-replay]").click();
  await expect(page.locator("[data-toast]")).toContainText("Wiedergabe wurde eingereiht.");
  await expect(page.locator("[data-event-log-detail]")).toContainText("Wiederholung von");
  await overlay.close();
});
