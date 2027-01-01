import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { useWrite } from "../../src/dashboard/data/writes";
import { CountersSection } from "../../src/dashboard/sections/CountersSection";
import { MediaTrash } from "../../src/dashboard/sections/MediaTrash";
import { LiveAsk, confirmLive, saveWithLiveAsk, type LiveKind } from "../../src/dashboard/shell/live-ask";
import { renderDashboard, testClient } from "./test-utils";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const kinds: LiveKind[] = ["save", "test", "delete", "restore", "reset", "rotate"];
const ask = <LiveAsk channelId="1234" channelName="Beispielkanal" />;
const question = () => screen.queryByRole("heading", { name: "Stream läuft gerade" });
const tick = () => act(() => new Promise<void>((done) => setTimeout(done, 0)));
const confirmQuestion = () => act(async () => {
  fireEvent.click(document.querySelector<HTMLButtonElement>("[data-live-confirm]")!);
});

function liveClient() {
  const client = testClient();
  client.setQueryData(keys.status("1234"), { live_since: Date.now() - 60_000 });
  return client;
}

/** Ein Schreibweg, wie ihn jeder Bereich hat. */
function writer(kind: LiveKind) {
  const fn = vi.fn(async (value: number) => value);
  let write!: ReturnType<typeof useWrite<number, number>>;
  function Writer() {
    write = useWrite<number, number>({ channelId: "1234", resource: "counters", ask: kind, fn });
    return ask;
  }
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ live_since: Date.now() })));
  renderDashboard(<Writer />, liveClient());
  return { fn, run: (value: number, confirmed?: true) => { act(() => { void write.run(value, confirmed); }); } };
}

describe("Eine Frage je Aktion", () => {
  it.each(kinds)("fragt bei „%s“ genau einmal, wenn die Bestätigung mitgegeben wird", async (kind) => {
    const { fn, run } = writer(kind);
    act(() => { void Promise.resolve(confirmLive(kind)).then((ok) => { if (ok) run(1, true); }); });
    await confirmQuestion();
    await waitFor(() => expect(fn).toHaveBeenCalledOnce());
    expect(question()).not.toBeInTheDocument();
  });

  it.each(kinds)("lässt nach einer Bestätigung für „%s“ einen fremden Timer selbst fragen", async (kind) => {
    const { fn, run } = writer(kind);
    let answered: boolean | Promise<boolean> = false;
    act(() => { answered = confirmLive(kind); });
    // Steht schon an, bevor die Bestätigung ankommt, und läuft direkt danach.
    void Promise.resolve(answered).then(() => { run(2); });
    await confirmQuestion();
    await tick();
    expect(fn).not.toHaveBeenCalled();
    expect(question()).toBeInTheDocument();
  });

  it("gibt die Bestätigung eines Speicherns nur an die eigenen Schreibaufrufe", async () => {
    const { fn, run } = writer("save");
    act(() => { void saveWithLiveAsk(async () => { run(2); }); });
    await confirmQuestion();
    expect(fn).not.toHaveBeenCalled();
    expect(question()).toBeInTheDocument();
  });

  it("nennt beim Speichern eines Entwurfs bei laufendem Stream auch dessen Hinweis und fragt ohne Stream nicht", async () => {
    writer("save");
    const save = vi.fn(async () => undefined);
    const confirm = vi.fn();
    vi.stubGlobal("confirm", confirm);
    act(() => { void saveWithLiveAsk(save, "Gilt auch in IRL."); });
    expect(question()).toBeInTheDocument();
    expect(screen.getByText("Gilt auch in IRL.")).toBeInTheDocument();
    await confirmQuestion();
    expect(save).toHaveBeenCalledOnce();
    cleanup();
    await expect(saveWithLiveAsk(save, "Gilt auch in IRL.")).resolves.toBe("saved");
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([["Zurückholen: alt.png", "restore"], ["Endgültig löschen: alt.png", "purge"]])(
    "fragt im Papierkorb bei „%s“ einmal und schreibt", async (name, action) => {
      const calls: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        calls.push(`${init.method ?? "GET"} ${String(input)}`);
        return Response.json({ media: [{ id: 1, name: "alt.png", kind: "image", bytes: 1, duration_ms: null, actor: { kind: "system" },
          expires_at: Date.now() + 86_400_000 }] });
      }));
      vi.stubGlobal("confirm", vi.fn(() => true));
      renderDashboard(<><MediaTrash channelId="1234" active onPurged={() => undefined} />{ask}</>, liveClient());
      fireEvent.click(await screen.findByRole("button", { name }));
      await confirmQuestion();
      await waitFor(() => expect(calls).toContain(`POST /api/c/1234/media/1/${action}`));
      expect(question()).not.toBeInTheDocument();
    });

  it.each(["Zurücksetzen: Subs", "Zähler löschen: Subs"])("fragt beim Zähler bei „%s“ einmal und schreibt", async (name) => {
    const writes: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if ((init.method ?? "GET") !== "GET") writes.push(String(input));
      return Response.json({ generation: 0, counters: [{ name: "subs", label: "Subs", value: 1, goal: null }] });
    }));
    renderDashboard(<><CountersSection channelId="1234" active />{ask}</>, liveClient());
    fireEvent.click(await screen.findByRole("button", { name }));
    await confirmQuestion();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(question()).not.toBeInTheDocument();
  });
});
