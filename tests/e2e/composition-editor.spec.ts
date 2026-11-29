import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", { headers: { origin: "http://localhost:22175" } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: "https://localhost:22175", secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  const data = JSON.parse(body) as { settings: string };
  await page.goto(data.settings);
  await page.getByRole("tab", { name: "Alerts" }).click();
  await expect(page.locator("[data-alert-list] .alert-card").first()).toBeVisible();
});

test("composition editor supports placement, snapping, timeline, history, save, and revision conflicts", async ({ page }) => {
  await page.locator("[data-alert-create]").first().click();
  await page.locator("[data-alert-name]").fill(`E2E Layout ${Date.now().toString(36)}`);
  await page.locator('[data-add-layer="text"]').click();

  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await property("x").fill("10"); await property("x").press("Tab");
  await property("y").fill("10"); await property("y").press("Tab");
  const stage = page.locator("[data-canvas-stage]");
  const layer = page.locator('[data-canvas] [data-layer-id="layer_1"]');
  const stageBox = await stage.boundingBox();
  const layerBox = await layer.boundingBox();
  expect(stageBox).not.toBeNull(); expect(layerBox).not.toBeNull();
  await page.evaluate(() => window.scrollBy(0, -140));
  const visibleLayerBox = await layer.boundingBox();
  const visibleStageBox = await stage.boundingBox();
  const start = { x: visibleLayerBox!.x + visibleLayerBox!.width / 2, y: visibleLayerBox!.y + visibleLayerBox!.height / 2 };
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x + stageBox!.width * 0.2, start.y + stageBox!.height * 0.2, { steps: 6 });
  await page.mouse.up();
  await expect(property("x")).toHaveValue("30");
  await expect(property("y")).toHaveValue("30");
  await expect(page.locator("[data-guides] .snap-guide")).toHaveCount(0);

  const oldWidth = Number(await property("w").inputValue());
  const resizeHandle = page.locator('[data-canvas] [data-layer-id="layer_1"] [data-resize="se"]');
  const handleBox = await resizeHandle.boundingBox();
  const handleStart = { x: handleBox!.x + handleBox!.width / 2, y: handleBox!.y + handleBox!.height / 2 };
  await page.mouse.move(handleStart.x, handleStart.y); await page.mouse.down();
  await page.mouse.move(visibleStageBox!.x + visibleStageBox!.width * 0.82,
    visibleStageBox!.y + visibleStageBox!.height * 0.78, { steps: 6 });
  await page.mouse.up();
  expect(Number(await property("w").inputValue())).toBeGreaterThan(oldWidth);
  const resizedX = await property("x").inputValue();
  const resizedY = await property("y").inputValue();
  const resizedWidth = await property("w").inputValue();
  const resizedHeight = await property("h").inputValue();
  await page.locator("[data-editor-undo]").click();
  await expect(property("w")).toHaveValue(String(oldWidth));
  await page.locator("[data-editor-redo]").click();
  await expect(property("x")).toHaveValue(resizedX);
  await expect(property("y")).toHaveValue(resizedY);
  await expect(property("w")).toHaveValue(resizedWidth);
  await expect(property("h")).toHaveValue(resizedHeight);

  await page.locator('[data-add-layer="text"]').click();
  await expect(page.locator("[data-layer-list] .layer-row")).toHaveCount(2);
  await page.locator('[data-layer-list] [data-layer-id="layer_2"] [aria-label*="nach unten"]').click();
  await expect(page.locator("[data-layer-list] .layer-row").last()).toHaveAttribute("data-layer-id", "layer_2");

  const track = page.locator('[data-timeline-track="layer_2"]');
  const enter = page.locator('[data-timeline-layer="layer_2"][data-timeline-field="enter"][data-timeline-mode="delay"]');
  await track.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const trackBox = await track.boundingBox();
  const enterBox = await enter.boundingBox();
  const timelineStart = { x: enterBox!.x + enterBox!.width / 2, y: enterBox!.y + enterBox!.height / 2 };
  await page.mouse.move(timelineStart.x, timelineStart.y); await page.mouse.down();
  await page.mouse.move(trackBox!.x + trackBox!.width * 0.35, trackBox!.y + trackBox!.height / 2, { steps: 5 });
  await page.mouse.up();
  const movedDelay = Number(await property("enter.delay_ms").inputValue());
  expect(movedDelay).toBeGreaterThan(0);

  await page.locator("[data-editor-undo]").click();
  await expect(property("enter.delay_ms")).toHaveValue("0");
  await page.locator("[data-editor-redo]").click();
  await expect(property("enter.delay_ms")).toHaveValue(String(movedDelay));

  await page.locator("[data-preview-state]").selectOption("neutral");
  await page.locator("[data-editor-play]").click();
  await expect(page.locator("[data-canvas] .aw-layer")).toHaveCount(2);
  await page.locator("[data-editor-play]").click();

  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");
  const editedName = `E2E Saved ${Date.now().toString(36)}`;
  await page.locator("[data-alert-name]").fill(editedName);

  let conflictOnce = true;
  let conflictAttempts = 0;
  await page.route("**/api/c/4567/alerts/*", async (route) => {
    if (route.request().method() === "PUT" && conflictOnce) {
      conflictAttempts += 1;
      conflictOnce = false;
      await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "revision_conflict", revision: 3 }) });
    } else await route.continue();
  });
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-conflict]")).toBeVisible();
  expect(conflictAttempts).toBe(1);
  await expect(page.locator("[data-toast]")).toBeHidden();
  await page.locator("[data-editor-conflict]").getByRole("button", { name: "Neu laden" }).click();
  await expect(page.locator("[data-editor-conflict]")).toBeHidden();

  await page.locator("[data-alert-name]").fill(editedName);
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");
});

test("first visible preview is measured after layout and authenticated default media loads", async ({ page }) => {
  await page.getByRole("tab", { name: "Alerts" }).click();
  await expect(page.locator("[data-canvas-stage]")).toBeVisible();
  await expect.poll(() => page.locator("[data-canvas] .aw-layer").count()).toBeGreaterThan(0);
  const measurements = await page.evaluate(async () => {
    const stage = document.querySelector<HTMLElement>("[data-canvas-stage]")!;
    const text = [...document.querySelectorAll<HTMLElement>("[data-canvas] .aw-layer")]
      .find((layer) => Number.parseFloat(layer.style.fontSize) > 0);
    const channelId = location.pathname.split("/").at(-1);
    const response = await fetch(`/api/c/${channelId}/media`);
    const media = await response.json() as { media: Array<{ name: string; url: string }> };
    const defaults = await Promise.all(media.media.filter((item) => item.name.startsWith("Standard"))
      .map(async (item) => ({ name: item.name, status: (await fetch(item.url)).status })));
    return { height: stage.getBoundingClientRect().height, fontSize: Number.parseFloat(text?.style.fontSize ?? "0"), defaults };
  });
  expect(measurements.height).toBeGreaterThan(0);
  expect(measurements.fontSize).toBeGreaterThan(0);
  expect(Math.abs(measurements.fontSize - measurements.height * 0.09)).toBeLessThan(2);
  expect(measurements.defaults.length).toBeGreaterThan(0);
  expect(measurements.defaults.every((item) => item.status === 200)).toBe(true);
});

test("multi-step history, property focus, local validation, arrow movement, and locked layers work", async ({ page }) => {
  await page.locator("[data-alert-create]").first().click();
  await page.locator("[data-alert-name]").fill("History regression");
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  for (const type of ["text", "shape", "avatar"]) await page.locator(`[data-add-layer="${type}"]`).click();
  const count = () => page.locator("[data-layer-list] .layer-row").count();
  await expect.poll(count).toBe(3);
  await page.locator("[data-editor-undo]").click();
  await expect.poll(count).toBe(2);
  await page.locator("[data-editor-undo]").click();
  await expect.poll(count).toBe(1);
  await page.locator("[data-editor-redo]").click();
  await expect.poll(count).toBe(2);
  await page.locator("[data-editor-redo]").click();
  await expect.poll(count).toBe(3);

  await page.evaluate(() => {
    const handle = document.querySelector<HTMLElement>('[data-layer-list] [data-layer-drag-handle="layer_1"]')!;
    const target = document.querySelector<HTMLElement>('[data-layer-list] [data-layer-id="layer_3"]')!;
    const transfer = new DataTransfer();
    handle.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(page.locator("[data-layer-list] .layer-row").first()).toHaveAttribute("data-layer-id", "layer_1");

  await property("x").fill("20");
  await property("x").press("Enter");
  await expect(property("x")).toHaveValue("20");
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.property)).toBe("x");
  await property("x").fill("151");
  await property("x").press("Tab");
  await expect(property("x")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("[data-editor-notice]")).toContainText("X muss zwischen");

  const properties = page.locator("[data-properties]");
  await properties.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const scrollBefore = await properties.evaluate((element) => element.scrollTop);
  await property("duration.max_ms").fill("14000");
  await property("duration.max_ms").press("Enter");
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.dataset.property))
    .toBe("duration.max_ms");
  await expect.poll(() => properties.evaluate((element) => element.scrollTop)).toBeGreaterThanOrEqual(scrollBefore);

  await page.locator("[data-layer-list] [data-layer-action=remove]").first().click();
  await page.locator("[data-layer-list] [data-layer-action=remove]").first().click();
  const layerSelect = page.locator('[data-layer-list] [data-layer-action="select"]').last();
  await layerSelect.click();
  const before = Number(await property("x").inputValue());
  await layerSelect.press("ArrowRight");
  await expect(property("x")).toHaveValue(String(before + 0.5));
  await page.locator('[data-layer-list] [data-layer-action="lock"]').last().click();
  const lockedX = Number(await property("x").inputValue());
  const lockedLayer = page.locator("[data-canvas] .is-locked").last();
  const lockedBox = await lockedLayer.boundingBox();
  expect(lockedBox).not.toBeNull();
  await page.mouse.move(lockedBox!.x + lockedBox!.width / 2, lockedBox!.y + lockedBox!.height / 2);
  await page.mouse.down(); await page.mouse.move(lockedBox!.x + lockedBox!.width, lockedBox!.y + lockedBox!.height, { steps: 3 }); await page.mouse.up();
  await expect(property("x")).toHaveValue(String(lockedX));
});

test("duplicate main text is rejected before save and editor-only visibility or lock is not dirty", async ({ page }) => {
  await page.locator("[data-alert-create]").first().click();
  await page.locator("[data-alert-name]").fill("Main text validation");
  await page.locator('[data-add-layer="text"]').click();
  await page.locator('[data-properties] [data-property="role-main"]').check();
  await page.locator('[data-add-layer="text"]').click();
  await page.locator('[data-properties] [data-property="role-main"]').check();
  let creates = 0;
  await page.route("**/api/c/4567/alerts", async (route) => {
    if (route.request().method() === "POST") creates += 1;
    await route.continue();
  });
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("Nur eine Textebene darf als Haupttext markiert sein.");
  expect(creates).toBe(0);

  await page.locator('[data-properties] [data-property="role-main"]').uncheck();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");
  await page.locator('[data-layer-list] [data-layer-action="visibility"]').first().click();
  await page.locator('[data-layer-list] [data-layer-action="lock"]').first().click();
  await expect(page.locator("[data-page-save]")).toBeDisabled();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
});

test("timeline zoom, exit window, and TTS start marker follow the resolved timing", async ({ page }) => {
  await page.locator("[data-alert-create]").first().click();
  await page.locator('[data-add-layer="text"]').click();
  const sound = page.locator('[data-properties] [data-property="sound_media_id"]');
  await sound.selectOption("2");
  await page.locator('[data-properties] [data-property="tts.enabled"]').check();
  const tts = page.locator("[data-timeline] .timeline-tts");
  await expect(tts).toHaveAttribute("aria-label", "TTS-Start 600 Millisekunden");
  await expect(tts).toHaveAttribute("style", /left:\s*2%/u);
  const exit = page.locator('[data-timeline-field="exit"][data-timeline-mode="delay"]');
  await expect(exit).toHaveAttribute("style", /left:\s*(?!0(?:\.0+)?%)/u);
  await page.locator("[data-timeline-zoom]").fill("100");
  await expect(page.locator("[data-timeline-zoom-label]")).toHaveText("100%");
  await expect(tts).toHaveAttribute("style", /left:\s*4%/u);
});

test("snapping exposes exact guides, Alt bypasses them, and far drags clamp geometry", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 1200 });
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await page.locator("[data-alert-create]").first().click();
  await page.locator('[data-add-layer="text"]').click();
  await property("y").fill("10"); await property("y").press("Enter");
  const stage = page.locator("[data-canvas-stage]");
  const stageBox = (await stage.boundingBox())!;
  const handle = page.locator('[data-canvas] [data-layer-id="layer_1"] [data-resize="e"]');
  const dragEdge = async (alt: boolean) => {
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    if (alt) await page.keyboard.down("Alt");
    await page.mouse.move(x + stageBox.width * 0.005, y, { steps: 4 });
    if (!alt) {
      const guide = page.locator("[data-guides] .snap-guide-x");
      await expect(guide).toHaveCount(1);
      await expect(guide).toHaveAttribute("style", /left:\s*50%/u);
    } else await expect(page.locator("[data-guides] .snap-guide")).toHaveCount(0);
    await page.mouse.up();
    if (alt) await page.keyboard.up("Alt");
  };
  await dragEdge(false);
  await expect(property("x")).toHaveValue("10");
  await expect(property("w")).toHaveValue("40");
  await dragEdge(true);
  await expect(property("x")).toHaveValue("10");
  expect(Number(await property("w").inputValue())).toBeCloseTo(40.5, 1);

  const layer = page.locator('[data-canvas] [data-layer-id="layer_1"]');
  await layer.scrollIntoViewIfNeeded();
  const box = (await layer.boundingBox())!;
  const dragStart = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(dragStart.x, dragStart.y); await page.mouse.down();
  await page.mouse.move(dragStart.x + stageBox.width * 1.4, dragStart.y, { steps: 5 }); await page.mouse.up();
  await expect(property("x")).toHaveValue("150");
});

test("edits made while an alert save is pending remain dirty in the editor", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await page.locator("[data-alert-create]").first().click();
  await page.locator("[data-alert-name]").fill("Pending save");
  await page.locator('[data-add-layer="text"]').click();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");

  let releaseRequest: (() => void) | undefined;
  await page.route("**/api/c/4567/alerts/*", async (route) => {
    if (route.request().method() === "PUT") {
      await new Promise<void>((resolve) => { releaseRequest = resolve; });
    }
    await route.continue();
  });
  await page.locator("[data-alert-name]").fill("Submitted name");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("Speichere");
  await property("text").fill("Edited during request");
  releaseRequest?.();
  await expect(page.locator("[data-editor-notice]")).toContainText("Weitere Änderungen sind noch ungespeichert.");
  await expect(property("text")).toHaveValue("Edited during request");
  await expect(page.locator("[data-page-save]")).toBeEnabled();
});

test("editor preview and live overlay render the saved composition with matching rectangles", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await page.locator("[data-alert-create]").first().click();
  await page.locator("[data-alert-name]").fill("Renderer parity");
  await page.locator('[data-add-layer="shape"]').click();
  await page.locator('[data-add-layer="text"]').click();
  await property("text").fill("Parity marker");
  await page.locator("[data-preview-type]").selectOption("alertwerk.test");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");
  await page.getByRole("tab", { name: "Regeln" }).click();
  const alertId = Number(await page.locator("[data-alert-list] [data-alert-id]").first().getAttribute("data-alert-id"));
  await expect(page.locator(`#alert-id option[value="${String(alertId)}"]`)).toBeAttached();
  const setup = await page.evaluate(async ({ targetAlertId }) => {
    const ruleResponse = await fetch("/api/c/4567/rules", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.test", name: "Renderer parity rule", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "alert", alert_id: targetAlertId }], choices: [], expected_revision: 0 })
    });
    const rule = await ruleResponse.json() as { id: number; error?: string };
    const linksResponse = await fetch("/api/c/4567/links");
    const links = await linksResponse.json() as { links?: { overlay?: string }; error?: string };
    return { rule, overlay: links.links?.overlay ?? null, ruleStatus: ruleResponse.status };
  }, { targetAlertId: alertId });
  expect(setup.ruleStatus).toBe(201);
  expect(setup.rule.id).toBeGreaterThan(0);
  expect(setup.overlay).toBeTruthy();

  const overlay = await page.context().newPage();
  await overlay.goto(setup.overlay!);
  await page.waitForTimeout(200);
  const testEvent = await page.evaluate(async ({ ruleId }) => {
    const response = await fetch("/api/c/4567/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "alertwerk.test", force_rule_id: ruleId, run_fx: false })
    });
    return { status: response.status, body: await response.json() as { accepted?: boolean; error?: string } };
  }, { ruleId: setup.rule.id });
  expect(testEvent.status).toBe(202);
  await expect(overlay.locator("#canvas [data-layer-id]")).toHaveCount(2);
  await expect(overlay.locator("#canvas")).toContainText("Parity marker");

  const editorRects = await page.locator("[data-canvas]").evaluate((canvas) =>
    [...canvas.querySelectorAll<HTMLElement>(".aw-layer")].map((layer) => ({
      id: layer.dataset.layerId, left: layer.style.left, top: layer.style.top,
      width: layer.style.width, height: layer.style.height
    })));
  const overlayRects = await overlay.locator("#canvas").evaluate((canvas) =>
    [...canvas.querySelectorAll<HTMLElement>(".aw-layer")].map((layer) => ({
      id: layer.dataset.layerId, left: layer.style.left, top: layer.style.top,
      width: layer.style.width, height: layer.style.height
    })));
  expect(overlayRects).toEqual(editorRects);
  await overlay.close();
});

test("unsaved new alerts are protected when changing alerts or leaving the editor", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.locator("[data-alert-create]").first().click();
  await page.locator("[data-alert-name]").fill("Unsaved draft");
  await page.locator('[data-add-layer="text"]').click();
  await page.locator("[data-alert-list] [data-alert-id]").first().click();
  await expect(page.locator("[data-alert-name]")).toHaveValue("Unsaved draft");
  await page.getByRole("tab", { name: "Regeln" }).click();
  await expect(page.locator("[data-panel=alerts]")).toBeVisible();
  expect(dialogs).toHaveLength(2);
  expect(dialogs.every((message) => message.includes("ungespeicherte Änderungen"))).toBe(true);
});

test("shape layers, avatar rings, Baukasten presets, and starter compositions work in the editor", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);

  await page.locator('[data-add-layer="shape"]').click();
  await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toContainText("shape");
  const shapeRow = page.locator("[data-layer-list] .layer-row.is-selected");
  const shapeId = await shapeRow.getAttribute("data-layer-id");
  await property("shape").selectOption("rounded");
  await property("radius_pct").fill("18");
  await property("shape").selectOption("pill");
  await property("fill.mode").selectOption("gradient");
  await property("fill.gradient.from").fill("#17181bcc");
  await property("fill.gradient.to").fill("#e9a23b");
  await property("fill.gradient.angle").fill("135");
  await property("border.enabled").check();
  await property("border.width_pct").fill("0.5");
  await property("glow.enabled").check();
  await property("glow.blur_pct").fill("2");
  await expect(page.locator(`[data-canvas] [data-layer-id="${shapeId}"]`)).toHaveCSS("border-radius", "9999px");
  await expect(page.locator(`[data-canvas] [data-layer-id="${shapeId}"]`)).toHaveCSS("border-style", "solid");
  await expect(page.locator(`[data-canvas] [data-layer-id="${shapeId}"]`)).toHaveCSS("box-shadow", /rgba?\(233, 162, 59/i);
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");

  await page.locator('[data-add-layer="avatar"]').click();
  await property("ring.enabled").check();
  const avatarId = await page.locator("[data-layer-list] .layer-row.is-selected").getAttribute("data-layer-id");
  await expect(page.locator(`[data-canvas] [data-layer-id="${avatarId}"]`)).toHaveCSS("border-style", "solid");
  await expect(property("ring.width_pct")).toHaveValue("0.6");

  await page.locator("[data-editor-preset]").selectOption("text_title");
  await page.locator("[data-preset-insert]").click();
  await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toContainText("Titel · text");
  await page.locator("[data-editor-preset]").selectOption("text_name");
  await page.locator("[data-preset-insert]").click();
  await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toContainText("Name · text");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");
  await page.locator("[data-editor-preset]").selectOption("slide_up");
  await page.locator("[data-preset-insert]").click();
  await expect(property("enter.type")).toHaveValue("slide");
  await expect(property("enter.from")).toHaveValue("bottom");
  await page.locator("[data-editor-preset]").selectOption("shape_accent");
  await page.locator("[data-preset-insert]").click();
  await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toContainText("shape");
  await page.locator("[data-editor-preset]").selectOption("avatar_light");
  await page.locator("[data-preset-insert]").click();
  await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toContainText("avatar");
  await page.locator("[data-editor-preset]").selectOption("speech_pulse");
  await page.locator("[data-preset-insert]").click();
  await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toContainText("speaking");

  await page.locator("[data-starter-composition]").selectOption("raid");
  await page.locator("[data-starter-import]").click();
  await expect(page.locator("[data-preview-type]")).toHaveValue("channel.raid");
  const raidLayerText = await page.locator("[data-layer-list] .layer-row").allTextContents();
  expect(raidLayerText.join(" ")).toContain("shape");
  expect(raidLayerText.join(" ")).toContain("avatar");
  expect(raidLayerText.join(" ")).toContain("text");
  expect(raidLayerText.join(" ")).toContain("speaking");
  expect(raidLayerText.join(" ")).not.toContain("image");
  expect(raidLayerText.join(" ")).not.toContain("video");
  await page.locator("[data-preview-state]").selectOption("neutral");
  await expect(page.locator('[data-canvas] [data-layer-id="avatar"]')).toHaveCount(0);
  await expect(page.locator('[data-canvas] [data-layer-id="panel"]')).toBeVisible();

  await page.locator("[data-starter-composition]").selectOption("sub");
  await page.locator("[data-starter-import]").click();
  await expect(page.locator("[data-preview-type]")).toHaveValue("channel.subscribe");
  await page.locator('[data-layer-list] [data-layer-id="title"] .layer-select').click();
  await expect(property("text")).toHaveValue("NEUER SUB");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");
});

test("changing a rectangular shape to rounded adds its default radius before saving", async ({ page }) => {
  const property = (name: string) => page.locator(`[data-properties] [data-property="${name}"]`);
  await page.locator("[data-editor-preset]").selectOption("shape_edge");
  await page.locator("[data-preset-insert]").click();
  await expect(property("shape")).toHaveValue("rect");
  await property("shape").selectOption("rounded");
  await expect(property("radius_pct")).toHaveValue("8");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");
});
