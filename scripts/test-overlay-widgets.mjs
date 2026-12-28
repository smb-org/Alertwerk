/**
 * Widget-Schicht der gebauten Overlay-Seite (docs/designs/widgets-und-hot-words.md, 5.3 und 6.8) mit gestellter Uhr.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createOverlayHarness } from "./overlay-harness.mjs";

const require = createRequire(import.meta.url);
const requireFromWrangler = createRequire(require.resolve("../node_modules/wrangler/package.json"));
const esbuild = requireFromWrangler("esbuild");

const bundle = await esbuild.build({
  stdin: { resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "ts", contents: `
    export { renderOverlayHtml } from "./src/stage";
    export { widgetKindInfo } from "./src/shared/widgets";` },
  bundle: true, format: "iife", globalName: "Page", platform: "browser", target: "es2022", write: false
});
const pageContext = { URL, URLSearchParams, TextEncoder, crypto: globalThis.crypto };
runInNewContext(bundle.outputFiles[0].text, pageContext);
const { renderOverlayHtml, widgetKindInfo } = pageContext.Page;

const HINT = "Schreib ein Wort in den Chat";
const { size, v } = widgetKindInfo("hot_words");
const SCENE = { w: 1920, h: 1080 };
const PLACE = { x: 3, y: 5, sw: 29 };
const HOUR = 60 * 60 * 1000;

const still = { type: "none", delay_ms: 0, duration_ms: 0 };
const alertOf = (id, place = null) => ({ t: "alert", id, delivery_id: `${id}-delivery`, deadline_ms: 6_000, scene: {
  canvas: { w: size.w, h: size.h }, ...(place ? { place } : {}), state: "normal", visual_ms: 4_000, visible_ms: 4_000,
  volume: 0.5, sound: null, tts: null, layers: [{ id: "title", type: "text", x: 0, y: 0, w: 100, h: 20, z: 0, opacity: 1,
    enter: { ...still, type: "fade", duration_ms: 300 }, exit: { ...still, type: "fade", duration_ms: 500 }, text: "Alert",
    style: { font: "Schibsted Grotesk", weight: 700, size_pct: 10, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "middle", max_lines: 1, bg: null } }] } });

/** Öffnet eine Seite; `items` ergänzt, was der Test nicht nennt, `hide` zählt in ms ab dem Laden der Seite. */
async function open(options) {
  const page = await createOverlayHarness(options);
  page.link.dispatch("open");
  const loadedAt = Number(/const pageRenderedAt=(\d+)/u.exec(page.script)?.[1]);
  const layer = page.window.document.getElementById("widgets");
  const item = ({ hide = HOUR, ...values }) => ({ id: 1, kind: "hot_words", v, name: "Hot Words", place: PLACE,
    hide_at: loadedAt + hide, settings: {}, data: null, ...values });
  return Object.assign(page, {
    layer,
    show: (items, scene = SCENE, socket = page.link) =>
      page.send({ t: "widgets", scene, items: items.map(item) }, socket),
    widget: (id) => layer.querySelector(`[data-widget-id="${String(id)}"]`),
    shown: () => [...layer.children].map((element) => Number(element.dataset.widgetId)),
    openTimers: () => page.timers.filter((timer) => !timer.cancelled)
  });
}

const failures = [];
async function check(name, run) {
  try { await run(); }
  catch (error) { failures.push(`${name}\n${error instanceof Error ? error.stack ?? error.message : String(error)}`); }
}

await check("hello names widgets last", async () => {
  const page = await open();
  assert.deepEqual(page.sent.find((packet) => packet.t === "hello").caps, ["trim", "after_voice", "voice_parts", "widgets"]);
  await page.close();
});

await check("order of the layers", () => {
  const topfi = { overlayUrl: "https://topfi.example/widget#key=k", embed: { x: 1200, foot: 800, size: 500, subtitles: false },
    scene: SCENE };
  for (const config of [null, topfi]) {
    const { body } = renderOverlayHtml("token", "https://alertwerk.test", config);
    const zOf = (id) => [...body.matchAll(new RegExp(`#${id}\\{([^}]*)\\}`, "gu"))]
      .flatMap(([, rule]) => [...rule.matchAll(/z-index:(\d+)/gu)].map(([, z]) => Number(z)));
    assert.deepEqual(zOf("topfi-canvas"), config ? [0] : [], "Topfi");
    assert.deepEqual(zOf("widgets"), [1], "widgets");
    assert.deepEqual(zOf("root"), [2], "alerts");
    assert.match(body, /<div id="widgets"><\/div><div id="root">/u);
  }
});

for (const [name, scene, place] of [["default place", SCENE, PLACE], ["beyond the edge", SCENE, { x: -12.5, y: 90, sw: 41.7 }],
  ["upright scene", { w: 1080, h: 1920 }, { x: 10, y: 20, sw: 80 }]]) {
  await check(`place like an alert: ${name}`, async () => {
    const page = await open();
    page.show([{ place }], scene);
    page.send(alertOf("placed", { scene, ...place }));
    const { style } = page.widget(1);
    assert.equal(style.transform, page.canvas.style.transform);
    assert.equal(style.transformOrigin, page.canvas.style.transformOrigin);
    assert.deepEqual([style.width, style.height], [`${String(size.w)}px`, `${String(size.h)}px`]);
    for (const key of ["width", "height", "transform"]) assert.equal(page.layer.style[key], page.root.style[key], key);
    await page.close();
  });
}

await check("draws the name and the hint as text", async () => {
  const page = await open();
  const name = "<img src=x onerror=alert(1)> & <b>Wörter</b>";
  page.show([{ name }]);
  assert.equal(page.widget(1).textContent, name + HINT);
  assert.equal(page.layer.querySelector("img, b"), null);
  await page.close();
});

await check("one element per widget, by id", async () => {
  const page = await open();
  page.show([{ id: 2, name: "Zwei" }, { id: 5, name: "Fünf", place: { x: 50, y: 50, sw: 20 } }]);
  assert.deepEqual(page.shown(), [2, 5]);
  assert.notEqual(page.widget(2).style.transform, page.widget(5).style.transform);
  await page.close();
});

await check("leaves out what it does not know", async () => {
  const page = await open();
  page.show([{ id: 1, kind: "clock" }, { id: 2, v: v + 1 }, { id: 3, kind: "constructor" }, { id: 4 }]);
  assert.deepEqual(page.shown(), [4]);
  for (const id of [1, 99]) page.send({ t: "widget_data", id, data: null });
  assert.deepEqual(page.shown(), [4]);
  await page.close();
});

await check("widget_data replaces only the state of its widget", async () => {
  const page = await open();
  page.show([{ id: 1, name: "Eins" }, { id: 2, name: "Zwei" }]);
  const nodesOf = (id) => [...page.widget(id).querySelectorAll("*")];
  const element = page.widget(1);
  const [before, other] = [nodesOf(1), nodesOf(2)];
  const state = (id) => page.widget(id).querySelector("[data-widget-state]");
  const oldState = state(1).firstChild;
  page.send({ t: "widget_data", id: 1, data: null });
  assert.equal(page.widget(1), element);
  assert.equal(nodesOf(1)[0], before[0], "the area and the name stay");
  assert.notEqual(state(1).firstChild, oldState, "the state is drawn anew");
  assert.equal(page.widget(1).textContent, `Eins${HINT}`, "the old state is gone");
  assert.ok(nodesOf(2).every((node, index) => node === other[index]), "the other widget is untouched");
  await page.close();
});

await check("a second message replaces everything", async () => {
  const page = await open();
  page.show([{ id: 1 }, { id: 2 }]);
  page.show([{ id: 2, name: "Neu" }, { id: 3 }]);
  assert.deepEqual(page.shown(), [2, 3]);
  assert.equal(page.widget(2).textContent, `Neu${HINT}`);
  page.show([]);
  assert.deepEqual(page.shown(), []);
  assert.equal(page.openTimers().some((timer) => timer.delay > HOUR / 2), false, "no timer is left");
  await page.close();
});

for (const reason of ["channel_suspended", "link_rotated"]) {
  await check(`closing with ${reason} clears the layer`, async () => {
    const page = await open();
    page.show([{ id: 1 }, { id: 2 }]);
    page.link.dispatch("close", { code: 1008, reason });
    assert.deepEqual(page.shown(), []);
    assert.deepEqual(page.openTimers().filter((timer) => timer.delay > HOUR / 2), []);
    await page.close();
  });
}
for (const [code, reason] of [[1006, ""], [1001, "going away"], [1008, "role_reconnect"]]) {
  await check(`an ordinary close (${String(code)}) keeps the layer`, async () => {
    const page = await open();
    page.show([{ id: 1 }]);
    page.link.dispatch("close", { code, reason });
    assert.deepEqual(page.shown(), [1]);
    await page.close();
  });
}

// Ein neu gedrehter Link oder eine Sperre, während die Seite getrennt ist: Den Grund nennt ihr dann niemand mehr.
for (const [status, kept] of [[404, []], [503, [1, 2]]]) {
  await check(`reconnecting fails and the page answers ${String(status)}`, async () => {
    let probes = 0;
    const page = await open({ fetch: () => { probes += 1; return Promise.resolve({ status }); } });
    page.show([{ id: 1 }, { id: 2 }]);
    let now = 0;
    for (let failure = 0; failure < 5; failure += 1) {
      page.sockets.filter(({ url }) => url.includes("/ws?r=")).at(-1).dispatch("close", { code: 1006, reason: "" });
      assert.deepEqual(page.shown(), [1, 2]);
      await page.advanceTo(now += 31_000);
    }
    assert.equal(probes, 1);
    assert.deepEqual(page.shown(), kept);
    assert.equal(page.openTimers().some((timer) => timer.delay > HOUR / 2), kept.length > 0, "the timer for hide_at");
    await page.close();
  });
}

// Scheitert die erste Nachfrage oder hat die Seite gerade erst neu geladen, erfährt sie es trotzdem. Neu laden oder aufgeben
// darf sie nur nach der ersten, sonst verbindet sie sich weiter und zeigt nach dem nächsten `hello` wieder alles: `answers`
// sind die Antworten der Reihe nach, `null` steht für einen Abruf ohne Netz.
for (const [name, { answers, marked = false, gone, stops = false, reloads = 0 }] of Object.entries({
  "404 at once": { answers: [404], gone: true, stops: true },
  "no network, then 404": { answers: [null, 404], gone: true },
  "503, then 404": { answers: [503, 404], gone: true },
  "503 twice, then 404": { answers: [503, 503, 404], gone: true },
  "404 right after a reload": { answers: [404], marked: true, gone: true },
  "200 right after a reload, then 404": { answers: [200, 404], marked: true, gone: true },
  "200 right after a reload, again and again": { answers: [200, 200, 200], marked: true, gone: false },
  "no network, then 200": { answers: [null, 200, 200], gone: false },
  "200 at once": { answers: [200], gone: false, stops: true, reloads: 1 }
})) {
  await check(`asking for the page while reconnecting fails: ${name}`, async () => {
    const probes = [];
    let failure = 0;
    const page = await open({ session: marked ? { "alertwerk.reload.overlay": String(Date.now()) } : {}, fetch: () => {
      const status = answers[probes.length];
      probes.push(failure);
      return status === null ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve({ status });
    } });
    const connections = () => page.sockets.filter(({ url }) => url.includes("/ws?r="));
    const disconnect = async () => {
      connections().at(-1).dispatch("close", { code: 1006, reason: "" });
      await page.advanceTo(page.now() + 31_000);
    };
    page.show([{ id: 1 }, { id: 2 }]);
    for (failure = 1; failure <= answers.length * 5; failure += 1) {
      assert.deepEqual(page.shown(), [1, 2], `before failure ${String(failure)}`);
      assert.equal(connections().length, failure, "every failure is followed by another attempt");
      await disconnect();
    }
    assert.deepEqual(probes, answers.map((_, index) => (index + 1) * 5));
    assert.deepEqual(page.shown(), gone ? [] : [1, 2]);
    assert.equal(page.reloads(), reloads);
    assert.equal(page.openTimers().some((timer) => timer.delay > HOUR / 2), !gone, "the timer for hide_at");
    const tried = answers.length * 5;
    assert.equal(connections().length, stops ? tried : tried + 1);
    if (!stops) {
      await disconnect();
      assert.equal(connections().length, tried + 2, "it goes on");
      const socket = connections().at(-1);
      socket.dispatch("open");
      assert.deepEqual(socket.sent.map((text) => JSON.parse(text).t), ["hello"]);
      page.show([{ id: 1 }, { id: 2 }], SCENE, socket);
      assert.deepEqual(page.shown(), [1, 2]);
    }
    await page.close();
  });
}

await check("a 404 that comes after the page is connected again does not clear the layer", async () => {
  let answer;
  const page = await open({ session: { "alertwerk.reload.overlay": String(Date.now()) },
    fetch: () => new Promise((resolve) => { answer = resolve; }) });
  const last = () => page.sockets.filter(({ url }) => url.includes("/ws?r=")).at(-1);
  for (let failure = 0; failure < 5; failure += 1) {
    last().dispatch("close", { code: 1006, reason: "" });
    await page.advanceTo(page.now() + 31_000);
  }
  last().dispatch("open");
  page.show([{ id: 1 }], SCENE, last());
  answer({ status: 404 });
  await page.advanceTo(page.now());
  assert.deepEqual(page.shown(), [1]);
  await page.close();
});

// Auch mit falscher Uhr des Rechners: Die Seite rechnet mit der Serverzeit, zu der sie ausgeliefert wurde.
for (const clientClockSkewMs of [0, 3 * HOUR, -3 * HOUR]) {
  await check(`without a connection hide_at applies, client clock off by ${String(clientClockSkewMs)} ms`, async () => {
    const page = await open({ clientClockSkewMs });
    await page.advanceTo(10_000);
    page.show([{ id: 1, hide: 60_000 }, { id: 2, hide: 90_000 }, { id: 3, hide: 10_000 }]);
    assert.deepEqual(page.shown(), [1, 2], "what is already due is not shown");
    page.link.dispatch("close", { code: 1006, reason: "" });
    const kept = page.widget(2).firstChild;
    await page.advanceTo(59_999);
    assert.deepEqual(page.shown(), [1, 2]);
    await page.advanceTo(60_000);
    assert.deepEqual(page.shown(), [2]);
    assert.equal(page.widget(2).firstChild, kept, "the others are not drawn anew");
    await page.advanceTo(90_000);
    assert.deepEqual(page.shown(), []);
    await page.close();
  });
}

await check("a new message decides when a widget disappears", async () => {
  const page = await open();
  page.show([{ id: 1, hide: 5_000 }]);
  await page.advanceTo(4_000);
  page.show([{ id: 1, hide: 20_000 }]);
  await page.advanceTo(19_000);
  assert.deepEqual(page.shown(), [1]);
  await page.advanceTo(20_000);
  assert.deepEqual(page.shown(), []);
  await page.close();
});

await check("a playing alert does not notice", async () => {
  const play = async (messages) => {
    const page = await open();
    page.send(alertOf("playing", { scene: SCENE, x: 10, y: 10, sw: 40 }));
    const canvas = page.canvas.style.cssText;
    const title = page.canvas.querySelector('[data-layer-id="title"]');
    await page.advanceTo(1_000);
    if (messages) {
      page.show([{ id: 1, hide: 3_000 }], { w: 1280, h: 720 });
      page.send({ t: "widget_data", id: 1, data: null });
      assert.deepEqual(page.shown(), [1]);
    }
    assert.equal(page.canvas.querySelector('[data-layer-id="title"]'), title);
    assert.equal(page.canvas.style.cssText, canvas);
    assert.equal(page.root.style.width, "1920px");
    await page.advanceTo(8_000);
    const result = { log: page.log, sent: page.sent };
    await page.close();
    return result;
  };
  const played = await play(true);
  assert.deepEqual(played, await play(false));
  assert.deepEqual(played.sent.filter(({ t }) => t === "done").map(({ at, reason }) => [at, reason]), [[4_000, "ok"]]);
});

await check("a message without a usable scene or list changes nothing", async () => {
  const page = await open();
  page.show([{ id: 1 }]);
  for (const message of [{ scene: null, items: [] }, { scene: { w: 0, h: 1080 }, items: [] }, { scene: SCENE, items: null }]) {
    page.send({ t: "widgets", ...message });
  }
  assert.deepEqual(page.shown(), [1]);
  await page.close();
});

assert.equal(failures.length, 0, `${String(failures.length)} failed:\n\n${failures.join("\n\n")}`);
process.stdout.write("Overlay widgets passed\n");
