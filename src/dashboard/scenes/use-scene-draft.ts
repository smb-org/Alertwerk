import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { OverlayInfo, SceneRule } from "../../shared/overlays";
import type { CanvasSize, ScenePlace } from "../../shared/types";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { ApiError, refusedCodes, request } from "../data/api";
import { keys } from "../data/keys";
import { readSceneSize } from "../data/scene-size";
import type { EditorAlert } from "../editor/preview";
import { eventLabels } from "../labels";
import { editorSnapshotOf, type EditorStore } from "../editor/store";
import { registerDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { getWidgetHolds, setWidgetHolds, useWidgetHolds } from "../widgets/widget-holds";
import { useConnectionStatus, type ConnectionStatus } from "../sections/connection-data";
import { autoShownOf, notShownOf, type AutoShown } from "./scene-auto-shown";
import { copyExpectations, type ContentPatch } from "./scene-content";
import { conflictsOf, keepMine, reconcileDraft, takeTheirs, type Conflict } from "./scene-conflicts";
import { loadSceneContent, saveSceneContent, scenesQueryOptions } from "./scene-data";
import { addWidgetCopy, applyDraft, bringTopfi, contentBlock, contentElsewhere, contentView, dropRemoved, emptyDraft, holdElement, isBlankDraft, isEmptyDraft,
  placeElement, pruneDraft, refuseContent, replaceWidgetWithCopy, requestBody, resizeScene, setAlertOn, setAlertPlaced, setWidgetContent, setWidgetPlaced, setWidgetShown,
  showBlock, takenContent, type ContentView, type HeldElement, type SceneData, type SceneDraft, type TakenContent } from "./scene-draft";
import { widgetTarget, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import { alertInScene, MAIN_SCENE, sceneOfTopfi, widgetInScene } from "./scene-places";
import { connectionOf, isStatusUnknown } from "./scene-connection";
import { conflictText, contentElsewhereText, GO_TO_ALERTS_LABEL, GO_TO_RULES_LABEL, GO_TO_WIDGETS_LABEL, HELD_IN_WIDGETS_TEXT, notShownText, removedText,
  saveBlockedText, saveRefusedText, sceneErrorText, sceneRuleConflictText, staysInAlertsText, staysInLibraryText,
  staysInSceneWithoutTriggerText, unclearText, sceneAlertLeaveText } from "./scene-texts";
import { tellWithWayToAlerts, tellWithWayToWidgets, tellWithWaysToLibraries } from "./scene-library-toast";
import { addPendingSceneRule, activePendingSceneRules, hasSavedRuleRecord, pendingRuleForAlert, removePendingSceneRule,
  type SavedSceneRule } from "./scene-new-alert";
import { commitFocusedField } from "./SceneValues";
import type { ConfigResponse } from "./use-scene-config";
import type { ShownScene } from "./use-shown-scene";

export interface AlertsResponse { alerts: EditorAlert[] }
export interface SceneRulesResponse { rules?: SavedSceneRule[] }
export interface TopfiResponse {
  enabled: boolean;
  preview_media_id: number | null;
  embed: { x: number; foot: number; size: number; subtitles: boolean };
  scene_place: ScenePlace;
}

/** Was eine Geste ändert: nur die Felder, die sie bewegt hat. `held` kommt aus `hold`, als sie begann. */
export interface SceneMove { held: HeldElement; patch: Partial<WidgetPlace> }

export interface SceneEdits {
  /** Ob Ungespeichertes in der Szene liegt. */
  isDirty: boolean;
  /** „Gespeicherten Stand zeigen“ ist gedrückt: Alles ab `alerts` ist der gespeicherte Stand. Der Entwurf bleibt. */
  isPeeking: boolean;
  showSaved: (isShown: boolean) => void;
  /** Der Entwurf der gezeigten Szene und der gespeicherte Stand, für den er gilt. */
  draft: SceneDraft;
  saved: SceneData;
  /** Ab hier der gespeicherte Stand mit dem Entwurf darüber. Widgets nur, soweit diese Fassung sie zeichnen kann. */
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  /** Fehlt, solange die Liste nicht geladen ist. */
  scenes: readonly OverlayInfo[] | undefined;
  /** Größe der ersten Szene: die Leinwand jedes Alerts ohne eigenen Rahmen. */
  mainSize: CanvasSize;
  /** Größe der gezeigten Szene; ohne `hasSize` nur angenommen. */
  sceneSize: CanvasSize;
  hasSize: boolean;
  topfiFrame: TopfiFrame;
  /** Die Szene, in der Topfi mit dem Entwurf liegt. */
  topfiScene: string;
  /** Was die Quelle in OBS braucht: solange die neue Größe im Entwurf oder gerade gespeichert ist. */
  obsSize: CanvasSize | null;
  /** Zählt hoch, wenn ein Entwurf ganz oder zum Teil verworfen wurde. */
  discards: number;
  /** Worüber zu entscheiden ist. Bis dahin lässt sich nicht speichern. */
  conflicts: readonly Conflict[];
  /** Die eigenen Werte gelten gegen genau den Stand, den `conflicts` nennt. Mit `contentOf` nur der Inhalt dieses Widgets (`record_id`). */
  keepMine: (contentOf?: string) => void;
  /** Die eigenen Werte der strittigen Felder fallen weg. */
  takeTheirs: (contentOf?: string) => void;
  /**
   * Was die Felder zum Inhalt eines Widgets zeigen; `null` bei einer unbekannten Art. Die Adresse darin gehört nur in ihr
   * Feld. `held`: warum hier gerade keiner angenommen wird.
   */
  contentOf: (recordId: string) => ContentView & { held: string | undefined } | null;

  /** Was der Abgleich zuletzt an geändertem Inhalt still von nebenan übernommen hat; jedes Mal ein neues Objekt. */
  taken: readonly TakenContent[] | null;

  /** Es ist bekannt, was es gibt, auch wenn eine Abfrage gescheitert ist. */
  settled: boolean;
  /** Alerts sind platzierbar; dafür müssen Alerts, Größe und Topfi geladen sein. */
  ready: boolean;
  /** Ob sich das Ziel jetzt verschieben lässt: geladen und nicht gesperrt. */
  isReady: (target: SceneTarget) => boolean;
  /** Von „Speichern“ an, bis der neue Stand geladen ist. */
  isBusy: boolean;
  /** Nichts lässt sich ändern: `isBusy` oder `isPeeking`. */
  isLocked: boolean;
  /** Sperrt Eingaben und Speichern, solange eine Kopie angelegt wird. */
  setCopyPending: (pending: boolean) => void;
  /** Warum etwas gesperrt ist, und was dagegen hilft. */
  message: string | undefined;
  remedy: { label: string; run: () => void; isRunning: boolean } | null;

  /** Zu Beginn jeder Geste und Eingabe: hält fest, welcher Datensatz es ist und wo er gespeichert liegt. */
  hold: (target: SceneTarget) => HeldElement | null;
  /** Jede dieser sieben ändert nur den Entwurf, mehrere Ziele in einem Schritt. Gesperrt tun sie nichts. */
  place: (moves: readonly SceneMove[]) => void;
  /** Die Augen von Alerts und Widgets. */
  switchOn: (targets: readonly SceneTarget[], on: boolean) => void;
  /** Legt einen Alert in die Szene, eingeschaltet an seinem Platz, oder nimmt ihn heraus. */
  putAlert: (alert: EditorAlert, isPlaced: boolean) => void;
  /** Legt ein Widget in die Szene, am Startplatz und eingeblendet, soweit es geht, oder nimmt es heraus. */
  putWidget: (widget: WidgetView, isPlaced: boolean) => void;
  /** Legt eine neue Kopie mit Auto-Auge am Standardplatz ab. */
  putCopiedWidget: (sourceRecordId: string, widget: WidgetView) => boolean;
  /** Ersetzt das Original in dieser Szene durch eine Kopie mit dessen neuestem Platz und Schalter. */
  putWidgetCopy: (sourceRecordId: string, copy: WidgetView) => boolean;
  /** Kennung und Inhaltsstand, zu denen die Eingaben des Originals gehören. */
  copyExpectations: (recordId: string) => { expected_content_print: string; expected_address_revision: number | null } | null;
  /** Der Inhalt eines Widgets, das hier liegt. Hält „Widgets“ dafür Eingaben, geschieht nichts. */
  editContent: (recordId: string, patch: ContentPatch) => void;
  /**
   * Legt ein eben angelegtes Widget in die Szene, wie `putWidget`. `false`, wenn der Editor gerade nichts annimmt. Wird es
   * verworfen, bevor es gespeichert ist, sagt eine Meldung, dass es unter „Widgets“ bleibt.
   */
  putNewWidget: (widget: WidgetView) => boolean;
  /** Legt einen eben erstellten Alert und seine optionale ausstehende Regel in den Entwurf. */
  putNewAlert: (alert: EditorAlert, rule?: SceneRule) => boolean;
  /** Eine Meldung mit dem Weg zu diesem Widget unter „Widgets“. */
  tellInLibrary: (widgetId: number, text: string) => void;
  /** Meldet einen Alert in der Bibliothek mit Weg dorthin. */
  tellAlertInLibrary: (alertId: number, text: string) => void;
  /** Nimmt nur den ausstehenden Auslöser zurück. */
  removePendingAlertRule: (alertRecordId: string) => void;
  /** Topfi zieht beim Speichern hierher. */
  bringTopfi: () => void;
  resize: (size: CanvasSize) => void;
}

/** Was den Stand neu laden ließ: gespeichert, abgelehnt, oder keine Antwort. */
type Outcome = "saved" | "conflict" | "unclear";
type RuleConflict = { name?: string; code: string };
type ReloadPhase = { kind: "loading" | "failed"; after: Outcome; sentRules: readonly SceneRule[]; proofRules: readonly SceneRule[];
  ruleConflict?: RuleConflict };
type Phase = { kind: "open" } | { kind: "saving" } | ReloadPhase;

const OPEN: Phase = { kind: "open" };
/** Danach passt der Entwurf nicht mehr zum gespeicherten Stand. */
const conflictCodes = new Set(["revision_conflict", "record_identity_conflict", "widget_not_placed", "alert_not_placed",
  "alert_not_found", "widget_not_found", "rule_alert_off"]);

const topfiFrameOf = (topfi: TopfiResponse | undefined): TopfiFrame | undefined => {
  const { x, y, sw } = topfi?.scene_place ?? {};
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(sw) ? { x: x!, y: y!, sw: sw! } : undefined;
};

/** Nur was geladen ist, ohne Ersatzwerte: Der Entwurf nähme sie sonst für den gespeicherten Stand. */
function sceneDataOf(alerts: AlertsResponse | undefined, rules: SceneRulesResponse | undefined, widgets: WidgetView[] | undefined,
  scenes: OverlayInfo[] | undefined, config: ConfigResponse | undefined, topfi: TopfiResponse | undefined): SceneData {
  return { alerts: Array.isArray(alerts?.alerts) ? alerts.alerts : undefined,
    rules: Array.isArray(rules?.rules) ? rules.rules : undefined,
    widgets: widgets?.filter(({ kind }) => widgetKindInfo(kind) !== null), scenes,
    mainSize: readSceneSize(config?.config) ?? undefined, topfi: topfiFrameOf(topfi) };
}

export function sceneLiveNote(draft: SceneDraft, saved: SceneData, status: ConnectionStatus | undefined,
  statusUnknown: boolean): string | undefined {
  const notes = [contentElsewhereText(contentElsewhere(draft, saved), saved.scenes),
    ...Object.values(draft.pendingRules).filter(({ isResting }) => !isResting).map(({ alert_name, event_type }) =>
      `Danach spielt „${alert_name}“ bei „${eventLabels[event_type]}“, wenn keine Regel darüber fängt.`)];
  const scene = saved.scenes?.find(({ key }) => key === draft.scene);
  if (scene && connectionOf(scene, status, statusUnknown) === "closed" && activePendingSceneRules(draft).length > 0) {
    notes.push(`${scene.name} ist gerade nicht in OBS geöffnet. Solange das so ist, ist der Alert nicht zu sehen.`);
  }
  const text = notes.filter((note): note is string => Boolean(note)).join(" ");
  return text || undefined;
}

/**
 * Der Szenen-Editor zwischen Abfragen und Server. Jede Geste ändert nur den Entwurf der gezeigten Szene, „Speichern“
 * schickt ihn mit einer Anfrage. Danach wird er nie noch einmal geschickt: Er liegt nur über der Anzeige, bis der neue
 * Stand geladen ist. Die Abfragen gehören dem Aufrufer.
 */
export function useSceneDraft({ channelId, store, shown, active, backgroundPending, alertsQuery, configQuery, topfiQuery, widgetsQuery,
  scenesQuery, onOpenWidget, onOpenAlerts = () => undefined, onOpenRules = () => undefined }: {
  channelId: string;
  /** „Widgets“ mit diesem Widget. */
  onOpenWidget: (id: number) => void;
  /** Ein offener Entwurf eines Alerts zieht die Revision nach. */
  store: EditorStore;
  shown: Pick<ShownScene, "key" | "state">;
  /** Ob der Editor zu sehen ist. */
  active: boolean;
  backgroundPending: boolean;
  alertsQuery: UseQueryResult<AlertsResponse>;
  configQuery: UseQueryResult<ConfigResponse>;
  topfiQuery: UseQueryResult<TopfiResponse>;
  widgetsQuery: UseQueryResult<WidgetView[]>;
  scenesQuery: UseQueryResult<OverlayInfo[]>;
  onOpenAlerts?: (alertId?: number, leaveChecked?: boolean) => void;
  onOpenRules?: () => void;
}): SceneEdits {
  const queryClient = useQueryClient();
  const { key } = shown;
  const rulesQuery = useQuery<SceneRulesResponse>({ queryKey: keys.rules(channelId),
    queryFn: ({ signal }) => request<SceneRulesResponse>(`/api/c/${encodeURIComponent(channelId)}/rules`, { signal }), enabled: active });
  const connectionQuery = useConnectionStatus(channelId, { enabled: active });
  const [kept, setKept] = useState<SceneDraft>(() => emptyDraft(key));
  const [phase, setPhase] = useState<Phase>(OPEN);
  const [copyPending, setCopyPendingState] = useState(false);
  const copyPendingRef = useRef(false);
  const setCopyPending = useCallback((pending: boolean): void => {
    copyPendingRef.current = pending;
    setCopyPendingState(pending);
  }, []);
  const [resized, setResized] = useState<{ key: string; size: CanvasSize } | null>(null);
  const [discards, setDiscards] = useState(0);
  const [notice, setNotice] = useState<{ text: string } | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  /** Schlüssel der Szene, deren gespeicherter Stand gerade gezeigt wird. */
  const [peek, setPeek] = useState<string | null>(null);
  /** Wurde seit dem Speichern verworfen: Scheitert es, bleibt nichts übrig, und das Neuladen meldet nichts dazu. */
  const isAbandoned = useRef(false);
  /** Die Alerts vor dem Speichern, bis der neue Stand geladen ist. */
  const alertsBefore = useRef<readonly EditorAlert[] | undefined>(undefined);
  const autoShown = useRef<AutoShown | null>(null);
  /** `record_id` der Widgets, die aus dieser Szene heraus angelegt und noch nicht gespeichert sind. */
  const created = useRef(new Set<string>());
  /** Alerts, die aus dieser Szene stammen und noch nicht darin gespeichert sind. */
  const createdAlerts = useRef(new Set<string>());
  /** Regelkennungen, die in einem unklaren Auftrag bereits gesendet wurden. */
  const sentRuleRecords = useRef(new Set<string>());
  const [createdAlertsForLeave, setCreatedAlertsForLeave] = useState<{ scene: string; records: ReadonlySet<string> }>(() =>
    ({ scene: key, records: new Set() }));
  const openWidget = useRef(onOpenWidget);
  useLayoutEffect(() => { openWidget.current = onOpenWidget; });
  const openAlerts = useRef(onOpenAlerts);
  useLayoutEffect(() => { openAlerts.current = onOpenAlerts; });
  const openRules = useRef(onOpenRules);
  useLayoutEffect(() => { openRules.current = onOpenRules; });
  const tellInLibrary = useCallback((widgetId: number, text: string): void =>
    tellWithWayToWidgets(text, () => openWidget.current(widgetId)), []);
  const tellAlertInLibrary = useCallback((alertId: number, text: string): void =>
    tellWithWayToAlerts(text, () => openAlerts.current(alertId)), []);

  const { data: alertsData } = alertsQuery;
  const { data: rulesData } = rulesQuery;
  const { data: widgetsData } = widgetsQuery;
  const { data: scenesData } = scenesQuery;
  const { data: configData } = configQuery;
  const { data: topfiData } = topfiQuery;
  const saved = useMemo(() => sceneDataOf(alertsData, rulesData, widgetsData, scenesData, configData, topfiData),
    [alertsData, configData, rulesData, scenesData, topfiData, widgetsData]);

  // Ein Entwurf gehört zu genau einer Szene, auch nach „Zurück“ im Browser. Was nur ruht, endet auch mit dem Wechsel in einen
  // anderen Bereich. Unterwegs oder schon gespeichert, bleibt er, bis sein Ausgang feststeht.
  const isUnderWay = phase.kind === "saving" || phase.kind === "loading" || (phase.kind === "failed" && phase.after === "saved");
  const isShown = shown.state === "ready" && kept.scene === key;
  if (!isUnderWay && !isShown && (kept.scene !== key || !isBlankDraft(kept))) setKept(emptyDraft(key));
  else if (!isUnderWay && !active && isEmptyDraft(kept) && !isBlankDraft(kept)) setKept(emptyDraft(key));
  if (isShown) {
    const pruned = pruneDraft(kept, saved);
    const { draft: left, removed } = phase.kind === "open" ? dropRemoved(pruned, saved) : { draft: pruned, removed: [] };
    if (left !== kept) setKept(left);
    if (removed.length > 0) setNotice({ text: removedText(removed) });
  }
  const [seen, setSeen] = useState(kept);
  const [taken, setTaken] = useState<readonly TakenContent[] | null>(null);
  if (seen !== kept) {
    setSeen(kept);
    const found = takenContent(seen, kept);
    if (found.length > 0) setTaken(found);
  }
  // Auch wer die Szene verlässt, hat den Entwurf verworfen.
  useEffect(() => {
    isAbandoned.current = true;
    created.current.clear();
    createdAlerts.current.clear();
    sentRuleRecords.current.clear();
  }, [key]);
  if (resized && (resized.key !== key || !active)) setResized(null);
  useEffect(() => { if (notice) toast(notice.text, "error"); }, [notice]);

  const draft = useMemo(() => isShown ? kept : emptyDraft(key), [isShown, kept, key]);
  const applied = useMemo(() => applyDraft(draft, saved), [draft, saved]);
  const isSaved = phase.kind !== "open" && phase.kind !== "saving" && phase.after === "saved";
  const isDirty = !isSaved && !isEmptyDraft(draft);
  const isPeeking = peek === key && isDirty;
  // Ohne Entwurf gibt es nichts zu vergleichen; der nächste soll wieder zu sehen sein.
  if (peek !== null && !isPeeking) setPeek(null);
  /** Was Bühne, Liste und Zahlen zeigen. */
  const view = isPeeking ? saved : applied;

  const conflicts = useMemo(() => phase.kind === "open" ? conflictsOf(draft, saved) : [], [draft, phase, saved]);
  const block = useMemo(() => contentBlock(draft, saved), [draft, saved]);
  const unshowable = useMemo(() => showBlock(draft, saved), [draft, saved]);
  const connectionUnknown = isStatusUnknown(connectionQuery);
  const liveNote = useMemo(() => sceneLiveNote(draft, saved, connectionQuery.data, connectionUnknown),
    [connectionQuery.data, connectionUnknown, draft, saved]);
  const leaveNote = useMemo(() => {
    const records = new Set(Object.values(draft.pendingRules).map(({ alert }) => alert.record_id));
    if (createdAlertsForLeave.scene === draft.scene) {
      for (const recordId of createdAlertsForLeave.records) {
        if (draft.alerts[recordId]?.placed === true) records.add(recordId);
      }
    }
    const alerts = [...records].flatMap((recordId) => {
      const alert = draft.alerts[recordId] ?? saved.alerts?.find(({ record_id }) => record_id === recordId);
      const pending = pendingRuleForAlert(draft, recordId);
      const name = alert?.name ?? pending?.alert_name;
      return name ? [{ name, hasRule: pending !== undefined && !pending.isResting }] : [];
    });
    return sceneAlertLeaveText(alerts);
  }, [createdAlertsForLeave, draft, saved.alerts]);

  // Auch was ruht oder gerade gespeichert wird: Bis der Ausgang feststeht, ändert „Widgets“ nichts daran.
  useLayoutEffect(() => {
    const widgets = Object.values(kept.widgets).filter(({ content }) => content).map(({ record_id }) => record_id);
    setWidgetHolds({ scene: widgets.length > 0 ? { key: kept.scene, widgets } : null });
  }, [kept]);
  useLayoutEffect(() => () => setWidgetHolds({ scene: null }), []);
  const { form: heldInWidgets } = useWidgetHolds();

  /** Der neueste Stand für Gesten, die schneller aufeinander folgen als das Zeichnen. */
  const live = useRef({ key, draft: kept, saved, phase, isPeeking });
  useLayoutEffect(() => { live.current = { key, draft: kept, saved, phase, isPeeking }; }, [isPeeking, kept, key, phase, saved]);
  const go = useCallback((next: Phase, nextDraft = live.current.draft): void => {
    live.current = { ...live.current, phase: next, draft: nextDraft };
    setPhase(next);
    setKept(nextDraft);
  }, []);
  const edit = useCallback((change: (current: SceneDraft, stand: SceneData) => SceneDraft): void => {
    const { phase: { kind }, draft: current, saved: stand, isPeeking: isFrozen } = live.current;
    if (kind === "open" && !isFrozen) go(OPEN, change(current, stand));
  }, [go]);

  /**
   * Lädt alles neu und gleicht den Entwurf damit ab. Danach ist der Editor wieder offen, oder „Neu laden“ steht da. Sagt, ob
   * alles gespeichert ist, auch wenn die Antwort darauf verloren ging.
   */
  const reload = useCallback(async (after: Outcome, sentRules: readonly SceneRule[] = [],
    ruleConflict?: RuleConflict, proofRules: readonly SceneRule[] = []): Promise<boolean> => {
    const loading: ReloadPhase = { kind: "loading", after, sentRules, proofRules, ...(ruleConflict ? { ruleConflict } : {}) };
    go(loading);
    const cached = () => queryClient.getQueryData<AlertsResponse>(keys.alerts(channelId))?.alerts;
    const atStart = cached();
    try { await loadSceneContent(queryClient, channelId, live.current.key); }
    catch {
      go({ ...loading, kind: "failed" }, isAbandoned.current && after !== "saved" ? emptyDraft(live.current.key) : undefined);
      return after === "saved";
    }
    // Der Alert-Editor kann inzwischen offen sein: Was dort liegt, soll sich weiter speichern lassen.
    const { alert: opened, dirty } = store.getSnapshot();
    const find = (list: readonly EditorAlert[] | undefined): EditorAlert | undefined =>
      list?.find(({ id, record_id }) => id === opened.id && record_id === opened.recordId);
    // Der Stand, auf dem er beruht; die Alerts können seit dem Speichern schon einmal neu geladen sein.
    const before = [alertsBefore.current, atStart].map(find).find((alert) => alert?.revision === opened.revision);
    const now = find(cached());
    if (now && now.revision !== opened.revision) {
      const identity = { id: now.id, recordId: now.record_id, revision: now.revision };
      // Nur Platz oder Auge haben sich geändert: Er behält auch Auswahl und Rückgängig.
      if (before && editorSnapshotOf(now.doc, now.name) === editorSnapshotOf(before.doc, before.name)) {
        store.actions.adoptRevision(identity, opened.revision);
      } else if (!dirty) store.actions.setDocument(now.doc, now.name, identity, true);
      // Sonst meldet sein Speichern den Konflikt.
    }
    const { draft: current, key: shownKey } = live.current;
    const fresh = sceneDataOf(
      queryClient.getQueryData(keys.alerts(channelId)), queryClient.getQueryData(keys.rules(channelId)),
      queryClient.getQueryData(keys.widgets(channelId)),
      queryClient.getQueryData(keys.overlays(channelId)), queryClient.getQueryData(keys.config(channelId)),
      queryClient.getQueryData(keys.topfi(channelId)));
    const confirmedSentRule = after === "unclear" && proofRules.some(({ record_id }) => hasSavedRuleRecord(fresh, record_id));
    const leaveOnlyUnsentRules = (): SceneDraft => {
      const currentRules = pruneDraft(current, fresh).pendingRules;
      const sent = new Set(sentRules.map(({ record_id }) => record_id));
      const pendingRules = Object.fromEntries(Object.entries(currentRules).filter(([recordId]) => !sent.has(recordId)));
      return { ...emptyDraft(shownKey), pendingRules };
    };
    const hidden = after !== "conflict" && autoShown.current ? notShownOf(autoShown.current, fresh) : [];
    autoShown.current = null;
    const keepCreatedAlertsFor = (draft: SceneDraft): void => {
      const records = new Set(Object.values(draft.pendingRules).map(({ alert }) => alert.record_id));
      createdAlerts.current = new Set([...createdAlerts.current].filter((recordId) => records.has(recordId)));
      setCreatedAlertsForLeave({ scene: shownKey, records });
    };
    const tellSaved = (): void => {
      if (hidden.length > 0) toast(`Szene gespeichert. ${notShownText(hidden)}`, "hint");
      // Nach einer Antwort steht es schon da.
      else if (after !== "saved") toast("Szene gespeichert.");
    };
    if (after === "saved") tellSaved();
    if (after === "saved" || confirmedSentRule || isAbandoned.current || current.scene !== shownKey) {
      const abandoned = isAbandoned.current || current.scene !== shownKey;
      const remaining = abandoned ? emptyDraft(shownKey) : leaveOnlyUnsentRules();
      keepCreatedAlertsFor(remaining);
      if (confirmedSentRule) tellSaved();
      sentRuleRecords.current.clear();
      go(OPEN, remaining);
      return after === "saved" || confirmedSentRule;
    }
    const reconciled = reconcileDraft(current, fresh);
    if (after === "conflict") toast(ruleConflict ? sceneRuleConflictText(ruleConflict.name, ruleConflict.code) : conflictText(reconciled), "error");
    else if (isEmptyDraft(reconciled.draft) && reconciled.removed.length === 0) {
      tellSaved();
      keepCreatedAlertsFor(emptyDraft(shownKey));
      sentRuleRecords.current.clear();
      go(OPEN, emptyDraft(shownKey));
      return true;
    } else toast(unclearText(reconciled.conflicts.length > 0), "error");
    go(OPEN, reconciled.draft);
    return isEmptyDraft(reconciled.draft) && reconciled.removed.length === 0;
  }, [channelId, go, queryClient, store]);

  /** Nach einem Fehler beim Speichern. Sagt wie `reload`, ob trotzdem alles gespeichert ist. */
  const refused = useCallback(async (error: unknown, sent: SceneDraft, sentRules: readonly SceneRule[],
    proofRules: readonly SceneRule[]): Promise<boolean> => {
    if (!(error instanceof ApiError) || (error.status >= 500 && !refusedCodes.has(error.code))) {
      for (const { record_id } of proofRules) sentRuleRecords.current.add(record_id);
      return reload("unclear", sentRules, undefined, proofRules);
    }
    if (conflictCodes.has(error.code)) {
      if (error.data?.kind === "rule" && (error.code === "rule_alert_off" || error.code === "record_identity_conflict")) {
        const recordId = typeof error.data.record_id === "string" ? error.data.record_id : undefined;
        const name = recordId ? sent.pendingRules[recordId]?.alert_name : undefined;
        return reload("conflict", [], { name, code: error.code });
      }
      return reload("conflict");
    }
    if (error.code === "overlay_not_found") {
      // Mit der neuen Liste sagt „Szenen“ selbst, dass es sie nicht mehr gibt.
      try { await queryClient.fetchQuery({ ...scenesQueryOptions(channelId), staleTime: 0 }); }
      catch { toast(sceneErrorText(error), "error"); }
      go(OPEN, emptyDraft(live.current.key));
      return false;
    }
    const { kind, id } = error.data ?? {};
    const entries = kind === "alert" ? sent.alerts : kind === "widget" ? sent.widgets : {};
    const ruleFieldError = error.code === "validation_failed" && error.data?.fields?.some(({ field = "" }) => /^rules(?:\[|$)/u.test(field));
    const isRuleError = kind === "rule" || ruleFieldError;
    const ruleRecordId = isRuleError
      ? typeof error.data?.record_id === "string" ? error.data.record_id : sentRules[0]?.record_id
      : undefined;
    const name = kind === "topfi" ? "Topfi" : ruleRecordId ? sent.pendingRules[ruleRecordId]?.name
      : Object.values(entries).find((entry) => entry.id === id)?.name;
    const widgetKind = kind === "widget" ? live.current.saved.widgets?.find((widget) => widget.id === id)?.kind : undefined;
    // Am Auge soll stehen, warum es nicht geht.
    if (kind === "widget") void queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) });
    if (isRuleError) tellWithWaysToLibraries(saveRefusedText(error, name, widgetKind),
      [{ label: GO_TO_RULES_LABEL, open: () => openRules.current() }]);
    else toast(saveRefusedText(error, name, widgetKind), "error");
    go(OPEN, isAbandoned.current ? emptyDraft(live.current.key)
      : kind === "widget" && typeof id === "number" && error.code === "validation_failed"
        ? refuseContent(live.current.draft, id, error.data?.fields ?? []) : undefined);
    return false;
  }, [channelId, go, queryClient, reload]);

  const save = useCallback(async (): Promise<void> => {
    commitFocusedField();
    const { phase: { kind }, draft: sent, saved: stand } = live.current;
    // Ohne Entscheidung überschriebe jedes weitere Speichern still, was jemand anderes geändert hat.
    // Wer danach wechseln will, muss wissen, dass nichts gespeichert ist.
    if (copyPendingRef.current || kind !== "open" || conflictsOf(sent, stand).length > 0 || contentBlock(sent, stand) || showBlock(sent, stand)) {
      throw new Error("Die Szene lässt sich gerade nicht speichern.");
    }
    const body = requestBody(sent, stand);
    if (!body) return;
    const sentRules = body.rules ?? [];
    const proofRules = sentRules.filter(({ record_id }) => !sentRuleRecords.current.has(record_id));
    isAbandoned.current = false;
    alertsBefore.current = stand.alerts;
    const auto = autoShownOf(sent, body);
    autoShown.current = auto;
    setPeek(null);
    go({ kind: "saving" });
    try { auto.result = await saveSceneContent(channelId, sent.scene, body); }
    catch (error) {
      if (await refused(error, sent, sentRules, proofRules)) return;
      throw error;
    }
    toast("Szene gespeichert.");
    sentRuleRecords.current.clear();
    created.current.clear();
    if (body.size) setResized({ key: sent.scene, size: body.size.to });
    await reload("saved", body.rules ?? []);
  }, [channelId, go, refused, reload]);

  const discard = useCallback((): void => {
    const { phase: { kind }, key: shownKey, saved: stand, draft: current } = live.current;
    isAbandoned.current = kind !== "open";
    sentRuleRecords.current.clear();
    if (kind === "saving" || kind === "loading") return;
    const left = (stand.widgets ?? []).filter((widget) => created.current.has(widget.record_id)
      && widgetInScene(widget, shownKey).place === null);
    const alertIdsToReport = new Set([...createdAlerts.current,
      ...Object.values(current.pendingRules).map(({ alert }) => alert.record_id)]);
    const createdAlertsToReport = (stand.alerts ?? []).filter((alert) => alertIdsToReport.has(alert.record_id));
    const leftAlerts = createdAlertsToReport.filter((alert) => !alertInScene(alert, shownKey).isPlaced);
    const untriggeredHere = createdAlertsToReport.filter((alert) => alertInScene(alert, shownKey).isPlaced &&
      pendingRuleForAlert(current, alert.record_id) !== undefined);
    const leftAlertNames = [...new Set(leftAlerts.map(({ name }) => name))];
    const untriggeredHereNames = [...new Set(untriggeredHere.map(({ name }) => name))].filter((name) => !leftAlertNames.includes(name));
    created.current.clear();
    createdAlerts.current.clear();
    setCreatedAlertsForLeave({ scene: shownKey, records: new Set() });
    const ways = [
      ...(left.length > 0 ? [{ label: GO_TO_WIDGETS_LABEL, open: () => openWidget.current(left[0]!.id) }] : []),
      ...(leftAlertNames.length > 0 || untriggeredHereNames.length > 0 ? [{ label: GO_TO_ALERTS_LABEL, open: () => openAlerts.current() }] : [])
    ];
    const message = [left.length > 0 ? staysInLibraryText(left.map(({ name }) => name)) : null,
      leftAlertNames.length > 0 ? staysInAlertsText(leftAlertNames) : null,
      untriggeredHereNames.length > 0 ? staysInSceneWithoutTriggerText(untriggeredHereNames) : null]
      .filter(Boolean).join(" ");
    if (message) tellWithWaysToLibraries(message, ways);
    go(live.current.phase, emptyDraft(shownKey));
    setPeek(null);
    setResized(null);
    setDiscards((count) => count + 1);
  }, [go]);

  const decide = (how: typeof keepMine, contentOf?: string): void => {
    commitFocusedField();
    setPeek(null);
    const { phase: { kind }, draft: current, saved: stand } = live.current;
    const asked = contentOf === undefined ? conflicts
      : conflicts.filter((conflict) => conflict.kind === "content" && conflict.record_id === contentOf);
    if (kind === "open") go(OPEN, how(current, stand, asked));
  };

  const isPending = backgroundPending || copyPending || phase.kind === "saving" || (phase.kind === "loading" && !isSaved);
  const isBusy = phase.kind !== "open";
  const isLocked = isBusy || isPeeking;
  const isUndecided = conflicts.length > 0;
  const subject = scenesData?.find((scene) => scene.key === key)?.name;
  // Hintergrund und Größe der ersten Szene teilen sich eine Revision: Zugleich geschrieben, ginge der Hintergrund verloren.
  const invalidReason = saveBlockedText({ isBusy: isBusy || copyPending, isBackgroundPending: backgroundPending, isUndecided, block, unshowable });
  useEffect(() => registerDraft("scene", { dirty: isDirty, pending: isPending, valid: invalidReason === undefined, invalidReason,
    subject, liveNote, leaveNote, save, discard }), [discard, invalidReason, isDirty, isPending, leaveNote, liveNote, save, subject]);

  const hasMainSize = saved.mainSize !== undefined;
  const sizeOf = (stand: SceneData): CanvasSize | undefined =>
    key === MAIN_SCENE ? stand.mainSize : stand.scenes?.find((scene) => scene.key === key);
  const hasSize = sizeOf(saved) !== undefined;
  const mainW = view.mainSize?.w ?? 1920;
  const mainH = view.mainSize?.h ?? 1080;
  const { w = mainW, h = mainH } = sizeOf(view) ?? {};
  const mainSize = useMemo(() => ({ w: mainW, h: mainH }), [mainH, mainW]);
  const sceneSize = useMemo(() => ({ w, h }), [h, w]);

  const hasFrames = saved.alerts?.every(({ doc: { frame } }) =>
    frame && Number.isSafeInteger(frame.w) && Number.isSafeInteger(frame.h)) ?? false;
  const hasConfig = Boolean(configData && (hasMainSize || hasFrames));
  const hasTopfi = saved.topfi !== undefined;
  const hasFailed = Boolean(alertsQuery.error || configQuery.error || topfiQuery.error ||
    (alertsData && !saved.alerts) || (configData && !hasConfig) || (topfiData && !hasTopfi));
  const ready = saved.alerts !== undefined && hasConfig && hasTopfi && !hasFailed;
  // Topfi braucht nur die eigene Platzierung und die Größe dieser Szene. Alert-Rahmen ersetzen die Größe hier nicht.
  const topfiReady = hasTopfi && hasSize && !configQuery.error && !topfiQuery.error;
  // Widgets sperren nichts anderes: Ohne sie bleiben Alerts und Topfi platzierbar. Scheitert nur ein Abruf von vielen,
  // bleiben auch sie es: Eine Geste oder eine getippte Zahl ginge sonst verloren.
  const widgetsReady = saved.widgets !== undefined && hasSize && !configQuery.error;
  const isReady = useCallback((target: SceneTarget): boolean => !isLocked && (target === "topfi" ? topfiReady
    : typeof target === "number" ? ready : widgetsReady), [isLocked, ready, topfiReady, widgetsReady]);

  const readyRef = useRef(isReady);
  useLayoutEffect(() => { readyRef.current = isReady; });
  const putNewWidget = useCallback((widget: WidgetView): boolean => {
    if (!readyRef.current(widgetTarget(widget))) return false;
    // Die Liste kann ihn noch nicht nennen, wenn das Nachladen dauert.
    edit((current, stand) => setWidgetPlaced(current, stand.widgets!.some(({ record_id }) => record_id === widget.record_id)
      ? stand : { ...stand, widgets: [...stand.widgets!, widget] }, widget.record_id, true));
    created.current.add(widget.record_id);
    return true;
  }, [edit]);
  const putCopiedWidget = useCallback((sourceRecordId: string, widget: WidgetView): boolean => {
    if (!readyRef.current(widgetTarget(widget))) return false;
    edit((current, stand) => addWidgetCopy(current, stand, sourceRecordId, widget));
    created.current.add(widget.record_id);
    return true;
  }, [edit]);
  const putWidgetCopy = useCallback((sourceRecordId: string, copy: WidgetView): boolean => {
    if (!readyRef.current(widgetTarget(copy))) return false;
    const refreshedWidgets = queryClient.getQueryData<WidgetView[]>(keys.widgets(channelId));
    let replaced = false;
    edit((current, stand) => {
      const fresh = refreshedWidgets ? { ...stand, widgets: refreshedWidgets } : stand;
      if (conflictsOf(current, fresh).some((conflict) => conflict.kind === "content" && conflict.record_id === sourceRecordId)) return current;
      const next = replaceWidgetWithCopy(current, fresh, sourceRecordId, copy);
      replaced = next !== current;
      return next;
    });
    if (replaced) created.current.add(copy.record_id);
    return replaced;
  }, [channelId, edit, queryClient]);
  const putNewAlert = useCallback((alert: EditorAlert, rule?: SceneRule): boolean => {
    if (!readyRef.current(alert.id) || rule && (rule.alert.id !== alert.id || rule.alert.record_id !== alert.record_id)) return false;
    const stored = live.current.saved.alerts?.find(({ id }) => id === alert.id);
    if (stored && stored.record_id !== alert.record_id) return false;
    edit((current, stand) => {
      const alerts = stand.alerts?.some(({ record_id }) => record_id === alert.record_id)
        ? stand.alerts : [...(stand.alerts ?? []), alert];
      const withAlert = { ...stand, alerts };
      const placed = setAlertPlaced(current, withAlert, alert.record_id, true);
      return rule ? addPendingSceneRule(placed, rule, alert.name) : placed;
    });
    createdAlerts.current.add(alert.record_id);
    const scene = live.current.draft.scene;
    setCreatedAlertsForLeave((current) => {
      const records = current.scene === scene ? new Set(current.records) : new Set<string>();
      records.add(alert.record_id);
      return { scene, records };
    });
    return true;
  }, [edit]);
  const removePendingAlertRule = useCallback((alertRecordId: string): void =>
    edit((current) => removePendingSceneRule(current, alertRecordId)), [edit]);

  async function retry(): Promise<void> {
    setIsRetrying(true);
    await Promise.all([
      alertsQuery.error || !saved.alerts ? alertsQuery.refetch() : null,
      configQuery.error || !hasConfig ? configQuery.refetch() : null,
      topfiQuery.error || !hasTopfi ? topfiQuery.refetch() : null,
      widgetsQuery.error ? widgetsQuery.refetch() : null
    ]);
    setIsRetrying(false);
  }

  const loadMessage = ready ? widgetsQuery.error ? "Widgets konnten nicht geladen werden." : undefined
    : !hasFailed ? "Lädt …" : alertsQuery.error && topfiReady
      ? "Alerts konnten nicht geladen werden. Topfi lässt sich trotzdem platzieren." : "Szenenplatzierungen konnten nicht geladen werden.";
  /** Bleibt bei „Neu laden“ stehen, bis es geklappt hat. */
  const [stuck, setStuck] = useState<Outcome | null>(null);
  if (phase.kind === "failed" && stuck !== phase.after) setStuck(phase.after);
  if (phase.kind === "open" && stuck !== null) setStuck(null);
  const message = stuck === null ? loadMessage : stuck === "saved" ? "Gespeichert. Der neue Stand ließ sich nicht laden."
    : isEmptyDraft(draft) ? "Keine Verbindung." : "Keine Verbindung. Dein Entwurf bleibt hier.";
  const remedy = stuck !== null ? { label: "Neu laden", run: () => {
    if (phase.kind === "failed") void reload(phase.after, phase.sentRules, phase.ruleConflict, phase.proofRules);
    else void reload(stuck);
  }, isRunning: phase.kind !== "failed" }
    : hasFailed || widgetsQuery.isError ? { label: "Erneut laden", run: () => { void retry(); }, isRunning: isRetrying } : null;

  const hold = useCallback((target: SceneTarget): HeldElement | null => {
    const { key: scene, saved: stand } = live.current;
    if (target === "topfi") return holdElement(scene, stand, { kind: "topfi" });
    const alert = stand.alerts?.find(({ id }) => id === target);
    if (alert) return holdElement(scene, stand, { kind: "alert", record_id: alert.record_id });
    const widget = stand.widgets?.find((item) => widgetTarget(item) === target);
    return widget ? holdElement(scene, stand, { kind: "widget", record_id: widget.record_id }) : null;
  }, []);
  const place = useCallback((moves: readonly SceneMove[]): void => edit((current, stand) =>
    moves.reduce((next, { held, patch }) => placeElement(next, stand, held, patch), current)), [edit]);
  const switchOn = useCallback((targets: readonly SceneTarget[], on: boolean): void => edit((current, stand) => targets.reduce((next, target) => {
    const alert = stand.alerts?.find(({ id }) => id === target);
    if (alert) return setAlertOn(next, stand, alert.record_id, on);
    const widget = stand.widgets?.find((item) => widgetTarget(item) === target);
    return widget ? setWidgetShown(next, stand, widget.record_id, on) : next;
  }, current)), [edit]);
  const putAlert = useCallback((alert: EditorAlert, isPlaced: boolean): void =>
    edit((current, stand) => setAlertPlaced(current, stand, alert.record_id, isPlaced)), [edit]);
  const putWidget = useCallback((widget: WidgetView, isPlaced: boolean): void =>
    edit((current, stand) => setWidgetPlaced(current, stand, widget.record_id, isPlaced)), [edit]);
  const editContent = useCallback((recordId: string, patch: ContentPatch): void => {
    if (getWidgetHolds().form !== recordId) edit((current, stand) => setWidgetContent(current, stand, recordId, patch));
  }, [edit]);
  const contentOf = useCallback((recordId: string): ContentView & { held: string | undefined } | null => {
    const shownContent = contentView(isPeeking ? emptyDraft(key) : draft, saved, recordId);
    if (!shownContent) return null;
    const { inputs } = shownContent;
    return { ...shownContent, held: heldInWidgets === recordId ? HELD_IN_WIDGETS_TEXT : undefined,
      // Gespeichert ist das Feld leer, auch solange der neue Stand noch lädt.
      inputs: isSaved && "address" in inputs ? { ...inputs, address: "" } : inputs };
  }, [draft, heldInWidgets, isPeeking, isSaved, key, saved]);
  const expectedCopyOf = useCallback((recordId: string) => {
    const widget = saved.widgets?.find(({ record_id }) => record_id === recordId);
    return widget ? copyExpectations(widget, draft.widgets[recordId]?.content ?? null) : null;
  }, [draft.widgets, saved.widgets]);
  const showSaved = useCallback((isShown: boolean): void => {
    // Getipptes kommt vorher in den Entwurf; gesperrte Felder nähmen es nicht mehr an.
    commitFocusedField();
    setPeek(isShown ? live.current.key : null);
  }, []);
  const resize = useCallback((size: CanvasSize): void => {
    setResized(null);
    edit((current, stand) => resizeScene(current, stand, size));
  }, [edit]);

  return {
    isDirty, isPeeking, showSaved, draft, saved,
    alerts: view.alerts ?? [], widgets: view.widgets ?? [], scenes: view.scenes, mainSize, sceneSize, hasSize,
    topfiFrame: view.topfi ?? { x: 64.84, y: 28.52, sw: 26.56 }, topfiScene: sceneOfTopfi(view.scenes),
    obsSize: isPeeking ? null : draft.size?.to ?? resized?.size ?? null, discards, conflicts,
    keepMine: (recordId) => decide(keepMine, recordId),
    // Auch das Größenfeld zeigt danach den fremden Wert.
    takeTheirs: (recordId) => { decide(takeTheirs, recordId); setDiscards((count) => count + 1); },
    contentOf, editContent, copyExpectations: expectedCopyOf, taken,
    settled: !alertsQuery.isPending && !topfiQuery.isPending && !widgetsQuery.isPending,
    ready, isReady, isBusy, isLocked, setCopyPending, message, remedy, hold, place, switchOn, putAlert, putWidget, putNewWidget, putCopiedWidget, putWidgetCopy, putNewAlert,
    tellInLibrary, tellAlertInLibrary, removePendingAlertRule, resize,
    bringTopfi: () => edit(bringTopfi)
  };
}
