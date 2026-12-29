/**
 * Die Tabelle „Video je Person“ zweier Stände des Verlaufs: vorher und nachher, nur für die geänderten Personen. Alte
 * Stände sind fremde Daten; was sich nicht vollständig lesen lässt, wird hier gar nicht verglichen.
 */
import { isPersonalMediaCondition, readPersonalMedia, type PersonalMediaPerson } from "../../shared/personal-media";
import type { ChangeState } from "../../shared/changes";
import { personLabel } from "../rules/personal-media-draft";

/** So viele Personen stehen mit Namen da. */
const SHOWN = 5;

/** Je Person eine Zeile. `others`: Auch die übrigen Bedingungen haben sich geändert. */
export interface PersonalMediaChange { before: string; after: string; others: boolean }

/** `people` ist `null` ohne Tabelle; `rest` sind die übrigen Bedingungen, zum Vergleichen. */
interface Side { people: PersonalMediaPerson[] | null; rest: string }

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const conditionsOf = (state: ChangeState | null): unknown[] | null =>
  record(state) && record(state.conditions) && Array.isArray(state.conditions.all) ? state.conditions.all : null;

export const stateHasTable = (state: ChangeState | null): boolean => conditionsOf(state)?.some(isPersonalMediaCondition) ?? false;

function read(state: ChangeState | null): Side | null {
  const all = conditionsOf(state);
  if (!all || !all.every(record)) return null;
  const rest = JSON.stringify(all.filter((condition) => !isPersonalMediaCondition(condition)));
  const table = all.find(isPersonalMediaCondition);
  if (!table) return { people: null, rest };
  const value = (table as Record<string, unknown>).value;
  const rows: unknown = record(value) ? value.people : null;
  if (!Array.isArray(rows) || !rows.every((row) => record(row) && Array.isArray(row.media_ids))) return null;
  const people = readPersonalMedia({ all: [table] });
  // Fiele eine Zeile still weg, sähe die Person wie entfernt aus.
  return people.length === rows.length ? { people, rest } : null;
}

/** `null`, wenn sich an der Tabelle nichts geändert hat oder ein Stand nicht lesbar ist. */
export function personalMediaChange(before: ChangeState | null, after: ChangeState | null,
  mediaNames: ReadonlyMap<number, string>): PersonalMediaChange | null {
  const old = read(before), now = read(after);
  if (!old || !now) return null;
  const byId = (side: Side) => new Map((side.people ?? []).map((person) => [person.user_id, person]));
  const [was, is] = [byId(old), byId(now)];
  const changed = [...new Set([...was.keys(), ...is.keys()])]
    .filter((id) => JSON.stringify(was.get(id)) !== JSON.stringify(is.get(id)));
  const others = old.rest !== now.rest;
  if (changed.length === 0) {
    if ((old.people === null) === (now.people === null)) return null;
    const presence = (side: Side) => side.people === null ? "keine Tabelle" : "Tabelle ohne Personen";
    return { before: presence(old), after: presence(now), others };
  }
  const video = (id: number) => mediaNames.get(id) ?? `Video Nr. ${String(id)}`;
  const side = (own: Map<string, PersonalMediaPerson>, other: Map<string, PersonalMediaPerson>): string => {
    const shown = changed.slice(0, SHOWN).map((id) => {
      const person = own.get(id);
      if (!person) return `${personLabel(other.get(id)!)}: nicht eingetragen`;
      return `${personLabel(person)}: ${person.media_ids.map(video).join(", ") || "kein Video"}`;
    }).join("\n");
    return changed.length > SHOWN ? `${shown}\nund ${String(changed.length - SHOWN)} weitere` : shown;
  };
  return { before: side(was, is), after: side(is, was), others };
}
