import { env } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runInDurableObject } from "cloudflare:test-internal";
import { describe, expect, it } from "vitest";
import { dropExpiredResubHints, hasSubscribedBefore, rememberResubHint, RESUB_HINT_TTL_MS } from "../../src/channel/prior-sub";

describe("memory for resub notices", () => {
  it("expires, stays bounded and leaves nothing behind", async () => {
    const stub = env.CHANNEL.getByName("prior-sub-hints");
    await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
      const sql = state.storage.sql;
      const stored = () => sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = 'sub_resub_hints'").toArray();
      const known = (userId: string, now: number) => hasSubscribedBefore(sql, { userId, eventAt: now, now, own: null });
      const now = 1_000_000;

      rememberResubHint(sql, "72", now);
      expect(known("72", now + 1)).toBe(true);
      expect(known("73", now + 1)).toBe(false);
      expect(known("72", now + RESUB_HINT_TTL_MS)).toBe(false);

      for (let index = 0; index < 600; index += 1) rememberResubHint(sql, String(1_000 + index), now + 1);
      expect(Object.keys(JSON.parse(stored()[0]!.value) as object)).toHaveLength(500);
      expect(known("1599", now + 2)).toBe(true);

      dropExpiredResubHints(sql, now + 2);
      expect(stored()).toHaveLength(1);
      dropExpiredResubHints(sql, now + 1 + RESUB_HINT_TTL_MS);
      expect(stored()).toEqual([]);
    });
  });
});

describe("evidence of an earlier subscription", () => {
  const now = 1_000_000;

  async function withStorage<T>(name: string, run: (sql: SqlStorage) => T): Promise<T> {
    return await runInDurableObject(env.CHANNEL.getByName(name), (_instance: unknown, state: DurableObjectState) =>
      run(state.storage.sql)) as T;
  }

  function addEvent(sql: SqlStorage, seq: number, userId: string, status: string, type = "channel.subscribe"): void {
    sql.exec(`INSERT INTO event (seq, message_id, event_type, event_version, user_id, received_at, occurred_at, status, payload)
      VALUES (?, ?, ?, '1', ?, ?, ?, ?, '{}')`, seq, `prior-${seq}`, type, userId, now, now, status);
  }

  it("does not read the event log for a first sub", async () => {
    const { rowsRead, plan } = await withStorage("prior-sub-rows-read", (sql) => {
      for (let seq = 1; seq <= 600; seq += 1) addEvent(sql, seq, String(5_000 + seq), "done",
        seq % 2 === 0 ? "channel.subscribe" : "channel.raid");
      addEvent(sql, 601, "71", "pending_eval");
      const calls: Array<{ query: string; bindings: SqlStorageValue[]; cursor: { rowsRead: number } }> = [];
      const counting = { exec: (query: string, ...bindings: SqlStorageValue[]) => {
        const cursor = sql.exec(query, ...bindings);
        calls.push({ query, bindings, cursor });
        return cursor;
      } } as unknown as SqlStorage;
      expect(hasSubscribedBefore(counting, { userId: "72", eventAt: now, now, own: null })).toBe(false);
      expect(hasSubscribedBefore(counting, { userId: "72", eventAt: now, now, own: { seq: 700, received_at: now } })).toBe(false);
      return { rowsRead: calls.reduce((sum, call) => sum + call.cursor.rowsRead, 0),
        plan: calls.flatMap((call) => sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${call.query}`, ...call.bindings)
          .toArray().map((step) => step.detail)) };
    });
    expect(rowsRead).toBeLessThan(10);
    expect(plan.filter((step) => /\bevent\b/u.test(step) && !step.includes("event_queue"))).toEqual([]);
  });

  it("counts waiting subs, waiting resubs and ends before the purchase, but not the event itself", async () => {
    await withStorage("prior-sub-evidence", (sql) => {
      const known = (userId: string, own: { seq: number; received_at: number } | null = null) =>
        hasSubscribedBefore(sql, { userId, eventAt: now, now, own });
      addEvent(sql, 10, "80", "pending_eval");
      expect(known("80")).toBe(true);
      expect(known("80", { seq: 11, received_at: now })).toBe(true);
      expect(known("80", { seq: 10, received_at: now })).toBe(false);

      const addEnd = (seq: number, userId: string, at: number) => sql.exec(
        `INSERT INTO sub_end_reconcile (seq, user_id, message_id, tier, is_gift, received_at, next_at, source_event_at)
         VALUES (?, ?, ?, '1000', 0, ?, ?, ?)`, seq, userId, `end-${seq}`, now, now, at);
      addEnd(20, "81", now - 1);
      addEnd(21, "82", now + 1);
      expect(known("81")).toBe(true);
      expect(known("82")).toBe(false);

      sql.exec(`INSERT INTO sub_message_reconcile (user_id, tier, received_at, next_at, source_event_at, arrival_seq)
        VALUES ('83', '1000', ?, ?, ?, 30)`, now, now, now + 1);
      expect(known("83")).toBe(true);
      expect(known("83", { seq: 29, received_at: now })).toBe(false);
    });
  });
});
