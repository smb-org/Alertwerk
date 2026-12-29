import { useCallback, useMemo, useRef, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { AlertDocument, AlertFrame, CanvasSize, ScenePlace } from "../../shared/types";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import type { EditorAlert } from "../editor/preview";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { clampWidgetPlace, useWidgetWrites, widgetsQueryOptions } from "../widgets/widget-data";
import { widgetErrorText } from "../widgets/widget-texts";
import { clampAlertFrame, clampSceneTopfi, defaultAlertFrame, widgetTarget, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import type { ConfigResponse } from "./use-scene-config";

export interface AlertsResponse { alerts: EditorAlert[] }
export interface TopfiResponse {
  enabled: boolean;
  preview_media_id: number | null;
  embed: { x: number; foot: number; size: number; subtitles: boolean };
  scene_place: ScenePlace;
}

/** `commitWidget` meldet selbst; ohne diese Angabe böte `useWrite` an, den Entwurf der Seite „Widgets“ zu verwerfen. */
const handledByCaller = { onSaveError: () => undefined };

/** Jede liefert, ob der Platz geschrieben ist. `start` ist der Stand, mit dem die Geste begann. */
export interface PlacementCommits {
  commitAlert: (start: EditorAlert, frame: AlertFrame, doc?: AlertDocument, confirmed?: true) => Promise<boolean>;
  commitTopfi: (start: TopfiFrame, frame: TopfiFrame) => Promise<boolean>;
  commitWidget: (start: WidgetView, place: WidgetPlace) => Promise<boolean>;
}

export interface ScenePlacements extends PlacementCommits {
  /** Alerts sind platzierbar; dafür müssen Alerts, Größe und Topfi geladen sein. */
  ready: boolean;
  topfiReady: boolean;
  widgetsReady: boolean;
  failed: boolean;
  message: string | undefined;
  retry: () => Promise<void>;
  retrying: boolean;
  /** Neue Plätze, solange gefragt und gespeichert wird. */
  pendingFrames: Readonly<Record<number, AlertFrame>>;
  pendingWidgetPlace: { id: number; place: WidgetPlace } | null;
  topfiFrame: TopfiFrame;
  /** Widgets, die diese Fassung zeichnen kann. */
  widgets: readonly WidgetView[];
  busyAlertIds: ReadonlySet<number>;
  topfiBusy: boolean;
  widgetsBusy: boolean;
  /** Eine Verschiebung mit den Pfeiltasten ruht noch oder ein Platz wird geschrieben. */
  pending: boolean;
  /** Eine ruhende Verschiebung meldet, womit man sie sofort schreibt, danach `null`. */
  setNudge: (flush: (() => unknown) | null) => void;
  flushNudge: () => void;
  /** Laufende Platzierungen eines Alerts, auch solche, die noch auf die Rückfrage warten. */
  placementsOf: (alertId: number) => Array<Promise<boolean>>;
  isAlertBusy: (alertId: number) => boolean;
}

/** Plätze der ersten Szene: Ladezustand, Sperren und Schreiben. Die Abfragen gehören dem Aufrufer. */
export function useScenePlacements({ channelId, sceneSize, hasSceneSize, alertsQuery, configQuery, topfiQuery, widgetsQuery }: {
  channelId: string;
  sceneSize: CanvasSize;
  hasSceneSize: boolean;
  alertsQuery: UseQueryResult<AlertsResponse>;
  configQuery: UseQueryResult<ConfigResponse>;
  topfiQuery: UseQueryResult<TopfiResponse>;
  widgetsQuery: UseQueryResult<WidgetView[]>;
}): ScenePlacements {
  const queryClient = useQueryClient();
  const { saveWidget } = useWidgetWrites(channelId, handledByCaller);
  const [busyAlertIds, setBusyAlertIds] = useState<ReadonlySet<number>>(() => new Set());
  const [pendingFrames, setPendingFrames] = useState<Readonly<Record<number, AlertFrame>>>({});
  const [topfiBusy, setTopfiBusy] = useState(false);
  const [pendingTopfiFrame, setPendingTopfiFrame] = useState<TopfiFrame | null>(null);
  const [widgetsBusy, setWidgetsBusy] = useState(false);
  const [pendingWidgetPlace, setPendingWidgetPlace] = useState<{ id: number; place: WidgetPlace } | null>(null);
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
  // Laufende Platzierungen; jede liefert, ob sie geschrieben ist.
  const running = useRef(new Map<Promise<boolean>, SceneTarget>());
  const track = useCallback((target: SceneTarget, write: Promise<unknown>): Promise<boolean> => {
    const written: Promise<boolean> = write.then((result) => result === true)
      .finally(() => { running.current.delete(written); });
    running.current.set(written, target);
    return written;
  }, []);
  const placementsOf = useCallback((id: number): Array<Promise<boolean>> =>
    [...running.current].flatMap(([written, target]) => target === id ? [written] : []), []);
  const isAlertBusy = useCallback((id: number): boolean => busyAlertIdsRef.current.has(id), []);
  const updateAlertBusy = useCallback((id: number, busy: boolean): void => {
    if (busy) busyAlertIdsRef.current.add(id); else busyAlertIdsRef.current.delete(id);
    setBusyAlertIds((current) => {
      const next = new Set(current);
      if (busy) next.add(id); else next.delete(id);
      return next;
    });
  }, []);
  const api = `/api/c/${encodeURIComponent(channelId)}`;

  // Was diese Fassung nicht zeichnen kann, lässt sich hier auch nicht platzieren.
  const widgets = useMemo(() => (widgetsQuery.data ?? []).filter(({ kind }) => widgetKindInfo(kind) !== null), [widgetsQuery.data]);
  const loadedAlerts = Array.isArray(alertsQuery.data?.alerts) ? alertsQuery.data.alerts : undefined;
  const hasLoadedAlerts = loadedAlerts !== undefined;
  const loadedAlertsHaveFrames = loadedAlerts?.every((alert) => alert.doc.frame &&
    Number.isSafeInteger(alert.doc.frame.w) && Number.isSafeInteger(alert.doc.frame.h)) ?? false;
  const hasLoadedConfig = Boolean(configQuery.data && (hasSceneSize || loadedAlertsHaveFrames));
  const topfiPlace = topfiQuery.data?.scene_place;
  const hasLoadedTopfi = Boolean(topfiQuery.data && topfiPlace && Number.isFinite(topfiPlace.x) &&
    Number.isFinite(topfiPlace.y) && Number.isFinite(topfiPlace.sw));
  const placementError = Boolean(alertsQuery.error || configQuery.error || topfiQuery.error ||
    (alertsQuery.data && !hasLoadedAlerts) || (configQuery.data && !hasLoadedConfig) || (topfiQuery.data && !hasLoadedTopfi));
  const ready = hasLoadedAlerts && hasLoadedConfig && hasLoadedTopfi && !placementError;
  // Topfi braucht nur die eigene Platzierung und die gespeicherte Szenengröße. Alert-Rahmen ersetzen die Größe hier nicht.
  const topfiReady = hasLoadedTopfi && hasSceneSize && !configQuery.error && !topfiQuery.error;
  // Widgets sperren nichts anderes: Ohne sie bleiben Alerts und Topfi platzierbar.
  const widgetsReady = widgetsQuery.data !== undefined && hasSceneSize && !configQuery.error && !widgetsQuery.error;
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

  function setPendingFrame(id: number, frame: AlertFrame | null): void {
    setPendingFrames((current) => {
      const next = { ...current };
      if (frame) next[id] = frame; else delete next[id];
      return next;
    });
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

  async function reloadAlert(id: number): Promise<void> {
    const latest = await queryClient.fetchQuery<EditorAlert>({ queryKey: keys.alerts(channelId, id),
      queryFn: ({ signal }) => request<EditorAlert>(`${api}/alerts/${String(id)}`, { signal }), staleTime: 0 });
    updateAlertCaches(latest);
  }

  async function writeAlert(source: EditorAlert, frame: AlertFrame,
    placementDoc?: AlertDocument, confirmed?: true): Promise<boolean | void> {
    if (!ready || busyAlertIdsRef.current.has(source.id)) return;
    const next = clampAlertFrame(frame);
    const baseline = source.doc.frame ?? defaultAlertFrame(sceneSize);
    const doc = structuredClone(placementDoc ?? source.doc);
    doc.frame = next;
    if (JSON.stringify(next) === JSON.stringify(baseline) && JSON.stringify(doc) === JSON.stringify(source.doc)) return true;
    // Die neue Stelle steht schon während der Rückfrage da; „Abbrechen“ springt auf den gespeicherten Stand zurück.
    setPendingFrame(source.id, next);
    const ok = confirmed ?? confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingFrame(source.id, null); return; }
    updateAlertBusy(source.id, true);
    try {
      const saved = await request<EditorAlert>(`${api}/alerts/${String(source.id)}`, {
        method: "PUT", body: { name: source.name, doc, expected_revision: source.revision,
          expected_record_id: source.record_id }
      });
      await Promise.all([
        queryClient.cancelQueries({ queryKey: keys.alerts(channelId), exact: true }),
        queryClient.cancelQueries({ queryKey: keys.alerts(channelId, saved.id), exact: true })
      ]);
      updateAlertCaches(saved);
      return true;
    } catch (error) {
      if (isPlacementConflict(error)) {
        toast("Diese Platzierung wurde inzwischen geändert – neu geladen.", "error");
        try { await reloadAlert(source.id); }
        catch { toast("Die aktuelle Platzierung konnte nicht geladen werden. Bitte erneut versuchen.", "error"); }
      } else toast(displayError(error), "error");
    } finally {
      setPendingFrame(source.id, null);
      updateAlertBusy(source.id, false);
    }
  }

  async function writeTopfi(start: TopfiFrame, frame: TopfiFrame): Promise<boolean | void> {
    if (!topfiReady || topfiBusyRef.current) return;
    const next = clampSceneTopfi(frame);
    if (next.x === start.x && next.y === start.y && next.sw === start.sw) return true;
    setPendingTopfiFrame(next);
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingTopfiFrame(null); return; }
    topfiBusyRef.current = true;
    setTopfiBusy(true);
    try {
      const scenePlace = Object.fromEntries((Object.keys(next) as Array<keyof typeof next>)
        .filter((field) => next[field] !== start[field]).map((field) => [field, next[field]]));
      const saved = await request<TopfiResponse>(`${api}/topfi`, {
        method: "PUT", body: { scene_place: scenePlace, expected_scene_place: start }
      });
      // Eine ältere, noch laufende Abfrage darf die gespeicherte Platzierung nicht überschreiben.
      // exact, weil der Schlüssel auch Anfang von keys.topfiStatus ist.
      await queryClient.cancelQueries({ queryKey: keys.topfi(channelId), exact: true });
      queryClient.setQueryData(keys.topfi(channelId), saved);
      return true;
    } catch (error) {
      if (isPlacementConflict(error)) {
        toast("Diese Platzierung wurde inzwischen geändert – neu geladen.", "error");
        try {
          await queryClient.cancelQueries({ queryKey: keys.topfi(channelId), exact: true });
          const latest = await queryClient.fetchQuery<TopfiResponse>({ queryKey: keys.topfi(channelId),
            queryFn: ({ signal }) => request<TopfiResponse>(`${api}/topfi`, { signal }), staleTime: 0 });
          queryClient.setQueryData(keys.topfi(channelId), latest);
        } catch { toast("Die aktuelle Platzierung konnte nicht geladen werden. Bitte erneut versuchen.", "error"); }
      } else toast(displayError(error), "error");
    } finally {
      setPendingTopfiFrame(null);
      topfiBusyRef.current = false;
      setTopfiBusy(false);
    }
  }

  async function writeWidget(start: WidgetView, wanted: WidgetPlace): Promise<boolean | void> {
    if (!widgetsReady || widgetsBusyRef.current) return;
    const place = clampWidgetPlace(wanted);
    if (place.x === start.place.x && place.y === start.place.y && place.sw === start.place.sw) return true;
    setPendingWidgetPlace({ id: start.id, place });
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingWidgetPlace(null); return; }
    widgetsBusyRef.current = true;
    setWidgetsBusy(true);
    try {
      const saved = await saveWidget.run({ id: start.id, place, expected_revision: start.revision,
        expected_record_id: start.record_id }, true);
      if (!saved) return;
      return true;
    } catch (error) {
      if (isPlacementConflict(error)) {
        toast("Diese Platzierung wurde inzwischen geändert – neu geladen.", "error");
        try {
          await queryClient.cancelQueries({ queryKey: keys.widgets(channelId) });
          await queryClient.fetchQuery(widgetsQueryOptions(channelId));
        } catch { toast("Die aktuelle Platzierung konnte nicht geladen werden. Bitte erneut versuchen.", "error"); }
      } else toast(widgetErrorText(error), "error");
    } finally {
      setPendingWidgetPlace(null);
      widgetsBusyRef.current = false;
      setWidgetsBusy(false);
    }
  }

  return {
    ready, topfiReady, widgetsReady, failed: placementError || widgetsQuery.isError, message, retry, retrying,
    pendingFrames, pendingWidgetPlace, widgets,
    topfiFrame: pendingTopfiFrame ?? { x: topfiPlace?.x ?? 64.84, y: topfiPlace?.y ?? 28.52, sw: topfiPlace?.sw ?? 26.56 },
    busyAlertIds, topfiBusy, widgetsBusy, pending: nudgePending || busyAlertIds.size > 0 || topfiBusy || widgetsBusy,
    setNudge, flushNudge, placementsOf, isAlertBusy,
    commitAlert: (start, frame, doc, confirmed) => track(start.id, writeAlert(start, frame, doc, confirmed)),
    commitTopfi: (start, frame) => track("topfi", writeTopfi(start, frame)),
    commitWidget: (start, place) => track(widgetTarget(start), writeWidget(start, place))
  };
}

function isPlacementConflict(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 409 &&
    (error.code === "revision_conflict" || error.code === "record_identity_conflict");
}
