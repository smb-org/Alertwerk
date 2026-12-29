import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { historyText, verdictText } from "../../src/dashboard/rules/RuleTestPanel";
import { rebaseDraft } from "../../src/dashboard/rules/kept-drafts";
import { getDraftSnapshot, hasDirtyDrafts } from "../../src/dashboard/shell/drafts";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { keys } from "../../src/dashboard/data/keys";
import type { Rule } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

const rule = (id: number, name: string, patch: Record<string, unknown> = {}) => ({
  id, record_id: "record-" + String(id), event_type: "channel.raid", position: id, enabled: true, name,
  conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 5 }] }, text_override: null, cooldown_s: 0,
  cooldown_scope: "rule", priority: 0, is_fallback: false, include_gifts: false, always_actions: [],
  choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }], needs_remote: false,
  tts_user_text: null, updated_at: 1, revision: 1, ...patch
});

const names = ["Eins", "Zwei", "Drei", "Vier", "Fünf"];
let rules = [rule(1, "Eins"), rule(2, "Zwei")];
let writes: string[] = [];
let failSave = false;
let previews: Array<{ path: string; body: Record<string, unknown> }> = [];

async function mount(count = 2) {
  writes = [];
  failSave = false;
  previews = [];
  rules = names.slice(0, count).map((label, index) => rule(index + 1, label));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
    if (url.pathname.endsWith("/preview")) {
      previews.push({ path: url.pathname, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return Response.json({ matched: true, conditions: [], text: "x",
        history: { limit: 200, checked: 40, matched: 12, unknown: 5 } });
    }
    if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (init.method === "DELETE") {
      rules = rules.filter((item) => !url.pathname.endsWith("/" + String(item.id)));
      return new Response(null, { status: 204 });
    }
    if (init.method === "PUT") {
      writes.push(url.pathname);
      if (failSave) return Response.json({ error: "internal_error" }, { status: 500 });
      const id = Number(url.pathname.split("/").at(-1));
      const next = { ...rules.find((item) => item.id === id)!, ...JSON.parse(String(init.body)) as object, revision: 2 };
      rules = rules.map((item) => item.id === id ? next : item);
      return Response.json(next);
    }
    return Response.json({ rules: url.searchParams.get("event_type") === "channel.raid" || !url.search ? rules : [] });
  }));
  const view = renderDashboard(<><Toasts /><SaveBar activeSection="rules" /><RulesSection channelId="1234" active /></>);
  await vi.waitFor(() => expect(find("[data-open-line='channel.raid']")).not.toBeNull());
  fireEvent.click(find("[data-rule-stop='1']") ?? find("[data-open-line='channel.raid']"));
  await vi.waitFor(() => expect(name().value).toBe("Eins"));
  return view;
}

const find = <T extends HTMLElement = HTMLButtonElement>(selector: string) => document.querySelector<T>(selector)!;
const name = () => find<HTMLTextAreaElement>("#name");
const type = (value: string) => fireEvent.change(name(), { target: { value } });
const select = (id: number) => fireEvent.click(find(`#rules [data-rule-id='${String(id)}'] .rule-info`));
const mark = (id: number) => document.querySelector(`#rules [data-rule-id='${String(id)}'] .draft-mark`);
const check = async () => {
  await vi.waitFor(() => expect(find("[data-rule-check]").disabled).toBe(false));
  const before = previews.length;
  fireEvent.click(find("[data-rule-check]"));
  await vi.waitFor(() => expect(previews.length).toBe(before + 1));
  return previews.at(-1)!;
};

describe("Entwürfe je Regel", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("behält jeden Entwurf beim Wechsel, markiert ihn und hält die Rückfrage beim Verlassen", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await mount();
    type("Eins neu");
    expect(find("[data-page-save-state]", ).textContent).toBe("Ungespeichert: Eins");
    expect(find("[data-page-save]").title).toBe("„Eins“ speichern");
    select(2);
    expect(name().value).toBe("Zwei");
    expect(mark(1)).not.toBeNull();
    expect(mark(2)).toBeNull();
    expect(find("[data-page-save-state]").textContent).toBe("1 Regel ungespeichert");
    expect(find("[data-page-save]").disabled).toBe(true);
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);
    type("Zwei neu");
    select(1);
    expect(name().value).toBe("Eins neu");
    expect(mark(2)).not.toBeNull();
    expect(find("[data-draft-next]").textContent).toBe("und 1 weitere");
    fireEvent.click(find("[data-show-plan]"));
    // Im Linienplan ist keine Regel zu sehen: Hier speichert und verwirft die Leiste nichts.
    expect(find("[data-page-save-state]").textContent).toBe("2 Regeln ungespeichert");
    expect(find("[data-page-save]").disabled).toBe(true);
    expect(find("[data-page-discard]").disabled).toBe(true);
    expect(find("[data-page-save]").hidden).toBe(true);
    expect(find("[data-rule-stop='2'] .draft-mark").getAttribute("title")).toBe("Ungespeicherter Entwurf");
    expect(document.querySelector("[data-rule-stop='1'] .draft-mark")).not.toBeNull();
    fireEvent.click(find("[data-rule-stop='2']"));
    await vi.waitFor(() => expect(name().value).toBe("Zwei neu"));
    // Verwerfen trifft nur die gezeigte Regel.
    fireEvent.click(find("[data-page-discard]"));
    expect(name().value).toBe("Zwei");
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(true);
    select(1);
    fireEvent.click(find("[data-page-discard]"));
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("führt bei fünf Entwürfen reihum zu jedem und speichert genau den genannten, auch wenn das scheitert", async () => {
    await mount(5);
    for (const id of [1, 2, 3, 4, 5]) {
      select(id);
      await vi.waitFor(() => expect(name().value).toBe(names[id - 1]));
      type(names[id - 1] + " neu");
    }
    expect(find("[data-page-save-state]").textContent).toBe("Ungespeichert: Fünf");
    expect(find("[data-draft-next]").textContent).toBe("und 4 weitere");
    const seen = new Set<string>();
    for (let step = 0; step < 5; step += 1) {
      fireEvent.click(find("[data-draft-next]"));
      await vi.waitFor(() => expect(seen.has(name().value)).toBe(false));
      seen.add(name().value);
    }
    expect(seen.size).toBe(5);

    select(2);
    failSave = true;
    fireEvent.click(find("[data-page-save]"));
    await vi.waitFor(() => expect(writes).toEqual(["/api/c/1234/rules/2"]));
    await vi.waitFor(() => expect(find("[data-page-save]").disabled).toBe(false));
    expect(name().value).toBe("Zwei neu");
    expect(find("[data-draft-next]").textContent).toBe("und 4 weitere");
    select(3);
    expect(name().value).toBe("Drei neu");

    failSave = false;
    fireEvent.click(find("[data-page-save]"));
    await vi.waitFor(() => expect(mark(3)).toBeNull());
    expect(writes).toEqual(["/api/c/1234/rules/2", "/api/c/1234/rules/3"]);
    await vi.waitFor(() => expect(find("[data-page-save-state]").textContent).toBe("4 Regeln ungespeichert"));
    fireEvent.click(find("[data-draft-next]"));
    await vi.waitFor(() => expect(name().value.endsWith(" neu")).toBe(true));
  });

  it("prüft den Entwurf, auch einer neuen Regel, und zeigt die Zahl der letzten Ereignisse", async () => {
    await mount();
    const saved = await check();
    expect(saved.path).toBe("/api/c/1234/rules/1/preview");
    expect(saved.body).not.toHaveProperty("draft");
    await vi.waitFor(() => expect(find("[data-rule-history]").textContent)
      .toBe("12 von 40 hätten gepasst, 5 nicht prüfbar"));

    type("Eins neu");
    const draft = await check();
    expect(draft.body.draft).toMatchObject({ name: "Eins neu", event_type: "channel.raid" });
    await vi.waitFor(() => expect(find("[data-rule-results]").textContent).toContain("Geprüft: ungespeicherter Entwurf"));

    fireEvent.click(find("[data-new-rule]"));
    type("Ganz neu");
    fireEvent.click(find("#add-condition"));
    const fresh = await check();
    expect(fresh.path).toBe("/api/c/1234/rules/preview");
    expect(fresh.body.draft).toMatchObject({ name: "Ganz neu", expected_revision: 0 });
    fireEvent.click(find("[data-show-plan]"));
    expect(document.querySelector("[data-line='channel.raid'] .plan-depart .draft-mark")).not.toBeNull();
  });

  it("verlangt beim Entwurf keine Variante, die der Server nicht bekommt", async () => {
    await mount();
    Object.assign(rules[0]!, { choices: [], always_actions: [{ type: "ignore", count_as: null }] });
    await act(async () => { (await import("@testing-library/react")).cleanup(); });
    const view = renderDashboard(<RulesSection channelId="1234" active />);
    await vi.waitFor(() => expect(find("[data-rule-stop='1']")).not.toBeNull());
    fireEvent.click(find("[data-rule-stop='1']"));
    await vi.waitFor(() => expect(name().value).toBe("Eins"));
    type("Eins neu");
    const sent = await check();
    expect(sent.body.draft).toMatchObject({ choices: [] });
    expect(sent.body).not.toHaveProperty("force_choice");
    view.unmount();
  });

  it("schiebt einen Serverfehler nicht auf den Entwurf", async () => {
    await mount();
    type("Eins neu");
    const serve = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith("/preview")
      ? Response.json({ error: "internal_error" }, { status: 500 }) : serve(input, init));
    await vi.waitFor(() => expect(find("[data-rule-check]").disabled).toBe(false));
    fireEvent.click(find("[data-rule-check]"));
    await vi.waitFor(() => expect(find("[data-toast]").textContent).toBe("Die Regel konnte nicht geprüft werden."));
  });

  it("verlangt für den Entwurf einer neuen Regel einen Namen", async () => {
    await mount();
    fireEvent.click(find("[data-new-rule]"));
    fireEvent.click(find("#add-condition"));
    await vi.waitFor(() => expect(find("[data-rule-check]").disabled).toBe(false));
    fireEvent.click(find("[data-rule-check]"));
    expect(find("[data-toast]").textContent).toContain("Namen");
    expect(previews).toHaveLength(0);
  });

  it("meldet den veralteten Stand, wenn die Regel inzwischen geändert wurde", async () => {
    const view = await mount();
    type("Eins neu");
    select(2);
    rules = [rule(1, "Eins anderswo", { revision: 2 }), rules[1]!];
    await act(async () => { await view.client.invalidateQueries({ queryKey: keys.rules("1234", "channel.raid") }); });
    await vi.waitFor(() => expect(find("#rules [data-rule-id='1'] .rule-info").textContent).toContain("anderswo"));
    select(1);
    expect(name().value).toBe("Eins neu");
    expect(find("[data-toast]").textContent).toContain("inzwischen geändert");
    fireEvent.click(find("[data-page-discard]"));
    expect(name().value).toBe("Eins anderswo");
  });

  it("verwirft den Entwurf beim Löschen der Regel und sagt das vorher", async () => {
    const confirm = vi.fn((message?: string) => Boolean(message));
    vi.stubGlobal("confirm", confirm);
    Object.defineProperty(window, "confirm", { value: confirm, configurable: true });
    await mount();
    type("Eins neu");
    select(2);
    fireEvent.click([...document.querySelectorAll("#rules [data-rule-id='1'] .rule-menu button")].find((item) => item.textContent === "Löschen")!);
    await vi.waitFor(() => expect(document.querySelector("#rules [data-rule-id='1']")).toBeNull());
    expect(confirm.mock.calls[0]![0]).toContain("Der ungespeicherte Entwurf geht verloren.");
    expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false);
  });

  it("wirft den beiseitegelegten Entwurf weg, wenn die Regel anderswo gelöscht wurde", async () => {
    const view = await mount();
    type("Eins neu");
    select(2);
    rules = [rules[1]!];
    await new Promise((resolve) => setTimeout(resolve, 5));
    await act(async () => { await view.client.invalidateQueries({ queryKey: keys.rules("1234") }); });
    await vi.waitFor(() => expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false));
    expect(document.body.textContent).toContain("Die Regel gibt es nicht mehr.");
  });

  it("zieht Entwürfe nur dann auf einen neuen Stand, wenn sie auf dem vorigen beruhen", () => {
    const before = [rule(1, "a")] as unknown as Rule[];
    const after = [rule(1, "a", { revision: 2, enabled: false })] as unknown as Rule[];
    const draft = rule(1, "Entwurf") as unknown as Rule;
    expect(rebaseDraft(draft, before, after)).toMatchObject({ name: "Entwurf", revision: 2, enabled: false });
    expect(rebaseDraft({ ...draft, revision: 0 }, before, after).revision).toBe(0);
  });

  it("sagt das Gesamtergebnis in einem Satz und nennt, was ungeprüft bleibt", () => {
    const base = { conditions: [{ field: "a", matched: true }, { field: "b", matched: false }], matched: false,
      rule: rule(1, "a", { cooldown_s: 60 }) as unknown as Rule, silent: false, delegated: false, below: true, draft: true, text: "" };
    expect(verdictText(base)).toEqual({ verdict: "Diese Regel würde nicht greifen: 1 von 2 Bedingungen passt nicht.",
      open: "Nicht mitgeprüft: Regeln darüber und Cooldown." });
    const passes = { ...base, matched: true, below: false, rule: rule(1, "a") as unknown as Rule };
    expect(verdictText(passes)).toEqual({ verdict: "Diese Regel würde greifen.", open: "" });
    expect(verdictText({ ...passes, silent: true }).verdict).toBe("Diese Regel würde greifen, spielt aber nichts ab.");
    expect(verdictText({ ...passes, rule: rule(1, "a", { enabled: false }) as unknown as Rule }).verdict)
      .toBe("Diese Regel ist aus. Eingeschaltet würde sie greifen.");
  });

  it("nennt die Zahl ehrlich", () => {
    expect(historyText({ limit: 200, checked: 0, matched: 0, unknown: 0 })).toContain("Noch keine");
    expect(historyText({ limit: 200, checked: 3, matched: 3, unknown: 0 })).toBe("3 von 3 hätten gepasst");
  });
});
