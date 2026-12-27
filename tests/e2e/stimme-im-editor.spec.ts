import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { AlertDocument } from "../../src/shared/types";
import { openView } from "./navigation";
import { recordWebm, toneWav } from "./recorded-video";
import { createAlert, registerZuschnittHooks, uploadMedia } from "./zuschnitt-helpers";

/* Die Stimme beim Abspielen im Alert-Editor. Der Server ist für sie nachgestellt, der Anbieter wird nie gerufen. */

registerZuschnittHooks();

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const ANNOUNCEMENT = "Mara ist da";
const MESSAGE = "Hallo zusammen!";
const LENGTHS: Record<string, number> = { [ANNOUNCEMENT]: 900, [MESSAGE]: 1_200 };

/** Erst die Ansage, dann das Video, dann die Nachricht. */
function orderedDoc(mediaId: number): AlertDocument {
  const base = { opacity: 1, enter: still, exit: still, states: ["normal" as const] };
  return { v: 2, volume: 0.3, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true, order: { announcement: "before", message: "after" } },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true },
    layers: [
      { ...base, id: "clip", name: "Video", type: "video", x: 10, y: 10, w: 60, h: 60, z: 0, media_id: mediaId, audio: false, loop: false,
        fit: "contain", start: "after_voice" },
      { ...base, id: "text", name: "Text", type: "text", x: 10, y: 75, w: 80, h: 20, z: 1, text: "{name} ist da", role: "main",
        font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
        valign: "middle", max_lines: 2, bg: null }] };
}

interface Spoken { text: string; playhead: number; time: number; volume: number }

async function openEditor(page: Page): Promise<number> {
  const recorded = await recordWebm(page);
  const video = await uploadMedia(page, "stimme-im-editor.webm", "video/webm", recorded.body, recorded.durationMs);
  const id = await createAlert(page, orderedDoc(video.id));
  await page.reload();
  await openView(page, "alerts");
  await page.locator(`[data-alert-open="${String(id)}"]`).first().click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await page.locator("[data-preview-type]").selectOption("channel.subscription.message");
  return recorded.durationMs;
}

/** Beantwortet die Hörprobe und ihre Dateien; `answer` kann aufhalten oder ablehnen. */
async function mockVoice(page: Page, answer: () => Promise<string | null> = () => Promise.resolve(null)): Promise<string[]> {
  const calls: string[] = [];
  await page.route("**/voices/preview", async (route) => {
    const { text } = route.request().postDataJSON() as { text: string };
    calls.push(text);
    const error = await answer();
    if (error) await route.fulfill({ status: 429, json: { error } });
    else await route.fulfill({ json: { url: `/media/tts/e2e/${encodeURIComponent(text)}.mp3`, ms: LENGTHS[text], cache_hit: false } });
  });
  await page.route("**/media/tts/e2e/*", async (route) => {
    const text = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!.replace(/\.mp3$/u, ""));
    await route.fulfill({ contentType: "audio/wav", body: toneWav(LENGTHS[text]!) });
  });
  await page.evaluate(() => {
    const spoken: unknown[] = [];
    (window as unknown as { spoken: unknown[] }).spoken = spoken;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (this instanceof HTMLAudioElement && this.src) {
        spoken.push({ text: decodeURIComponent(this.src.split("/").at(-1)!.replace(/\.mp3$/u, "")), time: this.currentTime, volume: this.volume,
          playhead: Number(document.querySelector("[data-timeline-playhead]")!.getAttribute("aria-valuenow")) });
      }
      return play.call(this);
    };
  });
  return calls;
}

const spoken = (page: Page): Promise<Spoken[]> => page.evaluate(() => (window as unknown as { spoken: Spoken[] }).spoken);
const play = (page: Page): Promise<void> => page.locator("[data-editor-play]").click();
const playing = (page: Page) => page.getByRole("button", { name: "Stoppen", exact: true });

test("Abspielen spricht Ansage und Nachricht an ihrer Stelle, das zweite Mal ohne neuen Aufruf", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1519, height: 739 });
  const videoMs = await openEditor(page);
  const calls = await mockVoice(page);

  // Ton aus: nichts wird geholt.
  await play(page);
  await expect(page.locator("[data-timeline-playhead]")).not.toHaveAttribute("aria-valuenow", "0");
  await play(page);
  expect(calls).toEqual([]);
  await expect(page.locator(".timeline-voice-label")).toHaveText([/Ansage.*2,0 s/u, /Nachricht.*3,0 s/u]);

  await page.locator("[data-preview-sound]").click();
  await page.locator("[data-timeline-playhead]").press("Home");
  for (const round of [1, 2]) {
    await play(page);
    await expect.poll(async () => (await spoken(page)).length, { timeout: 15_000 }).toBe(round * 2);
    await expect(playing(page)).toHaveCount(0, { timeout: 15_000 });
    const [first, second] = (await spoken(page)).slice(-2);
    expect([first!.text, second!.text]).toEqual([ANNOUNCEMENT, MESSAGE]);
    expect([first!.volume, second!.volume].map((volume) => Math.round(volume * 10))).toEqual([3, 3]);
    expect(first!.time).toBeLessThan(0.3);
    expect(second!.playhead).toBeGreaterThanOrEqual(LENGTHS[ANNOUNCEMENT]! + videoMs - 100);
    expect(second!.playhead).toBeLessThan(LENGTHS[ANNOUNCEMENT]! + videoMs + 500);
  }
  await expect(page.locator(".timeline-voice-label")).toHaveText([/Ansage.*0,9 s/u, /Nachricht.*1,2 s/u]);
  expect(calls).toEqual([ANNOUNCEMENT, MESSAGE]);
});

for (const [width, height] of [[1519, 739], [390, 844]] as const) {
  test(`Laden, echte Längen und Fehler sind in ${String(width)} × ${String(height)} zu sehen`, async ({ page }) => {
    const shot = async (name: string): Promise<void> => {
      if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${String(width)}-${name}.png` });
    };
    await page.setViewportSize({ width, height });
    await openEditor(page);
    let release = (): void => undefined;
    let error: string | null = null;
    const gate = new Promise<void>((done) => { release = done; });
    await mockVoice(page, async () => { await gate; return error; });
    const status = page.locator("[data-timeline-voice-status]");
    await page.locator("[data-preview-sound]").click();
    await play(page);
    await expect(status).toHaveText("Stimme wird geladen …");
    await expect(status).toBeInViewport({ ratio: 1 });
    expect(await status.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(page.locator("[data-timeline-playhead]")).toHaveAttribute("aria-valuenow", "0");
    await shot("laden");
    release();
    await expect(status).toHaveText("");
    await expect(page.locator(".timeline-voice-label")).toHaveText([/Ansage.*0,9 s/u, /Nachricht.*1,2 s/u]);
    await shot("abspielen");
    await play(page);

    error = "rate_limited";
    await page.locator("[data-preview-type]").selectOption("channel.raid");
    await page.locator("[data-timeline-playhead]").press("Home");
    await play(page);
    await expect(page.getByText("Stimme fehlt in der Vorschau: Zu viele neue Texte in kurzer Zeit.")).toBeVisible();
    await expect(page.locator("[data-timeline-playhead]")).not.toHaveAttribute("aria-valuenow", "0");
    await expect(page.locator(".timeline-voice-label")).toHaveText([/Ansage.*2,0 s/u]);
    await shot("fehler");
  });
}
