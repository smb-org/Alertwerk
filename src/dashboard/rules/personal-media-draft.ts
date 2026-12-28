/**
 * Die Tabelle „Video je Person“ in einem Regelentwurf: lesen, ändern, prüfen. Ohne React. Jede Änderung ergibt einen
 * neuen Entwurf und fasst nur die Tabelle an; gibt es nichts zu ändern, kommt derselbe Entwurf zurück.
 */
import {
  isPersonalMediaCondition, PERSONAL_MEDIA_MAX_PEOPLE, PERSONAL_MEDIA_OP, PERSONAL_MEDIA_RULE_TYPES, readPersonalMedia,
  type PersonalMediaPerson
} from "../../shared/personal-media";
import type { Rule, RuleCondition } from "../../shared/types";
import { operatorLabels } from "../labels";

/** Der heutige Name einer Person, unter ihrer Twitch-ID abgelegt. */
export interface PersonName { login: string; display_name: string }

export type NewPersonIssue = { issue: "duplicate"; person: PersonalMediaPerson } | { issue: "full" };

export function personalPeople(rule: Rule): PersonalMediaPerson[] {
  return readPersonalMedia(rule.conditions);
}

export function hasPersonalTable(rule: Rule): boolean {
  return rule.conditions.all.some(isPersonalMediaCondition);
}

/** Ob die Regel eine Tabelle haben darf, also ob der Editor den Abschnitt zeigt. */
export function allowsPersonalTable(rule: Rule): boolean {
  return PERSONAL_MEDIA_RULE_TYPES.includes(rule.event_type) && !rule.is_fallback && rule.is_legacy_fallback !== true;
}

/** Ob keine weitere Bedingung mehr geht. Die Tabelle zählt mit. */
export function conditionLimitReached(rule: Rule): boolean {
  return rule.conditions.all.length >= (rule.event_type === "alertwerk.sub" ? 13 : 12);
}

/** Die Bedingungen ohne die Tabelle, jede mit ihrem Index in `conditions.all`. */
export function visibleConditions(rule: Rule): Array<{ condition: RuleCondition; index: number }> {
  return rule.conditions.all.flatMap((condition, index) => isPersonalMediaCondition(condition) ? [] : [{ condition, index }]);
}

export function personLabel(person: PersonalMediaPerson): string {
  return person.display_name.trim() || person.login || person.user_id;
}

/** Hängt eine leere Tabelle an, wenn die Regel eine haben darf, noch keine hat und Platz ist. */
export function addPersonalTable(rule: Rule): Rule {
  if (!allowsPersonalTable(rule) || hasPersonalTable(rule) || conditionLimitReached(rule)) return rule;
  return withConditions(rule, [...rule.conditions.all,
    { field: "twitch.user_id", op: PERSONAL_MEDIA_OP, value: { people: [] } }]);
}

/** Nimmt die Bedingung ganz weg: Danach greift die Regel nicht mehr nur für die Personen. Anbieten nur bei leerer Tabelle. */
export function removePersonalTable(rule: Rule): Rule {
  return hasPersonalTable(rule)
    ? withConditions(rule, rule.conditions.all.filter((condition) => !isPersonalMediaCondition(condition))) : rule;
}

/** Hängt die Person an. Ohne Tabelle, bei voller Tabelle oder wenn sie schon drinsteht, ändert sich nichts. */
export function addPerson(rule: Rule, person: PersonalMediaPerson): Rule {
  return checkNewPerson(rule, person) === null ? withPeople(rule, (rows) => [...rows, person]) : rule;
}

/** Nach der letzten Person bleibt die leere Tabelle stehen, sonst griffe die Regel plötzlich für alle. */
export function removePerson(rule: Rule, userId: string): Rule {
  return withPeople(rule, (rows) => rows.some(isRowOf(userId)) ? rows.filter((row) => !isRowOf(userId)(row)) : rows);
}

export function setPersonVideos(rule: Rule, userId: string, mediaIds: readonly number[]): Rule {
  const person = personalPeople(rule).find((item) => item.user_id === userId);
  const next = [...new Set(mediaIds)];
  if (!person || (next.length === person.media_ids.length && next.every((id, index) => id === person.media_ids[index]))) return rule;
  return withPeople(rule, (rows) => rows.map((row) => isRowOf(userId)(row) ? { ...row, media_ids: next } : row));
}

/** Setzt die heutigen Namen ein. IDs, die in `names` fehlen, behalten ihre gespeicherten. */
export function refreshPersonNames(rule: Rule, names: ReadonlyMap<string, PersonName>): Rule {
  return withPeople(rule, (rows) => {
    let changed = false;
    const next = rows.map((row) => {
      const name = isRecord(row) && typeof row.user_id === "string" ? names.get(row.user_id) : undefined;
      if (!isRecord(row) || !name || (row.login === name.login && row.display_name === name.display_name)) return row;
      changed = true;
      return { ...row, login: name.login, display_name: name.display_name };
    });
    return changed ? next : rows;
  });
}

/** Der Twitch-Name aus der Eingabe: ohne führendes `@` und Leerraum, klein geschrieben. `null` heißt ungültig. */
export function cleanLogin(input: string): string | null {
  const login = input.trim().replace(/^@+/u, "").trim().toLowerCase();
  return /^[a-z0-9_]{1,25}$/u.test(login) ? login : null;
}

/**
 * Was gegen eine neue Person spricht. Vor der Abfrage bei Twitch mit `login`, danach mit `user_id`: Dann zählt nur die
 * ID, denn ein gespeicherter Name kann inzwischen jemand anderem gehören.
 */
export function checkNewPerson(rule: Rule, wanted: { login: string } | { user_id: string }): NewPersonIssue | null {
  const people = personalPeople(rule);
  const person = people.find((item) => "user_id" in wanted
    ? item.user_id === wanted.user_id : item.login.toLowerCase() === wanted.login.toLowerCase());
  if (person) return { issue: "duplicate", person };
  return people.length >= PERSONAL_MEDIA_MAX_PEOPLE ? { issue: "full" } : null;
}

/** Eine Zeile ohne Video sperrt das Speichern, eine leere Tabelle nicht. */
export function personalTableSavable(rule: Rule): boolean {
  return personalPeople(rule).every((person) => person.media_ids.length > 0);
}

/** Der Warnsatz, wenn die gespeicherte Regel eine Tabelle hat und der Entwurf keine mehr. */
export function lostTableNote(stored: Rule | undefined, draft: Rule): string | null {
  if (!stored || !hasPersonalTable(stored) || hasPersonalTable(draft)) return null;
  return draft.conditions.all.length === 0
    ? "Ohne Tabelle greift diese Regel nach dem Speichern für alle Subs, nicht mehr nur für die eingetragenen Personen."
    : "Ohne Tabelle greift diese Regel nach dem Speichern für alle, auf die die übrigen Bedingungen passen.";
}

export function personCountText(count: number): string {
  return `${String(count)} ${count === 1 ? "Person" : "Personen"}`;
}

/** Die Tabelle als Bedingungssatz: nur die Zahl der Personen, weder Namen noch IDs. */
export function personalMediaSentence(count: number): string {
  return `${operatorLabels.personal_media!} (${personCountText(count)})`;
}

function withConditions(rule: Rule, all: RuleCondition[]): Rule {
  return { ...rule, conditions: { ...rule.conditions, all } };
}

/** Ändert die rohen Zeilen der Tabelle an ihrem Platz; unbekannte Schlüssel bleiben. Dieselbe Liste heißt: keine Änderung. */
function withPeople(rule: Rule, change: (rows: unknown[]) => unknown[]): Rule {
  const at = rule.conditions.all.findIndex(isPersonalMediaCondition);
  const table = rule.conditions.all[at];
  if (!table) return rule;
  const value = isRecord(table.value) ? table.value : {};
  const rows: unknown[] = Array.isArray(value.people) ? value.people : [];
  const people = change(rows);
  if (people === rows) return rule;
  return withConditions(rule, rule.conditions.all.map((condition, index) =>
    index === at ? { ...condition, value: { ...value, people } } : condition));
}

function isRowOf(userId: string): (row: unknown) => row is Record<string, unknown> {
  return (row): row is Record<string, unknown> => isRecord(row) && row.user_id === userId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
