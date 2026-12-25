/**
 * Playback of scenes with an order after the voice (docs/designs/alert-ablauf.md, "Wiedergabe im Overlay"): the target
 * times S1 to S30 and the rules around them, on the bundled overlay page with a clock and media the test controls.
 * The scenes come from `composeAlertScene`, as the channel builds them. Times count from the receipt of the alert.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createOverlayHarness } from "./overlay-harness.mjs";

const require = createRequire(import.meta.url);
const requireFromWrangler = createRequire(require.resolve("../node_modules/wrangler/package.json"));
const esbuild = requireFromWrangler("esbuild");

const root = fileURLToPath(new URL("..", import.meta.url));
const bundle = await esbuild.build({
  stdin: { resolveDir: root, loader: "ts", contents: `
    export { composeAlertScene, readSceneMedia } from "./src/channel/scene-media";
    export { applySceneTrim, parseSceneTrim } from "./src/shared/scene-trim";
    export { validateComposition } from "./src/shared/compose";` },
  bundle: true, format: "iife", globalName: "Scenes", platform: "browser", target: "es2022", write: false
});
const sceneContext = { URL, TextEncoder, crypto: globalThis.crypto };
runInNewContext(bundle.outputFiles[0].text, sceneContext);
const { composeAlertScene, readSceneMedia, applySceneTrim, parseSceneTrim, validateComposition } = sceneContext.Scenes;

const STEP_MS = 100;
const VOICE_URL = "/media/voice.mp3";
const still = { type: "none", delay_ms: 0, duration_ms: 0 };
const fade = (durationMs, delayMs = 0) => ({ type: "fade", delay_ms: delayMs, duration_ms: durationMs });
const exact = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
const fixed = (ms) => ({ mode: "fixed", min_ms: ms, max_ms: ms });

/** Media by id: videos by their length in seconds, trimmed clips, a file of unknown length and sounds. */
const media = (kind, durationMs, start = null, end = null) =>
  ({ kind, duration_ms: durationMs, trim_start_ms: start, trim_end_ms: end });
const MEDIA = new Map([
  [1, media("video", 1_000)], [10, media("video", 10_000)], [12, media("video", 12_000)],
  [20, media("video", 20_000, 2_000, 8_000)], [21, media("video", null, null, 10_000)],
  [31, media("audio", 1_500)], [32, media("audio", 30_000)]
].map(([id, row]) => [id, { r2_key: `file-${id}`, ...row }]));
const SOUND_URL = (id) => `/media/file-${id}?t=token`;

const box = { x: 10, y: 10, w: 40, h: 40, z: 0, opacity: 1, enter: still, exit: still, states: ["normal"] };
const video = (id, mediaId, extra = {}) => ({ ...box, id, name: id, type: "video", media_id: mediaId, audio: true,
  loop: false, fit: "contain", ...extra });
const text = (id, extra = {}) => ({ ...box, id, name: id, type: "text", text: "Hallo {name}", role: "main",
  font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
  valign: "middle", max_lines: 2, bg: null, ...extra });
const aurora = (id, extra = {}) => ({ ...box, id, name: id, type: "shape", shape: "rounded", radius_pct: 8,
  fill: { color: "#17181b" }, border: null, glow: null,
  fx: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 7_000, direction: "forward" }, ...extra });
const speaking = (id) => ({ ...box, id, name: id, type: "speaking", style: "bars", color: "#ffffff" });
const late = { start: "after_voice" };
const withVoice = { end: "with_voice" };

/** Scene and deadline as the channel sends them to a page with `trim`; stored and read back like a replay. */
function compose({ layers, duration = exact, soundId = null, voiceMs }) {
  const doc = { v: 2, volume: 0.8, sound_media_id: soundId, ai: { enabled: false, prompt: "" },
    tts: { enabled: true, provider: "google", voice: "de-DE-Standard-A", read_user_text: false }, duration, layers };
  assert.deepEqual([...validateComposition(doc, new Map([...MEDIA].map(([id, row]) => [id, row.kind]))).errors], [],
    "the test document is valid");
  const sql = { exec: (_query, id) => ({ toArray: () => MEDIA.has(id) ? [MEDIA.get(id)] : [] }) };
  const built = composeAlertScene({ storedDoc: doc, doc, choice: null, lengthState: "normal",
    event: { type: "channel.raid", placeholders: { name: "Testerin", viewers: 12 }, avatarUrl: null },
    canvas: { w: 1000, h: 500 }, ttsUrl: VOICE_URL, ttsMs: voiceMs, textOverride: null, aiText: null },
  readSceneMedia(sql, doc, "token"));
  const stored = JSON.parse(JSON.stringify(built));
  const trim = stored.trim ? parseSceneTrim(stored.trim) : null;
  const sent = trim ? { scene: applySceneTrim(stored.scene, trim), deadline: trim.deadline_ms }
    : { scene: stored.scene, deadline: stored.deadlineMs };
  assert.ok(sent.scene.after_voice, "the scene has an order");
  return JSON.parse(JSON.stringify(sent));
}

/** What a page without `after_voice` makes of the scene: it does not know the block and the fields of the layers. */
function asOldPage({ scene, deadline }, { knowsTrim = true } = {}) {
  const copy = structuredClone(scene);
  delete copy.after_voice;
  for (const layer of copy.layers) { delete layer.start; delete layer.end; }
  if (!knowsTrim) delete copy.audio_end_ms;
  return { scene: copy, deadline };
}

const alertOf = ({ scene, deadline }, id = "a") =>
  ({ t: "alert", id, delivery_id: `${id}-delivery`, deadline_ms: deadline, scene });

/** Opens a page and sends the alert; every video named in `ready` (default: all) can play at once. */
async function receive(sent, { ready } = {}) {
  const page = await createOverlayHarness();
  page.link.dispatch("open");
  page.idleTimers = page.timers.filter((timer) => !timer.cancelled).length;
  page.send(alertOf(sent));
  page.voice = () => page.audio(VOICE_URL);
  page.canPlay = (id) => { page.video(id).set({ readyState: 4 }); page.video(id).emit("canplay"); };
  for (const layer of sent.scene.layers) {
    if (layer.type === "video" && (ready ?? [layer.id]).includes(layer.id)) page.canPlay(layer.id);
  }
  await page.advanceTo(0);
  /** Runs the clock in steps up to `untilMs`; `events` maps a time to what the media do then. */
  page.run = async (untilMs, events = {}) => {
    const from = page.now();
    const times = new Set(Object.keys(events).map(Number));
    for (let at = from; at <= untilMs; at += STEP_MS) times.add(at);
    times.add(untilMs);
    for (const at of [...times].filter((time) => time >= from && time <= untilMs).sort((a, b) => a - b)) {
      await page.advanceTo(at);
      if (!events[at]) continue;
      events[at](page);
      await page.advanceTo(at);
    }
  };
  return page;
}

const dones = (page) => page.sent.filter((packet) => packet.t === "done")
  .map(({ id, at, reason }) => ({ id, at, reason }));
/** Times at which a layer changes its state, from the time protocol. */
const layerLog = (page, id) => page.log.filter((line) => line.split(" ").slice(1, 3).join(" ") === `layer ${id}`)
  .map((line) => { const [at, , , ...state] = line.split(" "); return [Number(at), state.join(" ")]; });
const shownAt = (page, id) => layerLog(page, id).find(([, state]) => state.startsWith("visible"))?.[0] ?? null;
const goneAt = (page, id) => layerLog(page, id).find(([, state]) => state === "gone")?.[0] ?? null;
const calls = (controller, type) => controller.entries.filter((entry) => entry.type === type);
const plays = (controller) => calls(controller, "play").map((entry) => entry.at);

/** The voice is heard from `from` and ends at `to`; without `to` it hangs. */
const speaks = (from, to) => ({ [from]: (page) => page.voice().emit("playing"),
  ...(to === undefined ? {} : { [to]: (page) => page.voice().emit("ended") }) });
const fails = (at) => ({ [at]: (page) => page.voice().emit("error") });

const example = (extra = {}) => compose({ soundId: 31, voiceMs: 8_000,
  layers: [text("title", withVoice), video("clip", 12, late)], ...extra });

/** Checks one row of the table: transition, end and reason. Without late layers the voice is stopped at the transition. */
async function row(name, sent, events, expected, options = {}) {
  const page = await receive(sent, options);
  const clip = page.video("clip");
  await page.run(sent.deadline + 1_000, events);
  assert.deepEqual(dones(page), [{ id: "a", at: expected.end, reason: expected.reason ?? "ok" }], `${name}: end`);
  const hasLate = sent.scene.layers.some((layer) => layer.start === "after_voice");
  const transition = hasLate ? shownAt(page, options.late ?? "clip")
    : sent.scene.after_voice ? calls(page.voice(), "pause")[0]?.at : null;
  if (expected.transition !== undefined) assert.equal(transition, expected.transition, `${name}: transition`);
  await page.close();
  return { page, clip };
}

// --- Embedded functions ---------------------------------------------------------------------------------------------
{
  const libraries = new Map();
  /** Names a script uses without defining them; a function copied with `toString()` must have none of its module. */
  const unresolvedNames = (source) => {
    const options = { allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: [] };
    const host = ts.createCompilerHost(options);
    const readLibrary = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...rest) => {
      if (name === "embedded.js") return ts.createSourceFile(name, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
      if (!libraries.has(name)) libraries.set(name, readLibrary(name, ...rest));
      return libraries.get(name);
    };
    const program = ts.createProgram(["embedded.js"], options, host);
    const file = program.getSourceFile("embedded.js");
    return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)
      .filter(({ code }) => [2304, 2552, 2663, 18004].includes(code))]
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, " "));
  };
  const { script, close } = await createOverlayHarness();
  await close();
  assert.deepEqual(unresolvedNames("const f=(a)=>a+MODULE_CONSTANT;f(1);").length, 1, "the check finds a module constant");
  assert.deepEqual(unresolvedNames(script), [], "the page defines every name its embedded functions use");
  const page = ts.createSourceFile("page.js", script, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  // The last statement is one immediately called arrow function; its statements define the embedded functions.
  const definitions = page.statements.at(-1).expression.expression.expression.body.statements;
  const stageSource = await readFile(new URL("../src/stage.ts", import.meta.url), "utf8");
  const embedded = [...stageSource.matchAll(/const (\w+)=\$\{\1\.toString\(\)\};/gu)].map(([, name]) => name);
  assert.equal(embedded.length, stageSource.match(/\.toString\(\)\}/gu).length, "every embedded function is found");
  // Embedded functions that call others: the page defines those under the same name.
  const uses = { overlayPlacement: ["overlaySceneFit"], overlayApplyTopfiVisibility: ["overlayTopfiSource"],
    overlayCreateTopfiFrame: ["overlayTopfiSource"], overlayFlushTopfiConfig: ["overlayTopfiSource"],
    overlayApplyTopfiConfig: ["overlayCreateTopfiFrame", "overlayTopfiSource"] };
  for (const name of embedded) {
    const known = ["__name", ...(uses[name] ?? [])].join();
    const definition = definitions.find((statement) => ts.isVariableStatement(statement)
      && statement.declarationList.declarations[0].name.getText() === name);
    assert.ok(definition, `${name} is embedded`);
    assert.deepEqual(unresolvedNames(`let ${known};${definition.getText()}`), [], `${name} uses only what the page gives it`);
  }
}

// --- Target times ---------------------------------------------------------------------------------------------------
{
  const { clip } = await row("S1", example(), speaks(1_500, 9_500), { transition: 9_500, end: 21_500 });
  // Until the transition the video stands still, muted and hidden; then it plays with sound from its start.
  assert.deepEqual(calls(clip, "autoplay").map((entry) => entry.value), [false], "a late video never starts by itself");
  assert.deepEqual(calls(clip, "muted").map(({ at, value }) => [at, value]), [[0, true], [9_500, false]],
    "a late video is muted until the transition");
  assert.deepEqual(plays(clip), [9_500], "a late video starts once, at the transition");
  assert.equal(calls(clip, "pause")[0].at, 21_500, "a late video plays its full length");
  assert.equal(clip.element.currentTime, 0, "a late video starts at 0");
}
await row("S2", example(), speaks(1_500, 8_500), { transition: 8_500, end: 20_500 });
await row("S3", example(), speaks(1_500, 11_000), { transition: 11_000, end: 23_000 });
await row("S4", example(), speaks(1_500), { transition: 11_500, end: 23_500 });
await row("S5", example(), fails(1_500), { transition: 1_500, end: 13_500 });
await row("S6", example(), {}, { transition: 3_500, end: 15_500 });
await row("S7", example(), speaks(1_500, 9_500), { transition: 11_500, end: 23_500 }, { ready: [] });
const longFixed = () => example({ duration: fixed(50_000) });
await row("S8", longFixed(), speaks(1_500, 9_500), { transition: 9_500, end: 58_000 });
await row("S9", longFixed(), speaks(1_500), { transition: 11_500, end: 58_000 });
const longVoice = (voiceMs) => compose({ voiceMs, layers: [video("clip", 12, late)] });
{
  const { clip } = await row("S10", longVoice(57_500), speaks(0, 57_500), { transition: null, end: 57_500 });
  assert.deepEqual(plays(clip), [], "S10: the video never starts");
}
const allWithVoice = () => compose({ voiceMs: 5_000, layers: [text("title", withVoice), speaking("mouth")] });
await row("S11", allWithVoice(), speaks(0, 5_000), { transition: 5_000, end: 5_000 });
await row("S12", allWithVoice(), speaks(0), { transition: 7_000, end: 7_000 });
await row("S13", allWithVoice(), {}, { transition: 2_000, end: 6_000 });
{
  const { page } = await row("S14", compose({ voiceMs: 5_000, layers: [video("clip", 10, late), text("title", late)] }),
    { ...speaks(0, 5_000), 1_000: ({ video: get }) => { get("clip").set({ error: { code: 4 } }); get("clip").emit("error"); } },
    { transition: 5_000, end: 15_000 }, { ready: [], late: "title" });
  assert.deepEqual(layerLog(page, "title"), [[0, "hidden opacity=1"], [5_000, "visible opacity=1"], [15_000, "gone"]],
    "S14: the text stays to the end");
}
{
  const { page } = await row("S15", compose({ voiceMs: 5_000, layers: [video("clip", 1, { ...late, exit: fade(4_000) })] }),
    speaks(0, 5_000), { transition: 5_000, end: 6_000 });
  assert.deepEqual(layerLog(page, "clip").at(-2), [5_000, "visible opacity=0"], "S15: the exit begins at the transition");
}
const oldPageClip = () => compose({ voiceMs: 5_000, layers: [video("now", 12, { audio: false }), video("clip", 21, late)] });
await row("S16", asOldPage(oldPageClip()), { ...speaks(0, 5_000), 3_000: (page) => {
  page.video("clip").set({ ended: true, currentTime: 3 });
  page.video("clip").element.pause();
  page.video("clip").emit("ended");
} }, { end: 15_000 });
{
  const { clip } = await row("S17", longVoice(57_500), speaks(0, 57_500), { transition: null, end: 57_500 }, { ready: [] });
  assert.deepEqual(plays(clip), [], "S17: the video never starts");
}
await row("S18", longVoice(56_500), speaks(0, 56_500), { transition: 57_000, end: 58_000 }, { ready: [] });
{
  const { clip } = await row("S19", example(), { ...speaks(1_500, 9_500), 12_000: (page) => {
    page.canPlay("clip");
    assert.equal(page.video("clip").element.paused, false, "S19: the video runs as soon as it can");
    assert.equal(page.video("clip").element.currentTime, 0, "S19: it runs from its start");
  } }, { transition: 11_500, end: 23_500 }, { ready: [] });
  assert.deepEqual(plays(clip), [11_500], "S19: play() is called once, at the transition");
}
{
  const { page } = await row("S20", compose({ voiceMs: 500, duration: fixed(1_000),
    layers: [aurora("slow", { exit: fade(5_000) }), text("title", withVoice)] }), {}, { transition: 2_000, end: 7_000 });
  assert.deepEqual(layerLog(page, "slow"), [[0, "visible opacity=1"], [2_000, "visible opacity=0"], [7_000, "gone"]],
    "S20: the exit begins at the transition");
  assert.equal(goneAt(page, "title"), 7_000, "S20: after a failed voice the layer stays to the end");
}
const oldPageSound = () => compose({ soundId: 32, voiceMs: 5_000,
  duration: { mode: "media", min_ms: 4_000, max_ms: 15_000 }, layers: [video("clip", 12, late)] });
await row("S21", asOldPage(oldPageSound()), speaks(4_000), { end: 21_000 });
await row("S22", asOldPage(example()), speaks(1_500), { end: 25_500, reason: "timeout" });
await row("S23", asOldPage(oldPageSound(), { knowsTrim: false }), speaks(4_000), { end: 25_000, reason: "timeout" });
{
  // The entrance would begin at 4.7 s, the voice ends at 4.5 s: such a layer goes without its exit, and the scene does
  // not wait for that exit. The sound of 30 s shows that it ends with the scene.
  const unseen = (type, exitMs) => ({ ...withVoice, exit: fade(exitMs),
    enter: { ...fade(300, 4_700), type, ...(type === "slide" ? { from: "left" } : {}) } });
  const leaving = (...layers) => compose({ voiceMs: 500, soundId: 32, duration: fixed(1_000), layers: [...layers, speaking("mouth")] });
  const heard = speaks(4_000, 4_500);
  for (const type of ["fade", "slide"]) {
    const sent = leaving(aurora("unseen", unseen(type, 5_000)), text("seen", { ...withVoice, exit: fade(800, 200) }));
    assert.equal(sent.scene.after_voice.rest_ms, 5_000, "S24: the plan keeps the longest exit");
    const { page } = await row(`S24 ${type}`, sent, heard, { transition: 4_500, end: 5_500 });
    assert.equal(calls(page.audio(SOUND_URL(32)), "pause")[0].at, 5_500, "S24: the sound ends with the scene");
    assert.deepEqual(layerLog(page, "seen"), [[0, "visible opacity=1"], [4_700, "visible opacity=0"],
      [5_500, "hidden opacity=0"], [5_500, "gone"]], "S24: the shorter exit plays in full");
  }
  const allUnseen = () => leaving(aurora("one", unseen("fade", 5_000)), text("two", unseen("slide", 2_000)));
  await row("S25", allUnseen(), heard, { transition: 4_500, end: 4_500 });
  const longer = allUnseen();
  longer.scene.after_voice.min_visible_ms = 5_100;
  await row("S25 with a minimum length", longer, heard, { transition: 4_500, end: 5_100 });
  await row("S26", leaving(aurora("scaled", unseen("scale", 3_000)), text("seen", { ...withVoice, exit: fade(500) })), heard,
    { transition: 4_500, end: 7_500 });
  await row("S27", leaving(aurora("one", { ...withVoice, exit: fade(3_000) }), text("two", { ...withVoice, exit: fade(500) })),
    heard, { transition: 4_500, end: 7_500 });
  await row("S28", allUnseen(), fails(4_000), { transition: 4_000, end: 9_000 });
  // The voice hangs until 57 s: the exit of 5 s is cut off at the limit of 58 s.
  await row("S29", compose({ voiceMs: 55_000, layers: [text("title", { ...withVoice, exit: fade(5_000) })] }), speaks(0),
    { transition: 57_000, end: 58_000 });
  // Another layer stays: the 2 s after the voice remain.
  await row("S30", compose({ voiceMs: 4_000, duration: fixed(1_000), layers: [aurora("unseen", unseen("fade", 5_000)), text("title")] }),
    speaks(0, 4_000), { transition: 4_000, end: 6_000 });
}

// --- Completion of the voice ----------------------------------------------------------------------------------------
await row("error after the voice was heard", example(), { ...speaks(1_500), ...fails(5_000) }, { transition: 5_000, end: 17_000 });
await row("error before the planned start", example(), fails(700), { transition: 700, end: 12_700 });
{
  // play() of the voice is refused.
  const page = await receive(example());
  page.rejectPlay(VOICE_URL);
  await page.run(20_000);
  assert.equal(shownAt(page, "clip"), 1_500, "a refused play() counts as failed at once");
  assert.deepEqual(dones(page), [{ id: "a", at: 13_500, reason: "ok" }]);
  await page.close();
}
{
  // A browser rejects a pending play() when the voice is stopped: that must not complete the voice a second time.
  const page = await receive(example());
  const clip = page.video("clip");
  const { element } = page.voice();
  const pause = element.pause;
  let reject;
  element.play = () => new Promise((_resolve, refuse) => { reject = refuse; });
  element.pause = () => { pause(); reject?.(new Error("AbortError")); };
  await page.run(26_000);
  assert.equal(shownAt(page, "clip"), 3_500, "a voice that never begins fails 2 s after its planned start");
  assert.deepEqual(plays(clip), [3_500], "the late video starts once");
  assert.deepEqual(dones(page), [{ id: "a", at: 15_500, reason: "ok" }], "the own stop does not count as an error");
  await page.close();
}
{
  // The speaking layer shows only during the voice, also when the voice ends at another time than planned.
  const page = await receive(compose({ voiceMs: 5_000, soundId: 31, layers: [speaking("mouth"), video("clip", 12, late)] }));
  await page.run(25_000, speaks(1_500, 8_000));
  assert.deepEqual(layerLog(page, "mouth"), [[0, "hidden opacity=1"], [1_500, "visible opacity=1"],
    [8_000, "hidden opacity=1"], [20_000, "gone"]]);
  await page.close();
}
{
  // Replay whose speech file is gone: it fails at once, the late layers run for their planned length.
  await row("replay without the speech file", example(), fails(0), { transition: 0, end: 12_000 });
  const { clip } = await row("trimmed replay without the speech file",
    example({ layers: [text("title", withVoice), video("clip", 20, late)] }), fails(0), { transition: 0, end: 6_000 });
  assert.equal(clip.element.currentTime, 2, "the clip starts at the start of its trim");
}

// --- Release of the late layers -------------------------------------------------------------------------------------
{
  // A trimmed video with sound beside a silent one; both wait, both start together, sound follows `layer.audio`.
  const page = await receive(compose({ voiceMs: 5_000, layers: [video("clip", 20, late), video("silent", 1, { ...late, audio: false })] }));
  const clip = page.video("clip");
  const silent = page.video("silent");
  await page.run(4_900, speaks(0));
  for (const [id, controller] of [["clip", clip], ["silent", silent]]) {
    assert.equal(shownAt(page, id), null, `${id} is hidden before the transition`);
    assert.equal(controller.element.muted, true, `${id} is muted before the transition`);
    assert.equal(controller.element.paused, true, `${id} is paused before the transition`);
  }
  assert.equal(clip.element.currentTime, 2, "the clip waits at the start of its trim");
  await page.run(20_000, { 5_000: ({ voice }) => {
    voice().emit("ended");
  }, 5_100: () => {
    assert.equal(clip.element.currentTime, 2, "the clip starts at the start of its trim");
    assert.deepEqual([clip.element.muted, silent.element.muted], [false, true], "sound follows the layer");
    assert.deepEqual([clip.element.paused, silent.element.paused], [false, false], "both videos run");
  } });
  assert.deepEqual([shownAt(page, "clip"), shownAt(page, "silent")], [5_000, 5_000], "late layers start together");
  assert.deepEqual([plays(clip), plays(silent)], [[5_000], [5_000]]);
  assert.deepEqual(dones(page), [{ id: "a", at: 11_000, reason: "ok" }], "the clip plays its full length");
  await page.close();
}
{
  // One of two late videos becomes ready while the stage waits: both start then, before the wait is over.
  const page = await receive(compose({ voiceMs: 5_000, layers: [video("clip", 12, late), video("other", 10, { ...late, audio: false })] }), { ready: ["other"] });
  await page.run(20_000, { ...speaks(0, 5_000), 5_700: ({ canPlay }) => canPlay("clip") });
  assert.deepEqual([shownAt(page, "clip"), shownAt(page, "other")], [5_700, 5_700]);
  assert.deepEqual(dones(page), [{ id: "a", at: 17_700, reason: "ok" }]);
  await page.close();
}
{
  // S18 with timers that fire a little late: the end of the wait counts as the transition, not the call of the timer.
  const page = await receive(compose({ voiceMs: 56_500, layers: [aurora("now"), video("clip", 12, late)] }), { ready: [] });
  await page.run(56_900, speaks(0, 56_500));
  page.runFrame(130);
  await page.run(60_000);
  assert.equal(shownAt(page, "clip"), 57_030, "the video still plays when the timer comes late");
  assert.deepEqual(dones(page), [{ id: "a", at: 58_000, reason: "ok" }]);
  await page.close();
}
{
  // The same for a voice that hangs: 1 s is left at V + 2 s, a late timer must not drop the late layers.
  const page = await receive(compose({ voiceMs: 55_000, layers: [aurora("now"), video("clip", 12, late)] }));
  await page.run(56_900, speaks(0));
  page.runFrame(130);
  await page.run(60_000);
  assert.equal(shownAt(page, "clip"), 57_030, "the late layers still run after a hanging voice");
  assert.deepEqual(dones(page), [{ id: "a", at: 58_000, reason: "ok" }]);
  await page.close();
}

// --- Animations, effects and sound ----------------------------------------------------------------------------------
const phaseLog = async (page, untilMs, events, ids) => {
  const phases = new Map();
  for (let at = page.now(); at < untilMs; at += STEP_MS) {
    await page.run(at, events);
    phases.set(at, Object.fromEntries(ids.map((id) =>
      [id, Number(page.canvas.querySelector(`[data-layer-id="${id}"] [data-fx-sheet]`)?.dataset.fxPhase)])));
  }
  return phases;
};
const phaseOf = (elapsedMs) => Number(((elapsedMs / 7_000) % 1).toFixed(4));
for (const [name, events, exitAt, endAt] of [["S3", speaks(1_500, 11_000), 22_500, 23_000], ["S6", {}, 15_000, 15_500]]) {
  const sent = compose({ soundId: 31, voiceMs: 8_000, layers: [aurora("now", { exit: fade(500) }), video("clip", 12, late)] });
  const page = await receive(sent);
  const phases = await phaseLog(page, endAt, events, ["now"]);
  assert.equal(phases.get(exitAt - 200).now, phaseOf(exitAt - 200), `${name}: the effect runs until the exit`);
  assert.equal(phases.get(exitAt).now, phaseOf(exitAt));
  assert.equal(phases.get(endAt - 100).now, phaseOf(exitAt), `${name}: the effect stands from the start of the exit`);
  await page.run(endAt);
  assert.deepEqual(layerLog(page, "now"), [[0, "visible opacity=1"], [exitAt, "visible opacity=0"], [endAt, "gone"]], name);
  await page.close();
}
{
  // Entrance delay and effect of a late layer count from the transition; an effect that ends with the voice stops there.
  const page = await receive(compose({ voiceMs: 5_000, layers: [aurora("late", { ...late, enter: fade(300, 1_000) }),
    aurora("early", { ...withVoice, exit: fade(400) }), video("clip", 12, late)] }));
  const phases = await phaseLog(page, 12_000, speaks(0, 6_000), ["late", "early"]);
  assert.equal(phases.get(6_900).late, 0, "the effect of a late layer waits for its entrance");
  assert.equal(phases.get(9_000).late, phaseOf(2_000), "and counts from the transition plus the delay");
  assert.equal(phases.get(5_900).early, phaseOf(5_900));
  assert.equal(phases.get(6_300).early, phaseOf(6_000), "the effect of a layer ending with the voice stops there");
  assert.deepEqual(layerLog(page, "late"), [[0, "hidden opacity=1"], [6_000, "visible opacity=0"], [7_000, "visible opacity=1"]]);
  assert.deepEqual(layerLog(page, "early"), [[0, "visible opacity=1"], [6_000, "visible opacity=0"], [6_400, "hidden opacity=0"]]);
  await page.close();
}
for (const [name, enter, exit, expected] of [
  // The entrance would begin at 4.5 s, the voice ends at 4 s: a layer nobody has seen stays hidden, without its exit.
  ["fade in, no exit", fade(300, 4_500), still, [[0, "visible opacity=0"], [4_000, "hidden opacity=0"]]],
  ["fade in, fade out", fade(300, 4_500), fade(500), [[0, "visible opacity=0"], [4_000, "hidden opacity=0"]]],
  ["slide in, fade out", { ...fade(300, 4_500), type: "slide", from: "left" }, fade(500),
    [[0, "visible opacity=1"], [4_000, "hidden opacity=1"]]],
  // Before a scale entrance the layer is on stage at 80 %, so it leaves with its exit.
  ["scale in, fade out", { ...fade(300, 4_500), type: "scale" }, fade(500),
    [[0, "visible opacity=1"], [4_000, "visible opacity=0"], [4_500, "hidden opacity=0"]]],
  // Delay and length stored with "Keine" count for nothing.
  ["stored times without an exit", still, { type: "none", delay_ms: 700, duration_ms: 800 },
    [[0, "visible opacity=1"], [4_000, "hidden opacity=1"]]]
]) {
  const page = await receive(compose({ voiceMs: 4_000,
    layers: [text("title", { ...withVoice, enter, exit }), video("clip", 12, late)] }));
  const title = page.canvas.querySelector('[data-layer-id="title"]');
  await page.run(17_000, speaks(0, 4_000));
  assert.deepEqual(layerLog(page, "title"), [...expected, [16_000, "gone"]], name);
  assert.doesNotMatch(title.style.transition, /300ms/u, `${name}: the entrance never runs`);
  await page.close();
}
{
  // The same where such a layer stays to the end: its stored times do not move the exit of the others.
  const unused = { type: "none", delay_ms: 1_000, duration_ms: 3_000 };
  const page = await receive(compose({ voiceMs: 4_000,
    layers: [text("title", { exit: unused }), video("clip", 12, { ...late, exit: fade(500) })] }));
  await page.run(17_000, speaks(0, 4_000));
  assert.deepEqual(layerLog(page, "clip").slice(-2), [[15_500, "visible opacity=0"], [16_000, "gone"]]);
  await page.close();
  await row("S11 with stored times", compose({ voiceMs: 5_000, layers: [text("title", { ...withVoice, exit: unused })] }),
    speaks(0, 5_000), { transition: 5_000, end: 5_000 });
  await row("S13 with stored times", compose({ voiceMs: 5_000, layers: [text("title", { ...withVoice, exit: unused })] }),
    {}, { transition: 2_000, end: 6_000 });
}
{
  // A video that ends with the voice stops there; after a failed voice it runs to the end of the scene.
  const layers = [video("now", 12, { ...withVoice, audio: false, exit: fade(500) }), video("clip", 10, late)];
  // The first entry of the protocol is the start reserve, which hides the stage.
  const spoken = await receive(compose({ voiceMs: 5_000, layers }));
  const stopped = spoken.video("now");
  await spoken.run(16_000, speaks(0, 5_000));
  assert.equal(calls(stopped, "pause")[0].at, 5_500, "the video stops after its exit");
  assert.deepEqual(layerLog(spoken, "now").slice(1), [[0, "visible opacity=1"], [5_000, "visible opacity=0"],
    [5_500, "hidden opacity=0"], [15_000, "gone"]]);
  await spoken.close();
  const failed = await receive(compose({ voiceMs: 5_000, layers }));
  const kept = failed.video("now");
  await failed.run(16_000, fails(1_000));
  // Length without a voice: 12 s.
  assert.deepEqual(dones(failed), [{ id: "a", at: 12_000, reason: "ok" }]);
  assert.equal(calls(kept, "pause")[0].at, 12_000, "after a failed voice the video runs to the end");
  assert.deepEqual(layerLog(failed, "now").slice(1), [[0, "visible opacity=1"], [11_500, "visible opacity=0"], [12_000, "gone"]],
    "after a failed voice the layer leaves in the common exit window");
  await failed.close();
}
for (const duration of [exact, fixed(10_000)]) {
  // The sound of 30 s runs under the late video and ends with the picture, also when that ends later than planned.
  const sent = compose({ soundId: 32, voiceMs: 5_000, duration, layers: [text("title"), video("clip", 10, late)] });
  const page = await receive(sent);
  const sound = page.audio(SOUND_URL(32));
  await page.run(24_000, speaks(4_000, 10_000));
  assert.equal(sent.scene.visible_ms, 19_000);
  assert.deepEqual(calls(sound, "pause")[0].at, 20_000, "the sound ends with the picture");
  assert.deepEqual(dones(page), [{ id: "a", at: 20_000, reason: "ok" }]);
  await page.close();
}

// --- Start reserve, stop and the next alert --------------------------------------------------------------------------
const reserved = (extra = {}) => compose({ voiceMs: 5_000, layers: [video("now", 1, { audio: false }), video("clip", 12, late)], ...extra });
{
  // The voice fails while the stage still waits for the immediate video: the transition is at 0 of the scene.
  const page = await receive(reserved(), { ready: [] });
  const clip = page.video("clip");
  await page.run(14_000, { ...fails(300), 500: ({ canPlay }) => canPlay("clip"), 700: ({ canPlay }) => canPlay("now") });
  assert.deepEqual(page.sent.filter((packet) => packet.t === "started").map((packet) => packet.at), [700],
    "the start reserve waits for the immediate video only");
  assert.deepEqual(plays(clip), [700], "the late video starts once, with the clock");
  assert.deepEqual(plays(page.voice()), [], "a failed voice is not played");
  assert.deepEqual(dones(page), [{ id: "a", at: 12_700, reason: "ok" }]);
  await page.close();
}
{
  // A late video that is not ready does not hold the start; the used reserve comes out of the 60 s.
  const early = await receive(reserved(), { ready: ["now"] });
  assert.deepEqual(early.sent.filter((packet) => packet.t === "started").map((packet) => packet.at), [0]);
  await early.close();
  const page = await receive(reserved({ duration: fixed(55_000), layers: [video("now", 20, { audio: false }), video("clip", 12, late)] }), { ready: [] });
  await page.run(61_000, speaks(2_000, 7_000));
  assert.equal(shownAt(page, "clip"), 9_000);
  assert.deepEqual(dones(page), [{ id: "a", at: 58_000, reason: "ok" }], "the alert ends 2 s before its deadline");
  await page.close();
}
for (const [phase, stopAt] of [["before the transition", 3_000], ["while waiting for the video", 5_500],
  ["in the start reserve", 1_000]]) {
  for (const next of [false, true]) {
    const inReserve = phase === "in the start reserve";
    const page = await receive(inReserve ? reserved() : compose({ voiceMs: 5_000, layers: [text("title", withVoice), video("clip", 12, late)] }),
      { ready: [] });
    const clip = page.video("clip");
    const voice = page.voice();
    await page.run(stopAt, inReserve ? {} : speaks(0, 5_000));
    const released = [];
    const removeListener = voice.element.removeEventListener.bind(voice.element);
    voice.element.removeEventListener = (type, listener) => { released.push(type); removeListener(type, listener); };
    if (next) page.send(alertOf(example(), "b"));
    else page.send({ t: "stop", id: "a", delivery_id: "a-delivery" });
    // Late reports of the stopped media.
    const heard = plays(voice).length;
    clip.set({ readyState: 4 });
    for (const type of ["canplay", "seeked"]) clip.emit(type);
    for (const type of ["playing", "error", "ended"]) voice.emit(type);
    await page.advanceTo(stopAt);
    const name = `${next ? "next alert" : "stop"} ${phase}`;
    assert.deepEqual(released.sort(), ["ended", "error", "playing"], `${name}: the voice has no listener left`);
    if (!next) {
      assert.equal(page.timers.filter((timer) => !timer.cancelled).length, page.idleTimers, `${name}: no timer is left`);
    }
    await page.run(stopAt + 30_000);
    assert.deepEqual(dones(page).filter(({ id }) => id === "a"), [{ id: "a", at: stopAt, reason: "stopped" }], name);
    assert.equal(dones(page).length, next ? 2 : 1, name);
    assert.deepEqual(plays(clip), [], `${name}: the video never starts`);
    assert.equal(plays(voice).length, heard, `${name}: the voice does not start again`);
    await page.close();
  }
}

process.stdout.write("Overlay order after the voice passed\n");
