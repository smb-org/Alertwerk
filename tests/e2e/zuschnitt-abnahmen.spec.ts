import { openView } from "./navigation";
import { Buffer } from "node:buffer";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { createStandardAlertDocument } from "../../src/composition-presets";
import type { AlertDocument, VideoLayer } from "../../src/shared/types";
import { rangeMedia, recordWebm } from "./recorded-video";
import { settingsPath, type E2ESession } from "./session";

/*
 * Abnahmen für das Zuschneiden von Videos gegen den echten Worker: Szene, Frist, Warteschlange und Alarme kommen vom
 * Server, nichts davon ist für den Test verkürzt. Der Browser bekommt höchstens eine langsamere Medienleitung.
 */

const port = process.env.E2E_PORT ?? "22175";
const api = "/api/c/4567";
/** Eine Bildzeit gilt als im Ausschnitt, wenn sie höchstens zwei Bilder (30 fps) daneben liegt. */
const frameSlack = 0.07;

interface Created { media: number[]; alerts: number[] }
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
      { alerts: Array<{ id: number; revision: number; record_id: string }> };
    for (const alert of alerts.filter((item) => created.alerts.includes(item.id))) {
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

interface ApiResult<T> { status: number; body: T }

function call<T>(page: Page, method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
  return page.evaluate(async ({ method, url, body }) => {
    const response = await fetch(url, { method, ...(body === undefined ? {} :
      { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const text = await response.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* kein JSON */ }
    return { status: response.status, body: parsed };
  }, { method, url: `${api}${path}`, body }) as Promise<ApiResult<T>>;
}

async function uploadMedia(page: Page, name: string, type: string, bytes: Buffer, durationMs?: number):
  Promise<{ id: number; url: string }> {
  const media = await page.evaluate(async ({ url, name, type, base64, durationMs }) => {
    const body = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const response = await fetch(url, { method: "POST", body, headers: { "content-type": type, "x-aw-name": name,
      ...(durationMs === undefined ? {} : { "x-aw-duration-ms": String(durationMs) }) } });
    if (!response.ok) throw new Error(`Upload ${name} failed: ${response.status} ${await response.text()}`);
    return await response.json() as { id: number; url: string };
  }, { url: `${api}/media`, name, type, base64: bytes.toString("base64"), durationMs });
  createdByPage.get(page)!.media.push(media.id);
  return media;
}

async function trimMedia(page: Page, id: number, start: number | null, end: number | null): Promise<void> {
  const result = await call<unknown>(page, "PATCH", `/media/${String(id)}`, { trim_start_ms: start, trim_end_ms: end });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
}

function uniqueName(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)} ${Math.random().toString(36).slice(2, 7)}`;
}

/** Standard-Alert ohne Profilbild und Sprechanzeige, dazu eine Video-Ebene. */
function videoAlertDoc(mediaId: number, options: { loop: boolean; duration: AlertDocument["duration"];
  soundId?: number }): AlertDocument {
  const doc = createStandardAlertDocument();
  const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  const video: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: false,
    loop: options.loop, fit: "contain", x: 0, y: 0, w: 40, h: 40, z: 20, opacity: 1, enter: still, exit: still,
    states: ["normal", "neutral"] };
  return { ...doc, duration: options.duration, sound_media_id: options.soundId ?? null,
    layers: [...doc.layers.filter((layer) => layer.type !== "avatar" && layer.type !== "speaking"), video] };
}

async function createAlert(page: Page, doc: AlertDocument): Promise<number> {
  const result = await call<{ id?: number; error?: string }>(page, "POST", "/alerts",
    { name: uniqueName("Zuschnitt-Abnahme"), doc, expected_revision: 0 });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  createdByPage.get(page)!.alerts.push(result.body.id!);
  return result.body.id!;
}

async function sendTest(page: Page, alertId: number): Promise<string> {
  const result = await call<{ message_id?: string; error?: string }>(page, "POST", "/test",
    { type: "alertwerk.test", force_alert_id: alertId, run_fx: false });
  expect(result.status, JSON.stringify(result.body)).toBe(202);
  return result.body.message_id!;
}

interface EventItem { seq: number; message_id: string; status: string; replay_of: number | null; received_at: number }
interface EventDetail { event: EventItem; history: Array<{ status: string; phase: string | null; at: number; reason?: string }> }

async function findEvent(page: Page, messageId: string): Promise<EventItem | null> {
  const list = await call<{ events: EventItem[] }>(page, "GET", "/events?test=test&limit=100");
  return list.body.events.find((item) => item.message_id === messageId) ?? null;
}

async function eventDetail(page: Page, seq: number): Promise<EventDetail> {
  return (await call<EventDetail>(page, "GET", `/events/${String(seq)}`)).body;
}

async function waitForStatus(page: Page, messageId: string, status: string, timeout: number): Promise<EventItem> {
  await expect.poll(async () => (await findEvent(page, messageId))?.status, { timeout, intervals: [250] }).toBe(status);
  return (await findEvent(page, messageId))!;
}

/** Wartet, bis der Server das Ereignis regulär abgeschlossen hat, und gibt seinen Verlauf zurück. */
async function finishedOk(page: Page, seq: number): Promise<EventDetail> {
  await expect.poll(async () => (await eventDetail(page, seq)).event.status, { timeout: 10_000, intervals: [250] }).toBe("done");
  const detail = await eventDetail(page, seq);
  expect(detail.history.at(-1)).toMatchObject({ status: "done", reason: "ok" });
  expect(detail.history.filter((entry) => ["failed", "expired"].includes(entry.status))).toEqual([]);
  return detail;
}

async function overlayUrl(page: Page): Promise<string> {
  const links = await call<{ links?: { overlay?: string } }>(page, "GET", "/links");
  expect(links.body.links?.overlay).toBeTruthy();
  return links.body.links!.overlay!;
}

interface SocketEntry { at: number; dir: "in" | "out"; value: Record<string, unknown> }
interface Frame { at: number; delivery: string | null; time: number; visible: boolean }
interface OverlayProbe { socket: SocketEntry[]; frames: Frame[]; audio: Array<{ paused: boolean; time: number; ended: boolean }> }

/**
 * Öffnet eine Overlay-Seite am echten Worker. Ein Init-Skript schreibt mit, was über den Socket geht (die Verbindung
 * selbst bleibt unberührt), und tastet je Bild Zeit und Sichtbarkeit des Videos ab. `withoutCaps` nimmt dem `hello`
 * die Fähigkeiten, wie es eine Seite von vor dem Zuschnitt sendet. (Das HTML per Route umzuschreiben geht nicht:
 * Chromium sperrt dann den Socket zum lokalen Worker, `ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`.)
 */
async function openOverlay(page: Page, options: { withoutCaps?: boolean;
  media?: { path: string; handler: ReturnType<typeof rangeMedia> } } = {}): Promise<Page> {
  const url = await overlayUrl(page);
  const overlay = await page.context().newPage();
  // Before the page loads: with events already waiting, the alert and its video follow the `hello` at once.
  if (options.media) {
    const { path, handler } = options.media;
    await overlay.route((target) => target.pathname === path, handler);
  }
  await overlay.addInitScript((withoutCaps) => {
    const probe = { socket: [] as Array<{ at: number; dir: string; value: unknown }>,
      frames: [] as Array<{ at: number; delivery: string | null; time: number; visible: boolean }>,
      played: [] as HTMLMediaElement[], delivery: null as string | null };
    (window as unknown as { overlayProbe: typeof probe }).overlayProbe = probe;
    const Native = window.WebSocket;
    const record = (dir: string, data: unknown): void => {
      if (typeof data !== "string") return;
      try {
        const value = JSON.parse(data) as { t?: string; delivery_id?: string };
        if (dir === "in" && value.t === "alert") probe.delivery = value.delivery_id ?? null;
        probe.socket.push({ at: Date.now(), dir, value });
      } catch { /* ping und andere Klartexte */ }
    };
    class RecordingSocket extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener("message", (event) => record("in", event.data));
      }
    }
    const send = Native.prototype.send as (this: WebSocket, data: unknown) => void;
    (Native.prototype as unknown as { send: (data: unknown) => void }).send = function (this: WebSocket, data: unknown) {
      let outgoing = data;
      // Eine Seite von vor dem Zuschnitt: Ihr `hello` nennt keine Fähigkeiten, sonst ist es dasselbe.
      if (withoutCaps && typeof data === "string" && data.startsWith('{"t":"hello"')) {
        const hello = JSON.parse(data) as Record<string, unknown>;
        delete hello.caps;
        outgoing = JSON.stringify(hello);
      }
      record("out", outgoing);
      send.call(this, outgoing);
    };
    window.WebSocket = RecordingSocket;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) { probe.played.push(this); return play.call(this); };
    const sample = (): void => {
      const video = document.querySelector<HTMLVideoElement>("#canvas video");
      if (video) probe.frames.push({ at: Date.now(), delivery: probe.delivery, time: video.currentTime,
        visible: getComputedStyle(video).visibility === "visible" });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, options.withoutCaps === true);
  await overlay.goto(url);
  await expect.poll(() => probe(overlay).then((value) => value.socket.some((entry) =>
    entry.dir === "out" && entry.value.t === "hello"))).toBe(true);
  // Eine Geste für den Ton, wie sie OBS nicht braucht.
  await overlay.mouse.click(5, 5);
  return overlay;
}

function probe(overlay: Page): Promise<OverlayProbe> {
  return overlay.evaluate(() => {
    const value = (window as unknown as { overlayProbe: { socket: SocketEntry[]; frames: Frame[]; played: HTMLMediaElement[] } })
      .overlayProbe;
    return { socket: value.socket, frames: value.frames, audio: value.played.filter((item) => item.tagName === "AUDIO")
      .map((item) => ({ paused: item.paused, time: item.currentTime, ended: item.ended })) };
  });
}

interface AlertMessage { at: number; id: string; delivery_id: string; deadline_ms: number;
  scene: { visual_ms: number; visible_ms: number; start_wait_ms?: number; audio_end_ms?: number;
    sound: { url: string; ms?: number } | null;
    layers: Array<{ id: string; type: string; media?: { url: string; trim?: { start_ms: number; end_ms: number | null } } | null }> } }

/** Alle Zustellungen eines Ereignisses (`id` ist die seq) mit `started` und `done` der Seite. */
async function deliveries(overlay: Page, seq: number): Promise<Array<{ alert: AlertMessage; started?: number;
  done?: { at: number; reason: string }; frames: Frame[] }>> {
  const value = await probe(overlay);
  return value.socket.filter((entry) => entry.dir === "in" && entry.value.t === "alert" && entry.value.id === String(seq))
    .map((entry) => {
      const alert = { at: entry.at, ...entry.value } as unknown as AlertMessage;
      const reply = (type: string) => value.socket.find((item) => item.dir === "out" && item.value.t === type &&
        item.value.delivery_id === alert.delivery_id);
      const done = reply("done");
      return { alert, started: reply("started")?.at,
        done: done ? { at: done.at, reason: String(done.value.reason) } : undefined,
        frames: value.frames.filter((frame) => frame.delivery === alert.delivery_id) };
    });
}

async function playedOnce(overlay: Page, seq: number, timeout: number) {
  await expect.poll(async () => (await deliveries(overlay, seq)).map((entry) => entry.done?.reason ?? "läuft"),
    { timeout, intervals: [250] }).toEqual(["ok"]);
  return (await deliveries(overlay, seq))[0]!;
}

const videoLayerOf = (alert: AlertMessage) => alert.scene.layers.find((layer) => layer.type === "video")!;
const shown = (frames: Frame[]) => frames.filter((frame) => frame.visible);

function expectInsideClip(frames: Frame[], startS: number, endS: number): void {
  const visible = shown(frames);
  expect(visible.length).toBeGreaterThan(10);
  for (const frame of visible) {
    expect(frame.time).toBeGreaterThanOrEqual(startS - frameSlack);
    expect(frame.time).toBeLessThanOrEqual(endS + frameSlack);
  }
}

/** Range-Antworten wie der Worker, aber die Teile hinter dem ersten Viertel kommen frühestens `delayMs` später. */
function slowSeek(body: Buffer, delayMs: number): { handler: ReturnType<typeof rangeMedia>; releasedAt: () => number } {
  let firstAt = 0;
  let releasedAt = 0;
  const handler = rangeMedia(body, { firstBytes: Math.floor(body.length / 4), later: async () => {
    firstAt ||= Date.now();
    const wait = firstAt + delayMs - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    releasedAt ||= Date.now();
  } });
  return { handler, releasedAt: () => releasedAt };
}

function silentWav(durationMs: number): Buffer {
  const rate = 8000;
  const samples = Math.round(rate * durationMs / 1000);
  const wav = Buffer.alloc(44 + samples, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}

async function ensureLayerMenu(page: Page): Promise<void> {
  const details = page.locator(".layer-add-menu details");
  if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open))) await details.locator("summary").click();
}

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
  await checklist.getByRole("button", { name: `${name} zuschneiden` }).click();
  const dialog = page.getByRole("dialog", { name: "Video zuschneiden" });
  await dialog.getByRole("spinbutton", { name: "Start bei" }).fill("0.3");
  await dialog.getByRole("spinbutton", { name: "Ende bei" }).fill("1.3");
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(page.locator("[data-toast]")).toContainText("Zuschnitt gespeichert.");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-page-save-state]")).toHaveText("Alle Änderungen gespeichert");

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
  expect((await probe(overlay)).socket.find((entry) => entry.value.t === "hello")?.value.caps).toEqual(["trim", "after_voice", "voice_parts"]);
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

/** Video mit Start im Zuschnitt, feste Dauer 60 s, wiederholt; optional ein Begleitton. */
async function sixtySecondAlert(page: Page, withSound: boolean) {
  const recorded = await recordWebm(page);
  const video = await uploadMedia(page, `e2e-sprung-${String(withSound)}.webm`, "video/webm", recorded.body,
    recorded.durationMs);
  await trimMedia(page, video.id, 400, null);
  // Länger als das ganze Budget; gespeichert mit der Obergrenze, wie sie das Dashboard beim Hochladen schickt.
  const sound = withSound ? await uploadMedia(page, "e2e-begleitton.wav", "audio/wav", silentWav(70_000), 60_000) : null;
  const alertId = await createAlert(page, videoAlertDoc(video.id, { loop: true,
    duration: { mode: "fixed", min_ms: 60_000, max_ms: 60_000 }, ...(sound ? { soundId: sound.id } : {}) }));
  return { recorded, video, alertId };
}

function expectSixtySecondPlayback(played: Awaited<ReturnType<typeof playedOnce>>, releasedAt: number, fileS: number): void {
  expect(played.alert.scene.visible_ms).toBe(56_000);
  expect(played.alert.scene.start_wait_ms).toBe(2_000);
  expect(played.alert.deadline_ms).toBe(60_000);
  expect(videoLayerOf(played.alert).media?.trim).toEqual({ start_ms: 400, end_ms: null });
  // Der Sprung war langsam, aber innerhalb der Wartezeit: Die Uhr lief erst danach los.
  expect(releasedAt).toBeGreaterThan(played.alert.at + 900);
  expect(played.started!).toBeGreaterThanOrEqual(releasedAt);
  expect(played.started! - played.alert.at).toBeLessThan(2_200);
  // 56 s sichtbar, `done` regulär und vor Ablauf der 60 s ab Empfang.
  expect(played.done!.reason).toBe("ok");
  expect(played.done!.at - played.started!).toBeGreaterThan(55_800);
  expect(played.done!.at - played.alert.at).toBeLessThan(60_000);
  const visible = shown(played.frames);
  expect(visible.at(-1)!.at - visible[0]!.at).toBeGreaterThan(55_000);
  expectInsideClip(played.frames, 0.4, fileS);
}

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

test("Queue-Fristen hinter einem Alert mit Startreserve und langsamem Sprung", async ({ page }) => {
  test.setTimeout(420_000);
  // Ohne verbundenes Overlay warten die Ereignisse in der Warteschlange; so erreicht eines ehrlich das Ende seiner
  // 120-s-Frist, während der Vorgänger noch läuft. Wartet von einem früheren Test noch etwas, verfällt es spätestens
  // mit seiner eigenen Frist.
  await expect.poll(async () => {
    const status = await call<{ overlay_socket: { connected: boolean }; queue_size: number }>(page, "GET", "/status");
    return { connected: status.body.overlay_socket.connected, queued: status.body.queue_size };
  }, { timeout: 130_000, intervals: [1_000] }).toEqual({ connected: false, queued: 0 });
  const { recorded, video, alertId } = await sixtySecondAlert(page, false);
  const shortAlert = await createAlert(page, { ...createStandardAlertDocument(),
    layers: createStandardAlertDocument().layers.filter((layer) => layer.type !== "avatar" && layer.type !== "speaking") });
  const t0 = Date.now();
  const leading = await sendTest(page, alertId);
  const expiring = await sendTest(page, shortAlert);
  await page.waitForTimeout(Math.max(0, t0 + 15_000 - Date.now()));
  const delivered = await sendTest(page, shortAlert);
  const [leadingEvent, expiringEvent, deliveredEvent] = await Promise.all(
    [leading, expiring, delivered].map((id) => findEvent(page, id).then((item) => item!)));
  for (const item of [leadingEvent, expiringEvent, deliveredEvent]) expect(item.status).toBe("queued");

  // Nach 70 s kommt das Overlay. Der Vorgänger belegt die Bühne mit Startreserve und langsamem Sprung bis gut
  // 2 min nach dem ersten Ereignis: Das zweite verfällt dabei, das dritte hat noch Frist.
  await page.waitForTimeout(Math.max(0, t0 + 70_000 - Date.now()));
  const seek = slowSeek(recorded.body, 1_200);
  const overlay = await openOverlay(page, { media: { path: video.url, handler: seek.handler } });

  const expired = await waitForStatus(page, expiring, "expired", 60_000);
  const expiredDetail = await eventDetail(page, expired.seq);
  const expiredEntry = expiredDetail.history.at(-1)!;
  expect(expiredEntry).toMatchObject({ status: "expired", reason: "queue_ttl" });
  // Verfallen zur Frist, nicht erst am Ende des Vorgängers.
  expect(expiredEntry.at - expired.received_at).toBeGreaterThanOrEqual(120_000);
  expect(expiredEntry.at - expired.received_at).toBeLessThan(123_000);

  const lead = await playedOnce(overlay, leadingEvent.seq, 75_000);
  expectSixtySecondPlayback(lead, seek.releasedAt(), recorded.durationMs / 1000);
  expect(lead.done!.at).toBeGreaterThan(expiringEvent.received_at + 120_000);
  expect(lead.done!.at).toBeLessThan(deliveredEvent.received_at + 120_000);

  // Das dritte Ereignis wird zugestellt, kurz vor Ablauf seiner Frist, und endet regulär.
  const last = await playedOnce(overlay, deliveredEvent.seq, 15_000);
  expect(last.alert.at - deliveredEvent.received_at).toBeGreaterThan(100_000);
  expect(last.alert.at - deliveredEvent.received_at).toBeLessThan(120_000);
  expect(await deliveries(overlay, expired.seq)).toEqual([]);
  await finishedOk(page, deliveredEvent.seq);
  await finishedOk(page, leadingEvent.seq);
  // Danach ist die Bühne frei und nichts wartet mehr.
  const after = await call<{ queue_size: number }>(page, "GET", "/status");
  expect(after.body.queue_size).toBe(0);
  const open = (await call<{ events: EventItem[] }>(page, "GET", "/events?test=test&limit=100")).body.events
    .filter((item) => ["queued", "playing"].includes(item.status));
  expect(open).toEqual([]);
});
