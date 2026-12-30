import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { request } from "../../src/dashboard/data/api";
import { keys } from "../../src/dashboard/data/keys";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import { useScenes } from "../../src/dashboard/scenes/scene-data";
import { SceneEditor } from "../../src/dashboard/scenes/SceneEditor";
import type { SceneRequest } from "../../src/dashboard/scenes/scene-geometry";
import { useSceneConfig, useSceneSize, type ConfigResponse } from "../../src/dashboard/scenes/use-scene-config";
import { useScenePlacements, type AlertsResponse, type TopfiResponse } from "../../src/dashboard/scenes/use-scene-placements";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { useWidgets } from "../../src/dashboard/widgets/widget-data";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { AlertPlaceInfo, OverlayInfo } from "../../src/shared/overlays";
import type { AlertFrame } from "../../src/shared/types";
import { DEFAULT_WIDGET_PLACE, type WidgetPlace, type WidgetView } from "../../src/shared/widgets";
import { sceneAlert } from "./scene-test-utils";
import { renderDashboard } from "./test-utils";

// Der Szenen-Editor mit einem kleinen Server dahinter. Die Testdatei ersetzt `confirmLive` durch `vi.fn`.

export const mainSize = { w: 1920, h: 1080 };
const portrait = { w: 1080, h: 1920 };

export const scene = (patch: Partial<OverlayInfo> = {}): OverlayInfo => ({ key: "main", record_id: null, revision: null, name: "Gaming",
  ...mainSize, url: "https://x.test/o/main", alerts: 1, widgets: 1, topfi: true, connected: 0, ...patch });
export const irl = (patch: Partial<OverlayInfo> = {}) => scene({ key: "irl", record_id: "rec-irl", revision: 1, name: "IRL", ...portrait,
  topfi: false, ...patch });

export interface Sent { method: string; path: string; body: Record<string, unknown> }
interface PlacesBody { overlay: string; alerts: Array<{ id: number; expected_revision: number; on: boolean } & Partial<WidgetPlace>> }

/** Der Kanal, wie ihn der Server kennt. */
export const server = {
  scenes: [] as OverlayInfo[],
  alerts: [] as EditorAlert[],
  widgets: [] as WidgetView[],
  topfi: { scene_place: { x: 60, y: 30, sw: 20 } },
  sent: [] as Sent[],
  reads: [] as string[],
  /** Hält jeden Schreibaufruf auf, bis er freigegeben ist. */
  gate: null as Promise<void> | null,
  refuse: null as ((call: Sent) => Response | null) | null,
  topfiSettingsOpened: 0
};

export function alertWith(frame: AlertFrame | undefined, further: AlertPlaceInfo[] = [], patch: Partial<EditorAlert> = {}): EditorAlert {
  const base = sceneAlert();
  const place = frame ? { x: frame.x, y: frame.y, sw: frame.sw } : null;
  return { ...base, doc: { ...base.doc, ...(frame ? { frame } : {}) }, places: [{ overlay: "main", on: true, place }, ...further], ...patch };
}

function placeAlerts({ overlay, alerts: wanted }: PlacesBody): Response {
  if (!server.scenes.some(({ key }) => key === overlay)) return Response.json({ error: "overlay_not_found" }, { status: 404 });
  for (const item of wanted) {
    const found = server.alerts.find(({ id }) => id === item.id);
    if (!found) return Response.json({ error: "alert_not_found", id: item.id }, { status: 404 });
    if (found.revision !== item.expected_revision) return Response.json({ error: "revision_conflict", id: item.id }, { status: 409 });
  }
  const placed = wanted.map(({ id, on, x, y, sw }) => {
    const found = server.alerts.find((item) => item.id === id)!;
    const old = found.places!.find((item) => item.overlay === overlay)?.place ?? null;
    // Ohne Platz bleibt der Alert dort, wo er ist.
    const place = x === undefined || y === undefined || sw === undefined ? old : { x, y, sw };
    const frame = overlay === "main" && place ? { ...(found.doc.frame ?? mainSize), ...place } : found.doc.frame;
    const saved = { ...found, revision: found.revision + 1, doc: frame ? { ...found.doc, frame } : found.doc,
      places: [...found.places!.filter((item) => item.overlay !== overlay), { overlay, on, place }] };
    server.alerts = server.alerts.map((item) => item === found ? saved : item);
    return { id, record_id: saved.record_id, revision: saved.revision, frame: frame ?? null, places: saved.places };
  });
  return Response.json({ alerts: placed });
}

function answerWrite(call: Sent): Response {
  const special = server.refuse?.(call);
  if (special) return special;
  const { path, body } = call;
  if (path === "/alerts/places") return placeAlerts(body as unknown as PlacesBody);
  if (path === "/topfi/overlay") {
    server.scenes = server.scenes.map((item) => ({ ...item, topfi: item.key === body.overlay }));
    return Response.json({ overlay: body.overlay });
  }
  if (path === "/topfi") {
    const holder = server.scenes.find((item) => item.topfi)!.key;
    if (body.expected_overlay !== holder) return Response.json({ error: "revision_conflict" }, { status: 409 });
    server.topfi = { ...server.topfi, scene_place: { ...server.topfi.scene_place, ...body.scene_place as object } };
    return Response.json(server.topfi);
  }
  if (path === "/alerts/41") {
    server.alerts = server.alerts.map((item) => item.id === 41 ? { ...item, doc: body.doc as EditorAlert["doc"], revision: item.revision + 1 } : item);
    return Response.json(server.alerts.find(({ id }) => id === 41));
  }
  const [, widgetId, action] = /^\/widgets\/(\d+)(?:\/(show|hide))?$/u.exec(path) ?? [];
  const found = server.widgets.find(({ id }) => id === Number(widgetId));
  if (!found) return Response.json({ error: "widget_not_found" }, { status: 404 });
  const { overlay, place } = body as { overlay: string; place?: WidgetPlace | null };
  const others = found.places.filter((item) => item.overlay !== overlay);
  const hidden = found.shown_in.filter((key) => key !== overlay);
  // Ein- und Ausblenden lässt die Revision stehen.
  const saved = action ? { ...found, shown_in: action === "show" ? [...hidden, overlay] : hidden }
    : { ...found, revision: found.revision + 1, places: place ? [...others, { overlay, place }] : others,
      shown_in: place ? found.shown_in : hidden };
  server.widgets = server.widgets.map((item) => item === found ? saved : item);
  return action ? new Response(null, { status: 204 }) : Response.json(saved);
}

/** Eingeblendet ist es nur in der ersten Szene. */
export const widget = (places: WidgetView["places"], patch: Partial<WidgetView> = {}): WidgetView => ({ id: 7, record_id: "record-a", revision: 3,
  kind: "hot_words", name: "Wortliste", settings: { ...defaultHotWordsSettings() },
  place: places.find(({ overlay }) => overlay === "main")?.place ?? DEFAULT_WIDGET_PLACE, places,
  shown_in: places.some(({ overlay }) => overlay === "main") ? ["main"] : [], live: null, chat: "ok", overlay_outdated: false, ...patch });

/** Gehört in `beforeEach`; aufgeräumt wird mit `vi.restoreAllMocks` und `vi.unstubAllGlobals`. */
export function startServer(): void {
  Object.assign(server, {
    scenes: [scene(), irl()],
    alerts: [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 })],
    widgets: [widget([{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }])],
    topfi: { scene_place: { x: 60, y: 30, sw: 20 } }, sent: [], reads: [], gate: null, refuse: null, topfiSettingsOpened: 0
  } satisfies typeof server);
  vi.mocked(confirmLive).mockReset().mockReturnValue(true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input).replace("/api/c/1234", "");
    const method = init.method ?? "GET";
    if (method !== "GET") {
      const call = { method, path, body: JSON.parse(String(init.body)) as Record<string, unknown> };
      server.sent.push(call);
      await server.gate;
      return answerWrite(call);
    }
    server.reads.push(path);
    switch (path) {
      case "/overlays": return Response.json({ overlays: server.scenes });
      case "/alerts": return Response.json({ alerts: server.alerts });
      case "/widgets": return Response.json({ widgets: server.widgets });
      case "/topfi": return Response.json(server.topfi);
      case "/config": return Response.json({ config: { alert_box: { preset: "16:9", ...mainSize } }, revision: 1 });
      default: return Response.json({});
    }
  }));
  // 1000 × 500: ein Pixel sind 0,1 % der Breite und 0,2 % der Höhe.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const [width, height] = this.matches("[data-scene-stage]") ? [1000, 500] : [0, 0];
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) };
  });
}

/** Der Editor mit einer beliebigen Szene, ohne die Seite darum. */
function Harness({ sceneKey, ownStore, request: jump }: { sceneKey: string; ownStore: EditorStore; request?: SceneRequest }) {
  const api = "/api/c/1234";
  const alertsQuery = useQuery({ queryKey: keys.alerts("1234"), queryFn: () => request<AlertsResponse>(`${api}/alerts`) });
  const configQuery = useQuery({ queryKey: keys.config("1234"), queryFn: () => request<ConfigResponse>(`${api}/config`) });
  const topfiQuery = useQuery({ queryKey: keys.topfi("1234"), queryFn: () => request<TopfiResponse>(`${api}/topfi`) });
  const widgetsQuery = useWidgets("1234", { poll: true });
  const config = useSceneConfig({ channelId: "1234", store: ownStore, query: configQuery });
  const { data: list } = useScenes("1234", { enabled: true });
  const shown = list?.find(({ key }) => key === sceneKey);
  const placements = useScenePlacements({ channelId: "1234", store: ownStore, scenes: list, mainSize: config.size,
    hasMainSize: config.hasSize, hasSceneSize: shown !== undefined, alertsQuery, configQuery, topfiQuery, widgetsQuery });
  const size = useSceneSize({ channelId: "1234", store: ownStore, config, info: shown, active: true, onChange: () => undefined,
    shown: { key: sceneKey, state: shown ? "ready" : "loading", size: shown ?? null } });
  return <>
    <SceneEditor channelId="1234" role="owner" info={shown} active request={jump} requestLoading={false} sceneKey={sceneKey}
      sceneSize={shown ?? mainSize} mainSize={config.size} alerts={alertsQuery.data?.alerts ?? []} media={[]} topfiSubtitles
      config={config} size={size} placements={placements} onSelect={() => undefined} onOpenList={() => undefined}
      onOpenAlert={() => undefined} onOpenTopfiSettings={() => { server.topfiSettingsOpened += 1; }} />
    <Toasts />
  </>;
}

export const target = (id: string) => document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${id}"]`);
export const row = (id: string) => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${id}"]`);
export const rowNames = () => [...document.querySelectorAll(".scene-list-row strong")].map((name) => name.textContent);

export async function openScene(sceneKey: string) {
  const store = createEditorStore();
  const view = renderDashboard(<Harness sceneKey={sceneKey} ownStore={store} />);
  await waitFor(() => {
    expect(row("41")).toHaveAttribute("tabindex", "0");
    expect(row("41")).not.toHaveClass("is-disabled");
    expect(server.reads).toContain("/overlays");
    expect(document.querySelector<HTMLElement>("[data-scene-stage]")!.style.aspectRatio)
      .toBe(sceneKey === "main" ? "1920 / 1080" : "1080 / 1920");
  });
  await act(async () => { await Promise.resolve(); });
  return { ...view, store,
    show: (key: string, jump?: SceneRequest) => view.rerender(<Harness sceneKey={key} ownStore={store} request={jump} />) };
}

export function pointer(type: string, element: HTMLElement, clientX: number, clientY: number, keys: { shiftKey?: boolean } = {}): void {
  const event = new window.Event(type, { bubbles: true });
  Object.defineProperties(event, { pointerId: { value: 1 }, clientX: { value: clientX }, clientY: { value: clientY }, altKey: { value: true },
    shiftKey: { value: keys.shiftKey ?? false } });
  act(() => { element.dispatchEvent(event as unknown as Event); });
}
/** Ohne Einrasten (Alt), damit die Zahlen stimmen. */
export function drag(id: string, [dx, dy]: [number, number], end = true): void {
  // Was hier aus ist, steht erst auf der Bühne, wenn es gewählt ist.
  if (!target(id)) fireEvent.click(row(id)!);
  pointer("pointerdown", target(id)!, 200, 200);
  pointer("pointermove", target(id)!, 200 + dx, 200 + dy);
  if (end) pointer("pointerup", target(id)!, 200 + dx, 200 + dy);
}
export async function type(id: string, label: string, value: string, isDone = true): Promise<HTMLElement> {
  fireEvent.click(row(id)!);
  const input = await screen.findByLabelText(label);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  if (isDone) fireEvent.keyDown(input, { key: "Enter" });
  return input;
}
/** Eine Rückfrage, die offen bleibt, bis der Test sie beantwortet. */
export function holdQuestion(): (ok: boolean) => void {
  let answer!: (ok: boolean) => void;
  vi.mocked(confirmLive).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  return answer;
}
