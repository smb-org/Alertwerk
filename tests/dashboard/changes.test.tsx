import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangesSection } from "../../src/dashboard/changes/ChangesSection";
import { requestCheck, toastDeleted } from "../../src/dashboard/changes/restore";
import { issueText } from "../../src/dashboard/changes/texts";
import { keys } from "../../src/dashboard/data/keys";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { registerDraft } from "../../src/dashboard/shell/drafts";
import { clearToast } from "../../src/dashboard/shell/toast";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { ChangeListEntry, RestoreIssueCode, RestorePlan } from "../../src/shared/changes";
import { renderDashboard, testClient } from "./test-utils";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); requestCheck(null); clearToast(); window.location.hash = ""; });

const actor = { kind: "user" as const, id: "1", login: "beispiel_mod", role: "manager" as const };
const entry = (seq: number, change: Partial<ChangeListEntry> = {}): ChangeListEntry => ({
  seq, at: Date.now() - seq * 1000, expires_at: Date.now() + 90 * 86_400_000, actor, action: "delete", origin: null, reason: null,
  elements: [{ kind: "rule", key: `rec-${String(seq)}`, name: `Regel ${String(seq)}`, summary: {} }], element_count: 1,
  restorable: true, state_lost: false, ...change
});
const element = { kind: "rule" as const, key: "rec-1", name: "Regel 1", status: "full" as const, issues: [], source_seqs: [1] };
const plan = (change: Partial<RestorePlan> = {}): RestorePlan => ({ plan_id: "p1", elements: [element], related: [], imported: [],
  counts: { full: 1, limited: 0, impossible: 0 }, needs_choice: false, applicable: true, needs_chat_slot: false, ...change });

type Call = { url: string; method: string; body: Record<string, unknown> };

function api(answer: (call: Call) => unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {} };
    calls.push(call);
    const result = answer(call);
    return result instanceof Promise ? result : result instanceof Response ? result : Response.json(result);
  }));
  return calls;
}

const list = (entries: ChangeListEntry[], next: string | null = null) =>
  ({ entries, next_cursor: next, deleted_count: entries.length });

function standard(call: Call, entries = [entry(1)], restorePlan = plan()): unknown {
  if (call.url.endsWith("/changes/restore/plan")) return restorePlan;
  if (call.url.endsWith("/changes/restore")) return { seq: 9, restored: 1, chat_rules: [] };
  if (/\/changes\/\d+$/u.test(call.url)) {
    const found = entries.find((item) => call.url.endsWith(`/${String(item.seq)}`))!;
    return { ...found, elements: found.elements.map((item, id) => ({ ...item, id, refs: null, before: null, after: null, available: true })),
      remaining_elements: 0, next_cursor: null };
  }
  if (call.url.includes("/media")) return { media: [] };
  return list(entries);
}

function open(options: { live?: boolean; trash?: boolean; foreign?: string | null } = {}) {
  const client = testClient();
  client.setQueryData(keys.status("1234"), { live_since: options.live ? Date.now() - 60_000 : null });
  return renderDashboard(<>
    <LiveAsk channelId="1234" channelName="Beispielkanal" />
    <Toasts />
    <ChangesSection channelId="1234" active trash={options.trash ?? false} foreign={options.foreign ?? null}
      onShowMediaTrash={() => undefined} onShowEvents={() => undefined} />
  </>, client);
}

const applied = (calls: Call[]) => calls.filter((call) => call.url.endsWith("/changes/restore"));
const rowButton = () => screen.findByRole("button", { name: "Zurückholen: Regel „Regel 1“ gelöscht" });
const toastText = () => document.querySelector("[data-toast]")!;
const click = (element: Element) => act(async () => { fireEvent.click(element); });

describe("Gründe", () => {
  const codes: RestoreIssueCode[] = ["name_taken", "alert_missing", "list_missing", "webhook_missing", "media_missing",
    "counter_missing", "limit_reached", "fallback_exists", "state_lost", "old_format", "corrupt", "chat_slot_full",
    "topfi_not_configured", "not_restorable"];

  it("has its own sentence for every code", () => {
    const texts = codes.map((code) => issueText({ code, name: "X", free: 2 }, { new_name: "Neu" }));
    expect(new Set(texts).size).toBe(codes.length);
    const unknown = issueText({ code: "later" as RestoreIssueCode }, {});
    expect(texts).not.toContain(unknown);
  });
});

describe("Zurückholen", () => {
  it("applies a complete plan at once", async () => {
    const calls = api((call) => standard(call));
    open();
    await click(await rowButton());
    await waitFor(() => expect(toastText()).toHaveTextContent("1 Element zurückgeholt"));
    expect(applied(calls)).toHaveLength(1);
    expect(applied(calls)[0]!.body).toEqual({ seqs: [1], plan_id: "p1" });
  });

  it("asks exactly once while the stream is live", async () => {
    const calls = api((call) => call.url.endsWith("/status") ? { live_since: Date.now() } : standard(call));
    open({ live: true });
    await click(await rowButton());
    await screen.findByRole("heading", { name: "Stream läuft gerade" });
    expect(applied(calls)).toHaveLength(0);
    await click(document.querySelector("[data-live-confirm]")!);
    await waitFor(() => expect(applied(calls)).toHaveLength(1));
    expect(screen.queryByRole("heading", { name: "Stream läuft gerade" })).not.toBeInTheDocument();
  });

  it("checks first in a foreign channel and names it on the button and in the toast", async () => {
    const calls = api((call) => standard(call));
    open({ foreign: "Beispielkanal" });
    await click(await rowButton());
    const button = await screen.findByRole("button", { name: "In Beispielkanal 1 zurückholen" });
    expect(applied(calls)).toHaveLength(0);
    await waitFor(() => expect(button).toBeEnabled());
    await click(button);
    await waitFor(() => expect(toastText()).toHaveTextContent("In Beispielkanal: 1 Element zurückgeholt"));
  });

  it("shows the new plan after plan_changed and in_use with its reason", async () => {
    let attempt = 0;
    api((call) => {
      if (!call.url.endsWith("/changes/restore")) {
        return standard(call, [entry(1)], plan({ counts: { full: 0, limited: 1, impossible: 0 },
          elements: [{ ...element, status: "limited" as never, issues: [{ code: "webhook_missing", name: "Log" }] }] }));
      }
      attempt += 1;
      return attempt === 1
        ? Response.json({ error: "plan_changed", plan: plan({ plan_id: "p2", counts: { full: 2, limited: 0, impossible: 0 } }) }, { status: 409 })
        : Response.json({ error: "in_use", used_by: [{ kind: "event", id: 1, name: "playing" }] }, { status: 409 });
    });
    open();
    await click(await rowButton());
    const view = within(screen.getByRole("complementary", { name: "Zurückholen prüfen" }));
    expect(await view.findByText(/Den Webhook „Log“ gibt es nicht mehr/u)).toBeInTheDocument();
    await click(view.getByRole("button", { name: "1 zurückholen" }));
    expect(await view.findByText("Inzwischen geändert, bitte noch einmal prüfen.")).toBeInTheDocument();
    await click(await view.findByRole("button", { name: "2 zurückholen" }));
    expect(await view.findByText(/wartende oder laufende Ausgabe/u)).toBeInTheDocument();
  });

  it("asks for a mode before it applies and sends the chosen one", async () => {
    const calls = api((call) => {
      if (!call.url.endsWith("/changes/restore/plan")) return standard(call);
      const chosen = Boolean(call.body.rules);
      return plan({ needs_choice: !chosen, applicable: chosen, related: [{ record_id: "r", name: "Sub", state: "changed",
        selected: true, modes: ["insert", "skip"], mode: chosen ? "skip" : null, variants: [], choices: null }] });
    });
    open();
    await click(await rowButton());
    const view = within(screen.getByRole("complementary", { name: "Zurückholen prüfen" }));
    expect(await view.findByText("Erst bei den zugehörigen Regeln wählen.")).toBeInTheDocument();
    await click(view.getByRole("button", { name: "Erst bei den zugehörigen Regeln wählen." }));
    expect(view.getByRole("radio", { name: /Spätere|einfügen/u })).toHaveFocus();
    await click(view.getByRole("radio", { name: /Nicht anfassen/u }));
    await waitFor(() => expect(view.getByRole("button", { name: "1 zurückholen" })).toBeEnabled());
    expect(calls.at(-1)!.body.rules).toEqual([{ record_id: "r", mode: "skip" }]);
  });
});

describe("Auswahl", () => {
  it("offers no box for system and protocol entries", async () => {
    api((call) => standard(call, [entry(1), entry(2, { actor: { kind: "system", id: null, login: null, role: null } }),
      entry(3, { action: "create", restorable: false })]));
    open();
    await rowButton();
    expect(document.querySelectorAll(".cl-row")).toHaveLength(3);
    expect(document.querySelectorAll(".cl-row input[type=checkbox]")).toHaveLength(1);
  });

  it("selects up to 200 entries of the trash, loading further pages, and names the limit", async () => {
    const page = (from: number) => Array.from({ length: 90 }, (_, index) => entry(from + index));
    api((call) => {
      if (!call.url.includes("/changes?")) return standard(call, page(1));
      const cursor = Number(new URL(call.url, "http://x").searchParams.get("cursor") ?? 0);
      return list(page(cursor * 90 + 1), cursor < 3 ? String(cursor + 1) : null);
    });
    open({ trash: true });
    await click(await screen.findByRole("checkbox", { name: "Alle auswählen (höchstens 200)" }));
    expect(await screen.findByRole("button", { name: "200 prüfen" })).toBeInTheDocument();
    expect(screen.getByText("200 ausgewählt (Höchstzahl)")).toBeInTheDocument();
  });
});

describe("Rückgängig nach dem Löschen", () => {
  const render = () => renderDashboard(<Toasts />);
  const undo = () => click(screen.getByRole("button", { name: "Rückgängig" }));

  it("restores the entry that deleted exactly this record", async () => {
    const calls = api((call) => standard(call, [entry(2), entry(1)]));
    render();
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-1" }));
    await undo();
    await waitFor(() => expect(toastText()).toHaveTextContent("1 Element zurückgeholt"));
    expect(applied(calls)[0]!.body).toEqual({ seqs: [1], plan_id: "p1" });
  });

  it("changes nothing if the entry is not certain", async () => {
    const calls = api((call) => standard(call, [entry(2)]));
    render();
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-1" }));
    await undo();
    await waitFor(() => expect(toastText()).toHaveTextContent("unter „Änderungen“"));
    expect(applied(calls)).toHaveLength(0);
  });

  it("brings a medium back by its id", async () => {
    const calls = api(() => ({}));
    render();
    act(() => toastDeleted("1234", "Medium gelöscht.", { kind: "media", key: "7", id: 7 }));
    await undo();
    await waitFor(() => expect(toastText()).toHaveTextContent("Medium zurückgeholt."));
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(["POST /api/c/1234/media/7/restore"]);
  });
});

const pageApi = (role: "manager" | "owner" | "admin", restorePlan: RestorePlan = plan()) => api((call) => {
  const path = new URL(call.url, "https://alertwerk.test").pathname;
  if (path === "/api/channels") return { user_id: "1234", channels: [
    { channelId: "1234", login: "beispielkanal", displayName: "Beispielkanal", status: "active", role }] };
  if (path.endsWith("/media/trash")) return { media: [{ id: 7, kind: "image", name: "Karte", bytes: 10, duration_ms: null,
    trashed_at: Date.now(), expires_at: Date.now() + 86_400_000, trim_start_ms: null, trim_end_ms: null, actor }] };
  if (path.endsWith("/media")) return { media: [], usage: { count: 1, bytes: 10, max_count: 100, max_bytes: 1000, trashed: { count: 1, bytes: 10 } } };
  if (path.endsWith("/status")) return { live_since: null, configured: {}, unconfigured: [], overlay_socket: { connected: false, count: 0 }, queue_size: 0 };
  if (path.includes("/changes")) return standard(call, [entry(1)], restorePlan);
  if (path.endsWith("/rules/counts")) return { counts: {} };
  if (path.endsWith("/topfi")) return { enabled: false, embed: {} };
  return { rules: [], alerts: [], lists: [], counters: [], members: [], config: {}, block_terms: [], links: {}, subscriptions: { ids: [] } };
});

describe("Rollen", () => {
  for (const [role, purges] of [["manager", false], ["owner", true], ["admin", true]] as const) {
    it(`${role}: restores from the media trash, purging ${purges ? "too" : "not"}`, async () => {
      pageApi(role);
      window.location.hash = "#material/medien";
      renderDashboard(<SettingsPage channelId="1234" />);
      await screen.findByText("Karte");
      const trash = within(document.querySelector<HTMLElement>(".media-trash")!);
      expect(trash.getByRole("button", { name: /Zurückholen/u })).toBeEnabled();
      expect(trash.queryByRole("button", { name: /Endgültig löschen/u }) !== null).toBe(purges);
    });

    it(`${role}: restores from the history`, async () => {
      const calls = pageApi(role);
      window.location.hash = "#changes";
      renderDashboard(<SettingsPage channelId="1234" />);
      await click(await rowButton());
      await waitFor(() => expect(applied(calls)).toHaveLength(1));
    });
  }
});

describe("Team", () => {
  const member = (seq: number, action: "create" | "delete") => entry(seq, { action, restorable: false,
    actor: { ...actor, role: "owner" }, elements: [{ kind: "member", key: "71", name: "beispiel_helfer",
      summary: { role: "manager" } }] });

  it("names added and removed managers as a protocol without a way back", async () => {
    api((call) => standard(call, [member(1, "delete"), member(2, "create")]));
    open();
    expect(await screen.findByRole("button", { name: /Manager „beispiel_helfer“ entfernt/u })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Manager „beispiel_helfer“ hinzugefügt/u })).toBeInTheDocument();
    expect(document.querySelectorAll(".cl-row .cl-flag")).toHaveLength(2);
    expect([...document.querySelectorAll(".cl-row .cl-flag")].map((flag) => flag.textContent)).toEqual(["Protokoll", "Protokoll"]);
    expect(document.querySelectorAll(".cl-row input[type=checkbox]")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /^Zurückholen/u })).not.toBeInTheDocument();
    expect(within(screen.getByRole("combobox", { name: "Art" })).getByRole("option", { name: "Team" })).toHaveValue("member");
    const side = within(screen.getByRole("complementary", { name: "Eintrag" }));
    expect(await side.findByText("Rollen lassen sich hier nicht zurückholen. Manager lädt der Besitzer unter „Team“ ein."))
      .toBeInTheDocument();
    expect(side.queryByText("Keine Einzelheiten gespeichert.")).not.toBeInTheDocument();
  });

  it("says once per comparison that an alert preview shows the media of today", async () => {
    const doc = (volume: number) => ({ name: "Alert", doc: { v: 2, volume, sound_media_id: null, layers: [],
      ai: { enabled: false, prompt: "" }, duration: { mode: "fixed", min_ms: 2000, max_ms: 2000 },
      tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false } } });
    const changed = entry(1, { action: "update", elements: [{ kind: "alert", key: "a", name: "Alert",
      summary: { fields: ["doc.sound"] } }] });
    api((call) => /\/changes\/\d+$/u.test(call.url) ? { ...changed, remaining_elements: 0, next_cursor: null,
      elements: [{ ...changed.elements[0], id: 1, refs: null, before: doc(0.5), after: doc(1),
        available: true }] } : standard(call, [changed]));
    open();
    const side = within(screen.getByRole("complementary", { name: "Eintrag" }));
    expect(await side.findAllByText("Die Vorschau zeigt die heutigen Medien.")).toHaveLength(1);
    expect(document.querySelectorAll(".cl-compare figure")).toHaveLength(2);
  });
});

describe("Ortswechsel und Doppelklick", () => {
  const complex = plan({ needs_choice: false, counts: { full: 0, limited: 1, impossible: 0 } });

  it("asks before „Rückgängig“ leaves unsaved alert changes, like any other navigation", async () => {
    pageApi("owner", complex);
    window.location.hash = "#alerts";
    renderDashboard(<SettingsPage channelId="1234" />);
    await screen.findByRole("navigation", { name: "Einstellungsbereiche" });
    await screen.findByText("Beispielkanal");
    const release = registerDraft("alerts", { dirty: true, save: async () => true, discard: () => undefined } as never);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-1" }));
    await click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(window.location.hash).toBe("#alerts");
    confirm.mockReturnValue(true);
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-1" }));
    await click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(window.location.hash).toBe("#changes"));
    expect(await screen.findByRole("complementary", { name: "Zurückholen prüfen" })).toBeInTheDocument();
    release();
  });

  it("names a foreign channel after „Rückgängig“ and sends it only once", async () => {
    const calls = api((call) => standard(call));
    const client = testClient();
    client.setQueryData(keys.channels, { user_id: "42", channels: [
      { channelId: "1234", login: "beispielkanal", displayName: "Beispielkanal", status: "active", role: "manager" }] });
    renderDashboard(<Toasts />, client);
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-1" }));
    const button = screen.getByRole("button", { name: "Rückgängig" });
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    await waitFor(() => expect(toastText()).toHaveTextContent("In Beispielkanal: 1 Element zurückgeholt"));
    expect(applied(calls).map((call) => call.url)).toEqual(["/api/c/1234/changes/restore"]);
  });

  it("applies once after a double click on „Zurückholen“", async () => {
    const calls = api((call) => standard(call));
    open();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Änderungen");
    const button = await rowButton();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    await waitFor(() => expect(toastText()).toHaveTextContent("1 Element zurückgeholt"));
    expect(applied(calls)).toHaveLength(1);
  });

  it("changes nothing if something else was opened while the plan was loading", async () => {
    const waiting: Array<(value: Response) => void> = [];
    const calls = api((call) => call.url.endsWith("/changes/restore/plan")
      ? new Promise<Response>((done) => waiting.push(done)) : standard(call, [entry(1), entry(2)]));
    open();
    await click(await rowButton());
    await click(screen.getByRole("button", { name: /^Regel „Regel 2“ gelöscht/u }));
    await act(async () => { for (const done of waiting) done(Response.json(plan())); });
    expect(applied(calls)).toHaveLength(0);
  });

  it("keeps the toast with its button longer and while it has focus", async () => {
    vi.useFakeTimers();
    renderDashboard(<Toasts />);
    act(() => toastDeleted("1234", "Regel gelöscht.", { kind: "rule", key: "rec-1" }));
    act(() => { vi.advanceTimersByTime(9_000); });
    const button = screen.getByRole("button", { name: "Rückgängig" });
    act(() => { button.focus(); });
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(button).toBeInTheDocument();
    act(() => { button.blur(); });
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByRole("button", { name: "Rückgängig" })).not.toBeInTheDocument();
  });
});
