import { isCounterName, resolveCounterDelta } from "../actions/counter";
import type { ChangeRefusal } from "./changes/record";

export type CounterState = { name: string; label: string; value: number; goal: number | null };
/** `generation`: the state of the counters the absolute value was entered for, see `counter_generation`. */
export type CounterChange = { value: number; generation?: number } | { delta: number };
export type CounterValueResult = { ok: boolean; counter?: CounterState; error?: string };

/** Accepts exactly `{ value }` (any safe integer, with an optional `generation`) or `{ delta }` (non-zero, within the limit of counter actions). */
export function parseCounterChange(input: unknown): CounterChange | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { value, delta, generation } = input as { value?: unknown; delta?: unknown; generation?: unknown };
  const extra = Number.isSafeInteger(value) && Number.isSafeInteger(generation) ? 1 : 0;
  if (Object.keys(input).length !== 1 + extra) return null;
  if (Number.isSafeInteger(value)) return { value: value as number, ...(extra ? { generation: generation as number } : {}) };
  if (typeof delta === "number" && delta !== 0 && resolveCounterDelta(delta, null) !== null) return { delta };
  return null;
}

/** Read and write happen without an await in between, so no event can count in the middle of a relative change. */
export function changeCounterValue(context: {
  sql: SqlStorage;
  readCounter(name: string): CounterState | null;
  generation(): number;
  broadcast(counter: CounterState): void;
  /** Makes the change together with its history entry. */
  record(apply: () => void): ChangeRefusal | null;
}, name: string, change: CounterChange): CounterValueResult {
  const parsed = parseCounterChange(change);
  if (!isCounterName(name) || !parsed) return { ok: false, error: "invalid_counter" };
  const current = context.readCounter(name);
  if (!current) return { ok: false, error: "counter_not_found" };
  if ("value" in parsed && parsed.generation !== undefined && parsed.generation !== context.generation()) {
    return { ok: false, error: "counter_replaced" };
  }
  const value = "value" in parsed ? parsed.value : current.value + parsed.delta;
  if (!Number.isSafeInteger(value)) return { ok: false, error: "counter_overflow" };
  const refused = context.record(() => {
    context.sql.exec("UPDATE counter SET value = ?, updated_at = ? WHERE name = ?", value, Date.now(), name);
  });
  if (refused) return refused;
  const counter = { ...current, value };
  context.broadcast(counter);
  return { ok: true, counter };
}
