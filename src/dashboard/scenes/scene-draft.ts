/**
 * Der Entwurf einer Szene: was angefasst und noch nicht gespeichert ist. Reine Funktionen, die ihre Eingaben nie ändern.
 * `saved` ist immer der gespeicherte Stand, nie einer, über den schon ein Entwurf gelegt wurde.
 */
import type { OverlayInfo, SceneContent } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import { DEFAULT_WIDGET_PLACE, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { clampWidgetPlace } from "../widgets/widget-data";
import { showBlockedText } from "../widgets/widget-texts";
import type { Problems, TypedWords } from "../widgets/widget-values";
import { beginContent, contentObstacle, contentProblems, contentRequest, contestedFields, editContent, isContentBlank, isContentChanged, syncContent,
  contentForCopy, takenFields, withContent, withRefused, type ContentDraft, type ContentInputs, type ContentPatch } from "./scene-content";
import { clampSceneTopfi, type TopfiFrame } from "./scene-geometry";
import { alertInScene, MAIN_SCENE, sceneOfTopfi, widgetInScene } from "./scene-places";
import { activePendingSceneRules, syncPendingSceneRules, type PendingSceneRule, type SavedSceneRule } from "./scene-new-alert";

interface Change<T> { from: T; to: T }
/** Jedes Feld für sich; `from` ist der gespeicherte Wert beim ersten Anfassen. */
export type PlaceDraft = { [Field in keyof WidgetPlace]?: Change<number> };
/**
 * Ein Element führt zweierlei: das Ziel (`placed`: kommt dazu, wird entfernt) und die Eingaben (Auge, Platz). Die Eingaben
 * bleiben liegen, bis gespeichert, verworfen oder die Szene verlassen ist, oder bis es den Datensatz nicht mehr gibt.
 * Ohne `placed` und nicht mehr in der Szene: nebenan entfernt, solange es hier geändert ist.
 */
interface ElementDraft extends PlaceDraft {
  id: number;
  record_id: string;
  /** Nennt das Element auch dann noch, wenn es gelöscht ist. */
  name: string;
  placed?: boolean;
  /** Ruht: Das Element ist entfernt. Zählt nicht als Änderung und kommt mit „Hinzufügen“ zurück. */
  isResting?: true;
}
interface AlertDraft extends ElementDraft { on?: boolean }
/**
 * Hinzugefügt und ohne `shown`: Der Server blendet es ein, wenn es geht. `content` gilt in allen Szenen; solange das Widget
 * entfernt ist, ruht er samt Fehlern und offenen Fragen und wird erst mit dem Zurückholen wieder abgeglichen.
 */
export interface WidgetDraft extends ElementDraft { shown?: boolean; content?: ContentDraft; copied?: true }
type AnyDraft = AlertDraft & WidgetDraft;
/** `placed`: Topfi zieht hierher, `from` ist die Szene, in der er dabei zu sehen war. */
export interface TopfiDraft extends PlaceDraft { placed?: true; from?: string }

export interface SceneDraft {
  /** Schlüssel der Szene, zu der er gehört. */
  scene: string;
  size?: Change<CanvasSize>;
  /** Schlüssel ist `record_id`. */
  alerts: Readonly<Record<string, AlertDraft>>;
  /** Regeln aus dem Szenenauftrag. Ruhende Einträge bleiben im Entwurf. */
  pendingRules: Readonly<Record<string, PendingSceneRule>>;
  widgets: Readonly<Record<string, WidgetDraft>>;
  topfi?: TopfiDraft;
  /** Der Server hat abgelehnt: Von da an nennt `conflictsOf` auch abweichende Plätze und Größen. */
  contested?: true;
}

/** Der gespeicherte Stand. Was noch nicht geladen ist, fehlt; der Entwurf dazu bleibt dann unberührt. */
export interface SceneData {
  alerts?: readonly EditorAlert[];
  /** Regeln werden nur gebraucht, um ihre Kennungen abzugleichen. */
  rules?: readonly SavedSceneRule[];
  widgets?: readonly WidgetView[];
  scenes?: readonly OverlayInfo[];
  /** Größe der ersten Szene. */
  mainSize?: CanvasSize;
  /** Topfis gespeicherter Platz (`scene_place`). */
  topfi?: TopfiFrame;
}

type Kind = "alert" | "widget";
export type ItemRef = { kind: Kind; record_id: string };
export type ElementRef = ItemRef | { kind: "topfi" };
export type NamedItem = ItemRef & { name: string };
/**
 * Ein Element und sein gespeicherter Platz zu Beginn einer Geste oder Eingabe. Ein neuer Stand mittendrin ändert daran nichts.
 * `wasPlaced`: ob es da gespeichert in der Szene lag.
 */
export interface HeldElement { scene: string; element: ElementRef; start: WidgetPlace; wasPlaced: boolean }

/** Was sich an einer Zeile der Liste beim Speichern ändert. */
export type RowChange = "switched_on" | "switched_off" | "added" | "copy" | "taken_out" | "taken_out_elsewhere" | "moved" | "moved_here" | "content";

export const FIELDS = ["x", "y", "sw"] as const;
const listOf = { alert: "alerts", widget: "widgets" } as const;

/** Was die Zahlenfelder mit zwei Stellen nicht unterscheiden, ist gleich. */
export const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.005 + 1e-9;
export const sameSize = (a: CanvasSize, b: CanvasSize): boolean => a.w === b.w && a.h === b.h;

export const emptyDraft = (scene: string): SceneDraft => ({ scene, alerts: {}, pendingRules: {}, widgets: {} });

/** Ob nichts zu speichern ist. Es kann trotzdem etwas ruhen. */
export const isEmptyDraft = ({ size, alerts, pendingRules, widgets, topfi }: SceneDraft): boolean =>
  !size && !topfi && [...Object.values(alerts), ...Object.values(widgets)].every((entry) => entry.isResting || !isChange(entry)) &&
  Object.values(pendingRules).every(({ isResting }) => isResting);

/** Ob gar nichts darin liegt, auch nichts Ruhendes. */
export const isBlankDraft = (draft: SceneDraft): boolean =>
  isEmptyDraft(draft) && Object.keys(draft.alerts).length === 0 && Object.keys(draft.pendingRules).length === 0 &&
  Object.keys(draft.widgets).length === 0;

export function savedSize(scene: string, { mainSize, scenes }: SceneData): CanvasSize | undefined {
  const found = scene === MAIN_SCENE ? mainSize : scenes?.find(({ key }) => key === scene);
  return found && { w: found.w, h: found.h };
}

/** Die Szene, in der Topfi gespeichert liegt, wenn es eine andere ist. */
export function otherSceneOfTopfi(scene: string, { scenes }: SceneData): string | null {
  const key = scenes && sceneOfTopfi(scenes);
  return key === undefined || key === scene ? null : key;
}

/** Ein Element, wie es gespeichert ist; `place` ist auch dann bekannt, wenn es nicht hier liegt: Dort käme es hin. */
interface SavedItem extends NamedItem { id: number; isHere: boolean; isOn: boolean; place: WidgetPlace }

export function savedItem(scene: string, saved: SceneData, { kind, record_id }: ItemRef): SavedItem | null {
  if (kind === "alert") {
    const alert = saved.alerts?.find((item) => item.record_id === record_id);
    if (!alert) return null;
    const { isPlaced, on, place } = alertInScene(alert, scene);
    return { kind, record_id, id: alert.id, name: alert.name, isHere: isPlaced, isOn: on, place };
  }
  const widget = saved.widgets?.find((item) => item.record_id === record_id);
  if (!widget) return null;
  const { place, shown } = widgetInScene(widget, scene);
  return { kind, record_id, id: widget.id, name: widget.name, isHere: place !== null, isOn: shown, place: place ?? DEFAULT_WIDGET_PLACE };
}

/**
 * Der gespeicherte Platz, mit dem der Server vergleicht, sonst `null`: Was erst dazukommt, kann niemand verschoben haben.
 * Nur in der ersten Szene hat ein Alert auch dann schon einen (`frame`).
 */
export const comparedPlace = (scene: string, { kind, isHere, place }: SavedItem): WidgetPlace | null =>
  isHere || (kind === "alert" && scene === MAIN_SCENE) ? place : null;

/** Der Platz, wie er mit dem Entwurf aussieht. */
export function drafted(base: WidgetPlace, draft: PlaceDraft = {}): WidgetPlace {
  return { x: draft.x?.to ?? base.x, y: draft.y?.to ?? base.y, sw: draft.sw?.to ?? base.sw };
}

/** Trägt ein, was sich an `next` gegenüber dem Angezeigten unterscheidet. `start`: der gespeicherte Platz, von dem es ausging. */
export function withPlace<T extends PlaceDraft>(entry: T, base: WidgetPlace, next: WidgetPlace, start = base): T {
  const shown = drafted(base, entry);
  const result = { ...entry };
  for (const field of FIELDS) {
    if (!near(shown[field], next[field])) result[field] = { from: entry[field]?.from ?? start[field], to: next[field] };
  }
  return result;
}

/** Topfi im Raster 1920 × 1080, in dem der Server ihn speichert, und ganz im Bild. */
export function fitTopfi(frame: TopfiFrame): TopfiFrame {
  const snap = ({ x, y, sw }: TopfiFrame): TopfiFrame => ({ x: Math.round(x / 100 * 1920) / 1920 * 100,
    y: Math.round(y / 100 * 1080) / 1080 * 100, sw: Math.round(sw / 100 * 1920) / 1920 * 100 });
  return snap(clampSceneTopfi(snap(frame)));
}

/** Nimmt heraus, was dem gespeicherten Platz gleicht, ohne ihn, was seinem Anfang gleicht. Jedes `from` bleibt. */
function sweepPlace<T extends PlaceDraft>(entry: T, base: WidgetPlace | null): T {
  const result = { ...entry };
  for (const field of FIELDS) {
    const change = result[field];
    if (change && near(base ? base[field] : change.from, change.to)) delete result[field];
  }
  return result;
}

const hasPlace = (entry: PlaceDraft): boolean => FIELDS.some((field) => entry[field] !== undefined);
const hasOwnInputs = (entry: AnyDraft): boolean => entry.on !== undefined || entry.shown !== undefined || hasPlace(entry);
const hasInputs = (entry: AnyDraft): boolean => hasOwnInputs(entry) || entry.content !== undefined;
/** Ob es etwas zu speichern gibt. Inhalt kann auch nur anders dastehen, etwa mit einem Leerzeichen am Ende. */
const isChange = (entry: AnyDraft): boolean => entry.placed !== undefined || hasOwnInputs(entry) ||
  (entry.content !== undefined && isContentChanged(entry.content));
/** Ob der Inhalt mit in den Auftrag geht. Nur dann kann er das Speichern aufhalten. */
const sendsContent = <T extends WidgetDraft>(entry: T): entry is T & { content: ContentDraft } =>
  entry.content !== undefined && entry.placed !== false && !entry.isResting;

/** Das Element ist entfernt, seine Eingaben ruhen; `null` ohne Eingaben. */
function toRest(entry: AnyDraft): AnyDraft | null {
  const result: AnyDraft = { ...entry, isResting: true };
  delete result.placed;
  return hasInputs(result) ? result : null;
}

function awake(entry: AnyDraft): AnyDraft {
  const result = { ...entry };
  delete result.isResting;
  return result;
}

/**
 * Streicht ein erreichtes Ziel und Eingaben, die der Szene schon gleichen. Was entfernt ist, ruht oder nebenan entfernt
 * wurde, behält alle Eingaben. `null`, wenn nichts übrig ist.
 */
function sweepItem(draft: SceneDraft, before: AnyDraft, item: SavedItem, widget?: WidgetView): AnyDraft | null {
  const { isHere, isOn } = item;
  // Zurückgeholt kann derselbe Datensatz eine andere Nummer haben.
  const entry: AnyDraft = { ...before, id: item.id };
  // Nebenan entfernt, vergleicht erst das Hinzufügen: So lange nimmt der Server ihn ohnehin nicht an.
  if (widget && sendsContent(entry) && (entry.placed || isHere)) entry.content = syncContent(entry.content, widget);
  if (entry.content && isContentBlank(entry.content)) delete entry.content;
  if (entry.isResting) return entry;
  if (entry.placed === false) return isHere ? entry : toRest(entry);
  if (!isHere && entry.placed === undefined) return isChange(entry) ? entry : null;
  const next = sweepPlace(entry, comparedPlace(draft.scene, item));
  if (isHere) {
    delete next.placed;
    // Solange es nicht gespeichert hier liegt, bleibt das Auge stehen: Nebenan kann es jemand ausgeschaltet hinzufügen.
    if (next.on === isOn) delete next.on;
    if (next.shown === isOn) delete next.shown;
  }
  return next.placed !== undefined || hasInputs(next) ? next : null;
}

function sweepItems(draft: SceneDraft, saved: SceneData, kind: Kind, dropsGone: boolean): { left: Record<string, AnyDraft>; gone: NamedItem[] } {
  const left: Record<string, AnyDraft> = {};
  const widgets = new Map(kind === "widget" ? saved.widgets?.map((widget) => [widget.record_id, widget]) : []);
  const gone: NamedItem[] = [];
  for (const [record_id, entry] of Object.entries<AnyDraft>(draft[listOf[kind]])) {
    const item = savedItem(draft.scene, saved, { kind, record_id });
    if (item) {
      const next = sweepItem(draft, entry, item, widgets.get(record_id));
      if (next) left[record_id] = next;
    } else if (!dropsGone || !saved[listOf[kind]]) left[record_id] = entry;
    // Was ruht, hat niemand mehr vor sich.
    else if (!entry.isResting) gone.push({ kind, record_id, name: entry.name });
  }
  return { left, gone };
}

function sweep(draft: SceneDraft, saved: SceneData, dropsGone: boolean): { draft: SceneDraft; removed: NamedItem[] } {
  const alerts = sweepItems(draft, saved, "alert", dropsGone);
  const widgets = sweepItems(draft, saved, "widget", dropsGone);
  // Aus dem Entwurf kopiert, damit die Reihenfolge der Schlüssel für den Vergleich am Ende bleibt.
  const result: SceneDraft = { ...draft, alerts: alerts.left, widgets: widgets.left };
  const size = savedSize(draft.scene, saved);
  if (draft.size && size && sameSize(size, draft.size.to)) delete result.size;
  const isAway = otherSceneOfTopfi(draft.scene, saved) !== null;
  // Nebenan verlegt: Was geändert war, bleibt, bis jemand entscheidet.
  if (draft.topfi && (!isAway || draft.topfi.placed)) {
    const topfi = saved.topfi ? sweepPlace(draft.topfi, saved.topfi) : { ...draft.topfi };
    if (!isAway && saved.scenes) { delete topfi.placed; delete topfi.from; }
    if (topfi.placed || hasPlace(topfi)) result.topfi = topfi;
    else delete result.topfi;
  }
  const rules = syncPendingSceneRules(result, saved, dropsGone);
  const removed = [...alerts.gone, ...widgets.gone,
    ...rules.removed.map((rule) => ({ kind: "alert" as const, record_id: rule.alert.record_id, name: rule.alert_name }))];
  const uniqueRemoved = removed.filter((item, index) => removed.findIndex((other) =>
    other.kind === item.kind && other.record_id === item.record_id) === index);
  return { draft: JSON.stringify(rules.draft) === JSON.stringify(draft) ? draft : rules.draft, removed: uniqueRemoved };
}

/**
 * Lässt fallen, was dem gespeicherten Stand gleicht, und ergänzt nie etwas. Elemente, die es nicht mehr gibt, bleiben; sie
 * entfernt erst `dropRemoved`. Ändert sich nichts, ist es derselbe Entwurf.
 */
export const pruneDraft = (draft: SceneDraft, saved: SceneData): SceneDraft => sweep(draft, saved, false).draft;

/** Wie `pruneDraft`, nimmt aber auch heraus, was es nicht mehr gibt, und nennt es. */
export const dropRemoved = (draft: SceneDraft, saved: SceneData): { draft: SceneDraft; removed: NamedItem[] } => sweep(draft, saved, true);

/**
 * Ob ein Element nebenan aus der Szene genommen wurde, während es hier geändert ist. Es bleibt draußen, bis es jemand
 * wieder hinzufügt oder die Änderung verwirft; das Speichern lehnt der Server so lange ab.
 */
export function isTakenOutElsewhere(draft: SceneDraft, saved: SceneData, ref: ItemRef): boolean {
  const entry = draft[listOf[ref.kind]][ref.record_id];
  return entry !== undefined && entry.placed === undefined && !entry.isResting && savedItem(draft.scene, saved, ref)?.isHere === false;
}

/** Alle Elemente, für die `isTakenOutElsewhere` gilt. */
export function takenOutElements(draft: SceneDraft, saved: SceneData): NamedItem[] {
  return (["alert", "widget"] as const).flatMap((kind) => Object.values<AnyDraft>(draft[listOf[kind]])
    .filter(({ record_id }) => isTakenOutElsewhere(draft, saved, { kind, record_id }))
    .map(({ record_id, name }) => ({ kind, record_id, name })));
}

/** Ob geänderter Inhalt ruht, weil das Widget entfernt ist. */
export function hasRestingContent(draft: SceneDraft, recordId: string): boolean {
  const entry = draft.widgets[recordId];
  return entry?.content !== undefined && !sendsContent(entry) && isContentChanged(entry.content);
}

/** Ob am Inhalt etwas nicht gilt, abgelehnt wurde oder getippt und noch nicht hinzugefügt ist. */
export function isContentInvalid(draft: SceneDraft, recordId: string): boolean {
  const entry = draft.widgets[recordId];
  return entry !== undefined && sendsContent(entry) &&
    (contentObstacle(entry.content) !== null || Object.keys(entry.content.refused).length > 0);
}

/** Felder eines hier geänderten Widgets, die der Abgleich still von nebenan übernommen hat. */
export interface TakenContent { name: string; fields: readonly string[] }

/** Was zwischen zwei Fassungen des Entwurfs übernommen wurde. */
export const takenContent = (before: SceneDraft, after: SceneDraft): TakenContent[] =>
  Object.values(after.widgets).flatMap(({ record_id, content }) => {
    const earlier = before.widgets[record_id]?.content;
    const taken = earlier && content && takenFields(earlier, content);
    return taken && taken.fields.length > 0 ? [taken] : [];
  });

/** Was gespeichert hier liegt und im Entwurf entfernt ist, wie es gespeichert ist. `applyDraft` lässt es aus. */
export function removedHere(draft: SceneDraft, saved: SceneData): { alerts: EditorAlert[]; widgets: WidgetView[] } {
  const isRemoved = (kind: Kind) => ({ record_id }: { record_id: string }): boolean =>
    draft[listOf[kind]][record_id]?.placed === false && savedItem(draft.scene, saved, { kind, record_id })?.isHere === true;
  return { alerts: (saved.alerts ?? []).filter(isRemoved("alert")), widgets: (saved.widgets ?? []).filter(isRemoved("widget")) };
}

function withItem(draft: SceneDraft, saved: SceneData, { kind, record_id }: ItemRef, entry: AnyDraft | null): SceneDraft {
  const list: Record<string, AnyDraft> = { ...draft[listOf[kind]] };
  if (entry) list[record_id] = entry;
  else delete list[record_id];
  return pruneDraft({ ...draft, [listOf[kind]]: list }, saved);
}

const draftOf = (draft: SceneDraft, { kind, record_id, id, name }: SavedItem): AnyDraft =>
  draft[listOf[kind]][record_id] ?? { id, record_id, name };

/**
 * Der Entwurf eines Elements und sein gespeicherter Platz; `null`, wenn es mit dem Entwurf nicht in der Szene liegt. Mit
 * `caughtAt`, dem Platz zu Beginn einer Geste, auch dann, wenn es jemand nebenan mitten in ihr entfernt hat: Was sie ändert,
 * geht nicht verloren. Ruhende Eingaben gelten mit der nächsten Änderung wieder.
 */
function itemHere(draft: SceneDraft, saved: SceneData, ref: ItemRef, caughtAt?: WidgetPlace): { entry: AnyDraft; base: WidgetPlace } | null {
  const item = savedItem(draft.scene, saved, ref);
  if (!item) return null;
  const entry = draftOf(draft, item);
  if (entry.placed ?? item.isHere) return { entry: awake(entry), base: item.place };
  return caughtAt && entry.placed === undefined && !entry.isResting ? { entry, base: caughtAt } : null;
}

export function setAlertOn(draft: SceneDraft, saved: SceneData, recordId: string, on: boolean): SceneDraft {
  const ref: ItemRef = { kind: "alert", record_id: recordId };
  const here = itemHere(draft, saved, ref);
  return here ? withItem(draft, saved, ref, { ...here.entry, on }) : draft;
}

export function setWidgetShown(draft: SceneDraft, saved: SceneData, recordId: string, shown: boolean): SceneDraft {
  const ref: ItemRef = { kind: "widget", record_id: recordId };
  const here = itemHere(draft, saved, ref);
  return here ? withItem(draft, saved, ref, { ...here.entry, shown }) : draft;
}

const widgetRef = (recordId: string): ItemRef => ({ kind: "widget", record_id: recordId });
const savedWidget = (saved: SceneData, recordId: string): WidgetView | undefined =>
  saved.widgets?.find(({ record_id }) => record_id === recordId);

/** Ändert den Inhalt eines Widgets, das mit dem Entwurf in der Szene liegt. Eine unbekannte Art nimmt keinen an. */
export function setWidgetContent(draft: SceneDraft, saved: SceneData, recordId: string, patch: ContentPatch): SceneDraft {
  const ref = widgetRef(recordId);
  const here = itemHere(draft, saved, ref);
  const widget = savedWidget(saved, recordId);
  const content = here?.entry.content ?? (widget && beginContent(widget));
  return here && content ? withItem(draft, saved, ref, { ...here.entry, content: editContent(content, patch) }) : draft;
}

/** Was der Server am Inhalt des Widgets mit dieser Nummer abgelehnt hat, steht danach an seinen Feldern. */
export function refuseContent(draft: SceneDraft, id: number, fields: ReadonlyArray<{ field?: string; code?: string }>): SceneDraft {
  const entry = Object.values(draft.widgets).find((item) => item.id === id);
  return entry?.content ? { ...draft, widgets: { ...draft.widgets, [entry.record_id]: { ...entry, content: withRefused(entry.content, fields) } } } : draft;
}

/** Was die Felder zum Inhalt eines Widgets zeigen. */
export interface ContentView {
  /** Die Adresse darin ist die getippte; sie gehört nur in ihr Feld. */
  inputs: ContentInputs;
  typed: TypedWords;
  problems: Problems;
  /** Felder, über die zu entscheiden ist. */
  contested: readonly string[];
}

/** `null`, wenn es das Widget nicht gibt oder seine Art unbekannt ist. */
export function contentView(draft: SceneDraft, saved: SceneData, recordId: string): ContentView | null {
  const widget = savedWidget(saved, recordId);
  const content = draft.widgets[recordId]?.content ?? (widget && beginContent(widget));
  return content ? { inputs: content.inputs, typed: content.typed, problems: contentProblems(content), contested: contestedFields(content) } : null;
}

/** Inhalt, der sich so nicht speichern lässt, mit dem ersten Feld; ohne `code` ist Getipptes noch nicht hinzugefügt. */
export interface ContentBlock { record_id: string; name: string; field: string; code?: string }

export function contentBlock(draft: SceneDraft, saved: SceneData): ContentBlock | null {
  for (const entry of Object.values(draft.widgets)) {
    const found = sendsContent(entry) && contentObstacle(entry.content);
    if (found) return { record_id: entry.record_id, name: savedWidget(saved, entry.record_id)?.name ?? entry.name, ...found };
  }
  return null;
}

/** Ein Widget, das erst im Entwurf eingeschaltet ist und sich so nicht zeigen lässt: Der Server lehnte alles ab. */
export interface ShowBlock { name: string; reason: string }

/** Nur ausdrücklich Eingeschaltetes. Was von selbst angeht, bleibt sonst aus; was gespeichert an ist, bleibt an. */
export function showBlock(draft: SceneDraft, saved: SceneData): ShowBlock | null {
  for (const { record_id, shown, placed, isResting, content } of Object.values(draft.widgets)) {
    const widget = savedWidget(saved, record_id);
    if (!shown || isResting || !widget) continue;
    const state = widgetInScene(widget, draft.scene);
    if (!(placed ?? state.place !== null) || state.shown) continue;
    const reason = showBlockedText(content ? withContent(widget, content) : widget);
    if (reason !== null) return { name: widget.name, reason };
  }
  return null;
}

/** Die anderen Szenen, in denen geänderter Inhalt mit dem Speichern auch gilt, in ihrer Reihenfolge. */
export function contentElsewhere(draft: SceneDraft, saved: SceneData): string[] {
  const keys = new Set(Object.values(draft.widgets).filter((entry) => sendsContent(entry) && isContentChanged(entry.content))
    .flatMap(({ record_id }) => savedWidget(saved, record_id)?.places.map(({ overlay }) => overlay) ?? []));
  keys.delete(draft.scene);
  const order = saved.scenes?.map(({ key }) => key) ?? [];
  return [...keys].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/**
 * `true` legt ein Element in die Szene, `false` entfernt es. Seine Eingaben bleiben dabei und sind mit dem nächsten
 * Hinzufügen wieder da. Nur wer ein nebenan entferntes Element auch hier entfernt, verwirft sie.
 */
function setPlaced(draft: SceneDraft, saved: SceneData, ref: ItemRef, placed: boolean): SceneDraft {
  const item = savedItem(draft.scene, saved, ref);
  if (!item) return draft;
  const entry = draftOf(draft, item);
  if (isTakenOutElsewhere(draft, saved, ref)) {
    if (!placed) return withItem(draft, saved, ref, null);
  } else if ((entry.placed ?? item.isHere) === placed) return draft;
  const next = awake(entry);
  delete next.placed;
  if (placed !== item.isHere) {
    next.placed = placed;
    // Der Schalter geht mit, wie er angezeigt wird: Liegt der Alert inzwischen ausgeschaltet hier, ginge er sonst nicht an.
    if (placed && ref.kind === "alert") next.on ??= true;
  } else if (!placed) {
    // Hinzugefügt ist ein Alert von selbst an.
    if (next.on) delete next.on;
    return withItem(draft, saved, ref, toRest(next));
  }
  return withItem(draft, saved, ref, next);
}

/** Hinzugefügt ist ein Alert eingeschaltet und liegt an seinem Platz aus `frame`. */
export const setAlertPlaced = (draft: SceneDraft, saved: SceneData, recordId: string, placed: boolean): SceneDraft =>
  setPlaced(draft, saved, { kind: "alert", record_id: recordId }, placed);

/** Hinzugefügt liegt ein Widget am Startplatz und ist an, soweit es sich zeigen lässt. */
export const setWidgetPlaced = (draft: SceneDraft, saved: SceneData, recordId: string, placed: boolean): SceneDraft =>
  setPlaced(draft, saved, { kind: "widget", record_id: recordId }, placed);

/** Legt eine Kopie mit dem neuesten Platz und Schalter hier ab und übernimmt die Eingaben dieses Tabs. */
export function replaceWidgetWithCopy(draft: SceneDraft, saved: SceneData, sourceRecordId: string, copy: WidgetView): SceneDraft {
  const source = saved.widgets?.find(({ record_id }) => record_id === sourceRecordId);
  const sourceDraft = draft.widgets[sourceRecordId];
  if (!source || sourceDraft?.placed === false || draft.widgets[copy.record_id]) return draft;
  const effective = applyDraft(draft, saved).widgets?.find(({ record_id }) => record_id === sourceRecordId);
  if (!effective) return draft;
  const sourceState = widgetInScene(effective, draft.scene);
  if (!sourceState.place) return draft;

  const existing = sourceDraft ?? { id: source.id, record_id: source.record_id, name: source.name };
  const removed: WidgetDraft = { ...existing, placed: false };
  // Der bearbeitete Inhalt wandert zur Kopie; am Original ruhen nur Platz und Auge.
  delete removed.content;
  const copyBase: WidgetDraft = { id: copy.id, record_id: copy.record_id, name: copy.name, placed: true,
    shown: sourceState.shown, copied: true };
  const positioned = withPlace(copyBase, DEFAULT_WIDGET_PLACE, sourceState.place);
  const content = contentForCopy(sourceDraft?.content, copy);
  if (content && isContentChanged(content)) positioned.content = content;
  const next: SceneDraft = { ...draft, widgets: { ...draft.widgets, [sourceRecordId]: removed, [copy.record_id]: positioned } };
  return pruneDraft(next, { ...saved, widgets: saved.widgets?.some(({ record_id }) => record_id === copy.record_id)
    ? saved.widgets : [...(saved.widgets ?? []), copy] });
}

/** Legt eine Kopie am Standardplatz mit Auto-Auge ab und übernimmt die ungespeicherten Eingaben des Originals. */
export function addWidgetCopy(draft: SceneDraft, saved: SceneData, sourceRecordId: string, copy: WidgetView): SceneDraft {
  if (draft.widgets[copy.record_id]) return draft;
  const withCopy = { ...saved, widgets: saved.widgets?.some(({ record_id }) => record_id === copy.record_id)
    ? saved.widgets : [...(saved.widgets ?? []), copy] };
  const placed = setWidgetPlaced(draft, withCopy, copy.record_id, true);
  const entry = placed.widgets[copy.record_id];
  if (!entry) return placed;
  const content = contentForCopy(draft.widgets[sourceRecordId]?.content, copy);
  return { ...placed, widgets: { ...placed.widgets, [copy.record_id]: { ...entry, copied: true,
    ...(content && isContentChanged(content) ? { content } : {}) } } };
}

/** Hält fest, wovon eine Geste ausgeht; `null`, wenn es das Element nicht gibt oder sein Platz nicht geladen ist. */
export function holdElement(scene: string, saved: SceneData, element: ElementRef): HeldElement | null {
  if (element.kind === "topfi") {
    return saved.topfi ? { scene, element, start: saved.topfi, wasPlaced: otherSceneOfTopfi(scene, saved) === null } : null;
  }
  const item = savedItem(scene, saved, element);
  return item && { scene, element, start: item.place, wasPlaced: item.isHere };
}

/** Trägt eine Geste ein. Gibt es das Element nicht mehr oder gehört es zu einer anderen Szene, bleibt der Entwurf, wie er ist. */
export function placeElement(draft: SceneDraft, saved: SceneData, { scene, element, start, wasPlaced }: HeldElement,
  patch: Partial<WidgetPlace>): SceneDraft {
  if (scene !== draft.scene) return draft;
  return element.kind === "topfi" ? placeTopfi(draft, saved, patch, start, wasPlaced) : placeItem(draft, saved, element, patch, start, wasPlaced);
}

/**
 * `patch` nennt nur, was die Geste geändert hat; was schon so angezeigt wird, zählt nicht als angefasst. `start` ist der
 * gespeicherte Platz zu Beginn der Geste, ohne ihn der jetzige. Nur mit `wasPlaced` legt eine Geste den Eintrag für ein
 * inzwischen entferntes Element an.
 */
function placeItem(draft: SceneDraft, saved: SceneData, ref: ItemRef, patch: Partial<WidgetPlace>, start?: WidgetPlace,
  wasPlaced = false): SceneDraft {
  const here = itemHere(draft, saved, ref, wasPlaced ? start : undefined);
  if (!here) return draft;
  const { entry, base } = here;
  return withItem(draft, saved, ref, withPlace(entry, base, clampWidgetPlace({ ...drafted(base, entry), ...patch }), start));
}

export const placeAlert = (draft: SceneDraft, saved: SceneData, recordId: string, patch: Partial<WidgetPlace>): SceneDraft =>
  placeItem(draft, saved, { kind: "alert", record_id: recordId }, patch);
export const placeWidget = (draft: SceneDraft, saved: SceneData, recordId: string, patch: Partial<WidgetPlace>): SceneDraft =>
  placeItem(draft, saved, { kind: "widget", record_id: recordId }, patch);

export function placeTopfi(draft: SceneDraft, saved: SceneData, patch: Partial<TopfiFrame>, start?: TopfiFrame, wasPlaced = false): SceneDraft {
  if (!saved.topfi || (otherSceneOfTopfi(draft.scene, saved) !== null && !draft.topfi?.placed && !wasPlaced)) return draft;
  const entry = draft.topfi ?? {};
  const next = fitTopfi({ ...drafted(saved.topfi, entry), ...patch });
  return pruneDraft({ ...draft, topfi: withPlace(entry, saved.topfi, next, start) }, saved);
}

/** Topfi zieht beim Speichern hierher, mit dem Platz, den er hat. Liegt er schon hier, ändert sich nichts. */
export function bringTopfi(draft: SceneDraft, saved: SceneData): SceneDraft {
  const from = otherSceneOfTopfi(draft.scene, saved);
  return from === null || draft.topfi?.placed ? draft : { ...draft, topfi: { ...draft.topfi, placed: true, from } };
}

export function resizeScene(draft: SceneDraft, saved: SceneData, { w, h }: CanvasSize): SceneDraft {
  const base = savedSize(draft.scene, saved);
  if (!base) return draft;
  return pruneDraft({ ...draft, size: { from: draft.size?.from ?? base, to: { w, h } } }, saved);
}

/** Der gespeicherte Stand mit dem Entwurf darüber, in denselben Typen. */
export function applyDraft(draft: SceneDraft, saved: SceneData): SceneData {
  const { scene, size, alerts, widgets, topfi } = pruneDraft(draft, saved);
  const result: SceneData = { ...saved };
  if (size && scene === MAIN_SCENE && saved.mainSize) result.mainSize = { ...size.to };
  if (size && saved.scenes) result.scenes = saved.scenes.map((item) => item.key === scene ? { ...item, ...size.to } : item);
  if (saved.alerts) result.alerts = saved.alerts.map((alert) => {
    const entry = alerts[alert.record_id];
    return entry && !entry.isResting ? applyAlert(alert, scene, entry) : alert;
  });
  if (saved.widgets) result.widgets = saved.widgets.map((widget) => {
    const entry = widgets[widget.record_id];
    return entry && !entry.isResting ? applyWidget(widget, scene, entry) : widget;
  });
  if (topfi && saved.topfi && (topfi.placed || otherSceneOfTopfi(scene, saved) === null)) result.topfi = drafted(saved.topfi, topfi);
  if (topfi?.placed && result.scenes) result.scenes = result.scenes.map((item) => ({ ...item, topfi: item.key === scene }));
  return result;
}

function applyAlert(alert: EditorAlert, scene: string, entry: AlertDraft): EditorAlert {
  const { isPlaced, on, place } = alertInScene(alert, scene);
  // Ohne `places` ist der Alert nur in der ersten Szene an; das muss beim Ergänzen so bleiben.
  const places = alert.places ?? [{ overlay: MAIN_SCENE, on: true, place: null }];
  const found = places.find((item) => item.overlay === scene);
  if (!(entry.placed ?? isPlaced)) return found ? { ...alert, places: places.filter((item) => item !== found) } : alert;
  const next = { overlay: scene, on: entry.on ?? (isPlaced ? on : true),
    place: hasPlace(entry) ? drafted(place, entry) : found?.place ?? null };
  return { ...alert, places: found ? places.map((item) => item === found ? next : item)
    : scene === MAIN_SCENE ? [next, ...places] : [...places, next] };
}

function applyWidget(before: WidgetView, scene: string, entry: WidgetDraft): WidgetView {
  const state = widgetInScene(before, scene);
  const isPlaced = entry.placed ?? state.place !== null;
  // Der Inhalt eines entfernten Widgets wird nicht gespeichert.
  const widget = isPlaced && entry.content ? withContent(before, entry.content) : before;
  const place = isPlaced ? drafted(state.place ?? DEFAULT_WIDGET_PLACE, entry) : null;
  const others = widget.places.filter((item) => item.overlay !== scene);
  const places = !place ? others
    : state.place ? widget.places.map((item) => item.overlay === scene ? { overlay: scene, place } : item)
      : scene === MAIN_SCENE ? [{ overlay: scene, place }, ...others] : [...others, { overlay: scene, place }];
  // Das Auge eines hinzugefügten Widgets hat noch niemand angefasst: an, soweit es geht.
  const isShown = entry.shown ?? (state.place ? state.shown : showBlockedText(widget) === null);
  const shownElsewhere = widget.shown_in.filter((key) => key !== scene);
  return { ...widget, places,
    // `place` ist der Platz in der ersten Szene, ohne einen dort der Standardplatz.
    place: scene === MAIN_SCENE ? place ?? DEFAULT_WIDGET_PLACE : widget.place,
    shown_in: isPlaced && isShown ? [...shownElsewhere, scene] : shownElsewhere };
}

/**
 * Der Körper der Anfrage; `null`, wenn nichts zu speichern ist. Gilt nur, wenn `conflictsOf` und `contentBlock` nichts
 * nennen: Strittiges und Ungültiges darf nicht hinaus.
 */
export function requestBody(draft: SceneDraft, saved: SceneData): SceneContent | null {
  const pruned = pruneDraft(draft, saved);
  if (isEmptyDraft(pruned)) return null;
  const { size, topfi } = pruned;
  const alerts = Object.values(pruned.alerts).filter(({ isResting }) => !isResting).map(sentItem);
  const widgets = Object.values(pruned.widgets).filter((entry) => !entry.isResting && isChange(entry)).map((entry) =>
    entry.placed && entry.shown === undefined ? { ...sentItem(entry), shown: "auto" as const } : sentItem(entry));
  return { ...(size ? { size } : {}), ...(alerts.length > 0 ? { alerts } : {}),
    ...(widgets.length > 0 ? { widgets } : {}), ...(topfi ? { topfi } : {}),
    ...(activePendingSceneRules(pruned).length > 0 ? { rules: activePendingSceneRules(pruned) } : {}) };
}

/** Von einem entfernten Element geht nur das Entfernen mit. */
function sentItem<T extends ElementDraft & { content?: ContentDraft }>(entry: T): Omit<T, "name" | "content"> | Pick<T, "id" | "record_id" | "placed"> {
  const { id, record_id, placed, content } = entry;
  if (placed === false) return { id, record_id, placed };
  const rest: Omit<T, "name" | "content"> & { name?: string; content?: unknown } = { ...entry };
  delete rest.name;
  delete rest.content;
  if ("copied" in rest) delete (rest as typeof rest & { copied?: true }).copied;
  return content ? { ...rest, ...contentRequest(content) } : rest;
}

/**
 * Alles, was sich an der Zeile ändert, das Wichtigste zuerst. Die Größe gehört zu keiner Zeile (`draft.size`). `draft` ist
 * schon abgeglichen (`pruneDraft`), einmal für alle Zeilen.
 */
export function rowChanges(draft: SceneDraft, saved: SceneData, target: ElementRef): RowChange[] {
  if (target.kind === "topfi") {
    const { topfi } = draft;
    return !topfi ? [] : [...(topfi.placed ? ["moved_here" as const] : []), ...(hasPlace(topfi) ? ["moved" as const] : [])];
  }
  const entry: AnyDraft | undefined = draft[listOf[target.kind]][target.record_id];
  if (!entry || entry.isResting) return [];
  if (entry.placed === false) return ["taken_out"];
  const content = entry.content && isContentChanged(entry.content) ? ["content" as const] : [];
  // Platz und Auge eines Hinzugefügten gehören zum Hinzufügen.
  if (entry.placed) return [entry.copied ? "copy" : "added", ...content];
  if (isTakenOutElsewhere(draft, saved, target)) return ["taken_out_elsewhere"];
  const eye = entry.on ?? entry.shown;
  return [...(hasPlace(entry) ? ["moved" as const] : []), ...content,
    ...(eye === undefined ? [] : [eye ? "switched_on" as const : "switched_off" as const])];
}
