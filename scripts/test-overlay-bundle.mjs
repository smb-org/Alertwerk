import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";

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

const canvas = { style: {} };
const root = { style: {} };
const timers = [];
const browserContext = {
  WebSocket: BrowserSocket,
  URL,
  URLSearchParams,
  TextEncoder,
  crypto: globalThis.crypto,
  btoa,
  location: { hash: "#obs=127.0.0.1:4455&pw=bundle-test-password" },
  document: { visibilityState: "visible", addEventListener() {},
    getElementById: (id) => id === "root" ? root : id === "canvas" ? canvas : null,
    createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {} }) },
  innerWidth: 1920,
  innerHeight: 1080,
  addEventListener() {},
  requestAnimationFrame(callback) { callback(); },
  setTimeout(callback, delay) { const timer = { callback, delay, cancelled: false }; timers.push(timer); return timer; },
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
assert.equal(root.style.width, "1920px", "overlay initializes the scene root before opening its socket");
assert.equal(root.style.height, "1080px", "overlay sizes its configured scene root");
const [linkSocket] = BrowserSocket.sockets;
assert.ok(linkSocket, "overlay opens its channel socket");
linkSocket.dispatch("open");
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
process.stdout.write("Overlay keepNames bundle authentication passed\n");
