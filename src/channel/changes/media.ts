import type { ChangeAction, ChangeActor } from "../../shared/changes";
import { updateMediaRecord, type MediaUpdateResult } from "../media-update";
import { forgetMediaDue, type ChangeContext } from "./context";
import { elementChange } from "./element";
import { recordChange, recording } from "./record";
import { readElementState, type ElementState } from "./state";
import { trashMedia, trashOperationId } from "./trash";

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
    trashMedia(ctx, id, now);
    // The row stays, but for the history the medium is gone: no state afterwards.
    record(ctx, id, "delete", before, null, actor, now, trashOperationId(id, now));
  });
  forgetMediaDue(ctx);
}

function readMedia(ctx: ChangeContext, id: number): ElementState | null {
  return recording(() => readElementState(ctx, "media", String(id)));
}

function record(ctx: ChangeContext, id: number, action: ChangeAction, before: ElementState | null, after: ElementState | null,
  actor: ChangeActor, now: number, operationId?: string): void {
  const element = recording(() => elementChange("media", String(id), before, after));
  recordChange(ctx, { actor, now, action, ...(operationId === undefined ? {} : { operationId }), elements: [element] });
}
