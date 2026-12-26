/**
 * Wiedergabe von Szenen mit Sprachteilen (docs/designs/sprachausgabe-ablauf.md, 2.2 und 4.3 bis 4.5) auf der gebauten
 * Overlay-Seite mit gestellter Uhr. Die Szenen kommen aus `composeAlertScene` und laufen durch Speichern und Lesen.
 * Zeiten zählen ab dem Empfang des Alerts.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createOverlayHarness } from "./overlay-harness.mjs";

const require = createRequire(import.meta.url);
const requireFromWrangler = createRequire(require.resolve("../node_modules/wrangler/package.json"));
const esbuild = requireFromWrangler("esbuild");

const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = await esbuild.build({
  stdin: { resolveDir: root, loader: "ts", contents: `
    export { composeAlertScene, readSceneMedia } from "./src/channel/scene-media";
    export { applySceneTrim, parseSceneTrim } from "./src/shared/scene-trim";` },
  bundle: true, format: "iife", globalName: "Scenes", platform: "browser", target: "es2022", write: false
});
const sceneContext = { URL, TextEncoder, crypto: globalThis.crypto };
runInNewContext(bundle.outputFiles[0].text, sceneContext);
const { composeAlertScene, readSceneMedia, applySceneTrim, parseSceneTrim } = sceneContext.Scenes;

const STEP_MS = 100;
const URLS = { announcement: "/media/announcement.mp3", message: "/media/message.mp3" };
const POSITIONS = ["before", "with", "after"];
const still = { type: "none", delay_ms: 0, duration_ms: 0 };
const fade = (durationMs) => ({ type: "fade", delay_ms: 0, duration_ms: durationMs });
const exact = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
const fixed = (ms) => ({ mode: "fixed", min_ms: ms, max_ms: ms });

const media = (kind, durationMs, start = null, end = null) =>
  ({ kind, duration_ms: durationMs, trim_start_ms: start, trim_end_ms: end });
const MEDIA = new Map([
  [6, media("video", 6_000)], [10, media("video", 10_000)], [20, media("video", 20_000)], [11, media("video", null)],
  [12, media("video", 12_000, 2_000, 8_000)], [21, media("image", null)], [31, media("audio", 1_500)], [36, media("audio", 6_000)]
].map(([id, row]) => [id, { r2_key: `file-${id}`, ...row }]));

const box = { x: 10, y: 10, w: 40, h: 40, z: 0, opacity: 1, enter: still, exit: still, states: ["normal"] };
const video = (id, mediaId, extra = {}) => ({ ...box, id, name: id, type: "video", media_id: mediaId, audio: true,
  loop: false, fit: "contain", ...extra });
const image = (id, mediaId, extra = {}) => ({ ...box, id, name: id, type: "image", media_id: mediaId, fit: "contain", ...extra });
const text = (id, extra = {}) => ({ ...box, id, name: id, type: "text", text: "Hallo {name}", role: null,
  font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
  valign: "middle", max_lines: 2, bg: null, ...extra });
const aurora = (id, extra = {}) => ({ ...box, id, name: id, type: "shape", shape: "rounded", radius_pct: 8,
  fill: { color: "#17181b" }, border: null, glow: null,
  fx: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 7_000, direction: "forward" }, ...extra });
const speaking = (id) => ({ ...box, id, name: id, type: "speaking", style: "bars", color: "#ffffff" });
const late = { start: "after_voice" };
const withVoice = { end: "with_voice" };

/** Teile einer Zustellung: Ansage 3 s, Nachricht 5 s (`null`: keine), an derselben Stelle auch getrennt. */
function partsOf(announcement, message, { withMessage = true, joined = false } = {}) {
  if (joined) return [{ url: URLS.announcement, ms: 8_000, at: announcement }];
  return [{ url: URLS.announcement, ms: 3_000, at: announcement },
    ...(withMessage ? [{ url: URLS.message, ms: 5_000, at: message }] : [])];
}
const lastOf = (...positions) => POSITIONS[Math.max(...positions.map((at) => POSITIONS.indexOf(at)))];

/** Szene und Frist, wie sie eine Seite mit `trim` bekommt; `untrimmedBlock` nimmt nur den Ausschnitt an der Ebene. */
function compose({ layers = [text("title"), video("clip", 10)], duration = exact, soundId = null, choice = null,
  order = ["after", "after"], ...options } = {}) {
  const doc = { v: 2, volume: 0.8, sound_media_id: soundId, ai: { enabled: false, prompt: "" }, duration, layers,
    tts: { enabled: true, provider: "google", voice: "de-DE-Standard-A", read_user_text: true,
      order: { announcement: order[0], message: order[1] } } };
  const sql = { exec: (_query, id) => ({ toArray: () => MEDIA.has(id) ? [MEDIA.get(id)] : [] }) };
  const built = composeAlertScene({ storedDoc: doc, doc, choice, lengthState: "normal",
    event: { type: "channel.raid", placeholders: { name: "Testerin", viewers: 12 }, avatarUrl: null },
    canvas: { w: 1000, h: 500 }, ttsUrl: null, ttsMs: 0, textOverride: null, aiText: null,
    voice: { parts: partsOf(...order, options), last_at: lastOf(...order) } }, readSceneMedia(sql, doc, "token"));
  const stored = JSON.parse(JSON.stringify(built));
  const trim = stored.trim ? parseSceneTrim(stored.trim) : null;
  const sent = trim ? { scene: applySceneTrim(stored.scene, trim), deadline: trim.deadline_ms }
    : { scene: stored.scene, deadline: stored.deadlineMs };
  assert.ok(sent.scene.voice_order, "the scene has parts");
  assert.equal(sent.deadline, 60_000);
  return { ...JSON.parse(JSON.stringify(sent)), untrimmed: stored.scene };
}

const alertOf = ({ scene, deadline }, id = "a") =>
  ({ t: "alert", id, delivery_id: `${id}-delivery`, deadline_ms: deadline, scene });

/**
 * Öffnet eine Seite und spielt den Alert. Die Audios enden nach ihrer Länge. `videos` nennt je Ebene, was die Datei tut:
 * `readyAt` (Standard 0, `null` nie), `length` ab dem Start (Standard 10 s, `null` endet nicht von selbst), `duration`.
 */
async function open(sent, { videos = {}, audios = {} } = {}) {
  const page = await createOverlayHarness();
  page.link.dispatch("open");
  page.send(alertOf(sent));
  const lengths = { [URLS.announcement]: 3_000, [URLS.message]: 5_000, ...audios };
  const actors = [];
  const urls = [sent.scene.tts.url, ...sent.scene.voice_order.parts.slice(1).map((part) => part.url)];
  page.voices = urls.map((url) => page.audio(url));
  page.voices.forEach((controller, index) => actors.push({ controller, length: lengths[urls[index]], seen: 0, endAt: null }));
  page.clips = {};
  const ready = [];
  for (const layer of sent.scene.layers.filter(({ type }) => type === "video")) {
    const { readyAt = 0, length = 10_000, duration } = videos[layer.id] ?? {};
    const controller = page.video(layer.id);
    page.clips[layer.id] = controller;
    if (readyAt !== null) ready.push({ at: readyAt, go: () => {
      controller.set({ readyState: 4, ...(duration === undefined ? {} : { duration }) });
      for (const type of ["loadedmetadata", "durationchange", "canplay"]) controller.emit(type);
    } });
    actors.push({ controller, length: layer.loop ? null : length, seen: 0, endAt: null });
  }
  /** Was die Medien zur aktuellen Zeit tun; `true`, wenn sich etwas getan hat. */
  const act = () => {
    let changed = false;
    for (const item of ready) if (item.at === page.now()) { item.at = -1; item.go(); changed = true; }
    for (const actor of actors) {
      const played = plays(actor.controller).length;
      if (played > actor.seen) {
        actor.seen = played;
        if (actor.controller.element.paused) continue;
        actor.controller.emit("playing");
        if (actor.length !== null) actor.endAt = page.now() + actor.length;
        changed = true;
      } else if (actor.endAt === page.now()) {
        actor.endAt = null;
        if (actor.controller.element.paused) continue;
        actor.controller.element.pause();
        actor.controller.emit("ended");
        changed = true;
      }
    }
    return changed;
  };
  page.run = async (untilMs, events = {}) => {
    for (let at = page.now(); at <= untilMs; at += STEP_MS) {
      await page.advanceTo(at);
      if (events[at]) { events[at](page); await page.advanceTo(at); }
      while (act()) await page.advanceTo(at);
    }
  };
  await page.run(0);
  return page;
}

const calls = (controller, type) => controller.entries.filter((entry) => entry.type === type);
const plays = (controller) => calls(controller, "play").map((entry) => entry.at);
const dones = (page) => page.sent.filter((packet) => packet.t === "done").map(({ id, at, reason }) => ({ id, at, reason }));
const started = (page) => page.sent.find((packet) => packet.t === "started")?.at;
const layerLog = (page, id) => page.log.filter((line) => line.split(" ").slice(1, 3).join(" ") === `layer ${id}`)
  .map((line) => { const [at, , , ...state] = line.split(" "); return [Number(at), state.join(" ")]; });
const shownAt = (page, id) => layerLog(page, id).find(([, state]) => state.startsWith("visible"))?.[0] ?? null;
/** Wann ein Audio zu hören war. */
const heard = (controller) => plays(controller).map((at) => [at, calls(controller, "pause").find((entry) => entry.at > at)?.at]);

/** Spielt die Szene zu Ende und prüft die Sprechzeiten der Teile, den Start des Videos und das Ende. */
async function play(name, sent, expected, options = {}) {
  const page = await open(sent, options);
  await page.run(61_000, options.events);
  if (expected.parts) assert.deepEqual(page.voices.map(heard), expected.parts.map((times) => times ? [times] : []), `${name}: parts`);
  if (expected.video !== undefined) assert.deepEqual(plays(page.clips.clip), [expected.video], `${name}: video`);
  assert.deepEqual(dones(page), [{ id: "a", at: expected.end, reason: "ok" }], `${name}: end`);
  assert.deepEqual(page.timers.filter((timer) => !timer.cancelled), [], `${name}: no timer is left`);
  await page.close();
  return page;
}

// --- K1: Zeitabläufe aus 2.2 -----------------------------------------------------------------------------------------
const s = (from, to) => [from * 1_000, to * 1_000];
for (const [number, order, start, announcement, message, end, endWithout] of [
  [2, ["before", "with"], 3, s(0, 3), s(3, 8), 13, 13],
  [3, ["before", "after"], 3, s(0, 3), s(13, 18), 20, 13],
  [4, ["with", "before"], 5, s(5, 8), s(0, 5), 15, 10],
  [6, ["with", "after"], 0, s(0, 3), s(10, 15), 17, 10],
  [7, ["after", "before"], 5, s(15, 18), s(0, 5), 20, 15],
  [8, ["after", "with"], 0, s(10, 13), s(0, 5), 15, 15],
  [9, ["after", "after"], 0, s(10, 13), s(13, 18), 20, 15]
]) {
  const messageFirst = POSITIONS.indexOf(order[1]) < POSITIONS.indexOf(order[0]);
  const page = await play(`Nr. ${number}`, compose({ order }), { video: start * 1_000, end: end * 1_000,
    parts: messageFirst ? [message, announcement] : [announcement, message] });
  const clip = page.clips.clip;
  if (start > 0) {
    assert.equal(started(page), 0, `Nr. ${number}: a waiting video does not hold the clock`);
    assert.deepEqual(layerLog(page, "clip").slice(0, 2), [[0, "hidden opacity=1"], [start * 1_000, "visible opacity=1"]]);
    assert.deepEqual(calls(clip, "autoplay").map((entry) => entry.value), [false]);
    assert.deepEqual(calls(clip, "muted").slice(0, 2).map(({ at, value }) => [at, value]), [[0, true], [start * 1_000, false]]);
    assert.equal(clip.element.currentTime, 0);
  }
  // Ohne Nachricht: Das Video beginnt nach der Ansage, wenn sie davor steht.
  const alone = order[0] === "before" ? s(0, 3) : order[0] === "with" ? s(0, 3) : s(10, 13);
  await play(`Nr. ${number} without the message`, compose({ order, withMessage: false }),
    { video: order[0] === "before" ? 3_000 : 0, end: endWithout * 1_000, parts: [alone] });
}
await play("Nr. 9 in one audio", compose({ joined: true }), { video: 0, end: 20_000, parts: [s(10, 18)] },
  { audios: { [URLS.announcement]: 8_000 } });

// --- K2: Haupttext und Startreserve ----------------------------------------------------------------------------------
{
  const page = await play("title", compose(), { end: 20_000 });
  assert.deepEqual(layerLog(page, "title").slice(-2), [[0, "visible opacity=1"], [20_000, "gone"]]);
  const waited = await play("video ready at 1.2 s", compose(), { video: 1_200, end: 21_200,
    parts: [[11_200, 14_200], [14_200, 19_200]] }, { videos: { clip: { readyAt: 1_200 } } });
  assert.deepEqual([shownAt(waited, "title"), shownAt(waited, "clip"), started(waited)], [1_200, 1_200, 1_200]);
  const never = await open(compose(), { videos: { clip: { readyAt: null, length: null } } });
  await never.run(2_500);
  assert.deepEqual([shownAt(never, "title"), started(never)], [2_000, 2_000], "the stage waits 2 s at most");
  await never.close();
}

// --- K4: tatsächliches Ende ------------------------------------------------------------------------------------------
await play("video ends early", compose(), { end: 19_000, parts: [s(9, 12), s(12, 17)] }, { videos: { clip: { length: 9_000 } } });
const unknown = (order, options = {}) => compose({ order, layers: [text("title", { exit: fade(500) }), video("clip", 11)], ...options });
await play("unknown length", unknown(["after", "after"]), { end: 20_000, parts: [s(10, 13), s(13, 18)] });
await play("unknown length, nothing after the video", unknown(["before", "with"]), { end: 13_000, parts: [s(0, 3), s(3, 8)] });
{
  // Die geladene Datei nennt ihre Länge: Der Ausgang liegt vor dem Videoende, nicht erst danach.
  const page = await play("length from the file", unknown(["before", "with"]), { end: 13_000 }, { videos: { clip: { duration: 10 } } });
  assert.deepEqual(layerLog(page, "title").slice(-2), [[12_500, "visible opacity=0"], [13_000, "gone"]]);
  const silent = await play("exit before the end of the video", unknown(["with", "after"], { withMessage: false }), { end: 10_000 },
    { videos: { clip: { duration: 10 } } });
  assert.deepEqual(layerLog(silent, "title").slice(-2), [[9_500, "visible opacity=0"], [10_000, "gone"]]);
}
{
  // Nach dem Teil davor noch nicht bereit: Das Video beginnt, sobald es kann, „zum“ mit ihm.
  await play("held video ready later", compose({ order: ["before", "with"] }), { video: 3_700, end: 13_700,
    parts: [s(0, 3), s(3.7, 8.7)] }, { videos: { clip: { readyAt: 3_700 } } });
}

// --- K6 und K7: andere Ebenen und Sound ------------------------------------------------------------------------------
for (const [name, order, anchor, alone] of [["Nr. 9", ["after", "after"], 18_000, 13_000], ["Nr. 6", ["with", "after"], 15_000, 10_000]]) {
  for (const withMessage of [true, false]) {
    const layers = [text("thanks", late), text("leaving", { ...withVoice, exit: fade(500) }), video("clip", 10)];
    const at = withMessage ? anchor : alone;
    const sent = compose({ order, withMessage, layers });
    const page = await play(`${name} with other layers`, sent, { end: at + sent.scene.voice_order.plan.late_ms });
    assert.equal(shownAt(page, "thanks"), at, `${name}: late layer`);
    assert.deepEqual(layerLog(page, "leaving").slice(-3, -1), [[at, "visible opacity=0"], [at + 500, "hidden opacity=0"]],
      `${name}: layer that ends with the voice`);
  }
}
{
  // W1: Der Ausgang nach dem Einsatz am Videoende behält seinen Platz.
  const sent = compose({ order: ["with", "after"], withMessage: false,
    layers: [text("leaving", { ...withVoice, exit: fade(500) }), video("clip", 10)] });
  await play("exit after the video", sent, { end: 10_500 });
}
{
  // Bleiben weniger als 1 s bis zur Grenze, entfallen die späten Ebenen.
  const sent = compose({ duration: fixed(52_000), withMessage: false, layers: [text("thanks", late), video("clip", 10)] });
  const page = await play("no room for the late layer", sent, { end: 58_000, parts: [s(54.5, 57.5)] },
    { videos: { clip: { length: 54_500 } }, events: { 52_000: ({ clips }) => { clips.clip.element.currentTime = 49.5; } } });
  assert.equal(shownAt(page, "thanks"), null);
}
for (const [soundId, first] of [[31, 1.5], [36, 4]]) {
  await play(`Nr. 2 with sound ${soundId}`, compose({ order: ["before", "with"], soundId }),
    { video: (first + 3) * 1_000, end: (first + 13) * 1_000, parts: [s(first, first + 3), s(first + 3, first + 8)] });
  await play(`Nr. 4 with sound ${soundId}`, compose({ order: ["with", "before"], soundId }),
    { video: (first + 5) * 1_000, end: (first + 15) * 1_000, parts: [s(first, first + 5), s(first + 5, first + 8)] });
  await play(`Nr. 6 with sound ${soundId}`, compose({ order: ["with", "after"], soundId }),
    { video: 0, end: 17_000, parts: [s(first, first + 3), s(10, 15)] });
}
{
  const page = await play("speaking layer", compose({ order: ["with", "after"], layers: [speaking("mouth"), video("clip", 10)] }), { end: 17_000 });
  assert.deepEqual(layerLog(page, "mouth").map(([at, state]) => [at, state.split(" ")[0]]).slice(-5),
    [[0, "visible"], [3_000, "hidden"], [10_000, "visible"], [15_000, "hidden"], [17_000, "gone"]]);
}
{
  // Das geplante Fenster ist leer, das echte nicht: Der Effekt läuft trotzdem, ab Einsatz plus Verzögerung.
  const enter = { ...fade(300), delay_ms: 12_000 };
  const page = await open(compose({ order: ["with", "after"], duration: fixed(10_000),
    layers: [aurora("glow", { enter }), video("clip", 10)] }));
  await page.run(14_000);
  assert.equal(Number(page.canvas.querySelector("[data-fx-sheet]")?.dataset.fxPhase), Number((2_000 / 7_000).toFixed(4)));
  await page.close();
}

// --- K16: was „das Video“ ist und was danach zu sehen ist --------------------------------------------------------------
/** Nach dem Ende steht das letzte Bild sichtbar, stumm und angehalten bis zum Schluss. */
function assertStill(page, id, from, end) {
  const { entries } = page.clips[id];
  assert.deepEqual(entries.filter((entry) => entry.type === "play" && entry.at >= from), [], `${id}: no play() after the end`);
  assert.equal(entries.findLast((entry) => entry.type === "muted" && entry.at <= from)?.value, true, `${id}: silent after the end`);
  assert.ok(entries.some((entry) => entry.type === "pause" && entry.at <= from), `${id}: stopped at the end`);
  assert.deepEqual(layerLog(page, id).slice(-2).map(([at, state]) => [at, state.split(" ")[0]]), [[0, "visible"], [end, "gone"]],
    `${id}: visible to the end`);
}
assertStill(await play("last picture", compose(), { end: 20_000 }), "clip", 10_000, 20_000);
{
  const sent = compose({ layers: [text("title"), video("clip", 10, { loop: true })] });
  const page = await play("repeated video", sent, { end: 20_000, parts: [s(10, 13), s(13, 18)] });
  assert.equal(calls(page.clips.clip, "pause")[0].at, 20_000, "a repeated video runs on");
  assert.deepEqual(calls(page.clips.clip, "muted").map(({ at, value }) => [at, value]), [[0, false], [10_000, true]]);
}
{
  // Medienliste: Der gewählte Eintrag bestimmt das Ende, auch als Bild.
  const picture = compose({ choice: { layer_id: "entry", media_id: 21, kind: "image" }, layers: [text("title"), image("entry", 21)] });
  const { min_ms: shown } = exact;
  const page = await play("list with a picture", picture, { end: shown + 10_000,
    parts: [[shown, shown + 3_000], [shown + 3_000, shown + 8_000]] });
  assert.deepEqual(layerLog(page, "entry").map(([at]) => at), [0, shown + 10_000]);
  const held = await play("list with a picture after a part", compose({ order: ["before", "after"],
    choice: { layer_id: "entry", media_id: 21, kind: "image" }, layers: [image("entry", 21)] }), { end: 16_000, parts: [s(0, 3), s(9, 14)] });
  assert.equal(shownAt(held, "entry"), 3_000);
  // Ein längeres zweites Video hält mit an, sobald der gewählte Eintrag zu Ende ist.
  const beside = await play("list beside a longer video", compose({ choice: { layer_id: "clip", media_id: 10, kind: "video" },
    layers: [video("clip", 10), video("other", 20)] }), { end: 20_000, parts: [s(10, 13), s(13, 18)] }, { videos: { other: { length: 20_000 } } });
  assertStill(beside, "other", 10_000, 20_000);
}
{
  const page = await play("two videos", compose({ layers: [video("clip", 6), video("other", 10)] }),
    { end: 20_000, parts: [s(10, 13), s(13, 18)] }, { videos: { clip: { length: 6_000 } } });
  assertStill(page, "clip", 10_000, 20_000);
  assertStill(page, "other", 10_000, 20_000);
}
await play("no video", compose({ layers: [text("title")] }), { end: 10_000, parts: [s(0, 3), s(3, 8)] });
await play("single picture", compose({ layers: [image("picture", 21)] }), { end: 10_000, parts: [s(0, 3), s(3, 8)] });
{
  // Der Ausschnitt 2 bis 8 s endet über den Wächter aus `renderScene`.
  const endOfClip = { 6_000: ({ clips }) => { clips.clip.element.currentTime = 8; clips.clip.emit("timeupdate"); } };
  const page = await play("trimmed video", compose({ layers: [text("title"), video("clip", 12)] }),
    { end: 16_000, parts: [s(6, 9), s(9, 14)] }, { videos: { clip: { length: null } }, events: endOfClip });
  assert.equal(calls(page.clips.clip, "pause")[0].at, 6_000);

  // Rückweg: ungeschnittener Block, Ausschnitt an der Ebene, altes Token nur in `parts[0].url`.
  const sent = compose({ layers: [text("title"), video("clip", 12)], withMessage: false });
  sent.scene.voice_order = structuredClone(sent.untrimmed.voice_order);
  sent.scene.voice_order.parts[0].url = "/media/outdated.mp3";
  const back = await play("scene from an older worker", sent, { end: 12_000, parts: [s(6, 9)] },
    { videos: { clip: { length: null } }, events: endOfClip });
  assert.equal(back.audio("/media/outdated.mp3"), undefined, "the first part comes from tts.url");
}
for (const [head, at] of [[8, 8_000], [7.5, 8_500]]) {
  // Feste Dauer 8 s: Es zählt die gespielte Zeit, nicht die Uhr.
  const page = await play(`limit with the playhead at ${head} s`, compose({ duration: fixed(8_000), withMessage: false,
    layers: [text("title"), video("clip", 20)] }), { end: at + 5_000, parts: [[at, at + 3_000]] }, { videos: { clip: { length: null } },
    events: { 7_900: ({ clips }) => { clips.clip.element.currentTime = head; }, 8_400: ({ clips }) => { clips.clip.element.currentTime = 8; } } });
  assertStill(page, "clip", at, at + 5_000);
}
{
  // Eine Ebene, die es nicht gibt, hält nichts auf: neben einer bekannten zählt diese, allein ist das Video sofort zu Ende.
  const both = compose();
  both.scene.voice_order.plan.video.ends.push({ id: "missing", ms: null, by: "clip" });
  await play("unknown layer beside a known one", both, { end: 20_000, parts: [s(10, 13), s(13, 18)] });
  for (const by of ["clip", "time"]) {
    const alone = compose();
    alone.scene.voice_order.plan.video.ends = [{ id: "missing", ms: by === "clip" ? null : 9_000, by }];
    await play(`only an unknown layer (${by})`, alone, { end: 10_000, parts: [s(0, 3), s(3, 8)] });
  }
}

// --- Grenze und Eigentum an den Audios -------------------------------------------------------------------------------
await play("limit of 58 s", compose({ duration: fixed(55_000), layers: [text("title"), video("clip", 20)] }),
  { end: 58_000, parts: [s(55, 58), null] }, { videos: { clip: { length: 55_000 } } });
await play("used start reserve counts", compose({ duration: fixed(52_000), layers: [text("title"), video("clip", 20)] }),
  { end: 58_000, parts: [s(53.5, 56.5), s(56.5, 58)] }, { videos: { clip: { readyAt: 1_500, length: 52_000 } } });
for (const next of [false, true]) {
  const page = await open(compose());
  await page.run(11_000);
  const [first, second] = page.voices;
  if (next) page.send(alertOf(compose({ order: ["with", "after"] }), "b"));
  else page.send({ t: "stop", id: "a", delivery_id: "a-delivery" });
  for (const voice of [first, second]) {
    assert.equal(voice.element.paused, true, "every voice of the old alert stands still");
    for (const type of ["canplay", "playing", "ended", "error"]) voice.emit(type);
  }
  await page.advanceTo(40_000);
  assert.deepEqual([plays(first), plays(second)], [[10_000], []], "none starts later");
  assert.deepEqual(dones(page)[0], { id: "a", at: 11_000, reason: "stopped" });
  await page.close();
}

process.stdout.write("Overlay parts of speech passed\n");
