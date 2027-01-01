/** Das Fenster „Hinzufügen“: was nicht in der Szene liegt, gefiltert, gesucht und geordnet. Reine Funktionen. */
import type { OverlayInfo } from "../../shared/overlays";
import { WIDGET_PLACE_LIMIT, widgetKindInfo, type WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { eventLabels } from "../labels";
import { widgetTarget, type SceneTarget } from "./scene-geometry";
import { alertInScene, scenesOfAlert, widgetInScene } from "./scene-places";
import { lockedText, notReadyText, peekingText, topfiAwayText, whereText, widgetFullText } from "./scene-texts";

export type AddFilter = "all" | "widgets" | "alerts";
export type AddGroup = "topfi" | "widgets" | "alerts";
export type AddIcon = { type: "topfi" } | { type: "widget"; kind: string } | { type: "alert"; event?: string };

export interface AddEntry {
  target: SceneTarget;
  group: AddGroup;
  name: string;
  /** Art oder Auslöser und wo es sonst liegt. */
  detail: string;
  icon: AddIcon;
  /** Warum es sich gerade nicht hinzufügen lässt. */
  blocked: string | null;
  /** Neben dem Namen, wonach die Suche findet. */
  terms: readonly string[];
}

export interface AddStock {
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

/** `alerts` und `widgets` sind alle des Kanals, mit dem Entwurf darüber. */
export function addStock({ sceneKey, scenes, alerts, widgets, topfiScene, blockedReason }: {
  sceneKey: string;
  scenes: readonly OverlayInfo[] | undefined;
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  /** Die Szene, in der Topfi mit dem Entwurf liegt. */
  topfiScene: string;
  blockedReason: (target: SceneTarget) => string | null;
}): AddStock {
  /** Erst, was nirgends liegt, dann nach Namen. */
  const order = <T extends { name: string }>(items: readonly T[], isNowhere: (item: T) => boolean): T[] =>
    [...items].sort((a, b) => Number(isNowhere(b)) - Number(isNowhere(a)) || a.name.localeCompare(b.name, "de"));

  const awayWidgets = widgets.filter((widget) => widgetInScene(widget, sceneKey).place === null);
  const awayAlerts = alerts.filter((alert) => !alertInScene(alert, sceneKey).isPlaced);
  const isTopfiAway = topfiScene !== sceneKey;
  const here = widgets.length - awayWidgets.length + alerts.length - awayAlerts.length + (isTopfiAway ? 0 : 1);

  const topfi: AddEntry[] = !isTopfiAway ? [] : [{ target: "topfi", group: "topfi", name: "Topfi", icon: { type: "topfi" },
    detail: topfiAwayText(scenes?.find(({ key }) => key === topfiScene)?.name), blocked: blockedReason("topfi"), terms: [] }];
  const widgetEntries = order(awayWidgets, ({ places }) => places.length === 0).map((widget): AddEntry => {
    const label = widgetKindInfo(widget.kind)?.label ?? "Widget";
    const target = widgetTarget(widget);
    return { target, group: "widgets", name: widget.name, icon: { type: "widget", kind: widget.kind },
      detail: `${label} · ${whereText(widget.places.map(({ overlay }) => overlay), scenes, "liegt in keiner Szene")}`,
      blocked: widget.places.length >= WIDGET_PLACE_LIMIT ? widgetFullText : blockedReason(target), terms: [label] };
  });
  const alertEntries = order(awayAlerts, ({ places }) => places?.length === 0).map((alert): AddEntry => {
    const event = (alert.used_by?.[0] as { event?: string } | undefined)?.event;
    const trigger = event ? eventLabels[event] ?? "Weiteres Ereignis" : "ohne Auslöser";
    // Wo er liegt, zählt nur, wenn er dort auch an ist: Sonst spielt er nirgends.
    const playsNowhere = scenesOfAlert(alert).length === 0;
    return { target: alert.id, group: "alerts", name: alert.name, icon: { type: "alert", event },
      detail: `Alert · ${trigger} · ${whereText(playsNowhere ? [] : (alert.places ?? []).map(({ overlay }) => overlay), scenes, "spielt nirgends")}`,
      blocked: blockedReason(alert.id), terms: ["Alert", trigger] };
  });
  return { entries: [...topfi, ...widgetEntries, ...alertEntries], here };
}

/** Was Filter und Suche davon übrig lassen, dazu je Filter die Zahl. Topfi steht nur unter „Alle“. */
export function addView({ entries }: AddStock, filter: AddFilter, query: string):
  { entries: readonly AddEntry[]; counts: Readonly<Record<AddFilter, number>> } {
  const needle = query.trim().toLocaleLowerCase("de");
  const found = entries.filter(({ name, terms }) => [name, ...terms].some((text) => text.toLocaleLowerCase("de").includes(needle)));
  const widgets = found.filter(({ group }) => group === "widgets");
  const alerts = found.filter(({ group }) => group === "alerts");
  return { entries: filter === "all" ? found : filter === "widgets" ? widgets : alerts,
    counts: { all: found.length, widgets: widgets.length, alerts: alerts.length } };
}
