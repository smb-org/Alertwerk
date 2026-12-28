/**
 * Video der Person beim Abspielen (docs/designs/persoenliche-videos.md): Stand lesen, wählen, als gespielt merken.
 * Die Tabelle selbst und die Ziel-Ebene stehen in `src/shared/personal-media.ts`.
 */
import { personalMediaTarget, type PersonalMediaTarget } from "../shared/personal-media";
import type { AlertDocument, PersonalMediaPlan } from "../shared/types";
import { isRecord, parseJson } from "./helpers";
import type { MediaChoiceContext } from "./media-choice";

/** `kv`-Schlüssel: Paare `[user_id, media_id]`, zuletzt gespielte Person am Ende. */
const LAST_PLAYED_KEY = "personal_media_last";
const LAST_PLAYED_MAX = 500;

/** Warum trotz Treffer kein Video der Person läuft; steht in `render.personal_media_issue`. */
export type PersonalMediaIssue = "no_layer" | "no_video";

export interface PersonalVideo extends Record<string, string | number> { id: number; name: string }

export type PersonalMediaState = { issue: PersonalMediaIssue } | {
  issue: null;
  user_id: string;
  target: PersonalMediaTarget;
  /** Vorhandene Videos in der Reihenfolge der Zeile, mindestens eines. */
  videos: PersonalVideo[];
};

export type PersonalMediaPick = { issue: PersonalMediaIssue } | {
  issue: null;
  target: PersonalMediaTarget;
  video: PersonalVideo;
};

/**
 * Was für Person und Alert gerade gilt; `null` ohne `plan.personal_media` oder ohne lesbaren Alert. Liest nur und
 * wirft bei kaputten Daten nicht.
 */
export function readPersonalMediaState(sql: SqlStorage, plan: unknown, alertId: number | null): PersonalMediaState | null {
  const personal = isRecord(plan) ? plan.personal_media : null;
  if (!isRecord(personal) || typeof personal.user_id !== "string" || alertId === null) return null;
  const alert = sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", alertId).toArray()[0];
  if (!alert) return null;
  let target: PersonalMediaTarget | null;
  try { target = personalMediaTarget(JSON.parse(alert.doc) as AlertDocument); }
  catch { return null; }
  if (!target) return { issue: "no_layer" };
  const ids = Array.isArray(personal.media_ids) ? personal.media_ids.filter(Number.isSafeInteger) : [];
  const videos = sql.exec<PersonalVideo>(
    `SELECT media.id, media.name FROM json_each(?) AS entry JOIN media ON media.id = entry.value
     WHERE media.pending_deletion = 0 AND media.kind = 'video' ORDER BY entry.key`, JSON.stringify(ids)).toArray();
  return videos.length > 0 ? { issue: null, user_id: personal.user_id, target, videos } : { issue: "no_video" };
}

/**
 * Wählt das Video der Person: die Wahl eines früheren Versuchs, sonst den Vorschlag des Vorladens, sonst ein
 * zufälliges. Vorschlag und Zufall übergehen das zuletzt gespielte. Schreibt nichts, `chooseMedia` legt die Wahl ab.
 */
export function pickPersonalMedia(ctx: Pick<MediaChoiceContext, "sql" | "random">, plan: unknown,
  alertId: number | null): PersonalMediaPick | null {
  const state = readPersonalMediaState(ctx.sql, plan, alertId);
  if (!state || state.issue !== null) return state;
  const { target, videos } = state;
  const { choice, preload } = (plan as { personal_media: Partial<PersonalMediaPlan> }).personal_media;
  const bound = isRecord(choice) && choice.alert_id === alertId ? videos.find(({ id }) => id === choice.media_id) : undefined;
  if (bound) return { issue: null, target, video: bound };
  const fresh = freshPersonalVideos(ctx.sql, state.user_id, videos);
  const video = fresh.find(({ id }) => id === preload) ??
    fresh[Math.min(fresh.length - 1, Math.floor(ctx.random() * fresh.length))]!;
  return { issue: null, target, video };
}

/** Videos, die als nächstes laufen dürfen: alle außer dem zuletzt gespielten der Person, außer es ist das einzige. */
export function freshPersonalVideos(sql: SqlStorage, userId: string, videos: PersonalVideo[]): PersonalVideo[] {
  const lastId = readLastPlayed(sql).find(([id]) => id === userId)?.[1];
  const fresh = videos.filter(({ id }) => id !== lastId);
  return fresh.length > 0 ? fresh : videos;
}

/**
 * Merkt das Video als zuletzt gespielt, wenn `render` eines der Person nennt. Nur für die Zustellung, im selben
 * synchronen Abschnitt, der `render` schreibt: Dort steht `media_choice` nur, wenn die Szene die Ebene zeigt. Ein
 * Replay trägt kein `plan.personal_media` und ändert nichts.
 */
export function markPersonalMediaPlayed(sql: SqlStorage, plan: unknown, render: unknown): void {
  const personal = isRecord(plan) ? plan.personal_media : null;
  const played = isRecord(render) ? render.media_choice : null;
  if (!isRecord(personal) || typeof personal.user_id !== "string" || !isRecord(played) || played.personal !== true ||
      !Number.isSafeInteger(played.media_id)) return;
  const others = readLastPlayed(sql).filter(([id]) => id !== personal.user_id);
  sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    LAST_PLAYED_KEY, JSON.stringify([...others, [personal.user_id, played.media_id]].slice(-LAST_PLAYED_MAX)));
}

function readLastPlayed(sql: SqlStorage): Array<[userId: string, mediaId: number]> {
  const row = sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", LAST_PLAYED_KEY).toArray()[0];
  const pairs = parseJson(row?.value ?? null);
  return Array.isArray(pairs) ? pairs.filter((pair): pair is [string, number] => Array.isArray(pair) &&
    pair.length === 2 && typeof pair[0] === "string" && Number.isSafeInteger(pair[1])) : [];
}
