import { openView } from "./navigation";
import { expect, test } from "./fixtures";
import type { AlertDocument, VideoLayer } from "../../src/shared/types";
import { recordWebm } from "./recorded-video";
import { saveScene } from "./scene-controls";
import {
  call,
  createAlert,
  createdByPage,
  ensureLayerMenu,
  expectInsideClip,
  expectSixtySecondPlayback,
  findEvent,
  finishedOk,
  frameSlack,
  openOverlay,
  playedOnce,
  probe,
  registerZuschnittHooks,
  sendTest,
  shown,
  sixtySecondAlert,
  slowSeek,
  trimMedia,
  uniqueName,
  uploadMedia,
  videoAlertDoc,
  videoLayerOf
} from "./zuschnitt-helpers";

/*
 * Abnahmen für das Zuschneiden von Videos gegen den echten Worker: Szene, Frist, Warteschlange und Alarme kommen vom
 * Server, nichts davon ist für den Test verkürzt. Der Browser bekommt höchstens eine langsamere Medienleitung.
 */

registerZuschnittHooks();

test("Ganzer Weg: hochladen, in die Medienliste, zuschneiden, auslösen", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  const name = `weg-${Date.now().toString(36)}.webm`;

  // Hochladen über die Mediathek.
  await openView(page, "media");
  const { body } = await recordWebm(page);
  await page.locator("[data-media-upload]").setInputFiles({ name, mimeType: "video/webm", buffer: body });
  await expect(page.locator("[data-media-status]")).toHaveText("Medium hochgeladen.");
  const uploaded = (await call<{ media: Array<{ id: number; name: string; duration_ms: number | null }> }>(page, "GET", "/media"))
    .body.media.find((item) => item.name === name)!;
  createdByPage.get(page)!.media.push(uploaded.id);

  // Neuer Alert mit einer Video-Ebene, die das Video aus ihrer Medienliste zeigt und wiederholt.
  await openView(page, "alerts");
  await page.locator("[data-alert-create]").click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  const alertName = uniqueName("Ganzer Weg");
  await page.locator("[data-alert-name]").fill(alertName);
  await ensureLayerMenu(page);
  await page.locator('[data-add-layer="video"]').click();
  const checklist = page.locator("[data-properties] [data-media-checklist]");
  await checklist.locator(`[data-media-option="${String(uploaded.id)}"]`).check();
  await page.locator('[data-properties] [data-property="loop"]').check();
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
  const alerts = (await call<{ alerts: Array<{ id: number; name: string; doc: AlertDocument }> }>(page, "GET", "/alerts")).body.alerts;
  const alert = alerts.find((item) => item.name === alertName)!;
  createdByPage.get(page)!.alerts.push(alert.id);
  const listLayer = alert.doc.layers.find((layer) => layer.type === "video") as VideoLayer;
  // Mit nur einem angehakten Eintrag speichert der Editor ihn als Medium der Ebene.
  expect(listLayer.media_list?.ids ?? [listLayer.media_id]).toContain(uploaded.id);
  expect(listLayer.loop).toBe(true);

  // Zuschneiden über den Dialog aus der Medienliste.
  await checklist.getByRole("button", { name: `${name}: Zuschnitt und Ton` }).click();
  const dialog = page.getByRole("dialog", { name: "Zuschnitt und Ton" });
  await dialog.getByRole("spinbutton", { name: "Start bei" }).fill("0.3");
  await dialog.getByRole("spinbutton", { name: "Ende bei" }).fill("1.3");
  // Lautstärke: per Tastatur, sofort am Video des Dialogs, und der Dialog braucht auch damit keinen eigenen Scroll.
  const slider = dialog.getByRole("slider", { name: "Lautstärke" });
  await slider.fill("51");
  await slider.press("ArrowLeft");
  await expect(slider).toHaveValue("50");
  expect(await dialog.locator("video").evaluate((video: HTMLVideoElement) => [video.volume, video.muted])).toEqual([0.5, false]);
  expect(await dialog.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Zuschnitt und Ton gespeichert.");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");

  // Ein neuer Alert liegt nirgends: in die Szene legen und zurück in den Editor.
  await page.getByRole("button", { name: "Zu den Szenen", exact: true }).click();
  await page.getByRole("dialog").locator(`[data-add-target="${String(alert.id)}"]`).click();
  await saveScene(page);
  await page.locator(`[data-scene-open="${String(alert.id)}"]`).click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await expect(page.locator("[data-editor-nowhere]")).toHaveCount(0);

  // Auslösen mit „Test senden“: Das Overlay zeigt nur den Ausschnitt.
  const overlay = await openOverlay(page);
  await page.locator("[data-editor-test-send]").click();
  await expect(page.locator("[data-toast]")).toContainText("Test gesendet.");
  let seq = 0;
  await expect.poll(async () => {
    const message = (await probe(overlay)).socket.find((entry) => entry.dir === "in" && entry.value.t === "alert");
    seq = message ? Number(message.value.id) : 0;
    return seq;
  }, { timeout: 10_000 }).toBeGreaterThan(0);
  const played = await playedOnce(overlay, seq, 15_000);
  expect(videoLayerOf(played.alert).media?.trim).toEqual({ start_ms: 300, end_ms: 1_300 });
  // Alert 80 % mal Video 50 %; der Alert selbst bleibt bei 80 %.
  expect(videoLayerOf(played.alert).media?.volume).toBe(0.5);
  expect(played.alert.scene.volume).toBe(0.8);
  expectInsideClip(played.frames, 0.3, 1.3);
  const overlayShown = shown(played.frames);
  expect(overlayShown[0]!.time).toBeLessThan(0.3 + frameSlack);
  // Vier Sekunden bei 1 s Ausschnitt: mehrmals zurück an den Start.
  expect(overlayShown.filter((frame, index) => index > 0 && frame.time < overlayShown[index - 1]!.time - 0.5).length)
    .toBeGreaterThanOrEqual(2);
  await finishedOk(page, seq);

  // Die Editor-Vorschau zeigt denselben Ausschnitt.
  const canvasVideo = page.locator("[data-canvas] video");
  await expect(canvasVideo).toHaveAttribute("data-trim-start-ms", "300");
  await expect(canvasVideo).toHaveAttribute("data-trim-end-ms", "1300");
  expect(await canvasVideo.evaluate((video: HTMLVideoElement) => video.volume)).toBeCloseTo(0.4);
  await page.evaluate(() => {
    const samples: Array<{ time: number; visible: boolean }> = [];
    (window as unknown as { previewSamples: typeof samples }).previewSamples = samples;
    const sample = (): void => {
      const video = document.querySelector<HTMLVideoElement>("[data-canvas] video");
      if (video) samples.push({ time: video.currentTime, visible: getComputedStyle(video).visibility === "visible" });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    document.querySelector<HTMLButtonElement>("[data-editor-play]")!.click();
  });
  await expect(page.locator("[data-editor-play]")).not.toHaveText("Abspielen");
  await expect(page.locator("[data-editor-play]")).toHaveText("Abspielen", { timeout: 10_000 });
  const preview = await page.evaluate(() =>
    (window as unknown as { previewSamples: Array<{ time: number; visible: boolean }> }).previewSamples);
  const previewShown = preview.filter((item) => item.visible);
  expect(previewShown.length).toBeGreaterThan(10);
  for (const item of previewShown) {
    expect(item.time).toBeGreaterThanOrEqual(0.3 - frameSlack);
    expect(item.time).toBeLessThanOrEqual(1.3 + frameSlack);
  }
  expect(previewShown.filter((item, index) => index > 0 && item.time < previewShown[index - 1]!.time - 0.5).length)
    .toBeGreaterThanOrEqual(2);
});

test("Versionswechsel: alte Seite ungeschnitten, neue zugeschnitten, Replay und R-LOOP", async ({ page }) => {
  test.setTimeout(120_000);
  const recorded = await recordWebm(page);
  const video = await uploadMedia(page, "e2e-wechsel.webm", "video/webm", recorded.body, recorded.durationMs);
  await trimMedia(page, video.id, 300, 1_300);
  const exact = (minMs: number): AlertDocument["duration"] => ({ mode: "media", min_ms: minMs, max_ms: 30_000, exact: true });
  const plain = await createAlert(page, videoAlertDoc(video.id, { loop: false, duration: exact(1_000) }));
  const looping = await createAlert(page, videoAlertDoc(video.id, { loop: true, duration: exact(3_000) }));
  const fileS = recorded.durationMs / 1000;

  // Alte Seite: ihr `hello` hat keine `caps`.
  let overlay = await openOverlay(page, { withoutCaps: true });
  expect((await probe(overlay)).socket.find((entry) => entry.value.t === "hello")?.value.caps).toBeUndefined();
  const first = await findEvent(page, await sendTest(page, plain)).then((item) => item!);
  const oldPlay = await playedOnce(overlay, first.seq, 15_000);
  expect(videoLayerOf(oldPlay.alert).media?.trim).toBeUndefined();
  expect(oldPlay.alert.scene.visible_ms).toBe(recorded.durationMs);
  expect(shown(oldPlay.frames)[0]!.time).toBeLessThan(0.1);
  expect(Math.max(...shown(oldPlay.frames).map((frame) => frame.time))).toBeGreaterThan(fileS - 0.15);
  await finishedOk(page, first.seq);

  // Das Dashboard weist auf die veraltete Seite hin.
  await page.reload();
  await expect(page.locator("[data-shell-status]")).toHaveText("Overlay veraltet");

  // Replay auf der alten Seite: ungeschnitten.
  const replayOld = await call<{ seq: number }>(page, "POST", `/events/${String(first.seq)}/replay`, {});
  expect(replayOld.status).toBe(202);
  const replayOldPlay = await playedOnce(overlay, replayOld.body.seq, 15_000);
  expect(videoLayerOf(replayOldPlay.alert).media?.trim).toBeUndefined();
  expect(replayOldPlay.alert.scene.visible_ms).toBe(recorded.durationMs);
  expect(shown(replayOldPlay.frames)[0]!.time).toBeLessThan(0.1);

  // R-LOOP auf der alten Seite: kurzes Video mit „wiederholen“ läuft so lange wie „Bilder und GIFs zeigen“.
  const loopOld = await findEvent(page, await sendTest(page, looping)).then((item) => item!);
  const loopOldPlay = await playedOnce(overlay, loopOld.seq, 15_000);
  expect(loopOldPlay.alert.scene.visible_ms).toBe(3_000);

  // Neu laden: Die Seite meldet `trim`, der Hinweis verschwindet.
  await overlay.close();
  overlay = await openOverlay(page);
  expect((await probe(overlay)).socket.find((entry) => entry.value.t === "hello")?.value.caps).toEqual(["trim", "after_voice", "voice_parts", "widgets", "text_image", "volume", "web_page"]);
  await expect.poll(async () => (await call<{ overlay_socket: { trim_outdated: boolean } }>(page, "GET", "/status"))
    .body.overlay_socket.trim_outdated).toBe(false);
  await page.reload();
  await expect(page.locator("[data-current-section]")).toBeVisible();
  await expect(page.locator("[data-overlay-warning]")).toHaveCount(0);

  const second = await findEvent(page, await sendTest(page, plain)).then((item) => item!);
  const newPlay = await playedOnce(overlay, second.seq, 15_000);
  expect(videoLayerOf(newPlay.alert).media?.trim).toEqual({ start_ms: 300, end_ms: 1_300 });
  expect(newPlay.alert.scene.visible_ms).toBe(1_000);
  expectInsideClip(newPlay.frames, 0.3, 1.3);

  // Replay des ersten Ereignisses auf der neuen Seite: mit dem gespeicherten Ausschnitt.
  const replayNew = await call<{ seq: number }>(page, "POST", `/events/${String(first.seq)}/replay`, {});
  expect(replayNew.status).toBe(202);
  const replayNewPlay = await playedOnce(overlay, replayNew.body.seq, 15_000);
  expect(videoLayerOf(replayNewPlay.alert).media?.trim).toEqual({ start_ms: 300, end_ms: 1_300 });
  expect(replayNewPlay.alert.scene.visible_ms).toBe(1_000);
  expectInsideClip(replayNewPlay.frames, 0.3, 1.3);

  // R-LOOP auf der neuen Seite: gleich lang wie auf der alten.
  const loopNew = await findEvent(page, await sendTest(page, looping)).then((item) => item!);
  const loopNewPlay = await playedOnce(overlay, loopNew.seq, 15_000);
  expect(loopNewPlay.alert.scene.visible_ms).toBe(3_000);
  expect(loopNewPlay.alert.deadline_ms).toBe(loopOldPlay.alert.deadline_ms);
  const span = (entry: typeof loopOldPlay) => entry.done!.at - entry.started!;
  expect(Math.abs(span(loopNewPlay) - span(loopOldPlay))).toBeLessThan(400);
  expectInsideClip(loopNewPlay.frames, 0.3, 1.3);
  for (const seq of [second.seq, replayOld.body.seq, replayNew.body.seq, loopOld.seq, loopNew.seq]) await finishedOk(page, seq);
});

test("Langsamer Sprung bei fester Dauer 60 s: 56 s sichtbar, done regulär", async ({ page }) => {
  test.setTimeout(150_000);
  const { recorded, video, alertId } = await sixtySecondAlert(page, false);
  const seek = slowSeek(recorded.body, 1_200);
  const overlay = await openOverlay(page);
  await overlay.route((url) => url.pathname === video.url, seek.handler);
  const event = await findEvent(page, await sendTest(page, alertId)).then((item) => item!);
  const played = await playedOnce(overlay, event.seq, 75_000);
  expectSixtySecondPlayback(played, seek.releasedAt(), recorded.durationMs / 1000);
  await finishedOk(page, event.seq);
});

test("Langsamer Sprung bei fester Dauer 60 s mit überlangem Begleitton: Ton endet, done vor 60 s", async ({ page }) => {
  test.setTimeout(150_000);
  const { recorded, video, alertId } = await sixtySecondAlert(page, true);
  const seek = slowSeek(recorded.body, 1_200);
  const overlay = await openOverlay(page);
  await overlay.route((url) => url.pathname === video.url, seek.handler);
  const event = await findEvent(page, await sendTest(page, alertId)).then((item) => item!);
  const played = await playedOnce(overlay, event.seq, 75_000);
  expect(played.alert.scene.audio_end_ms).toBe(56_000);
  expect(played.alert.scene.sound?.ms).toBeUndefined();
  expectSixtySecondPlayback(played, seek.releasedAt(), recorded.durationMs / 1000);
  // Der Ton lief wirklich und wurde am Ende des Budgets beendet, nicht erst mit der Datei nach 70 s.
  const [sound] = (await probe(overlay)).audio;
  expect(sound).toBeDefined();
  expect(sound!.paused).toBe(true);
  expect(sound!.time).toBeGreaterThan(54);
  expect(sound!.time).toBeLessThan(57.5);
  await finishedOk(page, event.seq);
});
