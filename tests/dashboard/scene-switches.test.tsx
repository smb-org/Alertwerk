import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { keys } from "../../src/dashboard/data/keys";
import type { AlertPlaceInfo } from "../../src/shared/overlays";
import { chatStateText } from "../../src/dashboard/widgets/widget-texts";
import { DEFAULT_WIDGET_PLACE } from "../../src/shared/widgets";
import { addHere, alertWith, contents, drag, eye, inValues, irl, openScene, removeAt, restoreAt, row, rowNames, save, scene, server, startServer, target, type, widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const frame = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const inBoth = [{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }];

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const button = (name: string) => screen.getByRole("button", { name });
/** So steht der Alert im Körper von „Speichern“. */
const raid = { id: 41, record_id: "scene-alert-record" };
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));

describe("Auge eines Alerts", () => {
  it("schaltet ihn nur in dieser Szene ein und wieder aus, ohne seinen Platz mitzuschicken", async () => {
    await openScene("irl");
    expect(eye("41")).toHaveAccessibleName("Raid in IRL einschalten");
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(eye("41"));
    expect(eye("41")).toHaveAccessibleName("Raid in IRL ausschalten");
    expect(eye("41")).toHaveAttribute("aria-pressed", "true");
    expect(row("41")).toHaveTextContent("wird eingeschaltet");
    await save();
    expect(row("41")).toHaveTextContent("spielt hier");
    fireEvent.click(eye("41"));
    await save();
    expect(contents()).toEqual([{ alerts: [{ ...raid, on: true }] }, { alerts: [{ ...raid, on: false }] }]);
    expect(server.alerts[0]!.places![0]).toEqual({ overlay: "main", on: true, place: { x: 10, y: 20, sw: 40 } });
  });

  it("lässt auch den letzten ausschalten; er bleibt gewählt und fehlt auf der Bühne", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(eye("41"));
    await save();
    expect(server.alerts[0]!.places![0]!.on).toBe(false);
    expect(row("41")).toHaveAttribute("aria-current", "true");
    expect(row("41")).toHaveTextContent("aus");
    expect(target("41")).toBeNull();
  });
});

describe("Auge eines Widgets", () => {
  it("schaltet es in dieser Szene ein und wieder aus", async () => {
    await openScene("irl");
    expect(eye("widget:7")).toHaveAccessibleName("Wortliste in IRL einschalten");
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, aus");
    expect(target("widget:7")).toBeNull();
    fireEvent.click(eye("widget:7"));
    expect(eye("widget:7")).toHaveAccessibleName("Wortliste in IRL ausschalten");
    expect(target("widget:7")).not.toBeNull();
    await save();
    expect(server.widgets[0]!.shown_in).toEqual(["main", "irl"]);
    fireEvent.click(eye("widget:7"));
    await save();
    expect(server.widgets[0]!.shown_in).toEqual(["main"]);
    expect(contents()).toEqual([true, false].map((shown) => ({ widgets: [{ id: 7, record_id: "record-a", shown }] })));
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

  it("nennt ein Problem mit dem Chat und lässt trotzdem ausschalten", async () => {
    server.widgets = [widget(inBoth, { chat: "no_slot" })];
    await openScene("main");
    expect(eye("widget:7")).not.toHaveAttribute("aria-disabled");
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, an");
    fireEvent.click(eye("widget:7"));
    expect(row("widget:7")).toHaveTextContent(chatStateText("no_slot").text);
    await save();
    expect(server.widgets[0]!.shown_in).toEqual([]);
    // Gespeichert ausgeblendet lässt es sich nicht mehr einschalten.
    expect(eye("widget:7")).toHaveAttribute("aria-disabled", "true");
    expect(eye("widget:7")).toHaveAccessibleDescription(chatStateText("no_slot").text);
  });

  it("nimmt ein nur im Entwurf ausgeschaltetes Widget mit dem zweiten Klick zurück, auch ohne Chat", async () => {
    server.widgets = [widget(inBoth, { chat: "no_slot" })];
    await openScene("main");
    fireEvent.click(eye("widget:7"));
    expect(eye("widget:7")).not.toHaveAttribute("aria-disabled");
    fireEvent.click(eye("widget:7"));
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, an");
    expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull();
    expect(server.sent).toEqual([]);
  });
});

describe("Mehrere Augen", () => {
  it("wirken alle, wenn sie im selben Bild geklickt werden: zwei Widgets und ein Alert", async () => {
    server.widgets = [widget(inBoth), widget(inBoth, { id: 8, record_id: "record-b", name: "Zitat" })];
    await openScene("main");
    act(() => { for (const id of ["widget:7", "widget:8", "41"]) eye(id).click(); });
    for (const id of ["widget:7", "widget:8", "41"]) expect(eye(id)).toHaveAttribute("aria-pressed", "false");
    await save();
    expect(contents()).toHaveLength(1);
    expect(server.widgets.map(({ shown_in }) => shown_in)).toEqual([[], []]);
    expect(server.alerts[0]!.places![0]!.on).toBe(false);
  });
});

describe("Was den Stream nicht berührt", () => {
  it("die Zeile wählt nur aus, „Nur Gewähltes“ ändert nur die Bühne", async () => {
    server.alerts = [alertWith(frame), alertWith(undefined, [], { id: 42, record_id: "other", name: "Sub" })];
    await openScene("main");
    fireEvent.click(row("42")!);
    expect(row("42")).toHaveAttribute("aria-current", "true");
    fireEvent.click(button("Nur Gewähltes"));
    expect(target("42")).not.toBeNull();
    for (const id of ["41", "topfi", "widget:7"]) expect(target(id)).toBeNull();
    // Die Auswahl nimmt den Blick mit; die Augen stehen, wie sie standen.
    fireEvent.click(row("41")!);
    expect(target("41")).not.toBeNull();
    expect(target("42")).toBeNull();
    expect(eye("42")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("Nur Gewähltes"));
    for (const id of ["41", "42", "topfi", "widget:7"]) expect(target(id)).not.toBeNull();
    await settle();
    expect(server.sent).toEqual([]);
    expect(confirmLive).not.toHaveBeenCalled();
  });

  it("Ausgeschaltetes fehlt auf der Bühne, auch gewählt, und lässt sich an seinem Umriss platzieren", async () => {
    server.alerts = [alertWith(frame), { ...alertWith(undefined, [], { id: 42, record_id: "other", name: "Sub" }),
      places: [{ overlay: "main", on: false, place: null }] }];
    await openScene("main");
    expect(target("42")).toBeNull();
    fireEvent.click(row("42")!);
    expect(target("42")).toBeNull();
    drag("42", [50, 0]);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 42, record_id: "other", x: { from: 0, to: 5 } }] }]);
    expect(server.alerts[1]!.places![0]!.on).toBe(false);
    act(() => row("41")!.focus());
    await waitFor(() => expect(target("42")).toBeNull());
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

describe("Hinzufügen und Entfernen", () => {
  const quote = (places: Parameters<typeof widget>[0]) => widget(places, { id: 8, record_id: "record-b", name: "Zitat" });

  it("legt ein Widget auf den Startplatz hierher, eingeschaltet, soweit es geht, und wählt es", async () => {
    server.widgets = [widget([inBoth[0]!])];
    await openScene("irl");
    expect(row("widget:7")).toBeNull();
    addHere("widget:7");
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
    expect(row("widget:7")).toHaveTextContent("kommt dazu");
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
    expect(target("widget:7")).not.toBeNull();
    await waitFor(() => expect(row("widget:7")).toHaveFocus());
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", placed: true, shown: "auto" }] }]);
    expect(server.widgets[0]!.places).toEqual([inBoth[0], { overlay: "irl", place: DEFAULT_WIDGET_PLACE }]);
    expect(server.widgets[0]!.shown_in).toEqual(["main", "irl"]);
  });

  it("lässt es vor dem Speichern gleich platzieren und ausschalten", async () => {
    server.widgets = [widget([])];
    await openScene("irl");
    addHere("widget:7");
    fireEvent.click(eye("widget:7"));
    drag("widget:7", [50, 0]);
    await save();
    const { x, y, sw } = DEFAULT_WIDGET_PLACE;
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", placed: true, shown: false, x: { from: x, to: x + 5 } }] }]);
    expect(server.widgets[0]!).toMatchObject({ places: [{ overlay: "irl", place: { x: x + 5, y, sw } }], shown_in: [] });
  });

  it("lässt ein Hinzugefügtes, das wieder herausgenommen wird, spurlos", async () => {
    server.widgets = [widget([inBoth[0]!])];
    await openScene("irl");
    addHere("widget:7");
    fireEvent.click(removeAt("widget:7"));
    expect(row("widget:7")).toBeNull();
    expect(document.querySelector("[data-page-save-state]")).toHaveTextContent("Alle Änderungen gespeichert");
  });

  it("nimmt ein Widget nur aus dieser Szene; gewählt bleibt es, bis gespeichert ist", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    fireEvent.click(row("widget:7")!);
    const out = removeAt("widget:7");
    out.focus();
    fireEvent.click(out);
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, wird entfernt");
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(restoreAt("widget:7")).toHaveFocus());
    expect(server.sent).toEqual([]);
    await save();
    await waitFor(() => expect(row("widget:7")).toBeNull());
    expect(row("widget:8")).toHaveAttribute("aria-current", "true");
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", placed: false }] }]);
    expect(server.widgets[0]!.places).toEqual([inBoth[0]]);
  });

  it("legt schnell nacheinander Hinzugefügtes alles in die Szene", async () => {
    server.widgets = [widget([]), quote([]), widget([], { id: 9, record_id: "record-c", name: "Uhr" })];
    await openScene("irl");
    for (const id of ["widget:7", "widget:8", "widget:9"]) addHere(id);
    expect(rowNames()).toEqual(["Wortliste", "Zitat", "Uhr", "Raid"]);
    await save();
    expect(server.widgets.map(({ places }) => places.map(({ overlay }) => overlay))).toEqual([["irl"], ["irl"], ["irl"]]);
    expect(contents()).toHaveLength(1);
  });

  it("nimmt nacheinander alles Verlangte heraus", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    act(() => { for (const id of ["widget:7", "widget:8"]) removeAt(id).click(); });
    await save();
    expect(server.widgets.map(({ places }) => places)).toEqual([[inBoth[0]], [inBoth[0]]]);
  });

  it("holt mit einem Doppelklick auf „Entfernen“ nicht gleich wieder zurück", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    fireEvent.click(removeAt("widget:7"), { detail: 1 });
    fireEvent.click(restoreAt("widget:7"), { detail: 2 });
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, wird entfernt");
    expect(row("widget:8")).toHaveAccessibleName("Zitat, aus");
  });

  it("gibt es für Topfi nicht", async () => {
    await openScene("main");
    fireEvent.click(row("topfi")!);
    expect(within(row("topfi")!).queryByRole("button")).toBeNull();
    expect(inValues().queryByRole("button", { name: /^Entfernen/u })).toBeNull();
  });
});

describe("Hinzufügen und Entfernen eines Alerts", () => {
  const inMain = { overlay: "main", on: true, place: null };
  const sub = (places: AlertPlaceInfo[]) => ({ ...alertWith(frame), id: 42, record_id: "rec-sub", name: "Sub", places });

  it("zeigt nur, was hier liegt; ausgeschaltet liegt er trotzdem hier", async () => {
    server.alerts = [alertWith(frame, [{ overlay: "irl", on: false, place: null }]), sub([inMain])];
    await openScene("irl");
    expect(rowNames()).toEqual(["Wortliste", "Raid"]);
    expect(row("41")).toHaveAccessibleName("Raid, aus");
    expect(target("42")).toBeNull();
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "sub" } });
    expect(rowNames()).toEqual([]);
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "raid" } });
    expect(rowNames()).toEqual(["Raid"]);
  });

  it("legt ihn eingeschaltet an seinen Platz, wählt ihn und gibt der Zeile den Fokus", async () => {
    server.alerts = [alertWith(frame), sub([])];
    await openScene("main");
    addHere("42");
    expect(row("42")).toHaveAttribute("aria-current", "true");
    expect(row("42")).toHaveAccessibleName("Sub, kommt dazu");
    expect(eye("42")).toHaveAttribute("aria-pressed", "true");
    expect(target("42")).toHaveStyle({ left: "10%", width: "40%" });
    await waitFor(() => expect(row("42")).toHaveFocus());
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 42, record_id: "rec-sub", placed: true, on: true }] }]);
    expect(server.alerts[1]!.places).toMatchObject([{ overlay: "main", on: true }]);
    expect(row("42")).toHaveAccessibleName("Sub, spielt hier");
  });

  it("nimmt ihn nur aus dieser Szene und lässt sich vor dem Speichern zurücknehmen", async () => {
    server.alerts = [alertWith(frame), sub([inMain, { overlay: "irl", on: true, place: null }])];
    await openScene("main");
    fireEvent.click(row("42")!);
    fireEvent.click(inValues().getByRole("button", { name: "Entfernen: Sub" }));
    expect(row("42")).toHaveAccessibleName("Sub, wird entfernt");
    fireEvent.click(inValues().getByRole("button", { name: "Zurückholen: Sub" }));
    expect(document.querySelector("[data-page-save-state]")).toHaveTextContent("Alle Änderungen gespeichert");
    fireEvent.click(removeAt("42"));
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 42, record_id: "rec-sub", placed: false }] }]);
    expect(server.alerts[1]!.places).toEqual([{ overlay: "irl", on: true, place: null }]);
  });

  it("nimmt einen Herausgenommenen aus der Mehrfachauswahl", async () => {
    server.alerts = [alertWith(frame), sub([inMain]), { ...sub([inMain]), id: 43, record_id: "rec-bits", name: "Bits" }];
    const { client } = await openScene("main");
    fireEvent.click(row("41")!);
    for (const id of ["42", "43"]) fireEvent.click(row(id)!, { shiftKey: true });
    server.alerts = server.alerts.map((alert) => alert.id === 42 ? { ...alert, places: [], revision: 9 } : alert);
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await waitFor(() => expect(row("42")).toBeNull());
    expect(screen.getByRole("heading", { name: "2 Alerts gewählt" })).toBeInTheDocument();
  });

  it("sagt an der Zeile, wenn er danach nirgends mehr spielt", async () => {
    server.alerts = [alertWith(frame), sub([inMain, { overlay: "irl", on: true, place: null }]), sub([{ ...inMain, on: false }])];
    Object.assign(server.alerts[2]!, { id: 43, record_id: "rec-bits", name: "Bits" });
    await openScene("main");
    // Das galt schon vorher.
    expect(row("43")).toHaveAccessibleName("Bits, aus, spielt nirgends");
    fireEvent.click(eye("42"));
    expect(row("42")).not.toHaveTextContent("nirgends");
    fireEvent.click(eye("41"));
    expect(row("41")).toHaveTextContent("spielt dann nirgends");
    expect(row("41")).toHaveAccessibleName("Raid, wird ausgeschaltet, spielt dann nirgends");
    fireEvent.click(removeAt("41"));
    expect(row("41")).toHaveAccessibleName("Raid, wird entfernt, spielt dann nirgends");
    await save();
    expect(row("41")).toBeNull();
  });
});

describe("Topfi", () => {
  it("hat kein Auge, sondern einen Satz, und rechts den Weg zur Einstellung", async () => {
    await openScene("main");
    expect(row("topfi")!.querySelector("[aria-pressed]")).toBeNull();
    expect(row("topfi")).toHaveAccessibleName("Topfi, wenn Topfi spricht");
    fireEvent.click(row("topfi")!);
    const link = inValues().getByRole("link", { name: /^Topfi einstellen/u });
    expect(link).toHaveAttribute("href", expect.stringContaining("topfi"));
    fireEvent.click(link);
    expect(server.topfiSettingsOpened).toBe(1);
  });

  it("kommt mit „Hinzufügen“ in den Entwurf, gleich verschiebbar, und zieht erst mit „Speichern“ um", async () => {
    await openScene("irl");
    expect(row("topfi")).toBeNull();
    addHere("topfi");
    await waitFor(() => expect(row("topfi")).toHaveAttribute("aria-current", "true"));
    await waitFor(() => expect(row("topfi")).toHaveFocus());
    expect(row("topfi")).toHaveAccessibleName("Topfi, zieht hierher");
    // Die Prozentwerte bleiben.
    expect(target("topfi")).toHaveStyle({ left: "60%", top: "30%", width: "20%" });
    drag("topfi", [50, 0]);
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ topfi: { placed: true, from: "main", x: { from: 60, to: 65 } } }]);
    expect(server.scenes.map(({ topfi }) => topfi)).toEqual([false, true]);
    expect(row("topfi")).toHaveAccessibleName("Topfi, wenn Topfi spricht");
    expect(confirmLive).toHaveBeenCalledTimes(1);
  });

  it("bleibt im Entwurf, solange er spricht, und der Grund steht da", async () => {
    await openScene("irl");
    server.refuse = () => Response.json({ error: "topfi_busy" }, { status: 409 });
    addHere("topfi");
    await save();
    expect(screen.getByText("Topfi spricht gerade. Versuch es gleich noch einmal. Nichts ist gespeichert.")).toBeInTheDocument();
    expect(row("topfi")).toHaveAccessibleName("Topfi, zieht hierher");
    server.refuse = null;
    await save();
    expect(contents()[1]).toEqual({ topfi: { placed: true, from: "main" } });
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
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "xyz" } });
    expect(screen.getByText("Nichts gefunden.")).toBeInTheDocument();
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
  });
});
