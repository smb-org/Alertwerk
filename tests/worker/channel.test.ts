import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { EVENT_TYPES } from "../../src/types";
import { computeNextAlarm, type AlarmWork } from "../../src/channel";

interface ChannelTestStub {
  ensureSeeded(): Promise<void>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown, opts?: unknown): Promise<"invalid_input" | "not_implemented">;
  inspectSchema(): Promise<{
    tables: string[];
    indexes: string[];
    indexDefinitions: Record<string, string>;
    fallbackCounts: Record<string, number>;
    alertNames: string[];
    schemaVersion: string | null;
  }>;
  insertFixtureEvents(input: {
    count: number;
    status: string;
    deadlineAt?: number | null;
    nextTryAt?: number | null;
    fxPending?: boolean;
    fxDueAt?: number | null;
  }): Promise<{ seqs: number[]; rejected: boolean }>;
  getStageHolder(): Promise<{ seq: number; deadline_at: number } | null>;
  eventStatuses(seqs: number[]): Promise<string[]>;
  trim(now: number): Promise<number>;
}

function channel(name: string): ChannelTestStub {
  return env.CHANNEL.getByName(name) as unknown as ChannelTestStub;
}

describe("ChannelObject schema and seed", () => {
  it("validates ingest input before returning the L0 not-implemented result", async () => {
    const instance = channel("ingest");
    expect(await instance.ingest("channel.raid", "1", "test-1", Date.now(),
      { from_broadcaster_user_id: "1" }, { isTest: true, runFx: false })).toBe("not_implemented");
    expect(await instance.ingest("not-an-event", "1", "test-2", Date.now(), {})).toBe("invalid_input");
  });

  it("creates every final table and index", async () => {
    const snapshot = await channel("schema").inspectSchema();

    expect(snapshot.tables).toEqual([
      "alert", "cooldown", "counter", "event", "kv", "list_member", "media", "raider", "recent", "rule",
      "seen_id", "session", "stat", "sub_merge", "sub_seen", "user_cache", "user_list"
    ]);
    expect(snapshot.indexes).toEqual([
      "event_fx", "event_one_holder", "event_queue", "event_recent", "list_member_list", "recent_type_at",
      "rule_one_fallback", "rule_type_pos"
    ]);
    expect(snapshot.indexDefinitions.event_one_holder).toContain("WHERE deadline_at IS NOT NULL");
  });

  it("seeds once with one Sonst rule per event type and starter alerts", async () => {
    const instance = channel("seed");
    await instance.ensureSeeded();
    await instance.ensureSeeded();
    const snapshot = await instance.inspectSchema();

    expect(snapshot.schemaVersion).toBe("3");
    expect(snapshot.fallbackCounts).toEqual(Object.fromEntries(EVENT_TYPES.map((type) => [type, 1])));
    expect(snapshot.alertNames).toEqual(expect.arrayContaining(["Standard", "Raid", "Follow-Welle"]));
  });

  it("rejects a second stage holder through the unique index", async () => {
    const instance = channel("holder");
    const first = await instance.insertFixtureEvents({ count: 1, status: "playing", deadlineAt: 50_000 });
    expect(first.rejected).toBe(false);

    const second = await instance.insertFixtureEvents({ count: 1, status: "delegating", deadlineAt: 60_000 });
    expect(second.rejected).toBe(true);
    expect(await instance.getStageHolder()).toMatchObject({ deadline_at: 50_000 });
  });

  it("trims old completed rows while preserving queued and held rows", async () => {
    const instance = channel("trim");
    const queuedSeq = (await instance.insertFixtureEvents({ count: 1, status: "queued" })).seqs[0]!;
    const pendingEvalSeq = (await instance.insertFixtureEvents({ count: 1, status: "pending_eval" })).seqs[0]!;
    const delegatingSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegating" })).seqs[0]!;
    const retrySeq = (await instance.insertFixtureEvents({ count: 1, status: "done", nextTryAt: 90_000 })).seqs[0]!;
    const fxSeq = (await instance.insertFixtureEvents({ count: 1, status: "done", fxPending: true, fxDueAt: 90_000 })).seqs[0]!;
    const holderSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegating", deadlineAt: 80_000 })).seqs[0]!;
    await instance.insertFixtureEvents({ count: 505, status: "done" });

    const removed = await instance.trim(100_000);
    const snapshot = await instance.inspectSchema();
    const holder = await instance.getStageHolder();

    expect(removed).toBe(5);
    expect(snapshot.tables).toContain("event");
    expect(holder).toMatchObject({ seq: holderSeq, deadline_at: 80_000 });
    expect(await instance.eventStatuses([queuedSeq, pendingEvalSeq, delegatingSeq, retrySeq, fxSeq, holderSeq])).toEqual([
      `${queuedSeq}:queued`, `${pendingEvalSeq}:pending_eval`, `${delegatingSeq}:delegating`, `${retrySeq}:done`,
      `${fxSeq}:done`, `${holderSeq}:delegating`
    ]);
    expect((await instance.insertFixtureEvents({ count: 0, status: "done" })).seqs).toEqual([]);
    expect(queuedSeq).toBeGreaterThan(0);
  });
});

describe("computeNextAlarm", () => {
  const noWork: AlarmWork = { cleanupAt: 10_000 };

  it("schedules cleanup when the queue is empty", () => {
    expect(computeNextAlarm(1_000, noWork)).toBe(10_000);
  });

  it("keeps the stage holder deadline as the next wake", () => {
    expect(computeNextAlarm(1_000, { ...noWork, holderDeadline: 5_000 })).toBe(5_000);
  });

  it("waits for expiry when queued work has no owner socket", () => {
    expect(computeNextAlarm(1_000, {
      cleanupAt: 500_000,
      queued: { oldestReceivedAt: 500, deliverable: false }
    })).toBe(120_500);
  });

  it("runs due retries now without creating a future polling loop", () => {
    expect(computeNextAlarm(2_000, { ...noWork, retryAt: 1_500 })).toBe(2_000);
  });
});
