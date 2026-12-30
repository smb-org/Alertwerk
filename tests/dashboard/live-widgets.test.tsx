import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { LiveDesk } from "../../src/dashboard/live/LiveDesk";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { renderDashboard } from "./test-utils";

const retryNote = "Erneut versuchen kann nur der Besitzer.";
const outdatedText = "Die Overlay-Seite in OBS kennt Widgets noch nicht. Lade die Browserquelle in OBS neu.";
const live = { shown_at: Date.UTC(2026, 0, 2, 20, 15), hide_at: Date.UTC(2026, 0, 3), notice: null };

function widget(patch: Partial<WidgetView> = {}): WidgetView {
  return {
    id: 7, record_id: "record-a", revision: 3, kind: "hot_words", name: "Hot Words", settings: { ...defaultHotWordsSettings() },
    place: DEFAULT_WIDGET_PLACE, live: null, chat: "ok", overlay_outdated: false, overlay_denied: false, address_host: null, address_revision: null, places: [{ overlay: "main", place: DEFAULT_WIDGET_PLACE }], shown_in: [], ...patch
  };
}

/** Der Kanal, wie ihn der Server kennt. */
let stored: WidgetView[];
let sent: string[];
let bodies: unknown[];
let reads: number;
let isListFailing: boolean;
/** Hält das Lesen der Widgets auf, solange es offen ist. */
let listGate: Promise<void> | null;
let liveSince: number | null;
let isStatusFailing: boolean;
let role: string;
/** Antwort auf den nächsten Schreibaufruf statt der üblichen; darf `stored` ändern. */
let answer: ((path: string) => Response | null) | null;

beforeEach(() => {
  stored = [widget()];
  sent = [];
  bodies = [];
  reads = 0;
  isListFailing = false;
  listGate = null;
  liveSince = null;
  isStatusFailing = false;
  role = "owner";
  answer = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    const method = init.method ?? "GET";
    if (path === "/api/channels") return Response.json({ user_id: "1234", channels: [
      { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role }
    ] });
    if (method === "GET" && path === "/widgets") {
      reads += 1;
      if (listGate) await listGate;
      return isListFailing ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ widgets: stored });
    }
    if (method === "GET" && path === "/status") {
      return isStatusFailing ? Response.json({ error: "internal" }, { status: 500 })
        : Response.json({ configured: {}, unconfigured: [], live_since: liveSince });
    }
    if (method === "GET" && path === "/events") return Response.json({ events: [] });
    if (method === "GET" && path === "/counters") return Response.json({ counters: [] });
    if (method === "GET" && path === "/rules") return Response.json({ rules: [] });
    if (method === "GET") return Response.json({});
    sent.push(path);
    if (init.body) bodies.push(JSON.parse(String(init.body)));
    const special = answer?.(path);
    if (special) return special;
    const [, id, action] = /^\/widgets\/(\d+)\/(show|hide)$/u.exec(path) ?? [];
    if (!action) return Response.json({});
    stored = stored.map((item) => item.id === Number(id) ? { ...item, live: action === "show" ? live : null } : item);
    return new Response(null, { status: 204 });
  }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const flush = () => act(() => new Promise<void>((done) => { setTimeout(done, 0); }));
const row = () => within(screen.getByRole("region", { name: "Widgets" }));
const show = () => row().getByRole("button", { name: "Einblenden: Hot Words" });
const hide = () => row().getByRole("button", { name: "Ausblenden: Hot Words" });
const reason = () => document.getElementById(show().getAttribute("aria-describedby")!);

/** Das Pult mit dem, was auf der Kanalseite dazugehört. */
async function open({ active = true } = {}) {
  const view = renderDashboard(<>
    <Toasts /><LiveAsk channelId="1234" channelName="Fixture Channel" />
    <LiveDesk channelId="1234" active={active} role={role} onOpenEvent={vi.fn()} onOpenView={vi.fn()} />
  </>);
  if (active) await waitFor(() => expect(reads).toBeGreaterThan(0));
  await flush();
  /** Fragt neu ab wie alle 5 s. */
  const poll = async () => {
    await act(async () => { await view.client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await flush();
  };
  return { ...view, poll };
}

describe("widgets on the desk", () => {
  it("shows one switch per widget with its state in words", async () => {
    stored = [widget(), widget({ id: 8, name: "Zweite Runde", live })];
    await open();
    expect(row().getByRole("heading", { name: "Widgets" })).toBeInTheDocument();
    const items = row().getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Hot Words");
    expect(items[0]).toHaveTextContent("Ausgeblendet · Chat verbunden");
    expect(items[1]).toHaveTextContent("Zweite Runde");
    expect(items[1]).toHaveTextContent("Eingeblendet seit 20:15 · Chat verbunden");
    expect(within(items[0]!).getByRole("button", { name: "Einblenden: Hot Words" })).toBeEnabled();
    expect(within(items[1]!).getByRole("button", { name: "Ausblenden: Zweite Runde" })).toBeEnabled();
  });

  it.each([["during a stream", false], ["with an unknown status", true]])(
    "asks before showing %s, but not before hiding", async (_, isUnknown) => {
    liveSince = Date.now() - 60_000;
    isStatusFailing = isUnknown;
    await open();
    fireEvent.click(show());
    expect(await screen.findByRole("button", { name: "Trotzdem einblenden" })).toBeInTheDocument();
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Trotzdem einblenden" }));

    await waitFor(() => expect(hide()).toBeEnabled());
    fireEvent.click(hide());
    await waitFor(() => expect(show()).toBeEnabled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sent).toEqual(["/widgets/7/show", "/widgets/7/hide"]);
  });

  it("sends the record id with showing and hiding", async () => {
    await open();
    fireEvent.click(show());
    await waitFor(() => expect(hide()).toBeEnabled());
    fireEvent.click(hide());
    await waitFor(() => expect(show()).toBeEnabled());
    expect(bodies).toEqual([{ expected_record_id: "record-a" }, { expected_record_id: "record-a" }]);
  });

  const blocking: Array<[WidgetView["chat"], string]> = [
    ["pending", "Chat wird eingerichtet …"],
    ["unauthorized", "Kanal ist nicht autorisiert"],
    ["no_slot", "Kein Chat-Platz frei. Höchstens zwei Kanäle nutzen den Chat."],
    ["error", "Chat-Abo fehlgeschlagen. Einzelheiten unter „Verbindung“."]
  ];

  it.each(blocking)("locks showing at %s and names the reason", async (chat, text) => {
    stored = [widget({ chat })];
    await open();
    expect(show()).toBeDisabled();
    expect(reason()).toHaveTextContent(`Ausgeblendet · ${text}`);
  });

  it.each(blocking)("still hides a shown widget at %s, then locks showing", async (chat, text) => {
    stored = [widget({ chat, live })];
    await open();
    expect(hide()).toBeEnabled();
    fireEvent.click(hide());

    await waitFor(() => expect(show()).toBeDisabled());
    expect(sent).toEqual(["/widgets/7/hide"]);
    expect(reason()).toHaveTextContent(`Ausgeblendet · ${text}`);
  });

  it.each(["owner", "admin"])("lets %s retry and reads the state again", async (as) => {
    role = as;
    stored = [widget({ chat: "no_slot" })];
    answer = () => { stored = [widget({ chat: "ok" })]; return null; };
    await open();
    fireEvent.click(row().getByRole("button", { name: "Erneut versuchen: Hot Words" }));

    await waitFor(() => expect(show()).toBeEnabled());
    expect(sent).toEqual(["/subscriptions/reconcile"]);
    expect(reason()).toHaveTextContent("Ausgeblendet · Chat verbunden");
  });

  it.each(["no_slot", "error"] as const)("tells a manager at %s who can retry", async (chat) => {
    role = "manager";
    stored = [widget({ chat })];
    await open();
    expect(reason()).toHaveTextContent(retryNote);
    expect(row().queryByRole("button", { name: /Erneut versuchen/u })).not.toBeInTheDocument();
  });

  it("stays off and names the reason when the chat is gone while showing", async () => {
    answer = () => {
      stored = [widget({ chat: "error" })];
      return Response.json({ error: "chat_unavailable" }, { status: 409 });
    };
    await open();
    fireEvent.click(show());

    expect(await screen.findByText("Der Chat ist gerade nicht verbunden.")).toBeInTheDocument();
    await waitFor(() => expect(show()).toBeDisabled());
    expect(reason()).toHaveTextContent("Ausgeblendet · Chat-Abo fehlgeschlagen.");
    expect(sent).toEqual(["/widgets/7/show"]);
  });

  it("names the limit of a round and an outdated overlay page while shown", async () => {
    stored = [widget({ live: { ...live, notice: "capped" }, overlay_outdated: true })];
    await open();
    expect(row().getByText(/Obergrenze erreicht\. Nicht alle Stimmen zählen\./u)).toBeInTheDocument();
    expect(row().getByText(outdatedText)).toBeInTheDocument();
  });

  it("locks a foreign page without an address and names the reason", async () => {
    stored = [widget({ kind: "web_page", name: "Seite", settings: { w: 800, h: 600 }, chat: "not_needed" })];
    await open();
    const button = row().getByRole("button", { name: "Einblenden: Seite" });
    expect(button).toBeDisabled();
    expect(document.getElementById(button.getAttribute("aria-describedby")!)).toHaveTextContent("Ausgeblendet · Adresse fehlt.");
  });

  it("still hides a shown foreign page and says why OBS shows nothing", async () => {
    stored = [widget({ kind: "web_page", name: "Seite", settings: { w: 800, h: 600 }, chat: "not_needed", live, overlay_denied: true })];
    await open();
    expect(row().getByText(/^Seitenberechtigungen der Browserquelle zu hoch\./u)).toBeInTheDocument();
    fireEvent.click(row().getByRole("button", { name: "Ausblenden: Seite" }));
    await waitFor(() => expect(row().getByRole("button", { name: "Einblenden: Seite" })).toBeDisabled());
    expect(sent).toEqual(["/widgets/7/hide"]);
  });

  it("stands last in the side column, below the stream", async () => {
    await open();
    const side = document.querySelector(".lv-side")!;
    expect(side.lastElementChild).toBe(screen.getByRole("region", { name: "Widgets" }));
    expect(side.lastElementChild!.previousElementSibling).toBe(screen.getByRole("region", { name: "Ereignisstrom" }));
  });

  it("stands below stage and stream over the whole width from three widgets on", async () => {
    stored = [1, 2, 3].map((id) => widget({ id, name: `Banner ${String(id)}`, kind: "text_image", chat: "not_needed",
      settings: { ...defaultTextImageSettings(), schedule: { every_min: 20, for_s: 30 }, items: id === 1 ? [] : [defaultTextImageItem()] } }));
    await open();
    await waitFor(() => expect(row().getAllByRole("listitem")).toHaveLength(3));
    expect(document.querySelector(".lv-grid")!.nextElementSibling).toBe(screen.getByRole("region", { name: "Widgets" }));
    expect(document.querySelector(".lv-side")!.children).toHaveLength(2);
    expect(row().getAllByRole("listitem").map((item) => item.querySelector(".wg-state")!.textContent)).toEqual([
      "Ausgeblendet · Noch kein Eintrag.", "Ausgeblendet · alle 20 Min. für 30 s", "Ausgeblendet · alle 20 Min. für 30 s"]);
    expect(row().getByRole("button", { name: "Einblenden: Banner 1" })).toBeDisabled();
    expect(row().getByRole("button", { name: "Einblenden: Banner 2" })).toBeEnabled();
  });

  it.each([["without a widget", false], ["while the list loads for the first time", true]])(
    "adds nothing %s", async (_, isLoading) => {
    stored = isLoading ? [widget()] : [];
    let finish = () => {};
    if (isLoading) listGate = new Promise((resolve) => { finish = resolve; });
    await open();
    expect(screen.queryByRole("region", { name: "Widgets" })).not.toBeInTheDocument();
    expect(document.querySelector(".lv-side")!.children).toHaveLength(2);
    finish();
    await flush();
  });

  it("says that the list cannot be read, keeps saying so during the next read, and loads again", async () => {
    isListFailing = true;
    const { client } = await open();
    expect(row().getByRole("heading", { name: "Widgets" })).toBeInTheDocument();
    expect(row().getByText("Widgets konnten nicht geladen werden.")).toBeInTheDocument();
    expect(document.querySelector(".lv-side")!.lastElementChild).toBe(screen.getByRole("region", { name: "Widgets" }));
    const button = row().getByRole("button", { name: "Neu laden" });

    let finish!: () => void;
    listGate = new Promise((resolve) => { finish = resolve; });
    act(() => { void client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await flush();
    expect(row().getByRole("button", { name: "Neu laden" })).toBe(button);
    finish();
    await flush();
    expect(row().getByRole("button", { name: "Neu laden" })).toBe(button);

    listGate = null;
    isListFailing = false;
    fireEvent.click(button);
    await waitFor(() => expect(show()).toBeEnabled());
    expect(row().queryByText("Widgets konnten nicht geladen werden.")).not.toBeInTheDocument();
  });

  it("keeps the last state when a later read fails", async () => {
    const { poll } = await open();
    isListFailing = true;
    await poll();
    expect(show()).toBeEnabled();
  });

  it("reads every 5 seconds, so a switch from the chat shows up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    stored = [widget({ live })];
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(hide()).toBeInTheDocument());
  });

  it("reads nothing while another view is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open({ active: false });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(reads).toBe(0);
  });

  it.each([["owner", true], ["manager", false]])("gets the role %s from the channel page", async (as, canRetry) => {
    role = as;
    stored = [widget({ chat: "no_slot" })];
    window.history.replaceState(null, "", "#live");
    renderDashboard(<SettingsPage channelId="1234" />);
    await screen.findByRole("region", { name: "Widgets" });
    expect(row().queryByRole("button", { name: "Erneut versuchen: Hot Words" }) !== null).toBe(canRetry);
    expect(row().queryByText(new RegExp(retryNote, "u")) === null).toBe(canRetry);
  });
});
