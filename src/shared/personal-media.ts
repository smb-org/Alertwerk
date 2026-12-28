/**
 * Videos je Person: Die Tabelle einer Regel ist eine Bedingung mit dem Operator `personal_media`
 * (docs/designs/persoenliche-videos.md). In sich geschlossen, für Server und Dashboard.
 */
import { findMediaListLayer } from "./media-list";
import type { AlertDocument, ConditionOperator, RuleEventType, VideoLayer } from "./types";

export const PERSONAL_MEDIA_OP = "personal_media" satisfies ConditionOperator;
export const PERSONAL_MEDIA_RULE_TYPES: readonly RuleEventType[] = ["alertwerk.sub"];
export const PERSONAL_MEDIA_MAX_PEOPLE = 100;
export const PERSONAL_MEDIA_MAX_VIDEOS = 10;

export interface PersonalMediaPerson {
  user_id: string;
  login: string;
  display_name: string;
  media_ids: number[];
}

export interface PersonalMediaIssue { field: string; code: string }

/** Antwort von `GET /users/lookup`. `not_found` nennt die gefragten Namen (klein geschrieben) oder IDs. */
export type UserLookupResult = { users: Array<Omit<PersonalMediaPerson, "media_ids">>; not_found: string[] };

export interface PersonalMediaTarget {
  layer_id: string;
  /** `list`: Die Wahl ersetzt den Eintrag der Medienliste. `layer`: Sie ersetzt das Video der Ebene. */
  via: "list" | "layer";
}

export function isPersonalMediaCondition(condition: unknown): boolean {
  return isRecord(condition) && condition.op === PERSONAL_MEDIA_OP;
}

/** Zeilen der ersten Tabelle in `conditions`. Unlesbare Zeilen und IDs fallen weg, nichts wirft. */
export function readPersonalMedia(conditions: unknown): PersonalMediaPerson[] {
  if (!isRecord(conditions) || !Array.isArray(conditions.all)) return [];
  const table: unknown = conditions.all.find(isPersonalMediaCondition);
  if (!isRecord(table) || !isRecord(table.value) || !Array.isArray(table.value.people)) return [];
  return table.value.people.flatMap((row: unknown) => {
    if (!isRecord(row) || !isUserId(row.user_id)) return [];
    const ids: unknown[] = Array.isArray(row.media_ids) ? row.media_ids : [];
    return [{
      user_id: row.user_id,
      login: typeof row.login === "string" ? row.login : "",
      display_name: typeof row.display_name === "string" ? row.display_name : "",
      media_ids: [...new Set(ids.filter(isMediaId))]
    }];
  });
}

/** Prüft den Wert einer Tabelle; `path` zeigt auf den Wert. Gibt den ersten Fehler zurück. */
export function validatePersonalMedia(value: unknown, path: string): PersonalMediaIssue | null {
  const issue = (suffix: string, code: string): PersonalMediaIssue => ({ field: `${path}${suffix}`, code });
  if (!isRecord(value) || !Array.isArray(value.people)) return issue("", "value");
  const extra = Object.keys(value).find((key) => key !== "people");
  if (extra !== undefined) return issue(`.${extra}`, "unknown_key");
  const people: unknown[] = value.people;
  if (people.length > PERSONAL_MEDIA_MAX_PEOPLE) return issue(".people", "too_many");
  const seen = new Set<string>();
  for (const [index, row] of people.entries()) {
    const at = `.people[${index}]`;
    if (!isRecord(row)) return issue(at, "member");
    const unknown = Object.keys(row).find((key) => !["user_id", "login", "display_name", "media_ids"].includes(key));
    if (unknown !== undefined) return issue(`${at}.${unknown}`, "unknown_key");
    if (!isUserId(row.user_id)) return issue(`${at}.user_id`, "member");
    if (typeof row.login !== "string" || !/^[a-z0-9_]{1,25}$/iu.test(row.login)) return issue(`${at}.login`, "member");
    const name = row.display_name;
    if (typeof name !== "string" || name.trim().length === 0 || name.length > 50) {
      return issue(`${at}.display_name`, "member");
    }
    if (seen.has(row.user_id)) return issue(`${at}.user_id`, "duplicate");
    seen.add(row.user_id);
    const ids = row.media_ids;
    if (!Array.isArray(ids)) return issue(`${at}.media_ids`, "reference");
    if (ids.length > PERSONAL_MEDIA_MAX_VIDEOS) return issue(`${at}.media_ids`, "too_many");
    const invalid = ids.findIndex((id) => !isMediaId(id));
    if (invalid >= 0) return issue(`${at}.media_ids[${invalid}]`, "reference");
    if (new Set(ids).size !== ids.length) return issue(`${at}.media_ids`, "duplicate");
  }
  return null;
}

/** Was nur die Regel als Ganzes weiß: eine Tabelle je Regel, und nur in den Typen der Liste. */
export function validatePersonalMediaRule(conditions: readonly unknown[], eventType: RuleEventType,
  isLegacyFallback: boolean): PersonalMediaIssue[] {
  const indexes = conditions.flatMap((condition, index) => isPersonalMediaCondition(condition) ? [index] : []);
  const issues: PersonalMediaIssue[] = indexes.length > 1
    ? [{ field: "conditions.all", code: "multiple_personal_media" }] : [];
  if (isLegacyFallback || !PERSONAL_MEDIA_RULE_TYPES.includes(eventType)) {
    for (const index of indexes) {
      issues.push({ field: `conditions.all[${index}].op`, code: "personal_media_unsupported_type" });
    }
  }
  return issues;
}

/** Ebene, deren Video das der Person ersetzt; `null`, wenn der Alert dafür keine hat. */
export function personalMediaTarget(doc: AlertDocument): PersonalMediaTarget | null {
  const listLayer = findMediaListLayer(doc);
  if (listLayer) return listLayer.type === "video" ? { layer_id: listLayer.id, via: "list" } : null;
  const all = doc.layers.filter((layer): layer is VideoLayer => layer.type === "video");
  if (all.length === 0) return null;
  // Eine Ebene nur für gesperrte Personen fehlt in der normalen Szene und zählt deshalb erst, wenn es keine andere gibt.
  const normal = all.filter(({ states }) => Array.isArray(states) && states.includes("normal"));
  const videos = normal.length > 0 ? normal : all;
  // Höchstens eine Video-Ebene ist hörbar; sonst zählt die Fläche, bei Gleichstand das größere `z`.
  const layer = videos.find((video) => video.audio) ?? videos.reduce((best, video) => {
    const difference = video.w * video.h - best.w * best.h;
    return difference > 0 || (difference === 0 && video.z > best.z) ? video : best;
  });
  return { layer_id: layer.id, via: "layer" };
}

/** Kopie des Dokuments, in der nur das Video der Ebene `layerId` ein anderes ist. */
export function replaceLayerVideo(doc: AlertDocument, layerId: string, mediaId: number): AlertDocument {
  return {
    ...doc,
    layers: doc.layers.map((layer) => layer.id === layerId && layer.type === "video"
      ? { ...layer, media_id: mediaId } : layer)
  };
}

// Dieselben Formregeln wie `isTwitchId`, `isLogin` und `isDisplayName` (src/channel/helpers.ts).
function isUserId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value);
}

function isMediaId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
