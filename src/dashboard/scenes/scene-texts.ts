/** Texte zu den Szenen. */
import { OVERLAY_NAME_MAX, OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN, type OverlayInfo } from "../../shared/overlays";
import { ApiError } from "../data/api";
import { channelError, sceneMessages } from "../sections/channel-errors";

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
    // Bei `PUT /alerts/places` kommt der Code am Feld (`alerts[i].doc`).
    if (fields.some(({ code }) => code === "document_too_large")) return sceneMessages.document_too_large;
    const key = `${fields[0]?.field ?? ""} ${fields[0]?.code ?? ""}`;
    if (Object.hasOwn(fieldTexts, key)) return fieldTexts[key]!;
  }
  return channelError(error);
}

/** „in Gaming“ für die Szene, die gerade zu sehen ist. */
export const inSceneText = (key: string, scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">> | undefined): string =>
  `in ${scenes?.find((scene) => scene.key === key)?.name ?? "dieser Szene"}`;

/** „in Gaming, IRL“; leer ohne Szene. */
export function sceneNamesText(keys: readonly string[], scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">>): string {
  if (keys.length === 0) return "";
  return `in ${keys.map((key) => scenes.find((scene) => scene.key === key)?.name ?? "gelöschte Szene").join(", ")}`;
}

/** Warnung in Galerie und Regel-Editor. */
export const ALERT_NOWHERE_TEXT = "In keiner Szene eingeschaltet, ist nirgends zu sehen";

/**
 * Meldung nach „An Inhalt anpassen“, wenn der Alert auch in weiteren Szenen an ist. `saved`: Der Rahmen ist schon
 * gespeichert; sonst ist er erst ein Entwurf im Alert-Editor.
 */
export function cropElsewhereText(further: readonly string[], scenes: Parameters<typeof sceneNamesText>[1] | undefined,
  { saved }: { saved: boolean }): string {
  const where = scenes ? sceneNamesText(further, scenes) : "in weiteren Szenen";
  const what = saved ? `${where.replace(/^in/u, "In")} hat der Alert jetzt` : `Nach dem Speichern hat der Alert ${where}`;
  return `Rahmen angepasst. ${what} eine andere Höhe: Prüfe dort den Platz.`;
}
