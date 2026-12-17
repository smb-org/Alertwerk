import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { findLastDelegation } from "../../src/channel/last-delegation";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const channelStubs = new Set<ChannelAlarmStub>();
afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), new Set()));

interface StoredEvent {
  at?: number;
  seq?: number;
  status?: string;
  attempts?: number;
  deadlineAt?: number;
  isTest?: boolean;
  plan?: unknown;
  render?: unknown;
}

const sent = (topfi: Record<string, unknown> = {}) => ({ topfi: { sent_at: 900, ...topfi } });
const state = (value: string) => ({ topfi: { state: value, attempts: 1 } });

/** Strings are stored as they are, so that a test can store broken JSON. */
function stored(value: unknown): string | null {
  return value === undefined ? null : typeof value === "string" ? value : JSON.stringify(value);
}

/** Runs `read` against the event table of a real channel that holds only the given events. */
function withEvents<T>(events: StoredEvent[], read: (sql: SqlStorage) => T): Promise<T> {
  const stub = env.CHANNEL.getByName(uniqueTwitchId());
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  return runInDurableObject(stub, (_instance, storage) => {
    const sql = storage.storage.sql;
    events.forEach((event, index) => {
      const at = event.at ?? 1_000 + index;
      sql.exec(`INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, is_test,
        attempts, deadline_at, payload, plan, render) VALUES (?, ?, 'channel.cheer', '1', ?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
      event.seq ?? index + 1, `delegation-${index}`, at, at, event.status ?? "delegated", event.isTest ? 1 : 0,
      event.attempts ?? 1, event.deadlineAt ?? null, stored(event.plan), stored(event.render));
    });
    return read(sql);
  });
}

const lastOf = (...events: StoredEvent[]) => withEvents(events, findLastDelegation);

describe("findLastDelegation", () => {
  it.each([
    ["failed", "failed", { status: "failed", plan: sent() }],
    ["failed while the stage is still held", "failed", { status: "failed", deadlineAt: 9_000, plan: sent() }],
    ["expired", "failed", { status: "expired", plan: sent() }],
    ["ignored", "failed", { status: "ignored", plan: sent() }],
    ["failed after a started fallback", "failed", { status: "failed", plan: sent({ local: "start_timeout" }) }],
    ["expired while waiting for the fallback", "failed", { status: "expired", plan: sent({ local: "start_timeout" }) }],
    ["a waiting fallback", "fallback", { status: "queued", plan: sent({ local: "start_timeout" }) }],
    ["a playing fallback", "fallback", { status: "playing", deadlineAt: 9_000, plan: sent({ local: "start_timeout" }) }],
    ["a finished fallback", "fallback", { status: "done", plan: sent({ local: "start_timeout" }) }],
    ["a confirmed end", "played", { plan: sent(), render: state("done") }],
    ["an end without confirmation", "unconfirmed", { plan: sent(), render: state("delegated") }],
    ["an end without render", "unconfirmed", { plan: sent() }],
    ["a running job", "running", { deadlineAt: 9_000, plan: sent(), render: state("delegated") }],
    ["a running request", "running", { status: "delegating", deadlineAt: 9_000, plan: sent(), render: state("posting") }],
    ["an event queued for another attempt", "running", { status: "queued", plan: sent() }]
  ] as Array<[string, string, StoredEvent]>)("maps every stored state to an outcome: %s", async (_name, outcome, event) => {
    expect(await lastOf(event)).toEqual({ seq: 1, at: 1_000, type: "channel.cheer", outcome });
  });

  it("ignores tests, replays and fallbacks without a call", async () => {
    expect(await lastOf(
      { plan: sent(), render: state("done") },
      { isTest: true, plan: sent() },
      { status: "done", attempts: 0, plan: { replay_of: 1, actions: [] }, render: { topfi: { state: "done", status: 202 } } },
      { status: "done", attempts: 0, plan: { topfi: { local: "disabled" } }, render: state("local") }
    )).toMatchObject({ seq: 1, outcome: "played" });
  });

  it("treats an ambiguous legacy row as unconfirmed", async () => {
    expect(await lastOf({ plan: { topfi: { job_id: "job_abcdefgh" } }, render: state("delegated") }))
      .toMatchObject({ outcome: "unconfirmed" });
  });

  it.each([
    ["a job", { plan: { topfi: { job_id: "job_abcdefgh" } } }],
    ["a possible playback", { plan: { topfi: { job_id: null, may_play_until: 5_000 } } }],
    ["an HTTP status", { plan: { topfi: { job_id: null } }, render: { topfi: { state: "failed", status: 503 } } }]
  ] as Array<[string, StoredEvent]>)("counts legacy rows only with proof of a request: %s", async (_name, proof) => {
    expect(await lastOf(
      { status: "failed", ...proof },
      { status: "failed", plan: { topfi: { job_id: null } }, render: { topfi: { state: "failed", status: null } } }
    )).toMatchObject({ seq: 1, outcome: "failed" });
  });

  it("breaks ties by sequence", async () => {
    expect(await lastOf(
      { at: 1_000, seq: 8, plan: sent() },
      { at: 1_000, seq: 9, plan: sent() },
      { at: 1_000, seq: 7, plan: sent() }
    )).toMatchObject({ seq: 9 });
  });

  it("survives broken plan and render json", async () => {
    expect(await lastOf(
      { plan: sent(), render: "{broken" },
      { plan: "{broken", render: "{broken" },
      { plan: "[]", render: "null" },
      { plan: { topfi: "text" }, render: { topfi: [] } },
      {}
    )).toMatchObject({ seq: 1, outcome: "unconfirmed" });
  });

  it("walks event_recent without sorting all rows", async () => {
    const events = Array.from({ length: 40 }, (): StoredEvent => ({ plan: sent() }));
    const { steps, rowsRead } = await withEvents(events, (sql) => {
      const calls: Array<{ query: string; cursor: { rowsRead: number } }> = [];
      findLastDelegation({ exec: (query: string, ...bindings: SqlStorageValue[]) => {
        const cursor = sql.exec(query, ...bindings);
        calls.push({ query, cursor });
        return cursor;
      } } as unknown as SqlStorage);
      return {
        rowsRead: calls.reduce((sum, call) => sum + call.cursor.rowsRead, 0),
        steps: calls.flatMap((call) =>
          sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${call.query}`).toArray().map((step) => step.detail))
      };
    });
    expect(steps).toEqual(["SCAN event USING INDEX event_recent"]);
    expect(rowsRead).toBeLessThan(10);
  });
});
