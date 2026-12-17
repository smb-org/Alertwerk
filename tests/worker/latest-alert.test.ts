import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { findLatestAlert } from "../../src/channel/latest-alert";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const channelStubs = new Set<ChannelAlarmStub>();
afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), new Set()));

interface StoredEvent {
  type: string;
  at: number;
  seq?: number;
  status?: string;
  isTest?: boolean;
  plan?: unknown;
  render?: unknown;
}

const alertPlan = { actions: [{ type: "alert", alert_id: 1 }] };
const chatPlan = { actions: [{ type: "chat_reply", mode: "fixed", text: "Hi" }] };

/** Strings are stored as they are, so that a test can store broken JSON. */
function stored(value: unknown): string | null {
  return value === undefined ? null : typeof value === "string" ? value : JSON.stringify(value);
}

/** Runs `read` against the event table of a real channel that holds only the given events. */
function withEvents<T>(events: StoredEvent[], read: (sql: SqlStorage) => T): Promise<T> {
  const stub = env.CHANNEL.getByName(uniqueTwitchId());
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  return runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    events.forEach((event, index) => {
      sql.exec(`INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, is_test,
        payload, plan, render) VALUES (?, ?, ?, '1', ?, ?, ?, ?, '{}', ?, ?)`, event.seq ?? index + 1, `latest-${index}`,
      event.type, event.at, event.at, event.status ?? "done", event.isTest ? 1 : 0, stored(event.plan), stored(event.render));
    });
    return read(sql);
  });
}

const latestOf = (...events: StoredEvent[]) => withEvents(events, findLatestAlert);

describe("findLatestAlert", () => {
  it("finds the latest alert behind newer events without an alert", async () => {
    expect(await latestOf(
      { type: "channel.follow", at: 1_000, plan: alertPlan },
      { type: "channel.raid", at: 2_000, plan: alertPlan },
      { type: "channel.chat.message", at: 3_000, plan: chatPlan },
      { type: "channel.chat.message", at: 4_000, plan: chatPlan }
    )).toEqual({ at: 2_000, type: "channel.raid" });
  });

  it("breaks ties of the latest alert by sequence", async () => {
    expect(await latestOf(
      { type: "channel.raid", at: 1_000, seq: 8, plan: alertPlan },
      { type: "channel.cheer", at: 1_000, seq: 9, plan: alertPlan },
      { type: "channel.follow", at: 1_000, seq: 7, plan: alertPlan }
    )).toEqual({ at: 1_000, type: "channel.cheer" });
  });

  it("counts a Topfi action with only a fallback alert", async () => {
    expect(await latestOf(
      { type: "channel.cheer", at: 1_000, status: "delegated", plan: { actions: [{ type: "topfi", fallback_alert_id: 1 }] } },
      { type: "channel.raid", at: 2_000, plan: { actions: [{ type: "topfi", fallback_alert_id: null }] } }
    )).toEqual({ at: 1_000, type: "channel.cheer" });
  });

  it("counts an event that only has a stored scene", async () => {
    expect(await latestOf(
      { type: "channel.raid", at: 1_000, plan: chatPlan, render: { scene: { layers: [] } } }
    )).toEqual({ at: 1_000, type: "channel.raid" });
  });

  it("ignores alert actions without a positive id", async () => {
    expect(await latestOf(
      { type: "channel.raid", at: 1_000, plan: { actions: [{ type: "alert", alert_id: 0 }] } },
      { type: "channel.follow", at: 2_000, plan: { actions: [{ type: "alert", alert_id: null }] } },
      { type: "channel.cheer", at: 3_000, plan: { actions: [{ type: "topfi", fallback_alert_id: 0 }] } }
    )).toBeNull();
  });

  it("ignores test events, stream events and events that never reached the stage", async () => {
    expect(await latestOf(
      { type: "channel.follow", at: 1_000, plan: alertPlan },
      { type: "channel.raid", at: 2_000, plan: alertPlan, isTest: true },
      { type: "stream.online", at: 3_000, plan: alertPlan },
      { type: "channel.raid", at: 4_000, plan: alertPlan, status: "expired" },
      { type: "channel.raid", at: 5_000, plan: alertPlan, status: "pending_eval" }
    )).toEqual({ at: 1_000, type: "channel.follow" });
  });

  it("returns null when no event qualifies", async () => {
    expect(await latestOf()).toBeNull();
    expect(await latestOf(
      { type: "channel.chat.message", at: 1_000, plan: chatPlan },
      { type: "channel.raid", at: 2_000, plan: "{broken", render: "{broken" },
      { type: "channel.raid", at: 3_000 }
    )).toBeNull();
  });

  it("stops reading at the first hit", async () => {
    const events: StoredEvent[] = Array.from({ length: 40 }, (_, index) => (
      { type: "channel.follow", at: 1_000 + index, plan: alertPlan }));
    const rowsRead = await withEvents(events, (sql) => {
      const cursors: Array<{ rowsRead: number }> = [];
      findLatestAlert({ exec: (query: string, ...bindings: SqlStorageValue[]) => {
        const cursor = sql.exec(query, ...bindings);
        cursors.push(cursor);
        return cursor;
      } } as unknown as SqlStorage);
      return cursors.reduce((sum, cursor) => sum + cursor.rowsRead, 0);
    });
    expect(rowsRead).toBeGreaterThan(0);
    expect(rowsRead).toBeLessThan(10);
  });
});
