import { Buffer } from "node:buffer";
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
  await expect(page.locator("[data-current-section]")).toHaveText("Regel bearbeiten");
});

test("settings navigation, media, lists, alert-box sizing, and fixed save controls", async ({ page }) => {
  await expect(page.locator("[role=tab]")).toHaveCount(7);
  const savebar = page.locator(".savebar");
  const saveBefore = await savebar.boundingBox();

  const alertsTab = page.getByRole("tab", { name: "Alerts" });
  await alertsTab.click();
  await alertsTab.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Listen" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Listen" }).press("ArrowLeft");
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
  await expect(uploadedMedia.locator("xpath=..")).toContainText("image");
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
  await expect(page.locator("[data-alert-list] .alert-card").first()).toBeVisible();
  await page.locator("[data-box-preset]").scrollIntoViewIfNeeded();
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
  await expect(page.locator("[data-editor-notice]")).toContainText("zwischen 200 und 4096");
  await page.locator("[data-box-width]").fill(String(customWidth));
  await page.locator("[data-box-height]").fill(String(customHeight));
  await page.locator("[data-box-height]").press("Tab");
  await expect(page.locator("[data-obs-size]")).toHaveText(`${customWidth} × ${customHeight} px`);
  await expect(page.locator("[data-page-save]")).toBeEnabled();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-editor-notice]")).toContainText("gespeichert");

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

test("the saved default voice is used for newly created alerts", async ({ page }) => {
  await page.getByRole("tab", { name: "Stimme" }).click();
  await page.locator("[data-default-voice]").selectOption("de-DE-Neural2-C");
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-toast]")).toContainText("Änderungen gespeichert.");
  await page.getByRole("tab", { name: "Alerts" }).click();
  await page.locator("[data-alert-create]").first().click();
  await page.locator('[data-add-layer="text"]').click();
  await page.locator('[data-properties] [data-property="tts.enabled"]').check();
  await expect(page.locator('[data-properties] [data-property="tts.voice"]')).toHaveValue("de-DE-Neural2-C");
});
