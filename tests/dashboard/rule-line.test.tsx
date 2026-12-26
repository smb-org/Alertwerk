import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LinePlan } from "../../src/dashboard/rules/LinePlan";
import { ConditionEditor } from "../../src/dashboard/rules/ConditionEditor";
import { SideEffectRow } from "../../src/dashboard/rules/SideEffectRow";
import { rulePayload } from "../../src/dashboard/rules/rule-draft";
import { conditionsText, destination, lineRules, shortCondition } from "../../src/dashboard/rules/rule-line";
import type { Rule, RuleCondition } from "../../src/shared/types";

afterEach(cleanup);

const rule = (patch: Partial<Rule>): Rule => ({
  id: 1, record_id: "r1", event_type: "channel.raid", position: 0, enabled: true, name: "Raid",
  conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
  is_fallback: false, include_gifts: false, always_actions: [], needs_remote: false, tts_user_text: null,
  updated_at: 0, revision: 1, choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }], ...patch
});
const tenOutcomes = Array.from({ length: 10 }, () => ({ weight_pct: 10, actions: [{ type: "alert" as const, alert_id: 3 }] }));
// Die Rolle kennt nur der Server, den Katalog des Dashboards nicht.
const serverOnly: RuleCondition = { field: "ctx.role", op: "nin", value: "vip,mod" };

describe("Kurze Bedingungstexte", () => {
  it.each<[RuleCondition, string | null]>([
    [{ field: "twitch.viewers", op: "gte", value: 10 }, "ab 10 Zuschauern"],
    [{ field: "twitch.viewers", op: "lte", value: 4 }, "bis 4 Zuschauer"],
    [{ field: "twitch.viewers", op: "between", value: [5, 9] }, "5 bis 9 Zuschauer"],
    [{ field: "ctx.sub_months", op: "gte", value: 1 }, "ab 1 Monat dabei"],
    [{ field: "ctx.local_time", op: "between", value: { from: "18:00", to: "03:00" } }, "von 18:00 bis 03:00"],
    [{ field: "ctx.is_live", op: "eq", value: true }, "nur wenn live"],
    [{ field: "twitch.from_broadcaster_user_login", op: "contains", value: "pixel" }, "mit ‚pixel‘ im Namen"],
    [{ field: "twitch.to_broadcaster_user_login", op: "contains", value: "pixel" }, null],
    [{ field: "ctx.account_age_days", op: "gte", value: 30 }, null]
  ])("sagt %o kurz", (condition, text) => {
    expect(shortCondition("channel.raid", condition)).toBe(text);
  });
});

describe("Linienplan", () => {
  it("prüft „Sonst“ zuletzt und nimmt bei verschenkten Subs die Sub-Regeln mit", () => {
    const sub = rule({ id: 2, event_type: "alertwerk.sub", include_gifts: true });
    const gift = rule({ id: 3, event_type: "channel.subscription.gift" });
    const rest = rule({ id: 4, event_type: "channel.subscription.gift", is_fallback: true, position: 0 });
    expect(lineRules([rest, gift, sub], "channel.subscription.gift").map((item) => item.id).at(-1)).toBe(4);
    expect(lineRules([rest, gift, sub], "channel.subscription.gift").map((item) => item.id).sort()).toEqual([2, 3, 4]);
  });

  it("fasst viele Ausgänge zusammen und zählt bei der Welle die weiteren Follows", () => {
    expect(destination(rule({ choices: tenOutcomes }), [{ id: 3, name: "Konfetti" }])).toBe("Konfetti 10 %, +9");
    expect(conditionsText(rule({ event_type: "alertwerk.follow_wave",
      conditions: { v: 1, all: [{ field: "twitch.count", op: "gte", value: 20 }] } }))).toBe("ab 20 weiteren Follows in der Welle");
  });

  it("zeigt höchstens drei Weichen und eine Sammelweiche und führt in die Regel", () => {
    const onOpen = vi.fn();
    const rules = Array.from({ length: 10 }, (_item, at) => rule({ id: at + 1, position: at, name: "Regel " + String(at + 1) }));
    render(<LinePlan rules={rules} visibleEventTypes={["channel.raid"]} alerts={[]} lists={[]} counters={[]} failed={false}
      onRetry={() => undefined} onOpen={onOpen} />);
    expect(screen.getByText("+7 Regeln")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Regel 2"));
    expect(onOpen).toHaveBeenCalledWith("channel.raid", rules[1]);
  });
});

describe("Bedingungen, die nur der Server kennt", () => {
  it("werden unverändert gespeichert", () => {
    const saved = rulePayload(rule({ conditions: { v: 1, all: [serverOnly] } }));
    expect((saved.conditions as Rule["conditions"]).all).toEqual([serverOnly]);
  });

  it("sind sichtbar, aber nicht bearbeitbar", () => {
    const onChange = vi.fn();
    render(<ConditionEditor condition={serverOnly} eventType="channel.raid" fields={[]} lists={[]} listsLoading={false} listsEmpty={false}
      onChange={onChange} onRemove={() => undefined} />);
    expect(screen.getByText("vip,mod")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Einstellungen nur über den Server", () => {
  it("werden an der Aktion genannt", () => {
    render(<SideEffectRow action={{ type: "obs_scene", scene: "Start", return_scene: "Spiel", return_after_ms: 5000 }}
      eventType="channel.raid" conditions={{ v: 1, all: [] }} counters={[]} targets={[]} sceneNames={["Start"]}
      customCounterDelta={false} customScene={false} onChange={() => undefined} onTypeChange={() => undefined}
      onCounterDeltaModeChange={() => undefined} onSceneModeChange={() => undefined} onRemove={() => undefined} />);
    expect(screen.getByText(/Nur über den Server einstellbar: zurück zu „Spiel“ nach 5000 ms/)).toBeInTheDocument();
  });
});

describe("Regel mit zehn Ausgängen", () => {
  it("wird mit allen Ausgängen und Anteilen gespeichert", () => {
    const choices = Array.from({ length: 10 }, (_item, at) => ({ weight_pct: 10, actions: [{ type: "alert" as const, alert_id: at + 1 }] }));
    expect(rulePayload(rule({ choices })).choices).toEqual(choices);
  });
});
