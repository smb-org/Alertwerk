import { summaryExtra } from "../../src/dashboard/event-log/codes";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveDesk } from "../../src/dashboard/live/LiveDesk";
import { testBodyFields, testFields } from "../../src/dashboard/live/test-values";
import { renderDashboard } from "./test-utils";

type Call = { path: string; search: string; method: string; body?: Record<string, unknown> };

function api(events: unknown[] = [], rules?: unknown[]) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    calls.push({ path: url.pathname, search: url.search, method: init.method ?? "GET",
      ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    if (url.pathname.endsWith("/events")) return Response.json({ events });
    if (url.pathname.endsWith("/counters")) return Response.json({ counters: [] });
    if (rules && url.pathname.endsWith("/rules")) return Response.json({ rules });
    return Response.json({});
  }));
  return calls;
}

const desk = (active = true, onOpenEvent = vi.fn()) =>
  <LiveDesk channelId="1234" active={active} onOpenEvent={onOpenEvent} onOpenView={vi.fn()} />;
const tests = (calls: Call[]) => calls.filter((call) => call.path.endsWith("/test"));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Pult", () => {
  it("sends exactly one test per tile, also for a double click", async () => {
    const calls = api();
    renderDashboard(desk());
    const pad = screen.getByRole("button", { name: "Raid" });
    fireEvent.click(pad);
    fireEvent.click(pad);
    await waitFor(() => expect(tests(calls)).toHaveLength(1));
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    fireEvent.click(pad);
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    expect(tests(calls)).toHaveLength(1);
    expect(tests(calls)[0]!.body).toEqual({ type: "channel.raid", run_fx: false });
  });

  it("reacts to the keys 1 to 9 only outside fields and without modifiers", async () => {
    const calls = api();
    renderDashboard(desk());
    fireEvent.keyDown(screen.getByLabelText("Ereignistyp für den Test"), { key: "1" });
    fireEvent.keyDown(document.body, { key: "1", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "1", repeat: true });
    fireEvent.keyDown(document.body, { key: "2" });
    await waitFor(() => expect(tests(calls)).toHaveLength(1));
    expect(tests(calls)[0]!.body).toMatchObject({ type: "channel.follow" });
  });

  it("asks for nothing while another view is open", async () => {
    const calls = api();
    renderDashboard(desk(false));
    fireEvent.keyDown(document.body, { key: "1" });
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(calls).toEqual([]);
  });

  it("sends the chosen type with actions after a confirmation", async () => {
    const calls = api();
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    renderDashboard(desk());
    fireEvent.click(screen.getByRole("checkbox", { name: "Zusatzaktionen ausführen" }));
    expect(screen.getByRole("checkbox", { name: "Zusatzaktionen ausführen" }))
      .toHaveAccessibleDescription("Chat, Discord, OBS-Szene, Zähler. Der Alert spielt immer.");
    fireEvent.change(screen.getByLabelText("Ereignistyp für den Test"), { target: { value: "channel.cheer" } });
    fireEvent.click(screen.getByRole("button", { name: "Test senden" }));
    await waitFor(() => expect(tests(calls)).toHaveLength(1));
    expect(confirm).toHaveBeenCalledExactlyOnceWith("Die Zusatzaktionen wirken echt, etwa im Chat oder in Discord. Test senden?");
    expect(tests(calls)[0]!.body).toEqual({ type: "channel.cheer", run_fx: true });
  });

  it("says in the open what happens to Topfi only while a rule could play it", async () => {
    const rule = (enabled: boolean, weight: number) => ({ id: 1, enabled, always_actions: [], choices: [
      { weight_pct: 100 - weight, actions: [{ type: "alert", alert_id: 1 }] },
      { weight_pct: weight, actions: [{ type: "topfi", fallback_alert_id: 1 }] }] });
    const note = () => document.querySelector("[data-desk-topfi]");
    for (const [rules, shown] of [[[rule(false, 50), rule(true, 0)], false], [[rule(true, 50)], true]] as const) {
      const calls = api([], [...rules]);
      const view = renderDashboard(desk());
      await waitFor(() => expect(calls.some((call) => call.path.endsWith("/rules"))).toBe(true));
      if (shown) await waitFor(() => expect(note()).toHaveTextContent(/^Ohne Haken spielt statt Topfi der Ersatz-Alert\.$/u));
      else {
        await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
        expect(note()).toBeNull();
      }
      const hint = shown ? "Chat, Discord, OBS-Szene, Zähler, Topfi. Ohne Haken spielt statt Topfi der Ersatz-Alert."
        : "Chat, Discord, OBS-Szene, Zähler. Der Alert spielt immer.";
      const box = () => screen.getAllByRole("checkbox", { name: "Zusatzaktionen ausführen" }).at(-1);
      expect(box()).toHaveAccessibleDescription(hint);
      fireEvent.click(screen.getByRole("button", { name: "Testwerte: Neuer Sub" }));
      expect(within(screen.getByRole("dialog")).getByRole("checkbox", { name: "Zusatzaktionen ausführen" }))
        .toHaveAccessibleDescription(hint);
      view.unmount();
    }
  });

  describe("Testwerte eines Felds", () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
    const open = () => {
      fireEvent.click(screen.getByRole("button", { name: "Testwerte: Raid" }));
      return within(screen.getByRole("dialog"));
    };

    it("sends own values and the box of the window", async () => {
      const calls = api();
      vi.stubGlobal("confirm", vi.fn(() => true));
      renderDashboard(desk());
      const dialog = open();
      fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), { target: { value: "Kim" } });
      fireEvent.change(dialog.getByRole("slider", { name: /Zuschauer/u }), { target: { value: "64" } });
      fireEvent.click(dialog.getByRole("checkbox", { name: "Zusatzaktionen ausführen" }));
      fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      await waitFor(() => expect(tests(calls)).toHaveLength(1));
      expect(tests(calls)[0]!.body).toEqual({ type: "channel.raid", run_fx: true,
        fields: { from_broadcaster_user_name: "Kim", viewers: 64 } });
      // Der Haken ist derselbe wie im Pult.
      expect(screen.getByRole("checkbox", { name: "Zusatzaktionen ausführen" })).toBeChecked();
    });

    it("sends nothing on Abbrechen and leaves a plain test plain", async () => {
      const calls = api();
      renderDashboard(desk());
      const dialog = open();
      fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), { target: { value: "Kim" } });
      fireEvent.click(dialog.getByRole("button", { name: "Abbrechen" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(tests(calls)).toHaveLength(0);
      fireEvent.click(screen.getByRole("button", { name: "Raid" }));
      await waitFor(() => expect(tests(calls)).toHaveLength(1));
      expect(tests(calls)[0]!.body).toEqual({ type: "channel.raid", run_fx: false });
    });
  });

  it("sends only changed values", () => {
    expect(testBodyFields("channel.raid", {})).toBeUndefined();
    expect(testBodyFields("channel.raid", { viewers: "64", from_broadcaster_user_name: " " })).toEqual({ viewers: 64 });
    expect(testBodyFields("channel.chat.message", { "message.text": "Hallo" }))
      .toEqual({ "message.text": "Hallo", "message.fragments": [{ type: "text", text: "Hallo" }] });
  });

  it("takes hints and numbers from the sample event", () => {
    expect(testFields["channel.raid"]).toMatchObject([{ hint: "Raider42" }, { value: 5 }]);
    expect(testFields["channel.channel_points_custom_reward_redemption.add"])
      .toMatchObject([{ hint: "Mara" }, { hint: "Hydrate" }, { value: 100 }, { hint: "Hallo zusammen!" }]);
    for (const [type, fields] of Object.entries(testFields)) for (const field of fields) {
      if (field.kind === "text") expect(field.hint, `${type} ${field.path}`).not.toMatch(/^(undefined)?$/u);
      if (field.kind === "number") expect(field.value, `${type} ${field.path}`).toBeGreaterThanOrEqual(field.min);
    }
  });

  it("opens an event from the stream and filters without tests", async () => {
    const calls = api([{ seq: 7, type: "channel.follow", user_name: "Beispiel", summary: "Neuer Follower", status: "queued",
      received_at: 0, is_test: false }]);
    const open = vi.fn();
    renderDashboard(desk(true, open));
    const stream = screen.getByRole("region", { name: "Ereignisstrom" });
    fireEvent.click(await within(stream).findByRole("button", { name: /Beispiel/u }));
    expect(open).toHaveBeenCalledWith(7);
    expect(screen.getByText(/Warteschlange: 1/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Tests ausblenden" }));
    await waitFor(() => expect(calls.some((call) => call.search === "?limit=50&test=real")).toBe(true));
  });

  it.each([
    ["fertig", "Zuletzt", "Ruhe", { status: "done" }],
    ["in einer anderen Szene noch spielend", "Spielt", "Spielt", { status: "done", still_playing: true }],
    ["an Topfi gesendet", "Zuletzt", "Ruhe", { status: "delegated" }]
  ])("nennt ein Ereignis, %s, als „%s“", async (_name, label, stage, state) => {
    const event = { seq: 7, type: "channel.follow", user_name: "Beispiel", received_at: 0, is_test: false, ...state };
    const last = { ...event, seq: 6, status: "done", still_playing: false };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "https://alertwerk.test").pathname;
      if (path.endsWith("/events")) return Response.json({ events: [event, last] });
      if (/\/events\/\d+$/u.test(path)) return Response.json({ playback: { scene: { canvas: { w: 1920, h: 1080 },
        layers: [], visual_ms: 1, visible_ms: 1, volume: 1, sound: null, tts: null, state: "normal" } } });
      if (path.endsWith("/counters")) return Response.json({ counters: [] });
      return Response.json({});
    }));
    renderDashboard(desk());
    const region = await screen.findByRole("region", { name: "Bühne" });
    // Ein delegiertes Ereignis hat keine eigene Vorschau, dort zeigt die Bühne das davor.
    expect(await within(region).findByText(new RegExp(`^${label}:`, "u"))).toBeInTheDocument();
    expect(within(region).getByText(stage, { selector: "strong" })).toBeInTheDocument();
  });
});

describe("summaryExtra", () => {
  it("lässt weg, was nur die Ereignisart wiederholt", () => {
    expect(summaryExtra("channel.follow", "folgt jetzt")).toBe("");
    expect(summaryExtra("channel.subscription.gift", "5 Subs")).toBe("5");
    expect(summaryExtra("channel.raid", "24 Zuschauer")).toBe("24 Zuschauer");
    expect(summaryExtra("channel.subscribe", "hat abonniert (Stufe 1)")).toBe("Stufe 1");
  });
});
