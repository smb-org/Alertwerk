import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangesSection } from "../../src/dashboard/changes/ChangesSection";
import { requestCheck, setOpenChanges, toastDeleted } from "../../src/dashboard/changes/restore";
import { fieldValue, issueText } from "../../src/dashboard/changes/texts";
import { keys } from "../../src/dashboard/data/keys";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { registerDraft } from "../../src/dashboard/shell/drafts";
import { clearToast } from "../../src/dashboard/shell/toast";
import { Icon } from "../../src/dashboard/shell/icons";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import type { ChangeElementKind, ChangeListEntry, ChangeState, RestoreIssueCode, RestorePlan } from "../../src/shared/changes";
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
    "topfi_not_configured", "overlay_missing", "not_restorable", "address_kept", "address_missing"];

  it("has its own sentence for every code", () => {
    const texts = codes.map((code) => issueText({ code, name: "X", free: 2 }, { new_name: "Neu" }));
    expect(new Set(texts).size).toBe(codes.length);
    const unknown = issueText({ code: "later" as RestoreIssueCode }, {});
    expect(texts).not.toContain(unknown);
  });
});

describe("Unbekannte Art", () => {
  it("zeigt einen Eintrag unbekannter Art lesbar", async () => {
    const scene = entry(1, { restorable: false,
      elements: [{ kind: "gadget" as ChangeElementKind, key: "szene", name: "Hochformat", summary: {} }] });
    api((call) => /\/changes\/\d+$/u.test(call.url) ? { ...scene, remaining_elements: 0, next_cursor: null,
      elements: [{ ...scene.elements[0], id: 1, refs: null, before: { name: "Hochformat", w: 1080, h: 1920 }, after: null,
        available: true }] } : standard(call, [scene]));
    open();
    expect(await screen.findByRole("button", { name: /^Element „Hochformat“ gelöscht/u })).toBeInTheDocument();
    const side = screen.getByRole("complementary", { name: "Eintrag" });
    expect(await within(side).findByRole("heading", { name: "Element „Hochformat“ gelöscht" })).toBeInTheDocument();
    expect(await within(side).findByText("kein Rückweg")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Zurückholen/u })).not.toBeInTheDocument();
    const kinds = within(screen.getByRole<HTMLOptionElement>("option", { name: "Alle Arten" }).parentElement!).getAllByRole("option");
    expect(kinds.map((option) => option.getAttribute("value"))).toEqual(["", "alert", "rule", "rule_order", "media",
      "counter", "list", "list_members", "widget", "overlay", "settings", "topfi_secret", "webhook_target", "link", "channel", "oauth",
      "migration", "member"]);
  });
});

describe("Szenen", () => {
  it("benennt einen Eintrag zu einer Szene und zeigt, was sich an ihr geändert hat", async () => {
    const scene = entry(1, { action: "update", restorable: false,
      elements: [{ kind: "overlay", key: "szene", name: "Hochformat", summary: { fields: ["name", "w", "h"] } }] });
    api((call) => /\/changes\/\d+$/u.test(call.url) ? { ...scene, remaining_elements: 0, next_cursor: null,
      elements: [{ ...scene.elements[0], id: 1, refs: null, before: { name: "Hochformat", w: 1080, h: 1920 },
        after: { name: "Hoch", w: 720, h: 1280 }, available: true }] } : standard(call, [scene]));
    open();
    expect(await screen.findByRole("button", { name: /^Szene „Hochformat“ geändert/u })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Szenen" })).toHaveValue("overlay");
    const side = screen.getByRole("complementary", { name: "Eintrag" });
    for (const text of ["Breite", "1080", "720", "Höhe", "1920", "1280"]) expect(await within(side).findByText(text)).toBeInTheDocument();
  });

  it("sagt ohne Schlüssel, in welchen Szenen ein Alert läuft und in welcher Topfi", () => {
    const places = (...rows: unknown[]) => fieldValue("places", { doc: {}, places: rows } as unknown as ChangeState, null);
    expect(places()).toBe("erste Szene an");
    expect(places(["main", null, null, null, 0], ["schluessel", 5, 60.5, 30, 1], ["zwei", null, null, null, 0]))
      .toBe("erste Szene aus; weitere Szene an (X 5 %, Y 60,5 %, Breite 30 %); weitere Szene aus");
    expect(fieldValue("places", { doc: {} } as unknown as ChangeState, null)).toBe("keine Angabe");
    const notInMain = { doc: {}, places: [["schluessel", null, null, null, 1]], in_main: false } as unknown as ChangeState;
    expect(fieldValue("places", notInMain, null)).toBe("nicht in der ersten Szene; weitere Szene an");
    expect(fieldValue("in_main", notInMain, null)).toBe("nicht in der ersten Szene");
    expect(fieldValue("overlay", { overlay: "main" } as unknown as ChangeState, null)).toBe("erste Szene");
    expect(fieldValue("overlay", { overlay: "schluessel" } as unknown as ChangeState, null)).toBe("weitere Szene");
  });
});

describe("Szenen beim Namen", () => {
  const item = (kind: ChangeElementKind, key: string, name: string) => ({ kind, key, name, summary: {} });
  const copy = (total: number) => entry(1, { action: "create", restorable: false, element_count: total,
    elements: [item("overlay", "neu", "IRL"), ...Array.from({ length: Math.min(total, 5) - 1 },
      (_, index) => item("alert", `a${String(index)}`, `Alert ${String(index)}`))] });
  const rotated = (key: string, name: string) => entry(1, { action: "rotate", restorable: false,
    elements: [item("link", key, name)] });

  it.each([2, 12])("nennt eine kopierte Szene mit %i Elementen", async (total) => {
    api((call) => standard(call, [copy(total)]));
    open();
    expect(await screen.findByRole("button", { name: /^Szene „IRL“ als Kopie angelegt/u })).toBeInTheDocument();
    const side = screen.getByRole("complementary", { name: "Eintrag" });
    expect(await within(side).findByRole("heading", { name: "Szene „IRL“ als Kopie angelegt" })).toBeInTheDocument();
    expect(within(side).getByText("Protokoll")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Zurück(holen|setzen)/u })).not.toBeInTheDocument();
  });

  it.each([
    ["overlay", "overlay", "Adresse der ersten Szene neu erzeugt"],
    ["goal", "goal", "Goal-Link neu erzeugt"],
    ["schluessel", "IRL", "Adresse der Szene „IRL“ neu erzeugt"],
    ["schluessel", "overlay", "Adresse der Szene „overlay“ neu erzeugt"],
    ["schluessel", "goal", "Adresse der Szene „goal“ neu erzeugt"]
  ])("nennt die neue Adresse von %s (%s)", async (key, name, title) => {
    api((call) => standard(call, [rotated(key, name)]));
    open();
    expect(await screen.findByRole("button", { name: new RegExp(`^${title}`, "u") })).toBeInTheDocument();
  });

  const places = entry(1, { action: "update", restorable: false,
    elements: [{ kind: "alert", key: "a", name: "Tanz", summary: { fields: ["places"] } }] });
  const widget = entry(2, { action: "update", restorable: false,
    elements: [{ kind: "widget", key: "w", name: "Wörter", summary: { fields: ["places"] } }] });
  const topfi = entry(3, { action: "update", restorable: false,
    elements: [{ kind: "settings", key: "topfi", name: "topfi", summary: { fields: ["overlay"] } }] });
  const states = new Map<number, [ChangeState, ChangeState]>([
    [1, [{ name: "Tanz", doc: {}, places: [] }, { name: "Tanz", doc: {}, places: [["irl", 5, 10, 30, 1], ["weg", null, null, null, 0]] }]],
    [2, [{ name: "Wörter", places: [["main", 1, 2, 30]] }, { name: "Wörter", places: [["irl", 3, 4, 40]] }]],
    [3, [{ overlay: "main" }, { overlay: "weg" }]]
  ] as unknown as Array<[number, [ChangeState, ChangeState]]>);
  const scenes = { overlays: [{ key: "main", name: "Gaming" }, { key: "irl", name: "IRL" }] };

  function show(found: ChangeListEntry, overlays: () => unknown) {
    api((call) => {
      if (call.url.endsWith("/overlays")) return overlays();
      if (!/\/changes\/\d+$/u.test(call.url)) return standard(call, [found]);
      const [before, after] = states.get(found.seq)!;
      return { ...found, remaining_elements: 0, next_cursor: null,
        elements: [{ ...found.elements[0], id: 1, refs: null, before, after, available: true }] };
    });
    open();
    return screen.getByRole("complementary", { name: "Eintrag" });
  }

  it.each([
    [places, ["Gaming an", "Gaming an; IRL an (X 5 %, Y 10 %, Breite 30 %); gelöschte Szene aus"]],
    [widget, ["X 1 %, Y 2 %, Breite 30 %", "IRL: X 3 %, Y 4 %, Breite 40 %"]],
    [topfi, ["Gaming", "gelöschte Szene"]]
  ])("nennt die Szenen von heute (%#)", async (found, texts) => {
    const side = show(found, () => scenes);
    for (const text of texts) expect(await within(side).findByText(text)).toBeInTheDocument();
  });

  it.each([
    ["solange die Szenen laden", () => new Promise(() => undefined)],
    ["wenn die Szenen nicht laden", () => Response.json({ error: "request_failed" }, { status: 500 })]
  ])("bleibt lesbar, %s", async (_, overlays) => {
    const side = show(places, overlays);
    expect(await within(side).findByText("erste Szene an")).toBeInTheDocument();
    expect(within(side).getByText("erste Szene an; weitere Szene an (X 5 %, Y 10 %, Breite 30 %); weitere Szene aus"))
      .toBeInTheDocument();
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
  for (const role of ["manager", "owner", "admin"] as const) {
    it(`${role}: restores from the media trash, purging too`, async () => {
      pageApi(role);
      window.location.hash = "#material/medien";
      renderDashboard(<SettingsPage channelId="1234" />);
      await screen.findByText("Karte");
      const trash = within(document.querySelector<HTMLElement>(".media-trash")!);
      expect(trash.getByRole("button", { name: /Zurückholen/u })).toBeEnabled();
      expect(trash.getByRole("button", { name: /Endgültig löschen/u })).toBeEnabled();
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

describe("Widgets", () => {
  const settings = { entries: 5, min_persons: 2, operators: "mods", auto_hide_min: null as number | null, extra_fillers: [] as string[],
    ignored_logins: ["fossabot"], v: 1 };
  /** Der Stand, wie der Server ihn liefert: Spalten der Tabelle, `settings` samt `v`, dazu die Plätze. */
  const stored = (change: { name?: string; settings?: Partial<typeof settings> | string; places?: unknown[] } = {}) => ({
    id: 1, record_id: "w-1", kind: "hot_words", name: change.name ?? "Hot Words", revision: 3, updated_at: 1,
    settings: typeof change.settings === "string" ? change.settings : { ...settings, ...change.settings },
    places: change.places ?? [["main", 3, 5, 29]] });
  const widget = (action: "create" | "update" | "delete", fields?: string[]) => entry(1, { action,
    elements: [{ kind: "widget", key: "w-1", name: "Hot Words", summary: fields ? { fields } : {} }] });

  async function detail(changed: ChangeListEntry, before: unknown, after: unknown, available = true, media: unknown[] = []) {
    api((call) => call.url.endsWith("/media") ? { media } : /\/changes\/\d+$/u.test(call.url) ? { ...changed, remaining_elements: 0, next_cursor: null,
      elements: [{ ...changed.elements[0], id: 1, refs: null, before, after, available }] } : standard(call, [changed]));
    open();
    const side = screen.getByRole("complementary", { name: "Eintrag" });
    await waitFor(() => expect(side.querySelector(".cl-fields, .cl-facts")).not.toBeNull());
    return side;
  }
  const rows = (side: HTMLElement) => [...side.querySelectorAll(".cl-fields tbody tr")]
    .map((row) => [...row.children].map((cell) => cell.textContent));
  const facts = (side: HTMLElement) => [...side.querySelectorAll(".cl-facts > div")]
    .map((row) => [...row.children].map((cell) => cell.textContent));

  it("names a widget with its own symbol", async () => {
    api((call) => standard(call, [widget("delete")]));
    open();
    const button = await screen.findByRole("button", { name: /^Widget „Hot Words“ gelöscht/u });
    const expected = render(<Icon name="widgets" size={18} />).container.querySelector("svg")!.innerHTML;
    expect(button.closest("li")!.querySelector(".cl-icon svg")!.innerHTML).toBe(expected);
  });

  it("puts every changed field and the place into words, without unchanged ones and without `v`", async () => {
    const side = await detail(widget("update", ["name", "places", "settings"]), stored(), stored({ name: "Wörter",
      settings: { entries: 8, min_persons: 1, operators: "broadcaster", auto_hide_min: 30, extra_fillers: ["halt", "so"],
        ignored_logins: [], v: 2 }, places: [["main", 10.5, 20, 40]] }));
    expect(rows(side)).toEqual([
      ["Name", "Hot Words", "Wörter"],
      ["Einträge", "5", "8"],
      ["Wort erscheint ab", "2 Personen", "1 Person"],
      ["Selbst ausblenden nach", "nach 6 Stunden", "30 Minuten"],
      ["Im Chat bedienen", "Streamer und Mods", "nur Streamer"],
      ["Eigene Füllwörter", "keine", "halt, so"],
      ["Bots, die nicht zählen", "fossabot", "keine"],
      ["Platz", "X 3 %, Y 5 %, Breite 29 %", "X 10,5 %, Y 20 %, Breite 40 %"]
    ]);
  });

  it("has a row only for the settings that changed", async () => {
    const side = await detail(widget("update", ["settings"]), stored({ settings: { auto_hide_min: 1 } }), stored());
    expect(rows(side)).toEqual([["Selbst ausblenden nach", "1 Minute", "nach 6 Stunden"]]);
  });

  it("keeps one row for settings it cannot compare", async () => {
    const side = await detail(widget("update", ["settings"]), stored({ settings: "{kaputt" }), stored());
    expect(rows(side)).toEqual([["Einstellungen", "nicht lesbar", "eigene Angaben"]]);
  });

  it("does not claim which settings changed if the state afterwards is unknown", async () => {
    const side = await detail(widget("update", ["settings"]), stored(), null, false);
    expect(rows(side)).toEqual([["Einstellungen", "eigene Angaben", "nicht mehr vorhanden"]]);
  });

  it.each(["create", "delete"] as const)("shows the state of a widget after „%s“", async (action) => {
    const state = stored();
    const side = await detail(widget(action), action === "delete" ? state : null, action === "create" ? state : null);
    expect(facts(side)).toEqual([
      ["Name", "Hot Words"], ["Einträge", "5"], ["Wort erscheint ab", "2 Personen"], ["Selbst ausblenden nach", "nach 6 Stunden"],
      ["Im Chat bedienen", "Streamer und Mods"], ["Eigene Füllwörter", "keine"], ["Bots, die nicht zählen", "fossabot"],
      ["Platz", "X 3 %, Y 5 %, Breite 29 %"]
    ]);
  });

  it("puts „Text und Bild“ into words", async () => {
    const item = { media_id: null as number | null, text: "", font: "Schibsted Grotesk", size: "m", color: "#f1f5ee", background: null };
    const state = (settings: object) => ({ ...stored(), kind: "text_image", settings: { v: 1, ...settings } });
    const old = { items: [], rotate_s: 10, schedule: null, format: "banner" };
    const side = await detail(widget("update", ["settings"]), state(old), state({ rotate_s: 15, schedule: { every_min: 20, for_s: 30 },
      format: "strip", items: [{ ...item, text: "Folge\n@kanal", media_id: 4 }, { ...item, media_id: 5 }, { ...item, text: "Rabatt" }] }));
    expect(rows(side)).toEqual([
      ["Format", "Banner 4:1", "Streifen 8:1"],
      ["Zeigen", "dauernd", "alle 20 Min. für 30 s"],
      ["Wechsel", "alle 10 s", "alle 15 s"],
      ["Einträge", "keine", "1. „Folge @kanal“ mit Bild; 2. Bild; 3. „Rabatt“"]
    ]);
  });

  it("names what changed in an entry of „Text und Bild“ apart from its text", async () => {
    const item = { media_id: null as number | null, text: "", font: "Schibsted Grotesk", size: "m", color: "#f1f5ee",
      background: null as string | null };
    const state = (items: object[]) => ({ ...stored(), kind: "text_image", settings: { v: 1, items, rotate_s: 10, schedule: null, format: "banner" } });
    const same = { ...item, text: "Rabatt" };
    const side = await detail(widget("update", ["settings"]),
      state([{ ...item, text: "Folge", media_id: 4 }, same, { ...item, media_id: 4 }]),
      state([{ ...item, text: "Folge", media_id: 4, font: "Commit Mono", size: "l", color: "#ff0000", background: "#182c2b" }, same,
        { ...item, media_id: 5 }]), true, [{ id: 4, name: "Logo A" }]);
    await waitFor(() => expect(rows(side)).toEqual([["Einträge",
      "1. „Folge“ mit Bild (Schrift Schibsted Grotesk, Größe Mittel, Farbe #f1f5ee, Hintergrund durchsichtig); 2. „Rabatt“; 3. Bild (Logo A)",
      "1. „Folge“ mit Bild (Schrift Commit Mono, Größe Groß, Farbe #ff0000, Hintergrund #182c2b); 2. „Rabatt“; 3. Bild (Bild Nr. 5)"]]));
  });

  const page = (change: Record<string, unknown> = {}) => ({ ...stored(), kind: "web_page", name: "Spendenziel",
    settings: { v: 1, w: 800, h: 600 }, ...change });
  const pageEntry = (action: "create" | "update" | "delete", summary: Record<string, unknown>) => entry(1, { action,
    elements: [{ kind: "widget", key: "w-1", name: "Spendenziel", summary }] });

  it.each([
    ["die erste Adresse", null, "widget.example", ["Adresse", "keine", "widget.example"]],
    ["einen neuen Host", "widget.example", "neu.widget.example", ["Adresse", "widget.example", "neu.widget.example"]],
    ["denselben Host", "widget.example", "widget.example", ["Adresse", "widget.example", "widget.example, anderer Inhalt"]]
  ])("zeigt für %s eine Zeile „Adresse“", async (_, before, after, row) => {
    const side = await detail(pageEntry("update", { fields: ["address"], address_host: after, address_host_before: before }),
      page(), page());
    expect(rows(side)).toEqual([row]);
  });

  it("zeigt ohne Änderung der Adresse keine Zeile dafür und nennt die Größe als Breite und Höhe", async () => {
    const side = await detail(pageEntry("update", { fields: ["name", "settings"] }), page(),
      page({ name: "Ziel", settings: { v: 1, w: 1280, h: 720 } }));
    expect(rows(side)).toEqual([["Name", "Spendenziel", "Ziel"], ["Breite", "800", "1280"], ["Höhe", "600", "720"]]);
  });

  it.each([
    ["mit Adresse angelegt", { address_host: "widget.example", address_host_before: null }, [["Adresse", "widget.example"]]],
    ["ohne Adresse angelegt", {}, []]
  ])("nennt bei einer fremden Seite, %s, was da ist", async (_, summary, address) => {
    const side = await detail(pageEntry("create", summary), null, page());
    expect(facts(side)).toEqual([["Name", "Spendenziel"], ...address, ["Breite", "800"], ["Höhe", "600"],
      ["Platz", "X 3 %, Y 5 %, Breite 29 %"]]);
  });

  const found = { ...element, kind: "widget" as const, key: "w-1", name: "Spendenziel" };

  it.each([
    ["impossible", "address_kept", "Die Adresse kommt nicht zurück. Es bleibt die heutige.", true],
    ["limited", "address_kept", "Die Adresse kommt nicht zurück. Es bleibt die heutige.", false],
    ["limited", "address_missing", "Die Adresse kommt nicht zurück. Trage sie danach neu ein.", false]
  ] as const)("sagt beim Prüfen (%s, %s), dass die Adresse nicht zurückkommt", async (status, code, text, locked) => {
    const check = plan({ elements: [{ ...found, status, issues: [{ code }] }], applicable: !locked,
      counts: { full: 0, limited: locked ? 0 : 1, impossible: locked ? 1 : 0 } });
    const calls = api((call) => standard(call, [widget("delete")], check));
    open();
    await click(await screen.findByRole("button", { name: "Zurückholen: Widget „Hot Words“ gelöscht" }));
    const view = await screen.findByRole("complementary", { name: "Zurückholen prüfen" });
    await waitFor(() => expect(view).toHaveTextContent(`Widget „Spendenziel“: ${text}`));
    const button = within(view).getByRole("button", { name: /^\d zurückholen$/u });
    if (locked) expect(button).toBeDisabled(); else expect(button).toBeEnabled();
    expect(applied(calls)).toHaveLength(0);
  });

  it("öffnet nach „Rückgängig“ die Prüfung mit dem Hinweis", async () => {
    const check = plan({ elements: [{ ...found, status: "limited", issues: [{ code: "address_missing" }] }],
      counts: { full: 0, limited: 1, impossible: 0 } });
    const calls = api((call) => standard(call, [widget("delete")], check));
    setOpenChanges((then) => then());
    const view = open();
    act(() => toastDeleted("1234", "Widget gelöscht.", { kind: "widget", key: "w-1" }));
    await click(screen.getByRole("button", { name: "Rückgängig" }));
    const side = await screen.findByRole("complementary", { name: "Zurückholen prüfen" });
    await waitFor(() => expect(side).toHaveTextContent("Die Adresse kommt nicht zurück. Trage sie danach neu ein."));
    expect(applied(calls)).toHaveLength(0);
    setOpenChanges(null);
    view.unmount();
  });

  it("says in the check view why a deleted widget does not come back as it was", async () => {
    const found = { ...element, kind: "widget" as const, key: "w-1", name: "Hot Words" };
    const check = plan({ elements: [
      { ...found, status: "impossible", issues: [{ code: "limit_reached", free: 0 }] },
      { ...found, key: "w-2", name: "Runde", status: "limited", new_name: "Runde 2", issues: [{ code: "name_taken" }] }
    ], counts: { full: 0, limited: 1, impossible: 1 } });
    api((call) => standard(call, [widget("delete")], check));
    open();
    await click(await screen.findByRole("button", { name: "Zurückholen: Widget „Hot Words“ gelöscht" }));
    const view = await screen.findByRole("complementary", { name: "Zurückholen prüfen" });
    await waitFor(() => expect(view).toHaveTextContent("Widget „Hot Words“: Die Höchstzahl ist erreicht: Platz für 0."));
    expect(view).toHaveTextContent("Widget „Runde“: Der Name ist inzwischen vergeben. Kommt als „Runde 2“ zurück.");
  });
});
