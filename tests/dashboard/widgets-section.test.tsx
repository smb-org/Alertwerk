import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { getWidgetHolds, setWidgetHolds } from "../../src/dashboard/widgets/widget-holds";
import { WidgetsSection } from "../../src/dashboard/widgets/WidgetsSection";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { openView } from "./navigation";
import { renderDashboard } from "./test-utils";

const capacityText = "Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat.";
const fillerText = "Nur ein einzelnes Wort bis 25 Zeichen, kein Link und kein Smiley. Etwas anderes zählt im Chat nie.";

function widget(patch: Partial<WidgetView> = {}): WidgetView {
  return {
    id: 7, record_id: "record-a", revision: 3, kind: "hot_words", name: "Hot Words", settings: { ...defaultHotWordsSettings() },
    place: DEFAULT_WIDGET_PLACE, live: null, chat: "ok", overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null, places: [{ overlay: "main", place: DEFAULT_WIDGET_PLACE }], shown_in: [], ...patch
  };
}

interface Sent { method: string; path: string; body: Record<string, unknown> }

/** Der Kanal, wie ihn der Server kennt. `refuse` lehnt den nächsten Schreibaufruf ab. */
let stored: WidgetView[];
let refuse: ((sent: Sent) => Response | null) | null;
let sent: Sent[];
let reads: number;
let isListFailing: boolean;
/** Unter 500 wiederholt auch der Client der Kanalseite nicht. */
let failingStatus: number;
let liveSince: number | null;
let role: string;

const conflict = (error = "revision_conflict") => Response.json({ error }, { status: 409 });
const refused = (field: string, code: string) => () =>
  Response.json({ error: "validation_failed", fields: [{ field, code }] }, { status: 400 });

function answerWrite(call: Sent): Response {
  const special = refuse?.(call);
  if (special) return special;
  const done = () => new Response(null, { status: 204 });
  if (call.path === "/subscriptions/reconcile") return Response.json({});
  if (call.path === "/widgets") {
    const made = widget({ revision: 1, name: String(call.body.name), chat: "pending" });
    stored = [...stored, made];
    return Response.json(made, { status: 201 });
  }
  const [, id, action] = /^\/widgets\/(\d+)(?:\/(show|hide))?$/u.exec(call.path) ?? [];
  const found = stored.find((item) => item.id === Number(id));
  if (!found) return Response.json({ error: "widget_not_found" }, { status: 404 });
  if (action) {
    const live = action === "show" ? { shown_at: Date.UTC(2026, 0, 2, 20, 15), hide_at: Date.UTC(2026, 0, 3), notice: null } : null;
    stored = stored.map((item) => item === found ? { ...item, live } : item);
    return done();
  }
  if (call.body.expected_revision !== found.revision) return conflict();
  if (call.body.expected_record_id !== found.record_id) return conflict("record_identity_conflict");
  if (call.method === "DELETE") {
    stored = stored.filter((item) => item !== found);
    return done();
  }
  const changed = { ...found, revision: found.revision + 1,
    ...(call.body.name === undefined ? {} : { name: call.body.name as string }),
    ...(call.body.settings === undefined ? {} : { settings: call.body.settings as Record<string, unknown> }) };
  stored = stored.map((item) => item === found ? changed : item);
  return Response.json(changed);
}

beforeEach(() => {
  stored = [widget()];
  refuse = null;
  sent = [];
  reads = 0;
  isListFailing = false;
  failingStatus = 500;
  liveSince = null;
  role = "owner";
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    const method = init.method ?? "GET";
    if (path === "/api/channels") return Response.json({ user_id: "1234", channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role }
    ] });
    if (method === "GET" && path === "/widgets") {
      reads += 1;
      return isListFailing ? Response.json({ error: "internal" }, { status: failingStatus }) : Response.json({ widgets: stored });
    }
    if (method === "GET" && path === "/status") return Response.json({ configured: {}, unconfigured: [], live_since: liveSince });
    if (method === "GET" && path === "/rules") return Response.json({ rules: [] });
    if (method === "GET") return Response.json({});
    const call = { method, path, body: init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} };
    sent.push(call);
    return answerWrite(call);
  }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const panel = () => within(document.querySelector<HTMLElement>('[data-panel="widgets"]')!);
const field = (name: string) => panel().getByRole<HTMLInputElement>("textbox", { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const enter = (name: string, value: string) => {
  type(name, value);
  fireEvent.keyDown(field(name), { key: "Enter" });
};
const save = () => fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
const puts = () => sent.filter(({ method }) => method === "PUT");
/** Die Meldung am Feld, wie Vorleseprogramme sie dem Feld zuordnen. */
const helpOf = (name: string) => (field(name).getAttribute("aria-describedby") ?? "").split(" ")
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const chips = (name: string) => within(panel().getByRole("list", { name })).queryAllByRole("listitem")
  .map((item) => item.querySelector("span")!.textContent);

/** Was auf der Kanalseite um den Bereich steht und zum Verhalten gehört. `page` stellt die ganze Kanalseite dar. */
async function open({ page = false } = {}) {
  window.history.replaceState(null, "", "#widgets");
  const view = renderDashboard(page ? <SettingsPage channelId="1234" /> : <>
    <Toasts /><LiveAsk channelId="1234" channelName="Fixture Channel" /><SaveBar activeSection="widgets" />
    <section data-panel="widgets"><WidgetsSection channelId="1234" active /></section>
  </>);
  await waitFor(() => expect(reads).toBeGreaterThan(0));
  /** Fragt neu ab wie alle 5 s und wartet, bis der neue Stand in der Seite steht. */
  const poll = async () => {
    await act(async () => { await view.client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await act(() => new Promise<void>((done) => { setTimeout(done, 0); }));
  };
  return { ...view, poll };
}

async function openForm(options?: { page: boolean }) {
  const view = await open(options);
  await waitFor(() => expect(field("Name, auch im Overlay")).toBeInTheDocument());
  return view;
}

const addHotWords = () => {
  fireEvent.click(panel().getByText("Widget hinzufügen"));
  fireEvent.click(panel().getByRole("button", { name: /^Hot Words/u }));
};

describe("no widget yet", () => {
  beforeEach(() => { stored = []; });

  it("says so and offers the one action", async () => {
    await open();
    expect(await panel().findByText("Noch kein Widget.")).toBeInTheDocument();
    expect(panel().getAllByText("Widget hinzufügen")).toHaveLength(1);
    expect(panel().queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("creates Hot Words and shows the form with the defaults", async () => {
    await open();
    await panel().findByText("Noch kein Widget.");
    addHotWords();

    await waitFor(() => expect(field("Name, auch im Overlay")).toHaveValue("Hot Words"));
    expect(sent).toEqual([{ method: "POST", path: "/widgets", body: { kind: "hot_words", name: "Hot Words" } }]);
    expect(field("Einträge")).toHaveValue("5");
    expect(field("Wort erscheint ab")).toHaveValue("2");
    expect(field("Selbst ausblenden nach")).toHaveValue("");
    expect(panel().getByRole("radio", { name: "Streamer und Mods" })).toBeChecked();
    expect(chips("Eigene Füllwörter")).toEqual([]);
    expect(chips("Bots, die nicht zählen")).toEqual(["fossabot"]);
    expect(panel().queryByText("Noch kein Widget.")).not.toBeInTheDocument();
    // Ein frisches Formular ist nicht geändert.
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it.each([
    ["chat_capacity", capacityText],
    ["widget_kind_taken", "Hot Words gibt es in diesem Kanal schon."]
  ])("explains %s in place and creates nothing", async (code, text) => {
    refuse = () => Response.json({ error: code }, { status: 409 });
    await open();
    await panel().findByText("Noch kein Widget.");
    addHotWords();

    expect(await panel().findByText(text)).toBeInTheDocument();
    expect(panel().getByText("Noch kein Widget.")).toBeInTheDocument();
    expect(stored).toEqual([]);
  });

  it("reads the widgets again when somebody else was faster", async () => {
    refuse = () => { stored = [widget()]; return Response.json({ error: "widget_kind_taken" }, { status: 409 }); };
    await open();
    await panel().findByText("Noch kein Widget.");
    addHotWords();

    await waitFor(() => expect(field("Name, auch im Overlay")).toHaveValue("Hot Words"));
  });
});

describe("loading", () => {
  it("offers to load again after a failure, and keeps the message while it does", async () => {
    isListFailing = true;
    const { client } = await open();
    expect(await panel().findByText("Widgets konnten nicht geladen werden.")).toBeInTheDocument();
    const button = panel().getByRole("button", { name: "Neu laden" });

    await act(async () => { await client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    expect(panel().getByRole("button", { name: "Neu laden" })).toBe(button);

    isListFailing = false;
    fireEvent.click(button);
    await waitFor(() => expect(field("Einträge")).toHaveValue("5"));
  });

  it("keeps the form when a later poll fails", async () => {
    const { poll } = await openForm();
    type("Einträge", "8");
    isListFailing = true;
    await poll();
    expect(field("Einträge")).toHaveValue("8");
  });

  it("reads nothing before the page is opened, and the newest state on the way back", async () => {
    window.history.replaceState(null, "", "#regeln");
    renderDashboard(<SettingsPage channelId="1234" />);
    await screen.findByRole("navigation", { name: "Einstellungsbereiche" });
    await act(() => new Promise<void>((done) => { setTimeout(done, 20); }));
    expect(reads).toBe(0);

    act(() => { openView("Widgets"); });
    await waitFor(() => expect(field("Einträge")).toHaveValue("5"));
    act(() => { openView("Regeln"); });
    stored = [widget({ revision: 4, name: "Anders" })];
    act(() => { openView("Widgets"); });
    await waitFor(() => expect(field("Name, auch im Overlay")).toHaveValue("Anders"));
  });

  it("asks every 5 s while the page is shown, and not behind another one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await openForm({ page: true });
      const first = reads;
      await act(() => vi.advanceTimersByTimeAsync(5_100));
      expect(reads).toBe(first + 1);

      act(() => { openView("Regeln"); });
      await act(() => vi.advanceTimersByTimeAsync(100));
      const hidden = reads;
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      expect(reads).toBe(hidden);
    } finally { vi.useRealTimers(); }
  });
});

describe("a kind that is taken", () => {
  it("is locked and says why", async () => {
    await openForm();
    fireEvent.click(panel().getByText("Widget hinzufügen"));
    const kind = panel().getByRole("button", { name: /^Hot Words/u });
    expect(kind).toBeDisabled();
    expect(kind).toHaveTextContent("Hot Words gibt es in diesem Kanal schon.");
  });
});

describe("the settings", () => {
  const expected = { expected_revision: 3, expected_record_id: "record-a" };

  it.each<[string, () => void, Record<string, unknown>]>([
    ["entries", () => type("Einträge", "8"), { entries: 8 }],
    ["min_persons", () => type("Wort erscheint ab", " 4 "), { min_persons: 4 }],
    ["operators", () => fireEvent.click(panel().getByRole("radio", { name: "nur Streamer" })), { operators: "broadcaster" }],
    ["auto_hide_min", () => type("Selbst ausblenden nach", "10"), { auto_hide_min: 10 }],
    ["extra_fillers", () => enter("Eigene Füllwörter", "Halt"), { extra_fillers: ["halt"] }],
    ["ignored_logins", () => enter("Bots, die nicht zählen", "@NightBot"), { ignored_logins: ["fossabot", "nightbot"] }]
  ])("sends all settings when %s changed, without name and place", async (_field, change, changed) => {
    await openForm();
    change();
    save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual({ method: "PUT", path: "/widgets/7",
      body: { settings: { ...defaultHotWordsSettings(), ...changed }, ...expected } });
    expect(await screen.findByText("Änderungen gespeichert.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled());
  });

  it("sends only the name when only the name changed", async () => {
    await openForm();
    type("Name, auch im Overlay", " Chat-Trends ");
    save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.body).toEqual({ name: "Chat-Trends", ...expected });
    expect(await panel().findByRole("heading", { name: "Chat-Trends" })).toBeInTheDocument();
    expect(field("Name, auch im Overlay")).toHaveValue("Chat-Trends");
  });

  it("counts as saved when only the reading afterwards fails", async () => {
    await openForm();
    type("Name, auch im Overlay", "Wörter");
    refuse = () => { isListFailing = true; failingStatus = 403; return null; };
    const before = reads;
    save();

    expect(await screen.findByText("Änderungen gespeichert.")).toBeInTheDocument();
    expect(reads).toBeGreaterThan(before);
    expect(await screen.findByText("Alle Änderungen gespeichert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
    expect(field("Name, auch im Overlay")).toHaveValue("Wörter");
    expect(panel().getByRole("heading", { level: 2 })).toHaveTextContent("Wörter");
    expect(puts()).toHaveLength(1);
  });

  it("empties the field for hiding to go back to the limit of 6 hours", async () => {
    stored = [widget({ settings: { ...defaultHotWordsSettings(), auto_hide_min: 10 } })];
    await openForm();
    expect(field("Selbst ausblenden nach")).toHaveValue("10");
    type("Selbst ausblenden nach", "");
    save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.body.settings).toMatchObject({ auto_hide_min: null });
  });

  it("says when hiding by itself applies, and what an empty field means", async () => {
    await openForm();
    expect(helpOf("Selbst ausblenden nach")).toContain("Gilt ab dem nächsten Einblenden.");
    expect(helpOf("Selbst ausblenden nach")).toContain("leer: nach 6 Stunden");
  });

  it("sends nothing when the input means what is stored", async () => {
    await openForm();
    type("Einträge", "5 ");
    save();

    await waitFor(() => expect(field("Einträge")).toHaveValue("5"));
    expect(puts()).toEqual([]);
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it.each([
    ["Name, auch im Overlay", "  ", "Gib einen Namen mit 1 bis 40 Zeichen ein."],
    ["Einträge", "11", "Eine ganze Zahl von 3 bis 10."],
    ["Einträge", "0x5", "Eine ganze Zahl von 3 bis 10."],
    ["Einträge", "", "Eine ganze Zahl von 3 bis 10."],
    ["Wort erscheint ab", "1,5", "Eine ganze Zahl von 1 bis 10."],
    ["Selbst ausblenden nach", "121", "Eine ganze Zahl von 1 bis 120, oder leer."]
  ])("explains at %s why %o cannot be saved", async (name, value, text) => {
    await openForm();
    expect(helpOf(name)).not.toContain(text);
    type(name, value);

    expect(helpOf(name)).toContain(text);
    expect(field(name)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it.each([
    ["name", "duplicate", "Name, auch im Overlay", "Ein anderes Widget heißt schon so."],
    ["entries", "range", "Einträge", "Eine ganze Zahl von 3 bis 10."],
    ["min_persons", "range", "Wort erscheint ab", "Eine ganze Zahl von 1 bis 10."],
    ["auto_hide_min", "range", "Selbst ausblenden nach", "Eine ganze Zahl von 1 bis 120, oder leer."],
    ["extra_fillers", "limit_reached", "Eigene Füllwörter", "Höchstens 100 Füllwörter."],
    ["ignored_logins", "text", "Bots, die nicht zählen",
      "Kein gültiger Login: nur Buchstaben, Ziffern und _, höchstens 25 Zeichen."]
  ])("shows what the server refused about %s (%s) at the field until it changes", async (name, code, label, text) => {
    refuse = refused(name, code);
    await openForm();
    type("Name, auch im Overlay", "Trends");
    save();

    await waitFor(() => expect(helpOf(label)).toContain(text));
    // Die Eingabe bleibt und lässt sich noch einmal speichern.
    expect(field("Name, auch im Overlay")).toHaveValue("Trends");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();

    if (name === "extra_fillers") enter(label, "halt");
    else if (name === "ignored_logins") enter(label, "nightbot");
    else type(label, name === "name" ? "Trends 2" : "7");
    expect(helpOf(label)).not.toContain(text);
  });

  it("does not take a declined question for a saved draft", async () => {
    liveSince = Date.now() - 60_000;
    await openForm();
    type("Einträge", "8");
    save();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Abbrechen" }));

    expect(puts()).toEqual([]);
    expect(field("Einträge")).toHaveValue("8");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });

  it("does not take a second save during the first for a saved draft", async () => {
    refuse = refused("name", "duplicate");
    await openForm();
    type("Name, auch im Overlay", "Trends");
    const { save: saveDraft } = getDraftSnapshot().get("widgets")!;
    let results!: string[];
    await act(async () => { results = await Promise.all([saveDraft(), saveDraft()]); });

    expect(puts()).toHaveLength(1);
    expect(results).toEqual(["failed", "failed"]);
    expect(field("Name, auch im Overlay")).toHaveValue("Trends");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });

  it("keeps what was typed while saving, and saves it on top", async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => { finish = resolve; });
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const response = await answer(input, init);
      if (init?.method === "PUT") await held;
      return response;
    });
    await openForm();
    type("Einträge", "8");
    type("Name, auch im Overlay", "Trends");
    save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    // Zurück auf den Namen von vor dem Speichern: Gegen den neuen Stand ist das eine Änderung.
    type("Name, auch im Overlay", "Hot Words");
    finish();
    await screen.findByText("Änderungen gespeichert.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled());
    expect(field("Name, auch im Overlay")).toHaveValue("Hot Words");
    save();

    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]!.body).toEqual({ name: "Hot Words", ...expected, expected_revision: 4 });
  });

  it("mentions the block terms, with the way there, and the commands", async () => {
    await openForm();
    expect(panel().getByRole("link", { name: "Listen" })).toHaveAttribute("href", "#material/listen");
    expect(panel().getByText(/Gesperrt ist, was unter/u)).toHaveTextContent(
      "Gesperrt ist, was unter „Listen“ als Sperrbegriff steht.");
    expect(panel().getByText(/Im Chat:/u)).toHaveTextContent("Im Chat: !hotwords schaltet um, !hotwords stop blendet aus, " +
      "!hotwords weg Wort entfernt ein Wort bis zum Ende der Runde, !hotwords 1 2 3 startet eine Runde nur mit diesen Antworten.");
  });
});

describe("somebody else changes the widget during the input", () => {
  it.each<[string, Partial<WidgetView>]>([
    ["name", { revision: 4, name: "Anders" }],
    ["settings", { revision: 4, settings: { ...defaultHotWordsSettings(), entries: 9 } }],
    ["record", { revision: 9, record_id: "record-b" }],
    // Dieselbe Revision, damit nur die Identität den Ersatz verrät.
    ["record alone", { record_id: "record-b" }]
  ])("saves against the %s the input began with, and reloads only on request", async (_what, change) => {
    const { poll } = await openForm();
    type("Wort erscheint ab", "4");
    stored = [widget(change)];
    await poll();
    expect(field("Wort erscheint ab")).toHaveValue("4");
    save();

    const reload = await screen.findByRole("button", { name: "Neu laden" });
    expect(puts()).toHaveLength(1);
    expect(puts()[0]!.body).toMatchObject({ expected_revision: 3, expected_record_id: "record-a" });
    expect(stored).toEqual([widget(change)]);
    expect(field("Wort erscheint ab")).toHaveValue("4");

    fireEvent.click(reload);
    await waitFor(() => expect(field("Wort erscheint ab")).toHaveValue("2"));
    expect(field("Name, auch im Overlay")).toHaveValue(change.name ?? "Hot Words");
    expect(field("Einträge")).toHaveValue(change.settings ? "9" : "5");
  });

  it("saves without a conflict when only the place changed", async () => {
    const { poll } = await openForm();
    type("Einträge", "8");
    stored = [widget({ revision: 4, place: { x: 50, y: 50, sw: 20 } })];
    await poll();
    stored = [widget({ revision: 5, place: { x: 60, y: 50, sw: 20 } })];
    await poll();
    expect(field("Einträge")).toHaveValue("8");
    save();

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.body).toEqual({ settings: { ...defaultHotWordsSettings(), entries: 8 },
      expected_revision: 5, expected_record_id: "record-a" });
    expect(await screen.findByText("Änderungen gespeichert.")).toBeInTheDocument();
    expect(stored[0]!.place).toEqual({ x: 60, y: 50, sw: 20 });
  });

  it("does not take a move after another change for a move alone", async () => {
    const { poll } = await openForm();
    type("Einträge", "8");
    stored = [widget({ revision: 4, name: "Anders" })];
    await poll();
    stored = [widget({ revision: 5, name: "Anders", place: { x: 60, y: 50, sw: 20 } })];
    await poll();
    save();

    await screen.findByRole("button", { name: "Neu laden" });
    expect(puts()[0]!.body).toMatchObject({ expected_revision: 3 });
  });

  it("follows the new state while nothing is typed", async () => {
    const { poll } = await openForm();
    stored = [widget({ revision: 4, name: "Anders" })];
    await poll();
    expect(field("Name, auch im Overlay")).toHaveValue("Anders");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();
  });

  it("keeps the input when the widget is gone, until it is discarded", async () => {
    const { poll } = await openForm();
    type("Einträge", "8");
    stored = [];
    await poll();

    expect(field("Einträge")).toHaveValue("8");
    expect(panel().getByText("Das Widget gibt es nicht mehr.")).toBeInTheDocument();
    expect(panel().queryByRole("button", { name: /Einblenden|löschen/u })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(await panel().findByText("Noch kein Widget.")).toBeInTheDocument();
  });

  it("keeps the input on the way to another place and back", async () => {
    await openForm({ page: true });
    type("Einträge", "8");
    act(() => { openView("Regeln"); });
    expect(document.querySelector('[data-panel="widgets"]')).toHaveAttribute("hidden");
    act(() => { openView("Widgets"); });

    expect(field("Einträge")).toHaveValue("8");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });
});

describe("showing and hiding", () => {
  const live = { shown_at: Date.UTC(2026, 0, 2, 20, 15), hide_at: Date.UTC(2026, 0, 3), notice: null };
  const show = () => panel().getByRole("button", { name: "Einblenden: Hot Words" });
  const hide = () => panel().getByRole("button", { name: "Ausblenden: Hot Words" });
  const calls = () => sent.map(({ path }) => path);

  it("asks before showing during a stream, and not before hiding", async () => {
    liveSince = Date.now() - 60_000;
    await openForm();
    expect(panel().getByText("Ausgeblendet · Chat verbunden")).toBeInTheDocument();
    fireEvent.click(show());
    expect(await screen.findByText("Das Einblenden wirkt sofort im Stream von Fixture Channel.")).toBeInTheDocument();
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Trotzdem einblenden" }));

    expect(await panel().findByText("Eingeblendet seit 20:15 · Chat verbunden")).toBeInTheDocument();
    fireEvent.click(hide());
    expect(await panel().findByText("Ausgeblendet · Chat verbunden")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls()).toEqual(["/widgets/7/show", "/widgets/7/hide"]);
  });

  it.each<[WidgetView["chat"], string]>([
    ["pending", "Chat wird eingerichtet …"],
    ["unauthorized", "Kanal ist nicht autorisiert"],
    ["no_slot", "Kein Chat-Platz frei. Höchstens zwei Kanäle nutzen den Chat."],
    ["error", "Chat-Abo fehlgeschlagen. Einzelheiten unter „Verbindung“."]
  ])("locks showing at %s with the reason, but never hiding", async (chat, reason) => {
    stored = [widget({ chat, live })];
    await openForm();
    expect(hide()).toBeEnabled();
    fireEvent.click(hide());

    await waitFor(() => expect(show()).toBeDisabled());
    expect(calls()).toEqual(["/widgets/7/hide"]);
    expect(document.getElementById(show().getAttribute("aria-describedby")!)).toHaveTextContent(`Ausgeblendet · ${reason}`);
  });

  it.each<[WidgetView["chat"]]>([["ok"], ["local"]])("allows showing at %s", async (chat) => {
    stored = [widget({ chat })];
    await openForm();
    expect(show()).toBeEnabled();
  });

  it.each(["owner", "admin"])("lets %s retry and reads the state again", async (as) => {
    role = as;
    stored = [widget({ chat: "no_slot" })];
    refuse = ({ path }) => {
      if (path === "/subscriptions/reconcile") stored = [widget({ chat: "ok" })];
      return null;
    };
    await openForm();
    fireEvent.click(panel().getByRole("button", { name: "Erneut versuchen: Hot Words" }));

    expect(await panel().findByText("Ausgeblendet · Chat verbunden")).toBeInTheDocument();
    expect(calls()).toEqual(["/subscriptions/reconcile"]);
    expect(show()).toBeEnabled();
  });

  it("lets a manager retry", async () => {
    role = "manager";
    stored = [widget({ chat: "no_slot" })];
    await openForm({ page: true });
    expect(panel().getByRole("button", { name: "Erneut versuchen: Hot Words" })).toBeEnabled();
  });

  it("names the limit of a round and an outdated overlay page while shown", async () => {
    stored = [widget({ live: { ...live, notice: "capped" }, overlay_outdated: true })];
    await openForm();
    const limit = /Obergrenze erreicht\. Nicht alle Stimmen zählen\./u;
    const outdated = "Die Overlay-Seite in OBS kennt Widgets noch nicht. Lade die Browserquelle in OBS neu.";
    expect(panel().getByText(limit)).toBeInTheDocument();
    expect(panel().getByText(outdated)).toBeInTheDocument();

    fireEvent.click(hide());
    await waitFor(() => expect(show()).toBeInTheDocument());
    expect(panel().queryByText(limit)).not.toBeInTheDocument();
    expect(panel().queryByText(outdated)).not.toBeInTheDocument();
  });

  it("does not touch the input", async () => {
    await openForm();
    type("Einträge", "8");
    fireEvent.click(show());
    await panel().findByText(/^Eingeblendet seit/u);
    expect(field("Einträge")).toHaveValue("8");
  });
});

describe("the lists of words and logins", () => {
  it("adds and removes with the keyboard, and leaves the focus where it goes on", async () => {
    await openForm();
    enter("Eigene Füllwörter", "Äh");
    expect(field("Eigene Füllwörter")).toHaveValue("");
    enter("Eigene Füllwörter", "„halt!“");
    // Was der Chat zählen würde, nicht was getippt wurde.
    expect(chips("Eigene Füllwörter")).toEqual(["äh", "halt"]);
    enter("Eigene Füllwörter", "HALT");
    expect(chips("Eigene Füllwörter")).toEqual(["äh", "halt"]);

    const remove = (word: string) => panel().getByRole("button", { name: `Füllwort „${word}“ entfernen` });
    remove("äh").focus();
    fireEvent.click(remove("äh"));
    expect(chips("Eigene Füllwörter")).toEqual(["halt"]);
    expect(remove("halt")).toHaveFocus();
    fireEvent.click(remove("halt"));
    expect(chips("Eigene Füllwörter")).toEqual([]);
    expect(field("Eigene Füllwörter")).toHaveFocus();

    fireEvent.click(panel().getByRole("button", { name: "Bot „fossabot“ entfernen" }));
    expect(chips("Bots, die nicht zählen")).toEqual([]);
  });

  it("adds with the button, too", async () => {
    await openForm();
    type("Bots, die nicht zählen", "@StreamElements");
    fireEvent.click(panel().getByRole("button", { name: "Hinzufügen: Bots, die nicht zählen" }));
    expect(chips("Bots, die nicht zählen")).toEqual(["fossabot", "streamelements"]);
  });

  it.each([
    ["Eigene Füllwörter", ":D", fillerText],
    ["Eigene Füllwörter", "example.com", fillerText],
    ["Eigene Füllwörter", "zwei Wörter", fillerText],
    ["Bots, die nicht zählen", "kein-login", "Kein gültiger Login: nur Buchstaben, Ziffern und _, höchstens 25 Zeichen."]
  ])("refuses for %s the entry %o with the reason, and keeps it in the field", async (name, value, text) => {
    await openForm();
    const before = chips(name);
    enter(name, value);

    expect(helpOf(name)).toContain(text);
    expect(field(name)).toHaveValue(value);
    expect(chips(name)).toEqual(before);
    type(name, "x");
    expect(helpOf(name)).not.toContain(text);
  });

  it.each([
    ["Eigene Füllwörter", "extra_fillers", 100, "Höchstens 100 Füllwörter."],
    ["Bots, die nicht zählen", "ignored_logins", 50, "Höchstens 50 Logins."]
  ])("refuses one more than the limit of %s", async (name, key, limit, text) => {
    const full = Array.from({ length: limit }, (_, index) => `eintrag${String(index)}`);
    stored = [widget({ settings: { ...defaultHotWordsSettings(), [key]: full } })];
    await openForm();
    enter(name, "nocheiner");

    expect(helpOf(name)).toContain(text);
    expect(chips(name)).toHaveLength(limit);
  });

  it("takes several pasted lines as one entry each, or none", async () => {
    await openForm();
    const paste = (text: string) => fireEvent.paste(field("Eigene Füllwörter"), { clipboardData: { getData: () => text } });
    paste("halt\nnaja\r\n\neben");
    expect(chips("Eigene Füllwörter")).toEqual(["halt", "naja", "eben"]);
    paste("also\n:D");
    expect(chips("Eigene Füllwörter")).toEqual(["halt", "naja", "eben"]);
    expect(helpOf("Eigene Füllwörter")).toContain(fillerText);
  });

  it("checks an entry on its own, whatever stands in the other fields", async () => {
    await openForm();
    type("Einträge", "99");
    enter("Eigene Füllwörter", "halt");
    expect(chips("Eigene Füllwörter")).toEqual(["halt"]);
    expect(field("Einträge")).toHaveValue("99");
  });
});

describe("deleting", () => {
  const remove = () => fireEvent.click(panel().getByRole("button", { name: "Widget löschen" }));

  it("asks, sends what is shown, and offers to undo", async () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal("confirm", confirm);
    await openForm();
    remove();
    expect(confirm).toHaveBeenLastCalledWith("Widget „Hot Words“ löschen?");
    expect(sent).toEqual([]);

    type("Einträge", "8");
    remove();
    expect(await panel().findByText("Noch kein Widget.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "DELETE", path: "/widgets/7", body: { expected_revision: 3, expected_record_id: "record-a" } }]);
    expect(screen.getByText("Widget gelöscht.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Speichern" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.map(([path]) => String(path)))
      .toContain("/api/c/1234/changes?deleted=1&kind=widget&limit=20"));
  });

  it("asks once during a stream", async () => {
    liveSince = Date.now() - 60_000;
    const confirm = vi.fn();
    vi.stubGlobal("confirm", confirm);
    await openForm();
    remove();
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("Widget „Hot Words“ löschen?")).toBeInTheDocument();
    fireEvent.click(await dialog.findByRole("button", { name: "Trotzdem löschen" }));

    expect(await panel().findByText("Noch kein Widget.")).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps widget and input when the server refuses", async () => {
    vi.stubGlobal("confirm", () => true);
    refuse = () => conflict();
    await openForm();
    type("Einträge", "8");
    remove();
    expect(await screen.findByRole("button", { name: "Neu laden" })).toBeInTheDocument();
    expect(field("Einträge")).toHaveValue("8");
    expect(screen.queryByText("Widget gelöscht.")).not.toBeInTheDocument();
  });
});

describe("one of two views holds the content", () => {
  afterEach(() => setWidgetHolds({ form: null, scene: null }));

  it("tells of changed, typed and saving input, and no longer once it is gone", async () => {
    await openForm();
    expect(getWidgetHolds().form).toBeNull();
    type("Eigene Füllwörter", "ähm");
    await waitFor(() => expect(getWidgetHolds().form).toBe("record-a"));
    type("Eigene Füllwörter", "");
    await waitFor(() => expect(getWidgetHolds().form).toBeNull());
    type("Einträge", "8");
    await waitFor(() => expect(getWidgetHolds().form).toBe("record-a"));
    save();
    await waitFor(() => expect(puts()).toHaveLength(1));
    await waitFor(() => expect(getWidgetHolds().form).toBeNull());
  });

  it("holds nothing after it is unmounted", async () => {
    const { unmount } = await openForm();
    type("Einträge", "8");
    await waitFor(() => expect(getWidgetHolds().form).toBe("record-a"));
    unmount();
    expect(getWidgetHolds().form).toBeNull();
  });

  it("locks the form while a scene holds content of this widget, and leads there", async () => {
    const onPlace = vi.fn();
    renderDashboard(<WidgetsSection channelId="1234" active onPlaceInScene={onPlace} />);
    const name = await screen.findByRole("textbox", { name: "Einträge" });
    expect(name.closest("[inert]")).toBeNull();
    act(() => setWidgetHolds({ scene: { key: "irl", widgets: ["record-b"] } }));
    expect(name.closest("[inert]")).toBeNull();
    act(() => setWidgetHolds({ scene: { key: "irl", widgets: ["record-b", "record-a"] } }));
    expect(name.closest("[inert]")).not.toBeNull();
    expect(screen.getByText("Eine Szene hält ungespeicherte Eingaben zu diesem Widget. Speichere oder verwirf sie dort.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zur Szene" }));
    expect(onPlace).toHaveBeenCalledWith(7, "irl");
    act(() => setWidgetHolds({ scene: null }));
    expect(name.closest("[inert]")).toBeNull();
  });
});
