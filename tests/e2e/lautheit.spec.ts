import { Buffer } from "node:buffer";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openView } from "./navigation";
import { call, createdByPage, registerZuschnittHooks, uniqueName, uploadMedia } from "./zuschnitt-helpers";

/**
 * Lautheit von Videos (#313) am echten Browser: dekodieren, messen, Vorschlag übernehmen, speichern. Die Videos entstehen
 * im Test aus Farbfläche und Sinuston, damit keine Mediendatei im Repo liegt.
 */
registerZuschnittHooks();

/** MediaRecorder schreibt keine Länge in den Kopf, ohne die nichts gemessen wird: hier kommt sie ins Element „Info“. */
function withDuration(webm: Buffer, ms: number): Buffer {
  const info = webm.indexOf(Buffer.from([0x15, 0x49, 0xa9, 0x66]));
  expect(info).toBeGreaterThan(0);
  const first = webm[info + 4]!;
  const width = Math.clz32(first) - 23;
  let size = first & (0xff >> width);
  for (let i = 1; i < width; i++) size = size * 256 + webm[info + 4 + i]!;
  const duration = Buffer.alloc(11);
  duration.writeUInt16BE(0x4489, 0);
  duration[2] = 0x88;
  duration.writeDoubleBE(ms, 3);
  const content = Buffer.concat([webm.subarray(info + 4 + width, info + 4 + width + size), duration]);
  const length = Buffer.from([0x40 | content.length >> 8, content.length & 255]);
  return Buffer.concat([webm.subarray(0, info + 4), length, content, webm.subarray(info + 4 + width + size)]);
}

/** WebM mit VP8 und, mit `level` (Amplitude 0..1), einem Ton in Opus. */
async function recordClip(page: Page, level: number | null): Promise<Buffer> {
  const base64 = await page.evaluate(async (amplitude) => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const context = canvas.getContext("2d")!;
    const stream = canvas.captureStream(30);
    const audio = new AudioContext();
    if (amplitude !== null) {
      await audio.resume();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      const sink = audio.createMediaStreamDestination();
      tone.frequency.value = 1_000;
      gain.gain.value = amplitude;
      tone.connect(gain).connect(sink);
      tone.start();
      stream.addTrack(sink.stream.getAudioTracks()[0]!);
    }
    const recorder = new MediaRecorder(stream,
      { mimeType: amplitude === null ? "video/webm;codecs=vp8" : "video/webm;codecs=vp8,opus" });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((done) => { recorder.onstop = done; });
    recorder.start();
    const startedAt = performance.now();
    while (performance.now() - startedAt < 1_500) {
      context.fillStyle = `hsl(${String(Math.round(performance.now() / 5) % 360)} 80% 50%)`;
      context.fillRect(0, 0, 160, 90);
      await new Promise((done) => requestAnimationFrame(done));
    }
    recorder.stop();
    await stopped;
    await audio.close();
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  }, level);
  return withDuration(Buffer.from(base64, "base64"), 1_500);
}

interface Stored { id: number; name: string; volume: number | null; loudness: { state: string; lufs: number | null } | null }
const stored = async (page: Page, id: number): Promise<Stored> =>
  (await call<{ media: Stored[] }>(page, "GET", "/media")).body.media.find((item) => item.id === id)!;

test("Lautstärke messen, Vorschlag übernehmen und speichern", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  const quiet = await recordClip(page, 0.05);
  // Drei leise Videos aus dem Bestand, eines ohne Ton und ein lautes, das die Seite selbst hochlädt.
  const others: number[] = [];
  for (let index = 0; index < 3; index++) {
    others.push((await uploadMedia(page, "leise.webm", "video/webm", quiet, 1_500)).id);
  }
  const silent = (await uploadMedia(page, "ohne-ton.webm", "video/webm", await recordClip(page, null), 1_500)).id;

  await openView(page, "media");
  const name = `${uniqueName("laut")}.webm`;
  const uploaded = page.waitForResponse((response) => response.request().method() === "POST" && /\/media$/u.test(response.url()));
  await page.locator("[data-media-upload]").setInputFiles({ name, mimeType: "video/webm", buffer: await recordClip(page, 0.8) });
  const loud = ((await (await uploaded).json()) as { id: number }).id;
  createdByPage.get(page)!.media.push(loud);
  // Nach dem Hochladen misst die Seite von selbst.
  await expect.poll(async () => (await stored(page, loud)).loudness?.state).toBe("ok");

  const bar = page.locator("[data-loudness-bar]");
  await bar.getByRole("button", { name: "Lautstärke messen" }).click();
  await expect(page.locator("[data-toast]")).toContainText(/Videos? gemessen/u);
  // Der Knopf ist weg, sein Fokus liegt auf der Zeile.
  await expect(bar).toBeFocused();
  for (const id of others) expect((await stored(page, id)).loudness?.state).toBe("ok");
  expect((await stored(page, silent)).loudness).toEqual({ state: "silent", lufs: null });
  // 0,8 gegen 0,05 sind rund 24 dB.
  const difference = (await stored(page, loud)).loudness!.lufs! - (await stored(page, others[0]!)).loudness!.lufs!;
  expect(difference).toBeGreaterThan(21);
  expect(difference).toBeLessThan(27);

  const tile = page.locator(".media-tile").filter({ has: page.locator(`[title="${name}"]`) });
  await expect(tile.locator("[data-loudness-tile]")).toHaveText("deutlich lauter");
  await tile.getByRole("button").click();
  await page.getByRole("button", { name: `${name}: Zuschnitt und Ton` }).click();
  const dialog = page.getByRole("dialog", { name: "Zuschnitt und Ton" });
  const line = dialog.locator("[data-loudness-line]");
  await expect(line).toContainText(/Deutlich lauter als die anderen Videos\. Vorschlag: \d+ %/u);
  const percent = /Vorschlag: (\d+) %/u.exec(await line.innerText())![1]!;
  const scroll = () => dialog.evaluate((element) => element.scrollHeight - element.clientHeight);
  expect(await scroll()).toBeLessThanOrEqual(0);
  const height = (await dialog.boundingBox())!.height;

  await line.getByRole("button", { name: "Übernehmen" }).press("Enter");
  const slider = dialog.getByRole("slider", { name: "Lautstärke" });
  await expect(slider).toBeFocused();
  await expect(slider).toHaveValue(percent);
  await expect(line).toHaveText("Nicht lauter als die anderen Videos.");
  expect((await dialog.boundingBox())!.height).toBe(height);
  // Übernehmen allein speichert nicht.
  expect((await stored(page, loud)).volume).toBeNull();

  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await stored(page, loud)).volume).toBe(Number(percent) / 100);
  await expect(tile.locator("[data-loudness-tile]")).toHaveCount(0);
});
