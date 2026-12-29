import type { ChangeContext } from "./context";

/**
 * Highest revision a removed or replaced alert, rule, list, widget or scene ever had. A restored record and every new
 * widget get a higher one, so a stale editor cannot overwrite it. Call inside the transaction that removes the record.
 */
const KEY = "revision_high_water";

type KvContext = Pick<ChangeContext, "readKv" | "writeKv">;

export function raiseRevisionHighWater(ctx: KvContext, revision: number): void {
  if (revision > Number(ctx.readKv(KEY) ?? 0)) ctx.writeKv(KEY, String(revision));
}

/** The revision for a restored record or a new widget; raises the high water to it. */
export function nextRestoredRevision(ctx: KvContext): number {
  const next = Number(ctx.readKv(KEY) ?? 0) + 1;
  ctx.writeKv(KEY, String(next));
  return next;
}
