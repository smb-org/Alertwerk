import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { readElementState, statePrint } from "../../src/channel/changes/state";
import { storedPrint, upgradeState } from "../../src/channel/changes/upgrade";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { topfiScenePlacement } from "../../src/stage";
import type { ChangeElementKind } from "../../src/shared/changes";
import { addOverlay, placeAlert, removeOverlay, type TestOverlay } from "./overlays-fixtures";
import {
  addChannel, call, check, codes, element, identity, insertElement, insertEntry, lastSeq, manageChannels, newAlert, planned,
  remove, sql, step, type Channel, type Json
} from "./restore-fixtures";
import { addPlace, changeWidget, exportOf, importInto, newWidget, withoutReconciliation } from "./widget-fixtures";

// What the history keeps of the scenes: `places` of an alert and `overlay` of the settings of Topfi.

interface Fixture { version: number; states: Array<{ kind: ChangeElementKind; key: string; before: Json }> }
const fixtures = import.meta.glob<Fixture>("../fixtures/changes/schema-*.json", { eager: true, import: "default" });

manageChannels();
withoutReconciliation();

const TOPFI = { overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example", api_key: "api-secret" };
const EMBED = { x: 100, foot: 700, size: 300, subtitles: true };
const MAIN_SIZE = { w: 1920, h: 1080 };

const restore = async (channel: Channel, seqs: number[], more: Json = {}): Promise<Json> => {
  const { plan_id } = await check(channel, seqs, more);
  return call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id });
};
/** All rows of an alert, or of all. */
const rows = (channel: Channel, alert?: Json): Promise<Json[]> => sql(channel, `SELECT * FROM overlay_alert
  WHERE alert_record_id = COALESCE(?, alert_record_id) ORDER BY alert_record_id, overlay`, (alert?.record_id ?? null) as string | null);
const alertRow = async (channel: Channel, alert: Json): Promise<Json> =>
  (await sql(channel, "SELECT * FROM alert WHERE record_id = ?", alert.record_id as string))[0]!;
const rename = async (channel: Channel, alert: Json, name: string): Promise<number> => {
  await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name, doc: alert.doc, ...identity(await alertRow(channel, alert)) });
  return lastSeq(channel);
};
const removeAlert = async (channel: Channel, alert: Json): Promise<number> =>
  remove(channel, "/alerts", await alertRow(channel, alert));
const storedBefore = async (channel: Channel, seq: number): Promise<Json> =>
  JSON.parse((await sql(channel, "SELECT before FROM change_element WHERE seq = ?", seq))[0]!.before as string) as Json;
const kv = async (channel: Channel, key: string): Promise<string | null> =>
  ((await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value ?? null) as string | null;
const topfi = async (channel: Channel): Promise<Json | null> => JSON.parse((await kv(channel, "topfi")) ?? "null") as Json | null;
/** Puts Topfi into a scene without anything else that belongs to a move. */
const putTopfi = (channel: Channel, overlay: string): Promise<Json[]> =>
  sql(channel, "UPDATE kv SET value = json_set(value, '$.overlay', ?) WHERE key = 'topfi'", overlay);
const stateOf = (channel: Channel, kind: ChangeElementKind, key: string): Promise<{ row: Json; print: string }> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, { storage }: DurableObjectState) => {
    const readKv = (name: string): string | null =>
      storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", name).toArray()[0]?.value ?? null;
    const { row, print } = readElementState({ sql: storage.sql, readKv }, kind, key)!;
    return { row, print };
  });
const printOf = async (channel: Channel, alert: Json): Promise<string> =>
  (await stateOf(channel, "alert", alert.record_id as string)).print;
/** Makes the state of an entry one from before the scenes. */
const forget = (channel: Channel, seq: number, name: "places" | "overlay"): Promise<Json[]> =>
  sql(channel, "UPDATE change_element SET before = json_remove(before, '$.' || ?) WHERE seq = ?", name, seq);

interface Scenes { channel: Channel; irl: TestOverlay; gaming: TestOverlay; alert: Json }

/** An alert that is off in the first scene, on in „IRL“ at its own place, and off in „Gaming“, where it keeps one. */
async function setup(): Promise<Scenes> {
  const channel = await addChannel();
  const irl = await addOverlay(channel.id, { name: "IRL", w: 1080, h: 1920 });
  const gaming = await addOverlay(channel.id, { name: "Gaming" });
  const alert = await newAlert(channel, "Tanz");
  await placeAlert(channel.id, "main", alert.id as number, { on: false });
  await placeAlert(channel.id, irl.key, alert.id as number, { x: 5, y: 60.5, sw: 30 });
  await placeAlert(channel.id, gaming.key, alert.id as number, { on: false, x: 1, y: 2, sw: 3 });
  return { channel, irl, gaming, alert };
}

const placesIn = ({ irl, gaming }: Scenes): unknown[] =>
  [["main", null, null, null, 0], [irl.key, 5, 60.5, 30, 1], [gaming.key, 1, 2, 3, 0]].sort(([a], [b]) => a! < b! ? -1 : 1);

describe("Szenenangaben im Verlauf", () => {
  it("überstehen Bearbeiten, Löschen und Zurückholen als ein Ablauf", async () => {
    const scenes = await setup();
    const { channel, irl, alert } = scenes;
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true, embed: EMBED });
    await putTopfi(channel, irl.key);
    const before = await rows(channel, alert);
    expect(before).toHaveLength(3);

    const edited = await rename(channel, alert, "Tanz 2");
    expect((await storedBefore(channel, edited)).places).toEqual(placesIn(scenes));
    expect(await rows(channel, alert)).toEqual(before);
    const deleted = await removeAlert(channel, alert);
    expect((await storedBefore(channel, deleted)).places).toEqual(placesIn(scenes));
    expect(await rows(channel, alert)).toEqual(before);

    // Whatever happens to the rows of a missing alert, its state has them all.
    await sql(channel, `UPDATE overlay_alert SET "on" = 1 - "on", x = 50, y = 50, sw = 50`);
    expect(await restore(channel, [edited, deleted])).toMatchObject({ restored: 1 });
    expect(await rows(channel, alert)).toEqual(before);
    expect(await alertRow(channel, alert)).toMatchObject({ name: "Tanz" });

    await call(channel, "PUT", "/topfi", { embed: { x: 900 } });
    const moved = await lastSeq(channel);
    expect(await storedBefore(channel, moved)).toMatchObject({ overlay: irl.key, embed: { x: 100 } });
    const version = Number(await kv(channel, "topfi_overlay_config_version"));
    expect(await restore(channel, [moved])).toMatchObject({ restored: 1 });
    expect(await topfi(channel)).toEqual({ enabled: true, embed: EMBED, preview_media_id: null, overlay: irl.key,
      scene_place: topfiScenePlacement(EMBED, { w: irl.w, h: irl.h }) });
    expect(Number(await kv(channel, "topfi_overlay_config_version"))).toBe(version + 1);
  });

  it("kommen auch zurück, wenn nur sie sich geändert haben, und stehen dann am Eintrag", async () => {
    const { channel, irl, alert } = await setup();
    const before = await rows(channel, alert);
    const edited = await rename(channel, alert, "Tanz 2");
    await rename(channel, alert, "Tanz");
    await placeAlert(channel.id, irl.key, alert.id as number, { on: false });
    await placeAlert(channel.id, "main", alert.id as number);
    const plan = await check(channel, [edited]);
    expect(plan).toMatchObject({ applicable: true, counts: { full: 1 } });
    const { seq } = await restore(channel, [edited]);
    expect(await rows(channel, alert)).toEqual(before);
    expect(await sql(channel, "SELECT summary FROM change_element WHERE seq = ?", seq as number))
      .toEqual([{ summary: JSON.stringify({ fields: ["places"] }) }]);
    // The restore itself can be taken back.
    await restore(channel, [seq as number]);
    expect((await rows(channel, alert)).map((row) => row.on)).toEqual([0, 0, 1]);
  });

  it("ein Stand ohne diese Angabe lässt die Zeilen stehen", async () => {
    const { channel, alert } = await setup();
    const before = await rows(channel, alert);
    const edited = await rename(channel, alert, "Tanz 2");
    await forget(channel, edited, "places");
    await restore(channel, [edited]);
    expect(await alertRow(channel, alert)).toMatchObject({ name: "Tanz" });
    expect(await rows(channel, alert)).toEqual(before);
    // Nothing is left to do, although the state does not know the places.
    expect(await check(channel, [edited])).toMatchObject({ applicable: false, counts: { full: 1 } });

    const deleted = await removeAlert(channel, alert);
    await forget(channel, deleted, "places");
    expect(step(await planned(channel, { seqs: [deleted] }), alert.record_id as string)).toMatchObject({ op: "insert", places: null });
    await restore(channel, [deleted]);
    expect(await rows(channel, alert)).toEqual(before);
  });

  it("das Löschen einer Szene ändert keinen Alert, und ihre Plätze bleiben im Stand", async () => {
    const scenes = await setup();
    const { channel, irl, alert } = scenes;
    const edited = await rename(channel, alert, "Tanz 2");
    const [before, print] = [await rows(channel, alert), await printOf(channel, alert)];
    await removeOverlay(channel.id, irl.key);
    expect(await printOf(channel, alert)).toBe(print);
    expect((await check(channel, [edited])).elements[0]).not.toHaveProperty("overwrites");
    const { elements } = await call(channel, "GET", `/changes/${String(edited)}`);
    expect(elements[0]).toMatchObject({ available: true, after: { name: "Tanz 2", places: placesIn(scenes) } });
    const deleted = await removeAlert(channel, alert);
    await sql(channel, "DELETE FROM overlay_alert");
    await restore(channel, [deleted]);
    expect(await rows(channel, alert)).toEqual(before);
  });

  it("ein zurückgenommener Import bringt die Alerts mit ihren Plätzen zurück", async () => {
    const { channel, alert } = await setup();
    const [before, everything] = [await rows(channel, alert), await rows(channel)];
    expect((await importInto(channel, await exportOf(channel))).status).toBe(200);
    const seq = await lastSeq(channel);
    // The rows of the old alert stay, and the new one has the same of its own.
    const all = await rows(channel);
    expect(all).toHaveLength(2 * everything.length);
    expect(all).toEqual(expect.arrayContaining(everything));
    await restore(channel, [seq], { remove_imported: [{ seq }] });
    expect(await rows(channel, alert)).toEqual(before);
    expect(await alertRow(channel, alert)).toMatchObject({ name: "Tanz" });
  });

  it("lehnt beschädigte Plätze ab, statt beim Schreiben zu scheitern", async () => {
    const { channel, alert } = await setup();
    const { row } = await stateOf(channel, "alert", alert.record_id as string);
    const good = ["irl", 1, 2, 3, 1];
    for (const places of [null, "main", ["main"], [["irl", 1, 2, 3]], [["", 1, 2, 3, 1]], [["irl", "1", 2, 3, 1]], [["irl", 1, 2, 3, 2]],
      [good, good]]) {
      expect(upgradeState("alert", JSON.stringify({ ...row, places }), SCHEMA_VERSION), JSON.stringify(places))
        .toEqual({ ok: false, reason: "corrupt" });
    }
    expect(upgradeState("alert", JSON.stringify({ ...row, places: [good, ["main", null, null, null, 0]] }), SCHEMA_VERSION).ok).toBe(true);
    expect(upgradeState("settings", JSON.stringify({ embed: EMBED, overlay: 5 }), SCHEMA_VERSION)).toEqual({ ok: false, reason: "corrupt" });
  });
});

describe("Topfi beim Zurückholen", () => {
  const withTopfi = async (): Promise<{ channel: Channel; irl: TestOverlay; gaming: TestOverlay; seq: number }> => {
    const { channel, irl, gaming } = await setup();
    await call(channel, "PUT", "/topfi", { embed: EMBED });
    await call(channel, "PUT", "/topfi", { embed: { x: 900 } });
    return { channel, irl, gaming, seq: await lastSeq(channel) };
  };

  it("bleibt ohne weitere Szene, wie es war, und der Stand nennt die erste", async () => {
    const { channel, seq } = await withTopfi();
    expect((await storedBefore(channel, seq)).overlay).toBe("main");
    await restore(channel, [seq]);
    expect(await topfi(channel)).toEqual({ enabled: false, embed: EMBED, preview_media_id: null,
      scene_place: topfiScenePlacement(EMBED, MAIN_SIZE) });
  });

  it.each(["eine unbekannte Szene", "keine Szene"])("bleibt in seiner Szene, wenn der Stand %s nennt", async (named) => {
    const { channel, irl, seq } = await withTopfi();
    if (named === "keine Szene") await forget(channel, seq, "overlay");
    else await sql(channel, "UPDATE change_element SET before = json_set(before, '$.overlay', 'weg') WHERE seq = ?", seq);
    await putTopfi(channel, irl.key);
    await restore(channel, [seq]);
    expect(await topfi(channel)).toMatchObject({ embed: EMBED, overlay: irl.key,
      scene_place: topfiScenePlacement(EMBED, { w: irl.w, h: irl.h }) });
    // At most the scene is different now, and that cannot be brought back.
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: false });
    expect(plan.elements[0]).not.toHaveProperty("overwrites");
    expect(codes(plan.elements[0] as Json)).toEqual(named === "keine Szene" ? [] : ["overlay_missing"]);
  });

  it("bleibt in seiner Szene, auch wenn seine Einstellungen nie gespeichert waren", async () => {
    const { channel, irl, seq } = await withTopfi();
    await sql(channel, "UPDATE change_element SET before = '{}' WHERE seq = ?", seq);
    await putTopfi(channel, irl.key);
    await restore(channel, [seq]);
    expect(await topfi(channel)).toEqual({ overlay: irl.key });
    expect((await call(channel, "GET", "/topfi")).embed).toBeDefined();
    await sql(channel, "UPDATE kv SET value = json_remove(value, '$.overlay') WHERE key = 'topfi'");
    await call(channel, "PUT", "/topfi", { embed: EMBED });
    await sql(channel, "UPDATE change_element SET before = '{}' WHERE seq = ?", await lastSeq(channel));
    await restore(channel, [await lastSeq(channel)]);
    expect(await kv(channel, "topfi")).toBe("null");
  });
});

describe("Fingerabdrücke", () => {
  /** The first ten digits of what was computed before states told anything about scenes. */
  const known: Record<string, string> = {
    "alert alert-tanz": "2f6a4-411cc", "alert alert-jubel": "4dbe1-bb4a5", "rule regel-bits": "1661e-908e0",
    "rule regel-sonst": "af20d-a8027", "rule_order channel.cheer": "378e4-d43f5", "list liste-gaeste": "f6f45-3ad2b",
    "list_members liste-gaeste": "af311-941f7", "counter jubel": "6c107-bac6f", "widget widget-woerter": "05526-e2a8d",
    "media 3": "bb9f0-a7f91", "settings scene": "2914b-0762a", "settings background": "94f77-e6ea1",
    "settings timezone": "67f61-e5a31", "settings follow_wave": "5f8ce-8e208", "settings gift_filter": "09f9b-dc6a9",
    "settings limits": "1e6b4-ab791", "settings block_terms": "4340c-c8512", "settings voice": "a9dbf-1028e",
    "settings topfi": "c38ba-3e4da",
    // Scenes themselves, since they are in the history.
    "overlay szene-hochkant": "fd6e4-b30bc", "overlay main": "a5361-9ea15"
  };

  /** The states that name other places than the first scene alone. */
  const placed: Record<string, Record<string, string>> = { "22": { "alert alert-jubel": "7c8dc-47a40" } };

  it("aller Beispielstände sind die von vor den Szenen", () => {
    for (const { version, states } of Object.values(fixtures)) {
      const expected = { ...known, ...placed[String(version)] };
      expect(Object.fromEntries(states.map(({ kind, key, before }) =>
        [`${kind} ${key}`, storedPrint(kind, before, version).slice(0, 10).replace(/^.{5}/u, "$&-")])), String(version))
        .toEqual(Object.fromEntries(states.map(({ kind, key }) => [`${kind} ${key}`, expected[`${kind} ${key}`]])));
    }
  });

  it("ändern sich nur, wenn der Alert woanders oder an einem anderen Platz läuft", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await newAlert(channel, "Tanz");
    const id = alert.id as number;
    const { row, print } = await stateOf(channel, "alert", alert.record_id as string);
    expect(row.places).toEqual([["main", null, null, null, 1]]);
    const older = { ...row };
    delete older.places;
    expect(statePrint("alert", older)).toBe(print);

    // On in the first scene, off without a place in another one: the same as in a state that names no places.
    await placeAlert(channel.id, irl.key, id, { on: false });
    expect(await printOf(channel, alert)).toBe(print);

    const seen = new Set([print]);
    for (const [overlay, place] of [["main", { on: false }], [irl.key, {}], [irl.key, { x: 1, y: 2, sw: 3 }],
      [irl.key, { x: 1, y: 2, sw: 4 }], [irl.key, { on: false, x: 1, y: 2, sw: 4 }]] as const) {
      await placeAlert(channel.id, overlay, id, place);
      seen.add(await printOf(channel, alert));
    }
    expect(seen.size).toBe(6);
  });

  it("der von Topfi ändert sich nur mit einer weiteren Szene", async () => {
    const channel = await addChannel();
    const { row, print } = await stateOf(channel, "settings", "topfi");
    expect(row.overlay).toBe("main");
    const older = { ...row };
    delete older.overlay;
    expect(statePrint("settings", older)).toBe(print);
    await putTopfi(channel, "main");
    expect((await stateOf(channel, "settings", "topfi")).print).toBe(print);
    await putTopfi(channel, "irl");
    expect((await stateOf(channel, "settings", "topfi")).print).not.toBe(print);
  });
});

describe("Weitere Szenen", () => {
  it("ein Widget kommt mit bis zu 20 Plätzen in Szenen zurück, die es gibt", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    for (let index = 1; index < 20; index += 1) {
      await addPlace(channel, widget, (await addOverlay(channel.id, { name: `Szene ${String(index)}` })).key);
    }
    const last = await addOverlay(channel.id, { name: "Eine zu viel" });
    await changeWidget(channel, widget, { name: "Neu" });
    const seq = await lastSeq(channel);
    expect(await check(channel, [seq])).toMatchObject({ applicable: true, counts: { full: 1 } });
    await sql(channel, "UPDATE change_element SET before = json_insert(before, '$.places[#]', json_array(?, 1, 2, 3)) WHERE seq = ?", last.key, seq);
    expect(codes(element(await check(channel, [seq]), widget.record_id as string))).toEqual(["old_format"]);
    await removeOverlay(channel.id, last.key);
    expect(await check(channel, [seq])).toMatchObject({ applicable: true, counts: { full: 1 } });
    // Nobody ever had that many.
    const places = JSON.stringify(Array.from({ length: 1_001 }, (_, index) => [`weg-${String(index)}`, 1, 2, 3]));
    await sql(channel, "UPDATE change_element SET before = json_set(before, '$.places', json(?)) WHERE seq = ?", places, seq);
    expect(codes(element(await check(channel, [seq]), widget.record_id as string))).toEqual(["old_format"]);
  });

  it("ein Eintrag zu einer Szene lässt sich filtern und lesen, ein unvollständiger Stand aber nicht zurückholen", async () => {
    const channel = await addChannel();
    await newAlert(channel, "Tanz");
    const seqs: number[] = [];
    for (const [action, name, after] of [["update", "Hoch", "anders"], ["delete", "Quer", undefined]] as const) {
      const seq = await insertEntry(channel, { action });
      await insertElement(channel, seq, { kind: "overlay", key: "szene", name, state_version: SCHEMA_VERSION,
        before: { name, w: 1_080, h: 1_920 }, after_print: after });
      seqs.push(seq);
    }
    const { entries } = await call(channel, "GET", "/changes?kind=overlay");
    expect((entries as Json[]).map((entry) => [entry.seq, entry.elements[0].kind, entry.restorable]))
      .toEqual([[seqs[1], "overlay", true], [seqs[0], "overlay", true]]);
    const { elements } = await call(channel, "GET", `/changes/${String(seqs[1])}`);
    expect(elements).toMatchObject([{ kind: "overlay", before: { name: "Quer", w: 1_080, h: 1_920 }, after: null }]);
    const plan = await check(channel, seqs);
    expect(plan).toMatchObject({ applicable: false, counts: { impossible: 1 } });
    expect(codes(element(plan, "szene"))).toEqual(["corrupt"]);
  });
});
