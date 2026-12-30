import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { getDraftSnapshot } from "../../src/dashboard/shell/drafts";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { toast } from "../../src/dashboard/shell/toast";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings, textImageAt, textImageSize } from "../../src/shared/text-image";
import * as widgetRender from "../../src/shared/widget-render";
import type { WidgetView } from "../../src/shared/widgets";
import { openScene as openEditor, openView } from "./navigation";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

vi.mock("../../src/shared/widget-render", { spy: true });

const place = { x: 10, y: 20, sw: 20 };
const inMain = (wanted: WidgetView["place"]) => [{ overlay: "main", place: wanted }];
const conflictText = "Diese Platzierung wurde inzwischen geändert – neu geladen.";

function widget(patch: Partial<WidgetView> = {}): WidgetView {
  return { id: 7, record_id: "record-a", revision: 3, kind: "hot_words", name: "Wortliste",
    settings: { ...defaultHotWordsSettings() }, place, live: null, chat: "ok", overlay_outdated: false, places: inMain(patch.place ?? place), shown_in: ["main"], ...patch };
}

interface Sent { method: string; path: string; body: Record<string, unknown> }

/** Der Kanal, wie ihn der Server kennt. `refuse` lehnt den nächsten Schreibaufruf ab. */
let stored: WidgetView[];
let refuse: (() => Response | null) | null;
let isListFailing: boolean;
/** Hält die Szenengröße auf; die Antwort steht erst danach fest. */
let configGate: Promise<void> | null;
let isConfigFailing: boolean;
let liveSince: number | null;
let media: unknown[];
let sent: Sent[];
let topfi: { scene_place: { x: number; y: number; sw: number } };
let alert: ReturnType<typeof sceneAlert>;

function answerWrite({ path, body }: Sent): Response {
  const special = refuse?.();
  if (special) return special;
  if (path === "/topfi") {
    topfi = { ...topfi, scene_place: { ...topfi.scene_place, ...body.scene_place as object } };
    return Response.json(topfi);
  }
  if (path === "/alerts/places") {
    const [{ x, y, sw }] = body.alerts as [WidgetView["place"]];
    const frame = { w: 1920, h: 1080, x, y, sw };
    alert = { ...alert, doc: { ...alert.doc, frame }, revision: alert.revision + 1 };
    return Response.json({ alerts: [{ id: alert.id, record_id: alert.record_id, revision: alert.revision, frame,
      places: [{ overlay: "main", on: true, place: { x, y, sw } }] }] });
  }
  const found = stored.find(({ id }) => path === `/widgets/${String(id)}`);
  if (!found) return Response.json({ error: "widget_not_found" }, { status: 404 });
  if (body.expected_revision !== found.revision) return Response.json({ error: "revision_conflict" }, { status: 409 });
  if (body.expected_record_id !== found.record_id) return Response.json({ error: "record_identity_conflict" }, { status: 409 });
  const { name = found.name, settings = found.settings, place: wanted = found.place } = body as Partial<WidgetView>;
  const saved = { ...found, name, settings, place: wanted, places: inMain(wanted), revision: found.revision + 1 };
  stored = stored.map((item) => item === found ? saved : item);
  return Response.json(saved);
}

beforeEach(() => {
  stored = [widget()];
  refuse = null;
  isListFailing = false;
  configGate = null;
  isConfigFailing = false;
  liveSince = null;
  media = [];
  sent = [];
  topfi = { scene_place: { x: 60, y: 30, sw: 20 } };
  alert = sceneAlert();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input), "https://alertwerk.test").pathname.replace(/^\/api\/c\/1234/u, "");
    const method = init.method ?? "GET";
    if (method !== "GET") {
      const call = { method, path, body: init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} };
      sent.push(call);
      return answerWrite(call);
    }
    switch (path) {
      case "/api/channels": return Response.json({ user_id: "1234", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }] });
      case "/widgets": return isListFailing ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ widgets: stored });
      case "/alerts": return Response.json({ alerts: [alert] });
      case "/config": await configGate; return isConfigFailing ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ config: { alert_box: { preset: "16:9", w: 1920, h: 1080 } }, block_terms: [], revision: 1 });
      case "/topfi": return Response.json(topfi);
      case "/status": return Response.json({ configured: {}, unconfigured: [], live_since: liveSince });
      case "/rules": return Response.json({ rules: [] });
      case "/media": return Response.json({ media });
      default: return Response.json({});
    }
  }));
  // 1000 × 500: ein Pixel sind 0,1 % der Breite und 0,2 % der Höhe. Der Rahmen eines Widgets ist 280 px breit.
  const rect = (width: number, height: number) => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height,
    toJSON: () => ({}) });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.matches("[data-scene-stage]") ? rect(1000, 500) : this.matches(".scene-widget") ? rect(280, 280) : rect(0, 0);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const target = (id: string) => document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${id}"]`);
const frame = () => target("widget:7")!;
const row = (id: string) => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${id}"]`)!;
const rowNames = () => [...document.querySelectorAll(".scene-list-row strong")].map((name) => name.textContent);
const puts = () => sent.filter(({ method }) => method === "PUT");
const toSend = (wanted: object, expected = {}) => ({ method: "PUT", path: "/widgets/7",
  body: { overlay: "main", place: wanted, expected_revision: 3, expected_record_id: "record-a", ...expected } });

function pointer(type: string, element: HTMLElement, clientX: number, clientY: number, altKey = false): void {
  const event = new window.Event(type, { bubbles: true });
  Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: clientX }, clientY: { value: clientY }, altKey: { value: altKey } });
  act(() => { element.dispatchEvent(event as unknown as Event); });
}
/** Ohne Einrasten (Alt), damit die Zahlen stimmen. */
function drag(element: HTMLElement, [dx, dy]: [number, number], end = "pointerup"): void {
  pointer("pointerdown", element, 200, 200);
  pointer("pointermove", element, 200 + dx, 200 + dy, true);
  if (end) pointer(end, element, 200 + dx, 200 + dy, true);
}
async function type(label: string, value: string): Promise<void> {
  fireEvent.click(row("widget:7"));
  const input = await screen.findByLabelText<HTMLInputElement>(label);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

async function openScene() {
  window.history.replaceState(null, "", "#szenen/main");
  const view = renderDashboard(<SettingsPage channelId="1234" />);
  await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
  return view;
}
async function openWithWidget() {
  const view = await openScene();
  await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
  return view;
}

describe("Widgets in der Szene", () => {
  it("stehen in der Liste vor Topfi und den Alerts und auf der Bühne unter den Alerts", async () => {
    await openWithWidget();
    expect(rowNames()).toEqual(["Wortliste", "Topfi", "Raid"]);
    expect(row("41")).toHaveAttribute("aria-current", "true");
    expect(frame()).toHaveAccessibleName("Wortliste in der Szene");
    expect(frame()).toHaveStyle({ left: "10%", top: "20%", width: "20%", zIndex: "0" });
    expect(frame()).toHaveTextContent("vielleicht");
    fireEvent.click(frame());
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
  });

  it("ändern ohne Widget nichts", async () => {
    stored = [];
    await openScene();
    expect(rowNames()).toEqual(["Topfi", "Raid"]);
    expect(document.querySelector(".scene-widget")).toBeNull();
    expect(document.querySelector(".scene-placement-status")).toHaveTextContent("Alle Szenenplatzierungen geladen.");
  });

  it("lassen eine Art weg, die diese Fassung nicht kennt", async () => {
    stored = [widget({ id: 8, record_id: "record-b", kind: "later", name: "Später" }), widget()];
    await openWithWidget();
    expect(rowNames()).toEqual(["Wortliste", "Topfi", "Raid"]);
  });

  it("sperren Alerts und Topfi nicht, wenn nur ihre Abfrage scheitert", async () => {
    isListFailing = true;
    await openScene();
    const status = document.querySelector<HTMLElement>(".scene-placement-status")!;
    await waitFor(() => expect(status).toHaveTextContent("Widgets konnten nicht geladen werden."));
    drag(target("41")!, [100, 0]);
    await waitFor(() => expect(puts().map(({ path }) => path)).toEqual(["/alerts/places"]));
    drag(target("topfi")!, [50, 0]);
    await waitFor(() => expect(puts().map(({ path }) => path)).toEqual(["/alerts/places", "/topfi"]));

    isListFailing = false;
    fireEvent.click(within(status).getByRole("button", { name: "Erneut laden" }));
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    expect(status).toHaveTextContent("Alle Szenenplatzierungen geladen.");
  });
});

describe("Platzieren", () => {
  it("durch Ziehen sendet nur den Platz und den erwarteten Stand", async () => {
    await openWithWidget();
    drag(frame(), [50, 10], "");
    expect(frame()).toHaveStyle({ left: "15%", top: "22%" });
    pointer("pointerup", frame(), 250, 210, true);
    await waitFor(() => expect(puts()).toEqual([toSend({ x: 15, y: 22, sw: 20 })]));
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    expect(frame()).toHaveStyle({ left: "15%", top: "22%" });
    // Die nächste Geste geht vom gespeicherten Stand aus.
    drag(frame(), [50, 0]);
    await waitFor(() => expect(puts()[1]).toEqual(toSend({ x: 20, y: 22, sw: 20 }, { expected_revision: 4 })));
  });

  it("durch Skalieren behält das Seitenverhältnis der Art", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    drag(within(frame()).getByRole("button", { name: "Wortliste skalieren se" }), [100, 0]);
    await waitFor(() => expect(puts()).toEqual([toSend({ x: 10, y: 20, sw: 30 })]));
    expect(frame().style.aspectRatio).toBe("1 / 1");
  });

  it("durch eine Tastenfolge ist eine Änderung", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    fireEvent.keyDown(frame(), { key: "ArrowRight" });
    fireEvent.keyDown(frame(), { key: "ArrowRight" });
    fireEvent.keyDown(frame(), { key: "ArrowUp", shiftKey: true });
    expect(frame()).toHaveStyle({ left: "11%", top: "15%" });
    await waitFor(() => expect(puts()).toEqual([toSend({ x: 11, y: 15, sw: 20 })]));
  });

  it.each([
    ["Wortliste X %", "12.5", { x: 12.5, y: 20, sw: 20 }], ["Wortliste Y %", "-90", { x: 10, y: -50, sw: 20 }],
    ["Wortliste X %", "400", { x: 150, y: 20, sw: 20 }], ["Wortliste Breite %", "0", { x: 10, y: 20, sw: 1 }],
    ["Wortliste Breite %", "151", { x: 10, y: 20, sw: 150 }]
  ])("über %s mit %s bleibt in den Grenzen", async (label, value, wanted) => {
    await openWithWidget();
    await type(label, value);
    await waitFor(() => expect(puts()).toEqual([toSend(wanted)]));
  });

  it("sendet den Stand vom Beginn der Geste, auch wenn währenddessen ein neuer geladen wird", async () => {
    const { client } = await openWithWidget();
    drag(frame(), [50, 0], "");
    stored = [widget({ revision: 4, place: { x: 70, y: 20, sw: 20 } })];
    await act(async () => { await client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(screen.getByLabelText("Wortliste X %")).toHaveValue(70));
    pointer("pointerup", frame(), 250, 200, true);
    await waitFor(() => expect(puts()).toEqual([toSend({ x: 15, y: 20, sw: 20 })]));
    await screen.findByText(conflictText);
    await waitFor(() => expect(frame()).toHaveStyle({ left: "70%" }));
  });

  it("behält den gespeicherten Platz, wenn nur das Nachladen danach scheitert", async () => {
    await openWithWidget();
    refuse = () => { isListFailing = true; return null; };
    drag(frame(), [50, 0]);
    await waitFor(() => expect(stored[0]!.revision).toBe(4));
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    expect(frame()).toHaveStyle({ left: "15%" });
  });

  it("schreibt nichts, wenn der Zug abgebrochen wird oder der Platz gleich bleibt", async () => {
    await openWithWidget();
    drag(frame(), [50, 0], "pointercancel");
    expect(frame()).toHaveStyle({ left: "10%", top: "20%" });
    await type("Wortliste X %", "10");
    expect(sent).toEqual([]);
  });

  it("fragt bei laufendem Stream einmal; Abbrechen springt zurück", async () => {
    liveSince = Date.now() - 60_000;
    await openWithWidget();
    await screen.findAllByText(/live/iu);
    await type("Wortliste X %", "30");
    fireEvent.click(await screen.findByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(frame()).toHaveStyle({ left: "10%" }));
    expect(sent).toEqual([]);

    await type("Wortliste X %", "30");
    expect(frame()).toHaveStyle({ left: "30%" });
    fireEvent.click(await screen.findByRole("button", { name: "Trotzdem speichern" }));
    await waitFor(() => expect(puts()).toEqual([toSend({ x: 30, y: 20, sw: 20 })]));
    expect(document.querySelector("[data-live-ask]")).not.toHaveAttribute("open");
  });

  it.each(["revision_conflict", "record_identity_conflict"])("lädt nach %s neu und lässt jeden Entwurf stehen", async (error) => {
    await openWithWidget();
    openView("Widgets");
    fireEvent.change(await screen.findByRole("textbox", { name: "Einträge" }), { target: { value: "7" } });
    openEditor();
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    fireEvent.change(document.querySelector("[data-scene-toolbar] .scene-box-settings select")!, { target: { value: "9:16" } });
    expect([...getDraftSnapshot()].filter(([, { dirty }]) => dirty).map(([name]) => name).sort()).toEqual(["scene", "widgets"]);

    // Die Meldung mit „Neu laden“ verwürfe den Entwurf der Seite „Widgets“; sie darf auch nicht kurz erscheinen.
    const offer = vi.spyOn(toast, "sticky");
    stored = [widget({ revision: 5, place: { x: 40, y: 40, sw: 25 } })];
    refuse = () => { refuse = null; return Response.json({ error }, { status: 409 }); };
    await type("Wortliste X %", "30");
    await screen.findByText(conflictText);
    await waitFor(() => expect(frame()).toHaveStyle({ left: "40%", top: "40%", width: "25%" }));
    expect(offer).not.toHaveBeenCalled();
    expect([...getDraftSnapshot()].filter(([, { dirty }]) => dirty).map(([name]) => name).sort()).toEqual(["scene", "widgets"]);
    // Kein zweiter Versuch von selbst, und der nächste trifft den neuen Stand.
    expect(puts()).toHaveLength(1);
    await type("Wortliste X %", "30");
    await waitFor(() => expect(puts()[1]).toEqual(toSend({ x: 30, y: 40, sw: 25 }, { expected_revision: 5 })));
  });

  it("nennt den Grund, wenn es das Widget nicht mehr gibt, und nimmt es weg", async () => {
    await openWithWidget();
    stored = [];
    drag(frame(), [50, 0]);
    expect(await screen.findByText("Das Widget gibt es nicht mehr.")).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector(".scene-widget")).toBeNull());
    expect(rowNames()).toEqual(["Topfi", "Raid"]);
  });

  it("springt bei einem anderen Fehler zurück", async () => {
    await openWithWidget();
    refuse = () => Response.json({ error: "validation_failed", fields: [{ field: "place", code: "range" }] }, { status: 400 });
    drag(frame(), [50, 0]);
    expect(await screen.findByText("Der Platz liegt außerhalb des erlaubten Bereichs.")).toBeInTheDocument();
    await waitFor(() => expect(frame()).toHaveStyle({ left: "10%" }));
  });
});

describe("Auswahl und Sichtbarkeit", () => {
  it("Alt-Klick geht von oben nach unten durch Topfi, Alert und Widget", async () => {
    topfi = { scene_place: { x: 10, y: 20, sw: 20 } };
    await openWithWidget();
    const click = (id: string) => fireEvent.click(target(id)!, { altKey: true, clientX: 150, clientY: 150 });
    fireEvent.click(row("topfi"));
    click("topfi");
    expect(row("41")).toHaveAttribute("aria-current", "true");
    click("41");
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
    expect(frame()).toHaveFocus();
    click("widget:7");
    expect(row("topfi")).toHaveAttribute("aria-current", "true");
  });

  it("zeigt nur dieses und wieder alle, ohne etwas zu schalten", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    fireEvent.click(screen.getByRole("button", { name: "Im Editor nur diesen zeigen" }));
    expect([target("41"), target("topfi")]).toEqual([null, null]);
    expect(frame()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Im Editor alle zeigen" }));
    expect(target("41")).toBeInTheDocument();
    expect(target("topfi")).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("steht ausgeblendet erst auf der Bühne, wenn es gewählt ist", async () => {
    stored = [widget({ shown_in: [] })];
    await openScene();
    await waitFor(() => expect(row("widget:7")).toBeInTheDocument());
    expect(target("widget:7")).toBeNull();
    fireEvent.click(row("widget:7"));
    expect(frame()).toHaveClass("is-off");
    expect(frame()).toHaveTextContent("Wortliste · ausgeblendet");
    drag(frame(), [50, 0]);
    await waitFor(() => expect(puts()).toEqual([toSend({ x: 15, y: 20, sw: 20 })]));
  });

  it("zeigt die nächste Zeile, wenn das einzige gezeigte Widget verschwindet", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    fireEvent.click(screen.getByRole("button", { name: "Im Editor nur diesen zeigen" }));
    stored = [];
    drag(frame(), [50, 0]);
    await waitFor(() => expect(target("topfi")).toBeInTheDocument());
    expect(row("topfi")).toHaveAttribute("aria-current", "true");
  });
});

describe("Zeichnung", () => {
  const layer = () => frame().querySelector<HTMLElement>("[data-scene-widget-layer]")!;

  it("zeigt Name und Beispieldaten, für Vorleseprogramme verborgen", async () => {
    await openWithWidget();
    expect(layer()).toHaveTextContent("Wortliste");
    expect(layer()).toHaveTextContent("42 dabei");
    expect(layer().querySelectorAll("[data-widget-row]")).toHaveLength(5);
    expect(layer()).toHaveAttribute("aria-hidden", "true");
    const image = layer().querySelector("img")!;
    expect(image.alt).toBe("Kappa");
    fireEvent.error(image);
    expect(layer().querySelector("img")).toBeNull();
    expect(layer()).toHaveTextContent("Kappa");
  });

  it("zeigt so viele Zeilen wie eingestellt", async () => {
    stored = [widget({ settings: { ...defaultHotWordsSettings(), entries: 3 } })];
    await openWithWidget();
    expect(layer().querySelectorAll("[data-widget-row]")).toHaveLength(3);
  });

  it("zeigt vorgegebene Antworten alle, auch ohne Stimme, und nimmt sie wieder weg", () => {
    const stage = document.createElement("div");
    const rows = (...votes: number[]) => votes.map((n, index) => ({ label: `Antwort ${String(index + 1)}`, emote_id: null, n }));
    const item = { id: 7, kind: "hot_words", v: 1, name: "Wortliste", place, shown_at: 0, hide_at: 2, settings: { entries: 3, min_persons: 2 } };
    const draw = (data: unknown) => { widgetRender.renderWidgetData(stage, 7, data); };
    const shown = () => [...stage.querySelectorAll("[data-widget-row]")].map((line) => {
      const bar = line.children[2]!.firstElementChild as HTMLElement;
      return [line.children[1]!.textContent, line.lastElementChild!.textContent, bar.style.width, bar.style.minWidth];
    });
    widgetRender.renderWidgets(stage, { w: 1920, h: 1080 }, [{ ...item, data: { persons: 0, fixed: true, rows: rows(...Array<number>(10).fill(0)) } }], 1,
      { at: textImageAt, size: textImageSize });
    expect(shown()).toEqual(rows(...Array<number>(10).fill(0)).map(({ label }) => [label, "0", "0%", "0"]));
    draw({ persons: 2, fixed: true, rows: rows(4, 1, 0) });
    expect(shown()).toEqual([["Antwort 1", "4", "100%", "4px"], ["Antwort 2", "1", "25%", "4px"], ["Antwort 3", "0", "0%", "0"]]);
    draw({ persons: 0, fixed: true, rows: [] });
    expect(stage).toHaveTextContent("Schreib ein Wort in den Chat");
    // Ohne `fixed` gilt weiter, was eingestellt ist.
    draw({ persons: 2, rows: rows(4, 3, 2, 1) });
    expect(shown()).toHaveLength(3);
    draw({ persons: 2, rows: rows(4, 0) });
    expect(shown()).toHaveLength(1);
  });

  it("zeigt von „Text und Bild“ den ersten Eintrag und wechselt nicht", async () => {
    const items = ["Erster", "Zweiter"].map((text) => ({ ...defaultTextImageItem(), text }));
    stored = [widget({ kind: "text_image", name: "Sponsoren", chat: "not_needed",
      settings: { ...defaultTextImageSettings(), items, rotate_s: 3, schedule: { every_min: 1, for_s: 5 } } })];
    await openWithWidget();
    expect(layer()).toHaveStyle({ width: "800px", height: "200px" });
    expect(within(layer()).getByText("Erster")).toBeVisible();
    expect(within(layer()).queryByText("Zweiter")).not.toBeInTheDocument();
    expect(layer()).not.toHaveTextContent("Sponsoren");
  });

  it("zeigt dabei das echte Bild, sobald die Medien geladen sind", async () => {
    media = [{ id: 4, kind: "image", name: "Logo", url: "/bild/4" }];
    stored = [widget({ kind: "text_image", name: "Sponsoren", chat: "not_needed",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), media_id: 4 }] } })];
    await openWithWidget();
    await waitFor(() => expect(layer().querySelector("img")).toHaveAttribute("src", "/bild/4"));
  });

  it("lädt nur das Bild des ersten Eintrags", async () => {
    media = [{ id: 4, kind: "image", name: "Logo", url: "/bild/4" }, { id: 5, kind: "image", name: "Rabatt", url: "/bild/5" }];
    stored = [widget({ kind: "text_image", name: "Sponsoren", chat: "not_needed",
      settings: { ...defaultTextImageSettings(), items: [4, 5].map((media_id) => ({ ...defaultTextImageItem(), media_id })) } })];
    await openWithWidget();
    await waitFor(() => expect([...layer().querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual(["/bild/4"]));
  });

  it("zeigt ohne Eintrag den Namen in einem Rahmen, der sich ziehen lässt", async () => {
    stored = [widget({ kind: "text_image", name: "Sponsoren", chat: "not_needed", settings: { ...defaultTextImageSettings() } })];
    await openWithWidget();
    expect(frame()).toHaveTextContent("Sponsoren");
    expect(frame().style.aspectRatio).toBe("4 / 1");
    drag(frame(), [50, 0]);
    await waitFor(() => expect(puts()).toEqual([toSend({ x: 15, y: 20, sw: 20 })]));
  });

  it("skaliert die Schicht auf die Breite des Rahmens und zeichnet beim Ziehen und Speichern nicht neu", async () => {
    await openWithWidget();
    expect(layer()).toHaveStyle({ width: "560px", height: "560px", transform: "scale(0.5)" });
    const drawn = vi.mocked(widgetRender.renderWidgets).mock.calls.length;
    expect(drawn).toBeGreaterThan(0);
    drag(frame(), [50, 10]);
    await waitFor(() => expect(stored[0]!.place.x).toBe(15));
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    expect(widgetRender.renderWidgets).toHaveBeenCalledTimes(drawn);
  });
});

describe("Zusammen mit der Seite „Widgets“", () => {
  const nameField = () => screen.findByRole("textbox", { name: "Name, auch im Overlay" });
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

  it("gelingt dort ein Speichern, dessen Eingabe vor dem Verschieben begann, und lässt den Platz stehen", async () => {
    await openWithWidget();
    openView("Widgets");
    fireEvent.change(await nameField(), { target: { value: "Wörter" } });
    openEditor();
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    drag(frame(), [50, 0]);
    await waitFor(() => expect(stored[0]!.revision).toBe(4));
    openView("Widgets");
    expect(await nameField()).toHaveValue("Wörter");
    save();
    await waitFor(() => expect(puts()[1]?.body).toEqual({ name: "Wörter", expected_revision: 4, expected_record_id: "record-a" }));
    await waitFor(() => expect(stored[0]).toMatchObject({ name: "Wörter", revision: 5, place: { x: 15, y: 20, sw: 20 } }));
  });

  it("kommt eine ruhende Verschiebung auch an, wenn man die Szene sofort verlässt", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    fireEvent.keyDown(frame(), { key: "ArrowRight" });
    openView("Widgets");
    fireEvent.change(await nameField(), { target: { value: "Wörter" } });
    await waitFor(() => expect(stored[0]!.revision).toBe(4));
    await waitFor(() => expect(screen.getByRole("button", { name: "Speichern" })).toBeEnabled());
    save();
    await waitFor(() => expect(stored[0]).toMatchObject({ name: "Wörter", revision: 5, place: { x: 10.5, y: 20, sw: 20 } }));
  });

  it("öffnet „In der Szene platzieren“ das Widget gewählt und fokussiert, auch wenn es dort ausgeblendet ist", async () => {
    stored = [widget({ shown_in: [] })];
    await openScene();
    await waitFor(() => expect(row("widget:7")).toBeInTheDocument());
    openView("Widgets");
    const button = () => screen.findByRole("button", { name: "In der Szene platzieren" });
    fireEvent.click(await button());
    expect(window.location.hash).toBe("#szenen/main");
    await waitFor(() => expect(frame()).toHaveFocus());
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");

    fireEvent.click(row("41"));
    openView("Widgets");
    fireEvent.click(await button());
    await waitFor(() => expect(frame()).toHaveFocus());
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");
  });

  describe("„In der Szene platzieren“, solange die Szenengröße lädt", () => {
    const heading = () => screen.getByRole("heading", { name: "Erste Szene" });
    let finish: () => void;

    beforeEach(async () => {
      configGate = new Promise((resolve) => { finish = resolve; });
      window.history.replaceState(null, "", "#widgets");
      renderDashboard(<SettingsPage channelId="1234" />);
      fireEvent.click(await screen.findByRole("button", { name: "In der Szene platzieren" }));
      await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "true"));
      expect(heading()).toHaveFocus();
    });
    const settle = () => act(async () => { finish(); await new Promise((done) => { setTimeout(done, 0); }); });

    it("fokussiert das Widget, sobald es bereit ist, und nur einmal", async () => {
      await settle();
      await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
      expect(frame()).toHaveFocus();
      row("41").focus();
      drag(frame(), [50, 0]);
      await waitFor(() => expect(stored[0]!.revision).toBe(4));
      await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
      expect(row("41")).toHaveFocus();
    });

    it("nimmt den Fokus nicht weg, wenn er inzwischen woanders steht", async () => {
      row("41").focus();
      await settle();
      await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
      expect(row("41")).toHaveFocus();
    });

    it("bleibt auf der Überschrift, wenn das Laden scheitert", async () => {
      isConfigFailing = true;
      await settle();
      await waitFor(() => expect(document.querySelector(".scene-placement-status")).toHaveTextContent("konnten nicht geladen werden"));
      expect(heading()).toHaveFocus();
    });
  });
});
