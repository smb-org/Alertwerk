import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { composeAlertScene, type SceneMedia } from "../../src/channel/scene-media";
import { applyMediaChoice } from "../../src/shared/media-list";
import { applySceneTrim } from "../../src/shared/scene-trim";
import { deriveVideoAnchors } from "../../src/shared/voice-parts";
import type { AlertDocument, LayerAnimation, ResolvedScene, VideoLayer } from "../../src/shared/types";
import { recordWebm, toneWav } from "./recorded-video";
import { call, createAlert, registerZuschnittHooks, trimMedia, uploadMedia } from "./zuschnitt-helpers";

/*
 * Sprachausgabe mit echten Medien: der Startfall (erst das Video, dann Ansage und Nachricht) und zwei Audios um das Video
 * herum. Die Overlay-Seite kommt vom Worker. Nur die Zustellung ist nachgestellt, weil der Testserver nicht sprechen kann: Die Szene rechnet dieselbe
 * Funktion wie der Server.
 */

const VOICE_MS = 2_000;
const ANNOUNCEMENT_MS = 1_200;
const TAIL_MS = 2_000;
/** So weit darf ein geplanter Zeitpunkt auf einem ausgelasteten Rechner danebenliegen (ms). */
const SLACK_MS = 500;
const still: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };

registerZuschnittHooks();

interface MediaEntry { at: number; kind: "video" | "audio"; type: string; time: number; path: string }
interface Frame { at: number; time: number; paused: boolean; ended: boolean; muted: boolean; visible: boolean; textVisible: boolean;
  pixel: number[] }
interface Probe { sockets: WebSocket[]; sent: Array<{ at: number; value: { t?: string; reason?: string; caps?: string[] } }>;
  media: MediaEntry[]; frames: Frame[] }

/** Öffnet das Overlay und schreibt Nachrichten, Medienereignisse und je Bild das Video samt Bildpunkt aus seiner Mitte mit. */
async function openOverlay(page: Page): Promise<Page> {
  const { body: { links } } = await call<{ links: { overlay: string } }>(page, "GET", "/links");
  const overlay = await page.context().newPage();
  await overlay.setViewportSize({ width: 960, height: 540 });
  await overlay.addInitScript(() => {
    const probe: Probe = { sockets: [], sent: [], media: [], frames: [] };
    (window as unknown as { probe: Probe }).probe = probe;
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) { super(url, protocols); probe.sockets.push(this); }
      override send(data: string): void {
        try {
          const value = JSON.parse(data) as Probe["sent"][number]["value"];
          probe.sent.push({ at: performance.now(), value });
          // Den Alert stellt der Test zu, der Server kennt ihn nicht und beendete ihn auf `started` mit `stop`.
          if (value.t === "started") return;
        } catch { /* ping und andere Klartexte */ }
        super.send(data);
      }
    };
    const types = ["playing", "pause", "ended", "error"];
    const note = (event: Event): void => {
      const media = event.target;
      if (media instanceof HTMLMediaElement) probe.media.push({ at: performance.now(), type: event.type,
        kind: media instanceof HTMLVideoElement ? "video" : "audio", time: media.currentTime,
        path: new URL(media.currentSrc || media.src, location.href).pathname });
    };
    // Die Stimme steht nicht im Dokument, ihre Ereignisse kommen dort nicht vorbei.
    for (const type of types) document.addEventListener(type, note, true);
    const watched = new WeakSet<HTMLMediaElement>();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (!this.isConnected && !watched.has(this)) {
        watched.add(this);
        for (const type of types) this.addEventListener(type, note);
      }
      return play.call(this);
    };
    const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 })
      .getContext("2d", { willReadFrequently: true })!;
    const visible = (element: Element | null): boolean => element !== null && getComputedStyle(element).visibility === "visible";
    const sample = (): void => {
      const video = document.querySelector<HTMLVideoElement>("#canvas video");
      if (video) {
        context.clearRect(0, 0, 1, 1);
        if (video.readyState >= 2) context.drawImage(video, video.videoWidth / 2, video.videoHeight / 2, 1, 1, 0, 0, 1, 1);
        probe.frames.push({ at: performance.now(), time: video.currentTime, paused: video.paused, ended: video.ended,
          muted: video.muted, visible: visible(video), textVisible: visible(document.querySelector('#canvas [data-layer-id="text"]')),
          pixel: [...context.getImageData(0, 0, 1, 1).data] });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await overlay.goto(links.overlay);
  await expect.poll(async () => (await read(overlay)).sent.some(({ value }) => value.t === "hello")).toBe(true);
  // Eine Geste für den Ton, wie sie OBS nicht braucht.
  await overlay.mouse.click(5, 5);
  return overlay;
}

const read = (overlay: Page): Promise<Omit<Probe, "sockets">> => overlay.evaluate(() => {
  const { sent, media, frames } = (window as unknown as { probe: Probe }).probe;
  return { sent, media, frames };
});

function startCase(mediaId: number): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: true,
      order: { announcement: "after", message: "after" } },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true },
    layers: [
      { id: "clip", name: "Video", type: "video", x: 10, y: 10, w: 60, h: 60, z: 0, opacity: 1, states: ["normal"],
        enter: still, exit: still, media_id: mediaId, audio: true, loop: false, fit: "contain" },
      { id: "text", name: "Text", type: "text", x: 10, y: 75, w: 80, h: 20, z: 1, opacity: 1, states: ["normal"],
        enter: still, exit: still, text: "{name} ist da", role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 8,
        color: "#ffffff", stroke: null, shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null }
    ] };
}

/** Szene und Frist, wie sie der Server für diese Seite baut. */
function build(doc: AlertDocument, video: { id: number; url: string; ms: number }, voiceUrl: string,
  trim: { start: number; end: number } | null = null): { scene: ResolvedScene; deadlineMs: number } {
  const media: SceneMedia = { urls: new Map([[video.id, { url: video.url, kind: "video" }]]), available: new Set([video.id]),
    soundUrl: null, fileDurations: new Map([[video.id, video.ms]]),
    rows: new Map([[video.id, { r2_key: "clip", kind: "video", duration_ms: video.ms,
      trim_start_ms: trim?.start ?? null, trim_end_ms: trim?.end ?? null }]]) };
  const built = composeAlertScene({ storedDoc: doc, doc, choice: null, lengthState: "normal",
    event: { type: "channel.cheer", placeholders: { name: "Testname" } }, canvas: { w: 1920, h: 1080 },
    ttsUrl: null, ttsMs: 0, voice: { parts: [{ url: voiceUrl, ms: VOICE_MS, at: "after" }], last_at: "after" },
    textOverride: null, aiText: null }, media);
  return built.trim ? { scene: applySceneTrim(built.scene, built.trim), deadlineMs: built.trim.deadline_ms } : built;
}

/** Stellt den Alert zu, wartet auf `done` und liefert den Verlauf in ms ab dem Start der Uhr. */
async function play(overlay: Page, { scene, deadlineMs }: { scene: ResolvedScene; deadlineMs: number }) {
  await overlay.evaluate(({ scene, deadlineMs }) => {
    const socket = (window as unknown as { probe: Probe }).probe.sockets.at(-1)!;
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ t: "alert", id: "startfall",
      delivery_id: "startfall-1", deadline_ms: deadlineMs, scene }) }));
  }, { scene, deadlineMs });
  const of = async (type: string) => (await read(overlay)).sent.filter(({ value }) => value.t === type);
  await expect.poll(async () => (await of("done")).map(({ value }) => value.reason), { timeout: 20_000 }).toEqual(["ok"]);
  const startedAt = (await of("started"))[0]!.at;
  const { media, frames } = await read(overlay);
  const shift = <T extends { at: number }>(entry: T): T => ({ ...entry, at: entry.at - startedAt });
  return { doneMs: (await of("done"))[0]!.at - startedAt, media: media.map(shift), frames: frames.map(shift) };
}

const first = (media: MediaEntry[], kind: MediaEntry["kind"], type: string): number | undefined =>
  media.find((entry) => entry.kind === kind && entry.type === type)?.at;

function expectNear(actual: number | undefined, expected: number): void {
  expect(actual).toBeGreaterThan(expected - 100);
  expect(actual).toBeLessThan(expected + SLACK_MS);
}

test("Ansage vor dem Video, Nachricht danach: zwei Audios nacheinander um das Video", async ({ page }) => {
  const recorded = await recordWebm(page, 2_500);
  const video = { ...await uploadMedia(page, "startfall.webm", "video/webm", recorded.body, recorded.durationMs),
    ms: recorded.durationMs };
  const announcement = await uploadMedia(page, "ansage.wav", "audio/wav", toneWav(ANNOUNCEMENT_MS), ANNOUNCEMENT_MS);
  const message = await uploadMedia(page, "nachricht.wav", "audio/wav", toneWav(VOICE_MS), VOICE_MS);
  const plain = startCase(video.id);
  plain.tts.order = { announcement: "before", message: "after" };
  // Gespeichert wird das Dokument mit dem abgeleiteten Anker am Video; daraus baut der Server die Szene.
  const doc = deriveVideoAnchors(plain) as AlertDocument;
  await createAlert(page, doc);
  const overlay = await openOverlay(page);

  const alert = composeAlertScene({ storedDoc: doc, doc, choice: null, lengthState: "normal",
    event: { type: "channel.cheer", placeholders: { name: "Testname" } }, canvas: { w: 1920, h: 1080 }, ttsUrl: null, ttsMs: 0,
    voice: { parts: [{ url: announcement.url, ms: ANNOUNCEMENT_MS, at: "before" }, { url: message.url, ms: VOICE_MS, at: "after" }],
      last_at: "after" },
    textOverride: null, aiText: null },
  { urls: new Map([[video.id, { url: video.url, kind: "video" }]]), available: new Set([video.id]), soundUrl: null,
    fileDurations: new Map([[video.id, video.ms]]), rows: new Map() });
  expect(alert).toMatchObject({ deadlineMs: 60_000,
    scene: { visible_ms: ANNOUNCEMENT_MS + video.ms + VOICE_MS + TAIL_MS } });
  const { doneMs, media, frames } = await play(overlay, alert);

  const events = (url: string, type: string) => media.filter((entry) => entry.kind === "audio" && entry.type === type &&
    entry.path === new URL(url, overlay.url()).pathname);
  for (const url of [announcement.url, message.url]) {
    expect(events(url, "playing")).toHaveLength(1);
    expect(events(url, "ended")).toHaveLength(1);
  }
  const announcedMs = events(announcement.url, "playing")[0]!.at;
  const announcementEndMs = events(announcement.url, "ended")[0]!.at;
  const videoStart = media.find((entry) => entry.kind === "video" && entry.type === "playing")!;
  const videoEndMs = first(media, "video", "ended")!;
  const messageMs = events(message.url, "playing")[0]!.at;
  const messageEndMs = events(message.url, "ended")[0]!.at;

  // Die Ansage spricht vor dem ersten Bild: Solange steht das Video verborgen am Anfang.
  expectNear(announcedMs, 0);
  expectNear(announcementEndMs, announcedMs + ANNOUNCEMENT_MS);
  const held = frames.filter(({ at }) => at < announcementEndMs);
  expect(held.length).toBeGreaterThan(20);
  expect(held.filter((frame) => frame.visible || !frame.paused || frame.time !== 0)).toEqual([]);
  // Danach läuft es von vorn und ganz, erst dann kommt die Nachricht. Nie sprechen beide zugleich.
  expect(videoStart.at).toBeGreaterThanOrEqual(announcementEndMs);
  expectNear(videoStart.at, announcementEndMs);
  expect(videoStart.time).toBeLessThan(SLACK_MS / 1_000);
  expect(frames.some((frame) => frame.visible && !frame.paused)).toBe(true);
  expectNear(videoEndMs, videoStart.at + video.ms);
  expect(messageMs).toBeGreaterThanOrEqual(videoEndMs);
  expectNear(messageMs, videoEndMs);
  expectNear(messageEndMs, messageMs + VOICE_MS);
  expectNear(doneMs, messageEndMs + TAIL_MS);
  expect(media.filter(({ type }) => type === "error")).toEqual([]);
  // Der Text steht vom ersten bis zum letzten Bild.
  expect(frames.filter((frame) => frame.at > 50 && frame.at < doneMs && !frame.textVisible)).toEqual([]);
});

for (const trimmed of [false, true]) {
  test(`Startfall: Die Stimme spricht über dem letzten Bild des Videos${trimmed ? ", mit Zuschnitt" : ""}`, async ({ page }) => {
    const recorded = await recordWebm(page, 2_500);
    const video = { ...await uploadMedia(page, "startfall.webm", "video/webm", recorded.body, recorded.durationMs),
      ms: recorded.durationMs };
    const voice = await uploadMedia(page, "startfall.wav", "audio/wav", toneWav(VOICE_MS), VOICE_MS);
    const trim = trimmed ? { start: 400, end: 1_900 } : null;
    if (trim) await trimMedia(page, video.id, trim.start, trim.end);
    const doc = startCase(video.id);
    await createAlert(page, doc);
    const overlay = await openOverlay(page);
    expect((await read(overlay)).sent.find(({ value }) => value.t === "hello")!.value.caps).toContain("voice_parts");

    const clipMs = trim ? trim.end - trim.start : video.ms;
    const alert = build(doc, video, voice.url, trim);
    expect(alert).toMatchObject({ deadlineMs: 60_000, scene: { visible_ms: clipMs + VOICE_MS + TAIL_MS, start_wait_ms: 2_000,
      voice_order: { plan: { first_ms: clipMs } } } });
    const { doneMs, media, frames } = await play(overlay, alert);

    // Das Video läuft ganz, erst dann beginnt die Stimme.
    const videoEndMs = first(media, "video", trim ? "pause" : "ended")!;
    const speakMs = first(media, "audio", "playing")!;
    const spokenMs = first(media, "audio", "ended")!;
    expectNear(first(media, "video", "playing"), 0);
    expectNear(videoEndMs, clipMs);
    expect(speakMs).toBeGreaterThanOrEqual(videoEndMs);
    expectNear(speakMs, videoEndMs);
    expectNear(spokenMs, speakMs + VOICE_MS);
    expectNear(doneMs, spokenMs + TAIL_MS);
    expect(media.filter(({ type }) => type === "error")).toEqual([]);

    // Danach steht das letzte Bild, sichtbar und ohne Ton, bis der Alert endet.
    const held = frames.filter(({ at }) => at >= speakMs && at < doneMs);
    expect(held.length).toBeGreaterThan(20);
    expect(held.filter((frame) => !frame.visible || !frame.paused || !frame.muted)).toEqual([]);
    const lastFrameS = (trim ? trim.end : video.ms) / 1_000;
    expect(Math.abs(held[0]!.time - lastFrameS)).toBeLessThan(0.1);
    expect(new Set(held.map(({ time }) => time)).size).toBe(1);
    expect(held[0]!.pixel[3]).toBe(255);
    expect(new Set(held.map(({ pixel }) => pixel.join())).size).toBe(1);
    // Der Text steht vom ersten bis zum letzten Bild.
    const all = frames.filter(({ at }) => at > 50 && at < doneMs);
    expect(all.filter((frame) => !frame.textVisible)).toEqual([]);
    expect(doneMs - all.at(-1)!.at).toBeLessThan(SLACK_MS);
  });
}

test("Startfall: Fehlt die Videodatei, kommt die Stimme trotzdem", async ({ page }) => {
  const recorded = await recordWebm(page);
  const stored = await uploadMedia(page, "startfall.webm", "video/webm", recorded.body, recorded.durationMs);
  const voice = await uploadMedia(page, "startfall.wav", "audio/wav", toneWav(VOICE_MS), VOICE_MS);
  const doc = startCase(stored.id);
  await createAlert(page, doc);
  const overlay = await openOverlay(page);
  const missing = overlay.waitForResponse((response) => response.url().includes("fehlt.webm"));
  const { doneMs, media, frames } = await play(overlay,
    build(doc, { id: stored.id, url: "/media/c/4567/fehlt.webm", ms: 8_000 }, voice.url));
  expect((await missing).status()).toBe(404);

  // Auf die geplanten 8 s wartet die Stimme nicht. Der Alert bleibt so lang wie geplant, der Text also lesbar.
  const speakMs = first(media, "audio", "playing")!;
  expect(speakMs).toBeLessThan(SLACK_MS);
  expectNear(first(media, "audio", "ended"), speakMs + VOICE_MS);
  expect(first(media, "video", "playing")).toBeUndefined();
  expectNear(doneMs, 8_000);
  const all = frames.filter(({ at }) => at > 50 && at < doneMs);
  expect(all.length).toBeGreaterThan(20);
  expect(all.filter((frame) => !frame.textVisible)).toEqual([]);
});

for (const heard of [true, false]) {
  test(`Startfall: Neben einer Medienliste endet der Alert nach dem gewählten Bild${heard ? "" : ", auch ohne hörbare Stimme"}`, async ({ page }) => {
    const pictureMs = 1_000;
    const recorded = await recordWebm(page, 2_500);
    const stored = await uploadMedia(page, "startfall.webm", "video/webm", recorded.body, recorded.durationMs);
    const picture = await uploadMedia(page, "startfall.png", "image/png", await page.screenshot());
    const voice = await uploadMedia(page, "startfall.wav", "audio/wav", toneWav(VOICE_MS), VOICE_MS);
    const storedDoc = startCase(stored.id);
    const clip = storedDoc.layers[0] as VideoLayer;
    storedDoc.duration = { mode: "media", min_ms: pictureMs, max_ms: 30_000 };
    storedDoc.layers.push({ ...clip, id: "list", name: "Liste", x: 75, w: 20, audio: false,
      media_list: { ids: [stored.id, picture.id] } });
    const choice = { layer_id: "list", media_id: picture.id, kind: "image" as const };
    // Das Nachbarvideo zählt mit 8 s, länger als der ganze Alert.
    const alert = composeAlertScene({ storedDoc, doc: applyMediaChoice(storedDoc, choice), choice, lengthState: "normal",
      event: { type: "channel.cheer", placeholders: { name: "Testname" } }, canvas: { w: 1920, h: 1080 }, ttsUrl: null, ttsMs: 0,
      voice: { parts: [{ url: heard ? voice.url : "/media/c/4567/fehlt.wav", ms: VOICE_MS, at: "after" }], last_at: "after" },
      textOverride: null, aiText: null },
    { urls: new Map([[stored.id, { url: stored.url, kind: "video" }], [picture.id, { url: picture.url, kind: "image" }]]),
      available: new Set([stored.id, picture.id]), soundUrl: null, fileDurations: new Map([[stored.id, 8_000]]), rows: new Map() });
    expect(alert.scene).toMatchObject({ visible_ms: pictureMs + VOICE_MS + TAIL_MS, voice_order: { plan: { first_ms: pictureMs } } });
    const { doneMs, media } = await play(await openOverlay(page), alert);

    expectNear(first(media, "video", "pause"), pictureMs);
    if (heard) {
      const speakMs = first(media, "audio", "playing")!;
      expectNear(speakMs, pictureMs);
      expectNear(doneMs, speakMs + VOICE_MS + TAIL_MS);
    } else {
      expect(first(media, "audio", "playing")).toBeUndefined();
      expect(doneMs).toBeGreaterThan(pictureMs - 100);
      // Höchstens die Wartezeit auf das Audio kommt dazu.
      expect(doneMs).toBeLessThan(pictureMs + 2_000 + SLACK_MS);
    }
  });
}
