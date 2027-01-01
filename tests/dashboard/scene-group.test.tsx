import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { alertWith, contents, drag, eye, openScene, pointer, row, save, server, startServer, target, type } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const size = { w: 800, h: 400 };
/** Raid und Sub sind in „Gaming“ an, Bits ist aus; in „IRL“ liegt keiner. */
function threeAlerts() {
  const bits = alertWith({ ...size, x: 60, y: 10, sw: 30 }, [], { id: 43, record_id: "rec-bits", name: "Bits" });
  return [alertWith({ ...size, x: 10, y: 20, sw: 40 }),
    alertWith({ ...size, x: 30, y: 40, sw: 20 }, [], { id: 42, record_id: "rec-sub", name: "Sub" }),
    { ...bits, places: [{ overlay: "main", on: false, place: { x: 60, y: 10, sw: 30 } }] }];
}

beforeEach(() => { startServer(); server.alerts = threeAlerts(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const ids = ["41", "42", "43"];
const chosen = () => ids.filter((id) => row(id)?.classList.contains("is-selected"));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const switchOn = () => button(/^Hier einschalten/u);
const switchOff = () => button(/^Hier ausschalten/u);
/** Die Alerts im Körper von „Speichern“. */
const sentAlerts = (index = 0) => contents()[index]!.alerts!;
/** Wohin „Speichern“ jeden Alert schickt. */
const sentX = (index = 0) => sentAlerts(index).map(({ id, x }) => [id, x?.to]);
const leftOf = (id: string) => target(id)!.style.left;
function chooseAll(): void {
  fireEvent.click(row("41")!);
  for (const id of ["42", "43"]) fireEvent.click(row(id)!, { shiftKey: true });
  expect(chosen()).toEqual(ids);
  // Wie im Browser hat danach die zuletzt geklickte Zeile den Fokus; von Bits steht deshalb der Umriss auf der Bühne.
  act(() => row("43")!.focus());
}
/** Ein Klick auf der Bühne, wie der Browser ihn meldet. Ohne Alt, sonst wechselte er zum nächsten Ziel. */
function press(id: string, keys: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}): void {
  const at = { bubbles: true, clientX: 200, clientY: 200, ...keys };
  for (const name of ["pointerdown", "pointerup"]) act(() => { target(id)!.dispatchEvent(new MouseEvent(name, at)); });
  fireEvent.click(target(id)!, at);
}

describe("Auswählen", () => {
  it("nimmt in der Liste mit Umschalt, Strg oder Cmd dazu und heraus; ein normaler Klick wählt einen", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    expect(chosen()).toEqual(["41"]);
    fireEvent.click(row("42")!, { shiftKey: true });
    fireEvent.click(row("43")!, { ctrlKey: true });
    expect(chosen()).toEqual(ids);
    fireEvent.click(row("42")!, { metaKey: true });
    expect(chosen()).toEqual(["41", "43"]);
    fireEvent.click(row("41")!);
    expect(chosen()).toEqual(["41"]);
    // Der letzte bleibt.
    fireEvent.click(row("41")!, { shiftKey: true });
    expect(chosen()).toEqual(["41"]);
    expect(server.sent).toEqual([]);
  });

  it("nimmt auf der Bühne erst beim Loslassen dazu; ein normaler Klick auf einen Gewählten wählt nur ihn", async () => {
    await openScene("main");
    press("41");
    act(() => { target("42")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, shiftKey: true })); });
    expect(chosen()).toEqual(["41"]);
    press("42", { shiftKey: true });
    expect(chosen()).toEqual(["41", "42"]);
    press("42", { ctrlKey: true });
    expect(chosen()).toEqual(["41"]);
    press("42", { metaKey: true });
    press("41");
    expect(chosen()).toEqual(["41"]);
  });

  it("macht mit „Mehrere wählen“ jeden Klick dazu, auch auf schmalen Schirmen", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    await openScene("main");
    fireEvent.click(row("41")!);
    const several = button("Mehrere wählen");
    expect(several).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(several);
    expect(several).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(row("43")!);
    fireEvent.click(target("42")!);
    expect(chosen()).toEqual(ids);
    fireEvent.click(several);
    expect(chosen()).toEqual(ids);
    fireEvent.click(row("42")!);
    expect(chosen()).toEqual(["42"]);
  });

  it("endet mit einem Klick auf ein Widget oder Topfi, und von dort beginnt ein Alert neu", async () => {
    await openScene("main");
    for (const id of ["widget:7", "topfi"]) {
      chooseAll();
      fireEvent.click(row(id)!, { shiftKey: true });
      expect(chosen()).toEqual([]);
      expect(row(id)).toHaveClass("is-selected");
      fireEvent.click(row("42")!, { shiftKey: true });
      expect(chosen()).toEqual(["42"]);
      expect(row(id)).not.toHaveClass("is-selected");
    }
  });

  it("lässt mit Escape nur den zuletzt gewählten", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.keyDown(row("41")!, { key: "Escape" });
    expect(chosen()).toEqual(["43"]);
  });

  it("wählt weiter mit Alt+Klick das nächste Ziel darunter", async () => {
    await openScene("main");
    chooseAll();
    // 32 % / 45 %: Dort liegen Raid und Sub übereinander.
    fireEvent.click(target("41")!, { altKey: true, clientX: 320, clientY: 225 });
    expect(chosen()).toEqual(["42"]);
  });

  it("hat auf der Bühne je Gewähltem einen Rahmen, aber keine Anfasser; Ausgeschaltetes ist nur ein leerer Umriss", async () => {
    await openScene("main");
    chooseAll();
    for (const id of ["41", "42"]) {
      expect(target(id)).toHaveClass("is-selected");
      expect(target(id)!.querySelector(".scene-frame-preview")).not.toBeNull();
    }
    expect(target("43")).toHaveClass("is-ghost");
    expect(target("43")!.querySelector(".scene-frame-preview")).toBeNull();
    expect(document.querySelector("[data-scene-resize]")).toBeNull();
    fireEvent.click(row("41")!);
    expect(document.querySelectorAll("[data-scene-resize]")).toHaveLength(4);
  });

  it("ist zu hören: Zustand je Zeile und Anzahl", async () => {
    await openScene("main");
    const count = () => document.querySelector("[data-selection-count]");
    expect(count()).toHaveAttribute("aria-live", "polite");
    expect(count()).toHaveTextContent("");
    expect(row("41")).toHaveAccessibleName("Raid, spielt hier");
    chooseAll();
    expect(count()).toHaveTextContent("3 Alerts gewählt");
    expect(row("41")).toHaveAccessibleName("Raid, spielt hier, gewählt");
    expect(row("43")).toHaveAccessibleName("Bits, aus, spielt nirgends, gewählt");
    expect(target("42")).toHaveAccessibleName("Sub in der Szene, gewählt");
    fireEvent.click(row("43")!, { shiftKey: true });
    expect(count()).toHaveTextContent("2 Alerts gewählt");
    expect(row("43")).toHaveAccessibleName("Bits, aus, spielt nirgends");
  });

  it("nennt die volle Zahl, auch wenn die Suche Gewählte ausblendet", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "sub" } });
    expect(row("41")).toBeNull();
    expect(screen.getByRole("heading", { name: "3 Alerts gewählt" })).toBeInTheDocument();
    fireEvent.keyDown(target("42")!, { key: "ArrowRight" });
    fireEvent.click(switchOff());
    await save();
    expect(sentAlerts().map(({ x, on }) => [x?.to, on])).toEqual([[10.5, false], [30.5, false], [60.5, undefined]]);
  });
});

describe("Verschieben", () => {
  it("zieht alle zusammen, auch den ausgeschalteten; die Auswahl bleibt", async () => {
    await openScene("main");
    chooseAll();
    drag("42", [50, 25]);
    expect(chosen()).toEqual(ids);
    expect(ids.map(leftOf)).toEqual(["15%", "35%", "65%"]);
    await save();
    expect(contents()).toEqual([{ alerts: [
      { id: 41, record_id: "scene-alert-record", x: { from: 10, to: 15 }, y: { from: 20, to: 25 } },
      { id: 42, record_id: "rec-sub", x: { from: 30, to: 35 }, y: { from: 40, to: 45 } },
      { id: 43, record_id: "rec-bits", x: { from: 60, to: 65 }, y: { from: 10, to: 15 } }] }]);
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"]]);
    expect(chosen()).toEqual(ids);
    expect(ids.map(leftOf)).toEqual(["15%", "35%", "65%"]);
    // Der nächste Zug geht vom neuen Stand aus.
    drag("41", [50, 0]);
    await save();
    expect(sentAlerts(1).map(({ x }) => x)).toEqual([{ from: 15, to: 20 }, { from: 35, to: 40 }, { from: 65, to: 70 }]);
  });

  it("hält die ganze Gruppe an, sobald einer seine Grenze erreicht", async () => {
    await openScene("main");
    chooseAll();
    drag("41", [2000, 0]);
    expect(ids.map(leftOf)).toEqual(["100%", "120%", "150%"]);
    await save();
    expect(sentX()).toEqual([[41, 100], [42, 120], [43, 150]]);
  });

  it("zieht einen nicht gewählten allein, auch mit Umschalt", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    pointer("pointerdown", target("42")!, 200, 200, { shiftKey: true });
    pointer("pointermove", target("42")!, 250, 200, { shiftKey: true });
    pointer("pointerup", target("42")!, 250, 200, { shiftKey: true });
    await save();
    expect(sentX()).toEqual([[42, 35]]);
    expect(chosen()).toEqual(["42"]);
  });

  it("geht allein mit der Tastatur: wählen und schieben", async () => {
    await openScene("main");
    row("41")!.focus();
    fireEvent.keyDown(row("41")!, { key: "Enter" });
    fireEvent.keyDown(row("42")!, { key: "Enter", shiftKey: true });
    // Gehalten nimmt sie ihn nicht wieder heraus.
    fireEvent.keyDown(row("42")!, { key: "Enter", shiftKey: true, repeat: true });
    fireEvent.keyDown(row("43")!, { key: "Enter", shiftKey: true });
    act(() => row("43")!.focus());
    expect(chosen()).toEqual(ids);
    fireEvent.keyDown(target("42")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(target("42")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(target("41")!, { key: "ArrowUp" });
    expect(ids.map(leftOf)).toEqual(["20%", "40%", "70%"]);
    expect(server.sent).toEqual([]);
    await save();
    expect(sentAlerts().map(({ x, y }) => [x?.to, y?.to])).toEqual([[20, 19.5], [40, 39.5], [70, 9.5]]);
  });

  it("behält, was die Gruppe bewegt hat, wenn danach nur noch einer bewegt wird", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.keyDown(target("42")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.click(row("41")!);
    fireEvent.keyDown(target("41")!, { key: "ArrowDown", shiftKey: true });
    await save();
    expect(sentAlerts().map(({ id, x, y }) => [id, x?.to, y?.to])).toEqual([[41, 15, 25], [42, 35, undefined], [43, 65, undefined]]);
  });
});

describe("Alles oder nichts", () => {
  it("nennt den geänderten Alert, speichert nichts und lässt alle verschoben", async () => {
    await openScene("main");
    chooseAll();
    server.alerts = server.alerts.map((alert) => alert.id === 42 ? alertWith({ ...size, x: 80, y: 40, sw: 20 }, [],
      { id: 42, record_id: "rec-sub", name: "Sub", revision: 9 }) : alert);
    drag("41", [50, 0]);
    await save();
    expect(screen.getByText("„Sub“ wurde inzwischen geändert. Nichts ist gespeichert. Entscheide über der Bühne, was gilt."))
      .toBeInTheDocument();
    expect(server.alerts.map(({ revision }) => revision)).toEqual([3, 9, 3]);
    expect(ids.map(leftOf)).toEqual(["15%", "35%", "65%"]);
    expect(chosen()).toEqual(ids);
    fireEvent.click(screen.getByRole("button", { name: "Meine Werte behalten" }));
    await save();
    expect(sentAlerts(1).map(({ x }) => x)).toEqual([{ from: 10, to: 15 }, { from: 80, to: 35 }, { from: 60, to: 65 }]);
  });

  it("nimmt einen gelöschten aus der Auswahl; die anderen bleiben gewählt", async () => {
    await openScene("main");
    chooseAll();
    server.alerts = server.alerts.filter(({ id }) => id !== 43);
    drag("41", [50, 0]);
    await save();
    expect(screen.getByText("„Bits“ gibt es nicht mehr. Nichts ist gespeichert. Speichere noch einmal.")).toBeInTheDocument();
    expect(row("43")).toBeNull();
    expect(chosen()).toEqual(["41", "42"]);
    expect(screen.getByRole("heading", { name: "2 Alerts gewählt" })).toBeInTheDocument();
    expect(ids.slice(0, 2).map(leftOf)).toEqual(["15%", "35%"]);
  });

  it("verschiebt die anderen, wenn einer mitten im Zug verschwindet", async () => {
    const { client } = await openScene("main");
    chooseAll();
    drag("41", [50, 0], false);
    server.alerts = server.alerts.filter(({ id }) => id !== 43);
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await waitFor(() => expect(chosen()).toEqual(["41", "42"]));
    pointer("pointerup", target("41")!, 250, 200);
    expect(["41", "42"].map(leftOf)).toEqual(["15%", "35%"]);
    await save();
    expect(sentX()).toEqual([[41, 15], [42, 35]]);
  });

  it("nennt den Alert, der zu groß ist, und behält den Entwurf", async () => {
    await openScene("main");
    chooseAll();
    server.refuse = () => Response.json({ error: "validation_failed", kind: "alert", id: 42,
      fields: [{ field: "alerts[1].doc", code: "document_too_large" }] }, { status: 422 });
    drag("41", [50, 0]);
    await save();
    expect(screen.getByText(/^„Sub“: .*zu groß.* Nichts ist gespeichert\.$/u)).toBeInTheDocument();
    expect(ids.map(leftOf)).toEqual(["15%", "35%", "65%"]);
  });

  it("lässt einen offenen Entwurf eines Beteiligten speicherbar", async () => {
    const { store } = await openScene("main");
    const { doc, name, id, record_id: recordId, revision } = server.alerts[1]!;
    act(() => { store.actions.setDocument(doc, name, { id, recordId, revision }, true); store.actions.setName("Entwurf"); });
    chooseAll();
    fireEvent.click(switchOff());
    await save();
    expect(store.getSnapshot().alert.revision).toBe(4);
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, editorConflict: false });
  });
});

describe("Zusammen schalten", () => {
  it("schickt nur, was nicht schon passt; passen alle, steht nur noch der andere Knopf da", async () => {
    await openScene("main");
    chooseAll();
    expect(switchOn()).toHaveAccessibleName("Hier einschalten: 3 Alerts in Gaming");
    expect(document.querySelector("[data-scene-values]")).toHaveTextContent("2 an, 1 aus");
    fireEvent.click(switchOn());
    expect(switchOff()).not.toHaveAttribute("aria-disabled");
    expect(screen.queryByRole("button", { name: /^Hier einschalten/u })).toBeNull();
    await save();
    expect(sentAlerts()).toEqual([{ id: 43, record_id: "rec-bits", on: true }]);
    fireEvent.click(switchOff());
    expect(ids.map((id) => eye(id).getAttribute("aria-pressed"))).toEqual(["false", "false", "false"]);
    await save();
    expect(sentAlerts(1).map(({ id, on }) => [id, on])).toEqual([[41, false], [42, false], [43, false]]);
    expect(chosen()).toEqual(ids);
  });

  it("lässt das Auge einer Zeile nur diese Zeile schalten und die Auswahl stehen", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.click(eye("42"), { shiftKey: true });
    await save();
    expect(sentAlerts()).toEqual([{ id: 42, record_id: "rec-sub", on: false }]);
    expect(chosen()).toEqual(ids);
  });
});

describe("Was mit einem Alert gleich bleibt", () => {
  it("Zahlenfelder stehen nur bei einem; eine getippte Zahl geht beim Dazunehmen nicht verloren", async () => {
    await openScene("main");
    const input = await type("41", "Raid X %", "15", false);
    fireEvent.blur(input);
    fireEvent.click(row("42")!, { shiftKey: true });
    await save();
    expect(sentX()).toEqual([[41, 15]]);
    expect(document.querySelector("[data-scene-field]")).toBeNull();
  });
});
