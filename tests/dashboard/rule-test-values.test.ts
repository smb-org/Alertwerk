import { describe, expect, it } from "vitest";
import { ruleTestFields, testPlaceholders } from "../../src/dashboard/rules/rule-test-fields";
import { personCheckFields, personSendTest } from "../../src/dashboard/rules/rule-test-person";
import { topfiInRuleTest } from "../../src/shared/rule-test";
import { hasSideEffects, NO_TEST_INPUT, ruleTestValues, type RuleTestInput } from "../../src/dashboard/rules/rule-test-values";
import { fieldsForRuleEvent } from "../../src/shared/catalog";
import type { PersonalMediaPerson } from "../../src/shared/personal-media";
import { concreteSubType } from "../../src/shared/subscription";
import type { Rule, RuleAction, RuleCondition, RuleEventType } from "../../src/shared/types";

const person: PersonalMediaPerson = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [1] };

function values(type: RuleEventType, all: RuleCondition[], input: Partial<RuleTestInput> = {},
  options: { gift?: boolean; person?: PersonalMediaPerson } = {}) {
  return ruleTestValues({ event_type: type, conditions: { v: 1, all } }, fieldsForRuleEvent(type), { ...NO_TEST_INPUT, ...input },
    { gift: options.gift ?? false, person: options.person ?? null });
}
const sub = (all: RuleCondition[], input?: Partial<RuleTestInput>, options?: Parameters<typeof values>[3]) =>
  values("alertwerk.sub", all, input, options);
const renewalOnly = ["cumulative_months", "streak_months", "duration_months", "message.text", "message.fragments",
  "ctx.sub_streak_months", "ctx.message"];

describe("test values of a rule", () => {
  it("are the derived ones without own values", () => {
    const conditions: RuleCondition[] = [{ field: "twitch.viewers", op: "gte", value: 50 }];
    const raid = values("channel.raid", conditions);
    expect(raid).toMatchObject({ type: "channel.raid", kind: null, fields: { viewers: 50 }, defaults: { viewers: 50 },
      who: "Raider42", facts: ["50 Zuschauer"] });
    expect(raid.fields).toEqual(ruleTestFields({ event_type: "channel.raid", conditions: { v: 1, all: conditions } },
      fieldsForRuleEvent("channel.raid")));
  });

  it("take own values on top and name them, the presets stay", () => {
    const raid = values("channel.raid", [{ field: "twitch.viewers", op: "gte", value: 50 },
      { field: "twitch.from_broadcaster_user_name", op: "eq", value: "Tom" }],
    { values: { viewers: "7", from_broadcaster_user_name: "Kim" } });
    expect(raid.fields).toEqual({ viewers: 7, from_broadcaster_user_name: "Kim" });
    expect(raid.defaults).toEqual({ viewers: 50, from_broadcaster_user_name: "Tom" });
    expect(raid).toMatchObject({ who: "Kim", facts: ["7 Zuschauer"] });
    // Ein leeres Feld heißt Vorgabe.
    expect(values("channel.raid", [], { values: { viewers: "7", from_broadcaster_user_name: " " } }).fields).toEqual({ viewers: 7 });
  });

  it("keep text and fragments of a message together", () => {
    expect(values("channel.chat.message", [], { values: { "message.text": "!so Tom" } }).fields)
      .toEqual({ "message.text": "!so Tom", "message.fragments": [{ type: "text", text: "!so Tom" }] });
  });

  it("preview what the test sends", () => {
    const { sample } = values("channel.raid", [{ field: "twitch.viewers", op: "gte", value: 50 }],
      { values: { from_broadcaster_user_name: "Kim" } });
    expect(testPlaceholders(sample.type, sample.conditions, sample.values)).toMatchObject({ name: "Kim", viewers: 50 });
  });

  it("name nobody in an anonymous event", () => {
    const cheer = values("channel.cheer", [{ field: "twitch.is_anonymous", op: "eq", value: true }], { values: { user_name: "Kim" } });
    expect(cheer.fields).toEqual({ is_anonymous: true });
    expect(cheer.hidden).toEqual(["user_name"]);
    expect(cheer).toMatchObject({ who: "Anonym", facts: ["100 Bits"] });
  });
});

describe("what a test says it uses", () => {
  const facts = (type: RuleEventType, all: RuleCondition[] = [], own: Record<string, string> = {}) => {
    const { who, facts } = values(type, all, { values: own });
    return [who, ...facts];
  };

  it("are readable values, without the internal ones of the conditions", () => {
    expect(facts("alertwerk.sub", [{ field: "ctx.sub_kind", op: "eq", value: "new" }, { field: "ctx.upgrade", op: "eq", value: true },
      { field: "twitch.is_gift", op: "eq", value: true }])).toEqual(["Mara", "Neuer Sub", "Stufe 1"]);
    expect(facts("channel.hype_train.end")).toEqual([null, "Stufe 2"]);
    expect(facts("alertwerk.test")).toEqual([null]);
    expect(facts("channel.bits.use", [], { bits: "1200" })).toEqual(["Mara", "1.200 Bits"]);
    expect(facts("channel.raid", [], { viewers: "1" })).toEqual(["Raider42", "1 Zuschauer"]);
  });

  it("show a text only when it was set or a condition asks for it", () => {
    expect(facts("channel.chat.message")).toEqual(["Mara"]);
    expect(facts("channel.chat.message", [{ field: "twitch.message.text", op: "contains", value: "!so" }])).toEqual(["Mara", "„!so“"]);
  });

  it("fall back to the sample event while a condition is unfinished", () => {
    expect(facts("channel.raid", [{ field: "twitch.viewers", op: "gte", value: Number.NaN },
      { field: "twitch.from_broadcaster_user_name", op: "eq", value: "" }])).toEqual(["Raider42", "5 Zuschauer"]);
  });
});

describe("new sub or resub", () => {
  it("starts with the kind the conditions ask for", () => {
    expect(sub([])).toMatchObject({ type: "channel.subscribe", kind: "new", who: "Mara",
      facts: ["Neuer Sub", "Stufe 1"] });
    expect(sub([{ field: "ctx.sub_months", op: "gte", value: 12 }])).toMatchObject({ type: "channel.subscription.message",
      kind: "renewal", facts: ["Resub", "Stufe 1", "12 Monate"], defaults: { cumulative_months: 12 } });
  });

  it("names the preset kind beside the chosen one", () => {
    expect(sub([], { kind: "renewal" })).toMatchObject({ kind: "renewal", presetKind: "new" });
    expect(sub([{ field: "ctx.sub_months", op: "gte", value: 12 }], { kind: "new" })).toMatchObject({ kind: "new", presetKind: "renewal" });
    expect(values("channel.raid", []).presetKind).toBeNull();
  });

  it("sends a rule without conditions as a resub with own months in both keys", () => {
    const test = sub([], { kind: "renewal", values: { cumulative_months: "12", "message.text": "Ein Jahr!" } });
    expect(test).toMatchObject({ type: "channel.subscription.message", kind: "renewal",
      facts: ["Resub", "Stufe 1", "12 Monate", "„Ein Jahr!“"] });
    expect(test.fields).toMatchObject({ "ctx.sub_kind": "renewal", cumulative_months: 12, "ctx.sub_months": 12,
      "message.text": "Ein Jahr!", "message.fragments": [{ type: "text", text: "Ein Jahr!" }] });
    expect(test.defaults).toMatchObject({ cumulative_months: 6 });
    expect(testPlaceholders(test.sample.type, test.sample.conditions, test.sample.values))
      .toMatchObject({ months: 12, message: "Ein Jahr!" });
  });

  it("drops everything of a resub for a new sub, and it stays there for the way back", () => {
    const all: RuleCondition[] = [
      { field: "ctx.sub_kind", op: "eq", value: "renewal" }, { field: "ctx.sub_months", op: "gte", value: 5 },
      { field: "ctx.sub_streak_months", op: "gte", value: 3 }, { field: "twitch.cumulative_months", op: "gte", value: 5 },
      { field: "twitch.duration_months", op: "eq", value: 3 }, { field: "ctx.message", op: "contains", value: "Hallo" },
      { field: "twitch.message.text", op: "contains", value: "Hallo" }, { field: "twitch.tier", op: "eq", value: "2000" }];
    const own = { cumulative_months: "24", "message.text": "Zwei Jahre!", tier: "3000" };
    const fresh = sub(all, { kind: "new", values: own });
    expect(fresh).toMatchObject({ type: "channel.subscribe", kind: "new", facts: ["Neuer Sub", "Stufe 3"] });
    expect(fresh.fields).toMatchObject({ "ctx.sub_kind": "new", "ctx.sub_months": 1, tier: "3000" });
    for (const key of renewalOnly) expect(fresh.fields, key).not.toHaveProperty([key]);
    expect(testPlaceholders(fresh.sample.type, fresh.sample.conditions, fresh.sample.values))
      .toMatchObject({ months: 1, tier: "Stufe 3", message: "" });
    expect(sub(all, { kind: "renewal", values: own }).fields).toMatchObject({ cumulative_months: 24, "ctx.sub_months": 24, streak_months: 3 });
  });

  it("drops what only a new sub has for a resub", () => {
    const all: RuleCondition[] = [{ field: "twitch.is_gift", op: "eq", value: true }, { field: "ctx.upgrade", op: "eq", value: true },
      { field: "ctx.duration_months", op: "gte", value: 3 }, { field: "twitch.tier", op: "eq", value: "2000" }];
    expect(sub(all).fields).toMatchObject({ is_gift: true, "ctx.upgrade": true, "ctx.duration_months": 3 });
    const resub = sub(all, { kind: "renewal" });
    expect(resub.fields).not.toHaveProperty("is_gift");
    expect(resub.fields).toMatchObject({ tier: "2000", "ctx.upgrade": false, "ctx.upgrade_kind": "none", "ctx.duration_months": 1 });
    expect(resub.sample.conditions.all.map((item) => item.field)).toEqual(["ctx.sub_kind", "twitch.tier"]);
  });

  it("means the same kind for the test route, whatever the conditions say", () => {
    const conditions: RuleCondition[][] = [[], [{ field: "ctx.sub_kind", op: "eq", value: "new" }],
      [{ field: "ctx.sub_kind", op: "nin", value: ["new"] }], [{ field: "ctx.sub_months", op: "gte", value: 12 }],
      [{ field: "ctx.sub_months", op: "eq", value: 1 }], [{ field: "twitch.is_gift", op: "eq", value: true }],
      [{ field: "ctx.upgrade", op: "eq", value: true }]];
    for (const all of conditions) for (const kind of [null, "new", "renewal"] as const) {
      const test = sub(all, { kind });
      expect(concreteSubType({ payload: test.fields }), JSON.stringify([all, kind])).toBe(test.type);
      expect(concreteSubType({ fields: test.fields, conditions: { v: 1, all } }), JSON.stringify([all, kind])).toBe(test.type);
      if (kind) expect(test.kind).toBe(kind);
    }
  });
});

describe("test values as a gift", () => {
  it("take the fields of a gift, own values too, and no kind", () => {
    const all: RuleCondition[] = [{ field: "twitch.tier", op: "eq", value: "2000" }, { field: "ctx.sub_months", op: "gte", value: 4 }];
    const gift = sub(all, { kind: "renewal", values: { total: "20", user_name: "Kim", cumulative_months: "12" } }, { gift: true });
    expect(gift).toMatchObject({ type: "channel.subscription.gift", kind: null, who: "Kim",
      facts: ["als Geschenk", "Stufe 2", "20 Subs"] });
    expect(gift.fields).toEqual({ tier: "2000", total: 20, user_name: "Kim" });
    expect(gift.defaults).toEqual({ tier: "2000" });
    expect(testPlaceholders(gift.sample.type, gift.sample.conditions, gift.sample.values))
      .toMatchObject({ name: "Kim", amount: 20, tier: "Stufe 2" });
  });
});

describe("test values with a person", () => {
  it("let the person win over an own name and never carry the ID", () => {
    const test = sub([], { values: { user_name: "Kim", tier: "2000" } }, { person });
    expect(test.hidden).toEqual(["user_name"]);
    expect(test).toMatchObject({ who: "Person_A", facts: ["Neuer Sub", "Stufe 2"] });
    expect(personCheckFields(test.fields, person)).toMatchObject({ user_id: "1001", user_name: "Person_A", tier: "2000" });
    const sent = personSendTest(test.fields, person);
    expect(sent.fields).toMatchObject({ user_name: "Person_A", tier: "2000" });
    expect(JSON.stringify([test, sent.fields])).not.toContain("1001");
    expect(testPlaceholders(test.sample.type, test.sample.conditions, test.sample.values)).toMatchObject({ name: "Person_A" });
  });
});

it("keeps the body of a test below its limit with the longest texts", () => {
  const long = "€".repeat(200);
  const { type, fields } = sub([], { kind: "renewal", values: { user_name: long, "message.text": long, cumulative_months: "60" } });
  const body = JSON.stringify({ type, fields, run_fx: false, force_rule_id: 1, force_choice: 1 });
  expect(new TextEncoder().encode(body).length).toBeLessThan(4_096);
});

describe("Topfi in the test of a rule", () => {
  const choice = (weight_pct: number, type: "alert" | "topfi") => ({ weight_pct,
    actions: [type === "topfi" ? { type, fallback_alert_id: 1 } : { type, alert_id: 1 }] as RuleAction[] });
  const rule = (...choices: Rule["choices"]) => ({ always_actions: [], choices });

  it("is certain for the chosen variant and wherever chance has nothing else", () => {
    const mixed = rule(choice(50, "alert"), choice(50, "topfi"));
    expect([null, 0, 1].map((forced) => topfiInRuleTest(mixed, forced))).toEqual(["maybe", "never", "certain"]);
    expect(topfiInRuleTest(rule(choice(100, "topfi")), null)).toBe("certain");
    expect(topfiInRuleTest(rule(choice(50, "topfi"), choice(50, "topfi")), null)).toBe("certain");
    expect(topfiInRuleTest({ always_actions: choice(0, "topfi").actions, choices: [] }, null)).toBe("certain");
  });

  it("leaves out variants without a share unless they are chosen", () => {
    const parked = rule(choice(100, "alert"), choice(0, "topfi"));
    expect([null, 1].map((forced) => topfiInRuleTest(parked, forced))).toEqual(["never", "certain"]);
    expect(topfiInRuleTest(rule(choice(0, "alert"), choice(100, "topfi")), null)).toBe("certain");
    expect(topfiInRuleTest(rule(), null)).toBe("never");
  });
});

describe("extra actions of a rule", () => {
  const alert: RuleAction = { type: "alert", alert_id: 1 };
  const silent: RuleAction = { type: "ignore", count_as: null };
  const topfi: RuleAction = { type: "topfi", fallback_alert_id: 1 };

  it.each<RuleAction>([
    { type: "chat_reply", mode: "fixed", text: "Hallo" }, { type: "webhook", target_id: "a", template: "Hallo" },
    { type: "obs_scene", scene: "Raid" }, { type: "counter", counter: "raids", delta: 1 },
    { type: "ignore", count_as: "raids" }
  ])("count $type, always and in a single variant", (action) => {
    expect(hasSideEffects({ always_actions: [action], choices: [] }, null)).toBe(true);
    const rule = { always_actions: [], choices: [{ weight_pct: 99, actions: [alert] }, { weight_pct: 1, actions: [silent, action] }] };
    expect([null, 0, 1].map((forced) => hasSideEffects(rule, forced))).toEqual([true, false, true]);
  });

  it("count a variant without a share only when it is chosen", () => {
    const rule = { always_actions: [], choices: [{ weight_pct: 100, actions: [alert] },
      { weight_pct: 0, actions: [{ type: "counter", counter: "raids", delta: 1 } as RuleAction] }] };
    expect([null, 0, 1].map((forced) => hasSideEffects(rule, forced))).toEqual([false, false, true]);
  });

  it("do not count Topfi, alerts and plain ignoring", () => {
    expect(hasSideEffects({ always_actions: [topfi], choices: [{ weight_pct: 100, actions: [topfi, silent] }] }, null)).toBe(false);
    expect(hasSideEffects({ always_actions: [silent], choices: [{ weight_pct: 100, actions: [alert] }] }, null)).toBe(false);
    expect(hasSideEffects({ always_actions: [alert], choices: [] }, null)).toBe(false);
  });

  it("names an own recipient only while it is a single gift", () => {
    const test = (total: string) => sub([], { values: { total, "alertwerk_gift.recipient.name": "Kim" } }, { gift: true });
    expect(test("1").facts).toEqual(["als Geschenk", "Stufe 1", "1 Sub", "an Kim"]);
    expect(test("3").facts).toEqual(["als Geschenk", "Stufe 1", "3 Subs"]);
    expect(sub([{ field: "twitch.total", op: "gte", value: Number.NaN }],
      { values: { "alertwerk_gift.recipient.name": "Kim" } }, { gift: true }).facts)
      .toEqual(["als Geschenk", "Stufe 1", "1 Sub", "an Kim"]);
    expect(testPlaceholders(test("1").sample.type, test("1").sample.conditions, test("1").sample.values).recipient).toBe("Kim");
  });
});
