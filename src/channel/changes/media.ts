import type { ChangeAction, ChangeActor } from "../../shared/changes";
import { updateMediaRecord, type MediaUpdateResult } from "../media-update";
import { forgetMediaDue, type ChangeContext } from "./context";
import { purgeOperationId } from "./cleanup";
import { elementChange, recordNamed } from "./element";
import { recordChange, recording } from "./record";
import { readElementState, type ElementState } from "./state";
import { restoreMedia, trashMedia, trashOperationId } from "./trash";

/** The entry for an uploaded medium. Call it inside the transaction that inserts its row. */
export function recordUpload(ctx: ChangeContext, id: number, actor: ChangeActor, now: number): void {
  record(ctx, id, "create", null, readMedia(ctx, id), actor, now);
}

/** `updateMediaRecord` with one entry for a change that was made; refused input writes none. */
export function updateRecordedMedia(ctx: ChangeContext, id: number, body: Record<string, unknown>, actor: ChangeActor,
  now: number): MediaUpdateResult {
  let result!: MediaUpdateResult;
  ctx.transaction(() => {
    const before = readMedia(ctx, id);
    result = updateMediaRecord(ctx.sql, id, body);
    if (result.ok) record(ctx, id, "update", before, readMedia(ctx, id), actor, now);
  });
  return result;
}

/** Puts a medium that is not being deleted into the trash, with its entry in one transaction. */
export function trashRecordedMedia(ctx: ChangeContext, id: number, actor: ChangeActor, now: number): void {
  ctx.transaction(() => {
    const before = readMedia(ctx, id);
    // Deleted, restored and deleted again within one millisecond: the time is what tells the two deletions apart.
    let at = now;
    while (isRecorded(ctx, trashOperationId(id, at))) at += 1;
    trashMedia(ctx, id, at);
    // The row stays, but for the history the medium is gone: no state afterwards.
    record(ctx, id, "delete", before, null, actor, now, trashOperationId(id, at));
  });
  forgetMediaDue(ctx);
}

/** Takes a medium out of the trash, with its entry in one transaction; false if it is not there. */
export function restoreRecordedMedia(ctx: ChangeContext, id: number, actor: ChangeActor, now: number): boolean {
  let restored = false;
  ctx.transaction(() => {
    const deletion = recording(() => deletionSeq(ctx, id));
    restored = restoreMedia(ctx, id, now);
    if (!restored) return;
    const element = {
      ...recording(() => elementChange("media", String(id), null, readElementState(ctx, "media", String(id)))),
      ...(deletion === null ? {} : { sourceSeq: deletion }) };
    recordChange(ctx, { actor, now, action: "restore", origin: "restore", elements: [element] });
  });
  if (restored) forgetMediaDue(ctx);
  return restored;
}

/**
 * Empties one medium out of the trash before its time: from now on it cannot be restored, and the next alarm deletes its
 * file. Without the entry nothing changes. False if it is not in the trash, also if it was restored and deleted again since
 * `trashedAt`: the person confirmed another deletion.
 */
export function purgeRecordedMedia(ctx: ChangeContext, id: number, trashedAt: number, actor: ChangeActor, now: number): boolean {
  let purged = false;
  ctx.transaction(() => {
    const row = ctx.sql.exec<{ name: string }>(
      "UPDATE media SET trashed_at = NULL WHERE id = ? AND trashed_at = ? RETURNING name", id, trashedAt).toArray()[0];
    purged = row !== undefined;
    // With this identifier the cleanup writes no second entry.
    if (row) recordNamed(ctx, { kind: "media", key: String(id), name: row.name, action: "purge", actor, now,
      operationId: purgeOperationId(id) });
  });
  if (purged) forgetMediaDue(ctx);
  return purged;
}

function isRecorded(ctx: ChangeContext, operationId: string): boolean {
  return recording(() => ctx.sql.exec("SELECT 1 FROM change_entry WHERE operation_id = ?", operationId).toArray().length > 0);
}

/** The entry of the deletion that put the medium into the trash; null if there is none any more. */
function deletionSeq(ctx: ChangeContext, id: number): number | null {
  const medium = ctx.sql.exec<{ trashed_at: number | null }>("SELECT trashed_at FROM media WHERE id = ?", id).toArray()[0];
  if (medium?.trashed_at == null) return null;
  return ctx.sql.exec<{ seq: number }>("SELECT seq FROM change_entry WHERE operation_id = ?",
    trashOperationId(id, medium.trashed_at)).toArray()[0]?.seq ?? null;
}

function readMedia(ctx: ChangeContext, id: number): ElementState | null {
  return recording(() => readElementState(ctx, "media", String(id)));
}

function record(ctx: ChangeContext, id: number, action: ChangeAction, before: ElementState | null, after: ElementState | null,
  actor: ChangeActor, now: number, operationId?: string): void {
  const element = recording(() => elementChange("media", String(id), before, after));
  recordChange(ctx, { actor, now, action, ...(operationId === undefined ? {} : { operationId }), elements: [element] });
}
