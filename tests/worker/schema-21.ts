import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { addChannel, type Channel, type Json } from "./restore-fixtures";

/*
 * Whole channels as the last code with schema 21 left them, history included, with what it answered about them:
 * `tests/fixtures/schema-21`. They were filled through the routes; only the row „aus, ohne Platz“ was laid out by hand, which
 * that code could still read. No file has long numbers, so digits are split by `_`. `@` is a time relative to when the file was
 * taken, `#` any other large number, `{channel}` the id of the channel.
 */

export interface Schema21 {
  /** The entries of the history by what they did. */
  seqs: Record<string, number>;
  /** By `record_id` or scene, as schema 21 had it. `plans`: `remove` is the import whose elements go as well. */
  expected: { places: Record<string, Json[]>; counts: Record<string, number>; prints: Record<string, string>;
    targets: Record<string, Array<[string, Json | null]>>; available: Record<string, unknown[][]>;
    plans: Array<{ seqs: string[]; remove: string | null; plan: Json }> };
  schema: string[];
  tables: Record<string, { columns: string[]; rows: SqlStorageValue[][] }>;
}

const files = import.meta.glob<Json>("../fixtures/schema-21/*.json", { eager: true, import: "default" });

function revive(value: unknown, channelId: string, now: number): unknown {
  const text = (part: string): string => part.replace(/(?<=\d)_(?=\d)/gu, "").replaceAll("{channel}", channelId);
  if (typeof value === "string") {
    return value.startsWith("@") ? now + Number(text(value.slice(1))) : value.startsWith("#") ? Number(text(value.slice(1))) : text(value);
  }
  if (Array.isArray(value)) return value.map((item) => revive(item, channelId, now));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), revive(item, channelId, now)]));
}

/** Starts the object again, which migrates it. */
export async function restart(channel: Channel): Promise<void> {
  await evictDurableObject(env.CHANNEL.getByName(channel.id));
  await channel.rpc.suppressAlarmsForTest!(true);
}

/** Lays such a channel out, without starting it: `restart` does. */
export async function channelOnSchema21(name: "places" | "import" | "import-edited"): Promise<{ channel: Channel } & Schema21> {
  const channel = await addChannel();
  const data = revive(files[`../fixtures/schema-21/${name}.json`], channel.id, Date.now()) as Schema21;
  await runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, { storage }: DurableObjectState) => {
    storage.transactionSync(() => {
      const names = storage.sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).toArray();
      for (const table of names) storage.sql.exec(`DROP TABLE ${table.name}`);
      // Triggers last: they must not run on the rows.
      const triggers = data.schema.filter((statement) => statement.startsWith("CREATE TRIGGER"));
      for (const statement of data.schema) if (!triggers.includes(statement)) storage.sql.exec(statement);
      for (const [table, { columns, rows }] of Object.entries(data.tables)) {
        const query = `INSERT INTO ${table} (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
        for (const row of rows) storage.sql.exec(query, ...row);
      }
      for (const statement of triggers) storage.sql.exec(statement);
    });
  });
  return { channel, ...data };
}
