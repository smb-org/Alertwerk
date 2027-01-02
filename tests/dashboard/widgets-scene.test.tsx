import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { SettingsPage } from "../../src/dashboard/shell/SettingsPage";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import { defaultTextImageItem, defaultTextImageSettings, textImageAt, textImageSize } from "../../src/shared/text-image";
import * as widgetRender from "../../src/shared/widget-render";
import type { SceneContent } from "../../src/shared/overlays";
import { DEFAULT_WIDGET_PLACE, type WidgetPlace, type WidgetView } from "../../src/shared/widgets";
import { openScene as openEditor, openView } from "./navigation";
import { applyContent } from "./scene-content-server";
import { sceneAlert } from "./scene-test-utils";
import { answerLeave } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

vi.mock("../../src/shared/widget-render", { spy: true });

const place = { x: 10, y: 20, sw: 20 };
const inMain = (wanted: WidgetView["place"]) => [{ overlay: "main", place: wanted }];

function widget(patch: Partial<WidgetView> = {}): WidgetView {
  return { id: 7, record_id: "record-a", revision: 3, kind: "hot_words", name: "Wortliste",
    settings: { ...defaultHotWordsSettings() }, place, live: null, chat: "ok", overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null, places: inMain(patch.place ?? place), shown_in: ["main"], ...patch };
}

interface Sent { method: string; path: string; body: Record<string, unknown> }

/** Der Kanal, wie ihn der Server kennt. `refuse` lehnt den nächsten Schreibaufruf ab. */
let stored: WidgetView[];
let refuse: (() => Response | null) | null;
let isListFailing: boolean;
/** Hält die Szenengröße auf; die Antwort steht erst danach fest. */
let configGate: Promise<void> | null;
let isConfigFailing: boolean;
let loseCopyReply: boolean;
let copyGate: Promise<void> | null;
let hangNextWidgetList: boolean;
let hangWidgetListAfterCopy: boolean;
let hangAfterSuccessfulCopy: boolean;
let madeCopies: string[];
let liveSince: number | null;
let media: unknown[];
let sent: Sent[];
let topfi: { scene_place: { x: number; y: number; sw: number } };
let alert: ReturnType<typeof sceneAlert>;

function answerWrite({ path, body }: Sent): Response {
  const special = refuse?.();
  if (special) return special;
  if (path === "/widgets" && body.copy_of) {
    const original = stored.find(({ record_id }) => record_id === body.copy_of);
    if (!original) return Response.json({ error: "validation_failed", fields: [{ field: "copy_of", code: "not_found" }] }, { status: 400 });
    if (body.expected_content_print !== original.content_print || body.expected_address_revision !== original.address_revision) {
      return Response.json({ error: "revision_conflict" }, { status: 409 });
    }
    if (stored.some(({ name }) => name.toLocaleLowerCase("de") === String(body.name).toLocaleLowerCase("de"))) {
      return Response.json({ error: "validation_failed", fields: [{ field: "name", code: "duplicate" }] }, { status: 400 });
    }
    const id = Math.max(0, ...stored.map(({ id: savedId }) => savedId)) + 1;
    const created = { ...original, id, record_id: `copy-${String(id)}`, revision: 1, name: String(body.name),
      places: [], shown_in: [], place: { x: 5, y: 5, sw: 25 }, content_print: `copy-print-${String(id)}` };
    stored = [...stored, created];
    madeCopies.push(created.record_id);
    if (loseCopyReply) { loseCopyReply = false; return Response.json({ error: "internal" }, { status: 500 }); }
    if (hangAfterSuccessfulCopy) {
      hangWidgetListAfterCopy = true;
      hangAfterSuccessfulCopy = false;
    }
    return Response.json(created, { status: 201 });
  }
  if (path === "/overlays/main/content") {
    const saved = applyContent({ scenes: [], alerts: [alert], widgets: stored, topfi: topfi.scene_place, mainSize: { w: 1920, h: 1080 } },
      "main", body as SceneContent);
    if (saved instanceof Response) return saved;
    alert = saved.state.alerts[0] as typeof alert;
    stored = saved.state.widgets.map((item) => ({ ...item, place: item.places[0]?.place ?? item.place }));
    topfi = { scene_place: saved.state.topfi };
    return saved.answer;
  }
  const found = stored.find(({ id }) => path === `/widgets/${String(id)}`);
  if (!found) return Response.json({ error: "widget_not_found" }, { status: 404 });
  if (body.expected_revision !== found.revision) return Response.json({ error: "revision_conflict" }, { status: 409 });
  if (body.expected_record_id !== found.record_id) return Response.json({ error: "record_identity_conflict" }, { status: 409 });
  const { name = found.name, settings = found.settings } = body as Partial<WidgetView>;
  const saved = { ...found, name, settings, revision: found.revision + 1 };
  stored = stored.map((item) => item === found ? saved : item);
  return Response.json(saved);
}

beforeEach(() => {
  stored = [widget()];
  refuse = null;
  isListFailing = false;
  loseCopyReply = false;
  copyGate = null;
  hangNextWidgetList = false;
  hangWidgetListAfterCopy = false;
  hangAfterSuccessfulCopy = false;
  madeCopies = [];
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
      if (path === "/widgets" && call.body.copy_of && copyGate) await copyGate;
      return answerWrite(call);
    }
    switch (path) {
      case "/api/channels": return Response.json({ user_id: "1234", channels: [
        { channelId: "1234", login: "fixture_channel", displayName: "Fixture Channel", status: "active", role: "owner" }] });
      case "/widgets": {
        const shouldHang = hangNextWidgetList || hangWidgetListAfterCopy;
        hangNextWidgetList = false;
        hangWidgetListAfterCopy = false;
        if (shouldHang) return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
        return isListFailing ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ widgets: stored });
      }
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
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const target = (id: string) => document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${id}"]`);
const frame = () => target("widget:7")!;
const addButton = () => document.querySelector<HTMLButtonElement>("[data-scene-list] [data-scene-add]")!;
const row = (id: string) => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${id}"]`)!;
const rowNames = () => [...document.querySelectorAll(".scene-list-row strong")].map((name) => name.textContent);
const puts = () => sent.filter(({ method }) => method === "PUT");
const saveButton = () => document.querySelector<HTMLButtonElement>("[data-page-save]")!;
const editorState = () => document.querySelector(".scene-placement-status")!;
/** Speichert die Szene und liefert den Körper dieser Anfrage. */
async function saveScene(): Promise<unknown> {
  await waitFor(() => expect(saveButton()).toBeEnabled());
  await act(async () => { fireEvent.click(saveButton()); });
  await waitFor(() => expect(editorState()).toHaveAttribute("data-scene-placement-ready", "true"));
  expect(sent.at(-1)!.path).toBe("/overlays/main/content");
  return sent.at(-1)!.body;
}
/** Was davon Wortliste betrifft: nur die geänderten Felder. */
const toSend = (wanted: Partial<WidgetPlace>, from: WidgetPlace = place) => ({ widgets: [{ id: 7, record_id: "record-a",
  ...Object.fromEntries(Object.entries(wanted).map(([field, to]) => [field, { from: from[field as keyof WidgetPlace], to }])) }] });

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
async function flushTasks(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
}

describe("Widgets in der Szene", () => {
  it("stehen in der Liste vor Topfi und den Alerts und auf der Bühne unter den Alerts", async () => {
    await openWithWidget();
    expect(rowNames()).toEqual(["Wortliste", "Topfi", "Raid"]);
    expect(document.querySelector('.scene-list-row[aria-current="true"]')).toBeNull();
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

  it("stellt „Hier als Kopie“ neben Inhalt bereit und verschiebt Änderungen nur zur neuen Kopie", async () => {
    const settings = { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Alter Text" }] };
    const original = widget({ id: 8, record_id: "record-copy", kind: "text_image", name: "Banner", settings, content_print: "print-banner",
      places: [{ overlay: "main", place: { x: 30, y: 20, sw: 35 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }],
      place: { x: 30, y: 20, sw: 35 }, shown_in: ["main", "irl"] });
    stored = [original];
    await openScene();
    await waitFor(() => expect(target("widget:8")).toHaveAttribute("aria-disabled", "false"));
    fireEvent.click(row("widget:8"));
    const content = document.querySelector<HTMLElement>("[data-scene-content]")!;
    const text = within(content).getByRole("textbox", { name: "Text" });
    fireEvent.change(text, { target: { value: "Neuer Text" } });
    fireEvent.click(within(content).getByRole("button", { name: /Name, Format, Zeitplan/u }));
    fireEvent.change(within(content).getByRole("textbox", { name: "Name" }), { target: { value: "Neuer Banner" } });
    fireEvent.click(within(content).getByRole("button", { name: "Hier als Kopie" }));
    await waitFor(() => expect(row("widget:9")).toHaveAttribute("aria-current", "true"));

    const created = stored.find(({ record_id }) => record_id === madeCopies[0])!;
    expect(created.name).toBe("Neuer Banner (Kopie)");
    expect(sent.find(({ method, path }) => method === "POST" && path === "/widgets")?.body).toMatchObject({
      copy_of: original.record_id, name: "Neuer Banner (Kopie)", expected_content_print: "print-banner", expected_address_revision: null
    });
    expect(within(document.querySelector<HTMLElement>("[data-scene-content]")!).getByRole("textbox", { name: "Text" })).toHaveValue("Neuer Text");
    expect(stored.find(({ id }) => id === original.id)?.settings).toEqual(settings);
    const body = await saveScene();
    expect(body).toMatchObject({ widgets: [
      { id: original.id, record_id: original.record_id, placed: false },
      { id: created.id, record_id: created.record_id, placed: true, shown: true,
        x: { from: DEFAULT_WIDGET_PLACE.x, to: 30 }, y: { from: DEFAULT_WIDGET_PLACE.y, to: 20 },
        sw: { from: DEFAULT_WIDGET_PLACE.sw, to: 35 },
        content: { from: created.content_print, name: "Neuer Banner",
          settings: { items: [{ ...defaultTextImageItem(), text: "Neuer Text" }] } }
      }
    ] });
    expect(stored.find(({ id }) => id === original.id)?.settings).toEqual(settings);
    expect(stored.find(({ id }) => id === created.id)).toMatchObject({ name: "Neuer Banner", settings: { items: [{ text: "Neuer Text" }] } });
  });

  it("zeigt einen belegten übernommenen Namen am Feld der Kopie", async () => {
    const original = widget({ id: 8, record_id: "record-name-source", kind: "text_image", name: "Banner",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Text" }] }, places: [
        { overlay: "main", place: { x: 30, y: 20, sw: 35 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }],
      place: { x: 30, y: 20, sw: 35 }, shown_in: ["main", "irl"] });
    const taken = widget({ id: 12, record_id: "record-name-taken", kind: "text_image", name: "Schon belegt", places: [
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], place: { x: 50, y: 60, sw: 30 }, shown_in: [] });
    stored = [original, taken];
    await openScene();
    fireEvent.click(row("widget:8"));
    const content = document.querySelector<HTMLElement>("[data-scene-content]")!;
    fireEvent.click(within(content).getByRole("button", { name: /Name, Format, Zeitplan/u }));
    fireEvent.change(within(content).getByRole("textbox", { name: "Name" }), { target: { value: "Schon belegt" } });
    fireEvent.click(within(content).getByRole("button", { name: "Hier als Kopie" }));
    await waitFor(() => expect(row("widget:13")).toBeInTheDocument());
    fireEvent.click(saveButton());
    await waitFor(() => expect(within(document.querySelector<HTMLElement>("[data-scene-content]")!)
      .getByRole("textbox", { name: "Name" })).toHaveAccessibleDescription("Ein anderes Widget heißt schon so."));
    expect(stored.find(({ id }) => id === original.id)?.name).toBe("Banner");
  });

  it("begrenzt die Namensabfrage vor dem Anlegen einer Kopie", async () => {
    const original = widget({ id: 8, record_id: "record-away", kind: "text_image", name: "Banner", places: [
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], place: { x: 50, y: 60, sw: 30 }, shown_in: [] });
    stored = [original];
    await openScene();
    fireEvent.click(addButton());
    vi.useFakeTimers();
    hangNextWidgetList = true;
    const copyButton = screen.getByRole("button", { name: "Banner als Kopie hinzufügen" });
    fireEvent.click(copyButton);
    await act(async () => { await flushTasks(); await vi.advanceTimersByTimeAsync(15_000); });
    expect(sent.filter(({ method, path }) => method === "POST" && path === "/widgets")).toHaveLength(0);
    expect(copyButton).not.toHaveTextContent("Kopie wird angelegt");
  });

  it("legt „Als Kopie“ aus der Antwort an, auch wenn die Liste danach nicht lädt", async () => {
    const original = widget({ id: 8, record_id: "record-away", kind: "text_image", name: "Banner", places: [
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], place: { x: 50, y: 60, sw: 30 }, shown_in: [] });
    stored = [original];
    await openScene();
    fireEvent.click(addButton());
    hangAfterSuccessfulCopy = true;
    fireEvent.click(screen.getByRole("button", { name: "Banner als Kopie hinzufügen" }));
    await waitFor(() => expect(row("widget:9")).toBeInTheDocument());
    expect(madeCopies).toHaveLength(1);
    expect(document.querySelector("[data-toast]")).toHaveTextContent("Kopie");
  });

  it("lässt eine angelegte Kopie unter Widgets, wenn der frische Originalstand fehlt", async () => {
    const original = widget({ id: 8, record_id: "record-here-and-away", kind: "text_image", name: "Banner", places: [
      { overlay: "main", place: { x: 30, y: 20, sw: 35 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }],
      place: { x: 30, y: 20, sw: 35 }, shown_in: ["main", "irl"] });
    stored = [original];
    await openScene();
    fireEvent.click(row("widget:8"));
    hangAfterSuccessfulCopy = true;
    fireEvent.click(within(document.querySelector<HTMLElement>("[data-scene-content]")!).getByRole("button", { name: "Hier als Kopie" }));
    await waitFor(() => expect(madeCopies).toHaveLength(1));
    await waitFor(() => {
      expect(document.querySelector("[data-toast]")).toHaveTextContent("unter „Widgets“");
    }, { timeout: 4_500 });
    expect(madeCopies).toHaveLength(1);
    expect(row("widget:8")).toBeInTheDocument();
    expect(row("widget:9")).not.toBeInTheDocument();
    expect(document.querySelector("[data-toast]")).toHaveTextContent("unter „Widgets“");
    expect(document.querySelector("[data-toast]")).not.toHaveTextContent("unklar");
  });

  it("sperrt Speichern und Inhaltsfelder, solange „Hier als Kopie“ läuft", async () => {
    const original = widget({ id: 8, record_id: "record-copy-lock", kind: "text_image", name: "Banner",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Alter Text" }] }, places: [
      { overlay: "main", place: { x: 30, y: 20, sw: 35 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }],
      place: { x: 30, y: 20, sw: 35 }, shown_in: ["main", "irl"] });
    stored = [original];
    let release!: () => void;
    copyGate = new Promise<void>((resolve) => { release = resolve; });
    await openScene();
    fireEvent.click(row("widget:8"));
    const content = document.querySelector<HTMLElement>("[data-scene-content]")!;
    fireEvent.change(within(content).getByRole("textbox", { name: "Text" }), { target: { value: "Eigener Text" } });
    const copyButton = within(content).getByRole("button", { name: "Hier als Kopie" });
    fireEvent.click(copyButton);
    await waitFor(() => expect(sent.some(({ method, path }) => method === "POST" && path === "/widgets")).toBe(true));
    expect(copyButton).toHaveAttribute("aria-disabled", "true");
    expect(copyButton).toHaveTextContent("Kopie wird angelegt …");
    expect(within(content).getByRole("textbox", { name: "Text" })).toBeDisabled();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    expect(sent.some(({ method, path }) => method === "PUT" && path === "/overlays/main/content")).toBe(false);
    release();
    await waitFor(() => expect(row("widget:9")).toBeInTheDocument());
  });

  it("sperrt „Als Kopie“ und zeigt den laufenden Auftrag", async () => {
    const original = widget({ id: 8, record_id: "record-away-lock", kind: "text_image", name: "Banner", places: [
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], place: { x: 50, y: 60, sw: 30 }, shown_in: [] });
    stored = [original];
    let release!: () => void;
    copyGate = new Promise<void>((resolve) => { release = resolve; });
    await openScene();
    fireEvent.click(addButton());
    const addCopy = screen.getByRole("button", { name: "Banner als Kopie hinzufügen" });
    fireEvent.click(addCopy);
    fireEvent.click(addCopy);
    await waitFor(() => expect(sent.some(({ method, path }) => method === "POST" && path === "/widgets")).toBe(true));
    const copyButton = screen.getByRole("button", { name: "Kopie wird angelegt …" });
    expect(copyButton).toHaveAttribute("aria-disabled", "true");
    release();
    await waitFor(() => expect(row("widget:9")).toBeInTheDocument());
  });

  it("legt bei einem Revisionskonflikt keine Kopie an und zeigt den bestehenden Inhaltskonflikt", async () => {
    const settings = { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Alter Text" }] };
    const original = widget({ id: 8, record_id: "record-stale-copy", kind: "text_image", name: "Banner", settings, content_print: "print-banner",
      places: [{ overlay: "main", place: { x: 30, y: 20, sw: 35 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }],
      place: { x: 30, y: 20, sw: 35 }, shown_in: ["main", "irl"] });
    stored = [original];
    await openScene();
    await waitFor(() => expect(target("widget:8")).toHaveAttribute("aria-disabled", "false"));
    fireEvent.click(row("widget:8"));
    const content = document.querySelector<HTMLElement>("[data-scene-content]")!;
    fireEvent.change(within(content).getByRole("textbox", { name: "Text" }), { target: { value: "Eigener Text" } });
    stored = [{ ...original, settings: { ...settings, items: [{ ...defaultTextImageItem(), text: "Nebenan" }] }, content_print: "remote-print" }];

    fireEvent.click(within(content).getByRole("button", { name: "Hier als Kopie" }));
    await act(async () => { await flushTasks(); });
    expect(sent.filter(({ method, path }) => method === "POST" && path === "/widgets")).toHaveLength(1);
    await waitFor(() => expect(document.querySelector("[data-content-conflict]")).toBeInTheDocument());
    expect(document.querySelector("[data-scene-content] .scene-content-copy")).toHaveAttribute("aria-disabled", "true");
    expect(document.querySelector("[data-toast]")).toHaveTextContent("Prüfe den Konflikt");
    expect(madeCopies).toEqual([]);
    expect(stored[0]!.settings).toMatchObject({ items: [{ text: "Nebenan" }] });
  });

  it("legt aus „Als Kopie“ nur eine Kopie an und gibt ihr den Standardplatz mit Auto-Auge", async () => {
    const original = widget({ id: 8, record_id: "record-away", kind: "text_image", name: "Banner", places: [
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], place: { x: 50, y: 60, sw: 30 }, shown_in: [] });
    stored = [original];
    await openScene();
    fireEvent.click(addButton());
    fireEvent.click(screen.getByRole("button", { name: "Banner als Kopie hinzufügen" }));
    await waitFor(() => expect(row("widget:9")).toBeInTheDocument());
    expect(madeCopies).toHaveLength(1);
    expect(stored.find(({ id }) => id === original.id)?.places).toEqual(original.places);
    expect(stored.find(({ id }) => id === 9)?.places).toEqual([]);
    expect(await saveScene()).toMatchObject({ widgets: [{ id: 9, placed: true, shown: "auto" }] });
  });

  it("behält nach verlorener Antwort denselben Kopienamen beim erneuten Versuch", async () => {
    const original = widget({ id: 8, record_id: "record-away", kind: "text_image", name: "Banner", places: [
      { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }], place: { x: 50, y: 60, sw: 30 }, shown_in: [] });
    stored = [original];
    loseCopyReply = true;
    await openScene();
    fireEvent.click(addButton());
    const copyButton = () => screen.getByRole("button", { name: "Banner als Kopie hinzufügen" });
    fireEvent.click(copyButton());
    await waitFor(() => expect(document.querySelector("[data-add-problem]")).toBeInTheDocument());
    fireEvent.click(copyButton());
    await waitFor(() => expect(sent.filter(({ method, path }) => method === "POST" && path === "/widgets")).toHaveLength(2));
    expect(madeCopies).toHaveLength(1);
    expect(sent.filter(({ method, path }) => method === "POST" && path === "/widgets").map(({ body }) => body.name))
      .toEqual(["Banner (Kopie)", "Banner (Kopie)"]);
  });

  it("sperren Alerts und Topfi nicht, wenn nur ihre Abfrage scheitert", async () => {
    isListFailing = true;
    await openScene();
    const status = document.querySelector<HTMLElement>(".scene-placement-status")!;
    await waitFor(() => expect(status).toHaveTextContent("Widgets konnten nicht geladen werden."));
    drag(target("41")!, [100, 0]);
    drag(target("topfi")!, [50, 0]);
    expect(target("41")).toHaveStyle({ left: "10%" });
    expect(target("topfi")).toHaveStyle({ left: "65%" });

    isListFailing = false;
    fireEvent.click(within(status).getByRole("button", { name: "Erneut laden" }));
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    expect(status).toHaveTextContent("Noch nicht gespeichert: Im Stream gilt der alte Stand.");
    // Der Entwurf hat das überlebt.
    expect(await saveScene()).toMatchObject({ alerts: [{ id: 41, x: { from: 0, to: 10 } }], topfi: { x: { from: 60, to: 65 } } });
  });
});

describe("Platzieren", () => {
  it("durch Ziehen speichert nur die bewegten Felder", async () => {
    await openWithWidget();
    drag(frame(), [50, 10], "");
    expect(frame()).toHaveStyle({ left: "15%", top: "22%" });
    pointer("pointerup", frame(), 250, 210, true);
    expect(sent).toEqual([]);
    expect(await saveScene()).toEqual(toSend({ x: 15, y: 22 }));
    expect(frame()).toHaveStyle({ left: "15%", top: "22%" });
    // Die nächste Geste geht vom gespeicherten Stand aus.
    drag(frame(), [50, 0]);
    expect(await saveScene()).toEqual(toSend({ x: 20 }, { x: 15, y: 22, sw: 20 }));
  });

  it("durch Skalieren behält das Seitenverhältnis der Art", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    drag(within(frame()).getByRole("button", { name: "Wortliste skalieren se" }), [100, 0]);
    expect(await saveScene()).toEqual(toSend({ sw: 30 }));
    expect(frame().style.aspectRatio).toBe("1 / 1");
  });

  it("durch eine Tastenfolge ist eine Änderung", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    fireEvent.keyDown(frame(), { key: "ArrowRight" });
    fireEvent.keyDown(frame(), { key: "ArrowRight" });
    fireEvent.keyDown(frame(), { key: "ArrowUp", shiftKey: true });
    expect(frame()).toHaveStyle({ left: "11%", top: "15%" });
    expect(await saveScene()).toEqual(toSend({ x: 11, y: 15 }));
    expect(puts()).toHaveLength(1);
  });

  it.each([
    ["Wortliste X %", "12.5", { x: 12.5 }], ["Wortliste Y %", "-90", { y: -50 }], ["Wortliste X %", "400", { x: 150 }],
    ["Wortliste Breite %", "0", { sw: 1 }], ["Wortliste Breite %", "151", { sw: 150 }]
  ])("über %s mit %s bleibt in den Grenzen", async (label, value, wanted) => {
    await openWithWidget();
    await type(label, value);
    expect(await saveScene()).toEqual(toSend(wanted));
  });

  it("behält beim Loslassen, wohin gezogen wurde, auch wenn währenddessen ein neuer Stand geladen wird", async () => {
    const { client } = await openWithWidget();
    drag(frame(), [50, 0], "");
    stored = [widget({ revision: 4, place: { x: 70, y: 40, sw: 20 } })];
    await act(async () => { await client.refetchQueries({ queryKey: keys.widgets("1234") }); });
    await waitFor(() => expect(screen.getByLabelText("Wortliste X %")).toHaveValue(70));
    pointer("pointerup", frame(), 250, 200, true);
    // Senkrecht hat der Zug nichts bewegt, dort gilt der neue Stand.
    expect(frame()).toHaveStyle({ left: "15%", top: "40%" });
    // Verglichen wird mit dem Platz, von dem der Zug ausging: Sonst ginge die fremde Änderung ohne Konflikt verloren.
    expect(await saveScene()).toEqual(toSend({ x: 15 }));
  });

  it("ändert nichts, wenn der Zug abgebrochen wird oder der Platz gleich bleibt", async () => {
    await openWithWidget();
    drag(frame(), [50, 0], "pointercancel");
    expect(frame()).toHaveStyle({ left: "10%", top: "20%" });
    await type("Wortliste X %", "10");
    expect(saveButton()).toBeDisabled();
  });

  it("fragt bei laufendem Stream erst beim Speichern, einmal; Abbrechen lässt den Entwurf", async () => {
    liveSince = Date.now() - 60_000;
    await openWithWidget();
    await screen.findAllByText(/live/iu);
    await type("Wortliste X %", "30");
    fireEvent.keyDown(frame(), { key: "ArrowDown" });
    expect(document.querySelector("[data-live-ask]")).not.toHaveAttribute("open");
    fireEvent.click(saveButton());
    fireEvent.click(await screen.findByRole("button", { name: "Abbrechen" }));
    expect(frame()).toHaveStyle({ left: "30%", top: "20.5%" });
    expect(sent).toEqual([]);

    fireEvent.click(saveButton());
    fireEvent.click(await screen.findByRole("button", { name: "Trotzdem speichern" }));
    await waitFor(() => expect(puts().map(({ body }) => body)).toEqual([toSend({ x: 30, y: 20.5 })]));
    expect(document.querySelector("[data-live-ask]")).not.toHaveAttribute("open");
  });

  it("nennt den Grund, wenn es das Widget nicht mehr gibt, und nimmt es weg", async () => {
    await openWithWidget();
    stored = [];
    drag(frame(), [50, 0]);
    await saveScene();
    expect(await screen.findByText("„Wortliste“ gibt es nicht mehr. Nichts ist gespeichert.")).toBeInTheDocument();
    expect(document.querySelector(".scene-widget")).toBeNull();
    expect(rowNames()).toEqual(["Topfi", "Raid"]);
  });

  it("behält den Entwurf nach einem anderen Fehler und nennt den Grund", async () => {
    await openWithWidget();
    refuse = () => Response.json({ error: "channel_suspended", kind: "widget", id: 7 }, { status: 409 });
    drag(frame(), [50, 0]);
    await saveScene();
    expect(await screen.findByText(/^„Wortliste“.+ Nichts ist gespeichert\.$/u)).toBeInTheDocument();
    expect(frame()).toHaveStyle({ left: "15%" });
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
    fireEvent.click(screen.getByRole("button", { name: "Nur Gewähltes" }));
    expect([target("41"), target("topfi")]).toEqual([null, null]);
    expect(frame()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Nur Gewähltes" }));
    expect(target("41")).toBeInTheDocument();
    expect(target("topfi")).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("steht ausgeschaltet als leerer Umriss auf der Bühne, solange seine Zeile den Fokus hat", async () => {
    stored = [widget({ shown_in: [] })];
    await openScene();
    await waitFor(() => expect(row("widget:7")).toBeInTheDocument());
    expect(target("widget:7")).toBeNull();
    fireEvent.click(row("widget:7"));
    expect(target("widget:7")).toBeNull();
    act(() => row("widget:7").focus());
    expect(frame()).toHaveClass("is-ghost");
    expect(frame()).toHaveTextContent("Wortliste · aus");
    expect(frame().querySelector(".scene-widget-layer")).toBeNull();
    drag(frame(), [50, 0]);
    expect(await saveScene()).toEqual(toSend({ x: 15 }));
  });

  it("zeigt die nächste Zeile, wenn das einzige gezeigte Widget verschwindet", async () => {
    await openWithWidget();
    fireEvent.click(row("widget:7"));
    fireEvent.click(screen.getByRole("button", { name: "Nur Gewähltes" }));
    stored = [];
    drag(frame(), [50, 0]);
    await saveScene();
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
      { at: textImageAt, size: textImageSize }, null);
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
    expect(await saveScene()).toEqual(toSend({ x: 15 }));
  });

  it("skaliert die Schicht auf die Breite des Rahmens und zeichnet beim Ziehen und Speichern nicht neu", async () => {
    await openWithWidget();
    expect(layer()).toHaveStyle({ width: "560px", height: "560px", transform: "scale(0.5)" });
    const drawn = vi.mocked(widgetRender.renderWidgets).mock.calls.length;
    expect(drawn).toBeGreaterThan(0);
    drag(frame(), [50, 10]);
    await saveScene();
    expect(stored[0]!.place.x).toBe(15);
    expect(widgetRender.renderWidgets).toHaveBeenCalledTimes(drawn);
  });
});

describe("Zusammen mit der Seite „Widgets“", () => {
  const nameField = () => screen.findByRole("textbox", { name: "Name, auch im Overlay" });

  it("gelingt dort ein Speichern, dessen Eingabe vor dem Verschieben begann, und lässt den Platz stehen", async () => {
    await openWithWidget();
    openView("Widgets");
    fireEvent.change(await nameField(), { target: { value: "Wörter" } });
    openEditor();
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    drag(frame(), [50, 0]);
    await saveScene();
    expect(stored[0]!.revision).toBe(4);
    openView("Widgets");
    expect(await nameField()).toHaveValue("Wörter");
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(puts()[1]?.body).toEqual({ name: "Wörter", expected_revision: 4, expected_record_id: "record-a" }));
    await waitFor(() => expect(stored[0]).toMatchObject({ name: "Wörter", revision: 5, place: { x: 15, y: 20, sw: 20 } }));
  });

  it("bleibt der Entwurf dort stehen, wenn die Szene nach einem Konflikt neu lädt", async () => {
    await openWithWidget();
    openView("Widgets");
    fireEvent.change(await nameField(), { target: { value: "Wörter" } });
    openEditor();
    await waitFor(() => expect(frame()).toHaveAttribute("aria-disabled", "false"));
    stored = [widget({ revision: 5, place: { x: 40, y: 40, sw: 25 } })];
    await type("Wortliste X %", "30");
    await saveScene();
    await screen.findByText(/^„Wortliste“ wurde inzwischen geändert\./u);
    expect(frame()).toHaveStyle({ left: "30%", top: "40%", width: "25%" });
    openView("Widgets");
    await answerLeave("Verwerfen");
    expect(await nameField()).toHaveValue("Wörter");
  });

  it("führt „In der Szene platzieren“ auf die gewählte Zeile, wenn das Widget dort aus ist", async () => {
    stored = [widget({ shown_in: [] })];
    await openScene();
    await waitFor(() => expect(row("widget:7")).toBeInTheDocument());
    openView("Widgets");
    const button = () => screen.findByRole("button", { name: "In der Szene platzieren" });
    fireEvent.click(await button());
    expect(window.location.hash).toBe("#szenen/main");
    await waitFor(() => expect(row("widget:7")).toHaveFocus());
    expect(row("widget:7")).toHaveAttribute("aria-current", "true");

    fireEvent.click(row("41"));
    openView("Widgets");
    fireEvent.click(await button());
    await waitFor(() => expect(row("widget:7")).toHaveFocus());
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
      await saveScene();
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
