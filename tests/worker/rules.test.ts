import { describe, expect, it, vi } from "vitest";
import { EVENT_FIELDS, fieldForCondition, fieldsForEvent } from "../../src/shared/catalog";
import { EVENT_TYPES, type ConditionOperator, type EventType, type Rule, type RuleCondition, type RuleEventType } from "../../src/shared/types";
import { parseEvent } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { evaluate, matchesCondition, validateRule, weightedPick, type EvalEnv } from "../../src/rules";

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 1, event_type: "channel.follow", position: 0, enabled: true, name: "Follow",
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    priority: 0, is_fallback: false, include_gifts: false, always_actions: [{ type: "ignore", count_as: null }], choices: [],
    needs_remote: false, tts_user_text: null, updated_at: 0, revision: 1, ...overrides
  };
}

function env(rules: Rule[], patch: Partial<EvalEnv> = {}): EvalEnv {
  return {
    now: 1_000,
    rulesFor: () => rules,
    random: () => 0.5,
    snapshot: () => ({ blocked: false }),
    inBlocklist: () => false,
    nameHitsTerms: () => false,
    listContains: () => false,
    cooldownUntil: () => 0,
    remote: () => ({ state: "missing", fields: [] }),
    ...patch
  };
}

function parsed(type: EventType) {
  const result = parseEvent(type, type.startsWith("channel.hype_train") ? "2" : type === "channel.follow" ? "2" : "1",
    fixtureFor(type));
  if (!result.ok) throw new Error(`fixture_invalid:${type}:${result.field}`);
  return result.event;
}

describe("event catalog and fixtures", () => {
  it("parses a realistic fixture for every event type and exposes fields through the catalog", () => {
    for (const type of EVENT_TYPES) {
      const event = parsed(type);
      expect(event.type).toBe(type);
      expect(fieldsForEvent(type).length).toBeGreaterThan(0);
      expect(EVENT_FIELDS[type]).toBeDefined();
    }
    expect(fieldForCondition("channel.follow", "ctx.command")).toBeUndefined();
    expect(fieldForCondition("channel.raid", "ctx.message")).toBeUndefined();
    expect(fieldForCondition("channel.chat.message", "ctx.message")?.operators).toEqual(["contains"]);
    expect(fieldForCondition("channel.follow", "ctx.role")?.enumValues).toEqual(["vip", "mod", "sub", "follower"]);
    expect(fieldForCondition("channel.follow", "ctx.event_rate")?.operators).toEqual(["gte"]);
  });
});

describe("typed conditions", () => {
  const ev = parsed("channel.follow");
  const snap = { blocked: false };
  const condition = (field: string, op: ConditionOperator, value: unknown): RuleCondition => ({ field, op, value });

  it("supports every catalog operator and NFKC case-insensitive comparisons", () => {
    const cases: Array<[string, string, unknown, boolean]> = [
      ["twitch.user_id", "eq", "1", true],
      ["twitch.user_id", "neq", "2", true],
      ["twitch.user_id", "in", ["2", "1"], true],
      ["twitch.user_id", "nin", ["2", "3"], true],
      ["twitch.user_id", "in_list", { list_id: 2 }, true],
      ["twitch.user_id", "not_in_list", { list_id: 3 }, true],
      ["twitch.user_name", "contains", "ＦＩＸＴＵＲＥ", true],
      ["twitch.user_name", "contains", "fixture\u200B viewer", true],
      ["twitch.user_name", "eq", "fixture viewer", true],
      ["twitch.followed_at", "gte", "2020-01-01T00:00:00.000Z", true],
      ["twitch.followed_at", "lte", "2099-01-01T00:00:00.000Z", true],
      ["twitch.followed_at", "between", ["2020-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z"], true]
    ];
    for (const [field, op, value, expected] of cases) {
      const membership = op === "in_list";
      expect(matchesCondition(condition(field, op as ConditionOperator, value), ev, snap,
        env([], { listContains: () => membership }))).toBe(expected);
    }
    const bits = parsed("channel.bits.use");
    const bitCases: Array<[string, string, unknown, boolean]> = [
      ["twitch.bits", "eq", 100, true], ["twitch.bits", "neq", 99, true],
      ["twitch.bits", "gte", 100, true], ["twitch.bits", "lte", 100, true],
      ["twitch.bits", "between", [99, 101], true], ["twitch.bits", "in", [50, 100], true],
      ["twitch.bits", "nin", [50, 101], true], ["twitch.type", "eq", "custom_power_up", true],
      ["twitch.type", "neq", "cheer", true], ["twitch.type", "in", ["cheer", "custom_power_up"], true],
      ["twitch.type", "nin", ["cheer", "power_up"], true],
      ["twitch.user_id", "in_list", { list_id: 2 }, true],
      ["twitch.user_id", "not_in_list", { list_id: 2 }, false]
    ];
    for (const [field, op, value, expected] of bitCases) {
      const member = op === "in_list" || op === "not_in_list";
      expect(matchesCondition(condition(field, op as ConditionOperator, value), bits, snap,
        env([], { listContains: () => member }))).toBe(expected);
    }
    const subscription = parsed("channel.subscribe");
    expect(matchesCondition(condition("twitch.is_gift", "eq", false), subscription, snap, env([]))).toBe(true);
  });

  it("accepts include_gifts only as a boolean and true only on sub rules that are not the carried-over resub rule", () => {
    const base = { name: "Sub", event_type: "alertwerk.sub", enabled: true, priority: 0, cooldown_s: 0,
      cooldown_scope: "rule", text_override: null, conditions: { v: 1, all: [] },
      always_actions: [{ type: "ignore", count_as: null }], choices: [] };
    expect(validateRule({ ...base })).toEqual([]);
    expect(validateRule({ ...base, include_gifts: true })).toEqual([]);
    expect(validateRule({ ...base, include_gifts: false, is_legacy_fallback: true })).toEqual([]);
    expect(validateRule({ ...base, include_gifts: true, is_fallback: true })).toEqual([]);
    expect(validateRule({ ...base, include_gifts: "true" })).toEqual([{ field: "include_gifts", code: "boolean" }]);
    expect(validateRule({ ...base, include_gifts: 1 })).toEqual([{ field: "include_gifts", code: "boolean" }]);
    expect(validateRule({ ...base, include_gifts: true, is_legacy_fallback: true }))
      .toEqual([{ field: "include_gifts", code: "include_gifts" }]);
    const raid = { ...base, event_type: "channel.raid" };
    expect(validateRule({ ...raid, include_gifts: false })).toEqual([]);
    expect(validateRule({ ...raid, include_gifts: true })).toEqual([{ field: "include_gifts", code: "include_gifts" }]);
    expect(validateRule({ ...base, event_type: "channel.subscription.gift", include_gifts: true }))
      .toEqual([{ field: "include_gifts", code: "include_gifts" }]);
  });

  it("rejects values and operators outside the event catalog with field paths", () => {
    const invalid = {
      name: "Follow", event_type: "channel.follow", enabled: true, priority: 0, cooldown_s: 0,
      cooldown_scope: "rule", text_override: null, conditions: { v: 1, all: [
        { field: "twitch.unknown", op: "eq", value: "x" },
        { field: "twitch.user_id", op: "contains", value: "x" }
      ] },
      always_actions: [{ type: "ignore", count_as: null }], choices: []
    };
    expect(validateRule(invalid)).toEqual(expect.arrayContaining([
      { field: "conditions.all[0].field", code: "unknown_field" },
      { field: "conditions.all[1].op", code: "operator" }
    ]));

    const invalidContext = validateRule({
      name: "Remote Role", event_type: "channel.follow", enabled: true, priority: 0, cooldown_s: 0,
      cooldown_scope: "rule", text_override: null,
      conditions: { v: 1, all: [
        { field: "ctx.role", op: "in", value: ["owner"] },
        { field: "ctx.event_rate", op: "eq", value: 2 }
      ] },
      always_actions: [{ type: "ignore", count_as: null }], choices: []
    });
    expect(invalidContext).toEqual(expect.arrayContaining([
      { field: "conditions.all[0].value", code: "value" },
      { field: "conditions.all[1].op", code: "operator" }
    ]));
  });

  it("treats missing values as false even for negative operators", () => {
    const gift = parseEvent("channel.subscription.gift", "1", {
      ...fixtureFor("channel.subscription.gift"), user_id: null, user_login: null, user_name: null, is_anonymous: true
    });
    if (!gift.ok) throw new Error("gift_fixture_invalid");
    expect(matchesCondition(condition("twitch.user_id", "neq", "1"), gift.event, snap, env([]))).toBe(false);
    expect(matchesCondition(condition("twitch.user_id", "nin", ["1"]), gift.event, snap, env([]))).toBe(false);
    expect(matchesCondition(condition("twitch.user_id", "not_in_list", { list_id: 2 }), gift.event, snap, env([]))).toBe(false);
  });

  it("uses negative operators as none-of for multi-value fields", () => {
    const train = parsed("channel.hype_train.end");
    expect(matchesCondition(condition("twitch.top_contributions[*].type", "nin", ["bits"]), train,
      snap, env([]))).toBe(false);
    expect(matchesCondition(condition("twitch.top_contributions[*].type", "nin", ["other"]), train,
      snap, env([]))).toBe(true);
  });

  it("evaluates local time windows, derived chat commands, and event phrases", () => {
    const event = parseEvent("channel.chat.message", "1", fixtureFor("channel.chat.message", {
      message: "!hello two words"
    }));
    if (!event.ok) throw new Error("chat_fixture_invalid");
    expect(event.event.derived).toMatchObject({ "ctx.command": "!hello", "ctx.command_args": "two words" });
    expect(event.event.phrase).toBe("schreibt im Chat");
    const local = { ...snap, local_time: { time: "23:30", day: 5 } };
    expect(matchesCondition(condition("ctx.local_time", "between", {
      from: "22:00", to: "02:00", days: [5]
    }), event.event, local, env([]))).toBe(true);
    expect(matchesCondition(condition("ctx.local_time", "between", {
      from: "22:00", to: "02:00", days: [4]
    }), event.event, local, env([]))).toBe(false);
    expect(matchesCondition(condition("ctx.message", "contains", "TWO WORDS"), event.event, local, env([]))).toBe(true);
    expect(matchesCondition(condition("ctx.command", "eq", "!hello"), event.event, local, env([]))).toBe(true);
  });
});

describe("evaluate", () => {
  it("selects one weighted choice with half-open boundaries and a deterministic draw", () => {
    const selected = rule({
      choices: [
        { weight_pct: 0, actions: [{ type: "ignore", count_as: null }] },
        { weight_pct: 70, actions: [{ type: "counter", counter: "subs", delta: 1 }] },
        { weight_pct: 30, actions: [{ type: "alert", alert_id: 2 }] }
      ]
    });
    const decision = evaluate(parsed("channel.follow"), env([selected]), {
      allowRemote: false, isTest: true, draw: 70
    });
    expect(decision.kind).toBe("match");
    if (decision.kind === "match") {
      expect(decision.plan.choice_index).toBe(2);
      expect(decision.plan.draw).toBe(70);
      expect(decision.plan.actions.map((action) => action.type)).toEqual(["ignore", "alert"]);
      expect(decision.trace.rules[0]).toMatchObject({
        outcome: "matched", choice: { index: 2, weight_pct: 30, draw: 70 }
      });
    }
  });

  it("records ordered condition results and the value that each rule saw", () => {
    const first = rule({ id: 1, position: 0, name: "Name mismatch", conditions: { v: 1, all: [
      { field: "twitch.user_name", op: "eq", value: "Other" }
    ] } });
    const second = rule({ id: 2, position: 1, name: "Has viewer", conditions: { v: 1, all: [
      { field: "twitch.user_name", op: "eq", value: "fixture viewer" }
    ] } });
    const decision = evaluate(parsed("channel.follow"), env([first, second]), { allowRemote: false, isTest: true });

    expect(decision.kind).toBe("match");
    expect(decision.trace.rules).toEqual([
      { id: 1, name: "Name mismatch", position: 0, conditions: [
        { field: "twitch.user_name", op: "eq", result: "false", actual: "Fixture Viewer" }
      ], outcome: "miss" },
      { id: 2, name: "Has viewer", position: 1, conditions: [
        { field: "twitch.user_name", op: "eq", result: "true", actual: "Fixture Viewer" }
      ], outcome: "matched" }
    ]);
  });

  it("keeps duplicate field and operator results aligned with their condition positions", () => {
    const sameField = rule({ id: 10, conditions: { v: 1, all: [
      { field: "twitch.user_name", op: "eq", value: "Fixture Viewer" },
      { field: "twitch.user_name", op: "eq", value: "Someone Else" }
    ] } });
    const decision = evaluate(parsed("channel.follow"), env([sameField]), { allowRemote: false, isTest: true });

    expect(decision.kind).toBe("silent");
    expect(decision.trace.rules[0]?.conditions.map((item) => item.result)).toEqual(["true", "false"]);
  });

  it("keeps the matched rule when a long trace is reduced to its byte budget", () => {
    const rules = Array.from({ length: 100 }, (_, index) => rule({ id: index + 1, position: index,
      name: `Rule ${index}`, conditions: { v: 1, all: Array.from({ length: 12 }, () => ({
        field: "twitch.user_name", op: "eq", value: index === 99 ? "Fixture Viewer" : "No match"
      })) }, always_actions: index === 99 ? [{ type: "alert", alert_id: 1 }] : [{ type: "ignore", count_as: null }] }));
    const decision = evaluate(parsed("channel.follow"), env(rules), { allowRemote: false, isTest: true });

    expect(decision.kind).toBe("match");
    expect(new TextEncoder().encode(JSON.stringify(decision.trace)).byteLength).toBeLessThanOrEqual(8_192);
    expect(decision.trace.rules.at(-1)).toMatchObject({ id: 100, outcome: "matched" });
  });

  it("fails closed when a remote value is unavailable, including negative operators", () => {
    const remoteRule = rule({ conditions: { v: 1, all: [
      { field: "ctx.account_age_days", op: "neq", value: 5 }
    ] } });
    const decision = evaluate(parsed("channel.follow"), env([remoteRule], {
      remote: () => ({ state: "missing", fields: ["ctx.account_age_days"] })
    }), { allowRemote: true, isTest: true });

    expect(decision.kind).toBe("silent");
    expect(decision.trace.rules[0]?.conditions[0]).toMatchObject({ result: "failed", actual: null });
  });

  it("keeps blocked classification separate from a no-rule routing reason", () => {
    const decision = evaluate(parsed("channel.follow"), env([], { inBlocklist: () => true }), {
      allowRemote: false, isTest: true
    });

    expect(decision).toMatchObject({ kind: "silent", trace: { blocked: true, reason: "no_rule" } });
  });

  it("keeps the serialized decision trace below its per-event byte budget", () => {
    const rules = Array.from({ length: 100 }, (_, index) => rule({ id: index + 1, position: index,
      name: `Rule ${index}`, conditions: { v: 1, all: Array.from({ length: 20 }, () => ({
        field: "twitch.user_name", op: "eq", value: "never matches"
      })) } }));
    const decision = evaluate(parsed("channel.follow"), env(rules), { allowRemote: false, isTest: true });

    expect(new TextEncoder().encode(JSON.stringify(decision.trace)).byteLength).toBeLessThanOrEqual(8_192);
    expect(decision.trace.truncated).toBe(true);
    expect(decision.trace.omitted).toBeGreaterThan(0);
  });

  it("uses half-open weighted intervals and skips zero-weight choices at their boundaries", () => {
    const weights = [0, 70, 20, 10];
    expect(weightedPick(weights, 0)).toBe(1);
    expect(weightedPick(weights, 69.99)).toBe(1);
    expect(weightedPick(weights, 70)).toBe(2);
    expect(weightedPick(weights, 89.99)).toBe(2);
    expect(weightedPick(weights, 90)).toBe(3);
    expect(weightedPick(weights, 99.99)).toBe(3);
    expect(() => weightedPick(weights, 100)).toThrow("draw_range");
  });

  it("keeps weighted choices near their configured distribution for a seeded draw sequence", () => {
    const choices = [
      { weight_pct: 25, actions: [{ type: "counter" as const, counter: "first", delta: 1 }] },
      { weight_pct: 75, actions: [{ type: "counter" as const, counter: "second", delta: 1 }] }
    ];
    let seed = 17;
    const random = (): number => {
      seed = (seed * 16_807) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    const counts = [0, 0];
    for (let index = 0; index < 1_000; index += 1) {
      const result = evaluate(parsed("channel.follow"), env([rule({ choices })], { random }), {
        allowRemote: false, isTest: true
      });
      if (result.kind === "match" && result.plan.choice_index !== null) counts[result.plan.choice_index]! += 1;
    }
    expect(counts[0]).toBeGreaterThan(200);
    expect(counts[0]).toBeLessThan(300);
    expect(counts[1]).toBeGreaterThan(700);
    expect(counts[1]).toBeLessThan(800);
  });

  it("stops at the first matching rule when its cooldown is active", () => {
    const first = rule({ id: 4, cooldown_s: 10, cooldown_scope: "user" });
    const fallback = rule({ id: 5, position: 1, is_fallback: true });
    const decision = evaluate(parsed("channel.follow"), env([first, fallback], {
      cooldownUntil: (ruleId, key) => ruleId === 4 && key === "1" ? 5_000 : 0
    }), { allowRemote: false, isTest: false });
    expect(decision).toMatchObject({ kind: "cooldown", rule: { id: 4 }, scopeKey: "1" });
    const ruleCooldown = evaluate(parsed("channel.follow"), env([rule({ id: 6, cooldown_s: 10 })], {
      cooldownUntil: (ruleId, key) => ruleId === 6 && key === "rule" ? 5_000 : 0
    }), { allowRemote: false, isTest: false });
    expect(ruleCooldown).toMatchObject({ kind: "cooldown", rule: { id: 6 }, scopeKey: "rule" });
    const testBypassesCooldown = evaluate(parsed("channel.follow"), env([rule({ cooldown_s: 10 })], {
      cooldownUntil: () => 5_000
    }), { allowRemote: false, isTest: true });
    expect(testBypassesCooldown).toMatchObject({ kind: "match" });
    if (testBypassesCooldown.kind === "match") expect(testBypassesCooldown.cooldownWrite).toBeUndefined();
  });

  it("defers a remote condition only after every local condition matches", () => {
    const remote = rule({ needs_remote: true, conditions: { v: 1, all: [
      { field: "twitch.user_name", op: "eq", value: "Fixture Viewer" },
      { field: "ctx.role", op: "in", value: ["vip"] }
    ] } });
    const fallback = rule({ id: 2, position: 1, is_fallback: true });
    const pending = evaluate(parsed("channel.follow"), env([remote, fallback]), { allowRemote: false, isTest: false });
    expect(pending).toMatchObject({ kind: "needs", fields: ["ctx.role"] });

    const localMiss = { ...remote, conditions: { v: 1 as const, all: [
      { field: "twitch.user_name", op: "eq" as const, value: "someone else" },
      { field: "ctx.role", op: "in" as const, value: ["vip"] }
    ] } };
    const matched = evaluate(parsed("channel.follow"), env([localMiss, fallback]), { allowRemote: false, isTest: false });
    expect(matched).toMatchObject({ kind: "match", rule: { id: 2 } });
  });

  it("chooses the first matching rule by position, then id, and falls back when disabled rules are skipped", () => {
    const laterPosition = rule({ id: 1, position: 2 });
    const firstIdAtPosition = rule({ id: 8, position: 1, always_actions: [{ type: "alert", alert_id: 8 }] });
    const secondIdAtPosition = rule({ id: 9, position: 1, always_actions: [{ type: "alert", alert_id: 9 }] });
    const fallback = rule({ id: 2, position: 3, is_fallback: true });

    const tied = evaluate(parsed("channel.follow"), env([laterPosition, secondIdAtPosition, fallback, firstIdAtPosition]), {
      allowRemote: false, isTest: true
    });
    expect(tied).toMatchObject({ kind: "match", rule: { id: 8 } });

    const disabled = rule({ id: 10, enabled: false, position: 0 });
    const fallbackDecision = evaluate(parsed("channel.follow"), env([disabled, fallback]), {
      allowRemote: false, isTest: true
    });
    expect(fallbackDecision).toMatchObject({ kind: "match", rule: { id: 2 } });
  });

  it("uses anonymous cooldown keys and fixes the cooldown deadline at decision time", () => {
    const event = parseEvent("channel.subscription.gift", "1", {
      ...fixtureFor("channel.subscription.gift"), user_id: null, user_login: null, user_name: null,
      is_anonymous: true
    });
    if (!event.ok) throw new Error("gift_fixture_invalid");
    const decision = evaluate(event.event, env([rule({ event_type: "channel.subscription.gift", cooldown_s: 17,
      cooldown_scope: "user" })], { now: 10_000 }), { allowRemote: false, isTest: false });
    expect(decision).toMatchObject({ kind: "match", cooldownWrite: { ruleId: 1, key: "anon", untilMs: 27_000 } });
  });

  it("keeps anonymous users out of lists while matching the explicit anonymous flag", () => {
    const event = parseEvent("channel.subscription.gift", "1", {
      ...fixtureFor("channel.subscription.gift"), user_id: null, user_login: null, user_name: null,
      is_anonymous: true
    });
    if (!event.ok) throw new Error("gift_fixture_invalid");
    const anonymous = event.event;
    expect(matchesCondition({ field: "twitch.user_id", op: "in_list", value: { list_id: 2 } }, anonymous,
      { blocked: false }, env([], { listContains: () => true }))).toBe(false);
    expect(matchesCondition({ field: "twitch.is_anonymous", op: "eq", value: true }, anonymous,
      { blocked: false }, env([]))).toBe(true);
  });

  it("uses none-of semantics for a negative list check across all array values", () => {
    const train = parsed("channel.hype_train.end");
    const listed = matchesCondition({ field: "twitch.top_contributions[*].user_id", op: "not_in_list",
      value: { list_id: 7 } }, train, { blocked: false }, env([], {
      listContains: (_listId, userId) => userId === "1"
    }));
    expect(listed).toBe(false);
  });

  it("marks blocklisted actors and makes blocked chat silent", () => {
    const follow = parsed("channel.follow");
    const byId = evaluate(follow, env([rule()], { inBlocklist: (id) => id === "1" }), {
      allowRemote: false, isTest: false
    });
    expect(byId).toMatchObject({ kind: "match", blocked: true });
    const byTerm = evaluate(follow, env([rule()], { nameHitsTerms: (actor) => actor.name === "Fixture Viewer" }), {
      allowRemote: false, isTest: false
    });
    expect(byTerm).toMatchObject({ kind: "match", blocked: true });
    const chat = evaluate(parsed("channel.chat.message"), env([rule({ event_type: "channel.chat.message" })], {
      inBlocklist: () => true
    }), { allowRemote: false, isTest: false });
    expect(chat).toMatchObject({ kind: "silent", trace: { reason: "blocked", blocked: true } });
  });

  it("rejects invalid weighted distributions and validates forced choices", () => {
    expect(() => weightedPick([0, 0], 0)).toThrow("weights_sum");
    expect(() => weightedPick([50, 49], 20)).toThrow("weights_sum");
    expect(() => weightedPick([50, 50.5], 20)).toThrow("weight_range");
    expect(weightedPick([70, 30, 0], 99.99)).toBe(1);
    const withChoice = rule({ choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }] });
    expect(() => evaluate(parsed("channel.follow"), env([withChoice]), {
      allowRemote: false, isTest: true, forceChoice: 1
    })).toThrow("force_choice_range");
    expect(() => evaluate(parsed("channel.follow"), env([rule()]), {
      allowRemote: false, isTest: true, forceChoice: 0
    })).toThrow("force_choice_range");
  });

  it("forces one requested rule while skipping conditions and cooldown, including a disabled stored rule", () => {
    const disabled = rule({ id: 5, enabled: false, cooldown_s: 10,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "eq", value: "does-not-match" }] } });
    const decision = evaluate(parsed("channel.follow"), env([disabled], {
      cooldownUntil: () => 99_000
    }), { allowRemote: false, isTest: false, forceRuleId: 5 });
    expect(decision).toMatchObject({ kind: "match", rule: { id: 5 } });
    if (decision.kind === "match") expect(decision.cooldownWrite).toBeUndefined();
  });

  it("attributes the after-midnight half of a window to the previous weekday", () => {
    const event = parsed("channel.follow");
    const saturdayAfterMidnight = { blocked: false, local_time: { time: "01:30", day: 6 } };
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: {
      from: "22:00", to: "02:00", days: [5]
    } }, event, saturdayAfterMidnight, env([]))).toBe(true);
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: {
      from: "22:00", to: "02:00", days: [6]
    } }, event, saturdayAfterMidnight, env([]))).toBe(false);
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: {
      from: "22:00", to: "02:00", days: [5]
    } }, event, { blocked: false, local_time: { time: "22:00", day: 5 } }, env([]))).toBe(true);
    expect(matchesCondition({ field: "ctx.local_time", op: "between", value: {
      from: "22:00", to: "02:00", days: [5]
    } }, event, { blocked: false, local_time: { time: "02:00", day: 6 } }, env([]))).toBe(true);
  });

  it("accepts supported remote fields and rejects oversized combo windows and unknown schema keys", () => {
    const make = (field: string, op: ConditionOperator, value: unknown, extra: Record<string, unknown> = {}) => ({
      event_type: "channel.follow", name: "Checked", enabled: true, priority: 0, cooldown_s: 0,
      cooldown_scope: "rule", text_override: null,
      conditions: { v: 1, all: [{ field, op, value }] },
      always_actions: [{ type: "ignore", count_as: null }], choices: [], ...extra
    });
    expect(validateRule(make("ctx.role", "in", ["mod"]))).toEqual([]);
    for (const [field, op, value] of [
      ["ctx.account_age_days", "gte", 1], ["ctx.category_id", "eq", "game-id"],
      ["ctx.category_name", "contains", "game"]
    ] as const) expect(validateRule(make(field, op, value))).toEqual([]);
    expect(validateRule(make("ctx.same_game", "eq", true, { event_type: "channel.raid" }))).toEqual([]);
    expect(validateRule(make("ctx.combo", "gte", { n: 5_001, minutes: 1, scope: "any" }))).toEqual(expect.arrayContaining([
      { field: "conditions.all[0].value.n", code: "range" }
    ]));
    expect(validateRule(make("ctx.combo", "gte", { n: 2, minutes: 1441, scope: "any" }))).toEqual(expect.arrayContaining([
      { field: "conditions.all[0].value.minutes", code: "range" }
    ]));
    expect(validateRule(make("twitch.user_id", "in", Array.from({ length: 101 }, (_, index) => String(index))))).toEqual(
      expect.arrayContaining([{ field: "conditions.all[0].value", code: "too_many" }])
    );
    expect(validateRule(make("ctx.session_count", "between", [5, 2])))
      .toEqual(expect.arrayContaining([{ field: "conditions.all[0].value", code: "range" }]));
    expect(validateRule(make("twitch.user_id", "eq", "1", { unexpected: true }))).toEqual(
      expect.arrayContaining([{ field: "unexpected", code: "unknown_key" }])
    );
    expect(validateRule(make("twitch.user_id", "eq", "1", { always_actions: [
      { type: "alert", alert_id: 1, extra: "stored verbatim" }
    ] }))).toEqual(expect.arrayContaining([{ field: "always_actions[0].extra", code: "unknown_key" }]));
  });

  it("fails closed for legacy remote rules and validates action prototypes and strict time ranges", () => {
    const target = parsed("channel.follow");
    const remote = rule({ id: 8, position: 0, needs_remote: true,
      conditions: { v: 1, all: [{ field: "ctx.role", op: "in", value: ["mod"] }] } });
    const fallback = rule({ id: 9, position: 1, is_fallback: true, conditions: { v: 1, all: [] } });
    const fallbackDecision = evaluate(target, env([remote, fallback], {
      remote: () => ({ state: "failed", fields: ["ctx.role"] })
    }), { allowRemote: false, isTest: true });
    expect(fallbackDecision).toMatchObject({ kind: "match", rule: { id: 9 } });

    const base = { event_type: "channel.follow", name: "Strict", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [] };
    expect(() => validateRule({ ...base, always_actions: [{ type: "constructor", extra: true }] })).not.toThrow();
    expect(validateRule({ ...base, always_actions: [{ type: "constructor", extra: true }] })).toEqual(
      expect.arrayContaining([
        { field: "always_actions[0].extra", code: "unknown_key" },
        { field: "always_actions[0].type", code: "available_later_version" }
      ])
    );
    expect(validateRule({ ...base, conditions: { v: 1, all: [{ field: "twitch.followed_at", op: "gte",
      value: "2025-1-1 10:00:00" }] } })).toContainEqual({ field: "conditions.all[0].value", code: "value" });
    expect(validateRule({ ...base, conditions: { v: 1, all: [{ field: "twitch.followed_at", op: "between",
      value: ["2025-02-02T00:00:00Z", "2025-01-01T00:00:00Z"] }] } }))
      .toContainEqual({ field: "conditions.all[0].value", code: "value" });
  });

  it("enforces choice, action, condition, and chat cooldown caps", () => {
    const base = {
      event_type: "channel.follow", name: "Checked", enabled: true, priority: 0, cooldown_s: 0,
      cooldown_scope: "rule", text_override: null, conditions: { v: 1, all: [] },
      always_actions: [{ type: "ignore", count_as: null }], choices: []
    };
    const tooManyConditions = validateRule({ ...base, conditions: { v: 1, all: Array.from({ length: 13 }, () =>
      ({ field: "twitch.user_id", op: "eq", value: "1" })) } });
    expect(tooManyConditions).toContainEqual({ field: "conditions.all", code: "too_many" });
    const legacySubConditions = validateRule({ ...base, event_type: "alertwerk.sub", conditions: { v: 1,
      all: Array.from({ length: 13 }, () => ({ field: "ctx.sub_kind", op: "eq", value: "new" })) } });
    expect(legacySubConditions).not.toContainEqual({ field: "conditions.all", code: "too_many" });
    expect(validateRule({ ...base, event_type: "alertwerk.sub", conditions: { v: 1,
      all: Array.from({ length: 14 }, () => ({ field: "ctx.sub_kind", op: "eq", value: "new" })) } }))
      .toContainEqual({ field: "conditions.all", code: "too_many" });
    const sum90 = validateRule({ ...base, choices: [
      { weight_pct: 40, actions: [{ type: "alert", alert_id: 1 }] },
      { weight_pct: 50, actions: [{ type: "ignore", count_as: null }] }
    ] });
    expect(sum90).toContainEqual({ field: "choices", code: "weights_sum" });
    const twoAlerts = validateRule({ ...base, choices: [{ weight_pct: 100, actions: [
      { type: "alert", alert_id: 1 }, { type: "alert", alert_id: 2 }
    ] }] });
    expect(twoAlerts).toContainEqual({ field: "choices", code: "multiple_alert_actions" });
    const alwaysAndChoiceAlerts = validateRule({ ...base, always_actions: [{ type: "alert", alert_id: 1 }], choices: [
      { weight_pct: 100, actions: [{ type: "alert", alert_id: 2 }] }
    ] });
    expect(alwaysAndChoiceAlerts).toContainEqual({ field: "always_actions[0]", code: "always_playback_not_allowed" });
    const tooManyActions = validateRule({ ...base, always_actions: Array.from({ length: 9 }, () =>
      ({ type: "ignore", count_as: null })) });
    expect(tooManyActions).toContainEqual({ field: "always_actions", code: "too_many" });
    const tooManyChoices = validateRule({ ...base, choices: Array.from({ length: 11 }, () => ({ weight_pct: 0,
      actions: [{ type: "ignore", count_as: null }] })) });
    expect(tooManyChoices).toContainEqual({ field: "choices", code: "too_many" });
    const chatCooldown = validateRule({ ...base, event_type: "channel.chat.message", cooldown_s: 4 });
    expect(chatCooldown).toContainEqual({ field: "cooldown_s", code: "chat_minimum" });
    const noActions = validateRule({ ...base, always_actions: [], choices: [] });
    expect(noActions).toContainEqual({ field: "always_actions", code: "actions_required" });
    for (const action of [
      { type: "chat_reply", mode: "fixed", text: "ok" },
      { type: "webhook", target_id: "target", template: "ok" },
      { type: "obs_scene", scene: "Scene" },
      { type: "counter", counter: "goal", delta: 1 }
    ]) {
      expect(validateRule({ ...base, always_actions: [action] }).some((issue) => issue.code === "available_later_version"))
        .toBe(false);
    }
    expect(validateRule({ ...base, event_type: "channel.subscribe",
      always_actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "retopfi" }] }))
      .toContainEqual({ field: "always_actions[0]", code: "always_playback_not_allowed" });
    expect(validateRule({ ...base, choices: [{ weight_pct: 100, actions: [
      { type: "topfi", fallback_alert_id: 1 }
    ] }] })).toContainEqual({ field: "choices[0].actions[0].type", code: "topfi_unsupported_type" });
    expect(validateRule({ ...base, event_type: "channel.subscribe",
      always_actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "later" }] }))
      .toEqual(expect.arrayContaining([
        { field: "always_actions[0].after_busy", code: "enum" },
        { field: "always_actions[0]", code: "always_playback_not_allowed" }
      ]));
    expect(validateRule({ ...base, always_actions: [{ type: "ignore", count_as: "subs" }] }))
      .toEqual([]);
    expect(validateRule({ ...base, event_type: "channel.cheer",
      always_actions: [{ type: "counter", counter: "goal", delta: "{amount}" }] }))
      .toEqual([]);
    expect(validateRule({ ...base, event_type: "channel.follow",
      always_actions: [{ type: "counter", counter: "goal", delta: "{amount}" }] }))
      .toContainEqual({ field: "always_actions[0].delta", code: "amount_unavailable" });
    const invalidActionShapes: Array<[Record<string, unknown>, string]> = [
      [{ type: "chat_reply", mode: "fixed", text: 4 }, "always_actions[0].text"],
      [{ type: "webhook", target_id: "target", template: 4 }, "always_actions[0].template"],
      [{ type: "obs_scene", scene: "" }, "always_actions[0].scene"],
      [{ type: "counter", counter: "Upper Case", delta: 1 }, "always_actions[0].counter"],
      [{ type: "topfi", fallback_alert_id: "1" }, "always_actions[0].fallback_alert_id"],
      [{ type: "ignore", count_as: 4 }, "always_actions[0].count_as"],
      [{ type: "alert", alert_id: "1" }, "always_actions[0].alert_id"]
    ];
    for (const [action, field] of invalidActionShapes) {
      expect(validateRule({ ...base, always_actions: [action] }).some((issue) => issue.field === field)).toBe(true);
    }
    expect(validateRule({ ...base, event_type: "stream.online" })).toContainEqual({
      field: "event_type", code: "event_type"
    });
  });

  it("allows one playback action beside eight variant side effects", () => {
    const base = {
      event_type: "alertwerk.sub", name: "Migrated playback", enabled: true, priority: 0, cooldown_s: 0,
      cooldown_scope: "rule", text_override: null, conditions: { v: 1, all: [] },
      always_actions: [{ type: "ignore", count_as: null }], choices: []
    };
    const sideEffects = Array.from({ length: 8 }, () => ({ type: "ignore", count_as: null }));
    expect(validateRule({ ...base, choices: [{ weight_pct: 100,
      actions: [...sideEffects, { type: "alert", alert_id: 1 }] }] })).toEqual([]);
    expect(validateRule({ ...base, choices: [{ weight_pct: 100,
      actions: Array.from({ length: 9 }, () => ({ type: "ignore", count_as: null })) }] }))
      .toContainEqual({ field: "choices[0].actions", code: "too_many" });
  });

  it("validates the combined Sub trigger, normalized fields, and playback placement", () => {
    const combined = {
      event_type: "alertwerk.sub", name: "Sub rule", enabled: true, priority: 0, cooldown_s: 0,
      cooldown_scope: "rule", text_override: null,
      conditions: { v: 1, all: [
        { field: "ctx.sub_kind", op: "eq", value: "new" },
        { field: "ctx.sub_months", op: "gte", value: 1 }
      ] },
      always_actions: [{ type: "counter", counter: "subs", delta: 1 }],
      choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1 }] }]
    };
    expect(validateRule(combined)).toEqual([]);
    expect(validateRule({ ...combined, event_type: "channel.subscribe" })).toContainEqual({
      field: "event_type", code: "event_type"
    });
    expect(validateRule({ ...combined, always_actions: [{ type: "alert", alert_id: 1 }] })).toContainEqual({
      field: "always_actions[0]", code: "always_playback_not_allowed"
    });
    expect(validateRule({ ...combined, choices: [{ weight_pct: 100, actions: [
      { type: "alert", alert_id: 1 }, { type: "topfi", fallback_alert_id: 1 }
    ] }] })).toContainEqual({ field: "choices", code: "multiple_alert_actions" });
  });

  it("routes subscribe and resub events through the combined rule list with normalized months", () => {
    const newRule = rule({ id: 11, event_type: "alertwerk.sub" as RuleEventType, position: 0, name: "New only",
      conditions: { v: 1, all: [
        { field: "ctx.sub_kind", op: "eq", value: "new" },
        { field: "ctx.sub_months", op: "eq", value: 1 }
      ] } });
    const renewalRule = rule({ id: 12, event_type: "alertwerk.sub" as RuleEventType, position: 1, name: "Renewal only",
      conditions: { v: 1, all: [
        { field: "ctx.sub_kind", op: "eq", value: "renewal" },
        { field: "ctx.sub_streak_months", op: "gte", value: 2 }
      ] } });
    const sub = parsed("channel.subscribe");
    const renewalRaw = { ...fixtureFor("channel.subscription.message"), cumulative_months: 9, streak_months: 4 };
    const parsedRenewal = parseEvent("channel.subscription.message", "1", renewalRaw);
    if (!parsedRenewal.ok) throw new Error("resub_fixture_invalid");

    const evaluateEvent = (event: ReturnType<typeof parsed>) => evaluate(event, env([newRule, renewalRule]),
      { allowRemote: false, isTest: true });
    const newDecision = evaluateEvent(sub);
    const renewalDecision = evaluateEvent(parsedRenewal.event);

    expect(newDecision).toMatchObject({ kind: "match", rule: { id: 11 } });
    expect(renewalDecision).toMatchObject({ kind: "match", rule: { id: 12 } });
    expect(matchesCondition({ field: "ctx.sub_months", op: "eq", value: 1 }, sub, { blocked: false }, env([])))
      .toBe(true);
    expect(matchesCondition({ field: "ctx.sub_streak_months", op: "gte", value: 1 }, sub, { blocked: false }, env([])))
      .toBe(false);
    expect(matchesCondition({ field: "ctx.sub_months", op: "eq", value: 9 }, parsedRenewal.event,
      { blocked: false }, env([]))).toBe(true);
  });

  it("only applies subscription upgrade conditions to new Sub events", () => {
    const parsedRenewal = parseEvent("channel.subscription.message", "1", {
      ...fixtureFor("channel.subscription.message"), cumulative_months: 9, streak_months: 4
    });
    if (!parsedRenewal.ok) throw new Error("resub_fixture_invalid");
    const upgradeCondition = rule({ event_type: "alertwerk.sub" as RuleEventType,
      conditions: { v: 1, all: [{ field: "ctx.upgrade", op: "neq", value: true }] } });
    const remote = vi.fn(() => ({ state: "ok" as const, values: { "ctx.upgrade": null } }));

    const decision = evaluate(parsedRenewal.event, env([upgradeCondition], { remote }),
      { allowRemote: true, isTest: true });

    expect(decision).toMatchObject({ kind: "silent", trace: { rules: [{ outcome: "miss" }] } });
    expect(remote).not.toHaveBeenCalled();
  });

  it("forces a renewal Sub rule when the test bypasses its upgrade conditions", () => {
    const renewal = parsed("channel.subscription.message");
    const upgradeCondition = rule({ id: 17, event_type: "alertwerk.sub" as RuleEventType,
      conditions: { v: 1, all: [{ field: "ctx.upgrade", op: "neq", value: true }] } });

    const decision = evaluate(renewal, env([upgradeCondition]), {
      allowRemote: false, isTest: true, forceRuleId: upgradeCondition.id
    });

    expect(decision).toMatchObject({ kind: "match", rule: { id: upgradeCondition.id },
      trace: { rules: [{ outcome: "matched" }] } });
  });

  it("keeps ignore-only fallback silent for chat and ignored for non-chat", () => {
    const chatFallback = rule({ event_type: "channel.chat.message", is_fallback: true, position: 1 });
    expect(evaluate(parsed("channel.chat.message"), env([chatFallback]), { allowRemote: false, isTest: false }))
      .toMatchObject({ kind: "silent", trace: { rules: [{ outcome: "matched" }] } });
    const followFallback = rule({ is_fallback: true, position: 1 });
    expect(evaluate(parsed("channel.follow"), env([followFallback]), { allowRemote: false, isTest: false }))
      .toMatchObject({ kind: "match", rule: { is_fallback: true } });
  });

  it("marks ctx.is_live as local and ctx.command as frequent for chat", () => {
    expect(fieldForCondition("channel.follow", "ctx.is_live")?.source).toBe("local");
    expect(fieldForCondition("channel.chat.message", "ctx.command")?.group).toBe("Häufig");
  });

  it("queries a combo window only after evaluation reaches that condition", () => {
    const comboWindow = vi.fn(() => ({ any: 3, same_user: 2 }));
    const guarded = rule({ conditions: { v: 1, all: [
      { field: "twitch.user_id", op: "eq", value: "someone-else" },
      { field: "ctx.combo", op: "gte", value: { n: 2, minutes: 5, scope: "same_user" } }
    ] } });
    evaluate(parsed("channel.follow"), env([guarded], { comboWindow }), { allowRemote: false, isTest: false });
    expect(comboWindow).not.toHaveBeenCalled();

    const reached = rule({ conditions: { v: 1, all: [
      { field: "ctx.combo", op: "gte", value: { n: 2, minutes: 5, scope: "same_user" } }
    ] } });
    const decision = evaluate(parsed("channel.follow"), env([reached], { comboWindow }), {
      allowRemote: false, isTest: false
    });
    expect(comboWindow).toHaveBeenCalledTimes(1);
    expect(decision).toMatchObject({ kind: "match", plan: { ctx: { combo: { by_minutes: { "5": { any: 3, same_user: 2 } } } } } });
  });
});
