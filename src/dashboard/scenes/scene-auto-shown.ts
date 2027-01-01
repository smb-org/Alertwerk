/** Hinzugefügte Widgets, die der Server einblenden soll, wenn es geht. Reine Funktionen. */
import type { SceneContent, SceneContentResult } from "../../shared/overlays";
import { ApiError } from "../data/api";
import { showBlockedText, widgetErrorText } from "../widgets/widget-texts";
import type { SceneData, SceneDraft } from "./scene-draft";
import { widgetInScene } from "./scene-places";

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
  return widgets.flatMap(({ record_id, name }) => {
    const widget = saved.widgets?.find((item) => item.record_id === record_id);
    const state = widget && widgetInScene(widget, scene);
    if (!state?.place || state.shown) return [];
    const told = result?.not_shown.find((item) => item.record_id === record_id)?.reason;
    return [{ name, reason: showBlockedText(widget!) ?? (told ? widgetErrorText(new ApiError(409, told), widget!.kind) : null) }];
  });
}
