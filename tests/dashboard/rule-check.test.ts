import { describe, expect, it } from "vitest";
import { dependsOnLive, hasRulesAbove, textAlertId, verdictOfCheck, verdictWithoutCheck, type RuleCheckResult } from "../../src/dashboard/rules/rule-check";
import type { RuleDraft } from "../../src/dashboard/rules/rule-types";
import type { Rule, RuleAction, RuleCondition } from "../../src/shared/types";

const GIFT = "channel.subscription.gift";
const TIER: RuleCondition = { field: "twitch.tier", op: "eq", value: "1000" };
const table = (...ids: string[]): RuleCondition => ({ field: "twitch.user_id", op: "personal_media",
  value: { people: ids.map((id) => ({ user_id: id, login: "person_" + id, display_name: "Person_" + id, media_ids: [1] })) } });

function rule(id: number, { conditions = [], ...patch }: Omit<Partial<RuleDraft>, "conditions"> & { conditions?: RuleCondition[] } = {}): RuleDraft {
  return { id, record_id: "record-" + String(id), event_type: "alertwerk.sub", position: id, enabled: true, name: "Regel",
    conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0, is_fallback: false,
    include_gifts: false, always_actions: [], choices: [], needs_remote: false, tts_user_text: null, updated_at: 0, revision: 1, ...patch };
}
const above = (tested: Rule, own: Rule[], others: { gifts?: Rule[]; subs?: Rule[]; gift?: boolean } = {}) =>
  hasRulesAbove(tested, { own, gifts: [], subs: [], gift: false, ...others });

describe("rules above the tested one", () => {
  it("counts enabled rules above in the own line, not below and not switched off", () => {
    const [first, second] = [rule(1), rule(2)];
    expect(above(first, [first, second])).toBe(false);
    expect(above(second, [first, second])).toBe(true);
    expect(above(second, [rule(1, { enabled: false }), second])).toBe(false);
    // Geladen und leer: Darüber steht nichts.
    expect(above(second, [])).toBe(false);
  });

  it("places a new rule where saving puts it", () => {
    const own = [rule(1, { enabled: false }), rule(2), rule(3, { is_fallback: true })];
    expect(above(rule(0), own)).toBe(true);
    expect(above(rule(0), [own[0]!, own[2]!])).toBe(false);
    expect(above(rule(0, { conditions: [table("1")] }), own)).toBe(false);
    expect(above(rule(0, { copy_of: "record-1" }), own)).toBe(false);
    expect(above(rule(0, { copy_of: "record-2" }), own)).toBe(true);
    // Unter „Alle Verlängerungen“ und „Sonst“ kommt keine neue Regel.
    expect(above(rule(0), [rule(4, { is_legacy_fallback: true }), own[2]!])).toBe(false);
  });

  it("follows the order of gifted subs", () => {
    const giftRule = rule(1, { event_type: GIFT });
    const giftElse = rule(2, { event_type: GIFT, is_fallback: true });
    const flagged = rule(3, { include_gifts: true });
    // Als Geschenk kommen erst die Geschenk-Regeln, aber nicht deren „Sonst“; Sub-Regeln ohne Haken zählen nicht.
    expect(above(flagged, [rule(4), flagged], { gifts: [giftRule, giftElse], gift: true })).toBe(true);
    expect(above(flagged, [rule(4), flagged], { gifts: [giftElse], gift: true })).toBe(false);
    expect(above(flagged, [rule(4), flagged], { gifts: [giftElse] })).toBe(true);
    // Vor dem „Sonst“ der Geschenke laufen die mitlaufenden Sub-Regeln, nach jeder anderen Geschenk-Regel.
    expect(above(giftElse, [giftElse], { subs: [flagged] })).toBe(true);
    expect(above(giftElse, [giftElse], { subs: [rule(4)] })).toBe(false);
    expect(above(giftRule, [giftRule, giftElse], { subs: [flagged] })).toBe(false);
  });
});

describe("rules that are not loaded", () => {
  const giftElse = rule(2, { event_type: GIFT, is_fallback: true });
  const none = { own: [], gifts: [], subs: [], gift: false };

  it("leaves open what is above when a list of the order is missing", () => {
    expect(hasRulesAbove(rule(1), { ...none, own: undefined })).toBe(true);
    expect(hasRulesAbove(rule(1), { ...none, own: [rule(1)], gifts: undefined, gift: true })).toBe(true);
    expect(hasRulesAbove(giftElse, { ...none, own: [giftElse], subs: undefined })).toBe(true);
  });

  it("does not mind a list that has no say, nor an empty one", () => {
    const giftRule = rule(1, { event_type: GIFT });
    expect(hasRulesAbove(rule(1), { ...none, own: [rule(1)], gifts: undefined, subs: undefined })).toBe(false);
    expect(hasRulesAbove(giftRule, { ...none, own: [giftRule, giftElse], subs: undefined })).toBe(false);
    expect(hasRulesAbove(rule(1), { ...none, own: [rule(1)], gift: true })).toBe(false);
    expect(hasRulesAbove(giftElse, { ...none, own: [giftElse] })).toBe(false);
  });
});

describe("what a check depends on", () => {
  it("knows the conditions that change with the stream", () => {
    const having = (field: string) => dependsOnLive(rule(1, { conditions: [TIER, { field, op: "eq", value: 1 }] }));
    expect(["ctx.is_live", "ctx.session_count", "ctx.session_amount"].map(having)).toEqual([true, true, true]);
    expect(["ctx.local_time", "ctx.sub_months"].map(having)).toEqual([false, false]);
  });

  it("names the alert whose text the server writes, also the one that stands in for Topfi", () => {
    const playing = (...actions: RuleAction[]) => rule(1, { choices: actions.map((action) => ({ weight_pct: 50, actions: [action] })) });
    const topfi: RuleAction = { type: "topfi", fallback_alert_id: 9, after_busy: "fallback" };
    expect(textAlertId(playing({ type: "alert", alert_id: 3 }, topfi), null)).toBe(3);
    expect(textAlertId(playing({ type: "alert", alert_id: 3 }, topfi), 1)).toBe(9);
    expect(textAlertId(playing(), null)).toBeNull();
  });
});

describe("short answers", () => {
  const off = { enabled: false };
  it.each([
    [rule(1), false, "greift immer"],
    [rule(1), true, "greift immer, wenn keine Regel darüber passt"],
    [rule(1, off), true, "ist aus, würde sonst immer greifen, wenn keine Regel darüber passt"],
    [rule(1, { conditions: [table("1")] }), false, "greift bei den Personen der Liste"],
    [rule(1, { ...off, conditions: [table("1")] }), false, "ist aus, würde sonst bei den Personen der Liste greifen"],
    [rule(1, { conditions: [table()] }), true, "greift bei niemandem"],
    [rule(1, { ...off, conditions: [table()] }), true, "ist aus, greift auch sonst bei niemandem"],
    [rule(1, { cooldown_s: 30 }), false, "greift, außer im Cooldown"],
    [rule(1, { cooldown_s: 30 }), true, "greift, wenn keine Regel darüber passt, außer im Cooldown"],
    [rule(1, { ...off, cooldown_s: 30 }), false, "ist aus, würde sonst greifen, außer im Cooldown"],
    [rule(1, { cooldown_s: 30, conditions: [table("1")] }), false, "greift bei den Personen der Liste, außer im Cooldown"],
    [rule(1, { cooldown_s: 30, conditions: [table()] }), false, "greift bei niemandem"]
  ])("needs no check without conditions (%#)", (tested, hasAbove, text) => {
    expect(verdictWithoutCheck(tested, hasAbove)?.text).toBe(text);
  });

  it("leaves a rule with conditions to the check", () => {
    expect(verdictWithoutCheck(rule(1, { conditions: [table("1"), TIER] }), false)).toBeNull();
  });

  const result = (matched: boolean[], patch: Partial<Rule> = {}): RuleCheckResult => ({
    rule: { ...rule(1, { conditions: [TIER, { field: "ctx.sub_months", op: "gte", value: 6 }, table("1", "2")] }), ...patch },
    conditions: matched.map((item) => ({ field: "x", matched: item })), matched: matched.every(Boolean), text: null,
    silent: false, delegated: false, draft: false
  });

  it.each([
    [result([true, true, true]), false, "yes", "würde greifen"],
    [result([true, true, true]), true, "yes", "würde greifen, wenn keine Regel darüber passt"],
    [result([true, true, true], { cooldown_s: 30 }), false, "yes", "würde greifen"],
    [result([true, true, true], off), false, "note", "ist aus, würde sonst greifen"],
    [result([true, false, true]), true, "no", "greift nicht: ab 6 Monaten dabei"],
    [result([true, false, false]), false, "no", "greift nicht: ab 6 Monaten dabei und 1 weitere"],
    [result([false, false, false]), false, "no", "greift nicht: Sub-Stufe ist Stufe 1 und 2 weitere"],
    [result([true, true, false], off), false, "no", "ist aus, greift auch sonst nicht: Video je Person (2 Personen)"],
    [{ ...result([]), matched: false }, false, "no", "greift nicht"]
  ])("says in words what the check found (%#)", (checked, hasAbove, tone, text) => {
    expect(verdictOfCheck(checked, hasAbove, [])).toEqual({ tone, text });
  });
});
