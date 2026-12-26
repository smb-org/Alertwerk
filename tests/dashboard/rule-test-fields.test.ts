import { describe, expect, it } from "vitest";
import { ruleTestFields } from "../../src/dashboard/rules/rule-test-fields";
import { fieldsForRuleEvent } from "../../src/shared/catalog";
import type { Rule, RuleCondition } from "../../src/shared/types";

function testFields(all: RuleCondition[]): Record<string, unknown> {
  return ruleTestFields({ event_type: "alertwerk.sub", conditions: { v: 1, all } } as unknown as Rule,
    fieldsForRuleEvent("alertwerk.sub"));
}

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
