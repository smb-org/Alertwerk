import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface ChannelRpc {
  activate(channelId: string): Promise<unknown>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  prepareSchema16ForTest(): Promise<void>;
  runMigrationsForTest(scheduleAuxReconcile: boolean): Promise<void>;
}

type Row = Record<string, SqlStorageValue>;

const TABLES = ["widget", "widget_live", "widget_place"] as const;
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

/** Columns as [name, type, NOT NULL, default, position in the primary key] and the columns of every index. */
async function shapeOf(id: string): Promise<Record<string, { columns: unknown[]; indexes: string[] }>> {
  const result: Record<string, { columns: unknown[]; indexes: string[] }> = {};
  for (const table of TABLES) {
    const columns = (await sql(id, `PRAGMA table_info(${table})`))
      .map((column) => [column.name, column.type, column.notnull, column.dflt_value, column.pk]);
    const indexes: string[] = [];
    for (const index of await sql(id, `PRAGMA index_list(${table})`)) {
      const names = (await sql(id, `PRAGMA index_info(${String(index.name)})`)).map((column) => String(column.name));
      indexes.push(`${String(index.origin)} ${String(index.unique)} ${names.join(",")}`);
    }
    result[table] = { columns, indexes: indexes.sort() };
  }
  return result;
}

const EXPECTED = {
  widget: {
    columns: [
      ["id", "INTEGER", 0, null, 1],
      ["record_id", "TEXT", 1, null, 0],
      ["kind", "TEXT", 1, null, 0],
      ["name", "TEXT", 1, null, 0],
      ["settings", "TEXT", 1, null, 0],
      ["revision", "INTEGER", 1, "1", 0],
      ["updated_at", "INTEGER", 1, null, 0]
    ],
    indexes: ["u 1 name", "u 1 record_id"]
  },
  widget_live: {
    columns: [
      ["widget_id", "INTEGER", 0, null, 1],
      ["shown_at", "INTEGER", 1, null, 0],
      ["hide_at", "INTEGER", 1, null, 0],
      ["saved_at", "INTEGER", 1, null, 0],
      ["data", "TEXT", 0, null, 0]
    ],
    indexes: []
  },
  widget_place: {
    columns: [
      ["widget_id", "INTEGER", 1, null, 1],
      ["overlay", "TEXT", 1, "'main'", 2],
      ["x", "REAL", 1, null, 0],
      ["y", "REAL", 1, null, 0],
      ["sw", "REAL", 1, null, 0]
    ],
    indexes: ["pk 1 widget_id,overlay"]
  }
};

afterEach(() => cleanupWorkerTestEnvironment(stubs, new Set(), new Set()));

describe("migration to schema 18", () => {
  it("starts an empty channel on schema 18 with the three widget tables", async () => {
    const id = await addChannel();
    expect(await schemaVersion(id)).toBe("21");
    expect(await shapeOf(id)).toEqual(EXPECTED);
    expect(await sql(id, "SELECT seq FROM change_entry")).toEqual([]);
  });

  it("gives a channel rebuilt to schema 16 the same schema as a new one", async () => {
    const fresh = await addChannel();
    const migrated = await addChannel();
    await channelStub(migrated).prepareSchema16ForTest();
    expect(await sql(migrated, "SELECT name FROM sqlite_master WHERE name LIKE 'widget%'")).toEqual([]);
    await channelStub(migrated).runMigrationsForTest(false);

    expect(await schemaVersion(migrated)).toBe("21");
    const statements = (id: string): Promise<Row[]> =>
      sql(id, "SELECT type, name, sql FROM sqlite_master WHERE tbl_name LIKE 'widget%' ORDER BY type, name");
    expect(await statements(migrated)).toEqual(await statements(fresh));
    expect(await shapeOf(migrated)).toEqual(EXPECTED);
    expect(await sql(migrated, "SELECT seq FROM change_entry")).toEqual([]);
  });

  it("rejects schema 22", async () => {
    const id = await addChannel();
    await sql(id, "UPDATE kv SET value = '22' WHERE key = 'schema_version'");
    // Caught inside the object: a rejected RPC call would also surface there as an unhandled error.
    const outcome = await runInDurableObject(env.CHANNEL.getByName(id), async (instance: unknown) => {
      try {
        await (instance as ChannelRpc).runMigrationsForTest(false);
        return "migrated";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(outcome).toBe("invalid_schema_version");
    await sql(id, "UPDATE kv SET value = '21' WHERE key = 'schema_version'");
  });
});
