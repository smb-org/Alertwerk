import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelsPage } from "../../src/dashboard/channels/ChannelsPage";
import { keys } from "../../src/dashboard/data/keys";
import { ConnectionSection } from "../../src/dashboard/sections/ConnectionSection";
import { CountersSection } from "../../src/dashboard/sections/CountersSection";
import { ListsSection } from "../../src/dashboard/sections/ListsSection";
import { MediaSection } from "../../src/dashboard/sections/MediaSection";
import { topfiTestResult } from "../../src/dashboard/sections/TopfiSection";
import { LiveAsk } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { renderDashboard, testClient } from "./test-utils";

type Call = { path: string; search: string; method: string; body: unknown };
type Reply = (call: Call) => Response | undefined;

function stub(reply: Reply): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://alertwerk.test");
    const call = { path: url.pathname.replace("/api/c/1", ""), search: url.search, method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) as unknown : undefined };
    calls.push(call);
    return reply(call) ?? Response.json({});
  }));
  return calls;
}

const live = () => Response.json({ live_since: Date.now() - 60_000 });
const channels = (patch: object = {}) => Response.json({ user_id: "9", super_admin: true, channels: [{ channelId: "1",
  login: "a_channel", displayName: "A Channel", status: "active", role: "admin", ...patch }] });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openImport(): Promise<HTMLInputElement> {
  fireEvent.click(await screen.findByRole("button", { name: "Verwaltung für A Channel" }));
  fireEvent.click(screen.getByRole("button", { name: "Konfiguration importieren" }));
  return document.querySelector<HTMLInputElement>("[data-import-file]")!;
}

function choose(input: HTMLInputElement, text: Promise<string>): void {
  Object.defineProperty(input, "files", { configurable: true, value: [{ text: () => text }] });
  fireEvent.change(input);
}

const run = () => document.querySelector<HTMLButtonElement>("[data-import-run]")!;

describe("Import", () => {
  it("treats an old \"not live\" as unknown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answered = 0;
      stub((call) => call.path === "/api/channels" ? channels() : undefined);
      const fallback = globalThis.fetch;
      // Only the first status answers, like a tab whose later requests are still on their way.
      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith("/status") &&
        answered++ > 0 ? new Promise<Response>(() => undefined) : fallback(input, init));
      renderDashboard(<ChannelsPage />);
      await openImport();
      await waitFor(() => expect(document.querySelector("[data-live-hint]")).toBeNull());
      await vi.advanceTimersByTimeAsync(25_000);
      await waitFor(() => expect(document.querySelector("[data-live-hint]")).toHaveTextContent("ist unbekannt"));
    } finally { vi.useRealTimers(); }
  });


  it("takes the file chosen last, however long an earlier one is read", async () => {
    const calls = stub((call) => call.path === "/api/channels" ? channels() : undefined);
    renderDashboard(<ChannelsPage />);
    const input = await openImport();
    let finishFirst!: (text: string) => void;
    choose(input, new Promise((resolve) => { finishFirst = resolve; }));
    choose(input, Promise.resolve('{"rules":[1,2]}'));
    await waitFor(() => expect(run()).toBeEnabled());
    finishFirst('{"rules":[1]}');
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(run());
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toEqual({ rules: [1, 2] }));
  });

  it("confirms only what it has shown as missing", async () => {
    const calls = stub((call) => {
      if (call.path === "/api/channels") return channels();
      if (call.method === "POST") return Response.json({ error: "missing_references",
        missing_media: [{ id: 5, name: "Bild" }], missing_webhook_targets: [{ id: "hook", name: "Discord" }] },
      { status: 409 });
      return undefined;
    });
    renderDashboard(<ChannelsPage />);
    choose(await openImport(), Promise.resolve("{}"));
    await waitFor(() => expect(run()).toBeEnabled());
    fireEvent.click(run());
    await waitFor(() => expect(run()).toHaveTextContent("Trotzdem importieren"));
    fireEvent.click(run());
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")[1]?.search)
      .toBe("?allow_missing=1&missing_media=5&missing_webhooks=hook"));
  });

  it("notices a stream that starts while the dialog is open", async () => {
    let liveSince: number | null = null;
    stub((call) => call.path === "/api/channels" ? channels({ liveSince }) : undefined);
    const { client } = renderDashboard(<ChannelsPage />);
    await openImport();
    liveSince = Date.now() - 60_000;
    await client.refetchQueries({ queryKey: keys.channels });
    await waitFor(() => expect(document.querySelector("[data-live-hint]"))
      .toHaveTextContent("Der Import wirkt sofort im Stream."));
  });

  it("says when the live status is unknown", async () => {
    stub((call) => call.path === "/api/channels" ? channels() : call.path === "/status"
      ? new Response("{}", { status: 500 }) : undefined);
    renderDashboard(<ChannelsPage />);
    await openImport();
    await waitFor(() => expect(document.querySelector("[data-live-hint]"))
      .toHaveTextContent("Ob A Channel live ist, ist unbekannt."), { timeout: 10_000 });
  }, 15_000);
});

const replaced = "Der Zähler wurde inzwischen ersetzt. Prüfe ihn und versuche es noch einmal.";
const counterA = { name: "a", label: "Alpha", value: 1, goal: null };
const counterB = { name: "b", label: "Beta", value: 2, goal: null };

function counterStub(state: { counters: object[]; generation: number }, reply: Reply = () => undefined): Call[] {
  return stub((call) => reply(call) ?? (call.path === "/counters" ? Response.json(state)
    : call.path === "/rules" ? Response.json({ rules: [] }) : undefined));
}
const stand = (label: string) => screen.findByRole<HTMLInputElement>("spinbutton", { name: `Stand für ${label}` });

describe("Zähler", () => {
  it("drops drafts and the delete question when the search opens another counter", async () => {
    counterStub({ generation: 0, counters: [counterA, counterB] });
    const section = (jump?: { kind: "counter"; name: string; id: number }) =>
      <CountersSection channelId="1" active jump={jump} />;
    const view = renderDashboard(section());
    fireEvent.change(await stand("Alpha"), { target: { value: "40" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Ziel für Alpha" }), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Zähler löschen: Alpha" }));
    view.rerender(section({ kind: "counter", name: "b", id: 1 }));
    expect(await stand("Beta")).toHaveValue(2);
    expect(screen.getByRole("spinbutton", { name: "Ziel für Beta" })).toHaveValue(null);
    expect(screen.getByRole("button", { name: "Stand setzen" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Löschen bestätigen" })).not.toBeInTheDocument();
  });

  it("drops them too when the counter disappears", async () => {
    const state = { generation: 0, counters: [counterA, counterB] };
    counterStub(state);
    const { client } = renderDashboard(<CountersSection channelId="1" active />);
    fireEvent.change(await stand("Alpha"), { target: { value: "40" } });
    state.counters = [counterB];
    await client.refetchQueries({ queryKey: keys.counters("1") });
    expect(await stand("Beta")).toHaveValue(2);
  });

  it("sends the generation the entry began with and drops it when the counters were replaced", async () => {
    const state = { generation: 3, counters: [counterA] };
    const calls = counterStub(state, (call) => {
      if (call.method !== "POST") return undefined;
      state.generation = 4;
      return Response.json({ error: "counter_replaced" }, { status: 409 });
    });
    renderDashboard(<><Toasts /><CountersSection channelId="1" active /></>);
    fireEvent.change(await stand("Alpha"), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Stand setzen" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toEqual({ value: 40, generation: 3 }));
    await screen.findByText(replaced, { selector: ".counter-row-feedback" });
    expect(await stand("Alpha")).toHaveValue(1);
  });

  it("takes no absolute value before the generation is known", async () => {
    counterStub({ counters: [counterA] } as { generation: number; counters: object[] });
    renderDashboard(<CountersSection channelId="1" active />);
    expect(await stand("Alpha")).toBeDisabled();
  });

  it("closes open questions and drafts when an import replaces the counters", async () => {
    const state = { generation: 0, counters: [counterA] };
    counterStub(state);
    const { client } = renderDashboard(<CountersSection channelId="1" active />);
    fireEvent.change(await stand("Alpha"), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Zähler löschen: Alpha" }));
    state.generation = 1;
    await client.refetchQueries({ queryKey: keys.counters("1") });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Löschen bestätigen" })).not.toBeInTheDocument());
    expect(await stand("Alpha")).toHaveValue(1);
  });

  it("names the generation when it deletes, renames and resets", async () => {
    const calls = counterStub({ generation: 2, counters: [counterA] },
      (call) => call.method === "GET" ? undefined : Response.json(counterA));
    renderDashboard(<CountersSection channelId="1" active />);
    fireEvent.click(await screen.findByRole("button", { name: "Zurücksetzen: Alpha" }));
    fireEvent.click(screen.getByRole("button", { name: "Auf 0 zurücksetzen" }));
    await waitFor(() => expect(calls.find((call) => call.path.endsWith("/reset"))?.search).toBe("?generation=2"));
    fireEvent.change(screen.getByRole("spinbutton", { name: "Ziel für Alpha" }), { target: { value: "7" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Ziel speichern" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Ziel speichern" }));
    await waitFor(() => expect(calls.find((call) => call.method === "PATCH")?.search).toBe("?generation=2"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Zähler löschen: Alpha" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Zähler löschen: Alpha" }));
    fireEvent.click(screen.getByRole("button", { name: "Löschen bestätigen" }));
    await waitFor(() => expect(calls.find((call) => call.method === "DELETE")?.search).toBe("?generation=2"));
  });

  it("leaves the draft of another counter alone when a late refusal arrives", async () => {
    let answer!: (response: Response) => void;
    const state = { generation: 0, counters: [counterA, counterB] };
    stub((call) => call.path === "/counters" ? Response.json(state) : undefined);
    const fallback = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
      ? new Promise<Response>((resolve) => { answer = resolve; }) : fallback(input, init));
    renderDashboard(<CountersSection channelId="1" active />);
    fireEvent.change(await stand("Alpha"), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Stand setzen" }));
    fireEvent.click(screen.getByRole("button", { name: "Beta" }));
    fireEvent.change(await stand("Beta"), { target: { value: "50" } });
    await waitFor(() => expect(answer).toBeDefined());
    answer(Response.json({ error: "counter_replaced" }, { status: 409 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await stand("Beta")).toHaveValue(50);
  });

  it("stays with the counter shown after a deletion", async () => {
    const state = { generation: 0, counters: [counterA, { name: "z", label: "Zulu", value: 3, goal: null }] };
    counterStub(state);
    const { client } = renderDashboard(<CountersSection channelId="1" active />);
    await stand("Alpha");
    state.counters = [state.counters[1]!];
    await client.refetchQueries({ queryKey: keys.counters("1") });
    fireEvent.change(await stand("Zulu"), { target: { value: "8" } });
    state.counters = [counterB, ...state.counters];
    await client.refetchQueries({ queryKey: keys.counters("1") });
    await screen.findByRole("button", { name: "Beta" });
    expect(screen.getByRole("spinbutton", { name: "Stand für Zulu" })).toHaveValue(8);
  });

  it("breaks off typing when an import replaces the counter", async () => {
    const state = { generation: 0, counters: [counterA] };
    counterStub(state);
    const { client } = renderDashboard(<CountersSection channelId="1" active />);
    const before = await stand("Alpha");
    before.focus();
    fireEvent.change(before, { target: { value: "4" } });
    state.generation = 1;
    await client.refetchQueries({ queryKey: keys.counters("1") });
    await screen.findByText(replaced, { selector: ".counter-row-feedback" });
    // The next key must not reach a field of the new counter.
    expect(await stand("Alpha")).not.toBe(before);
    expect(document.activeElement).not.toBe(await stand("Alpha"));
  });

  it("locks rename, goal, reset and delete while the generation is unknown", async () => {
    counterStub({ counters: [{ ...counterA, goal: 5 }] } as { generation: number; counters: object[] });
    renderDashboard(<CountersSection channelId="1" active />);
    expect(await screen.findByRole("spinbutton", { name: "Ziel für Alpha" })).toBeDisabled();
    for (const name of ["Anzeigename umbenennen: Alpha", "Ziel speichern", "Ziel entfernen: Alpha", "Zurücksetzen: Alpha",
      "Zähler löschen: Alpha"]) expect(screen.getByRole("button", { name })).toBeDisabled();
  });

  it("finishes a saved value although the goal was typed meanwhile", async () => {
    let answer!: (response: Response) => void;
    const state = { generation: 0, counters: [counterA] };
    stub((call) => call.path === "/counters" ? Response.json(state) : undefined);
    const fallback = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
      ? new Promise<Response>((resolve) => { answer = resolve; }) : fallback(input, init));
    renderDashboard(<CountersSection channelId="1" active />);
    fireEvent.change(await stand("Alpha"), { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Stand setzen" }));
    await waitFor(() => expect(answer).toBeDefined());
    fireEvent.change(screen.getByRole("spinbutton", { name: "Ziel für Alpha" }), { target: { value: "90" } });
    state.counters = [{ ...counterA, value: 41 }];
    answer(Response.json(state.counters[0]));
    await waitFor(async () => expect(await stand("Alpha")).toHaveValue(41));
    expect(screen.getByRole("spinbutton", { name: "Ziel für Alpha" })).toHaveValue(90);
  });

  it("asks before setting a value while the stream runs, but not for one step", async () => {
    const calls = counterStub({ generation: 0, counters: [counterA] }, (call) => call.path === "/status" ? live()
      : call.method === "POST" ? Response.json(counterA) : undefined);
    renderDashboard(<><LiveAsk channelId="1" channelName="A" /><CountersSection channelId="1" active /></>);
    fireEvent.click(await screen.findByRole("button", { name: "Eins dazuzählen: Alpha" }));
    await waitFor(() => expect(calls.filter((call) => call.method === "POST")).toHaveLength(1));
    fireEvent.change(await stand("Alpha"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Stand setzen" }));
    await screen.findByText("Stream läuft gerade");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });
});

describe("Listen", () => {
  const list = (id: number, name: string) => ({ id, record_id: `r${String(id)}`, name, system: false, revision: 1 });
  const members = Response.json.bind(Response, { members: [{ user_id: "77", login: "viewer", display_name: "Viewer" }],
    total: 1, next_cursor: null });

  it("keeps prepared logins with their list through a rename and drops them on another list", async () => {
    let lists = [list(1, "A"), list(2, "B")];
    const calls = stub((call) => {
      if (call.path === "/lists") return Response.json({ lists });
      if (call.method === "PUT") {
        lists = [list(2, "B"), list(1, "Z")];
        return Response.json(lists[1]);
      }
      if (call.method === "POST") return Response.json({ added: 1 });
      if (call.path.endsWith("/members")) return members();
      return call.path === "/rules" ? Response.json({ rules: [] }) : undefined;
    });
    vi.stubGlobal("prompt", () => "Z");
    renderDashboard(<ListsSection channelId="1" />);
    const input = await screen.findByRole<HTMLInputElement>("textbox", { name: "Logins hinzufügen" });
    await screen.findByRole("heading", { name: "A" });
    fireEvent.change(input, { target: { value: "someone" } });
    fireEvent.click(screen.getByRole("button", { name: /Umbenennen/u }));
    await screen.findByRole("heading", { name: "Z" });
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-member-add]")!);
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.path).toBe("/lists/1/members"));

    fireEvent.change(screen.getByRole("textbox", { name: "Logins hinzufügen" }), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    expect(screen.getByRole("textbox", { name: "Logins hinzufügen" })).toHaveValue("");
  });

  it("keeps what was typed while the add was on its way", async () => {
    let answer!: (response: Response) => void;
    stub((call) => call.path === "/lists" ? Response.json({ lists: [list(1, "A")] })
      : call.path.endsWith("/members") ? members() : undefined);
    const fallback = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
      ? new Promise<Response>((resolve) => { answer = resolve; }) : fallback(input, init));
    renderDashboard(<><Toasts /><ListsSection channelId="1" /></>);
    await screen.findByRole("heading", { name: "A" });
    const input = screen.getByRole("textbox", { name: "Logins hinzufügen" });
    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.click(document.querySelector<HTMLButtonElement>("[data-member-add]")!);
    await waitFor(() => expect(answer).toBeDefined());
    fireEvent.change(input, { target: { value: "second" } });
    answer(Response.json({ added: 1 }));
    await screen.findByText("1 hinzugefügt.");
    expect(input).toHaveValue("second");
  });

  it("asks while live when a rule uses the list by now, although the loaded rules do not", async () => {
    let used = false;
    const calls = stub((call) => {
      if (call.path === "/lists") return Response.json({ lists: [list(1, "A")] });
      if (call.path === "/status") return live();
      if (call.path === "/rules") return Response.json({ rules: used ? [{ id: 1, name: "R", event_type: "channel.follow",
        conditions: { all: [{ op: "in_list", value: { list_id: 1 } }] } }] : [] });
      return call.path.endsWith("/members") ? members() : undefined;
    });
    renderDashboard(<><LiveAsk channelId="1" channelName="A" /><ListsSection channelId="1" /></>);
    const remove = await screen.findByRole("button", { name: "Viewer entfernen" });
    await screen.findByText("ohne Regel");
    used = true;
    fireEvent.click(remove);
    await screen.findByText("Stream läuft gerade");
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });
});

describe("Verbindung", () => {
  it("shows the new address even when reading the addresses fails afterwards", async () => {
    let rotated = false;
    stub((call) => {
      if (call.path === "/links") return rotated ? new Response("{}", { status: 500 })
        : Response.json({ links: { overlay: "https://alertwerk.test/o/old" } });
      if (call.method === "POST") {
        rotated = true;
        return Response.json({ role: "overlay", url: "https://alertwerk.test/o/new" });
      }
      return undefined;
    });
    vi.stubGlobal("confirm", () => true);
    renderDashboard(<ConnectionSection channelId="1" role="owner" />);
    await screen.findByDisplayValue("https://alertwerk.test/o/old");
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-rotate="overlay"]')!);
    expect(await screen.findByDisplayValue("https://alertwerk.test/o/new")).toBeInTheDocument();
  });

  it("enters the new address of the first scene for the scenes, too", async () => {
    stub((call) => {
      if (call.path === "/links") return Response.json({ links: { overlay: "https://alertwerk.test/o/old" } });
      if (call.method === "POST") return Response.json({ role: "overlay", url: "https://alertwerk.test/o/new" });
      return undefined;
    });
    vi.stubGlobal("confirm", () => true);
    const client = testClient();
    client.setDefaultOptions({ queries: { gcTime: Infinity } });
    client.setQueryData(keys.overlays("1"), [{ key: "main", url: "https://alertwerk.test/o/old" },
      { key: "irl", url: "https://alertwerk.test/s/irl" }]);
    renderDashboard(<ConnectionSection channelId="1" role="owner" />, client);
    await screen.findByDisplayValue("https://alertwerk.test/o/old");
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-rotate="overlay"]')!);
    await waitFor(() => expect(client.getQueryData(keys.overlays("1"))).toEqual([
      { key: "main", url: "https://alertwerk.test/o/new" }, { key: "irl", url: "https://alertwerk.test/s/irl" }]));
    expect(client.getQueryState(keys.overlays("1"))?.isInvalidated).toBe(true);
  });
});

describe("Medien", () => {
  it("shows everything again once nothing unused is left", async () => {
    const file = (id: number, name: string, used_by: object[]) => ({ id, name, kind: "video", mime: "video/mp4",
      bytes: 100, duration_ms: 1000, url: `/m${String(id)}`, used_by });
    let media = [file(1, "Used.mp4", [{ id: 1, name: "Alert" }]), file(2, "Free.mp4", [])];
    stub((call) => call.path === "/media" ? Response.json({ media }) : undefined);
    const { client } = renderDashboard(<MediaSection channelId="1" active />);
    fireEvent.click(await screen.findByRole("button", { name: "Zeigen" }));
    expect(screen.queryByRole("button", { name: "Used.mp4" })).not.toBeInTheDocument();
    media = [media[0]!];
    await client.refetchQueries({ queryKey: keys.media("1") });
    expect(await screen.findByRole("button", { name: "Used.mp4" })).toBeInTheDocument();
  });
});

describe("Topfi-Test", () => {
  it("names simulation, delivery to Topfi and fallback alert apart", () => {
    expect(topfiTestResult({ status: "done", topfi: { state: "local", fallback: true, reason: "simulated" } }))
      .toBe("Simulation: gespielt");
    expect(topfiTestResult({ status: "done", topfi: { state: "done" } })).toBe("An Topfi gesendet: gespielt");
    expect(topfiTestResult({ status: "delegated", topfi: { state: "delegated" } })).toBe("An Topfi gesendet: läuft");
    expect(topfiTestResult({ status: "done", topfi: { state: "fallback", fallback: true, reason: "no_widget" } }))
      .toBe("Ersatz-Alert: gespielt");
    expect(topfiTestResult({ status: "queued", topfi: null })).toBe("Test: wartet");
  });
});
