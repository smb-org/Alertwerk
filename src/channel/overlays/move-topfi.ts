import type { ChangeActor } from "../../shared/changes";
import type { ChangeContext } from "../changes/context";
import { changeElement } from "../changes/element";
import { isRecord, parseJson } from "../helpers";
import { failure, type StoreFailure } from "../store-failure";
import { overlayExists, readOverlay, type OverlayContext } from "./read";
import { eventsUsingTopfi, storedTopfi, topfiOverlay } from "./topfi";

export interface MoveTopfiContext extends ChangeContext, OverlayContext {
  bumpTopfiVersion(): void;
}

/**
 * Whether Topfi has to move to be in the scene `key`, or why it may not. `seen` is the scene in which the sender saw it:
 * if it is neither there nor in `key` by now, somebody else has moved it. It does not move while it is busy, see
 * `eventsUsingTopfi`. Writes nothing; no `await` may come before the write.
 */
export function planTopfiMove(ctx: OverlayContext, key: string, seen?: string): { ok: true; moves: boolean } | StoreFailure {
  const current = topfiOverlay(ctx);
  if (current === key) return { ok: true, moves: false };
  if (seen !== undefined && current !== seen) return { ...failure("revision_conflict", 409), kind: "topfi" };
  return eventsUsingTopfi(ctx).length > 0 ? failure("topfi_busy", 409) : { ok: true, moves: true };
}

/** The text for `topfi` with Topfi in the scene `key` of the size `size`, and with `changes` to its other settings. */
export function topfiSettingsIn(ctx: Pick<OverlayContext, "readKv">, key: string, size: { w: number; h: number },
  changes: Record<string, unknown> = {}): string {
  const stored = parseJson(ctx.readKv("topfi"));
  const content = Object.fromEntries(Object.entries(isRecord(stored) ? stored : {}).filter(([name]) => name !== "overlay"));
  return storedTopfi({ ...content, ...changes }, key, size);
}

/**
 * Puts Topfi into the scene `key`, with one entry in the history; nothing happens if it is there already. `seen` as for
 * `planTopfiMove`. If the entry cannot be written, a `ChangeLogError` is thrown and nothing is changed.
 *
 * Afterwards, only if it was `moved`: bring the pages in line (`notifyTopfiOverlayConfigChanged`), then `nextWake()`.
 */
export function moveTopfi(ctx: MoveTopfiContext, key: unknown, actor: ChangeActor, now: number,
  seen?: string): { ok: true; overlay: string; moved: boolean } | StoreFailure {
  if (typeof key !== "string" || !overlayExists(ctx, key)) return failure("overlay_not_found", 404);
  const move = planTopfiMove(ctx, key, seen);
  if (!move.ok) return move;
  if (move.moves) ctx.transaction(() => {
    changeElement(ctx, { kind: "settings", key: "topfi", actor, now }, () => {
      ctx.writeKv("topfi", topfiSettingsIn(ctx, key, readOverlay(ctx, key)!));
      ctx.bumpTopfiVersion();
    });
  });
  return { ok: true, overlay: key, moved: move.moves };
}
