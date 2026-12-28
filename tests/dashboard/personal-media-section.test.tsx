import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersonalMediaSection } from "../../src/dashboard/rules/PersonalMediaSection";
import { conditionLimitReached, hasPersonalTable, lostTableNote, personalPeople, setPersonVideos } from "../../src/dashboard/rules/personal-media-draft";
import { usePersonalMediaLibrary, usePersonNames } from "../../src/dashboard/rules/personal-media-library";
import { getToastSnapshot } from "../../src/dashboard/shell/toast";
import type { PersonalMediaPerson, UserLookupResult } from "../../src/shared/personal-media";
import type { Rule, RuleCondition } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

const personA: PersonalMediaPerson = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [12, 15] };
const personB: PersonalMediaPerson = { user_id: "1002", login: "person_b", display_name: "Person_B", media_ids: [18] };
const personC: PersonalMediaPerson = { user_id: "1003", login: "person_c", display_name: "Person_C", media_ids: [] };
const userD = { user_id: "1004", login: "person_d", display_name: "Person_D" };
const months: RuleCondition = { field: "ctx.sub_months", op: "gte", value: 12 };
const table = (people: PersonalMediaPerson[]): RuleCondition => ({ field: "twitch.user_id", op: "personal_media", value: { people } });
const crowd = (count: number): PersonalMediaPerson[] => Array.from({ length: count }, (_, index) =>
  ({ user_id: String(2000 + index), login: `gast_${String(index)}`, display_name: `Gast ${String(index)}`, media_ids: [12] }));

function makeRule(all: RuleCondition[] = [], patch: Partial<Rule> = {}): Rule {
  return {
    id: 7, record_id: "record-7", event_type: "alertwerk.sub", position: 0, enabled: true, name: "Persönliche Videos",
    conditions: { v: 1, all }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
    is_fallback: false, include_gifts: false, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 3 }] }],
    needs_remote: false, tts_user_text: null, updated_at: 1, revision: 1, ...patch
  };
}

const videos = [[12, "a-1.mp4"], [15, "a-2.mp4"], [18, "b-1.mp4"]] as const;
let media: Array<{ id: number; kind: string; name: string; url: string; duration_ms: number; file_missing?: boolean }>;
let trash: Array<{ id: number; name: string; kind: string }>;
let lookup: (query: URLSearchParams) => Response | Promise<Response>;
let restore: () => Response;
let calls: string[];
let own: (path: string) => Promise<Response> | undefined;

const found = (...users: UserLookupResult["users"]) => Response.json({ users, not_found: [] } satisfies UserLookupResult);

beforeEach(() => {
  media = videos.map(([id, name]) => ({ id, name, kind: "video", url: `/m/${String(id)}`, duration_ms: 4_000 }));
  trash = [];
  calls = [];
  own = () => undefined;
  lookup = (query) => query.has("ids") ? Response.json({ error: "helix_unavailable" }, { status: 502 }) : found(userD);
  restore = () => Response.json({});
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const path = url.pathname.replace("/api/c/fixture", "");
    calls.push(`${init.method ?? "GET"} ${path}${url.search}`);
    const answer = own(path);
    if (answer) return answer;
    if (path === "/users/lookup") return lookup(url.searchParams);
    if (path.endsWith("/restore")) return restore();
    if (path === "/media/trash") return Response.json({ media: trash });
    if (path === "/media") return Response.json({ media });
    return Response.json({});
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

/** Was der Editor um den Abschnitt herum tut: Entwurf, Bearbeitungsstand, „Entwurf ändern“ am heutigen Entwurf. */
const editor = {} as { draft: Rule; names: ReadonlyMap<string, unknown>; changes: number; set: (apply: (rule: Rule) => Rule) => void; bump: (next?: Rule) => void };

function Editor({ rule, stored }: { rule: Rule; stored: Rule | undefined }) {
  const [draft, setDraft] = useState(rule);
  const [version, setVersion] = useState(0);
  const today = useRef(rule);
  const commit = useCallback((next: Rule) => { today.current = next; setDraft(next); }, []);
  const change = useCallback((apply: (current: Rule) => Rule) => {
    const next = apply(today.current);
    if (next === today.current) return;
    editor.changes += 1;
    commit(next);
  }, [commit]);
  useLayoutEffect(() => {
    editor.draft = draft;
    editor.set = (apply) => act(() => commit(apply(today.current)));
    editor.bump = (next) => act(() => { if (next) commit(next); setVersion((count) => count + 1); });
  });
  const source = usePersonalMediaLibrary("fixture", hasPersonalTable(draft));
  const names = usePersonNames("fixture", stored, true);
  useLayoutEffect(() => { editor.names = names; }, [names]);
  return <PersonalMediaSection channelId="fixture" draft={draft} onChange={change} editVersion={version}
    lostTable={lostTableNote(stored, draft)} limitReached={conditionLimitReached(draft)} source={source} names={names} />;
}

function show(rule: Rule, stored?: Rule) {
  editor.changes = 0;
  return renderDashboard(<Editor rule={rule} stored={stored} />);
}

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Twitch-Name" });
const add = () => screen.getByRole("button", { name: "Hinzufügen" });
const line = () => document.querySelector<HTMLElement>("[data-person-line]")!;
const live = () => document.querySelector<HTMLElement>("[data-person-live]")!;
const row = (name: string) => screen.getByRole("button", { name: `Videos für ${name} wählen` }).closest("li")!;
const videosOf = (name: string) => screen.getByRole("button", { name: `Videos für ${name} wählen` });
const people = () => personalPeople(editor.draft);
const lookups = () => calls.filter((call) => call.includes("/users/lookup?login"));
const pickerOf = (name: string) => screen.findByRole("dialog", { name: `Videos für ${name}` });

function enter(name: string): void {
  fireEvent.change(field(), { target: { value: name } });
  fireEvent.keyDown(field(), { key: "Enter" });
}
/** Twitch nennt für `ids` diese Personen, ihre Namen gelten also heute. Ein Name aus dem Feld führt zu `asked`. */
function confirmNames(confirmed: PersonalMediaPerson[], asked: UserLookupResult["users"][number] = userD): void {
  lookup = (query) => query.has("ids")
    ? found(...confirmed.map(({ user_id, login, display_name }) => ({ user_id, login, display_name }))) : found(asked);
}
const namesLoaded = () => waitFor(() => expect(editor.names.size).toBeGreaterThan(0));
function gate(): { release: (response: Response) => Promise<void> } {
  let open!: (response: Response) => void;
  const waiting = new Promise<Response>((resolve) => { open = resolve; });
  lookup = () => waiting;
  return { release: async (response) => {
    await act(async () => { open(response); await new Promise((done) => setTimeout(done, 0)); });
  } };
}

describe("PersonalMediaSection: Einstieg", () => {
  it("zeigt ohne Tabelle nur den Einstieg und legt mit einem Klick die leere Tabelle an", () => {
    show(makeRule([months]));
    expect(screen.getAllByRole("button").map((item) => item.textContent)).toEqual(["+ Video je Person"]);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+ Video je Person" }));
    expect(editor.draft.conditions.all).toEqual([months, table([])]);
    expect(screen.getByText("Noch keine Person eingetragen. Die Regel greift nie.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tabelle entfernen" })).toBeInTheDocument();
    expect(screen.queryByText(/^Greift nur/u)).toBeNull();
    expect(field()).toHaveFocus();
  });

  it("nimmt nur eine leere Tabelle weg und warnt, wenn die gespeicherte Regel eine hatte", () => {
    const stored = makeRule([table([personA])]);
    show(stored, stored);
    expect(screen.queryByRole("button", { name: "Tabelle entfernen" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Person_A entfernen" }));
    fireEvent.click(screen.getByRole("button", { name: "Tabelle entfernen" }));
    expect(hasPersonalTable(editor.draft)).toBe(false);
    const entry = screen.getByRole("button", { name: "+ Video je Person" });
    const warning = screen.getByRole("status");
    expect(warning).toHaveTextContent("Ohne Tabelle greift diese Regel nach dem Speichern für alle Subs, nicht mehr nur für die eingetragenen Personen.");
    expect(warning.compareDocumentPosition(entry)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(entry).toHaveFocus();
  });

  it.each([
    ["Geschenk-Regel", { event_type: "channel.subscription.gift" }],
    ["„Sonst“", { is_fallback: true }],
    ["übernommene Verlängerungsregel", { is_legacy_fallback: true }]
  ] as Array<[string, Partial<Rule>]>)("rendert nichts bei %s", (_name, patch) => {
    const { container } = show(makeRule([table([personA])], patch));
    expect(container).toBeEmptyDOMElement();
  });

  it("sperrt den Einstieg an der Grenze der Bedingungen", () => {
    show(makeRule(Array.from({ length: 13 }, () => months)));
    expect(screen.getByRole("button", { name: "+ Video je Person" })).toBeDisabled();
  });

  it("nennt die Zahl der Personen und was für alle anderen gilt", () => {
    show(makeRule([table([personA, personB])]));
    expect(screen.getByText("2 Personen")).toBeInTheDocument();
    expect(screen.getByText("Greift nur für diese Personen. Alle anderen prüft Alertwerk mit der nächsten Regel.")).toBeInTheDocument();
    expect(screen.queryByText(/spielt keinen Alert/u)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Person_B entfernen" }));
    expect(screen.getByText("1 Person")).toBeInTheDocument();
  });

  it("sagt, wenn die Regel keinen Alert spielt", () => {
    show(makeRule([table([personA])], { choices: [] }));
    expect(screen.getByText("Diese Regel spielt keinen Alert. Die Videos laufen nicht.")).toBeInTheDocument();
  });
});

describe("PersonalMediaSection: Hinzufügen", () => {
  it("löst den Namen auf, zeigt die Zeile und öffnet die Auswahl", async () => {
    const twitch = gate();
    show(makeRule([table([personA])]));
    field().focus();
    enter(" @Person_D ");
    expect(line()).toHaveTextContent("wird gesucht …");
    expect(field()).toHaveAttribute("readonly");
    expect(field()).toHaveAttribute("aria-busy", "true");
    expect(field()).toHaveAttribute("aria-describedby", line().id);
    expect(add()).toBeDisabled();
    // Zweites Enter: eine Abfrage, eine Zeile.
    fireEvent.keyDown(field(), { key: "Enter" });
    await twitch.release(found(userD));
    expect(lookups()).toEqual(["GET /users/lookup?login=person_d"]);
    expect(people()).toEqual([personA, { ...userD, media_ids: [] }]);
    expect(live()).toHaveTextContent("Person_D hinzugefügt.");
    const picker = await pickerOf("Person_D");
    fireEvent.click(await within(picker).findByRole("checkbox", { name: "a-1.mp4" }));
    expect(people()[1]!.media_ids).toEqual([]);
    fireEvent.click(within(picker).getByRole("button", { name: "Übernehmen" }));
    expect(people()[1]!.media_ids).toEqual([12]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue("");
    expect(line()).toBeEmptyDOMElement();
  });

  it("lässt die Zeile nach „Abbrechen“ ohne Video stehen, mit dem Fokus auf ihrem Knopf", async () => {
    show(makeRule([table([personA])]));
    fireEvent.change(field(), { target: { value: "person_d" } });
    fireEvent.click(add());
    const picker = await pickerOf("Person_D");
    fireEvent.click(within(picker).getByRole("button", { name: "Abbrechen" }));
    expect(videosOf("Person_D")).toHaveFocus();
    expect(within(row("Person_D")).getByRole("button", { name: "Video wählen für Person_D" })).toBeInTheDocument();
  });

  it.each([
    ["unbekannter Name", "@Niemand ", () => Response.json({ users: [], not_found: ["niemand"] }), "Kein Twitch-Konto mit dem Namen „niemand“ gefunden."],
    ["Twitch nicht erreichbar", "person_d", () => Response.json({ error: "helix_unavailable" }, { status: 502 }), "Twitch antwortet gerade nicht. Der Name wurde nicht eingetragen."],
    ["ungültige Eingabe", "zwei wörter", null, "Ein Twitch-Name hat höchstens 25 Zeichen: Buchstaben, Ziffern und Unterstrich."]
  ])("meldet: %s", async (_name, typed, respond, text) => {
    if (respond) lookup = respond;
    show(makeRule([table([personA])]));
    enter(typed);
    await waitFor(() => expect(line()).toHaveTextContent(text));
    expect(live()).toHaveTextContent(text);
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(field()).toHaveValue(typed);
    expect(field()).toHaveFocus();
    expect(field()).not.toHaveAttribute("readonly");
    expect(people()).toEqual([personA]);
    expect(lookups()).toHaveLength(respond ? 1 : 0);
    fireEvent.change(field(), { target: { value: "person" } });
    expect(line()).toBeEmptyDOMElement();
    expect(field()).not.toHaveAttribute("aria-invalid");
  });

  it("führt bei einer schon eingetragenen Person mit heute bestätigtem Namen zu ihrer Zeile, ohne Twitch zu fragen", async () => {
    confirmNames([personA, personB]);
    const stored = makeRule([table([personA, personB])]);
    show(stored, stored);
    await namesLoaded();
    enter("PERSON_B");
    expect(line()).toHaveTextContent("Person_B steht schon in der Tabelle.");
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(videosOf("Person_B")).toHaveFocus();
    expect(lookups()).toHaveLength(0);
    expect(people()).toHaveLength(2);
  });

  it("trägt den neuen Besitzer eines Namens ein, dessen altes Konto Twitch nicht mehr nennt", async () => {
    const heir = { user_id: "1005", login: "person_b", display_name: "Person_B" };
    confirmNames([personA], heir);
    const stored = makeRule([table([personA, personB])]);
    show(stored, stored);
    await namesLoaded();
    enter("person_b");
    expect(lookups()).toEqual(["GET /users/lookup?login=person_b"]);
    await pickerOf("Person_B");
    expect(people()).toEqual([personA, personB, { ...heir, media_ids: [] }]);
  });

  it("erkennt eine umbenannte Person nach der Antwort an ihrer ID", async () => {
    lookup = () => found({ ...userD, user_id: "1002", login: "person_neu", display_name: "Person_Neu" });
    show(makeRule([table([personA, personB])]));
    enter("person_neu");
    await waitFor(() => expect(line()).toHaveTextContent("Person_B steht schon in der Tabelle."));
    expect(videosOf("Person_B")).toHaveFocus();
    expect(people()).toHaveLength(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  const nobody = () => Response.json({ users: [], not_found: ["person_d"] });
  const offline = () => Response.json({ error: "helix_unavailable" }, { status: 502 });
  const renamed = () => found({ ...userD, user_id: "1002", login: "person_neu", display_name: "Person_Neu" });
  const refusals: Array<[string, () => Response, string]> = [
    ["nicht gefunden", nobody, "Kein Twitch-Konto mit dem Namen „person_d“ gefunden."],
    ["nicht erreichbar", offline, "Twitch antwortet gerade nicht. Der Name wurde nicht eingetragen."],
    ["steht schon drin", renamed, "Person_B steht schon in der Tabelle."]
  ];

  it.each(refusals)("holt den Fokus nicht aus einem anderen Feld zurück: %s", async (_name, respond, text) => {
    const twitch = gate();
    show(makeRule([table([personA, personB, ...crowd(6)])]));
    field().focus();
    enter("person_d");
    const search = screen.getByRole("searchbox", { name: "Person suchen" });
    search.focus();
    fireEvent.change(search, { target: { value: "Gast" } });
    await twitch.release(respond());
    expect(line()).toHaveTextContent(text);
    expect(live()).toHaveTextContent(text);
    expect(search).toHaveFocus();
    expect(search).toHaveValue("Gast");
  });

  it.each(refusals.flatMap(([name, respond]) => (["Namensfeld", "Hinzufügen", "body"] as const).map((from) => [name, from, respond] as const)))(
    "setzt ihn sonst wie bisher: %s, Fokus auf %s", async (name, from, respond) => {
      const twitch = gate();
      show(makeRule([table([personA, personB])]));
      fireEvent.change(field(), { target: { value: "person_d" } });
      (from === "Hinzufügen" ? add() : field()).focus();
      if (from === "Hinzufügen") fireEvent.click(add());
      else fireEvent.keyDown(field(), { key: "Enter" });
      if (from === "body") field().blur();
      await twitch.release(respond());
      expect(name === "steht schon drin" ? videosOf("Person_B") : field()).toHaveFocus();
    });

  it("öffnet die Auswahl nach dem Eintragen auch dann, wenn der Fokus woanders ist", async () => {
    const twitch = gate();
    show(makeRule([table([personA])]));
    enter("person_d");
    videosOf("Person_A").focus();
    await twitch.release(found(userD));
    expect(await pickerOf("Person_D")).toBeInTheDocument();
  });

  it("trägt im versteckten Bereich nur die Zeile ein: kein Dialog, kein Fokuswechsel", async () => {
    const twitch = gate();
    const { container } = show(makeRule([table([personA])]));
    field().focus();
    enter("person_d");
    field().blur();
    container.hidden = true;
    await twitch.release(found(userD));
    expect(people()).toEqual([personA, { ...userD, media_ids: [] }]);
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.body).toHaveFocus();
    // Auch beim Zurückkommen öffnet sich nichts von selbst; die Zeile sagt, was fehlt.
    container.hidden = false;
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
    expect(document.querySelector("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Video wählen für Person_D" })).toBeInTheDocument();
  });

  it.each(refusals)("zieht im versteckten Bereich keinen Fokus: %s", async (_name, respond, text) => {
    const twitch = gate();
    const { container } = show(makeRule([table([personA, personB])]));
    field().focus();
    enter("person_d");
    field().blur();
    container.hidden = true;
    await twitch.release(respond());
    expect(line()).toHaveTextContent(text);
    expect(document.body).toHaveFocus();
  });

  it("sperrt das Feld bei 100 Personen", async () => {
    show(makeRule([table(crowd(99))]));
    enter("person_d");
    const picker = await pickerOf("Person_D");
    fireEvent.click(await within(picker).findByRole("checkbox", { name: "a-1.mp4" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Übernehmen" }));
    expect(field()).toBeDisabled();
    expect(add()).toBeDisabled();
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(line()).toHaveTextContent("Höchstens 100 Personen je Regel. Lege für weitere eine zweite Regel an.");
    // Das gesperrte Feld nimmt keinen Fokus an.
    expect(videosOf("Person_D")).toHaveFocus();
  });

  it("löst mit Enter kein Absenden des Formulars aus", () => {
    show(makeRule([table([personA])]));
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
  });
});

describe("PersonalMediaSection: Abläufe mit Zeit", () => {
  it("lässt eine Antwort verfallen, wenn der Bearbeitungsstand wechselt", async () => {
    const twitch = gate();
    show(makeRule([table([personA])]));
    enter("person_d");
    editor.bump(makeRule([table([personB])], { id: 8, record_id: "record-8" }));
    expect(field()).not.toHaveAttribute("readonly");
    expect(field()).toHaveValue("");
    expect(line()).toBeEmptyDOMElement();
    await twitch.release(found(userD));
    expect(people()).toEqual([personB]);
    expect(editor.changes).toBe(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("schließt mit dem Bearbeitungsstand auch Dialog und Fehlertext", async () => {
    show(makeRule([table([personA])]));
    enter("zwei wörter");
    fireEvent.click(videosOf("Person_A"));
    await pickerOf("Person_A");
    editor.bump();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(line()).toBeEmptyDOMElement();
  });

  it("behält Änderungen, die während der Abfrage geschehen", async () => {
    const twitch = gate();
    show(makeRule([table([personA, personB])]));
    enter("person_d");
    editor.set((rule) => ({ ...rule, conditions: { ...rule.conditions, all: [...rule.conditions.all, months] } }));
    editor.set((rule) => setPersonVideos(rule, "1002", [15]));
    await twitch.release(found(userD));
    expect(editor.draft.conditions.all[1]).toEqual(months);
    expect(people()).toEqual([personA, { ...personB, media_ids: [15] }, { ...userD, media_ids: [] }]);
  });

  it("legt keine Zeile an, wenn die Tabelle inzwischen weg ist", async () => {
    const twitch = gate();
    show(makeRule([table([personA])]));
    enter("person_d");
    editor.set(() => makeRule([months]));
    await twitch.release(found(userD));
    expect(editor.draft.conditions.all).toEqual([months]);
    expect(editor.changes).toBe(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("bricht die Abfrage mit „Tabelle entfernen“ ab und trägt nichts in eine neue Tabelle ein", async () => {
    const twitch = gate();
    show(makeRule([table([])]));
    enter("person_d");
    fireEvent.click(screen.getByRole("button", { name: "Tabelle entfernen" }));
    expect(screen.getByRole("button", { name: "+ Video je Person" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "+ Video je Person" }));
    expect(field()).not.toHaveAttribute("readonly");
    expect(field()).toHaveValue("");
    expect(line()).toBeEmptyDOMElement();
    await twitch.release(found(userD));
    expect(people()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // Die neue Tabelle nimmt sofort wieder Namen an.
    lookup = () => found(userD);
    enter("person_d");
    await pickerOf("Person_D");
    expect(people()).toEqual([{ ...userD, media_ids: [] }]);
  });

  it("ersetzt eine inzwischen offene Auswahl nicht", async () => {
    const twitch = gate();
    show(makeRule([table([personA])]));
    enter("person_d");
    fireEvent.click(videosOf("Person_A"));
    await pickerOf("Person_A");
    await twitch.release(found(userD));
    expect(people()).toHaveLength(2);
    expect(screen.getByRole("dialog", { name: "Videos für Person_A" })).toBeInTheDocument();
  });

  it("öffnet eine Auswahl nicht wieder, wenn ihre Person verschwunden war", async () => {
    const rule = makeRule([table([personA, personB])]);
    show(rule);
    fireEvent.click(videosOf("Person_A"));
    await pickerOf("Person_A");
    editor.set(() => makeRule([table([personB])]));
    expect(screen.queryByRole("dialog")).toBeNull();
    editor.set(() => rule);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("PersonalMediaSection: Zeilen", () => {
  it("nennt die Videos und bietet ohne Video die Auswahl an", async () => {
    show(makeRule([table([personA, personC])]));
    await waitFor(() => expect(row("Person_A")).toHaveTextContent("a-1.mp4, a-2.mp4"));
    expect(within(row("Person_A")).getByText("Person_A")).toHaveAttribute("title", "person_a");
    fireEvent.click(screen.getByRole("button", { name: "Video wählen für Person_C" }));
    const picker = await pickerOf("Person_C");
    fireEvent.click(within(picker).getByRole("checkbox", { name: "b-1.mp4" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Übernehmen" }));
    expect(people()[1]!.media_ids).toEqual([18]);
    expect(videosOf("Person_C")).toHaveFocus();
  });

  it("zeigt „Video fehlt“ und „Datei fehlt“ neben den vorhandenen Videos", async () => {
    media[1]!.file_missing = true;
    show(makeRule([table([{ ...personA, media_ids: [12, 15, 99] }, { ...personB, media_ids: [98] }])]));
    await waitFor(() => expect(row("Person_B")).toHaveTextContent("Video fehlt"));
    expect(row("Person_A")).toHaveTextContent("a-1.mp4");
    expect(row("Person_A")).toHaveTextContent("a-2.mp4 Datei fehlt");
    expect(row("Person_A")).toHaveTextContent("Video fehlt");
  });

  it("holt ein Video aus dem Papierkorb zurück", async () => {
    media = media.filter((item) => item.id !== 18);
    trash = [{ id: 18, name: "b-1.mp4", kind: "video" }];
    restore = () => {
      media.push({ id: 18, name: "b-1.mp4", kind: "video", url: "/m/18", duration_ms: 4_000 });
      trash = [];
      return Response.json({});
    };
    show(makeRule([table([personA, personB])]));
    const button = await screen.findByRole("button", { name: "Zurückholen: b-1.mp4" });
    expect(row("Person_B")).toHaveTextContent("Video liegt im Papierkorb");
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(row("Person_B")).toHaveTextContent(/^Person_Bb-1\.mp4/u));
    expect(calls).toContain("POST /media/18/restore");
    await waitFor(() => expect(getToastSnapshot()?.content).toBe("Medium zurückgeholt."));
    await waitFor(() => expect(videosOf("Person_B")).toHaveFocus());
    expect(editor.changes).toBe(0);
  });

  it("meldet, warum das Zurückholen scheitert, und behält die Zeile", async () => {
    media = [];
    trash = [{ id: 18, name: "b-1.mp4", kind: "video" }];
    restore = () => Response.json({ error: "media_not_in_trash" }, { status: 409 });
    show(makeRule([table([personB])]));
    fireEvent.click(await screen.findByRole("button", { name: "Zurückholen: b-1.mp4" }));
    await waitFor(() => expect(getToastSnapshot()).toMatchObject({ kind: "error", content: "Das Medium liegt nicht mehr im Papierkorb." }));
    expect(row("Person_B")).toBeInTheDocument();
  });

  it("zeigt heutige Namen, ohne den Entwurf zu ändern", async () => {
    lookup = () => found({ user_id: "1002", login: "person_neu", display_name: "Person_Neu" });
    const stored = makeRule([table([personB, personA])]);
    show(stored, stored);
    expect(await screen.findByRole("button", { name: "Person_Neu entfernen" })).toBeInTheDocument();
    expect(row("Person_A")).toBeInTheDocument();
    expect(calls.filter((call) => call.includes("ids="))).toEqual(["GET /users/lookup?ids=1001%2C1002"]);
    expect(editor.changes).toBe(0);
    expect(editor.draft).toBe(stored);
    // Der heutige Name zählt auch beim Eintragen.
    enter("person_neu");
    expect(line()).toHaveTextContent("Person_Neu steht schon in der Tabelle.");
    expect(lookups()).toHaveLength(0);
  });

  it("zeigt die gespeicherten Namen still weiter, wenn Twitch nicht antwortet", async () => {
    const stored = makeRule([table([personA])]);
    show(stored, stored);
    await waitFor(() => expect(calls.some((call) => call.includes("ids="))).toBe(true));
    await waitFor(() => expect(row("Person_A")).toHaveTextContent("a-1.mp4"));
    expect(line()).toBeEmptyDOMElement();
    expect(live()).toBeEmptyDOMElement();
    expect(calls.filter((call) => call.includes("ids="))).toHaveLength(1);
  });

  it.each(["/media", "/media/trash"])("zeigt Zahlen statt Warnungen, solange %s lädt oder scheitert", async (path) => {
    let fail!: () => void;
    const waiting = new Promise<Response>((resolve) => { fail = () => resolve(Response.json({ error: "internal" }, { status: 500 })); });
    own = (asked) => asked === path ? waiting : undefined;
    show(makeRule([table([personA, { ...personB, media_ids: [99] }])]));
    const plain = () => {
      expect(row("Person_A")).toHaveTextContent("2 Videos");
      expect(row("Person_B")).toHaveTextContent("1 Video");
      expect(screen.queryByText(/fehlt/u)).toBeNull();
    };
    plain();
    await act(async () => { fail(); await new Promise((done) => setTimeout(done, 0)); });
    plain();
  });

  it("fragt die Mediathek erst, wenn es eine Tabelle gibt", async () => {
    show(makeRule());
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
    expect(calls).toEqual([]);
  });
});

describe("PersonalMediaSection: Entfernen", () => {
  it("setzt den Fokus auf die nächste Zeile, sonst die vorige, sonst ins Feld", () => {
    show(makeRule([table([personA, personB, personC])]));
    fireEvent.click(screen.getByRole("button", { name: "Person_B entfernen" }));
    expect(live()).toHaveTextContent("Person_B entfernt.");
    expect(videosOf("Person_C")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Person_C entfernen" }));
    expect(videosOf("Person_A")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Person_A entfernen" }));
    expect(field()).toHaveFocus();
    expect(live()).toHaveTextContent("Person_A entfernt.");
    // Die leere Tabelle bleibt, sonst griffe die Regel für alle.
    expect(editor.draft.conditions.all).toEqual([table([])]);
  });
});

describe("PersonalMediaSection: Suche", () => {
  const search = () => screen.getByRole("searchbox", { name: "Person suchen" });
  const list = () => screen.queryAllByRole("listitem");

  it("erscheint ab acht Personen und filtert nach Anzeigename und Login", () => {
    show(makeRule([table([...crowd(6), personA])]));
    expect(screen.queryByRole("searchbox")).toBeNull();
    editor.set(() => makeRule([table([...crowd(7), personA])]));
    fireEvent.change(search(), { target: { value: "GAST 3" } });
    expect(list()).toHaveLength(1);
    fireEvent.change(search(), { target: { value: "person_a" } });
    expect(list()).toHaveLength(1);
    expect(list()[0]).toHaveTextContent("Person_A");
    fireEvent.change(search(), { target: { value: "niemand" } });
    expect(list()).toHaveLength(0);
    expect(screen.getByText("Keine Person gefunden.")).toBeInTheDocument();
    expect(editor.changes).toBe(0);
  });

  it("filtert nicht unsichtbar weiter, wenn das Feld verschwindet", () => {
    show(makeRule([table([...crowd(7), personA])]));
    fireEvent.change(search(), { target: { value: "person_a" } });
    fireEvent.click(screen.getByRole("button", { name: "Person_A entfernen" }));
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(list()).toHaveLength(7);
  });

  it("wird geleert, wenn eine ausgeblendete Zeile den Fokus bekommt", async () => {
    confirmNames([personA]);
    const stored = makeRule([table([...crowd(8), personA])]);
    show(stored, stored);
    await namesLoaded();
    fireEvent.change(search(), { target: { value: "gast" } });
    enter("person_a");
    expect(search()).toHaveValue("");
    expect(videosOf("Person_A")).toHaveFocus();
  });

  it.each(["Abbrechen", "Übernehmen"])("wird beim Hinzufügen geleert; Fokus nach „%s“", async (way) => {
    show(makeRule([table(crowd(8))]));
    fireEvent.change(search(), { target: { value: "gast 3" } });
    enter("person_d");
    const picker = await pickerOf("Person_D");
    expect(search()).toHaveValue("");
    expect(row("Person_D")).toBeInTheDocument();
    await within(picker).findByRole("checkbox", { name: "a-1.mp4" });
    fireEvent.click(within(picker).getByRole("button", { name: way }));
    expect(way === "Abbrechen" ? videosOf("Person_D") : field()).toHaveFocus();
  });
});
