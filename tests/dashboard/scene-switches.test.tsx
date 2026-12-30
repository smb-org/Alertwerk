import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { useWidgetWrites } from "../../src/dashboard/widgets/widget-data";
import { chatStateText } from "../../src/dashboard/widgets/widget-texts";
import { DEFAULT_WIDGET_PLACE } from "../../src/shared/widgets";
import { alertWith, drag, holdQuestion, irl, openScene, row, rowNames, scene, server, startServer, target, type, widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/dashboard/shell/live-ask")>();
  return { ...actual, confirmLive: vi.fn(() => true) };
});

const frame = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const inBoth = [{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }];

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const eye = (id: string) => row(id)!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
const away = (id: string) => document.querySelector<HTMLElement>(`[data-away-id="${id}"]`);
const button = (name: string) => screen.getByRole("button", { name });
const alertBody = (overlay: string, on: boolean, id = 41, revision = 3) => ({ overlay, alerts: [
  { id, expected_revision: revision, expected_record_id: id === 41 ? "scene-alert-record" : "other", on }] });
/** Hält jeden Schreibaufruf auf; liefert, was ihn freigibt. */
function holdWrites(): () => Promise<void> {
  let release!: () => void;
  server.gate = new Promise((resolve) => { release = resolve; });
  return () => act(async () => { release(); await Promise.resolve(); });
}
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));

describe("Auge eines Alerts", () => {
  it("schaltet ihn mit genau einer Anfrage in dieser Szene ein und wieder aus", async () => {
    await openScene("irl");
    expect(eye("41")).toHaveAccessibleName("Raid in IRL einschalten");
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(eye("41"));
    await waitFor(() => expect(eye("41")).toHaveAccessibleName("Raid in IRL ausschalten"));
    await waitFor(() => expect(eye("41")).not.toHaveAttribute("aria-disabled"));
    expect(eye("41")).toHaveAttribute("aria-pressed", "true");
    expect(row("41")).toHaveTextContent("läuft hier");
    fireEvent.click(eye("41"));
    await waitFor(() => expect(server.sent).toHaveLength(2));
    // Ohne Platz: Der Alert bleibt, wo er dort ist.
    expect(server.sent).toEqual([{ method: "PUT", path: "/alerts/places", body: alertBody("irl", true) },
      { method: "PUT", path: "/alerts/places", body: alertBody("irl", false, 41, 4) }]);
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"], ["save"]]);
    expect(server.alerts[0]!.places![0]).toEqual({ overlay: "main", on: true, place: { x: 10, y: 20, sw: 40 } });
  });

  it("lässt auch den letzten ausschalten; er bleibt gewählt und blass auf der Bühne", async () => {
    await openScene("main");
    fireEvent.click(eye("41"));
    await waitFor(() => expect(server.alerts[0]!.places![0]!.on).toBe(false));
    await waitFor(() => expect(eye("41")).not.toHaveAttribute("aria-disabled"));
    expect(row("41")).toHaveAttribute("aria-current", "true");
    expect(row("41")).toHaveTextContent("aus");
    expect(target("41")).toHaveClass("is-off");
    expect(document.querySelector('[data-scene-label="41"]')).toHaveTextContent("Raid · aus");
  });

  it("zeigt den neuen Zustand schon während der Rückfrage und stellt ihn bei „Abbrechen“ zurück", async () => {
    await openScene("main");
    const answer = holdQuestion();
    fireEvent.click(eye("41"));
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    expect(eye("41")).toHaveAttribute("aria-disabled", "true");
    await act(async () => { answer(false); });
    await waitFor(() => expect(eye("41")).toHaveAttribute("aria-pressed", "true"));
    expect(eye("41")).not.toHaveAttribute("aria-disabled");
    await settle();
    expect(server.sent).toEqual([]);
  });

  it("springt nach einem Fehler zurück und schickt von selbst nichts mehr", async () => {
    await openScene("main");
    server.refuse = () => Response.json({ error: "overlay_not_found" }, { status: 404 });
    fireEvent.click(eye("41"));
    expect(await screen.findByText("Diese Szene gibt es nicht mehr.")).toBeInTheDocument();
    await waitFor(() => expect(eye("41")).toHaveAttribute("aria-pressed", "true"));
    await settle();
    expect(server.sent).toHaveLength(1);
  });

  it("schaltet nichts, wenn der Alert inzwischen geändert wurde, und sagt es", async () => {
    await openScene("main");
    server.alerts = [alertWith(frame, [], { revision: 9 })];
    fireEvent.click(eye("41"));
    expect(await screen.findByText("„Raid“ wurde inzwischen geändert – neu geladen. Nichts wurde geschaltet.")).toBeInTheDocument();
    await waitFor(() => expect(eye("41")).toHaveAttribute("aria-pressed", "true"));
    expect(server.sent).toHaveLength(1);
    // Ein neuer Klick gilt dem neuen Stand.
    await waitFor(() => expect(eye("41")).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(eye("41"));
    await waitFor(() => expect(server.sent[1]?.body).toEqual(alertBody("main", false, 41, 9)));
  });

  it("zählt einen Doppelklick einmal, auch wenn der erste Klick schon gespeichert ist", async () => {
    await openScene("main");
    const release = holdWrites();
    fireEvent.click(eye("41"), { detail: 1 });
    fireEvent.click(eye("41"), { detail: 1 });
    await release();
    await waitFor(() => expect(eye("41")).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(eye("41"), { detail: 2 });
    await settle();
    expect(server.sent.map(({ body }) => body)).toEqual([alertBody("main", false)]);
  });

  it("verliert den Klick nicht, während ein Platz geschrieben wird", async () => {
    await openScene("main");
    const release = holdWrites();
    drag("41", [50, 0]);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.click(eye("41"));
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    await release();
    await waitFor(() => expect(server.sent[1]?.body).toEqual(alertBody("main", false, 41, 4)));
    await waitFor(() => expect(server.alerts[0]!.places![0]).toEqual({ overlay: "main", on: false, place: { x: 15, y: 20, sw: 40 } }));
  });

  it("schreibt ruhende Pfeiltasten zuerst", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.keyDown(target("41")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.click(eye("41"));
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(server.sent[0]!.body).toMatchObject({ alerts: [{ on: true, x: 15 }] });
    expect(server.sent[1]!.body).toEqual(alertBody("main", false, 41, 4));
  });

  it("lässt einen offenen Entwurf des Alerts speicherbar", async () => {
    const { store } = await openScene("main");
    const { doc, name, id, record_id: recordId, revision } = server.alerts[0]!;
    act(() => { store.actions.setDocument(doc, name, { id, recordId, revision }, true); store.actions.setName("Entwurf"); });
    fireEvent.click(eye("41"));
    await waitFor(() => expect(store.getSnapshot().alert.revision).toBe(4));
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, editorConflict: false });
  });
});

describe("Auge eines Widgets", () => {
  it("blendet es in dieser Szene ein, mit Rückfrage, und ohne Rückfrage aus", async () => {
    await openScene("irl");
    expect(eye("widget:7")).toHaveAccessibleName("Wortliste in IRL einblenden");
    expect(row("widget:7")).toHaveTextContent("ausgeblendet");
    fireEvent.click(eye("widget:7"));
    await waitFor(() => expect(eye("widget:7")).toHaveAccessibleName("Wortliste in IRL ausblenden"));
    await waitFor(() => expect(eye("widget:7")).not.toHaveAttribute("aria-disabled"));
    expect(target("widget:7")).not.toHaveClass("is-off");
    fireEvent.click(eye("widget:7"));
    await waitFor(() => expect(server.widgets[0]!.shown_in).toEqual(["main"]));
    expect(server.sent).toEqual([
      { method: "POST", path: "/widgets/7/show", body: { expected_record_id: "record-a", overlay: "irl" } },
      { method: "POST", path: "/widgets/7/hide", body: { expected_record_id: "record-a", overlay: "irl" } }]);
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["show"]]);
  });

  it("stellt das Auge zurück, wenn die Rückfrage abgelehnt wird", async () => {
    await openScene("irl");
    vi.mocked(confirmLive).mockReturnValueOnce(Promise.resolve(false));
    fireEvent.click(eye("widget:7"));
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(eye("widget:7")).toHaveAttribute("aria-pressed", "false"));
    await settle();
    expect(server.sent).toEqual([]);
  });

  it("nennt den Grund am gesperrten Auge und schickt nichts", async () => {
    server.widgets = [widget(inBoth, { kind: "text_image", settings: { items: [] }, shown_in: [] })];
    await openScene("main");
    const locked = eye("widget:7");
    expect(locked).toHaveAttribute("aria-disabled", "true");
    expect(locked).not.toBeDisabled();
    expect(locked).toHaveAccessibleDescription("Noch kein Eintrag.");
    fireEvent.click(locked);
    await settle();
    expect(locked).toHaveAttribute("aria-pressed", "false");
    expect(server.sent).toEqual([]);
    expect(confirmLive).not.toHaveBeenCalled();
  });

  it("nennt ein Problem mit dem Chat und lässt trotzdem ausblenden", async () => {
    server.widgets = [widget(inBoth, { chat: "no_slot" })];
    await openScene("main");
    expect(eye("widget:7")).not.toHaveAttribute("aria-disabled");
    expect(row("widget:7")).toHaveTextContent("eingeblendet");
    fireEvent.click(eye("widget:7"));
    await waitFor(() => expect(server.sent.map(({ path }) => path)).toEqual(["/widgets/7/hide"]));
    await waitFor(() => expect(eye("widget:7")).toHaveAttribute("aria-disabled", "true"));
    expect(eye("widget:7")).toHaveAccessibleDescription(chatStateText("no_slot", true).text);
  });
});

describe("Mehrere Augen", () => {
  it("wirken auch, wenn sie schnell nacheinander geklickt werden: zwei Widgets und ein Alert", async () => {
    server.widgets = [widget(inBoth), widget(inBoth, { id: 8, record_id: "record-b", name: "Zitat" })];
    await openScene("main");
    const release = holdWrites();
    for (const id of ["widget:7", "widget:8", "41"]) fireEvent.click(eye(id));
    for (const id of ["widget:7", "widget:8", "41"]) expect(eye(id)).toHaveAttribute("aria-pressed", "false");
    await release();
    await waitFor(() => expect(server.sent).toHaveLength(3));
    await waitFor(() => { for (const id of ["widget:7", "widget:8", "41"]) expect(eye(id)).not.toHaveAttribute("aria-disabled"); });
    expect(server.widgets.map(({ shown_in }) => shown_in)).toEqual([[], []]);
    expect(server.alerts[0]!.places![0]!.on).toBe(false);
  });

  it("Während an einem geschrieben wird, ist nur dieses gesperrt", async () => {
    server.alerts = [alertWith(frame), alertWith(undefined, [], { id: 42, record_id: "other", name: "Sub" })];
    await openScene("main");
    const release = holdWrites();
    fireEvent.click(eye("41"));
    expect(eye("41")).toHaveAttribute("aria-disabled", "true");
    expect(eye("42")).not.toHaveAttribute("aria-disabled");
    expect(eye("widget:7")).not.toHaveAttribute("aria-disabled");
    await release();
  });
});

describe("Was den Stream nicht berührt", () => {
  it("die Zeile wählt nur aus, „Im Editor …“ ändert nur die Bühne", async () => {
    server.alerts = [alertWith(frame), alertWith(undefined, [], { id: 42, record_id: "other", name: "Sub" })];
    await openScene("main");
    fireEvent.click(row("42")!);
    expect(row("42")).toHaveAttribute("aria-current", "true");
    fireEvent.click(button("Im Editor nur diesen zeigen"));
    expect(target("42")).not.toBeNull();
    for (const id of ["41", "topfi", "widget:7"]) expect(target(id)).toBeNull();
    // Die Auswahl nimmt den Blick mit; die Augen stehen, wie sie standen.
    fireEvent.click(row("41")!);
    expect(target("41")).not.toBeNull();
    expect(target("42")).toBeNull();
    expect(eye("42")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("Im Editor alle zeigen"));
    for (const id of ["41", "42", "topfi", "widget:7"]) expect(target(id)).not.toBeNull();
    await settle();
    expect(server.sent).toEqual([]);
    expect(confirmLive).not.toHaveBeenCalled();
  });

  it("Ausgeschaltetes steht nur auf der Bühne, solange es gewählt ist, und lässt sich dort platzieren", async () => {
    server.alerts = [alertWith(frame), { ...alertWith(undefined, [], { id: 42, record_id: "other", name: "Sub" }),
      places: [{ overlay: "main", on: false, place: null }] }];
    await openScene("main");
    expect(target("42")).toBeNull();
    fireEvent.click(row("42")!);
    expect(target("42")).toHaveClass("is-off");
    drag("42", [50, 0]);
    await waitFor(() => expect(server.sent.map(({ body }) => body)).toEqual([{ overlay: "main", alerts: [
      expect.objectContaining({ id: 42, on: false, x: 5 })] }]));
    fireEvent.click(row("41")!);
    expect(target("42")).toBeNull();
  });

  it("Der Abruf der Widgets stört ein getipptes Zahlenfeld nicht", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await openScene("main");
      const input = await type("widget:7", "Wortliste X %", "33", false);
      const before = server.reads.filter((path) => path === "/widgets").length;
      server.widgets = [widget(inBoth, { shown_in: [] })];
      await act(() => vi.advanceTimersByTimeAsync(5200));
      await waitFor(() => expect(server.reads.filter((path) => path === "/widgets").length).toBeGreaterThan(before));
      await waitFor(() => expect(eye("widget:7")).toHaveAttribute("aria-pressed", "false"));
      expect(screen.getByLabelText("Wortliste X %")).toBe(input);
      expect(input).toHaveValue(33);
      expect(row("widget:7")).toHaveAttribute("aria-current", "true");
      expect(server.sent).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe("Hinzufügen und Herausnehmen", () => {
  const quote = (places: Parameters<typeof widget>[0]) => widget(places, { id: 8, record_id: "record-b", name: "Zitat" });

  it("legt ein Widget mit seinem Platz aus der ersten Szene hierher, ausgeblendet, und wählt es", async () => {
    server.widgets = [widget([inBoth[0]!])];
    await openScene("irl");
    expect(row("widget:7")).toBeNull();
    fireEvent.click(button("Hinzufügen: Wortliste"));
    await waitFor(() => expect(row("widget:7")).toHaveAttribute("aria-current", "true"));
    expect(server.sent).toEqual([{ method: "PUT", path: "/widgets/7", body: { overlay: "irl", place: { x: 10, y: 20, sw: 20 },
      expected_revision: 3, expected_record_id: "record-a" } }]);
    expect(row("widget:7")).toHaveTextContent("ausgeblendet");
    expect(target("widget:7")).toHaveClass("is-off");
    expect(away("widget:7")).toBeNull();
    // Dort ist noch nichts zu sehen, also gibt es nichts zu fragen.
    expect(confirmLive).not.toHaveBeenCalled();
    await waitFor(() => expect(row("widget:7")).toHaveFocus());
  });

  it("nimmt ohne Platz in der ersten Szene den Standardplatz", async () => {
    server.widgets = [widget([])];
    await openScene("irl");
    fireEvent.click(button("Hinzufügen: Wortliste"));
    await waitFor(() => expect(server.sent[0]?.body).toMatchObject({ overlay: "irl", place: DEFAULT_WIDGET_PLACE }));
  });

  it("nimmt ein Widget nur aus dieser Szene und wählt die nächste Zeile", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    fireEvent.click(row("widget:7")!);
    const out = button("Herausnehmen: Wortliste");
    out.focus();
    fireEvent.click(out);
    expect(await screen.findByText("Aus der Szene genommen.")).toBeInTheDocument();
    expect(server.sent).toEqual([{ method: "PUT", path: "/widgets/7", body: { overlay: "irl", place: null,
      expected_revision: 3, expected_record_id: "record-a" } }]);
    expect(server.widgets[0]!.places).toEqual([inBoth[0]]);
    expect(away("widget:7")).not.toBeNull();
    expect(row("widget:8")).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(row("widget:8")).toHaveFocus());
  });

  it("fragt nur, wenn das Widget hier gerade eingeblendet ist", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("main");
    fireEvent.click(row("widget:7")!);
    vi.mocked(confirmLive).mockReturnValueOnce(false);
    fireEvent.click(button("Herausnehmen: Wortliste"));
    await settle();
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"]]);
    expect(server.sent).toEqual([]);
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
  });

  it("legt schnell nacheinander Hinzugefügtes alles in die Szene", async () => {
    server.widgets = [widget([]), quote([]), widget([], { id: 9, record_id: "record-c", name: "Uhr" })];
    await openScene("irl");
    const release = holdWrites();
    fireEvent.click(button("Hinzufügen: Wortliste"));
    // Die nächsten beiden Klicks fallen in ein Bild, in dem schon geschrieben wird.
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await settle();
    fireEvent.click(button("Hinzufügen: Zitat"));
    fireEvent.click(button("Hinzufügen: Uhr"));
    await settle();
    expect(server.sent.map(({ path }) => path)).toEqual(["/widgets/7"]);
    await release();
    await waitFor(() => expect(server.widgets.map(({ places }) => places.map(({ overlay }) => overlay))).toEqual([["irl"], ["irl"], ["irl"]]));
    expect(server.sent.map(({ path }) => path)).toEqual(["/widgets/7", "/widgets/8", "/widgets/9"]);
    await waitFor(() => expect(row("widget:9")).not.toBeNull());
  });

  it("nimmt schnell nacheinander alles Verlangte heraus, einen Doppelklick zählt es einmal", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    const release = holdWrites();
    fireEvent.click(row("widget:7")!);
    fireEvent.click(button("Herausnehmen: Wortliste"));
    await settle();
    fireEvent.click(button("Herausnehmen: Wortliste"));
    fireEvent.click(row("widget:8")!);
    fireEvent.click(button("Herausnehmen: Zitat"));
    await release();
    await waitFor(() => expect(server.widgets.map(({ places }) => places)).toEqual([[inBoth[0]], [inBoth[0]]]));
    await settle();
    expect(server.sent.map(({ path }) => path)).toEqual(["/widgets/7", "/widgets/8"]);
  });

  it("nimmt ein Widget auch heraus, während sein getippter Platz noch geschrieben wird", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    const release = holdWrites();
    await type("widget:7", "Wortliste X %", "12");
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await settle();
    fireEvent.click(button("Herausnehmen: Wortliste"));
    await release();
    expect(await screen.findByText("Aus der Szene genommen.")).toBeInTheDocument();
    expect(server.sent.map(({ body }) => body)).toMatchObject([{ place: { x: 12 }, expected_revision: 3 }, { place: null, expected_revision: 4 }]);
  });

  it("meldet, was beim schnellen Hinzufügen scheitert, und legt das nächste trotzdem hinein", async () => {
    server.widgets = [widget([]), quote([])];
    await openScene("irl");
    server.refuse = ({ path }) => path === "/widgets/7" ? Response.json({ error: "internal" }, { status: 500 }) : null;
    const release = holdWrites();
    fireEvent.click(button("Hinzufügen: Wortliste"));
    await settle();
    fireEvent.click(button("Hinzufügen: Zitat"));
    await release();
    await waitFor(() => expect(server.widgets[1]!.places).toHaveLength(1));
    expect(server.widgets[0]!.places).toEqual([]);
    expect(document.querySelector("[data-toast]")).not.toBeEmptyDOMElement();
  });

  it("fragt auch, wenn das Einblenden hier noch läuft", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    const release = holdWrites();
    fireEvent.click(eye("widget:7"));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.click(row("widget:7")!);
    vi.mocked(confirmLive).mockImplementation((kind) => kind !== "save");
    fireEvent.click(button("Herausnehmen: Wortliste"));
    await settle();
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["show"]]);
    await release();
    await settle();
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["show"], ["save"]]);
    expect(server.sent.map(({ path }) => path)).toEqual(["/widgets/7/show"]);
  });

  it("wartet auch auf ein Einblenden, das im Pult begann", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    const { client } = await openScene("irl");
    const desk = renderHook(() => useWidgetWrites("1234"),
      { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    const release = holdWrites();
    act(() => { void desk.result.current.showWidget.run({ widget: server.widgets[0]! }, true); });
    server.refuse = ({ path }) => {
      if (path !== "/widgets/7/show") return null;
      server.widgets = server.widgets.map((item) => item.id === 7 ? { ...item, shown_in: ["main", "irl"] } : item);
      return new Response(null, { status: 204 });
    };
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.click(row("widget:7")!);
    fireEvent.click(button("Herausnehmen: Wortliste"));
    await settle();
    await release();
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"]]);
  });

  it("nimmt es auch heraus, wenn das Einblenden davor scheitert", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    server.refuse = ({ path }) => path.endsWith("/show") ? Response.json({ error: "widget_empty" }, { status: 409 }) : null;
    const release = holdWrites();
    fireEvent.click(eye("widget:7"));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    fireEvent.click(row("widget:7")!);
    fireEvent.click(button("Herausnehmen: Wortliste"));
    await release();
    expect(await screen.findByText("Aus der Szene genommen.")).toBeInTheDocument();
    expect(server.widgets[0]!.places).toEqual([inBoth[0]]);
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["show"]]);
  });

  it("nimmt mit einem Doppelklick nicht auch das nächste heraus", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    fireEvent.click(row("widget:7")!);
    fireEvent.click(button("Herausnehmen: Wortliste"), { detail: 1 });
    await waitFor(() => expect(row("widget:8")).toHaveAttribute("aria-current", "true"));
    fireEvent.click(button("Herausnehmen: Zitat"), { detail: 2 });
    await settle();
    expect(server.sent).toHaveLength(1);
  });

  it("gibt es für Alerts und Topfi nicht", async () => {
    await openScene("main");
    for (const id of ["41", "topfi"]) {
      fireEvent.click(row(id)!);
      expect(screen.queryByRole("button", { name: /^Herausnehmen/u })).toBeNull();
    }
  });
});

describe("Topfi", () => {
  it("hat kein Auge, sondern einen Satz und den Weg zur Einstellung", async () => {
    await openScene("main");
    expect(row("topfi")!.querySelector("[aria-pressed]")).toBeNull();
    expect(row("topfi")).toHaveTextContent("erscheint, wenn Topfi spricht");
    const link = screen.getByRole("link", { name: "Einstellung von Topfi" });
    expect(link).toHaveAttribute("href", expect.stringContaining("topfi"));
    fireEvent.click(link);
    expect(server.topfiSettingsOpened).toBe(1);
    expect(row("topfi")).not.toHaveAttribute("aria-current");
  });

  it("kommt mit „Hierher legen“ und lädt Szenen und Topfi neu", async () => {
    await openScene("irl");
    expect(away("topfi")).toHaveTextContent("liegt in „Gaming“");
    const count = (path: string) => server.reads.filter((item) => item === path).length;
    const before = [count("/overlays"), count("/topfi")];
    fireEvent.click(button("Hierher legen: Topfi"));
    await waitFor(() => expect(row("topfi")).toHaveAttribute("aria-current", "true"));
    expect(server.sent).toEqual([{ method: "PUT", path: "/topfi/overlay", body: { overlay: "irl" } }]);
    await waitFor(() => expect([count("/overlays") > before[0]!, count("/topfi") > before[1]!]).toEqual([true, true]));
    // Die Prozentwerte bleiben.
    expect(target("topfi")).toHaveStyle({ left: "60%", top: "30%", width: "20%" });
    expect(away("topfi")).toBeNull();
  });

  it("bleibt, wo er ist, solange er spricht", async () => {
    await openScene("irl");
    server.refuse = () => Response.json({ error: "topfi_busy" }, { status: 409 });
    fireEvent.click(button("Hierher legen: Topfi"));
    expect(await screen.findByText(/Topfi (spricht|spielt)/u)).toBeInTheDocument();
    expect(away("topfi")).not.toBeNull();
    expect(row("topfi")).toBeNull();
  });
});

describe("Liste", () => {
  it("ordnet Widgets, Topfi und Alerts und sucht in allen Gruppen", async () => {
    server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
    server.widgets = [widget([inBoth[1]!]), widget([], { id: 8, record_id: "record-b", name: "Wortwolke" })];
    await openScene("irl");
    await waitFor(() => expect(rowNames()).toEqual(["Wortliste", "Topfi", "Raid"]));
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "wort" } });
    expect(rowNames()).toEqual(["Wortliste"]);
    expect(away("widget:8")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "xyz" } });
    expect(screen.getByText("Nichts gefunden.")).toBeInTheDocument();
    expect(screen.queryByText("Nicht in dieser Szene")).toBeNull();
  });

  it("zeigt „Nicht in dieser Szene“ mit nur einer Szene erst, wenn etwas darin liegt", async () => {
    server.scenes = [scene()];
    const { unmount } = await openScene("main");
    expect(screen.queryByText("Nicht in dieser Szene")).toBeNull();
    unmount();
    server.widgets = [widget([])];
    await openScene("main");
    expect(screen.getByText("Nicht in dieser Szene")).toBeInTheDocument();
    expect(away("widget:7")).not.toBeNull();
  });

  it("ist ohne Maus bedienbar", async () => {
    await openScene("irl");
    const chosen = row("widget:7")!;
    expect(chosen).toHaveAttribute("tabindex", "0");
    chosen.focus();
    fireEvent.keyDown(chosen, { key: "Enter" });
    expect(chosen).toHaveAttribute("aria-current", "true");
    // Eine Taste auf dem Auge gehört dem Auge, nicht der Zeile.
    fireEvent.click(row("41")!);
    eye("widget:7").focus();
    fireEvent.keyDown(eye("widget:7"), { key: "Enter" });
    expect(chosen).not.toHaveAttribute("aria-current");
    // Gehalten schaltet die Eingabetaste nicht hin und her.
    expect(fireEvent.keyDown(eye("widget:7"), { key: "Enter", repeat: true })).toBe(false);
    expect(eye("widget:7").tabIndex).toBe(0);
    expect(button("Hierher legen: Topfi").tabIndex).toBe(0);
  });

  it("springt zu einem Widget ohne Platz hier auf seine Zeile und schaltet nichts", async () => {
    server.widgets = [widget([inBoth[0]!])];
    const { show } = await openScene("irl");
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "raid" } });
    show("irl", { id: 1, target: "widget:7" });
    await waitFor(() => expect(away("widget:7")).toHaveFocus());
    // Eine Taste darauf fügt nichts hinzu.
    fireEvent.keyDown(away("widget:7")!, { key: "Enter" });
    await settle();
    expect(server.sent).toEqual([]);
  });
});
