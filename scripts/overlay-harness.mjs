/**
 * Test stand for the overlay page: bundles `stage.ts`, runs the generated browser script in a happy-dom window with a
 * clock the test controls, and replaces sockets and media elements by fakes. `entry` may point to the `stage.ts` of
 * another checkout, so two versions of the page can be compared by their `log`. `clientClockSkewMs` sets `Date.now()` of the
 * page wrong by that much. `obsstudio` is `window.obsstudio` of the page; without it the page is not in OBS. `fetch` answers
 * the requests of the page; without it they fail. `session` is what its `sessionStorage` holds when it loads.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";

const require = createRequire(import.meta.url);
const requireFromWrangler = createRequire(require.resolve("../node_modules/wrangler/package.json"));
const esbuild = requireFromWrangler("esbuild");

/** Media states a test may set; everything else keeps the happy-dom default. */
const MEDIA_STATE_KEYS = ["readyState", "seeking", "duration", "error", "ended"];

/** Bundled script by entry: every harness runs its own copy of the page, but the text is built only once. */
const clientScripts = new Map();

function overlayClientScript(entry) {
  if (!clientScripts.has(entry)) clientScripts.set(entry, bundleClientScript(entry));
  return clientScripts.get(entry);
}

async function bundleClientScript(entry) {
  const bundle = await esbuild.build({
    entryPoints: [entry],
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
  return script;
}

/**
 * Returns the harness:
 * - `send(message, socket)` delivers a server message on that socket, or on the first one (opening it first),
 * - `await advanceTo(ms)` runs the timers up to that time, each with the promises it settles, and then the pending
 *   animation frames once; `now()` is the clock,
 * - `sent` lists the messages the page sent on the channel socket, each with its time `at`,
 * - `video(layerId)` / `audio(url)` control a media fake: `set(state)`, `emit(type)`, `rejectPlay()`, `entries`,
 * - `rejectPlay(url)` makes `play()` reject for that source, also for an element that does not exist yet,
 * - `log` is the time protocol: media calls, sent messages and visibility changes of the layers; assignments to
 *   `autoplay` stand only in the `entries` of the medium, so recorded protocols stay as they are,
 * - `reloads()` counts how often the page reloaded itself; it runs on, as nothing replaces it,
 * - `script` is the text of the bundled browser script.
 * A rejected `play()` reaches the page in a microtask: `advanceTo` to the current time delivers it.
 */
export async function createOverlayHarness({ entry = fileURLToPath(new URL("../src/stage.ts", import.meta.url)),
  clientClockSkewMs = 0, fetch, session = {}, obsstudio } = {}) {
  const script = await overlayClientScript(entry);
  let currentTime = 0;
  const log = [];
  const sent = [];
  const timers = [];
  const frames = [];
  const sockets = [];
  const mediaRecords = [];
  const rejectedUrls = new Set();
  const stageState = new Map();
  const storage = new Map(Object.entries(session));
  let reloads = 0;
  const note = (text) => { log.push(`${String(currentTime)} ${text}`); };

  class BrowserSocket {
    static OPEN = 1;
    static CONNECTING = 0;

    constructor(url) {
      this.url = String(url);
      this.readyState = 0;
      this.listeners = new Map();
      this.sent = [];
      this.onSend = null;
      sockets.push(this);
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
      if (this === sockets[0]) {
        sent.push({ ...packet, at: currentTime });
        note(`sent ${packet.t}${packet.id === undefined ? "" : ` ${packet.id}`}${packet.reason === undefined ? "" : ` ${packet.reason}`}`);
      }
      this.onSend?.(packet);
    }

    close() { this.readyState = 3; this.dispatch("close", { code: 1000, reason: "closed" }); }

    dispatch(type, event = {}) {
      if (type === "open") this.readyState = 1;
      const value = { target: this, ...event };
      for (const listener of this.listeners.get(type) ?? []) listener(value);
      this[`on${type}`]?.(value);
    }
  }

  const browserWindow = new Window({ settings: { disableIframePageLoading: true },
    // Without the report about every frame that happy-dom does not load.
    console: { ...console, error: (...values) => { if (values[0]?.name !== "NotSupportedError") console.error(...values); } } });
  const document = browserWindow.document;
  document.body.innerHTML = '<div id="widgets"></div><div id="root"><div id="canvas"></div></div>';
  const canvas = document.getElementById("canvas");
  const root = document.getElementById("root");
  Object.defineProperty(browserWindow, "CSS", { configurable: true, value: { supports: () => true } });
  Object.defineProperty(browserWindow, "matchMedia", { configurable: true, value: () => ({ matches: false }) });

  /** Logs every change of what a viewer can see: per layer visible or hidden with its opacity, or gone. */
  const observeStage = () => {
    const seen = new Set();
    for (const element of canvas.querySelectorAll(".aw-layer[data-layer-id]")) {
      const id = element.dataset.layerId;
      const video = element.querySelector("video");
      const hidden = [canvas, element, video].some((node) => node?.style.visibility === "hidden");
      const state = `${hidden ? "hidden" : "visible"} opacity=${element.style.opacity}`;
      seen.add(id);
      if (stageState.get(id) !== state) note(`layer ${id} ${state}`);
      stageState.set(id, state);
    }
    for (const id of [...stageState.keys()]) {
      if (seen.has(id)) continue;
      stageState.delete(id);
      note(`layer ${id} gone`);
    }
  };

  /** Lets every settled promise reach the page, then logs what that changed. */
  const settlePromises = async () => {
    await new Promise((resolve) => { setImmediate(resolve); });
    observeStage();
  };

  const emit = (element, type) => { element.dispatchEvent(new browserWindow.Event(type)); };
  const mediaPrototype = browserWindow.HTMLMediaElement.prototype;
  const nativeSrc = Object.getOwnPropertyDescriptor(mediaPrototype, "src");
  const nativeMuted = Object.getOwnPropertyDescriptor(mediaPrototype, "muted");

  /**
   * Turns a media element into a fake: `play()` and `pause()` only switch `paused` and send `play`/`pause`, a new
   * source loads nothing, and no media event comes by itself.
   */
  const fakeMedia = (element, kind) => {
    const state = {};
    const record = { element, kind, url: null, entries: [] };
    mediaRecords.push(record);
    let paused = true;
    const noteCall = (type, value) => {
      record.entries.push({ at: currentTime, type, ...(value === undefined ? {} : { value }) });
      const detail = type === "src" && value !== "removed" ? undefined : value;
      note(`${type} ${record.url ?? kind}${detail === undefined ? "" : ` ${String(detail)}`}`);
    };
    const setAttribute = element.setAttribute.bind(element);
    const removeAttribute = element.removeAttribute.bind(element);
    element.setAttribute = (name, value) => {
      setAttribute(name, value);
      if (name !== "src") return;
      record.url = String(value);
      noteCall("src", record.url);
    };
    element.removeAttribute = (name) => {
      if (name === "src" && element.hasAttribute("src")) noteCall("src", "removed");
      removeAttribute(name);
    };
    Object.defineProperty(element, "src", { configurable: true,
      get: () => nativeSrc.get.call(element), set: (value) => element.setAttribute("src", value) });
    Object.defineProperty(element, "muted", { configurable: true,
      get: () => nativeMuted.get.call(element),
      set: (value) => { nativeMuted.set.call(element, value); noteCall("muted", Boolean(value)); } });
    let autoplay = false;
    Object.defineProperty(element, "autoplay", { configurable: true, get: () => autoplay,
      set: (value) => {
        autoplay = Boolean(value);
        record.entries.push({ at: currentTime, type: "autoplay", value: autoplay });
      } });
    Object.defineProperty(element, "paused", { configurable: true, get: () => paused });
    element.play = () => {
      if (rejectedUrls.has(record.url)) {
        noteCall("play", "rejected");
        return Promise.reject(new Error("play() rejected by the harness"));
      }
      noteCall("play");
      if (paused) { paused = false; emit(element, "play"); }
      return Promise.resolve();
    };
    element.pause = () => {
      noteCall("pause");
      if (!paused) { paused = true; emit(element, "pause"); }
    };
    record.controller = {
      element,
      entries: record.entries,
      /** Sets `readyState`, `seeking`, `duration`, `error`, `ended` or `currentTime`; sends no event. */
      set(values) {
        for (const [key, value] of Object.entries(values)) {
          if (key === "currentTime") { element.currentTime = value; continue; }
          assert.ok(MEDIA_STATE_KEYS.includes(key), `unknown media state ${key}`);
          state[key] = value;
          Object.defineProperty(element, key, { configurable: true, get: () => state[key] });
        }
        observeStage();
      },
      /** Sends a media event such as `canplay`, `playing`, `ended` or `error`. */
      emit(type) { emit(element, type); observeStage(); },
      rejectPlay(rejected = true) { rejectPlay(record.url, rejected); }
    };
  };

  const rejectPlay = (url, rejected = true) => {
    if (rejected) rejectedUrls.add(url);
    else rejectedUrls.delete(url);
  };

  const createElement = document.createElement.bind(document);
  document.createElement = (tag, options) => {
    const element = createElement(tag, options);
    const kind = String(tag).toLowerCase();
    if (kind === "video" || kind === "audio") fakeMedia(element, kind);
    return element;
  };

  const browserContext = {
    WebSocket: BrowserSocket,
    Audio: function Audio(url) {
      const audio = document.createElement("audio");
      if (url !== undefined) audio.src = url;
      return audio;
    },
    Image: function Image() { return document.createElement("img"); },
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: globalThis.crypto,
    btoa,
    location: { hash: "#obs=127.0.0.1:4455&pw=bundle-test-password", href: "https://alertwerk.test/o/x",
      origin: "https://alertwerk.test", reload() { reloads += 1; } },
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
    sessionStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); } },
    Math,
    Date: clientClockSkewMs === 0 ? Date : class extends Date { static now() { return Date.now() + clientClockSkewMs; } },
    JSON,
    Object,
    String,
    Number,
    Array,
    Promise,
    ...(fetch ? { fetch } : {}),
    ...(obsstudio === undefined ? {} : { obsstudio })
  };
  runInNewContext(script, browserContext);
  const [link] = sockets;
  assert.ok(link, "overlay opens its channel socket");

  return {
    script,
    canvas,
    root,
    window: browserWindow,
    link,
    sockets,
    timers,
    log,
    sent,
    now: () => currentTime,
    reloads: () => reloads,
    send(message, socket = link) {
      if (socket.readyState !== BrowserSocket.OPEN) socket.dispatch("open");
      socket.dispatch("message", { data: JSON.stringify(message) });
      observeStage();
    },
    async advanceTo(targetTime) {
      await settlePromises();
      while (true) {
        const timer = timers.filter((entry) => !entry.cancelled && entry.at <= targetTime)
          .sort((left, right) => left.at - right.at)[0];
        if (!timer) break;
        timer.cancelled = true;
        currentTime = Math.max(currentTime, timer.at);
        timer.callback();
        await settlePromises();
      }
      currentTime = targetTime;
      const pendingFrames = frames.splice(0);
      for (const frame of pendingFrames) if (!frame.cancelled) frame.callback(currentTime);
      await settlePromises();
    },
    /** Runs only the oldest pending animation frame, `ms` later, without running timers. */
    runFrame(ms) {
      const frame = frames.shift();
      if (!frame || frame.cancelled) return;
      currentTime += ms;
      frame.callback(currentTime);
      observeStage();
    },
    video(layerId) {
      const element = canvas.querySelector(`[data-layer-id="${layerId}"] video`);
      return mediaRecords.find((record) => record.element === element)?.controller;
    },
    audio(url) {
      return mediaRecords.findLast((record) => record.kind === "audio" && record.url === url)?.controller;
    },
    rejectPlay,
    close: () => browserWindow.happyDOM.abort()
  };
}
