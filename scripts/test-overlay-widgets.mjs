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
const YEARS = 10 * 365 * 24 * HOUR;

const still = { type: "none", delay_ms: 0, duration_ms: 0 };
const alertOf = (id, place = null) => ({ t: "alert", id, delivery_id: `${id}-delivery`, deadline_ms: 6_000, scene: {
  canvas: { w: size.w, h: size.h }, ...(place ? { place } : {}), state: "normal", visual_ms: 4_000, visible_ms: 4_000,
  volume: 0.5, sound: null, tts: null, layers: [{ id: "title", type: "text", x: 0, y: 0, w: 100, h: 20, z: 0, opacity: 1,
    enter: { ...still, type: "fade", duration_ms: 300 }, exit: { ...still, type: "fade", duration_ms: 500 }, text: "Alert",
    style: { font: "Schibsted Grotesk", weight: 700, size_pct: 10, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "middle", max_lines: 1, bg: null } }] } });

/** Öffnet eine Seite; `items` ergänzt, was der Test nicht nennt, `hide` und `shown` zählen in ms ab dem Laden der Seite. */
async function open(options) {
  const page = await createOverlayHarness(options);
  page.link.dispatch("open");
  const loadedAt = Number(/const pageRenderedAt=(\d+)/u.exec(page.script)?.[1]);
  const layer = page.window.document.getElementById("widgets");
  const item = ({ hide = HOUR, shown = 0, ...values }) => ({ id: 1, kind: "hot_words", v, name: "Hot Words", place: PLACE,
    shown_at: loadedAt + shown, hide_at: loadedAt + hide, settings: {}, data: null, ...values });
  return Object.assign(page, {
    layer,
    show: (items, scene = SCENE, socket = page.link) =>
      page.send({ t: "widgets", scene, items: items.map(item) }, socket),
    /** Mit der Serverzeit `now`, in ms ab dem Laden der Seite; was keine Zahl ist, geht unverändert hinaus. */
    showAt: (now, items) => page.send({ t: "widgets", now: typeof now === "number" ? loadedAt + now : now, scene: SCENE, items: items.map(item) }),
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
/** „Text und Bild“: Einträge und Einstellungen ergänzt wie bei `show`. */
const entry = (values) => ({ media_id: null, text: "", font: "Schibsted Grotesk", size: "m", color: "#f1f5ee",
  background: "#182c2b", ...values });
const textImage = (entries, { media = {}, hide = YEARS, settings = {}, ...values } = {}) => ({ kind: "text_image", hide, data: { media },
  settings: { items: entries.map(entry), rotate_s: 10, schedule: null, format: "banner", ...settings }, ...values });
const entriesOf = (page, id = 1) => [...page.widget(id).querySelectorAll("[data-widget-entry]")];
/** Die Nummern der Einträge, die zu sehen sind. */
const visibleOf = (page, id = 1) => entriesOf(page, id).flatMap(({ style }, index) => {
  assert.equal(style.opacity === "1", style.visibility === "visible");
  return style.opacity === "1" ? [index] : [];
});
const word = (label, n, emote_id = null) => ({ label, emote_id, n });

const failures = [];
async function check(name, run) {
  try { await run(); }
  catch (error) { failures.push(`${name}\n${error instanceof Error ? error.stack ?? error.message : String(error)}`); }
}

await check("hello names all capabilities", async () => {
  const page = await open();
  assert.deepEqual(page.sent.find((packet) => packet.t === "hello").caps, ["trim", "after_voice", "voice_parts", "widgets", "text_image", "volume", "web_page", "obs"]);
  await page.close();
});

// Fremde Seiten (docs/designs/html-widgets.md): Die Seitenberechtigungen der Browserquelle entscheiden, ob es sie gibt.
const ADDRESS = "https://widget.example/overlay?k=geheim";
const webPage = (values) => ({ id: 7, kind: "web_page", hide: YEARS, settings: { w: 800, h: 600 },
  data: { address: ADDRESS, since: 5 }, ...values });
const framesOf = (page) => [...page.layer.querySelectorAll("iframe")];
const messagesOf = (socket) => socket.sent.map((text) => JSON.parse(text));
const webPageCapOf = (socket) => messagesOf(socket).filter(({ t }) => t === "hello")
  .map(({ caps }) => caps.filter((cap) => cap.startsWith("web_page")).join());
const channelSockets = (page) => page.sockets.filter(({ url }) => url.includes("/ws?r="));
/** OBS, das die Frage nach der Stufe festhält; der Test antwortet selbst. */
const holdingObs = () => {
  const asked = [];
  return { asked, obsstudio: { getControlLevel: (answer) => { asked.push(answer); } } };
};

await check("outside of OBS hello goes out at once, and a web page is shown", async () => {
  const page = await open();
  assert.deepEqual(webPageCapOf(page.link), ["web_page"]);
  assert.equal(page.sent[0].at, 0);
  assert.equal(page.openTimers().some(({ delay }) => delay === 2_000), false);
  page.show([webPage()]);
  assert.deepEqual(framesOf(page).map((frame) => frame.getAttribute("src")), [ADDRESS]);
  await page.close();
});

for (const [level, cap] of [[0, "web_page"], [1, "web_page"], ...[2, 3, 4, 5, -1, 0.5, Number.NaN, "1", null, undefined].map((other) => [other, "web_page_denied"])]) {
  await check(`OBS answers the level ${JSON.stringify(level) ?? "undefined"}`, async () => {
    const { asked, obsstudio } = holdingObs();
    const page = await open({ obsstudio });
    await page.advanceTo(13);
    assert.deepEqual(page.link.sent, [], "hello waits for the answer");
    page.show([webPage()]);
    assert.deepEqual(framesOf(page), [], "no frame before the answer");
    asked[0](level);
    assert.deepEqual(webPageCapOf(page.link), [cap]);
    assert.equal(page.sent[0].at, 13);
    page.show([webPage(), { id: 2 }]);
    assert.equal(framesOf(page).length, cap === "web_page" ? 1 : 0);
    assert.ok(page.shown().includes(2), "the other widgets stay");
    await page.advanceTo(5_000);
    assert.equal(asked.length, 1);
    assert.equal(messagesOf(page.link).length, 1);
    await page.close();
  });
}

for (const [name, obsstudio] of [["without the function", {}], ["the function throws", { getControlLevel() { throw new Error("nein"); } }],
  ["not an object", null]]) {
  await check(`OBS cannot tell its level: ${name}`, async () => {
    const page = await open({ obsstudio });
    assert.deepEqual(webPageCapOf(page.link), ["web_page_denied"]);
    assert.equal(page.sent[0].at, 0, "without waiting");
    page.show([webPage()]);
    assert.deepEqual(framesOf(page), []);
    await page.close();
  });
}

await check("OBS does not answer for two seconds, and an answer after that changes nothing", async () => {
  const { asked, obsstudio } = holdingObs();
  const page = await open({ obsstudio });
  await page.advanceTo(1_999);
  assert.deepEqual(page.link.sent, []);
  await page.advanceTo(2_000);
  assert.deepEqual(webPageCapOf(page.link), ["web_page_denied"]);
  asked[0](1);
  page.show([webPage()]);
  assert.deepEqual(framesOf(page), []);
  assert.equal(messagesOf(page.link).length, 1, "one hello");
  page.send(alertOf("played"));
  await page.advanceTo(8_000);
  assert.deepEqual(page.sent.filter(({ t }) => t !== "hello").map(({ t, id }) => [t, id]), [["started", "played"], ["done", "played"]]);
  await page.close();
});

await check("the connection breaks while the page waits for OBS: one hello per socket, one question", async () => {
  const { asked, obsstudio } = holdingObs();
  const page = await open({ obsstudio });
  page.link.dispatch("close", { code: 1006, reason: "" });
  await page.advanceTo(1_500);
  const second = channelSockets(page).at(-1);
  assert.notEqual(second, page.link);
  second.dispatch("open");
  assert.deepEqual(second.sent, []);
  asked[0](1);
  assert.deepEqual(channelSockets(page).map(webPageCapOf), [[], ["web_page"]]);
  second.dispatch("close", { code: 1006, reason: "" });
  await page.advanceTo(10_000);
  const third = channelSockets(page).at(-1);
  third.dispatch("open");
  assert.deepEqual(channelSockets(page).map(webPageCapOf), [[], ["web_page"], ["web_page"]], "known from now on");
  assert.equal(asked.length, 1);
  await page.close();
});

await check("OBS answers while the page is not connected", async () => {
  const { asked, obsstudio } = holdingObs();
  const page = await open({ obsstudio });
  page.link.dispatch("close", { code: 1006, reason: "" });
  asked[0](4);
  await page.advanceTo(1_500);
  const second = channelSockets(page).at(-1);
  second.dispatch("open");
  assert.deepEqual(channelSockets(page).map(webPageCapOf), [[], ["web_page_denied"]]);
  await page.close();
});

await check("a web page keeps its frame while others come and go and without a connection", async () => {
  const page = await open();
  page.show([webPage()]);
  const [frame] = framesOf(page);
  const touched = [];
  new page.window.MutationObserver((records) => touched.push(...records.flatMap((record) => [...record.addedNodes, ...record.removedNodes])))
    .observe(page.layer, { childList: true });
  page.show([{ id: 1 }, webPage({ name: "Neu", place: { x: 0, y: 0, sw: 100 } }), textImage([{ text: "a" }], { id: 3 })]);
  page.link.dispatch("close", { code: 1006, reason: "" });
  await page.advanceTo(1_500);
  assert.deepEqual(framesOf(page), [frame]);
  const second = channelSockets(page).at(-1);
  second.dispatch("open");
  page.show([webPage()], SCENE, second);
  await page.advanceTo(page.now());
  assert.deepEqual(framesOf(page), [frame]);
  assert.ok(touched.length > 0 && !touched.includes(page.widget(7)), "never taken out or put in again");
  page.show([webPage({ data: { address: ADDRESS, since: 6 } })], SCENE, second);
  assert.equal(framesOf(page).length, 1);
  assert.notEqual(framesOf(page)[0], frame, "hidden and shown again in between");
  assert.equal(JSON.stringify([page.log, page.sockets.map(({ sent }) => sent)]).includes("widget.example"), false, "the address goes nowhere");
  await page.close();
});

for (const reason of ["channel_suspended", "link_rotated"]) {
  await check(`closing with ${reason} removes a web page`, async () => {
    const page = await open();
    page.show([webPage()]);
    page.link.dispatch("close", { code: 1008, reason });
    assert.deepEqual(framesOf(page), []);
    await page.close();
  });
}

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

await check("text and image: the area follows the format", async () => {
  const page = await open();
  for (const [format, height] of [["strip", 100], ["banner", 200], ["wide", 450], ["square", 800]]) {
    page.show([textImage([{ text: "Hallo" }], { settings: { format } })]);
    const { style } = page.widget(1);
    assert.deepEqual([style.width, style.height], ["800px", `${String(height)}px`]);
    assert.equal(style.transform, `translate(${String(PLACE.x / 100 * SCENE.w)}px,${String(PLACE.y / 100 * SCENE.h)}px) scale(${
      String(PLACE.sw / 100 * SCENE.w / 800)})`);
  }
  await page.close();
});

await check("text and image: text is never HTML, the name is not shown", async () => {
  const page = await open();
  page.show([textImage([{ text: " <img src=x onerror=alert(1)> & <b>ja</b>\nzwei " }], { name: "Sponsoren" })]);
  assert.equal(page.widget(1).textContent, "<img src=x onerror=alert(1)> & <b>ja</b>\nzwei");
  assert.equal(page.layer.querySelector("img, b"), null);
  await page.close();
});

await check("text and image: only what an entry has is drawn, and nothing for an image that is missing", async () => {
  const page = await open();
  page.show([textImage([{ media_id: 1 }, { media_id: 1, text: " \n " }, { media_id: 2, text: "beides" }, { text: "Text" },
    { media_id: 3, text: "ohne Adresse" }, { media_id: 3 }], { media: { 1: "/media/a?t=x", 2: "/media/b?t=x" } })]);
  const drawn = () => entriesOf(page).map((element) => [element.querySelector("img")?.getAttribute("src") ?? null,
    element.textContent, element.style.background !== ""]);
  assert.deepEqual(drawn(), [["/media/a?t=x", "", true], ["/media/a?t=x", "", true], ["/media/b?t=x", "beides", true],
    [null, "Text", true], [null, "ohne Adresse", true], [null, "", false]]);
  const alignOf = (index) => entriesOf(page)[index].lastElementChild.style.textAlign;
  assert.deepEqual([2, 3, 4].map(alignOf), ["left", "center", "center"]);
  for (const index of [0, 2]) entriesOf(page)[index].querySelector("img").dispatchEvent(new page.window.Event("error"));
  assert.deepEqual(drawn().slice(0, 3), [[null, "", false], ["/media/a?t=x", "", true], [null, "beides", true]]);
  assert.equal(alignOf(2), "center");
  await page.close();
});

await check("text and image: the entries take turns, with and without a connection", async () => {
  const page = await open();
  page.show([textImage([{ text: "a" }, { text: "b" }, { text: "c" }])]);
  const elements = entriesOf(page);
  assert.match(elements[0].style.transition, /opacity 400ms/u);
  const seen = [visibleOf(page)];
  for (const second of [9.999, 10, 19.999, 20, 30]) {
    if (second === 20) page.link.dispatch("close", { code: 1006, reason: "" });
    await page.advanceTo(second * 1000);
    seen.push(visibleOf(page));
  }
  assert.deepEqual(seen, [[0], [0], [1], [1], [2], [0]]);
  assert.deepEqual(entriesOf(page), elements, "nothing is drawn anew");
  await page.close();
});

await check("text and image: a schedule shows and hides, and a page that loads later is in the same phase", async () => {
  const widget = (shown) => textImage(["a", "b", "c", "d", "e"].map((text) => ({ text })),
    { shown, settings: { schedule: { every_min: 2, for_s: 30 } } });
  const phases = [[0, [0]], [10, [1]], [29.999, [2]], [30, []], [119.999, []], [120, [3]], [140, [0]], [150, []], [240, [1]]];
  const page = await open();
  page.show([widget(0)]);
  for (const [second, visible] of phases) {
    await page.advanceTo(second * 1000);
    assert.deepEqual(visibleOf(page), visible, String(second));
  }
  await page.close();
  for (const [second, visible] of phases) {
    const later = await open();
    later.show([widget(second * -1000)]);
    assert.deepEqual(visibleOf(later), visible, `loaded after ${String(second)} s`);
    await later.close();
  }
});

await check("text and image: changes hard for those who asked for less motion", async () => {
  const page = await open();
  page.window.matchMedia = (query) => ({ matches: query === "(prefers-reduced-motion: reduce)" });
  page.show([textImage([{ text: "a" }, { text: "b" }])]);
  assert.deepEqual(entriesOf(page).map(({ style }) => style.transition), ["none", "none"]);
  await page.close();
});

await check("text and image: all images load at once, and stay when the layer is built anew", async () => {
  const page = await open();
  const media = { 1: "/media/a?t=x", 2: "/media/b?t=x" };
  const entries = [{ media_id: 1 }, { media_id: 2, text: "b" }, { media_id: 1, text: "c" }];
  const images = () => [...page.layer.querySelectorAll("img")];
  page.show([textImage(entries, { media }), { id: 2 }]);
  const before = images();
  assert.deepEqual(before.map((image) => image.getAttribute("src")), ["/media/a?t=x", "/media/b?t=x", "/media/a?t=x"]);
  page.show([{ id: 2 }, textImage(entries, { media })]);
  assert.deepEqual(images().map((image) => before.indexOf(image)), [0, 1, 2]);
  // Der Fehler gehört zum neuen Eintrag, nicht zu dem, für den das Bild zuerst geladen wurde.
  page.show([textImage([{ media_id: 1, text: "neu" }], { media })]);
  assert.equal(images()[0], before[0]);
  before[0].dispatchEvent(new page.window.Event("error"));
  assert.deepEqual([images().length, page.widget(1).textContent], [0, "neu"]);
  page.show([textImage([{ media_id: 1 }], { media: { 1: "/media/neu?t=x" } })]);
  assert.deepEqual(images().map((image) => image.getAttribute("src")), ["/media/neu?t=x"]);
  await page.close();
});

await check("text and image: widget_data and unreadable data change nothing", async () => {
  const page = await open();
  page.show([textImage([{ text: "a" }, { text: "b" }])]);
  const elements = entriesOf(page);
  for (const data of [null, { media: {} }, { media: { 1: "/x" } }, SAMPLE, 7]) page.send({ t: "widget_data", id: 1, data });
  assert.deepEqual(entriesOf(page), elements);
  assert.deepEqual(visibleOf(page), [0]);
  for (const data of [null, 7, "x", [], {}, { media: null }, { media: { 1: 5 } }]) {
    page.show([{ ...textImage([{ media_id: 1, text: "a" }]), data }]);
    assert.equal(page.widget(1).textContent, "a", JSON.stringify(data));
    assert.equal(page.layer.querySelector("img"), null, JSON.stringify(data));
  }
  page.show([textImage([])]);
  assert.deepEqual([page.shown(), entriesOf(page)], [[1], []]);
  await page.close();
});

await check("text and image: Hot Words next to it stays as it is, also when an image fails", async () => {
  const page = await open();
  page.show([textImage([{ text: "a" }, { media_id: 1, text: "b" }], { media: { 1: "/media/a?t=x" } }), { id: 2, data: SAMPLE, hide: 15_000 }]);
  const nodes = [...page.widget(2).querySelectorAll("*")];
  await page.advanceTo(10_000);
  page.widget(1).querySelector("img").dispatchEvent(new page.window.Event("error"));
  assert.deepEqual(visibleOf(page), [1]);
  assert.ok([...page.widget(2).querySelectorAll("*")].every((node, index) => node === nodes[index]));
  await page.advanceTo(15_000);
  assert.deepEqual(page.shown(), [1], "hide_at applies between two changes");
  await page.advanceTo(20_000);
  assert.deepEqual(visibleOf(page), [0]);
  await page.close();
});

// Ein Zeitgeber über 2^31-1 ms feuert im Browser sofort: Ohne Deckel liefe die Seite in OBS in einer Dauerschleife.
for (const [name, settings, most] of [["one entry", {}, 0], ["two entries every ten minutes", { rotate_s: 600 }, 6],
  ["a schedule", { schedule: { every_min: 240, for_s: 3600 } }, 1]]) {
  await check(`hide_at in ten years never becomes a loop: ${name}`, async () => {
    const page = await open();
    const entries = settings.rotate_s ? [{ text: "a" }, { text: "b" }] : [{ text: "a" }];
    const before = page.timers.length;
    page.show([textImage(entries, { settings })]);
    const waits = () => page.timers.slice(before).filter(({ callback }) => callback.name === "hideDueWidgets");
    const days = 2;
    await page.advanceTo(days * 24 * HOUR);
    assert.deepEqual(page.shown(), [1]);
    assert.ok(waits().every(({ delay }) => Number.isInteger(delay) && delay >= 1 && delay <= HOUR), JSON.stringify(waits().map(({ delay }) => delay)));
    assert.ok(waits().length >= days * 24, "it goes on");
    assert.ok(waits().length <= days * 24 * Math.max(1, most) + 2, `${String(waits().length)} timers`);
    assert.equal(waits().filter(({ cancelled }) => !cancelled).length, 1, "one timer");
    page.show([]);
    assert.equal(waits().filter(({ cancelled }) => !cancelled).length, 0);
    await page.close();
  });
}

await check("a widget that is hidden after more than an hour disappears on time", async () => {
  const page = await open();
  page.show([{ id: 1, hide: 2.5 * HOUR }, textImage([{ text: "a" }], { id: 2, hide: 3 * HOUR })]);
  await page.advanceTo(2.5 * HOUR - 1);
  assert.deepEqual(page.shown(), [1, 2]);
  await page.advanceTo(2.5 * HOUR);
  assert.deepEqual(page.shown(), [2]);
  await page.advanceTo(3 * HOUR);
  assert.deepEqual(page.shown(), []);
  await page.close();
});

// Nach dem Ruhezustand: `performance.now` stand, die Serverzeit lief weiter.
await check("the server time in the message sets the clock of the page forward, never back", async () => {
  const page = await open();
  const banner = textImage([{ text: "A" }], { settings: { schedule: { every_min: 20, for_s: 30 } } });
  page.show([banner]);
  await page.advanceTo(30_000);
  assert.deepEqual(visibleOf(page), [], "the schedule runs");
  // Schon vorher eingeblendet: Fünf Stunden später beginnt ein Auftritt, zehn Sekunden davon sind um.
  const words = { id: 2, data: SAMPLE, hide: 5 * HOUR + 15_000 };
  page.showAt(5 * HOUR + 10_000, [banner, words]);
  assert.deepEqual(visibleOf(page), [0]);
  assert.equal(rowsOf(page, 2).length, SAMPLE.rows.length);
  await page.advanceTo(34_999);
  assert.deepEqual(page.shown(), [1, 2], "not hidden too early");
  await page.advanceTo(35_000);
  assert.deepEqual(page.shown(), [1]);
  await page.advanceTo(49_999);
  assert.deepEqual(visibleOf(page), [0]);
  await page.advanceTo(50_000);
  assert.deepEqual(visibleOf(page), []);
  // Eine frühere Zeit stellt nichts zurück, eine fehlende oder unlesbare stellt nichts vor.
  for (const now of [HOUR, undefined, null, "morgen"]) {
    page.showAt(now, [{ id: 2, hide: 4 * HOUR }, { id: 3, shown: 7 * HOUR, hide: 6 * HOUR }]);
    assert.deepEqual(page.shown(), [3], String(now));
  }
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
      page.show([{ id: 1, hide: 3_000 }, textImage([{ text: "a" }, { media_id: 1 }],
        { id: 2, media: { 1: "/media/a?t=x" }, settings: { rotate_s: 3 } })], { w: 1280, h: 720 });
      page.send({ t: "widget_data", id: 1, data: null });
      page.widget(2).querySelector("img").dispatchEvent(new page.window.Event("error"));
      assert.deepEqual(page.shown(), [1, 2]);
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
