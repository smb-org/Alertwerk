import type { ChangeActorKind, ChangePerson } from "../../shared/changes";
import type { ChangeContext } from "./context";

// The filters of `GET /changes` by person, time and name. No index of their own: the history is bounded by its retention.

const PERSON = /^(user|admin_token|system|unknown)(?::([0-9A-Za-z_-]{1,64}))?$/u;
export const CHANGE_SEARCH_LENGTH = 100;

export interface ListFilter { conditions: string[]; bindings: SqlStorageValue[] }

/**
 * The conditions on `change_entry` for `actor` (`user:<id>`, `admin_token`, `system`, `unknown`), `since` (milliseconds)
 * and `q` (part of an element's name). Null if one of them is not valid.
 */
export function listFilter(ctx: Pick<ChangeContext, "sql">, params: URLSearchParams): ListFilter | null {
  const filter: ListFilter = { conditions: [], bindings: [] };
  const actor = params.get("actor");
  if (actor !== null) {
    const match = PERSON.exec(actor);
    if (!match) return null;
    filter.conditions.push("actor_kind = ? AND actor_id IS ?");
    filter.bindings.push(match[1]!, match[2] ?? null);
  }
  const since = params.get("since");
  if (since !== null) {
    if (!/^[0-9]{1,15}$/u.test(since)) return null;
    filter.conditions.push("at >= ?");
    filter.bindings.push(Number(since));
  }
  const search = params.get("q");
  if (search !== null) {
    if (search.length === 0 || search.length > CHANGE_SEARCH_LENGTH) return null;
    // SQLite only folds ASCII, so the names are compared here: „ü“ also finds „Ü“.
    const needle = search.toLocaleLowerCase("de");
    const names = ctx.sql.exec<{ element_name: string }>("SELECT DISTINCT element_name FROM change_element").toArray()
      .map((row) => row.element_name).filter((name) => name.toLocaleLowerCase("de").includes(needle));
    filter.conditions.push(`EXISTS (SELECT 1 FROM change_element WHERE change_element.seq = change_entry.seq
      AND element_name IN (SELECT value FROM json_each(?)))`);
    filter.bindings.push(JSON.stringify(names));
  }
  return filter;
}

/** Everyone with an entry that has not expired, each with the login of the newest one. */
export function listPeople(ctx: Pick<ChangeContext, "sql">, now: number): ChangePerson[] {
  // With `MAX(at)` SQLite takes the other columns from that row.
  return ctx.sql.exec<{ actor_kind: string; actor_id: string | null; actor_login: string | null; at: number }>(
    `SELECT actor_kind, actor_id, actor_login, MAX(at) AS at FROM change_entry WHERE expires_at > ?
     GROUP BY actor_kind, actor_id`, now).toArray()
    .map((row) => ({ kind: row.actor_kind as ChangeActorKind, id: row.actor_id, login: row.actor_login }));
}
