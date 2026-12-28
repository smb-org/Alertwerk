/**
 * Sätze zur Tabelle „Video je Person“: was ein Alert mit dem Video der Person macht, welche Videos fehlen und wovor die
 * Regelzeile warnt. Ohne React. Die Hinweise zu Regeln darüber stehen in `gift-rules-ui.ts`.
 */
import { findMediaListLayer } from "../../shared/media-list";
import type { TrimSource } from "../../shared/media-trim";
import { personalMediaTarget, type PersonalMediaPerson } from "../../shared/personal-media";
import type { Rule, RuleAction } from "../../shared/types";
import { hasPersonalTable, personalPeople, personCountText, personLabel } from "./personal-media-draft";
import { isPlaybackAction } from "./rule-preview";
import type { AlertChoice } from "./rule-types";

export interface PersonalLibraryMedia extends TrimSource {
  name: string;
  /** Fehlt das Merkmal, hat der Server nicht geprüft; dann gilt die Datei als vorhanden. */
  file_missing?: boolean;
}

/** Stand der Mediathek nach Medien-ID. Solange er lädt oder nicht zu haben ist, steht überall `null` statt leerer Listen. */
export interface PersonalMediaLibrary {
  media: ReadonlyMap<number, PersonalLibraryMedia>;
  trash: ReadonlyMap<number, { name: string }>;
}

export type PersonalVideoState = "ok" | "file_missing" | "trashed" | "missing";

export interface PersonalRowState {
  /** Ein Eintrag je Video der Person, in ihrer Reihenfolge. `name` ist nur bei `missing` leer. */
  videos: Array<{ media_id: number; state: PersonalVideoState; name: string | null }>;
  /** Namen der Videos, die laufen können. */
  names: string[];
}

export interface PersonalAlertNote {
  kind: "target" | "no_target" | "muted" | "fixed_duration";
  text: string;
  /** Nur `no_target`: Das Video der Person kann in diesem Alert nicht laufen. */
  warning: boolean;
}

/** Hinweise mit festem Wortlaut; ob sie gelten, weiß die Stelle, an der sie stehen. */
export const PERSONAL_MEDIA_HINTS = {
  noAlert: "Diese Regel spielt keinen Alert. Die Videos laufen nicht.",
  topfi: "Übernimmt Topfi, läuft kein persönliches Video.",
  cooldown: "In der Pause läuft für diese Personen nichts, auch nicht die nächste Regel.",
  gifts: "Verschenkt eine dieser Personen Subs, läuft ihr Video."
} as const;

/** Zustand der Videos einer Person; `null`, solange der Stand der Mediathek fehlt. */
export function personalRowState(person: PersonalMediaPerson,
  library: PersonalMediaLibrary | null | undefined): PersonalRowState | null {
  if (!library) return null;
  const videos = person.media_ids.map((media_id): PersonalRowState["videos"][number] => {
    const media = library.media.get(media_id);
    if (media?.kind === "video") return { media_id, state: media.file_missing === true ? "file_missing" : "ok", name: media.name };
    const trashed = media ? undefined : library.trash.get(media_id);
    return trashed ? { media_id, state: "trashed", name: trashed.name } : { media_id, state: "missing", name: null };
  });
  return { videos, names: videos.flatMap(({ state, name }) => state === "ok" && name !== null ? [name] : []) };
}

/** Hinweise zu dem Alert einer Variante: erst das Ziel, dann Ton und Dauer. Ohne Ziel nur die Warnung, ohne `doc` nichts. */
export function personalAlertNotes(alert: AlertChoice | undefined,
  library: PersonalMediaLibrary | null | undefined): PersonalAlertNote[] {
  const doc = alert?.doc;
  if (!doc) return [];
  const noTarget = (reason: string): PersonalAlertNote[] => [{ kind: "no_target", warning: true,
    text: `${reason} Das Video der Person kann dort nicht laufen, der Alert spielt unverändert.` }];
  const target = personalMediaTarget(doc);
  const layer = doc.layers.find((item) => item.id === target?.layer_id);
  if (!target || layer?.type !== "video") {
    return noTarget(findMediaListLayer(doc)
      ? `Die Medienliste von „${alert.name}“ liegt auf einer Bild-Ebene.` : `„${alert.name}“ hat keine Video-Ebene.`);
  }
  // Der Server nimmt die Ebene trotzdem als Ziel; zu sehen ist sie dann nur bei gesperrten Personen.
  if (!Array.isArray(layer.states) || !layer.states.includes("normal")) {
    return noTarget(`Die Ebene „${layer.name}“ ist im normalen Alert nicht zu sehen.`);
  }
  const single = doc.layers.filter((item) => item.type === "video").length === 1;
  const mediaName = single ? library?.media.get(layer.media_id)?.name : undefined;
  const replaced = target.via === "list" ? `der Medienliste von „${alert.name}“`
    : mediaName ? `„${mediaName}“` : `des Videos der Ebene „${layer.name}“`;
  const notes: PersonalAlertNote[] = [{ kind: "target", warning: false, text: `Das Video der Person läuft statt ${replaced}.` }];
  if (!layer.audio) {
    notes.push({ kind: "muted", warning: false, text: `Die Ebene „${layer.name}“ ist stumm. Das Video der Person läuft ohne Ton.` });
  }
  if (doc.duration.mode === "fixed") {
    const seconds = (doc.duration.max_ms / 1_000).toLocaleString("de-DE", { maximumFractionDigits: 1 });
    notes.push({ kind: "fixed_duration", warning: false,
      text: `„${alert.name}“ läuft fest ${seconds} s. Längere Videos werden abgeschnitten.` });
  }
  return notes;
}

/** Der Alert einer Aktion, bei Topfi der Ersatz-Alert; `null`, wenn sie keinen spielt. */
export function playbackAlertId(action: RuleAction): number | null {
  if (action.type === "alert") return action.alert_id;
  return action.type === "topfi" ? action.fallback_alert_id : null;
}

export function playsAlert(rule: Rule): boolean {
  return playedAlertIds(rule).length > 0;
}

/**
 * Warnungen der Regelzeile, jede einmal: fehlende Videos, dann Alerts, in denen das Video nicht laufen kann. Eine Person
 * ganz ohne Video zählt mit, so kommt sie aus einem Import oder vom Zurückholen. Ob die Regel an ist, prüft der Aufrufer.
 */
export function personalRuleWarnings(rule: Rule, alerts: readonly AlertChoice[],
  library: PersonalMediaLibrary | null | undefined): string[] {
  if (!hasPersonalTable(rule)) return [];
  const affected = personalPeople(rule).filter((person) => {
    const state = personalRowState(person, library);
    return state !== null && (state.videos.length === 0 || state.videos.some((video) => video.state !== "ok"));
  });
  const missing = affected.length === 0 ? []
    : [`Bei ${affected.length === 1 ? personLabel(affected[0]!) : personCountText(affected.length)} fehlt ein Video.`];
  const noTarget = playedAlertIds(rule).flatMap((id) => personalAlertNotes(alerts.find((alert) => alert.id === id), library))
    .filter((note) => note.warning).map((note) => note.text);
  return [...new Set([...missing, ...noTarget])];
}

/**
 * Alerts aller Varianten, die laufen können, jeder einmal. Eine Aktion, die immer läuft, gilt für Varianten ohne eigene
 * Wiedergabe. Eine Variante mit 0 % läuft nie, wie in `previewOfRule`.
 */
function playedAlertIds(rule: Rule): number[] {
  const always = rule.always_actions.find(isPlaybackAction);
  const played = rule.choices.length === 0 ? [always]
    : rule.choices.filter((choice) => choice.weight_pct > 0).map((choice) => choice.actions.find(isPlaybackAction) ?? always);
  return [...new Set(played.flatMap((action) => action ? playbackAlertId(action) ?? [] : []))];
}
