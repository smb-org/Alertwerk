import { SCHEMA_VERSION } from "../schema";

/** What the functions around the change history need of a channel. */
export interface ChangeContext {
  sql: SqlStorage;
  transaction(run: () => void): void;
  readKv(key: string): string | null;
  writeKv(key: string, value: string): void;
}

export function storedSchemaVersion(ctx: ChangeContext): number {
  return Number(ctx.readKv("schema_version") ?? 0);
}

/**
 * The channel was already on a later version and runs on this state after a rollback. Only the later version can record
 * and restore deletions, so nothing of the configuration may be deleted until it is back.
 */
export function runsOnNewerSchema(ctx: ChangeContext): boolean {
  return storedSchemaVersion(ctx) > SCHEMA_VERSION;
}
