import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";

const require = createRequire(import.meta.url);
const requireFromWrangler = createRequire(require.resolve("../node_modules/wrangler/package.json"));
const esbuild = requireFromWrangler("esbuild");
let resolveIdentify;
const identifySent = new Promise((resolve) => { resolveIdentify = resolve; });
const bundle = await esbuild.build({
  entryPoints: ["src/stage.ts"],
  bundle: true,
  format: "iife",
  globalName: "OverlayBundle",
  platform: "browser",
  target: "es2022",
  keepNames: true,
  write: false
});
const bundleContext = { crypto: globalThis.crypto, TextEncoder, URL, URLSearchParams, btoa };
runInNewContext(bundle.outputFiles[0].text, bundleContext);
const html = bundleContext.OverlayBundle.renderOverlayHtml("overlay-test-token", "https://alertwerk.test").body;
const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/u)?.[1];
assert.ok(script, "overlay client script is rendered");

class BrowserSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static sockets = [];

  constructor(url) {
    this.url = String(url);
    this.readyState = 0;
    this.listeners = new Map();
    this.sent = [];
    BrowserSocket.sockets.push(this);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  send(value) {
    const encoded = String(value);
    this.sent.push(encoded);
    const packet = JSON.parse(encoded);
    if (this.url.startsWith("ws://127.0.0.1:4455") && packet.op === 1) resolveIdentify(packet);
  }
  close() { this.readyState = 3; this.dispatch("close", { code: 1000, reason: "closed" }); }

  dispatch(type, event = {}) {
    if (type === "open") this.readyState = 1;
    const value = { target: this, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(value);
    this[`on${type}`]?.(value);
  }
}

const browserWindow = new Window();
const document = browserWindow.document;
document.body.innerHTML = '<div id="root"><div id="canvas"></div></div>';
const canvas = document.getElementById("canvas");
const root = document.getElementById("root");
Object.defineProperty(browserWindow, "CSS", { configurable: true, value: { supports: () => true } });
Object.defineProperty(browserWindow, "matchMedia", { configurable: true, value: () => ({ matches: false }) });
const timers = [];
const frames = [];
let currentTime = 0;
const browserContext = {
  WebSocket: BrowserSocket,
  URL,
  URLSearchParams,
  TextEncoder,
  crypto: globalThis.crypto,
  btoa,
  location: { hash: "#obs=127.0.0.1:4455&pw=bundle-test-password" },
  document,
  innerWidth: 1920,
  innerHeight: 1080,
  addEventListener() {},
  performance: { now: () => currentTime },
  requestAnimationFrame(callback) { const frame = { callback, cancelled: false }; frames.push(frame); return frame; },
  cancelAnimationFrame(frame) { if (frame) frame.cancelled = true; },
  setTimeout(callback, delay) {
    const timer = { callback, delay, at: currentTime + Math.max(0, delay), cancelled: false };
    timers.push(timer);
    return timer;
  },
  clearTimeout(timer) { if (timer) timer.cancelled = true; },
  setInterval() { return 1; },
  clearInterval() {},
  sessionStorage: { getItem() { return null; }, setItem() {} },
  Math,
  Date,
  JSON,
  Object,
  String,
  Number,
  Array,
  Promise
};
runInNewContext(script, browserContext);
const advanceTo = (targetTime) => {
  while (true) {
    const timer = timers.filter((entry) => !entry.cancelled && entry.at <= targetTime)
      .sort((left, right) => left.at - right.at)[0];
    if (!timer) break;
    timer.cancelled = true;
    currentTime = Math.max(currentTime, timer.at);
    timer.callback();
  }
  currentTime = targetTime;
  const pendingFrames = frames.splice(0);
  for (const frame of pendingFrames) if (!frame.cancelled) frame.callback(currentTime);
};
assert.equal(root.style.width, "1920px", "overlay initializes the scene root before opening its socket");
assert.equal(root.style.height, "1080px", "overlay sizes its configured scene root");
const [linkSocket] = BrowserSocket.sockets;
assert.ok(linkSocket, "overlay opens its channel socket");
linkSocket.dispatch("open");
const effectScene = {
  canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 4000, visible_ms: 5000,
  volume: 0.5, sound: null, tts: null,
  layers: [
    { id: "bundle_title", type: "text", x: 10, y: 10, w: 60, h: 20, z: 1, opacity: 1,
      enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
      text: "Bundle <b>safe</b>", style: { font: "Schibsted Grotesk", weight: 700, size_pct: 10, color: "#ffffff",
        stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 1, bg: null },
      fx: { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" } },
    { id: "bundle_panel", type: "shape", x: 5, y: 35, w: 40, h: 30, z: 0, opacity: 1,
      enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
      shape: "rounded", radius_pct: 8, fill: { color: "#17181bf0" }, border: null, glow: null,
      fx: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "forward" } }
  ]
};
linkSocket.dispatch("message", { data: JSON.stringify({ t: "alert", id: "bundle-effects", delivery_id: "bundle-delivery",
  deadline_ms: 5000, scene: effectScene }) });
assert.equal(canvas.querySelector('[data-layer-id="bundle_title"] [data-fx-type="shiny"]')?.textContent, "Bundle <b>safe</b>",
  "generated overlay factory mounts Shiny using text content in the extracted production-style script");
assert.ok(canvas.querySelector('[data-layer-id="bundle_panel"] [data-fx-type="aurora"]'),
  "generated overlay factory mounts Aurora for the effect-bearing alert");
const firstFrame = frames.shift();
if (firstFrame && !firstFrame.cancelled) { currentTime += 34; firstFrame.callback(currentTime); }
assert.ok(canvas.querySelector('[data-fx-type="shiny"]')?.getAttribute("data-fx-phase"),
  "generated effect controller seeks from the overlay animation-frame driver");
const animationRaceScene = {
  canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 3000, visible_ms: 3000,
  volume: 0.5, sound: null, tts: null,
  layers: [
    { id: "animation-race", type: "text", x: 10, y: 10, w: 60, h: 20, z: 1, opacity: 1,
      enter: { type: "fade", delay_ms: 2400, duration_ms: 300 },
      exit: { type: "fade", delay_ms: 0, duration_ms: 1000 }, text: "Animation race",
      style: { font: "Schibsted Grotesk", weight: 700, size_pct: 10, color: "#fff", stroke: null,
        shadow: null, align: "left", valign: "middle", max_lines: 1, bg: null } }
  ]
};
linkSocket.dispatch("message", { data: JSON.stringify({ t: "alert", id: "animation-race", delivery_id: "race-delivery",
  deadline_ms: 6000, scene: animationRaceScene }) });
const raceLayer = canvas.querySelector('[data-layer-id="animation-race"]');
assert.ok(raceLayer, "delayed entrance and exit regression fixture renders its layer");
advanceTo(2000);
advanceTo(2500);
assert.equal(raceLayer.style.opacity, "0",
  "cancels a delayed entrance when the 1000 ms fade-out exit begins at 2000 ms of a 3000 ms alert");
assert.match(raceLayer.style.transition, /1000ms ease/u, "runs the configured fade-out after canceling the entrance");
const delayedExitScene = {
  canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 3000, visible_ms: 3000,
  volume: 0.5, sound: null, tts: null,
  layers: [
    { id: "delayed-exit", type: "text", x: 10, y: 10, w: 60, h: 20, z: 1, opacity: 1,
      enter: { type: "fade", delay_ms: 2200, duration_ms: 100 },
      exit: { type: "fade", delay_ms: 700, duration_ms: 300 }, text: "Delayed layer exit",
      style: { font: "Schibsted Grotesk", weight: 700, size_pct: 10, color: "#fff", stroke: null,
        shadow: null, align: "left", valign: "middle", max_lines: 1, bg: null } }
  ]
};
linkSocket.dispatch("message", { data: JSON.stringify({ t: "alert", id: "delayed-exit", delivery_id: "delayed-delivery",
  deadline_ms: 6000, scene: delayedExitScene }) });
const delayedExitLayer = canvas.querySelector('[data-layer-id="delayed-exit"]');
assert.ok(delayedExitLayer, "delayed-exit regression fixture renders its layer");
advanceTo(4500);
assert.equal(delayedExitLayer.style.opacity, "0", "does not start a layer exit at the shared exit-window boundary");
advanceTo(4700);
assert.equal(delayedExitLayer.style.opacity, "1", "allows an entrance before that layer's delayed exit starts");
advanceTo(5200);
assert.equal(delayedExitLayer.style.opacity, "0", "starts the layer's fade-out at its own exit time");
assert.match(delayedExitLayer.style.transition, /300ms ease/u, "uses the delayed layer's configured exit duration");
const trimScene = {
  canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 3000, visible_ms: 3000,
  volume: 0.5, sound: null, tts: null, start_wait_ms: 2000,
  layers: [
    { id: "trimmed", type: "video", x: 0, y: 0, w: 50, h: 100, z: 0, opacity: 1,
      enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
      media: { url: "/m/trimmed.webm", kind: "video", trim: { start_ms: 1500, end_ms: 4000 } },
      fit: "contain", audio: false, loop: true }
  ]
};
const startedBefore = linkSocket.sent.filter((value) => JSON.parse(value).t === "started").length;
linkSocket.dispatch("message", { data: JSON.stringify({ t: "alert", id: "bundle-trim", delivery_id: "trim-delivery",
  deadline_ms: 7000, scene: trimScene }) });
const trimmedVideo = canvas.querySelector('[data-layer-id="trimmed"] video');
assert.ok(trimmedVideo, "bundled overlay renders the trimmed video layer");
assert.equal(trimmedVideo.getAttribute("data-trim-start-ms"), "1500", "bundled renderer marks the start of the clip");
assert.equal(trimmedVideo.getAttribute("data-trim-end-ms"), "4000", "bundled renderer marks the end of the clip");
assert.equal(trimmedVideo.getAttribute("data-trim-loop"), "true", "bundled renderer marks a repeating clip");
assert.equal(trimmedVideo.loop, false, "bundled renderer leaves repeating a clip to its guard");
assert.equal(trimmedVideo.currentTime, 1.5, "bundled renderer moves the video to the start of the clip");
const trimMedia = { readyState: 4, seeking: true };
for (const key of Object.keys(trimMedia)) Object.defineProperty(trimmedVideo, key, { configurable: true, get: () => trimMedia[key] });
trimmedVideo.dispatchEvent(new browserWindow.Event("canplay"));
const startedNow = () => linkSocket.sent.filter((value) => JSON.parse(value).t === "started").length;
assert.equal(startedNow(), startedBefore, "bundled overlay waits while the video still seeks to its start");
trimMedia.seeking = false;
trimmedVideo.dispatchEvent(new browserWindow.Event("seeked"));
assert.equal(startedNow(), startedBefore + 1, "bundled overlay starts once the video stands at its start");
linkSocket.dispatch("message", { data: JSON.stringify({ t: "obs", id: "bundle-check", scene: "Starting",
  return_scene: "Main", after_ms: 0 }) });
const obsSocket = BrowserSocket.sockets.find((socket) => socket.url.startsWith("ws://127.0.0.1:4455"));
assert.ok(obsSocket, "overlay opens OBS from the local fragment");
assert.equal(typeof obsSocket.onmessage, "function", "OBS page installs a message handler");
obsSocket.dispatch("open");
const challenge = "bundle-challenge";
const salt = "bundle-salt";
obsSocket.dispatch("message", { data: JSON.stringify({ op: 0, d: { authentication: { challenge, salt } } }) });
let identifyTimeout;
const identify = await Promise.race([identifySent, new Promise((_resolve, reject) => {
  identifyTimeout = setTimeout(() => reject(new Error("timed out waiting for OBS Identify")), 2_000);
})]);
clearTimeout(identifyTimeout);
assert.ok(identify, `overlay sends OBS identify: ${JSON.stringify(obsSocket.sent)}`);
const digest = (value) => createHash("sha256").update(value).digest("base64");
assert.equal(identify.d.authentication, digest(digest("bundle-test-password" + salt) + challenge));
obsSocket.dispatch("message", { data: JSON.stringify({ op: 2, d: {} }) });
obsSocket.dispatch("message", { data: JSON.stringify({ op: 7, d: { requestId: "aw-bundle-check",
  requestStatus: { result: true } } }) });
const returnTimer = timers.find((timer) => !timer.cancelled && timer.delay === 0);
assert.ok(returnTimer, "successful OBS change schedules its delayed return");
returnTimer.callback();
assert.ok(obsSocket.sent.map((value) => JSON.parse(value)).some((packet) => packet.d?.requestId === "aw-return-bundle-check"),
  "overlay sends the delayed return scene request");
obsSocket.dispatch("message", { data: JSON.stringify({ op: 7, d: { requestId: "aw-return-bundle-check",
  requestStatus: { result: false, comment: "scene unavailable" } } }) });
assert.equal(obsSocket.readyState, 3, "overlay closes OBS socket when the delayed return fails");
// Early end with an uncertain end (`end_uncertain`, `early_end`): the clock is the fake `performance.now`.
const noMotion = { type: "none", delay_ms: 0, duration_ms: 0 };
const clipLayer = (id, x, trim, exit = noMotion) => ({ id, type: "video", x, y: 0, w: 50, h: 100, z: 0, opacity: 1,
  enter: noMotion, exit, media: { url: `/m/${id}.webm`, kind: "video", trim }, fit: "contain", audio: false, loop: false });
const doneOf = (id) => linkSocket.sent.map((value) => JSON.parse(value)).filter((packet) => packet.t === "done" && packet.id === id);
/** Plays an alert whose videos stand at their start; returns the videos by layer and the time the clock started. */
const playEarly = (id, scene, deadline, prepare = () => undefined) => {
  linkSocket.dispatch("message", { data: JSON.stringify({ t: "alert", id, delivery_id: `${id}-delivery`, deadline_ms: deadline, scene }) });
  const videos = {};
  for (const layer of scene.layers) {
    const video = canvas.querySelector(`[data-layer-id="${layer.id}"] video`);
    const media = { readyState: 4, seeking: false, duration: Number.NaN, ended: false };
    for (const key of Object.keys(media)) Object.defineProperty(video, key, { configurable: true, get: () => media[key] });
    videos[layer.id] = { video, media };
  }
  prepare(videos);
  const startedAt = currentTime;
  Object.values(videos)[0].video.dispatchEvent(new browserWindow.Event("canplay"));
  assert.ok(linkSocket.sent.some((value) => JSON.parse(value).t === "started" && JSON.parse(value).id === id), `${id} starts`);
  return { videos, startedAt };
};
const fileEnds = ({ video, media }, seconds) => {
  media.ended = true;
  video.currentTime = seconds;
  video.pause();
  video.dispatchEvent(new browserWindow.Event("ended"));
};
{
  // Two clips without repetition and unknown file length: one holds at its trim end at 5 s, the other file ends at
  // 8 s instead of the estimated 25 s. The longest clip that really played decides.
  const scene = { canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 25000, visible_ms: 25000, volume: 0.5,
    sound: null, tts: null, start_wait_ms: 2000, end_uncertain: true, early_end: { layers: ["held", "short"], min_ms: 0 },
    layers: [clipLayer("held", 0, { start_ms: 0, end_ms: 5000 }), clipLayer("short", 50, { start_ms: 0, end_ms: 25000 })] };
  const { videos, startedAt } = playEarly("early-edge", scene, 27000);
  advanceTo(startedAt + 5000);
  videos.held.video.currentTime = 5;
  videos.held.video.dispatchEvent(new browserWindow.Event("timeupdate"));
  assert.equal(videos.held.video.paused, true, "a clip without repetition holds at the end of its trim");
  advanceTo(startedAt + 8000);
  fileEnds(videos.short, 8);
  advanceTo(startedAt + 8000);
  assert.deepEqual(doneOf("early-edge").map((packet) => packet.reason), ["ok"],
    "a clip held at the end of its trim counts as ended: the visible phase ends with the longest clip");
}
{
  // The file ends at 3 s instead of the estimated 10 s: the exit still plays, in the same length as at the regular end.
  const fade = { type: "fade", delay_ms: 0, duration_ms: 500 };
  const scene = { canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 10000, visible_ms: 10000, volume: 0.5,
    sound: null, tts: null, start_wait_ms: 2000, end_uncertain: true, early_end: { layers: ["fading"], min_ms: 0 },
    layers: [clipLayer("fading", 0, { start_ms: 0, end_ms: 10000 }, fade)] };
  const { videos, startedAt } = playEarly("early-exit", scene, 12000);
  const layer = canvas.querySelector('[data-layer-id="fading"]');
  advanceTo(startedAt + 3000);
  fileEnds(videos.fading, 3);
  advanceTo(startedAt + 3000);
  assert.equal(layer.isConnected, true, "the layer stays on the stage for its exit");
  assert.match(layer.style.transition, /opacity 500ms ease/u, "the exit runs with its configured length");
  assert.equal(layer.style.opacity, "0", "the exit fades the layer out");
  assert.deepEqual(doneOf("early-exit"), [], "done waits for the exit");
  advanceTo(startedAt + 3499);
  assert.deepEqual(doneOf("early-exit"), [], "done waits for the whole exit");
  advanceTo(startedAt + 3500);
  assert.deepEqual(doneOf("early-exit").map((packet) => packet.reason), ["ok"], "done follows right after the exit");
  assert.equal(layer.isConnected, false, "the stage is empty after the exit");

  // An end inside the regular exit window changes nothing: the exit already runs and ends at the visible end.
  const late = playEarly("early-late", { ...scene }, 12000);
  advanceTo(late.startedAt + 9700);
  fileEnds(late.videos.fading, 9.7);
  advanceTo(late.startedAt + 9999);
  assert.deepEqual(doneOf("early-late"), [], "an end in the exit window keeps the regular end");
  advanceTo(late.startedAt + 10000);
  assert.deepEqual(doneOf("early-late").map((packet) => packet.reason), ["ok"], "the regular end follows");
}
{
  // A named video fails or turns out empty after the other one ended: no deciding video runs any more.
  const scene = (id) => ({ canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 20000, visible_ms: 20000, volume: 0.5,
    sound: null, tts: null, start_wait_ms: 2000, end_uncertain: true, early_end: { layers: ["held", id], min_ms: 0 },
    layers: [clipLayer("held", 0, { start_ms: 0, end_ms: 2000 }), clipLayer(id, 50, { start_ms: 3000, end_ms: 20000 })] });
  const failing = playEarly("early-error", scene("broken"), 22000);
  advanceTo(failing.startedAt + 2000);
  failing.videos.held.video.currentTime = 2;
  failing.videos.held.video.dispatchEvent(new browserWindow.Event("timeupdate"));
  advanceTo(failing.startedAt + 4000);
  Object.defineProperty(failing.videos.broken.video, "error", { configurable: true, get: () => ({ code: 4 }) });
  failing.videos.broken.video.dispatchEvent(new browserWindow.Event("error"));
  advanceTo(failing.startedAt + 4000);
  assert.deepEqual(doneOf("early-error").map((packet) => packet.reason), ["ok"],
    "a load error of the last running named video ends the visible phase early");

  const empty = playEarly("early-empty", scene("short-file"), 22000);
  advanceTo(empty.startedAt + 2000);
  empty.videos.held.video.currentTime = 2;
  empty.videos.held.video.dispatchEvent(new browserWindow.Event("timeupdate"));
  advanceTo(empty.startedAt + 4000);
  // The file turns out to end before the start of its clip.
  empty.videos["short-file"].media.duration = 2.5;
  empty.videos["short-file"].video.dispatchEvent(new browserWindow.Event("durationchange"));
  assert.equal(empty.videos["short-file"].video.getAttribute("data-trim-error"), "empty", "the guard marks the clip empty");
  advanceTo(empty.startedAt + 4000);
  assert.deepEqual(doneOf("early-empty").map((packet) => packet.reason), ["ok"],
    "an empty clip of the last running named video ends the visible phase early");

  // Both named videos failed while the overlay waited for their start: checked once when the clock starts.
  const failed = playEarly("early-failed", scene("broken"), 22000, (videos) => {
    for (const { video } of Object.values(videos)) Object.defineProperty(video, "error", { configurable: true, get: () => ({ code: 4 }) });
  });
  advanceTo(failed.startedAt);
  assert.deepEqual(doneOf("early-failed").map((packet) => packet.reason), ["ok"],
    "named videos that failed before the start end the visible phase at once");
}
{
  // No exact duration, a trimmed start: 4 s sound, 3 s speech from 4 s and files of at most 4 s give 9 s visible.
  // The video needs the full 2 s reserve; the deadline the server computes still leaves room for the regular end.
  const shared = await esbuild.build({ entryPoints: ["src/shared/media-list.ts"], bundle: true, format: "iife",
    globalName: "MediaList", platform: "browser", target: "es2022", write: false });
  const sharedContext = {};
  runInNewContext(shared.outputFiles[0].text, sharedContext);
  const deadline = sharedContext.MediaList.sceneDeadlineMs({ visual_ms: 4000, visible_ms: 9000,
    tts: { url: "/t.mp3", start_ms: 4000, ms: 3000 }, start_wait_ms: 2000 }, false, 4000);
  const scene = { canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 4000, visible_ms: 9000, volume: 0.5,
    sound: null, tts: null, start_wait_ms: 2000, audio_end_ms: 9000,
    layers: [{ ...clipLayer("reserve", 0, { start_ms: 1500, end_ms: null }) }] };
  const sentAt = currentTime;
  linkSocket.dispatch("message", { data: JSON.stringify({ t: "alert", id: "full-reserve", delivery_id: "full-reserve-delivery",
    deadline_ms: deadline, scene }) });
  // The video does not reach its start within the reserve: the clock starts after 2 s.
  advanceTo(sentAt + 2000);
  assert.ok(linkSocket.sent.some((value) => JSON.parse(value).t === "started" && JSON.parse(value).id === "full-reserve"),
    "the clock starts when the reserve runs out");
  advanceTo(sentAt + 2000 + 9000);
  assert.deepEqual(doneOf("full-reserve").map((packet) => packet.reason), ["ok"],
    "after a full start reserve the alert ends regularly, not with timeout");
}
await browserWindow.happyDOM.abort();
process.stdout.write("Overlay keepNames bundle authentication passed\n");
