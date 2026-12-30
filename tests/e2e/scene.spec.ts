import { openView, openScene } from "./navigation";
import { pickBackground, pickFormat } from "./scene-controls";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { settingsPath, type E2ESession } from "./session";

interface SceneApiAlert {
  id: number;
  record_id: string;
  name: string;
  revision: number;
  doc: Record<string, unknown>;
}

interface SceneApiRule { id: number; record_id: string; revision: number }
interface SceneApiConfig { config: Record<string, unknown>; block_terms: string[]; revision: number }
interface SceneApiTopfi {
  enabled: boolean;
  preview_media_id: number | null;
  embed: { subtitles: boolean };
  scene_place: { x: number; y: number; sw: number };
}
interface SceneApiState {
  alerts: SceneApiAlert[];
  rules: SceneApiRule[];
  config: SceneApiConfig;
  topfi: SceneApiTopfi;
}

const sceneStateByPage = new WeakMap<Page, SceneApiState>();

async function captureSceneState(page: Page): Promise<void> {
  const state = await page.evaluate(async () => {
    const responses = await Promise.all([
      fetch("/api/c/4567/alerts"), fetch("/api/c/4567/rules"), fetch("/api/c/4567/config"), fetch("/api/c/4567/topfi")
    ]);
    for (const response of responses) {
      if (!response.ok) throw new Error(`Could not capture channel state: ${response.status}`);
    }
    const [alerts, rules, config, topfi] = await Promise.all(responses.map((response) => response.json())) as [
      { alerts: SceneApiAlert[] }, { rules: SceneApiRule[] }, SceneApiConfig, SceneApiTopfi
    ];
    return { alerts: alerts.alerts, rules: rules.rules, config, topfi };
  });
  sceneStateByPage.set(page, state);
}

async function captureIssueState(page: Page, name: string): Promise<void> {
  if (!process.env.CAPTURE_SETTINGS_SHOTS) return;
  const output = resolve(".gstack/tmp/shots");
  await mkdir(output, { recursive: true });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 360, height: 740 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
    await page.screenshot({ path: resolve(output, `${name}-${viewport.width}x${viewport.height}.png`) });
  }
}

async function restoreSceneState(page: Page): Promise<void> {
  const state = sceneStateByPage.get(page);
  if (!state || page.isClosed()) return;
  sceneStateByPage.delete(page);
  await page.evaluate(async (baseline) => {
    const checked = async (response: Response): Promise<void> => {
      if (!response.ok) throw new Error(`Could not restore channel state: ${response.status} ${await response.text()}`);
    };
    const [alertsResponse, rulesResponse, configResponse, topfiResponse] = await Promise.all([
      fetch("/api/c/4567/alerts"), fetch("/api/c/4567/rules"), fetch("/api/c/4567/config"), fetch("/api/c/4567/topfi")
    ]);
    for (const response of [alertsResponse, rulesResponse, configResponse, topfiResponse]) await checked(response);
    const [alertsPayload, rulesPayload, currentConfig, currentTopfi] = await Promise.all([
      alertsResponse.json(), rulesResponse.json(), configResponse.json(), topfiResponse.json()
    ]) as [{ alerts: SceneApiAlert[] }, { rules: SceneApiRule[] }, SceneApiConfig, SceneApiTopfi];
    const baselineRuleIds = new Set(baseline.rules.map((rule) => rule.id));

    for (const rule of rulesPayload.rules) {
      if (baselineRuleIds.has(rule.id)) continue;
      const response = await fetch(`/api/c/4567/rules/${String(rule.id)}`, {
        method: "DELETE", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id })
      });
      await checked(response);
    }

    for (const alert of alertsPayload.alerts) {
      const original = baseline.alerts.find((item) => item.id === alert.id);
      if (original) {
        if (alert.name === original.name && JSON.stringify(alert.doc) === JSON.stringify(original.doc)) continue;
        const response = await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: original.name, doc: original.doc, expected_revision: alert.revision,
            expected_record_id: alert.record_id })
        });
        await checked(response);
      } else {
        const response = await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
          method: "DELETE", headers: { "content-type": "application/json" },
          body: JSON.stringify({ expected_revision: alert.revision, expected_record_id: alert.record_id })
        });
        await checked(response);
      }
    }

    const baselineBox = baseline.config.config.alert_box;
    const baselineBackground = baseline.config.config.scene_bg ?? { kind: "checker" };
    if (JSON.stringify(currentConfig.config.alert_box) !== JSON.stringify(baselineBox) ||
        JSON.stringify(currentConfig.config.scene_bg ?? { kind: "checker" }) !== JSON.stringify(baselineBackground)) {
      const response = await fetch("/api/c/4567/config", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: currentConfig.revision, alert_box: baselineBox,
          scene_bg: baselineBackground, block_terms: baseline.config.block_terms })
      });
      await checked(response);
    }

    const place = { x: baseline.topfi.scene_place.x, y: baseline.topfi.scene_place.y, sw: baseline.topfi.scene_place.sw };
    if (currentTopfi.scene_place.x !== place.x || currentTopfi.scene_place.y !== place.y ||
        currentTopfi.scene_place.sw !== place.sw) {
      const response = await fetch("/api/c/4567/topfi", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ scene_place: place, embed: { subtitles: baseline.topfi.embed.subtitles },
          preview_media_id: baseline.topfi.preview_media_id })
      });
      await checked(response);
    }
  }, state);
}

/** Mit der Ersatzschrift sind Knöpfe schmaler: Positionen, die gleich gemessen und später verglichen werden, erst nach den Webschriften lesen. */
async function waitForWebFonts(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await Promise.all([
      document.fonts.load('400 14px "Schibsted Grotesk"'),
      document.fonts.load('400 12px "Commit Mono"'),
      document.fonts.load('700 12px "Commit Mono"')
    ]);
    await document.fonts.ready;
  });
}

async function startSession(page: Page): Promise<E2ESession> {
  const response = await page.context().request.post("/__test/session", {
    headers: { origin: `http://localhost:${process.env.E2E_PORT ?? 22175}` }
  });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${process.env.E2E_PORT ?? 22175}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const session = JSON.parse(body) as E2ESession;
  await page.goto(settingsPath(session));
  await waitForWebFonts(page);
  await captureSceneState(page);
  return session;
}

/** Die Option „Bild aus Medien“ ist gesperrt, bis die Medienliste Bilder enthält. */
async function chooseSceneImage(toolbar: Locator): Promise<void> {
  await expect(toolbar.locator('[data-scene-bg] option[value="image"]')).toBeEnabled();
  await pickBackground(toolbar.page(), "image");
}

async function waitForSceneLayout(page: Page): Promise<void> {
  await expect(page.locator("[data-scene-placement-ready]")).toHaveAttribute("data-scene-placement-ready", "true");
  await page.evaluate(async () => { await document.fonts.ready; });
}

test.afterEach(async ({ page }) => { await restoreSceneState(page); });

test("saves scene size after background autosave advances the config revision", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startSession(page);
  await openScene(page);
  const initialConfig = await page.evaluate(async () => fetch("/api/c/4567/config").then((response) => response.json()) as Promise<{
    config: { alert_box: { preset?: string }; scene_bg?: { kind?: string } };
  }>);
  const background = initialConfig.config.scene_bg?.kind === "black" ? "white" : "black";
  const preset = initialConfig.config.alert_box.preset === "9:16" ? "4:1" : "9:16";

  await pickFormat(page, preset);
  await pickBackground(page, background);
  await expect.poll(() => page.evaluate(async () => fetch("/api/c/4567/config").then((response) => response.json()) as Promise<{
    config: { scene_bg?: { kind?: string } };
  }>).then((config) => config.config.scene_bg?.kind)).toBe(background);
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save]")).toBeDisabled();
  await expect(page.locator("[data-toast]")).toContainText("Szenengröße gespeichert.");
  await expect(page.locator("[data-box-conflict-overview]")).toBeHidden();

  const saved = await page.evaluate(async () => fetch("/api/c/4567/config").then((response) => response.json()) as Promise<{
    config: { alert_box: { preset?: string; w: number; h: number }; scene_bg?: { kind?: string } };
  }>);
  expect(saved.config.alert_box).toMatchObject({ preset, w: preset === "9:16" ? 1080 : 1600, h: preset === "9:16" ? 1920 : 400 });
  expect(saved.config.scene_bg?.kind).toBe(background);
  await captureIssueState(page, "scene-rest-size-background");
});

test("keeps alert conflict reload available from the overview after the toast changes", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startSession(page);
  await openView(page, "alerts");
  const createButton = page.locator("[data-alert-create]");
  const initialCreateX = (await createButton.boundingBox())!.x;
  const header = page.locator(".overview-head");
  await page.setViewportSize({ width: 360, height: 740 });
  const initialMobileCreateX = (await createButton.boundingBox())!.x;
  const initialMobileHeaderHeight = (await header.boundingBox())!.height;
  await page.setViewportSize({ width: 1440, height: 900 });
  const tile = page.locator("[data-alert-open]").first();
  const alertId = Number(await tile.getAttribute("data-alert-open"));
  const initialTileY = (await page.locator(`[data-alert-id="${String(alertId)}"]`).boundingBox())!.y;
  await tile.click();
  await page.locator("[data-alert-name]").fill("Local conflict draft");
  const serverName = await page.evaluate(async (id) => {
    const alert = await fetch(`/api/c/4567/alerts/${String(id)}`).then((response) => response.json()) as SceneApiAlert;
    const name = "Latest server version";
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, doc: alert.doc, expected_revision: alert.revision, expected_record_id: alert.record_id })
    });
    if (!response.ok) throw new Error(`Could not create alert conflict: ${response.status}`);
    return name;
  }, alertId);
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-conflict]")).toBeVisible();

  await page.route("**/api/c/4567/test", (route) => route.fulfill({ status: 200, json: {} }));
  await page.locator("[data-editor-test-send]").click();
  await expect(page.locator("[data-toast]")).toContainText("Test gesendet.");
  await page.unroute("**/api/c/4567/test");
  page.once("dialog", (dialog) => dialog.accept());
  await openView(page, "rules");
  await openView(page, "alerts");
  await expect(page.locator("[data-editor-workspace]")).toBeHidden();
  await expect(page.locator("[data-editor-conflict-overview]")).toBeVisible();
  const tileY = (await page.locator(`[data-alert-id="${String(alertId)}"]`).boundingBox())!.y;
  const headerBox = (await header.boundingBox())!;
  expect(tileY).toBeCloseTo(initialTileY, 0);
  const headerToTilesGap = tileY - (headerBox.y + headerBox.height);
  expect(headerToTilesGap).toBeGreaterThan(0);
  expect(headerToTilesGap).toBeLessThan(24);
  expect((await createButton.boundingBox())!.x).toBeCloseTo(initialCreateX, 0);
  await expect(page.getByRole("button", { name: "Entwurf neu laden" })).toBeVisible();
  await expect(page.getByText("Entwurf im Konflikt", { exact: true })).toBeVisible();
  const desktopChipBox = (await page.locator("[data-editor-conflict-overview]").boundingBox())!;
  const desktopCreateBox = (await createButton.boundingBox())!;
  // Der Hinweis steht in der Filterzeile unter den Aktionen, rechtsbündig mit ihnen.
  expect(desktopChipBox.y).toBeGreaterThanOrEqual(desktopCreateBox.y + desktopCreateBox.height);
  await captureIssueState(page, "scene-rest-alert-conflict-overview");
  await page.setViewportSize({ width: 360, height: 740 });
  expect(page.viewportSize()).toEqual({ width: 360, height: 740 });
  const mobileHeaderBox = (await header.boundingBox())!;
  const mobileChipBox = (await page.locator("[data-editor-conflict-overview]").boundingBox())!;
  const mobileCreateBox = (await createButton.boundingBox())!;
  expect(mobileHeaderBox.height).toBeCloseTo(initialMobileHeaderHeight, 0);
  expect(mobileCreateBox.x).toBeCloseTo(initialMobileCreateX, 0);
  expect(mobileChipBox.y).toBeGreaterThanOrEqual(mobileCreateBox.y + mobileCreateBox.height);
  expect(mobileChipBox.y).toBeGreaterThanOrEqual(mobileHeaderBox.y);
  expect(mobileChipBox.y + mobileChipBox.height).toBeLessThanOrEqual(mobileHeaderBox.y + mobileHeaderBox.height + 1);
  expect(mobileCreateBox.y).toBeGreaterThanOrEqual(mobileHeaderBox.y);
  expect(mobileCreateBox.y + mobileCreateBox.height).toBeLessThanOrEqual(mobileHeaderBox.y + mobileHeaderBox.height + 1);
  await expect(page.getByText("Konflikt", { exact: true })).toBeVisible();
  await expect(page.getByText("Entwurf im Konflikt", { exact: true })).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole("button", { name: "Entwurf neu laden" }).click();
  await expect(page.locator("[data-editor-conflict-overview]")).toBeHidden();
  await page.locator(`[data-alert-open="${String(alertId)}"]`).click();
  await expect(page.locator("[data-alert-name]")).toHaveValue(serverName);
});

test("disables the overview tile open button while scene placement saves", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startSession(page);
  const alerts = await page.evaluate(async () => fetch("/api/c/4567/alerts").then((response) => response.json()) as Promise<{
    alerts: SceneApiAlert[];
  }>);
  const alert = alerts.alerts[0];
  expect(alert).toBeTruthy();
  const alertId = alert!.id;
  const newFrameX = (alert!.doc.frame as { x?: number } | undefined)?.x === 10 ? 11 : 10;
  const url = "**/api/c/4567/alerts/places";
  let releasePlacement!: () => void;
  let markStarted!: () => void;
  let released = false;
  const gate = new Promise<void>((resolve) => { releasePlacement = resolve; });
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  await page.route(url, async (route) => {
    if (route.request().method() !== "PUT") { await route.continue(); return; }
    const body = route.request().postDataJSON() as { overlay: string; alerts: Array<{ on: boolean; x: number; y: number; sw: number }> };
    const { on, x, y, sw } = body.alerts[0]!;
    markStarted();
    await gate;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ alerts: [{
      id: alertId, record_id: alert!.record_id, revision: alert!.revision + 1,
      frame: { w: 1920, h: 1080, ...alert!.doc.frame as object | undefined, x, y, sw },
      places: [{ overlay: body.overlay, on, place: { x, y, sw } }]
    }] }) });
  });

  try {
    await openScene(page);
    const field = page.locator(`[data-scene-field="x"][data-scene-id="${String(alertId)}"]`);
    await field.fill(String(newFrameX));
    await field.press("Tab");
    await started;
    await openView(page, "alerts");
    const open = page.locator(`[data-alert-open="${String(alertId)}"]`);
    await expect(open).toBeDisabled();
    await captureIssueState(page, "scene-rest-placement-saving");
    await page.setViewportSize({ width: 1440, height: 900 });
    releasePlacement();
    released = true;
    await expect(open).toBeEnabled();
  } finally {
    if (!released) releasePlacement();
    await page.unroute(url);
  }
});

async function prepareRaid(page: Page, alertId: number): Promise<{ overlay: string; ruleId: number }> {
  const setup = await page.evaluate(async (id) => {
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.raid", name: `Szene Placement ${Math.random().toString(36).slice(2, 8)}`,
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: id }] }], expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id?: number; error?: string };
    const linksResponse = await fetch("/api/c/4567/links");
    const links = await linksResponse.json() as { links?: { overlay?: string } };
    if (ruleResponse.status !== 201 || !rule.id || !links.links?.overlay) {
      return { status: ruleResponse.status, error: rule.error ?? "missing link", overlay: "", ruleId: 0 };
    }
    return { status: ruleResponse.status, error: "", overlay: links.links.overlay, ruleId: rule.id };
  }, alertId);
  expect(setup.status, setup.error).toBe(201);
  expect(setup.overlay).toBeTruthy();

  return { overlay: setup.overlay, ruleId: setup.ruleId };
}

async function triggerRaid(page: Page, ruleId: number): Promise<void> {
  const sent = await page.evaluate(async (id) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "channel.raid", force_rule_id: id,
        fields: { broadcaster_user_id: "4567", broadcaster_user_login: "alertwerk_demo", broadcaster_user_name: "Alertwerk Kanal",
          to_broadcaster_user_id: "4567", to_broadcaster_user_login: "alertwerk_demo", to_broadcaster_user_name: "Alertwerk Kanal",
          from_broadcaster_user_id: "301", from_broadcaster_user_login: "scene_fixture", from_broadcaster_user_name: "Scene Fixture", viewers: 24 }, run_fx: false })
    });
    return { status: response.status, body: await response.json() as { error?: string } };
  }, ruleId);
  expect(sent.status, sent.body.error).toBe(202);
}

async function measureSceneToolbar(page: Page): Promise<{ intersections: string[]; toolbarIntersectsTabs: boolean }> {
  return page.evaluate(() => {
    const toolbarElement = document.querySelector<HTMLElement>('[data-panel="scene"] [data-scene-toolbar]')!;
    const tabsElement = document.querySelector<HTMLElement>(".channel-header")!;
    const selectors = ["[data-box-preset]", "[data-obs-size]", "[data-copy-size]", "[data-scene-bg]",
      "[data-scene-bg-image]", "[data-scene-help] > summary"];
    const controls = selectors.flatMap((selector) => {
      const element = toolbarElement.querySelector<HTMLElement>(selector);
      if (!element) return [];
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0
        ? [{ selector, left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom }]
        : [];
    });
    const intersections = controls.flatMap((a, index) => controls.slice(index + 1)
      .filter((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
      .map((b) => `${a.selector} intersects ${b.selector}`));
    const toolbarBounds = toolbarElement.getBoundingClientRect();
    const tabsBounds = tabsElement.getBoundingClientRect();
    return { intersections,
      toolbarIntersectsTabs: toolbarBounds.left < tabsBounds.right && toolbarBounds.right > tabsBounds.left &&
        toolbarBounds.top < tabsBounds.bottom && toolbarBounds.bottom > tabsBounds.top };
  });
}

test("saves alert and Topfi placements, then renders the persisted scene in the alert overlay", async ({ page }) => {
  await startSession(page);
  await openView(page, "alerts");
  const alerts = await page.evaluate(async () => fetch("/api/c/4567/alerts").then((response) => response.json()) as Promise<{
    alerts: Array<{ id: number; name: string; doc: { layers: Array<{ id: string }> } }>;
  }>);
  const alert = alerts.alerts.find((item) => item.name === "Raid") ?? alerts.alerts[0];
  expect(alert).toBeTruthy();

  await openScene(page);
  await expect(page.locator(`[data-scene-alert="${String(alert!.id)}"]`)).toBeVisible();
  const alertX = page.locator(`[data-scene-field="x"][data-scene-id="${String(alert!.id)}"]`);
  const alertWidth = page.locator(`[data-scene-field="width"][data-scene-id="${String(alert!.id)}"]`);
  const topfiX = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
  const alertRow = page.locator(`.scene-list-row[data-target-id="${String(alert!.id)}"]`);
  const topfiRow = page.locator('.scene-list-row[data-target-id="topfi"]');
  await alertRow.click();
  await alertX.fill("18");
  await alertX.press("Tab");
  await expect.poll(() => page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const saved = await response.json() as { doc?: { frame?: { x: number } } };
    return saved.doc?.frame?.x;
  }, alert!.id)).toBe(18);
  await alertWidth.fill("70");
  await alertWidth.press("Tab");
  await expect.poll(() => page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const saved = await response.json() as { doc?: { frame?: { sw: number } } };
    return saved.doc?.frame?.sw;
  }, alert!.id)).toBe(70);
  await topfiRow.click();
  await topfiX.fill("50");
  await topfiX.press("Tab");
  await expect.poll(() => page.evaluate(async () => {
    const response = await fetch("/api/c/4567/topfi");
    const saved = await response.json() as { scene_place?: { x: number } };
    return saved.scene_place?.x;
  })).toBe(50);

  await page.reload();
  await openView(page, "alerts");
  await openScene(page);
  const savedAlertX = page.locator(`[data-scene-field="x"][data-scene-id="${String(alert!.id)}"]`);
  const savedAlertWidth = page.locator(`[data-scene-field="width"][data-scene-id="${String(alert!.id)}"]`);
  const savedTopfiX = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
  await alertRow.click();
  await expect(savedAlertX).toHaveValue("18");
  await expect(savedAlertWidth).toHaveValue("70");
  await topfiRow.click();
  await expect(savedTopfiX).toHaveValue("50");
  const placement = await page.evaluate((id) => {
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const alertBox = document.querySelector<HTMLElement>(`[data-scene-alert="${String(id)}"]`)!;
    const topfiBox = document.querySelector<HTMLElement>("[data-scene-topfi]")!;
    const stageRect = stage.getBoundingClientRect();
    const alertRect = alertBox.getBoundingClientRect();
    const topfiRect = topfiBox.getBoundingClientRect();
    return { alertX: (alertRect.left - stageRect.left) / stageRect.width,
      alertWidth: alertRect.width / stageRect.width, topfiX: (topfiRect.left - stageRect.left) / stageRect.width };
  }, alert!.id);
  expect(placement.alertX).toBeCloseTo(0.18, 2);
  expect(placement.alertWidth).toBeCloseTo(0.7, 2);
  expect(placement.topfiX).toBeCloseTo(0.5, 2);

  const savedData = await page.evaluate(async (id) => {
    const [alertResponse, topfiResponse] = await Promise.all([
      fetch(`/api/c/4567/alerts/${String(id)}`), fetch("/api/c/4567/topfi")
    ]);
    const savedAlert = await alertResponse.json() as { doc?: { frame?: { x: number; sw: number } } };
    const topfi = await topfiResponse.json() as { scene_place?: { x: number } };
    return { alertFrame: savedAlert.doc?.frame, topfi: topfi.scene_place };
  }, alert!.id);
  expect(savedData.alertFrame).toMatchObject({ x: 18, sw: 70 });
  expect(savedData.topfi).toMatchObject({ x: 50 });

  // Das Auge schaltet im Stream, der Platz bleibt.
  const eye = alertRow.locator("button[aria-pressed]");
  await eye.click();
  await expect(eye).toHaveAccessibleName(new RegExp(`^${alert!.name} in .+ einschalten$`, "u"));
  await expect(eye).not.toHaveAttribute("aria-disabled");
  const isOn = () => page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const { places } = await response.json() as { places: Array<{ overlay: string; on: boolean }> };
    return places.find(({ overlay }) => overlay === "main")?.on;
  }, alert!.id);
  expect(await isOn()).toBe(false);
  await topfiRow.click();
  await expect(page.locator(`[data-scene-stage] [data-scene-alert="${String(alert!.id)}"]`)).toHaveCount(0);
  const hiddenEditorData = await page.evaluate(async (id) => {
    const [alertResponse, topfiResponse] = await Promise.all([
      fetch(`/api/c/4567/alerts/${String(id)}`), fetch("/api/c/4567/topfi")
    ]);
    const savedAlert = await alertResponse.json() as { doc?: { frame?: { x: number; sw: number } } };
    const topfi = await topfiResponse.json() as { scene_place?: { x: number } };
    return { alertFrame: savedAlert.doc?.frame, topfi: topfi.scene_place };
  }, alert!.id);
  expect(hiddenEditorData).toEqual(savedData);
  await eye.click();
  await expect.poll(isOn).toBe(true);

  const links = await prepareRaid(page, alert!.id);
  const overlay = await page.context().newPage();
  await overlay.goto(links.overlay);
  await overlay.waitForTimeout(200);
  await triggerRaid(page, links.ruleId);
  // Alerts still queued by earlier tests play first; only the raid carries the saved placement.
  await expect(overlay.locator("#canvas")).toContainText("Scene Fixture", { timeout: 15_000 });
  const overlayPlacement = await overlay.locator("#canvas").evaluate((canvas) => {
    const root = document.querySelector<HTMLElement>("#root")!;
    const rootRect = root.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    return { x: (canvasRect.left - rootRect.left) / rootRect.width, width: canvasRect.width / rootRect.width };
  });
  expect(overlayPlacement.x).toBeCloseTo(0.18, 2);
  expect(overlayPlacement.width).toBeCloseTo(0.7, 2);

  const topfiFrame = overlay.locator("#topfi");
  if (await topfiFrame.count()) {
    const src = new URL(await topfiFrame.getAttribute("src") ?? "");
    expect(src.hash).toContain("topfiX=960");
  }
  await overlay.close();
});

test("shows the recipient of a single gifted sub in the alert overlay", async ({ page }) => {
  await startSession(page);
  // The test server has no Twitch subscription, so the chat notice cannot arrive here; the test event carries the name.
  const setup = await page.evaluate(async () => {
    const { alerts } = await (await fetch("/api/c/4567/alerts")).json() as { alerts: Array<{ id: number }> };
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.subscription.gift", name: `Beschenkter ${crypto.randomUUID().slice(0, 6)}`,
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: "{name} verschenkt einen Sub an {recipient}",
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts[0]!.id }] }], expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id?: number; error?: string };
    const { links } = await (await fetch("/api/c/4567/links")).json() as { links: { overlay: string } };
    return { status: ruleResponse.status, error: rule.error ?? "", ruleId: rule.id ?? 0, overlay: links.overlay };
  });
  expect(setup.status, setup.error).toBe(201);

  const overlay = await page.context().newPage();
  await overlay.goto(setup.overlay);
  const sent = await page.evaluate(async (ruleId) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "channel.subscription.gift", force_rule_id: ruleId, run_fx: false,
        fields: { user_name: "Mara", total: 1, "alertwerk_gift.recipient.name": "Tom" } })
    });
    return { status: response.status, body: await response.json() as { error?: string } };
  }, setup.ruleId);
  expect(sent.status, sent.body.error).toBe(202);
  // Alerts still queued by earlier tests play first.
  await expect(overlay.locator("#canvas")).toContainText("Mara verschenkt einen Sub an Tom", { timeout: 30_000 });
  await overlay.close();
});

test("focuses stacked full-frame alerts, hides and crops one, then persists a selected drag", async ({ page }) => {
  await startSession(page);
  await openView(page, "alerts");
  await openScene(page);
  const topfiX = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
  await page.locator('.scene-list-row[data-target-id="topfi"]').click();
  await topfiX.fill("0");
  await topfiX.press("Tab");
  await expect.poll(() => page.evaluate(async () => {
    const response = await fetch("/api/c/4567/topfi");
    const topfi = await response.json() as { scene_place?: { x: number } };
    return topfi.scene_place?.x;
  })).toBe(0);
  const stackRun = Math.random().toString(36).slice(2, 8);
  const names = ["Stack Alpha", "Stack Beta", "Stack Gamma"].map((name) => `${name} ${stackRun}`);
  const ids = await page.evaluate(async (names) => {
    const response = await fetch("/api/c/4567/alerts");
    const payload = await response.json() as { alerts: Array<{
      id: number; name: string; record_id: string; revision: number; doc: Record<string, unknown>;
    }> };
    const frame = { w: 1920, h: 1080, x: 0, y: 0, sw: 100 };
    for (const alert of payload.alerts) {
      const doc = { ...alert.doc, frame: { w: 1920, h: 1080, x: 150, y: 150, sw: 1 } };
      await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: alert.name, doc, expected_revision: alert.revision, expected_record_id: alert.record_id })
      });
    }
    const source = payload.alerts.find((alert) => alert.name === "Raid") ?? payload.alerts[0];
    if (!source) throw new Error("The e2e channel has no source alert.");
    const sourceDoc = structuredClone(source.doc);
    const layers = Array.isArray(sourceDoc.layers) ? sourceDoc.layers as Array<Record<string, unknown>> : [];
    for (const layer of layers) Object.assign(layer, { x: 12, y: 60, w: 76, h: 26 });
    if (layers.length === 0) throw new Error("The e2e source alert has no crop content.");
    const created: number[] = [];
    for (const name of names) {
      const doc = { ...sourceDoc, frame };
      const create = await fetch("/api/c/4567/alerts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, doc, expected_revision: 0 })
      });
      const saved = await create.json() as { id?: number; error?: string };
      if (!create.ok || !saved.id) throw new Error(saved.error ?? `Could not create ${name}.`);
      created.push(saved.id);
    }
    return created;
  }, names);

  await page.reload();
  await openView(page, "alerts");
  await openScene(page);
  await expect(page.locator(`[data-target-id="${String(ids[0])}"]`)).toBeVisible();
  const [alpha, beta, gamma] = ids;
  const alphaRow = page.locator(`[data-target-id="${String(alpha)}"]`);
  const betaRow = page.locator(`[data-target-id="${String(beta)}"]`);
  const gammaRow = page.locator(`[data-target-id="${String(gamma)}"]`);
  await alphaRow.click();
  await expect(alphaRow).toHaveAttribute("aria-current", "true");

  const stage = page.locator("[data-scene-stage]");
  const stageBox = await stage.boundingBox();
  expect(stageBox).not.toBeNull();
  const alphaFrame = page.locator(`[data-scene-stage] [data-scene-alert="${String(alpha)}"]`);
  const gammaFrame = page.locator(`[data-scene-stage] [data-scene-alert="${String(gamma)}"]`);
  const stackPoint = { x: stageBox!.width / 2, y: stageBox!.height / 2 };
  await alphaFrame.click({ position: stackPoint, modifiers: ["Alt"] });
  await expect(gammaRow).toHaveAttribute("aria-current", "true");
  await gammaFrame.click({ position: stackPoint, modifiers: ["Alt"] });
  await expect(betaRow).toHaveAttribute("aria-current", "true");

  await betaRow.locator("button[aria-pressed=true]").click();
  const betaFrame = page.locator(`[data-scene-stage] [data-scene-alert="${String(beta)}"]`);
  // Ausgeschaltet bleibt er gewählt und auf der Bühne, bis ein anderer gewählt ist.
  await expect(betaFrame).toHaveClass(/is-off/u);
  await expect(betaRow).toHaveAttribute("aria-current", "true");
  await gammaRow.click();
  await expect(betaFrame).toHaveCount(0);
  await expect(gammaRow).toHaveAttribute("aria-current", "true");

  await page.getByRole("button", { name: `An Inhalt anpassen: ${names[2]}` }).click();
  await expect.poll(() => page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const saved = await response.json() as { doc?: { frame?: { sw: number } }; revision?: number };
    return saved.revision;
  }, gamma)).toBe(2);
  const cropped = await page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const saved = await response.json() as { doc?: { frame?: { x: number; y: number; sw: number } } };
    return saved.doc?.frame;
  }, gamma);
  expect(cropped?.sw).toBeLessThan(100);

  await expect(gammaRow).toHaveAttribute("aria-current", "true");
  await expect(gammaFrame).toHaveAttribute("aria-disabled", "false");
  const selectedGammaFrame = page.locator(`[data-scene-stage] [data-scene-alert="${String(gamma)}"]`);
  await selectedGammaFrame.scrollIntoViewIfNeeded();
  const bounds = await selectedGammaFrame.boundingBox();
  expect(bounds).not.toBeNull();
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds!.x + bounds!.width / 2 + 80, bounds!.y + bounds!.height / 2 + 30, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const saved = await response.json() as { doc?: { frame?: { x: number; y: number } } };
    return saved.doc?.frame?.x;
  }, gamma)).toBeGreaterThan(cropped!.x);
  const draggedFrame = await page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const saved = await response.json() as { doc?: { frame?: { x: number; y: number; sw: number } } };
    return saved.doc?.frame;
  }, gamma);
  expect(draggedFrame?.y).toBeGreaterThan(0);

  await page.reload();
  await openView(page, "alerts");
  await openScene(page);
  await expect(page.locator(`[data-scene-stage] [data-scene-alert="${String(alpha)}"]`)).toBeVisible();
  // Ausgeschaltet ist gespeichert, nicht nur im Editor ausgeblendet.
  await expect(betaRow.locator("button[aria-pressed]")).toHaveAttribute("aria-pressed", "false");
  await expect(betaFrame).toHaveCount(0);
  await gammaRow.click();
  await expect(page.locator(`[data-scene-field="x"][data-scene-id="${String(gamma)}"]`))
    .toHaveValue(String(Number(draggedFrame!.x.toFixed(2))));
  await expect(page.locator(`[data-scene-field="width"][data-scene-id="${String(gamma)}"]`))
    .toHaveValue(String(Number(draggedFrame!.sw.toFixed(2))));
});

test("matches the Topfi tile height to alerts and opens Szene with Topfi selected", async ({ page }) => {
  await startSession(page);
  await openView(page, "alerts");

  const raid = page.locator('[data-alert-list] .alert-tile[data-alert-id]').first();
  const topfi = page.locator("[data-topfi-tile]");
  await expect(raid).toBeVisible();
  await expect(topfi).toBeVisible();
  const [raidTile, topfiTile] = await Promise.all([raid.boundingBox(), topfi.boundingBox()]);
  const [raidPreview, topfiPreview] = await Promise.all([
    raid.locator(".alert-tile-open").boundingBox(), topfi.locator(".alert-tile-open").boundingBox()
  ]);
  const [raidFooter, topfiFooter] = await Promise.all([
    raid.locator("[data-alert-tile-footer]").boundingBox(), topfi.locator("[data-alert-tile-footer]").boundingBox()
  ]);
  expect(topfiPreview?.height).toBeCloseTo(raidPreview!.height, 1);
  expect(topfiFooter?.height).toBeCloseTo(raidFooter!.height, 1);
  expect(topfiTile?.height).toBeCloseTo(raidTile!.height, 1);

  await topfi.locator("[data-topfi-tile-open]").click();
  await expect(page.locator('[data-section="scene"]')).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[data-panel="scene"]')).toBeVisible();
  await expect(page.locator('[data-target-id="topfi"]')).toHaveAttribute("aria-current", "true");
  await expect(page.locator("[data-scene-topfi]")).toHaveClass(/is-selected/u);
});

test("opens Topfi from the bottom of a long mobile Alerts grid without panning the stage", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await startSession(page);
  await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/alerts");
    const payload = await response.json() as { alerts: Array<{ name: string; doc: Record<string, unknown> }> };
    const source = payload.alerts.find((alert) => alert.name === "Raid") ?? payload.alerts[0];
    if (!source) throw new Error("The e2e channel has no source alert.");
    const run = Math.random().toString(36).slice(2, 8);
    for (let index = 0; index < 8; index++) {
      const create = await fetch("/api/c/4567/alerts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Topfi scroll ${run} ${String(index + 1)}`,
          doc: { ...source.doc, frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 20 } }, expected_revision: 0 })
      });
      if (!create.ok) throw new Error(`Could not create a long-grid fixture alert: ${await create.text()}`);
    }
    const topfi = await fetch("/api/c/4567/topfi", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ scene_place: { x: 100 } })
    });
    if (!topfi.ok) throw new Error(`Could not position the Topfi fixture: ${await topfi.text()}`);
  });

  await page.reload();
  await openView(page, "alerts");
  const lastAlert = page.locator('[data-alert-list] .alert-tile[data-alert-id]').last();
  await expect(lastAlert).toBeVisible();
  await lastAlert.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBeGreaterThan(0);

  await page.locator("[data-topfi-tile-open]").click();
  await expect(page.locator('[data-section="scene"]')).toHaveAttribute("aria-current", "page");
  const geometry = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(".channel-header")!.getBoundingClientRect();
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]")!;
    const bounds = stage.getBoundingClientRect();
    return { top: bounds.top, bottom: bounds.bottom, headerBottom: header.bottom, scrollLeft: stage.scrollLeft,
      viewportHeight: innerHeight, selected: document.querySelector("[data-scene-topfi]")?.classList.contains("is-selected") };
  });
  expect(geometry.top).toBeGreaterThanOrEqual(geometry.headerBottom - 1);
  expect(geometry.top).toBeLessThan(geometry.viewportHeight);
  expect(geometry.bottom).toBeGreaterThan(geometry.top);
  expect(geometry.scrollLeft).toBe(0);
  expect(geometry.selected).toBe(true);
});

test("keeps the read-only Alert-Box popover visible on a 360 px phone and opens Szene for edits", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await startSession(page);
  await openView(page, "alerts");
  await page.locator("[data-alert-open]").first().click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  const details = page.locator(".box-settings-editor");
  await details.locator("summary").click();
  const summary = page.locator("[data-editor-box-summary]");
  await expect(summary).toContainText("1920 × 1080");
  await expect(page.locator(".editor-box-summary select, .editor-box-summary input")).toHaveCount(0);
  await expect(page.locator("[data-open-scene-box]")).toHaveText("In Szene ändern");
  const bounds = await page.locator(".editor-box-summary").boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360);

  await page.locator("[data-open-scene-box]").click();
  await expect(page.locator('[data-section="scene"]')).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[data-panel="scene"] [data-box-settings]')).toBeVisible();
});

test("Alt-dragging an unselected scene frame selects and moves it without snapping", async ({ page }) => {
  await startSession(page);
  const targetId = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/alerts");
    const payload = await response.json() as { alerts: Array<{
      id: number; name: string; record_id: string; revision: number; doc: Record<string, unknown>;
    }> };
    const source = payload.alerts.find((alert) => alert.name === "Raid") ?? payload.alerts[0];
    if (!source) throw new Error("The e2e channel has no source alert.");
    for (const alert of payload.alerts) {
      const doc = { ...alert.doc, frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 1 } };
      await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: alert.name, doc, expected_revision: alert.revision, expected_record_id: alert.record_id })
      });
    }
    const create = await fetch("/api/c/4567/alerts", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: `Alt drag ${Math.random().toString(36).slice(2, 8)}`,
        doc: { ...source.doc, frame: { w: 1920, h: 1080, x: 60, y: 10, sw: 25 } }, expected_revision: 0 })
    });
    const saved = await create.json() as { id?: number; error?: string };
    if (!create.ok || !saved.id) throw new Error(saved.error ?? "Could not create the Alt drag target.");
    return saved.id;
  });

  await page.reload();
  await openView(page, "alerts");
  await openScene(page);
  const row = page.locator(`[data-target-id="${String(targetId)}"]`);
  const frame = page.locator(`[data-scene-stage] [data-scene-alert="${String(targetId)}"]`);
  await expect(row).toBeVisible();
  await expect(row).not.toHaveAttribute("aria-current", "true");
  // Bis Alerts, Konfiguration und Topfi geladen sind („Lädt …“), sind die Rahmen gesperrt und ein Zug bewegt nichts.
  await expect(frame).toHaveAttribute("aria-disabled", "false");
  const stageBounds = await page.locator("[data-scene-stage]").boundingBox();
  const frameBounds = await frame.boundingBox();
  expect(stageBounds).not.toBeNull();
  expect(frameBounds).not.toBeNull();
  const startX = frameBounds!.x + frameBounds!.width * 0.1;
  const startY = frameBounds!.y + frameBounds!.height / 2;

  await page.keyboard.down("Alt");
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + stageBounds!.width * 0.04, startY, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up("Alt");

  await expect(row).toHaveAttribute("aria-current", "true");
  await expect.poll(() => page.evaluate(async (id) => {
    const response = await fetch(`/api/c/4567/alerts/${String(id)}`);
    const saved = await response.json() as { doc?: { frame?: { x: number } } };
    return saved.doc?.frame?.x;
  }, targetId)).toBeCloseTo(64, 0);
});

test("mobile scene frames allow vertical page scrolling and tap selection", async ({ browser }) => {
  test.setTimeout(60_000);
  const port = process.env.E2E_PORT ?? "22175";
  const context = await browser.newContext({ baseURL: `http://localhost:${port}`,
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let mobilePage: Page | undefined;
  try {
    const response = await context.request.post("/__test/session", {
      headers: { origin: `http://localhost:${port}` }
    });
    const body = await response.text();
    expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
    const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
    expect(cookie).toBeTruthy();
    await context.addCookies([{
      name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
      url: `https://localhost:${port}`, secure: true, httpOnly: true, sameSite: "Lax"
    }]);
    const session = JSON.parse(body) as E2ESession;
    const page = await context.newPage();
    mobilePage = page;
    await page.goto(settingsPath(session));
    await captureSceneState(page);
    const targetIds = await page.evaluate(async () => {
      const response = await fetch("/api/c/4567/alerts");
      const payload = await response.json() as { alerts: Array<{
        id: number; name: string; record_id: string; revision: number; doc: Record<string, unknown>;
      }> };
      const source = payload.alerts.find((alert) => alert.name === "Raid") ?? payload.alerts[0];
      if (!source) throw new Error("The e2e channel has no source alert.");
      for (const alert of payload.alerts) {
        const doc = { ...alert.doc, frame: { w: 1920, h: 1080, x: 0, y: 0, sw: 1 } };
        await fetch(`/api/c/4567/alerts/${String(alert.id)}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: alert.name, doc, expected_revision: alert.revision, expected_record_id: alert.record_id })
        });
      }
      const create = async (name: string, frame: { w: number; h: number; x: number; y: number; sw: number }) => {
        const savedResponse = await fetch("/api/c/4567/alerts", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, doc: { ...source.doc, frame }, expected_revision: 0 })
        });
        const saved = await savedResponse.json() as { id?: number; error?: string };
        if (!savedResponse.ok || !saved.id) throw new Error(saved.error ?? `Could not create ${name}.`);
        return saved.id;
      };
      return {
        fullScene: await create(`Touch full scene ${Math.random().toString(36).slice(2, 8)}`,
          { w: 1920, h: 1080, x: 0, y: 0, sw: 100 }),
        tapTarget: await create(`Touch tap target ${Math.random().toString(36).slice(2, 8)}`,
          { w: 1920, h: 1080, x: 35, y: 10, sw: 20 })
      };
    });

    await page.reload();
    await openScene(page);
    const fullFrame = page.locator(`[data-scene-stage] [data-scene-alert="${String(targetIds.fullScene)}"]`);
    const tapFrame = page.locator(`[data-scene-stage] [data-scene-alert="${String(targetIds.tapTarget)}"]`);
    const tapRow = page.locator(`[data-target-id="${String(targetIds.tapTarget)}"]`);
    await expect(fullFrame).toBeVisible();
    await expect(tapFrame).toBeVisible();
    await expect(tapRow).not.toHaveAttribute("aria-current", "true");
    await tapFrame.scrollIntoViewIfNeeded();
    const tapBounds = await tapFrame.boundingBox();
    expect(tapBounds).not.toBeNull();
    await page.touchscreen.tap(tapBounds!.x + tapBounds!.width / 2, tapBounds!.y + tapBounds!.height / 2);
    await expect(tapRow).toHaveAttribute("aria-current", "true");

    await fullFrame.scrollIntoViewIfNeeded();
    const stageBounds = await page.locator("[data-scene-stage]").boundingBox();
    expect(stageBounds).not.toBeNull();
    const action = await fullFrame.evaluate((element) => getComputedStyle(element).touchAction);
    expect(action).toBe("pan-y");
    const startX = stageBounds!.x + stageBounds!.width * 0.2;
    const startY = stageBounds!.y + stageBounds!.height * 0.7;
    const scrollBefore = await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y: startY, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: startX, y: startY - 120, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBeGreaterThan(scrollBefore);
    await cdp.detach();
  } finally {
    if (mobilePage) await restoreSceneState(mobilePage);
    await context.close();
  }
});

test("shows the compact scene toolbar on one row at 1440 pixels", async ({ page }) => {
  await startSession(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openScene(page);

  const toolbar = page.locator('[data-panel="scene"] [data-scene-toolbar]');
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole("group", { name: "Format" })).toBeVisible();
  await expect(toolbar.locator("[data-obs-size]")).toHaveText("1920 × 1080");
  await expect(toolbar.getByRole("button", { name: "OBS-Quellgröße kopieren" })).toBeVisible();
  await expect(toolbar.getByRole("group", { name: "Hintergrund" })).toBeVisible();
  await expect(toolbar.locator("[data-scene-bg-image]")).toHaveCount(0);
  await expect(page.locator("[data-scene-head]").getByRole("button", { name: "URL kopieren" })).toBeVisible();
  const help = toolbar.locator("[data-scene-help] > summary");
  await expect(help).toBeVisible();
  await expect(help).toHaveAttribute("aria-label", "Hilfe zur Szenenplatzierung");

  const row = await toolbar.evaluate((element) => {
    const controls = ["[data-box-settings]", "[data-scene-bg-control]", "[data-scene-help]"]
      .map((selector) => element.querySelector<HTMLElement>(selector)?.getBoundingClientRect())
      .filter((bounds): bounds is DOMRect => Boolean(bounds));
    const centers = controls.map((bounds) => (bounds.top + bounds.bottom) / 2);
    return Math.max(...centers) - Math.min(...centers);
  });
  expect(row).toBeLessThanOrEqual(1);

  const stage = page.locator("[data-scene-stage]");
  const stageBeforeImage = await stage.boundingBox();
  await chooseSceneImage(toolbar);
  await expect(toolbar.locator("[data-scene-bg-image]")).toBeVisible();
  const [stageWithImage, imageRow] = await Promise.all([
    stage.boundingBox(), toolbar.evaluate((element) => {
      const controls = ["[data-box-settings]", "[data-scene-bg-control]", "[data-scene-help]"]
        .map((selector) => element.querySelector<HTMLElement>(selector)?.getBoundingClientRect())
        .filter((bounds): bounds is DOMRect => Boolean(bounds));
      const centers = controls.map((bounds) => (bounds.top + bounds.bottom) / 2);
      return Math.max(...centers) - Math.min(...centers);
    })
  ]);
  expect(imageRow).toBeLessThanOrEqual(1);
  expect(stageWithImage?.y).toBeCloseTo(stageBeforeImage!.y, 0);
  await pickBackground(page, "checker");
  await expect(toolbar.locator("[data-scene-bg]")).toHaveValue("checker");

  await help.click();
  await expect(toolbar).toContainText("Doppelklick öffnet den Alert-Editor");
  await expect(toolbar).toContainText("Alt+Klick wechselt den Fokus");
});

test("wraps the custom scene toolbar without overlapping controls at 1280 pixels", async ({ page }) => {
  await startSession(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openScene(page);
  await waitForSceneLayout(page);

  const toolbar = page.locator('[data-panel="scene"] [data-scene-toolbar]');
  await pickFormat(page, "custom");
  await expect(toolbar.locator("[data-box-width]")).toBeVisible();
  await expect(toolbar.locator("[data-box-height]")).toBeVisible();
  await chooseSceneImage(toolbar);
  await expect(toolbar.locator("[data-scene-bg-image]")).toBeVisible();

  const layout = await toolbar.evaluate((element) => {
    const controls = [...element.querySelectorAll<HTMLElement>("select,input,button,[data-scene-help] > summary")]
      .filter((control) => {
        const bounds = control.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
      }).map((control) => {
        const bounds = control.getBoundingClientRect();
        return { selector: control.getAttribute("data-box-width") !== null ? "box width" :
          control.getAttribute("data-box-height") !== null ? "box height" : control.outerHTML.slice(0, 80),
          left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom };
      });
    const intersections = controls.flatMap((a, index) => controls.slice(index + 1)
      .filter((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)
      .map((b) => `${a.selector} intersects ${b.selector}`));
    const groupTops = [".scene-toolbar-box-row", ".scene-toolbar-background-row", ".scene-toolbar-actions-row"]
      .map((selector) => element.querySelector<HTMLElement>(selector)!.getBoundingClientRect().top);
    return { intersections, groupTops };
  });
  expect(layout.intersections).toEqual([]);
  expect(layout.groupTops.some((top) => top > layout.groupTops[0]! + 1)).toBe(true);
});

test("keeps scene placement controls reachable by page scrolling in a short window", async ({ page }) => {
  await startSession(page);
  await page.setViewportSize({ width: 1024, height: 400 });
  await openScene(page);
  await waitForSceneLayout(page);

  const topfiX = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
  await page.locator('.scene-list-row[data-target-id="topfi"]').click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(topfiX).toBeVisible();
  await page.mouse.move(800, 300);
  await page.mouse.wheel(0, 600);
  await topfiX.scrollIntoViewIfNeeded();
  await expect(topfiX).toBeInViewport();
  const scroll = await page.evaluate(() => ({
    mainTop: document.querySelector<HTMLElement>(".workspace-main")!.scrollTop,
    pageTop: document.scrollingElement?.scrollTop ?? 0,
    listOverflow: document.querySelector<HTMLElement>(".scene-list")!.scrollHeight -
      document.querySelector<HTMLElement>(".scene-list")!.clientHeight
  }));
  expect(scroll.listOverflow).toBeLessThanOrEqual(1);
  expect(Math.max(scroll.mainTop, scroll.pageTop)).toBeGreaterThan(0);
});

test("a short placement list ends with its last entry and leaves the stage height alone", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  await page.route("**/api/c/4567/alerts", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const data = await response.json() as { alerts: SceneApiAlert[] };
    await route.fulfill({ response, json: { ...data, alerts: data.alerts.slice(0, 1) } });
  });
  await startSession(page);
  sceneStateByPage.delete(page);
  await openScene(page);
  await waitForSceneLayout(page);
  await expect(page.locator(".scene-list-row")).toHaveCount(2);
  const layout = await page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    return { list: box(".scene-list"), wrap: box(".scene-stage-wrap"),
      lastRow: [...document.querySelectorAll(".scene-list-row")].at(-1)!.getBoundingClientRect().bottom };
  });
  expect(layout.list.bottom - layout.lastRow, "kein leerer Rest unter der letzten Platzierung").toBeLessThanOrEqual(12);
  expect(Math.abs(layout.list.top - layout.wrap.top), "Oberkanten bündig").toBeLessThanOrEqual(1);
  expect(layout.wrap.height, "die Bühne behält ihre Höhe").toBeCloseTo(739 - 211, 0);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 1280, height: 560 }, { width: 1519, height: 739 }]) {
  test(`the placement list scrolls with the page at ${String(viewport.width)} x ${String(viewport.height)}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    // Viele Platzierungen nur in der Antwort, damit im gemeinsamen Testkanal nichts zurückbleibt.
    await page.route("**/api/c/4567/alerts", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const data = await response.json() as { alerts: SceneApiAlert[] };
      const copies = Array.from({ length: 12 }, (_, index) => ({ ...data.alerts[0]!, id: 9001 + index,
        record_id: `copy-${String(index)}`, name: `Kopie ${String(index + 1)}` }));
      await route.fulfill({ response, json: { ...data, alerts: [...data.alerts, ...copies] } });
    });
    await startSession(page);
    // Die Kopien gibt es auf dem Server nicht, zurückzusetzen ist hier nichts.
    sceneStateByPage.delete(page);
    await openScene(page);
    await waitForSceneLayout(page);
    await expect(page.locator(".scene-list-row").filter({ hasText: "Kopie 12" })).toBeVisible();
    const layout = () => page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const list = document.querySelector<HTMLElement>(".scene-list")!;
      const stage = box("[data-scene-stage]");
      return { scrollY, savebar: innerHeight, stage: { top: stage.top, width: stage.width, height: stage.height },
        wrapHeight: box(".scene-stage-wrap").height, list: { top: box(".scene-list").top, bottom: box(".scene-list").bottom },
        lastRow: [...list.querySelectorAll(".scene-list-row")].at(-1)!.getBoundingClientRect().bottom,
        scrollers: [list, ...list.querySelectorAll("*")].filter((element) =>
          /auto|scroll|hidden/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1).length };
    });
    const start = await layout();
    expect(start.scrollers, "kein eigener Scrollbereich").toBe(0);
    expect(start.lastRow).toBeLessThanOrEqual(start.list.bottom);
    expect(start.wrapHeight, "die Bühne behält ihre Höhe").toBeCloseTo(viewport.height - 211, 0);
    expect(start.stage.width / start.stage.height).toBeCloseTo(16 / 9, 2);

    await page.evaluate(() => { window.scrollTo(0, 200); });
    const scrolled = await layout();
    expect(scrolled.scrollY).toBe(200);
    expect(start.list.top - scrolled.list.top).toBeCloseTo(200, 0);
    expect(start.stage.top - scrolled.stage.top).toBeCloseTo(200, 0);

    await page.locator("[data-scene-stage]").click({ position: { x: start.stage.width / 2, y: start.stage.height * 0.8 } });
    await expect(page.locator(".scene-list-row.is-selected")).toHaveCount(1);
    expect((await layout()).scrollY, "Auswahl in der Bühne scrollt nicht").toBe(200);

    await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); });
    const end = await layout();
    expect(end.lastRow, "letzte Platzierung über der Leiste").toBeLessThan(end.savebar);
  });
}

test("keeps scene toolbar controls clear of each other and the section tabs at 360 pixels", async ({ page }) => {
  await startSession(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await openScene(page);

  const toolbar = page.locator('[data-panel="scene"] [data-scene-toolbar]');
  await expect(toolbar).toBeVisible();
  await expect(toolbar.locator("[data-box-preset]")).toBeVisible();
  await expect(toolbar.locator("[data-obs-size]")).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "OBS-Quellgröße kopieren" })).toBeVisible();
  await expect(toolbar.locator("[data-scene-bg]")).toBeVisible();
  const copyUrl = page.locator("[data-scene-head]").getByRole("button", { name: "URL kopieren" });
  await expect(copyUrl).toBeVisible();
  const layout = await measureSceneToolbar(page);
  expect(layout, "toolbar controls stay separated and the toolbar card clears the section tabs").toEqual({
    intersections: [], toolbarIntersectsTabs: false
  });

  await chooseSceneImage(toolbar);
  await expect(toolbar.locator("[data-scene-bg-image]")).toBeVisible();
  const imageLayout = await measureSceneToolbar(page);
  expect(imageLayout.intersections, "the image selector stays separated from other toolbar controls").toEqual([]);
  await pickBackground(page, "checker");
  await expect(toolbar.locator("[data-scene-bg]")).toHaveValue("checker");

  await page.locator("[data-scene-stage]").evaluate((stage) => {
    stage.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  });
  // Die Seite scrollt als Ganzes: Der Inhalt läuft unter dem klebenden Kopf durch, der Kopf muss ihn überdecken.
  const tabsPaintAboveToolbar = await page.evaluate(() => {
    const toolbarElement = document.querySelector<HTMLElement>('[data-panel="scene"] [data-scene-toolbar]')!;
    const tab = document.querySelector<HTMLElement>(".channel-header")!;
    const toolbarBounds = toolbarElement.getBoundingClientRect();
    const tabBounds = tab.getBoundingClientRect();
    const left = Math.max(toolbarBounds.left, tabBounds.left);
    const right = Math.min(toolbarBounds.right, tabBounds.right);
    const top = Math.max(toolbarBounds.top, tabBounds.top);
    const bottom = Math.min(toolbarBounds.bottom, tabBounds.bottom);
    if (left >= right || top >= bottom) return true;
    const target = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return target?.closest(".channel-header") === tab;
  });
  expect(tabsPaintAboveToolbar, "the sticky header stays visible when the scene scrolls underneath it").toBe(true);

  await page.setViewportSize({ width: 1024, height: 740 });
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".workspace-main")!.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  await expect(toolbar.locator("[data-box-preset]")).toBeVisible();
  await expect(toolbar.locator("[data-obs-size]")).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "OBS-Quellgröße kopieren" })).toBeVisible();
  await expect(toolbar.locator("[data-scene-bg]")).toBeVisible();
  await expect(copyUrl).toBeVisible();
  const rows = await page.evaluate(() => [".scene-toolbar-box-row", ".scene-toolbar-background-row", ".scene-toolbar-actions-row"]
    .map((selector) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect())
    .map((bounds) => ({ top: bounds.top, bottom: bounds.bottom })));
  const tabletLayout = await measureSceneToolbar(page);
  expect(tabletLayout, "the toolbar rows remain separate at 1024 pixels").toEqual({
    intersections: [], toolbarIntersectsTabs: false
  });
  expect(rows[1]!.top).toBeGreaterThan(rows[0]!.bottom);
  // Die Hilfe allein bekommt keine eigene Zeile: Sie steht neben dem Hintergrund.
  expect(rows[2]!.top).toBeLessThan(rows[1]!.bottom);
});

test("stacks scene labels when alert frames share a corner", async ({ page }) => {
  await startSession(page);
  const ids = await page.evaluate(async () => {
    const response = await fetch("/api/c/4567/alerts");
    const payload = await response.json() as { alerts: Array<{
      id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown>;
    }> };
    const source = payload.alerts[0];
    if (!source) throw new Error("The e2e channel has no source alert.");
    const names = ["Label Alpha", "Label Beta", "Label Gamma"].map((name) =>
      `${name} ${Math.random().toString(36).slice(2, 6)}`);
    const created: number[] = [];
    for (const [index, name] of names.entries()) {
      const create = await fetch("/api/c/4567/alerts", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, doc: { ...source.doc, frame: { w: 1920, h: 1080, x: 8 + index,
          y: [8, 6, 7][index]!, sw: 70 } }, expected_revision: 0 })
      });
      const saved = await create.json() as { id?: number; error?: string };
      if (!create.ok || !saved.id) throw new Error(saved.error ?? `Could not create ${name}.`);
      created.push(saved.id);
    }
    return created;
  });

  await page.reload();
  await openScene(page);
  const labels = ids.map((id) => page.locator(`[data-scene-label="${String(id)}"]`));
  for (const label of labels) await expect(label).toBeVisible();
  const boxes = await Promise.all(labels.map((label) => label.boundingBox()));
  for (let left = 0; left < boxes.length; left++) {
    for (let right = left + 1; right < boxes.length; right++) {
      const a = boxes[left]!;
      const b = boxes[right]!;
      expect(a.x + a.width <= b.x || b.x + b.width <= a.x ||
        a.y + a.height <= b.y || b.y + b.height <= a.y)
        .toBe(true);
    }
  }
});

test("keeps the Topfi coordinate input focused when its placement row becomes selected", async ({ page }) => {
  await startSession(page);
  await openScene(page);

  const alertRow = page.locator('.scene-list-row[data-target-id]:not([data-target-id="topfi"])').first();
  const alertId = await alertRow.getAttribute("data-target-id");
  expect(alertId).toBeTruthy();
  await alertRow.click();
  const topfiX = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
  // Die Wertefelder gehören zum gewählten Ziel.
  await page.locator('.scene-list-row[data-target-id="topfi"]').click();
  await topfiX.click();
  await expect(topfiX).toBeFocused();

  await alertRow.click();
  const topfiRow = page.locator('.scene-list-row[data-target-id="topfi"]');
  await alertRow.focus();
  await topfiRow.focus();
  await expect(topfiRow).toBeFocused();
});

test("an arrow key sequence is one write and one question; cancelling snaps back", async ({ page }) => {
  await page.route("**/api/c/4567/status", (route) => route.fulfill({ json: { configured: {}, unconfigured: [],
    queue_size: 0, overlay_socket: { connected: true, count: 1, ready: true }, live_since: Date.now() - 60_000 } }));
  const session = await startSession(page);
  let writes = 0;
  page.on("request", (request) => { if (request.method() === "PUT" && /\/alerts\/places$/u.test(request.url())) writes += 1; });
  await page.goto(settingsPath(session));
  await openView(page, "alerts");
  await openScene(page);
  const row = page.locator("[data-scene-values], .scene-list-row[data-target-id]:not([data-target-id=topfi])").last();
  await row.focus();
  await row.press("Enter");
  const x = page.locator('[data-scene-values] [data-scene-field="x"]');
  await expect(x).toBeEnabled();
  const before = await x.inputValue();
  const dialog = page.locator("[data-live-ask]");

  for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowRight");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toBeHidden();
  await expect(x).toHaveValue(before);
  expect(writes).toBe(0);

  await row.focus();
  await row.press("Enter");
  for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowRight");
  await dialog.getByRole("button", { name: "Trotzdem speichern" }).click();
  await expect(x).toHaveValue(String(Number(before) + 2));
  await expect.poll(() => writes).toBe(1);
});
