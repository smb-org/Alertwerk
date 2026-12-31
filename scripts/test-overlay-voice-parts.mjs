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
    export { applySceneTrim, parseSceneTrim } from "./src/shared/scene-trim";
    export { sceneVoiceTimes } from "./src/shared/voice-parts-plan";` },
  bundle: true, format: "iife", globalName: "Scenes", platform: "browser", target: "es2022", write: false
});
const sceneContext = { URL, TextEncoder, crypto: globalThis.crypto };
runInNewContext(bundle.outputFiles[0].text, sceneContext);
const { composeAlertScene, readSceneMedia, applySceneTrim, parseSceneTrim, sceneVoiceTimes } = sceneContext.Scenes;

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
function partsOf(announcement, message, { withMessage = true, joined = false, announcementMs = 3_000 } = {}) {
  if (joined) return [{ url: URLS.announcement, ms: 8_000, at: announcement }];
  return [{ url: URLS.announcement, ms: announcementMs, at: announcement },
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
 * Zählt An- und Abmelden an jedem Medienelement der Seite. Zwei Arten bleiben mit Absicht am Element: der Wächter des
 * Ausschnitts (angemeldet, bevor das Video auf der Bühne steht) und die einmaligen Zuhörer des Sounds.
 */
function countListeners(page) {
  const document = page.window.document;
  const createElement = document.createElement;
  const kept = [];
  document.createElement = (tag, options) => {
    const element = createElement(tag, options);
    if (tag !== "video" && tag !== "audio") return element;
    const { addEventListener, removeEventListener } = element;
    element.addEventListener = (type, listener, settings) => {
      addEventListener.call(element, type, listener, settings);
      if (settings?.once || (tag === "video" && !element.parentElement)) return;
      page.listened += 1;
      kept.push({ element, tag, type, listener });
    };
    element.removeEventListener = (type, listener, settings) => {
      removeEventListener.call(element, type, listener, settings);
      const index = kept.findIndex((entry) => entry.element === element && entry.type === type && entry.listener === listener);
      if (index >= 0) kept.splice(index, 1);
    };
    return element;
  };
  page.listened = 0;
  page.listenersOf = (controllers) => kept.filter(({ element }) => controllers.some((controller) => controller.element === element))
    .map(({ tag, type }) => `${tag} ${type}`);
}

/**
 * Öffnet eine Seite und spielt den Alert. Die Audios enden nach ihrer Länge (`null`: nie, `"never"`: kein Ton). `videos`
 * nennt je Ebene, was die Datei tut: `readyAt` (Standard 0, `null` nie), `length` ab dem Start (Standard 10 s, `null`
 * endet nicht von selbst, `"never"` beginnt trotz `play()` nicht), `duration`.
 */
async function open(sent, { videos = {}, audios = {}, rejected = [] } = {}) {
  const page = await createOverlayHarness();
  countListeners(page);
  for (const url of rejected) page.rejectPlay(url);
  page.link.dispatch("open");
  const idle = new Set(page.timers);
  page.timersLeft = () => page.timers.filter((timer) => !timer.cancelled && !idle.has(timer));
  page.send(alertOf(sent));
  const lengths = { [URLS.announcement]: 3_000, [URLS.message]: 5_000, ...audios };
  const actors = [];
  const urls = [sent.scene.tts.url, ...sent.scene.voice_order.parts.slice(1).map((part) => part.url)];
  page.voices = urls.map((url) => page.audio(url));
  page.voices.forEach((controller, index) => actors.push({ controller, length: lengths[urls[index]], ready: true, seen: 0, endAt: null }));
  page.clips = {};
  const ready = [];
  for (const layer of sent.scene.layers.filter(({ type }) => type === "video")) {
    const { readyAt = 0, length = 10_000, duration } = videos[layer.id] ?? {};
    const controller = page.video(layer.id);
    page.clips[layer.id] = controller;
    const actor = { controller, length: layer.loop && length !== "never" ? null : length, ready: false, seen: 0, endAt: null };
    actors.push(actor);
    if (readyAt !== null) ready.push({ at: readyAt, go: () => {
      actor.ready = true;
      controller.set({ readyState: 4, ...(duration === undefined ? {} : { duration }) });
      for (const type of ["loadedmetadata", "durationchange", "canplay"]) controller.emit(type);
    } });
  }
  /** Was die Medien zur aktuellen Zeit tun; `true`, wenn sich etwas getan hat. */
  const act = () => {
    let changed = false;
    for (const item of ready) if (item.at === page.now()) { item.at = -1; item.go(); changed = true; }
    for (const actor of actors) {
      const played = plays(actor.controller).length;
      if (played > actor.seen) {
        if (!actor.ready) continue;
        actor.seen = played;
        if (actor.controller.element.paused || actor.length === "never") continue;
        actor.controller.emit("playing");
        if (actor.length !== null) actor.endAt = page.now() + actor.length;
        changed = true;
      } else if (actor.endAt !== null && actor.endAt <= page.now()) {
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

/**
 * Alle Sprachelemente stehen still und starten auch dann nicht mehr, wenn sie erst jetzt fertig laden. An den Medien
 * hängt kein Zuhörer mehr.
 */
async function assertReleased(page, name, { voices, clips } = page) {
  const before = voices.map((voice) => plays(voice).length);
  assert.ok(page.listened > 0, `${name}: listeners are counted`);
  assert.deepEqual(page.listenersOf([...voices, ...Object.values(clips)]), [], `${name}: no listener is left`);
  for (const controller of [...voices, ...Object.values(clips)]) {
    for (const type of ["loadedmetadata", "canplay", "playing", "ended", "error"]) controller.emit(type);
  }
  await page.advanceTo(page.now() + 30_000);
  assert.deepEqual(voices.map((voice) => voice.element.paused), voices.map(() => true), `${name}: every voice stands still`);
  assert.deepEqual(voices.map((voice) => plays(voice).length), before, `${name}: none starts later`);
}

/** Spielt die Szene zu Ende und prüft die Sprechzeiten der Teile, den Start des Videos und das Ende. */
async function play(name, sent, expected, options = {}) {
  const page = await open(sent, options);
  if (options.stall) {
    // Die Seite steht still: Die Uhr läuft weiter, Zeitgeber und Ereignisse kommen erst danach.
    await page.run(options.stall[0]);
    page.runFrame(options.stall[1] - options.stall[0]);
    assert.equal(page.now(), options.stall[1], `${name}: the page stood still`);
  }
  await page.run(61_000, options.events);
  if (expected.parts) assert.deepEqual(page.voices.map(heard), expected.parts.map((times) => times ? [times] : []), `${name}: parts`);
  if (expected.video !== undefined) assert.deepEqual(plays(page.clips.clip), [expected.video], `${name}: video`);
  assert.deepEqual(dones(page), [{ id: "a", at: expected.end, reason: "ok" }], `${name}: end`);
  assert.deepEqual(page.timersLeft(), [], `${name}: no timer is left`);
  await assertReleased(page, name);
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
  const sent = compose({ duration: fixed(52_000), withMessage: false, announcementMs: 3_900,
    layers: [text("thanks", late), video("clip", 11)] });
  const page = await play("no room for the late layer", sent, { end: 58_000, parts: [s(53.5, 57.4)] },
    { videos: { clip: { length: 53_500 } }, audios: { [URLS.announcement]: 3_900 }, events: { 52_000: ({ clips }) => { clips.clip.element.currentTime = 49.5; } } });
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
await play("limit of 58 s", compose({ duration: fixed(55_000), layers: [text("title"), video("clip", 11)] }),
  { end: 58_000, parts: [s(55, 58), null] }, { videos: { clip: { length: 55_000 } } });
await play("used start reserve counts", compose({ duration: fixed(52_000), layers: [text("title"), video("clip", 11)] }),
  { end: 58_000, parts: [s(53.5, 56.5), s(56.5, 58)] }, { videos: { clip: { readyAt: 1_500, length: 52_000 } } });

// --- Zeitplan der Vorschau --------------------------------------------------------------------------------------------
/**
 * Vergleicht die Seite mit `sceneVoiceTimes`, wonach Zeitleiste und Vorschau des Editors gehen: Sprechzeiten, Start des
 * Videos und je Video, wann es anhält und wann sein Ton endet.
 */
async function matchesPreview(name, sent, options = {}) {
  const times = sceneVoiceTimes(sent.scene);
  const page = await play(name, sent, { end: sent.scene.visible_ms,
    parts: [...times.parts].map((span) => span && [span.startMs, span.endMs]) }, options);
  assert.deepEqual([...times.clips.keys()], Object.keys(page.clips), `${name}: every video has times`);
  for (const [id, { holdMs, silentMs }] of times.clips) {
    const clip = page.clips[id];
    const { startMs } = times.video;
    assert.deepEqual(plays(clip), [startMs], `${name}: start of ${id}`);
    assert.equal(calls(clip, "muted").find((entry) => entry.at > startMs && entry.value)?.at, silentMs, `${name}: sound of ${id}`);
    assert.equal(calls(clip, "muted").findLast((entry) => entry.at <= startMs).value, false, `${name}: ${id} is heard from its start`);
    assert.equal(calls(clip, "pause").find((entry) => entry.at > startMs).at, holdMs ?? sent.scene.visible_ms, `${name}: ${id} stops`);
  }
  return times;
}
{
  // Ein wiederholtes 6-s-Video neben einem 10-s-Video ist bis Sekunde 10 zu hören, nicht bis 6.
  const both = await matchesPreview("repeated video beside a longer one",
    compose({ layers: [video("clip", 6, { loop: true }), video("other", 10)] }));
  assert.deepEqual({ ...both.clips.get("clip") }, { holdMs: null, silentMs: 10_000 });
  await matchesPreview("short video beside a longer one", compose({ layers: [video("clip", 6), video("other", 10)] }),
    { videos: { clip: { length: 6_000 } } });
  const picture = await matchesPreview("picture beside a repeated and a longer video",
    compose({ choice: { layer_id: "entry", media_id: 21, kind: "image" },
      layers: [image("entry", 21), video("clip", 10, { loop: true }), video("other", 20)] }), { videos: { other: { length: 20_000 } } });
  assert.deepEqual([...picture.clips].map(([id, end]) => [id, end.holdMs, end.silentMs]), [["clip", null, 6_000], ["other", 6_000, 6_000]]);
  await matchesPreview("video longer than a fixed duration", compose({ duration: fixed(8_000), layers: [text("title"), video("clip", 20)] }),
    { videos: { clip: { length: null } }, events: { 7_900: ({ clips }) => { clips.clip.element.currentTime = 8; } } });
  await matchesPreview("video between the parts", compose({ order: ["before", "after"] }));
}
{
  // Die Vorschau rechnet mit voll verbrauchter Startreserve (56 s). Ist das Video sofort bereit, spielt die Seite 2 s mehr.
  const last = (fixedMs, announcementMs) => compose({ duration: fixed(fixedMs), withMessage: false, announcementMs,
    layers: [text("title"), video("clip", 11)] });
  const previewed = ({ scene }) => [scene.visible_ms, ...[...sceneVoiceTimes(scene).parts].map((span) => span && [span.startMs, span.endMs])];
  const behind = last(57_000, 2_000);
  assert.deepEqual(previewed(behind), [56_000, null]);
  const audios = { [URLS.announcement]: 2_000 };
  await play("part behind the limit, reserve left", behind, { end: 58_000, parts: [s(57, 58)] }, { videos: { clip: { length: 57_000 } }, audios });
  await play("part behind the limit, reserve used", behind, { end: 58_000, parts: [null] },
    { videos: { clip: { readyAt: 2_000, length: 57_000 } }, audios });
  const cut = last(54_000, 3_000);
  assert.deepEqual(previewed(cut), [56_000, s(54, 56)]);
  // Ab Empfang gezählt, die Uhr beginnt bei 2 s.
  await play("part cut at the limit", cut, { end: 58_000, parts: [s(56, 58)] }, { videos: { clip: { readyAt: 2_000, length: 54_000 } } });
}

// --- 4.5: Störungen --------------------------------------------------------------------------------------------------
const failures = [];
/** Sammelt die Fehler, damit ein Lauf alle Fälle zeigt. */
async function check(name, run) {
  try { await run(); } catch (error) { failures.push(`${name}\n${error instanceof Error ? error.message : String(error)}`); }
}
const failing = ({ clips }) => { clips.clip.set({ error: { code: 4 } }); clips.clip.emit("error"); };
const hanging = { clip: { length: null } };
const clipUrl = compose().scene.layers.find(({ id }) => id === "clip").media.url;
const visibility = (page, id) => layerLog(page, id).map(([at, state]) => [at, state.split(" ")[0]]);
/** Verborgen, stumm und angehalten ab `from`, auch wenn die Datei später lädt. */
function assertHidden(page, id, from) {
  const { entries } = page.clips[id];
  assert.deepEqual(visibility(page, id).filter(([at, state]) => at > from && state === "visible"), [], `${id}: never shown again`);
  assert.equal(visibility(page, id).findLast(([at]) => at <= from)?.[1], "hidden", `${id}: hidden`);
  assert.equal(entries.findLast((entry) => entry.type === "muted")?.value, true, `${id}: silent`);
  assert.notEqual(entries.findLast((entry) => ["play", "pause"].includes(entry.type) && entry.at <= from)?.type, "play", `${id}: stopped`);
  assert.deepEqual(entries.filter((entry) => entry.type === "play" && entry.at > from), [], `${id}: no later play()`);
}

// K5
await check("error at 1 s", async () => {
  const page = await play("error at 1 s", compose(), { end: 11_000, parts: [s(1, 4), s(4, 9)] }, { events: { 1_000: failing } });
  assertStill(page, "clip", 1_000, 11_000);
});
await check("error at 1 s keeps the planned length", () => play("error, no message", compose({ withMessage: false }),
  { end: 10_000, parts: [s(1, 4)] }, { events: { 1_000: failing } }));
await check("never begins", async () => {
  const page = await play("never begins", compose(), { end: 12_000, parts: [s(2, 5), s(5, 10)] }, { videos: { clip: { length: "never" } } });
  assertHidden(page, "clip", 2_000);
  assert.deepEqual(layerLog(page, "title").slice(-2), [[0, "visible opacity=1"], [12_000, "gone"]]);
});
await check("hangs at 5 s", async () => {
  const page = await play("hangs at 5 s", compose(), { end: 22_000, parts: [s(12, 15), s(15, 20)] },
    { videos: hanging, events: { 5_000: ({ clips }) => { clips.clip.element.currentTime = 5; } } });
  assertStill(page, "clip", 12_000, 22_000);
});
await check("error before the clock", async () => {
  const page = await play("error before the clock", compose(), { end: 10_500, parts: [[500, 3_500], [3_500, 8_500]] },
    { videos: { clip: { readyAt: null } }, events: { 500: failing } });
  assertHidden(page, "clip", 500);
});
await check("play() rejected", async () => {
  const page = await play("play() rejected", compose(), { end: 10_000, parts: [s(0, 3), s(3, 8)] }, { rejected: [clipUrl] });
  assertHidden(page, "clip", 0);
});
await check("play() rejected after a part", () => play("play() rejected after a part", compose({ order: ["before", "after"] }),
  { end: 13_000, parts: [s(0, 3), s(3, 8)] }, { rejected: [clipUrl] }));
for (const [name, readyAt, from] of [["before", 0, 0], ["after", 1_000, 0]]) {
  // Die Datei ist kürzer als der Anfang des Ausschnitts (2 s).
  await check(`empty clip found ${name} the clock`, async () => {
    const sent = compose({ layers: [text("title"), video("clip", 12)] });
    if (name === "after") delete sent.scene.start_wait_ms;
    const at = name === "after" ? readyAt : from;
    const page = await play(`empty clip ${name}`, sent, { end: at + 10_000, parts: [[at, at + 3_000], [at + 3_000, at + 8_000]] },
      { videos: { clip: { readyAt, duration: 1.5, length: "never" } } });
    assertHidden(page, "clip", at);
  });
}
for (const [name, options, end] of [["error", { events: { 1_000: failing } }, 11_000], ["never begins", { videos: { clip: { length: "never" } } }, 12_000]]) {
  await check(`repeated video: ${name}`, () => play(`repeated video: ${name}`,
    compose({ layers: [text("title"), video("clip", 10, { loop: true })] }), { end, parts: [s(end / 1_000 - 10, end / 1_000 - 7), s(end / 1_000 - 7, end / 1_000 - 2)] }, options));
}
await check("repeated clip found empty", () => play("repeated clip found empty", compose({ layers: [text("title"), video("clip", 12, { loop: true })] }),
  { end: 11_000, parts: [s(1, 4), s(4, 9)] },
  { events: { 1_000: ({ clips }) => { clips.clip.set({ duration: 1.5 }); clips.clip.emit("durationchange"); } } }));
await check("repeated video beside a running one", async () => {
  const page = await play("repeated video never begins", compose({ layers: [video("clip", 6, { loop: true }), video("other", 10)] }),
    { end: 20_000, parts: [s(10, 13), s(13, 18)] }, { videos: { clip: { length: "never" } } });
  assertHidden(page, "clip", 2_000);
});
await check("only the broken one of two videos is over", async () => {
  const two = () => compose({ layers: [video("clip", 6), video("other", 10)] });
  const page = await play("two videos, one never begins", two(), { end: 20_000, parts: [s(10, 13), s(13, 18)] },
    { videos: { clip: { length: "never" } } });
  assertHidden(page, "clip", 2_000);
  assertStill(page, "other", 10_000, 20_000);
  await play("two videos, one fails", two(), { end: 20_000, parts: [s(10, 13), s(13, 18)] },
    { videos: { clip: { length: null } }, events: { 1_000: failing } });
});
await check("two videos after a part, one not ready", async () => {
  const page = await play("one of two not ready", compose({ order: ["before", "after"], layers: [video("clip", 10), video("other", 10)] }),
    { end: 22_000, parts: [s(0, 3), s(15, 20)] }, { videos: { clip: { readyAt: 7_000 } } });
  assertHidden(page, "clip", 5_000);
  assert.deepEqual([shownAt(page, "other"), plays(page.clips.other), plays(page.clips.clip)], [5_000, [5_000], []]);
});
await check("not ready after a part", async () => {
  // Nr. 2: „zum“ spricht nach 2 s Warten; das Video darf nachkommen, mit Ton.
  const page = await play("Nr. 2, late", compose({ order: ["before", "with"] }), { end: 15_000, parts: [s(0, 3), s(5, 10)] },
    { videos: { clip: { readyAt: 7_000 } } });
  assert.equal(visibility(page, "clip").at(-2)[1], "visible", "a late video appears");
  assert.equal(calls(page.clips.clip, "pause")[0].at, 15_000, "a late video plays to the end");
  assert.equal(calls(page.clips.clip, "muted").at(-1).value, false, "a late video has its sound");
  const hidden = await play("Nr. 3, late", compose({ order: ["before", "after"] }), { end: 15_000, parts: [s(0, 3), s(5, 10)] },
    { videos: { clip: { readyAt: 7_000 } } });
  assertHidden(hidden, "clip", 0);
  assert.deepEqual(plays(hidden.clips.clip), []);
});
await check("loads after its failure", async () => {
  // Die Bühne wartet 2 s, dann zählen 2 s ab Start der Uhr.
  const page = await play("late video, a part follows", compose(), { end: 14_000, parts: [s(4, 7), s(7, 12)] },
    { videos: { clip: { readyAt: 6_000 } } });
  assertHidden(page, "clip", 4_000);
  const shown = await play("late video, nothing follows", compose({ order: ["with", "before"], withMessage: false }), { end: 12_000 },
    { videos: { clip: { readyAt: 6_000 } } });
  assert.deepEqual([visibility(shown, "clip").at(-2)[1], calls(shown.clips.clip, "pause")[0].at], ["visible", 12_000]);
  // Ein Teil, dessen Audio schon ausgefallen ist, hält das Video nicht zurück.
  const silent = await play("late video, the part is missing", compose({ withMessage: false }), { end: 12_000, parts: [null] },
    { videos: { clip: { readyAt: 6_000 } }, events: { 1_000: ({ voices }) => voices[0].emit("error") } });
  assert.deepEqual([visibility(silent, "clip").at(-2)[1], calls(silent.clips.clip, "pause")[0].at], ["visible", 12_000]);
});

// Hängen mit der wirksamen Länge
await check("hanging clip of a long file", () => play("clip of 6 s in a file of 60 s", compose({ layers: [text("title"), video("clip", 12)] }),
  { end: 18_000, parts: [s(8, 11), s(11, 16)] }, { videos: { clip: { length: null, duration: 60 } } }));
await check("hanging file behind a fixed duration", async () => {
  for (const duration of [20, undefined]) await play(`20 s at a fixed duration of 8 s, file says ${String(duration)}`,
    compose({ duration: fixed(8_000), layers: [text("title"), video("clip", 20)] }), { end: 20_000, parts: [s(10, 13), s(13, 18)] },
    { videos: { clip: { length: null, duration } } });
});
await check("stored length above the limit", () => {
  const sent = compose({ duration: fixed(8_000), layers: [text("title"), video("clip", 20)] });
  sent.scene.voice_order.plan.video.ends[0].ms = 20_000;
  return play("stored length above the limit", sent, { end: 20_000, parts: [s(10, 13), s(13, 18)] }, { videos: hanging });
});
await check("file longer than stored", () => play("file longer than stored", compose({ duration: fixed(30_000), layers: [text("title"), video("clip", 10)] }),
  { end: 32_000, parts: [s(22, 25), s(25, 30)] },
  { videos: hanging, events: { 3_000: ({ clips }) => { clips.clip.set({ duration: 20 }); clips.clip.emit("durationchange"); } } }));
await check("length known only while playing", () => play("durationchange moves the check", compose({ layers: [text("title"), video("clip", 11)] }),
  { end: 18_000, parts: [s(8, 11), s(11, 16)] },
  { videos: hanging, events: { 3_000: ({ clips }) => { clips.clip.set({ duration: 6 }); clips.clip.emit("durationchange"); } } }));
await check("K11", () => play("K11", compose({ duration: fixed(52_000), withMessage: false, announcementMs: 4_000,
  layers: [text("title"), video("clip", 11)] }), { video: 2_000, end: 58_000, parts: [s(56, 58)] },
  { videos: { clip: { readyAt: 2_000, length: null } }, audios: { [URLS.announcement]: 4_000 } }));
await check("stutter", async () => {
  // Review Focus 2: Ein Teil wartet auf das echte Ende. Wartet nichts mehr, bleibt das geplante Ende.
  await play("1.5 s of stutter", compose(), { end: 21_500, parts: [[11_500, 14_500], [14_500, 19_500]] }, { videos: { clip: { length: 11_500 } } });
  await play("nothing waits behind the announcement", compose({ order: ["with", "after"], withMessage: false, layers: [text("title"), video("clip", 10)] }),
    { end: 10_000, parts: [s(0, 3)] }, { videos: { clip: { length: 11_500 } } });
  await play("nothing waits", compose({ order: ["before", "with"] }), { end: 13_000 }, { videos: { clip: { length: 11_500 } } });
  const sent = compose({ withMessage: false, layers: [text("thanks", late), video("clip", 10)] });
  const page = await play("a layer waits", sent, { end: 14_500 + sent.scene.voice_order.plan.late_ms }, { videos: { clip: { length: 11_500 } } });
  assert.equal(shownAt(page, "thanks"), 14_500);
});
await check("duration Infinity", () => play("duration Infinity", compose({ layers: [text("title"), video("clip", 11)] }),
  { end: 22_000, parts: [s(12, 15), s(15, 20)] }, { videos: { clip: { duration: Infinity, length: 12_000 } } }));
for (const type of ["loadedmetadata", "durationchange"]) {
  await check(`length after the last part: ${type}`, async () => {
    const page = await play(type, unknown(["with", "after"], { withMessage: false }), { end: 10_000, parts: [s(0, 3)] },
      { events: { 5_000: ({ clips }) => { clips.clip.set({ duration: 10 }); clips.clip.emit(type); } } });
    assert.deepEqual(layerLog(page, "title").slice(-2), [[9_500, "visible opacity=0"], [10_000, "gone"]]);
  });
}
await check("unknown layer never holds", async () => {
  for (const order of [["before", "after"], ["before", "with"]]) {
    const sent = compose({ order });
    sent.scene.voice_order.plan.video.ends.unshift({ id: "missing", ms: 40_000, by: "clip" }, { id: "gone", ms: 40_000, by: "time" });
    sent.scene.voice_order.plan.video.layers.push("missing");
    const end = order[1] === "after" ? 20_000 : 13_000;
    await play(`unknown layer, ${order.join(" and ")}`, sent, { video: 3_000, end });
  }
});

// Rückstand hinter dem Plan: Fristen zählen ab dem tatsächlichen Start, die Grenze von 58 s bleibt.
await check("length known only after the end", () => play("length known only after the end", compose({ layers: [text("title"), video("clip", 11)] }),
  { end: 20_000, parts: [s(10, 13), s(13, 18)] }, { videos: { clip: { duration: Infinity, length: 11_000 } },
    events: { 10_000: ({ clips }) => { clips.clip.set({ duration: 6 }); clips.clip.emit("durationchange"); } } }));
await check("length known only after the end, late layer", async () => {
  const sent = compose({ order: ["with", "after"], withMessage: false, layers: [text("thanks", late), video("clip", 11)] });
  await play("late layer in full", sent, { end: 10_000 + sent.scene.voice_order.plan.late_ms }, { videos: { clip: { duration: Infinity, length: 11_000 } },
    events: { 10_000: ({ clips }) => { clips.clip.set({ duration: 6 }); clips.clip.emit("durationchange"); } } });
});
{
  // Der Effekt hält ein Bild der Animation bereit, daran hängt der Stillstand.
  const glow = aurora("glow");
  const picture = { choice: { layer_id: "entry", media_id: 21, kind: "image" }, layers: [glow, image("entry", 21)] };
  const layers = [glow, video("clip", 10)];
  const hangs = { audios: { [URLS.announcement]: null }, stall: [4_900, 7_500] };
  for (const [name, sent, expected, options] of [
    ["picture ends", compose(picture), { end: 18_500, parts: [s(8.5, 11.5), s(11.5, 16.5)] }, { stall: [5_900, 8_500] }],
    ["wait for the sound", compose({ order: ["with", "after"], soundId: 36, layers }), { end: 17_000, parts: [s(6.5, 9.5), s(10, 15)] }, { stall: [3_900, 6_500] }],
    ["video never begins", compose({ layers }), { end: 14_500, parts: [s(4.5, 7.5), s(7.5, 12.5)] },
      { stall: [1_900, 4_500], videos: { clip: { length: "never" } } }],
    ["the late part hangs", compose({ layers }), { end: 16_500, parts: [s(4.5, 9.5), s(9.5, 14.5)] },
      { stall: [1_900, 4_500], videos: { clip: { length: "never" } }, audios: { [URLS.announcement]: null } }],
    ["video after a part", compose({ order: ["before", "after"], layers }), { video: 7_500, end: 24_500, parts: [s(0, 7.5), s(17.5, 22.5)] }, hangs],
    ["video after a part, not ready", compose({ order: ["before", "after"], layers }),
      { video: 8_500, end: 25_500, parts: [s(0, 7.5), s(18.5, 23.5)] }, { ...hangs, videos: { clip: { readyAt: 8_500 } } }],
    ["video after the last part", compose({ order: ["before", "with"], withMessage: false, layers }), { video: 7_500, end: 17_500, parts: [s(0, 7.5)] }, hangs],
    ["picture after a part", compose({ ...picture, order: ["before", "after"] }), { end: 20_500, parts: [s(0, 7.5), s(13.5, 18.5)] }, hangs],
    ["limit of 58 s", compose({ duration: fixed(52_000), layers: [glow, video("clip", 11)] }), { end: 58_000, parts: [s(56.5, 58), null] },
      { stall: [53_900, 56_500], videos: hanging }]
  ]) await check(`late: ${name}`, () => play(`late: ${name}`, sent, expected, options));
}

// Nach einem Stillstand läuft die Startfrist vor dem wartenden `playing` ab: Dann zählt, ob das Medium vorgerückt ist.
{
  const at = (id, seconds) => ({ clips, voices }) => { (id === "clip" ? clips.clip : voices[0]).element.currentTime = seconds; };
  const silentVoice = { audios: { [URLS.announcement]: "never" } };
  const silentClip = { videos: { clip: { length: "never" } } };
  const trimmed = () => compose({ layers: [text("title"), video("clip", 12)] });
  for (const [name, sent, expected, options] of [
    ["running voice", compose(), { end: 20_000, parts: [s(10, 13), s(13, 18)] }, { ...silentVoice, events: { 11_900: at("voice", 1.9),
      12_100: ({ voices }) => voices[0].emit("playing"), 13_000: ({ voices }) => voices[0].emit("ended") } }],
    ["running voice that hangs later", compose(), { end: 22_000, parts: [s(10, 15), s(15, 20)] }, { ...silentVoice, events: { 11_900: at("voice", 1.9) } }],
    ["running voice that fails later", compose({ withMessage: false }), { end: 14_500, parts: [s(10, 12.5)] }, { ...silentVoice,
      events: { 11_900: at("voice", 1.9), 12_500: ({ voices }) => voices[0].emit("error") } }],
    ["voice that stands", compose(), { end: 19_000, parts: [s(10, 12), s(12, 17)] }, silentVoice],
    ["paused voice", compose(), { end: 19_000, parts: [s(10, 11.9), s(12, 17)] }, { ...silentVoice,
      events: { 11_900: (page) => { at("voice", 1.9)(page); page.voices[0].element.pause(); } } }],
    ["running clip", trimmed(), { end: 16_000, parts: [s(6, 9), s(9, 14)] }, { ...silentClip, events: { 1_900: at("clip", 3.9),
      2_100: ({ clips }) => clips.clip.emit("playing"), 6_000: (page) => { at("clip", 8)(page); page.clips.clip.emit("timeupdate"); } } }],
    ["running clip that hangs later", trimmed(), { end: 20_000, parts: [s(10, 13), s(13, 18)] }, { ...silentClip, events: { 1_900: at("clip", 3.9) } }],
    ["clip that stands at its start", trimmed(), { end: 12_000, parts: [s(2, 5), s(5, 10)] }, silentClip],
    ["paused clip", trimmed(), { end: 12_000, parts: [s(2, 5), s(5, 10)] }, { ...silentClip,
      events: { 1_900: (page) => { at("clip", 3.9)(page); page.clips.clip.element.pause(); } } }]
  ]) await check(`no playing yet: ${name}`, async () => {
    const page = await play(`no playing yet: ${name}`, sent, expected, options);
    if (name === "running clip that hangs later") assertStill(page, "clip", expected.parts[0][0], expected.end);
  });
}

// Ausfall der Audios
await check("both voices are missing", async () => {
  const layers = [text("title"), text("leaving", withVoice), video("clip", 10)];
  const errors = ({ voices }) => { for (const voice of voices) voice.emit("error"); };
  const page = await play("both voices fail", compose({ layers }), { end: 10_000, parts: [null, null] }, { events: { 1_000: errors } });
  for (const id of ["title", "leaving"]) assert.deepEqual(visibility(page, id).slice(-2), [[0, "visible"], [10_000, "gone"]], id);
});
await check("only the first voice is missing", () => play("first voice fails", compose(), { end: 17_000, parts: [null, s(10, 15)] },
  { events: { 1_000: ({ voices }) => voices[0].emit("error") } }));
await check("play() of a voice rejected", () => play("first voice rejected", compose(), { end: 17_000 }, { rejected: [URLS.announcement] }));
await check("one voice never begins, one hangs", () => play("never and hanging", compose(), { end: 21_000, parts: [s(10, 12), s(12, 19)] },
  { audios: { [URLS.announcement]: "never", [URLS.message]: null } }));
await check("one voice hangs, one never begins", () => play("hanging and never", compose(), { end: 17_000, parts: [s(10, 15), s(15, 17)] },
  { audios: { [URLS.announcement]: null, [URLS.message]: "never" } }));

// Review Focus 3: Stopp und nächster Alert
const gap = compose({ order: ["with", "after"], soundId: 36 });
for (const [phase, sent, at] of [["before the first part", compose(), 5_000], ["during the first part", compose(), 11_000],
  ["during the second part", compose(), 14_000], ["before the first part, sound", gap, 1_000], ["between the parts", gap, 8_000],
  ["waiting for the video", compose({ order: ["before", "after"] }), 4_000]]) {
  for (const next of [false, true]) {
    const name = `${next ? "next alert" : "stop"} ${phase}`;
    await check(name, async () => {
      const page = await open(sent, phase === "waiting for the video" ? { videos: { clip: { readyAt: null } } } : {});
      await page.run(at);
      const old = { voices: page.voices, clips: page.clips };
      if (next) page.send(alertOf(compose({ order: ["with", "after"] }), "b"));
      else page.send({ t: "stop", id: "a", delivery_id: "a-delivery" });
      assert.deepEqual(old.voices.map((voice) => voice.element.paused), [true, true], `${name}: stopped at once`);
      if (!next) assert.deepEqual(page.timersLeft(), [], `${name}: no timer is left`);
      await assertReleased(page, name, old);
      assert.deepEqual(dones(page)[0], { id: "a", at, reason: "stopped" });
      await page.close();
    });
  }
}
await check("play() rejected after the stop", async () => {
  // Das Anhalten bricht ein offenes `play()` ab. Die Absage kommt nach dem Stopp und darf keinen Teil mehr starten.
  const page = await open(compose(), { videos: { clip: { readyAt: null } }, rejected: [clipUrl] });
  page.clips.clip.set({ readyState: 4 });
  page.clips.clip.emit("canplay");
  assert.equal(calls(page.clips.clip, "play").length, 1);
  page.send({ t: "stop", id: "a", delivery_id: "a-delivery" });
  await assertReleased(page, "rejected after the stop");
  await page.close();
});
await check("hello", async () => {
  const page = await open(compose());
  assert.deepEqual(page.sent.find((packet) => packet.t === "hello").caps, ["trim", "after_voice", "voice_parts", "widgets", "text_image", "volume", "web_page", "obs"]);
  await page.close();
});
assert.equal(failures.length, 0, `${String(failures.length)} failed:\n\n${failures.join("\n\n")}`);

process.stdout.write("Overlay parts of speech passed\n");
