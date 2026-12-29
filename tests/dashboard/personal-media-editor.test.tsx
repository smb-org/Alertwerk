import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RulesSection } from "../../src/dashboard/rules/RulesSection";
import { discardDraft } from "../../src/dashboard/shell/drafts";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { clearToast, subscribeToast } from "../../src/dashboard/shell/toast";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { PersonalMediaPerson } from "../../src/shared/personal-media";
import type { Rule, RuleCondition } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";
import { ruleAnswered, testSetting } from "./test-setting";

const personA: PersonalMediaPerson = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [12] };
const personB: PersonalMediaPerson = { user_id: "1002", login: "person_b", display_name: "Person_B", media_ids: [15] };
const userD = { user_id: "1004", login: "person_d", display_name: "Person_D" };
const months: RuleCondition = { field: "ctx.sub_months", op: "gte", value: 12 };
const streak: RuleCondition = { field: "ctx.sub_streak_months", op: "gte", value: 3 };
const table = (...people: PersonalMediaPerson[]): RuleCondition => ({ field: "twitch.user_id", op: "personal_media", value: { people } });

function makeRule(id: number, name: string, all: RuleCondition[], patch: Partial<Rule> = {}): Rule {
  return {
    id, record_id: `record-${String(id)}`, event_type: "alertwerk.sub", position: id - 1, enabled: true, name,
    conditions: { v: 1, all }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
    is_fallback: false, include_gifts: false, always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }],
    needs_remote: false, tts_user_text: null, updated_at: 1, revision: 1, ...patch
  };
}
const fallback = (position: number) => makeRule(50, "Sonst", [], { is_fallback: true, position });

const video = (id: string, patch: Record<string, unknown> = {}) => ({ id, type: "video", name: id, x: 0, y: 0, w: 10, h: 10, z: 1,
  opacity: 1, states: ["normal"], media_id: 12, fit: "cover", audio: true, loop: false, ...patch });
const alert = (id: number, name: string, layers: unknown[], duration = {}) => ({ id, record_id: `alert-${String(id)}`, name, revision: 1,
  doc: { v: 2, volume: 1, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "x", read_user_text: false },
    duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, ...duration }, layers } });
const alerts = [alert(3, "Sub-Alerts", [video("Hauptvideo")]), alert(4, "Nur Text", []),
  alert(5, "Stummfilm", [video("Leise", { audio: false }), video("Klein", { audio: false, w: 5 })], { mode: "fixed", max_ms: 8_000 })];

interface Call { method: string; path: string; search: URLSearchParams; body: Record<string, unknown> }
let rules: Rule[];
let raids: Rule[];
let calls: Call[];
/** Antwortet vor dem nachgestellten Server; `undefined` lässt ihn antworten. */
let own: (call: Call) => Response | Promise<Response> | undefined;

const conflict = (revision: number) => Response.json({ error: "revision_conflict", revision }, { status: 409 });
const invalid = (field: string, code: string) =>
  Response.json({ error: "validation_failed", fields: [{ field, code }] }, { status: 400 });
const pinned = (rule: Rule) => rule.is_fallback || rule.is_legacy_fallback === true;

/** Regeln mit Revision und Identität wie im Server, damit ein veralteter Stand auch hier scheitert. */
function serve({ method, path, search, body }: Call): Response {
  const { expected_revision, expected_record_id, ...patch } = body;
  if (path === "/rules/counts") return Response.json({ counts: {} });
  if (path === "/rules/reorder") return reorder(body);
  if (path === "/rules" && method === "POST") {
    const at = rules.findIndex(pinned);
    const created = makeRule(90, "", [], { ...patch as Partial<Rule>, record_id: "record-90" });
    const end = at < 0 ? rules.length : at;
    rules = [...rules.slice(0, end), created, ...rules.slice(end)].map((rule, position) => ({ ...rule, position }));
    return Response.json(rules.find((rule) => rule.id === 90), { status: 201 });
  }
  if (method === "PUT") {
    const rule = rules.find((item) => path === `/rules/${String(item.id)}`)!;
    if (expected_revision !== rule.revision || expected_record_id !== rule.record_id) return conflict(rule.revision);
    const next = { ...rule, ...patch, revision: rule.revision + 1 };
    rules = rules.map((item) => item.id === rule.id ? next : item);
    return Response.json(next);
  }
  if (path === "/rules") {
    const type = search.get("event_type");
    return Response.json({ rules: type === null ? [...raids, ...rules] : type === "alertwerk.sub" ? rules : type === "channel.raid" ? raids : [] });
  }
  if (path === "/alerts") return Response.json({ alerts });
  if (path === "/media/trash") return Response.json({ media: [] });
  if (path === "/media") return Response.json({ media: [[12, "a-1.mp4"], [15, "b-1.mp4"]].map(([id, name]) =>
    ({ id, name, kind: "video", url: `/m/${String(id)}`, duration_ms: 4_000 })) });
  if (path === "/users/lookup") return search.has("ids") ? Response.json({ error: "helix_unavailable" }, { status: 502 })
    : Response.json({ users: [userD], not_found: [] });
  if (path.endsWith("/preview")) return Response.json({ matched: true, conditions: [], text: "geprüft" });
  return Response.json({});
}

function reorder(body: Record<string, unknown>): Response {
  const ids = body.ids as number[];
  const revisions = body.expected_revisions as Record<string, number>;
  const records = body.expected_record_ids as Record<string, string>;
  const movable = rules.filter((rule) => !pinned(rule));
  if (ids.length !== movable.length || movable.some((rule) => !ids.includes(rule.id))) return invalid("ids", "order_mismatch");
  const stale = rules.find((rule) => revisions[String(rule.id)] !== rule.revision || records[String(rule.id)] !== rule.record_id);
  if (stale) return conflict(stale.revision);
  sortRules(ids);
  return Response.json({ rules });
}
function sortRules(ids: number[]): void {
  rules = [...ids.map((id) => rules.find((rule) => rule.id === id)!), ...rules.filter(pinned)].map((rule, position) =>
    rule.position === position ? rule : { ...rule, position, revision: rule.revision + 1 });
}

beforeEach(() => {
  rules = [];
  raids = [];
  calls = [];
  own = () => undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const call: Call = { method: init.method ?? "GET", path: url.pathname.replace("/api/c/1234", ""), search: url.searchParams,
      body: init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} };
    calls.push(call);
    return own(call) ?? serve(call);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const find = <T extends HTMLElement = HTMLButtonElement>(selector: string) => document.querySelector<T>(selector)!;
const name = () => find<HTMLTextAreaElement>("#name");
const typeName = (value: string) => fireEvent.change(name(), { target: { value } });
const select = (id: number) => fireEvent.click(find(`#rules [data-rule-id='${String(id)}'] .rule-info`));
const save = () => find("[data-page-save]");
const discard = () => fireEvent.click(find("[data-page-discard]"));
const toastText = () => document.querySelector("[data-toast]")?.textContent ?? "";
const button = (label: string) => screen.getByRole("button", { name: label });
const toggle = (rule: string) => screen.getByRole("switch", { name: `Regel ${rule} deaktivieren` });
const testPerson = () => testSetting<HTMLSelectElement>("[data-test-person]")!;
const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Twitch-Name" });
const sent = (method: string, path: string) => calls.filter((call) => call.method === method && call.path === path);
const conditionsOf = (call: Call | undefined) => (call!.body.conditions as Rule["conditions"]).all;
const tick = () => new Promise((done) => setTimeout(done, 0));
const lostAll = "Ohne Tabelle greift diese Regel nach dem Speichern für alle Subs, nicht mehr nur für die eingetragenen Personen.";

async function open(list: Rule[], live = false): Promise<void> {
  rules = list;
  renderDashboard(<>{live && <LiveAsk channelId="1234" channelName="Beispielkanal" />}<Toasts /><SaveBar activeSection="rules" /><RulesSection channelId="1234" active /></>);
  await vi.waitFor(() => expect(find("[data-open-line='alertwerk.sub']")).not.toBeNull());
  fireEvent.click(find("[data-open-line='alertwerk.sub']"));
  await vi.waitFor(() => expect(document.querySelectorAll("#rules [data-rule-id]")).toHaveLength(list.length));
  // Auch die Mediathek ist dann da, wenn eine Regel sie braucht.
  await act(tick);
}

function useTemplate(): void {
  fireEvent.click(find("[data-rule-template]"));
  fireEvent.click(find("[data-template-kind='Persönliche Videos']"));
}

function enter(login: string): void {
  fireEvent.change(field(), { target: { value: login } });
  fireEvent.keyDown(field(), { key: "Enter" });
}

async function pick(person: string, video: string): Promise<void> {
  const picker = await screen.findByRole("dialog", { name: `Videos für ${person}` });
  fireEvent.click(await within(picker).findByRole("checkbox", { name: video }));
  fireEvent.click(within(picker).getByRole("button", { name: "Übernehmen" }));
}

async function saveRule(): Promise<void> {
  await vi.waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  await vi.waitFor(() => expect(find("[data-page-save-state]").textContent).toBe("Alle Änderungen gespeichert"));
}

/** Hält eine Antwort zurück. `open` gibt sie frei, ohne dass React dazwischen zeichnet. */
function gate(matches: (call: Call) => boolean): { open: (response?: Response) => void; asked: () => boolean } {
  let open!: (response?: Response) => void;
  let asked = false;
  const waiting = new Promise<Response | undefined>((resolve) => { open = resolve; });
  own = (call) => {
    if (asked || !matches(call)) return undefined;
    asked = true;
    return waiting.then((response) => response ?? serve(call));
  };
  return { open, asked: () => asked };
}
const nameLookup = (call: Call) => call.path === "/users/lookup" && call.search.has("login");
const foundD = () => Response.json({ users: [userD], not_found: [] });

describe("Anlegen mit Tabelle", () => {
  it("legt aus der Vorlage an und stellt die Regel mit genau einem Umsortieren nach vorn", async () => {
    await open([makeRule(1, "Ab 12 Monaten", [months]), makeRule(2, "Lange dabei", [streak]),
      makeRule(3, "Alle Verlängerungen", [months], { is_legacy_fallback: true }), fallback(3)]);
    useTemplate();
    expect(find("[data-personal-media]").previousElementSibling).toBe(find("#wann"));
    expect(find("[data-personal-media]").nextElementSibling).toBe(find("#was"));
    enter("person_d");
    await pick("Person_D", "a-1.mp4");
    await saveRule();

    expect(sent("POST", "/rules")).toHaveLength(1);
    expect(conditionsOf(sent("POST", "/rules")[0])).toEqual([table({ ...userD, media_ids: [12] })]);
    expect(sent("POST", "/rules/reorder").map((call) => call.body)).toEqual([{
      event_type: "alertwerk.sub", ids: [90, 1, 2],
      expected_revisions: { 1: 1, 2: 1, 3: 1, 50: 1, 90: 1 },
      expected_record_ids: { 1: "record-1", 2: "record-2", 3: "record-3", 50: "record-50", 90: "record-90" }
    }]);
    expect(toastText()).toBe("Regel gespeichert.");
    expect(find("#rules [data-rule-id]").dataset.ruleId).toBe("90");
  });

  it("schickt danach die Revisionen aus dem Umsortieren, für die neue Regel und für einen beiseitegelegten Entwurf", async () => {
    await open([makeRule(1, "Ab 12 Monaten", [months]), fallback(1)]);
    select(1);
    typeName("Ab einem Jahr");
    useTemplate();
    enter("person_d");
    await pick("Person_D", "a-1.mp4");
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(toastText()).toBe("Regel gespeichert."));
    expect(rules.map((rule) => [rule.id, rule.revision])).toEqual([[90, 2], [1, 2], [50, 1]]);

    typeName("Meine Leute");
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(sent("PUT", "/rules/90")).toHaveLength(1));
    expect(sent("PUT", "/rules/90")[0]!.body.expected_revision).toBe(2);

    await vi.waitFor(() => expect(rules[0]!.name).toBe("Meine Leute"));
    select(1);
    expect(name().value).toBe("Ab einem Jahr");
    await saveRule();
    expect(sent("PUT", "/rules/1")[0]!.body.expected_revision).toBe(2);
    expect(rules[1]!.name).toBe("Ab einem Jahr");
  });

  it("zieht auch den Entwurf nach, der während des Umsortierens im Editor steht", async () => {
    await open([makeRule(1, "Ab 12 Monaten", [months]), fallback(1)]);
    useTemplate();
    const sorting = gate((call) => call.path === "/rules/reorder");
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(sorting.asked()).toBe(true));
    select(1);
    typeName("Ab einem Jahr");
    await act(async () => { sorting.open(); await tick(); });
    await vi.waitFor(() => expect(toastText()).toBe("Regel gespeichert."));
    expect(name().value).toBe("Ab einem Jahr");
    await saveRule();
    expect(sent("PUT", "/rules/1")[0]!.body.expected_revision).toBe(2);
  });

  it("bleibt dieselbe Regel, wenn noch vor dem Zeichnen weitergetippt wird", async () => {
    await open([makeRule(1, "Ab 12 Monaten", [months]), fallback(1)]);
    useTemplate();
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    // Die Meldung kommt, bevor React den neuen Stand zeichnet.
    const stop = subscribeToast(() => { stop(); typeName("Meine Leute"); });
    fireEvent.click(save());
    await vi.waitFor(() => expect(name().value).toBe("Meine Leute"));
    await saveRule();
    expect(sent("POST", "/rules")).toHaveLength(1);
    expect(sent("PUT", "/rules/90")[0]!.body).toMatchObject({ name: "Meine Leute", expected_revision: 2, expected_record_id: "record-90" });
  });

  const stillBelow = "Regel gespeichert. Sie steht noch unten: Zieh sie nach oben, damit sie zuerst geprüft wird.";

  it.each([
    ["Serverfehler", () => Response.json({ error: "internal_error" }, { status: 500 })],
    ["keine Verbindung", () => Promise.reject(new TypeError("offline"))]
  ])("behält die Regel, wenn nur das Umsortieren scheitert: %s", async (_name, fail) => {
    await open([makeRule(1, "Ab 12 Monaten", [months]), fallback(1)]);
    useTemplate();
    own = (call) => call.path === "/rules/reorder" ? fail() : undefined;
    await saveRule();
    expect(toastText()).toBe(stillBelow);
    expect(sent("POST", "/rules/reorder")).toHaveLength(1);
    expect([...document.querySelectorAll<HTMLElement>("#rules [data-rule-id]")].map((row) => row.dataset.ruleId)).toEqual(["1", "90", "50"]);
    typeName("Meine Leute");
    await saveRule();
    expect(rules.find((rule) => rule.id === 90)!.name).toBe("Meine Leute");
  });

  it("überschreibt eine gleichzeitig geänderte Reihenfolge nicht und zeigt sie", async () => {
    await open([makeRule(1, "Eins", [months]), makeRule(2, "Zwei", [streak]), fallback(2)]);
    useTemplate();
    own = (call) => {
      if (call.path === "/rules/reorder") sortRules([2, 1, 90]);
      return undefined;
    };
    await saveRule();
    expect(toastText()).toBe(stillBelow);
    expect(sent("POST", "/rules/reorder")).toHaveLength(1);
    expect(rules.map((rule) => rule.id)).toEqual([2, 1, 90, 50]);
    expect([...document.querySelectorAll<HTMLElement>("#rules [data-rule-id]")].map((row) => row.dataset.ruleId)).toEqual(["2", "1", "90", "50"]);
    own = () => undefined;
    select(1);
    typeName("Eins neu");
    await saveRule();
    expect(rules[1]!.name).toBe("Eins neu");
  });

  const formDirty = () => find("#rule-form").dataset.dirty;
  const rename = async (value: string, id: number) => {
    typeName(value);
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(rules.find((rule) => rule.id === id)!.name).toBe(value));
    await vi.waitFor(() => expect(formDirty()).toBe("false"));
  };
  /** Regel 1 mit offenem Entwurf; die Vorlage danach legt ihn beiseite. */
  async function openWithDraft(): Promise<void> {
    await open([makeRule(1, "Eins", [months]), makeRule(2, "Zwei", [streak]), fallback(2)]);
    select(1);
    typeName("Eins neu");
  }
  const create = async () => {
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(toastText()).toMatch(/^Regel gespeichert\./u));
    await act(tick);
  };
  const conflictOnSave = async () => {
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(toastText()).toContain("Konflikt:"));
  };

  it.each<[string, () => Response | undefined, number[], string]>([
    ["Antwort verloren", () => { sortRules([90, 1, 2]); return Response.json({ error: "internal_error" }, { status: 500 }); },
      [90, 1, 2, 50], "Regel gespeichert."],
    ["jemand sortiert gleichzeitig", () => { sortRules([2, 90, 1]); return undefined; }, [2, 90, 1, 50], stillBelow]
  ])("lässt nach gescheitertem Umsortieren alles weiter speichern: %s", async (_name, sorting, order, text) => {
    await openWithDraft();
    useTemplate();
    own = (call) => call.path === "/rules/reorder" ? sorting() : undefined;
    await create();
    expect(toastText()).toBe(text);
    expect(rules.map((rule) => rule.id)).toEqual(order);
    expect(name().value).toBe("Persönliche Videos");
    expect(formDirty()).toBe("false");
    await rename("Meine Leute", 90);
    select(1);
    expect(name().value).toBe("Eins neu");
    await rename("Eins neu", 1);
    expect(sent("POST", "/rules/reorder")).toHaveLength(1);
  });

  it("lässt alles weiter speichern, wenn die Regel schon vorn steht, bevor die Liste kommt", async () => {
    await openWithDraft();
    useTemplate();
    own = (call) => {
      if (call.method === "GET" && call.path === "/rules" && rules[0]!.id === 1 && rules.some((rule) => rule.id === 90)) sortRules([90, 1, 2]);
      return undefined;
    };
    await create();
    expect(toastText()).toBe("Regel gespeichert.");
    expect(sent("POST", "/rules/reorder")).toHaveLength(0);
    expect(formDirty()).toBe("false");
    await rename("Meine Leute", 90);
    select(1);
    await rename("Eins neu", 1);
  });

  it("meldet eine fremde Änderung am Inhalt weiter als Konflikt, für den beiseitegelegten Entwurf", async () => {
    await openWithDraft();
    useTemplate();
    own = (call) => {
      if (call.path === "/rules/reorder") {
        rules = rules.map((rule) => rule.id === 1 ? { ...rule, cooldown_s: 60, revision: rule.revision + 1 } : rule);
        sortRules([2, 90, 1]);
      }
      return undefined;
    };
    await create();
    select(1);
    expect(name().value).toBe("Eins neu");
    await conflictOnSave();
    expect(rules.find((rule) => rule.id === 1)).toMatchObject({ name: "Eins", cooldown_s: 60 });
  });

  it.each([["im Editor", false], ["nach einem Regelwechsel", true]])(
    "überschreibt mit einer Eingabe während des Anlegens keine fremde Änderung an der neuen Regel: %s", async (_name, leave) => {
      await open([makeRule(1, "Eins", [months]), fallback(1)]);
      useTemplate();
      const sorting = gate((call) => call.path === "/rules/reorder");
      await vi.waitFor(() => expect(save().disabled).toBe(false));
      fireEvent.click(save());
      await vi.waitFor(() => expect(sorting.asked()).toBe(true));
      typeName("Meine Leute");
      if (leave) select(1);
      rules = rules.map((rule) => rule.id === 90 ? { ...rule, cooldown_s: 60, revision: rule.revision + 1 } : rule);
      await act(async () => { sorting.open(); await tick(); });
      await vi.waitFor(() => expect(toastText()).toBe(stillBelow));
      if (leave) select(90);
      expect(name().value).toBe("Meine Leute");
      await conflictOnSave();
      expect(rules.find((rule) => rule.id === 90)).toMatchObject({ name: "Persönliche Videos", cooldown_s: 60 });
    });

  it("sendet nichts und behält den Entwurf, wenn die Rückfrage bei laufendem Stream abgebrochen wird", async () => {
    own = (call) => call.path === "/status" ? Response.json({ live_since: Date.now() - 60_000 }) : undefined;
    await open([makeRule(1, "Eins", [months]), fallback(1)], true);
    useTemplate();
    enter("person_d");
    await pick("Person_D", "a-1.mp4");
    typeName("Meine Leute");
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    expect(await screen.findByRole("heading", { name: "Stream läuft gerade" })).toBeInTheDocument();
    await act(async () => { fireEvent.click(find("[data-live-cancel]")); await tick(); });
    expect(screen.queryByRole("heading", { name: "Stream läuft gerade" })).toBeNull();
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(name().value).toBe("Meine Leute");
    expect(button("Videos für Person_D wählen").closest("li")).toHaveTextContent("a-1.mp4");
    expect(formDirty()).toBe("true");
    expect(save().disabled).toBe(false);
    expect(toastText()).toBe("");

    fireEvent.click(save());
    await vi.waitFor(() => expect(find("[data-live-confirm]").disabled).toBe(false));
    fireEvent.click(find("[data-live-confirm]"));
    await vi.waitFor(() => expect(toastText()).toBe("Regel gespeichert."));
    expect(conditionsOf(sent("POST", "/rules")[0])).toEqual([table({ ...userD, media_ids: [12] })]);
    expect(rules[0]).toMatchObject({ id: 90, name: "Meine Leute" });
  });

  it("sortiert nicht um, wenn es nichts umzusortieren gibt oder die Regel schon da war", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)]), fallback(1)]);
    select(1);
    typeName("Umbenannt");
    await saveRule();
    fireEvent.click(find("[data-new-rule]"));
    typeName("Ohne Tabelle");
    await saveRule();
    expect(sent("POST", "/rules")).toHaveLength(1);
    expect(sent("POST", "/rules/reorder")).toHaveLength(0);
  });

  it("sortiert nicht um, wenn nur „Sonst“ da ist", async () => {
    await open([fallback(0)]);
    useTemplate();
    await saveRule();
    expect(toastText()).toBe("Regel gespeichert.");
    expect(sent("POST", "/rules/reorder")).toHaveLength(0);
  });
});

describe("Tabelle behalten", () => {
  const stored = () => makeRule(1, "Persönlich", [months, table(personA, personB), streak]);

  it("schickt Tabelle und unbekannte Bedingungen unverändert zurück, wenn nur der Name anders ist", async () => {
    const unknown = { field: "ctx.later", op: "eq", value: { deep: [1] } } as unknown as RuleCondition;
    const extra = { ...table(personA), value: { people: [{ ...personA, note: "bleibt" }], version: 2 } };
    await open([makeRule(1, "Persönlich", [unknown, extra])]);
    typeName("Umbenannt");
    await saveRule();
    expect(conditionsOf(sent("PUT", "/rules/1")[0])).toEqual([unknown, extra]);
  });

  it("zeigt sie nicht unter den Bedingungen und trifft beim Bearbeiten und Entfernen dahinter die richtige", async () => {
    await open([stored()]);
    expect(document.querySelectorAll("#conditions .bench-cond")).toHaveLength(2);
    expect(find("#conditions").textContent).not.toContain("Video je Person");
    expect(document.querySelectorAll("#conditions .bench-and")).toHaveLength(1);
    expect(document.querySelector("[data-server-condition]")).toBeNull();
    fireEvent.change(within(find("#conditions")).getAllByRole("spinbutton", { name: "Wert", hidden: true })[1]!, { target: { value: "5" } });
    fireEvent.click(within(find("#conditions")).getAllByRole("button", { name: "Bedingung entfernen", hidden: true })[0]!);
    await saveRule();
    expect(conditionsOf(sent("PUT", "/rules/1")[0])).toEqual([table(personA, personB), { ...streak, value: 5 }]);

    fireEvent.click(within(find("#conditions")).getByRole("button", { name: "Bedingung entfernen", hidden: true }));
    expect(find("#wann .satz-fixed").textContent).toBe("Ohne weitere Bedingung.");
    await saveRule();
    expect(conditionsOf(sent("PUT", "/rules/1")[1])).toEqual([table(personA, personB)]);
  });

  it("sagt nur ohne Tabelle, dass die Regel immer greift", async () => {
    await open([makeRule(1, "Persönlich", [table()])]);
    const sentence = () => find("#wann .satz-fixed").textContent;
    expect(sentence()).toBe("Ohne weitere Bedingung.");
    fireEvent.click(button("Tabelle entfernen"));
    expect(sentence()).toMatch(/^Immer bei .+, ohne weitere Bedingung\.$/u);
  });

  it("lässt eine offene Bedingung offen, wenn davor die leere Tabelle verschwindet", async () => {
    const details = () => [...document.querySelectorAll<HTMLDetailsElement>("#conditions details")];
    await open([makeRule(1, "Persönlich", [table(), months, streak])]);
    details()[1]!.open = true;
    fireEvent.click(button("Tabelle entfernen"));
    expect(details().map((item) => item.open)).toEqual([false, true]);
    discard();
    // Eine eben angehängte steht von selbst offen.
    details()[1]!.open = false;
    fireEvent.click(find("#add-condition"));
    fireEvent.click(button("Tabelle entfernen"));
    expect(details().map((item) => item.open)).toEqual([false, false, true]);
  });

  it("zählt sie bei „+ Bedingung“ mit", async () => {
    const twelve = Array.from({ length: 12 }, () => months);
    await open([makeRule(1, "Voll", [...twelve, table(personA)]), makeRule(2, "Platz", twelve)]);
    select(1);
    expect(find("#add-condition").disabled).toBe(true);
    select(2);
    expect(find("#add-condition").disabled).toBe(false);
    fireEvent.click(find("#add-condition"));
    expect(button("+ Video je Person")).toBeDisabled();
  });

  it("warnt vor dem Speichern, wenn die Tabelle entfernt ist, und bringt sie mit „Verwerfen“ zurück", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    const removeTable = () => {
      fireEvent.click(button("Person_A entfernen"));
      expect(screen.queryByText(lostAll)).toBeNull();
      fireEvent.click(button("Tabelle entfernen"));
      expect(screen.getByText(lostAll)).toBeInTheDocument();
    };
    removeTable();
    discard();
    expect(button("Videos für Person_A wählen")).toBeInTheDocument();
    expect(screen.queryByText(lostAll)).toBeNull();

    removeTable();
    await saveRule();
    expect(conditionsOf(sent("PUT", "/rules/1")[0])).toEqual([]);
    expect(screen.queryByText(lostAll)).toBeNull();
    expect(button("+ Video je Person")).toBeInTheDocument();
  });

  it("legt den Entwurf beim Regelwechsel samt Zeile ohne Video beiseite und schließt den Dialog", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)]), makeRule(2, "Zwei", [table(personB)])]);
    enter("person_d");
    await screen.findByRole("dialog", { name: "Videos für Person_D" });
    select(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button("Videos für Person_B wählen")).toBeInTheDocument();
    select(1);
    expect(button("Video wählen für Person_D")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Eine Zeile ohne Video sperrt das Speichern.
    expect(save().disabled).toBe(true);
    fireEvent.click(button("Person_D entfernen"));
    typeName("Umbenannt");
    expect(save().disabled).toBe(false);
  });
});

describe("Verspätete Antwort von Twitch", () => {
  const answer = async (open: (response?: Response) => void) => { await act(async () => { open(foundD()); await tick(); }); };
  const noRow = () => {
    expect(document.body.textContent).not.toContain("Person_D");
    expect(screen.queryByRole("dialog")).toBeNull();
  };

  it("ändert nach „Verwerfen“ nichts", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    typeName("Umbenannt");
    const asked = gate(nameLookup);
    enter("person_d");
    discard();
    await answer(asked.open);
    noRow();
    expect(name().value).toBe("Persönlich");
    expect(save().disabled).toBe(true);
  });

  it("nimmt aus einem verworfenen Stand auch vor dem Zeichnen nichts mehr an", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    typeName("Umbenannt");
    act(() => {
      discardDraft("rules");
      button("Person_A entfernen").click();
    });
    expect(name().value).toBe("Persönlich");
    expect(button("Videos für Person_A wählen")).toBeInTheDocument();
    expect(save().disabled).toBe(true);
  });

  it("ändert nach dem Anlegen nichts", async () => {
    await open([fallback(0)]);
    useTemplate();
    const asked = gate(nameLookup);
    enter("person_d");
    await saveRule();
    await answer(asked.open);
    noRow();
    expect(find("[data-page-save-state]").textContent).toBe("Alle Änderungen gespeichert");
  });

  it("trägt die Person nach dem Speichern derselben Regel ein, als neue Änderung", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    typeName("Umbenannt");
    const asked = gate(nameLookup);
    enter("person_d");
    await saveRule();
    expect(field().value).toBe("person_d");
    await answer(asked.open);
    await pick("Person_D", "b-1.mp4");
    expect(rules[0]).toMatchObject({ name: "Umbenannt", revision: 2 });
    expect(find("[data-page-save-state]").textContent).toBe("Ungespeichert: Umbenannt");
    await saveRule();
    expect(rules[0]).toMatchObject({ name: "Umbenannt", revision: 3 });
    expect(rules[0]!.conditions.all).toEqual([table(personA, { ...userD, media_ids: [15] })]);
  });

  it("ändert nach einer zweiten Vorlage derselben Linie nichts", async () => {
    vi.stubGlobal("confirm", () => true);
    window.confirm = () => true;
    await open([fallback(0)]);
    useTemplate();
    const asked = gate(nameLookup);
    enter("person_d");
    useTemplate();
    await answer(asked.open);
    noRow();
    expect(screen.getByText("Noch keine Person eingetragen. Die Regel greift nie.")).toBeInTheDocument();
  });

  it("trifft keine andere Regel, auch wenn die Auswahl von selbst wechselt", async () => {
    await open([makeRule(1, "Eins", [table(personA)]), makeRule(2, "Zwei", [table(personB)])]);
    const asked = gate(nameLookup);
    enter("person_d");
    select(2);
    await answer(asked.open);
    noRow();

    const again = gate(nameLookup);
    enter("person_d");
    vi.stubGlobal("confirm", () => true);
    window.confirm = () => true;
    const lookup = own;
    own = (call) => {
      if (call.method !== "DELETE") return lookup(call);
      rules = rules.filter((rule) => rule.id !== 2);
      return new Response(null, { status: 204 });
    };
    fireEvent.click([...document.querySelectorAll("#rules [data-rule-id='2'] .rule-menu button")].find((item) => item.textContent === "Löschen")!);
    await vi.waitFor(() => expect(name().value).toBe("Eins"));
    await answer(again.open);
    noRow();
  });

  it("verliert weder die neue Person noch eine Eingabe, die im selben Takt kommt", async () => {
    await open([makeRule(1, "Persönlich", [table(personA), months])]);
    const asked = gate(nameLookup);
    enter("person_d");
    await act(async () => {
      asked.open(foundD());
      await tick();
      typeName("Im selben Takt");
      fireEvent.change(within(find("#conditions")).getByRole("spinbutton", { name: "Wert", hidden: true }), { target: { value: "24" } });
    });
    await pick("Person_D", "b-1.mp4");
    await saveRule();
    expect(sent("PUT", "/rules/1")[0]!.body.name).toBe("Im selben Takt");
    expect(conditionsOf(sent("PUT", "/rules/1")[0])).toEqual([table(personA, { ...userD, media_ids: [15] }), { ...months, value: 24 }]);
  });
});

describe("Speichern", () => {
  /** Startet das Speichern und hält die Antwort zurück; `finish` lässt es zu Ende laufen. */
  async function startSaving(): Promise<{ finish: () => Promise<void> }> {
    const saving = gate((call) => call.method === "PUT");
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(saving.asked()).toBe(true));
    return { finish: async () => {
      await act(async () => { saving.open(); await tick(); });
      await vi.waitFor(() => expect(toastText()).toBe("Regel gespeichert."));
      await act(tick);
    } };
  }
  const unsaved = () => find("[data-page-save-state]").textContent;

  it("lässt einen getippten Namen stehen", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    typeName("Umbenannt");
    const saving = await startSaving();
    fireEvent.change(field(), { target: { value: "person_d" } });
    await saving.finish();
    expect(field().value).toBe("person_d");
    expect(unsaved()).toBe("Alle Änderungen gespeichert");
  });

  it("lässt die offene Videoauswahl offen und speichert ihre Wahl danach ohne Konflikt", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    typeName("Umbenannt");
    const saving = await startSaving();
    enter("person_d");
    const picker = await screen.findByRole("dialog", { name: "Videos für Person_D" });
    fireEvent.click(await within(picker).findByRole("checkbox", { name: "b-1.mp4" }));
    await saving.finish();
    expect(within(screen.getByRole("dialog", { name: "Videos für Person_D" })).getByRole("checkbox", { name: "b-1.mp4" })).toBeChecked();
    fireEvent.click(within(picker).getByRole("button", { name: "Übernehmen" }));
    expect(unsaved()).toBe("Ungespeichert: Umbenannt");
    await saveRule();
    expect(sent("PUT", "/rules/1").map((call) => call.body.expected_revision)).toEqual([1, 2]);
    expect(rules[0]!.conditions.all).toEqual([table(personA, { ...userD, media_ids: [15] })]);
  });

  it("behält auch eine Eingabe, die während des Speicherns zum alten Stand zurückführt", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    enter("person_d");
    await pick("Person_D", "b-1.mp4");
    const saving = await startSaving();
    fireEvent.click(button("Person_D entfernen"));
    // Die neue Liste ist gezeichnet, bevor das Speichern fertig ist.
    own = (call) => call.path === "/rules/counts"
      ? new Promise((done) => { setTimeout(() => done(Response.json({ counts: {} })), 30); }) : undefined;
    await saving.finish();
    expect(rules[0]!.conditions.all).toEqual([table(personA, { ...userD, media_ids: [15] })]);
    expect(screen.queryByRole("button", { name: "Videos für Person_D wählen" })).toBeNull();
    expect(unsaved()).toBe("Ungespeichert: Persönlich");
    await saveRule();
    expect(sent("PUT", "/rules/1").map((call) => call.body.expected_revision)).toEqual([1, 2]);
    expect(rules[0]!.conditions.all).toEqual([table(personA)]);
  });

  it("frischt Namen nur für die Anzeige auf und speichert sie beim nächsten Mal mit", async () => {
    own = (call) => call.search.get("ids") === "1001"
      ? Response.json({ users: [{ user_id: "1001", login: "person_neu", display_name: "Person_Neu" }], not_found: [] }) : undefined;
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    await vi.waitFor(() => expect(button("Videos für Person_Neu wählen")).toBeInTheDocument());
    expect(find("[data-page-save-state]").textContent).toBe("Alle Änderungen gespeichert");
    typeName("Umbenannt");
    await saveRule();
    expect(conditionsOf(sent("PUT", "/rules/1")[0])).toEqual([table({ ...personA, login: "person_neu", display_name: "Person_Neu" })]);
  });

  const tooLarge = "Die Regel ist zu groß. Verteile die Personen auf zwei Regeln.";
  const videoGone = "Ein Video in „Video je Person“ fehlt. Öffne die Regel und wähle es ab oder hol es zurück.";

  it.each([
    ["zu groß", () => Response.json({ error: "body_too_large" }, { status: 413 }), tooLarge],
    ["Video fehlt", () => invalid("conditions.all[0].value.people[0].media_ids[0]", "media_reference"), videoGone],
    ["kein Video", () => invalid("conditions.all[0].value.people[0].media_ids[0]", "media_kind"), videoGone]
  ])("sagt beim Speichern und am Schalter, woran es liegt: %s", async (_name, refuse, text) => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    own = (call) => call.method === "PUT" ? refuse() : undefined;
    fireEvent.click(toggle("Persönlich"));
    await vi.waitFor(() => expect(toastText()).toBe(text));
    typeName("Umbenannt");
    act(clearToast);
    expect(toastText()).toBe("");
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(sent("PUT", "/rules/1")).toHaveLength(2));
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    expect(toastText()).toBe(text);
  });

  it("lässt andere Ablehnungen und den Konflikt, wie sie waren", async () => {
    await open([makeRule(1, "Ohne", [months])]);
    own = (call) => call.method === "PUT" ? Response.json({ error: "body_too_large" }, { status: 413 }) : undefined;
    fireEvent.click(toggle("Ohne"));
    await vi.waitFor(() => expect(toastText()).toBe("Die Änderung konnte nicht gespeichert werden."));
    own = () => undefined;
    rules = [{ ...rules[0]!, revision: 7 }];
    typeName("Umbenannt");
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await vi.waitFor(() => expect(toastText()).toContain("Konflikt: Die Regeln wurde zwischenzeitlich geändert."));
    expect(button("Neu laden")).toBeInTheDocument();
  });
});

describe("Hinweise im Editor", () => {
  const notes = (at: number) => [...document.querySelectorAll("[data-choice-row]")[at]!.querySelectorAll("[data-personal-note]")]
    .map((note) => note.textContent);
  const choices = (...actions: Rule["choices"][number]["actions"][number][]): Partial<Rule> =>
    ({ choices: actions.map((action) => ({ weight_pct: 100 / actions.length, actions: [action] })) });
  const topfi = { type: "topfi", fallback_alert_id: 4, after_busy: "fallback" } as const;
  const noLayer = "„Nur Text“ hat keine Video-Ebene. Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.";
  const pause = "In der Pause läuft für diese Personen nichts, auch nicht die nächste Regel.";
  const gifts = "Verschenkt eine dieser Personen Subs, läuft ihr Video.";
  const silent = "Diese Regel spielt keinen Alert. Die Videos laufen nicht.";

  it("stehen je Variante unter ihrem Alert, dazu Topfi, Pause und Geschenke", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)], { cooldown_s: 60, include_gifts: true,
      ...choices({ type: "alert", alert_id: 3 }, { type: "alert", alert_id: 5 }, topfi, { type: "ignore", count_as: null }) })]);
    await vi.waitFor(() => expect(notes(0)).toEqual(["Das Video der Person läuft statt „a-1.mp4“."]));
    expect(notes(1)).toEqual(["Das Video der Person läuft statt des Videos der Ebene „Leise“.",
      "Die Ebene „Leise“ ist stumm. Das Video der Person läuft ohne Ton.",
      "„Stummfilm“ läuft fest 8 s. Längere Videos werden abgeschnitten."]);
    expect(notes(2)).toEqual(["Übernimmt Topfi, läuft kein persönliches Video.", noLayer]);
    expect(notes(3)).toEqual([]);
    expect(within(find("#pause")).getByText(pause)).toBeInTheDocument();
    expect(within(find("[data-gift-rule]")).getByText(gifts)).toBeInTheDocument();
    expect(screen.queryByText(silent)).toBeNull();
    // Dieselbe Warnung steht an der Regelzeile.
    expect(find("#rules [data-table-warning]").textContent!.trim()).toBe(noLayer);

    fireEvent.click(find("[data-pause='0']"));
    fireEvent.click(find("[data-include-gifts]"));
    expect(screen.queryByText(pause)).toBeNull();
    expect(screen.queryByText(gifts)).toBeNull();
  });

  it("sagt, wenn die Regel gar keinen Alert spielt", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)], choices({ type: "ignore", count_as: null }))]);
    expect(within(find("[data-personal-media]")).getByText(silent)).toBeInTheDocument();
  });

  it("zeigt ohne Tabelle nichts davon und fragt weder Papierkorb noch Twitch", async () => {
    await open([makeRule(1, "Ohne", [months], { cooldown_s: 60, include_gifts: true, ...choices({ type: "alert", alert_id: 5 }, topfi) })]);
    expect(document.querySelectorAll("[data-personal-note]")).toHaveLength(0);
    expect(testSetting("[data-test-person]")).toBeNull();
    for (const text of [pause, gifts, silent]) expect(screen.queryByText(text)).toBeNull();
    // Die Mediathek selbst lädt schon die Vorschau des Alerts.
    expect(calls.filter((call) => call.path === "/media/trash" || call.path.startsWith("/users"))).toEqual([]);
  });
});

describe("Testen mit einer Person", () => {
  // Zu prüfen gibt es nur etwas, wenn neben der Tabelle eine Bedingung steht.
  const tier: RuleCondition = { field: "twitch.tier", op: "eq", value: "1000" };
  const send = async () => {
    await vi.waitFor(() => expect(find("[data-rule-test-send]").disabled).toBe(false));
    const before = sent("POST", "/test").length;
    fireEvent.click(find("[data-rule-test-send]"));
    await vi.waitFor(() => expect(sent("POST", "/test")).toHaveLength(before + 1));
    return sent("POST", "/test").at(-1)!.body;
  };
  const choose = (id: string) => fireEvent.change(testPerson(), { target: { value: id } });
  const previews = () => sent("POST", "/rules/1/preview");

  it("prüft mit der ID der gewählten Person und testet nur mit `force_person_id`", async () => {
    await open([makeRule(1, "Persönlich", [tier, table(personA, personB)], { include_gifts: true })]);
    const summary = () => find("[data-test-summary]").textContent;
    expect(summary()).toBe("Person_A · Neuer Sub · Stufe 1");
    choose("1002");
    await ruleAnswered();
    expect(previews()).toHaveLength(1);
    expect(previews()[0]!.body.fields).toMatchObject({ user_id: "1002", user_login: "person_b", user_name: "Person_B" });
    expect(summary()).toBe("Person_B · Neuer Sub · Stufe 1");

    for (const as of ["sub", "gift"]) {
      fireEvent.click(testSetting(`[data-test-as="${as}"]`)!);
      const body = await send();
      expect(body.force_person_id).toBe("1002");
      expect(body.type).toBe(as === "gift" ? "channel.subscription.gift" : "channel.subscribe");
      expect(body.fields).toMatchObject({ user_login: "person_b", user_name: "Person_B" });
      expect(body.fields).not.toHaveProperty("user_id");
      expect(JSON.stringify(body.fields)).not.toContain("1002");
      await vi.waitFor(() => expect(find("[data-rule-test-send]").disabled).toBe(false));
    }
  });

  it("zeigt mit einer Person kein Feld „Name“; ihr Name gilt überall, die ID nur als `force_person_id`", async () => {
    await open([makeRule(1, "Persönlich", [tier, table(personA, personB)])]);
    choose("1002");
    fireEvent.click(find("[data-test-summary]"));
    const dialog = within(document.querySelector<HTMLElement>("dialog.lv-values")!);
    expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();
    fireEvent.change(dialog.getByRole("combobox", { name: /Stufe/u }), { target: { value: "2000" } });
    fireEvent.submit(document.querySelector("dialog.lv-values form")!);
    await ruleAnswered();
    expect(previews()).toHaveLength(1);
    const body = await send();
    expect(body.fields).toMatchObject({ tier: "2000", user_login: "person_b", user_name: "Person_B" });
    expect(previews()[0]!.body.fields).toEqual({ ...body.fields as object, user_id: "1002" });
    expect(body.force_person_id).toBe("1002");
  });

  it("lässt beide Anfragen ohne Tabelle, wie sie waren", async () => {
    await open([makeRule(1, "Ohne", [{ field: "twitch.user_id", op: "eq", value: "1001" }])]);
    await ruleAnswered();
    expect(previews()).toHaveLength(1);
    const body = await send();
    expect(body).not.toHaveProperty("force_person_id");
    expect(body.fields).toEqual(previews()[0]!.body.fields);
    expect(body.fields).toMatchObject({ user_id: "1001" });
    expect(body.fields).not.toHaveProperty("user_login");
  });

  it("prüft neu, sobald eine andere Person gewählt ist, und verwirft die überholte Antwort", async () => {
    await open([makeRule(1, "Persönlich", [tier, table(personA, personB)])]);
    await ruleAnswered();
    const asked = gate((call) => call.path.endsWith("/preview"));
    choose("1002");
    expect(find("[data-rule-answer]")).toHaveAttribute("aria-busy", "true");
    await vi.waitFor(() => expect(asked.asked()).toBe(true));
    choose("1001");
    await act(async () => { asked.open(); await tick(); });
    // Das Ergebnis der ersten Person gilt noch: keine neue Anfrage, und die späte Antwort ersetzt es nicht.
    expect(find("[data-rule-answer]")).toHaveAttribute("aria-busy", "false");
    choose("1002");
    expect(find("[data-rule-answer]")).toHaveAttribute("aria-busy", "true");
    await ruleAnswered();
    expect(previews().map((call) => (call.body.fields as { user_id?: string }).user_id)).toEqual(["1001", "1002", "1002"]);
  });

  it("vergisst die Wahl beim Regelwechsel", async () => {
    await open([makeRule(1, "Eins", [table(personA, personB)]), makeRule(2, "Zwei", [table(personA, personB)])]);
    select(1);
    choose("1002");
    select(2);
    expect(testPerson().value).toBe("1001");
  });

  it("sagt, wenn die gespeicherte Tabelle die Person nicht kennt", async () => {
    await open([makeRule(1, "Persönlich", [table(personA)])]);
    own = (call) => call.path === "/test" ? invalid("force_person_id", "not_in_table") : undefined;
    await send();
    await vi.waitFor(() => expect(toastText())
      .toBe("Diese Person steht nicht in der gespeicherten Tabelle. Speichere die Regel und teste erneut."));
  });
});
