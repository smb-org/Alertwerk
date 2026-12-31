import { env, evictDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { testActor } from "./actor";
import { addChannel, call, lastSeq, manageChannels, remove, check, sql, type Channel, type Json } from "./restore-fixtures";
import { raiseToSchema19, SCHEMA_19_STATEMENTS } from "./schema-19";
import { exported, exportOf, importInto, newWidget, show, widgets, withoutReconciliation } from "./widget-fixtures";

// Migration 19 against the contract of the fallback state, and the rows of `widget_live_overlay` over a run of a widget.

manageChannels();
withoutReconciliation();

const NEW_TABLES = ["overlay", "overlay_alert", "widget_live_overlay"];

const version = async (channel: Channel): Promise<unknown> =>
  (await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'"))[0]!.value;
const migrate = (channel: Channel): Promise<unknown> => channel.rpc.runMigrationsForTest!(false);
const live = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_live ORDER BY widget_id");
const rowsPerScene = (channel: Channel): Promise<Json[]> =>
  sql(channel, "SELECT * FROM widget_live_overlay ORDER BY widget_id, overlay");
/** One row in `main` for every run, and no row without one. */
const expected = (runs: Json[]): Json[] =>
  runs.map(({ widget_id, shown_at }) => ({ widget_id, overlay: "main", shown_at, run_at: shown_at }));

const schemaOfScenes = async (channel: Channel): Promise<Json[]> =>
  (await sql(channel, `SELECT type, name, tbl_name, sql FROM sqlite_master
    WHERE tbl_name IN ('overlay', 'overlay_alert', 'widget_live_overlay') ORDER BY type, name`))
    .map((row) => ({ ...row, sql: row.sql === null ? null : String(row.sql).replace(/\s+/g, " ").trim() }));

/** Every table that was there before migration 19, without the stored version. */
async function otherTables(channel: Channel): Promise<Record<string, Json[]>> {
  const names = (await sql(channel, `SELECT name FROM sqlite_master WHERE type = 'table'
    AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`))
    .map((row) => row.name as string).filter((name) => !NEW_TABLES.includes(name));
  const result: Record<string, Json[]> = {};
  for (const name of names) {
    result[name] = (await sql(channel, `SELECT * FROM ${name} ORDER BY 1, 2`)).filter((row) => row.key !== "schema_version")
      // Added by migration 20.
      .map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => column !== "volume" && column !== "loudness")));
  }
  return result;
}

const shownWidget = async (channel: Channel): Promise<Json> => {
  const widget = await newWidget(channel);
  await show(channel, widget);
  return widget;
};

describe("Migration 19", () => {
  it("Migration 19 ergibt genau den Vertrag aus dem Rückfallstand", async () => {
    const fresh = await addChannel();
    const freshSchema = await schemaOfScenes(fresh);
    expect(await version(fresh)).toBe("22");

    const reference = await addChannel();
    await reference.rpc.prepareSchema18ForTest!();
    expect(await schemaOfScenes(reference)).toEqual([]);
    await raiseToSchema19(env.CHANNEL.getByName(reference.id));
    const contract = await schemaOfScenes(reference);
    expect(contract.filter((row) => row.sql !== null)).toHaveLength(SCHEMA_19_STATEMENTS.length);

    const migrated = await addChannel();
    await migrated.rpc.prepareSchema18ForTest!();
    await migrate(migrated);
    expect(await version(migrated)).toBe("22");
    expect(await schemaOfScenes(migrated)).toEqual(contract);
    expect(freshSchema).toEqual(contract);
  });

  it("trägt laufende Widgets in main ein und fasst sonst nichts an", async () => {
    const channel = await addChannel();
    const shown = await shownWidget(channel);
    await call(channel, "POST", "/widgets", { kind: "text_image", name: "Bild" });
    await channel.rpc.prepareSchema18ForTest!();
    const before = await otherTables(channel);

    await migrate(channel);
    expect(await otherTables(channel)).toEqual(before);
    const runs = await live(channel);
    expect(runs.map((run) => run.widget_id)).toEqual([shown.id]);
    expect(await rowsPerScene(channel)).toEqual(expected(runs));
    expect(await sql(channel, "SELECT * FROM overlay")).toEqual([]);
    // Migration 22, which follows in the same start: every alert lies in the first scene.
    const alerts = await sql(channel, "SELECT record_id FROM alert ORDER BY record_id");
    expect(alerts).not.toEqual([]);
    expect(await sql(channel, "SELECT * FROM overlay_alert ORDER BY alert_record_id")).toEqual(alerts.map(({ record_id }) =>
      ({ overlay: "main", alert_record_id: record_id, x: null, y: null, sw: null, on: 1 })));
  });

  it.each([["ohne Widgets", false], ["mit laufendem Widget", true]])(
    "geht beim Start durch und tut beim zweiten nichts mehr, %s", async (_name, isShown) => {
      const channel = await addChannel();
      if (isShown) await shownWidget(channel);
      await channel.rpc.prepareSchema18ForTest!();
      const stored = async (): Promise<unknown[]> =>
        [await version(channel), await schemaOfScenes(channel), await rowsPerScene(channel)];

      await evictDurableObject(env.CHANNEL.getByName(channel.id));
      await channel.rpc.suppressAlarmsForTest!(true);
      const first = await stored();
      expect(first[0]).toBe("22");
      expect(await rowsPerScene(channel)).toEqual(expected(await live(channel)));
      expect(await rowsPerScene(channel)).toHaveLength(isShown ? 1 : 0);

      await evictDurableObject(env.CHANNEL.getByName(channel.id));
      await channel.rpc.suppressAlarmsForTest!(true);
      expect(await stored()).toEqual(first);
    });
});

/** Every way that ends a run of a shown widget, apart from taking its creation back. */
const ENDINGS: ReadonlyArray<[string, (channel: Channel, widget: Json) => Promise<unknown>]> = [
  ["Ausblenden", (channel, widget) => call(channel, "POST", `/widgets/${String(widget.id)}/hide`)],
  ["Frist", async (channel) => {
    await sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now() - 1);
    await channel.rpc.suppressAlarmsForTest!(false);
    await channel.rpc.runAlarmForTest!();
    await channel.rpc.suppressAlarmsForTest!(true);
  }],
  ["Sperren des Kanals", (channel) => channel.rpc.setSuspended!(true, channel.id, testActor)],
  ["Löschen des Widgets", (channel, widget) => remove(channel, "/widgets", widget)],
  ["Import", async (channel) => expect((await importInto(channel, await exportOf(channel))).status).toBe(200)]
];

describe("Zeilen je Szene", () => {
  it.each(ENDINGS)("hinterlässt nach keinem Weg Zeilen ohne Lauf: %s", async (_name, end) => {
    const channel = await addChannel();
    const widget = await shownWidget(channel);
    expect(await rowsPerScene(channel)).toEqual(expected(await live(channel)));
    expect(await rowsPerScene(channel)).toHaveLength(1);

    await end(channel, widget);
    expect(await live(channel)).toEqual([]);
    expect(await rowsPerScene(channel)).toEqual([]);
  });

  // Only what an import created can be taken back.
  it("hinterlässt nach keinem Weg Zeilen ohne Lauf: Zurücknehmen des Anlegens", async () => {
    const channel = await addChannel();
    expect((await importInto(channel, { ...await exportOf(channel), widgets: [exported()] })).status).toBe(200);
    const seq = await lastSeq(channel);
    const [widget] = await widgets(channel);
    await show(channel, widget!);
    expect(await rowsPerScene(channel)).toHaveLength(1);

    const without = { remove_imported: [{ seq }] };
    const plan = await check(channel, [seq], without);
    expect(plan.applicable, JSON.stringify(plan)).toBe(true);
    await call(channel, "POST", "/changes/restore", { seqs: [seq], ...without, plan_id: plan.plan_id });
    expect(await widgets(channel)).toEqual([]);
    expect(await live(channel)).toEqual([]);
    expect(await rowsPerScene(channel)).toEqual([]);
  });

  it("lässt bei erneutem Einblenden den Lauf und seine Zeile stehen", async () => {
    const channel = await addChannel();
    const widget = await shownWidget(channel);
    const [first] = await live(channel);
    vi.spyOn(Date, "now").mockReturnValue((first!.shown_at as number) + 1_000);
    await show(channel, widget);
    expect(await live(channel)).toEqual([first]);
    expect(await rowsPerScene(channel)).toEqual(expected([first!]));
  });

  it.each([["vorgestellter", 60 * 60_000], ["zurückgestellter", -60 * 60_000]])(
    "nach einem Rückfall und zurück, mit %s Uhr", async (_name, shift) => {
      const channel = await addChannel();
      const widget = await shownWidget(channel);
      const old = await rowsPerScene(channel);
      // The fallback state shows the widget anew and knows nothing of the rows per scene.
      await sql(channel, `INSERT OR REPLACE INTO widget_live (widget_id, shown_at, hide_at, saved_at, data)
        SELECT widget_id, shown_at + ?, hide_at + ?, saved_at + ?, data FROM widget_live`, shift, shift, shift);
      await evictDurableObject(env.CHANNEL.getByName(channel.id));
      await channel.rpc.suppressAlarmsForTest!(true);
      expect(await version(channel)).toBe("22");
      expect(await rowsPerScene(channel)).toEqual(old);
      expect(old[0]!.run_at).not.toBe((await live(channel))[0]!.shown_at);

      await channel.rpc.setEventSubSyncStatus!({ status: "skipped_local" });
      await show(channel, widget);
      const runs = await live(channel);
      expect(runs).toHaveLength(1);
      expect(await rowsPerScene(channel)).toEqual(expected(runs));
    });
});
