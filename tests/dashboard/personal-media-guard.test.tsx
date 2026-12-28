import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent } from "@testing-library/react";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { conditionSummary, conditionText } from "../../src/dashboard/rules/rule-summary";
import { ruleTestFields } from "../../src/dashboard/rules/rule-test-fields";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { catalog } from "../../src/dashboard/labels";
import { fieldsForRuleEvent } from "../../src/shared/catalog";
import type { Rule, RuleCondition, RuleEventType } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

const people = [
  { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [12, 15] },
  { user_id: "1002", login: "person_b", display_name: "Person_B", media_ids: [18] }
];
const table: RuleCondition = { field: "twitch.user_id", op: "personal_media", value: { people } };
const sentence = "Video je Person (2 Personen)";

const subRule = {
  id: 77, record_id: "rule-record-77", event_type: "alertwerk.sub", position: 0, enabled: false,
  name: "Persönlich", conditions: { v: 1, all: [table] },
  text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0, include_gifts: false,
  is_fallback: false, always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }],
  needs_remote: false, tts_user_text: null, updated_at: 100, revision: 4
};
const raidRule = { ...subRule, event_type: "channel.raid" };

async function openLine(type: RuleEventType, rules: unknown[] = [], onPut?: (body: Record<string, unknown>) => void) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
    if (/\/media(?:\/trash)?$/u.test(url.pathname)) return Response.json({ media: [] });
    if (url.pathname.endsWith("/users/lookup")) return Response.json({ users: [], not_found: [] });
    if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      onPut?.(body);
      return Response.json({ ...rules[0] as object, ...body, revision: 5 });
    }
    return Response.json({ rules: url.searchParams.get("event_type") === type ? rules : [] });
  }));
  renderDashboard(<><RulesSection channelId="1234" active /><SaveBar activeSection="rules" /></>);
  await vi.waitFor(() => expect(document.querySelector(`[data-open-line="alertwerk.sub"]`)).not.toBeNull());
  fireEvent.click(document.querySelector<HTMLButtonElement>(`[data-open-line="alertwerk.sub"]`)!);
  if (type !== "alertwerk.sub") {
    fireEvent.click(document.querySelector<HTMLButtonElement>(`[data-rule-tabs] [data-event="${type}"]`)!);
  }
}

async function openRule(shown: string): Promise<void> {
  await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id='77']")).not.toBeNull());
  fireEvent.click(document.querySelector<HTMLButtonElement>("#rules [data-rule-id='77'] .rule-info")!);
  await vi.waitFor(() => expect(document.querySelector(shown)).not.toBeNull());
}

describe("personal videos in the rule editor", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(["alertwerk.sub", "channel.subscription.gift"] as const)("offers the operator on no field of %s", async (type) => {
    await openLine(type);
    await vi.waitFor(() => expect(document.querySelector("#add-condition")).not.toBeNull());
    fireEvent.click(document.querySelector<HTMLButtonElement>("#add-condition")!);
    for (const { field } of catalog[type]) {
      fireEvent.change(document.querySelector("#conditions [aria-label='Feld']")!, { target: { value: field } });
      const offered = [...document.querySelectorAll<HTMLOptionElement>("#conditions [aria-label='Operator'] option")]
        .map((option) => option.value);
      expect(offered).not.toContain("personal_media");
    }
    fireEvent.change(document.querySelector("#conditions [aria-label='Feld']")!, { target: { value: "twitch.user_id" } });
    expect(document.querySelector("#conditions [aria-label='Operator']")).toHaveValue("eq");
  });

  it("shows a sub rule's table in its own section only, not among the conditions", async () => {
    await openLine("alertwerk.sub", [subRule]);
    await openRule("[data-personal-media] [data-person]");

    expect(document.querySelectorAll("[data-personal-media] [data-person]")).toHaveLength(2);
    expect(document.querySelector("[data-server-condition]")).toBeNull();
    expect(document.querySelector("#conditions")).toBeEmptyDOMElement();
  });

  // Regeln einer späteren Version: Für ihre Art gibt es den Abschnitt noch nicht.
  it("shows a table read only where there is no section, without names, IDs, JSON or a way to remove it", async () => {
    await openLine("channel.raid", [raidRule]);
    await openRule("[data-server-condition]");
    expect(document.querySelector("[data-personal-media]")).toBeNull();

    const row = document.querySelector("[data-server-condition]")!;
    expect(row).toHaveTextContent(sentence);
    expect(row).toHaveTextContent("Nur über den Server einstellbar. Bleibt beim Speichern unverändert.");
    expect(row.querySelector("button, input, select, code")).toBeNull();
    expect(document.querySelector("#conditions [aria-label='Bedingung entfernen']")).toBeNull();
    expect(document.querySelector("#conditions details")).toBeNull();
    expect(document.querySelector("#rules [data-rule-id='77'] .rule-sentence")).toHaveTextContent(sentence);
    expect(document.body.textContent).not.toMatch(/person_a|person_b|1001|1002|people|media_ids/iu);
  });

  it.each([
    ["alertwerk.sub", subRule, "[data-personal-media] [data-person]"], ["channel.raid", raidRule, "[data-server-condition]"]
  ] as const)("sends the table back unchanged when a rule of %s is saved", async (type, rule, shown) => {
    let submitted: Record<string, unknown> | undefined;
    await openLine(type, [rule], (body) => { submitted = body; });
    await openRule(shown);

    fireEvent.change(document.getElementById("name")!, { target: { value: "Umbenannt" } });
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-page-save]")!);
    await vi.waitFor(() => expect(submitted).toBeDefined());

    expect(submitted!.conditions).toEqual({ v: 1, all: [table] });
  });

  it("neither renames people nor blocks saving where the table is read only", async () => {
    let submitted: Record<string, unknown> | undefined;
    const empty = { ...table, value: { people: [{ ...people[0]!, media_ids: [] }] } };
    await openLine("channel.raid", [{ ...raidRule, conditions: { v: 1, all: [empty] } }], (body) => { submitted = body; });
    await openRule("[data-server-condition]");
    fireEvent.change(document.getElementById("name")!, { target: { value: "Umbenannt" } });
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-page-save]")!);
    await vi.waitFor(() => expect(submitted).toBeDefined());
    expect(submitted!.conditions).toEqual({ v: 1, all: [empty] });
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes("/users/lookup"))).toBe(false);
  });

  it("says the same in rule line and summary and counts one person", () => {
    expect(conditionText("alertwerk.sub", table, [])).toBe(sentence);
    expect(conditionSummary(table, fieldsForRuleEvent("alertwerk.sub"), [])).toBe(sentence);
    expect(conditionText("alertwerk.sub", { ...table, value: { people: people.slice(0, 1) } }, []))
      .toBe("Video je Person (1 Person)");
    expect(conditionText("alertwerk.sub", { ...table, value: { people: [] } }, [])).toBe("Video je Person (0 Personen)");
  });

  it("takes no test value from the table", () => {
    const fields = fieldsForRuleEvent("alertwerk.sub");
    const values = (all: RuleCondition[]) => ruleTestFields(
      { event_type: "alertwerk.sub", conditions: { v: 1, all } } as unknown as Rule, fields);
    expect(values([table])).toEqual(values([]));
  });
});
