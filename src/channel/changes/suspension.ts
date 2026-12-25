import type { ChangeActor } from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import { isChangeActor, systemActor } from "./actor";
import type { ChangeContext } from "./context";
import { recordNamed } from "./element";

/** Who asked for the suspension that is not finished yet, and the id of its entry: `{ actor, operation_id }`. */
const ACTOR_KEY = "suspension_actor";
const CHANNEL = { kind: "channel", key: "channel" } as const;

function pendingSuspension(ctx: ChangeContext): { actor: ChangeActor; operationId: string } | null {
  const stored = parseJson(ctx.readKv(ACTOR_KEY));
  return isRecord(stored) && isChangeActor(stored.actor) && typeof stored.operation_id === "string"
    ? { actor: stored.actor, operationId: stored.operation_id } : null;
}

/**
 * Keeps the person until the channel is suspended, which the alarm may do much later. Whoever asks again while a
 * suspension is `unfinished` does not replace the first one.
 */
export function rememberSuspension(ctx: ChangeContext, actor: ChangeActor, unfinished: boolean): void {
  if (unfinished && pendingSuspension(ctx)) return;
  ctx.writeKv(ACTOR_KEY, JSON.stringify({ actor, operation_id: `suspend-${crypto.randomUUID()}` }));
}

/** Call it inside the transaction that suspends the channel. An entry that is already there is not written again. */
export function recordSuspension(ctx: ChangeContext, now: number): void {
  const pending = pendingSuspension(ctx);
  if (pending) ctx.writeKv(ACTOR_KEY, "null");
  if (pending && ctx.sql.exec("SELECT seq FROM change_entry WHERE operation_id = ?", pending.operationId).toArray().length > 0) return;
  recordNamed(ctx, { ...CHANNEL, action: "suspend", now, ...(pending ?? {
    // Nobody is known who asked for it: a release failed or a suspension came back late after one, or the suspension was
    // begun by a version that did not keep the person. The entry does not claim which.
    actor: systemActor, reason: "suspension_recovered" }) });
}

/** Call it inside the transaction that opens the channel again. */
export function recordRelease(ctx: ChangeContext, actor: ChangeActor, now: number): void {
  if (pendingSuspension(ctx)) ctx.writeKv(ACTOR_KEY, "null");
  recordNamed(ctx, { ...CHANNEL, action: "resume", actor, now });
}
