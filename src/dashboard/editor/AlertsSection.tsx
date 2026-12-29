import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { compositionLayerIndexFromErrorPath, uniqueAlertCopyName } from "../../composition-editor-utils";
import { validateComposition } from "../../shared/compose";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import type { AlertDocument, AlertFrame, CompositionLayer, ScenePlace } from "../../shared/types";
import { GOOGLE_TTS_VOICES } from "../../shared/voice";
import { ApiError, displayError, historyError, request } from "../data/api";
import { keys } from "../data/keys";
import { linksQueryOptions, refreshConnectionStatus } from "../sections/connection-data";
import { useWrite } from "../data/writes";
import { registerDraft } from "../shell/drafts";
import { useJump, type Jump } from "../shell/jump";
import { readSceneSize } from "../data/scene-size";
import { clearToastIf, getToastSnapshot, toast } from "../shell/toast";
import type { ToastSnapshot } from "../shell/toast";
import { AlertEditor } from "./AlertEditor";
import { AlertOverview } from "./AlertOverview";
import { AlertDeleteDialog, type AlertDeleteBody } from "./AlertDeleteDialog";
import { eventLabels as eventNames } from "../labels";
import { mapTopfiWidgetStatus, topfiStatusQueryOptions } from "./topfi-status";
import type { SceneRequest, SceneTarget } from "./SceneView";
import type { SceneBackground } from "./SceneBackground";
import { useEditor } from "./hooks";
import { initialPreviewTypeForAlert, previewTestFields, type EditorAlert, type EditorMedia } from "./preview";
import { createEditorStore, editorSnapshotOf, type EditorBoxState, type EditorSnapshot, type EditorStore } from "./store";
import { withDerivedAnchors } from "./voice-setting";
import { confirmLive } from "../shell/live-ask";
import { toastDeleted } from "../changes/restore";
import { clampWidgetPlace, useWidgets, useWidgetWrites, widgetsQueryOptions } from "../widgets/widget-data";
import { widgetErrorText } from "../widgets/widget-texts";

interface ConfigResponse {
  config?: { alert_box?: { preset?: string; w?: number; h?: number }; scene_bg?: SceneBackground; [key: string]: unknown };
  block_terms?: string[];
  revision?: number;
}

interface AlertsResponse { alerts: EditorAlert[] }
interface MediaResponse { media: EditorMedia[] }
interface VoiceResponse { voice?: string }
interface RuleAction { type?: string; alert_id?: number; fallback_alert_id?: number }
interface RuleRow { name?: string; event_type?: string; always_actions?: RuleAction[]; choices?: Array<{ actions?: RuleAction[] }> }
interface RulesResponse { rules?: RuleRow[] }
interface TopfiResponse {
  enabled: boolean;
  preview_media_id: number | null;
  embed: { x: number; foot: number; size: number; subtitles: boolean };
  scene_place: ScenePlace;
}
interface AlertSaveVariables {
  id: number | null;
  recordId: string;
  revision: number;
  name: string;
  editorName: string;
  doc: AlertDocument;
  editorDoc: AlertDocument;
  generation: number;
}

type ConfigSaveVariables = { kind: "box"; w: number; h: number; preset: string; revision: number;
  baseline: { w: number; h: number; preset: string } } |
  { kind: "background"; value: SceneBackground; baseline: unknown; revision: number };

const emptyAlerts: EditorAlert[] = [];
const emptyMedia: EditorMedia[] = [];
const noRules: RuleRow[] = [];
/** `commitWidgetPlacement` meldet selbst; ohne diese Angabe böte `useWrite` an, den Entwurf der Seite „Widgets“ zu verwerfen. */
const handledByCaller = { onSaveError: () => undefined };

export function AlertsSection({ channelId, active = true, editorActive = active, sceneRequest, onOpenScene = () => undefined,
  onOpenAlerts = () => undefined, canOpenAlerts = () => true, onOpenTopfiSettings = () => undefined, onOpenMedia = () => undefined, resumeDraft = false, onDraftResumed = () => undefined,
  activeSection = "alerts", jump }: {
  channelId: string;
  active?: boolean;
  editorActive?: boolean;
  sceneRequest?: SceneRequest;
  jump?: Jump;
  activeSection?: "inactive" | "alerts" | "scene";
  onOpenScene?: (target?: SceneTarget) => void;
  onOpenAlerts?: () => void;
  canOpenAlerts?: () => boolean;
  onOpenTopfiSettings?: () => void;
  onOpenMedia?: () => void;
  /** True while the user is away in Medien on the editor's own link; the open draft then comes back on return. */
  resumeDraft?: boolean;
  onDraftResumed?: () => void;
}) {
  const queryClient = useQueryClient();
  const [store] = useState<EditorStore>(() => createEditorStore());
  const snapshot = useEditor(store, (state) => state);
  const rootRef = useRef<HTMLDivElement>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<number>>(() => new Set());
  const [scenePlacementBusyIds, setScenePlacementBusyIds] = useState<ReadonlySet<number>>(() => new Set());
  const [pendingSceneFrames, setPendingSceneFrames] = useState<Readonly<Record<number, AlertFrame>>>({});
  const [deletePending, setDeletePending] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EditorAlert | null>(null);
  const [topfiPlacementBusy, setTopfiPlacementBusy] = useState(false);
  const nudgeFlush = useRef<(() => unknown) | null>(null);
  const [nudgePending, setNudgePending] = useState(false);
  const handleNudgeChange = useCallback((flush: (() => unknown) | null): void => {
    nudgeFlush.current = flush;
    setNudgePending(flush !== null);
  }, []);
  // Laufende Platzierungen; jede liefert, ob sie geschrieben ist.
  const placements = useRef(new Map<Promise<boolean>, SceneTarget>());
  const trackPlacement = useCallback((id: SceneTarget, write: Promise<unknown>): Promise<boolean> => {
    const written: Promise<boolean> = write.then((result) => result === true)
      .finally(() => { placements.current.delete(written); });
    placements.current.set(written, id);
    return written;
  }, []);
  const placementsOf = useCallback((id: number): Array<Promise<boolean>> =>
    [...placements.current].flatMap(([written, target]) => target === id ? [written] : []), []);
  // Nur der letzte Öffnungsauftrag zählt: Auswahl und Navigation erhöhen die Kennung.
  const openRequest = useRef(0);
  const waitingJump = useRef(0);
  const sectionRef = useRef(activeSection);
  const cancelOpen = useCallback((): void => { openRequest.current += 1; }, []);
  useEffect(() => {
    sectionRef.current = activeSection;
    cancelOpen();
  }, [activeSection, cancelOpen]);
  const [pendingTopfiFrame, setPendingTopfiFrame] = useState<{ x: number; y: number; sw: number } | null>(null);
  const [pendingWidgetPlace, setPendingWidgetPlace] = useState<{ id: number; place: WidgetPlace } | null>(null);
  const [widgetPlacementBusy, setWidgetPlacementBusy] = useState(false);
  const [backgroundPending, setBackgroundPending] = useState(false);
  const [manualSavePending, setManualSavePending] = useState(false);
  const [sceneSavePending, setSceneSavePending] = useState(false);
  const [placementRetrying, setPlacementRetrying] = useState(false);
  const [configReloading, setConfigReloading] = useState(false);
  const [alertReloading, setAlertReloading] = useState(false);
  const pendingIdsRef = useRef(new Set<number>());
  const deleteInFlight = useRef(false);
  const deletingIdRef = useRef<number | null>(null);
  const generation = useRef(0);
  const discardGeneration = useRef(0);
  const saveInFlight = useRef(false);
  const sceneSaveInFlight = useRef(false);
  const scenePlacementBusyIdsRef = useRef(new Set<number>());
  const topfiPlacementBusyRef = useRef(false);
  const widgetPlacementBusyRef = useRef(false);
  const backgroundInFlight = useRef(false);
  const placementRetryInFlight = useRef(false);
  const configReloadInFlight = useRef(false);
  const alertReloadInFlight = useRef(false);
  const reloadAlertRef = useRef<(() => Promise<void>) | null>(null);
  const editorConflictToastRef = useRef<ToastSnapshot | null>(null);
  const initialAlertsLoaded = useRef(false);
  const editorOpenedByUser = useRef(false);
  const openedPreview = useRef<{ alert: EditorAlert; rulesData: RulesResponse | undefined; manuallyChanged: boolean } | null>(null);
  const reopenKeptDraftOnAlerts = useRef(false);
  const reopenedKeptDraft = useRef(false);
  const resumeAfterMedia = useRef(false);
  const savingToastRef = useRef<ToastSnapshot | null>(null);
  const clearEditorConflictToast = useCallback(() => {
    clearToastIf(editorConflictToastRef.current);
    editorConflictToastRef.current = null;
  }, []);
  const updateScenePlacementBusy = useCallback((id: number, busy: boolean): void => {
    if (busy) scenePlacementBusyIdsRef.current.add(id); else scenePlacementBusyIdsRef.current.delete(id);
    setScenePlacementBusyIds((current) => {
      const next = new Set(current);
      if (busy) next.add(id); else next.delete(id);
      return next;
    });
  }, []);
  const api = `/api/c/${encodeURIComponent(channelId)}`;

  const alertsQuery = useQuery<AlertsResponse>({
    queryKey: keys.alerts(channelId),
    queryFn: ({ signal }) => request<AlertsResponse>(`${api}/alerts`, { signal })
  });
  const mediaQuery = useQuery<MediaResponse>({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<MediaResponse>(`${api}/media`, { signal }), enabled: active
  });
  const configQuery = useQuery<ConfigResponse>({
    queryKey: keys.config(channelId),
    queryFn: ({ signal }) => request<ConfigResponse>(`${api}/config`, { signal })
  });
  const voicesQuery = useQuery<VoiceResponse>({
    queryKey: keys.voices(channelId),
    queryFn: ({ signal }) => request<VoiceResponse>(`${api}/voices`, { signal }), enabled: active
  });
  const linksQuery = useQuery({ ...linksQueryOptions(channelId), enabled: active });
  const rulesQuery = useQuery<RulesResponse>({
    queryKey: keys.rules(channelId),
    queryFn: ({ signal }) => request<RulesResponse>(`${api}/rules`, { signal }), enabled: active
  });
  const topfiQuery = useQuery<TopfiResponse>({
    queryKey: keys.topfi(channelId),
    queryFn: ({ signal }) => request<TopfiResponse>(`${api}/topfi`, { signal })
  });
  const topfiStatusQuery = useQuery(topfiStatusQueryOptions(channelId));
  const widgetsQuery = useWidgets(channelId, { enabled: activeSection === "scene" });
  const { saveWidget } = useWidgetWrites(channelId, handledByCaller);
  // Was diese Fassung nicht zeichnen kann, lässt sich hier auch nicht platzieren.
  const widgets = useMemo(() => (widgetsQuery.data ?? []).filter(({ kind }) => widgetKindInfo(kind) !== null), [widgetsQuery.data]);

  const configSize = readSceneSize(configQuery.data?.config);
  const hasConfigSize = configSize !== null;
  const loadedAlerts = Array.isArray(alertsQuery.data?.alerts) ? alertsQuery.data.alerts : undefined;
  const hasLoadedAlerts = loadedAlerts !== undefined;
  const loadedAlertsHaveFrames = loadedAlerts?.every((alert) => alert.doc.frame &&
    Number.isSafeInteger(alert.doc.frame.w) && Number.isSafeInteger(alert.doc.frame.h)) ?? false;
  const hasLoadedConfig = Boolean(configQuery.data && (hasConfigSize || loadedAlertsHaveFrames));
  const topfiPlace = topfiQuery.data?.scene_place;
  const hasLoadedTopfi = Boolean(topfiQuery.data && topfiPlace && Number.isFinite(topfiPlace.x) &&
    Number.isFinite(topfiPlace.y) && Number.isFinite(topfiPlace.sw));
  const scenePlacementError = Boolean(alertsQuery.error || configQuery.error || topfiQuery.error ||
    (alertsQuery.data && !hasLoadedAlerts) || (configQuery.data && !hasLoadedConfig) || (topfiQuery.data && !hasLoadedTopfi));
  const scenePlacementReady = hasLoadedAlerts && hasLoadedConfig && hasLoadedTopfi && !scenePlacementError;
  // Topfi braucht nur die eigene Platzierung und die gespeicherte Szenengröße. Alert-Rahmen ersetzen die Größe hier nicht.
  const topfiPlacementReady = hasLoadedTopfi && hasConfigSize && !configQuery.error && !topfiQuery.error;
  // Widgets sperren nichts anderes: Ohne sie bleiben Alerts und Topfi platzierbar.
  const widgetPlacementReady = widgetsQuery.data !== undefined && hasConfigSize && !configQuery.error && !widgetsQuery.error;
  const scenePlacementMessage = scenePlacementReady
    ? widgetsQuery.error ? "Widgets konnten nicht geladen werden." : undefined : scenePlacementError
    ? alertsQuery.error && topfiPlacementReady
      ? "Alerts konnten nicht geladen werden. Topfi lässt sich trotzdem platzieren."
      : "Szenenplatzierungen konnten nicht geladen werden." : "Lädt …";
  const savedWidth = configSize?.w ?? 1920;
  const savedHeight = configSize?.h ?? 1080;
  const savedSceneSize = useMemo(() => ({ w: savedWidth, h: savedHeight }), [savedHeight, savedWidth]);
  const sceneSizeDraft = snapshot.boxDirty;
  const alertDraftDirty = Boolean(snapshot.doc && editorSnapshotOf(snapshot.doc, snapshot.name) !== snapshot.savedSnapshot);

  const alerts = Array.isArray(alertsQuery.data?.alerts) ? alertsQuery.data.alerts : emptyAlerts;
  const media = mediaQuery.data?.media ?? emptyMedia;
  const mediaStatus = mediaQuery.data ? "ready" as const : mediaQuery.isError ? "error" as const : "loading" as const;
  const ruleRows = rulesQuery.data?.rules ?? noRules;
  const topfiPreviewUrl = media.find((item) => item.id === topfiQuery.data?.preview_media_id && item.kind === "image")?.url;
  const voices = useMemo(() => {
    const selected = voicesQuery.data?.voice;
    return selected && !(GOOGLE_TTS_VOICES as readonly string[]).includes(selected) ? [selected, ...GOOGLE_TTS_VOICES] : [...GOOGLE_TTS_VOICES];
  }, [voicesQuery.data?.voice]);

  const shouldRetryAlerts = Boolean(alertsQuery.error || !hasLoadedAlerts);
  const shouldRetryConfig = Boolean(configQuery.error || !hasLoadedConfig);
  const shouldRetryTopfi = Boolean(topfiQuery.error || !hasLoadedTopfi);
  const refetchAlerts = alertsQuery.refetch;
  const refetchConfig = configQuery.refetch;
  const refetchTopfi = topfiQuery.refetch;
  const shouldRetryWidgets = Boolean(widgetsQuery.error);
  const refetchWidgets = widgetsQuery.refetch;
  const retryScenePlacements = useCallback(async (): Promise<void> => {
    if (placementRetryInFlight.current) return;
    placementRetryInFlight.current = true;
    setPlacementRetrying(true);
    const retries: Array<Promise<unknown>> = [];
    if (shouldRetryAlerts) retries.push(refetchAlerts());
    if (shouldRetryConfig) retries.push(refetchConfig());
    if (shouldRetryTopfi) retries.push(refetchTopfi());
    if (shouldRetryWidgets) retries.push(refetchWidgets());
    try { await Promise.all(retries); }
    finally { placementRetryInFlight.current = false; setPlacementRetrying(false); }
  }, [refetchAlerts, refetchConfig, refetchTopfi, refetchWidgets, shouldRetryAlerts, shouldRetryConfig, shouldRetryTopfi,
    shouldRetryWidgets]);

  const alertSaveWrite = useWrite<AlertSaveVariables, EditorAlert>({
    channelId, resource: "alerts",
    fn: ({ id, recordId, revision, name, doc }) => request<EditorAlert>(`${api}/alerts${id === null ? "" : `/${String(id)}`}`, {
      method: id === null ? "POST" : "PUT",
      body: { name, doc, expected_revision: id === null ? 0 : revision, ...(id === null ? {} : { expected_record_id: recordId }) }
    }),
    onSaved: (saved, variables) => {
      const current = store.getSnapshot();
      if (generation.current === variables.generation && current.alert.id === variables.id && current.doc) {
        clearEditorConflictToast();
        store.actions.acknowledgeSaved(variables.doc, variables.editorName, saved.name ?? variables.name, {
          id: saved.id, recordId: saved.record_id, revision: saved.revision
        }, variables.editorDoc);
        const acknowledged = store.getSnapshot();
        const alertDraftRemains = Boolean(acknowledged.doc &&
          editorSnapshotOf(acknowledged.doc, acknowledged.name) !== acknowledged.savedSnapshot);
        if (!alertDraftRemains) {
          reopenKeptDraftOnAlerts.current = false;
          reopenedKeptDraft.current = false;
        }
      }
    },
    onError: () => undefined
  });
  const alertTestWrite = useWrite<{ type: string; forceAlertId: number; forceAlertRecordId: string; forceMediaId?: number;
    fields?: Record<string, unknown> }, unknown>({
    ask: "test",
    channelId,
    resource: "alert-test",
    fn: ({ type, forceAlertId, forceAlertRecordId, forceMediaId, fields }) => request<unknown>(`${api}/test`, {
      method: "POST",
      body: { type, force_alert_id: forceAlertId, force_alert_record_id: forceAlertRecordId,
        ...(forceMediaId !== undefined ? { force_media_id: forceMediaId } : {}), ...(fields ? { fields } : {}) }
    }),
    onError: (error) => toast(`Test konnte nicht gesendet werden: ${displayError(error)}`, "error")
  });
  const duplicateWrite = useWrite<{ alert: EditorAlert; name: string }, EditorAlert>({
    channelId, resource: "alerts",
    fn: ({ alert, name }) => request<EditorAlert>(`${api}/alerts`, {
      method: "POST", body: { name, doc: alert.doc, expected_revision: 0, copy_of: alert.record_id }
    })
  });
  const deleteWrite = useWrite<{ alert: EditorAlert; body: AlertDeleteBody }, true>({
    // Der Stream-Hinweis steht im Löschdialog selbst.
    ask: false,
    channelId, resource: "alerts",
    fn: async ({ alert, body }) => {
      await request<void>(`${api}/alerts/${String(alert.id)}`, { method: "DELETE", body });
      return true;
    },
    // Der Löschdialog zeigt Fehler selbst.
    onError: () => undefined
  });
  const configWrite = useWrite<ConfigSaveVariables, ConfigResponse>({
    channelId, resource: "config", queue: true, draftSection: "scene",
    fn: (variables) => {
      const current = queryClient.getQueryData<ConfigResponse>(keys.config(channelId)) ?? configQuery.data;
      const expectedRevision = variables.kind === "box"
        ? current?.revision !== undefined && configBoxMatches(current.config?.alert_box, variables.baseline)
          ? current.revision : variables.revision
        // Like the box: a newer revision counts only while the background that was replaced still stands.
        : current?.revision !== undefined && JSON.stringify(current.config?.scene_bg) === JSON.stringify(variables.baseline)
          ? current.revision : variables.revision;
      const update = variables.kind === "box"
        ? { alert_box: { preset: variables.preset, w: variables.w, h: variables.h } }
        : { scene_bg: variables.value };
      return request<ConfigResponse>(`${api}/config`, {
        method: "PUT", body: { expected_revision: expectedRevision, ...update }
      });
    },
    onSaved: (saved, variables) => {
      if (variables.kind === "box") store.actions.acknowledgeBoxSaved(variables,
        { revision: saved.revision ?? (queryClient.getQueryData<ConfigResponse>(keys.config(channelId))?.revision ?? 0),
          blockTerms: saved.block_terms ?? store.getSnapshot().box.blockTerms });
    },
    onError: () => undefined
  });
  useEffect(() => {
    const box = configQuery.data?.config?.alert_box;
    if (!configQuery.data || !box || !Number.isSafeInteger(box.w) || !Number.isSafeInteger(box.h)) return;
    const snapshot = store.getSnapshot();
    const current = snapshot.box;
    const preset = box.preset ?? "custom";
    if (current.w !== current.savedW || current.h !== current.savedH || current.preset !== current.savedPreset) return;
    const revision = configQuery.data.revision ?? current.revision;
    const conflictStillAhead = configConflictStillAhead(snapshot, revision);
    store.actions.setBoxSaved({ w: box.w!, h: box.h!, preset, revision,
      blockTerms: configQuery.data.block_terms ?? current.blockTerms }, { preserveConflict: conflictStillAhead });
  }, [configQuery.data, store]);

  useEffect(() => {
    const currentOpen = openedPreview.current;
    if (!currentOpen || !snapshot.editorOpen || currentOpen.manuallyChanged || rulesQuery.data === undefined ||
        rulesQuery.data === currentOpen.rulesData || snapshot.alert.id !== currentOpen.alert.id ||
        snapshot.alert.recordId !== currentOpen.alert.record_id) return;
    currentOpen.rulesData = rulesQuery.data;
    store.actions.setPreview({ type: initialPreviewTypeForAlert(currentOpen.alert, rulesQuery.data.rules ?? noRules) });
  }, [rulesQuery.data, snapshot.alert.id, snapshot.alert.recordId, snapshot.editorOpen, store]);

  useEffect(() => {
    if (initialAlertsLoaded.current || !alertsQuery.data) return;
    initialAlertsLoaded.current = true;
    if (editorOpenedByUser.current) return;
    const first = alerts[0];
    if (first) store.actions.setDocument(first.doc, first.name, { id: first.id, recordId: first.record_id, revision: first.revision }, true);
    else store.actions.setDocument(newAlertDocument(voicesQuery.data?.voice), "Neuer Alert", {}, true);
  }, [alerts, alertsQuery.data, store, voicesQuery.data?.voice]);

  useEffect(() => {
    const overlay = linksQuery.data?.links?.overlay;
    if (typeof overlay === "string") store.actions.setOverlayUrl(overlay);
  }, [linksQuery.data?.links?.overlay, store]);

  useLayoutEffect(() => {
    const body = rootRef.current?.ownerDocument.body;
    if (body) body.dataset.editorOpen = String(editorActive && snapshot.editorOpen);
    if (editorActive && snapshot.editorOpen) {
      const properties = rootRef.current?.querySelector<HTMLElement>("[data-properties]");
      const bounds = properties?.getBoundingClientRect();
      const partialControl = properties && bounds ? [...properties.querySelectorAll<HTMLElement>("input,select,textarea")]
        .find((element) => {
          const rect = element.getBoundingClientRect();
          return rect.height > 0 && rect.top < bounds.bottom && rect.bottom > bounds.bottom;
        }) : undefined;
      if (partialControl && properties && bounds) {
        properties.scrollTop += partialControl.getBoundingClientRect().bottom - bounds.bottom;
      }
    }
  }, [editorActive, snapshot.editorOpen]);

  useEffect(() => {
    if (editorActive) {
      if (activeSection === "alerts" && resumeDraft && resumeAfterMedia.current) {
        resumeAfterMedia.current = false;
        onDraftResumed();
        store.actions.setEditorOpen(true);
        return;
      }
      if (activeSection === "alerts" && reopenKeptDraftOnAlerts.current) {
        reopenKeptDraftOnAlerts.current = false;
        if (alertDraftDirty) {
          reopenedKeptDraft.current = true;
          store.actions.setEditorOpen(true);
        }
      }
      return;
    }
    if (activeSection === "scene" && snapshot.editorOpen && alertDraftDirty) reopenKeptDraftOnAlerts.current = true;
    if (snapshot.preview.playing) store.actions.setPreview({ playing: false });
    if (snapshot.editorOpen) store.actions.setEditorOpen(false);
  }, [activeSection, alertDraftDirty, editorActive, onDraftResumed, resumeDraft, snapshot.editorOpen, snapshot.preview.playing, store]);

  /** The Inspector link to Medien keeps the open alert (new or saved) as a draft and brings it back on return. */
  function openMedia(): void {
    resumeAfterMedia.current = store.getSnapshot().editorOpen;
    onOpenMedia();
  }

  function confirm(message: string): boolean {
    return rootRef.current?.ownerDocument.defaultView?.confirm(message) ?? true;
  }

  const showEditorConflict = useCallback((conflictGeneration: number, conflictAlert: EditorSnapshot["alert"]): void => {
    clearEditorConflictToast();
    store.actions.setConflict("editor", true);
    if (!store.getSnapshot().editorOpen) {
      toast.sticky(<span>
        Dieser Alert wurde zwischenzeitlich geändert. {" "}
        <button type="button" className="toast-action" onClick={() => {
          const current = store.getSnapshot();
          if (generation.current !== conflictGeneration || current.alert.id !== conflictAlert.id ||
              current.alert.recordId !== conflictAlert.recordId) {
            clearEditorConflictToast();
            return;
          }
          void reloadAlertRef.current?.();
        }}>Neu laden</button>
      </span>);
      editorConflictToastRef.current = getToastSnapshot();
    }
  }, [clearEditorConflictToast, store]);

  const save = useCallback(async (confirmed?: true): Promise<void> => {
    if (saveInFlight.current) return;
    const submitted = store.getSnapshot();
    if (!submitted.doc) return;
    const submittedGeneration = generation.current;
    const submittedDiscardGeneration = discardGeneration.current;
    const abandonIfStale = () => {
      if (generation.current === submittedGeneration) return false;
      clearToastIf(savingToastRef.current);
      savingToastRef.current = null;
      return true;
    };
    const submittedName = submitted.name.trim();
    const alertDirty = editorSnapshotOf(submitted.doc, submitted.name) !== submitted.savedSnapshot;
    if (!alertDirty) return;
    // Erst nach dem Vergleich: Ein alter Anker am Video ist allein keine Änderung.
    const submittedDoc = withDerivedAnchors(structuredClone(submitted.doc));
    // A validation error shows where it can be fixed: on its layer, otherwise on the alert tab.
    const showIssue = (layerId?: string): void => {
      if (layerId === undefined) store.actions.setPanelTab("alert");
      else if (store.getSnapshot().doc?.layers.some((layer) => layer.id === layerId)) store.actions.setSelectedLayer(layerId);
    };
    if (submittedName.length === 0) { showIssue(); toast("Bitte einen Namen eingeben.", "error"); return; }
    if (submittedName.length > 80) { showIssue(); toast("Der Alert-Name darf höchstens 80 Zeichen lang sein.", "error"); return; }
    const invalidGeometry = submittedDoc.layers.flatMap((layer) => (["x", "y", "w", "h"] as const)
      .filter((field) => !Number.isFinite(layer[field]) || layer[field] < (field === "x" || field === "y" ? -50 : 0.1) || layer[field] > 150)
      .map((field) => ({ layer, field })));
    if (invalidGeometry.length) {
      const { layer, field } = invalidGeometry[0]!;
      store.actions.setInvalidLayer(layer.id, true);
      showIssue(layer.id);
      toast(`Ebene „${layer.name}“: ${field.toUpperCase()} muss zwischen ${field === "x" || field === "y" ? "−50" : "0,1"} und 150 Prozent liegen.`, "error");
      return;
    }
    if (mediaStatus !== "ready" && submittedDoc.layers.some((layer) => layer.type === "image" || layer.type === "video")) {
      toast(mediaStatus === "error"
        ? "Die Medien konnten nicht geladen werden. Bitte die Seite neu laden und noch einmal speichern."
        : "Die Medien werden noch geladen. Bitte gleich noch einmal speichern.", "error");
      return;
    }
    const ids = new Set<string>();
    for (const layer of submittedDoc.layers) {
      const mediaProblem = layerMediaProblem(layer, media);
      if (mediaProblem || ids.has(layer.id)) {
        store.actions.setInvalidLayer(layer.id, true);
        showIssue(layer.id);
        toast(mediaProblem ? `Ebene „${layer.name}“: ${mediaProblem}` : "Ebenenkennungen müssen eindeutig sein.", "error");
        return;
      }
      ids.add(layer.id);
    }
    if (submittedDoc.sound_media_id !== null && !media.some((item) => item.id === submittedDoc.sound_media_id && item.kind === "audio")) {
      showIssue();
      toast("Bitte einen verfügbaren Sound auswählen oder „Kein Sound“ wählen.", "error"); return;
    }
    const mainTexts = submittedDoc.layers.filter((layer) => layer.type === "text" && layer.role === "main");
    if (mainTexts.length > 1) {
      showIssue((mainTexts.find((layer) => layer.id === submitted.selectedLayerId) ?? mainTexts[1]!).id);
      toast("Nur eine Textebene darf als Haupttext markiert sein.", "error"); return;
    }
    const compositionValidation = validateComposition(submittedDoc,
      new Map(media.map((item) => [item.id, item.kind])));
    if (!compositionValidation.valid) {
      const issue = compositionValidation.errors[0]!;
      const index = compositionLayerIndexFromErrorPath(issue.path);
      const layer = index === null ? undefined : submittedDoc.layers[index];
      if (layer) store.actions.setInvalidLayer(layer.id, true);
      showIssue(layer?.id);
      toast(layer ? `Bitte prüfe die markierte Ebene „${layer.name}“: ${issue.path} (${issue.code}).` :
        `Komposition bitte prüfen: ${issue.path} (${issue.code}).`, "error");
      return;
    }
    saveInFlight.current = true;
    setManualSavePending(true);
    toast("Speichere …", "hint");
    savingToastRef.current = getToastSnapshot();
    try {
      const saved = await alertSaveWrite.run({ id: submitted.alert.id, recordId: submitted.alert.recordId,
        revision: submitted.alert.revision, name: submittedName, editorName: submitted.name,
        doc: submittedDoc, editorDoc: submitted.doc, generation: submittedGeneration }, confirmed);
      // The saved alert may be the first to need a newer overlay page, also if another alert is open by now.
      if (saved) void refreshConnectionStatus(queryClient, channelId);
      if (abandonIfStale()) return;
      if (!saved) throw new Error("Der Alert wird gerade gespeichert.");
      queryClient.setQueryData<AlertsResponse>(keys.alerts(channelId), (current) => {
        const list = current?.alerts ?? [];
        const index = list.findIndex((item) => item.id === saved.id);
        if (submitted.alert.id === null) return { alerts: [saved, ...list.filter((item) => item.id !== saved.id)] };
        const next = [...list];
        if (index < 0) next.unshift(saved); else next[index] = saved;
        return { alerts: next };
      });
      if (abandonIfStale()) return;
      const current = store.getSnapshot();
      const changedWhileSaving = generation.current === submittedGeneration && Boolean(current.doc) &&
        editorSnapshotOf(current.doc, current.name) !== current.savedSnapshot;
      savingToastRef.current = null;
      toast(["Alert gespeichert.", changedWhileSaving ? "Weitere Änderungen sind noch ungespeichert." : ""]
        .filter(Boolean).join(" "));
    } catch (error) {
      if (discardGeneration.current !== submittedDiscardGeneration) {
        abandonIfStale();
        return;
      }
      if (generation.current !== submittedGeneration) {
        abandonIfStale();
        return;
      }
      clearToastIf(savingToastRef.current);
      savingToastRef.current = null;
      const current = error instanceof ApiError ? error : null;
      if (current?.status === 409 && current.code === "revision_conflict") {
        showEditorConflict(submittedGeneration, submitted.alert);
      } else if (current?.status === 409 && current.code === "record_identity_conflict") {
        showEditorConflict(submittedGeneration, submitted.alert);
      } else if (current?.code === "validation_failed") {
        const field = current.data?.fields?.[0];
        if (typeof field?.field === "string") {
          const index = compositionLayerIndexFromErrorPath(field.field);
          const layer = index === null ? undefined : submittedDoc.layers[index];
          if (layer) store.actions.setInvalidLayer(layer.id, true);
          showIssue(layer?.id);
          toast(layer ? `Bitte prüfe die markierte Ebene „${layer.name}“: ${field.field}${field.code ? ` (${field.code})` : ""}.` :
            `Alert bitte prüfen: ${field.field}${field.code ? ` (${field.code})` : ""}.`, "error");
        } else {
          showIssue();
          toast("Alert bitte prüfen: Die gespeicherten Werte entsprechen nicht den Editor-Regeln.", "error");
        }
      } else toast(historyError(error) ?? current?.message ?? displayError(error), "error");
      throw error;
    } finally { saveInFlight.current = false; setManualSavePending(false); }
  }, [alertSaveWrite, channelId, media, mediaStatus, queryClient, showEditorConflict, store]);

  const saveScene = useCallback(async (confirmed?: true): Promise<void> => {
    if (sceneSaveInFlight.current) return;
    const current = store.getSnapshot();
    if (!current.boxDirty) return;
    if (current.box.w < 200 || current.box.w > 4096 || current.box.h < 200 || current.box.h > 4096) {
      toast("Breite und Höhe der Alert-Box müssen zwischen 200 und 4096 Pixeln liegen.", "error");
      return;
    }
    sceneSaveInFlight.current = true;
    setSceneSavePending(true);
    toast("Speichere …", "hint");
    try {
      await configWrite.run({ kind: "box", w: current.box.w, h: current.box.h, preset: current.box.preset,
        revision: current.box.revision, baseline: { w: current.box.savedW, h: current.box.savedH, preset: current.box.savedPreset } }, confirmed);
      toast("Szenengröße gespeichert.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === "revision_conflict") {
        const conflictRevision = error.data?.revision;
        store.actions.setConflict("box", true, Number.isSafeInteger(conflictRevision) ? conflictRevision as number : undefined);
      } else toast(displayError(error), "error");
      throw error;
    } finally {
      sceneSaveInFlight.current = false;
      setSceneSavePending(false);
    }
  }, [configWrite, store]);

  const discard = useCallback((): void => {
    const current = store.getSnapshot();
    const closeReopenedDraft = reopenedKeptDraft.current;
    const selected = alerts.find((item) => item.id === current.alert.id && item.record_id === current.alert.recordId);
    const keepOpenedPreview = Boolean(selected && current.editorOpen && !closeReopenedDraft &&
      openedPreview.current?.alert.id === selected.id && openedPreview.current.alert.record_id === selected.record_id);
    if (!keepOpenedPreview) openedPreview.current = null;
    reopenKeptDraftOnAlerts.current = false;
    reopenedKeptDraft.current = false;
    clearEditorConflictToast();
    discardGeneration.current += 1;
    generation.current += 1;
    if (selected) store.actions.setDocument(selected.doc, selected.name,
      { id: selected.id, recordId: selected.record_id, revision: selected.revision }, true);
    else store.actions.setDocument(newAlertDocument(voicesQuery.data?.voice), "Neuer Alert", {}, true);
    store.actions.setPreview({ playing: false });
    if (closeReopenedDraft) store.actions.setEditorOpen(false);
  }, [alerts, clearEditorConflictToast, store, voicesQuery.data?.voice]);

  const discardScene = useCallback((): void => {
    const current = store.getSnapshot();
    const latest = queryClient.getQueryData<ConfigResponse>(keys.config(channelId));
    const box = latest?.config?.alert_box;
    const revision = latest?.revision ?? current.box.revision;
    const hasLatestBox = box && Number.isSafeInteger(box.w) && Number.isSafeInteger(box.h);
    if (hasLatestBox && revision >= current.box.revision) {
      const conflictStillAhead = configConflictStillAhead(current, revision);
      store.actions.setBoxSaved({ w: box.w!, h: box.h!, preset: box.preset ?? "custom", revision,
        blockTerms: latest?.block_terms ?? current.box.blockTerms }, { preserveConflict: conflictStillAhead });
    } else {
      store.actions.setBox({ w: current.box.savedW, h: current.box.savedH, preset: current.box.savedPreset });
    }
  }, [channelId, queryClient, store]);

  useEffect(() => {
    const unregisterAlerts = registerDraft("alerts", {
      dirty: alertDraftDirty,
      pending: alertSaveWrite.isPending || deleteWrite.isPending || (snapshot.editorOpen && manualSavePending),
      valid: !alertSaveWrite.isPending && !manualSavePending,
      save,
      discard
    });
    const unregisterScene = registerDraft("scene", {
      dirty: snapshot.boxDirty,
      pending: nudgePending || scenePlacementBusyIds.size > 0 || topfiPlacementBusy || widgetPlacementBusy || backgroundPending ||
        sceneSavePending,
      valid: !configWrite.isPending && !sceneSavePending,
      save: saveScene,
      discard: discardScene
    });
    return () => { unregisterAlerts(); unregisterScene(); };
  }, [alertDraftDirty, alertSaveWrite.isPending, backgroundPending, configWrite.isPending, deleteWrite.isPending, discard,
    discardScene, manualSavePending, nudgePending, save, saveScene, scenePlacementBusyIds.size, sceneSavePending, snapshot.boxDirty,
    snapshot.editorOpen, topfiPlacementBusy, widgetPlacementBusy]);

  function setPending(id: number, value: boolean): void {
    if (value) pendingIdsRef.current.add(id); else pendingIdsRef.current.delete(id);
    setPendingIds(new Set(pendingIdsRef.current));
  }

  function create(): void {
    cancelOpen();
    const state = store.getSnapshot();
    const alertDirty = Boolean(state.doc && editorSnapshotOf(state.doc, state.name) !== state.savedSnapshot);
    if (alertDirty && !confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Neuen Alert anlegen?")) return;
    clearEditorConflictToast();
    openedPreview.current = null;
    reopenKeptDraftOnAlerts.current = false;
    reopenedKeptDraft.current = false;
    generation.current += 1;
    editorOpenedByUser.current = true;
    store.actions.setDocument(newAlertDocument(voicesQuery.data?.voice), "Neuer Alert", {}, true);
    store.actions.setPreview({ playing: false });
    store.actions.setPreviewTime(0);
    store.actions.setEditorOpen(true);
  }

  function open(alert: EditorAlert, beforeOpen?: () => void): boolean {
    const attempt = ++openRequest.current;
    // A move that still rests or runs is written first, so the editor starts from the revision it leaves behind.
    nudgeFlush.current?.();
    const running = placementsOf(alert.id);
    if (running.length > 0) {
      void Promise.all(running).then((written) => {
        if (openRequest.current !== attempt) return;
        // Die Meldung steht schon; aus der Schnellsuche geht es zurück in die Szene.
        if (!written.every(Boolean)) {
          if (sectionRef.current !== "scene") onOpenScene();
          return;
        }
        const latest = queryClient.getQueryData<AlertsResponse>(keys.alerts(channelId))?.alerts
          .find((item) => item.record_id === alert.record_id);
        if (latest) open(latest, beforeOpen);
      });
      return false;
    }
    if (scenePlacementBusyIdsRef.current.has(alert.id)) return false;
    const current = store.getSnapshot();
    const alertDirty = Boolean(current.doc && editorSnapshotOf(current.doc, current.name) !== current.savedSnapshot);
    if (alertDirty && current.alert.id === alert.id && current.alert.recordId === alert.record_id) {
      beforeOpen?.();
      editorOpenedByUser.current = true;
      store.actions.setPreview({ playing: false });
      store.actions.setEditorOpen(true);
      return true;
    }
    if (alertDirty && !confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Alert trotzdem wechseln?")) return false;
    const latestAlert = queryClient.getQueryData<AlertsResponse>(keys.alerts(channelId))?.alerts.find((item) => item.id === alert.id);
    if (scenePlacementBusyIdsRef.current.has(alert.id) ||
        (deleteInFlight.current && deletingIdRef.current === alert.id) ||
        !latestAlert || latestAlert.record_id !== alert.record_id || latestAlert.revision !== alert.revision) return false;
    generation.current += 1;
    editorOpenedByUser.current = true;
    beforeOpen?.();
    clearEditorConflictToast();
    reopenKeptDraftOnAlerts.current = false;
    reopenedKeptDraft.current = false;
    const currentRules = queryClient.getQueryData<RulesResponse>(keys.rules(channelId));
    openedPreview.current = { alert, rulesData: currentRules, manuallyChanged: false };
    store.actions.setDocument(alert.doc, alert.name, { id: alert.id, recordId: alert.record_id, revision: alert.revision }, true);
    // Eigene Testwerte gelten, solange der Alert offen oder als Entwurf in Arbeit ist, auch über „Medien“ hinweg.
    store.actions.setPreview({ playing: false, testValues: {}, type: initialPreviewTypeForAlert(alert, currentRules?.rules ?? noRules) });
    store.actions.setPreviewTime(0);
    store.actions.setEditorOpen(true);
    return true;
  }

  function close(): void {
    const current = store.getSnapshot();
    const alertDirty = Boolean(current.doc && editorSnapshotOf(current.doc, current.name) !== current.savedSnapshot);
    if (alertDirty && !confirm("Ungespeicherte Änderungen verwerfen und zur Alert-Übersicht zurückkehren?")) return;
    openedPreview.current = null;
    reopenKeptDraftOnAlerts.current = false;
    reopenedKeptDraft.current = false;
    if (alertDirty) discard();
    store.actions.setPreview({ playing: false });
    store.actions.setEditorOpen(false);
  }

  async function duplicate(alert: EditorAlert): Promise<void> {
    if (pendingIdsRef.current.has(alert.id)) return;
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    setPending(alert.id, true);
    const name = uniqueAlertCopyName(alert.name, alerts.map((item) => item.name));
    try {
      const copy = await duplicateWrite.run({ alert, name }, true);
      if (!copy) return;
      queryClient.setQueryData<AlertsResponse>(keys.alerts(channelId), (current) => ({ alerts: [
        ...(current?.alerts ?? alerts).filter((item) => item.id !== copy.id), copy
      ] }));
      toast("Alert dupliziert.");
    } catch (error) {
      toast(error instanceof ApiError && error.code === "alert_name_exists" ? "Ein Alert mit diesem Namen existiert bereits." :
        isOriginalGone(error) ? "Dieser Alert wurde gelöscht. Lade die Seite neu." :
        historyError(error) ?? "Alert konnte nicht dupliziert werden.", "error");
    } finally { setPending(alert.id, false); }
  }

  async function remove(alert: EditorAlert, body: AlertDeleteBody): Promise<void> {
    if (deleteInFlight.current || pendingIdsRef.current.has(alert.id)) return;
    deleteInFlight.current = true;
    deletingIdRef.current = alert.id;
    setDeletePending(true);
    setPending(alert.id, true);
    try {
      const deleted = await deleteWrite.run({ alert, body });
      if (!deleted) return;
      queryClient.setQueryData<AlertsResponse>(keys.alerts(channelId), (current) => ({ alerts: (current?.alerts ?? alerts).filter((item) => item.id !== alert.id) }));
      setDeleteTarget(null);
      toastDeleted(channelId, "Alert gelöscht.", { kind: "alert", key: alert.record_id });
    } finally { deleteInFlight.current = false; deletingIdRef.current = null; setDeletePending(false); setPending(alert.id, false); }
  }
  async function reloadConfig(): Promise<void> {
    if (configReloadInFlight.current) return;
    configReloadInFlight.current = true;
    setConfigReloading(true);
    const before = boxSignature(store.getSnapshot().box);
    try {
      const queryKey = keys.config(channelId);
      await queryClient.cancelQueries({ queryKey, exact: true });
      const latest = await queryClient.fetchQuery({ queryKey,
        queryFn: ({ signal }) => request<ConfigResponse>(`${api}/config`, { signal }), staleTime: 0 });
      const current = store.getSnapshot();
      if (boxSignature(current.box) !== before) return;
      const box = latest.config?.alert_box;
      if (!box || !Number.isSafeInteger(box.w) || !Number.isSafeInteger(box.h)) throw new Error("Ungültige Alert-Box-Einstellungen.");
      if (configConflictStillAhead(current, latest.revision ?? current.box.revision, false)) {
        toast("Die geladene Alert-Box-Konfiguration ist noch nicht aktuell.", "error");
        return;
      }
      store.actions.setBoxSaved({ w: box.w!, h: box.h!, preset: box.preset ?? "custom", revision: latest.revision ?? 1,
        blockTerms: latest.block_terms ?? [] });
      toast("Aktuelle Alert-Box-Einstellungen geladen.");
    } catch (error) { toast(error instanceof Error ? error.message : "Die aktuellen Daten konnten nicht geladen werden.", "error"); }
    finally { configReloadInFlight.current = false; setConfigReloading(false); }
  }

  const reloadAlert = useCallback(async (): Promise<void> => {
    if (alertReloadInFlight.current) return;
    const before = store.getSnapshot();
    if (before.alert.id === null) { discard(); return; }
    alertReloadInFlight.current = true;
    setAlertReloading(true);
    const token = generation.current;
    const state = editorSnapshotOf(before.doc, before.name);
    try {
      const latest = await queryClient.fetchQuery({ queryKey: keys.alerts(channelId, before.alert.id),
        queryFn: ({ signal }) => request<EditorAlert>(`${api}/alerts/${String(before.alert.id)}`, { signal }), staleTime: 0 });
      const current = store.getSnapshot();
      if (generation.current !== token || current.alert.id !== before.alert.id ||
          editorSnapshotOf(current.doc, current.name) !== state) return;
      store.actions.setDocument(latest.doc, latest.name, { id: latest.id, recordId: latest.record_id, revision: latest.revision }, true);
      clearEditorConflictToast();
      queryClient.setQueryData<AlertsResponse>(keys.alerts(channelId), (data) => ({
        alerts: (data?.alerts ?? alerts).map((item) => item.id === latest.id ? latest : item)
      }));
      store.actions.setConflict("editor", false);
      toast("Aktuelle Version geladen.");
    } catch (error) { toast(error instanceof Error ? error.message : "Der Alert konnte nicht geladen werden.", "error"); }
    finally { alertReloadInFlight.current = false; setAlertReloading(false); }
  }, [alerts, api, channelId, clearEditorConflictToast, discard, queryClient, store]);

  useEffect(() => { reloadAlertRef.current = reloadAlert; }, [reloadAlert]);

  const alertsWithUsage = useMemo(() => applyUsage(alerts, ruleRows), [alerts, ruleRows]);
  const overlayUrl = linksQuery.data?.links?.overlay ?? snapshot.overlayUrl;
  const sceneBackground = configQuery.data?.config?.scene_bg;
  const serverTopfiFrame = {
    x: topfiQuery.data?.scene_place?.x ?? 64.84,
    y: topfiQuery.data?.scene_place?.y ?? 28.52,
    sw: topfiQuery.data?.scene_place?.sw ?? 26.56
  };
  const topfiFrame = pendingTopfiFrame ?? serverTopfiFrame;

  function setPendingSceneFrame(id: number, frame: AlertFrame | null): void {
    setPendingSceneFrames((current) => {
      const next = { ...current };
      if (frame) next[id] = frame; else delete next[id];
      return next;
    });
  }

  function updateAlertCaches(alert: EditorAlert): void {
    queryClient.setQueryData(keys.alerts(channelId, alert.id), alert);
    queryClient.setQueryData<AlertsResponse>(keys.alerts(channelId), (current) => {
      const list = current?.alerts ?? alerts;
      const index = list.findIndex((item) => item.id === alert.id);
      if (index < 0) return { alerts: [alert, ...list] };
      const next = [...list];
      next[index] = alert;
      return { alerts: next };
    });
  }

  async function reloadAlertPlacement(id: number): Promise<void> {
    const latest = await queryClient.fetchQuery<EditorAlert>({ queryKey: keys.alerts(channelId, id),
      queryFn: ({ signal }) => request<EditorAlert>(`${api}/alerts/${String(id)}`, { signal }), staleTime: 0 });
    updateAlertCaches(latest);
  }

  async function commitAlertPlacement(source: EditorAlert, frame: AlertFrame,
    placementDoc?: AlertDocument, confirmed?: true): Promise<boolean | void> {
    if (!scenePlacementReady || scenePlacementBusyIdsRef.current.has(source.id)) return;
    const next = clampAlertFrame(frame);
    const baseline = source.doc.frame ?? { w: savedSceneSize.w, h: savedSceneSize.h, x: 0, y: 0, sw: 100 };
    const doc = structuredClone(placementDoc ?? source.doc);
    doc.frame = next;
    if (JSON.stringify(next) === JSON.stringify(baseline) && JSON.stringify(doc) === JSON.stringify(source.doc)) return true;
    // Die neue Stelle steht schon während der Rückfrage da; „Abbrechen“ springt auf den gespeicherten Stand zurück.
    setPendingSceneFrame(source.id, next);
    const ok = confirmed ?? confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingSceneFrame(source.id, null); return; }
    updateScenePlacementBusy(source.id, true);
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
        try { await reloadAlertPlacement(source.id); }
        catch { toast("Die aktuelle Platzierung konnte nicht geladen werden. Bitte erneut versuchen.", "error"); }
      } else toast(displayError(error), "error");
    } finally {
      setPendingSceneFrame(source.id, null);
      updateScenePlacementBusy(source.id, false);
    }
  }

  async function commitTopfiPlacement(start: { x: number; y: number; sw: number },
    frame: { x: number; y: number; sw: number }): Promise<boolean | void> {
    if (!topfiPlacementReady || topfiPlacementBusyRef.current) return;
    const next = clampTopfiPlacement(frame);
    if (next.x === start.x && next.y === start.y && next.sw === start.sw) return true;
    setPendingTopfiFrame(next);
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingTopfiFrame(null); return; }
    topfiPlacementBusyRef.current = true;
    setTopfiPlacementBusy(true);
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
      topfiPlacementBusyRef.current = false;
      setTopfiPlacementBusy(false);
    }
  }

  async function commitWidgetPlacement(start: WidgetView, wanted: WidgetPlace): Promise<boolean | void> {
    if (!widgetPlacementReady || widgetPlacementBusyRef.current) return;
    const place = clampWidgetPlace(wanted);
    if (place.x === start.place.x && place.y === start.place.y && place.sw === start.place.sw) return true;
    setPendingWidgetPlace({ id: start.id, place });
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) { setPendingWidgetPlace(null); return; }
    widgetPlacementBusyRef.current = true;
    setWidgetPlacementBusy(true);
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
      widgetPlacementBusyRef.current = false;
      setWidgetPlacementBusy(false);
    }
  }

  async function changeBackground(value: SceneBackground): Promise<void> {
    if (backgroundInFlight.current) return;
    const seen = queryClient.getQueryData<ConfigResponse>(keys.config(channelId)) ?? configQuery.data;
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    backgroundInFlight.current = true;
    setBackgroundPending(true);
    try {
      await configWrite.run({ kind: "background", value, baseline: seen?.config?.scene_bg, revision: seen?.revision ?? 0 }, true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === "revision_conflict") {
        try {
          const latest = await queryClient.fetchQuery<ConfigResponse>({ queryKey: keys.config(channelId),
            queryFn: ({ signal }) => request<ConfigResponse>(`${api}/config`, { signal }), staleTime: 0 });
          queryClient.setQueryData(keys.config(channelId), latest);
          toast("Der Szenenhintergrund wurde inzwischen geändert – neu geladen.", "error");
        } catch { toast("Die aktuellen Einstellungen konnten nicht geladen werden. Bitte erneut versuchen.", "error"); }
      } else toast(displayError(error), "error");
    } finally {
      backgroundInFlight.current = false;
      setBackgroundPending(false);
    }
  }

  async function sendEditorTest(type: string): Promise<void> {
    const current = store.getSnapshot();
    const forceAlertId = current.alert.id;
    if (forceAlertId === null) return;
    const forceMediaId = savedListMediaId(current.savedSnapshot, current.preview.media);
    const fields = previewTestFields(type, current.preview.testValues);
    try {
      const sent = await alertTestWrite.run({ type, forceAlertId, forceAlertRecordId: current.alert.recordId,
        ...(forceMediaId !== undefined ? { forceMediaId } : {}), ...(fields ? { fields } : {}) });
      if (sent !== undefined) toast("Test gesendet.");
    } catch { /* useWrite reports request errors in the shared toast. */ }
  }

  useJump(jump, activeSection === "alerts", (target) => {
    if (target.kind !== "alert" || (!alertsQuery.data && !alertsQuery.isError)) return false;
    const alert = alerts.find((item) => item.id === target.alertId);
    if (alert) {
      // Solange eine Platzierung läuft, bleibt der Sprung offen; `open` wartet selbst.
      nudgeFlush.current?.();
      const waiting = placementsOf(alert.id).length > 0;
      if (waitingJump.current !== target.id) {
        waitingJump.current = target.id;
        open(alert);
      }
      return !waiting;
    }
    else toast(alertsQuery.data ? "Dieser Alert wurde gelöscht." : "Alerts konnten nicht geladen werden.", "error");
    return true;
  });

  return <div id="composition-editor" ref={rootRef}>
    {deleteTarget && <AlertDeleteDialog channelId={channelId} alert={deleteTarget} alerts={alerts}
      onDelete={(body) => remove(deleteTarget, body)} onClose={() => setDeleteTarget(null)} />}
    <AlertOverview store={store} activeSection={activeSection} alerts={alertsWithUsage} media={media} savedSceneSize={savedSceneSize} overlayUrl={overlayUrl} pendingIds={pendingIds}
      sceneRequest={sceneRequest}
      sceneRequestLoading={configQuery.isPending || (sceneRequest?.target === "topfi" ? topfiQuery : widgetsQuery).isPending}
      deletePending={deleteWrite.isPending || deletePending}
      onReloadAlert={() => { void reloadAlert(); }} alertReloading={alertReloading}
      alertsLoadError={Boolean(alertsQuery.error)} alertsLoading={alertsQuery.isPending} onRetryAlerts={() => { void alertsQuery.refetch(); }}
      scenePlacementReady={scenePlacementReady} topfiPlacementReady={topfiPlacementReady} scenePlacementMessage={scenePlacementMessage}
      scenePlacementError={scenePlacementError || widgetsQuery.isError}
      scenePlacementRetrying={placementRetrying} scenePlacementBusyIds={scenePlacementBusyIds}
      topfiPlacementPending={topfiPlacementBusy}
      widgets={widgets} pendingWidgetPlace={pendingWidgetPlace} widgetPlacementReady={widgetPlacementReady}
      widgetPlacementPending={widgetPlacementBusy}
      onCreate={create} onOpen={open} onDuplicate={(alert) => { void duplicate(alert); }} onDelete={(alert) => { if (!deleteInFlight.current && !pendingIdsRef.current.has(alert.id)) setDeleteTarget(alert); }}
      onReloadConfig={() => { void reloadConfig(); }} configReloading={configReloading} pendingSceneFrames={pendingSceneFrames}
      onRetryPlacements={() => { void retryScenePlacements(); }} topfiFrame={topfiFrame}
      sceneBackground={sceneBackground} backgroundPending={backgroundPending}
      topfiSubtitles={topfiQuery.data?.embed?.subtitles ?? true}
      topfiPreviewUrl={topfiPreviewUrl}
      topfiWidgetStatus={mapTopfiWidgetStatus(topfiStatusQuery)}
      onOpenTopfiSettings={onOpenTopfiSettings}
      onOpenScene={onOpenScene}
      onOpenSceneAlert={(alert) => {
        if (!canOpenAlerts()) return;
        void open(alert, onOpenAlerts);
      }}
      onBackgroundChange={(value) => { void changeBackground(value); }}
      onAlertPlacementCommit={(alert, frame, doc, confirmed) =>
        trackPlacement(alert.id, commitAlertPlacement(alert, frame, doc, confirmed))}
      onTopfiPlacementCommit={(start, frame) => trackPlacement("topfi", commitTopfiPlacement(start, frame))}
      onWidgetPlacementCommit={(start, place) => trackPlacement(`widget:${start.id}`, commitWidgetPlacement(start, place))}
      onSceneSelect={cancelOpen}
      onNudgeChange={handleNudgeChange}>
      <AlertEditor usedBy={rulesQuery.data === undefined ? undefined : alertsWithUsage.find((alert) => alert.id === snapshot.alert.id)?.used_by ?? []}
        store={store} media={media} voices={voices} onClose={close} channelId={channelId} onOpenMedia={openMedia} mediaStatus={mediaStatus} onOpenScene={() => onOpenScene()}
        onPreviewTypeChange={() => { if (openedPreview.current) openedPreview.current.manuallyChanged = true; }}
        onReloadAlert={() => { void reloadAlert(); }} onReloadConfig={() => { void reloadConfig(); }}
        alertReloading={alertReloading} configReloading={configReloading}
        testSending={alertTestWrite.isPending} onSendTest={(type) => { void sendEditorTest(type); }}
        sceneBackground={sceneBackground} savedSceneSize={savedSceneSize} sceneSizeDraft={sceneSizeDraft} backgroundPending={backgroundPending}
        onBackgroundChange={(value) => { void changeBackground(value); }} />
    </AlertOverview>
  </div>;
}

/** The preview's medium if the saved version of the alert still lists it, else undefined (the server then draws). */
function savedListMediaId(savedSnapshot: string, previewMedia: { layerId: string; mediaId: number } | null): number | undefined {
  if (!previewMedia) return undefined;
  try {
    const saved = (JSON.parse(savedSnapshot) as { doc?: { layers?: CompositionLayer[] } }).doc;
    const layer = saved?.layers?.find((item) => item.id === previewMedia.layerId);
    if ((layer?.type === "video" || layer?.type === "image") && layer.media_list?.ids.includes(previewMedia.mediaId)) {
      return previewMedia.mediaId;
    }
  } catch { /* An unreadable snapshot means no saved list. */ }
  return undefined;
}

/** Why the media of an image or video layer cannot be saved, or null. Lists are checked entry by entry. */
function layerMediaProblem(layer: CompositionLayer, media: readonly EditorMedia[]): string | null {
  if (layer.type !== "image" && layer.type !== "video") return null;
  const byId = new Map(media.map((item) => [item.id, item]));
  const ids = layer.media_list ? layer.media_list.ids : layer.media_id === 0 ? [] : [layer.media_id];
  if (ids.length === 0) return "Mindestens ein Medium wählen.";
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) return "Medium fehlt.";
    if (item.kind !== "image" && item.kind !== "video") return "Das gewählte Medium ist kein Bild oder Video.";
    if (!layer.media_list && item.kind !== layer.type) return "Das gewählte Medium passt nicht zum Ebenentyp.";
  }
  return null;
}

/** Neue Alerts spielen erst das Video, dann Ansage und Nachricht. */
export function newAlertDocument(voice?: string): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: voice ?? GOOGLE_TTS_VOICES[0] ?? "de-DE-Neural2-B", read_user_text: false,
      order: { announcement: "after", message: "after" } },
    duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true }, layers: [] };
}

function boxSignature(box: EditorBoxState): string {
  return JSON.stringify({ w: box.w, h: box.h, preset: box.preset });
}

function configBoxMatches(box: { preset?: string; w?: number; h?: number } | undefined,
  baseline: { w: number; h: number; preset: string }): boolean {
  return Boolean(box && box.w === baseline.w && box.h === baseline.h && (box.preset ?? "custom") === baseline.preset);
}

function configConflictStillAhead(snapshot: Pick<EditorSnapshot, "configConflict" | "configConflictRevision">,
  revision: number, unknownRevisionIsAhead = true): boolean {
  return snapshot.configConflict && (snapshot.configConflictRevision === null
    ? unknownRevisionIsAhead : revision < snapshot.configConflictRevision);
}

function clampAlertFrame(frame: AlertFrame): AlertFrame {
  return { w: Math.max(50, Math.min(4096, Math.round(frame.w))), h: Math.max(50, Math.min(4096, Math.round(frame.h))),
    x: Math.max(-50, Math.min(150, frame.x)), y: Math.max(-50, Math.min(150, frame.y)),
    sw: Math.max(1, Math.min(150, frame.sw)) };
}

function clampTopfiPlacement(frame: { x: number; y: number; sw: number }): { x: number; y: number; sw: number } {
  const sw = Math.max(100 / 1920 * 100, Math.min(100, frame.sw));
  const heightPct = sw * 1920 / 1080;
  return { x: Math.max(0, Math.min(100, frame.x)), y: Math.max(-heightPct, Math.min(100 - heightPct, frame.y)), sw };
}

/** Der Server findet das Original nicht mehr, dessen Plätze die Kopie bekommen sollte. */
function isOriginalGone(error: unknown): boolean {
  return error instanceof ApiError && error.code === "validation_failed" &&
    (error.data?.fields?.some(({ field }) => field === "copy_of") ?? false);
}

function isPlacementConflict(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 409 &&
    (error.code === "revision_conflict" || error.code === "record_identity_conflict");
}

function applyUsage(alerts: readonly EditorAlert[], rules: readonly RuleRow[]): EditorAlert[] {
  const uses = new Map<number, Map<string, { name: string; event?: string }>>();
  const visit = (actions: RuleAction[] | undefined, rule: RuleRow): void => {
    for (const action of actions ?? []) {
      const id = action.type === "alert" ? action.alert_id : action.type === "topfi" ? action.fallback_alert_id : undefined;
      if (!Number.isSafeInteger(id)) continue;
      const event = rule.event_type;
      const name = event ? `${eventNames[event] ?? "Weiteres Ereignis"}: ${rule.name!}` : rule.name!;
      const forAlert = uses.get(id!) ?? new Map<string, { name: string; event?: string }>();
      forAlert.set(name, { name, ...(event ? { event } : {}) });
      uses.set(id!, forAlert);
    }
  };
  for (const rule of rules) {
    if (!rule.name) continue;
    visit(rule.always_actions, rule);
    for (const choice of rule.choices ?? []) visit(choice.actions, rule);
  }
  return alerts.map((alert) => {
    const usedBy = [...(uses.get(alert.id)?.values() ?? [])];
    if (JSON.stringify(alert.used_by ?? []) === JSON.stringify(usedBy)) return alert;
    return { ...alert, used_by: usedBy };
  });
}
