import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, keepPreviousData } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { releasePendingAbortableGates, waitForAbortableGate } from "../abort-aware-gate";
import { ApiError, displayError } from "../../src/dashboard/data/api";
import { keys } from "../../src/dashboard/data/keys";
import { EventLogSection } from "../../src/dashboard/event-log/EventLogSection";
import { phaseTexts, reasonTexts } from "../../src/dashboard/event-log/codes";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { renderDashboard } from "./test-utils";

type Call = { url: URL; method: string; body: unknown };
type Responder = (call: Call, signal?: AbortSignal | null) => Response | Promise<Response>;

function eventLog(respond: Responder, client?: QueryClient, extra?: ReactNode) {
  const calls: Call[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    let body: unknown;
    if (typeof init.body === "string") body = JSON.parse(init.body) as unknown;
    const call = { url, method: init.method ?? "GET", body };
    calls.push(call);
    return respond(call, init.signal);
  });
  vi.stubGlobal("fetch", fetcher);
  const view = renderDashboard(<><Toasts /><EventLogSection channelId="1234" active />{extra}</>, client);
  return { calls, view };
}

function eventCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.url.pathname.endsWith("/events"));
}

const event = { seq: 41, received_at: 1_735_812_000_000, type: "channel.follow", user_name: "Viewer",
  summary: "followed", status: "done", is_test: true };

afterEach(() => {
  cleanup();
  releasePendingAbortableGates();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Event-Log", () => {
  function openDetail(trace: unknown, playback: unknown, eventPatch: Record<string, unknown> = {}) {
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.url.pathname.endsWith("/events/41")) return Response.json({ event: { ...event, ...eventPatch },
        playback, trace, history: [], actions: [] });
      return Response.json({});
    });
  }

  const open = async () => {
    await waitFor(() => expect(document.querySelectorAll("button[data-event-seq]")).toHaveLength(1));
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await screen.findByRole("heading", { name: "Abspielen" });
  };
  const row = () => screen.queryByText("Szenen", { selector: "dt" })?.nextElementSibling?.textContent ?? null;
  const sceneList = [{ key: "main", name: "Gaming" }, { key: "irl", name: "IRL" }];

  it.each([
    ["mehreren Szenen", sceneList, [{ key: "main", name: "Gaming", state: "done" }, { key: "irl", name: "IRL", state: "started" },
      { key: "weg", name: null, state: "sent" }, { key: "main", name: "Gaming", state: "anders" }],
      "Gaming (beendet), IRL (gestartet), gelöschte Szene (gesendet), Gaming"],
    ["einer Szene und gelöschter Szene", sceneList.slice(0, 1), [{ key: "weg", name: null, state: "done" }],
      "gelöschte Szene (beendet)"],
    ["einer Szene", sceneList.slice(0, 1), [{ key: "main", name: "Gaming", state: "done" }], null],
    ["ohne Angabe", sceneList, undefined, null],
    ["leerer Angabe", sceneList, [], null]
  ])("nennt bei %s die Szenen unter „Abspielen“", async (_name, list, overlays, text) => {
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.url.pathname.endsWith("/events/41")) return Response.json({ event, playback: { scene: {}, overlays },
        trace: { rules: [] }, history: [], actions: [] });
      if (call.url.pathname.endsWith("/overlays")) return Response.json({ overlays: list });
      return Response.json({});
    });
    await open();
    await waitFor(() => expect(row()).toBe(text));
    const reach = /„Erneut abspielen“ spielt in allen Szenen des Alerts\./u;
    if (list.length > 1) expect(await screen.findByText(reach)).toBeInTheDocument();
    else expect(screen.queryByText(reach)).not.toBeInTheDocument();
  });

  const replayable = (overlays: unknown) => ({ event, playback: { scene: {}, overlays }, trace: { rules: [] }, history: [], actions: [] });

  it.each([
    ["umbenannte", [{ key: "main", name: "Gaming" }, { key: "irl", name: "Draußen" }], 2_000, "Gaming (beendet), Draußen (beendet)"],
    ["inzwischen gelöschte", [{ key: "main", name: "Gaming" }], 2_000, "Gaming (beendet), gelöschte Szene (beendet)"],
    ["der älteren Liste noch unbekannte", [{ key: "main", name: "Gaming" }], 0, "Gaming (beendet), IRL (beendet)"]
  ])("nennt eine %s Szene nach dem neueren Stand", async (_name, list, listAt, text) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const now = Date.now();
    client.setQueryData(keys.event("1234", 41), replayable([{ key: "main", name: "Gaming", state: "done" },
      { key: "irl", name: "IRL", state: "done" }]), { updatedAt: now + 1_000 });
    client.setQueryData(keys.overlays("1234"), list, { updatedAt: now + listAt });
    eventLog((call) => call.url.pathname.endsWith("/events")
      ? Response.json({ events: [event], next_before: null }) : Response.json({}), client);
    await open();
    expect(row()).toBe(text);
  });

  it.each([
    ["mehrere Szenen aus dem Status", [{ key: "main" }, { key: "irl" }], /^Die Wiedergabe spielt in allen Szenen des Alerts/u],
    ["nichts über Szenen", undefined, /^Die Wiedergabe spielt in allen Szenen des Alerts/u],
    ["nur eine Szene aus dem Status", [{ key: "main" }], /^Der Test erscheint sofort/u]
  ])("fragt vor dem Abspielen nach dem, was ohne die Liste bekannt ist: %s", async (_name, scenes, question) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(keys.status("1234"), { live_since: Date.now(), scenes });
    const { calls } = eventLog((call, signal) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.url.pathname.endsWith("/events/41")) return Response.json(replayable([{ key: "main", name: "Gaming", state: "done" }]));
      if (call.url.pathname.endsWith("/overlays")) return waitForAbortableGate(new Promise<Response>(() => {}), signal);
      return Response.json({});
    }, client, <LiveAsk channelId="1234" channelName="Beispielkanal" />);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Erneut abspielen" }));
    expect(await screen.findByText(question)).toBeInTheDocument();
    expect(calls.filter((call) => call.url.pathname.endsWith("/status"))).toEqual([]);
  });

  it("hides the selected rule for an alert test", async () => {
    openDetail({ reason: "alert_test", rules: [] }, { scene: {} }, { rule_id: null });
    await waitFor(() => expect(document.querySelectorAll("button[data-event-seq]")).toHaveLength(1));
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await screen.findByText("Alert-Test");
    expect(screen.queryByText("Ausgewählte Regel")).toBeNull();
    expect(screen.queryByText("Keine passende Regel")).toBeNull();
  });

  it("keeps the selected rule for other events and shows the played entry", async () => {
    openDetail({ reason: "no_rule", rules: [] },
      { scene: {}, media_choice: { media_id: 7, name: "Intro", kind: "video" } }, { rule_id: null });
    await waitFor(() => expect(document.querySelectorAll("button[data-event-seq]")).toHaveLength(1));
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await screen.findByText("Ausgewählte Regel");
    expect(await screen.findByText("Intro (Video)")).toBeVisible();
  });

  it("disables replay while the selected event details are still loading", async () => {
    let finishSecondDetail!: (response: Response) => void;
    const secondDetail = new Promise<Response>((resolve) => { finishSecondDetail = resolve; });
    const client = new QueryClient({ defaultOptions: { queries: {
      retry: false, gcTime: 0, placeholderData: keepPreviousData
    } } });
    eventLog((call, signal) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [
        { ...event, seq: 41 }, { ...event, seq: 42, user_name: "Second Viewer" }
      ], next_before: null });
      if (call.url.pathname.endsWith("/events/41")) return Response.json({ event: { ...event, seq: 41 },
        playback: { scene: {} }, trace: { rules: [] }, history: [], actions: [] });
      if (call.url.pathname.endsWith("/events/42")) return waitForAbortableGate(secondDetail, signal);
      return Response.json({});
    }, client);
    await waitFor(() => expect(document.querySelectorAll("button[data-event-seq]")).toHaveLength(2));

    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    const replay = await screen.findByRole("button", { name: "Erneut abspielen" });
    await waitFor(() => expect(replay).toBeEnabled());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="42"]')!);
    expect(replay).toBeDisabled();
    finishSecondDetail(Response.json({ event: { ...event, seq: 42 }, playback: { scene: {} },
      trace: { rules: [] }, history: [], actions: [] }));
    await waitFor(() => expect(replay).toBeEnabled());
  });

  it("keeps older-page requests on the applied filters and includes the whole end minute", async () => {
    const { calls } = eventLog((call) => call.url.pathname.endsWith("/events")
      ? Response.json({ events: [], next_before: 50 }) : Response.json({}));
    await waitFor(() => expect(eventCalls(calls).length).toBeGreaterThan(0));

    fireEvent.change(screen.getByLabelText("Ereignistyp"), { target: { value: "channel.follow" } });
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Quelle"), { target: { value: "test" } });
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(3));
    const to = screen.getByLabelText("Bis") as HTMLInputElement;
    to.value = "2025-01-02T12:30";
    fireEvent.change(screen.getByLabelText("Zeitraum"), { target: { value: "custom" } });
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(4));
    const appliedCall = eventCalls(calls)[3]!;
    const applied = appliedCall.url.searchParams;
    expect(applied.get("type")).toBe("channel.follow");
    expect(applied.get("test")).toBe("test");
    expect(applied.get("to")).toBe(String(Date.parse(to.value) + 59_999));
    expect(screen.getByRole("button", { name: "Ältere laden" })).toBeVisible();
    expect(document.querySelector("[data-log-count]")!.textContent).toMatch(/^\d+\+ Ereignisse$/);

    (screen.getByLabelText("Ereignistyp") as unknown as HTMLSelectElement).value = "channel.raid";
    (screen.getByLabelText("Quelle") as unknown as HTMLSelectElement).value = "real";
    (screen.getByLabelText("Nutzer") as HTMLInputElement).value = "changed_filter";
    fireEvent.click(screen.getByRole("button", { name: "Ältere laden" }));
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(5));
    const older = eventCalls(calls)[4]!.url.searchParams;
    expect(older.get("type")).toBe("channel.follow");
    expect(older.get("test")).toBe("test");
    expect(older.get("to")).toBe(applied.get("to"));
    expect(older.get("user")).toBeNull();
    expect(older.get("before")).toBe("50");
  });

  it("keeps draft filters unapplied after replay refresh and when reopening the log", async () => {
    let listNumber = 0;
    const { calls, view } = eventLog((call) => {
      if (call.url.pathname.endsWith("/events") && call.method === "GET") {
        listNumber += 1;
        return Response.json({ events: [event], next_before: null });
      }
      if (call.url.pathname.endsWith("/events/41/replay")) return Response.json({ seq: 91 }, { status: 202 });
      if (["/events/41", "/events/91"].some((suffix) => call.url.pathname.endsWith(suffix))) {
        return Response.json({ event: { ...event, version: "2", payload: {}, blocked: false },
          trace: { rules: [] }, playback: { scene: {} }, history: [], actions: [] });
      }
      return Response.json({});
    });
    await waitFor(() => expect(listNumber).toBe(1));

    (screen.getByLabelText("Nutzer") as HTMLInputElement).value = "applied_viewer";
    fireEvent.change(screen.getByLabelText("Ereignistyp"), { target: { value: "channel.follow" } });
    await waitFor(() => expect(listNumber).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: /Details zu/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Erneut abspielen" })).toBeEnabled());

    (screen.getByLabelText("Ereignistyp") as unknown as HTMLSelectElement).value = "channel.raid";
    (screen.getByLabelText("Nutzer") as HTMLInputElement).value = "draft_viewer";
    fireEvent.click(screen.getByRole("button", { name: "Erneut abspielen" }));
    await waitFor(() => expect(listNumber).toBe(3));
    const replayRefresh = eventCalls(calls)[2]!.url.searchParams;
    expect(replayRefresh.get("type")).toBe("channel.follow");
    expect(replayRefresh.get("user")).toBe("applied_viewer");

    view.rerender(<><Toasts /><EventLogSection channelId="1234" active={false} /></>);
    view.rerender(<><Toasts /><EventLogSection channelId="1234" active /></>);
    await waitFor(() => expect(listNumber).toBe(4));
    const reopen = eventCalls(calls)[3]!.url.searchParams;
    expect(reopen.get("type")).toBe("channel.follow");
    expect(reopen.get("user")).toBe("applied_viewer");
  });

  it("opens a requested event once, even when the filter hides it", async () => {
    const { view } = eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      const seq = Number(call.url.pathname.split("/").at(-1));
      if (seq === 7) return Response.json({ error: "event_not_found" }, { status: 404 });
      return Response.json({ event: { ...event, seq, user_name: `Viewer ${String(seq)}` }, trace: { rules: [] },
        playback: {}, history: [], actions: [] });
    });
    const show = (active: boolean, request?: { id: number; seq: number }) =>
      view.rerender(<><Toasts /><EventLogSection channelId="1234" active={active} request={request} /></>);
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());

    for (const id of [1, 2]) {
      show(false);
      show(true, { id, seq: 12 });
      expect(await screen.findByText("Viewer 12")).toBeInTheDocument();
      expect(document.querySelector("[data-event-log-detail-heading]")).toHaveFocus();
      expect(document.querySelector('[data-event-seq="12"]')).toBeNull();
    }
    fireEvent.click(within(document.querySelector<HTMLElement>(".event-log-layout")!).getByRole("button", { name: "Schließen" }));
    await waitFor(() => expect(document.querySelector("[data-event-log-list]")).toHaveFocus());

    // Verbraucht: Ein späterer Besuch beginnt wieder ohne Auswahl.
    show(false, { id: 2, seq: 12 });
    show(true, { id: 2, seq: 12 });
    expect(screen.getByText("Wähle ein Ereignis aus der Liste.")).toBeInTheDocument();

    show(false, { id: 2, seq: 12 });
    show(true, { id: 3, seq: 7 });
    expect(await screen.findByText(/Ereignisdetails konnten nicht geladen werden/u)).toBeInTheDocument();
  });

  it("uses semantic event-log cells and returns focus when closing announced details", async () => {
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.url.pathname.endsWith("/events/41")) return Response.json({ event: { ...event, version: "2", payload: {},
        blocked: false }, trace: { reason: "no_rule", rules: [] }, playback: { scene: {} },
        history: [{ at: event.received_at, status: "done", state: "done" }],
        actions: [{ type: "alert", state: "done", reason: null, at: event.received_at }] });
      return Response.json({});
    });
    await waitFor(() => expect(screen.getByRole("button", { name: /Details zu/ })).toBeInTheDocument());
    const list = screen.getByRole("region", { name: "Neueste Ereignisse" });
    expect(list.querySelectorAll("thead th")).toHaveLength(5);
    expect(list.querySelector("tbody tr")?.children).toHaveLength(5);
    expect(list.textContent).toContain("Neuer Follower");
    expect(list.textContent).toContain("Abgeschlossen");
    expect(list.textContent).not.toContain("channel.follow");
    expect(list.textContent).not.toContain("done");
    expect(screen.getByText("Ereignisse geladen.")).toBeInTheDocument();
    expect(document.querySelector("[data-event-log-detail]")).toHaveAttribute("aria-live", "polite");

    const rowButton = screen.getByRole("button", { name: /Details zu/ });
    fireEvent.click(rowButton);
    await waitFor(() => expect(screen.getByRole("button", { name: "Erneut abspielen" })).toBeEnabled());
    const detail = document.querySelector<HTMLElement>("[data-event-log-detail]")!;
    expect(detail.textContent).toContain("Keine passende Regel");
    expect(detail.textContent).toContain("Alert abspielen");
    expect(detail.textContent).toContain("Erledigt");
    expect(detail.textContent).not.toContain("no_rule");
    expect(detail.textContent).not.toContain("channel.follow");
    expect(detail.textContent).not.toContain("not_authorized");
    const detailsHeading = screen.getByRole("heading", { name: "Ereignisdetails" });
    expect(document.activeElement).toBe(detailsHeading);
    const aside = document.querySelector(".event-log-layout aside")!;
    expect(aside).toHaveAttribute("data-open", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(aside).toHaveAttribute("data-open", "false");
    expect(document.querySelector("[data-log-replay]")).toBeDisabled();
    await waitFor(() => expect(document.activeElement).toBe(rowButton));
  });

  it("displays Topfi rejection and local fallback diagnostics in the event details", async () => {
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.url.pathname.endsWith("/events/41")) return Response.json({ event: { ...event, type: "channel.cheer" },
        playback: { scene: {} }, trace: { rules: [] }, history: [],
        actions: [{ type: "topfi", state: "unknown", reason: "unsupported_type", fallback: true,
          http_status: 422, at: event.received_at }] });
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);

    const detail = await screen.findByText("Lokaler Ersatz-Alert");
    expect(detail).toBeInTheDocument();
    expect(document.querySelector("[data-event-log-detail]")?.textContent).toContain("Topfi kennt diese Ereignisart nicht");
  });

  it("keeps event detail payloads collapsed and shows readable routing, IDs, and playback metadata", async () => {
    const detailEvent = { seq: 52, message_id: "abcdefghijklmnop", received_at: Date.UTC(2025, 10, 30, 9, 46, 0),
      type: "channel.raid", version: "1", user_name: "Mara", summary: "raid", status: "done", is_test: true };
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [detailEvent], next_before: null });
      if (call.url.pathname.endsWith("/events/52")) return Response.json({ event: { ...detailEvent,
        payload: { viewers: 24 }, blocked: false, rule_id: 7 }, trace: { rules: [
        { id: 7, position: 0, name: "Mara willkommen heißen", outcome: "matched", conditions: [] }
      ] }, playback: { scene: { layers: [] }, delivery_id: "delivery-52" },
      history: [{ at: detailEvent.received_at, status: "done", state: "done" }],
      actions: [{ type: "alert", state: "done", reason: null, at: detailEvent.received_at }] });
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="52"]')).toBeInTheDocument());
    expect(screen.getByText("1 Ereignis")).toBeInTheDocument();
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="52"]')!);
    await waitFor(() => expect(document.querySelector("[data-event-log-detail]")?.textContent)
      .toContain("Schritt 1 · Mara willkommen heißen"));

    const detail = document.querySelector<HTMLElement>("[data-event-log-detail]")!;
    expect(detail.textContent).toContain("Test · 1");
    expect(detail.textContent).toContain("abcd…mnop");
    expect(detail.querySelector("[data-message-id-copy]")).toHaveAttribute("aria-label", "Nachrichten-ID kopieren");
    expect(detail.querySelector<HTMLDetailsElement>(".event-json")?.open).toBe(false);
    expect(detail.querySelector(".event-json summary")).toHaveTextContent("Payload anzeigen");
    expect(detail.textContent).toContain("Abgespielt um");
    expect(detail.textContent).toContain("Nur Overlay: Chat, Webhook, OBS und Zähler laufen nicht erneut.");
    expect([...detail.querySelectorAll("dt")].map((label) => label.textContent)).not.toContain("Regel");
    expect(detail.textContent).not.toContain("0. Mara willkommen heißen");
  });

  it("names a sub-only condition of a gift step by its sub field label", async () => {
    const giftEvent = { ...event, seq: 53, type: "channel.subscription.gift", is_test: false };
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [giftEvent], next_before: null });
      if (call.url.pathname.endsWith("/events/53")) return Response.json({ event: giftEvent, playback: {}, history: [], actions: [],
        trace: { rules: [{ id: 7, position: 0, name: "Aus Subs", outcome: "skipped", conditions: [
          { field: "ctx.duration_months", op: "gte", result: "false", actual: 1 },
          { field: "twitch.tier", op: "eq", result: "true", actual: "1000" },
          { field: "ctx.unknown_field", op: "eq", result: "false", actual: 1 }
        ] }] } });
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="53"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="53"]')!);
    await waitFor(() => expect(document.querySelector("[data-event-log-detail]")?.textContent).toContain("Schritt 1 · Aus Subs"));
    const labels = [...document.querySelectorAll("[data-event-log-detail] dt")].map((label) => label.textContent ?? "");
    expect(labels.some((label) => label.startsWith("Monate im Voraus "))).toBe(true);
    expect(labels.filter((label) => label.startsWith("Bedingung "))).toHaveLength(1);
  });

  it("shows the subscription-upgrade result, months, and notice status in event details", async () => {
    const cases = [
      { stamp: { v: 1, upgrade: true, kind: "tier", previous_tier: "1000",
        duration_months: 3, known: true, notice: "matched" }, expected: "Stufe 1 → Stufe 3 · 3 Monate im Voraus · Vorzustand bekannt · Chat-Meldung zugeordnet" },
      { stamp: { v: 1, upgrade: true, kind: "gift", previous_tier: "1000",
        duration_months: 1, known: true, notice: "timeout" }, expected: "Geschenk → Stufe 3 · Vorzustand bekannt · keine Chat-Meldung (Zeitlimit)" },
      { stamp: { v: 1, upgrade: false, kind: "none", previous_tier: null,
        duration_months: 1, known: true, notice: "none" }, expected: "Kein Upgrade · Vorzustand bekannt · nicht abgewartet" },
      { stamp: { v: 1, upgrade: false, kind: "none", previous_tier: null,
        duration_months: 1, known: false, notice: "none" }, expected: "Kein Upgrade · Vorzustand unbekannt · nicht abgewartet" },
      { stamp: { v: 1, upgrade: true, kind: "prime", previous_tier: "1000",
        duration_months: 3, known: false, notice: "matched" }, expected: "Prime → Stufe 3 · 3 Monate im Voraus · Vorzustand unbekannt · Chat-Meldung zugeordnet" }
    ];
    for (const [index, scenario] of cases.entries()) {
      const seq = 120 + index;
      const row = { ...event, seq, message_id: `fixture-sub-upgrade-${seq}`, user_name: "Fixture Viewer",
        type: "channel.subscribe", summary: "subscription upgrade" };
      const { view } = eventLog((call) => {
        if (call.url.pathname.endsWith("/events")) return Response.json({ events: [row], next_before: null });
        if (call.url.pathname.endsWith(`/events/${seq}`)) return Response.json({ event: { ...row,
          version: "1", payload: { broadcaster_user_id: "fixture-channel", user_id: "fixture-viewer",
            tier: "3000", is_gift: false, alertwerk_sub: scenario.stamp }, blocked: false },
        trace: { rules: [] }, playback: { scene: {} }, history: [], actions: [] });
        return Response.json({});
      });
      await waitFor(() => expect(document.querySelector(`[data-event-seq="${seq}"]`)).toBeInTheDocument());
      fireEvent.click(document.querySelector<HTMLButtonElement>(`[data-event-seq="${seq}"]`)!);
      await waitFor(() => expect(document.querySelector("[data-event-log-detail]")?.textContent)
        .toContain(scenario.expected));
      expect([...document.querySelectorAll("[data-event-log-detail] h3")].map((title) => title.textContent))
        .toEqual(["So wurde entschieden", "Eingang", "Abspielen", "Aktionen"]);
      expect([...document.querySelectorAll("[data-event-log-detail] dt")].map((label) => label.textContent))
        .toContain("Abo-Wechsel");
      view.unmount();
    }
  });

  it("shows prior-state knowledge and chat match status independently", async () => {
    const row = { ...event, seq: 128, message_id: "fixture-unknown-prior-matched", user_name: "Fixture Viewer",
      type: "channel.subscribe", summary: "subscription upgrade" };
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [row], next_before: null });
      if (call.url.pathname.endsWith("/events/128")) return Response.json({ event: { ...row,
        version: "1", payload: { broadcaster_user_id: "fixture-channel", user_id: "fixture-viewer",
          tier: "3000", is_gift: false, alertwerk_sub: { v: 1, upgrade: true, kind: "prime",
            previous_tier: "1000", duration_months: 3, known: false, notice: "matched" } }, blocked: false },
      trace: { rules: [] }, playback: { scene: {} }, history: [], actions: [] });
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="128"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="128"]')!);

    await waitFor(() => expect(document.querySelector("[data-event-log-detail]")?.textContent)
      .toContain("Vorzustand unbekannt · Chat-Meldung zugeordnet"));
  });

  it("clears selected details on refresh and ignores a stale detail response", async () => {
    let finishDetail!: (response: Response) => void;
    const detailResponse = new Promise<Response>((resolve) => { finishDetail = resolve; });
    const { calls } = eventLog((call, signal) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [event], next_before: null });
      if (call.url.pathname.endsWith("/events/41")) return waitForAbortableGate(detailResponse, signal);
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await waitFor(() => expect(document.querySelector("[data-event-log-detail]")).toHaveTextContent("werden geladen"));
    fireEvent.submit(document.querySelector<HTMLFormElement>("[data-event-log-filters]")!);
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(2));
    expect(document.querySelector(".event-log-layout aside")).toHaveAttribute("data-open", "false");
    expect(document.querySelector("[data-log-replay]")).toBeDisabled();
    finishDetail(Response.json({ event: { ...event, version: "2", payload: {} }, trace: { rules: [] },
      playback: { scene: {} }, history: [], actions: [] }));
    await waitFor(() => expect(document.querySelector("[data-event-log-detail]")).toHaveTextContent("Wähle ein Ereignis"));
  });

  it.each([
    ["replay_rate_limited", 429, "Minute"],
    ["replay_overlay_gone", 409, "Der Alert ist gelöscht, und die Szenen, in denen er lief, gibt es nicht mehr."]
  ])("localizes the replay error %s", async (code, status, text) => {
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [{ ...event, seq: 63 }], next_before: null });
      if (call.url.pathname.endsWith("/events/63")) return Response.json({ event: { ...event, seq: 63, version: "2", payload: {} },
        trace: { rules: [] }, playback: { scene: {} }, history: [], actions: [] });
      if (call.url.pathname.endsWith("/events/63/replay")) return Response.json({ error: code }, { status });
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="63"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="63"]')!);
    const replay = await screen.findByRole("button", { name: "Erneut abspielen" });
    await waitFor(() => expect(replay).toBeEnabled());
    fireEvent.click(replay);
    await waitFor(() => expect(document.querySelector("[data-toast]")).toHaveTextContent(text));
    expect(document.querySelector("[data-toast]")).not.toHaveTextContent(code);
  });

  it("recomputes relative Event-Log ranges on refresh but keeps pagination fixed", async () => {
    let now = 2_000_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { calls, view } = eventLog((call) => call.url.pathname.endsWith("/events")
      ? Response.json({ events: [], next_before: 80 }) : Response.json({}));
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Zeitraum"), { target: { value: "24h" } });
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(2));
    const initialCutoff = eventCalls(calls)[1]!.url.searchParams.get("from");
    expect(initialCutoff).toBe(String(now - 24 * 60 * 60 * 1_000));

    now += 24 * 60 * 60 * 1_000;
    await waitFor(() => expect(screen.getByRole("button", { name: "Ältere laden" })).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "Ältere laden" }));
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(3));
    expect(eventCalls(calls)[2]!.url.searchParams.get("from")).toBe(initialCutoff);
    expect(eventCalls(calls)[2]!.url.searchParams.get("before")).toBe("80");

    view.rerender(<><Toasts /><EventLogSection channelId="1234" active={false} /></>);
    view.rerender(<><Toasts /><EventLogSection channelId="1234" active /></>);
    await waitFor(() => expect(eventCalls(calls)).toHaveLength(4));
    expect(eventCalls(calls)[3]!.url.searchParams.get("from")).toBe(String(now - 24 * 60 * 60 * 1_000));
  });

  it("leaves payload strings and observed condition values verbatim", async () => {
    const verbatimEvent = { ...event, seq: 71, summary: "done" };
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [verbatimEvent], next_before: null });
      if (call.url.pathname.endsWith("/events/71")) return Response.json({ event: { ...verbatimEvent,
        payload: { type: "live", event_type: "channel.follow", status: "done", message: "done" }, blocked: false },
        trace: { rules: [{ id: 1, name: "Verbatim", outcome: "pending", conditions: [
          { field: "twitch.message", op: "eq", actual: "done", result: "pending" }
        ] }] }, playback: { scene: {} }, history: [], actions: [] });
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="71"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="71"]')!);
    await waitFor(() => expect(document.querySelector("[data-event-log-detail]")?.textContent).toContain("done"));
    const detail = document.querySelector<HTMLElement>("[data-event-log-detail]")!;
    expect(detail.querySelector("pre")?.textContent).toContain('"type": "live"');
    expect(detail.querySelector("pre")?.textContent).toContain('"message": "done"');
    expect(detail.querySelector("pre")?.textContent).toContain('"status": "done"');
    expect(detail.textContent).toContain("Ausstehend · Ist: done");
    expect(detail.textContent).not.toContain("Abgeschlossen · Abgeschlossen");
  });

  it("keeps diagnostic reason codes when a reason is not localized", async () => {
    const diagnosticEvent = { ...event, seq: 91 };
    eventLog((call) => {
      if (call.url.pathname.endsWith("/events")) return Response.json({ events: [diagnosticEvent], next_before: null });
      if (call.url.pathname.endsWith("/events/91")) return Response.json({ event: { ...diagnosticEvent,
        version: "2", payload: {} }, trace: { reason: "safe_unmapped_reason", rules: [] },
        playback: { scene: {} }, history: [], actions: [
          { type: "tts", state: "failed", reason: "unconfigured", at: event.received_at },
          { type: "tts", state: "failed", reason: "policy", at: event.received_at },
          { type: "tts", state: "failed", reason: "unavailable", at: event.received_at },
          { type: "tts", state: "failed", reason: "announcement_unavailable", at: event.received_at },
          { type: "tts", state: "failed", reason: "message_unavailable", at: event.received_at }
        ] });
      return Response.json({});
    });
    await waitFor(() => expect(document.querySelector('[data-event-seq="91"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="91"]')!);
    await waitFor(() => expect(document.querySelector("[data-event-log-detail]")?.textContent)
      .toContain("safe_unmapped_reason"));
    const detail = document.querySelector("[data-event-log-detail]")!.textContent ?? "";
    expect(detail).toContain("Nicht konfiguriert");
    expect(detail).toContain("Durch Richtlinie blockiert");
    expect(detail).toContain("Nicht verfügbar");
    expect(detail).toContain("Ansage nicht verfügbar");
    expect(detail).toContain("Nachricht nicht verfügbar");
    expect(detail).toContain("Weitere Information (safe_unmapped_reason)");
  });

  it("draws the rule path with stations and keeps an unknown trace format readable", async () => {
    let trace: unknown = { rules: [
      { id: 1, position: 0, name: "Groß", outcome: "miss", conditions: [{ field: "twitch.viewers", op: "gte", result: "false", actual: 5 }] },
      { id: 2, position: 1, name: "Alle", outcome: "matched", conditions: [], choice: { index: 0, weight_pct: 40, draw: 12.34 } }
    ] };
    eventLog((call) => call.url.pathname.endsWith("/events")
      ? Response.json({ events: [{ ...event, type: "channel.raid" }], next_before: null })
      : Response.json({ event: { ...event, type: "channel.raid", rule_id: 2, choice_index: 0 }, trace,
        playback: {}, history: [], actions: [] }));
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await screen.findByText("1 · Anteil 40 % · Zug 12,3");
    expect([...document.querySelectorAll(".event-path h4")].map((step) => step.textContent)).toEqual(["Schritt 1 · Groß", "Schritt 2 · Alle"]);
    expect(document.querySelector(".event-path")).toHaveAttribute("data-ev", "raid");
    expect(document.querySelector(".event-path")?.textContent).toContain("Nicht erfüllt · Ist: 5 Zuschauer");
    expect(document.querySelector("[data-event-log-detail]")?.textContent).toContain("Die Regel passte");

    trace = { v: 9, steps: ["alt"] };
    cleanup();
    eventLog((call) => call.url.pathname.endsWith("/events") ? Response.json({ events: [event], next_before: null })
      : Response.json({ event, trace, playback: {}, history: [], actions: [] }));
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await screen.findByText("Die Spur dieses Ereignisses hat ein unbekanntes Format.");
    expect(document.querySelector("[data-event-log-detail]")?.textContent).toContain('"alt"');
    expect(screen.queryByText("Keine Regel geprüft.")).toBeNull();
  });

  it("keeps the read position when newer events arrive above it", async () => {
    let rows = [event];
    const { view } = eventLog((call) => call.url.pathname.endsWith("/events")
      ? Response.json({ events: rows, next_before: null }) : Response.json({}));
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());
    const box = document.querySelector<HTMLElement>("[data-event-log-list]")!;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const index = [...document.querySelectorAll("tbody tr")].indexOf(this);
      return new DOMRect(0, this === box ? 0 : index * 44 - box.scrollTop, 100, 44);
    });
    box.scrollTop = 10;
    fireEvent.scroll(box);

    rows = [{ ...event, seq: 43 }, { ...event, seq: 42 }, event];
    view.rerender(<><Toasts /><EventLogSection channelId="1234" active={false} /></>);
    view.rerender(<><Toasts /><EventLogSection channelId="1234" active /></>);
    await waitFor(() => expect(document.querySelectorAll("tbody tr")).toHaveLength(3));
    expect(box.scrollTop).toBe(98); // zwei neue Zeilen darüber: 10 + 2 × 44
  });


  it("has a text for every reason, error and phase code the server writes", () => {
    const source = (file: string) => readFileSync(`src/${file}`, "utf8");
    const find = (file: string, pattern: RegExp) => [...source(file).matchAll(pattern)].map((match) => match[1]!);
    const topfi = /TOPFI_KNOWN_REASONS = new Set\(\[([^\]]*)\]/u.exec(source("topfi.ts"))![1]!;
    const codes = [
      ...["rules.ts", "channel.ts", "channel/ingest.ts", "channel/admin.ts"].flatMap((file) =>
        find(file, /\breason(?: =|:) "([a-z][a-z0-9_]*)"/gu)),
      ...find("channel/ingest.ts", /failPendingEvaluation\([^;]*?"([a-z_]+)"/gu),
      ...find("channel/evaluation.ts", /return "([a-z]+_[a-z_]+)";/gu),
      ...find("channel/stage.ts", /(?:error:|ttsIssue =) "([a-z_]+)"/gu),
      ...find("twitch.ts", /dropReason: "([a-z_]+)"/gu),
      ...find("stage.ts", /(?:error:|fail\()'(obs_[a-z_]+)'/gu),
      ...[...topfi.matchAll(/"([a-z_]+)"/gu)].map((match) => match[1]!)
    ];
    expect(codes.length).toBeGreaterThan(60);
    expect([...new Set(codes)].filter((code) => !reasonTexts[code])).toEqual([]);
    const phases = ["channel/topfi.ts", "channel/stage.ts"].flatMap((file) => find(file, /phase = '([a-z_]+)'/gu));
    expect([...new Set(phases)].filter((phase) => !phaseTexts[phase])).toEqual([]);
  });

  it("says why an alert expired that had no scene to play in", () => {
    const delivery = readFileSync("src/channel/delivery.ts", "utf8");
    for (const [code, text] of [["scene_closed", "Keine Szene mit diesem Alert war geöffnet"],
      ["no_scene", "In keiner Szene eingeschaltet"]] as const) {
      expect(delivery).toContain(`reason: "${code}"`);
      expect(reasonTexts[code]).toBe(text);
    }
    expect(displayError(new ApiError(409, "alert_not_in_scene"))).toBe("Dieser Alert ist in keiner Szene eingeschaltet.");
  });

  it("says that loading failed, not saving, and offers to reload", async () => {
    let broken = true;
    eventLog((call) => call.url.pathname.endsWith("/events") && broken ? Response.json({ error: "internal" }, { status: 500 })
      : Response.json({ events: [event], next_before: null }));
    await screen.findByRole("button", { name: "Neu laden" });
    expect(document.querySelector("[data-event-log-list]")?.textContent).toContain("Ereignisse konnten nicht geladen werden. Bitte erneut laden.");
    expect(document.body.textContent).not.toContain("gespeichert werden");
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Neu laden" }));
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());
  });

  it("filtert die Liste mit der Zeitleiste und hebt die Auswahl wieder auf", async () => {
    const buckets = Array.from({ length: 48 }, (_, index) => ({ from: index * 1_000, to: index * 1_000 + 999,
      count: index === 3 ? 2 : index === 40 ? 1 : 0 }));
    const { calls } = eventLog((call) => call.url.pathname.endsWith("/timeline")
      ? Response.json({ from: 0, to: 48 * 1_000 - 1, stored_from: null, buckets }) : Response.json({ events: [event], next_before: null }));
    const filled = await screen.findByRole("button", { name: /: 2 Ereignisse$/u });
    const bars = screen.getByRole("group", { name: "Ereignisse je Zeitabschnitt" }).querySelectorAll("button");
    expect(bars).toHaveLength(48);
    // Ein Tab-Halt, die Pfeiltasten wandern.
    expect([...bars].filter((bar) => bar.tabIndex === 0)).toEqual([bars[40]]);
    fireEvent.keyDown(bars[40]!, { key: "Home" });
    expect(document.activeElement).toBe(bars[0]);
    fireEvent.click(filled);
    await waitFor(() => expect(eventCalls(calls).at(-1)!.url.searchParams.get("from")).toBe("3000"));
    expect(eventCalls(calls).at(-1)!.url.searchParams.get("to")).toBe("3999");
    expect(filled).toHaveAttribute("aria-pressed", "true");
    // Die Leiste selbst zeigt weiter den ganzen Zeitraum.
    const timelineCalls = calls.filter((call) => call.url.pathname.endsWith("/timeline"));
    // Beim Wählen bleibt ihr Zeitraum stehen.
    expect(timelineCalls.every((call) => [null, "47999"].includes(call.url.searchParams.get("to")))).toBe(true);
    fireEvent.change(document.querySelector("[data-log-origin]")!, { target: { value: "real" } });
    await waitFor(() => expect(calls.at(-1)!.url.searchParams.get("test")).toBe("real"));
    expect(screen.queryByRole("button", { name: "Ganzer Zeitraum" })).toBeNull();
    await waitFor(() => expect(calls.some((call) => call.url.pathname.endsWith("/timeline") &&
      call.url.searchParams.get("test") === "real")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: /: 2 Ereignisse$/u }));
    fireEvent.click(await screen.findByRole("button", { name: "Ganzer Zeitraum" }));
    expect(screen.queryByRole("button", { name: "Ganzer Zeitraum" })).toBeNull();
  });

  it("zeigt Soll und Ist in den Worten des Katalogs", async () => {
    openDetail({ rules: [{ id: 1, name: "Stufe", outcome: "matched", conditions: [
      { field: "twitch.tier", op: "eq", result: "true", actual: "2000", value: "2000" },
      { field: "twitch.is_gift", op: "eq", result: "false", actual: true, value: false },
      { field: "twitch.user_id", op: "eq", result: "true", actual: "u1" }
    ] }] }, { scene: {} }, { rule_id: 1, type: "channel.subscribe" });
    await waitFor(() => expect(document.querySelector('[data-event-seq="41"]')).toBeInTheDocument());
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-event-seq="41"]')!);
    await screen.findByText("Bedingungen: Soll, Ergebnis und Ist");
    const path = document.querySelector(".event-path")!.textContent;
    expect(path).toContain("ist Stufe 2Erfüllt · Ist: Stufe 2");
    expect(path).toContain("ist NeinNicht erfüllt · Ist: Ja");
    expect(path).toContain("Erfüllt · Ist: u1");
  });
});
