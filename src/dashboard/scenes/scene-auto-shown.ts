/** Hinzugefügte Widgets, die der Server einblenden soll, wenn es geht: was davon an ist, mit dem Entwurf und danach. Reine Funktionen. */
import type { SceneContent, SceneContentResult } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";
import { ApiError } from "../data/api";
import { showBlockedText, widgetErrorText } from "../widgets/widget-texts";
import type { SceneData, SceneDraft } from "./scene-draft";
import { widgetInScene } from "./scene-places";
import { autoOffText, autoOnText } from "./scene-texts";

/** Je `record_id` eines hinzugefügten Widgets, dessen Auge niemand angefasst hat: ob es mit dem Entwurf an ist. */
export type AutoStates = Readonly<Record<string, { name: string; isOn: boolean; reason: string | null }>>;

/** `widgets` mit dem Entwurf darüber. */
export function autoStates({ scene, widgets: entries }: SceneDraft, widgets: readonly WidgetView[]): AutoStates {
  return Object.fromEntries(widgets.flatMap((widget) => {
    const entry = entries[widget.record_id];
    if (!entry?.placed || entry.shown !== undefined) return [];
    return [[widget.record_id, { name: widget.name, isOn: widgetInScene(widget, scene).shown, reason: showBlockedText(widget) }]];
  }));
}

/** Was sich daran geändert hat, in Worten; `null` ohne Wechsel. Was erst dazukam, hat nicht gewechselt. */
export function autoChangeText(before: AutoStates, now: AutoStates): string | null {
  const texts = Object.entries(now).filter(([id, { isOn }]) => before[id] !== undefined && before[id].isOn !== isOn)
    .map(([, { name, isOn, reason }]) => isOn ? autoOnText(name) : autoOffText(name, reason));
  return texts.length > 0 ? texts.join(" ") : null;
}

/** Was „Speichern“ hinzugefügt hat und der Server einblenden soll, wenn es geht; dazu seine Antwort, wenn eine kam. */
export interface AutoShown { scene: string; widgets: ReadonlyArray<{ record_id: string; name: string }>; result: SceneContentResult | null }

export const autoShownOf = (sent: SceneDraft, body: SceneContent): AutoShown => ({ scene: sent.scene, result: null,
  widgets: (body.widgets ?? []).filter(({ shown }) => shown === "auto")
    .map(({ record_id }) => ({ record_id, name: sent.widgets[record_id]!.name })) });

/**
 * Was davon in der Szene liegt und doch aus ist. Das sagt nur der geladene Stand: Bei einer Wiederholung liegt das Widget
 * schon hier, und die Antwort nennt es nicht mehr.
 */
export function notShownOf({ scene, widgets, result }: AutoShown, saved: SceneData): Array<{ name: string; reason: string | null }> {
  return widgets.flatMap(({ record_id }) => {
    const widget = saved.widgets?.find((item) => item.record_id === record_id);
    const state = widget && widgetInScene(widget, scene);
    if (!state?.place || state.shown) return [];
    const told = result?.not_shown.find((item) => item.record_id === record_id)?.reason;
    // Er kann im selben Zug geändert sein.
    return [{ name: widget!.name, reason: showBlockedText(widget!) ?? (told ? widgetErrorText(new ApiError(409, told), widget!.kind) : null) }];
  });
}
