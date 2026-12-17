import { describe, expect, it } from "vitest";
import { getChatBadgeRoles, parseEvent } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { evaluate, matchesCondition, remoteFieldsForEvaluation, type EvalEnv } from "../../src/rules";
import { ruleEventTypeFor, type CtxSnapshot, type EventType, type Rule, type RuleCondition, type RuleEventType } from "../../src/shared/types";

function rule(type: EventType, conditions: RuleCondition[], overrides: Partial<Rule> = {}): Rule {
  return {
    id: 1, event_type: ruleEventTypeFor(type) ?? (type as unknown as RuleEventType), position: 0, enabled: true, name: "Condition",
    conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    priority: 0, is_fallback: false, include_gifts: false, always_actions: [{ type: "alert", alert_id: 1 }], choices: [],
    needs_remote: false, tts_user_text: null, updated_at: 0, revision: 1, ...overrides
  };
}

function environment(rules: Rule[], snapshot: CtxSnapshot, overrides: Partial<EvalEnv> = {}): EvalEnv {
  return {
    now: 1_800_000_000_000,
    rulesFor: () => rules,
    random: () => 0.5,
    snapshot: () => snapshot,
    inBlocklist: () => false,
    nameHitsTerms: () => false,
    listContains: () => false,
    cooldownUntil: () => 0,
    remote: () => ({ state: "missing", fields: [] }),
    ...overrides
  };
}

function parsed(type: EventType, event: Record<string, unknown> = fixtureFor(type)) {
  const result = parseEvent(type, type.startsWith("channel.hype_train") ? "2" : type === "channel.follow" ? "2" : "1", event);
  if (!result.ok) throw new Error(`fixture_invalid:${type}:${result.field}`);
  return result.event;
}

describe("derived rule conditions", () => {
  it("maps founder and lead-mod chat badges to subscriber and moderator roles", () => {
    expect(getChatBadgeRoles({ badges: [{ set_id: "founder" }, { set_id: "lead_mod" }] }))
      .toEqual(["sub", "mod"]);
  });

  it("matches each remote context field against resolved values", () => {
    const event = parsed("channel.raid");
    const snapshot = { blocked: false };
    const conditions: Array<[RuleCondition, unknown, boolean]> = [
      [{ field: "ctx.account_age_days", op: "gte", value: 18 }, 20, true],
      [{ field: "ctx.account_age_days", op: "lte", value: 10 }, 20, false],
      [{ field: "ctx.role", op: "in", value: ["vip"] }, ["vip", "mod"], true],
      [{ field: "ctx.role", op: "in", value: ["vip"] }, ["mod"], false],
      [{ field: "ctx.role", op: "nin", value: ["vip"] }, ["vip", "mod"], false],
      [{ field: "ctx.role", op: "nin", value: ["vip"] }, ["mod"], true],
      [{ field: "ctx.category_id", op: "eq", value: "fixture-game" }, "fixture-game", true],
      [{ field: "ctx.category_id", op: "eq", value: "fixture-game" }, "other-game", false],
      [{ field: "ctx.category_name", op: "contains", value: "strategy" }, "Fixture Strategy", true],
      [{ field: "ctx.category_name", op: "contains", value: "strategy" }, "Fixture Music", false],
      [{ field: "ctx.same_game", op: "eq", value: true }, true, true],
      [{ field: "ctx.same_game", op: "eq", value: true }, false, false]
    ];

    for (const [condition, value, expected] of conditions) {
      expect(matchesCondition(condition, event, snapshot, environment([], snapshot), {
        [condition.field]: value
      })).toBe(expected);
    }
  });

  it("only requests remote values after every local condition in a rule passes", () => {
    const event = parsed("channel.follow");
    const snapshot = { blocked: false };
    const remoteRule = rule("channel.follow", [
      { field: "twitch.user_login", op: "eq", value: event.raw.user_login as string },
      { field: "ctx.account_age_days", op: "gte", value: 1 }
    ]);
    const localMiss = rule("channel.follow", [
      { field: "twitch.user_login", op: "eq", value: "someone-else" },
      { field: "ctx.role", op: "in", value: ["vip"] }
    ], { id: 2, position: 1 });

    expect(remoteFieldsForEvaluation(event, [remoteRule, localMiss], snapshot, environment([], snapshot)))
      .toEqual(["ctx.account_age_days"]);
  });

  it("matches local time inclusively at both boundaries in the supplied timezone snapshot", () => {
    const event = parsed("channel.follow");
    const fridayAtOpen = { blocked: false, local_time: { time: "22:00", day: 5 } };
    const saturdayAtClose = { blocked: false, local_time: { time: "02:00", day: 6 } };
    const window = { from: "22:00", to: "02:00", days: [5] };
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: window }, event,
      fridayAtOpen, environment([], fridayAtOpen))).toBe(true);
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: window }, event,
      saturdayAtClose, environment([], saturdayAtClose))).toBe(true);
  });

  it("uses the start weekday after midnight and distinguishes the following weekday", () => {
    const event = parsed("channel.follow");
    const saturday = { blocked: false, local_time: { time: "01:15", day: 6 } };
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: {
      from: "22:00", to: "02:00", days: [5]
    } }, event, saturday, environment([], saturday))).toBe(true);
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: {
      from: "22:00", to: "02:00", days: [6]
    } }, event, saturday, environment([], saturday))).toBe(false);
  });

  it("evaluates first_sub, raid_count, and session counters from the ingest snapshot", () => {
    const sub = parsed("channel.subscribe");
    const firstSub = rule("channel.subscribe", [
      { field: "ctx.sub_kind", op: "eq", value: "new" },
      { field: "ctx.first_sub", op: "eq", value: true }
    ]);
    expect(evaluate(sub, environment([firstSub], { blocked: false, first_sub: true }), {
      allowRemote: false, isTest: false
    })).toMatchObject({ kind: "match", plan: { ctx: { first_sub: true } } });
    expect(evaluate(sub, environment([firstSub], { blocked: false, first_sub: false }), {
      allowRemote: false, isTest: false
    })).toMatchObject({ kind: "silent" });

    const raid = parsed("channel.raid");
    const raidCount = rule("channel.raid", [{ field: "ctx.raid_count", op: "gte", value: 1 }]);
    expect(evaluate(raid, environment([raidCount], { blocked: false, raid_count: 0 }), {
      allowRemote: false, isTest: false
    })).toMatchObject({ kind: "silent" });
    expect(evaluate(raid, environment([raidCount], { blocked: false, raid_count: 1 }), {
      allowRemote: false, isTest: false
    })).toMatchObject({ kind: "match", plan: { ctx: { raid_count: 1 } } });

    const sessionRule = rule("channel.raid", [
      { field: "ctx.session_count", op: "eq", value: 4 },
      { field: "ctx.session_amount", op: "eq", value: 42 }
    ]);
    expect(evaluate(raid, environment([sessionRule], { blocked: false, session_count: 4, session_amount: 42 }), {
      allowRemote: false, isTest: false
    })).toMatchObject({ kind: "match", plan: { ctx: { session_count: 4, session_amount: 42 } } });
    expect(evaluate(raid, environment([sessionRule], { blocked: false, session_count: 1, session_amount: 5 }), {
      allowRemote: false, isTest: false
    })).toMatchObject({ kind: "silent" });
  });

  it("matches event_rate and combo scopes at an inclusive minute edge", () => {
    const event = parsed("channel.cheer");
    const snapshot = { blocked: false, event_rate: 2, combo: {
      any: 4, same_user: 2,
      by_minutes: { "1": { any: 2, same_user: 1 }, "5": { any: 4, same_user: 2 } }
    } };
    expect(matchesCondition({ field: "ctx.event_rate", op: "gte", value: 2 }, event, snapshot,
      environment([], snapshot))).toBe(true);
    expect(matchesCondition({ field: "ctx.combo", op: "gte", value: { n: 4, minutes: 5, scope: "any" } },
      event, snapshot, environment([], snapshot))).toBe(true);
    expect(matchesCondition({ field: "ctx.combo", op: "gte", value: { n: 2, minutes: 1, scope: "same_user" } },
      event, snapshot, environment([], snapshot))).toBe(false);
    expect(matchesCondition({ field: "ctx.combo", op: "gte", value: { n: 2, minutes: 5, scope: "same_user" } },
      event, snapshot, environment([], snapshot))).toBe(true);
  });

  it("preserves multiple combo windows in the stored plan snapshot", () => {
    const event = parsed("channel.cheer");
    const first = rule("channel.cheer", [{ field: "ctx.combo", op: "gte", value: { n: 2, minutes: 1, scope: "any" } }], {
      id: 1, position: 0
    });
    const second = rule("channel.cheer", [{ field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } }], {
      id: 2, position: 1
    });
    const snapshot: CtxSnapshot = { blocked: false, combo: { any: 1, same_user: 1,
      by_minutes: { "1": { any: 2, same_user: 2 }, "5": { any: 3, same_user: 3 } } } };
    const decision = evaluate(event, environment([first, second], snapshot), { allowRemote: false, isTest: false });
    expect(decision).toMatchObject({ kind: "match", rule: { id: 1 }, plan: { ctx: {
      combo: { by_minutes: { "1": { any: 2, same_user: 2 }, "5": { any: 3, same_user: 3 } } }
    } } });
  });

  it("reads is_live from local context for either live state", () => {
    const event = parsed("channel.raid");
    const liveOnly = rule("channel.raid", [{ field: "ctx.is_live", op: "eq", value: true }]);
    const live = { blocked: false, is_live: true };
    const offline = { blocked: false, is_live: false };
    expect(evaluate(event, environment([liveOnly], live), { allowRemote: false, isTest: false }))
      .toMatchObject({ kind: "match", plan: { ctx: { is_live: true } } });
    expect(evaluate(event, environment([liveOnly], offline), { allowRemote: false, isTest: false }))
      .toMatchObject({ kind: "silent" });
  });

  it("extracts the documented message source for chat, cheer, resub, bits, and redemption", () => {
    const cases: Array<[EventType, Record<string, unknown>, string]> = [
      ["channel.chat.message", fixtureFor("channel.chat.message", { message: "chat text" }), "chat text"],
      ["channel.cheer", { ...fixtureFor("channel.cheer"), message: "cheer text" }, "cheer text"],
      ["channel.subscription.message", { ...fixtureFor("channel.subscription.message"), message: { text: "", emotes: [] } }, ""],
      ["channel.bits.use", { ...fixtureFor("channel.bits.use"), message: { text: "bits text", fragments: [] } }, "bits text"],
      ["channel.channel_points_custom_reward_redemption.add", { ...fixtureFor("channel.channel_points_custom_reward_redemption.add"),
        user_input: "redemption text" }, "redemption text"]
    ];
    for (const [type, raw, expected] of cases) {
      const event = parsed(type, raw);
      const condition = { field: "ctx.message", op: "contains" as const, value: expected };
      expect(matchesCondition(condition, event, { blocked: false }, environment([], { blocked: false }))).toBe(true);
      expect(event.derived["ctx.message"]).toBe(expected);
    }
  });

  it("does not defer when a local condition fails and keeps the matched context in the plan", () => {
    const event = parsed("channel.follow");
    const remoteLegacy = rule("channel.follow", [
      { field: "twitch.user_name", op: "eq", value: "Someone Else" },
      { field: "ctx.role", op: "in", value: ["vip"] }
    ], { needs_remote: true });
    const fallback = rule("channel.follow", [], { id: 2, position: 1, is_fallback: true });
    const decision = evaluate(event, environment([remoteLegacy, fallback], {
      blocked: false, local_time: { time: "09:30", day: 2 }, session_count: 7
    }), { allowRemote: false, isTest: false });
    expect(decision).toMatchObject({ kind: "match", rule: { id: 2 }, plan: {
      ctx: { local_time: { time: "09:30", day: 2 }, session_count: 7 }
    } });
  });
});
