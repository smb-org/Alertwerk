import { describe, expect, it } from "vitest";
import { ruleTestFields } from "../../src/dashboard/rules/rule-test-fields";
import { fieldsForRuleEvent } from "../../src/shared/catalog";
import type { ConditionOperator, Rule, RuleCondition, RuleEventType } from "../../src/shared/types";
import { EXPECTED_VERSIONS, parseEvent } from "../../src/events";
import { testFixture } from "../../src/fixtures";
import { matchesCondition, type EvalEnv } from "../../src/rules";

function testFields(all: RuleCondition[]): Record<string, unknown> {
  return ruleTestFields({ event_type: "alertwerk.sub", conditions: { v: 1, all } } as unknown as Rule,
    fieldsForRuleEvent("alertwerk.sub"));
}

describe("test values of a condition that excludes something", () => {
  const value = (type: Exclude<RuleEventType, "alertwerk.sub">, path: string, op: ConditionOperator, expected: unknown): unknown => {
    const condition = { field: `twitch.${path}`, op, value: expected };
    const fields = ruleTestFields({ event_type: type, conditions: { v: 1, all: [condition] } }, fieldsForRuleEvent(type));
    const parsed = parseEvent(type, EXPECTED_VERSIONS[type], testFixture(type, fields));
    if (!parsed.ok) throw new Error(`parse_failed: ${parsed.field}`);
    expect(matchesCondition(condition, parsed.event, { blocked: false }, {} as EvalEnv), `${path} ${op}`).toBe(true);
    return fields[path];
  };

  it("are the sample values as long as they fit", () => {
    expect(value("channel.follow", "user_name", "neq", "Alex")).toBe("Mara");
    expect(value("channel.follow", "user_login", "nin", ["alex", "kim"])).toBe("mara");
    expect(value("channel.raid", "from_broadcaster_user_name", "neq", "Mara")).toBe("Raider42");
    expect(value("channel.cheer", "message", "neq", "Hallo")).toBe("Hallo zusammen!");
    expect(value("channel.chat.message", "message.text", "contains", "")).toBe("Hallo zusammen!");
    expect(value("channel.follow", "user_id", "neq", "9")).toBe("1");
  });

  it("are other samples when the condition excludes the first", () => {
    expect(value("channel.follow", "user_name", "neq", "MARA")).toBe("Tom");
    expect(value("channel.follow", "user_login", "nin", ["mara", "tom", "tom2"])).toBe("tom3");
    expect(value("channel.follow", "user_id", "nin", ["1", "2"])).toBe("3");
    expect(value("channel.cheer", "message", "neq", "Hallo zusammen!")).toBe("Schönen Abend!");
    expect(value("channel.channel_points_custom_reward_redemption.add", "reward.title", "neq", "Hydrate")).toBe("Beispiel");
  });

  it("meet every exclusion of the same field, in any order", () => {
    const cases: Array<[Exclude<RuleEventType, "alertwerk.sub">, string, Array<[ConditionOperator, unknown]>, string?]> = [
      ["channel.channel_points_custom_reward_redemption.add", "reward.title", [["neq", "Hydrate"], ["neq", "Wasser"]], "Beispiel"],
      ["channel.follow", "user_name", [["neq", "Mara"], ["nin", ["Tom", "Kim"]]], "Tom2"],
      ["channel.raid", "viewers", [["neq", 5], ["neq", 6]]],
      ["channel.raid", "viewers", [["nin", [999, 1000]], ["neq", 1001]]],
      ["channel.subscription.gift", "tier", [["neq", "1000"], ["neq", "2000"]], "3000"]
    ];
    for (const [type, path, excluded, expected] of cases) for (const order of [excluded, [...excluded].reverse()]) {
      const all = order.map(([op, item]) => ({ field: `twitch.${path}`, op, value: item }) as RuleCondition);
      const fields = ruleTestFields({ event_type: type, conditions: { v: 1, all } }, fieldsForRuleEvent(type));
      const parsed = parseEvent(type, EXPECTED_VERSIONS[type], testFixture(type, fields));
      if (!parsed.ok) throw new Error(`parse_failed: ${parsed.field}`);
      const label = JSON.stringify(all);
      for (const item of all) expect(matchesCondition(item, parsed.event, { blocked: false }, {} as EvalEnv), label).toBe(true);
      if (expected) expect(fields[path], label).toBe(expected);
    }
    expect(testFields([{ field: "ctx.upgrade_kind", op: "neq", value: "tier" }, { field: "ctx.upgrade_kind", op: "neq", value: "prime" }]))
      .toMatchObject({ "ctx.upgrade_kind": "gift" });
  });
});

describe("test values of a sub rule", () => {
  it("sends a first sub when the rule does not ask for an upgrade", () => {
    const plain = { "ctx.upgrade": false, "ctx.upgrade_kind": "none", "ctx.previous_tier": null, "ctx.sub_months": 1 };
    expect(testFields([])).toMatchObject(plain);
    expect(testFields([{ field: "ctx.duration_months", op: "gte", value: 3 }]))
      .toMatchObject({ ...plain, "ctx.duration_months": 3 });
  });

  it("sends an upgrade when a condition asks for one", () => {
    expect(testFields([{ field: "ctx.upgrade", op: "eq", value: true }]))
      .toMatchObject({ "ctx.upgrade": true, "ctx.upgrade_kind": "tier", "ctx.previous_tier": "1000" });
    expect(testFields([{ field: "ctx.previous_tier", op: "eq", value: "2000" }]))
      .toMatchObject({ "ctx.upgrade": true, "ctx.previous_tier": "2000" });
  });
});
