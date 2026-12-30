import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { compositionLayerIndexFromErrorPath, uniqueAlertCopyName } from "../../composition-editor-utils";
import { validateComposition } from "../../shared/compose";
import type { AlertDocument, CompositionLayer } from "../../shared/types";
import { GOOGLE_TTS_VOICES } from "../../shared/voice";
import { ApiError, displayError, historyError, request } from "../data/api";
import { keys } from "../data/keys";
import { refreshConnectionStatus } from "../sections/connection-data";
import { useWrite } from "../data/writes";
import { registerDraft } from "../shell/drafts";
import { useJump, type Jump } from "../shell/jump";
import { clearToastIf, getToastSnapshot, toast } from "../shell/toast";
import type { ToastSnapshot } from "../shell/toast";
import { AlertEditor } from "./AlertEditor";
import { AlertOverview } from "./AlertOverview";
import { AlertDeleteDialog, type AlertDeleteBody } from "./AlertDeleteDialog";
import { eventLabels as eventNames } from "../labels";
import { loadError } from "../event-log/codes";
import { mapTopfiWidgetStatus, topfiStatusQueryOptions } from "./topfi-status";
import { useEditor } from "./hooks";
import { initialPreviewTypeForAlert, previewTestFields, type EditorAlert, type EditorMedia } from "./preview";
import { createEditorStore, editorSnapshotOf, type EditorSnapshot, type EditorStore } from "./store";
import { withDerivedAnchors } from "./voice-setting";
import { confirmLive } from "../shell/live-ask";
import { toastDeleted } from "../changes/restore";
import type { SceneRequest, SceneTarget } from "../scenes/scene-geometry";
import { useScenes } from "../scenes/scene-data";
import { MAIN_SCENE, scenesOfAlert } from "../scenes/scene-places";
import { cropElsewhereText } from "../scenes/scene-texts";
import { ScenesSection } from "../scenes/ScenesSection";
import { useShownScene } from "../scenes/use-shown-scene";
import { useSceneConfig, useSceneSize, type ConfigResponse } from "../scenes/use-scene-config";
import { useScenePlacements, type AlertsResponse, type TopfiResponse } from "../scenes/use-scene-placements";
import { useWidgets } from "../widgets/widget-data";

interface MediaResponse { media: EditorMedia[] }
interface VoiceResponse { voice?: string }
interface RuleAction { type?: string; alert_id?: number; fallback_alert_id?: number }
interface RuleRow { name?: string; event_type?: string; always_actions?: RuleAction[]; choices?: Array<{ actions?: RuleAction[] }> }
interface RulesResponse { rules?: RuleRow[] }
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

const emptyAlerts: EditorAlert[] = [];
const emptyMedia: EditorMedia[] = [];
const noRules: RuleRow[] = [];

export function AlertsSection({ channelId, active = true, editorActive = active, sceneKey = MAIN_SCENE, role = "manager", sceneRequest, onOpenScene = () => undefined, onOpenScenes = () => undefined,
  onOpenAlerts = () => undefined, canOpenAlerts = () => true, onOpenTopfiSettings = () => undefined, onOpenMedia = () => undefined, resumeDraft = false, onDraftResumed = () => undefined,
  activeSection = "alerts", jump }: {
  channelId: string;
  active?: boolean;
  editorActive?: boolean;
  /** Die Szene aus der Adresse, `null` für die Liste; ohne Angabe die erste. */
  sceneKey?: string | null;
  /** Rolle im Kanal; ohne Angabe die mit den wenigsten Rechten. */
  role?: string;
  sceneRequest?: SceneRequest;
  jump?: Jump;
  activeSection?: "inactive" | "alerts" | "scene";
  onOpenScene?: (target?: SceneTarget, scene?: string) => void;
  /** Zur Liste der Szenen. */
  onOpenScenes?: () => void;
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
  const [deletePending, setDeletePending] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EditorAlert | null>(null);
  // Nur der letzte Öffnungsauftrag zählt: Auswahl und Navigation erhöhen die Kennung, auch zur Liste oder einer anderen Szene.
  const openRequest = useRef(0);
  const waitingJump = useRef(0);
  const sectionRef = useRef(activeSection);
  const cancelOpen = useCallback((): void => { openRequest.current += 1; }, []);
  const [manualSavePending, setManualSavePending] = useState(false);
  const [alertReloading, setAlertReloading] = useState(false);
  const pendingIdsRef = useRef(new Set<number>());
  const deleteInFlight = useRef(false);
  const deletingIdRef = useRef<number | null>(null);
  const generation = useRef(0);
  const discardGeneration = useRef(0);
  const saveInFlight = useRef(false);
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
  const sceneConfig = useSceneConfig({ channelId, store, query: configQuery });
  const voicesQuery = useQuery<VoiceResponse>({
    queryKey: keys.voices(channelId),
    queryFn: ({ signal }) => request<VoiceResponse>(`${api}/voices`, { signal }), enabled: active
  });
  const rulesQuery = useQuery<RulesResponse>({
    queryKey: keys.rules(channelId),
    queryFn: ({ signal }) => request<RulesResponse>(`${api}/rules`, { signal }), enabled: active
  });
  const topfiQuery = useQuery<TopfiResponse>({
    queryKey: keys.topfi(channelId),
    queryFn: ({ signal }) => request<TopfiResponse>(`${api}/topfi`, { signal })
  });
  const topfiStatusQuery = useQuery(topfiStatusQueryOptions(channelId));
  const widgetsQuery = useWidgets(channelId, { enabled: activeSection === "scene", poll: true });
  // Auch die Galerie: Ihre Kachel führt zu Topfi in dessen Szene.
  const scenesQuery = useScenes(channelId, { enabled: activeSection !== "inactive" });
  const shownScene = useShownScene(scenesQuery, sceneKey, activeSection === "scene");
  const isSceneList = shownScene.state === "list";
  useEffect(() => {
    sectionRef.current = activeSection;
    cancelOpen();
  }, [activeSection, shownScene.key, isSceneList, cancelOpen]);
  const placements = useScenePlacements({ channelId, store, scenes: scenesQuery.data, mainSize: sceneConfig.size,
    hasMainSize: sceneConfig.hasSize, hasSceneSize: shownScene.key === MAIN_SCENE ? sceneConfig.hasSize : shownScene.size !== null, alertsQuery, configQuery, topfiQuery, widgetsQuery });
  const { flushNudge, isAlertBusy, placementsOf } = placements;
  // Wer die Größe ändert, wartet nicht mehr auf den angefragten Alert: Der Wechsel dorthin fragte sonst nicht.
  const sceneSize = useSceneSize({ channelId, store, config: sceneConfig, shown: shownScene, active: activeSection === "scene",
    info: scenesQuery.data?.find(({ key }) => key === shownScene.key), onChange: cancelOpen });
  const alertDraftDirty = Boolean(snapshot.doc && editorSnapshotOf(snapshot.doc, snapshot.name) !== snapshot.savedSnapshot);

  const alerts = Array.isArray(alertsQuery.data?.alerts) ? alertsQuery.data.alerts : emptyAlerts;
  const media = mediaQuery.data?.media ?? emptyMedia;
  const mediaStatus = mediaQuery.data ? "ready" as const : mediaQuery.isError ? "error" as const : "loading" as const;
  const ruleRows = rulesQuery.data?.rules ?? noRules;
  const topfiPreviewUrl = media.find((item) => item.id === topfiQuery.data?.preview_media_id && item.kind === "image")?.url;
  const topfiSubtitles = topfiQuery.data?.embed?.subtitles ?? true;
  const voices = useMemo(() => {
    const selected = voicesQuery.data?.voice;
    return selected && !(GOOGLE_TTS_VOICES as readonly string[]).includes(selected) ? [selected, ...GOOGLE_TTS_VOICES] : [...GOOGLE_TTS_VOICES];
  }, [voicesQuery.data?.voice]);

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

  const { dirty: sizeDirty, pending: sizePending, valid: sizeValid, save: saveSize, discard: discardSize } = sceneSize;
  useEffect(() => {
    const unregisterAlerts = registerDraft("alerts", {
      dirty: alertDraftDirty,
      pending: alertSaveWrite.isPending || deleteWrite.isPending || (snapshot.editorOpen && manualSavePending),
      valid: !alertSaveWrite.isPending && !manualSavePending,
      save,
      discard
    });
    const unregisterScene = registerDraft("scene", {
      dirty: sizeDirty,
      pending: placements.pending || sizePending,
      valid: sizeValid,
      save: saveSize,
      discard: discardSize
    });
    return () => { unregisterAlerts(); unregisterScene(); };
  }, [alertDraftDirty, alertSaveWrite.isPending, deleteWrite.isPending, discard, discardSize, manualSavePending, placements.pending, save,
    saveSize, sizeDirty, sizePending, sizeValid, snapshot.editorOpen]);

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
    flushNudge();
    const running = placementsOf(alert.id);
    if (running.length > 0) {
      void Promise.all(running).then((written) => {
        if (openRequest.current !== attempt) return;
        // Die Meldung steht schon; aus der Schnellsuche geht es zurück in dieselbe Szene.
        if (!written.every(Boolean)) {
          if (sectionRef.current !== "scene") onOpenScene(undefined, shownScene.key);
          return;
        }
        const latest = queryClient.getQueryData<AlertsResponse>(keys.alerts(channelId))?.alerts
          .find((item) => item.record_id === alert.record_id);
        if (latest) open(latest, beforeOpen);
      });
      return false;
    }
    if (isAlertBusy(alert.id)) return false;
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
    if (isAlertBusy(alert.id) ||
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
  const editedAlert = alerts.find((item) => item.id === snapshot.alert.id);
  const furtherScenes = editedAlert ? scenesOfAlert(editedAlert).filter((key) => key !== MAIN_SCENE) : [];
  const cropNotice = furtherScenes.length > 0 ? cropElsewhereText(furtherScenes, scenesQuery.data, { saved: false }) : undefined;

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
      flushNudge();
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
    <AlertOverview store={store} active={activeSection === "alerts"} alerts={alertsWithUsage} media={media} savedSceneSize={sceneConfig.size}
      pendingIds={pendingIds} placingIds={placements.busyAlertIds} deletePending={deleteWrite.isPending || deletePending}
      alertsLoadError={Boolean(alertsQuery.error)} alertsLoading={alertsQuery.isPending}
      topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} topfiWidgetStatus={mapTopfiWidgetStatus(topfiStatusQuery)}
      alertReloading={alertReloading} onReloadAlert={() => { void reloadAlert(); }} onRetryAlerts={() => { void alertsQuery.refetch(); }}
      onCreate={create} onOpen={open} onDuplicate={(alert) => { void duplicate(alert); }}
      onDelete={(alert) => { if (!deleteInFlight.current && !pendingIdsRef.current.has(alert.id)) setDeleteTarget(alert); }}
      onPlaceTopfi={() => onOpenScene("topfi")} onOpenTopfiSettings={onOpenTopfiSettings}
      scenes={scenesQuery.data} onShowInScene={(alert) => onOpenScene(alert.id, MAIN_SCENE)}>
      <AlertEditor usedBy={rulesQuery.data === undefined ? undefined : alertsWithUsage.find((alert) => alert.id === snapshot.alert.id)?.used_by ?? []}
        store={store} media={media} voices={voices} onClose={close} channelId={channelId} onOpenMedia={openMedia} mediaStatus={mediaStatus} onOpenScene={() => onOpenScene()} cropNotice={cropNotice}
        onPreviewTypeChange={() => { if (openedPreview.current) openedPreview.current.manuallyChanged = true; }}
        onReloadAlert={() => { void reloadAlert(); }} onReloadConfig={() => { void sceneConfig.reload(); }}
        alertReloading={alertReloading} configReloading={sceneConfig.reloading}
        testSending={alertTestWrite.isPending} onSendTest={(type) => { void sendEditorTest(type); }}
        sceneBackground={sceneConfig.background} savedSceneSize={sceneConfig.size}
        backgroundPending={sceneConfig.backgroundPending} onBackgroundChange={(value) => { void sceneConfig.changeBackground(value); }} />
    </AlertOverview>
    <ScenesSection channelId={channelId} scene={shownScene} list={scenesQuery} listError={scenesQuery.error && loadError(scenesQuery.error)}
      onOpenScene={(key) => onOpenScene(undefined, key)}
      onReloadList={() => { void scenesQuery.refetch(); }} onOpenList={onOpenScenes} onOpenMain={() => onOpenScene(undefined, MAIN_SCENE)}
      role={role} active={activeSection === "scene"} request={sceneRequest}
      requestLoading={configQuery.isPending || (sceneRequest?.target === "topfi" ? topfiQuery : widgetsQuery).isPending}
      mainSize={sceneConfig.size} alerts={alertsWithUsage} media={media}
      topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl} config={sceneConfig} size={sceneSize} placements={placements}
      onSelect={cancelOpen} onOpenTopfiSettings={onOpenTopfiSettings}
      onOpenAlert={(alert) => {
        if (!canOpenAlerts()) return;
        void open(alert, onOpenAlerts);
      }} />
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

/** Der Server findet das Original nicht mehr, dessen Plätze die Kopie bekommen sollte. */
function isOriginalGone(error: unknown): boolean {
  return error instanceof ApiError && error.code === "validation_failed" &&
    (error.data?.fields?.some(({ field }) => field === "copy_of") ?? false);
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
