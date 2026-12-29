import { runInDurableObject } from "cloudflare:test";
import { SCHEMA_VERSION } from "../../src/channel/schema";

// Schema 19 as a later version will leave it, laid out by hand for as long as this state has no migration 19.

export const SCHEMA_19_STATEMENTS: readonly string[] = [
  `CREATE TABLE overlay (
    id INTEGER PRIMARY KEY,
    record_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL UNIQUE,
    w INTEGER NOT NULL,
    h INTEGER NOT NULL,
    link_id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE overlay_alert (
    overlay TEXT NOT NULL,
    alert_record_id TEXT NOT NULL,
    x REAL,
    y REAL,
    sw REAL,
    "on" INTEGER NOT NULL,
    PRIMARY KEY (overlay, alert_record_id)
  )`,
  "CREATE INDEX overlay_alert_alert ON overlay_alert (alert_record_id)",
  `CREATE TABLE widget_live_overlay (
    widget_id INTEGER NOT NULL,
    overlay TEXT NOT NULL,
    shown_at INTEGER NOT NULL,
    run_at INTEGER NOT NULL,
    PRIMARY KEY (widget_id, overlay)
  )`
];

const storedVersion = (sql: SqlStorage): number =>
  Number(sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = 'schema_version'").one().value);
const storeVersion = (sql: SqlStorage, version: number): void => {
  sql.exec("UPDATE kv SET value = ? WHERE key = 'schema_version'", String(version));
};

/** Migrates a channel to schema 19, with every shown widget in `main`. */
export async function raiseToSchema19(stub: DurableObjectStub): Promise<void> {
  await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
    const sql = state.storage.sql;
    if (storedVersion(sql) === 19) return;
    state.storage.transactionSync(() => {
      for (const statement of SCHEMA_19_STATEMENTS) sql.exec(statement);
      sql.exec(`INSERT INTO widget_live_overlay (widget_id, overlay, shown_at, run_at)
        SELECT widget_id, 'main', shown_at, shown_at FROM widget_live`);
      storeVersion(sql, 19);
    });
  });
}

/** Takes a channel back to schema 18, for cleaning up after a test. */
export async function leaveSchema19(stub: DurableObjectStub): Promise<void> {
  if (SCHEMA_VERSION >= 19) return;
  await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
    state.storage.transactionSync(() => {
      for (const table of ["overlay", "overlay_alert", "widget_live_overlay"]) {
        state.storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
      }
      storeVersion(state.storage.sql, 18);
    });
  });
}
