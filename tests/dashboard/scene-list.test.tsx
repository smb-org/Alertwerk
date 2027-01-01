import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { addHere, alertWith, contents, drag, eye, inValues, irl, openScene, pointer, removeAt, row, rowNames, save, scene, server, startServer, target, widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

// Die Liste „In dieser Szene“ und was die Bühne dazu zeigt: Tastatur, Entfernen und Zurückholen, Umriss, Sprünge.

const size = { w: 800, h: 400 };
const raid = () => alertWith({ ...size, x: 10, y: 20, sw: 40 });
const sub = () => alertWith({ ...size, x: 30, y: 40, sw: 20 }, [{ overlay: "irl", on: true, place: null }], { id: 42, record_id: "rec-sub", name: "Sub" });
const bits = () => ({ ...alertWith({ ...size, x: 60, y: 10, sw: 30 }, [], { id: 43, record_id: "rec-bits", name: "Bits" }),
  places: [{ overlay: "main", on: false, place: { x: 60, y: 10, sw: 30 } }] });

beforeEach(() => { startServer(); server.alerts = [raid(), sub(), bits()]; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const list = () => document.querySelector<HTMLElement>("[data-scene-list]")!;
const inList = () => within(list());
const restore = (id: string) => row(id)!.querySelector<HTMLButtonElement>("[data-scene-restore]")!;
const focus = (element: HTMLElement) => act(() => { element.focus(); });
const press = (key: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });
const chosen = () => [...document.querySelectorAll<HTMLElement>(".scene-list-row.is-selected")].map(({ dataset }) => dataset.targetId);
const status = () => document.querySelector("[data-scene-announce]")!;
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
const ALL = ["widget:7", "topfi", "41", "42", "43"];

describe("Tastatur in der Liste", () => {
  it("ist ein Ziel in der Tab-Reihenfolge: die gewählte Zeile, sonst die erste", async () => {
    await openScene("main");
    const stops = () => [...list().querySelectorAll<HTMLElement>(".scene-list-row, .scene-list-row button")].filter(({ tabIndex }) => tabIndex >= 0);
    expect(stops()).toEqual([row("widget:7")]);
    fireEvent.click(row("42")!);
    expect(stops()).toEqual([row("42")]);
    fireEvent.click(target("topfi")!);
    expect(stops()).toEqual([row("topfi")]);
  });

  it("wählt mit Pfeil auf und ab und hält an den Enden", async () => {
    await openScene("main");
    focus(row("widget:7")!);
    press("ArrowUp");
    expect(row("widget:7")).toHaveFocus();
    for (const id of ALL.slice(1)) {
      press("ArrowDown");
      expect(row(id)).toHaveFocus();
      expect(chosen()).toEqual([id]);
    }
    press("ArrowDown");
    expect(row("43")).toHaveFocus();
    press("ArrowUp");
    expect(chosen()).toEqual(["42"]);
    // Verschoben hat das nichts.
    expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull();
  });

  it("schaltet mit der Leertaste das Auge und wählt damit nichts", async () => {
    await openScene("main");
    focus(row("41")!);
    press(" ");
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    expect(chosen()).toEqual([]);
    press(" ", { repeat: true });
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    press(" ");
    expect(eye("41")).toHaveAttribute("aria-pressed", "true");
    expect(status()).toHaveTextContent("„Raid“ eingeschaltet.");
    // Topfi hat keines; die Seite rollt trotzdem nicht.
    focus(row("topfi")!);
    expect(press(" ")).toBe(false);
  });

  it("entfernt mit Entf, gibt „Zurückholen“ den Fokus und holt dort mit Eingabe zurück", async () => {
    await openScene("main");
    focus(row("widget:7")!);
    press("ArrowDown");
    press("ArrowDown");
    press("Delete");
    await waitFor(() => expect(restore("41")).toHaveFocus());
    expect(restore("41")).toHaveAccessibleName("Zurückholen: Raid");
    expect(rowNames()).toEqual(["Wortliste", "Topfi", "Raid", "Sub", "Bits"]);
    expect(row("41")).toHaveAccessibleName("Raid, wird entfernt, spielt dann nirgends");
    expect(status()).toHaveTextContent("„Raid“ entfernt.");
    // Im Browser löst die Eingabetaste auf einem Knopf den Klick aus.
    fireEvent.click(restore("41"));
    await waitFor(() => expect(row("41")).toHaveFocus());
    expect(row("41")).toHaveAccessibleName("Raid, spielt hier");
    expect(status()).toHaveTextContent("„Raid“ zurückgeholt.");
  });

  it("holt mit Eingabe auch auf der Zeile zurück und lässt die Pfeile vom Knopf weiterwählen", async () => {
    await openScene("main");
    focus(row("41")!);
    press("Delete");
    await waitFor(() => expect(restore("41")).toHaveFocus());
    press("ArrowDown");
    expect(row("42")).toHaveFocus();
    press("ArrowUp");
    expect(row("41")).toHaveFocus();
    press("Enter");
    await waitFor(() => expect(row("41")).toHaveAccessibleName("Raid, spielt hier"));
    expect(row("41")).toHaveFocus();
  });

  it("tut mit einer gehaltenen Taste alles nur einmal", async () => {
    await openScene("main");
    focus(row("41")!);
    press("Delete");
    await waitFor(() => expect(restore("41")).toHaveFocus());
    press("Delete", { repeat: true });
    expect(rowNames()).toEqual(["Wortliste", "Topfi", "Raid", "Sub", "Bits"]);
    expect(press("Enter", { repeat: true })).toBe(false);
    focus(row("41")!);
    press("Enter", { repeat: true });
    expect(row("41")).toHaveAccessibleName("Raid, wird entfernt, spielt dann nirgends");
    focus(row("42")!);
    press("Delete", { repeat: true });
    press(" ", { repeat: true });
    expect(row("42")).toHaveAccessibleName("Sub, spielt hier");
  });

  it("entfernt Topfi nicht", async () => {
    await openScene("main");
    focus(row("topfi")!);
    press("Delete");
    expect(row("topfi")).toHaveAccessibleName("Topfi, wenn Topfi spricht");
    expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull();
  });

  it("nimmt mit Umschalt und Pfeil Alerts dazu und zurück wieder heraus", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    focus(row("41")!);
    press("ArrowDown", { shiftKey: true });
    press("ArrowDown", { shiftKey: true });
    expect(chosen()).toEqual(["41", "42", "43"]);
    expect(row("43")).toHaveFocus();
    press("ArrowUp", { shiftKey: true });
    expect(chosen()).toEqual(["41", "42"]);
    expect(row("42")).toHaveFocus();
    // Topfi steht darüber und mischt sich nicht mit Alerts.
    press("ArrowUp", { shiftKey: true });
    press("ArrowUp", { shiftKey: true });
    expect(chosen()).toEqual(["41"]);
    expect(row("41")).toHaveFocus();
  });

  it("geht mit „Mehrere wählen“ weiter, ohne zu wählen; Eingabe nimmt dazu", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(inList().getByRole("button", { name: "Mehrere wählen" }));
    focus(row("41")!);
    press("ArrowDown");
    press("ArrowDown");
    expect(chosen()).toEqual(["41"]);
    press("Enter");
    expect(chosen()).toEqual(["41", "43"]);
  });

  it("entfernt mit Entf alle Gewählten und gibt den Fokus derselben Zeile", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(row("42")!, { shiftKey: true });
    focus(row("41")!);
    press("Delete");
    await waitFor(() => expect(restore("41")).toHaveFocus());
    expect(restore("42")).not.toBeNull();
    expect(chosen()).toEqual(["41"]);
    expect(status()).toHaveTextContent("2 Alerts entfernt.");
  });

  it("behält den Fokus auf dem Knopf, der ihn hatte, wenn ein Abruf die Liste umbaut", async () => {
    const { client } = await openScene("main");
    focus(eye("42"));
    server.alerts = [sub(), bits()];
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await waitFor(() => expect(row("41")).toBeNull());
    expect(eye("42")).toHaveFocus();
  });

  it("gibt ihn der gewählten oder nächsten Zeile, wenn ein Abruf seine wegnimmt", async () => {
    const { client } = await openScene("main");
    focus(row("41")!);
    server.alerts = [sub(), bits()];
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await waitFor(() => expect(row("41")).toBeNull());
    await waitFor(() => expect(row("42")).toHaveFocus());
  });
});

describe("Entfernen und Zurückholen", () => {
  it("geht an der Zeile, ohne sie zu wählen, und speichert erst mit „Speichern“", async () => {
    await openScene("main");
    for (const id of ["widget:7", "41"]) expect(removeAt(id)).toBeInTheDocument();
    expect(within(row("topfi")!).queryByRole("button")).toBeNull();
    fireEvent.click(removeAt("42"));
    await waitFor(() => expect(restore("42")).toHaveFocus());
    expect(chosen()).toEqual([]);
    expect(row("42")!.querySelector("strong")!.closest("s, del, [data-removed]")).not.toBeNull();
    expect(row("42")).toHaveTextContent("wird entfernt");
    expect(row("42")!.querySelector("[aria-pressed]")).toBeNull();
    expect(target("42")).toBeNull();
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 42, record_id: "rec-sub", placed: false }] }]);
    expect(rowNames()).toEqual(["Wortliste", "Topfi", "Raid", "Bits"]);
  });

  it("sagt rechts, was mit dem Entfernten wird, und holt es dort mit Fokus zurück", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    const button = inValues().getByRole("button", { name: "Entfernen: Raid" });
    focus(button);
    fireEvent.click(button);
    const back = await waitFor(() => inValues().getByRole("button", { name: "Zurückholen: Raid" }));
    await waitFor(() => expect(back).toHaveFocus());
    expect(chosen()).toEqual(["41"]);
    const panel = document.querySelector("[data-scene-values]")!;
    expect(panel.querySelector(".draft-mark")).toHaveTextContent("wird entfernt");
    expect(panel).toHaveTextContent("Liegt nach dem Speichern nicht mehr in Gaming. Der Alert bleibt unter „Alerts“.");
    expect(panel).toHaveTextContent("Spielt dann in keiner Szene.");
    expect(panel.querySelector("[data-scene-field]")).toBeNull();
    fireEvent.click(back);
    await waitFor(() => expect(inValues().getByRole("button", { name: "Entfernen: Raid" })).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull();
  });

  it("nennt „keine Szene“ rechts nur, wenn er sonst nirgends spielt, und beim Widget seine Bibliothek", async () => {
    await openScene("main");
    fireEvent.click(row("42")!);
    fireEvent.click(removeAt("42"));
    expect(document.querySelector("[data-scene-values]")).not.toHaveTextContent("keiner Szene");
    fireEvent.click(row("widget:7")!);
    fireEvent.click(removeAt("widget:7"));
    expect(document.querySelector("[data-scene-values]"))
      .toHaveTextContent("Liegt nach dem Speichern nicht mehr in Gaming. Das Widget bleibt unter „Widgets“.");
  });

  it("bringt Platz und Auge mit zurück", async () => {
    await openScene("main");
    drag("42", [50, 0]);
    fireEvent.click(eye("42"));
    fireEvent.click(removeAt("42"));
    fireEvent.click(restore("42"));
    expect(row("42")).toHaveAccessibleName("Sub, neuer Platz, wird ausgeschaltet");
    expect(row("42")).toHaveTextContent("neuer Platz+1");
    expect(row("42")!.querySelector(".scene-list-sub")).toHaveAttribute("title", "neuer Platz · wird ausgeschaltet");
  });

  it("nimmt ein nur im Entwurf Hinzugefügtes ganz heraus und gibt der Nachbarzeile den Fokus", async () => {
    server.alerts = [raid(), sub(), { ...bits(), places: [] }];
    await openScene("main");
    addHere("43");
    await waitFor(() => expect(row("43")).toHaveFocus());
    press("Delete");
    await waitFor(() => expect(row("43")).toBeNull());
    await waitFor(() => expect(row("42")).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull();
  });

  it("nimmt Entferntes aus der Mehrfachauswahl", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    for (const id of ["42", "43"]) fireEvent.click(row(id)!, { shiftKey: true });
    fireEvent.click(removeAt("42"));
    expect(chosen()).toEqual(["41", "43"]);
    expect(screen.getByRole("heading", { name: "2 Alerts gewählt" })).toBeInTheDocument();
    // Mit Umschalt kommt es nicht wieder dazu: Es wird für sich gewählt.
    fireEvent.click(row("42")!, { shiftKey: true });
    expect(chosen()).toEqual(["42"]);
  });

  it("zeigt beim gespeicherten Stand weder Marken noch Entferntes", async () => {
    await openScene("main");
    fireEvent.click(removeAt("41"));
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    expect(list().querySelector(".draft-mark, [data-removed], [data-scene-restore]")).toBeNull();
    expect(row("41")).toHaveAccessibleName("Raid, spielt hier");
    expect(target("41")).not.toBeNull();
    fireEvent.click(removeAt("42"));
    focus(row("42")!);
    press("Delete");
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    expect(row("42")).toHaveAccessibleName("Sub, spielt hier");
  });
});

describe("„spielt dann nirgends“", () => {
  const line = () => document.querySelector(".scene-placement-status")!;

  it("steht mit Zeichen an der Zeile und gezählt über der Bühne", async () => {
    server.alerts = [raid(), sub(), alertWith({ ...size, x: 60, y: 10, sw: 30 }, [], { id: 43, record_id: "rec-bits", name: "Bits" })];
    await openScene("main");
    fireEvent.click(eye("41"));
    expect(row("41")).toHaveTextContent("spielt dann nirgends");
    expect(row("41")!.querySelector(".scene-nowhere svg")).not.toBeNull();
    expect(line()).toHaveTextContent("1 Alert spielt dann nirgends");
    fireEvent.click(removeAt("43"));
    expect(row("43")).toHaveTextContent("spielt dann nirgends");
    expect(line()).toHaveTextContent("Noch nicht gespeichert: Im Stream gilt der alte Stand. 2 Alerts spielen dann nirgends");
    fireEvent.click(eye("42"));
    expect(line()).toHaveTextContent("2 Alerts spielen dann nirgends");
    await save();
    expect(line()).not.toHaveTextContent("nirgends");
  });
});

describe("Umriss eines Ausgeschalteten", () => {
  const ghost = () => document.querySelector<HTMLElement>('[data-scene-stage] .is-ghost[data-scene-id="43"]');

  it("fehlt ohne Anlass, auch gewählt", async () => {
    await openScene("main");
    expect(target("43")).toBeNull();
    fireEvent.click(row("43")!);
    expect(chosen()).toEqual(["43"]);
    expect(target("43")).toBeNull();
    expect(document.querySelector("[data-scene-values]")).toHaveTextContent("Im Szenenbild nicht zu sehen.");
  });

  it("steht da, solange der Zeiger über seiner Zeile ist", async () => {
    await openScene("main");
    fireEvent.pointerOver(row("43")!.querySelector("strong")!);
    expect(ghost()).not.toBeNull();
    expect(document.querySelector('[data-scene-label="43"]')).toHaveTextContent("Bits · aus");
    fireEvent.pointerOver(row("41")!);
    expect(ghost()).toBeNull();
  });

  it("steht da, solange seine Zeile den Fokus hat", async () => {
    await openScene("main");
    focus(row("43")!);
    expect(ghost()).not.toBeNull();
    focus(row("41")!);
    await waitFor(() => expect(ghost()).toBeNull());
  });

  it("steht da, solange der Fokus in einem seiner Platzfelder steht", async () => {
    await openScene("main");
    fireEvent.click(row("43")!);
    focus(screen.getByLabelText("Bits Y %"));
    expect(ghost()).not.toBeNull();
    focus(inValues().getByRole("switch"));
    await waitFor(() => expect(ghost()).toBeNull());
  });

  it("erscheint bis 899 px nicht unter dem Zeiger, aber mit Fokus", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 899 });
    await openScene("main");
    fireEvent.pointerOver(row("43")!);
    expect(ghost()).toBeNull();
    focus(row("43")!);
    expect(ghost()).not.toBeNull();
  });

  it("erscheint nicht für Entferntes", async () => {
    await openScene("main");
    fireEvent.click(removeAt("43"));
    fireEvent.pointerOver(row("43")!);
    focus(row("43")!);
    await settle();
    expect(target("43")).toBeNull();
  });

  it("lässt sich ziehen und bleibt dabei stehen, ohne den Fokus zu nehmen", async () => {
    await openScene("main");
    focus(row("43")!);
    expect(ghost()).not.toHaveAttribute("tabindex");
    expect(fireEvent.mouseDown(ghost()!)).toBe(false);
    drag("43", [50, 0]);
    expect(ghost()).toHaveStyle({ left: "65%" });
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 43, record_id: "rec-bits", x: { from: 60, to: 65 } }] }]);
  });

  it("lässt sich auch aus dem Zahlenfeld heraus ziehen; die getippte Zahl gilt vorher", async () => {
    await openScene("main");
    fireEvent.click(row("43")!);
    const input = screen.getByLabelText("Bits Y %");
    focus(input);
    fireEvent.change(input, { target: { value: "50" } });
    pointer("pointerdown", ghost()!, 200, 200);
    pointer("pointermove", ghost()!, 250, 200);
    pointer("pointerup", ghost()!, 250, 200);
    await settle();
    expect(ghost()).toHaveStyle({ left: "65%", top: "50%" });
    expect(input).toHaveFocus();
  });
});

describe("Sprünge von außen", () => {
  it.each([["ein Alert", 44, "Gift"], ["ein Widget", "widget:8", "Zitat"], ["Topfi", "topfi", "Topfi"]] as const)(
    "öffnen für %s, der nicht hier liegt, das Fenster „Hinzufügen“ auf seinem Eintrag", async (_, id, name) => {
      server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
      server.alerts = [...server.alerts, { ...bits(), id: 44, record_id: "rec-gift", name: "Gift", places: [] }];
      server.widgets = [...server.widgets, widget([], { id: 8, record_id: "w-8", name: "Zitat" })];
      const { show } = await openScene("main");
      show("main", { id: 1, target: id });
      const dialog = await screen.findByRole("dialog", { name: "Zu Gaming hinzufügen" });
      expect(within(dialog).getByRole("searchbox")).toHaveValue(name);
      const entry = dialog.querySelector(`[data-add-target="${String(id)}"]`);
      expect(entry).toHaveTextContent(name);
      await waitFor(() => expect(entry).toHaveFocus());
      await settle();
      expect(server.sent).toEqual([]);
      // Geschlossen kommt es nicht wieder.
      fireEvent.keyDown(entry!, { key: "Escape" });
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(list().querySelector("[data-scene-add]")).toHaveFocus();
    });

  it("führen zur Zeile, wenn es hier liegt und aus oder entfernt ist", async () => {
    const { show } = await openScene("main");
    fireEvent.click(removeAt("widget:7"));
    show("main", { id: 1, target: "widget:7" });
    await waitFor(() => expect(row("widget:7")).toHaveFocus());
    expect(chosen()).toEqual(["widget:7"]);
    show("main", { id: 2, target: 43 });
    await waitFor(() => expect(row("43")).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Liste", () => {
  it("nennt jedes Ziel in Worten und hat weder Stifte noch Legende noch eine zweite Gruppe", async () => {
    await openScene("main");
    for (const button of inList().getAllByRole("button")) expect(button).toHaveAccessibleName(/\p{L}{3}/u);
    expect(eye("widget:7")).toHaveAccessibleName("Wortliste in Gaming ausschalten");
    expect(eye("43")).toHaveAccessibleName("Bits in Gaming einschalten");
    expect(inList().getAllByRole("heading").map(({ textContent }) => textContent)).toEqual(["In dieser Szene", "Widgets", "Topfi", "Alerts"]);
    expect(list()).not.toHaveTextContent("an in dieser Szene");
    expect(screen.queryByRole("button", { name: "Öffnen" })).toBeNull();
  });

  it("nimmt bei mehreren Gewählten, wenn alle gleich stehen, nur den einen Knopf und hält den Fokus", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(row("42")!, { shiftKey: true });
    const names = () => inValues().getAllByRole("button").map(({ textContent }) => textContent);
    expect(names()).toEqual(["Hier ausschalten", "Entfernen"]);
    const off = inValues().getByRole("button", { name: /^Hier ausschalten/u });
    focus(off);
    fireEvent.click(off);
    expect(names()).toEqual(["Hier einschalten", "Entfernen"]);
    expect(inValues().getByRole("button", { name: /^Hier einschalten/u })).toHaveFocus();
    expect(status()).toHaveTextContent("2 Alerts ausgeschaltet.");
    fireEvent.click(eye("41"));
    expect(names()).toEqual(["Hier einschalten", "Hier ausschalten", "Entfernen"]);
    const on = inValues().getByRole("button", { name: /^Hier einschalten/u });
    focus(on);
    fireEvent.click(on);
    expect(names()).toEqual(["Hier ausschalten", "Entfernen"]);
    await waitFor(() => expect(inValues().getByRole("button", { name: /^Hier ausschalten/u })).toHaveFocus());
  });
});
