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
const { size: sizeOf, v, sample: SAMPLE } = widgetKindInfo("hot_words");
const size = sizeOf({});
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

/** Die Rangliste, wie sie zu sehen ist: nach Rang, nicht nach der Reihenfolge der Elemente. */
const rowsOf = (page, id = 1) => [...page.widget(id).querySelectorAll("[data-widget-row]")].map((element) => {
  const [rank, word, track, count] = element.children;
  const bar = track.firstChild;
  return { element, rank: rank.textContent, word, label: word.textContent, image: word.querySelector("img"), bar,
    share: Number.parseFloat(bar.style.width), count: count.textContent,
    top: Number(/^translateY\(([\d.]+)px\)$/u.exec(element.style.transform)[1]) };
}).sort((a, b) => Number(a.rank) - Number(b.rank));
/** Alles, was die Fläche an Text zeigt, ohne die Rangliste. */
const headOf = (page, id = 1) => {
  const text = page.widget(id).textContent;
  return text.slice(0, text.length - rowsOf(page, id).map(({ element }) => element.textContent).join("").length);
};
const word = (label, n, emote_id = null) => ({ label, emote_id, n });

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

await check("the sample is a ranking with rank, word, bar and count", async () => {
  const page = await open();
  page.show([{ data: SAMPLE }]);
  const rows = rowsOf(page);
  assert.deepEqual(rows.map(({ rank, count }) => [rank, count]), [["1", "23"], ["2", "14"], ["3", "8"], ["4", "4"], ["5", "2"]]);
  assert.deepEqual(rows.map(({ label, image }) => image ? image.alt : label), ["ja", "Kappa", "nein", "2", "vielleicht"]);
  assert.equal(rows[0].share, 100);
  for (const [index, { n }] of [...SAMPLE.rows].entries()) assert.ok(Math.abs(rows[index].share - n / 23 * 100) < 0.01, String(n));
  assert.equal(new Set(rows.slice(1).map(({ bar }) => bar.style.backgroundColor)).size, 1);
  assert.notEqual(rows[0].bar.style.backgroundColor, rows[1].bar.style.backgroundColor);
  assert.equal(headOf(page), "Hot Words42 dabei");
  await page.close();
});

await check("without rows the hint stays and the number of persons follows", async () => {
  const page = await open();
  page.show([{ data: { persons: 0, rows: [] } }]);
  assert.equal(page.widget(1).textContent, `Hot Words0 dabei${HINT}`);
  page.send({ t: "widget_data", id: 1, data: { persons: 3, rows: [] } });
  assert.equal(page.widget(1).textContent, `Hot Words3 dabei${HINT}`);
  page.send({ t: "widget_data", id: 1, data: { persons: 4, rows: [word("ja", 2)] } });
  assert.equal(headOf(page), "Hot Words4 dabei");
  assert.equal(rowsOf(page).length, 1);
  page.send({ t: "widget_data", id: 1, data: { persons: 4, rows: [] } });
  assert.equal(page.widget(1).textContent, `Hot Words4 dabei${HINT}`);
  await page.close();
});

await check("an emote is an image, and its name if it does not load", async () => {
  const page = await open();
  page.show([{ data: { persons: 9, rows: [word("Kappa", 5, "25"), word("neu", 4, "emotesv2_a1B2"), word("ja", 3)] } }]);
  const before = rowsOf(page);
  assert.deepEqual(before.map(({ image }) => image?.src), ["25", "emotesv2_a1B2"]
    .map((id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/static/dark/2.0`).concat(undefined));
  before[0].image.dispatchEvent(new page.window.Event("error"));
  assert.deepEqual(rowsOf(page).map(({ label, image }) => [label, image !== null]), [["Kappa", false], ["", true], ["ja", false]]);
  page.send({ t: "widget_data", id: 1, data: { persons: 9, rows: [word("Kappa", 6, "25"), word("neu", 5, "emotesv2_a1B2")] } });
  assert.deepEqual(rowsOf(page).map(({ label, image }) => [label, image !== null]), [["Kappa", false], ["", true]],
    "it is not asked for again with every update");
  await page.close();
});

await check("an emote of 7TV is a still image, and its name if it does not load", async () => {
  const page = await open();
  const row = (label, n, id, animated) => ({ ...word(label, n), seventv: { id, animated } });
  // Dieselbe ID wie bei Twitch ist ein anderes Bild, und das von Twitch gilt zuerst.
  page.show([{ data: { persons: 9, rows: [row("catJAM", 5, "25", true), row("D:", 4, "a2", false), word("Kappa", 3, "25"),
    { ...row("Kappa", 2, "a2", false), emote_id: "26" }] } }]);
  const before = rowsOf(page);
  assert.deepEqual(before.map(({ image }) => image?.src), ["https://cdn.7tv.app/emote/25/2x_static.webp",
    "https://cdn.7tv.app/emote/a2/2x.webp", ...["25", "26"].map((id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/static/dark/2.0`)]);
  before[0].image.dispatchEvent(new page.window.Event("error"));
  assert.deepEqual(rowsOf(page).slice(0, 2).map(({ label, image }) => [label, image?.alt]), [["catJAM", undefined], ["", "D:"]]);
  page.send({ t: "widget_data", id: 1, data: { persons: 9, rows: [row("D:", 6, "a2", false)] } });
  assert.equal(rowsOf(page)[0].image, before[1].image, "the image is not loaded again");
  for (const seventv of [null, "a2", {}, { id: "../a2", animated: true }, { id: "a2/", animated: false }, { id: 25 }]) {
    page.show([{ data: { persons: 2, rows: [{ ...word("catJAM", 2), seventv }] } }]);
    assert.equal(page.layer.querySelector("img"), null, JSON.stringify(seventv));
    assert.equal(rowsOf(page)[0].label, "catJAM", JSON.stringify(seventv));
  }
  await page.close();
});

await check("an emote id with other characters is drawn as text", async () => {
  const page = await open();
  const ids = ["../../x", "25/", "2 5", "25?a=b", "", "x".repeat(65), "é", "25\n", 25, {}];
  for (const id of ids) {
    page.show([{ data: { persons: 2, rows: [word("Kappa", 2, id)] } }]);
    assert.equal(page.layer.querySelector("img"), null, JSON.stringify(id));
    assert.equal(rowsOf(page)[0].label, "Kappa", JSON.stringify(id));
  }
  await page.close();
});

await check("a word is never HTML", async () => {
  const page = await open();
  const label = "<img src=x onerror=a()>";
  page.show([{ data: { persons: 2, rows: [word(label, 2), word("<b>x</b>", 1, "25")] } }]);
  rowsOf(page)[1].image.dispatchEvent(new page.window.Event("error"));
  assert.deepEqual(rowsOf(page).map((row) => row.label), [label, "<b>x</b>"]);
  assert.equal(page.layer.querySelector("img, b"), null);
  await page.close();
});

await check("an update moves the rows and keeps their elements", async () => {
  const page = await open();
  page.show([{ data: { persons: 9, rows: [word("ja", 5), word("Kappa", 4, "25"), word("Kappa", 3), word("nein", 2)] } }]);
  const before = rowsOf(page);
  const [yes, emote, text, no] = before;
  const colours = before.map(({ bar }) => bar.style.backgroundColor);
  const list = yes.element.parentNode;
  const moved = [];
  new page.window.MutationObserver((records) => moved.push(...records)).observe(list, { childList: true });
  page.send({ t: "widget_data", id: 1, data: { persons: 12,
    rows: [word("Kappa", 8, "25"), word("Kappa", 6), word("ja", 5), word("neu", 2)] } });
  await page.advanceTo(page.now());
  const rows = rowsOf(page);
  assert.deepEqual(rows.slice(0, 3).map(({ element }) => element), [emote.element, text.element, yes.element]);
  assert.equal(rows[0].image, emote.image, "the image is not loaded again");
  assert.deepEqual(rows.map(({ rank, count, share }) => [rank, count, share]),
    [["1", "8", 100], ["2", "6", 75], ["3", "5", 62.5], ["4", "2", 25]]);
  assert.deepEqual(rows.map(({ top }) => top), before.map(({ top }) => top), "the places stay the same");
  assert.deepEqual(rows.map(({ bar }) => bar.style.backgroundColor), colours, "the colour belongs to the rank");
  // Wer ein Element umhängt, bricht seine laufende Bewegung ab.
  assert.deepEqual(moved.flatMap((record) => [...record.addedNodes, ...record.removedNodes]).filter((node) => node !== rows[3].element),
    [no.element], "only the new and the gone word touch the list");
  assert.match(rows[0].element.style.transition, /transform 300ms/u);
  assert.match(rows[0].bar.style.transition, /width 300ms/u);
  await page.close();
});

await check("nothing moves for those who asked for less motion", async () => {
  const page = await open();
  page.window.matchMedia = (query) => ({ matches: query === "(prefers-reduced-motion: reduce)" });
  page.show([{ data: SAMPLE }]);
  assert.equal([...page.widget(1).querySelectorAll("*")].some(({ style }) => /\d/u.test(style.transition)), false);
  await page.close();
});

await check("no more rows than the settings name, and never more than fit", async () => {
  const page = await open();
  const data = { persons: 99, rows: Array.from({ length: 12 }, (_, index) => word(`w${String(index)}`, 20 - index)) };
  for (const [settings, count] of [[{ entries: 3 }, 3], [{ entries: 10 }, 10], [{}, 10], [{ entries: 50 }, 10]]) {
    page.show([{ settings, data }]);
    assert.equal(rowsOf(page).length, count, JSON.stringify(settings));
  }
  await page.close();
});

await check("unreadable data never breaks the page", async () => {
  const page = await open();
  for (const data of [null, 7, "x", [], {}, { persons: "3", rows: "x" }, { persons: -1, rows: null }, { persons: null, rows: [null, 3, []] },
    { rows: [{ label: "ja" }, { label: 5, n: 3 }, { label: "ja", n: "3" }, { label: "ja", n: 0 }] }]) {
    for (const go of [() => page.show([{ data }]), () => page.send({ t: "widget_data", id: 1, data })]) {
      go();
      assert.equal(page.widget(1).textContent, `Hot Words${HINT}`, JSON.stringify(data));
    }
    page.send({ t: "widget_data", id: 1, data: SAMPLE });
    page.send({ t: "widget_data", id: 1, data });
    assert.equal(page.widget(1).textContent, `Hot Words${HINT}`, `${JSON.stringify(data)} after a ranking`);
  }
  page.send({ t: "widget_data", id: 1, data: { persons: 3, rows: [null, word("ja", 3), word("ja", 2), word("", 2), word("nein", 1)] } });
  assert.deepEqual(rowsOf(page).map(({ rank, label }) => [rank, label]), [["1", "ja"], ["2", "nein"]], "what is readable is drawn");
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
