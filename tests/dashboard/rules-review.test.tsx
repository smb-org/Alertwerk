import { act, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { keys } from "../../src/dashboard/data/keys";
import { clearToast } from "../../src/dashboard/shell/toast";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { Jump } from "../../src/dashboard/shell/jump";
import type { Rule, RuleCondition } from "../../src/shared/types";
import { ruleAnswered } from "./test-setting";
import { renderDashboard } from "./test-utils";

type Patch = Partial<Omit<Rule, "conditions">> & { id: number; conditions?: RuleCondition[] };
const rule = ({ conditions = [], ...patch }: Patch): Rule => ({
  record_id: `r${String(patch.id)}`, event_type: "channel.raid", position: patch.id, enabled: true,
  name: `Regel ${String(patch.id)}`, conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: 0,
  cooldown_scope: "rule", priority: 0, is_fallback: false, include_gifts: false, always_actions: [], needs_remote: false,
  tts_user_text: null, updated_at: 0, revision: 1, choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }], ...patch
});

function mount(rules: Rule[], handle: (url: URL, init: RequestInit) => Response | Promise<Response> | undefined = () => undefined) {
  const requests: Array<{ path: string; method: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    requests.push({ path: url.pathname, method: init.method ?? "GET" });
    const custom = await handle(url, init);
    if (custom) return custom;
    if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
    if (url.pathname.endsWith("/counters")) return Response.json({ counters: [{ name: "a", label: "A", value: 0 }] });
    if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (url.pathname.endsWith("/rules")) {
      const type = url.searchParams.get("event_type");
      return Response.json({ rules: type ? rules.filter((item) => item.event_type === type) : rules });
    }
    return Response.json({});
  }));
  const page = (jump?: Jump) => <><RulesSection channelId="1234" active {...(jump ? { jump } : {})} /><Toasts /></>;
  const view = renderDashboard(page());
  return { requests, client: view.client, jump: (jump: Jump) => view.rerender(page(jump)) };
}

const find = <T extends HTMLElement = HTMLButtonElement>(selector: string) => document.querySelector(selector) as T;
const nameField = () => find<HTMLTextAreaElement>("#name");
const openRaid = () => fireEvent.click(find('[data-open-line="channel.raid"]'));
const row = (id: number) => find<HTMLElement>(`#rules [data-rule-id='${String(id)}']`);
const rowsShown = () => vi.waitFor(() => expect(row(1)).not.toBeNull());

beforeEach(() => vi.stubGlobal("confirm", vi.fn(() => true)));

describe("Review-Funde Regeln", () => {
  it("2: die Testleiste nennt die Regel, die sie testet, und kennt die Listenansicht", async () => {
    mount([rule({ id: 1, name: "Erste" }), rule({ id: 2, name: "Zweite" })]);
    openRaid();
    await rowsShown();
    expect(find("[data-rule-test-bar]").getAttribute("data-pane")).toBe("list");
    expect(find("[data-test-summary]")).toHaveAccessibleName("Testwerte einstellen für „Erste“: Raider42 · 5 Zuschauer");
    fireEvent.click(row(2).querySelector(".rule-info")!);
    expect(find("[data-test-summary]")).toHaveAccessibleName(/^Testwerte einstellen für „Zweite“: /u);
    expect(find("[data-rule-test-bar]").getAttribute("data-pane")).toBe("edit");
  });

  it("3: fremde Ziehinhalte ordnen nichts um, eigene schon", async () => {
    const { requests } = mount([rule({ id: 1 }), rule({ id: 2 })]);
    openRaid();
    await rowsShown();
    const reorders = () => requests.filter((item) => item.method !== "GET").length;
    const dataTransfer = { getData: () => "2", setData: vi.fn(), effectAllowed: "" };
    fireEvent.drop(row(1), { dataTransfer });
    await new Promise((done) => setTimeout(done, 20));
    expect(reorders()).toBe(0);
    fireEvent.dragStart(row(2), { dataTransfer });
    fireEvent.dragEnd(row(2), { dataTransfer });
    fireEvent.drop(row(1), { dataTransfer });
    await new Promise((done) => setTimeout(done, 20));
    expect(reorders()).toBe(0);
    fireEvent.dragStart(row(2), { dataTransfer });
    fireEvent.drop(row(1), { dataTransfer });
    await vi.waitFor(() => expect(reorders()).toBe(1));
  });

  it("4: der neue Entwurf steht in der Liste und führt in den Editor zurück", async () => {
    mount([rule({ id: 1 })]);
    openRaid();
    await rowsShown();
    fireEvent.click(find("[data-new-rule]"));
    fireEvent.click(find("[data-pane-back]"));
    const draft = find<HTMLElement>("#rules [data-draft]");
    expect(draft.textContent).toContain("Neue Regel");
    expect(draft.textContent).toContain("nicht gespeichert");
    fireEvent.change(nameField(), { target: { value: "Halb fertig" } });
    expect(draft.textContent).toContain("Halb fertig");
    fireEvent.click(draft.querySelector("button")!);
    expect(find(".rule-layout").getAttribute("data-pane")).toBe("edit");
    expect(nameField().value).toBe("Halb fertig");
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("5: eine Sub-Regel aus der Geschenklinie des Plans öffnet unverändert", async () => {
    mount([rule({ id: 1, event_type: "channel.subscription.gift", position: 0 }),
      rule({ id: 2, event_type: "alertwerk.sub", position: 0, include_gifts: true, name: "Elf" })]);
    // Erst die Geschenklinie öffnen: Dann liegt die Sub-Liste schon im Zwischenspeicher.
    await vi.waitFor(() => expect(find('[data-open-line="channel.subscription.gift"]')).not.toBeNull());
    fireEvent.click(find('[data-open-line="channel.subscription.gift"]'));
    await vi.waitFor(() => expect(row(2)).not.toBeNull());
    fireEvent.click(find("[data-show-plan]"));
    fireEvent.click(find('[data-line="channel.subscription.gift"] [data-rule-stop="2"]'));
    await vi.waitFor(() => expect(row(2)).not.toBeNull());
    expect(nameField().value).toBe("Elf");
    expect(find<HTMLFormElement>("#rule-form").getAttribute("data-dirty")).toBe("false");
  });

  it("6: je Aktion läuft nur eine Anlage, verschiedene Aktionen gleichzeitig", async () => {
    const finish: Array<(response: Response) => void> = [];
    const counter = (name: string) => ({ name, label: name, value: 0, goal: null });
    const { requests, client } = mount([rule({ id: 1, always_actions: [{ type: "counter", counter: "a", delta: 1 },
      { type: "counter", counter: "a", delta: 2 }] })], (url, init) => {
      if (!url.pathname.endsWith("/counters")) return undefined;
      return init.method === "POST" ? new Promise<Response>((done) => { finish.push(done); })
        : Response.json({ generation: 3, counters: [counter("a")] });
    });
    openRaid();
    const selects = () => Array.from(document.querySelectorAll("[data-always-actions] [data-action-counter]")) as unknown as HTMLSelectElement[];
    await vi.waitFor(() => expect(selects()).toHaveLength(2));
    const create = (at: number, label: string) => {
      fireEvent.change(selects()[at]!, { target: { value: "__new" } });
      fireEvent.change(find("[data-new-counter-label]"), { target: { value: label } });
      fireEvent.click(find("[data-create-counter]"));
    };
    const posts = () => requests.filter((item) => item.method === "POST").length;
    create(0, "b");
    expect(find("[data-create-counter]")).toBeDisabled();
    expect(find("[data-create-counter]").textContent).toBe("Anlegen");
    fireEvent.click(find("[data-create-counter]"));
    expect(posts()).toBe(1);
    create(1, "c");
    expect(posts()).toBe(2);
    await act(async () => { finish[0]!(Response.json(counter("b"))); });
    await vi.waitFor(() => expect(selects()[0]!.value).toBe("b"));
    await act(async () => { finish[1]!(Response.json(counter("c"))); });
    await vi.waitFor(() => expect(selects()[1]!.value).toBe("c"));
    // Die Zähler-Seite schickt die Generation mit; sie darf beim Ergänzen nicht verloren gehen.
    expect(client.getQueryData<{ generation?: number }>(keys.counters("1234"))?.generation).toBe(3);
  });

  it("9: ein Fehler beim Prüfen steht in der Testzeile, einer beim Abspielen erscheint als Meldung, auch ohne sichtbaren Editor", async () => {
    mount([rule({ id: 1, conditions: [{ field: "twitch.viewers", op: "gte", value: 5 }] })], (url, init) => init.method === "POST"
      ? Response.json({ error: "boom" }, { status: 500 }) : undefined);
    openRaid();
    await rowsShown();
    act(() => clearToast());
    expect(await ruleAnswered()).toBe("nicht prüfbar");
    expect(find("[data-toast]").getAttribute("data-kind")).not.toBe("error");
    fireEvent.click(find("[data-rule-test-send]"));
    await vi.waitFor(() => expect(find("[data-toast]").getAttribute("data-kind")).toBe("error"));
  });

  it("11: die Testwerte beim Geschenk nennen nur, was geprüft wird", async () => {
    mount([rule({ id: 7, event_type: "alertwerk.sub", include_gifts: true, conditions: [
      { field: "twitch.tier", op: "eq", value: "2000" }, { field: "ctx.sub_months", op: "gte", value: 4 }] })]);
    fireEvent.click(find('[data-open-line="alertwerk.sub"]'));
    await vi.waitFor(() => expect(find("[data-test-summary]").textContent).toBe("Mara · Resub · Stufe 2 · 4 Monate"));
    fireEvent.click(find("[data-test-summary]"));
    fireEvent.click(find('[data-test-as="gift"]'));
    expect(find("[data-test-summary]").textContent).toBe("Mara · als Geschenk · Stufe 2 · 1 Sub");
  });

  it("12: ein Sprung zur zweiten Regel derselben Linie setzt den Fokus dorthin", async () => {
    const { jump } = mount([rule({ id: 1 }), rule({ id: 2 })]);
    await vi.waitFor(() => expect(find("[data-rule-stop]")).not.toBeNull());
    jump({ kind: "rule", ruleId: 1, id: 1 });
    await vi.waitFor(() => expect(document.activeElement).toBe(row(1)?.querySelector(".rule-info")));
    jump({ kind: "rule", ruleId: 2, id: 2 });
    await vi.waitFor(() => expect(document.activeElement).toBe(row(2).querySelector(".rule-info")));
  });
  it("12b: ein Sprung zu einer weggefilterten Regel leert den Filter", async () => {
    const { jump } = mount([rule({ id: 1 }), rule({ id: 2 })]);
    openRaid();
    await rowsShown();
    fireEvent.change(find<HTMLInputElement>(".rules-search"), { target: { value: "Regel 1" } });
    expect(row(2)).toBeNull();
    jump({ kind: "rule", ruleId: 2, id: 1 });
    await vi.waitFor(() => expect(document.activeElement).toBe(row(2)?.querySelector(".rule-info")));
    expect(find<HTMLInputElement>(".rules-search").value).toBe("");
  });

});
