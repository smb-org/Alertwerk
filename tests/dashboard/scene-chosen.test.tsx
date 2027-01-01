import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertWith, contents, eye, openScene, row, save, server, startServer, target, type, widget } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const size = { w: 800, h: 400 };
const raid = (patch: Parameters<typeof alertWith>[2] = {}) => alertWith({ ...size, x: 10, y: 20, sw: 40 },
  [{ overlay: "irl", on: false, place: null }], { used_by: [{ name: "Raid: Großer Raid", event: "channel.raid" }], ...patch } as never);
const sub = () => alertWith({ ...size, x: 30, y: 40, sw: 20 }, [], { id: 42, record_id: "rec-sub", name: "Sub" });

beforeEach(() => { startServer(); server.alerts = [raid(), sub()]; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Die rechte Spalte heißt wie das Gewählte. */
const panel = (name: string) => screen.getByRole("region", { name });
const within_ = (name: string) => within(panel(name));
const headings = (name: string) => within_(name).getAllByRole("heading").map((heading) => heading.textContent);
const stateSwitch = (name: string) => within_(name).getByRole("switch");
const remove = (name: string) => within_(name).getByRole("button", { name: /^Entfernen: / });
const pick = (id: string) => fireEvent.click(row(id)!);
const peek = () => fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
/** Den gespeicherten Stand gibt es erst zu sehen, wenn etwas anders ist. */
function changeSomething(): void {
  pick("42");
  fireEvent.keyDown(target("42")!, { key: "ArrowRight" });
}

describe("Rechts: ein Alert", () => {
  it("nennt im Kopf Name und Auslöser, darunter die Regel und die anderen Szenen", async () => {
    await openScene("main");
    pick("41");
    expect(headings("Raid")).toEqual(["Raid", "In dieser Szene", "Alert"]);
    expect(panel("Raid")).toHaveTextContent("Alert · Raid");
    expect(panel("Raid")).toHaveTextContent("Ausgelöst durch Raid: Großer Raid. Liegt auch in IRL.");
  });

  it("nennt eine Regel, die wie ihr Ereignis heißt, nur einmal", async () => {
    server.alerts = [raid({ used_by: [{ name: "Raid: Raid", event: "channel.raid" }] } as never), sub()];
    await openScene("main");
    pick("41");
    expect(panel("Raid")).toHaveTextContent("Ausgelöst durch Raid. Liegt auch");
  });

  it("sagt ohne Regel „in keiner Regel“ und ohne weitere Szene nichts dazu", async () => {
    await openScene("main");
    pick("42");
    expect(panel("Sub")).toHaveTextContent("In keiner Regel.");
    expect(panel("Sub")).not.toHaveTextContent("Liegt auch");
    expect(panel("Sub")).not.toHaveTextContent("Alert ·");
  });

  it("schaltet wie das Auge der Zeile, erst mit „Speichern“", async () => {
    await openScene("main");
    pick("41");
    expect(stateSwitch("Raid")).toHaveAccessibleName("Spielt hier");
    expect(stateSwitch("Raid")).toBeChecked();
    fireEvent.click(stateSwitch("Raid"));
    expect(stateSwitch("Raid")).toHaveAccessibleName("Spielt hier nicht");
    expect(stateSwitch("Raid")).not.toBeChecked();
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    expect(server.sent).toEqual([]);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 41, record_id: "scene-alert-record", on: false }] }]);
  });

  it("entfernt ihn, ohne den Fokus zu verlieren", async () => {
    await openScene("main");
    pick("41");
    const button = remove("Raid");
    expect(button).toHaveAccessibleName("Entfernen: Raid");
    expect(button).toHaveTextContent("Entfernen");
    button.focus();
    fireEvent.click(button);
    expect(row("41")).toHaveAccessibleName("Raid, wird entfernt, spielt dann nirgends");
    expect(document.activeElement).not.toBe(document.body);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 41, record_id: "scene-alert-record", placed: false }] }]);
  });

  it("führt in den Alert-Editor, nicht beim gespeicherten Stand", async () => {
    await openScene("main");
    changeSomething();
    pick("41");
    const open = () => within_("Raid").getByRole("button", { name: "Im Alert-Editor bearbeiten" });
    fireEvent.click(open());
    expect(server.alertsOpened).toBe(1);
    peek();
    expect(open()).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(open());
    expect(server.alertsOpened).toBe(1);
  });

  it("zeichnet ihn klein, ohne ihn ein zweites Mal vorzulesen", async () => {
    await openScene("main");
    pick("41");
    const drawing = panel("Raid").querySelector(".scene-chosen-drawing")!;
    expect(drawing.querySelector(".alert-preview-canvas")).not.toBeNull();
    expect(drawing.closest("[aria-hidden=true]")).not.toBeNull();
  });
});

describe("Rechts: gesperrt", () => {
  it("sperrt die Zahlen; Schalter und „Entfernen“ bleiben fokussierbar und tun nichts", async () => {
    await openScene("main");
    changeSomething();
    pick("41");
    peek();
    expect(screen.getByLabelText("Raid X %")).toBeDisabled();
    for (const control of [stateSwitch("Raid"), remove("Raid")]) {
      expect(control).toHaveAttribute("aria-disabled", "true");
      expect(control).not.toBeDisabled();
      fireEvent.click(control);
    }
    peek();
    expect(row("41")).not.toBeNull();
    expect(stateSwitch("Raid")).toBeChecked();
  });
});

describe("Rechts: Wechsel beim Tippen", () => {
  it("übernimmt die getippte Zahl beim Verlassen und zeigt dann die Felder des Neuen", async () => {
    await openScene("main");
    const input = await type("41", "Raid X %", "15", false);
    input.focus();
    row("42")!.focus();
    pick("42");
    expect(screen.getByLabelText("Sub X %")).toHaveValue(30);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 41, record_id: "scene-alert-record", x: { from: 10, to: 15 } }] }]);
  });
});

describe("Rechts: ein Widget", () => {
  it("nennt Art, Schalter und wo der Inhalt noch gilt, und stellt ihn hier ein", async () => {
    await openScene("main");
    pick("widget:7");
    expect(headings("Wortliste")).toEqual(["Wortliste", "In dieser Szene", "Inhalt",
      "Im Chat bedienen Streamer und Mods · !hotwordszeigen", "Füllwörter und Bots keine Füllwörter · 1 Botzeigen"]);
    expect(panel("Wortliste")).toHaveTextContent("Hot Words");
    expect(panel("Wortliste")).toHaveTextContent("Gilt überall, auch in IRL.");
    expect(stateSwitch("Wortliste")).toHaveAccessibleName("An in dieser Szene");
    expect(within_("Wortliste").getByRole("textbox", { name: "Name, auch im Overlay" })).toHaveValue("Wortliste");
    expect(within_("Wortliste").queryByRole("button", { name: /„Widgets“/u })).toBeNull();
    fireEvent.click(stateSwitch("Wortliste"));
    expect(stateSwitch("Wortliste")).toHaveAccessibleName("Aus in dieser Szene");
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(remove("Wortliste"));
    expect(row("widget:7")).toHaveAccessibleName("Wortliste, wird entfernt");
  });

  it("sagt, wenn es nur hier liegt", async () => {
    server.widgets = [widget([{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }])];
    await openScene("main");
    pick("widget:7");
    expect(panel("Wortliste")).toHaveTextContent("Liegt nur in dieser Szene.");
  });

  it("nennt, warum es sich nicht einschalten lässt", async () => {
    server.widgets = [widget([{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }], { shown_in: [], chat: "unauthorized" })];
    await openScene("main");
    pick("widget:7");
    expect(stateSwitch("Wortliste")).toHaveAttribute("aria-disabled", "true");
    expect(stateSwitch("Wortliste")).toHaveAccessibleDescription("Kanal ist nicht autorisiert");
    fireEvent.click(stateSwitch("Wortliste"));
    expect(stateSwitch("Wortliste")).not.toBeChecked();
  });
});

describe("Rechts: Topfi", () => {
  it("hat keine Schalter und kein „Entfernen“, aber die Grenze und den Weg zu Topfi", async () => {
    await openScene("main");
    pick("topfi");
    expect(headings("Topfi")).toEqual(["Topfi", "In dieser Szene", "Einstellung"]);
    expect(within_("Topfi").queryByRole("switch")).toBeNull();
    expect(within_("Topfi").queryByRole("button", { name: /^Entfernen/u })).toBeNull();
    expect(panel("Topfi")).toHaveTextContent(/Topfi höchstens bis Y|immer quadratisch/u);
    fireEvent.click(within_("Topfi").getByRole("link", { name: "Topfi einstellen" }));
    expect(server.topfiSettingsOpened).toBe(1);
  });
});

describe("Rechts: mehrere Alerts", () => {
  const both = () => { pick("41"); fireEvent.click(row("42")!, { shiftKey: true }); };

  it("nennt Zahl, Szene, Namen und das gemeinsame Ziehen", async () => {
    await openScene("main");
    both();
    const name = "2 Alerts gewählt";
    expect(headings(name)).toEqual([name, "Gewählt", "In dieser Szene"]);
    expect(panel(name)).toHaveTextContent("in Gaming");
    expect(within_(name).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Raid", "Sub"]);
    expect(panel(name)).toHaveTextContent("Ziehen im Szenenbild verschiebt alle zusammen.");
  });

  it("entfernt alle auf einmal und behält den Fokus", async () => {
    await openScene("main");
    both();
    const button = remove("2 Alerts gewählt");
    expect(button).toHaveAccessibleName("Entfernen: 2 Alerts");
    button.focus();
    fireEvent.click(button);
    for (const id of ["41", "42"]) expect(row(id)).toHaveAccessibleName(/wird entfernt/u);
    expect(document.activeElement).not.toBe(document.body);
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 41, record_id: "scene-alert-record", placed: false },
      { id: 42, record_id: "rec-sub", placed: false }] }]);
  });
});
