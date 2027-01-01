import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { keys } from "../../src/dashboard/data/keys";
import type { AlertPlaceInfo } from "../../src/shared/overlays";
import { chatStateText } from "../../src/dashboard/widgets/widget-texts";
import { DEFAULT_WIDGET_PLACE } from "../../src/shared/widgets";
import { alertWith, contents, drag, irl, openScene, row, rowNames, save, scene, server, startServer, target, type, widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const frame = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const inBoth = [{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }];

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const eye = (id: string) => row(id)!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
const away = (id: string) => document.querySelector<HTMLElement>(`[data-away-id="${id}"]`);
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
    expect(row("41")).toHaveTextContent("läuft hier");
    fireEvent.click(eye("41"));
    await save();
    expect(contents()).toEqual([{ alerts: [{ ...raid, on: true }] }, { alerts: [{ ...raid, on: false }] }]);
    expect(server.alerts[0]!.places![0]).toEqual({ overlay: "main", on: true, place: { x: 10, y: 20, sw: 40 } });
  });

  it("lässt auch den letzten ausschalten; er bleibt gewählt und blass auf der Bühne", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(eye("41"));
    await save();
    expect(server.alerts[0]!.places![0]!.on).toBe(false);
    expect(row("41")).toHaveAttribute("aria-current", "true");
    expect(row("41")).toHaveTextContent("aus");
    expect(target("41")).toHaveClass("is-off");
    expect(document.querySelector('[data-scene-label="41"]')).toHaveTextContent("Raid · aus");
  });
});

describe("Auge eines Widgets", () => {
  it("blendet es in dieser Szene ein und wieder aus", async () => {
    await openScene("irl");
    expect(eye("widget:7")).toHaveAccessibleName("Wortliste in IRL einblenden");
    expect(row("widget:7")).toHaveTextContent("ausgeblendet");
    fireEvent.click(eye("widget:7"));
    expect(eye("widget:7")).toHaveAccessibleName("Wortliste in IRL ausblenden");
    expect(target("widget:7")).not.toHaveClass("is-off");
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

  it("nennt ein Problem mit dem Chat und lässt trotzdem ausblenden", async () => {
    server.widgets = [widget(inBoth, { chat: "no_slot" })];
    await openScene("main");
    expect(eye("widget:7")).not.toHaveAttribute("aria-disabled");
    expect(row("widget:7")).toHaveTextContent("eingeblendet");
    fireEvent.click(eye("widget:7"));
    expect(row("widget:7")).toHaveTextContent(chatStateText("no_slot").text);
    await save();
    expect(server.widgets[0]!.shown_in).toEqual([]);
    // Gespeichert ausgeblendet lässt es sich nicht mehr einblenden.
    expect(eye("widget:7")).toHaveAttribute("aria-disabled", "true");
    expect(eye("widget:7")).toHaveAccessibleDescription(chatStateText("no_slot").text);
  });

  it("nimmt ein nur im Entwurf ausgeblendetes Widget mit dem zweiten Klick zurück, auch ohne Chat", async () => {
    server.widgets = [widget(inBoth, { chat: "no_slot" })];
    await openScene("main");
    fireEvent.click(eye("widget:7"));
    expect(eye("widget:7")).not.toHaveAttribute("aria-disabled");
    fireEvent.click(eye("widget:7"));
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
    expect(row("widget:7")).toHaveTextContent("eingeblendet");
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

  it("Ausgeschaltetes steht nur auf der Bühne, solange es gewählt ist, und lässt sich dort platzieren", async () => {
    server.alerts = [alertWith(frame), { ...alertWith(undefined, [], { id: 42, record_id: "other", name: "Sub" }),
      places: [{ overlay: "main", on: false, place: null }] }];
    await openScene("main");
    expect(target("42")).toBeNull();
    fireEvent.click(row("42")!);
    expect(target("42")).toHaveClass("is-off");
    drag("42", [50, 0]);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 42, record_id: "other", x: { from: 0, to: 5 } }] }]);
    expect(server.alerts[1]!.places![0]!.on).toBe(false);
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

  it("legt ein Widget auf den Startplatz hierher, eingeblendet, soweit es geht, und wählt es", async () => {
    server.widgets = [widget([inBoth[0]!])];
    await openScene("irl");
    expect(row("widget:7")).toBeNull();
    fireEvent.click(button("Hinzufügen: Wortliste"));
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
    expect(row("widget:7")).toHaveTextContent("kommt dazu");
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
    expect(target("widget:7")).not.toHaveClass("is-off");
    expect(away("widget:7")).toBeNull();
    await waitFor(() => expect(row("widget:7")).toHaveFocus());
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", placed: true, shown: "auto" }] }]);
    expect(server.widgets[0]!.places).toEqual([inBoth[0], { overlay: "irl", place: DEFAULT_WIDGET_PLACE }]);
    expect(server.widgets[0]!.shown_in).toEqual(["main", "irl"]);
  });

  it("lässt es vor dem Speichern gleich platzieren und ausblenden", async () => {
    server.widgets = [widget([])];
    await openScene("irl");
    fireEvent.click(button("Hinzufügen: Wortliste"));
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
    fireEvent.click(button("Hinzufügen: Wortliste"));
    fireEvent.click(button("Herausnehmen: Wortliste"));
    expect(away("widget:7")).not.toBeNull();
    expect(document.querySelector("[data-page-save-state]")).toHaveTextContent("Alle Änderungen gespeichert");
  });

  it("nimmt ein Widget nur aus dieser Szene und wählt die nächste Zeile", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    fireEvent.click(row("widget:7")!);
    const out = button("Herausnehmen: Wortliste");
    out.focus();
    fireEvent.click(out);
    expect(away("widget:7")).not.toBeNull();
    expect(row("widget:8")).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(row("widget:8")).toHaveFocus());
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ widgets: [{ id: 7, record_id: "record-a", placed: false }] }]);
    expect(server.widgets[0]!.places).toEqual([inBoth[0]]);
  });

  it("legt schnell nacheinander Hinzugefügtes alles in die Szene", async () => {
    server.widgets = [widget([]), quote([]), widget([], { id: 9, record_id: "record-c", name: "Uhr" })];
    await openScene("irl");
    act(() => { for (const name of ["Wortliste", "Zitat", "Uhr"]) button(`Hinzufügen: ${name}`).click(); });
    expect(rowNames()).toEqual(["Wortliste", "Zitat", "Uhr", "Raid"]);
    await save();
    expect(server.widgets.map(({ places }) => places.map(({ overlay }) => overlay))).toEqual([["irl"], ["irl"], ["irl"]]);
    expect(contents()).toHaveLength(1);
  });

  it("nimmt nacheinander alles Verlangte heraus", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    for (const [id, name] of [["widget:7", "Wortliste"], ["widget:8", "Zitat"]] as const) {
      fireEvent.click(row(id)!);
      fireEvent.click(button(`Herausnehmen: ${name}`));
    }
    await save();
    expect(server.widgets.map(({ places }) => places)).toEqual([[inBoth[0]], [inBoth[0]]]);
  });

  it("nimmt mit einem Doppelklick nicht auch das nächste heraus", async () => {
    server.widgets = [widget(inBoth), quote(inBoth)];
    await openScene("irl");
    fireEvent.click(row("widget:7")!);
    fireEvent.click(button("Herausnehmen: Wortliste"), { detail: 1 });
    await waitFor(() => expect(row("widget:8")).toHaveAttribute("aria-current", "true"));
    fireEvent.click(button("Herausnehmen: Zitat"), { detail: 2 });
    expect(rowNames()).toEqual(["Zitat", "Raid"]);
  });

  it("gibt es für Topfi nicht", async () => {
    await openScene("main");
    fireEvent.click(row("topfi")!);
    expect(screen.queryByRole("button", { name: /^Herausnehmen/u })).toBeNull();
  });
});

describe("Hinzufügen und Herausnehmen eines Alerts", () => {
  const inMain = { overlay: "main", on: true, place: null };
  const sub = (places: AlertPlaceInfo[]) => ({ ...alertWith(frame), id: 42, record_id: "rec-sub", name: "Sub", places });

  it("trennt, was hier liegt, von dem, was nicht; ausgeschaltet liegt er trotzdem hier", async () => {
    server.alerts = [alertWith(frame, [{ overlay: "irl", on: false, place: null }]), sub([inMain])];
    await openScene("irl");
    expect(rowNames()).toEqual(["Wortliste", "Raid"]);
    expect(row("41")).toHaveAccessibleName("Raid, aus");
    expect(away("42")).toHaveTextContent("Alert");
    expect(away("42")!.querySelector("[aria-pressed]")).toBeNull();
    expect(target("42")).toBeNull();
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "sub" } });
    expect(rowNames()).toEqual([]);
    expect(away("42")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "raid" } });
    expect(rowNames()).toEqual(["Raid"]);
    expect(away("42")).toBeNull();
  });

  it("legt ihn eingeschaltet an seinen Platz, wählt ihn und gibt der Zeile den Fokus", async () => {
    server.alerts = [alertWith(frame), sub([])];
    await openScene("main");
    const add = button("Hinzufügen: Sub");
    add.focus();
    fireEvent.click(add);
    expect(row("42")).toHaveAttribute("aria-current", "true");
    expect(row("42")).toHaveAccessibleName("Sub, kommt dazu");
    expect(eye("42")).toHaveAttribute("aria-pressed", "true");
    expect(target("42")).toHaveStyle({ left: "10%", width: "40%" });
    expect(away("42")).toBeNull();
    await waitFor(() => expect(row("42")).toHaveFocus());
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 42, record_id: "rec-sub", placed: true, on: true }] }]);
    expect(server.alerts[1]!.places).toMatchObject([{ overlay: "main", on: true }]);
    expect(row("42")).toHaveAccessibleName("Sub, läuft hier");
  });

  it("nimmt ihn nur aus dieser Szene, wählt die nächste Zeile und lässt sich vor dem Speichern zurücknehmen", async () => {
    server.alerts = [alertWith(frame), sub([inMain, { overlay: "irl", on: true, place: null }])];
    await openScene("main");
    fireEvent.click(row("42")!);
    const out = button("Herausnehmen: Sub");
    out.focus();
    fireEvent.click(out);
    expect(away("42")).toHaveAccessibleName("Sub, nicht in dieser Szene, wird entfernt");
    expect(row("41")).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(row("41")).toHaveFocus());
    fireEvent.click(button("Hinzufügen: Sub"));
    expect(document.querySelector("[data-page-save-state]")).toHaveTextContent("Alle Änderungen gespeichert");
    fireEvent.click(button("Herausnehmen: Sub"));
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

  it("sagt an der Zeile, wenn er danach nirgends mehr zu sehen ist", async () => {
    server.alerts = [alertWith(frame), sub([inMain, { overlay: "irl", on: true, place: null }]), { ...sub([]), id: 43, record_id: "rec-bits", name: "Bits" }];
    await openScene("main");
    expect(away("43")).toHaveTextContent("Alert · nirgends zu sehen");
    fireEvent.click(eye("42"));
    expect(row("42")).not.toHaveTextContent("nirgends");
    fireEvent.click(eye("41"));
    expect(row("41")).toHaveTextContent("wird ausgeschaltet · dann nirgends zu sehen");
    expect(row("41")).toHaveAccessibleName("Raid, wird ausgeschaltet, dann nirgends zu sehen");
    fireEvent.click(row("41")!);
    fireEvent.click(button("Herausnehmen: Raid"));
    expect(away("41")).toHaveTextContent("wird entfernt · dann nirgends zu sehen");
    await save();
    expect(away("41")).toHaveTextContent("Alert · nirgends zu sehen");
  });
});

describe("Topfi", () => {
  it("hat kein Auge, sondern einen Satz und den Weg zur Einstellung", async () => {
    await openScene("main");
    expect(row("topfi")!.querySelector("[aria-pressed]")).toBeNull();
    expect(row("topfi")).toHaveTextContent("erscheint, wenn Topfi spricht");
    const link = screen.getByRole("link", { name: "Einstellung von Topfi" });
    expect(link).toHaveAttribute("href", expect.stringContaining("topfi"));
    expect(link).toHaveAttribute("title", "Einstellung von Topfi");
    fireEvent.click(link);
    expect(server.topfiSettingsOpened).toBe(1);
    expect(row("topfi")).not.toHaveAttribute("aria-current");
  });

  it("kommt mit „Hierher legen“ in den Entwurf, gleich verschiebbar, und zieht erst mit „Speichern“ um", async () => {
    await openScene("irl");
    expect(away("topfi")).toHaveTextContent("liegt in „Gaming“");
    fireEvent.click(button("Hierher legen: Topfi"));
    await waitFor(() => expect(row("topfi")).toHaveAttribute("aria-current", "true"));
    await waitFor(() => expect(row("topfi")).toHaveFocus());
    expect(row("topfi")).toHaveAccessibleName("Topfi, zieht hierher");
    // Die Prozentwerte bleiben.
    expect(target("topfi")).toHaveStyle({ left: "60%", top: "30%", width: "20%" });
    expect(away("topfi")).toBeNull();
    drag("topfi", [50, 0]);
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ topfi: { placed: true, from: "main", x: { from: 60, to: 65 } } }]);
    expect(server.scenes.map(({ topfi }) => topfi)).toEqual([false, true]);
    expect(row("topfi")).toHaveAccessibleName("Topfi, erscheint, wenn Topfi spricht");
    expect(confirmLive).toHaveBeenCalledTimes(1);
  });

  it("bleibt im Entwurf, solange er spricht, und der Grund steht da", async () => {
    await openScene("irl");
    server.refuse = () => Response.json({ error: "topfi_busy" }, { status: 409 });
    fireEvent.click(button("Hierher legen: Topfi"));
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
