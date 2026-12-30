import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { useWrite } from "../../src/dashboard/data/writes";
import { useDraft } from "../../src/dashboard/shell/drafts";
import { LiveAsk, confirmLive } from "../../src/dashboard/shell/live-ask";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { renderDashboard, testClient } from "./test-utils";

afterEach(() => { vi.unstubAllGlobals(); });

const saved = { value: "saved" };

/** Ein Entwurf, dessen Speichern zwei Schreibvorgänge nacheinander auslöst. */
function Page({ first, second, test }: { first: () => Promise<void>; second: () => Promise<void>; test: () => Promise<void> }) {
  const one = useWrite({ channelId: "1234", resource: "alerts", fn: first });
  const two = useWrite({ channelId: "1234", resource: "config", fn: second });
  const send = useWrite({ channelId: "1234", resource: "test", ask: "test", fn: test });
  const { draft, setDraft } = useDraft("alerts", saved, { save: async (_draft, confirmed) => {
    await one.run(undefined, confirmed);
    await two.run(undefined, confirmed);
  } });
  return <>
    <input aria-label="Name" value={draft.value} onChange={(event) => setDraft({ value: event.currentTarget.value })} />
    <button type="button" onClick={() => { void send.run(undefined); }}>Test</button>
    <SaveBar activeSection="alerts" />
    <LiveAsk channelId="1234" channelName="Beispielkanal" />
  </>;
}

function setup(liveSince: number | null) {
  const status = { live_since: liveSince };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(status)));
  const client = testClient();
  // Eine Kopie: sonst änderte goLive den Cache selbst, und React Query meldete nichts Neues.
  client.setQueryData(keys.status("1234"), { ...status });
  const calls = { first: vi.fn(async () => undefined), second: vi.fn(async () => undefined), test: vi.fn(async () => undefined) };
  renderDashboard(<Page {...calls} />, client);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "neu" } });
  const goLive = () => act(async () => {
    status.live_since = Date.now();
    await client.refetchQueries({ queryKey: keys.status("1234") });
    // React Query meldet das Ergebnis erst im nächsten Takt an die Komponenten.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { calls, goLive };
}

const save = () => fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
const question = () => screen.queryByRole("heading", { name: "Stream läuft gerade" });

describe("Rückfrage bei laufendem Stream", () => {
  it("fragt ohne Stream nicht", async () => {
    const { calls } = setup(null);
    save();
    await waitFor(() => expect(calls.second).toHaveBeenCalledOnce());
    expect(question()).not.toBeInTheDocument();
  });

  it("fragt bei mehreren Schreibvorgängen genau einmal", async () => {
    const { calls } = setup(Date.now() - 60_000);
    save();
    save();
    expect(screen.getAllByRole("heading", { name: "Stream läuft gerade" })).toHaveLength(1);
    expect(screen.getByText("Die Änderung gilt sofort im Stream von Beispielkanal.")).toBeInTheDocument();
    expect(calls.first).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Trotzdem speichern" }));
    await waitFor(() => expect(calls.second).toHaveBeenCalledOnce());
    expect(calls.first).toHaveBeenCalledOnce();
    expect(question()).not.toBeInTheDocument();
  });

  it("schreibt nach Abbrechen nichts und behält den Entwurf", async () => {
    const { calls } = setup(Date.now());
    save();
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    await act(async () => { await Promise.resolve(); });
    expect(calls.first).not.toHaveBeenCalled();
    expect(calls.test).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Name")).toHaveValue("neu");
    expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled();
  });

  it("greift, wenn der Stream bei offener Seite beginnt", async () => {
    const { calls, goLive } = setup(null);
    await goLive();
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(question()).toBeInTheDocument();
    expect(calls.test).not.toHaveBeenCalled();
  });

  it("verschmilzt eine vorhandene Löschfrage mit der Rückfrage", async () => {
    setup(Date.now());
    const plain = vi.fn(() => true);
    let answer: boolean | Promise<boolean> = false;
    act(() => { answer = confirmLive("delete", "Liste löschen?", plain); });
    expect(screen.getByText("Liste löschen?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Trotzdem löschen" }));
    await expect(answer).resolves.toBe(true);
    expect(plain).not.toHaveBeenCalled();
  });

  it("bleibt zu, wenn die Antwort kommt, bevor der Dialog aufgeht", async () => {
    setup(Date.now());
    // Ohne `act` läuft der Effekt, der den Dialog öffnet, erst nach dem Rendern: Dazwischen kommt hier die Antwort.
    const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    scope.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      const early = new Promise<boolean>((resolve) => {
        const observer = new MutationObserver(() => {
          const confirm = document.querySelector<HTMLButtonElement>("[data-live-confirm]");
          if (!confirm) return;
          observer.disconnect();
          resolve(!document.querySelector("dialog")!.open);
          confirm.click();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
      await expect(confirmLive("show")).resolves.toBe(true);
      expect(await early).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(document.querySelector("dialog")!.open).toBe(false);
    } finally { scope.IS_REACT_ACT_ENVIRONMENT = true; }
  });
});

describe("Live-Status unbekannt oder noch nicht geladen", () => {
  const renderPage = (answer: () => Promise<Response>) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    const calls = { first: vi.fn(async () => undefined), second: vi.fn(async () => undefined), test: vi.fn(async () => undefined) };
    renderDashboard(<Page {...calls} />);
    return calls;
  };
  const sendTest = () => fireEvent.click(screen.getByRole("button", { name: "Test" }));

  it("fragt bei unbekanntem Status, ohne einen laufenden Stream zu behaupten", async () => {
    const calls = renderPage(async () => Response.json({ error: "nope" }, { status: 404 }));
    sendTest();
    expect(await screen.findByRole("heading", { name: "Live-Status unbekannt" })).toBeInTheDocument();
    expect(screen.getByText("Ob Beispielkanal gerade live ist, ist unbekannt. Läuft der Stream, erscheint der Test dort sofort."))
      .toBeInTheDocument();
    expect(question()).not.toBeInTheDocument();
    expect(calls.test).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Trotzdem testen" }));
    await waitFor(() => expect(calls.test).toHaveBeenCalledOnce());
  });

  it("wartet beim ersten Laden den Status ab und fragt ohne Stream nicht", async () => {
    let respond!: (response: Response) => void;
    const calls = renderPage(() => new Promise<Response>((resolve) => { respond = resolve; }));
    sendTest();
    await act(async () => { await Promise.resolve(); });
    expect(calls.test).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Trotzdem testen" })).not.toBeInTheDocument();
    await act(async () => { respond(Response.json({ live_since: null })); });
    await waitFor(() => expect(calls.test).toHaveBeenCalledOnce());
    expect(screen.queryByRole("button", { name: "Trotzdem testen" })).not.toBeInTheDocument();
  });

  it("lässt ausgenommene Schreibvorgänge durch", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ live_since: Date.now() })));
    const write = vi.fn(async () => undefined);
    function Counter() {
      const plus = useWrite({ channelId: "1234", resource: "counters", ask: (step: number) => step === 1 ? false : "save", fn: write });
      return <><button type="button" onClick={() => { void plus.run(1); }}>Plus</button>
        <LiveAsk channelId="1234" channelName="Beispielkanal" /></>;
    }
    renderDashboard(<Counter />);
    fireEvent.click(screen.getByRole("button", { name: "Plus" }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(question()).not.toBeInTheDocument();
  });
});
