import { storedSchemaVersion, type ChangeContext } from "./context";

/** Version that adds `media.trashed_at`. */
const MEDIA_TRASH_SCHEMA_VERSION = 17;

export function hasMediaTrash(ctx: ChangeContext): boolean {
  return storedSchemaVersion(ctx) >= MEDIA_TRASH_SCHEMA_VERSION;
}

/** Hides a medium everywhere and keeps its file. Only with `hasMediaTrash`; a medium already marked stays as it is. */
export function trashMedia(ctx: ChangeContext, id: number, now: number): void {
  ctx.sql.exec("UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ? AND pending_deletion = 0", now, id);
}
