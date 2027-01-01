import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, vi } from "vitest";
import { request } from "../../src/dashboard/data/api";
import { keys } from "../../src/dashboard/data/keys";
import type { EditorAlert, EditorMedia, EditorPreviewRule } from "../../src/dashboard/editor/preview";
import { createEditorStore, type EditorStore } from "../../src/dashboard/editor/store";
import { useScenes } from "../../src/dashboard/scenes/scene-data";
import { SceneEditor } from "../../src/dashboard/scenes/SceneEditor";
import type { SceneRequest } from "../../src/dashboard/scenes/scene-geometry";
import { useSceneConfig, type ConfigResponse } from "../../src/dashboard/scenes/use-scene-config";
import { useSceneDraft, type AlertsResponse, type SceneEdits, type TopfiResponse } from "../../src/dashboard/scenes/use-scene-draft";
import { useCreateAlert } from "../../src/dashboard/scenes/use-create-alert";
import { confirmLive } from "../../src/dashboard/shell/live-ask";
import { SaveBar } from "../../src/dashboard/shell/SaveBar";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { useWidgets } from "../../src/dashboard/widgets/widget-data";
import { defaultHotWordsSettings } from "../../src/shared/hot-words";
import type { AlertPlaceInfo, OverlayInfo, SceneContent } from "../../src/shared/overlays";
import type { AlertFrame } from "../../src/shared/types";
import { DEFAULT_WIDGET_PLACE, widgetKindInfo, type WidgetView } from "../../src/shared/widgets";
import { applyContent, storedAddresses } from "./scene-content-server";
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

/** Der Kanal, wie ihn der Server kennt. */
export const server = {
  scenes: [] as OverlayInfo[],
  alerts: [] as EditorAlert[],
  widgets: [] as WidgetView[],
  topfi: { scene_place: { x: 60, y: 30, sw: 20 } },
  mainSize: { w: 1920, h: 1080 },
  media: [] as EditorMedia[],
  rules: [] as EditorPreviewRule[] | undefined,
  sceneRules: [] as Array<{ record_id?: string; event_type?: string; position?: number; is_fallback?: boolean; include_gifts?: boolean;
    always_actions?: Array<{ type?: string; alert_id?: number }>;
    choices?: Array<{ actions?: Array<{ type?: string; alert_id?: number }> }> }>,
  mediaStatus: "ready" as "ready" | "loading" | "error",
  sent: [] as Sent[],
  reads: [] as string[],
  /** Hält jeden Schreibaufruf auf, bis er freigegeben ist. */
  gate: null as Promise<void> | null,
  refuse: null as ((call: Sent) => Response | null) | null,
  /** Schreibt einen Szenenauftrag serverseitig, verliert aber seine Antwort. */
  loseAfterWrite: false,
  /** Beantwortet jeden Leseaufruf anders. */
  misread: null as ((path: string) => Response | Promise<Response> | null) | null,
  topfiSettingsOpened: 0, alertsOpened: 0, alertIdsOpened: [] as number[], rulesOpened: 0, widgetsOpened: [] as number[]
};

/** Der Entwurf des offenen Editors, für das, was noch kein Feld hat. */
export const editor = { edits: null as SceneEdits | null, createAlert: null as ReturnType<typeof useCreateAlert> | null };

export function alertWith(frame: AlertFrame | undefined, further: AlertPlaceInfo[] = [], patch: Partial<EditorAlert> = {}): EditorAlert {
  const base = sceneAlert();
  const place = frame ? { x: frame.x, y: frame.y, sw: frame.sw } : null;
  return { ...base, doc: { ...base.doc, ...(frame ? { frame } : {}) }, places: [{ overlay: "main", on: true, place }, ...further], ...patch };
}

/** Übernimmt, was „Speichern“ schickt. */
function saveContent(key: string, body: SceneContent): Response {
  const { x, y, sw } = server.topfi.scene_place;
  const saved = applyContent({ scenes: server.scenes, alerts: server.alerts, widgets: server.widgets, topfi: { x, y, sw },
    rules: server.sceneRules, mainSize: server.mainSize }, key, body);
  if (saved instanceof Response) return saved;
  const { topfi, rules, ...rest } = saved.state;
  Object.assign(server, rest, { sceneRules: rules ?? [], topfi: { scene_place: topfi } });
  return saved.answer;
}

function answerWrite(call: Sent): Response {
  const special = server.refuse?.(call);
  if (special) return special;
  const { path, body } = call;
  if (path === "/test") return Response.json({ ok: true });
  if (path === "/alerts" && call.method === "POST") {
    const id = Math.max(0, ...server.alerts.map((item) => item.id)) + 1;
    const created: EditorAlert = { id, record_id: `rec-alert-${String(id)}`, name: String(body.name), revision: 1,
      doc: body.doc as EditorAlert["doc"], places: [] };
    server.alerts = [...server.alerts, created];
    return Response.json(created, { status: 201 });
  }
  if (path === "/widgets" && call.method === "POST") return Response.json(createWidget(String(body.kind), String(body.name)));
  const content = /^\/overlays\/([^/]+)\/content$/u.exec(path);
  if (content) return saveContent(content[1]!, body as SceneContent);
  if (path === "/config") return Response.json({ config: { alert_box: { preset: "16:9", ...server.mainSize }, scene_bg: body.scene_bg }, revision: 2 });
  const renamed = server.scenes.find(({ key }) => path === `/overlays/${key}`);
  if (renamed) {
    const saved = { ...renamed, name: String(body.name), revision: renamed.revision && renamed.revision + 1 };
    server.scenes = server.scenes.map((item) => item === renamed ? saved : item);
    return Response.json(saved);
  }
  return Response.json({ error: "not_found" }, { status: 404 });
}

/** Eingeblendet ist es nur in der ersten Szene. */
export const widget = (places: WidgetView["places"], patch: Partial<WidgetView> = {}): WidgetView => ({ id: 7, record_id: "record-a", revision: 3,
  kind: "hot_words", name: "Wortliste", settings: { ...defaultHotWordsSettings() },
  place: places.find(({ overlay }) => overlay === "main")?.place ?? DEFAULT_WIDGET_PLACE, places,
  shown_in: places.some(({ overlay }) => overlay === "main") ? ["main"] : [], live: null, chat: "ok", overlay_outdated: false, overlay_denied: false, content_print: "abdruck", address_host: null, address_revision: null, ...patch });

/** Wie die Route: Das Neue liegt in keiner Szene. */
export function createWidget(kind: string, name: string): WidgetView {
  const id = Math.max(0, ...server.widgets.map((item) => item.id)) + 1;
  const created = widget([], { id, record_id: `rec-new-${String(id)}`, revision: 1, kind, name, settings: { ...widgetKindInfo(kind)!.defaults() } });
  server.widgets = [...server.widgets, created];
  return created;
}

/** Gehört in `beforeEach`; aufgeräumt wird mit `vi.restoreAllMocks` und `vi.unstubAllGlobals`. */
export function startServer(): void {
  storedAddresses.clear();
  Object.assign(server, {
    scenes: [scene(), irl()],
    // In „IRL“ liegt er auch, dort ist er aus.
    alerts: [alertWith({ w: 800, h: 400, x: 10, y: 20, sw: 40 }, [{ overlay: "irl", on: false, place: null }])],
    widgets: [widget([{ overlay: "main", place: { x: 10, y: 20, sw: 20 } }, { overlay: "irl", place: { x: 50, y: 60, sw: 30 } }])],
    topfi: { scene_place: { x: 60, y: 30, sw: 20 } }, mainSize: { ...mainSize }, media: [], rules: [], mediaStatus: "ready", sent: [], reads: [], gate: null, refuse: null,
    misread: null, loseAfterWrite: false, sceneRules: [], topfiSettingsOpened: 0, alertsOpened: 0, alertIdsOpened: [], rulesOpened: 0, widgetsOpened: []
  } satisfies typeof server);
  vi.mocked(confirmLive).mockReset().mockReturnValue(true);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input).replace("/api/c/1234", "");
    const method = init.method ?? "GET";
    if (method !== "GET") {
      const call = { method, path, body: JSON.parse(String(init.body)) as Record<string, unknown> };
      server.sent.push(call);
      const answer = Promise.resolve(server.gate).then(() => {
        const response = answerWrite(call);
        if (server.loseAfterWrite && path.endsWith("/content") && response.ok) {
          server.loseAfterWrite = false;
          throw new TypeError("offline");
        }
        return response;
      });
      const { signal } = init;
      if (!signal) return answer;
      // Wie `fetch`: Nach dem Abbruch kommt nichts mehr an, der Server arbeitet trotzdem weiter.
      return Promise.race([answer, new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })]);
    }
    server.reads.push(path);
    const special = server.misread?.(path);
    if (special) return special;
    switch (path) {
      case "/overlays": return Response.json({ overlays: server.scenes });
      case "/alerts": return Response.json({ alerts: server.alerts });
      case "/rules": return Response.json({ rules: server.sceneRules });
      case "/widgets": return Response.json({ widgets: server.widgets });
      case "/topfi": return Response.json(server.topfi);
      case "/config": return Response.json({ config: { alert_box: { preset: "16:9", ...server.mainSize } }, revision: 1 });
      default: return Response.json({});
    }
  }));
  // 1000 × 500: ein Pixel sind 0,1 % der Breite und 0,2 % der Höhe.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const [width, height] = this.matches("[data-scene-stage]") ? [1000, 500] : [0, 0];
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) };
  });
}

const openWidget = (id: number): void => { server.widgetsOpened.push(id); };

/** Der Editor mit einer beliebigen Szene, ohne die Seite darum. */
function Harness({ sceneKey, ownStore, request: jump }: { sceneKey: string; ownStore: EditorStore; request?: SceneRequest }) {
  const api = "/api/c/1234";
  const alertsQuery = useQuery({ queryKey: keys.alerts("1234"), queryFn: () => request<AlertsResponse>(`${api}/alerts`) });
  const configQuery = useQuery({ queryKey: keys.config("1234"), queryFn: () => request<ConfigResponse>(`${api}/config`) });
  const topfiQuery = useQuery({ queryKey: keys.topfi("1234"), queryFn: () => request<TopfiResponse>(`${api}/topfi`) });
  const widgetsQuery = useWidgets("1234", { poll: true });
  const testSource = { rules: server.rules, mediaStatus: server.mediaStatus };
  const config = useSceneConfig({ channelId: "1234", store: ownStore, query: configQuery });
  const scenesQuery = useScenes("1234", { enabled: true });
  const { data: list } = scenesQuery;
  const shown = list?.find(({ key }) => key === sceneKey);
  const edits = useSceneDraft({ channelId: "1234", store: ownStore, active: true, backgroundPending: config.backgroundPending,
    shown: { key: sceneKey, state: shown || sceneKey === "main" ? "ready" : list ? "gone" : "loading" },
    alertsQuery, configQuery, topfiQuery, widgetsQuery, scenesQuery, onOpenWidget: openWidget,
    onOpenAlerts: (id) => { server.alertsOpened += 1; if (id !== undefined) server.alertIdsOpened.push(id); },
    onOpenRules: () => { server.rulesOpened += 1; } });
  const createAlert = useCreateAlert("1234", true, sceneKey);
  useEffect(() => { editor.edits = edits; editor.createAlert = createAlert; });
  return <>
    <SceneEditor channelId="1234" role="owner" info={shown} active request={jump} requestLoading={false} sceneKey={sceneKey}
      alerts={edits.alerts} media={server.media} topfiSubtitles config={config} edits={edits} testSource={testSource} onOpenList={() => undefined}
      onOpenAlert={() => { server.alertsOpened += 1; }} onOpenTopfiSettings={() => { server.topfiSettingsOpened += 1; }}
      onOpenWidget={openWidget} />
    <SaveBar activeSection="scene" />
    <Toasts />
  </>;
}

export const target = (id: string) => document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${id}"]`);
export const row = (id: string) => document.querySelector<HTMLElement>(`.scene-list-row[data-target-id="${id}"]`);
export const eye = (id: string) => row(id)!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
/** ✕ und „Zurückholen“ an der Zeile. */
export const removeAt = (id: string) => within(row(id)!).getByRole("button", { name: /^Entfernen: / });
export const restoreAt = (id: string) => within(row(id)!).getByRole("button", { name: /^Zurückholen: / });
/** Ein Knopf, Schalter oder Link rechts zum Gewählten. */
export const inValues = () => within(document.querySelector<HTMLElement>("[data-scene-values]")!);
/** Über das Fenster „Hinzufügen“. */
export function addHere(id: string): void {
  if (!screen.queryByRole("dialog")) fireEvent.click(document.querySelector("[data-scene-list] [data-scene-add]")!);
  fireEvent.click(screen.getByRole("dialog").querySelector(`[data-add-target="${id}"]`)!);
}
export const rowNames = () => [...document.querySelectorAll(".scene-list-row strong")].map((name) => name.textContent);

export async function openScene(sceneKey: string) {
  const store = createEditorStore();
  const view = renderDashboard(<Harness sceneKey={sceneKey} ownStore={store} />);
  await waitFor(() => {
    expect(row("41")).toBeInTheDocument();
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
  // Was hier aus ist, steht nur auf der Bühne, solange seine Zeile den Fokus hat.
  if (!target(id)) act(() => row(id)!.focus());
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

export const saveButton = () => document.querySelector<HTMLButtonElement>("[data-page-save]")!;
export const saveState = () => document.querySelector("[data-page-save-state]")!.textContent;
/** Was „Speichern“ geschickt hat. */
export const contents = () => server.sent.filter(({ path }) => path.endsWith("/content")).map(({ body }) => body as SceneContent);
export const isOpen = () => document.querySelector(".scene-placement-status")!.getAttribute("data-scene-placement-ready") === "true";
/** Wartet, bis der Editor wieder offen ist. Die Leiste erfährt es erst aus einem Effekt, also etwas nach dem Editor selbst. */
export const reopened = () => waitFor(() => { expect(isOpen()).toBe(true); expect(saveState()).not.toBe("Speichert …"); });
/** Speichert und wartet, bis der Editor wieder offen ist. */
export async function save(): Promise<void> {
  expect(saveButton()).toBeEnabled();
  await act(async () => { fireEvent.click(saveButton()); });
  await reopened();
}
export const discard = () => fireEvent.click(document.querySelector("[data-page-discard]")!);
