import { env } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureFor } from "../../src/fixtures";
import { EVENT_VERSIONS } from "../../src/channel";
import { EVENT_TYPES, type EventType, type RuleCondition } from "../../src/shared/types";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { cleanupWorkerTestEnvironment } from "./test-lifecycle";

interface BudgetChannel {
  activate(channelId: string): Promise<boolean>;
  drainManualOperationsForTest(): Promise<void>;
  setAlarmSuppressionForTest(suppress: boolean): Promise<void>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  scheduleAlarmForTest(at: number): Promise<void>;
  deleteAlarmForTest(): Promise<void>;
  setConfigForTest(patch: Record<string, unknown>): Promise<void>;
  suppressPendingEvalAlarmForTest(suppressed: boolean): Promise<void>;
  setUserAccessTokenForTest(token: string): Promise<void>;
  fetch(request: Request): Promise<Response>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    options?: unknown): Promise<string>;
  rowCountsForTest(): Promise<Record<string, number>>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  processPendingEvaluationsForTest(): Promise<void>;
  totalSqlRowsWrittenForTest(): Promise<number>;
  setLegacyRuleActionsForTest(ruleId: number, actions: unknown[], choices?: unknown[]): Promise<void>;
  storeUserToken(channelId: string, token: { accessToken: string; refreshToken: string; expiresAt: number;
    scopes: string[] }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  setUserAccessTokenForTest(token: string): Promise<void>;
  setUserValidatedAtForTest(at: number): Promise<void>;
  setEventSubState(state: { ids: string[] }): Promise<void>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown; error?: string }>): Promise<void>;
}

const budgetChannels = new Set<BudgetChannel>();

function channel(id: string): BudgetChannel {
  const instance = env.CHANNEL.getByName(id) as unknown as BudgetChannel;
  budgetChannels.add(instance);
  return instance;
}

async function createRule(instance: BudgetChannel, type: EventType, conditions: RuleCondition[] = [], cooldown = 0): Promise<void> {
  const effectiveCooldown = type === "channel.chat.message" ? Math.max(cooldown, 5) : cooldown;
  const response = await instance.fetch(new Request("https://channel.internal/rules", {
    method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: type, name: "Budget fixture", enabled: true, priority: 0,
      conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: effectiveCooldown,
      cooldown_scope: "user", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
  }));
  if (response.status !== 201) throw new Error(`budget_rule_failed:${response.status}:${await response.text()}`);
}

function chat(channelId: string, actorId: string, message: string, login = "budget_viewer"): Record<string, unknown> {
  return {
    broadcaster_user_id: channelId, broadcaster_user_login: "budget_channel", broadcaster_user_name: "Budget Channel",
    chatter_user_id: actorId, chatter_user_login: login, chatter_user_name: "Budget Viewer",
    message_id: `message-${actorId}-${message}`, message_type: "text",
    message: { text: message, fragments: [{ type: "text", text: message }] }, badges: [], color: null,
    cheer: null, reply: null, channel_points_custom_reward_id: null
  };
}

afterEach(async () => cleanupWorkerTestEnvironment(budgetChannels, new Set(), new Set()));

describe("event write budget", () => {
  it("measures bounded row deltas for every event type while unmatched chat stays write-free", async () => {
    const instance = channel("7618");
    await instance.activate("7618");
    let sequence = 0;
    for (const type of EVENT_TYPES) {
      sequence += 1;
      const before = await instance.rowCountsForTest();
      const writesBefore = await instance.totalSqlRowsWrittenForTest();
      const now = Date.now() + sequence;
      const event = fixtureFor(type, { broadcasterId: "7618", actorId: `actor-${sequence}` });
      const result = await instance.ingest(type, EVENT_VERSIONS[type], `budget-type-${sequence}`, now, event);
      const after = await instance.rowCountsForTest();
      const sqlRowsWritten = await instance.totalSqlRowsWrittenForTest() - writesBefore;
      const delta = Object.fromEntries(Object.keys(after).map((table) => [table, after[table]! - before[table]!])) as
        Record<string, number>;
      if (type === "channel.chat.message") {
        expect(result).toBe("silent");
        expect(sqlRowsWritten).toBe(0);
        expect(Object.values(delta).reduce((sum, count) => sum + count, 0)).toBe(0);
      } else {
        expect(result, type).toBe("accepted");
        expect(delta).toMatchObject({ event: 1, seen_id: 1 });
        expect(sqlRowsWritten, type).toBeGreaterThanOrEqual(2);
        expect(sqlRowsWritten, type).toBeLessThanOrEqual(40);
      }
    }
  });

  it("keeps subscription notice writes bounded and irrelevant notices write-free", async () => {
    const channelId = "7628";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setEventSubState({ ids: ["fixture-chat-sub"] });
    const options = { eventSub: { subscriptionId: "fixture-chat-sub",
      condition: { broadcaster_user_id: channelId, user_id: channelId } } };
    const writesBefore = await instance.totalSqlRowsWrittenForTest();
    const rowsBefore = await instance.rowCountsForTest();

    expect(await instance.ingest("channel.chat.notification", "1", "fixture-write-budget-notice", Date.now(), {
      broadcaster_user_id: channelId, chatter_user_id: "7630", notice_type: "resub",
      resub: { is_prime: false, duration_months: 3 }
    }, options)).toBe("silent");
    const signalWrites = await instance.totalSqlRowsWrittenForTest() - writesBefore;
    expect(signalWrites).toBeGreaterThanOrEqual(2);
    expect(signalWrites).toBeLessThanOrEqual(5);
    expect(await instance.rowCountsForTest()).toMatchObject({ event: rowsBefore.event, seen_id: rowsBefore.seen_id + 1,
      sub_notice: rowsBefore.sub_notice + 1 });

    const filteredWrites = await instance.totalSqlRowsWrittenForTest();
    expect(await instance.ingest("channel.chat.notification", "1", "fixture-write-budget-irrelevant", Date.now(), {
      broadcaster_user_id: channelId, chatter_user_id: "7630", notice_type: "raid"
    }, options)).toBe("silent");
    expect(await instance.totalSqlRowsWrittenForTest()).toBe(filteredWrites);
  });

  it("writes nothing for gift notices without need or of a gift bomb, and little for a single gift", async () => {
    const channelId = "7629";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setEventSubState({ ids: ["fixture-chat-sub"] });
    const options = { eventSub: { subscriptionId: "fixture-chat-sub",
      condition: { broadcaster_user_id: channelId, user_id: channelId } } };
    const notify = async (messageId: string, details: Record<string, unknown>): Promise<number> => {
      const before = await instance.totalSqlRowsWrittenForTest();
      expect(await instance.ingest("channel.chat.notification", "1", messageId, Date.now(), { broadcaster_user_id: channelId,
        chatter_user_id: "7631", chatter_user_login: "gifter", chatter_user_name: "Gifter", ...details }, options)).toBe("silent");
      return await instance.totalSqlRowsWrittenForTest() - before;
    };
    const subGift = (community: string | null, recipient = "7632") => ({ notice_type: "sub_gift", sub_gift: { sub_tier: "1000",
      recipient_user_id: recipient, recipient_user_login: "guest", recipient_user_name: "Guest", community_gift_id: community,
      cumulative_total: 100 } });
    const announce = (id: string, total: number) => ({ notice_type: "community_sub_gift",
      community_sub_gift: { id, total, sub_tier: "1000", cumulative_total: 100 } });
    expect(await notify("no-need-single", subGift(null))).toBe(0);
    expect(await notify("no-need-community", announce("one", 1))).toBe(0);

    const response = await instance.fetch(new Request("https://channel.internal/rules", { method: "POST",
      headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.subscription.gift", name: "Gift", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: "an {recipient}", cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 }) }));
    expect(response.status).toBe(201);
    let bomb = await notify("bomb", announce("bomb", 100));
    for (let index = 0; index < 100; index += 1) bomb += await notify(`bomb-${index}`, subGift("bomb", String(8_000 + index)));
    expect(bomb).toBe(0);

    const single = await notify("single", subGift(null));
    expect(single).toBeGreaterThanOrEqual(2);
    expect(single).toBeLessThanOrEqual(5);
    // Der wartende Alert: Eingang, Hinweis und Auswertung bleiben zusammen im Budget eines Ereignisses.
    const before = await instance.totalSqlRowsWrittenForTest();
    const event = fixtureFor("channel.subscription.gift", { broadcasterId: channelId, actorId: "7633" });
    expect(await instance.ingest("channel.subscription.gift", "1", "waiting-gift", Date.now(), event)).toBe("accepted");
    expect(await instance.eventByMessageIdForTest("waiting-gift")).toMatchObject({ status: "pending_eval" });
    expect(await notify("waiting-notice", { ...subGift(null), chatter_user_id: "7633" })).toBeLessThanOrEqual(5);
    await instance.processPendingEvaluationsForTest();
    expect(await instance.eventByMessageIdForTest("waiting-gift")).toMatchObject({ status: "queued" });
    expect(await instance.totalSqlRowsWrittenForTest() - before).toBeLessThanOrEqual(40);
  });

  it("stores malformed known subscription payloads as failed rows without evaluating fallbacks", async () => {
    const instance = channel("7617");
    await instance.activate("7617");
    const payload = fixtureFor("channel.subscribe", { broadcasterId: "7617", actorId: "417" });
    delete payload.user_id;
    expect(await instance.ingest("channel.subscribe", "1", "subscribe-without-actor", Date.now(), payload))
      .toBe("invalid_input");
    await expect(instance.eventByMessageIdForTest("subscribe-without-actor"))
      .resolves.toMatchObject({ status: "failed", rule_id: null,
        payload: expect.stringContaining("broadcaster_user_id") });
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 1, seen_id: 1, recent: 0, stat: 0 });
  });

  it("writes bounded recent, session, cooldown, and dedupe rows while unmatched chat writes nothing", async () => {
    const instance = channel("7611");
    await instance.activate("7611");
    const start = Date.now();

    await instance.ingest("channel.chat.message", "1", "no-chat-rule", start, chat("7611", "101", "ordinary"));
    await instance.ingest("channel.chat.message", "1", "malformed-chat-without-rule", start,
      { broadcaster_user_id: "7611", chatter_user_id: "101" });
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 0, seen_id: 0, recent: 0, stat: 0, cooldown: 0 });

    const follow = fixtureFor("channel.follow", { broadcasterId: "7611", actorId: "102" });
    expect(await instance.ingest("channel.follow", "2", "budget-follow", start, follow)).toBe("accepted");
    const afterFollow = await instance.rowCountsForTest();
    expect(afterFollow).toMatchObject({ event: 1, seen_id: 1, recent: 1, stat: 1, cooldown: 1 });

    const raid = fixtureFor("channel.raid", { broadcasterId: "7611", actorId: "103" });
    expect(await instance.ingest("channel.raid", "1", "budget-raid", start + 1, raid)).toBe("accepted");
    const afterRaid = await instance.rowCountsForTest();
    expect(afterRaid).toMatchObject({ event: 2, seen_id: 2, recent: 2, stat: 2, cooldown: 2, raider: 1 });

    const testFollow = fixtureFor("channel.follow", { broadcasterId: "7611", actorId: "104" });
    await instance.ingest("channel.follow", "2", "budget-test-follow", start + 2, testFollow, { isTest: true });
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 3, seen_id: 3, recent: 2, stat: 2, cooldown: 2 });
    expect(await instance.ingest("channel.raid", "1", "budget-raid", start + 3, raid)).toBe("duplicate");
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 3, seen_id: 3, recent: 2, stat: 2, cooldown: 2 });
  });

  it("measures event row rewrites for a complete chat reply action", async () => {
    const channelId = "7605";
    const instance = channel(channelId);
    await instance.activate(channelId);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.chat.message"));
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    await instance.setLegacyRuleActionsForTest(fallback.id, [
      { type: "chat_reply", mode: "fixed", text: "Hallo" }
    ]);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await instance.suppressAlarmsForTest(true);
    await instance.setFetchFixturesForTest([{ body: { data: [{ is_sent: true }] } }]);
    const writesBefore = await instance.totalSqlRowsWrittenForTest();
    const event = chat(channelId, "budget-viewer", "hello");
    expect(await instance.ingest("channel.chat.message", "1", "write-budget-chat-reply", Date.now(), event,
      { isTest: true, runFx: true, forceRuleId: fallback.id })).toBe("accepted");
    const stub = env.CHANNEL.getByName(channelId);
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("write-budget-chat-reply"))
      .toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"done"') }));
    expect(await instance.totalSqlRowsWrittenForTest() - writesBefore).toBeGreaterThanOrEqual(2);
  });

  it("caps chat writes including cooldown decisions and deduplicates delayed retries before throttling", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("7612");
    await instance.activate("7612");
    await createRule(instance, "channel.chat.message", [
      { field: "ctx.message", op: "contains", value: "command" }
    ], 5);
    const start = Date.now();
    const malformedChat = chat("7612", "200", "command malformed");
    delete malformedChat.badges;
    expect(await instance.ingest("channel.chat.message", "1", "malformed-chat-with-rule", start, malformedChat))
      .toBe("invalid_input");
    await expect(instance.eventByMessageIdForTest("malformed-chat-with-rule")).resolves.toMatchObject({ status: "failed" });
    expect(await instance.ingest("channel.chat.message", "1", "cooldown-first", start,
      chat("7612", "201", "command"))).toBe("accepted");

    vi.setSystemTime(new Date(start + 1_000));
    expect(await instance.ingest("channel.chat.message", "1", "cooldown-second", start + 1_000,
      chat("7612", "201", "command again"))).toBe("accepted");
    await expect(instance.eventByMessageIdForTest("cooldown-second")).resolves.toMatchObject({ status: "cooldown" });

    for (let index = 0; index < 7; index += 1) {
      const now = start + 2_000 + index;
      vi.setSystemTime(new Date(now));
      expect(await instance.ingest("channel.chat.message", "1", `budget-chat-${index}`, now,
        chat("7612", String(300 + index), "command"))).toBe("accepted");
    }
    const beforeOverCap = await instance.rowCountsForTest();
    const overCapAt = start + 2_100;
    vi.setSystemTime(new Date(overCapAt));
    expect(await instance.ingest("channel.chat.message", "1", "budget-chat-over-cap", overCapAt,
      chat("7612", "399", "command"))).toBe("silent");
    expect(await instance.eventByMessageIdForTest("budget-chat-over-cap")).toBeNull();
    expect(await instance.rowCountsForTest()).toEqual(beforeOverCap);
    expect(beforeOverCap).toMatchObject({ event: 10, seen_id: 10, recent: 0, cooldown: 8 });
    const malformedOverCap = chat("7612", "400", "command malformed over cap");
    delete malformedOverCap.badges;
    expect(await instance.ingest("channel.chat.message", "1", "malformed-chat-over-cap", overCapAt + 1,
      malformedOverCap)).toBe("silent");
    expect(await instance.rowCountsForTest()).toEqual(beforeOverCap);

    const retryChannel = channel("7613");
    await retryChannel.activate("7613");
    await createRule(retryChannel, "channel.chat.message", [
      { field: "ctx.message", op: "contains", value: "command" }
    ]);
    const firstAt = Date.now();
    const firstChat = chat("7613", "401", "command");
    expect(await retryChannel.ingest("channel.chat.message", "1", "chat-retry-id", firstAt, firstChat)).toBe("accepted");
    vi.setSystemTime(new Date(firstAt + 2_000));
    expect(await retryChannel.ingest("channel.chat.message", "1", "chat-retry-id", firstAt + 2_000, firstChat))
      .toBe("duplicate");
    vi.setSystemTime(new Date(firstAt + 2_500));
    expect(await retryChannel.ingest("channel.chat.message", "1", "chat-after-retry", firstAt + 2_500,
      chat("7613", "401", "command next"))).toBe("accepted");
  });

  it("bounds pending remote chat work separately from the matched-action quota", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T13:00:00.000Z"));
    const channelId = String(70_000 + Math.floor(Math.random() * 20_000));
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setConfigForTest({ chat_global_cap_per_min: 1 });
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setFetchFixturesForTest(Array.from({ length: 20 }, () => ({
      path: "/helix/channels/followers", body: { data: [] }
    })));
    const addRule = async (name: string, conditions: RuleCondition[]) => {
      const response = await instance.fetch(new Request("https://channel.internal/rules", {
        method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "channel.chat.message", name, enabled: true, priority: 0,
          conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: 5, cooldown_scope: "rule",
          always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
      }));
      if (response.status !== 201) throw new Error(`budget_rule_failed:${response.status}:${await response.text()}`);
    };
    await addRule("Remote follower work", [
      { field: "twitch.chatter_user_login", op: "eq", value: "follower" },
      { field: "ctx.role", op: "in", value: ["follower"] }
    ]);
    const actionRuleResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Local action", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "twitch.chatter_user_login", op: "eq", value: "action_viewer" }] },
        text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [{ type: "chat_reply", mode: "fixed", text: "Action" }], choices: [], expected_revision: 0 })
    }));
    expect(actionRuleResponse.status).toBe(201);
    const actionRule = await actionRuleResponse.json() as { id: number };
    for (let index = 0; index < 10; index += 1) {
      const id = `pending-remote-${index}`;
      const outcome = await instance.ingest("channel.chat.message", "1", id, Date.now(),
        chat(channelId, String(300 + index), "waiting", "follower"));
      const row = await instance.eventByMessageIdForTest(id);
      expect({ outcome, row }).toMatchObject({
        outcome: "accepted", row: { status: "pending_eval" }
      });
    }

    await instance.processPendingEvaluationsForTest();
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 0, seen_id: 10 });
    expect(await instance.ingest("channel.chat.message", "1", "pending-remote-over-cap", Date.now(),
      chat(channelId, "399", "waiting", "follower"))).toBe("silent");
    expect(await instance.eventByMessageIdForTest("pending-remote-over-cap")).toBeNull();
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 0, seen_id: 10 });
    const actionPreview = await instance.fetch(new Request(`https://channel.internal/rules/${actionRule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: chat(channelId, "400", "action now", "action_viewer") })
    }));
    expect(await actionPreview.json()).toMatchObject({ matched: true });
    expect(await instance.ingest("channel.chat.message", "1", "local-action-after-pending-cap", Date.now(),
      chat(channelId, "400", "action now", "action_viewer"))).toBe("accepted");
    await expect(instance.eventByMessageIdForTest("local-action-after-pending-cap"))
      .resolves.toMatchObject({ status: "done", rule_id: actionRule.id });

    vi.setSystemTime(new Date(Date.now() + 60_001));
    expect(await instance.ingest("channel.chat.message", "1", "pending-remote-after-window", Date.now(),
      chat(channelId, "401", "waiting", "follower"))).toBe("accepted");
    await expect(instance.eventByMessageIdForTest("pending-remote-after-window"))
      .resolves.toMatchObject({ status: "pending_eval" });
  });

  it("does not count a silent chat delivery twice toward a combo threshold", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T13:00:00.000Z"));
    const instance = channel("7615");
    await instance.activate("7615");
    await createRule(instance, "channel.chat.message", [
      { field: "ctx.combo", op: "gte", value: { n: 2, minutes: 1, scope: "same_user" } }
    ]);
    const start = Date.now();
    const first = chat("7615", "415", "unmatched first delivery");
    expect(await instance.ingest("channel.chat.message", "1", "silent-combo-redelivery", start, first)).toBe("silent");
    vi.setSystemTime(new Date(start + 2_000));
    expect(await instance.ingest("channel.chat.message", "1", "silent-combo-redelivery", start + 2_000, first))
      .toBe("duplicate");
    vi.setSystemTime(new Date(start + 2_500));
    expect(await instance.ingest("channel.chat.message", "1", "silent-combo-next", start + 2_500,
      chat("7615", "415", "the next real message"))).toBe("accepted");
    expect(await instance.eventByMessageIdForTest("silent-combo-next")).toMatchObject({ status: "queued" });
  });

  it("tracks unique chat dropped by the action cap in memory without adding SQL rows", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T14:00:00.000Z"));
    const instance = channel("7619");
    await instance.activate("7619");
    await instance.setConfigForTest({ chat_global_cap_per_min: 1 });
    await createRule(instance, "channel.chat.message", [
      { field: "ctx.combo", op: "gte", value: { n: 3, minutes: 1, scope: "same_user" } }
    ], 5);
    const start = Date.now();
    const send = (messageId: string, at: number) => instance.ingest("channel.chat.message", "1", messageId, at,
      chat("7619", "420", messageId));
    expect(await send("cap-ring-first", start)).toBe("silent");
    vi.setSystemTime(new Date(start + 1_000));
    expect(await send("cap-ring-second", start + 1_000)).toBe("silent");
    vi.setSystemTime(new Date(start + 2_000));
    expect(await send("cap-ring-alert", start + 2_000)).toBe("accepted");
    const rowsBeforeCapped = await instance.rowCountsForTest();
    vi.setSystemTime(new Date(start + 3_000));
    expect(await send("cap-ring-dropped", start + 3_000)).toBe("silent");
    expect(await instance.rowCountsForTest()).toEqual(rowsBeforeCapped);

    vi.setSystemTime(new Date(start + 62_000));
    expect(await send("cap-ring-next-window", start + 62_000)).toBe("accepted");
    await expect(instance.eventByMessageIdForTest("cap-ring-next-window")).resolves.toMatchObject({ status: "queued" });
  });

  it("retains malformed required chat fields as failed rows without bypassing the action cap", async () => {
    const instance = channel("7616");
    await instance.activate("7616");
    await createRule(instance, "channel.chat.message", [
      { field: "ctx.message", op: "contains", value: "command" }
    ]);
    const start = Date.now();
    const missingActor = chat("7616", "416", "command missing actor");
    delete missingActor.chatter_user_id;
    const wrongText = chat("7616", "417", "command wrong text");
    (wrongText.message as Record<string, unknown>).text = 7;
    const wrongType = chat("7616", "418", "command wrong message type");
    wrongType.message_type = 9;
    for (const [messageId, payload] of [["bad-chat-actor", missingActor], ["bad-chat-text", wrongText],
      ["bad-chat-type", wrongType]] as const) {
      expect(await instance.ingest("channel.chat.message", "1", messageId, start, payload)).toBe("invalid_input");
      await expect(instance.eventByMessageIdForTest(messageId)).resolves.toMatchObject({ status: "failed" });
    }
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 3, seen_id: 3 });
  });

  it("evicts the oldest chatter from the bounded throttle map", async () => {
    const instance = channel("7614");
    await instance.activate("7614");
    await createRule(instance, "channel.chat.message", [
      { field: "ctx.message", op: "contains", value: "command" }
    ]);
    const now = Date.now();
    for (let index = 0; index < 501; index += 1) {
      await instance.ingest("channel.chat.message", "1", `throttle-fill-${index}`, now,
        chat("7614", String(10_000 + index), "unmatched"));
    }
    expect(await instance.ingest("channel.chat.message", "1", "throttle-oldest-reused", now,
      chat("7614", "10000", "command after eviction"))).toBe("accepted");
  });
});
