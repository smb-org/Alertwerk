import { describe, expect, it } from "vitest";
import { previewOfRule } from "../../src/dashboard/rules/rule-preview";
import type { Rule, RuleAction } from "../../src/shared/types";

const alert = (id: number): RuleAction => ({ type: "alert", alert_id: id });
const topfi: RuleAction = { type: "topfi", fallback_alert_id: 9, after_busy: "fallback" };
const nothing: RuleAction = { type: "ignore", count_as: null };
const counter: RuleAction = { type: "counter", counter: "subs", delta: 1 };

function rule(choices: Array<[weight: number, ...actions: RuleAction[]]>, always: RuleAction[] = []): Pick<Rule, "always_actions" | "choices"> {
  return { always_actions: always, choices: choices.map(([weight_pct, ...actions]) => ({ weight_pct, actions })) };
}

describe("previewOfRule", () => {
  it("picks the first variant with a share that shows something", () => {
    expect(previewOfRule(rule([[0, alert(1)], [40, nothing], [35, counter, alert(3)], [25, alert(4)]]), null))
      .toEqual({ kind: "alert", alert_id: 3, variant: { index: 2, count: 4, weight: 35 } });
    expect(previewOfRule(rule([[0, alert(1)], [100, topfi]]), null))
      .toEqual({ kind: "topfi", fallback_alert_id: 9, variant: { index: 1, count: 2, weight: 100 } });
  });

  it("names no variant when there is only one", () => {
    expect(previewOfRule(rule([[100, alert(1)]]), null)).toEqual({ kind: "alert", alert_id: 1 });
    expect(previewOfRule(rule([[100, topfi]]), null)).toEqual({ kind: "topfi", fallback_alert_id: 9 });
    expect(previewOfRule(rule([]), null)).toEqual({ kind: "none" });
  });

  it("shows nothing for 0 % alert and 100 % nothing", () => {
    expect(previewOfRule(rule([[0, alert(1)], [100, nothing]]), null))
      .toEqual({ kind: "none", variant: { index: 1, count: 2, weight: 100 } });
  });

  it("shows the forced variant even at 0 %", () => {
    const value = rule([[60, alert(1)], [0, alert(2)], [40, nothing]]);
    expect(previewOfRule(value, 1)).toEqual({ kind: "alert", alert_id: 2, variant: { index: 1, count: 3, weight: 0 } });
    expect(previewOfRule(value, 2)).toEqual({ kind: "none", variant: { index: 2, count: 3, weight: 40 } });
  });

  it("falls back when the forced variant no longer exists", () => {
    expect(previewOfRule(rule([[50, nothing], [50, alert(2)]]), 2))
      .toEqual({ kind: "alert", alert_id: 2, variant: { index: 1, count: 2, weight: 50 } });
  });

  it("counts an alert among the actions that always run", () => {
    expect(previewOfRule(rule([], [counter, alert(5)]), null)).toEqual({ kind: "alert", alert_id: 5 });
    expect(previewOfRule(rule([[100, counter]], [alert(5)]), null)).toEqual({ kind: "alert", alert_id: 5 });
    expect(previewOfRule(rule([[100, alert(1)]], [alert(5)]), null)).toEqual({ kind: "alert", alert_id: 1 });
  });

  it("works while the shares do not add up to 100 %", () => {
    expect(previewOfRule(rule([[10, nothing], [20, alert(2)]]), null))
      .toEqual({ kind: "alert", alert_id: 2, variant: { index: 1, count: 2, weight: 20 } });
    expect(previewOfRule(rule([[0, alert(1)], [0, alert(2)]]), null))
      .toEqual({ kind: "none", variant: { index: 0, count: 2, weight: 0 } });
  });
});
