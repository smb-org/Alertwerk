import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { backStop } from "../../src/dashboard/shell/back-stop";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { clearToast } from "../../src/dashboard/shell/toast";
import { WIDGET_LIMIT, type WidgetView } from "../../src/shared/widgets";
import { alertWith, contents, createWidget, discard, irl, openScene, reopened, row, save, saveButton, scene, server, startServer,
  widget, removeAt } from "./scene-editor-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

const size = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const elsewhere = [{ overlay: "irl", place: { x: 1, y: 2, sw: 30 } }];
const here = [{ overlay: "main", place: { x: 1, y: 2, sw: 30 } }];
const UNCLEAR = "Ob das Widget angelegt wurde, ist unklar. Steht es unter „Vorhandenes“, hole es von dort dazu.";

beforeEach(() => {
  window.localStorage.clear();
  startServer();
  server.alerts = [alertWith(size, [], { name: "Raid" })];
  server.widgets = [];
});
afterEach(() => { clearToast(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); });

const addButton = () => document.querySelector<HTMLButtonElement>("[data-scene-add]")!;
const dialog = () => screen.queryByRole("dialog");
const inDialog = () => within(screen.getByRole("dialog"));
const search = () => inDialog().getByRole("searchbox") as HTMLInputElement;
const kind = (id: string) => document.querySelector<HTMLButtonElement>(`dialog [data-add-kind="${id}"]`)!;
const have = () => [...document.querySelectorAll<HTMLButtonElement>("dialog .scene-add-have [data-item]")]
  .map((item) => item.querySelector("strong")!.textContent);
const posts = () => server.sent.filter(({ method, path }) => method === "POST" && path === "/widgets");
const toast = () => document.querySelector("[data-toast]")!;
const problem = () => document.querySelector("dialog [data-add-problem]");
const nameField = () => document.querySelector<HTMLInputElement>("[data-scene-content] [data-widget-name]");

async function open(sceneKey = "main") {
  const view = await openScene(sceneKey);
  fireEvent.click(addButton());
  return view;
}
/** Hält die Anlage an, bis der Test sie freigibt. */
function holdWrites(): () => Promise<void> {
  let release!: () => void;
  server.gate = new Promise((resolve) => { release = resolve; });
  return async () => { await act(async () => { release(); await server.gate; }); server.gate = null; };
}
const create = async (id: string) => {
  fireEvent.click(kind(id));
  await waitFor(() => expect(dialog()).toBeNull());
};

describe("Neu anlegen", () => {
  it("bietet je Art einen Eintrag mit einem Satz, der Satz zu Alerts bleibt", async () => {
    await open();
    const group = inDialog().getByRole("group", { name: "Widgets neu anlegen" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Text und BildText oder Bild an festem Platz", "Hot WordsDie häufigsten Wörter im Chat", "Fremde SeiteSeite eines anderen Dienstes"]);
    expect(screen.getByRole("dialog")).toHaveTextContent("Neue Alerts legst du unter „Alerts“ an.");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Neue Widgets legst du unter");
  });

  it("legt sofort an, nimmt es nur in den Entwurf, wählt es und setzt den Fokus ins Namensfeld", async () => {
    await open();
    await create("text_image");
    expect(posts().map(({ body }) => body)).toEqual([{ kind: "text_image", name: "Text und Bild" }]);
    const added = server.widgets.at(-1)!;
    await waitFor(() => expect(row(`widget:${String(added.id)}`)).toHaveAttribute("aria-current", "true"));
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(nameField()).toHaveValue("Text und Bild");
    expect(screen.getByRole("button", { name: /^Name, Format, Zeitplan/u })).toHaveAttribute("aria-expanded", "true");
    expect(toast()).toHaveTextContent("„Text und Bild“ angelegt. In der Szene gilt es erst mit „Speichern“.");
    // Nichts ist in einer Szene, bis gespeichert ist, und gefragt wird nicht.
    expect(contents()).toEqual([]);
    expect(added.places).toEqual([]);
    expect(confirmLive).not.toHaveBeenCalled();
    await save();
    expect(contents()[0]!.widgets).toEqual([expect.objectContaining({ id: added.id, placed: true, shown: "auto" })]);
  });

  it.each([["hot_words", "Hot Words"], ["web_page", "Fremde Seite"]])("setzt bei %s den Fokus ins erste Inhaltsfeld", async (id, label) => {
    await open();
    await create(id);
    await waitFor(() => expect(document.querySelector("[data-scene-content]")).toContainElement(document.activeElement as HTMLElement));
    expect(document.activeElement!.tagName).toBe("INPUT");
    expect(nameField()).toHaveValue(label);
    expect(nameField()).toHaveFocus();
  });

  it("nimmt den ersten freien Namen", async () => {
    server.widgets = [widget(elsewhere, { id: 3, kind: "text_image", name: "Text und Bild" })];
    await open();
    await create("text_image");
    expect(posts()[0]!.body.name).toBe("Text und Bild 2");
  });

  it("zeigt die Zeile bei gefilterter Liste und klappt eingeklappte Einstellungen auf", async () => {
    await openScene("main");
    fireEvent.change(screen.getByRole("searchbox", { name: "Platzierungen suchen" }), { target: { value: "Raid" } });
    fireEvent.click(screen.getByRole("button", { name: "Einstellungen ein- und ausklappen" }));
    fireEvent.click(addButton());
    await create("text_image");
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(screen.getByRole("searchbox", { name: "Platzierungen suchen" })).toHaveValue("");
  });

  it("legt mit einem Doppelklick genau eines an", async () => {
    await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"), { detail: 1 });
    fireEvent.click(kind("text_image"), { detail: 2 });
    fireEvent.click(kind("web_page"), { detail: 1 });
    await release();
    await waitFor(() => expect(dialog()).toBeNull());
    expect(posts()).toHaveLength(1);
    expect(server.widgets).toHaveLength(1);
  });

  it("legt mit einer gehaltenen Eingabetaste nichts an", async () => {
    await open();
    kind("text_image").focus();
    // `false`: Der Browser macht daraus keinen Klick.
    expect(fireEvent.keyDown(kind("text_image"), { key: "Enter", repeat: true })).toBe(false);
  });

  it("ist währenddessen gesperrt, auch gegen Escape, ✕ und „Zurück“", async () => {
    server.widgets = [widget(elsewhere, { id: 3, name: "Wortliste", kind: "text_image" })];
    await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    expect(kind("text_image")).toHaveTextContent("Wird angelegt …");
    for (const item of screen.getByRole("dialog").querySelectorAll("[data-item]")) expect(item).toHaveAttribute("aria-disabled", "true");
    expect(search()).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("dialog").querySelector('[data-add-target="widget:3"]')!);
    fireEvent.keyDown(search(), { key: "Escape" });
    fireEvent.click(inDialog().getByRole("button", { name: "Schließen" }));
    fireEvent.pointerDown(screen.getByRole("dialog"));
    act(() => backStop()!());
    expect(dialog()).not.toBeNull();
    expect(backStop()).toBeDefined();
    expect(row("widget:3")).toBeNull();
    await release();
    await waitFor(() => expect(dialog()).toBeNull());
  });
});

describe("Ausgang unklar", () => {
  it.each([["keine Antwort", () => { throw new TypeError("offline"); }], ["ein 500", () => Response.json({ error: "internal" }, { status: 500 })]])(
    "übernimmt bei %s nichts von selbst und versucht es nicht noch einmal", async (_, answer) => {
      server.refuse = (call) => {
        if (call.path !== "/widgets") return null;
        // Nebenan entstand zur selben Zeit eines gleichen Namens.
        createWidget("text_image", "Text und Bild");
        return answer();
      };
      await open();
      fireEvent.change(search(), { target: { value: "text" } });
      fireEvent.click(inDialog().getByRole("button", { name: /^Alerts/u }));
      fireEvent.click(kind("text_image"));
      await waitFor(() => expect(problem()).toHaveTextContent(UNCLEAR));
      expect(problem()).toHaveAttribute("role", "alert");
      // Filter und Suche verstecken es nicht.
      expect(have()).toEqual(["Text und Bild"]);
      expect(search()).toHaveValue("");
      expect(posts()).toHaveLength(1);
      expect(saveButton()).toBeDisabled();
      expect(document.querySelectorAll('.scene-list-row[data-target-id^="widget:"]')).toHaveLength(0);
      expect(kind("text_image")).not.toHaveAttribute("aria-disabled");
      fireEvent.keyDown(search(), { key: "Escape" });
      fireEvent.click(addButton());
      expect(problem()).toBeNull();
    });

  it("meldet es auch, wenn die Szene inzwischen verlassen ist", async () => {
    server.refuse = (call) => { if (call.path === "/widgets") throw new TypeError("offline"); return null; };
    const view = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    view.show("irl");
    await release();
    await waitFor(() => expect(toast()).toHaveTextContent("Ob das Widget angelegt wurde, ist unklar."));
  });
});

describe("Keine Antwort", () => {
  afterEach(() => { vi.useRealTimers(); });
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("gilt nach 15 Sekunden als unklar, und eine späte Antwort legt nichts mehr in den Entwurf", async () => {
    await open();
    const release = holdWrites();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await pass(14_000);
    expect(problem()).toBeNull();
    expect(kind("text_image")).toHaveAttribute("aria-disabled", "true");
    await pass(1_500);
    await waitFor(() => expect(problem()).toHaveTextContent(UNCLEAR));
    expect(kind("text_image")).not.toHaveAttribute("aria-disabled");

    await release();
    expect(server.widgets).toHaveLength(1);
    expect(dialog()).not.toBeNull();
    expect(nameField()).toBeNull();
    expect(document.querySelector(".scene-list-row[data-target-id^=\"widget:\"]")).toBeNull();
    expect(posts()).toHaveLength(1);
  });

  it("gibt das Fenster auch frei, wenn das Neuladen ebenso ohne Antwort bleibt", async () => {
    await open();
    holdWrites();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    server.misread = (path) => path === "/widgets" ? new Promise<Response>(() => undefined) : null;
    await pass(15_000);
    await pass(3_000);
    await waitFor(() => expect(problem()).toHaveTextContent(UNCLEAR));
    expect(kind("text_image")).not.toHaveAttribute("aria-disabled");
  });
});

describe("Angelegt, aber das Neuladen hängt", () => {
  afterEach(() => { vi.useRealTimers(); });
  const never = () => new Promise<Response>(() => undefined);
  /** Ab dem Anlegen antwortet kein Abruf mehr. `answer` ersetzt die Antwort, angelegt ist es trotzdem. */
  function hangAfterCreate(answer?: (made: WidgetView) => Response): void {
    server.refuse = (call) => {
      if (call.path !== "/widgets") return null;
      server.misread = never;
      return answer ? answer(createWidget(String(call.body.kind), String(call.body.name))) : null;
    };
  }

  it("nimmt das Widget aus der Antwort, schließt sofort und lädt im Hintergrund nach", async () => {
    await open();
    hangAfterCreate();
    const reads = server.reads.length;
    await create("text_image");
    expect(toast()).toHaveTextContent("„Text und Bild“ angelegt.");
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(row(`widget:${String(server.widgets.at(-1)!.id)}`)).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(server.reads.slice(reads).filter((path) => path === "/widgets").length).toBeGreaterThan(1);
    expect(posts()).toHaveLength(1);
  });

  it("legt danach noch eines an, ohne auf das hängende Neuladen zu warten", async () => {
    await open();
    hangAfterCreate();
    await create("text_image");
    server.refuse = null;
    server.misread = null;
    fireEvent.click(addButton());
    await create("web_page");
    expect(posts()).toHaveLength(2);
    expect(document.querySelectorAll('.scene-list-row[data-target-id^="widget:"]')).toHaveLength(2);
  });

  it("verliert es nicht durch einen alten Abruf, der erst danach antwortet", async () => {
    const { client } = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    let answer!: (response: Response) => void;
    server.misread = (path) => path === "/widgets" ? new Promise<Response>((resolve) => { answer = resolve; }) : null;
    void act(() => { void client.invalidateQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    const late = answer;
    await release();
    await waitFor(() => expect(dialog()).toBeNull());
    await act(async () => { late(Response.json({ widgets: [] })); await new Promise((done) => { setTimeout(done, 30); }); });
    expect(row(`widget:${String(server.widgets.at(-1)!.id)}`)).not.toBeNull();
    expect(client.getQueryData<WidgetView[]>(keys.widgets("1234"))).toHaveLength(1);
    expect(saveButton()).toBeEnabled();
  });

  const partial: Array<[string, (made: WidgetView) => Response]> = [["leer", () => new Response("", { status: 201 })],
    ["unvollständig", ({ id, name }) => Response.json({ id, name }, { status: 201 })], ["kein JSON", () => new Response("<p>", { status: 201 })]];
  it.each(partial)("wartet nur kurz, wenn die Antwort %s ist, und meldet es nie als unklar", async (_, answer) => {
    await open();
    hangAfterCreate(answer);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await waitFor(() => expect(dialog()).toBeNull());
    expect(toast()).toHaveTextContent("„Text und Bild“ ist angelegt und steht unter „Widgets“. In die Szene kam es nicht.");
    expect(posts()).toHaveLength(1);
  });

  it.each(partial)("holt es aus der neu geladenen Liste, wenn die Antwort %s ist", async (_, answer) => {
    server.refuse = (call) => call.path === "/widgets" ? answer(createWidget(String(call.body.kind), String(call.body.name))) : null;
    await open();
    await create("text_image");
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(nameField()).toHaveValue("Text und Bild");
    expect(posts()).toHaveLength(1);
  });
});

describe("Abgelehnt", () => {
  it("öffnet nach einem Sprung von außen ohne die alte Meldung", async () => {
    server.widgets = [widget(elsewhere, { id: 3, name: "Zitat", kind: "text_image" })];
    server.refuse = (call) => call.path === "/widgets" ? Response.json({ error: "widget_limit" }, { status: 409 }) : null;
    const view = await open();
    fireEvent.click(kind("text_image"));
    await waitFor(() => expect(problem()).not.toBeNull());
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(dialog()).toBeNull();
    view.show("main", { id: 1, target: "widget:3" });
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(search()).toHaveValue("Zitat");
    expect(problem()).toBeNull();
  });

  it.each([["widget_limit", "text_image", `Mehr als ${String(WIDGET_LIMIT)} Widgets gehen nicht.`],
    ["widget_kind_taken", "hot_words", "Hot Words gibt es in diesem Kanal schon."],
    ["widget_kind_limit", "web_page", "Mehr als 10 Widgets „Fremde Seite“ gehen nicht."]])(
    "nennt bei %s den Grund im Fenster und lädt die Liste neu", async (code, id, text) => {
      server.refuse = (call) => call.path === "/widgets" ? Response.json({ error: code }, { status: 409 }) : null;
      await open();
      const reads = () => server.reads.filter((path) => path === "/widgets").length;
      const before = reads();
      fireEvent.click(kind(id));
      await waitFor(() => expect(problem()).toHaveTextContent(text));
      // Einmal für den freien Namen, einmal danach.
      expect(reads()).toBeGreaterThanOrEqual(before + 2);
      expect(toast()).not.toHaveTextContent(text);
      expect(saveButton()).toBeDisabled();
    });

  it("holt ein vorhandenes Hot Words, statt ein zweites anzulegen", async () => {
    server.widgets = [widget(elsewhere, { name: "Wortliste" })];
    await open();
    expect(kind("hot_words")).toHaveTextContent("Nur einmal, holt das vorhandene dazu");
    fireEvent.click(kind("hot_words"));
    await waitFor(() => expect(row("widget:7")).toHaveAttribute("aria-current", "true"));
    expect(posts()).toEqual([]);
  });

  it("sperrt Hot Words, das schon hier liegt, auch erst im Entwurf", async () => {
    server.widgets = [widget(elsewhere, { name: "Wortliste" })];
    await open();
    fireEvent.click(kind("hot_words"));
    fireEvent.click(addButton());
    expect(kind("hot_words")).toHaveAttribute("aria-disabled", "true");
    expect(kind("hot_words")).toHaveTextContent("Nur einmal, liegt schon hier");
    fireEvent.click(kind("hot_words"));
    expect(posts()).toEqual([]);
    fireEvent.keyDown(search(), { key: "Escape" });
    // Nach „Entfernen“ lässt es sich wieder holen.
    fireEvent.click(removeAt("widget:7"));
    fireEvent.click(addButton());
    expect(kind("hot_words")).not.toHaveAttribute("aria-disabled");
  });

  it("sperrt eine volle Art und an der Kanalgrenze alle, mit Grund", async () => {
    server.widgets = Array.from({ length: 10 }, (_, index) => widget(here, { id: index + 10, record_id: `t-${String(index)}`, kind: "text_image",
      name: `Banner ${String(index)}` }));
    await open();
    expect(kind("text_image")).toHaveAttribute("aria-disabled", "true");
    expect(kind("text_image")).toHaveTextContent("Mehr als 10 Widgets „Text und Bild“ gehen nicht.");
    expect(kind("web_page")).not.toHaveAttribute("aria-disabled");
  });

  it("sperrt an der Kanalgrenze jede Art", async () => {
    server.widgets = Array.from({ length: WIDGET_LIMIT }, (_, index) => widget(here, { id: index + 10, record_id: `t-${String(index)}`,
      kind: index % 2 ? "text_image" : "web_page", name: `Banner ${String(index)}` }));
    await open();
    expect(kind("hot_words")).toHaveTextContent(`Mehr als ${String(WIDGET_LIMIT)} Widgets gehen nicht.`);
    expect(kind("hot_words")).toHaveAttribute("aria-disabled", "true");
  });

  it("sperrt im gesperrten Editor mit Grund", async () => {
    await openScene("main");
    fireEvent.click(row("41")!);
    fireEvent.change(await screen.findByLabelText("Raid X %"), { target: { value: "11" } });
    fireEvent.keyDown(screen.getByLabelText("Raid X %"), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Gespeicherten Stand zeigen" }));
    fireEvent.click(addButton());
    expect(kind("text_image")).toHaveAttribute("aria-disabled", "true");
    expect(kind("text_image")).toHaveTextContent("Du siehst den gespeicherten Stand.");
    fireEvent.click(kind("text_image"));
    expect(posts()).toEqual([]);
  });
});

describe("Szene verlassen oder gesperrt", () => {
  it("nimmt es nicht in eine andere Szene und sagt, wo es steht", async () => {
    server.scenes = [scene(), irl()];
    const view = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    view.show("irl");
    await release();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ ist angelegt und steht unter „Widgets“. In die Szene kam es nicht."));
    expect(saveButton()).toBeDisabled();
    fireEvent.click(within(toast() as HTMLElement).getByRole("button", { name: "Zu „Widgets“" }));
    expect(server.widgetsOpened).toEqual([server.widgets.at(-1)!.id]);
    view.show("main");
    await reopened();
    expect(saveButton()).toBeDisabled();
  });

  it("lässt es in der Bibliothek, wenn der Editor inzwischen gesperrt ist, und sagt das", async () => {
    const { client } = await open();
    const release = holdWrites();
    fireEvent.click(kind("text_image"));
    server.misread = (path) => path === "/config" ? Response.json({ error: "internal" }, { status: 500 }) : null;
    await act(async () => { await client.invalidateQueries({ queryKey: keys.config("1234") }); });
    await release();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ ist angelegt, kam aber nicht in die Szene: "
      + "Der Editor ist gerade gesperrt. Es steht unter „Widgets“."));
    expect(dialog()).toBeNull();
    expect(saveButton()).toBeDisabled();
  });
});

describe("Verwerfen", () => {
  it("meldet einmal, dass das Widget unter „Widgets“ bleibt, mit Weg dorthin", async () => {
    await open();
    await create("text_image");
    const added = server.widgets.at(-1)!;
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ bleibt unter „Widgets“."));
    expect(row(`widget:${String(added.id)}`)).toBeNull();
    expect(server.widgets).toHaveLength(1);
    fireEvent.click(within(toast() as HTMLElement).getByRole("button", { name: "Zu „Widgets“" }));
    expect(server.widgetsOpened).toEqual([added.id]);
    // Das Nächste, das verworfen wird, sagt davon nichts mehr.
    fireEvent.click(removeAt("41"));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    expect(toast()).not.toHaveTextContent("bleibt unter");
  });

  it("nennt mehrere zusammen", async () => {
    await open();
    await create("text_image");
    await waitFor(() => expect(nameField()).toHaveFocus());
    fireEvent.click(addButton());
    await create("web_page");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    await waitFor(() => expect(toast()).toHaveTextContent("„Text und Bild“ und „Fremde Seite“ bleiben unter „Widgets“."));
  });

  it("sagt nach dem Speichern nichts mehr dazu", async () => {
    await open();
    await create("text_image");
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await save();
    clearToast();
    fireEvent.click(removeAt("41"));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    discard();
    expect(toast()).not.toHaveTextContent("bleibt unter");
  });
});

describe("Suche und Tastatur", () => {
  it("filtert auch die Arten und sagt beide Zahlen", async () => {
    server.widgets = [widget(elsewhere, { id: 3, name: "Seitenleiste", kind: "text_image" })];
    await open();
    fireEvent.change(search(), { target: { value: "seite" } });
    expect(kind("web_page")).not.toBeNull();
    expect(kind("text_image")).toBeNull();
    expect(document.querySelector("[data-add-count]")).toHaveTextContent("1 Treffer, 1 unter „Neu anlegen“");
    fireEvent.change(search(), { target: { value: "xyz" } });
    expect(screen.getByRole("dialog").querySelector(".scene-add-new")).toHaveTextContent("Nichts gefunden.");
  });

  it("legt mit Eingabe im Suchfeld nichts an, mit den Pfeilen kommt man zur Art", async () => {
    await open();
    fireEvent.change(search(), { target: { value: "fremde" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(posts()).toEqual([]);
    expect(dialog()).not.toBeNull();
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(kind("web_page")).toHaveFocus();
  });
});
