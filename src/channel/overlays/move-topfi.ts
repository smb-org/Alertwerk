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
 * Puts Topfi into the scene `key`, with one entry in the history; nothing happens if it is there already. Refused while
 * it is busy, see `eventsUsingTopfi`. If the entry cannot be written, a `ChangeLogError` is thrown and nothing is changed.
 *
 * Afterwards, only if it was `moved`: bring the pages in line (`notifyTopfiOverlayConfigChanged`), then `nextWake()`.
 */
export function moveTopfi(ctx: MoveTopfiContext, key: unknown, actor: ChangeActor,
  now: number): { ok: true; overlay: string; moved: boolean } | StoreFailure {
  if (typeof key !== "string" || !overlayExists(ctx, key)) return failure("overlay_not_found", 404);
  if (topfiOverlay(ctx) === key) return { ok: true, overlay: key, moved: false };
  let busy = false;
  ctx.transaction(() => {
    busy = eventsUsingTopfi(ctx).length > 0;
    if (busy) return;
    changeElement(ctx, { kind: "settings", key: "topfi", actor, now }, () => {
      const stored = parseJson(ctx.readKv("topfi"));
      const content = Object.fromEntries(Object.entries(isRecord(stored) ? stored : {}).filter(([name]) => name !== "overlay"));
      ctx.writeKv("topfi", storedTopfi(content, key, readOverlay(ctx, key)!));
      ctx.bumpTopfiVersion();
    });
  });
  return busy ? failure("topfi_busy", 409) : { ok: true, overlay: key, moved: true };
}
