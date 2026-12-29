/**
 * Der Regeltest mit einer Person aus der Tabelle „Video je Person“: wer wählbar ist und was mitgeschickt wird. Ohne React.
 */
import type { PersonalMediaPerson } from "../../shared/personal-media";
import type { Rule } from "../../shared/types";
import { ApiError } from "../data/api";
import { personalPeople, personLabel } from "./personal-media-draft";

/** Die wählbaren Personen der Regel, die geprüft oder getestet wird. */
export function testPeople(rule: Rule | undefined): PersonalMediaPerson[] {
  return rule ? personalPeople(rule) : [];
}

/** Die gewählte Person, solange sie in der Tabelle steht, sonst die erste Zeile; ohne Zeilen keine. */
export function effectiveTestPerson(people: readonly PersonalMediaPerson[],
  chosenId: string | null): PersonalMediaPerson | null {
  return people.find((person) => person.user_id === chosenId) ?? people[0] ?? null;
}

/** Testwerte für „Würde die Regel greifen?“: Die Prüfung stellt nichts zu, deshalb geht die ID mit, damit die Tabelle trifft. */
export function personCheckFields(fields: Record<string, unknown>,
  person: PersonalMediaPerson | null): Record<string, unknown> {
  return person ? { ...fields, user_id: person.user_id, ...nameFields(person) } : fields;
}

/**
 * Testwerte und Zusatz im Rumpf für „In OBS abspielen“. Die echte ID steht nie in den Testwerten: Der Server nimmt sie nur als
 * `force_person_id` und gibt dem Ereignis eine künstliche.
 */
export function personSendTest(fields: Record<string, unknown>, person: PersonalMediaPerson | null):
  { fields: Record<string, unknown>; body: { force_person_id?: string } } {
  if (!person) return { fields, body: {} };
  const rest = Object.fromEntries(Object.entries(fields).filter(([key]) => key !== "user_id"));
  return { fields: { ...rest, ...nameFields(person) }, body: { force_person_id: person.user_id } };
}

/** Der Satz, wenn die gespeicherte Regel die Person nicht kennt; bei jedem anderen Fehler `null`. */
export function personTestError(error: unknown): string | null {
  const first = error instanceof ApiError ? error.data?.fields?.[0] : undefined;
  return first?.field === "force_person_id" && first.code === "not_in_table"
    ? "Diese Person steht nicht in der gespeicherten Tabelle. Speichere die Regel und teste erneut." : null;
}

function nameFields(person: PersonalMediaPerson): { user_login: string; user_name: string } {
  return { user_login: person.login, user_name: personLabel(person) };
}
