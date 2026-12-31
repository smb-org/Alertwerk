/** Texte zu den Szenen. */
import { OVERLAY_NAME_MAX, OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN, type OverlayInfo } from "../../shared/overlays";
import { ApiError } from "../data/api";
import { channelError, sceneMessages } from "../sections/channel-errors";
import { widgetErrorText } from "../widgets/widget-texts";
import { scenesOfAlert, type PlacedAlert } from "./scene-places";
import { isEmptyDraft, type Reconciled, type RemovedElement, type RowChange } from "./scene-draft";

const sizeText = `Breite und Höhe müssen zwischen ${String(OVERLAY_SIZE_MIN)} und ${String(OVERLAY_SIZE_MAX)} Pixeln liegen.`;

const fieldTexts: Record<string, string> = {
  "name text": `Gib einen Namen mit 1 bis ${String(OVERLAY_NAME_MAX)} Zeichen ein.`,
  "name duplicate": "Eine andere Szene heißt schon so.",
  "w range": sizeText,
  "h range": sizeText
};

/** Der Text zu einem abgelehnten Schreibweg der Szenen. */
export function sceneErrorText(error: unknown): string {
  if (error instanceof ApiError && error.code === "validation_failed") {
    const fields = error.data?.fields ?? [];
    // Der Code steht am Feld (`alerts[i].doc`).
    if (fields.some(({ code }) => code === "document_too_large")) return sceneMessages.document_too_large;
    const key = `${fields[0]?.field ?? ""} ${fields[0]?.code ?? ""}`;
    if (Object.hasOwn(fieldTexts, key)) return fieldTexts[key]!;
  }
  return channelError(error);
}

/** Warum eine Szene nicht gelöscht werden kann, solange Topfi in ihr liegt. */
export const TOPFI_BLOCKS_DELETE_TEXT = "Topfi liegt hier. Lege Topfi erst in eine andere Szene.";

/** „in Gaming“ für die Szene, die gerade zu sehen ist. */
export const inSceneText = (key: string, scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">> | undefined): string =>
  `in ${scenes?.find((scene) => scene.key === key)?.name ?? "dieser Szene"}`;

/** „in Gaming, IRL“; leer ohne Szene. */
export function sceneNamesText(keys: readonly string[], scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">>): string {
  if (keys.length === 0) return "";
  return `in ${keys.map((key) => scenes.find((scene) => scene.key === key)?.name ?? "gelöschte Szene").join(", ")}`;
}

/** Warnung, wo ein Alert steht, der nirgends spielt; `null`, wenn er irgendwo an ist. */
export function alertNowhereText(alert: PlacedAlert): string | null {
  if (scenesOfAlert(alert).length > 0) return null;
  return `${alert.places?.length ? "In keiner Szene eingeschaltet" : "Liegt in keiner Szene"}, ist nirgends zu sehen`;
}

/** Meldung nach „An Inhalt anpassen“ im Alert-Editor, wenn der Alert auch in weiteren Szenen an ist. */
export function cropElsewhereText(further: readonly string[], scenes: Parameters<typeof sceneNamesText>[1] | undefined): string {
  const where = scenes ? sceneNamesText(further, scenes) : "in weiteren Szenen";
  return `Rahmen angepasst. Nach dem Speichern hat der Alert ${where} eine andere Höhe: Prüfe dort den Platz.`;
}

const rowChangeTexts: Record<RowChange, string> = {
  switched_on: "wird eingeschaltet",
  switched_off: "wird ausgeschaltet",
  shown: "wird eingeblendet",
  hidden: "wird ausgeblendet",
  added: "kommt dazu",
  added_off: "kommt dazu, ausgeschaltet",
  added_shown: "kommt dazu, wird eingeblendet",
  taken_out: "wird herausgenommen",
  taken_out_elsewhere: "inzwischen herausgenommen",
  moved_on: "läuft hier, neuer Platz",
  moved_off: "aus, neuer Platz",
  moved_shown: "eingeblendet, neuer Platz",
  moved_hidden: "ausgeblendet, neuer Platz",
  moved: "neuer Platz"
};

/** Was sich an einer Zeile der Liste beim Speichern ändert. */
export const rowChangeText = (change: RowChange): string => rowChangeTexts[change];

const NOT_SAVED = "Nichts ist gespeichert.";

/** Zu Elementen, die aus dem Entwurf fallen, weil es sie nicht mehr gibt oder sie nicht mehr hier liegen. */
export const removedText = (removed: readonly RemovedElement[]): string => removed.map(({ name, reason }) =>
  reason === "gone" ? `„${name}“ gibt es nicht mehr.` : `„${name}“ liegt nicht mehr in dieser Szene.`).join(" ");

/** Zu Alerts, die nebenan herausgenommen wurden, während sie hier geändert sind. */
export const takenOutText = (names: readonly string[]): string =>
  `${names.map((name) => `„${name}“`).join(", ")} ${names.length === 1 ? "liegt" : "liegen"} nicht mehr in dieser Szene.`;

/** Nach dem Abgleich mit dem neu geladenen Stand, wenn der Server das Speichern abgelehnt hat. */
export function conflictText({ draft, removed, changed, takenOut }: Reconciled): string {
  if (takenOut.length > 0) {
    const others = `${removed.length > 0 ? `${removedText(removed)} ` : ""}${changed.length > 0 ? "Auch anderes wurde inzwischen geändert. " : ""}`;
    return `${takenOutText(takenOut)} ${others}${NOT_SAVED} Füge ${takenOut.length === 1 ? "ihn" : "sie"} wieder hinzu oder verwirf die Änderung.`;
  }
  const isDone = isEmptyDraft(draft);
  const only = changed.length === 1 && changed[0]!.kind !== "size" ? changed[0]! : null;
  if (removed.length > 0 && changed.length === 0) {
    return `${removedText(removed)} ${NOT_SAVED}${isDone ? "" : " Speichere noch einmal."}`;
  }
  const what = `${removed.length > 0 ? `${removedText(removed)} ` : ""}${only ? `„${only.name}“` : "Die Szene"} wurde inzwischen geändert.`;
  return `${what} ${NOT_SAVED}${isDone ? "" : ` Prüfe ${only ? "die Szene" : "sie"} und speichere noch einmal.`}`;
}

/** Codes, mit denen der Server das Einblenden eines Widgets ablehnt. */
const showRefused = new Set(["chat_unavailable", "widget_empty", "channel_suspended"]);

/**
 * Der Server hat das Speichern einer Szene aus eigenem Grund abgelehnt. `name` ist das Element, das er meint,
 * `widgetKind` seine Art, wenn es ein Widget ist.
 */
export function saveRefusedText(error: ApiError, name: string | undefined, widgetKind?: string): string {
  const { code, data } = error;
  if (code === "not_found") {
    return "Speichern geht mit dieser Version von Alertwerk nicht. Dein Entwurf bleibt hier, bis du die Seite neu lädst.";
  }
  if (code === "body_too_large") return `Das sind zu viele Änderungen auf einmal. ${NOT_SAVED}`;
  if (name === undefined) return sceneErrorText(error);
  if (data?.kind === "widget" && showRefused.has(code)) {
    // Einer fremden Seite kann nur die Adresse fehlen.
    const reason = code === "widget_empty" && widgetKind === "web_page" ? "Adresse fehlt." : widgetErrorText(error);
    return `„${name}“ lässt sich nicht einblenden: ${reason} ${NOT_SAVED}`;
  }
  return `„${name}“: ${sceneErrorText(error)} ${NOT_SAVED}`;
}
