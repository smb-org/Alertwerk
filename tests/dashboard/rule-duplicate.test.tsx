import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { adoptSaved } from "../../src/dashboard/rules/kept-drafts";
import { copyName, makeRuleCopy, rulePayload } from "../../src/dashboard/rules/rule-draft";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { getDraftSnapshot, hasDirtyDrafts } from "../../src/dashboard/shell/drafts";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { Rule, RuleEventType } from "../../src/shared/types";
import { testSetting } from "./test-setting";
import { renderDashboard } from "./test-utils";

const person = (id: number, key: string) => ({ user_id: String(id), login: "person_" + key, display_name: "Person_" + key.toUpperCase(),
  media_ids: [1] });
const table = { field: "twitch.user_id", op: "personal_media", value: { people: [person(1001, "a"), person(1002, "b")] } };
const alert = { type: "alert", alert_id: 3 };
const makeRule = (id: number, name: string, patch: Record<string, unknown> = {}): Rule => ({
  id, record_id: "record-" + String(id), event_type: "alertwerk.sub", position: id - 1, enabled: true, name,
  conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" }] }, text_override: null, cooldown_s: 0,
  cooldown_scope: "rule", priority: 0, is_fallback: false, include_gifts: false, always_actions: [],
  choices: [{ weight_pct: 100, actions: [alert] }], needs_remote: false, tts_user_text: null, updated_at: 1, revision: 3, ...patch
} as unknown as Rule);
/** Alles Fachliche weicht von der Vorgabe ab. */
const full = makeRule(1, "Voll", { enabled: false, include_gifts: true, cooldown_s: 60, cooldown_scope: "user", priority: 1,
  text_override: "{name}!", tts_user_text: true, activation: "failed",
  conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" }, table] },
  always_actions: [{ type: "chat_reply", mode: "fixed", text: "Hallo" }],
  choices: [{ weight_pct: 60, actions: [alert] }, { weight_pct: 40, actions: [{ type: "ignore", count_as: null }] }] });

describe("Kopie einer Regel", () => {
  it("übernimmt alles Fachliche, aber weder Identität noch Revision, und teilt keine Objekte", () => {
    const before = structuredClone(full);
    const copy = makeRuleCopy(full);
    const original = rulePayload(full);
    delete original.expected_record_id;
    expect(rulePayload(copy)).toEqual({ ...original, name: "Voll (Kopie)", expected_revision: 0 });
    expect(copy).toMatchObject({ id: 0, revision: 0, copy_of: "record-1" });
    expect(copy).not.toHaveProperty("record_id");
    expect(copy).not.toHaveProperty("activation");
    (copy.conditions.all[1]!.value as { people: Array<{ media_ids: number[] }> }).people[0]!.media_ids.push(9);
    copy.choices[0]!.actions.pop();
    copy.always_actions.pop();
    expect(full).toEqual(before);
  });

  it("hält die Längengrenze ein, ohne ein Zeichen zu zerteilen", () => {
    expect(copyName("Raid")).toBe("Raid (Kopie)");
    expect(copyName("x".repeat(80))).toBe("x".repeat(72) + " (Kopie)");
    expect(copyName("x".repeat(71) + "🎉".repeat(4))).toBe("x".repeat(71) + " (Kopie)");
    expect(copyName("x".repeat(71) + "  Ende")).toBe("x".repeat(71) + " (Kopie)");
  });

  it("nennt das Original beim gespeicherten Namen, wenn der Entwurf keinen hat", () => {
    expect(makeRuleCopy(full, { ...full, name: " " }).name).toBe("Voll (Kopie)");
  });
});

const find = <T extends HTMLElement = HTMLButtonElement>(selector: string) => document.querySelector<T>(selector)!;
const nameField = () => find<HTMLTextAreaElement>("#name");
const type = (value: string) => fireEvent.change(nameField(), { target: { value } });
const row = (id: number) => find(`#rules [data-rule-id='${String(id)}']`);
const order = () => [...document.querySelectorAll("#rules .rule-row:not(.draft-row) .rule-title strong")].map((node) => node.textContent);
const duplicate = (id: number) => fireEvent.click(within(row(id)).getByRole("button", { name: "Duplizieren", hidden: true }));
const save = () => fireEvent.click(find("[data-page-save]"));

interface Post { path: string; body: Record<string, unknown> }

/** Ein Server im Speicher, der wie der echte einfügt: unter `after_record_id`, sonst über dem festen Ende. */
async function mount(initial: Rule[], eventType: RuleEventType = "alertwerk.sub") {
  const state = { rules: structuredClone(initial), posts: [] as Post[], hold: null as Promise<void> | null,
    /** Wie der Listenabruf nach einer Ablehnung ausgeht, bis zum nächsten Speichern. */
    onReject: null as "hängt" | "scheitert" | null, list: null as "hängt" | "scheitert" | null };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    if (url.pathname.endsWith("/alerts")) return Response.json({ alerts: [{ id: 3, name: "Alert 3" }] });
    if (/\/media(?:\/trash)?$/u.test(url.pathname)) return Response.json({ media: [] });
    if (url.pathname.endsWith("/users/lookup")) return Response.json({ users: [], missing: [] });
    if (url.pathname.endsWith("/rules/counts")) return Response.json({ counts: {} });
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      state.posts.push({ path: url.pathname, body });
      if (!url.pathname.endsWith("/rules")) return Response.json({ rules: state.rules });
      await state.hold;
      state.list = null;
      const { after_record_id: after, ...content } = body;
      const above = state.rules.findIndex((rule) => rule.record_id === after);
      if (after !== undefined && above < 0) {
        state.list = state.onReject;
        return Response.json({ error: "validation_failed", fields: [{ field: "after_record_id", code: "not_found" }] }, { status: 400 });
      }
      const pinned = state.rules.findIndex((rule) => rule.is_fallback);
      const created = makeRule(50 + state.posts.length, "", { ...content, revision: 1 });
      state.rules.splice(after === undefined ? pinned : above + 1, 0, created);
      state.rules = state.rules.map((rule, position) => ({ ...rule, position }));
      return Response.json(state.rules.find((rule) => rule.id === created.id), { status: 201 });
    }
    const only = url.searchParams.get("event_type");
    if (only && state.list === "hängt") return new Promise<Response>(() => undefined);
    if (only && state.list === "scheitert") return Response.json({ error: "request_failed" }, { status: 500 });
    return Response.json({ rules: state.rules.filter((rule) => !only || rule.event_type === only) });
  }));
  const view = renderDashboard(<><Toasts /><SaveBar activeSection="rules" /><RulesSection channelId="1234" active /></>);
  await vi.waitFor(() => expect(find("[data-open-line='channel.raid']")).not.toBeNull());
  fireEvent.click(find("[data-open-line='channel.raid']"));
  fireEvent.click(find(`[data-rule-tabs] [data-event="${eventType}"]`));
  await vi.waitFor(() => expect(row(initial[0]!.id)).not.toBeNull());
  return Object.assign(state, { client: view.client });
}

const sonst = makeRule(9, "Sonst", { is_fallback: true, conditions: { v: 1, all: [] } });
const three = () => [makeRule(1, "Eins"), makeRule(2, "Zwei"), makeRule(3, "Drei"), sonst];

it("eine gespeicherte Kopie ist keine mehr, auch wenn inzwischen weitergetippt wurde", () => {
  expect(adoptSaved(makeRuleCopy(full), makeRule(51, "Voll (Kopie)"))).toMatchObject({ id: 51, record_id: "record-51", revision: 3 });
  expect(adoptSaved(makeRuleCopy(full), makeRule(51, "Voll (Kopie)"))).not.toHaveProperty("copy_of");
});

describe("„Duplizieren“ im Menü einer Regel", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("steht unter „Bearbeiten“, aber nicht an den festen Zeilen und an übernommenen Regeln", async () => {
    await mount([full, makeRule(2, "Sonst resub", { is_legacy_fallback: true }), sonst]);
    expect([...row(1).querySelectorAll(".float-menu button")].slice(0, 2).map((node) => node.textContent)).toEqual(["Bearbeiten", "Duplizieren"]);
    expect(row(2).querySelector("[data-rule-duplicate]")).toBeNull();
    expect(row(9).querySelector("[data-rule-duplicate]")).toBeNull();
    fireEvent.click(find('[data-rule-tabs] [data-event="channel.subscription.gift"]'));
    await vi.waitFor(() => expect(document.body.textContent).toContain("aus Subs"));
    expect(document.querySelector("[data-rule-duplicate]")).toBeNull();
  });

  it("öffnet eine Kopie, legt erst mit „Speichern“ an und stellt sie direkt unter das Original", async () => {
    const server = await mount(three());
    duplicate(1);
    expect(nameField().value).toBe("Eins (Kopie)");
    expect(find<HTMLInputElement>("#rule-id").value).toBe("");
    expect(find("#rules .draft-row")).toHaveTextContent("Eins (Kopie)");
    expect(server.posts).toEqual([]);
    save();
    await vi.waitFor(() => expect(order()).toEqual(["Eins", "Eins (Kopie)", "Zwei", "Drei", "Sonst"]));
    expect(server.posts).toHaveLength(1);
    expect(server.posts[0]!.body).toMatchObject({ name: "Eins (Kopie)", after_record_id: "record-1", expected_revision: 0 });
    expect(server.posts[0]!.body).not.toHaveProperty("copy_of");
    await vi.waitFor(() => expect(hasDirtyDrafts(getDraftSnapshot())).toBe(false));
    expect(nameField().value).toBe("Eins (Kopie)");
  });

  it("stellt auch eine Kopie mit „Video je Person“ unter das Original, nicht nach vorn", async () => {
    const server = await mount([makeRule(1, "Eins"), makeRule(2, "Videos", { conditions: { v: 1, all: [table] } }), sonst]);
    duplicate(2);
    save();
    await vi.waitFor(() => expect(order()).toEqual(["Eins", "Videos", "Videos (Kopie)", "Sonst"]));
    expect(server.posts.map(({ path }) => path.split("/").at(-1))).toEqual(["rules"]);
    expect(server.posts[0]!.body.conditions).toEqual({ v: 1, all: [table] });
  });

  it("warnt an der gespeicherten Kopie wie sonst, wenn das Original sie verdeckt", async () => {
    await mount([makeRule(1, "Für alle", { conditions: { v: 1, all: [] } }), sonst]);
    duplicate(1);
    save();
    await vi.waitFor(() => expect(order()).toHaveLength(3));
    expect(row(51).querySelector("[data-rule-warning]")).toHaveTextContent("Wird nie erreicht, weil „Für alle“ darüber für alle gilt.");
  });

  it("kopiert den offenen und den beiseitegelegten Entwurf und lässt ihn stehen", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await mount(three());
    fireEvent.click(row(1).querySelector(".rule-info")!);
    type("Eins neu");
    duplicate(1);
    expect(nameField().value).toBe("Eins neu (Kopie)");
    expect(confirm).not.toHaveBeenCalled();
    expect(row(1).querySelector(".draft-mark")).not.toBeNull();
    fireEvent.click(find("[data-page-discard]"));
    fireEvent.click(row(2).querySelector(".rule-info")!);
    duplicate(1);
    expect(nameField().value).toBe("Eins neu (Kopie)");
    fireEvent.click(row(1).querySelector(".rule-info")!);
    expect(nameField().value).toBe("Eins neu");
  });

  it("fragt, bevor sie eine begonnene neue Regel ersetzt", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await mount(three());
    fireEvent.click(find("[data-new-rule]"));
    type("Begonnen");
    duplicate(1);
    expect(confirm).toHaveBeenCalledWith("Den offenen Entwurf der neuen Regel ersetzen?");
    expect(nameField().value).toBe("Begonnen");
    confirm.mockReturnValue(true);
    duplicate(1);
    expect(nameField().value).toBe("Eins (Kopie)");
  });

  it("behält den Platz, auch wenn die Kopie zwischendurch beiseite lag", async () => {
    const server = await mount(three());
    duplicate(2);
    fireEvent.click(row(3).querySelector(".rule-info")!);
    fireEvent.click(find("#rules .draft-row .rule-info"));
    expect(nameField().value).toBe("Zwei (Kopie)");
    save();
    await vi.waitFor(() => expect(order()).toEqual(["Eins", "Zwei", "Zwei (Kopie)", "Drei", "Sonst"]));
    expect(server.posts[0]!.body.after_record_id).toBe("record-2");
  });

  it("behält, was während des Speicherns getippt wird, und zieht Entwürfe darunter an die neue Stelle mit", async () => {
    const server = await mount(three());
    fireEvent.click(row(3).querySelector(".rule-info")!);
    type("Drei neu");
    duplicate(1);
    let release!: () => void;
    server.hold = new Promise((resolve) => { release = resolve; });
    save();
    await vi.waitFor(() => expect(server.posts).toHaveLength(1));
    type("Weitergetippt");
    release();
    await vi.waitFor(() => expect(row(51)).not.toBeNull());
    await vi.waitFor(() => expect(find("[data-page-save]").disabled).toBe(false));
    expect(nameField().value).toBe("Weitergetippt");
    expect(find<HTMLInputElement>("#rule-id").value).toBe("51");
    fireEvent.click(find("[data-page-discard]"));
    expect(nameField().value).toBe("Eins (Kopie)");
    fireEvent.click(row(3).querySelector(".rule-info")!);
    expect(nameField().value).toBe("Drei neu");
    // Zurückgetippt ist nichts mehr offen, obwohl die Regel jetzt eine Stelle tiefer steht.
    type("Drei");
    expect(find("#rule-form")).toHaveAttribute("data-dirty", "false");
  });

  it("wird eine gewöhnliche neue Regel, wenn das Original gelöscht ist, und sagt es, wenn das erst beim Speichern auffällt", async () => {
    const server = await mount(three());
    duplicate(1);
    server.rules = server.rules.filter((rule) => rule.id !== 1);
    save();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Das Original wurde inzwischen gelöscht. Speichere noch einmal"));
    expect(nameField().value).toBe("Eins (Kopie)");
    await vi.waitFor(() => expect(row(1)).toBeNull());
    save();
    await vi.waitFor(() => expect(order()).toEqual(["Zwei", "Drei", "Eins (Kopie)", "Sonst"]));
    expect(server.posts[1]!.body).not.toHaveProperty("after_record_id");
  });

  it.each(["hängt", "scheitert"] as const)("vergisst das gelöschte Original auch, wenn der Listenabruf danach %s", async (outcome) => {
    const server = await mount(three());
    duplicate(1);
    server.rules = server.rules.filter((rule) => rule.id !== 1);
    server.onReject = outcome;
    let release!: () => void;
    server.hold = new Promise((resolve) => { release = resolve; });
    save();
    await vi.waitFor(() => expect(server.posts).toHaveLength(1));
    type("Weitergetippt");
    release();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Das Original wurde inzwischen gelöscht."));
    await vi.waitFor(() => expect(find("[data-page-save]").disabled).toBe(false));
    expect(row(1)).not.toBeNull();
    expect(nameField().value).toBe("Weitergetippt");
    save();
    await vi.waitFor(() => expect(server.posts).toHaveLength(2));
    expect(server.posts[1]!.body).toMatchObject({ name: "Weitergetippt" });
    expect(server.posts[1]!.body).not.toHaveProperty("after_record_id");
  });

  it("vergisst das gelöschte Original auch für einen inzwischen beiseitegelegten Entwurf, mit Tabelle vorn", async () => {
    const server = await mount([makeRule(1, "Eins"), makeRule(2, "Videos", { conditions: { v: 1, all: [table] } }), sonst]);
    duplicate(2);
    server.rules = server.rules.filter((rule) => rule.id !== 2);
    server.onReject = "scheitert";
    let release!: () => void;
    server.hold = new Promise((resolve) => { release = resolve; });
    save();
    await vi.waitFor(() => expect(server.posts).toHaveLength(1));
    fireEvent.click(row(1).querySelector(".rule-info")!);
    release();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Das Original wurde inzwischen gelöscht."));
    fireEvent.click(find("#rules .draft-row .rule-info"));
    await vi.waitFor(() => expect(find("[data-page-save]").disabled).toBe(false));
    save();
    await vi.waitFor(() => expect(server.posts.map(({ path }) => path.split("/").at(-1))).toEqual(["rules", "rules", "reorder"]));
    expect(server.posts[1]!.body).not.toHaveProperty("after_record_id");
  });

  it("beginnt beim Ersetzen eines neuen Entwurfs wieder mit „Als Sub“", async () => {
    vi.stubGlobal("confirm", vi.fn(() => true));
    await mount([makeRule(1, "Eins", { include_gifts: true }), sonst]);
    const asSub = () => testSetting('[data-test-as="sub"]')!.checked;
    fireEvent.click(find("[data-new-rule]"));
    fireEvent.click(find("[data-include-gifts]"));
    fireEvent.click(testSetting('[data-test-as="gift"]')!);
    expect(asSub()).toBe(false);
    duplicate(1);
    expect(asSub()).toBe(true);
  });
});
