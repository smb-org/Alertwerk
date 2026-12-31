import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { readElementState } from "../../src/channel/changes/state";
import { fixtureFor } from "../../src/fixtures";
import type { AlertPlaceInfo } from "../../src/shared/overlays";
import { addOverlay, placeAlert, putAlertsInScene } from "./overlays-fixtures";
import { addChannel, call, check, element, identity, lastSeq, manageChannels, newAlert, newRule, openOverlay, planned, play, remove,
  sql, step, type Channel, type Json } from "./restore-fixtures";
import { channelOnSchema21, restart } from "./schema-21";
import { exportOf, importInto, withoutReconciliation } from "./widget-fixtures";

// An alert is in the first scene only with a row, like in any other one: migration 22, the states from before it, and every
// way that imports, copies or brings back an alert.

manageChannels();
withoutReconciliation();

const ROWS = "SELECT overlay, alert_record_id, x, y, sw, \"on\" FROM overlay_alert ORDER BY alert_record_id, overlay";
const rows = (channel: Channel): Promise<Json[]> => sql(channel, ROWS);
/** The rows of one alert, short: scene, x, y, sw, on. */
const rowsOf = async (channel: Channel, recordId: string): Promise<unknown[][]> =>
  (await rows(channel)).filter((row) => row.alert_record_id === recordId).map(({ overlay, x, y, sw, on }) => [overlay, x, y, sw, on]);
const IN_MAIN = ["main", null, null, null, 1];
const OFF_IN_MAIN = ["main", null, null, null, 0];
const sorted = (...list: unknown[][]): unknown[][] => list.sort(([a], [b]) => String(a) < String(b) ? -1 : 1);

const versionOf = async (channel: Channel): Promise<unknown> =>
  (await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'"))[0]!.value;
const history = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM change_element ORDER BY id");
const alerts = async (channel: Channel): Promise<Json[]> => (await call(channel, "GET", "/alerts")).alerts as Json[];
const placesOf = async (channel: Channel, id: unknown): Promise<AlertPlaceInfo[]> =>
  (await call(channel, "GET", `/alerts/${String(id)}`)).places as AlertPlaceInfo[];
const without = (seq: number): Json => ({ remove_imported: [{ seq }] });
const restore = async (channel: Channel, seqs: number[], more: Json = {}): Promise<Json> => {
  const { plan_id } = await check(channel, seqs, more);
  return call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id });
};
const rename = async (channel: Channel, { id }: Json, name: string): Promise<number> => {
  const now = await call(channel, "GET", `/alerts/${String(id)}`);
  await call(channel, "PUT", `/alerts/${String(id)}`, { name, doc: now.doc, ...identity(now) });
  return lastSeq(channel);
};
const printOf = (channel: Channel, recordId: string): Promise<string> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, { storage }: DurableObjectState) =>
    readElementState({ sql: storage.sql, readKv: () => null }, "alert", recordId)!.print);
const targetsOf = (channel: Channel, recordId: string): Promise<Array<[string, unknown]>> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, { storage }: DurableObjectState) => {
    const { doc } = storage.sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE record_id = ?", recordId).one();
    return (instance as { deliveryOverlays(plan: unknown, alert: unknown): Array<{ key: string; view: { place?: unknown } | null }> })
      .deliveryOverlays(null, { recordId, frame: (JSON.parse(doc) as Json).frame ?? null }).map(({ key, view }) => [key, view?.place ?? null]);
  });
/** Plays an event of a rule and returns how it ended; `ok` once a page has it. */
async function trigger(channel: Channel, messageId: string): Promise<Json> {
  const event = fixtureFor("channel.cheer", { broadcasterId: channel.id, actorId: "viewer-main" });
  expect(await channel.rpc.ingest!("channel.cheer", "1", messageId, Date.now(), event, { isTest: true })).toBe("accepted");
  await channel.rpc.processQueuedAlertForTest!();
  return (await sql(channel, "SELECT status, render ->> '$.reason' AS reason FROM event WHERE message_id = ?", messageId))[0]!;
}

describe("Migration 22", () => {
  it.each(["places", "import", "import-edited"] as const)(
    "gibt jedem Alert ohne Zeile eine in main und fasst sonst nichts an: %s", async (name) => {
      const { channel, tables } = await channelOnSchema21(name);
      const [before, prints] = [await rows(channel), await history(channel)];
      expect(await versionOf(channel)).toBe("21");
      const known = new Set(before.filter((row) => row.overlay === "main").map((row) => row.alert_record_id));
      const missing = (await sql(channel, "SELECT record_id FROM alert")).map((row) => row.record_id as string).filter((key) => !known.has(key));
      expect(missing.length).toBeGreaterThan(0);

      await restart(channel);
      expect(await versionOf(channel)).toBe("22");
      const after = await rows(channel);
      expect(after).toHaveLength(before.length + missing.length);
      expect(after).toEqual(expect.arrayContaining(before));
      for (const key of missing) {
        expect(after.filter((row) => row.alert_record_id === key && row.overlay === "main"))
          .toEqual([{ overlay: "main", alert_record_id: key, x: null, y: null, sw: null, on: 1 }]);
      }
      expect(await history(channel)).toEqual(prints);
      expect(tables.change_element!.rows).toHaveLength(prints.length);

      await restart(channel);
      expect(await rows(channel)).toEqual(after);
      expect(await history(channel)).toEqual(prints);
    });

  it.each(["places", "import", "import-edited"] as const)(
    "ändert nach außen nichts: Plätze, Zählung, Ziele, Fingerabdrücke, Verlauf, Zurückholen: %s", async (name) => {
      const { channel, seqs, expected } = await channelOnSchema21(name);
      await restart(channel);
      const stored = await alerts(channel);
      expect(Object.fromEntries(stored.map((alert) => [alert.record_id, alert.places]))).toEqual(expected.places);
      const { overlays } = await call(channel, "GET", "/overlays");
      expect(Object.fromEntries((overlays as Json[]).map(({ key, alerts: count }) => [key, count]))).toEqual(expected.counts);
      expect(stored).toHaveLength(Object.keys(expected.prints).length);
      for (const { record_id: key, name: alert } of stored) {
        expect(await printOf(channel, key), alert).toBe(expected.prints[key]);
        expect(await targetsOf(channel, key), alert).toEqual(expected.targets[key]);
      }
      for (const [change, seq] of Object.entries(seqs)) {
        const { elements } = await call(channel, "GET", `/changes/${String(seq)}`);
        expect((elements as Json[]).map((item) => [item.kind, item.key, item.available, item.after === null]), change)
          .toEqual(expected.available[change]);
      }
      for (const { seqs: chosen, remove: imported, plan } of expected.plans) {
        const now = await check(channel, chosen.map((change) => seqs[change]!), imported ? without(seqs[imported]!) : {});
        expect(now, chosen.join()).toEqual({ ...plan, plan_id: now.plan_id });
      }
    });

  it("gilt auch für einen Kanal von vor den Szenen", async () => {
    const channel = await addChannel();
    await newAlert(channel, "Tanz");
    await channel.rpc.prepareSchema18ForTest!();
    await restart(channel);
    const all = await alerts(channel);
    expect(all).toHaveLength(4);
    for (const { record_id: key } of all) expect(await rowsOf(channel, key)).toEqual([IN_MAIN]);
  });
});

describe("Zurückholen eines Stands von vor Migration 22", () => {
  const load = async (): ReturnType<typeof channelOnSchema21> => {
    const loaded = await channelOnSchema21("places");
    await restart(loaded.channel);
    return loaded;
  };
  const keyOf = async (channel: Channel, seq: number): Promise<string> =>
    (await sql(channel, "SELECT element_key AS key FROM change_element WHERE seq = ?", seq))[0]!.key as string;
  const forgetPlaces = (channel: Channel, seq: number): Promise<Json[]> =>
    sql(channel, "UPDATE change_element SET state_version = 18, before = json_remove(before, '$.places') WHERE seq = ?", seq);

  it.each(["deleted_plain", "deleted_off", "deleted_further"])("ein gelöschter Alert liegt wieder, wo er lag: %s", async (change) => {
    const { channel, seqs } = await load();
    const key = await keyOf(channel, seqs[change]!);
    const dormant = await rowsOf(channel, key);
    // Whatever happened to the rows, the state has them all.
    await sql(channel, "DELETE FROM overlay_alert WHERE alert_record_id = ?", key);
    await restore(channel, [seqs[change]!]);
    expect(await rowsOf(channel, key)).toEqual(change === "deleted_off" ? [OFF_IN_MAIN] : sorted(IN_MAIN, ...dormant));
  });

  it("ohne Angabe der Plätze: ruhende Zeilen bleiben, und in main ist er an, wenn dort keine liegt", async () => {
    for (const change of ["deleted_plain", "deleted_off", "deleted_further"]) {
      const { channel, seqs } = await load();
      const seq = seqs[change]!;
      const key = await keyOf(channel, seq);
      const dormant = await rowsOf(channel, key);
      await forgetPlaces(channel, seq);
      expect(step(await planned(channel, { seqs: [seq] }), key)).toMatchObject({ op: "insert", places: null });
      await restore(channel, [seq]);
      expect(await rowsOf(channel, key), change).toEqual(change === "deleted_off" ? [OFF_IN_MAIN] : sorted(IN_MAIN, ...dormant));
    }
  });

  it("ohne Angabe der Plätze behält ein Alert, den es gibt, seine Zeilen", async () => {
    const { channel, seqs } = await load();
    const seq = seqs.renamed_first!;
    const key = await keyOf(channel, seq);
    await forgetPlaces(channel, seq);
    await sql(channel, "DELETE FROM overlay_alert WHERE alert_record_id = ?", key);
    await restore(channel, [seq]);
    expect((await alerts(channel)).find((alert) => alert.record_id === key)).toMatchObject({ name: "Ohne Zeile", places: [] });
    expect(await rowsOf(channel, key)).toEqual([]);
  });

  it("ein Import geht mit einer ausgewählten Folgeänderung ganz zurück, ohne sie bleibt der bearbeitete Alert", async () => {
    const whole = await channelOnSchema21("import");
    await restart(whole.channel);
    const { imported } = whole.seqs;
    await restore(whole.channel, [imported!], without(imported!));
    const names = async (channel: Channel): Promise<unknown[]> => (await alerts(channel)).map(({ name }) => name as string).sort();
    expect(await names(whole.channel)).toEqual(["Follow-Welle", "Pause", "Raid", "Standard", "Tanz"]);

    const edited = await channelOnSchema21("import-edited");
    await restart(edited.channel);
    const seqs = [edited.seqs.imported!, edited.seqs.edited!];
    expect(await check(edited.channel, [seqs[0]!], without(seqs[0]!))).toMatchObject({
      imported: [{ kept: [{ kind: "alert", name: "Tanz 2", reason: "changed" }] }] });
    await restore(edited.channel, seqs, without(seqs[0]!));
    expect(await names(edited.channel)).toEqual(["Follow-Welle", "Pause", "Raid", "Standard", "Tanz"]);
    // The old alerts are back at their places, all of them in main.
    const [tanz, pause] = await Promise.all(["Tanz", "Pause"].map(async (name) => (await alerts(edited.channel)).find((alert) => alert.name === name)!));
    expect(tanz!.places).toMatchObject([{ overlay: "main", on: true }, { on: true, place: { x: 5, y: 6, sw: 30 } }]);
    expect(pause!.places).toMatchObject([{ overlay: "main", on: false }]);
  });
});

describe("Plätze ab Migration 22", () => {
  it("ein leerer Stand bleibt leer", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    await sql(channel, "DELETE FROM overlay_alert WHERE alert_record_id = ?", alert.record_id as string);
    const seq = await remove(channel, "/alerts", alert);
    await restore(channel, [seq]);
    expect(await rowsOf(channel, alert.record_id)).toEqual([]);
    expect(await placesOf(channel, alert.id)).toEqual([]);
  });

  it("der Verlauf nennt, dass ein Alert nicht in der ersten Szene liegt, und holt ihn dorthin zurück", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const print = await printOf(channel, alert.record_id);
    const renamed = await rename(channel, alert, "Tanz 2");
    await sql(channel, "DELETE FROM overlay_alert WHERE alert_record_id = ?", alert.record_id as string);
    expect(await printOf(channel, alert.record_id)).not.toBe(print);
    // Changed since then, past the history.
    expect((await call(channel, "GET", `/changes/${String(renamed)}`)).elements).toMatchObject([{ after: null, available: false }]);
    const { seq } = await restore(channel, [renamed]);
    expect(await rowsOf(channel, alert.record_id)).toEqual([IN_MAIN]);
    const [change] = (await call(channel, "GET", `/changes/${String(seq)}`)).elements as Json[];
    expect(change).toMatchObject({ summary: { fields: ["in_main", "name"] }, before: { in_main: false, places: [] }, available: true });
    expect(change!.after).not.toHaveProperty("in_main");
    // And back out again.
    await restore(channel, [seq as number]);
    expect(await rowsOf(channel, alert.record_id)).toEqual([]);
    expect((await call(channel, "GET", `/changes/${String(await lastSeq(channel))}`)).elements)
      .toMatchObject([{ after: { in_main: false }, available: true }]);
  });

  it.each(["an der Tabelle", "über die API"])("eine ausgeschaltete Zeile ohne Platz kommt zurück, obwohl sie im Vergleich nichts zählt, entfernt %s", async (way) => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await newAlert(channel, "Tanz");
    await placeAlert(channel.id, irl.key, alert.id as number, { on: false });
    const before = await rowsOf(channel, alert.record_id);
    expect(before).toHaveLength(2);
    const there = await rename(channel, alert, "Tanz 2");
    await rename(channel, alert, "Tanz");
    // Nothing to do while it is there.
    expect(step(await planned(channel, { seqs: [there] }), alert.record_id)).toBeUndefined();
    const print = await printOf(channel, alert.record_id);
    if (way === "über die API") {
      const removal = { id: alert.id, record_id: alert.record_id, placed: false };
      expect(await putAlertsInScene(channel, irl.key, [removal])).toEqual({ status: 204, body: null });
      expect(await rowsOf(channel, alert.record_id)).toEqual([IN_MAIN]);
      // Its own entry brings it back as well.
      const removed = await lastSeq(channel);
      expect((await call(channel, "GET", `/changes/${String(removed)}`)).elements).toMatchObject([{ key: alert.record_id, available: true }]);
      await restore(channel, [removed]);
      expect(await rowsOf(channel, alert.record_id)).toEqual(before);
      expect(await putAlertsInScene(channel, irl.key, [removal])).toEqual({ status: 204, body: null });
    } else await sql(channel, "DELETE FROM overlay_alert WHERE overlay = ?", irl.key);
    expect(await printOf(channel, alert.record_id)).toBe(print);
    await restore(channel, [there]);
    expect(await rowsOf(channel, alert.record_id)).toEqual(before);
    // The restore can be taken back, too.
    await restore(channel, [await lastSeq(channel)]);
    expect(await rowsOf(channel, alert.record_id)).toEqual([IN_MAIN]);
  });

  it("ein frischer Kanal hat seine Alerts in main, und ein Ereignis spielt", async () => {
    const channel = await addChannel();
    const seeded = await alerts(channel);
    expect(seeded).toHaveLength(3);
    for (const { record_id: key } of seeded) expect(await rowsOf(channel, key)).toEqual([IN_MAIN]);
    const { messages } = await openOverlay(channel);
    await trigger(channel, "fresh");
    await vi.waitFor(() => expect(messages.filter(({ t }) => t === "alert")).toHaveLength(1));
  });

  it("ein Import der Version 1 legt jeden Alert in main, ein Duplikat liegt, wo das Original liegt", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await newAlert(channel, "Tanz");
    expect(await rowsOf(channel, alert.record_id)).toEqual([IN_MAIN]);
    const copyOf = (original: Json, name: string): Promise<Json> => call(channel, "POST", "/alerts",
      { name, doc: original.doc, expected_revision: 0, copy_of: original.record_id });
    expect(await rowsOf(channel, (await copyOf(alert, "Kopie")).record_id)).toEqual([IN_MAIN]);
    await sql(channel, "DELETE FROM overlay_alert WHERE alert_record_id = ?", alert.record_id as string);
    await placeAlert(channel.id, irl.key, alert.id as number, { x: 1, y: 2, sw: 3 });
    expect(await rowsOf(channel, (await copyOf(alert, "Nur IRL")).record_id)).toEqual([[irl.key, 1, 2, 3, 1]]);

    // Version 1: an import without scenes, and one with alerts that say nothing, only `main`, or only a further scene.
    const exported = await exportOf(channel);
    const { overlays, ...plain } = exported;
    const doc = (exported.alerts as Json[])[0]!.doc as Json;
    const list = [["A", undefined], ["B", []], ["C", [{ overlay: "main", on: false }]], ["D", [{ overlay: irl.key, on: true, x: 1, y: 2, sw: 3 }]],
      ["E", [{ overlay: "main", on: true }]]].map(([name, places], index) => ({ id: index + 1, name, doc, ...(places ? { places } : {}) }));
    const base = { ...exported, version: 1, rules: [], alerts: list };
    expect((await importInto(channel, base)).status).toBe(200);
    const byName = async (): Promise<Record<string, unknown[][]>> => Object.fromEntries(await Promise.all((await alerts(channel))
      .map(async (item) => [item.name as string, await rowsOf(channel, item.record_id)] as const)));
    expect(await byName()).toEqual({ A: [IN_MAIN], B: [IN_MAIN], C: [OFF_IN_MAIN], D: sorted(IN_MAIN, [irl.key, 1, 2, 3, 1]), E: [IN_MAIN] });
    expect(overlays).toHaveLength(2);
    expect((await importInto(channel, { ...plain, version: 1, rules: [], alerts: list.slice(0, 1) })).status).toBe(200);
    expect(await byName()).toEqual({ A: [IN_MAIN] });
  });

  it("ohne Zeile spielt ein Alert nicht in main, liegt dort nicht und zählt nicht", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await newAlert(channel, "Tanz");
    await newRule(channel, [play(alert)]);
    const count = async (): Promise<unknown> => ((await call(channel, "GET", "/overlays")).overlays as Json[])[0]!.alerts;
    const before = await count() as number;
    await sql(channel, "DELETE FROM overlay_alert WHERE alert_record_id = ?", alert.record_id as string);
    expect(await count()).toBe(before - 1);
    expect(await placesOf(channel, alert.id)).toEqual([]);
    const { messages } = await openOverlay(channel);
    expect(await trigger(channel, "nowhere")).toEqual({ status: "expired", reason: "no_scene" });
    await placeAlert(channel.id, irl.key, alert.id as number, { x: 1, y: 2, sw: 3 });
    expect(await targetsOf(channel, alert.record_id)).toEqual([[irl.key, expect.anything()]]);
    expect(messages.filter(({ t }) => t === "alert")).toEqual([]);
  });

  it("das Auge schreibt in main eine Zeile und löscht keine", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const put = async (on: boolean): Promise<void> => {
      expect(await putAlertsInScene(channel, "main", [{ id: alert.id, record_id: alert.record_id, on }])).toEqual({ status: 204, body: null });
    };
    await put(false);
    expect(await rowsOf(channel, alert.record_id)).toEqual([OFF_IN_MAIN]);
    await put(true);
    expect(await rowsOf(channel, alert.record_id)).toEqual([IN_MAIN]);
    const seq = await lastSeq(channel);
    expect(element(await check(channel, [seq]), alert.record_id)).toMatchObject({ status: "full" });
    // Already on: nothing to write and no entry.
    await put(true);
    expect(await lastSeq(channel)).toBe(seq);
  });
});
