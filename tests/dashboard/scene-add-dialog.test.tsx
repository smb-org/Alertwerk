import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { backStop } from "../../src/dashboard/shell/back-stop";
import { alertWith, contents, openScene, row, save, scene, irl, server, startServer, widget, removeAt } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const size = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const elsewhere = [{ overlay: "irl", place: { x: 1, y: 2, sw: 30 } }];

beforeEach(() => {
  window.localStorage.clear();
  startServer();
  server.scenes = [scene({ topfi: false }), irl({ topfi: true })];
  server.alerts = [alertWith(size, [], { name: "Raid" }),
    alertWith(size, [], { id: 42, record_id: "rec-sub", name: "Sub", places: [] })];
  server.widgets = [widget(elsewhere, { name: "Wortliste" })];
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); });

const addButton = () => document.querySelector<HTMLButtonElement>("[data-scene-add]")!;
const dialog = () => screen.queryByRole("dialog");
const inDialog = () => within(screen.getByRole("dialog"));
const search = () => inDialog().getByRole("searchbox") as HTMLInputElement;
const items = () => [...document.querySelectorAll<HTMLButtonElement>("dialog .scene-add-have [data-item]")];
const itemNames = () => items().map((item) => item.querySelector("strong")!.textContent);
const item = (name: string) => items().find((found) => found.querySelector("strong")!.textContent === name)!;
const key = (name: string, on: Element = document.activeElement!) => fireEvent.keyDown(on, { key: name });
const status = () => document.querySelector("[data-scene-announce]")!;
async function open(sceneKey = "main") {
  const view = await openScene(sceneKey);
  fireEvent.click(addButton());
  return view;
}
const focused = () => document.activeElement;

describe("Knopf", () => {
  it("steht am Kopf der Liste und sagt, ob das Fenster offen ist", async () => {
    await openScene("main");
    expect(addButton()).toHaveTextContent("Hinzufügen");
    expect(addButton().closest(".scene-list-head")).not.toBeNull();
    expect(addButton()).toHaveAttribute("aria-haspopup", "dialog");
    expect(addButton()).toHaveAttribute("aria-expanded", "false");
    expect(addButton()).not.toHaveClass("btn-primary");
    fireEvent.click(addButton());
    expect(addButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("dialog", { name: "Zu Gaming hinzufügen" })).toBeInTheDocument();
  });

  it("rückt bei eingeklappter Liste neben ihren Knopf über der Bühne", async () => {
    await openScene("main");
    fireEvent.click(screen.getByRole("button", { name: "Liste ein- und ausklappen" }));
    expect(document.querySelectorAll("[data-scene-add]")).toHaveLength(2);
    const inBar = document.querySelector<HTMLButtonElement>(".scene-bar [data-scene-add]")!;
    expect(inBar).toBeVisible();
    fireEvent.click(inBar);
    expect(dialog()).not.toBeNull();
    key("Escape");
    expect(focused()).toBe(inBar);
  });

  it("ist in einer leeren Szene die Hauptaktion, ohne zweiten Knopf", async () => {
    server.widgets = [];
    await openScene("main");
    expect(addButton()).not.toHaveClass("btn-primary");
    fireEvent.click(removeAt("41"));
    // Bis zum Speichern steht dort noch „Zurückholen“.
    expect(addButton()).not.toHaveClass("btn-primary");
    await save();
    await waitFor(() => expect(addButton()).toHaveClass("btn-primary"));
    expect(document.querySelectorAll("[data-scene-add]")).toHaveLength(1);
    expect(screen.getByText("Hier liegt noch nichts. Mit „Hinzufügen“ holst du Widgets und Alerts in die Szene.")).toBeInTheDocument();
  });
});

describe("Fenster", () => {
  it("zeigt Vorhandenes und einen festen Alert zum Neuanlegen", async () => {
    await open();
    expect(focused()).toBe(search());
    expect(search()).toHaveAttribute("placeholder", "Widgets und Alerts suchen");
    expect(inDialog().getByRole("heading", { name: "Vorhandenes dazuholen" })).toBeInTheDocument();
    expect(inDialog().getByRole("heading", { name: "Neu anlegen" })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Neue Widgets legst du unter „Widgets“ an.");
    expect(inDialog().getByRole("group", { name: "Widgets neu anlegen" })).toBeInTheDocument();
    expect(inDialog().getByRole("button", { name: /Alert\s+Mit Vorlage und Auslöser/u })).toBeInTheDocument();
    const alertEntry = document.querySelector('[data-add-kind="alert"] .ev-icon svg');
    expect(alertEntry?.querySelector("rect")).not.toBeNull();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Neue Alerts legst du unter „Alerts“ an.");
    expect(screen.getByRole("dialog")).toHaveTextContent("In der Szene gilt alles erst mit „Speichern“.");
    expect(itemNames()).toEqual(["Topfi", "Wortliste", "Sub"]);
    expect(screen.getByRole("dialog")).toHaveTextContent("1 weiteres liegt schon in Gaming.");
    for (const [name, count] of [["Alle", 3], ["Widgets", 1], ["Alerts", 1]] as const) {
      expect(inDialog().getByRole("button", { name: new RegExp(`^${name} ?${String(count)}$`, "u") })).toBeInTheDocument();
    }
  });

  it("stellt „Als Kopie“ neben einem fremden Widget bereit, aber nicht für Hot Words", async () => {
    server.widgets = [...server.widgets, widget(elsewhere, { id: 8, record_id: "copy-banner", kind: "text_image", name: "Gleich geht’s los" })];
    await open();
    expect(inDialog().getByRole("button", { name: "Gleich geht’s los als Kopie hinzufügen" })).toBeInTheDocument();
    expect(inDialog().queryByRole("button", { name: "Wortliste als Kopie hinzufügen" })).not.toBeInTheDocument();
  });

  it("öffnet das Alert-Formular und gibt den Fokus beim Zurückgehen an den Alert", async () => {
    await open();
    const alert = inDialog().getByRole("button", { name: /Alert\s+Mit Vorlage und Auslöser/u });
    fireEvent.click(alert);
    expect(inDialog().getByRole("heading", { name: "Neuer Alert" })).toBeInTheDocument();
    expect(inDialog().getByLabelText("Name")).toHaveFocus();
    fireEvent.click(inDialog().getByRole("button", { name: "Zurück" }));
    expect(inDialog().queryByRole("heading", { name: "Neuer Alert" })).not.toBeInTheDocument();
    expect(document.querySelector('[data-add-kind="alert"]')).toHaveFocus();
  });

  it("filtert und sucht und sagt die Trefferzahl an", async () => {
    await open();
    const live = document.querySelector("[data-add-count]")!;
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveTextContent("3 Treffer");
    fireEvent.click(inDialog().getByRole("button", { name: /^Alerts/u }));
    expect(itemNames()).toEqual(["Sub"]);
    expect(live).toHaveTextContent("1 Treffer");
    fireEvent.change(search(), { target: { value: "xyz" } });
    expect(itemNames()).toEqual([]);
    expect(screen.getByRole("dialog")).toHaveTextContent("Nichts gefunden.");
    expect(live).toHaveTextContent("Nichts gefunden");
  });

  it("sagt einen Satz statt der Liste, wenn nichts mehr fehlt", async () => {
    server.scenes = [scene(), irl()];
    server.alerts = [alertWith(size, [], { name: "Raid" })];
    server.widgets = [widget([{ overlay: "main", place: { x: 1, y: 1, sw: 20 } }])];
    await open();
    expect(screen.getByRole("dialog")).toHaveTextContent("Alles liegt schon in dieser Szene.");
    fireEvent.click(inDialog().getByRole("button", { name: /^Widgets/u }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Jedes Widget liegt schon in dieser Szene.");
  });

  it("geht mit 100 Alerts und 20 Widgets und langen Namen", async () => {
    const long = "W".repeat(40);
    const longAlert = "A".repeat(80);
    server.alerts = [alertWith(size, [], { name: "Raid" }), ...Array.from({ length: 99 }, (_, index) =>
      alertWith(size, [], { id: 100 + index, record_id: `rec-${String(index)}`, name: index === 0 ? longAlert : `Alert ${String(index)}`, places: [] }))];
    server.widgets = Array.from({ length: 20 }, (_, index) => widget([], { id: index + 1, record_id: `w-${String(index)}`,
      kind: "text_image", name: index === 0 ? long : `Banner ${String(index)}` }));
    await open();
    // 99 Alerts, 20 Widgets, Topfi.
    expect(items()).toHaveLength(120);
    expect(item(long).querySelector("strong")).toHaveAttribute("title", long);
    expect(item(longAlert).querySelector("strong")).toHaveAttribute("title", longAlert);
    expect(inDialog().getByRole("button", { name: /Alert\s+100 von 100 Alerts angelegt/u })).toHaveAttribute("aria-disabled", "true");
  });

  it("nimmt einen Eintrag heraus, den ein Abruf entfernt, und hält den Fokus im Fenster", async () => {
    const { client } = await open();
    item("Sub").focus();
    server.alerts = server.alerts.filter(({ name }) => name !== "Sub");
    await act(async () => { await client.invalidateQueries({ queryKey: keys.alerts("1234") }); });
    await waitFor(() => expect(itemNames()).toEqual(["Topfi", "Wortliste"]));
    expect(focused()).toBe(search());
  });

  it("sperrt im gesperrten Editor die Einträge, fokussierbar und mit Grund", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.change(await screen.findByLabelText("Raid X %"), { target: { value: "11" } });
    fireEvent.keyDown(screen.getByLabelText("Raid X %"), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    fireEvent.click(addButton());
    const sub = item("Sub");
    expect(sub).toHaveAttribute("aria-disabled", "true");
    expect(sub).toHaveTextContent("Du siehst den gespeicherten Stand.");
    sub.focus();
    expect(focused()).toBe(sub);
    fireEvent.click(sub);
    expect(dialog()).not.toBeNull();
  });
});

describe("Tastatur", () => {
  it("wandert mit den Pfeilen durch die Treffer und zurück ins Suchfeld", async () => {
    await open();
    key("ArrowDown");
    expect(focused()).toBe(item("Topfi"));
    key("ArrowDown");
    expect(focused()).toBe(item("Wortliste"));
    key("ArrowDown");
    expect(focused()).toBe(item("Sub"));
    // Dahinter folgen die Arten unter „Neu anlegen“.
    key("ArrowDown");
    expect(focused()).toHaveAttribute("data-add-kind", "alert");
    key("ArrowDown");
    expect(focused()).toHaveAttribute("data-add-kind", "text_image");
    key("ArrowUp");
    expect(focused()).toHaveAttribute("data-add-kind", "alert");
    key("ArrowUp");
    expect(focused()).toBe(item("Sub"));
    key("ArrowUp");
    key("ArrowUp");
    key("ArrowUp");
    expect(focused()).toBe(search());
  });

  it("fügt mit Eingabe im Suchfeld den ersten Treffer hinzu", async () => {
    await open();
    fireEvent.change(search(), { target: { value: "wort" } });
    key("Enter", search());
    expect(dialog()).toBeNull();
    expect(row("widget:7")).not.toBeNull();
  });

  it("wählt mit einer gehaltenen Eingabetaste nichts und öffnet das Fenster nicht gleich wieder", async () => {
    await openScene("main");
    const held = (on: Element) => fireEvent.keyDown(on, { key: "Enter", repeat: true });
    fireEvent.click(addButton());
    expect(search()).toHaveFocus();
    held(search());
    expect(dialog()).not.toBeNull();
    expect(row("widget:7")).toBeNull();
    // `false`: Der Browser macht daraus keinen Klick.
    expect(held(item("Wortliste"))).toBe(false);
    expect(held(inDialog().getByRole("button", { name: "Schließen" }))).toBe(false);
    expect(fireEvent.keyDown(item("Wortliste"), { key: "Enter" })).toBe(true);
    key("Escape");
    expect(addButton()).toHaveFocus();
    expect(held(addButton())).toBe(false);
  });

  it.each([["Escape", () => key("Escape")], ["✕", () => fireEvent.click(inDialog().getByRole("button", { name: "Schließen" }))]])(
    "schließt mit %s und gibt den Fokus dem Knopf zurück", async (_, close) => {
      await open();
      close();
      expect(dialog()).toBeNull();
      expect(focused()).toBe(addButton());
      expect(addButton()).toHaveAttribute("aria-expanded", "false");
    });

  it("hält Tab im Fenster", async () => {
    await open();
    const all = [...screen.getByRole("dialog").querySelectorAll<HTMLElement>("button, input")];
    all.at(-1)!.focus();
    key("Tab");
    expect(focused()).toBe(all[0]);
    fireEvent.keyDown(focused()!, { key: "Tab", shiftKey: true });
    expect(focused()).toBe(all.at(-1));
  });

  it("lässt Escape die Auswahl dahinter nicht aufheben", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.click(addButton());
    key("Escape");
    expect(row("41")).toHaveAttribute("aria-current", "true");
  });

  it("schließt mit „Zurück“ nur das Fenster", async () => {
    await open();
    act(() => backStop()!());
    expect(dialog()).toBeNull();
    expect(backStop()).toBeUndefined();
  });
});

describe("Wählen", () => {
  it.each([["Wortliste", "widget:7", "„Wortliste“ kommt mit „Speichern“ dazu."], ["Sub", "42", "„Sub“ kommt mit „Speichern“ dazu."],
    ["Topfi", "topfi", "Topfi zieht mit „Speichern“ hierher."]])(
    "legt %s in den Entwurf, schließt, wählt es und gibt seiner Zeile den Fokus", async (name, id, message) => {
      await open();
      fireEvent.click(item(name));
      expect(dialog()).toBeNull();
      await waitFor(() => expect(row(id)).toHaveAttribute("aria-current", "true"));
      expect(focused()).toBe(row(id));
      expect(status()).toHaveTextContent(message);
      expect(server.sent).toEqual([]);
    });

  it("speichert, was gewählt wurde", async () => {
    await open();
    fireEvent.click(item("Wortliste"));
    fireEvent.click(addButton());
    fireEvent.click(item("Topfi"));
    await save();
    expect(contents()[0]).toMatchObject({ widgets: [{ id: 7, placed: true, shown: "auto" }], topfi: { placed: true, from: "irl" } });
  });

  it("bringt ruhende Eingaben zurück", async () => {
    server.widgets = [widget([...elsewhere])];
    await open();
    fireEvent.click(item("Wortliste"));
    fireEvent.change(await screen.findByLabelText("Wortliste X %"), { target: { value: "33" } });
    fireEvent.keyDown(screen.getByLabelText("Wortliste X %"), { key: "Enter" });
    fireEvent.click(removeAt("widget:7"));
    fireEvent.click(addButton());
    fireEvent.click(item("Wortliste"));
    expect(await screen.findByLabelText("Wortliste X %")).toHaveValue(33);
  });

  it("zeigt die Zeile auch bei eingeklappter Liste und gefilterter Suche", async () => {
    await openScene("main");
    fireEvent.change(screen.getByRole("searchbox", { name: "Platzierungen suchen" }), { target: { value: "Raid" } });
    fireEvent.click(screen.getByRole("button", { name: "Liste ein- und ausklappen" }));
    fireEvent.click(document.querySelector(".scene-bar [data-scene-add]")!);
    fireEvent.click(item("Sub"));
    await waitFor(() => expect(focused()).toBe(row("42")));
  });
});

describe("Schmal", () => {
  it("zeigt je eine der beiden Spalten", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    await open();
    const tabs = inDialog().getByRole("group", { name: "Spalte wählen" });
    expect(within(tabs).getByRole("button", { name: /^Vorhandenes/u })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("Neue Alerts legst du unter „Alerts“ an.")).toBeNull();
    fireEvent.click(within(tabs).getByRole("button", { name: /^Neu anlegen ?4$/u }));
    expect(screen.getByRole("heading", { name: "Neu anlegen" })).toBeVisible();
    const alert = screen.getByRole("button", { name: /Alert\s+Mit Vorlage und Auslöser/u });
    fireEvent.click(alert);
    expect(screen.getByRole("heading", { name: "Neuer Alert" })).toBeVisible();
    expect(item("Sub")).not.toBeVisible();
  });
});
