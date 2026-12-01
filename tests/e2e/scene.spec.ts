import { expect, test, type Page } from "@playwright/test";
import { settingsPath, type E2ESession } from "./session";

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
  return JSON.parse(body) as E2ESession;
}

async function prepareRaid(page: Page, alertId: number): Promise<{ overlay: string; stage: string; ruleId: number }> {
  const setup = await page.evaluate(async (id) => {
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.raid", name: `Szene Placement ${Math.random().toString(36).slice(2, 8)}`,
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "alert", alert_id: id }], choices: [], expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id?: number; error?: string };
    const linksResponse = await fetch("/api/c/4567/links");
    const links = await linksResponse.json() as { links?: { overlay?: string; stage?: string } };
    if (ruleResponse.status !== 201 || !rule.id || !links.links?.overlay || !links.links.stage) {
      return { status: ruleResponse.status, error: rule.error ?? "missing link", overlay: "", stage: "", ruleId: 0 };
    }
    return { status: ruleResponse.status, error: "", overlay: links.links.overlay, stage: links.links.stage, ruleId: rule.id };
  }, alertId);
  expect(setup.status, setup.error).toBe(201);
  expect(setup.overlay).toBeTruthy();
  expect(setup.stage).toBeTruthy();

  return { overlay: setup.overlay, stage: setup.stage, ruleId: setup.ruleId };
}

async function triggerRaid(page: Page, ruleId: number): Promise<void> {
  const sent = await page.evaluate(async (id) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "channel.raid", force_rule_id: id,
        fields: { broadcaster_user_id: "4567", broadcaster_user_login: "alertwerk_demo", broadcaster_user_name: "Alertwerk Kanal",
          to_broadcaster_user_id: "4567", to_broadcaster_user_login: "alertwerk_demo", to_broadcaster_user_name: "Alertwerk Kanal",
          from_broadcaster_user_id: "301", from_broadcaster_user_login: "mara_morgen", from_broadcaster_user_name: "Mara", viewers: 24 }, run_fx: false })
    });
    return { status: response.status, body: await response.json() as { error?: string } };
  }, ruleId);
  expect(sent.status, sent.body.error).toBe(202);
}

test("saves alert and Topfi placements, then renders the persisted scene in Stage and Overlay", async ({ page }) => {
  const session = await startSession(page);
  await page.goto(settingsPath(session));
  await page.locator('[role="tab"][data-section="alerts"]').click();
  const alerts = await page.evaluate(async () => fetch("/api/c/4567/alerts").then((response) => response.json()) as Promise<{
    alerts: Array<{ id: number; name: string; doc: { layers: Array<{ id: string }> } }>;
  }>);
  const alert = alerts.alerts.find((item) => item.name === "Raid") ?? alerts.alerts[0];
  expect(alert).toBeTruthy();

  await page.locator('[data-alert-view="scene"]').click();
  await expect(page.locator(`[data-scene-alert="${String(alert!.id)}"]`)).toBeVisible();
  const alertX = page.locator(`[data-scene-field="x"][data-scene-id="${String(alert!.id)}"]`);
  const alertWidth = page.locator(`[data-scene-field="width"][data-scene-id="${String(alert!.id)}"]`);
  const topfiX = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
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
  await topfiX.fill("50");
  await topfiX.press("Tab");
  await expect.poll(() => page.evaluate(async () => {
    const response = await fetch("/api/c/4567/topfi");
    const saved = await response.json() as { scene_place?: { x: number } };
    return saved.scene_place?.x;
  })).toBe(50);

  await page.reload();
  await page.locator('[role="tab"][data-section="alerts"]').click();
  await page.locator('[data-alert-view="scene"]').click();
  const savedAlertX = page.locator(`[data-scene-field="x"][data-scene-id="${String(alert!.id)}"]`);
  const savedAlertWidth = page.locator(`[data-scene-field="width"][data-scene-id="${String(alert!.id)}"]`);
  const savedTopfiX = page.locator('[data-scene-field="x"][data-scene-id="topfi"]');
  await expect(savedAlertX).toHaveValue("18");
  await expect(savedAlertWidth).toHaveValue("70");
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

  const links = await prepareRaid(page, alert!.id);
  const overlay = await page.context().newPage();
  await overlay.goto(links.overlay);
  await overlay.waitForTimeout(200);
  await triggerRaid(page, links.ruleId);
  await expect.poll(() => overlay.locator("#canvas .aw-layer").count(), { timeout: 15_000 }).toBeGreaterThan(0);
  const overlayPlacement = await overlay.locator("#canvas").evaluate((canvas) => {
    const root = document.querySelector<HTMLElement>("#root")!;
    const rootRect = root.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    return { x: (canvasRect.left - rootRect.left) / rootRect.width, width: canvasRect.width / rootRect.width };
  });
  expect(overlayPlacement.x).toBeCloseTo(0.18, 2);
  expect(overlayPlacement.width).toBeCloseTo(0.7, 2);

  const stage = await page.context().newPage();
  await stage.goto(links.stage);
  await expect(stage.locator("#stage-canvas")).toBeVisible();
  const stageFrame = stage.locator("#topfi");
  if (await stageFrame.count()) {
    const src = new URL(await stageFrame.getAttribute("src") ?? "");
    expect(src.hash).toContain("topfiX=960");
  }
  await stage.close();
  await overlay.close();
});
