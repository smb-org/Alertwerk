import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { actorHeaders } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface ChannelRpc {
  fetch(request: Request): Promise<Response>;
  activate(channelId: string): Promise<unknown>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  prepareSchema16ForTest(): Promise<void>;
  prepareSchema17ForTest(): Promise<void>;
  runMigrationsForTest(scheduleAuxReconcile: boolean): Promise<void>;
}

type Row = Record<string, SqlStorageValue>;
interface TableSchema { sql: string; columns: Row[]; foreignKeys: Row[]; indexes: Record<string, unknown> }

const stubs = new Set<ChannelAlarmStub>();

function channelStub(id: string): ChannelRpc {
  const stub = env.CHANNEL.getByName(id);
  stubs.add(stub as unknown as ChannelAlarmStub);
  return stub as unknown as ChannelRpc;
}

async function addChannel(): Promise<string> {
  const id = uniqueTwitchId();
  await channelStub(id).activate(id);
  await channelStub(id).suppressAlarmsForTest(true);
  return id;
}

function sql(id: string, query: string, ...bindings: SqlStorageValue[]): Promise<Row[]> {
  return runInDurableObject(env.CHANNEL.getByName(id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());
}

const schemaVersion = async (id: string): Promise<unknown> =>
  (await sql(id, "SELECT value FROM kv WHERE key = 'schema_version'"))[0]?.value;

/**
 * Every table with its columns (order, type, NOT NULL, default, primary key), foreign keys and indexes, plus the
 * statements themselves: only they show AUTOINCREMENT and the condition of a partial index.
 */
function schemaOf(id: string): Promise<Record<string, TableSchema>> {
  return runInDurableObject(env.CHANNEL.getByName(id), (_instance: unknown, state: DurableObjectState) => {
    const rows = (query: string): Row[] => state.storage.sql.exec(query).toArray();
    const normalized = (statement: SqlStorageValue | undefined): string => String(statement).replace(/\s+/g, " ").trim();
    return Object.fromEntries(rows(`SELECT name, sql FROM sqlite_master WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`).map((table) => {
      const name = String(table.name);
      const statements = new Map(rows(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = '${name}'`)
        .map((index) => [index.name, index.sql === null ? null : normalized(index.sql)]));
      return [name, {
        sql: normalized(table.sql),
        columns: rows(`PRAGMA table_info(${name})`),
        foreignKeys: rows(`PRAGMA foreign_key_list(${name})`),
        indexes: Object.fromEntries(rows(`PRAGMA index_list(${name})`).map((index) => [String(index.name), {
          unique: index.unique, origin: index.origin, partial: index.partial, sql: statements.get(index.name!),
          columns: rows(`PRAGMA index_info(${String(index.name)})`).map((column) => column.name)
        }]))
      }];
    }));
  });
}

/** The fixed schema 17 knows nothing of the tables that migrations 18 and 19 add, nor of the columns of migrations 20 and 21. */
async function schemaWithoutWidgets(id: string): Promise<Record<string, TableSchema>> {
  const widgets = new Set(["widget", "widget_live", "widget_place", "overlay", "overlay_alert", "widget_live_overlay"]);
  return Object.fromEntries(Object.entries(await schemaOf(id)).filter(([name]) => !widgets.has(name))
    .map(([name, table]) => [name, name !== "media" ? table : { ...table, sql: table.sql.replace(", volume REAL, loudness TEXT", ""),
      columns: table.columns.filter((column) => column.name !== "volume" && column.name !== "loudness") }]));
}

const DATA_TABLES = ["alert", "rule", "user_list", "list_member", "counter", "media", "kv"] as const;

/** All configuration, without what the migration itself adds and what a start notes about its EventSub reconcile. */
async function configuration(id: string): Promise<Record<string, Row[]>> {
  const added = new Set(["trashed_at", "activation_state", "activation_revision", "activation_operation", "volume", "loudness"]);
  const result: Record<string, Row[]> = {};
  for (const table of DATA_TABLES) {
    const rows = await sql(id, `SELECT * FROM ${table} ORDER BY 1, 2`);
    result[table] = rows.filter((row) => !/^(schema_version$|eventsub_|migration10_)/.test(String(row.key)))
      .map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !added.has(column))));
  }
  return result;
}

async function addConfiguration(id: string): Promise<void> {
  const now = Date.now();
  await sql(id, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, trim_start_ms, trim_end_ms)
    VALUES (?, 'video', 'video/mp4', 4, 'Clip', ?, 100, 900)`, `c/${id}/media/clip`, now);
  await sql(id, `INSERT INTO alert (name, doc, updated_at, record_id, revision)
    SELECT 'Eigener Alert', doc, ?, 'eigener-alert', 4 FROM alert LIMIT 1`, now);
  await sql(id, `INSERT INTO rule (event_type, position, name, conditions, updated_at, record_id, revision)
    VALUES ('channel.cheer', 1, 'Eigene Regel', '{"v":1,"all":[]}', ?, 'eigene-regel', 3)`, now);
  await sql(id, "INSERT INTO user_list (name, record_id) VALUES ('Gäste', 'eigene-liste')");
  await sql(id, `INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
    SELECT 'gast', id, 'gast', 'Gast', ? FROM user_list WHERE name = 'Gäste'`, now);
  await sql(id, "INSERT INTO counter (name, label, value, updated_at) VALUES ('tode', 'Tode', 7, ?)", now);
}

afterEach(() => cleanupWorkerTestEnvironment(stubs, new Set(), new Set()));

describe("migration to schema 17", () => {
  it("creates exactly the schema of prepareSchema17ForTest", async () => {
    const migrated = await addChannel();
    const reference = await addChannel();
    for (const id of [migrated, reference]) await channelStub(id).prepareSchema16ForTest();
    const before = await schemaOf(migrated);
    expect(before).toEqual(await schemaOf(reference));
    expect(Object.keys(before)).not.toContain("change_entry");
    expect(before.media!.columns.map((column) => column.name)).not.toContain("trashed_at");

    await channelStub(migrated).runMigrationsForTest(false);
    await channelStub(reference).prepareSchema17ForTest();
    const expected = await schemaOf(reference);
    expect(Object.keys(expected.change_element!.indexes).sort())
      .toEqual(["change_element_evictable", "change_element_key", "change_element_seq"]);
    expect(await schemaWithoutWidgets(migrated)).toEqual(expected);
    expect(await schemaVersion(migrated)).toBe("22");
    expect(await schemaVersion(reference)).toBe("17");
  });

  it("gives a new channel the same schema as a migrated one, without any entry", async () => {
    const fresh = await addChannel();
    const migrated = await addChannel();
    await channelStub(migrated).prepareSchema16ForTest();
    await channelStub(migrated).runMigrationsForTest(false);
    expect(await schemaVersion(fresh)).toBe(String(SCHEMA_VERSION));
    expect(await schemaOf(fresh)).toEqual(await schemaOf(migrated));
    for (const id of [fresh, migrated]) {
      expect(await sql(id, "SELECT seq FROM change_entry")).toEqual([]);
      expect(await sql(id, "SELECT id FROM change_element")).toEqual([]);
    }
  });

  it("leaves a channel on schema 18 alone when schema 17 is prepared", async () => {
    const id = await addChannel();
    await sql(id, "INSERT INTO change_entry (at, expires_at, actor_kind, action) VALUES (1, 2, 'unknown', 'delete')");
    const before = await schemaOf(id);
    await channelStub(id).prepareSchema17ForTest();
    expect(await schemaOf(id)).toEqual(before);
    expect(await sql(id, "SELECT at FROM change_entry")).toEqual([{ at: 1 }]);
  });

  it("keeps all alerts, rules, lists, media and settings", async () => {
    const id = await addChannel();
    await channelStub(id).prepareSchema16ForTest();
    await addConfiguration(id);
    const before = await configuration(id);
    for (const table of DATA_TABLES) expect(before[table]!.length, table).toBeGreaterThan(0);

    // A real start, as after a deploy.
    await evictDurableObject(env.CHANNEL.getByName(id));
    expect(await schemaVersion(id)).toBe("22");
    expect(await configuration(id)).toEqual(before);
    expect(await sql(id, `SELECT id FROM rule WHERE activation_state IS NOT NULL OR activation_revision IS NOT NULL
      OR activation_operation IS NOT NULL`)).toEqual([]);
    expect(await sql(id, "SELECT id FROM media WHERE trashed_at IS NOT NULL")).toEqual([]);
  });

  it("leaves version 16 complete when the migration fails", async () => {
    const id = await addChannel();
    await channelStub(id).prepareSchema16ForTest();
    await addConfiguration(id);
    // Collides with the last statement of the migration, so everything before it has already run.
    await sql(id, "ALTER TABLE rule ADD COLUMN activation_operation TEXT");
    const schemaBefore = await schemaOf(id);
    const before = await configuration(id);
    // Caught inside the object: a rejected RPC call would also surface there as an unhandled error.
    const outcome = await runInDurableObject(env.CHANNEL.getByName(id), async (instance: unknown) => {
      try {
        await (instance as ChannelRpc).runMigrationsForTest(false);
        return "migrated";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(outcome).toContain("duplicate column name: activation_operation");
    expect(await schemaVersion(id)).toBe("16");
    expect(await schemaOf(id)).toEqual(schemaBefore);
    expect(await configuration(id)).toEqual(before);

    await sql(id, "ALTER TABLE rule DROP COLUMN activation_operation");
    await channelStub(id).runMigrationsForTest(false);
    expect(await schemaVersion(id)).toBe("22");
    expect(await configuration(id)).toEqual(before);
  });

  it("starts on what the fallback state left behind and deletes again", async () => {
    const id = await addChannel();
    const stub = channelStub(id);
    await stub.prepareSchema16ForTest();
    await stub.prepareSchema17ForTest();
    await addConfiguration(id);
    const trashedAt = Date.now() - 60_000;
    await sql(id, "UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE name = 'Clip'", trashedAt);
    await sql(id, "INSERT INTO kv (key, value) VALUES ('revision_high_water', '12')");
    const schemaBefore = await schemaOf(id);

    await evictDurableObject(env.CHANNEL.getByName(id));
    expect(await schemaVersion(id)).toBe("22");
    expect(await schemaWithoutWidgets(id)).toEqual(schemaBefore);
    expect(Object.keys(await schemaOf(id))).toEqual(expect.arrayContaining(["widget", "widget_live", "widget_place"]));
    expect(await sql(id, "SELECT pending_deletion, trashed_at FROM media WHERE name = 'Clip'"))
      .toEqual([{ pending_deletion: 1, trashed_at: trashedAt }]);
    const highWater = (): Promise<Row[]> => sql(id, "SELECT value FROM kv WHERE key = 'revision_high_water'");
    expect(await highWater()).toEqual([{ value: "12" }]);

    const [alert] = await sql(id, "SELECT id, revision, record_id FROM alert WHERE name = 'Eigener Alert'");
    const response = await channelStub(id).fetch(new Request(`https://channel.internal/alerts/${String(alert!.id)}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: alert!.revision, expected_record_id: alert!.record_id }) }));
    expect(response.status, await response.clone().text()).toBe(204);
    expect(await sql(id, "SELECT id FROM alert WHERE id = ?", alert!.id!)).toEqual([]);
    expect(await highWater()).toEqual([{ value: "12" }]);
  });
});
