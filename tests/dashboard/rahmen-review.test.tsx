import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/dashboard/data/api";
import { keys } from "../../src/dashboard/data/keys";
import { useWrite } from "../../src/dashboard/data/writes";
import { LiveDesk } from "../../src/dashboard/live/LiveDesk";
import { useDraft } from "../../src/dashboard/shell/drafts";
import { LIVE_CHECK_TIMEOUT_MS, LiveAsk, confirmLive, useLiveHint } from "../../src/dashboard/shell/live-ask";
import { Rail } from "../../src/dashboard/shell/Rail";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { renderDashboard, stubMatchMedia, testClient } from "./test-utils";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const tick = () => act(() => new Promise<void>((done) => setTimeout(done, 0)));
const dialog = () => document.querySelector<HTMLDialogElement>("[data-live-ask]")!;
const ask = <LiveAsk channelId="1234" channelName="Beispielkanal" />;

/** Der Status antwortet erst, wenn der Test es will. */
function pendingStatus() {
  const answers: Array<(response: Response) => void> = [];
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answers.push(resolve); })));
  return async (body: unknown) => {
    await act(async () => { answers.splice(0).forEach((resolve) => resolve(Response.json(body))); });
    await tick();
  };
}

function ask1(kind: "save" | "delete" = "save", message?: string) {
  const result = vi.fn();
  act(() => { void Promise.resolve(confirmLive(kind, message, () => true)).then(result); });
  return result;
}

describe("Warten auf den Live-Status", () => {
  it("sperrt die Seite sofort und läuft ohne Stream weiter", async () => {
    const respond = pendingStatus();
    renderDashboard(ask);
    const result = ask1();
    expect(dialog().open).toBe(true);
    expect(dialog()).toHaveAttribute("data-checking", "true");
    expect(screen.getByRole("heading", { name: "Live-Status wird geprüft …" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Trotzdem speichern" })).not.toBeInTheDocument();
    await respond({ live_since: null });
    expect(result).toHaveBeenCalledWith(true);
    expect(dialog().open).toBe(false);
  });

  it("wird bei laufendem Stream im selben Dialog zur Frage", async () => {
    const respond = pendingStatus();
    renderDashboard(ask);
    const result = ask1();
    const before = dialog();
    await respond({ live_since: Date.now() });
    expect(dialog()).toBe(before);
    expect(before).not.toHaveAttribute("data-checking");
    expect(screen.getByRole("heading", { name: "Stream läuft gerade" })).toBeInTheDocument();
    expect(result).not.toHaveBeenCalled();
  });

  it.each(["Abbrechen", "Zurück"])("bricht mit „%s“ ab, auch wenn der Status danach kommt", async (way) => {
    const respond = pendingStatus();
    renderDashboard(ask);
    const result = ask1();
    if (way === "Abbrechen") fireEvent.click(screen.getByRole("button", { name: way }));
    else act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    await respond({ live_since: null });
    expect(result).toHaveBeenCalledExactlyOnceWith(false);
    expect(dialog().open).toBe(false);
  });

  it("behandelt den Status nach der Frist als unbekannt", async () => {
    pendingStatus();
    vi.useFakeTimers();
    renderDashboard(ask);
    ask1();
    await act(async () => { await vi.advanceTimersByTimeAsync(LIVE_CHECK_TIMEOUT_MS); });
    expect(screen.getByRole("heading", { name: "Live-Status unbekannt" })).toBeInTheDocument();
  });

  it("traut einem veralteten „nicht live“ nicht", async () => {
    const respond = pendingStatus();
    const client = testClient();
    client.setQueryData(keys.status("1234"), { live_since: null }, { updatedAt: Date.now() - 25_000 });
    renderDashboard(ask, client);
    const result = ask1("delete", "Liste löschen?");
    expect(result).not.toHaveBeenCalled();
    await respond({ live_since: Date.now() });
    expect(screen.getByRole("heading", { name: "Stream läuft gerade" })).toBeInTheDocument();
  });

  it("fragt bei frischem „nicht live“ sofort nichts", () => {
    pendingStatus();
    const client = testClient();
    client.setQueryData(keys.status("1234"), { live_since: null }, { updatedAt: Date.now() - 16_000 });
    renderDashboard(ask, client);
    expect(confirmLive("save")).toBe(true);
  });

  it("nennt im fremden Dialog schon beim ersten Abruf den unbekannten Status und hält den Platz", async () => {
    const respond = pendingStatus();
    function Hint() {
      const hint = useLiveHint("1234", "delete");
      return hint && <p data-testid="hint">{hint}</p>;
    }
    renderDashboard(<>{ask}<Hint /></>);
    expect(screen.getByTestId("hint")).toHaveTextContent("ist unbekannt");
    await respond({ live_since: null });
    expect(screen.getByTestId("hint").textContent).toBe("\u00a0");
  });
});

describe("Bestätigung und Entwurf gehören zum Vorgang", () => {
  it("lässt eine fremde Aktion während eines bestätigten Speicherns erneut fragen", async () => {
    const client = testClient();
    client.setQueryData(keys.status("1234"), { live_since: Date.now() });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ live_since: Date.now() })));
    const goal = vi.fn(async () => undefined);
    function Page() {
      const save = useWrite({ channelId: "1234", resource: "config", fn: () => new Promise<void>(() => undefined) });
      const other = useWrite({ channelId: "1234", resource: "counters", fn: goal });
      const { draft, setDraft } = useDraft<string>("connection", "alt", { save: async () => { await save.run(undefined); } });
      return <>
        <input aria-label="Name" value={draft} onChange={(event) => setDraft(event.currentTarget.value)} />
        <button type="button" onClick={() => { void other.run(undefined); }}>Ziel speichern</button>
        <SaveBar activeSection="connection" />{ask}
      </>;
    }
    renderDashboard(<Page />, client);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "neu" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Trotzdem speichern" })); });
    fireEvent.click(screen.getByRole("button", { name: "Ziel speichern" }));
    await tick();
    expect(goal).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Stream läuft gerade" })).toBeInTheDocument();
  });

  it("verwirft nach einem Konflikt nur den genannten Entwurf", async () => {
    const value = { value: "initial" };
    function Page() {
      const current = useQuery({ queryKey: keys.config("1234"), queryFn: async () => value, initialData: value, staleTime: Infinity });
      const write = useWrite({ channelId: "1234", resource: "config", draftSection: "connection", fn: async () => {
        throw new ApiError(409, "revision_conflict", { error: "revision_conflict" });
      } });
      const lists = useDraft<typeof value>("lists", current.data, { save: async () => undefined });
      const connection = useDraft<typeof value>("connection", current.data, { save: async () => undefined });
      return <>
        <Toasts />
        <output data-testid="drafts">{lists.draft.value} {connection.draft.value}</output>
        <button type="button" onClick={() => { lists.setDraft({ value: "liste" }); connection.setDraft({ value: "zone" }); }}>Edit</button>
        <button type="button" onClick={() => { void write.run(undefined).catch(() => undefined); }}>Save</button>
      </>;
    }
    renderDashboard(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: "Neu laden" }));
    await waitFor(() => expect(screen.getByTestId("drafts")).toHaveTextContent("liste initial"));
  });
});

type Item = Record<string, unknown>;
const item = (seq: number, status: string, extra: Item = {}): Item =>
  ({ seq, status, type: "channel.raid", received_at: 0, is_test: false, ...extra });
const scene = { version: 1, box: { w: 800, h: 600 }, layers: [] };

function stage(state: { events: Item[]; scenes: number[]; queueSize?: number; statusAge?: number; hold?: Promise<void>;
  status?: Promise<unknown> }) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname;
    calls.push(`${init.method ?? "GET"} ${path}`);
    const seq = Number(/\/events\/(\d+)$/u.exec(path)?.[1]);
    if (seq) {
      const body = { playback: { scene: state.scenes.includes(seq) ? scene : null } };
      // Die erste Antwort zu Ereignis 2 lässt sich zurückhalten.
      if (seq === 2 && state.hold) { const { hold } = state; delete state.hold; await hold; }
      return Response.json(body);
    }
    if (path.endsWith("/events")) return Response.json({ events: state.events });
    if (path.endsWith("/counters")) return Response.json({ counters: [] });
    if (path.endsWith("/status") && state.status) return Response.json(await state.status);
    return Response.json({});
  }));
  const client = testClient();
  client.setDefaultOptions({ queries: { retry: false, gcTime: 60_000 } });
  // Jünger als jede Liste: sonst gälte nur, was die Liste selbst zeigt.
  client.setQueryData(keys.status("1234"), { queue_size: state.queueSize ?? 0 }, { updatedAt: Date.now() + (state.statusAge ?? 60_000) });
  renderDashboard(<LiveDesk channelId="1234" active onOpenEvent={vi.fn()} onOpenView={vi.fn()} />, client);
  return { client, calls };
}

describe("„Neu laden“ nach einem Konflikt", () => {
  it.each(["gelingt", "scheitert"])("sperrt den Bereich, solange es lädt, und gibt ihn frei, wenn es %s", async (way) => {
    let finish: ((ok: boolean) => void) | undefined;
    const value = { value: "initial" };
    function Page() {
      const current = useQuery({ queryKey: keys.config("1234"), initialData: value, staleTime: Infinity, retry: false,
        queryFn: async () => {
          if (!await new Promise<boolean>((done) => { finish = done; })) throw new Error("nope");
          return { value: "frisch" };
        } });
      const write = useWrite({ channelId: "1234", resource: "config", draftSection: "connection", fn: async () => {
        throw new ApiError(409, "revision_conflict", { error: "revision_conflict" });
      } });
      const draft = useDraft<typeof value>("connection", current.data, { save: async () => {} });
      return <>
        <Toasts />
        <section data-panel="connection">
          <input aria-label="Grenze" value={draft.draft.value} onChange={(event) => draft.setDraft({ value: event.currentTarget.value })} />
        </section>
        <button type="button" onClick={() => { void write.run(undefined).catch(() => undefined); }}>Save</button>
      </>;
    }
    renderDashboard(<Page />);
    const field = screen.getByLabelText("Grenze");
    const panel = field.closest("section")!;
    fireEvent.change(field, { target: { value: "zone" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const reload = await screen.findByRole("button", { name: "Neu laden" });
    field.focus();
    fireEvent.click(reload);
    expect(panel).toHaveAttribute("inert");
    await waitFor(() => expect(finish).toBeDefined());
    // Wie im Browser: `inert` nimmt den Fokus weg.
    field.blur();
    await act(async () => { finish!(way === "gelingt"); });
    await waitFor(() => expect(panel).not.toHaveAttribute("inert"));
    expect(document.activeElement).toBe(field);
    await waitFor(() => expect(field).toHaveValue(way === "gelingt" ? "frisch" : "zone"));
  });
});

describe("Bühne", () => {
  it("zeigt und wiederholt den neuen Alert, sobald seine Szene gespeichert ist", async () => {
    const state = { events: [item(2, "playing", { phase: "prep" }), item(1, "done")], scenes: [1] };
    const { client, calls } = stage(state);
    const replay = screen.getByRole("button", { name: "Nochmal abspielen" });
    await waitFor(() => expect(replay).toBeEnabled());
    state.scenes.push(2);
    state.events = [item(2, "done"), item(1, "done")];
    await act(() => client.invalidateQueries({ queryKey: keys.channel("1234", "events"), predicate: (query) =>
      typeof query.queryKey.at(-1) === "object" }));
    await waitFor(() => expect(calls).toContain("GET /api/c/1234/events/2"));
    await waitFor(async () => {
      await act(async () => { fireEvent.click(replay); });
      expect(calls).toContain("POST /api/c/1234/events/2/replay");
    });
  });

  it("zählt die Warteschlange aus dem Status, wenn die Liste abgeschnitten ist", async () => {
    const events = Array.from({ length: 50 }, (_, index) => item(100 - index, "queued"));
    stage({ events, scenes: [], queueSize: 73 });
    const bar = within(screen.getByRole("region", { name: "Bühne" }));
    expect(await bar.findByText("Warteschlange: 73")).toBeInTheDocument();
    expect(bar.getByText("Stand unbekannt")).toBeInTheDocument();
  });
});

describe("Bühne bei spätem oder veraltetem Stand", () => {
  it("übernimmt keine Antwort, die noch vor der gespeicherten Szene begonnen wurde", async () => {
    let release!: () => void;
    const state = { events: [item(2, "playing", { phase: "prep" }), item(1, "done")], scenes: [1],
      hold: new Promise<void>((done) => { release = done; }) };
    const { client, calls } = stage(state);
    await waitFor(() => expect(calls).toContain("GET /api/c/1234/events/2"));
    state.scenes.push(2);
    state.events = [item(2, "done"), item(1, "done")];
    await act(() => client.invalidateQueries({ queryKey: keys.channel("1234", "events"),
      predicate: (query) => typeof query.queryKey.at(-1) === "object" }));
    // Die neue Suche läuft schon, die alte Antwort steht noch aus.
    await tick();
    await tick();
    await act(async () => { release(); });
    const replay = screen.getByRole("button", { name: "Nochmal abspielen" });
    await waitFor(() => expect(replay).toBeEnabled());
    await act(async () => { fireEvent.click(replay); });
    expect(calls).toContain("POST /api/c/1234/events/2/replay");
    expect(calls).not.toContain("POST /api/c/1234/events/1/replay");
  });

  it("zeigt neben „Spielt“ keine ältere Warteschlange aus dem Status", async () => {
    const events = [item(100, "playing"), ...Array.from({ length: 49 }, (_, index) => item(99 - index, "done"))];
    stage({ events, scenes: [], queueSize: 1, statusAge: -5_000 });
    const bar = within(screen.getByRole("region", { name: "Bühne" }));
    expect(await bar.findByText("Spielt")).toBeInTheDocument();
    expect(bar.queryByText(/Warteschlange/u)).not.toBeInTheDocument();
  });
});

describe("Bühne mit altem Status", () => {
  it("meldet nicht „Ruhe“, sondern lädt den Status einmal nach", async () => {
    let release!: (body: unknown) => void;
    const events = Array.from({ length: 50 }, (_, index) => item(100 - index, "done"));
    const { calls } = stage({ events, scenes: [], queueSize: 1, statusAge: -5_000,
      status: new Promise((done) => { release = done; }) });
    const bar = within(screen.getByRole("region", { name: "Bühne" }));
    await waitFor(() => expect(calls).toContain("GET /api/c/1234/status"));
    expect(bar.getByText("Stand unbekannt")).toBeInTheDocument();
    expect(bar.queryByText("Ruhe")).not.toBeInTheDocument();
    await act(async () => { release({ queue_size: 1 }); });
    expect(await bar.findByText("Warteschlange: 1")).toBeInTheDocument();
    expect(calls.filter((call) => call.endsWith("/status"))).toHaveLength(1);
  });
});

describe("Seitliche Navigation", () => {
  const rail = () => renderDashboard(<Rail view="desk" onSelect={vi.fn()} onSearch={vi.fn()} />);

  it("behält Escape für sich, solange ein Untermenü offen ist, und sonst nicht", () => {
    rail();
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    const material = screen.getByRole("link", { name: "Material" });
    fireEvent.keyDown(material, { key: "ArrowRight" });
    outside.mockClear();
    expect(fireEvent.keyDown(material, { key: "Escape" })).toBe(false);
    expect(outside).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(material, { key: "Escape" })).toBe(true);
    expect(outside).toHaveBeenCalledOnce();
    document.removeEventListener("keydown", outside);
  });

  it("geht schmal mit Pfeil rechts zum nächsten Ort", () => {
    stubMatchMedia();
    Object.assign(window, { innerWidth: 390 });
    rail();
    const live = screen.getByRole("link", { name: "Live" });
    live.focus();
    fireEvent.keyDown(live, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Regeln" }));
    Object.assign(window, { innerWidth: 1024 });
  });
});
