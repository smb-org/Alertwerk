import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { alertWith, drag, holdQuestion, openScene, pointer, row, server, startServer, target, type } from "./scene-editor-utils";
import { renderSceneSection, sceneAlert } from "./scene-test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/dashboard/shell/live-ask")>();
  return { ...actual, confirmLive: vi.fn(() => true) };
});

const size = { w: 800, h: 400 };
/** Raid und Sub sind in „Gaming“ an, Bits ist aus; in „IRL“ sind alle aus. */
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
const eye = (id: string) => row(id)!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const switchOn = () => button(/^Hier einschalten/u);
const switchOff = () => button(/^Hier ausschalten/u);
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));
const sentAlerts = (index = 0) => (server.sent[index]!.body as { alerts: Array<Record<string, unknown>> }).alerts;
const leftOf = (id: string) => target(id)!.style.left;
function chooseAll(): void {
  fireEvent.click(row("41")!);
  for (const id of ["42", "43"]) fireEvent.click(row(id)!, { shiftKey: true });
  expect(chosen()).toEqual(ids);
}
function holdWrites(): () => Promise<void> {
  let release!: () => void;
  server.gate = new Promise((resolve) => { release = resolve; });
  return () => act(async () => { release(); await Promise.resolve(); });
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
    fireEvent.click(target("43")!, { altKey: true, clientX: 320, clientY: 225 });
    expect(chosen()).toEqual(["42"]);
  });

  it("hat auf der Bühne je Gewähltem einen Rahmen mit Inhalt, aber keine Anfasser", async () => {
    await openScene("main");
    chooseAll();
    for (const id of ids) {
      expect(target(id)).toHaveClass("is-selected");
      expect(target(id)!.querySelector(".scene-frame-preview")).not.toBeNull();
    }
    expect(target("43")).toHaveClass("is-off");
    expect(document.querySelector("[data-scene-resize]")).toBeNull();
    fireEvent.click(row("41")!);
    expect(document.querySelectorAll("[data-scene-resize]")).toHaveLength(4);
  });

  it("ist zu hören: Zustand je Zeile und Anzahl", async () => {
    await openScene("main");
    const count = () => document.querySelector("[data-selection-count]");
    expect(count()).toHaveAttribute("aria-live", "polite");
    expect(count()).toHaveTextContent("");
    expect(row("41")).toHaveAccessibleName("Raid, läuft hier");
    chooseAll();
    expect(count()).toHaveTextContent("3 Alerts gewählt");
    expect(row("41")).toHaveAccessibleName("Raid, läuft hier, gewählt");
    expect(row("43")).toHaveAccessibleName("Bits, aus, gewählt");
    expect(target("43")).toHaveAccessibleName("Bits in der Szene, gewählt");
    fireEvent.click(row("43")!, { shiftKey: true });
    expect(count()).toHaveTextContent("2 Alerts gewählt");
    expect(row("43")).toHaveAccessibleName("Bits, aus");
  });

  it("nennt die volle Zahl, auch wenn die Suche Gewählte ausblendet", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.change(screen.getByLabelText("Platzierungen suchen"), { target: { value: "sub" } });
    expect(row("41")).toBeNull();
    expect(screen.getByRole("heading", { name: "3 Alerts gewählt" })).toBeInTheDocument();
    fireEvent.keyDown(row("42")!, { key: "ArrowRight" });
    fireEvent.click(switchOff());
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(sentAlerts(0)).toHaveLength(3);
    expect(sentAlerts(1).map(({ id }) => id)).toEqual([41, 42]);
  });
});

describe("Verschieben", () => {
  it("zieht alle mit einem Aufruf und einer Rückfrage, auch den ausgeschalteten; die Auswahl bleibt", async () => {
    await openScene("main");
    chooseAll();
    drag("42", [50, 25]);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0]!.path).toBe("/alerts/places");
    expect(server.sent[0]!.body).toEqual({ overlay: "main", alerts: [
      { id: 41, expected_revision: 3, expected_record_id: "scene-alert-record", on: true, x: 15, y: 25, sw: 40 },
      { id: 42, expected_revision: 3, expected_record_id: "rec-sub", on: true, x: 35, y: 45, sw: 20 },
      { id: 43, expected_revision: 3, expected_record_id: "rec-bits", on: false, x: 65, y: 15, sw: 30 }] });
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"]]);
    await waitFor(() => expect(row("41")).not.toHaveClass("is-disabled"));
    expect(chosen()).toEqual(ids);
    expect(ids.map(leftOf)).toEqual(["15%", "35%", "65%"]);
    // Der nächste Zug geht vom neuen Stand aus.
    drag("41", [50, 0]);
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(sentAlerts(1).map(({ expected_revision, x }) => [expected_revision, x])).toEqual([[4, 20], [4, 40], [4, 70]]);
  });

  it("hält die ganze Gruppe an, sobald einer seine Grenze erreicht", async () => {
    await openScene("main");
    chooseAll();
    drag("41", [2000, 0]);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(sentAlerts().map(({ x }) => x)).toEqual([100, 120, 150]);
  });

  it("zieht einen nicht gewählten allein, auch mit Umschalt", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    pointer("pointerdown", target("42")!, 200, 200, { shiftKey: true });
    pointer("pointermove", target("42")!, 250, 200, { shiftKey: true });
    pointer("pointerup", target("42")!, 250, 200, { shiftKey: true });
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(sentAlerts().map(({ id, x }) => [id, x])).toEqual([[42, 35]]);
    expect(chosen()).toEqual(["42"]);
  });

  it("geht allein mit der Tastatur: wählen, schieben, ein Aufruf", async () => {
    await openScene("main");
    row("41")!.focus();
    fireEvent.keyDown(row("41")!, { key: "Enter" });
    fireEvent.keyDown(row("42")!, { key: "Enter", shiftKey: true });
    // Gehalten nimmt sie ihn nicht wieder heraus.
    fireEvent.keyDown(row("42")!, { key: "Enter", shiftKey: true, repeat: true });
    fireEvent.keyDown(row("43")!, { key: " ", shiftKey: true });
    expect(chosen()).toEqual(ids);
    fireEvent.keyDown(row("43")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(row("43")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(target("41")!, { key: "ArrowUp" });
    expect(ids.map(leftOf)).toEqual(["20%", "40%", "70%"]);
    expect(server.sent).toEqual([]);
    await waitFor(() => expect(server.sent).toHaveLength(1), { timeout: 2_000 });
    expect(sentAlerts().map(({ x, y }) => [x, y])).toEqual([[20, 19.5], [40, 39.5], [70, 9.5]]);
    expect(confirmLive).toHaveBeenCalledTimes(1);
  });

  it("schreibt eine ruhende Verschiebung zuerst, wenn sich die Auswahl ändert, und mischt nichts", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.keyDown(row("43")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.click(row("41")!);
    fireEvent.keyDown(row("41")!, { key: "ArrowDown", shiftKey: true });
    await settle();
    expect(server.sent).toHaveLength(1);
    expect(sentAlerts().map(({ id, x, y }) => [id, x, y])).toEqual([[41, 15, 20], [42, 35, 40], [43, 65, 10]]);
    expect(screen.queryByText(/inzwischen geändert/u)).toBeNull();
  });

  it("stellt bei „Abbrechen“ alle zurück", async () => {
    await openScene("main");
    chooseAll();
    const answer = holdQuestion();
    drag("41", [50, 0]);
    expect(ids.map(leftOf)).toEqual(["15%", "35%", "65%"]);
    await act(async () => { answer(false); });
    expect(ids.map(leftOf)).toEqual(["10%", "30%", "60%"]);
    expect(server.sent).toEqual([]);
  });

  it("schreibt in die Szene, in der die Geste begann", async () => {
    const { show } = await openScene("main");
    chooseAll();
    fireEvent.keyDown(row("43")!, { key: "ArrowRight", shiftKey: true });
    const answer = holdQuestion();
    show("irl");
    await act(async () => { answer(true); });
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0]!.body).toMatchObject({ overlay: "main" });
    expect(sentAlerts()).toHaveLength(3);
  });

  it("sperrt alle Gewählten, solange geschrieben wird", async () => {
    await openScene("main");
    chooseAll();
    const release = holdWrites();
    drag("41", [50, 0]);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    for (const id of ids) expect(target(id)).toHaveAttribute("aria-disabled", "true");
    drag("42", [50, 0]);
    fireEvent.keyDown(row("42")!, { key: "ArrowRight" });
    await release();
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    await settle();
    expect(server.sent).toHaveLength(1);
  });
});

describe("Alles oder nichts", () => {
  it("nennt den geänderten Alert, lädt alle neu und verschiebt nichts", async () => {
    await openScene("main");
    chooseAll();
    server.alerts = server.alerts.map((alert) => alert.id === 42 ? { ...alert, revision: 9 } : alert);
    drag("41", [50, 0]);
    expect(await screen.findByText("„Sub“ wurde inzwischen geändert – neu geladen. Nichts wurde verschoben.")).toBeInTheDocument();
    await waitFor(() => expect(ids.map(leftOf)).toEqual(["10%", "30%", "60%"]));
    expect(server.sent).toHaveLength(1);
    expect(chosen()).toEqual(ids);
    await waitFor(() => expect(row("41")).not.toHaveClass("is-disabled"));
    drag("41", [50, 0]);
    await waitFor(() => expect(sentAlerts(1).map(({ expected_revision }) => expected_revision)).toEqual([3, 9, 3]));
  });

  it("nimmt einen gelöschten aus der Auswahl; die anderen bleiben gewählt", async () => {
    await openScene("main");
    chooseAll();
    server.alerts = server.alerts.filter(({ id }) => id !== 43);
    drag("41", [50, 0]);
    expect(await screen.findByText("„Bits“ wurde inzwischen gelöscht. Nichts wurde verschoben.")).toBeInTheDocument();
    await waitFor(() => expect(row("43")).toBeNull());
    expect(chosen()).toEqual(["41", "42"]);
    expect(screen.getByRole("heading", { name: "2 Alerts gewählt" })).toBeInTheDocument();
    expect(ids.slice(0, 2).map(leftOf)).toEqual(["10%", "30%"]);
  });

  it.each([
    ["gelöscht", "„Bits“ wurde inzwischen gelöscht. Nichts wurde verschoben.", ["41", "42"]],
    ["geändert", "„Bits“ wurde inzwischen geändert – neu geladen. Nichts wurde verschoben.", ids]
  ])("schreibt nichts, wenn einer mitten im Zug %s und das schon geladen ist", async (how, text, left) => {
    const { client } = await openScene("main");
    chooseAll();
    drag("41", [50, 0], false);
    server.alerts = how === "gelöscht" ? server.alerts.filter(({ id }) => id !== 43)
      : server.alerts.map((alert) => alert.id === 43 ? { ...alert, revision: 9 } : alert);
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await waitFor(() => expect(chosen()).toEqual(left));
    pointer("pointerup", target("41")!, 250, 200);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(server.alerts.slice(0, 2).map(({ revision }) => revision)).toEqual([3, 3]);
    await waitFor(() => expect(["41", "42"].map(leftOf)).toEqual(["10%", "30%"]));
  });

  it("nennt den Alert, der zu groß ist", async () => {
    await openScene("main");
    chooseAll();
    server.refuse = () => Response.json({ error: "validation_failed",
      fields: [{ field: "alerts[1].doc", code: "document_too_large" }] }, { status: 422 });
    drag("41", [50, 0]);
    expect(await screen.findByText(/^„Sub“ ist zu groß/u)).toBeInTheDocument();
    expect(ids.map(leftOf)).toEqual(["10%", "30%", "60%"]);
  });

  it("lässt einen offenen Entwurf eines Beteiligten speicherbar", async () => {
    const { store } = await openScene("main");
    const { doc, name, id, record_id: recordId, revision } = server.alerts[1]!;
    act(() => { store.actions.setDocument(doc, name, { id, recordId, revision }, true); store.actions.setName("Entwurf"); });
    chooseAll();
    fireEvent.click(switchOff());
    await waitFor(() => expect(store.getSnapshot().alert.revision).toBe(4));
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, editorConflict: false });
  });
});

describe("Zusammen schalten", () => {
  it("schickt nur, was nicht schon passt, mit einer Rückfrage; danach ist der Knopf gesperrt", async () => {
    await openScene("main");
    chooseAll();
    expect(switchOn()).toHaveAccessibleName("Hier einschalten: 3 Alerts in Gaming");
    expect(document.querySelector("[data-scene-values]")).toHaveTextContent("2 an, 1 aus");
    fireEvent.click(switchOn());
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0]!.body).toEqual({ overlay: "main", alerts: [
      { id: 43, expected_revision: 3, expected_record_id: "rec-bits", on: true }] });
    expect(vi.mocked(confirmLive).mock.calls).toEqual([["save"]]);
    await waitFor(() => expect(switchOff()).not.toHaveAttribute("aria-disabled"));
    expect(switchOn()).toHaveAttribute("aria-disabled", "true");
    expect(switchOn()).toHaveAccessibleDescription("alle an");
    fireEvent.click(switchOn());
    await settle();
    expect(server.sent).toHaveLength(1);
    fireEvent.click(switchOff());
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(sentAlerts(1).map(({ id, on }) => [id, on])).toEqual([[41, false], [42, false], [43, false]]);
    expect(chosen()).toEqual(ids);
  });

  it("zieht nur nach, was die Antwort nennt", async () => {
    await openScene("main");
    chooseAll();
    server.refuse = () => Response.json({ alerts: [{ id: 41, record_id: "scene-alert-record", revision: 4,
      frame: server.alerts[0]!.doc.frame, places: [{ overlay: "main", on: false, place: { x: 10, y: 20, sw: 40 } }] }] });
    fireEvent.click(switchOff());
    await waitFor(() => expect(eye("41")).not.toHaveAttribute("aria-disabled"));
    expect(ids.map((id) => eye(id).getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
  });

  it("sperrt dabei die Augen aller Gewählten und zeigt schon den neuen Zustand; „Abbrechen“ stellt zurück", async () => {
    await openScene("main");
    chooseAll();
    const answer = holdQuestion();
    fireEvent.click(switchOff());
    for (const id of ids) {
      expect(eye(id)).toHaveAttribute("aria-pressed", "false");
      expect(eye(id)).toHaveAttribute("aria-disabled", "true");
    }
    expect(switchOn()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(eye("41"));
    fireEvent.click(switchOn());
    await act(async () => { answer(false); });
    await waitFor(() => expect(eye("41")).toHaveAttribute("aria-pressed", "true"));
    expect(ids.map((id) => eye(id).getAttribute("aria-pressed"))).toEqual(["true", "true", "false"]);
    expect(confirmLive).toHaveBeenCalledTimes(1);
    expect(server.sent).toEqual([]);
  });

  it("wartet auf eine Verschiebung derselben Gruppe", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.keyDown(row("43")!, { key: "ArrowRight", shiftKey: true });
    fireEvent.click(switchOff());
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(sentAlerts(0).map(({ x, on }) => [x, on])).toEqual([[15, true], [35, true], [65, false]]);
    expect(sentAlerts(1).map(({ id, expected_revision, on }) => [id, expected_revision, on])).toEqual([[41, 4, false], [42, 4, false]]);
  });

  it("schaltet nichts, wenn einer inzwischen geändert wurde, und nennt ihn", async () => {
    await openScene("main");
    chooseAll();
    server.alerts = server.alerts.map((alert) => alert.id === 42 ? { ...alert, revision: 9 } : alert);
    fireEvent.click(switchOff());
    expect(await screen.findByText("„Sub“ wurde inzwischen geändert – neu geladen. Nichts wurde geschaltet.")).toBeInTheDocument();
    await waitFor(() => expect(ids.map((id) => eye(id).getAttribute("aria-pressed"))).toEqual(["true", "true", "false"]));
  });

  it("lässt das Auge einer Zeile nur diese Zeile schalten und die Auswahl stehen", async () => {
    await openScene("main");
    chooseAll();
    fireEvent.click(eye("42"), { shiftKey: true });
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(sentAlerts().map(({ id }) => id)).toEqual([42]);
    expect(chosen()).toEqual(ids);
  });
});

describe("Was mit einem Alert gleich bleibt", () => {
  it("Zahlenfelder stehen nur bei einem; eine getippte Zahl geht beim Dazunehmen nicht verloren", async () => {
    await openScene("main");
    const input = await type("41", "Raid X %", "15", false);
    fireEvent.blur(input);
    fireEvent.click(row("42")!, { shiftKey: true });
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(sentAlerts()).toEqual([expect.objectContaining({ id: 41, x: 15 })]);
    expect(document.querySelector("[data-scene-field]")).toBeNull();
  });
});

describe("Öffnen", () => {
  it("wartet auf die Verschiebung der Gruppe, auch bei einem anderen Beteiligten", async () => {
    const app = renderSceneSection(undefined, { deferAlertPlacementWrite: true });
    await screen.findByRole("button", { name: "Raid öffnen" });
    app.addAlert(sceneAlert({ id: 42, record_id: "other-record", name: "Other" }));
    fireEvent.click(screen.getByRole("tab", { name: "Szene" }));
    await waitFor(() => expect(row("42")).not.toBeNull());
    await waitFor(() => expect(screen.getByLabelText("Raid X %")).toBeEnabled());
    fireEvent.click(row("42")!);
    fireEvent.click(row("41")!, { shiftKey: true });
    fireEvent.keyDown(row("41")!, { key: "ArrowRight" });
    fireEvent.click(row("42")!.querySelector("[data-scene-open]")!);
    const editorName = () => document.querySelector<HTMLInputElement>("[data-editor-workspace]:not([hidden]) [data-alert-name]")?.value;
    await settle();
    expect(editorName()).toBeUndefined();
    await act(async () => { app.finishAlertPlacementWrite(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    await waitFor(() => expect(editorName()).toBe("Other"));
  });
});
