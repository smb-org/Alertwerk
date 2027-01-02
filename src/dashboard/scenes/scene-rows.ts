/** Die Zeilen der Liste „In dieser Szene“: was dort steht, in welchem Zustand und was sich beim Speichern ändert. Ohne React. */
import type { WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { isSavedShown, widgetSwitch } from "./scene-chosen";
import { isContested, type Conflict } from "./scene-conflicts";
import { hasRestingContent, isContentInvalid, isTakenOutElsewhere, pruneDraft, removedHere, rowChanges, type ElementRef, type ItemRef, type SceneData, type SceneDraft } from "./scene-draft";
import { widgetTarget, type SceneTarget } from "./scene-geometry";
import { alertInScene, scenesOfAlert, widgetInScene, type PlacedAlert } from "./scene-places";
import { CONTENT_NOT_SAVED_TEXT, CONTESTED_TEXT, INVALID_CONTENT_TEXT, OFF_TEXT, ON_TEXT, PLAYS_HERE_TEXT, playsNowhereText, rowChangeText, TOPFI_STATE_TEXT,
  RULE_COMES_TEXT, UNSAVED_CHANGE_TEXT } from "./scene-texts";
import { pendingRuleForAlert } from "./scene-new-alert";

/** Welches Zeichen ein Element trägt. */
export type SceneIconKind = { type: "topfi" } | { type: "widget"; kind: string } | { type: "alert"; event?: string };

export interface SceneRow {
  target: SceneTarget;
  name: string;
  icon: SceneIconKind;
  /**
   * `removed`: hier entfernt, gespeichert liegt es noch da. `taken_out`: nebenan entfernt, aber hier geändert. Beides liegt mit
   * dem Entwurf nicht mehr in der Szene.
   */
  status: "here" | "removed" | "taken_out";
  isOn: boolean;
  /** Was sich beim Speichern ändert, das Wichtigste zuerst. */
  marks: readonly string[];
  /** Der Inhalt eines Widgets gilt so nicht. */
  invalid: string | null;
  /** Der Zustand in Worten; `null`, wenn `marks` ihn schon nennt. */
  state: string | null;
  /** Warum sich ein Widget hier nicht zeigen lässt, solange es nicht gespeichert schon an ist. */
  reason: string | null;
  /** Der Alert ist in keiner Szene an. */
  nowhere: string | null;
  /** Das gilt erst mit dem Entwurf. */
  isNewlyNowhere: boolean;
  alert?: EditorAlert;
  widget?: WidgetView;
}

export const alertIcon = ({ used_by: usedBy }: EditorAlert): SceneIconKind =>
  ({ type: "alert", event: (usedBy?.[0] as { event?: string } | undefined)?.event });

const playsNowhere = (alert: PlacedAlert): boolean => scenesOfAlert(alert).length === 0;

/** Ob er gespeichert irgendwo spielt und mit dem Entwurf nirgends mehr. */
function losesLastPlace(alert: EditorAlert, saved: readonly EditorAlert[] | undefined): boolean {
  const before = saved?.find(({ record_id }) => record_id === alert.record_id);
  return before !== undefined && !playsNowhere(before) && playsNowhere(alert);
}

/** Wie viele Alerts mit dem Entwurf ihren letzten eingeschalteten Platz verlieren. */
export const newlyNowhere = (alerts: readonly EditorAlert[], saved: readonly EditorAlert[] | undefined): number =>
  alerts.filter((alert) => losesLastPlace(alert, saved)).length;

/** `alerts` und `widgets` sind alle des Kanals, mit dem Entwurf darüber oder, mit `isPeeking`, wie gespeichert. */
export function sceneRows({ sceneKey, alerts, widgets, topfiScene, draft, saved, conflicts, isPeeking }: {
  sceneKey: string;
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  /** Die Szene, in der Topfi liegt. */
  topfiScene: string;
  draft: SceneDraft;
  saved: SceneData;
  conflicts: readonly Conflict[];
  /** Der gespeicherte Stand ist zu sehen: Vom Entwurf steht dann nichts da. */
  isPeeking: boolean;
}): SceneRow[] {
  const pruned = isPeeking ? draft : pruneDraft(draft, saved);
  const gone = isPeeking ? { alerts: [], widgets: [] } : removedHere(draft, saved);
  const removed = new Set([...gone.alerts, ...gone.widgets].map(({ record_id }) => record_id));
  const statusOf = (isHere: boolean, ref: ItemRef): SceneRow["status"] | null => isHere ? "here"
    : removed.has(ref.record_id) ? "removed" : !isPeeking && isTakenOutElsewhere(draft, saved, ref) ? "taken_out" : null;

  /** Was die Marken sagen und ob sie den Schalter schon nennen. */
  function changesOf(ref: ElementRef, isOn: boolean): { marks: string[]; saysState: boolean } {
    const changes = isPeeking ? [] : rowChanges(pruned, saved, ref);
    // „nebenan geändert“ steht für das, worum es geht.
    const marks = changes.filter((change) => !(change === "moved" && isContested(conflicts, ref, "place")) &&
      !(change === "content" && isContested(conflicts, ref, "content"))).map(rowChangeText);
    if (isContested(conflicts, ref)) marks.unshift(CONTESTED_TEXT);
    return { marks, saysState: changes.some((change) => change.startsWith("switched") || change.startsWith("taken") ||
      change === "moved_here" || (change === "added" && isOn)) };
  }

  const widgetRows = widgets.flatMap((widget): SceneRow[] => {
    const { place, shown } = widgetInScene(widget, sceneKey);
    const ref = { kind: "widget", record_id: widget.record_id } as const;
    const status = statusOf(place !== null, ref);
    if (!status) return [];
    const { marks, saysState } = changesOf(ref, shown);
    return [{ target: widgetTarget(widget), name: widget.name, icon: { type: "widget", kind: widget.kind }, status, isOn: shown, marks,
      invalid: !isPeeking && status === "here" && isContentInvalid(draft, widget.record_id) ? INVALID_CONTENT_TEXT : null,
      state: status === "taken_out" ? UNSAVED_CHANGE_TEXT
        : status === "removed" && hasRestingContent(draft, widget.record_id) ? CONTENT_NOT_SAVED_TEXT : saysState ? null : shown ? ON_TEXT : OFF_TEXT,
      reason: status === "here" ? widgetSwitch(widget, shown, isSavedShown(saved.widgets, widget, sceneKey)).reason : null, nowhere: null, isNewlyNowhere: false, widget }];
  });

  const topfi = changesOf({ kind: "topfi" }, true);
  const topfiRows: SceneRow[] = topfiScene !== sceneKey ? [] : [{ target: "topfi", name: "Topfi", icon: { type: "topfi" }, status: "here",
    isOn: true, marks: topfi.marks, invalid: null, state: topfi.marks.length > 0 ? null : TOPFI_STATE_TEXT, reason: null, nowhere: null, isNewlyNowhere: false }];

  const alertRows = alerts.flatMap((alert): SceneRow[] => {
    const { isPlaced, on } = alertInScene(alert, sceneKey);
    const ref = { kind: "alert", record_id: alert.record_id } as const;
    const status = statusOf(isPlaced, ref);
    if (!status) return [];
    const { marks, saysState } = changesOf(ref, on);
    const pendingRule = isPeeking ? undefined : pendingRuleForAlert(pruned, alert.record_id);
    const isNewlyNowhere = !isPeeking && losesLastPlace(alert, saved.alerts);
    return [{ target: alert.id, name: alert.name, icon: pendingRule ? { type: "alert", event: pendingRule.event_type } : alertIcon(alert), status, isOn: on, marks, invalid: null,
      state: status === "taken_out" ? UNSAVED_CHANGE_TEXT : saysState ? null
        : pendingRule && !pendingRule.isResting && marks.length === 0 ? RULE_COMES_TEXT : on ? PLAYS_HERE_TEXT : OFF_TEXT, reason: null,
      nowhere: status !== "taken_out" && playsNowhere(alert) ? playsNowhereText(isNewlyNowhere) : null, isNewlyNowhere, alert }];
  });
  return [...widgetRows, ...topfiRows, ...alertRows];
}

const words = ({ marks, invalid, state, reason, nowhere }: SceneRow): string[] =>
  [invalid, ...marks, state, reason, nowhere].filter((word) => word !== null);

/** Wie die Zeile für Vorleser heißt: alles, was sie zeigt, in Worten. */
export const rowLabel = (row: SceneRow, isMarked = false): string => [row.name, ...words(row), ...(isMarked ? ["gewählt"] : [])].join(", ");

/** Der volle Text unter dem Namen, von dem die Zeile nur den Anfang zeigt. */
export const rowTitle = (row: SceneRow): string => words(row).join(" · ");
