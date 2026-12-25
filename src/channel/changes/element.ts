import type { ChangeAction, ChangeActor, ChangeElementKind } from "../../shared/changes";
import type { ChangeContext } from "./context";
import { recordChange, recording } from "./record";
import { changedFields, readElementState, type ElementState } from "./state";

export interface SingleChange {
  kind: ChangeElementKind;
  /** The key that `readElementState` takes. A new record needs its `record_id` before it is written. */
  key: string;
  actor: ChangeActor;
  now: number;
  /** Default: `create`, `update` or `delete`, whatever `apply` did. */
  action?: ChangeAction;
  /** The Worker takes back a write it refused. */
  rollback?: boolean;
}

/**
 * Changes one element with `apply` and writes one entry with its state before, also if nothing is different. Call it
 * inside the transaction that makes the change: if it throws, nothing of the change may stay. Errors of `apply` pass
 * through unchanged, everything else is a `ChangeLogError`.
 */
export function changeElement<T>(ctx: ChangeContext, change: SingleChange, apply: () => T): T {
  const { kind, key, actor, now } = change;
  const read = (): ElementState | null => recording(() => readElementState(ctx, kind, key));
  const before = read();
  const result = apply();
  const after = read();
  const summary = recording(() => summarize(kind, before, after));
  recordChange(ctx, {
    actor, now, action: change.action ?? (before === null ? "create" : after === null ? "delete" : "update"),
    ...(change.rollback ? { origin: "rollback" as const } : {}),
    elements: [{ kind, key, name: (before ?? after)?.name ?? key, before, after, guarded: false, summary }]
  });
  return result;
}

/** `fields` only for a change, `name` only for a new name, `event_type` for every rule. */
function summarize(kind: ChangeElementKind, before: ElementState | null, after: ElementState | null): Record<string, unknown> {
  return {
    ...(kind === "rule" ? { event_type: (after ?? before)?.row.event_type } : {}),
    ...(before && after ? { fields: changedFields(kind, before, after) } : {}),
    ...(before && after && before.name !== after.name ? { name: after.name } : {})
  };
}
