import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureFor } from "../../src/fixtures";
import type { EventType, RuleCondition } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface ConditionsChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    options?: unknown): Promise<string>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  statsForTest(): Promise<Array<{ session_id: number; event_type: string; n: number; amount: number }>>;
  streamSnapshotForTest(): Promise<{ live: boolean | null; sessions: Array<{ id: number; ended_at: number | null }> }>;
  rowCountsForTest(): Promise<Record<string, number>>;
  setConfigForTest(patch: Record<string, unknown>): Promise<void>;
  setLegacyRuleConditionsForTest(ruleId: number, conditions: { v: 1; all: RuleCondition[] }): Promise<void>;
}

const conditionChannels = new Set<ChannelAlarmStub>();

function channel(id: string): ConditionsChannel {
  const stub = env.CHANNEL.getByName(id);
  conditionChannels.add(stub as unknown as ChannelAlarmStub);
  return stub as unknown as ConditionsChannel;
}

async function addRule(instance: ConditionsChannel, type: EventType, conditions: RuleCondition[] = [],
  name = "Snapshot fixture"): Promise<number> {
  const isSub = type === "channel.subscribe" || type === "channel.subscription.message";
  const ruleType = isSub ? "alertwerk.sub" : type;
  const ruleName = isSub && name === "Snapshot fixture"
    ? `${name} ${type === "channel.subscribe" ? "new" : "renewal"}` : name;
  const response = await instance.fetch(new Request("https://channel.internal/rules", {
    method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: ruleType, name: ruleName, enabled: true, priority: 0,
      conditions: { v: 1, all: isSub ? [{ field: "ctx.sub_kind", op: "eq",
        value: type === "channel.subscribe" ? "new" : "renewal" }, ...conditions] : conditions },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
  }));
  if (response.status !== 201) throw new Error(`rule_fixture_failed:${response.status}:${await response.text()}`);
  return (await response.json() as { id: number }).id;
}

function plan(row: Record<string, unknown> | null): Record<string, unknown> {
  return JSON.parse(String(row?.plan)) as Record<string, unknown>;
}

function context(row: Record<string, unknown> | null): Record<string, unknown> {
  return plan(row).ctx as Record<string, unknown>;
}

afterEach(async () => cleanupWorkerTestEnvironment(conditionChannels, new Set(), new Set()));

describe("ingest-time condition snapshots", () => {
  it("captures first_sub, raid_count, session totals, and is_live in real decisions", async () => {
    const instance = channel("7401");
    await instance.activate("7401");
    await addRule(instance, "channel.subscribe", [{ field: "ctx.first_sub", op: "eq", value: true }]);
    await addRule(instance, "channel.subscription.message", [{ field: "ctx.first_sub", op: "eq", value: true }]);
    await addRule(instance, "channel.raid", [
      { field: "ctx.raid_count", op: "eq", value: 0 },
      { field: "ctx.session_amount", op: "eq", value: 5 }
    ]);
    await addRule(instance, "channel.subscription.gift", [{ field: "ctx.session_amount", op: "eq", value: 5 }]);
    await addRule(instance, "channel.cheer", [
      { field: "ctx.session_count", op: "gte", value: 1 },
      { field: "ctx.session_amount", op: "gte", value: 100 },
      { field: "ctx.is_live", op: "eq", value: false }
    ]);

    const now = Date.now();
    const sub = fixtureFor("channel.subscribe", { broadcasterId: "7401", actorId: "sub-user" });
    await instance.ingest("channel.subscribe", "1", "condition-sub-first", now, sub);
    expect(context(await instance.eventByMessageIdForTest("condition-sub-first"))).toMatchObject({ first_sub: true });

    const resub = fixtureFor("channel.subscription.message", { broadcasterId: "7401", actorId: "resub-user" });
    await instance.ingest("channel.subscription.message", "1", "condition-resub-first", now + 1, resub);
    expect(context(await instance.eventByMessageIdForTest("condition-resub-first"))).toMatchObject({ first_sub: true });
    await instance.ingest("channel.subscribe", "1", "condition-sub-repeat", now + 2,
      fixtureFor("channel.subscribe", { broadcasterId: "7401", actorId: "resub-user" }));
    expect(context(await instance.eventByMessageIdForTest("condition-sub-repeat"))).toMatchObject({ first_sub: false });

    const testSub = fixtureFor("channel.subscribe", { broadcasterId: "7401", actorId: "test-only-user" });
    await instance.ingest("channel.subscribe", "1", "condition-sub-test", now + 3, testSub, { isTest: true });
    expect(context(await instance.eventByMessageIdForTest("condition-sub-test"))).toMatchObject({ first_sub: true });
    await instance.ingest("channel.subscribe", "1", "condition-sub-after-test", now + 4, testSub);
    expect(context(await instance.eventByMessageIdForTest("condition-sub-after-test"))).toMatchObject({ first_sub: true });

    const raid = fixtureFor("channel.raid", { broadcasterId: "7401", actorId: "raider-user" });
    await instance.ingest("channel.raid", "1", "condition-raid-first", now + 5, raid);
    await instance.ingest("channel.raid", "1", "condition-raid-second", now + 6, raid);
    expect(context(await instance.eventByMessageIdForTest("condition-raid-first"))).toMatchObject({ raid_count: 0 });
    expect(context(await instance.eventByMessageIdForTest("condition-raid-first")))
      .toMatchObject({ raid_count: 0, session_amount: 5 });
    expect(context(await instance.eventByMessageIdForTest("condition-raid-second")))
      .toMatchObject({ raid_count: 1, session_amount: 10 });

    await instance.ingest("channel.subscription.gift", "1", "condition-gift-amount", now + 7,
      { ...fixtureFor("channel.subscription.gift", { broadcasterId: "7401", actorId: "gifter-user" }), total: 5 });
    expect(context(await instance.eventByMessageIdForTest("condition-gift-amount"))).toMatchObject({ session_amount: 5 });

    const cheer = fixtureFor("channel.cheer", { broadcasterId: "7401", actorId: "bits-user" });
    await instance.ingest("channel.cheer", "1", "condition-cheer-first", now + 8, cheer);
    expect(context(await instance.eventByMessageIdForTest("condition-cheer-first")))
      .toMatchObject({ session_count: 1, session_amount: 100, is_live: false });
    await instance.ingest("stream.online", "1", "condition-stream-online", now + 8,
      fixtureFor("stream.online", { broadcasterId: "7401" }));
    await instance.ingest("channel.cheer", "1", "condition-cheer-live", now + 9, cheer);
    expect(context(await instance.eventByMessageIdForTest("condition-cheer-live")))
      .toMatchObject({ session_count: 1, session_amount: 100, is_live: true });
    expect((await instance.streamSnapshotForTest()).sessions).toHaveLength(1);
    await instance.ingest("stream.offline", "1", "condition-stream-offline", now + 10,
      fixtureFor("stream.offline", { broadcasterId: "7401" }));
    await instance.ingest("channel.cheer", "1", "condition-cheer-offline", now + 11, cheer);
    expect(context(await instance.eventByMessageIdForTest("condition-cheer-offline"))).toMatchObject({ is_live: false });
    expect(await instance.statsForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ session_id: 0, event_type: "channel.cheer", n: 2, amount: 200 }),
      expect.objectContaining({ session_id: 1, event_type: "channel.cheer", n: 1, amount: 100 })
    ]));
  });

  it("uses timezone-aware local time, inclusive combo edges, and counts test events without recent writes", async () => {
    const instance = channel("7402");
    await instance.activate("7402");
    await addRule(instance, "channel.raid", [{ field: "ctx.local_time", op: "between",
      value: { from: "00:00", to: "23:59", days: [1, 2, 3, 4, 5, 6, 7] } }]);
    const raid = fixtureFor("channel.raid", { broadcasterId: "7402", actorId: "clock-user" });
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    await instance.setConfigForTest({ timezone: "America/New_York" });
    await instance.ingest("channel.raid", "1", "clock-new-york", Date.now(), raid);
    expect(context(await instance.eventByMessageIdForTest("clock-new-york")).local_time).toMatchObject({ time: "03:30", day: 7 });
    await instance.setConfigForTest({ timezone: "Asia/Tokyo" });
    await instance.ingest("channel.raid", "1", "clock-tokyo", Date.now(), raid);
    expect(context(await instance.eventByMessageIdForTest("clock-tokyo")).local_time).toMatchObject({ time: "16:30" });
    await instance.setConfigForTest({ timezone: "Invalid/Zone" });
    await instance.ingest("channel.raid", "1", "clock-invalid-zone", Date.now(), raid);
    expect(context(await instance.eventByMessageIdForTest("clock-invalid-zone")).local_time).toMatchObject({ time: "08:30" });

    const combos = channel("7403");
    await combos.activate("7403");
    await addRule(combos, "channel.cheer", [
      { field: "ctx.event_rate", op: "gte", value: 1 },
      { field: "ctx.combo", op: "gte", value: { n: 2, minutes: 1, scope: "same_user" } },
      { field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } }
    ]);
    const start = Date.now();
    const cheer = (actorId: string) => fixtureFor("channel.cheer", { broadcasterId: "7403", actorId });
    await combos.ingest("channel.cheer", "1", "combo-a", start, cheer("combo-user-a"));
    vi.setSystemTime(new Date(start + 1));
    await combos.ingest("channel.cheer", "1", "combo-b", start + 1, cheer("combo-user-b"));
    vi.setSystemTime(new Date(start + 60_000));
    await combos.ingest("channel.cheer", "1", "combo-edge", start + 60_000, cheer("combo-user-a"));
    expect(context(await combos.eventByMessageIdForTest("combo-edge")).combo).toMatchObject({
      by_minutes: { "1": { any: 3, same_user: 2 }, "5": { any: 3, same_user: 2 } }
    });
    const recentBeforeTest = (await combos.rowCountsForTest()).recent;
    vi.setSystemTime(new Date(start + 120_000));
    await combos.ingest("channel.cheer", "1", "combo-test", start + 120_000, cheer("combo-user-a"), { isTest: true });
    expect(context(await combos.eventByMessageIdForTest("combo-test")).event_rate).toBe(2);
    expect((await combos.rowCountsForTest()).recent).toBe(recentBeforeTest);
    expect(await combos.statsForTest()).not.toContainEqual(expect.objectContaining({
      event_type: "channel.cheer", n: 4
    }));
  });

  it("uses distinct lookback counts when two ordered rules request different combo windows", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-11-29T15:00:00.000Z").getTime();
    vi.setSystemTime(new Date(start));
    const instance = channel("7405");
    await instance.activate("7405");
    const shortRule = await addRule(instance, "channel.follow", [
      { field: "ctx.combo", op: "gte", value: { n: 2, minutes: 1, scope: "any" } }
    ], "Short combo window");
    const longRule = await addRule(instance, "channel.follow", [
      { field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } }
    ], "Long combo window");
    const follow = fixtureFor("channel.follow", { broadcasterId: "7405", actorId: "window-user" });

    vi.setSystemTime(new Date(start - 180_000));
    await instance.ingest("channel.follow", "2", "combo-long-only-first", Date.now(), follow);
    vi.setSystemTime(new Date(start - 120_000));
    await instance.ingest("channel.follow", "2", "combo-long-only-second", Date.now(), follow);
    vi.setSystemTime(new Date(start));
    await instance.ingest("channel.follow", "2", "combo-long-window-match", Date.now(), follow);

    await expect(instance.eventByMessageIdForTest("combo-long-window-match")).resolves.toMatchObject({
      rule_id: longRule, status: "ignored"
    });
    expect(longRule).toBeGreaterThan(shortRule);
    expect(context(await instance.eventByMessageIdForTest("combo-long-window-match")).combo).toMatchObject({
      by_minutes: { "1": { any: 1 }, "5": { any: 3 } }
    });
  });

  it("falls through to the Sonst rule when a legacy remote condition has a local miss", async () => {
    const instance = channel("7406");
    await instance.activate("7406");
    const remoteRule = await addRule(instance, "channel.follow", [
      { field: "twitch.user_name", op: "eq", value: "Someone Else" }
    ], "Legacy remote rule");
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    await instance.setLegacyRuleConditionsForTest(remoteRule, { v: 1, all: [
      { field: "twitch.user_name", op: "eq", value: "Someone Else" },
      { field: "ctx.role", op: "in", value: ["mod"] }
    ] });
    const follow = fixtureFor("channel.follow", { broadcasterId: "7406", actorId: "legacy-remote-viewer" });
    await instance.ingest("channel.follow", "2", "legacy-remote-local-miss", Date.now(), follow);

    await expect(instance.eventByMessageIdForTest("legacy-remote-local-miss")).resolves.toMatchObject({
      status: "queued", rule_id: fallback.id
    });
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 1 });
    expect((await instance.eventByMessageIdForTest("legacy-remote-local-miss"))?.status).not.toBe("pending_eval");
  });

  it("keeps gift recipients out of event_rate while counting the organic subscription", async () => {
    const instance = channel("7404");
    await instance.activate("7404");
    await addRule(instance, "channel.subscribe", [{ field: "ctx.event_rate", op: "gte", value: 1 }]);
    const start = Date.now();
    await instance.ingest("channel.subscribe", "1", "gift-recipient-not-recent", start,
      { ...fixtureFor("channel.subscribe", { broadcasterId: "7404", actorId: "recipient-user" }), is_gift: true });
    await instance.ingest("channel.subscribe", "1", "organic-sub-after-gift", start + 1,
      fixtureFor("channel.subscribe", { broadcasterId: "7404", actorId: "organic-user" }));
    await expect(instance.eventByMessageIdForTest("gift-recipient-not-recent")).resolves.toMatchObject({ status: "ignored" });
    expect(context(await instance.eventByMessageIdForTest("organic-sub-after-gift"))).toMatchObject({ event_rate: 1 });
    expect((await instance.rowCountsForTest()).recent).toBe(1);
  });
});
