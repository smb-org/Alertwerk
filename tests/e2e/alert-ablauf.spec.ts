import { openView } from "./navigation";
import { Buffer } from "node:buffer";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { composeAlertScene, type SceneMedia } from "../../src/channel/scene-media";
import { applySceneTrim } from "../../src/shared/scene-trim";
import type { AlertDocument, LayerAnimation, TextLayer, VideoLayer } from "../../src/shared/types";
import { recordWebm, toneWav } from "./recorded-video";
import { settingsPath, type E2ESession } from "./session";

/*
 * Ablauf im Alert mit echten Medien: im Editor gegen die Beispielstimme, im Overlay gegen eine echte Audiodatei. Die
 * Overlay-Seite kommt vom Worker und hält ihre Verbindung zu ihm. Nur die Zustellung ist nachgestellt, weil der
 * Testserver nicht sprechen kann: Die Szene rechnet dieselbe Funktion wie der Server.
 */

const port = process.env.E2E_PORT ?? "22175";
const api = "/api/c/4567";
/** So weit dürfen zwei Uhren auf einem ausgelasteten Rechner auseinanderliegen (s); ein Neustart läge über 1 s daneben. */
const mediaSlack = 0.5;
const still: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };

interface Created { media: number[]; alerts: string[] }
const createdByPage = new WeakMap<Page, Created>();

test.beforeEach(async ({ page }) => {
  const response = await page.context().request.post("/__test/session", { headers: { origin: `http://localhost:${port}` } });
  const body = await response.text();
  expect(response.ok(), `${response.status()}: ${body}`).toBeTruthy();
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  expect(cookie).toBeTruthy();
  await page.context().addCookies([{
    name: "__Host-aw_session", value: cookie!.slice(cookie!.indexOf("=") + 1),
    url: `https://localhost:${port}`, secure: true, httpOnly: true, sameSite: "Lax"
  }]);
  await page.goto(settingsPath(JSON.parse(body) as E2ESession));
  await expect(page.locator("[data-current-section]")).toBeVisible();
  createdByPage.set(page, { media: [], alerts: [] });
});

test.afterEach(async ({ page }) => {
  for (const other of page.context().pages()) if (other !== page) await other.close();
  const created = createdByPage.get(page);
  createdByPage.delete(page);
  if (!created || page.isClosed()) return;
  await page.evaluate(async ({ base, created }) => {
    const remove = async (path: string, body: Record<string, unknown>): Promise<void> => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const response = await fetch(`${base}${path}`, { method: "DELETE",
          headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (response.status !== 409) return;
        await new Promise((done) => setTimeout(done, 500));
      }
    };
    const { alerts } = await (await fetch(`${base}/alerts`)).json() as
      { alerts: Array<{ id: number; name: string; revision: number; record_id: string }> };
    for (const alert of alerts.filter((item) => created.alerts.includes(item.name))) {
      await remove(`/alerts/${String(alert.id)}`, { expected_revision: alert.revision, expected_record_id: alert.record_id });
    }
    for (const id of created.media) {
      await remove(`/media/${String(id)}`, {});
      // Im Papierkorb zählte es weiter zur Grenze von 100 Medien.
      const { media } = await (await fetch(`${base}/media/trash`)).json() as { media: Array<{ id: number; trashed_at: number }> };
      const trashed = media.find((item) => item.id === id);
      if (trashed) await fetch(`${base}/media/${String(id)}/purge`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ trashed_at: trashed.trashed_at }) });
    }
  }, { base: api, created });
});

async function call<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return await page.evaluate(async ({ method, url, body }) => {
    const response = await fetch(url, { method, ...(body === undefined ? {} :
      { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    if (!response.ok) throw new Error(`${method} ${url}: ${String(response.status)} ${await response.text()}`);
    return await response.json() as unknown;
  }, { method, url: `${api}${path}`, body }) as T;
}

interface Uploaded { id: number; url: string; name: string; ms: number }

async function upload(page: Page, type: "video/webm" | "audio/wav", bytes: Buffer, ms: number): Promise<Uploaded> {
  const name = `ablauf-${crypto.randomUUID()}.${type === "audio/wav" ? "wav" : "webm"}`;
  const media = await page.evaluate(async ({ url, name, type, base64, ms }) => {
    const response = await fetch(url, { method: "POST", body: Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
      headers: { "content-type": type, "x-aw-name": name, "x-aw-duration-ms": String(ms) } });
    if (!response.ok) throw new Error(`Upload failed: ${String(response.status)} ${await response.text()}`);
    return await response.json() as { id: number; url: string };
  }, { url: `${api}/media`, name, type, base64: bytes.toString("base64"), ms });
  createdByPage.get(page)!.media.push(media.id);
  return { ...media, name, ms };
}

async function uploadVideo(page: Page, lengthMs?: number): Promise<Uploaded> {
  const recorded = await recordWebm(page, lengthMs);
  return upload(page, "video/webm", recorded.body, recorded.durationMs);
}

const uploadTone = (page: Page, ms: number): Promise<Uploaded> => upload(page, "audio/wav", toneWav(ms), ms);

function newAlertName(page: Page): string {
  const name = `Ablauf ${crypto.randomUUID().slice(0, 8)}`;
  createdByPage.get(page)!.alerts.push(name);
  return name;
}

function textLayer(fields: Pick<TextLayer, "end"> = {}): TextLayer {
  return { id: "text", name: "Text", type: "text", x: 10, y: 75, w: 80, h: 20, z: 1, opacity: 1, states: ["normal"],
    enter: still, exit: still, text: "{name} ist da", role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 8,
    color: "#ffffff", stroke: null, shadow: null, align: "center", valign: "middle", max_lines: 2, bg: null, ...fields };
}

function videoLayer(mediaId: number, fields: Pick<VideoLayer, "start"> = {}): VideoLayer {
  return { id: "clip", name: "Video", type: "video", x: 10, y: 10, w: 60, h: 60, z: 0, opacity: 1, states: ["normal"],
    enter: still, exit: still, media_id: mediaId, audio: true, loop: false, fit: "contain", ...fields };
}

/** Alert mit Stimme und genauer Dauer. */
function voiceDoc(layers: AlertDocument["layers"], soundId: number | null = null): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: soundId, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true }, layers };
}

async function saveAlert(page: Page, doc: AlertDocument): Promise<string> {
  const name = newAlertName(page);
  await call(page, "POST", "/alerts", { name, doc, expected_revision: 0 });
  return name;
}

async function savedDoc(page: Page, name: string): Promise<AlertDocument> {
  const { alerts } = await call<{ alerts: Array<{ name: string; doc: AlertDocument }> }>(page, "GET", "/alerts");
  return alerts.find((item) => item.name === name)!.doc;
}

async function openAlerts(page: Page): Promise<void> {
  await page.reload();
  await openView(page, "alerts");
  await expect(page.locator("[data-alert-list] .alert-tile").first()).toBeVisible();
}

async function openAlert(page: Page, name: string): Promise<void> {
  await openAlerts(page);
  await page.locator("[data-alert-list] .alert-tile").filter({ hasText: name }).locator("[data-alert-open]").click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
}

async function save(page: Page): Promise<void> {
  await page.locator("[data-page-save]").click();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
}

async function addLayer(page: Page, type: "text" | "video"): Promise<void> {
  const menu = page.locator(".layer-add-menu details");
  if (!(await menu.evaluate((element) => (element as HTMLDetailsElement).open))) await menu.locator("summary").click();
  await page.locator(`[data-add-layer="${type}"]`).click();
}

const property = (page: Page, name: string): Locator => page.locator(`[data-properties] [data-property="${name}"]`);
const panelTab = (page: Page, name: "Ebene" | "Alert"): Locator => page.getByRole("tab", { name, exact: true });
const selectLayer = (page: Page, layer: string): Promise<void> =>
  page.locator(`[data-layer-list] [data-layer-id="${layer}"] .layer-select`).click();
/** Was an „Start“ oder „Ende“ der gewählten Ebene steht. */
const shown = (page: Page, edge: "start" | "end"): Locator => property(page, edge).locator("option:checked");
/** Ansage und Nachricht an dieselbe Stelle: zwei Schritte, dazwischen gilt kurz ein anderer Ablauf. */
async function voiceOrder(page: Page, position: "before" | "with"): Promise<void> {
  await panelTab(page, "Alert").click();
  await property(page, "tts.order.announcement").selectOption(position);
  await property(page, "tts.order.message").selectOption(position);
}
const canvasLayer = (page: Page, layer: string): Locator => page.locator(`[data-canvas] [data-layer-id="${layer}"]`);
const seconds = (ms: number): string => (ms / 1_000).toFixed(1).replace(".", ",");

/** Anfang und Ende eines Sichtbarkeitsbalkens in Prozent der Achse. */
async function visibleBar(page: Page, layer: string): Promise<{ start: number; end: number }> {
  return page.locator(`[data-timeline-track="${layer}"] [data-timeline-visible]`).evaluate((element) => {
    const { left, width } = (element as HTMLElement).style;
    return { start: Number.parseFloat(left), end: Number.parseFloat(left) + Number.parseFloat(width) };
  });
}

/** Bildschirmfoto nur mit `SHOT_DIR`; der dunkle Grund macht weißen Text auf dem durchsichtigen Overlay sichtbar. */
async function shot(page: Page, name: string): Promise<void> {
  if (!process.env.SHOT_DIR) return;
  await page.evaluate(() => { document.documentElement.style.setProperty("background", "#333", "important"); });
  await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` });
}

test("Start und Ende aus dem Panel überstehen Speichern und Neuladen", async ({ page }) => {
  await page.setViewportSize({ width: 1519, height: 739 });
  const sound = await uploadTone(page, 1_500);
  const video = await uploadVideo(page);
  const name = newAlertName(page);
  await openAlerts(page);
  await page.locator("[data-alert-create]").click();
  await expect(page.locator("[data-editor-workspace]")).toBeVisible();
  await page.locator("[data-alert-name]").fill(name);

  await addLayer(page, "text");
  await panelTab(page, "Ebene").click();
  await property(page, "text").fill("{name} ist da");
  await property(page, "role-main").check();
  await panelTab(page, "Alert").click();
  await property(page, "sound_media_id").selectOption(String(sound.id));
  await property(page, "tts.enabled").check();
  await panelTab(page, "Ebene").click();
  // Das Ende des Textes an seiner Ebene …
  await property(page, "end").selectOption("with_voice");
  await addLayer(page, "video");
  await page.locator(`[data-properties] [data-media-option="${String(video.id)}"]`).check();
  const others = page.locator(`[data-properties] [data-media-option]:checked:not([data-media-option="${String(video.id)}"])`);
  while (await others.count() > 0) await others.first().uncheck();
  // … der Start des Videos unter „Alert“, seine Ebene zeigt ihn.
  await panelTab(page, "Alert").click();
  await property(page, "tts.order.announcement").selectOption("before");
  await property(page, "tts.order.message").selectOption("before");
  await panelTab(page, "Ebene").click();
  await expect(shown(page, "start")).toHaveText("Am Sprachende");
  await expect(property(page, "start")).toHaveValue("after_voice");
  await save(page);

  const doc = await savedDoc(page, name);
  const text = doc.layers.find((layer) => layer.type === "text")!;
  const clip = doc.layers.find((layer) => layer.type === "video")!;
  expect(doc.sound_media_id).toBe(sound.id);
  expect(clip.media_id).toBe(video.id);
  expect({ start: text.start, end: text.end }).toEqual({ start: undefined, end: "with_voice" });
  expect({ start: clip.start, end: clip.end }).toEqual({ start: "after_voice", end: undefined });

  await openAlert(page, name);
  await page.locator(`[data-layer-list] [data-layer-id="${text.id}"] .layer-select`).click();
  await expect(property(page, "start")).toHaveValue("");
  await expect(property(page, "end")).toHaveValue("with_voice");
  await page.locator(`[data-layer-list] [data-layer-id="${clip.id}"] .layer-select`).click();
  await expect(property(page, "start")).toHaveValue("after_voice");
  await expect(property(page, "end")).toHaveValue("");
  await expect(shown(page, "start")).toHaveText("Am Sprachende");
  await expect(shown(page, "end")).toHaveText("Am Ende des Alerts");

  // 1,5 s Sound, 5 s Beispielstimme, dann das Video in voller Länge.
  const voiceEndMs = 6_500;
  const visibleMs = voiceEndMs + video.ms;
  await expect(page.locator("[data-timeline] .timeline-tts")).toHaveAttribute("aria-label", "Beispielstimme von 1,5 s bis 6,5 s");
  await expect(page.locator("[data-timeline-readout]")).toHaveText(new RegExp(`· sichtbar ${seconds(visibleMs)} s$`, "u"));
  const voiceEnd = voiceEndMs / visibleMs * 100;
  const exitMs = text.exit.delay_ms + text.exit.duration_ms;
  const [textBar, clipBar] = [await visibleBar(page, text.id), await visibleBar(page, clip.id)];
  expect(textBar.start).toBe(0);
  expect(textBar.end).toBeCloseTo((voiceEndMs + exitMs) / visibleMs * 100, 1);
  expect(clipBar.start).toBeCloseTo(voiceEnd, 1);
  expect(clipBar.end).toBeCloseTo(100, 1);

  // Der Abspielkopf zeigt vor dem Übergang nur den Text und danach nur das Video.
  await page.locator("[data-timeline-playhead]").focus();
  for (let step = 0; step < 4; step++) await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator("[data-timeline-playhead]")).toHaveAttribute("aria-valuenow", "2000");
  await expect(canvasLayer(page, text.id)).toHaveCSS("visibility", "visible");
  await expect(canvasLayer(page, clip.id)).toHaveCSS("visibility", "hidden");
  for (let step = 0; step < 11; step++) await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator("[data-timeline-playhead]")).toHaveAttribute("aria-valuenow", "7500");
  await expect(canvasLayer(page, text.id)).toHaveCSS("visibility", "hidden");
  await expect(canvasLayer(page, clip.id)).toHaveCSS("visibility", "visible");
  await expect.poll(() => canvasLayer(page, clip.id).locator("video").evaluate((element) => (element as HTMLVideoElement).currentTime))
    .toBeCloseTo(1, 1);

  // Eine weitere Auswahl ist genau ein Schritt, der Balken folgt ihr.
  await page.locator(`[data-layer-list] [data-layer-id="${text.id}"] .layer-select`).click();
  await property(page, "end").selectOption("");
  expect((await visibleBar(page, text.id)).end).toBeCloseTo(100, 1);
  await expect(page.locator("[data-page-save-state]")).not.toHaveText("Alle Änderungen gespeichert");
  await page.locator("[data-editor-undo]").click();
  await expect(property(page, "end")).toHaveValue("with_voice");
  expect((await visibleBar(page, text.id)).end).toBeCloseTo(textBar.end, 1);
  await expect(page.locator("[data-editor-undo]")).toBeDisabled();
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");
});

interface PreviewSample { at: number; playhead: number; sounds: number; soundTime: number; soundPaused: boolean;
  videoTime: number; videoPaused: boolean; videoVisible: boolean; textVisible: boolean }
interface PreviewProbe { samples: PreviewSample[]; seeks: number }

/** Schreibt je Bild Abspielkopf, Ton und Video der Vorschau mit; `seeks` zählt Sprünge im Ton. */
async function watchPreview(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const probe = { samples: [] as PreviewSample[], seeks: 0 };
    (window as unknown as { previewProbe: typeof probe }).previewProbe = probe;
    const sounds: HTMLAudioElement[] = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      // Ein Element ohne Datei gibt der Klick nur für die Stimme frei.
      if (this instanceof HTMLAudioElement && this.src && !sounds.includes(this)) {
        sounds.push(this);
        this.addEventListener("seeking", () => { probe.seeks += 1; });
      }
      return play.call(this);
    };
    const visible = (id: string): boolean => {
      const element = document.querySelector(`[data-canvas] [data-layer-id="${id}"]`);
      return element !== null && getComputedStyle(element).visibility === "visible";
    };
    const sample = (): void => {
      const playhead = document.querySelector("[data-timeline-playhead]");
      const video = document.querySelector<HTMLVideoElement>("[data-canvas] video");
      const sound = sounds.at(-1);
      if (playhead && video) probe.samples.push({ at: performance.now(), playhead: Number(playhead.getAttribute("aria-valuenow")),
        sounds: sounds.length, soundTime: sound?.currentTime ?? 0, soundPaused: sound?.paused ?? true,
        videoTime: video.currentTime, videoPaused: video.paused, videoVisible: visible("clip"), textVisible: visible("text") });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

const previewProbe = (page: Page): Promise<PreviewProbe> =>
  page.evaluate(() => (window as unknown as { previewProbe: PreviewProbe }).previewProbe);
const lastSample = async (page: Page): Promise<PreviewSample> => (await previewProbe(page)).samples.at(-1)!;

test("Umschalten während der Wiedergabe: Sound läuft ohne Sprung weiter, Video folgt dem Abspielkopf", async ({ page }) => {
  test.setTimeout(90_000);
  const sound = await uploadTone(page, 20_000);
  // Länger als die Messung dauert: Ein beendetes Video bliebe stehen, während der Abspielkopf weiterläuft.
  const video = await uploadVideo(page, 8_000);
  const name = await saveAlert(page, voiceDoc([videoLayer(video.id), textLayer()], sound.id));
  await watchPreview(page);
  await openAlert(page, name);
  // Das Ende des Texts an seiner Marke, den Start des Videos unter „Alert“ setzen, speichern und neu laden.
  await selectLayer(page, "text");
  await property(page, "end").selectOption("with_voice");
  await voiceOrder(page, "before");
  await save(page);
  await openAlert(page, name);
  const doc = await savedDoc(page, name);
  expect(doc.layers.map((layer) => [layer.id, layer.start, layer.end]))
    .toEqual([["clip", "after_voice", undefined], ["text", undefined, "with_voice"]]);
  // Die Stimme wartet höchstens 4 s auf den Sound und endet bei 9 s.
  await expect(page.locator("[data-timeline-readout]")).toContainText(`sichtbar ${seconds(9_000 + video.ms)} s`);

  if (await page.locator("[data-preview-sound]").getAttribute("aria-pressed") !== "true") await page.locator("[data-preview-sound]").click();
  await page.locator("[data-preview-loop]").check();
  await page.locator("[data-editor-play]").click();
  await expect.poll(async () => (await lastSample(page)).soundTime).toBeGreaterThan(1);
  const before = await lastSample(page);
  expect(before).toMatchObject({ sounds: 1, soundPaused: false, videoPaused: true, videoVisible: false, textVisible: true });
  expect(before.videoTime).toBeLessThan(0.1);

  await voiceOrder(page, "with");
  expect((await visibleBar(page, "clip")).start).toBe(0);
  // Der Ton spielt dasselbe Element an seiner Stelle weiter, das Video läuft von der Stelle des Abspielkopfs.
  await expect.poll(async () => (await lastSample(page)).playhead).toBeGreaterThan(before.playhead + 1_500);
  const { samples, seeks } = await previewProbe(page);
  const round = samples.filter((entry) => entry.sounds > 0);
  expect(round.at(-1)!.sounds).toBe(1);
  expect(seeks).toBe(0);
  expect(round.filter((entry, index) => index > 0 && entry.soundTime < round[index - 1]!.soundTime)).toEqual([]);
  const lag = (entry: PreviewSample): number => entry.playhead / 1_000 - entry.soundTime;
  const after = round.at(-1)!;
  expect(after.soundPaused).toBe(false);
  expect(after.soundTime).toBeGreaterThan(before.soundTime + 1);
  expect(Math.abs(lag(after) - lag(before))).toBeLessThan(mediaSlack);
  const together = round.filter((entry) => entry.videoVisible && !entry.videoPaused);
  expect(together.length).toBeGreaterThan(10);
  // Verglichen wird das letzte Bild mit laufendem Video.
  const videoLag = (entry: PreviewSample): number => entry.playhead / 1_000 - entry.videoTime;
  expect(together.at(-1)!.playhead).toBeGreaterThan(before.playhead + 1_500);
  expect(Math.abs(videoLag(together.at(-1)!))).toBeLessThan(mediaSlack);

  // Nach der Runde beginnt alles wieder bei 0, der Ton mit einem neuen Element.
  await expect.poll(async () => (await lastSample(page)).sounds, { timeout: 25_000 }).toBe(2);
  await expect.poll(async () => (await lastSample(page)).soundTime).toBeGreaterThan(0.3);
  const next = (await previewProbe(page)).samples.filter((entry) => entry.sounds === 2);
  expect(next[0]!.playhead / 1_000).toBeLessThan(mediaSlack);
  expect(next[0]!.soundTime).toBeLessThan(mediaSlack);
  expect(next[0]!.videoTime).toBeLessThan(mediaSlack);
  const running = next.filter((entry) => entry.videoVisible && !entry.videoPaused);
  expect(Math.abs(videoLag(running.at(-1)!))).toBeLessThan(mediaSlack);
  await page.locator("[data-editor-play]").click();
});

interface OverlayFrame { voiceTime: number; voiceOver: boolean; videoTime: number; videoPaused: boolean; videoMuted: boolean;
  videoVisible: boolean; textVisible: boolean }
interface OverlayProbe { sockets: WebSocket[]; sent: Array<{ at: number; value: { t?: string; reason?: string; caps?: string[]; delivery_id?: string } }>;
  frames: OverlayFrame[] }

/**
 * Öffnet die Overlay-Seite des Workers. Mitgeschrieben werden ihre Nachrichten und je Bild Stimme, Video und Text.
 * `withoutOrder` nimmt dem `hello` die Fähigkeit, wie es eine länger offene Seite sendet.
 */
async function openOverlay(page: Page, withoutOrder = false): Promise<Page> {
  const { links } = await call<{ links: { overlay: string } }>(page, "GET", "/links");
  const overlay = await page.context().newPage();
  await overlay.setViewportSize({ width: 960, height: 540 });
  await overlay.addInitScript((withoutOrder) => {
    const probe: OverlayProbe = { sockets: [], sent: [], frames: [] };
    (window as unknown as { overlayProbe: OverlayProbe }).overlayProbe = probe;
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) { super(url, protocols); probe.sockets.push(this); }
      override send(data: string): void {
        let outgoing = data;
        try {
          const value = JSON.parse(data) as OverlayProbe["sent"][number]["value"];
          if (withoutOrder && value.caps) {
            value.caps = value.caps.filter((cap) => cap !== "after_voice");
            outgoing = JSON.stringify(value);
          }
          probe.sent.push({ at: performance.now(), value });
          // Den Alert stellt der Test zu, der Server kennt ihn nicht und beendete ihn auf `started` mit `stop`.
          if (value.t === "started") return;
        } catch { /* ping und andere Klartexte */ }
        super.send(outgoing);
      }
    };
    const voices: HTMLAudioElement[] = [];
    let voiceOver = false;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (this instanceof HTMLAudioElement) {
        voices.push(this);
        for (const type of ["ended", "error"]) this.addEventListener(type, () => { voiceOver = true; });
      }
      return play.call(this);
    };
    const visible = (element: Element | null | undefined): boolean =>
      element != null && getComputedStyle(element).visibility === "visible";
    const sample = (): void => {
      const video = document.querySelector<HTMLVideoElement>("#canvas video");
      if (video) probe.frames.push({ voiceTime: voices.at(-1)?.currentTime ?? 0, voiceOver, videoTime: video.currentTime,
        videoPaused: video.paused, videoMuted: video.muted, videoVisible: visible(video),
        textVisible: visible(document.querySelector('#canvas [data-layer-id="text"]')) });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, withoutOrder);
  await overlay.goto(links.overlay);
  await expect.poll(async () => (await overlayProbe(overlay)).sent.some((entry) => entry.value.t === "hello")).toBe(true);
  // Eine Geste für den Ton, wie sie OBS nicht braucht.
  await overlay.mouse.click(5, 5);
  return overlay;
}

function overlayProbe(overlay: Page): Promise<Pick<OverlayProbe, "sent" | "frames">> {
  return overlay.evaluate(() => {
    const { sent, frames } = (window as unknown as { overlayProbe: OverlayProbe }).overlayProbe;
    return { sent, frames };
  });
}

interface VoiceFile { url: string; ms: number }

/** Szene und Frist, wie sie der Server für eine Seite mit Zuschnitt baut. */
function voiceScene(doc: AlertDocument, video: Uploaded, voice: VoiceFile, trim: { start: number; end: number } | null) {
  const media: SceneMedia = { urls: new Map([[video.id, { url: video.url, kind: "video" }]]), available: new Set([video.id]),
    soundUrl: null, fileDurations: new Map([[video.id, video.ms]]),
    rows: new Map([[video.id, { r2_key: "clip", kind: "video", duration_ms: video.ms,
      trim_start_ms: trim?.start ?? null, trim_end_ms: trim?.end ?? null }]]) };
  const composed = composeAlertScene({ storedDoc: doc, doc, choice: null, lengthState: "normal",
    event: { type: "channel.subscribe", placeholders: { name: "Testname" } }, canvas: { w: 1920, h: 1080 },
    ttsUrl: voice.url, ttsMs: voice.ms, textOverride: null, aiText: null }, media);
  return composed.trim ? { scene: applySceneTrim(composed.scene, composed.trim), deadlineMs: composed.trim.deadline_ms }
    : { scene: composed.scene, deadlineMs: composed.deadlineMs };
}

/** Stellt der Seite einen Alert über ihre offene Verbindung zu. */
async function deliver(overlay: Page, alert: ReturnType<typeof voiceScene>): Promise<void> {
  await overlay.evaluate(({ scene, deadlineMs }) => {
    const socket = (window as unknown as { overlayProbe: OverlayProbe }).overlayProbe.sockets.at(-1)!;
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ t: "alert", id: "ablauf",
      delivery_id: "ablauf-1", deadline_ms: deadlineMs, scene }) }));
  }, alert);
}

/** Wartet auf das Ende und liefert die Zeit seit dem Beginn samt allen Bildern. */
async function finished(overlay: Page, timeout: number): Promise<{ lengthMs: number; frames: OverlayFrame[] }> {
  const of = async (type: string) => (await overlayProbe(overlay)).sent.filter((entry) => entry.value.t === type);
  await expect.poll(async () => (await of("done")).map((entry) => entry.value.reason), { timeout }).toEqual(["ok"]);
  const { frames } = await overlayProbe(overlay);
  return { lengthMs: (await of("done"))[0]!.at - (await of("started"))[0]!.at, frames };
}

const orderOutdated = async (page: Page): Promise<boolean> =>
  (await call<{ overlay_socket: { connected: boolean; order_outdated: boolean } }>(page, "GET", "/status")).overlay_socket.order_outdated;

test("Overlay: Das Video beginnt am Ende der Stimme von vorn", async ({ page }) => {
  const video = await uploadVideo(page);
  const voice = await uploadTone(page, 2_000);
  const doc = voiceDoc([videoLayer(video.id, { start: "after_voice" }), textLayer({ end: "with_voice" })]);
  await saveAlert(page, doc);
  // Gegenprobe: Eine Seite ohne die Fähigkeit gilt als veraltet, die ausgelieferte nicht.
  const old = await openOverlay(page, true);
  await expect.poll(() => orderOutdated(page)).toBe(true);
  await old.close();
  const overlay = await openOverlay(page);
  expect((await overlayProbe(overlay)).sent.find((entry) => entry.value.t === "hello")!.value.caps).toContain("after_voice");
  await expect.poll(() => orderOutdated(page)).toBe(false);

  const alert = voiceScene(doc, video, voice, null);
  expect(alert.scene).toMatchObject({ visible_ms: voice.ms + video.ms, after_voice: { voice_end_ms: voice.ms, rest_ms: video.ms } });
  await deliver(overlay, alert);
  await expect.poll(async () => (await overlayProbe(overlay)).frames.at(-1)?.voiceTime ?? 0).toBeGreaterThan(0.5);
  await shot(overlay, "overlay-vor-uebergang");
  await expect.poll(async () => (await overlayProbe(overlay)).frames.at(-1)?.videoVisible).toBe(true);
  await shot(overlay, "overlay-nach-uebergang");

  const { lengthMs, frames } = await finished(overlay, 15_000);
  // Solange gesprochen wird, steht das Video unsichtbar, stumm und angehalten an seinem Anfang.
  const speaking = frames.filter((frame) => !frame.voiceOver && frame.voiceTime > 0);
  expect(speaking.length).toBeGreaterThan(10);
  expect(speaking.filter((frame) => frame.videoVisible || !frame.videoPaused || !frame.videoMuted || frame.videoTime > 0.05)).toEqual([]);
  expect(speaking.every((frame) => frame.textVisible)).toBe(true);
  expect(Math.max(...frames.map((frame) => frame.voiceTime))).toBeGreaterThan(1.8);
  // Danach läuft es mit Ton von vorn bis zum Ende, und der Text ist weg.
  const playing = frames.filter((frame) => frame.videoVisible);
  expect(playing[0]!.voiceOver).toBe(true);
  expect(playing[0]!.videoTime).toBeLessThan(mediaSlack);
  expect(playing.at(-1)!.videoTime).toBeGreaterThan(video.ms / 1_000 - 0.3);
  expect(playing.some((frame) => frame.videoMuted)).toBe(false);
  // Den Text blendet ein Timer im selben Augenblick aus; ein einzelnes Bild kann noch beides zeigen.
  expect(playing.filter((frame) => frame.textVisible).length).toBeLessThanOrEqual(1);
  expect(lengthMs).toBeGreaterThan(voice.ms + video.ms - 200);
});

test("Overlay: Ohne Sprachdatei beginnt das zugeschnittene Video sofort", async ({ page }) => {
  const video = await uploadVideo(page);
  const doc = voiceDoc([videoLayer(video.id, { start: "after_voice" }), textLayer({ end: "with_voice" })]);
  const overlay = await openOverlay(page);
  const missing = overlay.waitForResponse((response) => response.url().includes("fehlt.wav"));
  await deliver(overlay, voiceScene(doc, video, { url: "/media/c/4567/fehlt.wav", ms: 8_000 }, { start: 300, end: 1_300 }));
  expect((await missing).status()).toBe(404);

  const { lengthMs, frames } = await finished(overlay, 15_000);
  // Der Ausschnitt dauert 1 s; auf die geplanten 8 s Stimme wartet niemand.
  expect(lengthMs).toBeGreaterThan(900);
  expect(lengthMs).toBeLessThan(5_000);
  const playing = frames.filter((frame) => frame.videoVisible);
  expect(playing.length).toBeGreaterThan(10);
  expect(playing[0]!.videoTime).toBeLessThan(0.6);
  expect(playing.filter((frame) => frame.videoTime < 0.23 || frame.videoTime > 1.37)).toEqual([]);
  expect(playing.at(-1)!.videoTime).toBeGreaterThan(1);
  // Nichts wurde gesprochen, also bleibt auch der Text bis zum Schluss.
  expect(playing.every((frame) => frame.textVisible)).toBe(true);
});

for (const size of [{ width: 1519, height: 739 }, { width: 1420, height: 739 }, { width: 360, height: 740 }]) {
  test(`Panel und Zeitleiste passen bei ${size.width} × ${size.height} px`, async ({ page }) => {
    const video = await uploadVideo(page);
    const name = await saveAlert(page, voiceDoc([videoLayer(video.id, { start: "after_voice" }), textLayer({ end: "with_voice" })]));
    await page.setViewportSize(size);
    await openAlert(page, name);
    for (const layer of ["text", "clip"]) {
      await page.locator(`[data-layer-list] [data-layer-id="${layer}"] .layer-select`).click();
      for (const tab of ["Alert", "Ebene"] as const) {
        await panelTab(page, tab).click();
        await expect(panelTab(page, tab)).toHaveAttribute("aria-selected", "true");
        await expect(panelTab(page, tab)).toBeInViewport({ ratio: 1 });
        const measured = await page.evaluate(() => {
          const panel = document.querySelector<HTMLElement>(".editor-properties")!;
          const properties = panel.querySelector<HTMLElement>("[data-properties]")!;
          const order = properties.querySelector<HTMLElement>("[data-layer-order]");
          return {
            panel: Math.round(panel.getBoundingClientRect().width),
            scrollers: [panel, ...panel.querySelectorAll<HTMLElement>("*")].filter((element) => element.tagName !== "TEXTAREA" &&
              ["auto", "scroll"].includes(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight)
              .map((element) => element.hasAttribute("data-properties") ? "properties" : element.className),
            sideways: [document.documentElement, panel, properties, document.querySelector("[data-timeline]")!]
              .map((element) => element.scrollWidth - element.clientWidth),
            orderBelow: order && order.offsetParent !== null
              ? Math.round(order.getBoundingClientRect().bottom - properties.getBoundingClientRect().bottom) : null
          };
        });
        const label = `${layer}/${tab}: ${JSON.stringify(measured)}`;
        if (process.env.SHOT_DIR) console.info(size.width, label);
        await shot(page, `editor-${String(size.width)}-${layer}-${tab}`);
        expect(measured.scrollers, label).toEqual(["properties"]);
        expect(measured.sideways, label).toEqual([0, 0, 0, 0]);
        if (tab === "Ebene" && size.width === 1519) expect(measured.orderBelow, label).toBeLessThanOrEqual(0);
      }
    }
    await selectLayer(page, "text");
    for (const [edge, value, text] of [["end", "", "Am Ende des Alerts"], ["start", "after_voice", "Am Sprachende"]] as const) {
      await property(page, edge).selectOption(value);
      await expect(shown(page, edge)).toHaveText(text);
    }
    // Der Klick auf die Zeile führt auch aus „Alert“ zur Ebene.
    await panelTab(page, "Alert").click();
    await page.locator('[data-timeline-track="clip"]').click();
    await expect(panelTab(page, "Ebene")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("[data-layer-list] .layer-row.is-selected")).toHaveAttribute("data-layer-id", "clip");
  });
}
