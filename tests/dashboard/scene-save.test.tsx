import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { useSceneWrites } from "../../src/dashboard/scenes/scene-data";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import type { AlertDocument } from "../../src/shared/types";
import { alertWith, contents, discard, drag, holdQuestion, irl, isOpen, openScene, row, save, saveButton, saveState, scene, server, startServer,
  target, type, widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const frame = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const inBoth = [{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }];

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const eye = (id: string) => row(id)!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
const isOn = (id: string) => eye(id).getAttribute("aria-pressed") === "true";
const button = (name: string) => screen.getByRole("button", { name });
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));
const readCount = () => server.reads.length;
/** Hält jeden Schreibaufruf auf; liefert, was ihn freigibt. */
function holdWrites(): () => Promise<void> {
  let release!: () => void;
  server.gate = new Promise((resolve) => { release = resolve; });
  return () => act(async () => { release(); await Promise.resolve(); });
}
const clean = () => { expect(saveButton()).not.toBeVisible(); expect(saveState()).toBe("Alle Änderungen gespeichert"); };
const failReads = () => { server.misread = () => Response.json({ error: "internal" }, { status: 500 }); };
const status = () => document.querySelector(".scene-placement-status")!;

describe("Sammeln", () => {
  it("schickt Auge, Ziehen, Pfeiltasten und Zahl erst mit „Speichern“, zusammen in einer Anfrage", async () => {
    await openScene("main");
    clean();
    fireEvent.click(eye("widget:7"));
    drag("41", [50, 0]);
    fireEvent.keyDown(target("41")!, { key: "ArrowDown" });
    fireEvent.keyDown(target("41")!, { key: "ArrowDown", shiftKey: true });
    await type("topfi", "Topfi Breite %", "25");
    fireEvent.click(button("9:16"));
    await settle();
    expect(server.sent).toEqual([]);
    expect(saveState()).toBe("Ungespeichert: Gaming");
    expect(isOn("widget:7")).toBe(false);
    expect(target("41")).toHaveStyle({ left: "15%", top: "25.5%" });
    await save();
    expect(server.sent).toEqual([{ method: "PUT", path: "/overlays/main/content", body: {
      size: { from: { w: 1920, h: 1080 }, to: { w: 1080, h: 1920 } },
      alerts: [{ id: 41, record_id: "scene-alert-record", x: { from: 10, to: 15 }, y: { from: 20, to: 25.5 } }],
      widgets: [{ id: 7, record_id: "record-a", shown: false }],
      topfi: { sw: { from: 20, to: 25 } }
    } }]);
    expect(screen.getByText("Szene gespeichert.")).toBeInTheDocument();
    clean();
    expect(target("41")).toHaveStyle({ left: "15%", top: "25.5%" });
    expect(isOn("widget:7")).toBe(false);
  });

  it("fragt bei laufendem Stream einmal beim Speichern, nie davor, auch wenn nur ausgeblendet wird", async () => {
    await openScene("main");
    fireEvent.click(eye("widget:7"));
    await settle();
    expect(confirmLive).not.toHaveBeenCalled();
    vi.mocked(confirmLive).mockReturnValueOnce(false);
    fireEvent.click(saveButton());
    await settle();
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"]]);
    expect(server.sent).toEqual([]);
    expect(isOn("widget:7")).toBe(false);
    expect(saveState()).toBe("Ungespeichert: Gaming");
    await save();
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"], ["save"]]);
    expect(server.widgets[0]!.shown_in).toEqual([]);
  });

  it("ist wieder sauber, wenn alles steht wie vorher", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    fireEvent.click(eye("41"));
    drag("41", [50, 0]);
    drag("41", [-50, 0]);
    clean();
  });

  it("übernimmt eine getippte Zahl, in der beim Speichern noch der Fokus steht", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    const input = await type("41", "Raid X %", "33", false);
    input.focus();
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 41, record_id: "scene-alert-record", on: false, x: { from: 10, to: 33 } }] }]);
  });

  it("zählt einen Doppelklick aufs Auge einmal", async () => {
    await openScene("main");
    fireEvent.click(eye("41"), { detail: 1 });
    fireEvent.click(eye("41"), { detail: 2 });
    expect(isOn("41")).toBe(false);
  });

  it("„Verwerfen“ stellt Augen, Plätze, Größe und Zahlen zurück", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    fireEvent.click(eye("widget:7"));
    drag("topfi", [50, 0]);
    fireEvent.click(button("9:16"));
    fireEvent.click(row("widget:7")!);
    fireEvent.click(button("Herausnehmen: Wortliste"));
    expect(row("widget:7")).toBeNull();
    discard();
    clean();
    expect([isOn("41"), isOn("widget:7")]).toEqual([true, true]);
    expect(target("topfi")).toHaveStyle({ left: "60%" });
    expect(button("16:9")).toHaveAttribute("aria-pressed", "true");
    expect(status()).not.toHaveTextContent("OBS");
    await settle();
    expect(server.sent).toEqual([]);
  });

  it("schickt „shown“ nicht mit, wenn das Pult inzwischen dasselbe geschaltet hat oder das Auge unberührt ist", async () => {
    const { client } = await openScene("main");
    drag("widget:7", [50, 0]);
    server.widgets = [{ ...server.widgets[0]!, shown_in: [] }];
    await act(() => client.invalidateQueries({ queryKey: keys.widgets("1234") }));
    await waitFor(() => expect(isOn("widget:7")).toBe(false));
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", x: { from: 10, to: 15 } }] }]);
    expect(server.widgets[0]!.shown_in).toEqual([]);
  });
});

describe("Während des Speicherns", () => {
  it("lässt sich nichts ändern", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    const release = holdWrites();
    fireEvent.click(saveButton());
    await waitFor(() => expect(saveState()).toBe("Speichert …"));
    expect(isOpen()).toBe(false);
    for (const id of ["41", "widget:7"]) expect(eye(id)).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(eye("41"));
    fireEvent.click(eye("widget:7"));
    drag("41", [50, 0]);
    fireEvent.keyDown(target("41")!, { key: "ArrowRight" });
    expect(screen.getByLabelText("Raid X %")).toBeDisabled();
    expect(button("9:16")).toBeDisabled();
    expect(document.querySelector("[data-page-discard]")).toBeDisabled();
    fireEvent.click(document.querySelector('[data-scene-open="41"]')!);
    expect(server.alertsOpened).toBe(0);
    expect([isOn("41"), isOn("widget:7")]).toEqual([false, true]);
    expect(target("41")).toHaveStyle({ left: "10%" });
    await release();
    await waitFor(() => expect(isOpen()).toBe(true));
    clean();
    expect(server.sent).toHaveLength(1);
    expect(eye("41")).not.toHaveAttribute("aria-disabled");
  });
});

describe("Jemand anderes war schneller", () => {
  it("behält den Entwurf, nennt das Element und speichert beim zweiten Mal", async () => {
    await openScene("main");
    drag("41", [50, 0]);
    fireEvent.click(eye("widget:7"));
    server.alerts = [alertWith({ ...frame, x: 70 }, [], { revision: 9 })];
    await save();
    expect(screen.getByText("„Raid“ wurde inzwischen geändert. Nichts ist gespeichert. Prüfe die Szene und speichere noch einmal."))
      .toBeInTheDocument();
    expect(server.widgets[0]!.shown_in).toEqual(["main"]);
    expect(isOn("widget:7")).toBe(false);
    expect(target("41")).toHaveStyle({ left: "15%" });
    await save();
    expect(contents()[1]).toEqual({ alerts: [{ id: 41, record_id: "scene-alert-record", x: { from: 70, to: 15 } }],
      widgets: [{ id: 7, record_id: "record-a", shown: false }] });
    clean();
  });

  it("nennt bei der Größe die Szene", async () => {
    await openScene("main");
    fireEvent.click(button("9:16"));
    server.mainSize = { w: 1280, h: 720 };
    await save();
    expect(screen.getByText("Die Szene wurde inzwischen geändert. Nichts ist gespeichert. Prüfe sie und speichere noch einmal."))
      .toBeInTheDocument();
    await save();
    expect(contents()[1]).toEqual({ size: { from: { w: 1280, h: 720 }, to: { w: 1080, h: 1920 } } });
  });

  it.each([
    ["gelöscht", () => { server.alerts = server.alerts.slice(1); }],
    ["durch einen anderen unter derselben Nummer ersetzt", () => { server.alerts = [{ ...server.alerts[0]!, record_id: "other", name: "Neu" }, server.alerts[1]!]; }]
  ])("nimmt heraus, was inzwischen %s ist, und speichert den Rest", async (_, change) => {
    server.alerts = [alertWith(frame), alertWith(undefined, [], { id: 42, record_id: "rec-sub", name: "Sub" })];
    await openScene("main");
    fireEvent.click(eye("41"));
    fireEvent.click(eye("42"));
    change();
    await save();
    expect(screen.getByText("„Raid“ gibt es nicht mehr. Nichts ist gespeichert. Speichere noch einmal.")).toBeInTheDocument();
    expect(isOn("42")).toBe(false);
    await save();
    expect(contents()[1]).toEqual({ alerts: [{ id: 42, record_id: "rec-sub", on: false }] });
    clean();
  });

  it("speichert unter der neuen Nummer, wenn etwas gelöscht und mit einer anderen zurückgeholt wurde", async () => {
    await openScene("main");
    drag("41", [50, 0]);
    fireEvent.click(eye("widget:7"));
    server.alerts = [{ ...server.alerts[0]!, id: 51 }];
    server.widgets = [{ ...server.widgets[0]!, id: 17 }];
    await save();
    await save();
    expect(contents()[1]).toEqual({ alerts: [{ id: 51, record_id: "scene-alert-record", x: { from: 10, to: 15 } }],
      widgets: [{ id: 17, record_id: "record-a", shown: false }] });
    clean();
  });

  it("sagt es auch ohne Speicherversuch, wenn ein Abruf das Element nicht mehr bringt", async () => {
    const { client } = await openScene("main");
    drag("widget:7", [50, 0]);
    server.widgets = [widget([inBoth[1]!])];
    await act(() => client.invalidateQueries({ queryKey: keys.widgets("1234") }));
    expect(await screen.findByText("„Wortliste“ liegt nicht mehr in dieser Szene.")).toBeInTheDocument();
    clean();
    expect(server.sent).toEqual([]);
  });

  it("lässt den Entwurf nach einem Fehler, der nur ein Element meint, und nennt es", async () => {
    await openScene("irl");
    fireEvent.click(eye("widget:7"));
    server.refuse = () => Response.json({ error: "widget_empty", kind: "widget", id: 7 }, { status: 409 });
    fireEvent.click(saveButton());
    expect(await screen.findByText(/^„Wortliste“ lässt sich nicht einblenden: .+ Nichts ist gespeichert\.$/u)).toBeInTheDocument();
    expect(isOn("widget:7")).toBe(true);
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });
});

describe("Gespeichert, aber nicht geladen", () => {
  it("sperrt bis „Neu laden“, holt damit nur und schickt nichts noch einmal", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    server.refuse = () => { failReads(); return null; };
    fireEvent.click(saveButton());
    expect(await screen.findByText("Gespeichert. Der neue Stand ließ sich nicht laden.")).toBeInTheDocument();
    clean();
    expect(isOn("41")).toBe(false);
    expect(eye("41")).toHaveAttribute("aria-disabled", "true");
    // Das Pult blendet inzwischen aus: Das bleibt so.
    server.widgets = [{ ...server.widgets[0]!, shown_in: [] }];
    server.misread = null;
    const before = readCount();
    fireEvent.click(button("Neu laden"));
    await waitFor(() => expect(isOpen()).toBe(true));
    expect(readCount()).toBeGreaterThan(before);
    expect(server.sent).toHaveLength(1);
    expect([isOn("41"), isOn("widget:7")]).toEqual([false, false]);
    expect(server.widgets[0]!.shown_in).toEqual([]);
    clean();
  });
});

describe("Keine Antwort", () => {
  const lose = () => { server.refuse = () => { throw new TypeError("Failed to fetch"); }; };

  it("lädt neu und lässt noch einmal speichern, wenn nichts ankam", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    lose();
    const before = readCount();
    await save();
    expect(screen.getByText("Ob gespeichert wurde, ist unklar. Prüfe, was noch offen ist, und speichere noch einmal.")).toBeInTheDocument();
    expect(readCount()).toBeGreaterThan(before);
    expect(isOn("41")).toBe(false);
    server.refuse = null;
    await save();
    expect(server.alerts[0]!.places!.find(({ overlay }) => overlay === "main")!.on).toBe(false);
    clean();
  });

  it("ist fertig, wenn doch alles geschrieben ist", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    server.refuse = () => {
      server.alerts = [{ ...server.alerts[0]!, places: [{ overlay: "main", on: false, place: { x: 10, y: 20, sw: 40 } }] }];
      return Response.json({ error: "internal" }, { status: 502 });
    };
    await save();
    expect(screen.getByText("Szene gespeichert.")).toBeInTheDocument();
    clean();
  });

  it("behält ohne Verbindung den Entwurf und verlangt „Neu laden“ vor dem nächsten Speichern", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    lose();
    failReads();
    fireEvent.click(saveButton());
    expect(await screen.findByText("Keine Verbindung. Dein Entwurf bleibt hier.")).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(isOn("41")).toBe(false);
    server.misread = null;
    server.refuse = null;
    fireEvent.click(button("Neu laden"));
    await waitFor(() => expect(isOpen()).toBe(true));
    await save();
    expect(contents()).toHaveLength(2);
    clean();
  });
});

describe("Verworfen, bevor neu geladen ist", () => {
  const noConnection = () => { failReads(); throw new TypeError("Failed to fetch"); };
  const conflict = () => { failReads(); return Response.json({ error: "revision_conflict", kind: "alert", id: 41 }, { status: 409 }); };

  /** „Speichern“ und das Laden danach scheitern, dann geht beides wieder. */
  async function fail(refuse: () => Response): Promise<void> {
    fireEvent.click(eye("41"));
    server.refuse = refuse;
    fireEvent.click(saveButton());
    await screen.findByText("Keine Verbindung. Dein Entwurf bleibt hier.");
    server.misread = null;
    server.refuse = null;
  }
  async function reloadSilently(): Promise<void> {
    fireEvent.click(button("Neu laden"));
    await waitFor(() => expect(isOpen()).toBe(true));
    expect(document.querySelector("[data-toast]")?.textContent ?? "").toBe("");
    clean();
    expect(isOn("41")).toBe(true);
    expect(contents()).toHaveLength(1);
  }

  it.each([["ohne Antwort", noConnection], ["nach einem Konflikt", conflict]])("meldet „Neu laden“ %s nichts mehr", async (_, refuse) => {
    await openScene("main");
    await fail(refuse);
    discard();
    await reloadSilently();
  });

  it("meldet auch nach einem Wechsel hin und zurück nichts", async () => {
    const { show } = await openScene("main");
    await fail(noConnection);
    show("irl");
    await waitFor(clean);
    show("main");
    await reloadSilently();
  });

  it("speichert danach wieder wie sonst", async () => {
    await openScene("main");
    await fail(noConnection);
    discard();
    await reloadSilently();
    fireEvent.click(eye("41"));
    await save();
    expect(screen.getByText("Szene gespeichert.")).toBeInTheDocument();
    expect(isOn("41")).toBe(false);
  });
});

describe("Unbekanntes Ziel", () => {
  it("behält den Entwurf, wenn der Server die Route nicht kennt", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    server.refuse = () => Response.json({ error: "not_found" }, { status: 404 });
    fireEvent.click(saveButton());
    expect(await screen.findByText("Speichern geht mit dieser Version von Alertwerk nicht. Dein Entwurf bleibt hier, bis du die Seite neu lädst."))
      .toBeInTheDocument();
    expect(isOn("41")).toBe(false);
    expect(saveState()).toBe("Ungespeichert: Gaming");
  });

  it("verwirft ihn, wenn es die Szene nicht mehr gibt, und lädt die Liste", async () => {
    await openScene("irl");
    fireEvent.click(eye("41"));
    server.scenes = [scene()];
    const before = server.reads.filter((path) => path === "/overlays").length;
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.reads.filter((path) => path === "/overlays").length).toBeGreaterThan(before));
    await waitFor(clean);
  });
});

describe("Was sofort gilt", () => {
  it("Hintergrund und Name lassen den Entwurf stehen; der Hintergrund fragt nicht", async () => {
    const { client } = await openScene("irl");
    drag("41", [50, 0]);
    fireEvent.click(button("Schwarz"));
    await waitFor(() => expect(server.sent.map(({ path }) => path)).toEqual(["/config"]));
    expect(confirmLive).not.toHaveBeenCalled();
    const { result } = renderHook(() => useSceneWrites("1234"),
      { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    await act(() => result.current.renameScene.run({ scene: server.scenes[1]!, name: "Unterwegs" }));
    await waitFor(() => expect(saveState()).toBe("Ungespeichert: Unterwegs"));
    expect(target("41")).toHaveStyle({ left: "15%" });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 41, record_id: "scene-alert-record", x: { from: 10, to: 15 } }] }]);
    clean();
  });

  it("lässt erst speichern, wenn der Hintergrund geschrieben ist", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    const release = holdWrites();
    fireEvent.click(button("Schwarz"));
    await waitFor(() => expect(saveButton()).toBeDisabled());
    await release();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(isOn("41")).toBe(false);
    await save();
    expect(server.sent.map(({ path }) => path)).toEqual(["/config", "/overlays/main/content"]);
  });

  it("verwirft den Entwurf, wenn die Szene verschwindet oder gewechselt wird", async () => {
    server.scenes = [scene(), irl(), irl({ key: "talk", record_id: "rec-talk", name: "Talk" })];
    const { client, show } = await openScene("irl");
    fireEvent.click(eye("41"));
    show("talk");
    await waitFor(clean);
    show("irl");
    await waitFor(() => expect(isOn("41")).toBe(false));
    clean();
    fireEvent.click(eye("41"));
    server.scenes = [scene()];
    await act(() => client.invalidateQueries({ queryKey: keys.overlays("1234") }));
    await waitFor(clean);
    expect(server.sent).toEqual([]);
  });

  it("stellt die Rückfrage nicht für eine andere Szene", async () => {
    server.scenes = [scene(), irl(), irl({ key: "talk", record_id: "rec-talk", name: "Talk" })];
    const { show } = await openScene("irl");
    fireEvent.click(eye("41"));
    const answer = holdQuestion();
    fireEvent.click(saveButton());
    show("talk");
    await act(async () => { answer(true); });
    await settle();
    expect(server.sent).toEqual([]);
  });
});

describe("Offener Entwurf im Alert-Editor", () => {
  const openDraft = async (change: (doc: AlertDocument) => AlertDocument = (doc) => doc) => {
    const view = await openScene("main");
    const { doc, name, id, record_id: recordId, revision } = server.alerts[0]!;
    act(() => { view.store.actions.setDocument(change(doc), name, { id, recordId, revision }, true); view.store.actions.setName("Entwurf"); });
    return view;
  };

  it("zieht nach, wenn nur das Auge geändert wurde", async () => {
    const { store } = await openDraft();
    fireEvent.click(eye("41"));
    await save();
    expect(store.getSnapshot().alert.revision).toBe(4);
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, editorConflict: false });
  });

  it("zieht auch nach, wenn die Alerts schon vor „Neu laden“ neu geladen sind", async () => {
    const { client, store } = await openDraft();
    fireEvent.click(eye("41"));
    server.refuse = () => { failReads(); return null; };
    fireEvent.click(saveButton());
    await screen.findByText("Gespeichert. Der neue Stand ließ sich nicht laden.");
    server.misread = null;
    await act(() => client.invalidateQueries({ queryKey: keys.alerts("1234") }));
    fireEvent.click(button("Neu laden"));
    await waitFor(() => expect(isOpen()).toBe(true));
    expect(store.getSnapshot().alert.revision).toBe(4);
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true });
  });

  it("zieht nach, wenn der Alert erst nach dem Speichern geöffnet und dann nur sein Auge geändert wurde", async () => {
    const { client, store } = await openScene("main");
    fireEvent.click(eye("41"));
    server.refuse = () => { failReads(); return null; };
    fireEvent.click(saveButton());
    await screen.findByText("Gespeichert. Der neue Stand ließ sich nicht laden.");
    server.misread = null;
    await act(() => client.invalidateQueries({ queryKey: keys.alerts("1234") }));
    const { doc, name, id, record_id: recordId, revision } = server.alerts[0]!;
    act(() => { store.actions.setDocument(doc, name, { id, recordId, revision }, true); store.actions.setName("Entwurf"); });
    server.alerts = [{ ...server.alerts[0]!, revision: 5 }];
    fireEvent.click(button("Neu laden"));
    await waitFor(() => expect(isOpen()).toBe(true));
    expect(store.getSnapshot().alert.revision).toBe(5);
  });

  it("bekommt den neuen Stand, wenn der Alert ohne Entwurf offen ist, auch erst während des Speicherns geöffnet", async () => {
    const { store } = await openScene("main");
    drag("41", [50, 0]);
    const { doc, name, id, record_id: recordId, revision } = server.alerts[0]!;
    const release = holdWrites();
    fireEvent.click(saveButton());
    act(() => { store.actions.setDocument(doc, name, { id, recordId, revision }, true); });
    await release();
    await waitFor(() => expect(store.getSnapshot().alert.revision).toBe(4));
    expect(store.getSnapshot().doc?.frame).toEqual(server.alerts[0]!.doc.frame);
    expect(store.getSnapshot().dirty).toBe(false);
  });

  it.each([
    ["in der ersten Szene verschoben", () => drag("41", [50, 0]), () => undefined],
    ["nebenher umbenannt", () => fireEvent.click(eye("41")), () => { server.alerts = [{ ...server.alerts[0]!, name: "Fremd", revision: 9 }]; }]
  ])("bleibt beim alten Stand, wenn der Alert %s wurde", async (_, change, meanwhile) => {
    const { store } = await openDraft();
    change();
    meanwhile();
    await save();
    // Der Alert-Editor bekommt so beim Speichern den Konflikt, statt den fremden Stand zu überschreiben.
    expect(store.getSnapshot().alert.revision).toBe(3);
    expect(store.getSnapshot().name).toBe("Entwurf");
  });
});
