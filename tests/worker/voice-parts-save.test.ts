import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../src/index";
import { readElementState } from "../../src/channel/changes/state";
import { addChannel, call, check, documentWith, element, identity, lastSeq, manageChannels, newAlert, remove, send, snapshot, sql,
  testEnv, video, type Channel, type Json } from "./restore-fixtures";

manageChannels();

const AFTER = { announcement: "after", message: "after" };
const STALE = { start: "after_voice", end: "with_voice" };
const STILL = { type: "none", delay_ms: 0, duration_ms: 0 };
const SHAPE = { type: "shape", id: "flaeche", name: "Fläche", shape: "rect", fill: null, border: null, glow: null,
  x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: STILL, exit: STILL, states: ["normal"], end: "with_voice" };
const TEXT = { type: "text", id: "text", name: "Text", text: "{name}", role: "main", font: "Schibsted Grotesk", weight: 500, size_pct: 6,
  color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "top", max_lines: 2, bg: null,
  x: 0, y: 0, w: 50, h: 50, z: 2, opacity: 1, enter: STILL, exit: STILL, states: ["normal"], start: "after_voice" };

/** Video oder Medienliste mit den Ankern `anchors`, dazu zwei unbeteiligte Ebenen mit eigenem Ablauf. */
function doc(media: number | number[], anchors: Json = STALE, order: Json | null = AFTER): Json {
  const base = documentWith(media);
  return { ...base, tts: { ...base.tts, ...(order ? { order } : {}) }, layers: [{ ...base.layers[0], ...anchors }, TEXT, SHAPE] };
}

const stored = async (channel: Channel, name = "Tanz"): Promise<Json> =>
  (await sql(channel, "SELECT * FROM alert WHERE name = ?", name))[0]!;
const storedDoc = async (channel: Channel, name?: string): Promise<Json> =>
  JSON.parse((await stored(channel, name)).doc as string) as Json;
const create = (channel: Channel, value: Json, name = "Tanz"): Promise<Json> =>
  call(channel, "POST", "/alerts", { name, doc: value, expected_revision: 0 });
/** Schreibt den Text an der Prüfung vorbei, als Stand einer anderen Version. */
const overwrite = (channel: Channel, alert: Json, text: string): Promise<Json[]> =>
  sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", text, alert.id as number);

/** Ein gelöschter Alert, dessen letzter Stand genau `text` war. */
async function deleted(channel: Channel, text: string): Promise<{ alert: Json; seq: number }> {
  const alert = await newAlert(channel, "Tanz");
  await overwrite(channel, alert, text);
  return { alert, seq: await remove(channel, "/alerts", alert) };
}

async function restore(channel: Channel, seq: number): Promise<Json> {
  const { plan_id } = await check(channel, [seq]);
  return call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id });
}

const admin = (channel: Channel, path: string, body?: unknown): Promise<Response> =>
  handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}`, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), testEnv);
const exported = async (channel: Channel): Promise<Json> => (await admin(channel, "/export")).json();

/** Export mit einem einzigen Alert „Tanz“, dessen Dokument noch nicht abgeleitet ist. */
async function importFile(channel: Channel, value: Json): Promise<Json> {
  await newAlert(channel, "Tanz");
  const file = await exported(channel);
  (file.alerts as Json[]).find((alert) => alert.name === "Tanz")!.doc = value;
  return file;
}

/** Der jüngste Eintrag gehört zum Stand, der jetzt in der Tabelle steht. */
async function expectRecorded(channel: Channel, action: string): Promise<void> {
  const row = await stored(channel);
  const seq = await lastSeq(channel);
  expect((await sql(channel, "SELECT action FROM change_entry WHERE seq = ?", seq))[0]!.action).toBe(action);
  const [entry] = await sql(channel, "SELECT after_print FROM change_element WHERE seq = ? AND element_key = ?", seq, row.record_id as string);
  const print = await runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    readElementState({ sql: state.storage.sql, readKv: () => null }, "alert", row.record_id as string)!.print);
  expect(entry!.after_print).toBe(print);
}

describe("Anker am Video ableiten", () => {
  it("beim Anlegen, in Antwort, Tabelle und Verlauf", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const answer = await create(channel, doc(clip));
    expect(answer.doc).toEqual(doc(clip, {}));
    expect(await storedDoc(channel)).toEqual(doc(clip, {}));
    await expectRecorded(channel, "create");
  });

  it("beim Ändern, in Antwort, Tabelle und Verlauf", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await newAlert(channel, "Tanz", clip);
    const answer = await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Tanz", doc: doc(clip), ...identity(alert) });
    expect(answer.doc).toEqual(doc(clip, {}));
    expect(await storedDoc(channel)).toEqual(doc(clip, {}));
    await expectRecorded(channel, "update");
  });

  it("beim Import, auch im Verlauf", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const response = await admin(channel, "/import", await importFile(channel, doc(clip)));
    expect(response.status, await response.text()).toBe(200);
    expect(await storedDoc(channel)).toEqual(doc(clip, {}));
    await expectRecorded(channel, "import");
  });

  it("beim Import mit allow_missing=1, wenn das Video fehlt", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const image = await channel.rpc.insertMediaForTest!("image", "bild.png") as number;
    const value = doc([image], STALE);
    value.layers[0].type = "image";
    delete value.layers[0].audio;
    delete value.layers[0].loop;
    value.layers.push({ ...doc(clip).layers[0], id: "zweites" });
    const file = await importFile(channel, value);
    await sql(channel, "DELETE FROM media WHERE id = ?", clip);
    const response = await admin(channel, "/import?allow_missing=1", file);
    expect(response.status, await response.text()).toBe(200);
    const { start, end, ...listed } = value.layers[0] as Json;
    expect([start, end]).toEqual(["after_voice", "with_voice"]);
    expect(await storedDoc(channel)).toEqual({ ...value, layers: [listed, TEXT, SHAPE] });
  });

  it("beim Zurückholen, auch im Verlauf", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const { alert, seq } = await deleted(channel, JSON.stringify(doc(clip)));
    expect(element(await check(channel, [seq]), alert.record_id as string)).toMatchObject({ status: "full", issues: [] });
    expect(await restore(channel, seq)).toMatchObject({ restored: 1 });
    expect(await storedDoc(channel)).toEqual(doc(clip, {}));
    await expectRecorded(channel, "restore");
  });

  it("beim Zurückholen, wenn die Medienliste ganz entfällt", async () => {
    const channel = await addChannel();
    const clips = [await video(channel, "a.mp4"), await video(channel, "b.mp4")];
    const { seq } = await deleted(channel, JSON.stringify(doc(clips)));
    await sql(channel, "DELETE FROM media");
    await restore(channel, seq);
    expect(await storedDoc(channel)).toEqual({ ...doc(clips), layers: [TEXT, SHAPE] });
  });

  it("beim Zurückholen, wenn aus dem Video ein Bild wird", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const image = await channel.rpc.insertMediaForTest!("image", "bild.png") as number;
    const { seq } = await deleted(channel, JSON.stringify(doc([clip, image])));
    await sql(channel, "DELETE FROM media WHERE id = ?", clip);
    await restore(channel, seq);
    const [layer, ...others] = (await storedDoc(channel)).layers as Json[];
    expect(layer).toMatchObject({ type: "image", media_id: image, media_list: { ids: [image] } });
    expect(layer).not.toHaveProperty("start");
    expect(layer).not.toHaveProperty("end");
    expect(others).toEqual([TEXT, SHAPE]);
  });
});

describe("Bestand", () => {
  /** Andere Reihenfolge der Schlüssel und Leerzeichen, wie sie kein Speichern hier erzeugt. */
  const unusual = (value: Json): string => JSON.stringify(Object.fromEntries(Object.entries(value).reverse()), null, 3);

  it.each([["ohne tts.order", null, { start: "after_voice" }], ["mit passendem Anker", AFTER, {}]])(
    "%s kommt zeichengleich zurück", async (_name, order, anchors) => {
      const channel = await addChannel();
      const text = unusual(doc(await video(channel, "clip.mp4"), anchors, order));
      const { seq } = await deleted(channel, text);
      await restore(channel, seq);
      expect((await stored(channel)).doc).toBe(text);
    });

  it("ist der Stand schon da, wird trotz abweichendem Anker nichts geschrieben", async () => {
    const channel = await addChannel();
    const text = unusual(doc(await video(channel, "clip.mp4")));
    const alert = await newAlert(channel, "Tanz");
    await overwrite(channel, alert, text);
    const changed = await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Neu", doc: documentWith(null), ...identity(alert) });
    const seq = await lastSeq(channel);
    await sql(channel, "UPDATE alert SET name = 'Tanz' WHERE id = ?", changed.id as number);
    await overwrite(channel, alert, text);
    const before = await snapshot(channel);
    expect((await check(channel, [seq])).applicable).toBe(false);
    expect(await snapshot(channel)).toEqual(before);
  });
});

describe("Jede Kombination mit zwei Audios", () => {
  /** Mit dem jeweils falschen Anker am Video und dem Anker, der daraus werden muss. */
  const cases = [
    ["before", "with", true], ["before", "after", true], ["with", "before", true], ["after", "before", true],
    ["with", "after", false], ["after", "with", false]
  ].map(([announcement, message, early]) => ({ order: { announcement, message },
    stale: early ? { end: "with_voice" } : STALE, derived: early ? { start: "after_voice" } : {} }));

  it.each(cases)("wird beim Anlegen und Ändern angenommen: $order.announcement, $order.message", async ({ order, stale, derived }) => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const expected = doc(clip, derived, order);
    expect((await create(channel, doc(clip, stale, order))).doc).toEqual(expected);
    expect(await storedDoc(channel)).toEqual(expected);
    await expectRecorded(channel, "create");
    const other = await newAlert(channel, "Anderer", clip);
    expect((await call(channel, "PUT", `/alerts/${String(other.id)}`,
      { name: "Anderer", doc: doc(clip, stale, order), ...identity(other) })).doc).toEqual(expected);
    expect(await storedDoc(channel, "Anderer")).toEqual(expected);
  });

  it.each(cases)("wird beim Import angenommen: $order.announcement, $order.message", async ({ order, stale, derived }) => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const response = await admin(channel, "/import", await importFile(channel, doc(clip, stale, order)));
    expect(response.status, await response.text()).toBe(200);
    expect(await storedDoc(channel)).toEqual(doc(clip, derived, order));
    await expectRecorded(channel, "import");
  });

  it.each(cases)("lässt sich zurückholen: $order.announcement, $order.message", async ({ order, stale, derived }) => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const { alert, seq } = await deleted(channel, JSON.stringify(doc(clip, stale, order)));
    expect(element(await check(channel, [seq]), alert.record_id as string)).toMatchObject({ status: "full", issues: [] });
    expect(await restore(channel, seq)).toMatchObject({ restored: 1 });
    expect(await storedDoc(channel)).toEqual(doc(clip, derived, order));
    await expectRecorded(channel, "restore");
  });
});

describe.each([
  ["vor, vor", { announcement: "before", message: "before" }, "voice_order_default"],
  ["zum, zum", { announcement: "with", message: "with" }, "voice_order_default"],
  ["eine unbekannte Stelle", { announcement: "before", message: "later" }, "voice_order"],
  ["eine fehlende Angabe", { announcement: "before" }, "voice_order"]
] as const)("Ungültig: %s", (_name, order, code) => {
  const issue = (field: string): Json => ({ error: "validation_failed", fields: [{ field, code }] });

  it("Speichern lehnt es ab, der Kanal bleibt unverändert", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await newAlert(channel, "Tanz", clip);
    const before = await snapshot(channel);
    const value = doc(clip, {}, order);
    for (const response of [await send(channel, "POST", "/alerts", { name: "Neu", doc: value, expected_revision: 0 }),
      await send(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Tanz", doc: value, ...identity(alert) })]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject(issue("tts.order"));
    }
    expect(await snapshot(channel)).toEqual(before);
  });

  it("Import lehnt es ab, der Kanal bleibt unverändert", async () => {
    const channel = await addChannel();
    const file = await importFile(channel, doc(await video(channel, "clip.mp4"), {}, order));
    const index = (file.alerts as Json[]).findIndex((alert) => alert.name === "Tanz");
    const before = await snapshot(channel);
    const response = await admin(channel, "/import", file);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject(issue(`alerts[${String(index)}].doc.tts.order`));
    expect(await snapshot(channel)).toEqual(before);
  });

  it("Zurückholen ist nicht möglich, der Kanal bleibt unverändert", async () => {
    const channel = await addChannel();
    const { alert, seq } = await deleted(channel, JSON.stringify(doc(await video(channel, "clip.mp4"), {}, order)));
    const before = await snapshot(channel);
    const plan = await check(channel, [seq]);
    expect(plan.applicable).toBe(false);
    expect(element(plan, alert.record_id as string)).toMatchObject({ status: "impossible", issues: [{ code: "old_format" }] });
    const response = await send(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
    expect(response.ok).toBe(false);
    await response.arrayBuffer();
    expect(await snapshot(channel)).toEqual(before);
  });
});
