import type { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { DEFAULT_WIDGET_PLACE, type WidgetView } from "../../src/shared/widgets";
import { alertWith, contents, discard, drag, holdQuestion, irl, openScene, reopened, row, save, saveButton, saveState, scene, server, startServer, target,
  widget } from "./scene-editor-utils";
import { pickFormat } from "./scene-test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) =>
  (await import("./live-ask-mock")).mockLiveAsk(await importOriginal()));

// Was nebenan geschieht, während hier ein Entwurf offen ist.

const frame = { w: 800, h: 400, x: 10, y: 20, sw: 40 };
const inMain = { overlay: "main", place: { x: 10, y: 20, sw: 20 } };
const inIrl = { overlay: "irl", place: { x: 50, y: 60, sw: 30 } };

beforeEach(startServer);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const eye = (id: string) => row(id)!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
const away = (id: string) => document.querySelector<HTMLElement>(`[data-away-id="${id}"]`);
const button = (name: string) => screen.getByRole("button", { name });
const notice = () => document.querySelector<HTMLElement>("[data-scene-conflicts]");
const lines = () => within(notice()!).getAllByRole("listitem").map(({ textContent }) => textContent);
const clean = () => { expect(saveButton()).not.toBeVisible(); expect(saveState()).toBe("Alle Änderungen gespeichert"); };
const takeOut = (id: string, name: string) => { fireEvent.click(row(id)!); fireEvent.click(button(`Herausnehmen: ${name}`)); };
async function refetch(client: QueryClient): Promise<void> {
  await act(async () => { await Promise.all([keys.alerts("1234"), keys.widgets("1234"), keys.overlays("1234"), keys.topfi("1234")]
    .map((queryKey) => client.invalidateQueries({ queryKey, exact: true }))); });
  await act(() => new Promise((done) => setTimeout(done, 30)));
}

/** Je Art: hier ändern, nebenan ändern, was der Hinweis sagt, und was mit „Meine Werte behalten“ hinausgeht. */
const cases = [
  { what: "ein Alert", change: () => drag("41", [50, 0]), id: "41",
    elsewhere: (x: number) => { server.alerts = [alertWith({ ...frame, x }, [], { revision: x })]; },
    line: (x: number) => `Raid liegt nebenan bei X ${x}`,
    body: (x: number) => ({ alerts: [{ id: 41, record_id: "scene-alert-record", x: { from: x, to: 15 } }] }),
    shown: () => target("41")!.style.left, mine: "15%", theirs: (x: number) => `${x}%` },
  { what: "ein Widget", change: () => drag("widget:7", [50, 0]), id: "widget:7",
    elsewhere: (x: number) => { server.widgets = [widget([{ overlay: "main", place: { x, y: 20, sw: 20 } }, inIrl], { revision: x })]; },
    line: (x: number) => `Wortliste liegt nebenan bei X ${x}`,
    body: (x: number) => ({ widgets: [{ id: 7, record_id: "record-a", x: { from: x, to: 15 } }] }),
    shown: () => target("widget:7")!.style.left, mine: "15%", theirs: (x: number) => `${x}%` },
  { what: "Topfi", change: () => drag("topfi", [50, 0]), id: "topfi",
    elsewhere: (x: number) => { server.topfi = { scene_place: { x, y: 30, sw: 20 } }; },
    line: (x: number) => `Topfi liegt nebenan bei X ${x}`,
    body: (x: number) => ({ topfi: { x: { from: x, to: 65 } } }),
    shown: () => target("topfi")!.style.left, mine: "65%", theirs: (x: number) => `${x}%` },
  { what: "die Größe", change: () => pickFormat("9:16"), id: null,
    elsewhere: (x: number) => { server.mainSize = { w: x * 20, h: 720 }; },
    line: (x: number) => `Größe nebenan ${x * 20} × 720`,
    body: (x: number) => ({ size: { from: { w: x * 20, h: 720 }, to: { w: 1080, h: 1920 } } }),
    shown: () => document.querySelector<HTMLElement>("[data-scene-stage]")!.style.aspectRatio, mine: "1080 / 1920",
    theirs: (x: number) => `${x * 20} / 720` }
];

describe.each(cases)("Hier und nebenan geändert: $what", ({ change, elsewhere, line, body, shown, mine, theirs, id }) => {
  async function collide() {
    const view = await openScene("main");
    change();
    elsewhere(70);
    await save();
    return view;
  }

  it("speichert ohne Entscheidung nichts und nennt den fremden Wert", async () => {
    await collide();
    expect(lines()).toEqual([line(70)]);
    expect(shown()).toBe(mine);
    if (id) expect(row(id)).toHaveTextContent("nebenan geändert");
    await waitFor(() => expect(saveButton()).toBeDisabled());
    const sent = server.sent.length;
    fireEvent.click(saveButton());
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(server.sent).toHaveLength(sent);
  });

  it("speichert „Meine Werte behalten“ gegen genau den gezeigten Stand", async () => {
    await collide();
    fireEvent.click(button("Meine Werte behalten"));
    expect(notice()).toBeNull();
    expect(shown()).toBe(mine);
    await save();
    expect(contents()[1]).toEqual(body(70));
    clean();
  });

  it("übernimmt mit „Stand von nebenan übernehmen“ den fremden Wert", async () => {
    await collide();
    fireEvent.click(button("Stand von nebenan übernehmen"));
    expect(notice()).toBeNull();
    expect(shown()).toBe(theirs(70));
    await waitFor(clean);
    expect(server.sent).toHaveLength(1);
  });

  it("zeigt eine weitere Änderung vor der Entscheidung und lehnt eine danach wieder ab", async () => {
    const { client } = await collide();
    elsewhere(75);
    await refetch(client);
    await act(async () => { await client.invalidateQueries({ queryKey: keys.config("1234") }); });
    await waitFor(() => expect(lines()).toEqual([line(75)]));
    fireEvent.click(button("Meine Werte behalten"));
    elsewhere(80);
    await save();
    expect(contents()[1]).toEqual(body(75));
    expect(lines()).toEqual([line(80)]);
  });
});

describe("Konflikte", () => {
  it("nennt alles in einem Hinweis und entscheidet es zusammen; der Rest des Entwurfs bleibt", async () => {
    await openScene("main");
    for (const { change, elsewhere } of cases) { change(); elsewhere(70); }
    fireEvent.click(eye("widget:7"));
    await save();
    expect(lines()).toEqual([cases[3]!, cases[0]!, cases[1]!, cases[2]!].map(({ line }) => line(70)));
    fireEvent.click(button("Stand von nebenan übernehmen"));
    await save();
    expect(contents()[1]).toEqual({ widgets: [{ id: 7, record_id: "record-a", shown: false }] });
    clean();
  });

  it("nennt an der strittigen Zeile weiter, was das Auge zeigt", async () => {
    await openScene("main");
    drag("41", [50, 0]);
    fireEvent.click(eye("41"));
    server.alerts = [alertWith({ ...frame, x: 70 }, [], { revision: 9 })];
    await save();
    expect(row("41")).toHaveAccessibleName("Raid, nebenan geändert, aus, dann nirgends zu sehen");
  });

  it("kennt keinen, wenn nebenan nur ein anderes Feld geändert ist", async () => {
    await openScene("main");
    drag("41", [50, 0]);
    server.alerts = [alertWith({ ...frame, y: 60 }, [], { revision: 9 })];
    await save();
    expect(notice()).toBeNull();
    expect(server.alerts[0]!.doc.frame).toMatchObject({ x: 15, y: 60 });
    clean();
  });

  it("gibt den Fokus nach der Entscheidung an die gewählte Zeile und zeigt beim gespeicherten Stand weiter, worum es geht", async () => {
    await openScene("main");
    drag("41", [50, 0]);
    server.alerts = [alertWith({ ...frame, x: 70 }, [], { revision: 9 })];
    await save();
    fireEvent.click(button("Gespeicherten Stand zeigen"));
    expect(target("41")).toHaveStyle({ left: "70%" });
    const keep = button("Meine Werte behalten");
    keep.focus();
    fireEvent.click(keep);
    expect(target("41")).toHaveStyle({ left: "15%" });
    await waitFor(() => expect(document.querySelector(".scene-list-row[aria-current]")).toHaveFocus());
  });
});

describe("Topfi ist inzwischen woanders", () => {
  const three = (key: string) => [scene({ topfi: key === "main" }), irl({ topfi: key === "irl" }),
    irl({ key: "pause", record_id: "rec-pause", name: "Pause", topfi: key === "pause" })];

  it("sperrt das Speichern sofort und zieht ihn erst nach der Entscheidung von dort hierher", async () => {
    server.scenes = three("main");
    const { client } = await openScene("irl");
    fireEvent.click(button("Hierher legen: Topfi"));
    server.scenes = three("pause");
    await refetch(client);
    expect(lines()).toEqual(["Topfi liegt jetzt in Pause"]);
    await waitFor(() => expect(saveButton()).toBeDisabled());
    fireEvent.click(button("Meine Werte behalten"));
    await save();
    expect(contents()).toEqual([{ topfi: { placed: true, from: "pause" } }]);
    expect(server.scenes.map(({ topfi }) => topfi)).toEqual([false, true, false]);
  });

  it("schickt auch dann nichts, wenn er umzieht, während die Rückfrage zum Speichern offen ist", async () => {
    server.scenes = three("main");
    const { client } = await openScene("irl");
    fireEvent.click(button("Hierher legen: Topfi"));
    const answer = holdQuestion();
    fireEvent.click(saveButton());
    server.scenes = three("pause");
    await refetch(client);
    await act(async () => { answer(true); });
    await act(() => new Promise((done) => setTimeout(done, 30)));
    expect(server.sent).toEqual([]);
    expect(lines()).toEqual(["Topfi liegt jetzt in Pause"]);
  });

  it("lässt ihn dort, wenn der Stand von nebenan gilt", async () => {
    server.scenes = three("main");
    await openScene("irl");
    fireEvent.click(button("Hierher legen: Topfi"));
    server.scenes = three("pause");
    await save();
    expect(lines()).toEqual(["Topfi liegt jetzt in Pause"]);
    fireEvent.click(button("Stand von nebenan übernehmen"));
    expect(away("topfi")).toHaveTextContent("liegt in „Pause“");
    await waitFor(clean);
  });

  it("fragt auch, wenn er hier nur verschoben war", async () => {
    server.scenes = three("irl");
    const { client } = await openScene("irl");
    await waitFor(() => expect(row("topfi")).not.toBeNull());
    drag("topfi", [50, 0]);
    server.scenes = three("pause");
    await refetch(client);
    expect(lines()).toEqual(["Topfi liegt jetzt in Pause"]);
    expect(away("topfi")).toHaveTextContent("nebenan geändert");
    fireEvent.click(button("Meine Werte behalten"));
    await save();
    expect(contents()).toEqual([{ topfi: { placed: true, from: "pause", x: { from: 60, to: 65 } } }]);
  });
});

describe("Entfernt und wieder hinzugefügt", () => {
  it("schickt nur das Entfernen; Auge und Platz sind mit „Hinzufügen“ wieder da", async () => {
    await openScene("main");
    drag("41", [50, 0]);
    fireEvent.click(eye("41"));
    takeOut("41", "Raid");
    fireEvent.click(button("Hinzufügen: Raid"));
    expect(target("41")).toHaveStyle({ left: "15%" });
    expect(eye("41")).toHaveAttribute("aria-pressed", "false");
    takeOut("41", "Raid");
    await save();
    expect(contents()).toEqual([{ alerts: [{ id: 41, record_id: "scene-alert-record", placed: false }] }]);
    // Mit dem Speichern endet, was geruht hat.
    fireEvent.click(button("Hinzufügen: Raid"));
    expect(eye("41")).toHaveAttribute("aria-pressed", "true");
  });

  it("lässt ruhen, was nur im Entwurf hinzugefügt war, bis die Szene verlassen ist", async () => {
    server.widgets = [widget([inMain])];
    const { show } = await openScene("irl");
    const x = DEFAULT_WIDGET_PLACE.x + 5;
    const add = () => fireEvent.click(button("Hinzufügen: Wortliste"));
    add();
    drag("widget:7", [50, 0]);
    fireEvent.click(eye("widget:7"));
    takeOut("widget:7", "Wortliste");
    await waitFor(clean);
    add();
    expect(target("widget:7")).toHaveStyle({ left: `${x}%` });
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "false");
    takeOut("widget:7", "Wortliste");
    await waitFor(clean);
    show("main");
    await waitFor(() => expect(row("widget:7")).not.toBeNull());
    show("irl");
    await waitFor(() => expect(away("widget:7")).not.toBeNull());
    add();
    expect(target("widget:7")).toHaveStyle({ left: `${DEFAULT_WIDGET_PLACE.x}%` });
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
    discard();
  });

  it.each([
    ["Alert", "41", "Raid", () => { server.alerts = [{ ...alertWith(frame), places: [], revision: 9 }]; }],
    ["Widget", "widget:7", "Wortliste", () => { server.widgets = [widget([inIrl], { revision: 9 })]; }]
  ])("bringt Auge und Platz zurück, auch wenn dasselbe %s nebenan entfernt wurde", async (_, id, name, elsewhere) => {
    const { client } = await openScene("main");
    drag(id, [50, 0]);
    fireEvent.click(eye(id));
    takeOut(id, name);
    elsewhere();
    await refetch(client);
    // Das Ziel ist erreicht, mehr ist nicht zu speichern.
    await waitFor(clean);
    expect(away(id)).not.toHaveTextContent("nebenan entfernt");
    fireEvent.click(button(`Hinzufügen: ${name}`));
    expect(target(id)).toHaveStyle({ left: "15%" });
    expect(eye(id)).toHaveAttribute("aria-pressed", "false");
    await save();
    const { alerts, widgets } = contents()[0]!;
    expect((alerts ?? widgets)![0]).toMatchObject({ placed: true, x: { from: 10, to: 15 }, [alerts ? "on" : "shown"]: false });
  });

  it("behält ein nebenan entferntes Widget mit seiner Änderung und bietet beide Wege", async () => {
    const { client } = await openScene("main");
    drag("widget:7", [50, 0]);
    server.widgets = [widget([inIrl], { revision: 9 })];
    await refetch(client);
    expect(away("widget:7")).toHaveAccessibleName("Wortliste, nicht in dieser Szene, nebenan entfernt, deine Änderung ist nicht gespeichert");
    expect(button("Änderung verwerfen: Wortliste")).toHaveTextContent("Änderung verwerfen");
    await save();
    expect(screen.getByText("„Wortliste“ liegt nicht mehr in dieser Szene. Nichts ist gespeichert. " +
      "Füge es wieder hinzu oder verwirf die Änderung.")).toBeInTheDocument();
    fireEvent.click(button("Wieder hinzufügen: Wortliste"));
    expect(target("widget:7")).toHaveStyle({ left: "15%" });
    fireEvent.click(button("Herausnehmen: Wortliste"));
    await waitFor(clean);
  });

  it("verwirft die Änderung an einem nebenan entfernten Widget", async () => {
    const { client } = await openScene("main");
    drag("widget:7", [50, 0]);
    server.widgets = [widget([inIrl], { revision: 9 })];
    await refetch(client);
    fireEvent.click(button("Änderung verwerfen: Wortliste"));
    expect(away("widget:7")).toHaveFocus();
    await waitFor(clean);
    fireEvent.click(button("Hinzufügen: Wortliste"));
    expect(target("widget:7")).toHaveStyle({ left: `${DEFAULT_WIDGET_PLACE.x}%` });
  });
});

describe("Ein hinzugefügtes Widget bleibt aus", () => {
  const empty: Partial<WidgetView> = { kind: "text_image", name: "Zitat", settings: { items: [] }, shown_in: [] };
  const text = "„Zitat“ ist aus geblieben: Noch kein Eintrag.";

  it("zeigt es schon im Entwurf aus und sagt nach dem Speichern den Grund; alles andere gilt", async () => {
    server.widgets = [widget([], empty)];
    await openScene("main");
    fireEvent.click(button("Hinzufügen: Zitat"));
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "false");
    drag("41", [50, 0]);
    await save();
    expect(contents()[0]!.widgets).toEqual([{ id: 7, record_id: "record-a", placed: true, shown: "auto" }]);
    expect(screen.getByText(`Szene gespeichert. ${text}`)).toBeInTheDocument();
    expect(server.alerts[0]!.doc.frame!.x).toBe(15);
    clean();
  });

  it("sagt nichts dazu, wenn es ausdrücklich aus sein soll oder an ist", async () => {
    server.widgets = [widget([])];
    await openScene("main");
    fireEvent.click(button("Hinzufügen: Wortliste"));
    await save();
    expect(screen.getByText("Szene gespeichert.")).toBeInTheDocument();
    expect(eye("widget:7")).toHaveAttribute("aria-pressed", "true");
  });

  it("richtet sich nach dem geladenen Stand, nicht nach der Antwort", async () => {
    server.widgets = [widget([])];
    await openScene("main");
    fireEvent.click(button("Hinzufügen: Wortliste"));
    // Eine Wiederholung nennt nichts, auch wenn es beim ersten Mal aus geblieben ist.
    server.refuse = () => {
      server.widgets = [widget([inMain], { chat: "no_slot", shown_in: [] })];
      return Response.json({ not_shown: [] });
    };
    await save();
    expect(screen.getByText(/^Szene gespeichert\. „Wortliste“ ist aus geblieben: .+/u)).toBeInTheDocument();
  });

  it("sagt es auch, wenn die Antwort verloren ging, aber alles gespeichert ist", async () => {
    server.widgets = [widget([], empty)];
    await openScene("main");
    fireEvent.click(button("Hinzufügen: Zitat"));
    server.refuse = () => {
      server.widgets = [widget([{ overlay: "main", place: DEFAULT_WIDGET_PLACE }], empty)];
      throw new TypeError("Failed to fetch");
    };
    fireEvent.click(saveButton());
    expect(await screen.findByText(`Szene gespeichert. ${text}`)).toBeInTheDocument();
    await reopened();
    clean();
  });
});
