import { summaryExtra } from "../../src/dashboard/event-log/codes";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { LiveDesk } from "../../src/dashboard/live/LiveDesk";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { testBodyFields, testFields } from "../../src/dashboard/live/test-values";
import { renderDashboard, testClient } from "./test-utils";

type Call = { path: string; search: string; method: string; body?: Record<string, unknown> };

function api(events: unknown[] = [], rules?: unknown[], alerts?: unknown[]) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    calls.push({ path: url.pathname, search: url.search, method: init.method ?? "GET",
      ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    if (url.pathname.endsWith("/events")) return Response.json({ events });
    if (url.pathname.endsWith("/counters")) return Response.json({ counters: [] });
    if (alerts && url.pathname.endsWith("/alerts")) return Response.json({ alerts });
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

  describe("Alerts, die niemand sieht", () => {
    const rule = (alertId: number, over: object = {}) => ({ id: alertId, enabled: true, always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }], ...over });
    const alert = (id: number, name: string, places: unknown[]) => ({ id, name, places });
    const off = [{ overlay: "irl", on: false, place: null }];
    const unseen = () => document.querySelector<HTMLElement>("[data-desk-unseen]");

    it("nennt die aus eingeschalteten Regeln mit Grund und Weg in eine Szene", async () => {
      const onJump = vi.fn();
      api([], [rule(1), rule(2), rule(3), rule(4, { enabled: false })], [alert(1, "Neu", []), alert(2, "Raid", off),
        alert(3, "Sub", [{ overlay: "main", on: true, place: null }]), alert(4, "Bits", []), alert(5, "Ohne Regel", [])]);
      renderDashboard(<LiveDesk channelId="1234" active onOpenEvent={vi.fn()} onOpenView={vi.fn()} onJump={onJump} />);
      await waitFor(() => expect(unseen()).not.toBeNull());
      expect(unseen()).toHaveAccessibleName("Alerts, die nirgends spielen");
      expect(within(unseen()!).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
        "„Neu“: Liegt in keiner Szene, spielt nirgends. Zu den Szenen",
        "„Raid“: In keiner Szene eingeschaltet, spielt nirgends. Zu den Szenen"]);
      fireEvent.click(screen.getByRole("button", { name: "Zu den Szenen: Neu" }));
      fireEvent.click(screen.getByRole("button", { name: "Zu den Szenen: Raid" }));
      expect(onJump.mock.calls).toEqual([[{ kind: "scene", target: 1, scene: "main" }], [{ kind: "scene", target: 2, scene: "irl" }]]);
    });

    it("nennt höchstens zwei und zählt den Rest, auch Ersatz-Alerts; Varianten ohne Anteil zählen nicht", async () => {
      const onOpenView = vi.fn();
      const topfi = { choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 3 }] },
        { weight_pct: 0, actions: [{ type: "alert", alert_id: 4 }] }] };
      api([], [rule(1), rule(2), rule(3, topfi)], [1, 2, 3, 4].map((id) => alert(id, `A${String(id)}`, [])));
      renderDashboard(<LiveDesk channelId="1234" active onOpenEvent={vi.fn()} onOpenView={onOpenView} />);
      await waitFor(() => expect(unseen()).toHaveTextContent("Ein weiterer Alert spielt nirgends."));
      expect(within(unseen()!).getAllByRole("listitem")).toHaveLength(3);
      fireEvent.click(screen.getByRole("button", { name: "Zu den Alerts" }));
      expect(onOpenView).toHaveBeenCalledWith("alerts");
    });

    it("sagt nichts, wenn alle irgendwo an sind", async () => {
      const calls = api([], [rule(1)], [alert(1, "Sub", [{ overlay: "main", on: true, place: null }])]);
      renderDashboard(desk());
      await waitFor(() => expect(calls.some(({ path }) => path.endsWith("/alerts"))).toBe(true));
      await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      expect(unseen()).toBeNull();
    });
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

describe("Bühne je Szene", () => {
  const scene = { canvas: { w: 1920, h: 1080 }, place: { scene: { w: 1920, h: 1080 }, x: 10, y: 20, sw: 50 },
    layers: [], visual_ms: 1, visible_ms: 1, volume: 1, sound: null, tts: null, state: "normal" };
  const info = (key: string, name: string, w = 1920, h = 1080) => ({ key, name, w, h, record_id: null, revision: null,
    url: null, alerts: 0, widgets: 0, topfi: false, connected: 1 });
  const three = [info("main", "Gaming"), info("irl", "IRL", 1000, 1000), info("hoch", "Hochkant", 1080, 1920)];
  const event = (seq: number, user: string) => ({ seq, type: "channel.follow", user_name: user, received_at: 0,
    is_test: false, status: "done" });
  type SentTo = { key: string; name: string; state: string; place: object | null };
  const sentTo = (key: string, place: object | null = null, state = "done"): SentTo => ({ key, name: key, state, place });
  const anywhere = { x: 0, y: 0, sw: 50 };

  /**
   * `details`: je Ereignis die Angabe `playback.overlays`; `undefined` lässt sie weg. Die Liste nennt daraus Szene und
   * Stand, außer bei `listed: false` (älterer Worker). `patch` ändert einzelne Einträge der Liste.
   */
  function stageApi({ overlays = three, details = {}, connected = ["main", "irl", "hoch"], listed = true, patch = {}, ready, statusScenes }: {
    overlays?: unknown[] | "fail"; details?: Record<number, SentTo[] | undefined>; connected?: string[]; listed?: boolean;
    patch?: Record<number, object>; ready?: boolean; statusScenes?: unknown[] | null;
  }) {
    const calls: Call[] = [];
    const list = Object.keys(details).map(Number).sort((a, b) => b - a).map((seq) => ({ ...event(seq, `Person${seq}`),
      ...(listed && details[seq]?.length ? { overlays: details[seq].map(({ key, state }) => ({ key, state })) } : {}),
      ...patch[seq] }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input), "https://alertwerk.test");
      calls.push({ path: url.pathname, search: url.search, method: init.method ?? "GET" });
      if (url.pathname.endsWith("/events")) return Response.json({ events: list });
      const detail = /\/events\/(\d+)$/u.exec(url.pathname);
      if (detail) return Response.json({ playback: { scene, overlays: details[Number(detail[1])] } });
      if (url.pathname.endsWith("/overlays")) {
        return overlays === "fail" ? Response.json({ error: "x" }, { status: 500 }) : Response.json({ overlays });
      }
      if (url.pathname.endsWith("/replay")) return Response.json({ seq: 99 });
      if (url.pathname.endsWith("/counters")) return Response.json({ counters: [] });
      return Response.json({});
    }));
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1600);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
    const client = testClient();
    client.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } });
    client.setQueryData(keys.status("1234"), {
      overlay_socket: { connected: connected.length > 0, count: connected.length, ready: ready ?? connected.length > 0 },
      scenes: statusScenes === null ? undefined : statusScenes ?? (overlays === "fail" ? [] : overlays as Array<{ key: string; name: string }>)
        .map(({ key, name }) => ({ key, name, connected: connected.includes(key), count: 1 }))
    });
    const view = renderDashboard(<><LiveAsk channelId="1234" channelName="Beispielkanal" />{desk()}</>, client);
    return { calls, view, client };
  }

  const stage = () => screen.getByRole("region", { name: "Bühne" });
  const canvas = () => stage().querySelector<HTMLElement>(".lv-canvas")!;
  const picker = () => within(stage()).findByRole("combobox", { name: "Szene auf der Bühne" });
  const choose = async (key: string) => fireEvent.change(await picker(), { target: { value: key } });

  afterEach(() => { sessionStorage.clear(); });

  it("zeigt je Szene deren neuestes Ereignis an deren Platz und merkt sich die Wahl im Tab", async () => {
    const { view, client } = stageApi({ details: {
      3: [sentTo("main")], 2: [sentTo("main"), sentTo("irl", { x: 50, y: 0, sw: 25 })], 1: [sentTo("irl", { x: 0, y: 0, sw: 100 })]
    } });
    await waitFor(() => expect(stage()).toHaveTextContent("Person3"));
    expect(await picker()).toHaveValue("main");
    // Die gespeicherte Szene: x 10 %, y 20 % von 1600 × 900.
    await waitFor(() => expect(canvas().style.left).toBe("160px"));
    await choose("irl");
    await waitFor(() => expect(stage()).toHaveTextContent("Person2"));
    // Quadratische Szene mittig im Rahmen (der Test misst jedes Element mit 1600 × 900): 350 px Rand plus halbe Breite.
    await waitFor(() => expect(canvas().style.left).toBe("800px"));
    expect(stage().querySelector<HTMLElement>(".lv-area")!.style.width).toBe("56.25%");
    expect(sessionStorage.getItem("alertwerk.deskScene.1234")).toBe("irl");
    view.unmount();
    renderDashboard(desk(), client);
    expect(await picker()).toHaveValue("irl");
  });

  it("nimmt die erste Szene, wenn die gemerkte fehlt", async () => {
    sessionStorage.setItem("alertwerk.deskScene.1234", "weg");
    stageApi({ details: { 1: [sentTo("main")] } });
    expect(await picker()).toHaveValue("main");
    await waitFor(() => expect(stage()).toHaveTextContent("Person1"));
  });

  it.each([["leer", []], ["ganz fehlend", undefined]])(
    "zählt ein altes Ereignis mit %er Angabe zur ersten Szene", async (_name, details) => {
      stageApi({ details: { 1: details } });
      await waitFor(() => expect(stage()).toHaveTextContent("Person1"));
      await choose("irl");
      await within(stage()).findByText("In dieser Szene lief zuletzt nichts.");
      expect(stage()).not.toHaveTextContent("Person1");
      expect(within(stage()).getByRole("button", { name: "Nochmal abspielen" })).toBeDisabled();
    });

  it("zählt ein Ereignis, das nur an andere Szenen ging, nicht zur ersten", async () => {
    stageApi({ details: { 2: [sentTo("irl", { x: 0, y: 0, sw: 50 })], 1: [sentTo("main")] } });
    await waitFor(() => expect(stage()).toHaveTextContent("Person1"));
  });

  const detailSeqs = (calls: Call[]) => calls.map((call) => /\/events\/(\d+)$/u.exec(call.path)?.[1]).filter(Boolean).map(Number);

  it("findet das letzte Ereignis einer Szene auch hinter vielen aus einer anderen, ohne diese abzufragen", async () => {
    const { calls } = stageApi({ details: { 1: [sentTo("irl", anywhere)],
      ...Object.fromEntries([2, 3, 4, 5, 6, 7, 8, 9].map((seq) => [seq, [sentTo("main")]])) } });
    await waitFor(() => expect(stage()).toHaveTextContent("Person9"));
    await choose("irl");
    await waitFor(() => expect(stage()).toHaveTextContent("Person1"));
    expect(stage()).not.toHaveTextContent("In dieser Szene lief zuletzt nichts.");
    expect(within(stage()).getByRole("button", { name: "Nochmal abspielen" })).toBeEnabled();
    expect(detailSeqs(calls)).toEqual([9, 1]);
  });

  it("fragt ohne Angabe in der Liste höchstens sechs Ereignisse einzeln ab", async () => {
    const { calls } = stageApi({ listed: false,
      details: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((seq) => [seq, [sentTo("irl", anywhere)]])) });
    await within(stage()).findByText("In dieser Szene lief zuletzt nichts.");
    expect(detailSeqs(calls)).toEqual([8, 7, 6, 5, 4, 3]);
  });

  it.each([["fertig", "done"], ["gescheitert", "failed"]])(
    "zählt eine Szene nicht, deren Seite vor dem Start ausfiel, wenn das Ereignis %s ist", async (_name, status) => {
      stageApi({ details: { 2: [sentTo("main"), sentTo("irl", anywhere, "sent")], 1: [sentTo("irl", anywhere, "started")] },
        patch: { 2: { status } } });
      await waitFor(() => expect(stage()).toHaveTextContent("Person2"));
      await choose("irl");
      await waitFor(() => expect(stage()).toHaveTextContent("Person1"));
      expect(stage()).not.toHaveTextContent("Person2");
    });

  it("zählt sie ohne Angabe in der Liste nach den Einzelheiten nicht", async () => {
    stageApi({ listed: false, details: { 2: [sentTo("main", null, "sent"), sentTo("irl", anywhere)], 1: [sentTo("main")] } });
    await waitFor(() => expect(stage()).toHaveTextContent("Person1"));
  });

  it.each([["spielt", { status: "playing", phase: "sent" }], ["anderswo noch spielt", { still_playing: true }]])(
    "zählt jedes Ziel, solange das Ereignis %s", async (_name, running) => {
      stageApi({ details: { 2: [sentTo("main"), sentTo("irl", anywhere, "sent")], 1: [sentTo("irl", anywhere)] },
        patch: { 2: running } });
      await choose("irl");
      await waitFor(() => expect(stage()).toHaveTextContent("Spielt: Neuer FollowerNeuer Follower von Person2"));
    });

  it("zeichnet ohne lesbaren Platz nichts, nennt aber das Ereignis", async () => {
    stageApi({ details: { 1: [sentTo("irl", null)] } });
    await choose("irl");
    await within(stage()).findByText("Wo der Alert in dieser Szene lag, ist nicht mehr lesbar.");
    expect(stage()).toHaveTextContent("Person1");
    expect(canvas().childElementCount).toBe(0);
    expect(canvas().style.left).toBe("");
  });

  it("sagt ruhig, wenn nur die gewählte Szene nicht geöffnet ist", async () => {
    stageApi({ details: { 1: [sentTo("main")] }, connected: ["main"] });
    await choose("irl");
    expect(within(stage()).getByText("Diese Szene ist nicht geöffnet.")).toBeInTheDocument();
    expect(within(stage()).queryByText("Keine Szene verbunden")).not.toBeInTheDocument();
    // Ein Bild verbirgt seinen Inhalt vor Vorlesern: Die Meldung steht daneben.
    expect(within(stage()).getByRole("status")).toHaveTextContent("Diese Szene ist nicht geöffnet.");
    expect(within(stage()).getByRole("status").closest("[role=img]")).toBeNull();
    await choose("main");
    expect(within(stage()).queryByText("Diese Szene ist nicht geöffnet.")).not.toBeInTheDocument();
  });

  it("legt die Meldung neben die gezeichnete Vorschau", async () => {
    stageApi({ details: { 1: [sentTo("irl", anywhere)] }, connected: ["main"] });
    await choose("irl");
    const image = await within(stage()).findByRole("img", { name: "Alert-Vorschau: Neuer Follower von Person1" });
    expect(image).toContainElement(canvas());
    expect(image).not.toContainElement(within(stage()).getByText("Diese Szene ist nicht geöffnet."));
  });

  it("nennt eine offene Seite, die nicht abspielen kann, nicht „nicht verbunden“", async () => {
    stageApi({ details: { 1: [sentTo("main")] }, ready: false });
    expect(await within(stage()).findByText("Overlay nicht bereit")).toBeInTheDocument();
    expect(within(stage()).getByRole("button", { name: "Zur Verbindung" })).toBeInTheDocument();
    expect(within(stage()).queryByText("Keine Szene verbunden")).not.toBeInTheDocument();
  });

  it("sagt „Keine Szene verbunden“, wenn keine offen ist", async () => {
    stageApi({ details: { 1: [sentTo("main")] }, connected: [] });
    expect(await within(stage()).findByText("Keine Szene verbunden")).toBeInTheDocument();
    await choose("irl");
    expect(within(stage()).queryByText("Diese Szene ist nicht geöffnet.")).not.toBeInTheDocument();
  });

  it.each([["einer Szene", [three[0]]], ["gescheiterter Szenenliste", "fail" as const]])(
    "bleibt bei %s ohne Auswahl und Zusatz", async (_name, overlays) => {
      stageApi({ overlays, details: { 1: [sentTo("irl", { x: 0, y: 0, sw: 50 })] } });
      await waitFor(() => expect(stage()).toHaveTextContent("Person1"));
      expect(within(stage()).queryByRole("combobox")).not.toBeInTheDocument();
      expect(stage()).not.toHaveTextContent("spielt in allen Szenen");
      expect(stage().querySelector("[data-outline]")).toBeNull();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

  it("nennt ab zwei Szenen die Reichweite beim Knopf und in der Rückfrage", async () => {
    const { calls, client } = stageApi({ details: { 1: [sentTo("main")] } });
    client.setQueryData(keys.status("1234"), { ...client.getQueryData<object>(keys.status("1234")), live_since: Date.now() });
    await picker();
    const button = within(stage()).getByRole("button", { name: "Nochmal abspielen" });
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveAccessibleDescription("spielt in allen Szenen des Alerts");
    fireEvent.click(button);
    expect(await screen.findByText(/^Die Wiedergabe spielt in allen Szenen des Alerts und erscheint sofort/u))
      .toBeInTheDocument();
    expect(calls.some((call) => call.path.endsWith("/replay"))).toBe(false);
  });

  it.each([
    ["mehrere Szenen aus dem Status", three, /^Die Wiedergabe spielt in allen Szenen des Alerts/u],
    ["nichts über Szenen", null, /^Die Wiedergabe spielt in allen Szenen des Alerts/u],
    ["nur eine Szene aus dem Status", [three[0]], /^Der Test erscheint sofort/u]
  ])("fragt bei gescheiterter Liste nach dem, was bekannt ist: %s", async (_name, statusScenes, question) => {
    const { client } = stageApi({ overlays: "fail", statusScenes, details: { 1: [sentTo("main")] } });
    client.setQueryData(keys.status("1234"), { ...client.getQueryData<object>(keys.status("1234")), live_since: Date.now() });
    const button = await within(stage()).findByRole("button", { name: "Nochmal abspielen" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText(question)).toBeInTheDocument();
  });
});
