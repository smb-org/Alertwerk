import {
  CHANGE_RETENTION_MS, CHANGE_STATE_LIMIT_BYTES, type ChangeAction, type ChangeActor, type ChangeElementKind, type ChangeOrigin
} from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import { SCHEMA_VERSION } from "../schema";
import type { ChangeContext } from "./context";
import { ruleRemoved, type ElementState } from "./state";

/** Bytes of all stored states and of the protected ones among them, kept in step with `change_element.state_bytes`. */
export const STATE_BYTES_KEY = "change_state_bytes";
export const GUARDED_BYTES_KEY = "change_guarded_bytes";
/** How many old states are looked at in one go while making room. */
const EVICTION_BATCH = 50;

export interface ElementChange {
  kind: ChangeElementKind;
  key: string;
  name: string;
  /** Null for a new element. */
  before: ElementState | null;
  /** Null for a deleted element. */
  after: ElementState | null;
  /** Codes of the changed fields and harmless details, never the value of a secret. */
  summary: Record<string, unknown>;
  /** Protects the state although nothing is deleted. Deletions and rule states with `removed` are always protected. */
  guarded: boolean;
  /** The entry this element was restored from. */
  sourceSeq?: number;
}

export interface ChangeInput {
  actor: ChangeActor;
  action: ChangeAction;
  now: number;
  origin?: ChangeOrigin;
  /** Code, for `system` and `unknown`. */
  reason?: string;
  /** Can be used only once; a second entry with it fails. */
  operationId?: string;
  /** Taken one by one, so a generator never holds more than one state in memory. */
  elements: Iterable<ElementChange>;
}

export class ChangeLogError extends Error {
  constructor(readonly code: "change_log_failed" | "change_history_full", options?: ErrorOptions) {
    super(code, options);
    this.name = "ChangeLogError";
  }
}

/** The answer to a change that was not made because it could not be recorded; null for any other error. */
export function changeErrorResponse(error: unknown): Response | null {
  if (!(error instanceof ChangeLogError)) return null;
  return Response.json({ error: error.code }, { status: changeErrorStatus(error), headers: { "Cache-Control": "no-store" } });
}

export function changeErrorStatus(error: ChangeLogError): 409 | 500 {
  return error.code === "change_history_full" ? 409 : 500;
}

/** The same for an RPC method, which answers without a status. */
export interface ChangeRefusal { ok: false; error: ChangeLogError["code"] }

export function changeRefusal(error: unknown): ChangeRefusal | null {
  return error instanceof ChangeLogError ? { ok: false, error: error.code } : null;
}

/** Makes a change in its transaction. Returns why it was refused, or null if it was made; other errors pass through. */
export function tryChange(ctx: Pick<ChangeContext, "transaction">, change: () => void): ChangeRefusal | null {
  try { ctx.transaction(change); } catch (error) {
    const refused = changeRefusal(error);
    if (refused) return refused;
    throw error;
  }
  return null;
}

/**
 * Writes one entry with all its elements and returns its `seq`. Call it inside the transaction that makes the change: if
 * it throws, nothing of the change may stay. Errors from `elements` itself pass through unchanged.
 */
export function recordChange(ctx: ChangeContext, input: ChangeInput): number {
  const expiresAt = input.now + CHANGE_RETENTION_MS;
  const { actor } = input;
  const seq = recording(() => ctx.sql.exec<{ seq: number }>(
    `INSERT INTO change_entry (at, expires_at, actor_kind, actor_id, actor_login, actor_role, action, origin, reason, operation_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
    input.now, expiresAt, actor.kind, actor.id, actor.login, actor.role, input.action, input.origin ?? null,
    input.reason ?? null, input.operationId ?? null).one().seq);
  const room = recording(() => new StateRoom(ctx));
  const deletedAlerts = new Set<string>();
  for (const element of input.elements) {
    recording(() => { writeElement(ctx, seq, element, input.origin === "rollback", room); });
    if (element.kind === "alert" && isDeletion(element) && input.origin !== "rollback") deletedAlerts.add(element.key);
  }
  recording(() => {
    room.save();
    if (deletedAlerts.size > 0) extendLinkedEntries(ctx, deletedAlerts, input.now, expiresAt);
  });
  // Survives a rollback, which only means that the alarm is planned once in vain.
  if (ctx.unplanned) ctx.unplanned.exist = true;
  return seq;
}

/**
 * Refuses a change that will store at least `bytes` of protected states, if they cannot fit. Only spares the work: what is
 * really stored is checked by `recordChange`. Call it inside the same transaction.
 */
export function requireProtectedRoom(ctx: ChangeContext, bytes: number): void {
  recording(() => {
    const room = new StateRoom(ctx);
    room.require(bytes);
    room.save();
  });
}

/** Takes the states of deleted elements out of the sums. Call it inside the transaction that deleted them. */
export function releaseStates(ctx: ChangeContext, bytes: number, guardedBytes: number): void {
  if (bytes === 0) return;
  const room = new StateRoom(ctx);
  room.release(bytes, guardedBytes);
  room.save();
}

/** Turns whatever goes wrong while recording into a `ChangeLogError`. Not for the change itself: its errors are its own. */
export function recording<T>(run: () => T): T {
  try { return run(); } catch (error) {
    if (error instanceof ChangeLogError) throw error;
    // Logged here and not where it is answered, because an alarm or a webhook answers nobody.
    console.error(`change_log_failed: ${describeCause(error)}`);
    throw new ChangeLogError("change_log_failed", { cause: error });
  }
}

/**
 * Name, message and code of an error without the content of the channel. SQLite names tables and columns, but quotes
 * parts of a query, and `JSON.parse` quotes what it read. So nothing from the first quote on is kept, and no long number.
 */
function describeCause(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const message = error.message.replace(/["'`].*$/su, "…").replace(/[0-9]{5,}/gu, "…").slice(0, 200);
  const code = /\bSQLITE_[A-Z_]+/u.exec(error.message)?.[0];
  return `${error.name}: ${message}${code && !message.includes(code) ? ` ${code}` : ""}`;
}

function isDeletion(element: ElementChange): boolean {
  return element.before !== null && element.after === null;
}

/**
 * A rollback only drops the version that was just rejected. It keeps no state and names nothing as removed, so it can
 * neither fail on a full history nor offer the rejected version for restoring.
 */
function writeElement(ctx: ChangeContext, seq: number, element: ElementChange, rollback: boolean, room: StateRoom): void {
  const before = rollback ? null : element.before;
  const removed = before && element.kind === "rule" ? ruleRemoved(before, element.after) : [];
  const unreadableRule = element.kind === "rule" && before?.refs != null && "unreadable" in before.refs;
  const guarded = before !== null && (element.guarded || element.after === null || removed.length > 0 || unreadableRule);
  const state = before && JSON.stringify(before.row);
  const bytes = state === null ? 0 : new TextEncoder().encode(state).byteLength;
  const stored = state !== null && room.take(bytes, guarded);
  ctx.sql.exec(
    `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, refs, removed, state_version,
       state_bytes, before, after_print, guarded, source_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    seq, element.kind, element.key, element.name, JSON.stringify(element.summary),
    before?.refs ? JSON.stringify(before.refs) : null, removed.length > 0 ? JSON.stringify(removed) : null,
    before ? SCHEMA_VERSION : null, stored ? bytes : 0, stored ? state : null, element.after?.print ?? null,
    guarded ? 1 : 0, element.sourceSeq ?? null);
}

/** The space for states. Keeps the sums in memory while an entry is written and saves them once. */
class StateRoom {
  private readonly saved: { total: number; guarded: number };
  private total: number;
  private guarded: number;
  private counted = false;

  constructor(private readonly ctx: ChangeContext) {
    this.total = Number(ctx.readKv(STATE_BYTES_KEY) ?? 0);
    this.guarded = Number(ctx.readKv(GUARDED_BYTES_KEY) ?? 0);
    this.saved = { total: this.total, guarded: this.guarded };
  }

  /** Whether the state may be stored. Throws if a protected one does not fit; takes nothing from others in vain. */
  take(bytes: number, guarded: boolean): boolean {
    if (guarded) this.require(bytes);
    else if (!this.fits(bytes)) return false;
    this.evictUntil(this.limit - bytes);
    this.total += bytes;
    if (guarded) this.guarded += bytes;
    return true;
  }

  /** Throws if so many protected bytes do not fit, even without any ordinary state. */
  require(bytes: number): void {
    if (!this.fits(bytes)) throw new ChangeLogError("change_history_full");
  }

  release(bytes: number, guardedBytes: number): void {
    this.total -= bytes;
    this.guarded -= guardedBytes;
    if (this.guarded < 0 || this.total < this.guarded) this.recount(); // The sums were wrong before.
  }

  private get limit(): number { return this.ctx.stateLimitBytes ?? CHANGE_STATE_LIMIT_BYTES; }

  private fits(bytes: number): boolean {
    if (this.guarded + bytes > this.limit) this.recount();
    return this.guarded + bytes <= this.limit;
  }

  save(): void {
    if (this.total !== this.saved.total) this.ctx.writeKv(STATE_BYTES_KEY, String(this.total));
    if (this.guarded !== this.saved.guarded) this.ctx.writeKv(GUARDED_BYTES_KEY, String(this.guarded));
  }

  /** Corrects both sums from the table, at most once per entry. A wrong sum must not block every further deletion. */
  private recount(): void {
    if (this.counted) return;
    this.counted = true;
    const sums = this.ctx.sql.exec<{ total: number; guarded: number }>(
      `SELECT COALESCE(SUM(state_bytes), 0) AS total,
         COALESCE(SUM(CASE WHEN guarded = 1 THEN state_bytes END), 0) AS guarded FROM change_element`).one();
    this.total = sums.total;
    this.guarded = sums.guarded;
  }

  /** Ordinary changes lose their state, oldest first. The entry stays. */
  private evictUntil(allowed: number): void {
    while (this.total > allowed) {
      const oldest = this.ctx.sql.exec<{ id: number; state_bytes: number }>(
        `SELECT id, state_bytes FROM change_element WHERE guarded = 0 AND before IS NOT NULL ORDER BY seq, id LIMIT ?`,
        EVICTION_BATCH).toArray();
      if (oldest.length === 0) {
        this.recount(); // Nothing ordinary is left, so the sum was too high.
        return;
      }
      for (const element of oldest) {
        if (this.total <= allowed) break;
        this.ctx.sql.exec("UPDATE change_element SET before = NULL, state_bytes = 0 WHERE id = ?", element.id);
        this.total -= element.state_bytes;
      }
    }
  }
}

/**
 * Rule states that lost one of the deleted alerts must live as long as the alert's own state, together with the deleted
 * lists and counters those rules need. Reads the rule elements once, however many alerts are deleted.
 */
function extendLinkedEntries(ctx: ChangeContext, alerts: ReadonlySet<string>, now: number, expiresAt: number): void {
  const entries = new Set<number>();
  const lists = new Set<string>();
  const counters = new Set<string>();
  for (const element of ctx.sql.exec<{ seq: number; removed: string; refs: string | null }>(
    `SELECT element.seq, element.removed, element.refs FROM change_element AS element
     JOIN change_entry AS entry ON entry.seq = element.seq
     WHERE element.element_kind = 'rule' AND element.removed IS NOT NULL AND entry.expires_at > ? AND entry.expires_at < ?`,
    now, expiresAt)) {
    const removed = parseJson(element.removed);
    if (!Array.isArray(removed) || !removed.some((variant: unknown) => namesAlert(variant, alerts))) continue;
    entries.add(element.seq);
    const refs = parseJson(element.refs);
    if (!isRecord(refs)) continue;
    for (const list of Array.isArray(refs.lists) ? refs.lists as unknown[] : []) {
      if (isRecord(list) && typeof list.record_id === "string") lists.add(list.record_id);
    }
    for (const name of Array.isArray(refs.counters) ? refs.counters as unknown[] : []) counters.add(String(name));
  }
  if (entries.size === 0) return;
  ctx.sql.exec("UPDATE change_entry SET expires_at = ? WHERE seq IN (SELECT value FROM json_each(?))",
    expiresAt, JSON.stringify([...entries]));
  for (const [kind, keys] of [["list", lists], ["counter", counters]] as const) {
    // An element with a state and without a content afterwards is a deletion, also within an import.
    if (keys.size > 0) ctx.sql.exec(
      `UPDATE change_entry SET expires_at = ? WHERE expires_at > ? AND expires_at < ? AND seq IN (
         SELECT seq FROM change_element WHERE element_kind = ? AND element_key IN (SELECT value FROM json_each(?))
           AND state_version IS NOT NULL AND after_print IS NULL)`,
      expiresAt, now, expiresAt, kind, JSON.stringify([...keys]));
  }
}

function namesAlert(variant: unknown, alerts: ReadonlySet<string>): boolean {
  if (!isRecord(variant)) return false;
  if (Array.isArray(variant.alert_record_ids) && variant.alert_record_ids.some((id) => alerts.has(id as string))) return true;
  return typeof variant.fallback_alert_record_id === "string" && alerts.has(variant.fallback_alert_record_id);
}
