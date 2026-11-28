import { env } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { describe, expect, it, vi } from "vitest";
import { EVENT_TYPES } from "../../src/shared/types";
import { computeNextAlarm, runVersionedMigrations, type AlarmWork } from "../../src/channel";
import { signLink } from "../../src/crypto";
import type { WorkerEnvironment } from "../../src/index";

const workerEnv = env as unknown as WorkerEnvironment;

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
    seededAlerts: Array<{ name: string; doc: string }>;
    soundMetadata: { mime: string; duration_ms: number | null } | null;
    eventColumns: string[];
    ruleColumns: string[];
  }>;
  runMigrationsForTest(): Promise<void>;
  scheduleAlarmForTest(at: number): Promise<void>;
  deleteAlarmForTest(): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  ownerHelloAtForTest(role: "overlay" | "stage" | "goal"): number | null;
  insertFixtureEvents(input: {
    count: number;
    status: string;
    deadlineAt?: number | null;
    nextTryAt?: number | null;
    fxPending?: boolean;
    fxDueAt?: number | null;
    receivedAt?: number;
    phase?: string | null;
    startedSeen?: boolean;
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

  it("matches the spec columns for event and rule", async () => {
    const snapshot = await channel("schema-columns").inspectSchema();

    expect(snapshot.eventColumns).toEqual([
      "seq", "message_id", "event_type", "event_version", "topfi_id", "user_id", "user_login", "user_name",
      "received_at", "occurred_at", "status", "phase", "rule_id", "choice_index", "blocked", "is_test", "opts",
      "priority", "delivery_id", "owner_gen", "started_seen", "deadline_at", "attempts", "next_try_at", "fx_pending",
      "fx_due_at", "payload", "plan", "render"
    ]);
    expect(snapshot.ruleColumns).toEqual([
      "id", "event_type", "position", "enabled", "name", "conditions", "text_override", "cooldown_s", "cooldown_scope",
      "priority", "is_fallback", "always_actions", "choices", "needs_remote", "tts_user_text", "updated_at"
    ]);
  });

  it("runs numbered migrations twice and applies a simulated v4 column once", async () => {
    const instance = channel("migration-twice");
    await instance.runMigrationsForTest();
    await instance.runMigrationsForTest();
    expect((await instance.inspectSchema()).schemaVersion).toBe("3");

    let version = 3;
    let columnAdds = 0;
    const columns = new Set(["seq"]);
    const futureStep = {
      version: 4,
      statements: ["ALTER TABLE event ADD COLUMN retry_metadata TEXT"]
    };
    const applyStep = (): void => {
      if (columns.has("retry_metadata")) throw new Error("duplicate_column");
      columnAdds += 1;
      columns.add("retry_metadata");
    };
    version = runVersionedMigrations(version, [futureStep], applyStep);
    version = runVersionedMigrations(version, [futureStep], applyStep);

    expect(version).toBe(4);
    expect(columnAdds).toBe(1);
    expect([...columns]).toEqual(["seq", "retry_metadata"]);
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

  it("seeds non-overlapping text rectangles and an audible sound duration", async () => {
    const seeded = await channel("seed-geometry").inspectSchema();

    for (const alert of seeded.seededAlerts) {
      const layers = JSON.parse(alert.doc) as { layers: Array<{ type: string; id: string; x: number; y: number; w: number; h: number }> };
      const text = layers.layers.filter((layer) => layer.type === "text");
      for (let left = 0; left < text.length; left += 1) {
        for (let right = left + 1; right < text.length; right += 1) {
          const a = text[left]!;
          const b = text[right]!;
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlap, `${alert.name}: ${a.id} overlaps ${b.id}`).toBe(false);
        }
      }
    }
    expect(seeded.soundMetadata).toEqual({ mime: "audio/mpeg", duration_ms: 600 });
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

describe("ChannelObject alarm", () => {
  it("advances expired queue and holder rows without leaving a due alarm loop", async () => {
    const stub = env.CHANNEL.getByName("alarm-expiry");
    const instance = stub as unknown as ChannelTestStub;
    const now = Date.now();
    const expiredQueue = await instance.insertFixtureEvents({
      count: 1, status: "queued", receivedAt: now - 120_001
    });
    const expiredHolder = await instance.insertFixtureEvents({
      count: 1, status: "playing", phase: "sent", deadlineAt: now - 1, startedSeen: false
    });
    const pendingRetry = await instance.insertFixtureEvents({
      count: 1, status: "delegating", phase: "retry", nextTryAt: now - 1
    });
    const seqs = [...expiredQueue.seqs, ...expiredHolder.seqs, ...pendingRetry.seqs];
    await instance.scheduleAlarmForTest(now + 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await instance.eventStatuses(seqs)).toEqual([
      `${seqs[0]}:expired`, `${seqs[1]}:expired`, `${seqs[2]}:delegating`
    ]);
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm === null || nextAlarm > now).toBe(true);
  });

  it("uses the holder deadline state transitions", async () => {
    const cases = [
      { name: "started", status: "playing", phase: "sent", startedSeen: true, expected: "failed" },
      { name: "retry", status: "delegating", phase: "retry", startedSeen: false, expected: "failed" },
      { name: "delegated", status: "delegated", phase: "delegated", startedSeen: false, expected: "delegated" }
    ];
    for (const fixture of cases) {
      const stub = env.CHANNEL.getByName(`alarm-${fixture.name}`);
      const instance = stub as unknown as ChannelTestStub;
      const now = Date.now();
      const result = await instance.insertFixtureEvents({
        count: 1, status: fixture.status, phase: fixture.phase, startedSeen: fixture.startedSeen, deadlineAt: now - 1
      });
      await instance.scheduleAlarmForTest(now + 60_000);

      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await instance.eventStatuses(result.seqs)).toEqual([`${result.seqs[0]}:${fixture.expected}`]);
      expect(await instance.getStageHolder()).toBe(null);
    }
  });
});

describe("ChannelObject WebSocket roles", () => {
  it("requires a valid role-specific hello before overlay or stage ownership", async () => {
    const stub = env.CHANNEL.getByName("40001") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      ownerHelloAtForTest(role: "overlay" | "stage" | "goal"): Promise<number | null>;
    };
    const overlay = await openSocket(stub, "40001", "overlay");
    const stage = await openSocket(stub, "40001", "stage");

    expect(await stub.ownerHelloAtForTest("overlay")).toBe(null);
    expect(await stub.ownerHelloAtForTest("stage")).toBe(null);
    stage.send(JSON.stringify({ t: "hello", v: 1, w: 1920 }));
    await vi.waitFor(() => expect(stage.readyState).toBe(WebSocket.CLOSED));
    expect(await stub.ownerHelloAtForTest("stage")).toBe(null);

    const validStage = await openSocket(stub, "40001", "stage");
    validStage.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => {
      expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(0);
      expect(await stub.ownerHelloAtForTest("stage")).toBeGreaterThan(0);
    });
  });

  it("closes an overlay socket when it sends a stage-only message", async () => {
    const stub = env.CHANNEL.getByName("40002") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      ownerHelloAtForTest(role: "overlay" | "stage" | "goal"): Promise<number | null>;
    };
    const overlay = await openSocket(stub, "40002", "overlay");
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    overlay.send(JSON.stringify({ t: "topfi_msg", type: "ready" }));
    await vi.waitFor(() => expect(overlay.readyState).toBe(WebSocket.CLOSED));
  });

  it("recomputes the alarm when a non-owner socket closes", async () => {
    const stub = env.CHANNEL.getByName("40003") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      deleteAlarmForTest(): Promise<void>;
      getAlarmForTest(): Promise<number | null>;
      insertFixtureEvents(input: { count: number; status: string; receivedAt: number }): Promise<unknown>;
    };
    const now = Date.now();
    await stub.insertFixtureEvents({ count: 1, status: "queued", receivedAt: now });
    await stub.deleteAlarmForTest();
    const socket = await openSocket(stub, "40003", "overlay");
    socket.close();

    await vi.waitFor(async () => {
      const nextAlarm = await stub.getAlarmForTest();
      expect(nextAlarm).not.toBe(null);
      expect(nextAlarm!).toBeGreaterThan(now);
    });
  });
});

async function openSocket(
  stub: { fetch(request: Request): Promise<Response>; activate(channelId: string): Promise<void> },
  channelId: string,
  role: "overlay" | "stage",
): Promise<WebSocket> {
  await stub.activate(channelId);
  const code = role === "overlay" ? "o" : "s";
  const token = await signLink(workerEnv.LINK_KEY!, channelId, code, 0);
  const response = await stub.fetch(new Request(`https://alertwerk.test/ws?r=${role}`, {
    headers: {
      upgrade: "websocket",
      "sec-websocket-protocol": `alertwerk.v1, tok.${token}`
    }
  }));
  expect(response.status).toBe(101);
  const socket = (response as Response & { webSocket: WebSocket }).webSocket;
  socket.accept();
  return socket;
}
