/** Was die rechte Spalte und die Zeilen über das Gewählte wissen müssen, ohne React. */
import type { WidgetView } from "../../shared/widgets";
import { eventLabels } from "../labels";
import { showBlockedText } from "../widgets/widget-texts";
import { widgetInScene } from "./scene-places";

/**
 * Warum sich ein Widget hier nicht zeigen lässt, und ob sein Schalter deshalb gesperrt ist. Ausschalten geht immer, ebenso
 * zurück zum gespeicherten Stand: Das schickt nichts. Der Grund gilt auch, wenn es erst im Entwurf an ist, denn so nimmt es der
 * Server nicht an; nicht, wenn es gespeichert schon an ist.
 */
export function widgetSwitch(widget: WidgetView, isOn: boolean, isSavedOn: boolean): { reason: string | null; isBlocked: boolean } {
  const reason = isOn && isSavedOn ? null : showBlockedText(widget);
  return { reason, isBlocked: !isOn && !isSavedOn && reason !== null };
}

/** Ob das Widget gespeichert in dieser Szene eingeblendet ist. */
export function isSavedShown(saved: readonly WidgetView[] | undefined, widget: Pick<WidgetView, "record_id">, sceneKey: string): boolean {
  return saved?.some((item) => item.record_id === widget.record_id && widgetInScene(item, sceneKey).shown) ?? false;
}

/** Die Regeln in Worten. „Raid: Raid“, eine Regel, die wie ihr Ereignis heißt, steht einmal da. */
export const ruleNamesText = (usedBy: ReadonlyArray<{ name: string }>): string => usedBy.map(({ name }) => {
  const [trigger, ...rest] = name.split(": ");
  return rest.join(": ") === trigger ? trigger : name;
}).join(", ");

/** „Alert · Raid“; ohne Regel nur „Alert“. Jeder Auslöser steht einmal da. */
export function alertKindText(usedBy: ReadonlyArray<{ name: string; event?: string }>): string {
  const triggers = [...new Set(usedBy.flatMap(({ event }) => event && Object.hasOwn(eventLabels, event) ? [eventLabels[event]!] : []))];
  return ["Alert", ...(triggers.length > 0 ? [triggers.join(", ")] : [])].join(" · ");
}
