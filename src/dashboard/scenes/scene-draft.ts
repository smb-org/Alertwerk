/**
 * Der Entwurf einer Szene: was angefasst und noch nicht gespeichert ist. Reine Funktionen, die ihre Eingaben nie ändern.
 * `saved` ist immer der gespeicherte Stand, nie einer, über den schon ein Entwurf gelegt wurde.
 */
import type { OverlayInfo, SceneContent } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import { DEFAULT_WIDGET_PLACE, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { clampWidgetPlace } from "../widgets/widget-data";
import { clampSceneTopfi, type TopfiFrame } from "./scene-geometry";
import { alertInScene, MAIN_SCENE, sceneOfTopfi, widgetInScene } from "./scene-places";

export interface Change<T> { from: T; to: T }
/** Jedes Feld für sich; `from` ist der gespeicherte Wert beim ersten Anfassen. */
export type PlaceDraft = { [Field in keyof WidgetPlace]?: Change<number> };
/** `name` nennt das Element auch dann noch, wenn es gelöscht ist. */
interface ElementDraft extends PlaceDraft { id: number; record_id: string; name: string }
/** Ohne `placed` und nicht mehr in der Szene: nebenan herausgenommen. Was geändert war, bleibt stehen, bis jemand entscheidet. */
export interface AlertDraft extends ElementDraft { on?: boolean; placed?: boolean }
export interface WidgetDraft extends ElementDraft { shown?: boolean; placed?: boolean }

export interface SceneDraft {
  /** Schlüssel der Szene, zu der er gehört. */
  scene: string;
  size?: Change<CanvasSize>;
  /** Schlüssel ist `record_id`. */
  alerts: Readonly<Record<string, AlertDraft>>;
  widgets: Readonly<Record<string, WidgetDraft>>;
  topfi?: PlaceDraft;
}

/** Der gespeicherte Stand. Was noch nicht geladen ist, fehlt; der Entwurf dazu bleibt dann unberührt. */
export interface SceneData {
  alerts?: readonly EditorAlert[];
  widgets?: readonly WidgetView[];
  scenes?: readonly OverlayInfo[];
  /** Größe der ersten Szene. */
  mainSize?: CanvasSize;
  /** Topfis gespeicherter Platz (`scene_place`). */
  topfi?: TopfiFrame;
}

export type ElementRef = { kind: "alert" | "widget"; record_id: string } | { kind: "topfi" };
/**
 * Ein Element und sein gespeicherter Platz zu Beginn einer Geste oder Eingabe. Ein neuer Stand mittendrin ändert daran nichts.
 * `wasPlaced`, nur bei Alerts: ob er da gespeichert in der Szene lag.
 */
export interface HeldElement { scene: string; element: ElementRef; start: WidgetPlace; wasPlaced?: boolean }
export type RemovedElement = ElementRef & { name: string; reason: "gone" | "not_here" };
export type ChangedElement = (ElementRef & { name: string }) | { kind: "size" };
/** `takenOut`: Namen aus `takenOutAlerts`. */
export interface Reconciled { draft: SceneDraft; removed: RemovedElement[]; changed: ChangedElement[]; takenOut: string[] }

/** Was sich an einer Zeile der Liste beim Speichern ändert. `moved_…` nennt den Zustand, der dabei bleibt. */
export type RowChange = "switched_on" | "switched_off" | "shown" | "hidden" | "added" | "added_shown" | "added_off" | "taken_out" |
  "taken_out_elsewhere" |
  "moved_on" | "moved_off" | "moved_shown" | "moved_hidden" | "moved";

const FIELDS = ["x", "y", "sw"] as const;

/** Was die Zahlenfelder mit zwei Stellen nicht unterscheiden, ist gleich. */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.005 + 1e-9;
const sameSize = (a: CanvasSize, b: CanvasSize): boolean => a.w === b.w && a.h === b.h;

export const emptyDraft = (scene: string): SceneDraft => ({ scene, alerts: {}, widgets: {} });

export const isEmptyDraft = ({ size, alerts, widgets, topfi }: SceneDraft): boolean =>
  !size && !topfi && Object.keys(alerts).length === 0 && Object.keys(widgets).length === 0;

function savedSize(scene: string, { mainSize, scenes }: SceneData): CanvasSize | undefined {
  const found = scene === MAIN_SCENE ? mainSize : scenes?.find(({ key }) => key === scene);
  return found && { w: found.w, h: found.h };
}

const isTopfiElsewhere = (scene: string, { scenes }: SceneData): boolean =>
  scenes !== undefined && sceneOfTopfi(scenes) !== scene;

/** Der Platz, wie er mit dem Entwurf aussieht. */
function drafted(base: WidgetPlace, draft: PlaceDraft = {}): WidgetPlace {
  return { x: draft.x?.to ?? base.x, y: draft.y?.to ?? base.y, sw: draft.sw?.to ?? base.sw };
}

/** Trägt ein, was sich an `next` gegenüber dem Angezeigten unterscheidet. `start`: der gespeicherte Platz, von dem es ausging. */
function withPlace<T extends PlaceDraft>(entry: T, base: WidgetPlace, next: WidgetPlace, start = base): T {
  const shown = drafted(base, entry);
  const result = { ...entry };
  for (const field of FIELDS) {
    if (!near(shown[field], next[field])) result[field] = { from: entry[field]?.from ?? start[field], to: next[field] };
  }
  return result;
}

/** Topfi im Raster 1920 × 1080, in dem der Server ihn speichert, und ganz im Bild. */
function fitTopfi(frame: TopfiFrame): TopfiFrame {
  const snap = ({ x, y, sw }: TopfiFrame): TopfiFrame => ({ x: Math.round(x / 100 * 1920) / 1920 * 100,
    y: Math.round(y / 100 * 1080) / 1080 * 100, sw: Math.round(sw / 100 * 1920) / 1920 * 100 });
  return snap(clampSceneTopfi(snap(frame)));
}

/** Nimmt heraus, was dem gespeicherten Stand gleicht. Mit `refresh` wird ein überholtes `from` neu gesetzt. */
function sweepPlace<T extends PlaceDraft>(entry: T, base: WidgetPlace, refresh: boolean): { entry: T; isStale: boolean } {
  const result = { ...entry };
  let isStale = false;
  for (const field of FIELDS) {
    const change = result[field];
    if (!change) continue;
    if (near(base[field], change.to)) delete result[field];
    else if (refresh && base[field] !== change.from) {
      result[field] = { from: base[field], to: change.to };
      isStale = true;
    }
  }
  return { entry: result, isStale };
}

const hasPlace = (entry: PlaceDraft): boolean => FIELDS.some((field) => entry[field] !== undefined);

function sweep(draft: SceneDraft, saved: SceneData, refresh: boolean): Reconciled {
  const removed: RemovedElement[] = [];
  const changed: ChangedElement[] = [];
  // Aus dem Entwurf kopiert, damit die Reihenfolge der Schlüssel für den Vergleich am Ende bleibt.
  const result: SceneDraft = { ...draft };
  const alerts: Record<string, AlertDraft> = {};
  const widgets: Record<string, WidgetDraft> = {};

  if (draft.size) {
    const base = savedSize(draft.scene, saved);
    if (base && sameSize(base, draft.size.to)) delete result.size;
    else if (base) {
      const isStale = refresh && !sameSize(base, draft.size.from);
      if (isStale) changed.push({ kind: "size" });
      result.size = isStale ? { from: base, to: draft.size.to } : draft.size;
    }
  }

  for (const [record_id, entry] of Object.entries(draft.alerts)) {
    if (!saved.alerts) { alerts[record_id] = entry; continue; }
    const alert = saved.alerts.find((item) => item.record_id === record_id);
    if (!alert) {
      if (refresh) removed.push({ kind: "alert", record_id, name: entry.name, reason: "gone" });
      else alerts[record_id] = entry;
      continue;
    }
    const { isPlaced: isHere, on, place } = alertInScene(alert, draft.scene);
    if (!isHere && entry.placed === false) continue;
    if (!isHere && entry.placed === undefined) {
      alerts[record_id] = entry.id === alert.id ? entry : { ...entry, id: alert.id };
      continue;
    }
    const { entry: next, isStale } = sweepPlace(entry, place, refresh);
    // Zurückgeholt kann derselbe Datensatz eine andere Nummer haben.
    next.id = alert.id;
    if (next.placed === isHere) delete next.placed;
    // Solange er nicht gespeichert hier liegt, bleibt der Schalter stehen: Ihn kann nebenan jemand ausgeschaltet hinzufügen.
    if (isHere && next.on === on) delete next.on;
    if (isStale) changed.push({ kind: "alert", record_id, name: alert.name });
    if (next.placed !== undefined || next.on !== undefined || hasPlace(next)) alerts[record_id] = next;
  }

  for (const [record_id, entry] of Object.entries(draft.widgets)) {
    if (!saved.widgets) { widgets[record_id] = entry; continue; }
    const widget = saved.widgets.find((item) => item.record_id === record_id);
    const state = widget && widgetInScene(widget, draft.scene);
    const isHere = Boolean(state?.place);
    // Herausnehmen, was schon draußen ist: Das Ziel ist erreicht.
    if (widget && !isHere && entry.placed === false) continue;
    if (!widget || (!isHere && entry.placed !== true)) {
      if (refresh) removed.push({ kind: "widget", record_id, name: entry.name, reason: widget ? "not_here" : "gone" });
      else widgets[record_id] = entry;
      continue;
    }
    const { entry: next, isStale } = sweepPlace(entry, state!.place ?? DEFAULT_WIDGET_PLACE, refresh);
    next.id = widget.id;
    if (next.placed === isHere) delete next.placed;
    if (next.shown === state!.shown) delete next.shown;
    if (isStale) changed.push({ kind: "widget", record_id, name: widget.name });
    if (next.placed !== undefined || next.shown !== undefined || hasPlace(next)) widgets[record_id] = next;
  }

  if (draft.topfi) {
    if (refresh && isTopfiElsewhere(draft.scene, saved)) {
      removed.push({ kind: "topfi", name: "Topfi", reason: "not_here" });
      delete result.topfi;
    }
    if (result.topfi && saved.topfi && !isTopfiElsewhere(draft.scene, saved)) {
      const swept = sweepPlace(draft.topfi, saved.topfi, refresh);
      // Eigene Breite und fremde Höhe ergeben zusammen vielleicht keinen gültigen Platz. Was dafür weichen muss, hat
      // vielleicht niemand angefasst: erst, wenn der Server abgelehnt hat, und mit Meldung.
      const next = refresh ? withPlace(swept.entry, saved.topfi, fitTopfi(drafted(saved.topfi, swept.entry))) : swept.entry;
      const isMoved = FIELDS.some((field) => next[field]?.to !== swept.entry[field]?.to);
      if (swept.isStale || isMoved) changed.push({ kind: "topfi", name: "Topfi" });
      const settled = sweepPlace(next, saved.topfi, false).entry;
      if (hasPlace(settled)) result.topfi = settled;
      else delete result.topfi;
    }
  }

  result.alerts = alerts;
  result.widgets = widgets;
  return { draft: JSON.stringify(result) === JSON.stringify(draft) ? draft : result, removed, changed, takenOut: takenOutAlerts(result, saved) };
}

/** Ob ein Alert nebenan aus der Szene genommen wurde, während er hier geändert ist. Das Speichern lehnt der Server dann ab. */
export function isTakenOutElsewhere(draft: SceneDraft, saved: SceneData, recordId: string): boolean {
  const entry = draft.alerts[recordId];
  const alert = saved.alerts?.find(({ record_id }) => record_id === recordId);
  return entry !== undefined && entry.placed === undefined && alert !== undefined && !alertInScene(alert, draft.scene).isPlaced;
}

/** Die Namen aller Alerts, für die `isTakenOutElsewhere` gilt. */
export const takenOutAlerts = (draft: SceneDraft, saved: SceneData): string[] =>
  Object.values(draft.alerts).filter(({ record_id }) => isTakenOutElsewhere(draft, saved, record_id)).map(({ name }) => name);

/**
 * Lässt fallen, was dem gespeicherten Stand gleicht, und ergänzt nie etwas. Elemente, die es nicht mehr gibt, bleiben; sie
 * entfernt erst `reconcileDraft`. Ändert sich nichts, ist es derselbe Entwurf.
 */
export const pruneDraft = (draft: SceneDraft, saved: SceneData): SceneDraft => sweep(draft, saved, false).draft;

/** Der Abgleich nach einem abgelehnten Speichern, mit frisch geladenem Stand. Rückt auch Topfi ins Bild. */
export const reconcileDraft = (draft: SceneDraft, saved: SceneData): Reconciled => sweep(draft, saved, true);

/**
 * Nimmt nur heraus, was es nicht mehr gibt oder was nicht mehr hier liegt. Jedes `from` bleibt: Einen fremden Wert soll erst
 * das Speichern melden.
 */
export function dropRemoved(draft: SceneDraft, saved: SceneData): Pick<Reconciled, "draft" | "removed"> {
  const { removed } = reconcileDraft(draft, saved);
  if (removed.length === 0) return { draft, removed };
  const isLeft = (kind: "alert" | "widget") => ([record_id]: [string, unknown]): boolean =>
    !removed.some((item) => item.kind === kind && item.record_id === record_id);
  const result: SceneDraft = { ...draft, alerts: Object.fromEntries(Object.entries(draft.alerts).filter(isLeft("alert"))),
    widgets: Object.fromEntries(Object.entries(draft.widgets).filter(isLeft("widget"))) };
  if (removed.some(({ kind }) => kind === "topfi")) delete result.topfi;
  return { draft: result, removed };
}

/** Der Alert, sein Entwurf und sein Platz hier; `null`, wenn er mit dem Entwurf nicht in der Szene liegt. */
function alertHere(draft: SceneDraft, saved: SceneData, recordId: string) {
  const alert = saved.alerts?.find((item) => item.record_id === recordId);
  if (!alert) return null;
  const { id, record_id, name } = alert;
  const entry: AlertDraft = draft.alerts[record_id] ?? { id, record_id, name };
  const { isPlaced, place } = alertInScene(alert, draft.scene);
  return (entry.placed ?? isPlaced) ? { entry, base: place } : null;
}

/** Wie `alertHere` für einen Alert, den jemand nebenan mitten in einer Geste herausgenommen hat: Was sie ändert, geht nicht verloren. */
function caughtOut(draft: SceneDraft, saved: SceneData, recordId: string, start: WidgetPlace) {
  const alert = saved.alerts?.find((item) => item.record_id === recordId);
  if (!alert || draft.alerts[recordId]?.placed === false) return null;
  const { id, record_id, name } = alert;
  return { entry: draft.alerts[record_id] ?? { id, record_id, name }, base: start };
}

const withAlert = (draft: SceneDraft, saved: SceneData, entry: AlertDraft): SceneDraft =>
  pruneDraft({ ...draft, alerts: { ...draft.alerts, [entry.record_id]: entry } }, saved);

export function setAlertOn(draft: SceneDraft, saved: SceneData, recordId: string, on: boolean): SceneDraft {
  const here = alertHere(draft, saved, recordId);
  return here ? withAlert(draft, saved, { ...here.entry, on }) : draft;
}

/**
 * `true` legt einen Alert in die Szene, eingeschaltet an seinem Platz aus `frame`; `false` nimmt ihn heraus. Wurde er
 * nebenan herausgenommen, kommt er mit dem zurück, was hier geändert war, oder das wird vergessen.
 */
export function setAlertPlaced(draft: SceneDraft, saved: SceneData, recordId: string, placed: boolean): SceneDraft {
  const alert = saved.alerts?.find((item) => item.record_id === recordId);
  if (!alert) return draft;
  const { id, record_id, name } = alert;
  const isHere = alertInScene(alert, draft.scene).isPlaced;
  const entry = draft.alerts[record_id];
  const isTakenOut = isTakenOutElsewhere(draft, saved, record_id);
  if (!isTakenOut && (entry?.placed ?? isHere) === placed) return draft;
  if (placed === isHere) {
    const alerts = { ...draft.alerts };
    delete alerts[record_id];
    return pruneDraft({ ...draft, alerts }, saved);
  }
  const next: AlertDraft = { ...(isTakenOut ? entry! : { id, record_id, name }), placed };
  // Der Schalter geht mit, wie er angezeigt wird: Liegt der Alert inzwischen ausgeschaltet hier, ginge er sonst nicht an.
  if (placed) next.on ??= true;
  return withAlert(draft, saved, next);
}

/** Hält fest, wovon eine Geste ausgeht; `null`, wenn es das Element nicht gibt oder sein Platz nicht geladen ist. */
export function holdElement(scene: string, saved: SceneData, element: ElementRef): HeldElement | null {
  if (element.kind === "topfi") return saved.topfi ? { scene, element, start: saved.topfi } : null;
  if (element.kind === "alert") {
    const alert = saved.alerts?.find(({ record_id }) => record_id === element.record_id);
    if (!alert) return null;
    const { isPlaced, place } = alertInScene(alert, scene);
    return { scene, element, start: place, wasPlaced: isPlaced };
  }
  const widget = saved.widgets?.find(({ record_id }) => record_id === element.record_id);
  return widget ? { scene, element, start: widgetInScene(widget, scene).place ?? DEFAULT_WIDGET_PLACE } : null;
}

/** Trägt eine Geste ein. Gibt es das Element nicht mehr oder gehört es zu einer anderen Szene, bleibt der Entwurf, wie er ist. */
export function placeElement(draft: SceneDraft, saved: SceneData, { scene, element, start, wasPlaced }: HeldElement,
  patch: Partial<WidgetPlace>): SceneDraft {
  if (scene !== draft.scene) return draft;
  if (element.kind === "topfi") return placeTopfi(draft, saved, patch, start);
  if (element.kind === "alert") return placeAlert(draft, saved, element.record_id, patch, start, wasPlaced);
  return placeWidget(draft, saved, element.record_id, patch, start);
}

/**
 * `patch` nennt nur, was die Geste geändert hat; was schon so angezeigt wird, zählt nicht als angefasst. `start` ist der
 * gespeicherte Platz zu Beginn der Geste, ohne ihn der jetzige. Nur mit `wasPlaced` legt eine Geste den Eintrag für einen
 * inzwischen herausgenommenen Alert an.
 */
export function placeAlert(draft: SceneDraft, saved: SceneData, recordId: string, patch: Partial<WidgetPlace>,
  start?: WidgetPlace, wasPlaced = false): SceneDraft {
  const here = alertHere(draft, saved, recordId) ?? (start && wasPlaced ? caughtOut(draft, saved, recordId, start) : null);
  if (!here) return draft;
  const { entry, base } = here;
  return withAlert(draft, saved, withPlace(entry, base, clampWidgetPlace({ ...drafted(base, entry), ...patch }), start));
}

/** Das Widget, sein Entwurf und sein Platz hier; `null`, wenn es mit dem Entwurf nicht in der Szene liegt. */
function widgetHere(draft: SceneDraft, saved: SceneData, recordId: string) {
  const widget = saved.widgets?.find((item) => item.record_id === recordId);
  if (!widget) return null;
  const { id, record_id, name } = widget;
  const entry: WidgetDraft = draft.widgets[record_id] ?? { id, record_id, name };
  const { place } = widgetInScene(widget, draft.scene);
  return (entry.placed ?? place !== null) ? { entry, base: place ?? DEFAULT_WIDGET_PLACE } : null;
}

const withWidget = (draft: SceneDraft, saved: SceneData, entry: WidgetDraft): SceneDraft =>
  pruneDraft({ ...draft, widgets: { ...draft.widgets, [entry.record_id]: entry } }, saved);

export function setWidgetShown(draft: SceneDraft, saved: SceneData, recordId: string, shown: boolean): SceneDraft {
  const here = widgetHere(draft, saved, recordId);
  return here ? withWidget(draft, saved, { ...here.entry, shown }) : draft;
}

export function placeWidget(draft: SceneDraft, saved: SceneData, recordId: string, patch: Partial<WidgetPlace>,
  start?: WidgetPlace): SceneDraft {
  const here = widgetHere(draft, saved, recordId);
  if (!here) return draft;
  const { entry, base } = here;
  return withWidget(draft, saved, withPlace(entry, base, clampWidgetPlace({ ...drafted(base, entry), ...patch }), start));
}

/** `true` legt ein Widget in die Szene, ausgeblendet am Startplatz; `false` nimmt es heraus. */
export function setWidgetPlaced(draft: SceneDraft, saved: SceneData, recordId: string, placed: boolean): SceneDraft {
  const widget = saved.widgets?.find((item) => item.record_id === recordId);
  if (!widget) return draft;
  const { id, record_id, name } = widget;
  const isHere = widgetInScene(widget, draft.scene).place !== null;
  if ((draft.widgets[record_id]?.placed ?? isHere) === placed) return draft;
  // Hinzugefügtes wieder herauszunehmen oder Herausgenommenes zurückzuholen, lässt nichts übrig.
  if (placed === isHere) {
    const widgets = { ...draft.widgets };
    delete widgets[record_id];
    return pruneDraft({ ...draft, widgets }, saved);
  }
  return withWidget(draft, saved, { id, record_id, name, placed });
}

export function placeTopfi(draft: SceneDraft, saved: SceneData, patch: Partial<TopfiFrame>, start?: TopfiFrame): SceneDraft {
  if (!saved.topfi || isTopfiElsewhere(draft.scene, saved)) return draft;
  const entry = draft.topfi ?? {};
  const next = fitTopfi({ ...drafted(saved.topfi, entry), ...patch });
  return pruneDraft({ ...draft, topfi: withPlace(entry, saved.topfi, next, start) }, saved);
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
    return entry ? applyAlert(alert, scene, entry) : alert;
  });
  if (saved.widgets) result.widgets = saved.widgets.map((widget) => {
    const entry = widgets[widget.record_id];
    return entry ? applyWidget(widget, scene, entry) : widget;
  });
  if (topfi && saved.topfi && !isTopfiElsewhere(scene, saved)) result.topfi = drafted(saved.topfi, topfi);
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

function applyWidget(widget: WidgetView, scene: string, entry: WidgetDraft): WidgetView {
  const state = widgetInScene(widget, scene);
  const isPlaced = entry.placed ?? state.place !== null;
  const place = isPlaced ? drafted(state.place ?? DEFAULT_WIDGET_PLACE, entry) : null;
  const others = widget.places.filter((item) => item.overlay !== scene);
  const places = !place ? others
    : state.place ? widget.places.map((item) => item.overlay === scene ? { overlay: scene, place } : item)
      : scene === MAIN_SCENE ? [{ overlay: scene, place }, ...others] : [...others, { overlay: scene, place }];
  const shownElsewhere = widget.shown_in.filter((key) => key !== scene);
  return { ...widget, places,
    // `place` ist der Platz in der ersten Szene, ohne einen dort der Standardplatz.
    place: scene === MAIN_SCENE ? place ?? DEFAULT_WIDGET_PLACE : widget.place,
    shown_in: isPlaced && (entry.shown ?? state.shown) ? [...shownElsewhere, scene] : shownElsewhere };
}

/** Der Körper der Anfrage; `null`, wenn nichts zu speichern ist. */
export function requestBody(draft: SceneDraft, saved: SceneData): SceneContent | null {
  const pruned = pruneDraft(draft, saved);
  if (isEmptyDraft(pruned)) return null;
  const { size, topfi } = pruned;
  const alerts = Object.values(pruned.alerts).map(withoutName);
  const widgets = Object.values(pruned.widgets).map(withoutName);
  return { ...(size ? { size } : {}), ...(alerts.length > 0 ? { alerts } : {}),
    ...(widgets.length > 0 ? { widgets } : {}), ...(topfi ? { topfi } : {}) };
}

function withoutName<T extends { name: string }>(entry: T): Omit<T, "name"> {
  const rest: Omit<T, "name"> & { name?: string } = { ...entry };
  delete rest.name;
  return rest;
}

/** `null`, wenn sich an der Zeile nichts ändert. Die Größe gehört zu keiner Zeile (`draft.size`). */
export function rowChange(draft: SceneDraft, saved: SceneData, target: ElementRef): RowChange | null {
  const pruned = pruneDraft(draft, saved);
  if (target.kind === "topfi") return pruned.topfi ? "moved" : null;
  if (target.kind === "alert") {
    const entry = pruned.alerts[target.record_id];
    if (!entry) return null;
    if (entry.placed !== undefined) return !entry.placed ? "taken_out" : entry.on === false ? "added_off" : "added";
    const alert = saved.alerts?.find((item) => item.record_id === target.record_id);
    if (isTakenOutElsewhere(pruned, saved, target.record_id)) return "taken_out_elsewhere";
    if (entry.on !== undefined) return entry.on ? "switched_on" : "switched_off";
    return alert && alertInScene(alert, pruned.scene).on ? "moved_on" : "moved_off";
  }
  const entry = pruned.widgets[target.record_id];
  if (!entry) return null;
  if (entry.placed !== undefined) return !entry.placed ? "taken_out" : entry.shown ? "added_shown" : "added";
  if (entry.shown !== undefined) return entry.shown ? "shown" : "hidden";
  const widget = saved.widgets?.find((item) => item.record_id === target.record_id);
  return widget && widgetInScene(widget, pruned.scene).shown ? "moved_shown" : "moved_hidden";
}
