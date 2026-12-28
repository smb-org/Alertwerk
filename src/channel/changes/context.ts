import { SCHEMA_VERSION } from "../schema";

/** What the functions around the change history need of a channel. */
export interface ChangeContext {
  sql: SqlStorage;
  transaction(run: () => void): void;
  readKv(key: string): string | null;
  writeKv(key: string, value: string): void;
  /** Replaces `CHANGE_STATE_LIMIT_BYTES`, so tests need not write 100 MB. */
  stateLimitBytes?: number;
  /** Lives as long as the object; without it the media are read every time. */
  mediaDue?: MediaDueCache;
  /** Lives as long as the object; without it nobody has to plan an alarm for new entries. */
  unplanned?: UnplannedEntries;
}

/**
 * Whether an entry was written since the alarm was last planned. An active channel always has an alarm that plans again, a
 * suspended one may have none, and the entry would then outlive its time.
 */
export interface UnplannedEntries { exist?: boolean }

/** When the next medium is due for its final deletion, null for never. Without `at` it has to be read again. */
export interface MediaDueCache { at?: number | null }

/**
 * Call it after everything that puts a medium into the trash, takes it out, or changes when it is finally deleted: after
 * the outermost transaction, never within, because a value read there would survive a rollback.
 */
export function forgetMediaDue(ctx: Pick<ChangeContext, "mediaDue">): void {
  if (ctx.mediaDue) delete ctx.mediaDue.at;
}

export function storedSchemaVersion(ctx: Pick<ChangeContext, "readKv">): number {
  return Number(ctx.readKv("schema_version") ?? 0);
}

/**
 * The channel was already on a later version and runs on this state after a rollback. Only the later version can record
 * and restore deletions, so nothing of the configuration may be deleted until it is back.
 */
export function runsOnNewerSchema(ctx: ChangeContext): boolean {
  return storedSchemaVersion(ctx) > SCHEMA_VERSION;
}
