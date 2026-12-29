import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { ChangeLogError } from "../../src/channel/changes/record";
import { readElementState } from "../../src/channel/changes/state";
import { readOverlay, readOverlays } from "../../src/channel/overlays/read";
import {
  createOverlay, deleteOverlay, rotateOverlayLink, updateOverlay, type OverlayStoreContext, type StoredOverlay
} from "../../src/channel/overlays/store";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { isLinkId } from "../../src/crypto";
import { OVERLAY_LIMIT } from "../../src/shared/overlays";
import { testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { STORED_SETTINGS } from "./widget-fixtures";

// The functions behind the routes for scenes: what they store, what they refuse, and their one entry in the history.

type Row = Record<string, SqlStorageValue>;

const NOW = Date.UTC(2026, 11, 29);
const SIZE = { w: 1_080, h: 1_920 };
const stubs = new Set<ChannelAlarmStub>();

afterEach(async () => { await cleanupWorkerTestEnvironment(stubs, new Set(), new Set()); });

/** Runs `check` with the context of the routes, in a new active channel without its own alerts and rules. */
async function inChannel(check: (ctx: OverlayStoreContext) => void): Promise<void> {
  const id = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(id);
  stubs.add(stub as unknown as ChannelAlarmStub);
  const rpc = stub as unknown as { activate(id: string): Promise<unknown>; suppressAlarmsForTest(on: boolean): Promise<void> };
  await rpc.activate(id);
  await rpc.suppressAlarmsForTest(true);
  await runInDurableObject(stub, (instance: unknown, { storage }: DurableObjectState) => {
    for (const table of ["rule", "alert", "change_entry", "change_element"]) storage.sql.exec(`DELETE FROM ${table}`);
    check((instance as { widgetContext(): OverlayStoreContext }).widgetContext());
  });
}

const rows = (ctx: OverlayStoreContext, query: string, ...bindings: SqlStorageValue[]): Row[] => ctx.sql.exec(query, ...bindings).toArray();
const TABLES = ["overlay", "overlay_alert", "alert", "widget", "widget_place", "widget_live", "widget_live_overlay", "kv", "change_entry",
  "change_element"];
/** Everything a write could have changed. */
const snapshot = (ctx: OverlayStoreContext): Row[][] => TABLES.map((table) => rows(ctx, `SELECT * FROM ${table} ORDER BY 1, 2`));

/** All entries, each with its elements in the order they were written. */
const entries = (ctx: OverlayStoreContext): Array<Record<string, unknown>> => rows(ctx, "SELECT seq, action, actor_id FROM change_entry ORDER BY seq")
  .map(({ seq, ...entry }) => ({ ...entry, elements: rows(ctx, `SELECT element_kind AS kind, element_key AS key, element_name AS name, summary,
      before, after_print FROM change_element WHERE seq = ? ORDER BY id`, seq!).map((element) => ({ ...element,
    summary: JSON.parse(String(element.summary)) as unknown, before: JSON.parse(String(element.before)) as unknown })) }));
const forgetEntries = (ctx: OverlayStoreContext): void => {
  rows(ctx, "DELETE FROM change_entry");
  rows(ctx, "DELETE FROM change_element");
};

function added(ctx: OverlayStoreContext, name = "IRL", more: { w?: number; h?: number; copy_of?: string } = {}): StoredOverlay {
  const result = createOverlay(ctx, { name, ...SIZE, ...more }, testActor, NOW);
  if (!result.ok) throw new Error(result.error);
  return result.overlay;
}
const identity = ({ key, revision }: StoredOverlay) => ({ expected_revision: revision, expected_record_id: key });
const invalid = (...fields: Array<[field: string, code: string]>) =>
  ({ ok: false, error: "validation_failed", status: 400, fields: fields.map(([field, code]) => ({ field, code })) });

function addAlert(ctx: OverlayStoreContext, recordId: string, frame?: unknown): void {
  ctx.sql.exec("INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)", recordId,
    JSON.stringify({ v: 2, layers: [], ...(frame === undefined ? {} : { frame }) }), NOW, recordId);
}
const switchAlert = (ctx: OverlayStoreContext, overlay: string, recordId: string, on: number,
  [x, y, sw]: Array<number | null> = [null, null, null]): void => {
  ctx.sql.exec(`INSERT INTO overlay_alert (overlay, alert_record_id, x, y, sw, "on") VALUES (?, ?, ?, ?, ?, ?)`,
    overlay, recordId, x!, y!, sw!, on);
};
/** A widget with a place in these scenes. */
function addWidget(ctx: OverlayStoreContext, id: number, overlays: string[]): void {
  ctx.sql.exec("INSERT INTO widget (id, record_id, kind, name, settings, revision, updated_at) VALUES (?, ?, 'hot_words', ?, ?, 4, 1)",
    id, `widget-${String(id)}`, `Widget ${String(id)}`, STORED_SETTINGS);
  for (const overlay of overlays) {
    ctx.sql.exec("INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, ?, 5.5, 29)", id, overlay, id);
  }
}
/** Shown in these scenes since `NOW`. */
function showWidget(ctx: OverlayStoreContext, id: number, overlays: string[]): void {
  ctx.sql.exec("INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at, data) VALUES (?, ?, ?, ?, '{}')", id, NOW, NOW + 60_000, NOW);
  for (const overlay of overlays) {
    ctx.sql.exec("INSERT INTO widget_live_overlay (widget_id, overlay, shown_at, run_at) VALUES (?, ?, ?, ?)", id, overlay, NOW, NOW);
  }
}
const placesOf = (ctx: OverlayStoreContext, overlay: string): Row[] =>
  rows(ctx, `SELECT alert_record_id AS alert, x, y, sw, "on" FROM overlay_alert WHERE overlay = ? ORDER BY alert_record_id`, overlay);

describe("Szene anlegen", () => {
  it("schreibt eine leere Szene mit eigener Kennung und einen Eintrag", async () => {
    await inChannel((ctx) => {
      addAlert(ctx, "tanz");
      const overlay = added(ctx, "  IRL ");
      expect(overlay).toEqual({ key: expect.any(String), name: "IRL", ...SIZE, linkId: expect.any(String), revision: 1 });
      expect(isLinkId(overlay.linkId)).toBe(true);
      expect(readOverlays(ctx).map(({ key }) => key)).toEqual(["main", overlay.key]);
      expect(placesOf(ctx, overlay.key)).toEqual([]);
      expect(entries(ctx)).toEqual([{ action: "create", actor_id: testActor.id, elements: [{ kind: "overlay", key: overlay.key,
        name: "IRL", summary: {}, before: null, after_print: readElementState(ctx, "overlay", overlay.key)!.print }] }]);
      expect(added(ctx, "Gaming").linkId).not.toBe(overlay.linkId);
    });
  });

  it("prüft Name und Größe, auch gegen den Namen der ersten Szene", async () => {
    await inChannel((ctx) => {
      added(ctx);
      const before = snapshot(ctx);
      const create = (input: Record<string, unknown>) => createOverlay(ctx, { name: "Neu", ...SIZE, ...input }, testActor, NOW);
      for (const name of [undefined, 5, "", "   ", "x".repeat(41)]) expect(create({ name })).toEqual(invalid(["name", "text"]));
      for (const name of ["IRL", " IRL", "Hauptszene"]) expect(create({ name })).toEqual(invalid(["name", "duplicate"]));
      for (const w of [undefined, "800", 199, 4_097, 800.5]) expect(create({ w })).toEqual(invalid(["w", "range"]));
      expect(create({ name: "", w: 0, h: 0 })).toEqual(invalid(["name", "text"], ["w", "range"], ["h", "range"]));
      expect(snapshot(ctx)).toEqual(before);
      expect(create({ name: "x".repeat(40), w: 200, h: 4_096 }).ok).toBe(true);
    });
  });

  it("lehnt die 21. Szene ab; eine unbekannte Zeile zählt nicht", async () => {
    await inChannel((ctx) => {
      ctx.sql.exec("INSERT INTO overlay (record_id, name, w, h, link_id, updated_at) VALUES (?, 'Unbekannt', 800, 600, 'x', 1)", "x".repeat(41));
      for (let index = 2; index <= OVERLAY_LIMIT; index += 1) added(ctx, `Szene ${String(index)}`);
      const before = snapshot(ctx);
      expect(createOverlay(ctx, { name: "Zu viel", ...SIZE }, testActor, NOW)).toEqual({ ok: false, error: "overlay_limit", status: 409 });
      // Its name would break the table all the same.
      expect(createOverlay(ctx, { name: "Unbekannt", ...SIZE }, testActor, NOW)).toEqual(invalid(["name", "duplicate"]));
      expect(snapshot(ctx)).toEqual(before);
    });
  });
});

describe("Szene kopieren", () => {
  it("der ersten: eingeschaltete Alerts mit ihrem Rahmen als Platz, alle Widgets, nichts eingeblendet", async () => {
    await inChannel((ctx) => {
      addAlert(ctx, "a-rahmen", { x: 10, y: -5.5, sw: 40, w: 800, h: 600 });
      addAlert(ctx, "b-ohne");
      addAlert(ctx, "c-aus", { x: 1, y: 2, sw: 3, w: 800, h: 600 });
      addAlert(ctx, "d-kaputt");
      ctx.sql.exec("UPDATE alert SET doc = '{' WHERE record_id = 'd-kaputt'");
      switchAlert(ctx, "main", "c-aus", 0);
      switchAlert(ctx, "main", "geloescht", 1);
      addWidget(ctx, 1, ["main"]);
      addWidget(ctx, 2, ["anderswo"]);
      showWidget(ctx, 1, ["main"]);
      const records = [rows(ctx, "SELECT * FROM alert"), rows(ctx, "SELECT * FROM widget")];

      const { key } = added(ctx, "Kopie", { copy_of: "main" });
      expect(placesOf(ctx, key)).toEqual([{ alert: "a-rahmen", x: 10, y: -5.5, sw: 40, on: 1 }, { alert: "b-ohne", x: 0, y: 0, sw: 100, on: 1 },
        { alert: "d-kaputt", x: 0, y: 0, sw: 100, on: 1 }]);
      expect(rows(ctx, "SELECT widget_id, x, y, sw FROM widget_place WHERE overlay = ?", key)).toEqual([{ widget_id: 1, x: 1, y: 5.5, sw: 29 }]);
      expect(rows(ctx, "SELECT overlay FROM widget_live_overlay")).toEqual([{ overlay: "main" }]);
      // Also no revision: whoever has one of them open can go on.
      expect([rows(ctx, "SELECT * FROM alert"), rows(ctx, "SELECT * FROM widget")]).toEqual(records);

      const all = entries(ctx);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ action: "create", elements: [
        { kind: "overlay", key, name: "Kopie", before: null },
        { kind: "alert", key: "a-rahmen", summary: { fields: ["places"] }, before: { places: [] } },
        { kind: "alert", key: "b-ohne", summary: { fields: ["places"] } },
        { kind: "alert", key: "d-kaputt", summary: { fields: ["places"] } },
        { kind: "widget", key: "widget-1", summary: { fields: ["places"] }, before: { places: [["main", 1, 5.5, 29]] } }] });
      expect(all[0]!.elements).toHaveLength(5);
    });
  });

  it("einer weiteren: nur, was dort an ist, am Platz von dort", async () => {
    await inChannel((ctx) => {
      const irl = added(ctx);
      for (const recordId of ["a", "b", "c", "d"]) addAlert(ctx, recordId, { x: 1, y: 2, sw: 3, w: 800, h: 600 });
      switchAlert(ctx, irl.key, "a", 1, [50, 60.5, 20]);
      switchAlert(ctx, irl.key, "b", 1);
      switchAlert(ctx, irl.key, "c", 0, [7, 8, 9]);
      addWidget(ctx, 1, ["main", irl.key]);
      const { key, linkId } = added(ctx, "Kopie", { copy_of: irl.key, w: 640, h: 480 });
      expect(readOverlay(ctx, key)).toEqual({ key, name: "Kopie", w: 640, h: 480, linkId });
      expect(linkId).not.toBe(irl.linkId);
      expect(placesOf(ctx, key)).toEqual([{ alert: "a", x: 50, y: 60.5, sw: 20, on: 1 }, { alert: "b", x: 1, y: 2, sw: 3, on: 1 }]);
      expect(rows(ctx, "SELECT overlay FROM widget_place WHERE widget_id = 1")).toHaveLength(3);
    });
  });

  it("mit 100 Alerts und 20 Widgets ergibt einen Eintrag mit 121 Elementen", async () => {
    await inChannel((ctx) => {
      for (let index = 0; index < 100; index += 1) addAlert(ctx, `alert-${String(index)}`, { x: index / 2, y: 0, sw: 50, w: 800, h: 600 });
      for (let id = 1; id <= 20; id += 1) addWidget(ctx, id, ["main"]);
      const { key } = added(ctx, "Kopie", { copy_of: "main" });
      expect(placesOf(ctx, key)).toHaveLength(100);
      expect(rows(ctx, "SELECT 1 FROM widget_place WHERE overlay = ?", key)).toHaveLength(20);
      expect(rows(ctx, `SELECT seq, COUNT(*) AS elements, COUNT(before) AS states FROM change_element GROUP BY seq`))
        .toEqual([{ seq: expect.any(Number), elements: 121, states: 120 }]);
    });
  });

  it("einer unbekannten Szene schlägt fehl", async () => {
    await inChannel((ctx) => {
      const before = snapshot(ctx);
      for (const copyOf of ["unbekannt", "", 5, ["main"]]) {
        expect(createOverlay(ctx, { name: "Kopie", ...SIZE, copy_of: copyOf }, testActor, NOW))
          .toEqual({ ok: false, error: "overlay_not_found", status: 404 });
      }
      expect(snapshot(ctx)).toEqual(before);
    });
  });
});

describe("Szene ändern", () => {
  it("speichert Name und Größe mit einem Eintrag, ohne Adresse und Plätze anzufassen", async () => {
    await inChannel((ctx) => {
      const irl = added(ctx);
      addAlert(ctx, "tanz");
      switchAlert(ctx, irl.key, "tanz", 1, [5, 6, 7]);
      forgetEntries(ctx);
      const places = placesOf(ctx, irl.key);
      const changed = updateOverlay(ctx, irl.key, { name: "Unterwegs", w: 720, h: 1_920, ...identity(irl) }, testActor, NOW + 1);
      expect(changed).toEqual({ ok: true, overlay: { ...irl, name: "Unterwegs", w: 720, revision: 2 }, resized: true });
      expect(placesOf(ctx, irl.key)).toEqual(places);
      expect(entries(ctx)).toEqual([{ action: "update", actor_id: testActor.id, elements: [{ kind: "overlay", key: irl.key, name: "IRL",
        summary: { fields: ["name", "w"], name: "Unterwegs" }, after_print: expect.any(String),
        before: { id: 1, record_id: irl.key, name: "IRL", ...SIZE, revision: 1, updated_at: NOW } }] }]);
      // Its own name is not taken, and without a new size no page has to be told.
      expect(updateOverlay(ctx, irl.key, { name: "Unterwegs", expected_revision: 2, expected_record_id: irl.key }, testActor, NOW))
        .toMatchObject({ ok: true, resized: false, overlay: { w: 720, revision: 3 } });
    });
  });

  it("ruft für eine neue Größe der Szene von Topfi in der Transaktion zurück, sonst nicht", async () => {
    await inChannel((ctx) => {
      const [irl, gaming] = [added(ctx), added(ctx, "Gaming")];
      ctx.writeKv("topfi", JSON.stringify({ overlay: irl.key }));
      let calls = 0;
      const bump = (): void => { calls += 1; };
      const before = snapshot(ctx);
      expect(() => updateOverlay(ctx, irl.key, { w: 720, ...identity(irl) }, testActor, NOW, () => { throw new Error("nein"); }))
        .toThrow("nein");
      expect(snapshot(ctx)).toEqual(before);
      updateOverlay(ctx, gaming.key, { w: 720, ...identity(gaming) }, testActor, NOW, bump);
      updateOverlay(ctx, irl.key, { name: "Unterwegs", ...identity(irl) }, testActor, NOW, bump);
      expect(calls).toBe(0);
      updateOverlay(ctx, irl.key, { w: 720, expected_revision: 2, expected_record_id: irl.key }, testActor, NOW, bump);
      expect(calls).toBe(1);
    });
  });

  it("lehnt Unbekanntes, Veraltetes und Ungültiges ab, ohne etwas zu ändern", async () => {
    await inChannel((ctx) => {
      const irl = added(ctx);
      added(ctx, "Gaming");
      const before = snapshot(ctx);
      const update = (patch: Record<string, unknown>, key = irl.key) => updateOverlay(ctx, key, { ...identity(irl), ...patch }, testActor, NOW);
      expect(update({ name: "Neu" }, "unbekannt")).toEqual({ ok: false, error: "overlay_not_found", status: 404 });
      expect(update({ expected_revision: undefined })).toEqual({ ok: false, error: "invalid_expected_revision", status: 400 });
      expect(update({ expected_revision: 7 })).toEqual({ ok: false, error: "revision_conflict", status: 409, revision: 1 });
      expect(update({ expected_record_id: "anders" }))
        .toEqual({ ok: false, error: "record_identity_conflict", status: 409, revision: 1, record_id: irl.key });
      expect(update({ name: "Gaming" })).toEqual(invalid(["name", "duplicate"]));
      expect(update({ name: "Hauptszene", h: 5 })).toEqual(invalid(["name", "duplicate"], ["h", "range"]));
      expect(snapshot(ctx)).toEqual(before);
    });
  });

  it("der ersten nimmt nur den Namen, auch er steht im Verlauf", async () => {
    await inChannel((ctx) => {
      added(ctx);
      forgetEntries(ctx);
      const rename = (patch: Record<string, unknown>) =>
        updateOverlay(ctx, "main", { expected_revision: undefined, expected_record_id: undefined, ...patch }, testActor, NOW);
      expect(rename({ name: "IRL" })).toEqual(invalid(["name", "duplicate"]));
      expect(rename({ name: "Stream", w: 800 })).toEqual(invalid(["w", "unknown_key"]));
      expect(entries(ctx)).toEqual([]);
      expect(rename({ name: " Stream " })).toEqual({ ok: true, resized: false,
        overlay: { key: "main", name: "Stream", w: 1_920, h: 1_080, linkId: null, revision: null } });
      expect(ctx.readKv("overlay_main_name")).toBe("Stream");
      expect(entries(ctx)).toEqual([{ action: "update", actor_id: testActor.id, elements: [{ kind: "overlay", key: "main",
        name: "Hauptszene", summary: { fields: ["name"], name: "Stream" }, before: { record_id: "main", name: "Hauptszene" },
        after_print: expect.any(String) }] }]);
      // The name it had before is free now, the new one is not.
      expect(added(ctx, "Hauptszene").name).toBe("Hauptszene");
      expect(createOverlay(ctx, { name: "Stream", ...SIZE }, testActor, NOW)).toEqual(invalid(["name", "duplicate"]));
      expect(rename({ name: "Stream" }).ok).toBe(true);
    });
  });
});

describe("Neue Adresse", () => {
  it("tauscht nur die Kennung und schreibt einen Eintrag der Art link", async () => {
    await inChannel((ctx) => {
      const [irl, gaming] = [added(ctx), added(ctx, "Gaming")];
      forgetEntries(ctx);
      const print = readElementState(ctx, "overlay", irl.key)!.print;
      const rotated = rotateOverlayLink(ctx, irl.key, testActor, NOW);
      expect(rotated).toEqual({ ok: true, overlay: { ...irl, linkId: expect.any(String) } });
      const { linkId } = readOverlay(ctx, irl.key)!;
      expect(isLinkId(linkId)).toBe(true);
      expect(linkId).not.toBe(irl.linkId);
      expect(readOverlay(ctx, gaming.key)!.linkId).toBe(gaming.linkId);
      expect(readElementState(ctx, "overlay", irl.key)!.print).toBe(print);
      expect(entries(ctx)).toEqual([{ action: "rotate", actor_id: testActor.id, elements: [
        { kind: "link", key: irl.key, name: "IRL", summary: {}, before: null, after_print: null }] }]);
    });
  });

  it("gibt es hier nicht für die erste oder eine unbekannte Szene", async () => {
    await inChannel((ctx) => {
      const before = snapshot(ctx);
      for (const key of ["main", "unbekannt"]) {
        expect(rotateOverlayLink(ctx, key, testActor, NOW)).toEqual({ ok: false, error: "overlay_not_found", status: 404 });
      }
      expect(snapshot(ctx)).toEqual(before);
    });
  });
});

describe("Szene löschen", () => {
  it("nimmt nur ihre Zeile weg und blendet Widgets dort aus", async () => {
    await inChannel((ctx) => {
      const [irl, gaming] = [added(ctx), added(ctx, "Gaming")];
      addAlert(ctx, "tanz");
      switchAlert(ctx, irl.key, "tanz", 1, [5, 6, 7]);
      addWidget(ctx, 1, ["main", irl.key]);
      addWidget(ctx, 2, [irl.key]);
      addWidget(ctx, 3, [irl.key, gaming.key]);
      showWidget(ctx, 1, ["main", irl.key]);
      showWidget(ctx, 2, [irl.key]);
      showWidget(ctx, 3, [gaming.key]);
      forgetEntries(ctx);
      const places = [placesOf(ctx, irl.key), rows(ctx, "SELECT * FROM widget_place")];
      const prints = (): string[] => [readElementState(ctx, "alert", "tanz")!.print,
        ...[1, 2, 3].map((id) => readElementState(ctx, "widget", `widget-${String(id)}`)!.print)];
      const before = prints();

      expect(deleteOverlay(ctx, irl.key, identity(irl), testActor, NOW)).toEqual({ ok: true, overlay: irl, hidden: true });
      expect(readOverlays(ctx).map(({ key }) => key)).toEqual(["main", gaming.key]);
      expect([placesOf(ctx, irl.key), rows(ctx, "SELECT * FROM widget_place")]).toEqual(places);
      expect(prints()).toEqual(before);
      // Widget 2 was shown nowhere else, so its run is over; the others go on.
      expect(rows(ctx, "SELECT widget_id FROM widget_live ORDER BY widget_id")).toEqual([{ widget_id: 1 }, { widget_id: 3 }]);
      expect(rows(ctx, "SELECT widget_id, overlay FROM widget_live_overlay ORDER BY widget_id"))
        .toEqual([{ widget_id: 1, overlay: "main" }, { widget_id: 3, overlay: gaming.key }]);
      expect(entries(ctx)).toEqual([{ action: "delete", actor_id: testActor.id, elements: [{ kind: "overlay", key: irl.key, name: "IRL",
        summary: {}, after_print: null, before: { id: 1, record_id: irl.key, name: "IRL", ...SIZE, revision: 1, updated_at: NOW } }] }]);

      expect(deleteOverlay(ctx, gaming.key, identity(gaming), testActor, NOW)).toMatchObject({ ok: true, hidden: true });
      expect(deleteOverlay(ctx, gaming.key, identity(gaming), testActor, NOW)).toEqual({ ok: false, error: "overlay_not_found", status: 404 });
      // The name is free again.
      const again = added(ctx);
      expect(again.key).not.toBe(irl.key);
      expect(deleteOverlay(ctx, again.key, identity(again), testActor, NOW)).toMatchObject({ ok: true, hidden: false });
    });
  });

  it("merkt sich die Revision, damit eine zurückgeholte Szene eine höhere bekommt", async () => {
    await inChannel((ctx) => {
      const { key } = added(ctx);
      ctx.sql.exec("UPDATE overlay SET revision = 9");
      deleteOverlay(ctx, key, { expected_revision: 9, expected_record_id: key }, testActor, NOW);
      expect(Number(ctx.readKv("revision_high_water"))).toBeGreaterThanOrEqual(9);
    });
  });

  it("lehnt die erste, die von Topfi und eine veraltete ab", async () => {
    await inChannel((ctx) => {
      const irl = added(ctx);
      ctx.writeKv("topfi", JSON.stringify({ enabled: false, overlay: irl.key }));
      const before = snapshot(ctx);
      const remove = (key: string, expected: Record<string, unknown> = {}) =>
        deleteOverlay(ctx, key, { ...identity(irl), ...expected }, testActor, NOW);
      expect(remove("main")).toEqual({ ok: false, error: "overlay_required", status: 409 });
      expect(remove("unbekannt")).toEqual({ ok: false, error: "overlay_not_found", status: 404 });
      expect(remove(irl.key, { expected_revision: 2 })).toMatchObject({ error: "revision_conflict" });
      expect(remove(irl.key, { expected_record_id: "anders" })).toMatchObject({ error: "record_identity_conflict" });
      expect(remove(irl.key)).toEqual({ ok: false, error: "topfi_inside", status: 409 });
      expect(snapshot(ctx)).toEqual(before);
      // After a rollback nothing of the configuration may be deleted.
      ctx.writeKv("schema_version", String(SCHEMA_VERSION + 1));
      ctx.writeKv("topfi", "null");
      expect(remove(irl.key)).toEqual({ ok: false, error: "delete_locked", status: 503 });
      expect(readOverlay(ctx, irl.key)).not.toBeNull();
    });
  });
});

describe("Verlauf nicht möglich", () => {
  it("ein voller lässt beim Löschen alles unverändert", async () => {
    await inChannel((ctx) => {
      const irl = added(ctx);
      addWidget(ctx, 1, [irl.key]);
      showWidget(ctx, 1, [irl.key]);
      const before = snapshot(ctx);
      expect(() => deleteOverlay({ ...ctx, stateLimitBytes: 10 }, irl.key, identity(irl), testActor, NOW))
        .toThrow(expect.objectContaining({ name: "ChangeLogError", code: "change_history_full" }) as Error);
      expect(snapshot(ctx)).toEqual(before);
    });
  });

  it("scheitert das Aufzeichnen, bleibt bei jeder Funktion alles unverändert", async () => {
    await inChannel((ctx) => {
      const irl = added(ctx);
      addAlert(ctx, "tanz");
      addWidget(ctx, 1, ["main"]);
      ctx.sql.exec("CREATE TRIGGER no_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'no'); END");
      const before = snapshot(ctx);
      for (const change of [
        () => createOverlay(ctx, { name: "Kopie", ...SIZE, copy_of: "main" }, testActor, NOW),
        () => updateOverlay(ctx, irl.key, { name: "Neu", ...identity(irl) }, testActor, NOW),
        () => updateOverlay(ctx, "main", { name: "Neu", ...identity(irl) }, testActor, NOW),
        () => rotateOverlayLink(ctx, irl.key, testActor, NOW),
        () => deleteOverlay(ctx, irl.key, identity(irl), testActor, NOW)
      ]) {
        expect(change).toThrow(ChangeLogError);
        expect(snapshot(ctx)).toEqual(before);
      }
    });
  });
});
