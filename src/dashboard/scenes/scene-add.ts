/** Das Fenster „Hinzufügen“: was nicht in der Szene liegt, gefiltert, gesucht und geordnet. Reine Funktionen. */
import type { OverlayInfo } from "../../shared/overlays";
import { ALERT_LIMIT } from "../../shared/limits";
import { WIDGET_LIMIT, WIDGET_PLACE_LIMIT, widgetKindInfo, type WidgetKind, type WidgetView } from "../../shared/widgets";
import { ApiError, displayError, refusedCodes } from "../data/api";
import type { EditorAlert } from "../editor/preview";
import { eventLabels } from "../labels";
import { kindFullText, widgetErrorText, widgetLimitText } from "../widgets/widget-texts";
import { widgetTarget, type SceneTarget } from "./scene-geometry";
import { alertInScene, scenesOfAlert, widgetInScene } from "./scene-places";
import type { SceneIconKind } from "./scene-rows";
import { COPY_EXISTS_TEXT, COPY_GONE_TEXT, COPY_REVISION_TEXT, COPY_UNCLEAR_TEXT, CREATE_ALERT_UNCLEAR_TEXT, CREATE_UNCLEAR_TEXT,
  lockedText, newKindTexts, notReadyText, ONCE_FETCH_TEXT, ONCE_HERE_TEXT, peekingText, topfiAwayText, whereText, widgetFullText } from "./scene-texts";

export type AddFilter = "all" | "widgets" | "alerts";
type AddGroup = "topfi" | "widgets" | "alerts";
export type NewKind = WidgetKind | "alert";

/** Was sich anlegen lässt, in der Reihenfolge des Fensters. Als `Record`, damit keine Art vergessen wird. */
const newKinds = (Object.keys({ text_image: true, hot_words: true, web_page: true } satisfies Record<WidgetKind, true>) as WidgetKind[])
  .filter((kind) => widgetKindInfo(kind)!.available);

export interface CreateProblem {
  /** Keine oder keine brauchbare Antwort: Das Widget kann angelegt sein. */
  isUnclear: boolean;
  text: string;
  /** Fehler zu Alerts neben dem Namensfeld. */
  field?: "name";
}

/** Warum „Neu anlegen“ nichts geliefert hat. `isSent`: Die Anfrage zum Anlegen war schon unterwegs. */
export function createProblem(error: unknown, kind: string, isSent: boolean): CreateProblem {
  const isUnclear = isSent && (!(error instanceof ApiError) || (error.status >= 500 && !refusedCodes.has(error.code)));
  if (kind === "alert") {
    const field = error instanceof ApiError && (error.code === "alert_name_exists" ||
      error.data?.fields?.some(({ field: name }) => name === "name")) ? "name" : undefined;
    return { isUnclear, text: isUnclear ? CREATE_ALERT_UNCLEAR_TEXT : displayError(error), ...(field ? { field } : {}) };
  }
  return { isUnclear, text: isUnclear ? CREATE_UNCLEAR_TEXT : widgetErrorText(error, kind) };
}

/** Warum keine bekannte Kopie zurückkam. Bei unklarem Ausgang bleibt ihr Name für einen sicheren Versuch erhalten. */
export function copyProblem(error: unknown, isSent: boolean): CreateProblem {
  if (error instanceof ApiError && error.code === "revision_conflict") return { isUnclear: false, text: COPY_REVISION_TEXT };
  if (error instanceof ApiError && error.data?.fields?.some(({ field, code }) => field === "copy_of" && code === "not_found")) {
    return { isUnclear: false, text: COPY_GONE_TEXT };
  }
  if (error instanceof ApiError && error.data?.fields?.some(({ field, code }) => field === "name" && code === "duplicate")) {
    return { isUnclear: true, text: COPY_EXISTS_TEXT };
  }
  const isUnclear = isSent && (!(error instanceof ApiError) || (error.status >= 500 && !refusedCodes.has(error.code)));
  return { isUnclear, text: isUnclear ? COPY_UNCLEAR_TEXT : widgetErrorText(error) };
}

export interface AddEntry {
  target: SceneTarget;
  group: AddGroup;
  name: string;
  /** Art oder Auslöser und wo es sonst liegt. */
  detail: string;
  icon: SceneIconKind;
  /** Warum es sich gerade nicht hinzufügen lässt. */
  blocked: string | null;
  /** Bekannte Widget-Art in einer anderen Szene. */
  canCopy: boolean;
  /** Warum sich das Widget gerade nicht kopieren lässt. */
  copyBlocked: string | null;
  recordId?: string;
  /** Neben dem Namen, wonach die Suche findet. */
  terms: readonly string[];
}

/** Eine Art unter „Neu anlegen“. */
export interface AddKind {
  kind: NewKind;
  name: string;
  detail: string;
  blocked: string | null;
  /** Gibt es die Art nur einmal und liegt ihr Widget anderswo, holt der Eintrag dieses dazu. */
  existing: AddEntry | null;
}

export interface AddStock {
  /** Je Art, die sich anlegen lässt. */
  kinds: readonly AddKind[];
  /** In der Reihenfolge, in der das Fenster sie zeigt. */
  entries: readonly AddEntry[];
  /** So viel liegt mit dem Entwurf schon in der Szene. */
  here: number;
}

/** Warum der Editor gerade nichts annimmt. `isReady` schließt die Sperren mit ein. */
export function addBlockedReason({ isPeeking, isBusy, isReady }: {
  isPeeking: boolean; isBusy: boolean; isReady: (target: SceneTarget) => boolean;
}): (target: SceneTarget) => string | null {
  return (target) => isPeeking ? peekingText : isBusy ? lockedText : isReady(target) ? null : notReadyText;
}

/** Grenzen für beide Kopierwege und danach eine mögliche Sperre des Editors. */
export function widgetCopyBlockedReason(widget: WidgetView, widgets: readonly WidgetView[], blocked: string | null): string | null {
  const info = widgetKindInfo(widget.kind);
  const count = widgets.filter((item) => item.kind === widget.kind).length;
  return info && count >= info.max ? kindFullText(info) : widgets.length >= WIDGET_LIMIT ? widgetLimitText : blocked;
}

/** `alerts` und `widgets` sind alle des Kanals, mit dem Entwurf darüber. */
export function addStock({ sceneKey, scenes, alerts, widgets, topfiScene, blockedReason, copyBlockedReason }: {
  sceneKey: string;
  scenes: readonly OverlayInfo[] | undefined;
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  /** Die Szene, in der Topfi mit dem Entwurf liegt. */
  topfiScene: string;
  blockedReason: (target: SceneTarget) => string | null;
  copyBlockedReason?: (widget: WidgetView) => string | null;
}): AddStock {
  /** Erst, was nirgends liegt, dann nach Namen. */
  const order = <T extends { name: string }>(items: readonly T[], isNowhere: (item: T) => boolean): T[] =>
    [...items].sort((a, b) => Number(isNowhere(b)) - Number(isNowhere(a)) || a.name.localeCompare(b.name, "de"));

  const awayWidgets = widgets.filter((widget) => widgetInScene(widget, sceneKey).place === null);
  const awayAlerts = alerts.filter((alert) => !alertInScene(alert, sceneKey).isPlaced);
  const isTopfiAway = topfiScene !== sceneKey;
  const here = widgets.length - awayWidgets.length + alerts.length - awayAlerts.length + (isTopfiAway ? 0 : 1);

  const topfi: AddEntry[] = !isTopfiAway ? [] : [{ target: "topfi", group: "topfi", name: "Topfi", icon: { type: "topfi" },
    detail: topfiAwayText(scenes?.find(({ key }) => key === topfiScene)?.name), blocked: blockedReason("topfi"), canCopy: false, copyBlocked: null, terms: [] }];
  const widgetEntries = order(awayWidgets, ({ places }) => places.length === 0).map((widget): AddEntry => {
    const label = widgetKindInfo(widget.kind)?.label ?? "Widget";
    const target = widgetTarget(widget);
    const canCopy = (widget.kind === "text_image" || widget.kind === "web_page") && widget.places.length > 0;
    return { target, group: "widgets", name: widget.name, icon: { type: "widget", kind: widget.kind },
      detail: `${label} · ${whereText(widget.places.map(({ overlay }) => overlay), scenes, "liegt in keiner Szene")}`,
      blocked: widget.places.length >= WIDGET_PLACE_LIMIT ? widgetFullText : blockedReason(target), canCopy, recordId: widget.record_id,
      copyBlocked: canCopy ? widgetCopyBlockedReason(widget, widgets, copyBlockedReason?.(widget) ?? blockedReason(target)) : null, terms: [label] };
  });
  const alertEntries = order(awayAlerts, ({ places }) => places?.length === 0).map((alert): AddEntry => {
    const event = (alert.used_by?.[0] as { event?: string } | undefined)?.event;
    const trigger = event ? eventLabels[event] ?? "Weiteres Ereignis" : "ohne Auslöser";
    // Wo er liegt, zählt nur, wenn er dort auch an ist: Sonst spielt er nirgends.
    const playsNowhere = scenesOfAlert(alert).length === 0;
    return { target: alert.id, group: "alerts", name: alert.name, icon: { type: "alert", event },
      detail: `Alert · ${trigger} · ${whereText(playsNowhere ? [] : (alert.places ?? []).map(({ overlay }) => overlay), scenes, "spielt nirgends")}`,
      blocked: blockedReason(alert.id), canCopy: false, copyBlocked: null, terms: ["Alert", trigger] };
  });
  const alertKind: AddKind = { kind: "alert", name: "Alert", detail: "Mit Vorlage und Auslöser",
    blocked: alerts.length >= ALERT_LIMIT ? `${String(ALERT_LIMIT)} von ${String(ALERT_LIMIT)} Alerts angelegt` : blockedReason(0), existing: null };
  const kinds = [alertKind, ...newKinds.map((kind): AddKind => {
    const info = widgetKindInfo(kind)!;
    const count = widgets.filter((widget) => widget.kind === kind).length;
    const entry = { kind, name: info.label, detail: newKindTexts[kind], existing: null };
    if (info.max === 1 && count > 0) {
      const existing = widgetEntries.find(({ target }) => awayWidgets.some((widget) => widget.kind === kind && widgetTarget(widget) === target));
      return existing ? { ...entry, detail: ONCE_FETCH_TEXT, blocked: existing.blocked, existing } : { ...entry, blocked: ONCE_HERE_TEXT };
    }
    const full = count >= info.max ? kindFullText(info) : widgets.length >= WIDGET_LIMIT ? widgetLimitText : null;
    // Ein neues Widget ist so bereit wie jedes andere.
    return { ...entry, blocked: full ?? blockedReason(widgetTarget({ id: 0 })) };
  })];
  return { entries: [...topfi, ...widgetEntries, ...alertEntries], kinds, here };
}

/** Was Filter und Suche davon übrig lassen, dazu je Filter die Zahl. Topfi steht nur unter „Alle“, der Filter gilt nur links. */
export function addView({ entries, kinds }: AddStock, filter: AddFilter, query: string):
  { entries: readonly AddEntry[]; kinds: readonly AddKind[]; counts: Readonly<Record<AddFilter, number>> } {
  const needle = query.trim().toLocaleLowerCase("de");
  const finds = (texts: readonly string[]): boolean => texts.some((text) => text.toLocaleLowerCase("de").includes(needle));
  const found = entries.filter(({ name, terms }) => finds([name, ...terms]));
  const widgets = found.filter(({ group }) => group === "widgets");
  const alerts = found.filter(({ group }) => group === "alerts");
  return { entries: filter === "all" ? found : filter === "widgets" ? widgets : alerts,
    kinds: kinds.filter(({ kind, name, detail }) => finds([name, detail, kind === "alert" ? "Alert" : newKindTexts[kind], ...(kind === "alert" ? [] : ["Widget"])])),
    counts: { all: found.length, widgets: widgets.length, alerts: alerts.length } };
}
