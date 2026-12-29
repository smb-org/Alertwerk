import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "../../src/dashboard/data/api";
import { keys } from "../../src/dashboard/data/keys";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import * as editorPreview from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import { useScenes } from "../../src/dashboard/scenes/scene-data";
import { SceneEditor } from "../../src/dashboard/scenes/SceneEditor";
import { useSceneConfig, type ConfigResponse } from "../../src/dashboard/scenes/use-scene-config";
import { useScenePlacements, type AlertsResponse, type TopfiResponse } from "../../src/dashboard/scenes/use-scene-placements";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { useWidgets } from "../../src/dashboard/widgets/widget-data";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { AlertPlaceInfo, OverlayInfo } from "../../src/shared/overlays";
import type { AlertFrame } from "../../src/shared/types";
import type { WidgetPlace, WidgetView } from "../../src/shared/widgets";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

vi.mock("../../src/dashboard/shell/live-ask", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/dashboard/shell/live-ask")>();
  return { ...actual, confirmLive: vi.fn(() => true) };
});

const conflictText = "Diese Platzierung wurde inzwischen geändert – neu geladen.";
const mainSize = { w: 1920, h: 1080 };
const portrait = { w: 1080, h: 1920 };

const scene = (patch: Partial<OverlayInfo> = {}): OverlayInfo => ({ key: "main", record_id: null, revision: null, name: "Gaming",
  ...mainSize, url: "https://x.test/o/main", alerts: 1, widgets: 1, topfi: true, connected: 0, ...patch });
const irl = (patch: Partial<OverlayInfo> = {}) => scene({ key: "irl", record_id: "rec-irl", revision: 1, name: "IRL", ...portrait,
  topfi: false, ...patch });

interface Sent { method: string; path: string; body: Record<string, unknown> }
interface PlacesBody { overlay: string; alerts: Array<{ id: number; expected_revision: number; on: boolean } & WidgetPlace> }

/** Der Kanal, wie ihn der Server kennt. */
let scenes: OverlayInfo[];
let alerts: EditorAlert[];
let widgets: WidgetView[];
let topfi: { scene_place: WidgetPlace };
let sent: Sent[];
let reads: string[];
/** Hält jeden Schreibaufruf auf, bis er freigegeben ist. */
let gate: Promise<void> | null;
let refuse: ((call: Sent) => Response | null) | null;

function alertWith(frame: AlertFrame | undefined, further: AlertPlaceInfo[] = [], patch: Partial<EditorAlert> = {}): EditorAlert {
  const base = sceneAlert();
  const place = frame ? { x: frame.x, y: frame.y, sw: frame.sw } : null;
  return { ...base, doc: { ...base.doc, ...(frame ? { frame } : {}) }, places: [{ overlay: "main", on: true, place }, ...further], ...patch };
}

function placeAlerts({ overlay, alerts: wanted }: PlacesBody): Response {
  if (!scenes.some(({ key }) => key === overlay)) return Response.json({ error: "overlay_not_found" }, { status: 404 });
  for (const item of wanted) {
    const found = alerts.find(({ id }) => id === item.id);
    if (!found) return Response.json({ error: "alert_not_found", id: item.id }, { status: 404 });
    if (found.revision !== item.expected_revision) return Response.json({ error: "revision_conflict", id: item.id }, { status: 409 });
  }
  const placed = wanted.map(({ id, on, x, y, sw }) => {
    const found = alerts.find((item) => item.id === id)!;
    const place = { x, y, sw };
    const frame = overlay === "main" ? { ...(found.doc.frame ?? mainSize), ...place } : found.doc.frame;
    const saved = { ...found, revision: found.revision + 1, doc: frame ? { ...found.doc, frame } : found.doc,
      places: [...found.places!.filter((item) => item.overlay !== overlay), { overlay, on, place }] };
    alerts = alerts.map((item) => item === found ? saved : item);
    return { id, record_id: saved.record_id, revision: saved.revision, frame: frame ?? null, places: saved.places };
  });
  return Response.json({ alerts: placed });
}

function answerWrite(call: Sent): Response {
  const special = refuse?.(call);
  if (special) return special;
  const { path, body } = call;
  if (path === "/alerts/places") return placeAlerts(body as unknown as PlacesBody);
  if (path === "/topfi") {
    const holder = scenes.find((item) => item.topfi)!.key;
    if (body.expected_overlay !== holder) return Response.json({ error: "revision_conflict" }, { status: 409 });
    topfi = { ...topfi, scene_place: { ...topfi.scene_place, ...body.scene_place as object } };
    return Response.json(topfi);
  }
  if (path === "/alerts/41") {
    alerts = alerts.map((item) => item.id === 41 ? { ...item, doc: body.doc as EditorAlert["doc"], revision: item.revision + 1 } : item);
    return Response.json(alerts.find(({ id }) => id === 41));
  }
  const { overlay, place } = body as { overlay: string; place: WidgetPlace };
  widgets = widgets.map((item) => ({ ...item, revision: item.revision + 1,
    places: item.places.map((old) => old.overlay === overlay ? { overlay, place } : old) }));
  return Response.json(widgets[0]);
}

const widget = (places: WidgetView["places"]): WidgetView => ({ id: 7, record_id: "record-a", revision: 3, kind: "hot_words",
  name: "Wortliste", settings: { ...defaultHotWordsSettings() }, place: places.find(({ overlay }) => overlay === "main")?.place ??
    { x: 1, y: 2, sw: 3 }, places, shown_in: [], live: null, chat: "ok", overlay_outdated: false });

beforeEach(() => {
  scenes = [scene(), irl()];
  alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 })];
  widgets = [widget([{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }])];
  topfi = { scene_place: { x: 60, y: 30, sw: 20 } };
  sent = [];
  reads = [];
  gate = null;
  refuse = null;
  vi.mocked(confirmLive).mockReset().mockReturnValue(true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input).replace("/api/c/1234", "");
    const method = init.method ?? "GET";
    if (method !== "GET") {
      const call = { method, path, body: JSON.parse(String(init.body)) as Record<string, unknown> };
      sent.push(call);
      await gate;
      return answerWrite(call);
    }
    reads.push(path);
    switch (path) {
      case "/overlays": return Response.json({ overlays: scenes });
      case "/alerts": return Response.json({ alerts });
      case "/widgets": return Response.json({ widgets });
      case "/topfi": return Response.json(topfi);
      case "/config": return Response.json({ config: { alert_box: { preset: "16:9", ...mainSize } }, revision: 1 });
      default: return Response.json({});
    }
  }));
  // 1000 × 500: ein Pixel sind 0,1 % der Breite und 0,2 % der Höhe.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const [width, height] = this.matches("[data-scene-stage]") ? [1000, 500] : [0, 0];
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) };
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

let store: EditorStore;

/** Der Editor mit einer beliebigen Szene, ohne die Seite darum. */
function Harness({ sceneKey, ownStore }: { sceneKey: string; ownStore: EditorStore }) {
  const api = "/api/c/1234";
  const alertsQuery = useQuery({ queryKey: keys.alerts("1234"), queryFn: () => request<AlertsResponse>(`${api}/alerts`) });
  const configQuery = useQuery({ queryKey: keys.config("1234"), queryFn: () => request<ConfigResponse>(`${api}/config`) });
  const topfiQuery = useQuery({ queryKey: keys.topfi("1234"), queryFn: () => request<TopfiResponse>(`${api}/topfi`) });
  const widgetsQuery = useWidgets("1234");
  const config = useSceneConfig({ channelId: "1234", store: ownStore, query: configQuery });
  const { data: list } = useScenes("1234", { enabled: true });
  const shown = list?.find(({ key }) => key === sceneKey);
  const placements = useScenePlacements({ channelId: "1234", store: ownStore, scenes: list, mainSize: config.size,
    hasMainSize: config.hasSize, hasSceneSize: shown !== undefined, alertsQuery, configQuery, topfiQuery, widgetsQuery });
  return <>
    <SceneEditor store={ownStore} active requestLoading={false} sceneKey={sceneKey} title="Szene" sceneSize={shown ?? mainSize} mainSize={config.size}
      alerts={alertsQuery.data?.alerts ?? []} media={[]} overlayUrl="" topfiSubtitles config={config} placements={placements}
      onSelect={() => undefined} onOpenAlert={() => undefined} />
    <Toasts />
  </>;
}

const target = (id: string) => document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${id}"]`);
const row = (id: string) => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${id}"]`);
const rowNames = () => [...document.querySelectorAll(".scene-list-row strong")].map((name) => name.textContent);

async function openScene(sceneKey: string) {
  store = createEditorStore();
  const view = renderDashboard(<Harness sceneKey={sceneKey} ownStore={store} />);
  await waitFor(() => {
    expect(target("41")).toHaveAttribute("aria-disabled", "false");
    expect(reads).toContain("/overlays");
    expect(document.querySelector<HTMLElement>("[data-scene-stage]")!.style.aspectRatio)
      .toBe(sceneKey === "main" ? "1920 / 1080" : "1080 / 1920");
  });
  await act(async () => { await Promise.resolve(); });
  return { ...view, show: (key: string) => view.rerender(<Harness sceneKey={key} ownStore={store} />) };
}

function pointer(type: string, element: HTMLElement, clientX: number, clientY: number): void {
  const event = new window.Event(type, { bubbles: true });
  Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: clientX }, clientY: { value: clientY }, altKey: { value: true } });
  act(() => { element.dispatchEvent(event as unknown as Event); });
}
/** Ohne Einrasten (Alt), damit die Zahlen stimmen. */
function drag(id: string, [dx, dy]: [number, number], end = true): void {
  pointer("pointerdown", target(id)!, 200, 200);
  pointer("pointermove", target(id)!, 200 + dx, 200 + dy);
  if (end) pointer("pointerup", target(id)!, 200 + dx, 200 + dy);
}
async function type(id: string, label: string, value: string, isDone = true): Promise<HTMLElement> {
  fireEvent.click(row(id)!);
  const input = await screen.findByLabelText(label);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  if (isDone) fireEvent.keyDown(input, { key: "Enter" });
  return input;
}
/** Eine Rückfrage, die offen bleibt, bis der Test sie beantwortet. */
function holdQuestion(): (ok: boolean) => void {
  let answer!: (ok: boolean) => void;
  vi.mocked(confirmLive).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  return answer;
}

describe("Plätze einer weiteren Szene", () => {
  it("zeichnet einen Alert ohne eigenen Rahmen mit der Leinwand der ersten Szene", async () => {
    alerts = [alertWith(undefined, [{ overlay: "irl", on: true, place: { x: 5, y: 40, sw: 90 } }])];
    const resolve = vi.spyOn(editorPreview, "resolveEditorScene");
    await openScene("irl");
    const frame = target("41")!;
    expect(frame).toHaveStyle({ left: "5%", top: "40%", width: "90%" });
    expect(frame.style.aspectRatio).toBe("1920 / 1080");
    const height = Number(frame.querySelector("[data-scene-frame-geometry]")!.textContent!.split(",")[3]);
    expect(height).toBeCloseTo(90 * (1080 / 1920) * (1080 / 1920), 5);
    expect(resolve).toHaveBeenCalled();
    for (const [, , canvas] of resolve.mock.calls) expect(canvas).toEqual(mainSize);
  });

  it("nimmt für einen Alert ohne Eintrag den Platz aus seinem Rahmen", async () => {
    await openScene("irl");
    expect(target("41")).toHaveStyle({ left: "10%", top: "20%", width: "40%" });
  });

  it("schreibt beim Verschieben nur dort und lässt die erste Szene stehen", async () => {
    await openScene("irl");
    const before = reads.filter((path) => path === "/overlays").length;
    drag("41", [50, 10]);
    await waitFor(() => expect(sent).toEqual([{ method: "PUT", path: "/alerts/places", body: { overlay: "irl", alerts: [
      { id: 41, expected_revision: 3, expected_record_id: "scene-alert-record", on: false, x: 15, y: 22, sw: 40 }] } }]));
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    expect(target("41")).toHaveStyle({ left: "15%", top: "22%" });
    expect(alerts[0]!.doc.frame).toEqual({ w: 800, h: 400, x: 10, y: 20, sw: 40 });
    expect(alerts[0]!.places![0]!.place).toEqual({ x: 10, y: 20, sw: 40 });
    await waitFor(() => expect(reads.filter((path) => path === "/overlays").length).toBe(before + 1));
  });

  it("schickt den Zustand mit, den der Alert dort hat", async () => {
    alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 0, y: 50, sw: 60 } }])];
    await openScene("irl");
    await type("41", "Raid Breite %", "80");
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([{ overlay: "irl", alerts: [expect.objectContaining(
      { on: true, x: 0, y: 50, sw: 80 })] }]));
  });

  it("schreibt in der ersten Szene über denselben Weg, auch einen Alert ohne Rahmen", async () => {
    alerts = [alertWith(undefined)];
    await openScene("main");
    await type("41", "Raid X %", "7");
    await waitFor(() => expect(sent).toEqual([{ method: "PUT", path: "/alerts/places", body: { overlay: "main", alerts: [
      { id: 41, expected_revision: 3, expected_record_id: "scene-alert-record", on: true, x: 7, y: 0, sw: 100 }] } }]));
    await waitFor(() => expect(target("41")).toHaveStyle({ left: "7%" }));
    expect(alerts[0]!.doc.frame).toEqual({ ...mainSize, x: 7, y: 0, sw: 100 });
  });

  it("zeigt nur Widgets, die dort liegen, und Topfi nur in seiner Szene", async () => {
    widgets = [widget([{ overlay: "irl", place: { x: 50, y: 60, sw: 30 } }])];
    const { show } = await openScene("main");
    expect(rowNames()).toEqual(["Raid", "Topfi"]);
    expect(target("widget:7")).toBeNull();
    expect(target("topfi")).not.toBeNull();
    show("irl");
    await waitFor(() => expect(rowNames()).toEqual(["Raid", "Wortliste"]));
    expect(target("widget:7")).toHaveStyle({ left: "50%", top: "60%", width: "30%" });
    expect(target("topfi")).toBeNull();
    expect(document.querySelector('[data-scene-label="topfi"]')).toBeNull();
  });

  it("vergleicht und speichert den Platz eines Widgets in dieser Szene", async () => {
    await openScene("irl");
    await type("widget:7", "Wortliste X %", "50");
    expect(sent).toEqual([]);
    // Der Platz der ersten Szene ist hier eine Änderung.
    await type("widget:7", "Wortliste X %", "10");
    await waitFor(() => expect(sent).toEqual([{ method: "PUT", path: "/widgets/7", body: { overlay: "irl",
      place: { x: 10, y: 60, sw: 30 }, expected_revision: 3, expected_record_id: "record-a" } }]));
    await waitFor(() => expect(target("widget:7")).toHaveAttribute("aria-disabled", "false"));
    fireEvent.keyDown(target("widget:7")!, { key: "ArrowDown", shiftKey: true });
    expect(target("widget:7")).toHaveStyle({ left: "10%", top: "65%" });
    await waitFor(() => expect(sent[1]?.body).toMatchObject({ overlay: "irl", place: { x: 10, y: 65, sw: 30 } }));
  });

  it("nennt bei Topfi die Szene, in der die Geste begann", async () => {
    scenes = [scene({ topfi: false }), irl({ topfi: true })];
    await openScene("irl");
    await waitFor(() => expect(target("topfi")).toHaveAttribute("aria-disabled", "false"));
    drag("topfi", [-100, 0]);
    await waitFor(() => expect(sent).toEqual([{ method: "PUT", path: "/topfi", body: { scene_place: { x: 50 },
      expected_scene_place: { x: 60, y: 30, sw: 20 }, expected_overlay: "irl" } }]));
  });

  it("sagt, wie weit Topfi in einer schmaleren Szene nach unten reicht", async () => {
    scenes = [scene({ topfi: false }), irl({ topfi: true })];
    topfi = { scene_place: { x: 10, y: 0, sw: 40 } };
    await openScene("irl");
    fireEvent.click(await waitFor(() => row("topfi")!));
    expect(await screen.findByText("In dieser Szene reicht Topfi höchstens bis Y 28,9.")).toBeInTheDocument();
    await type("topfi", "Topfi Y %", "60");
    expect(screen.getByLabelText("Topfi Y %")).toHaveValue(28.89);
  });

  it("sagt das in einer Szene in 16:9 nicht", async () => {
    await openScene("main");
    fireEvent.click(row("topfi")!);
    expect(await screen.findByText("Festes Widget, immer quadratisch.")).toBeInTheDocument();
    expect(screen.queryByText(/höchstens bis Y/u)).toBeNull();
  });
});

describe("„An Inhalt anpassen“", () => {
  const crop = () => screen.queryByRole("button", { name: "An Inhalt anpassen: Raid" });

  it("gibt es nur in der ersten Szene", async () => {
    const { show } = await openScene("irl");
    fireEvent.click(row("41")!);
    expect(crop()).toBeNull();
    show("main");
    await waitFor(() => expect(crop()).not.toBeNull());
  });

  it("nennt danach die weiteren Szenen, in denen der Alert an ist", async () => {
    scenes = [scene(), irl(), irl({ key: "aus", name: "Aus" })];
    alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 0, y: 50, sw: 60 } },
      { overlay: "aus", on: false, place: { x: 0, y: 50, sw: 60 } }])];
    await openScene("main");
    fireEvent.click(crop()!);
    expect(await screen.findByText("Rahmen angepasst. In IRL hat der Alert jetzt eine andere Höhe: Prüfe dort den Platz.")).toBeInTheDocument();
    expect(sent.map(({ path }) => path)).toEqual(["/alerts/41"]);
  });

  it("meldet ohne weitere Szene nichts", async () => {
    await openScene("main");
    fireEvent.click(crop()!);
    await waitFor(() => expect(alerts[0]!.revision).toBe(4));
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    expect(screen.queryByText(/Rahmen angepasst/u)).toBeNull();
  });
});

describe("Offener Entwurf im Alert-Editor", () => {
  function draft(): void {
    const { doc, name, id, record_id: recordId, revision } = alerts[0]!;
    act(() => {
      store.actions.setDocument(doc, name, { id, recordId, revision }, true);
      store.actions.setName("Entwurf");
    });
  }

  it("bleibt nach dem Verschieben in einer weiteren Szene speicherbar", async () => {
    await openScene("irl");
    draft();
    await type("41", "Raid X %", "33");
    await waitFor(() => expect(store.getSnapshot().alert.revision).toBe(4));
    expect(store.getSnapshot()).toMatchObject({ name: "Entwurf", dirty: true, editorConflict: false, canUndo: true });
  });

  it("behält seinen Stand, wenn sich der Rahmen geändert hat", async () => {
    await openScene("main");
    draft();
    await type("41", "Raid X %", "33");
    await waitFor(() => expect(alerts[0]!.revision).toBe(4));
    await waitFor(() => expect(target("41")).toHaveAttribute("aria-disabled", "false"));
    expect(store.getSnapshot().alert.revision).toBe(3);
  });
});

describe("Zwei Personen", () => {
  it.each(["revision_conflict", "record_identity_conflict", "alert_not_found"])("lädt nach %s alle Alerts neu und schreibt nichts", async (error) => {
    await openScene("irl");
    alerts = [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: true, place: { x: 70, y: 5, sw: 25 } }], { revision: 8 }),
      alertWith(undefined, [], { id: 42, record_id: "other", name: "Neu dazu" })];
    refuse = () => { refuse = null; return Response.json({ error, id: 41 }, { status: error === "alert_not_found" ? 404 : 409 }); };
    drag("41", [50, 0]);
    expect(await screen.findByText(conflictText)).toBeInTheDocument();
    await waitFor(() => expect(target("41")).toHaveStyle({ left: "70%", top: "5%", width: "25%" }));
    expect(rowNames()).toContain("Neu dazu");
    expect(sent).toHaveLength(1);
  });

  it("nennt den Grund, wenn es die Szene nicht mehr gibt, und lädt die Szenen neu", async () => {
    await openScene("irl");
    const before = reads.filter((path) => path === "/overlays").length;
    refuse = () => Response.json({ error: "overlay_not_found" }, { status: 404 });
    drag("41", [50, 0]);
    expect(await screen.findByText("Diese Szene gibt es nicht mehr.")).toBeInTheDocument();
    await waitFor(() => expect(target("41")).toHaveStyle({ left: "10%" }));
    await waitFor(() => expect(reads.filter((path) => path === "/overlays").length).toBe(before + 1));
  });

  it("lädt die Szenen auch neu, wenn ein Widget dort nicht mehr platziert werden kann", async () => {
    await openScene("irl");
    const before = reads.filter((path) => path === "/overlays").length;
    refuse = () => Response.json({ error: "overlay_not_found" }, { status: 404 });
    drag("widget:7", [50, 0]);
    expect(await screen.findByText("Diese Szene gibt es nicht mehr.")).toBeInTheDocument();
    await waitFor(() => expect(reads.filter((path) => path === "/overlays").length).toBeGreaterThan(before));
  });

  it("schreibt Topfi nicht, wenn er während der Rückfrage verlegt wurde", async () => {
    await openScene("main");
    const answer = holdQuestion();
    drag("topfi", [-100, 0]);
    expect(target("topfi")).toHaveStyle({ left: "50%" });
    // Ein anderer Tab: gleiche Prozentwerte, andere Szene.
    scenes = [scene({ topfi: false }), irl({ topfi: true })];
    await act(async () => { answer(true); });
    expect(await screen.findByText(conflictText)).toBeInTheDocument();
    expect(sent.map(({ body }) => body.expected_overlay)).toEqual(["main"]);
    expect(topfi.scene_place).toEqual({ x: 60, y: 30, sw: 20 });
    await waitFor(() => expect(target("topfi")).toBeNull());
  });
});

describe("Wechsel der Szene", () => {
  const mainAlert = { left: "10%", top: "20%" };

  /** Je Ziel: eine Geste in „IRL“, wo sie hingehört, und der Platz des Ziels in der ersten Szene. */
  const cases = [
    { id: "41", wanted: { overlay: "irl", alerts: [expect.objectContaining({ x: 15, y: 20, sw: 40 })] }, inMain: mainAlert },
    { id: "widget:7", wanted: expect.objectContaining({ overlay: "irl", place: { x: 55, y: 60, sw: 30 } }) as unknown,
      inMain: { left: "10%", top: "20%" } }
  ];

  it.each(cases)("während der Rückfrage: $id landet in der Szene, in der die Geste begann", async ({ id, wanted, inMain }) => {
    const { show } = await openScene("irl");
    const answer = holdQuestion();
    drag(id, [50, 0]);
    show("main");
    await waitFor(() => expect(target(id)).toHaveStyle(inMain));
    await act(async () => { answer(true); });
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([wanted]));
    await waitFor(() => expect(target(id)).toHaveAttribute("aria-disabled", "false"));
    expect(target(id)).toHaveStyle(inMain);
  });

  it.each(cases)("während des Speicherns: $id bleibt in der anderen Szene stehen und so lange gesperrt", async ({ id, wanted, inMain }) => {
    let release!: () => void;
    gate = new Promise((resolve) => { release = resolve; });
    const { show } = await openScene("irl");
    drag(id, [50, 0]);
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([wanted]));
    show("main");
    await waitFor(() => expect(target(id)).toHaveStyle(inMain));
    expect(target(id)).toHaveAttribute("aria-disabled", "true");
    await act(async () => { release(); });
    await waitFor(() => expect(target(id)).toHaveAttribute("aria-disabled", "false"));
    expect(target(id)).toHaveStyle(inMain);
    expect(sent).toHaveLength(1);
  });

  it.each(cases)("bei ruhenden Pfeiltasten: $id wird in der alten Szene geschrieben", async ({ id, wanted, inMain }) => {
    const { show } = await openScene("irl");
    fireEvent.click(row(id)!);
    fireEvent.keyDown(target(id)!, { key: "ArrowRight", shiftKey: true });
    expect(sent).toEqual([]);
    show("main");
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([wanted]));
    await waitFor(() => expect(target(id)).toHaveAttribute("aria-disabled", "false"));
    expect(target(id)).toHaveStyle(inMain);
  });

  it("bei ruhenden Pfeiltasten auf Topfi gilt die Szene, in der er da lag", async () => {
    const { show } = await openScene("main");
    fireEvent.click(row("topfi")!);
    fireEvent.keyDown(target("topfi")!, { key: "ArrowLeft", shiftKey: true });
    show("irl");
    await waitFor(() => expect(sent.map(({ body }) => body)).toEqual([expect.objectContaining(
      { scene_place: { x: 55 }, expected_overlay: "main" })]));
    expect(target("topfi")).toBeNull();
  });

  it.each(["41", "widget:7"])("mitten im Ziehen von %s bricht die Geste ab", async (id) => {
    const { show } = await openScene("irl");
    drag(id, [50, 0], false);
    show("main");
    await waitFor(() => expect(target(id)).toHaveStyle({ left: "10%", top: "20%" }));
    pointer("pointermove", target(id)!, 300, 200);
    pointer("pointerup", target(id)!, 300, 200);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(sent).toEqual([]);
    expect(target(id)).toHaveStyle({ left: "10%", top: "20%" });
  });

  it("übernimmt eine getippte Zahl nicht in die andere Szene", async () => {
    const { show } = await openScene("irl");
    await type("widget:7", "Wortliste X %", "77", false);
    show("main");
    // Jede Szene beginnt mit eigener Auswahl.
    fireEvent.click(await waitFor(() => row("widget:7")!));
    const input = await screen.findByLabelText("Wortliste X %");
    await waitFor(() => expect(input).toHaveValue(10));
    fireEvent.blur(input);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(sent).toEqual([]);
  });
});
