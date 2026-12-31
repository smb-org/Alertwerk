import { env, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeContext } from "../../src/channel/changes/context";
import { readElementState } from "../../src/channel/changes/state";
import { ALERT_LIMIT } from "../../src/channel/constants";
import { alertPlaceViews } from "../../src/channel/overlays/alert-places";
import type { OverlayContext } from "../../src/channel/overlays/read";
import { handleRequest } from "../../src/index";
import type { AlertPlaceInfo, OverlayInfo } from "../../src/shared/overlays";
import { cleanupDeliveryTests, setup } from "./delivery-fixtures";
import { alertInFirstScene } from "./first-scene";
import { openPage, putAlertsInScene, type OverlayPage } from "./overlays-fixtures";
import {
  addChannel, addManager, call, check, directory, documentWith, identity, lastSeq, manageChannels, newAlert, person, remove, send,
  snapshot, sockets, sql, testEnv, type Channel, type Json
} from "./restore-fixtures";

// In which scenes an alert is switched on and where it is there, as the routes read and write it.

/** What a saved change left of an alert. */
interface PlacedAlert { id: number; record_id: string; revision: number; frame: Json | null; places: AlertPlaceInfo[] }

manageChannels();
afterEach(cleanupDeliveryTests);

const FRAME = { w: 800, h: 600, x: 12.5, y: 20, sw: 40 };
const PLACE = { x: 10, y: 20.5, sw: 30 };
const OTHER = { x: -50, y: 150, sw: 1 };

const scene = (channel: Channel, name = "IRL", more: Json = {}): Promise<Json> =>
  call(channel, "POST", "/overlays", { name, w: 1_080, h: 1_920, ...more });
const framed = async (channel: Channel, name: string, frame: Json = FRAME): Promise<Json> => alertInFirstScene(channel.id,
  await call(channel, "POST", "/alerts", { name, doc: { ...documentWith(null), frame }, expected_revision: 0 }));
const alerts = async (channel: Channel): Promise<Json[]> => (await call(channel, "GET", "/alerts")).alerts as Json[];
const alert = (channel: Channel, { id }: Json): Promise<Json> => call(channel, "GET", `/alerts/${String(id)}`);
/** In the scene, whether or not it is there yet. */
const item = (row: Json, on: boolean, place: Json = {}): Json => ({ id: row.id, record_id: row.record_id, placed: true, on, ...place });
const put = putAlertsInScene;
/** A request as it is, past the helper that fills in `from`. */
const raw = async (channel: Channel, overlay: string, body: unknown): Promise<{ status: number; body: Json | null }> => {
  const response = await send(channel, "PUT", `/overlays/${overlay}/content`, body);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
};
/** Saves and returns the alerts that changed. */
const place = async (channel: Channel, overlay: unknown, ...items: Json[]): Promise<PlacedAlert[]> => {
  const before = new Map((await alerts(channel)).map((row) => [row.id, row.revision]));
  expect(await put(channel, overlay, items)).toEqual({ status: 204, body: null });
  const after = new Map((await alerts(channel)).map((row) => [row.id, row]));
  return items.map(({ id }) => after.get(id)!).filter(({ id, revision }) => revision !== before.get(id))
    .map(({ id, record_id, revision, doc, places }) =>
      ({ id, record_id, revision, frame: (doc as Json | null)?.frame ?? null, places }) as PlacedAlert);
};
const rows = (channel: Channel): Promise<Json[]> =>
  sql(channel, `SELECT overlay, alert_record_id, x, y, sw, "on" FROM overlay_alert ORDER BY overlay, alert_record_id`);
const rowsOf = async (channel: Channel, alert: Json): Promise<Json[]> =>
  (await rows(channel)).filter((row) => row.alert_record_id === alert.record_id);
const mainRow = (alert: Json, on: 0 | 1): Json => ({ overlay: "main", alert_record_id: alert.record_id, x: null, y: null, sw: null, on });
const everything = async (channel: Channel): Promise<unknown> => [await snapshot(channel), await rows(channel)];
const entries = (channel: Channel): Promise<Json[]> => sql(channel, `SELECT entry.seq, entry.action, element.element_kind AS kind,
  element.element_key AS key, element.summary FROM change_entry AS entry JOIN change_element AS element ON element.seq = entry.seq ORDER BY element.id`);
const refused = (status: number, error: string, more: Json = {}): unknown => ({ status, body: { error, ...more } });
const invalid = (field: string, code: string): unknown => refused(400, "validation_failed", { fields: [{ field, code }] });
const inMain = (on: boolean, frame: Json | null = null): AlertPlaceInfo =>
  ({ overlay: "main", on, place: frame && { x: frame.x as number, y: frame.y as number, sw: frame.sw as number } });

describe("GET /alerts", () => {
  it("nennt je bekannter Szene Zustand und Platz, für die erste den aus frame", async () => {
    const channel = await addChannel();
    const [plain, own] = [await newAlert(channel, "Ohne Rahmen"), await framed(channel, "Mit Rahmen")];
    const [irl, gaming, gone] = [await scene(channel), await scene(channel, "Gaming"), await scene(channel, "Weg")];
    await place(channel, gaming.key, item(own, true, PLACE));
    await place(channel, irl.key, item(await alert(channel, own), false, OTHER));
    await place(channel, gone.key, item(await alert(channel, own), true));
    await call(channel, "DELETE", `/overlays/${String(gone.key)}`, identity(gone));
    // A row without a place: the alert is at its `frame` there.
    await sql(channel, `INSERT INTO overlay_alert (overlay, alert_record_id, "on") VALUES (?, ?, 1), ('unbekannt', ?, 1)`,
      irl.key, plain.record_id, plain.record_id);

    const places = Object.fromEntries((await alerts(channel)).map(({ name, places: list }) => [name, list]));
    expect(places["Ohne Rahmen"]).toEqual([inMain(true), { overlay: irl.key, on: true, place: null }]);
    expect(places["Mit Rahmen"]).toEqual([inMain(true, FRAME), { overlay: irl.key, on: false, place: OTHER },
      { overlay: gaming.key, on: true, place: PLACE }]);
    expect((await alert(channel, own)).places).toEqual(places["Mit Rahmen"]);
  });

  it("fragt die Plätze aller Alerts zusammen ab, nicht je Alert", async () => {
    const channel = await addChannel();
    const irl = await scene(channel);
    for (const name of ["Eins", "Zwei", "Drei"]) await place(channel, irl.key, item(await newAlert(channel, name), true));
    const stored = await alerts(channel);
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (object) => {
      const ctx = (object as unknown as { widgetContext(): OverlayContext }).widgetContext();
      let queries = 0;
      const exec = ((query: string, ...bindings: SqlStorageValue[]) => {
        queries += 1;
        return ctx.sql.exec(query, ...bindings);
      }) as SqlStorage["exec"];
      const placesOf = alertPlaceViews({ ...ctx, sql: { exec } as SqlStorage });
      expect(stored.map(({ record_id: recordId, doc }) => placesOf(recordId as string, doc))).toEqual(stored.map(({ places }) => places));
      expect(queries).toBe(2);
    });
  });
});

describe("Alerts speichern in einer weiteren Szene", () => {
  it("schaltet ein, verschiebt und schaltet aus; der Platz bleibt", async () => {
    const channel = await addChannel();
    const [irl, own] = [await scene(channel), await framed(channel, "Eigener")];
    const before = await lastSeq(channel);
    const saved = async (on: boolean, input: Json = {}): Promise<PlacedAlert> => {
      const [info, ...rest] = await place(channel, irl.key, item(await alert(channel, own), on, input));
      expect(rest).toEqual([]);
      const { doc, ...stored } = await alert(channel, own);
      expect(info).toEqual({ id: own.id, record_id: own.record_id, revision: stored.revision, frame: FRAME, places: stored.places });
      expect(doc).toEqual(own.doc);
      return info!;
    };
    const here = (on: boolean, { x, y, sw }: Json): unknown => [inMain(true, FRAME), { overlay: irl.key, on, place: { x, y, sw } }];

    // Without a place it is where `frame` has it, and stays there when the alert moves in the first scene.
    expect(await saved(true)).toMatchObject({ revision: own.revision + 1, places: here(true, FRAME) });
    await place(channel, "main", item(await alert(channel, own), true, PLACE));
    expect((await alert(channel, own)).places[1]).toEqual({ overlay: irl.key, on: true, place: { x: 12.5, y: 20, sw: 40 } });
    await place(channel, "main", item(await alert(channel, own), true, { x: FRAME.x, y: FRAME.y, sw: FRAME.sw }));

    expect((await saved(true, OTHER)).places).toEqual(here(true, OTHER));
    expect((await saved(false)).places).toEqual(here(false, OTHER));
    expect((await saved(false, PLACE)).places).toEqual(here(false, PLACE));
    expect(await saved(true)).toMatchObject({ revision: own.revision + 7, places: here(true, PLACE) });
    expect(await rowsOf(channel, own)).toEqual([{ overlay: irl.key, alert_record_id: own.record_id, ...PLACE, on: 1 }, mainRow(own, 1)]);
    expect((await sql(channel, "SELECT seq FROM change_entry WHERE seq > ?", before))).toHaveLength(7);
    expect((await call(channel, "GET", "/overlays")).overlays.map((overlay: OverlayInfo) => overlay.alerts))
      .toEqual([(await alerts(channel)).length, 1]);
  });

  it("ohne Rahmen liegt der Alert links oben in voller Breite", async () => {
    const channel = await addChannel();
    const [irl, plain] = [await scene(channel), await newAlert(channel, "Eigener")];
    expect(await place(channel, irl.key, item(plain, true))).toMatchObject([
      { frame: null, places: [inMain(true), { overlay: irl.key, on: true, place: { x: 0, y: 0, sw: 100 } }] }]);
  });
});

describe("Alerts speichern in der ersten Szene", () => {
  it("aus und wieder an ist Zeichen für Zeichen der alte Alert", async () => {
    const channel = await addChannel();
    // Written by hand: another order and other spaces than the server has.
    const own = await framed(channel, "Eigener");
    const text = JSON.stringify({ frame: FRAME, ...documentWith(null) }, null, 1);
    await sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", text, own.id);
    const stored = async (): Promise<Json> => (await sql(channel, "SELECT name, doc FROM alert WHERE id = ?", own.id))[0]!;
    const print = (): Promise<string> => runInDurableObject(env.CHANNEL.getByName(channel.id), (object) => readElementState(
      (object as unknown as { widgetContext(): ChangeContext }).widgetContext(), "alert", own.record_id as string)!.print);
    const before = [await stored(), await print()];

    const off = await place(channel, "main", item(own, false));
    expect(off).toEqual([{ id: own.id, record_id: own.record_id, revision: own.revision + 1, frame: FRAME, places: [inMain(false, FRAME)] }]);
    expect(await rowsOf(channel, own)).toEqual([mainRow(own, 0)]);
    expect(await print()).not.toBe(before[1]);
    expect(await place(channel, "main", item(off[0]!, true))).toMatchObject([{ revision: own.revision + 2, places: [inMain(true, FRAME)] }]);
    expect(await rowsOf(channel, own)).toEqual([mainRow(own, 1)]);
    expect([await stored(), await print()]).toEqual(before);
  });

  it("der Platz schreibt nur x, y und sw in frame", async () => {
    const channel = await addChannel();
    const own = await framed(channel, "Eigener");
    const [{ doc }] = await sql(channel, "SELECT doc FROM alert WHERE id = ?", own.id) as [Json];
    const [moved] = await place(channel, "main", item(own, false, PLACE));
    expect(moved).toMatchObject({ frame: { w: 800, h: 600, ...PLACE }, places: [inMain(false, PLACE)] });
    const [after] = await sql(channel, "SELECT doc FROM alert WHERE id = ?", own.id) as [Json];
    expect(after.doc).toBe((doc as string).replace('"x":12.5,"y":20,"sw":40', '"x":10,"y":20.5,"sw":30'));
    expect((await entries(channel)).at(-1)).toMatchObject({ action: "update", kind: "alert", key: own.record_id });
    expect(JSON.parse((await entries(channel)).at(-1)!.summary as string)).toEqual({ fields: ["doc.frame", "places"] });
  });

  it("ohne Rahmen kommen Breite und Höhe aus der ersten Szene, aber erst mit einem anderen Platz", async () => {
    const channel = await addChannel();
    const plain = await newAlert(channel, "Eigener");
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 1_000, h: 700 }, expected_revision: revision });
    expect(await place(channel, "main", item(plain, true, { x: 0, y: 0, sw: 100 }))).toEqual([]);
    expect(await place(channel, "main", item(plain, true, PLACE))).toMatchObject([{ frame: { w: 1_000, h: 700, ...PLACE } }]);
    expect((await alert(channel, plain)).doc).toEqual({ ...plain.doc, frame: { w: 1_000, h: 700, ...PLACE } });
  });

  it("ein unlesbares Dokument wird nicht überschrieben, Ausschalten geht", async () => {
    const channel = await addChannel();
    const own = await newAlert(channel, "Eigener");
    await sql(channel, "UPDATE alert SET doc = '{kaputt' WHERE id = ?", own.id);
    expect(await put(channel, "main", [item(own, true, PLACE)]))
      .toEqual(refused(400, "validation_failed", { fields: [{ field: "alerts[0].doc", code: "object_required" }], kind: "alert", id: own.id }));
    expect(await place(channel, "main", item(own, false))).toMatchObject([{ frame: null, places: [inMain(false)] }]);
    expect(await sql(channel, "SELECT doc FROM alert WHERE id = ?", own.id)).toEqual([{ doc: "{kaputt" }]);
  });

  it("ein Dokument, das mit dem Rahmen zu groß würde, wird abgelehnt, Aus- und Einschalten geht", async () => {
    const channel = await addChannel();
    const [other, full] = [await framed(channel, "Anderer"), await newAlert(channel, "Voll")];
    const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;
    const base = documentWith(null);
    const free = 64 * 1024 - bytes(JSON.stringify(base));
    // Mostly characters of two bytes: the limit counts bytes.
    const prompt = "ä".repeat(Math.floor(free / 2)) + "x".repeat(free % 2);
    const text = JSON.stringify({ ...base, ai: { enabled: false, prompt } });
    expect(bytes(text)).toBe(64 * 1024);
    await sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", text, full.id);
    const before = await everything(channel);

    expect(await put(channel, "main", [item(other, true, PLACE), item(full, true, PLACE)]))
      .toEqual(refused(400, "validation_failed", { fields: [{ field: "alerts[1].doc", code: "document_too_large" }], kind: "alert", id: full.id }));
    expect(await everything(channel)).toEqual(before);

    const [off] = await place(channel, "main", item(full, false));
    await place(channel, "main", item(off!, true));
    expect(await sql(channel, "SELECT doc FROM alert WHERE id = ?", full.id)).toEqual([{ doc: text }]);
  });
});

describe("Ein Aufruf", () => {
  it("ändert 100 Alerts mit einem Eintrag, der sich zurückholen lässt", async () => {
    const channel = await addChannel();
    const irl = await scene(channel);
    const missing = ALERT_LIMIT - (await alerts(channel)).length;
    const doc = JSON.stringify({ ...documentWith(null), frame: FRAME });
    for (let index = 0; index < missing; index += 1) {
      await sql(channel, "INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, 1, ?)", `Alert ${String(index)}`, doc, crypto.randomUUID());
    }
    await sql(channel, `INSERT OR IGNORE INTO overlay_alert (overlay, alert_record_id, "on") SELECT 'main', record_id, 1 FROM alert`);
    const placed = await rows(channel);
    expect(placed).toHaveLength(ALERT_LIMIT);
    const all = await alerts(channel);
    const before = await lastSeq(channel);
    // As long as numbers get: the request has to fit with them.
    const at = (index: number): Json => ({ x: -10 - (index + 1) / 7, y: 100 + (index + 1) / 7, sw: 100 / 3 });
    const changed = await place(channel, irl.key, ...all.map((row, index) => item(row, true, at(index))));
    expect(changed.map(({ id, revision }) => [id, revision])).toEqual(all.map(({ id, revision }) => [id, revision + 1]));
    expect(changed.map(({ places }) => places[1])).toEqual(all.map((_row, index) => ({ overlay: irl.key, on: true, place: at(index) })));
    const seq = await lastSeq(channel);
    expect(seq).toBe(before + 1);
    expect((await entries(channel)).filter((entry) => entry.seq === seq).map(({ key }) => key)).toEqual(all.map((row) => row.record_id));

    const { plan_id } = await check(channel, [seq]);
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id });
    expect(await rows(channel)).toEqual(placed);
  });

  it("mit einem Konflikt ändert er keinen und nennt den Alert", async () => {
    const channel = await addChannel();
    const irl = await scene(channel);
    const [one, placed] = [await newAlert(channel, "Eins"), await newAlert(channel, "Zwei")];
    // Only what is there can have been moved by somebody else.
    await place(channel, irl.key, item(placed, true));
    const two = await alert(channel, placed);
    const before = await everything(channel);
    const { id, revision, record_id } = two;
    for (const overlay of ["main", irl.key as string]) {
      // A change that would go through stands before the one that does not.
      const attempt = (patch: Json): Promise<unknown> =>
        raw(channel, overlay, { alerts: [item(one, false), { ...item(two, false), ...patch }] });
      expect(await attempt({ x: { from: 99, to: 1 } })).toEqual(refused(409, "revision_conflict", { kind: "alert", id }));
      expect(await attempt({ record_id: one.record_id })).toEqual(refused(409, "record_identity_conflict", { kind: "alert", id, revision, record_id }));
      expect(await attempt({ id: 9_999 })).toEqual(refused(404, "alert_not_found", { kind: "alert", id: 9_999 }));
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("lässt sich die Änderung nicht festhalten, bleibt alles", async () => {
    const channel = await addChannel();
    const [irl, own] = [await scene(channel), await newAlert(channel, "Eins")];
    await sql(channel, "CREATE TRIGGER no_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'no'); END");
    const before = await everything(channel);
    for (const overlay of ["main", irl.key]) {
      expect(await put(channel, overlay, [item(own, false, PLACE)])).toEqual(refused(500, "change_log_failed"));
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("was sich nicht ändert, bekommt weder Eintrag noch Revision, auch einzeln in der Liste", async () => {
    const channel = await addChannel();
    const irl = await scene(channel);
    const [own] = await place(channel, irl.key, item(await framed(channel, "Eins"), false)) as [PlacedAlert];
    const [placed] = await place(channel, irl.key, item(await framed(channel, "Zwei"), true, PLACE));
    const rowless = await newAlert(channel, "Drei");
    await sql(channel, `INSERT INTO overlay_alert (overlay, alert_record_id, "on") VALUES (?, ?, 1)`, irl.key, rowless.record_id);
    const before = await everything(channel);
    const { x, y, sw } = FRAME;
    expect(await place(channel, "main", item(own, true), item(placed!, true, { x, y, sw }))).toEqual([]);
    expect(await place(channel, irl.key, item(own, false), item(placed!, true, PLACE), item(rowless, true))).toEqual([]);
    expect(await place(channel, irl.key, item(own, false, { x, y, sw }))).toEqual([]);
    expect(await place(channel, irl.key)).toEqual([]);
    expect(await everything(channel)).toEqual(before);

    const changed = await place(channel, irl.key, item(own, true), item(placed!, true), item(rowless, true, { x: 0, y: 0, sw: 100 }));
    expect(changed.map(({ id }) => id)).toEqual([own.id]);
    const seq = await lastSeq(channel);
    expect((await entries(channel)).filter((entry) => entry.seq === seq)).toHaveLength(1);
    expect((await alert(channel, placed!)).revision).toBe(placed!.revision);
  });

  it("lehnt ab, was nicht passt", async () => {
    const channel = await addChannel();
    const own = await newAlert(channel, "Eins");
    const before = await everything(channel);
    const base = item(own, true);
    const to = (value: unknown): Json => ({ from: 1, to: value });
    const cases: Array<[unknown, string, string]> = [
      ["x", "alerts", "array_required"], [Array(ALERT_LIMIT + 1).fill(base), "alerts", "alert_limit"],
      [[null], "alerts[0]", "object_required"], [[{ ...base, w: 5 }], "alerts[0].w", "unknown_key"],
      [[base, base], "alerts[1].id", "duplicate"], [[{ ...base, id: "1" }], "alerts[0].id", "id"], [[{ ...base, id: 0 }], "alerts[0].id", "id"],
      [[{ ...base, on: 1 }], "alerts[0].on", "boolean"],
      ...([["x", null, "shape"], ["sw", "30", "shape"], ["x", -50.1, "range"], ["y", 150.1, "range"], ["sw", 0.9, "range"], ["sw", 151, "range"]] as const)
        .map(([field, value, code]): [unknown, string, string] => [[{ ...base, [field]: to(value) }], `alerts[0].${field}`, code])
    ];
    for (const [items, field, code] of cases) {
      expect(await raw(channel, "main", { alerts: items }), JSON.stringify(items).slice(0, 200)).toEqual(invalid(field, code));
    }
    for (const overlay of ["unbekannt", "7"]) {
      expect(await raw(channel, overlay, { alerts: [base] }), overlay).toEqual(refused(404, "overlay_not_found"));
    }
    expect(await raw(channel, "main", { alerts: [base], doc: {} })).toEqual(invalid("doc", "unknown_key"));
    expect(await raw(channel, "main", { alerts: "x".repeat(400_000) })).toEqual(refused(413, "body_too_large"));
    expect(await everything(channel)).toEqual(before);
  });

  it("die frühere Route PUT /alerts/places antwortet wie jeder unbekannte Weg", async () => {
    const channel = await addChannel();
    const own = await newAlert(channel, "Eins");
    const before = await everything(channel);
    const answer = async (path: string): Promise<unknown> => {
      const response = await send(channel, "PUT", path, { overlay: "main", alerts: [item(own, false)] });
      return { status: response.status, body: await response.text() };
    };
    expect(await answer("/alerts/places")).toEqual(await answer("/alerts/gibt-es-nicht"));
    expect(await everything(channel)).toEqual(before);
  });

  it("dürfen Besitzer, Manager und Admin, sonst niemand", async () => {
    const channel = await addChannel();
    const own = await newAlert(channel, "Eins");
    for (const [index, by] of [channel, await addManager(channel), await person("9001", "super_admin")].entries()) {
      expect((await put(channel, "main", [item(await alert(channel, own), index % 2 === 1)], by)).status).toBe(204);
    }
    const stranger = await person("9002", "fremd");
    const denied = await send(channel, "PUT", "/overlays/main/content", { alerts: [item(await alert(channel, own), true)] }, stranger);
    expect(denied.status).toBe(404);
    expect((await alert(channel, own)).places).toEqual([inMain(false)]);
  });
});

describe("Duplikat, Ändern und Löschen", () => {
  it("mit copy_of übernimmt es Zustand und Plätze des Originals, im selben Eintrag", async () => {
    const channel = await addChannel();
    const [irl, gaming, gone] = [await scene(channel), await scene(channel, "Gaming"), await scene(channel, "Weg")];
    let own = await framed(channel, "Eigener");
    for (const [overlay, on, at] of [["main", false, {}], [irl.key, true, PLACE], [gaming.key, false, OTHER], [gone.key, true, {}]] as const) {
      await place(channel, overlay, item(own, on, at));
      own = await alert(channel, own);
    }
    await call(channel, "DELETE", `/overlays/${String(gone.key)}`, identity(gone));
    own = await alert(channel, own);
    const before = await lastSeq(channel);
    const copy = await call(channel, "POST", "/alerts", { name: "Eigener 2", doc: own.doc, expected_revision: 0, copy_of: own.record_id });
    expect(copy.places).toEqual([inMain(false, FRAME), { overlay: irl.key, on: true, place: PLACE }, { overlay: gaming.key, on: false, place: OTHER }]);
    expect(copy.places).toEqual(own.places);
    // Nothing of a scene that is deleted.
    expect((await rows(channel)).filter((row) => row.alert_record_id === copy.record_id)).toHaveLength(3);
    expect(await lastSeq(channel)).toBe(before + 1);
    expect((await entries(channel)).at(-1)).toMatchObject({ seq: before + 1, action: "create", key: copy.record_id });

    const plain = await call(channel, "POST", "/alerts", { name: "Eigener 3", doc: own.doc, expected_revision: 0 });
    expect(plain.places).toEqual([]);
  });

  it("ein unbekanntes Original legt nichts an", async () => {
    const channel = await addChannel();
    const own = await newAlert(channel, "Eigener");
    const before = await everything(channel);
    for (const copyOf of ["unbekannt", own.id, null]) {
      const response = await send(channel, "POST", "/alerts", { name: "Neu", doc: own.doc, expected_revision: 0, copy_of: copyOf });
      expect({ status: response.status, body: await response.json() }).toEqual(invalid("copy_of", "not_found"));
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("Ändern und Löschen lassen die Zeilen stehen, Zurückholen lässt sie wieder gelten", async () => {
    const channel = await addChannel();
    const [irl, own] = [await scene(channel), await framed(channel, "Eigener")];
    await place(channel, irl.key, item(own, true, PLACE));
    await place(channel, "main", item(await alert(channel, own), false));
    const [stored, places] = [await rows(channel), (await alert(channel, own)).places];
    const saved = await call(channel, "PUT", `/alerts/${String(own.id)}`, { name: "Neu", doc: own.doc, ...identity(await alert(channel, own)) });
    expect(saved.places).toEqual(places);
    const seq = await remove(channel, "/alerts", saved);
    expect(await rows(channel)).toEqual(stored);
    const { plan_id } = await check(channel, [seq]);
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id });
    expect((await alerts(channel)).find(({ record_id: recordId }) => recordId === own.record_id)!.places).toEqual(places);
  });
});

describe("Wiedergabe", () => {
  /** A channel whose alerts really play, with a second alert next to that of `setup`. */
  async function playing() {
    const test = await setup();
    await test.instance.setDeliveryOverlaysForTest(null);
    const owner = await person(test.channelId, `buehne_${test.channelId}`.slice(0, 25));
    await directory().addChannel({ broadcasterId: owner.id, login: owner.login, displayName: owner.login, createdBy: owner.id });
    const channel: Channel = { ...owner, rpc: test.stub as unknown as Channel["rpc"] };
    const first = await alert(channel, { id: test.alertId });
    const second = await alertInFirstScene(channel.id,
      await call(channel, "POST", "/alerts", { name: "Anderer", doc: first.doc, expected_revision: 0 }));
    const [main] = (await call(channel, "GET", "/overlays")).overlays as [Json];
    const open = async ({ url }: Json): Promise<OverlayPage> => {
      const page = await openPage((request) => handleRequest(request, testEnv), (url as string).split("/").at(-1)!, { caps: ["trim", "widgets"] });
      sockets.add(page.socket);
      await vi.waitFor(() => expect(page.messages.some(({ t }) => t === "widgets")).toBe(true));
      await test.instance.drainBackgroundWorkForTest();
      return page;
    };
    const enqueue = async (id: string, row: Json): Promise<void> => {
      await test.setAction({ type: "alert", alert_id: row.id });
      await test.enqueue(id);
    };
    const settle = async (...pages: OverlayPage[]): Promise<void> => {
      await test.instance.drainBackgroundWorkForTest();
      for (const page of pages) await page.settle();
    };
    return { ...test, channel, first, second, main, open, enqueue, settle };
  }
  const alertsOf = (page: OverlayPage): Json[] => (page.messages as Json[]).filter(({ t }) => t === "alert");

  it("drei Szenen offen, in zweien an: genau diese bekommen ihn, mit eigenem Platz und Token", async () => {
    const test = await playing();
    const { channel, first } = test;
    const [irl, gaming] = [await scene(channel), await scene(channel, "Gaming", { w: 1_280, h: 720 })];
    const [moved] = await place(channel, irl.key, item(first, true, PLACE));
    const [both] = await place(channel, gaming.key, item(moved!, true, OTHER));
    await place(channel, "main", item(both!, false));
    const pages = [await test.open(test.main), await test.open(irl), await test.open(gaming)];
    await test.enqueue("raid", first);
    await test.instance.processQueuedAlertForTest();
    await test.settle(...pages);
    expect(pages.map((page) => alertsOf(page).map(({ scene: sent }) => (sent as Json).place))).toEqual([[],
      [{ scene: { w: 1_080, h: 1_920 }, ...PLACE }], [{ scene: { w: 1_280, h: 720 }, ...OTHER }]]);
    const tokens = [test.main, irl, gaming].map(({ url }) => (url as string).split("/").at(-1)!);
    expect(pages.slice(1).map((page) => tokens.map((token) => JSON.stringify(alertsOf(page)).includes(token))))
      .toEqual([[false, true, false], [false, false, true]]);
  });

  it.each([["mit einer Szene", false], ["mit zwei Szenen, seine ist zu", true]])(
    "ausgeschaltet, während er wartet, verfällt er sofort, und das Folgeereignis spielt: %s", async (_name, further) => {
      const test = await playing();
      const { channel, instance } = test;
      let { first } = test;
      let overlay = "main";
      if (further) {
        overlay = (await scene(channel)).key as string;
        await place(channel, overlay, item(first, true));
        await place(channel, "main", item(await alert(channel, first), false));
        first = await alert(channel, first);
      }
      await (instance as unknown as { setUserAccessTokenForTest(token: string): Promise<void> }).setUserAccessTokenForTest("fixture-user-token");
      const page = further ? await test.open(test.main) : null;
      await test.enqueue("first", first);
      await test.enqueue("second", test.second);
      await instance.suppressAlarmsForTest(false);
      // What an active channel does on its first alarm has nothing to do with the queue.
      await (instance as unknown as { nextWakeForTest(now: number): Promise<void> }).nextWakeForTest(Date.now());
      expect(await runDurableObjectAlarm(test.stub)).toBe(true);
      await instance.drainBackgroundWorkForTest();
      expect([(await test.row("first")).status, (await test.row("second")).status]).toEqual(["queued", "queued"]);
      expect(await instance.getAlarmForTest()).toBeGreaterThan(Date.now() + 5_000);

      await place(channel, overlay, item(first, false));
      // Nobody but the route has planned this alarm.
      expect(await instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
      expect(await runDurableObjectAlarm(test.stub)).toBe(true);
      await instance.drainBackgroundWorkForTest();
      expect([(await test.row("first")).status, (await test.render("first")).reason]).toEqual(["expired", "no_scene"]);
      if (page === null) {
        // With one scene the first alert only waits as long as no page is open at all.
        expect((await test.row("second")).status).toBe("queued");
        const opened = await test.open(test.main);
        expect(await runDurableObjectAlarm(test.stub)).toBe(true);
        await test.settle(opened);
        expect(alertsOf(opened)).toHaveLength(1);
      } else {
        await test.settle(page);
        expect(alertsOf(page)).toHaveLength(1);
      }
      expect((await test.row("second")).status).toBe("playing");
      await instance.suppressAlarmsForTest(true);
    });
});
