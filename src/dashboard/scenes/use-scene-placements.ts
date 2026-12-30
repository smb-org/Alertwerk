import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { OverlayInfo, PlacedAlertInfo } from "../../shared/overlays";
import type { AlertDocument, AlertFrame, CanvasSize, ScenePlace } from "../../shared/types";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { writesSettled } from "../data/writes";
import type { EditorAlert } from "../editor/preview";
import type { EditorStore } from "../editor/store";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { clampWidgetPlace, useWidgetWrites, widgetsQueryOptions } from "../widgets/widget-data";
import { widgetErrorText, widgetGoneText } from "../widgets/widget-texts";
import { adoptPlacedAlerts } from "./scene-data";
import { alertFrameIn, clampAlertFrame, clampSceneTopfi, isWidgetTarget, widgetTarget, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import { alertInScene, MAIN_SCENE, sceneOfTopfi, scenesOfAlert, widgetInScene } from "./scene-places";
import { sceneErrorText, sceneNamesText } from "./scene-texts";
import type { ConfigResponse } from "./use-scene-config";
import { useSceneSwitches, type SceneSwitches } from "./use-scene-switches";

export interface AlertsResponse { alerts: EditorAlert[] }
export interface TopfiResponse {
  enabled: boolean;
  preview_media_id: number | null;
  embed: { x: number; foot: number; size: number; subtitles: boolean };
  scene_place: ScenePlace;
}

/**
 * `commitWidget` meldet selbst; ohne diese Angabe böte `useWrite` an, den Entwurf der Seite „Widgets“ zu verwerfen.
 * `putWidget` wartet erst und schreibt dann mit dem `run` vom Klick: Ohne `queueSaves` gälte dort der Schreibvorgang von
 * damals noch als laufend, und der Klick ginge still verloren.
 */
const placementWrites = { onSaveError: () => undefined, queueSaves: true };
const CONFLICT = "Diese Platzierung wurde inzwischen geändert – neu geladen.";
const RELOAD_FAILED = "Die aktuelle Platzierung konnte nicht geladen werden. Bitte erneut versuchen.";

/**
 * Jede liefert, ob der Platz geschrieben ist. `scene` und `start` sind Szene und Stand, mit denen die Geste begann, nicht
 * die beim Absenden: Sonst landete ein Platz in einer anderen Szene.
 */
export interface PlacementCommits {
  /** Einer oder mehrere Alerts mit einem Aufruf: alle oder keiner. */
  commitAlerts: (scene: string, moves: readonly AlertMove[]) => Promise<boolean>;
  commitTopfi: (scene: string, start: TopfiFrame, frame: TopfiFrame) => Promise<boolean>;
  commitWidget: (scene: string, start: WidgetView, place: WidgetPlace) => Promise<boolean>;
}

/** Der Alert, wie er zu Beginn der Geste war, und sein neuer Platz. */
export interface AlertMove { start: EditorAlert; place: WidgetPlace }

/** Ein neuer Platz, solange gefragt und gespeichert wird. */
interface PendingFrame { scene: string; id: number; frame: AlertFrame }
interface PendingWidgetPlace { scene: string; id: number; place: WidgetPlace }

export interface ScenePlacements extends PlacementCommits {
  /** „An Inhalt anpassen“ in der ersten Szene; `confirmed`, wenn die Rückfrage schon beantwortet ist. */
  commitCrop: (start: EditorAlert, cropped: AlertDocument, confirmed?: true) => Promise<boolean>;
  /**
   * Legt ein Widget mit diesem Platz in die Szene, ausgeblendet, oder nimmt es mit `null` heraus. Wartet auf laufende
   * Schreibvorgänge an Widgets. `false` auch, wenn es schon so ist.
   */
  putWidget: (scene: string, start: WidgetView, place: WidgetPlace | null) => Promise<boolean>;
  /** Die Augen: was in einer Szene an ist und wie es sich schalten lässt. */
  switches: SceneSwitches;
  /** Alle Szenen, die erste vorn; fehlt, solange die Liste nicht geladen ist. */
  scenes: readonly OverlayInfo[] | undefined;
  /** Es ist bekannt, was es gibt, auch wenn eine Abfrage gescheitert ist. */
  settled: boolean;
  /** Alerts sind platzierbar; dafür müssen Alerts, Größe und Topfi geladen sein. */
  ready: boolean;
  topfiReady: boolean;
  widgetsReady: boolean;
  failed: boolean;
  message: string | undefined;
  retry: () => Promise<void>;
  retrying: boolean;
  pendingFrames: readonly PendingFrame[];
  pendingWidgetPlace: PendingWidgetPlace | null;
  topfiFrame: TopfiFrame;
  /** Die Szene, in der Topfi liegt. */
  topfiScene: string;
  /** Widgets aller Szenen, die diese Fassung zeichnen kann. */
  widgets: readonly WidgetView[];
  busyAlertIds: ReadonlySet<number>;
  topfiBusy: boolean;
  widgetsBusy: boolean;
  /** Eine Verschiebung mit den Pfeiltasten ruht noch oder ein Platz wird geschrieben. */
  pending: boolean;
  /** Eine ruhende Verschiebung meldet, womit man sie sofort schreibt, danach `null`. */
  setNudge: (flush: (() => unknown) | null) => void;
  flushNudge: () => void;
  /** Schreibt eine ruhende Verschiebung und wartet auf alles, was gerade geschrieben wird; `null`, wenn nichts läuft. */
  settle: () => Promise<unknown> | null;
  /** Ob es die Szene noch gibt, nach dem letzten Stand der Liste; ohne Liste ja. */
  hasScene: (key: string) => boolean;
  /** Laufende Platzierungen eines Alerts, auch solche, die noch auf die Rückfrage warten. */
  placementsOf: (alertId: number) => Array<Promise<boolean>>;
  isAlertBusy: (alertId: number) => boolean;
}

/** Plätze in allen Szenen: Ladezustand, Sperren und Schreiben. Die Abfragen gehören dem Aufrufer. */
export function useScenePlacements({ channelId, store, scenes, mainSize, hasMainSize, hasSceneSize, alertsQuery, configQuery, topfiQuery,
  widgetsQuery }: {
  channelId: string;
  /** Ein offener Entwurf eines Alerts zieht die Revision nach. */
  store: EditorStore;
  /** Fehlt, solange die Liste nicht geladen ist. */
  scenes: readonly OverlayInfo[] | undefined;
  /** Größe der ersten Szene: die Leinwand jedes Alerts ohne eigenen Rahmen. */
  mainSize: CanvasSize;
  /** Ob `mainSize` wirklich gespeichert ist. */
  hasMainSize: boolean;
  /** Ob die Größe der gezeigten Szene bekannt ist. */
  hasSceneSize: boolean;
  alertsQuery: UseQueryResult<AlertsResponse>;
  configQuery: UseQueryResult<ConfigResponse>;
  topfiQuery: UseQueryResult<TopfiResponse>;
  widgetsQuery: UseQueryResult<WidgetView[]>;
}): ScenePlacements {
  const queryClient = useQueryClient();
  const { saveWidget } = useWidgetWrites(channelId, placementWrites);
  const [busyAlertIds, setBusyAlertIds] = useState<ReadonlySet<number>>(() => new Set());
  const [pendingFrames, setPendingFrames] = useState<readonly PendingFrame[]>([]);
  const [topfiBusy, setTopfiBusy] = useState(false);
  const [pendingTopfiFrame, setPendingTopfiFrame] = useState<TopfiFrame | null>(null);
  const [widgetsBusy, setWidgetsBusy] = useState(false);
  const [pendingWidgetPlace, setPendingWidgetPlace] = useState<PendingWidgetPlace | null>(null);
  const [nudgePending, setNudgePending] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const busyAlertIdsRef = useRef(new Set<number>());
  const topfiBusyRef = useRef(false);
  const widgetsBusyRef = useRef(false);
  const retryInFlight = useRef(false);
  const nudgeFlush = useRef<(() => unknown) | null>(null);
  const setNudge = useCallback((flush: (() => unknown) | null): void => {
    nudgeFlush.current = flush;
    setNudgePending(flush !== null);
  }, []);
  const flushNudge = useCallback((): void => { nudgeFlush.current?.(); }, []);
  const hasScene = useCallback((key: string): boolean => key === MAIN_SCENE ||
    (queryClient.getQueryData<OverlayInfo[]>(keys.overlays(channelId))?.some((scene) => scene.key === key) ?? true), [channelId, queryClient]);
  // Laufende Platzierungen; jede liefert, ob sie geschrieben ist.
  const running = useRef(new Map<Promise<boolean>, readonly SceneTarget[]>());
  const track = useCallback((targets: readonly SceneTarget[], write: Promise<unknown>): Promise<boolean> => {
    const written: Promise<boolean> = write.then((result) => result === true)
      .finally(() => { running.current.delete(written); });
    running.current.set(written, targets);
    return written;
  }, []);
  const placementsOf = useCallback((id: number): Array<Promise<boolean>> =>
    [...running.current].flatMap(([written, targets]) => targets.includes(id) ? [written] : []), []);
  const widgetWrites = useCallback((): Array<Promise<boolean>> =>
    [...running.current].flatMap(([written, targets]) => targets.some(isWidgetTarget) ? [written] : []), []);
  const settle = useCallback((): Promise<unknown> | null => {
    flushNudge();
    return running.current.size > 0 ? Promise.all(running.current.keys()) : null;
  }, [flushNudge]);
  const isAlertBusy = useCallback((id: number): boolean => busyAlertIdsRef.current.has(id), []);
  const updateAlertsBusy = useCallback((ids: readonly number[], busy: boolean): void => {
    for (const id of ids) if (busy) busyAlertIdsRef.current.add(id); else busyAlertIdsRef.current.delete(id);
    setBusyAlertIds(new Set(busyAlertIdsRef.current));
  }, []);
  const api = `/api/c/${encodeURIComponent(channelId)}`;

  // Was diese Fassung nicht zeichnen kann, lässt sich hier auch nicht platzieren.
  const widgets = useMemo(() => (widgetsQuery.data ?? []).filter(({ kind }) => widgetKindInfo(kind) !== null), [widgetsQuery.data]);
  const loadedAlerts = Array.isArray(alertsQuery.data?.alerts) ? alertsQuery.data.alerts : undefined;
  const hasLoadedAlerts = loadedAlerts !== undefined;
  const loadedAlertsHaveFrames = loadedAlerts?.every((alert) => alert.doc.frame &&
    Number.isSafeInteger(alert.doc.frame.w) && Number.isSafeInteger(alert.doc.frame.h)) ?? false;
  const hasLoadedConfig = Boolean(configQuery.data && (hasMainSize || loadedAlertsHaveFrames));
  const topfiPlace = topfiQuery.data?.scene_place;
  const hasLoadedTopfi = Boolean(topfiQuery.data && topfiPlace && Number.isFinite(topfiPlace.x) &&
    Number.isFinite(topfiPlace.y) && Number.isFinite(topfiPlace.sw));
  const placementError = Boolean(alertsQuery.error || configQuery.error || topfiQuery.error ||
    (alertsQuery.data && !hasLoadedAlerts) || (configQuery.data && !hasLoadedConfig) || (topfiQuery.data && !hasLoadedTopfi));
  const ready = hasLoadedAlerts && hasLoadedConfig && hasLoadedTopfi && !placementError;
  // Topfi braucht nur die eigene Platzierung und die Größe dieser Szene. Alert-Rahmen ersetzen die Größe hier nicht.
  const topfiReady = hasLoadedTopfi && hasSceneSize && !configQuery.error && !topfiQuery.error;
  // Widgets sperren nichts anderes: Ohne sie bleiben Alerts und Topfi platzierbar. Scheitert nur ein Abruf von vielen,
  // bleiben auch sie es: Eine Geste oder eine getippte Zahl ginge sonst verloren.
  const widgetsReady = widgetsQuery.data !== undefined && hasSceneSize && !configQuery.error;
  const message = ready
    ? widgetsQuery.error ? "Widgets konnten nicht geladen werden." : undefined : placementError
    ? alertsQuery.error && topfiReady
      ? "Alerts konnten nicht geladen werden. Topfi lässt sich trotzdem platzieren."
      : "Szenenplatzierungen konnten nicht geladen werden." : "Lädt …";

  async function retry(): Promise<void> {
    if (retryInFlight.current) return;
    retryInFlight.current = true;
    setRetrying(true);
    const retries: Array<Promise<unknown>> = [];
    if (alertsQuery.error || !hasLoadedAlerts) retries.push(alertsQuery.refetch());
    if (configQuery.error || !hasLoadedConfig) retries.push(configQuery.refetch());
    if (topfiQuery.error || !hasLoadedTopfi) retries.push(topfiQuery.refetch());
    if (widgetsQuery.error) retries.push(widgetsQuery.refetch());
    try { await Promise.all(retries); }
    finally { retryInFlight.current = false; setRetrying(false); }
  }

  function reloadScenes(): void {
    void queryClient.invalidateQueries({ queryKey: keys.overlays(channelId) });
  }

  function updateAlertCaches(alert: EditorAlert): void {
    queryClient.setQueryData(keys.alerts(channelId, alert.id), alert);
    queryClient.setQueryData<AlertsResponse>(keys.alerts(channelId), (current) => {
      const list = current?.alerts ?? loadedAlerts ?? [];
      const index = list.findIndex((item) => item.id === alert.id);
      if (index < 0) return { alerts: [alert, ...list] };
      const next = [...list];
      next[index] = alert;
      return { alerts: next };
    });
  }

  function replacePendingFrames(scene: string, ids: readonly number[], frames: readonly PendingFrame[]): void {
    setPendingFrames((current) => [...current.filter((item) => item.scene !== scene || !ids.includes(item.id)), ...frames]);
  }

  /** Nach einem Konflikt, bei dem nichts geschrieben wurde: alle Alerts, denn auch andere können sich geändert haben. */
  async function reloadAlerts(ids: readonly number[]): Promise<void> {
    await Promise.all([
      queryClient.cancelQueries({ queryKey: keys.alerts(channelId), exact: true }),
      ...ids.map((id) => queryClient.invalidateQueries({ queryKey: keys.alerts(channelId, id), exact: true }))
    ]);
    await queryClient.fetchQuery<AlertsResponse>({ queryKey: keys.alerts(channelId),
      queryFn: ({ signal }) => request<AlertsResponse>(`${api}/alerts`, { signal }), staleTime: 0 });
  }

  /**
   * Der gemeinsame Ablauf für einen oder mehrere Alerts: zeigen, fragen, sperren, schreiben. `scene` ist die, in der die
   * Geste begann, `frames` sind die neuen Plätze. `effect` ist, was bei einem Konflikt nicht geschah; ohne ihn gilt der Satz
   * für eine einzelne Platzierung.
   */
  async function writeAlerts(scene: string, sources: readonly EditorAlert[], frames: readonly AlertFrame[], send: () => Promise<void>,
    { confirmed, effect }: { confirmed?: true; effect?: AlertEffect } = {}): Promise<boolean | void> {
    const ids = sources.map(({ id }) => id);
    // Die neue Stelle steht schon während der Rückfrage da; „Abbrechen“ springt auf den gespeicherten Stand zurück.
    replacePendingFrames(scene, ids, frames.map((frame, index) => ({ scene, id: ids[index]!, frame })));
    const ok = confirmed ?? confirmLive("save");
    if (ok !== true && !(await ok)) { replacePendingFrames(scene, ids, []); return; }
    updateAlertsBusy(ids, true);
    try {
      await send();
      return true;
    } catch (error) {
      if (isPlacementConflict(error) || hasCode(error, "alert_not_found")) {
        toast(effect ? conflictText(error, sources, effect) : CONFLICT, "error");
        try { await reloadAlerts(ids); }
        catch { toast(RELOAD_FAILED, "error"); }
      } else {
        if (hasCode(error, "overlay_not_found")) reloadScenes();
        toast(sizeText(error, sources) ?? sceneErrorText(error), "error");
      }
    } finally {
      replacePendingFrames(scene, ids, []);
      updateAlertsBusy(ids, false);
    }
  }

  async function moveAlerts(scene: string, moves: readonly AlertMove[]): Promise<boolean | void> {
    if (!ready || moves.some(({ start }) => busyAlertIdsRef.current.has(start.id))) return;
    const changed = moves.map(({ start, place }) => ({ start, place: clampWidgetPlace(place) }))
      .filter(({ start, place }) => !isSamePlace(place, alertInScene(start, scene).place));
    if (changed.length === 0) return true;
    return writeAlerts(scene, changed.map(({ start }) => start),
      changed.map(({ start, place }) => ({ ...alertFrameIn(start, scene, mainSize), ...place })),
      () => sendPlaces(scene, changed.map(({ start, place }) => ({ source: start, on: alertInScene(start, scene).on, ...place }))),
      { effect: moves.length > 1 ? "verschoben" : undefined });
  }

  /** Ohne Platz bleibt ein Alert, wo er dort ist. Der Server schreibt alle oder keinen und nennt nur, was sich änderte. */
  async function sendPlaces(scene: string, wanted: ReadonlyArray<{ source: EditorAlert; on: boolean } & Partial<WidgetPlace>>): Promise<void> {
    const { alerts: placed } = await request<{ alerts: PlacedAlertInfo[] }>(`${api}/alerts/places`, {
      method: "PUT", body: { overlay: scene, alerts: wanted.map(({ source, ...change }) => ({ id: source.id,
        expected_revision: source.revision, expected_record_id: source.record_id, ...change })) }
    });
    for (const { source } of wanted) {
      const saved = placed.find(({ record_id }) => record_id === source.record_id);
      // Ein offener Entwurf dieses Alerts bliebe sonst an der alten Revision hängen. Mit neuem Rahmen ist es ein Konflikt.
      if (saved && isSameFrame(saved.frame, source.doc.frame)) store.actions.adoptRevision(
        { id: saved.id, recordId: saved.record_id, revision: saved.revision }, source.revision);
    }
    await adoptPlacedAlerts(queryClient, channelId, placed);
    reloadScenes();
  }

  /**
   * Schaltet Alerts in einer Szene. Ruht oder läuft noch eine Platzierung, geht sie voran: Sie erhöht die Revision, mit der
   * hier geschrieben wird, und der Klick geht nicht verloren. Was schon passt, geht nicht mit.
   */
  async function switchAlerts(scene: string, starts: readonly EditorAlert[], on: boolean): Promise<boolean | void> {
    flushNudge();
    const earlier = starts.flatMap(({ id }) => placementsOf(id));
    if (earlier.length > 0) await Promise.all(earlier);
    const latest = queryClient.getQueryData<AlertsResponse>(keys.alerts(channelId))?.alerts ?? [];
    const sources: EditorAlert[] = [];
    for (const { record_id, name } of starts) {
      const source = latest.find((alert) => alert.record_id === record_id);
      if (!source) { toast(goneText(name, "geschaltet"), "error"); return; }
      if (alertInScene(source, scene).on !== on) sources.push(source);
    }
    if (sources.length === 0) return true;
    return writeAlerts(scene, sources, [], () => sendPlaces(scene, sources.map((source) => ({ source, on }))), { effect: "geschaltet" });
  }

  /** „An Inhalt anpassen“ ändert Ebenen und Leinwand, deshalb schreibt es den ganzen Alert. */
  async function writeCrop(source: EditorAlert, cropped: AlertDocument, confirmed?: true): Promise<boolean | void> {
    if (!ready || !cropped.frame || busyAlertIdsRef.current.has(source.id)) return;
    const frame = clampAlertFrame(cropped.frame);
    const doc = { ...structuredClone(cropped), frame };
    if (JSON.stringify(doc) === JSON.stringify(source.doc)) return true;
    return writeAlerts(MAIN_SCENE, [source], [frame], async () => {
      const saved = await request<EditorAlert>(`${api}/alerts/${String(source.id)}`, {
        method: "PUT", body: { name: source.name, doc, expected_revision: source.revision, expected_record_id: source.record_id }
      });
      await Promise.all([
        queryClient.cancelQueries({ queryKey: keys.alerts(channelId), exact: true }),
        queryClient.cancelQueries({ queryKey: keys.alerts(channelId, saved.id), exact: true })
      ]);
      updateAlertCaches(saved);
      const further = scenesOfAlert(saved).filter((key) => key !== MAIN_SCENE);
      if (further.length > 0) toast(`Rahmen angepasst. ${scenes ? sceneNamesText(further, scenes).replace(/^in/u, "In") : "In weiteren Szenen"} ` +
        "hat der Alert jetzt eine andere Höhe: Prüfe dort den Platz.");
    }, { confirmed });
  }

  async function writeTopfi(scene: string, start: TopfiFrame, frame: TopfiFrame): Promise<boolean | void> {
    if (!topfiReady || topfiBusyRef.current) return;
    const next = clampSceneTopfi(frame);
    if (isSamePlace(next, start)) return true;
    setPendingTopfiFrame(next);
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingTopfiFrame(null); return; }
    topfiBusyRef.current = true;
    setTopfiBusy(true);
    try {
      const scenePlace = Object.fromEntries((Object.keys(next) as Array<keyof typeof next>)
        .filter((field) => next[field] !== start[field]).map((field) => [field, next[field]]));
      const saved = await request<TopfiResponse>(`${api}/topfi`, {
        method: "PUT", body: { scene_place: scenePlace, expected_scene_place: start, expected_overlay: scene }
      });
      // Eine ältere, noch laufende Abfrage darf die gespeicherte Platzierung nicht überschreiben.
      // exact, weil der Schlüssel auch Anfang von keys.topfiStatus ist.
      await queryClient.cancelQueries({ queryKey: keys.topfi(channelId), exact: true });
      queryClient.setQueryData(keys.topfi(channelId), saved);
      return true;
    } catch (error) {
      if (isPlacementConflict(error)) {
        toast(CONFLICT, "error");
        try {
          await queryClient.cancelQueries({ queryKey: keys.topfi(channelId), exact: true });
          // Vielleicht liegt er jetzt in einer anderen Szene; bis das geladen ist, bleibt er gesperrt.
          const [latest] = await Promise.all([queryClient.fetchQuery<TopfiResponse>({ queryKey: keys.topfi(channelId),
            queryFn: ({ signal }) => request<TopfiResponse>(`${api}/topfi`, { signal }), staleTime: 0 }),
          queryClient.invalidateQueries({ queryKey: keys.overlays(channelId) })]);
          queryClient.setQueryData(keys.topfi(channelId), latest);
        } catch { toast(RELOAD_FAILED, "error"); }
      } else toast(displayError(error), "error");
    } finally {
      setPendingTopfiFrame(null);
      topfiBusyRef.current = false;
      setTopfiBusy(false);
    }
  }

  async function writeWidget(scene: string, start: WidgetView, wanted: WidgetPlace): Promise<boolean | void> {
    const { place: before } = widgetInScene(start, scene);
    if (!before || !widgetsReady || widgetsBusyRef.current) return;
    const place = clampWidgetPlace(wanted);
    if (isSamePlace(place, before)) return true;
    setPendingWidgetPlace({ scene, id: start.id, place });
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingWidgetPlace(null); return; }
    return sendWidget(start, { overlay: scene, place });
  }

  async function putWidget(scene: string, start: WidgetView, place: WidgetPlace | null): Promise<boolean | void> {
    flushNudge();
    const earlier = widgetWrites();
    if (earlier.length > 0) await Promise.all(earlier);
    // Auch auf Ein- und Ausblenden, hier oder im Pult: Sonst fehlte unten die Rückfrage. `sendWidget` stünde ohnehin dahinter an.
    const writing = writesSettled(queryClient, channelId, "widgets");
    if (writing) await writing;
    const source = queryClient.getQueryData<WidgetView[]>(keys.widgets(channelId))?.find(({ record_id }) => record_id === start.record_id);
    if (!source) { toast(widgetGoneText, "error"); return; }
    const { place: before, shown } = widgetInScene(source, scene);
    if ((before === null) === (place === null)) return;
    // Nur was dort gerade zu sehen ist, verschwindet aus dem Stream. Hinzugefügtes ist zuerst ausgeblendet.
    if (shown) {
      const ok = confirmLive("save");
      if (ok !== true && !(await ok)) return;
    }
    return sendWidget(source, place ? { overlay: scene, place } : { overlay: scene, place });
  }

  async function sendWidget(source: WidgetView, change: { overlay: string; place: WidgetPlace } | { overlay: string; place: null }): Promise<boolean | void> {
    widgetsBusyRef.current = true;
    setWidgetsBusy(true);
    try {
      const saved = await saveWidget.run({ id: source.id, ...change, expected_revision: source.revision,
        expected_record_id: source.record_id }, true);
      if (!saved) return;
      return true;
    } catch (error) {
      if (isPlacementConflict(error)) {
        toast(CONFLICT, "error");
        try {
          await queryClient.cancelQueries({ queryKey: keys.widgets(channelId) });
          await queryClient.fetchQuery(widgetsQueryOptions(channelId));
        } catch { toast(RELOAD_FAILED, "error"); }
      } else {
        if (hasCode(error, "overlay_not_found")) reloadScenes();
        toast(widgetErrorText(error), "error");
      }
    } finally {
      setPendingWidgetPlace(null);
      widgetsBusyRef.current = false;
      setWidgetsBusy(false);
    }
  }

  const switches = useSceneSwitches({ channelId,
    switchAlerts: (scene, alerts, on) => track(alerts.map(({ id }) => id), switchAlerts(scene, alerts, on)) });

  return {
    switches, scenes, settled: !alertsQuery.isPending && !topfiQuery.isPending && !widgetsQuery.isPending,
    putWidget: (scene, start, place) => track([widgetTarget(start)], putWidget(scene, start, place)),
    ready, topfiReady, widgetsReady, failed: placementError || widgetsQuery.isError, message, retry, retrying,
    pendingFrames, pendingWidgetPlace, widgets,
    topfiFrame: pendingTopfiFrame ?? { x: topfiPlace?.x ?? 64.84, y: topfiPlace?.y ?? 28.52, sw: topfiPlace?.sw ?? 26.56 },
    topfiScene: sceneOfTopfi(scenes),
    busyAlertIds, topfiBusy, widgetsBusy, pending: nudgePending || busyAlertIds.size > 0 || topfiBusy || widgetsBusy,
    setNudge, flushNudge, settle, hasScene, placementsOf, isAlertBusy,
    commitAlerts: (scene, moves) => track(moves.map(({ start }) => start.id), moveAlerts(scene, moves)),
    commitCrop: (start, cropped, confirmed) => track([start.id], writeCrop(start, cropped, confirmed)),
    commitTopfi: (scene, start, frame) => track(["topfi"], writeTopfi(scene, start, frame)),
    commitWidget: (scene, start, place) => track([widgetTarget(start)], writeWidget(scene, start, place))
  };
}

type AlertEffect = "verschoben" | "geschaltet";
const goneText = (name: string, effect: AlertEffect): string => `„${name}“ wurde inzwischen gelöscht. Nichts wurde ${effect}.`;

/** Welcher Alert im Weg war. Der Server nennt seine Nummer; ein Name aus den gesendeten sagt mehr. */
function conflictText(error: unknown, sources: readonly EditorAlert[], effect: AlertEffect): string {
  const id = error instanceof ApiError ? error.data?.id : undefined;
  const source = sources.find((item) => item.id === id) ?? (sources.length === 1 ? sources[0] : undefined);
  if (source && hasCode(error, "alert_not_found")) return goneText(source.name, effect);
  return `${source ? `„${source.name}“` : "Einer der Alerts"} wurde inzwischen geändert – neu geladen. Nichts wurde ${effect}.`;
}

/** Bei mehreren nennt der Text den, der zu groß ist; das Feld trägt seine Stelle in der Liste (`alerts[i].doc`). */
function sizeText(error: unknown, sources: readonly EditorAlert[]): string | null {
  if (sources.length < 2 || !(error instanceof ApiError)) return null;
  const field = error.data?.fields?.find(({ code }) => code === "document_too_large")?.field;
  const source = sources[Number(/^alerts\[(\d+)\]/u.exec(field ?? "")?.[1])];
  return source ? `„${source.name}“ ist zu groß, um ihn zu verschieben. Nichts wurde verschoben.` : null;
}

const isSamePlace = (a: WidgetPlace, b: WidgetPlace): boolean => a.x === b.x && a.y === b.y && a.sw === b.sw;
const isSameFrame = (a: AlertFrame | null, b: AlertFrame | undefined): boolean =>
  a && b ? isSamePlace(a, b) && a.w === b.w && a.h === b.h : !a && !b;
const hasCode = (error: unknown, code: string): boolean => error instanceof ApiError && error.code === code;

function isPlacementConflict(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 409 &&
    (error.code === "revision_conflict" || error.code === "record_identity_conflict");
}
