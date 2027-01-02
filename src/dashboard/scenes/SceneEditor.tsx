import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetKind, WidgetView } from "../../shared/widgets";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import { useEditor } from "../editor/hooks";
import { useConnectionStatus } from "../sections/connection-data";
import { toast } from "../shell/toast";
import { widgetGoneText } from "../widgets/widget-texts";
import "../styles/scene.css";
import { addBlockedReason, addStock, widgetCopyBlockedReason, type AddEntry } from "./scene-add";
import { autoChangeText, autoStates } from "./scene-auto-shown";
import { connectionOf, isStatusUnknown } from "./scene-connection";
import { focusContent, focusRow, focusRowAction, focusSelection, focusSettings, focusSettingsAction, goToSettings, scrollToStage } from "./scene-focus";
import { widgetTarget, type SceneRequest, type SceneTarget } from "./scene-geometry";
import { alertInScene, MAIN_SCENE, neighbourOf, widgetInScene } from "./scene-places";
import { newlyNowhere, sceneRows } from "./scene-rows";
import { extendSelection, selectionText, toggleAlert, type SceneSelection } from "./scene-selection";
import { addedText, CREATE_ALERT_UNCLEAR_AWAY_TEXT, CREATE_UNCLEAR_AWAY_TEXT, createdAlertElsewhereText, createdAlertLockedText,
  createdAlertText, createdElsewhereText, createdLockedText, createdText, COPY_CONFLICT_BLOCKED_TEXT, COPY_CREATED_ELSEWHERE_TEXT,
  COPY_CREATED_TEXT, COPY_INPUT_BLOCKED_TEXT, COPY_GONE_TEXT, doneText, inSceneText, playingText, playLoadingText, sceneContentText,
  COPY_REMOVED_BLOCKED_TEXT, takenContentText } from "./scene-texts";
import { SceneAddButton } from "./SceneAddButton";
import { SceneAddDialog, type AddStart } from "./SceneAddDialog";
import { SceneStatus, SceneTools } from "./SceneBars";
import { SceneConflicts } from "./SceneConflicts";
import { SceneContent, type ContentConflict } from "./SceneContent";
import { SceneHead } from "./SceneHead";
import { SceneList } from "./SceneList";
import { SceneSettings } from "./SceneSettings";
import { SceneWorkspace } from "./SceneWorkspace";
import { ScenePlayer } from "./ScenePlayer";
import { SceneTestButton, SceneTestWindow } from "./SceneTestWindow";
import { useContentPanel, useDrawnWidgets } from "./use-content-panel";
import { useCreateWidget } from "./use-create-widget";
import { useCreateAlert } from "./use-create-alert";
import type { NewAlertSubmit } from "./SceneNewAlertForm";
import { useSceneColumns } from "./use-scene-columns";
import type { SceneConfig } from "./use-scene-config";
import type { SceneEdits } from "./use-scene-draft";
import { useSceneTest, type SceneTestSource } from "./use-scene-test";

export interface SceneEditorProps {
  channelId: string;
  /** Rolle im Kanal: Eine neue Adresse geben nur Owner und Admin. */
  role: string;
  /** Die gezeigte Szene aus der Liste; fehlt nur bei der ersten, solange die Liste nicht geladen ist. */
  info?: OverlayInfo;
  active: boolean;
  request?: SceneRequest;
  /** Ob noch offen ist, wann und ob das verlangte Ziel bereit wird. */
  requestLoading: boolean;
  /** Schlüssel der gezeigten Szene. */
  sceneKey: string;
  /** Alle Alerts mit dem Entwurf darüber, dazu die Regeln, die sie benutzen. */
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  config: SceneConfig;
  edits: SceneEdits;
  /** Was „Testen“ sonst noch braucht. */
  testSource: SceneTestSource;
  onOpenList: () => void;
  onOpenAlert: (alert: EditorAlert) => void;
  /** „Widgets“ mit diesem Widget. */
  onOpenWidget: (id: number) => void;
  /** Kanal › Topfi, wo er sich abschalten lässt. */
  onOpenTopfiSettings: () => void;
}

/**
 * Der Editor einer Szene. Jede hat ihre eigene Instanz: Gesten, getippte Zahlen, Auswahl und „Nur Gewähltes“ enden
 * mit ihr.
 */
export function SceneEditor(props: SceneEditorProps) {
  return <OpenScene key={props.sceneKey} {...props} />;
}

/** `row`: auf die Zeile oder ihr „Zurückholen“. `settings`: auf denselben Weg rechts. `selection`: auf die gewählte Zeile. `content`:
 * in den Inhalt des gewählten Widgets. */
type Landing = { at: "row"; target: SceneTarget } | { at: "settings"; button: "restore" | "remove" } | { at: "selection" } | { at: "content" };

/** Schon ausgeführte „Hinzufügen zu“. Außerhalb der Komponente: Ein neu aufgebauter Editor wiederholt keines. */
const addedRequests = new WeakSet<SceneRequest>();

/** Kopf und die drei Spalten; hält die Auswahl und was die Bühne zeigt. */
function OpenScene({ channelId, role, info, active, request, requestLoading, sceneKey, alerts: allAlerts, media, topfiSubtitles,
  topfiPreviewUrl, config, edits, testSource, onOpenList, onOpenAlert, onOpenWidget,
  onOpenTopfiSettings }: SceneEditorProps) {
  const { widgets: allWidgets, topfiScene, scenes, settled } = edits;
  const widgets = useMemo(() => allWidgets.filter((widget) => widgetInScene(widget, sceneKey).place !== null), [allWidgets, sceneKey]);
  const alerts = useMemo(() => allAlerts.filter((alert) => alertInScene(alert, sceneKey).isPlaced), [allAlerts, sceneKey]);
  const hasTopfi = topfiScene === sceneKey;
  const name = info?.name ?? "Erste Szene";
  const columns = useSceneColumns();
  const { reveal } = columns;
  const status = useConnectionStatus(channelId, { enabled: active });
  const connection = info && connectionOf(info, status.data, isStatusUnknown(status));
  const { draft, saved, conflicts, isPeeking } = edits;
  const rows = useMemo(() => sceneRows({ sceneKey, alerts: allAlerts, widgets: allWidgets, topfiScene, draft, saved, conflicts, isPeeking }),
    [allAlerts, allWidgets, conflicts, draft, isPeeking, saved, sceneKey, topfiScene]);
  /** Jede Zeile der Liste, auch die von Entferntem. */
  const targets = useMemo<readonly SceneTarget[]>(() => rows.map(({ target }) => target), [rows]);
  const isPlaced = useCallback((target: SceneTarget) => rows.some((row) => row.target === target && row.status === "here"), [rows]);
  const nowhere = useMemo(() => newlyNowhere(allAlerts, saved.alerts), [allAlerts, saved.alerts]);
  /** Was in dieser Szene an ist. Topfi hat keinen Schalter. */
  const onTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set<SceneTarget>([
    ...alerts.filter((alert) => alertInScene(alert, sceneKey).on).map(({ id }) => id),
    ...(hasTopfi ? ["topfi" as const] : []),
    ...widgets.filter((widget) => widgetInScene(widget, sceneKey).shown).map(widgetTarget)
  ]), [alerts, hasTopfi, sceneKey, widgets]);

  const [selected, setSelected] = useState<SceneSelection>([]);
  const [picksSeveral, setPicksSeveral] = useState(false);
  /** Wird gewählt, sobald es in der Szene liegt; mit `add` nur, wenn die Nummer noch dieses Widget meint. `isNew`: eben angelegt. */
  const [coming, setComing] = useState<{ target: SceneTarget; add?: string; isNew?: boolean } | null>(null);
  /** Wohin der Fokus nach dem nächsten Zeichnen soll; jedes Mal ein neues Objekt. */
  const [landing, setLanding] = useState<Landing | null>(null);
  const [isSolo, setIsSolo] = useState(false);
  /** Das Fenster „Hinzufügen“ ist offen; nach einem Sprung mit dem, was er gesucht hat. */
  const [adding, setAdding] = useState<{ start?: AddStart } | null>(null);
  const isAdding = adding !== null;
  const creator = useCreateWidget(channelId, active);
  const alertCreator = useCreateAlert(channelId, active, sceneKey);
  /** Der letzte Handgriff in Worten, für die Statuszeile. */
  const [told, setTold] = useState("");
  /** Was von selbst an oder aus ist; im gespeicherten Stand fehlt es nur vorübergehend. */
  const autos = useMemo(() => isPeeking ? null : autoStates(draft, allWidgets), [allWidgets, draft, isPeeking]);
  const [seenAutos, setSeenAutos] = useState(autos);
  if (autos !== null && autos !== seenAutos) {
    setSeenAutos(autos);
    const change = autoChangeText(seenAutos ?? {}, autos);
    if (change !== null) setTold(change);
  }
  const { taken } = edits;
  const [seenTaken, setSeenTaken] = useState(taken);
  if (taken !== seenTaken) {
    setSeenTaken(taken);
    if (taken) setTold(takenContentText(taken));
  }
  const [listQuery, setListQuery] = useState("");
  if (isAdding && !active) setAdding(null);
  const [shownRequestId, setShownRequestId] = useState<number | undefined>();
  const [revealedRequestId, setRevealedRequestId] = useState<number | undefined>();
  const [seenTargets, setSeenTargets] = useState(targets);
  const here = useMemo(() => {
    const found = selected.filter((target) => targets.includes(target));
    // Mehrere sind immer Alerts, die hier liegen; ist alles Gewählte entfernt, bleibt das zuletzt Gewählte.
    const placed = found.length > 1 ? found.filter(isPlaced) : found;
    return placed.length > 0 ? placed : found.slice(-1);
  }, [isPlaced, selected, targets]);
  const selectedId = here.at(-1) ?? null;
  if (seenTargets !== targets) setSeenTargets(targets);
  const recordOf = (target: SceneTarget): string | undefined =>
    allWidgets.find((widget) => widgetTarget(widget) === target)?.record_id;
  /** „Hinzufügen zu“, aber die Nummer meint nicht mehr das Widget, das beim Klick zu sehen war. */
  const isRefused = request?.add !== undefined && !requestLoading && recordOf(request.target) !== request.add;
  if (request && request.id !== shownRequestId) {
    setShownRequestId(request.id);
    setListQuery("");
    setAdding(null);
    creator.clearProblem();
    setComing(request.add === undefined ? null : { target: request.target, add: request.add });
    setPicksSeveral(false);
    // Ein hinzuzufügendes Widget wird erst gewählt, wenn es in der Szene liegt und noch dasselbe ist.
    setSelected(request.add === undefined ? [request.target] : []);
  } else if (coming !== null && targets.includes(coming.target)) {
    setComing(null);
    if (coming.add === undefined || recordOf(coming.target) === coming.add) {
      setSelected([coming.target]);
      setLanding({ at: coming.isNew ? "content" : "selection" });
    }
  } else if (!edits.isPeeking && settled && here.length > 0 && here.length < selected.length) {
    setSelected(here);
    // Der gespeicherte Stand ist nur ein Blick: Die Auswahl des Entwurfs bleibt dabei stehen.
  } else if (!edits.isPeeking && settled && selected.length > 0 && here.length === 0) {
    // Das Gewählte ist weg: Weiter geht es beim Nachbarn.
    const next = neighbourOf(seenTargets, selected.at(-1)!, targets);
    setSelected(next === null ? [] : [next]);
  }
  // „Nur Gewähltes“ endet mit der Auswahl, sonst bliebe die Bühne leer.
  if (isSolo && selected.length === 0) setIsSolo(false);
  /** Wie das verlangte Ziel heißt, wenn es das gibt, es aber nicht in dieser Szene liegt. */
  const missingName = !request || requestLoading || request.add !== undefined || targets.includes(request.target) ? undefined
    : request.target === "topfi" ? "Topfi" : (allAlerts.find(({ id }) => id === request.target) ??
      allWidgets.find((widget) => widgetTarget(widget) === request.target))?.name;
  // Der Sprung endet auf einer Zeile oder im Fenster „Hinzufügen“: Dafür muss die Liste offen sein.
  if (active && request && !requestLoading && request.id !== revealedRequestId) {
    setRevealedRequestId(request.id);
    if (missingName !== undefined) setAdding({ start: { query: missingName, target: request.target } });
    if (typeof request.target === "number" || missingName !== undefined) reveal("list");
  }
  /** Was an ist; mit „Nur Gewähltes“ davon nur das. Das ändert nichts am Stream. */
  const stageTargets = useMemo<ReadonlySet<SceneTarget>>(() => isSolo && here.length > 0
    ? new Set(here.filter((target) => onTargets.has(target))) : onTargets, [here, isSolo, onTargets]);

  /** Das verlangte Widget liegt noch nicht in der Szene, kommt aber dazu. */
  const isAwaitingAdd = request?.add !== undefined && !isRefused && !targets.includes(request.target);
  const { isReady, putWidget } = edits;
  useEffect(() => {
    if (!active || request?.add === undefined || request.scene !== sceneKey || addedRequests.has(request)) return;
    if (isRefused) {
      addedRequests.add(request);
      toast(widgetGoneText, "hint");
      return;
    }
    const widget = allWidgets.find((item) => widgetTarget(item) === request.target);
    if (!widget || !isReady(request.target)) return;
    addedRequests.add(request);
    // Liegt es inzwischen doch hier, ändert das nichts.
    putWidget(widget, true);
  }, [active, allWidgets, isReady, isRefused, putWidget, request, sceneKey]);

  const focusedRequestId = useRef<number | undefined>(undefined);
  const waitingRequestId = useRef<number | undefined>(undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!active || !request || focusedRequestId.current === request.id) return;
    if (typeof request.target === "number") {
      // Ein Alert ist in der Liste gewählt. Liegt er nicht hier, hat das Fenster den Fokus.
      if (requestLoading) return;
      focusedRequestId.current = request.id;
      focusRow(request.target);
      return;
    }
    if (missingName !== undefined) { focusedRequestId.current = request.id; return; }
    // Abgelehnt: Der Fokus bleibt, wo er ist.
    if (isRefused) { focusedRequestId.current = request.id; return; }
    // Solange das Ziel lädt, hält die Überschrift den Fokus. Steht er danach woanders, bleibt er dort.
    const isTaken = waitingRequestId.current === request.id && document.activeElement !== headingRef.current;
    const isWaiting = requestLoading || isAwaitingAdd;
    if (isWaiting) waitingRequestId.current = request.id;
    if (!isWaiting || isTaken) focusedRequestId.current = request.id;
    if (isTaken) return;
    if (isAwaitingAdd) { headingRef.current?.focus({ preventScroll: true }); return; }
    const frame = document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${request.target}"]:not(.is-ghost)`);
    // Aus oder entfernt steht es nicht im Bild, aber in der Liste.
    if (!frame && !isWaiting && focusRow(request.target)) return;
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    if (stage) scrollToStage(stage);
    const locked = !frame || frame.getAttribute("aria-disabled") === "true";
    (locked ? headingRef.current : frame)?.focus({ preventScroll: true });
  }, [active, isAwaitingAdd, isRefused, missingName, request, requestLoading]);

  useEffect(() => {
    if (!landing) return;
    if (landing.at === "content") { focusContent(); return; }
    if (landing.at === "row" && focusRowAction(landing.target)) return;
    if (landing.at === "settings" && focusSettingsAction(landing.button)) return;
    // Nur, wenn der gedrückte Knopf weg ist; sonst ist der Fokus schon weiter.
    const at = document.activeElement;
    if (at === null || at === document.body) focusSelection();
  }, [landing]);

  // Mit der Auswahl verschwinden ihre Felder und Knöpfe, auch der, der den Fokus hatte.
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (selectedId === null && hadFocus.current) focusSettings();
    hadFocus.current = false;
  }, [selectedId]);

  function select(target: SceneTarget): void {
    setComing(null);
    setSelected([target]);
  }

  function clear(): void {
    hadFocus.current = document.querySelector("[data-scene-values]")?.contains(document.activeElement) ?? false;
    setComing(null);
    setSelected([]);
  }

  function toggle(alertId: number): void {
    setComing(null);
    setSelected(isPlaced(alertId) ? toggleAlert(here.filter(isPlaced), alertId) : [alertId]);
  }

  function extend(from: number, to: number): void {
    setComing(null);
    setSelected(extendSelection(here.filter(isPlaced), from, to));
  }

  const nameOf = (target: SceneTarget): string => rows.find((row) => row.target === target)?.name ?? "";

  function switchOn(switched: readonly SceneTarget[], on: boolean): void {
    edits.switchOn(switched, on);
    setTold(doneText(switched.map(nameOf), on ? "eingeschaltet" : "ausgeschaltet"));
  }

  function addWidget(widget: WidgetView): void {
    edits.putWidget(widget, true);
    setComing({ target: widgetTarget(widget) });
  }

  function addAlert(alert: EditorAlert): void {
    edits.putAlert(alert, true);
    setComing({ target: alert.id });
  }

  /** Legt alles Genannte in den Entwurf oder nimmt es heraus. */
  function put(changed: readonly SceneTarget[], isIn: boolean): void {
    for (const target of changed) {
      const alert = allAlerts.find(({ id }) => id === target);
      const widget = allWidgets.find((item) => widgetTarget(item) === target);
      if (alert) edits.putAlert(alert, isIn);
      else if (widget) edits.putWidget(widget, isIn);
    }
  }

  /** `at`: die Zeile, von der es ausging; ohne sie kam es von rechts. Dort bleibt dann auch der Fokus. */
  function takeOut(gone: readonly SceneTarget[], at?: SceneTarget): void {
    put(gone, false);
    if (gone.length > 1) {
      setPicksSeveral(false);
      setSelected([at ?? gone.at(-1)!]);
    }
    setTold(doneText(gone.map(nameOf), "entfernt"));
    setLanding(at === undefined ? { at: "settings", button: "restore" } : { at: "row", target: at });
  }

  function putBack(target: SceneTarget, isFromRow: boolean): void {
    put([target], true);
    setTold(doneText([nameOf(target)], "zurückgeholt"));
    setLanding(isFromRow ? { at: "row", target } : { at: "settings", button: "remove" });
  }

  /** Was nebenan entfernt ist, verliert hier seine Änderung, und seine Zeile verschwindet. */
  function dropChange(target: SceneTarget): void {
    put([target], false);
    setLanding({ at: "selection" });
  }

  const overviewRef = useRef<HTMLDivElement>(null);
  /** Der Knopf „Hinzufügen“, der gerade zu sehen ist: am Kopf der Liste oder über der Bühne. */
  const addButton = (): HTMLElement | null => [...overviewRef.current?.querySelectorAll<HTMLElement>("[data-scene-add]") ?? []]
    .find((button) => button.closest("[hidden]") === null) ?? null;
  const returnsToButton = useRef(false);
  // Erst ohne das Fenster: Solange es offen ist, nimmt nichts dahinter den Fokus an.
  useLayoutEffect(() => {
    if (!isAdding && returnsToButton.current) addButton()?.focus({ preventScroll: true });
    returnsToButton.current = false;
  }, [isAdding]);

  function openAdd(): void {
    creator.clearProblem();
    alertCreator.clearProblem();
    setAdding({});
  }

  function closeAdd(): void {
    returnsToButton.current = true;
    creator.clearProblem();
    alertCreator.clearProblem();
    setAdding(null);
  }

  /** „Neu anlegen“: Es steht gleich in der Bibliothek, in die Szene kommt es über den Entwurf. */
  async function createNew(kind: WidgetKind): Promise<void> {
    const result = await creator.create(kind);
    if (!result) return;
    if ("problem" in result) {
      // Ohne Fenster gibt es nur die Meldung.
      if (result.isLeft) toast(result.problem.isUnclear ? CREATE_UNCLEAR_AWAY_TEXT : result.problem.text, "error");
      return;
    }
    if ("createdName" in result) {
      if (!result.isLeft) closeAdd();
      toast(createdElsewhereText(result.createdName), "hint");
      return;
    }
    const { widget, isLeft } = result;
    if (isLeft) {
      edits.tellInLibrary(widget.id, createdElsewhereText(widget.name));
    } else if (!edits.putNewWidget(widget)) {
      closeAdd();
      edits.tellInLibrary(widget.id, createdLockedText(widget.name));
    } else {
      setAdding(null);
      setListQuery("");
      if (!columns.open.settings) reveal("settings");
      // Dort steht der Name, und dorthin geht der Fokus.
      if (widget.kind === "text_image") panel.setOpen("setup", true);
      setComing({ target: widgetTarget(widget), isNew: true });
      toast(createdText(widget.name), "hint");
    }
  }

  async function createNewAlert({ name: alertName, preset, eventType, ruleRecordId }: NewAlertSubmit): Promise<void> {
    const result = await alertCreator.create({ name: alertName, preset, ...(eventType ? { eventType } : {}),
      ...(ruleRecordId ? { ruleRecordId } : {}) });
    if (!result) return;
    if ("problem" in result) {
      if (result.isLeft) toast(result.problem.isUnclear ? CREATE_ALERT_UNCLEAR_AWAY_TEXT : result.problem.text, "error");
      return;
    }
    const { alert, rule, isLeft } = result;
    if (isLeft) {
      edits.tellAlertInLibrary(alert.id, createdAlertElsewhereText(alert.name));
    } else if (!edits.putNewAlert(alert, rule)) {
      closeAdd();
      edits.tellAlertInLibrary(alert.id, createdAlertLockedText(alert.name));
    } else {
      setAdding(null);
      setListQuery("");
      if (!columns.open.list) reveal("list");
      if (!columns.open.settings) reveal("settings");
      setComing({ target: alert.id });
      toast(createdAlertText(alert.name, rule !== undefined), "hint");
    }
  }

  /** Aus dem Fenster: in den Entwurf, gewählt, der Fokus auf seine Zeile. */
  function pickAdded({ target, name }: AddEntry): void {
    setAdding(null);
    // Die Zeile soll zu sehen sein.
    setListQuery("");
    if (!columns.open.list) reveal("list");
    const alert = allAlerts.find(({ id }) => id === target);
    const widget = allWidgets.find((item) => widgetTarget(item) === target);
    if (alert) addAlert(alert);
    else if (widget) addWidget(widget);
    else bringTopfi();
    setTold(addedText(target === "topfi" ? "topfi" : "other", name));
  }

  function bringTopfi(): void {
    edits.bringTopfi();
    setComing({ target: "topfi" });
  }

  const testButton = useRef<HTMLButtonElement>(null);
  const test = useSceneTest({ channelId, sceneKey, active, alerts: allAlerts, edits, source: testSource, blockTerms: config.blockTerms,
    selection: here, columns, buttonRef: testButton, onTold: setTold });
  const { run } = test;
  const isLoadingVoice = useEditor(test.store, (snapshot) => snapshot.preview.loadingVoice === true);
  const testId = useId();

  /** Mit der Entscheidung verschwinden ihre Knöpfe. */
  function decide(run: () => void): void {
    run();
    setLanding({ at: "selection" });
  }

  const chosenWidget = here.length === 1 ? widgets.find((widget) => widgetTarget(widget) === selectedId) : undefined;
  const panel = useContentPanel(chosenWidget?.record_id ?? null);
  const chosenContent = chosenWidget && edits.contentOf(chosenWidget.record_id);
  function copyBlockFor(widget: WidgetView, requireHere = true): string | null {
    const target = widgetTarget(widget);
    const content = edits.contentOf(widget.record_id);
    if (edits.draft.widgets[widget.record_id]?.placed === false) return COPY_REMOVED_BLOCKED_TEXT;
    if (conflicts.some((conflict) => conflict.kind === "content" && conflict.record_id === widget.record_id)) return COPY_CONFLICT_BLOCKED_TEXT;
    if (content?.held) return content.held;
    if (content && (content.contested.length > 0 || Object.keys(content.problems).length > 0 ||
        Object.values(content.typed).some((value) => value.trim() !== ""))) return COPY_INPUT_BLOCKED_TEXT;
    if (requireHere && widgetInScene(widget, sceneKey).place === null) return "Das Widget liegt nicht mehr in dieser Szene.";
    return widgetCopyBlockedReason(widget, allWidgets, addBlockedReason(edits)(target));
  }
  const canCopyHere = chosenWidget !== undefined && (chosenWidget.kind === "text_image" || chosenWidget.kind === "web_page") &&
    chosenWidget.places.some(({ overlay }) => overlay !== sceneKey);
  const chosenCopyBlock = chosenWidget ? copyBlockFor(chosenWidget) : null;
  const drawnWidgets = useDrawnWidgets(widgets, chosenWidget, chosenContent?.inputs, panel.picked.index);

  async function createCopy(source: WidgetView, where: "here" | "add"): Promise<void> {
    const expected = edits.copyExpectations(source.record_id);
    if (!expected) { toast(COPY_GONE_TEXT, "error"); return; }
    edits.setCopyPending(true);
    let result: Awaited<ReturnType<typeof creator.copy>>;
    try { result = await creator.copy(source, expected, where === "here"); }
    finally { edits.setCopyPending(false); }
    if (!result) return;
    if ("problem" in result) {
      toast(result.isLeft && result.problem.isUnclear ? "Ob die Kopie angelegt wurde, ist unklar. Sieh unter „Widgets“ nach."
        : result.problem.text, "error");
      return;
    }
    if (!("widget" in result)) {
      const text = COPY_CREATED_ELSEWHERE_TEXT(result.createdName);
      if (result.id !== undefined) edits.tellInLibrary(result.id, text);
      else toast(text, "hint");
      return;
    }
    const { widget, isLeft } = result;
    if (isLeft) { toast(COPY_CREATED_ELSEWHERE_TEXT(widget.name), "hint"); return; }
    if (where === "here" && !result.source) {
      edits.tellInLibrary(widget.id, COPY_CREATED_ELSEWHERE_TEXT(widget.name));
      return;
    }
    const accepted = where === "here" ? edits.putWidgetCopy(source.record_id, widget) : edits.putCopiedWidget(source.record_id, widget);
    if (!accepted) {
      if (where === "add") closeAdd();
      edits.tellInLibrary(widget.id, COPY_CREATED_ELSEWHERE_TEXT(widget.name));
      return;
    }
    if (where === "add") closeAdd();
    setListQuery("");
    if (!columns.open.list) reveal("list");
    if (!columns.open.settings) reveal("settings");
    if (widget.kind === "text_image") panel.setOpen("setup", true);
    const target = widgetTarget(widget);
    if (where === "here") select(target);
    setComing({ target, isNew: true });
    toast(COPY_CREATED_TEXT(widget.name, source.name), "hint");
  }

  /** Ein Doppelklick auf der Bühne. */
  function editWidget(target: SceneTarget): void {
    select(target);
    if (!columns.open.settings) reveal("settings");
    setLanding({ at: "content" });
  }

  /** Nur für das gewählte Widget; mit der Entscheidung verschwinden ihre Knöpfe. */
  function decideContent(run: (recordId: string) => void): void {
    run(chosenWidget!.record_id);
    setLanding({ at: "content" });
  }

  const widgetContent = chosenWidget && <SceneContent key={`${chosenWidget.record_id} ${String(edits.discards)}`} channelId={channelId} widget={chosenWidget}
    saved={saved.widgets?.find(({ record_id }) => record_id === chosenWidget.record_id)} sceneKey={sceneKey} scenes={scenes} media={media}
    content={chosenContent ?? null} isLocked={edits.isLocked || creator.copyPending !== null}
    isOnStage={stageTargets.has(widgetTarget(chosenWidget))} isSingle={columns.count === 1}
    conflict={conflicts.find((conflict): conflict is ContentConflict => conflict.kind === "content" && conflict.record_id === chosenWidget.record_id)}
    panel={panel} canCopy={canCopyHere} copyBlocked={chosenCopyBlock} copyPending={creator.copyPending !== null}
    onCopy={() => { void createCopy(chosenWidget, "here"); }}
    onEdit={(patch) => edits.editContent(chosenWidget.record_id, patch)} onOpenWidget={onOpenWidget}
    onKeep={() => decideContent(edits.keepMine)} onTake={() => decideContent(edits.takeTheirs)} />;

  const chosenName = here.length > 1 ? selectionText(here.length) : selectedId === "topfi" ? "Topfi"
    : rows.find(({ target }) => target === selectedId)?.name;
  const inScene = inSceneText(sceneKey, scenes);
  const isSingle = columns.count === 1;
  const addAction = <SceneAddButton isPrimary={settled && targets.length === 0} isOpen={isAdding} onOpen={openAdd} />;

  return <div ref={overviewRef} className="scene-overview" data-scene-overview data-columns={columns.count} data-peek={edits.isPeeking ? "" : undefined}>
    <SceneHead name={name} active={active} headingRef={headingRef} isPeeking={edits.isPeeking} isDirty={edits.isDirty}
      isBusy={edits.isBusy} onShowSaved={edits.showSaved} onOpenList={onOpenList}>
      {active && <SceneTestButton ref={testButton} controls={testId} isOpen={test.isOpen} onClick={test.isOpen ? test.close : test.open} />}
    </SceneHead>
    <SceneWorkspace sceneKey={sceneKey} sceneName={name} connection={connection} inScene={inScene} columns={columns} alerts={alerts} widgets={drawnWidgets} hasTopfi={hasTopfi} media={media}
      background={config.background} active={active} edits={edits} selectedId={selectedId} selection={here} picksSeveral={picksSeveral}
      onTargets={onTargets} stageTargets={stageTargets} goneRow={rows.find(({ target, status }) => target === selectedId && status !== "here")}
      topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl}
      onSelect={select} onClear={clear} onToggle={toggle} onOpen={onOpenAlert} onEditWidget={editWidget}
      onSwitch={switchOn} onTakeOut={(gone) => takeOut(gone)} onPutBack={(target) => putBack(target, false)} onDropChange={dropChange}
      onOpenTopfiSettings={onOpenTopfiSettings} chosenName={chosenName}
      barAction={addAction} announcement={told}
      list={<SceneList key={shownRequestId} addAction={addAction} query={listQuery} onQuery={setListQuery} sceneKey={sceneKey} inScene={inScene}
        rows={rows} selectedId={selectedId} selection={here} picksSeveral={picksSeveral} edits={edits} onSelect={select} onToggle={toggle}
        onExtend={extend} onPicksSeveral={setPicksSeveral} onSwitch={(target, on) => switchOn([target], on)} onTakeOut={takeOut}
        onPutBack={(target) => putBack(target, true)} onDropChange={dropChange} onOpenSettings={isSingle ? goToSettings : undefined} />}
      status={<SceneStatus edits={edits} size={edits.sceneSize} nowhere={nowhere} connection={connection}
        playing={run ? isLoadingVoice ? playLoadingText(run.alert.name) : playingText(run.alert.name, run.inObs) : undefined} />}
      isPlaying={run !== null}
      player={(frameOf) => run && <ScenePlayer key={run.id} store={test.store} media={media} mainSize={edits.mainSize} frame={frameOf(run.alert)}
        channelId={channelId} name={run.alert.name} onIssue={test.onIssue} onEnd={() => test.onEnd(run)} />}
      testWindow={test.isOpen && active && <SceneTestWindow id={testId} test={test} media={media} mainSize={edits.mainSize} />}
      notice={edits.conflicts.length > 0 && <SceneConflicts conflicts={edits.conflicts}
        nameOf={(key) => scenes?.find((scene) => scene.key === key)?.name}
        onKeep={() => decide(() => edits.keepMine())} onTake={() => decide(() => edits.takeTheirs())} />}
      tools={active && <SceneTools config={config} media={media} isMain={sceneKey === MAIN_SCENE} isBusy={edits.isBusy}
        isSolo={isSolo && here.length > 0} hasSelection={here.length > 0} onSolo={setIsSolo}>
        {isSingle && chosenName !== undefined && <button type="button" className="scene-link" aria-label={`Einstellungen: ${chosenName}`}
          onClick={goToSettings}>Einstellungen</button>}
      </SceneTools>}
      widgetContent={widgetContent}
      sceneSettings={active && <SceneSettings channelId={channelId} sceneKey={sceneKey} name={name} info={info} connection={connection}
        content={sceneContentText({ widgets: widgets.length, alerts: alerts.length, hasTopfi })}
        isOwner={role === "owner" || role === "admin"} isHidden={here.length > 0} edits={edits} onOpenList={onOpenList} />} />
    {adding && active && <SceneAddDialog key={adding.start?.target} sceneName={name} start={adding.start} anchor={addButton} onPick={pickAdded} onClose={closeAdd}
      pending={alertCreator.pending ? "alert" : creator.pending} copyPending={creator.copyPending}
      problem={alertCreator.problem ?? creator.problem ?? creator.copyProblem}
      rules={edits.saved.rules} pendingRules={Object.values(edits.draft.pendingRules)}
      onCopy={(entry) => {
        const source = entry.recordId ? allWidgets.find(({ record_id }) => record_id === entry.recordId) : undefined;
        if (source) void createCopy(source, "add");
        else toast(COPY_GONE_TEXT, "error");
      }}
      onCreate={(kind) => { void createNew(kind); }} onCreateAlert={(input) => { void createNewAlert(input); }}
      stock={addStock({ sceneKey, scenes, alerts: allAlerts, widgets: allWidgets, topfiScene,
        blockedReason: addBlockedReason(edits), copyBlockedReason: (widget) => copyBlockFor(widget, false) })} />}
  </div>;
}
