import type { KeptImport } from "../../shared/changes";
import { isCounterName } from "../../actions/counter";
import { parseJson } from "../helpers";
import type { ChangeContext } from "./context";
import { isCreation, isUntouchedSince, storedState, type HistoryContext, type HistoryElement } from "./history";
import { references } from "./repair";
import { readElementState, statePrint, type ElementState, type StoredListMember } from "./state";
import type { ImportedKind } from "./steps";

// What of an import is removed when it is taken back: everything it created that nobody changed since.

const IMPORTED_KINDS: readonly string[] = ["rule", "alert", "list", "counter"] satisfies ImportedKind[];

/** Something that a selected import created and that is to go with it. */
export interface ImportedElement {
  kind: ImportedKind;
  key: string;
  name: string;
  /** The id of today; null for a counter and for what is missing already. */
  id: number | null;
  /** The import, for a counter the last one that created it. */
  seq: number;
  /** All entries that are taken back with it. */
  seqs: number[];
  /** The name of the counter was reserved before the import. */
  wasReserved: boolean;
}

export type KeptElement = KeptImport & { seq: number };

export interface ImportedElements {
  /** Unchanged, by `kind:key`. */
  there: Map<string, ImportedElement>;
  /** Missing today, so it only must not come back. */
  gone: Map<string, ImportedElement>;
  changed: KeptElement[];
  /** The prints of today, also of what stays. */
  prints: Record<string, string>;
}

type Groups = Map<string, Map<string, HistoryElement[]>>;

/**
 * Sorts what the imports `created`, for each element the oldest first. Selected later changes of something that goes are
 * taken out of `groups`, because nothing is left of them. A counter also changed before the import is no new one: its import
 * joins its group and is taken back like any other change.
 */
export function separateImported(ctx: HistoryContext & Pick<ChangeContext, "readKv">, created: Groups, groups: Groups): ImportedElements {
  const result: ImportedElements = { there: new Map(), gone: new Map(), changed: [], prints: {} };
  for (const [kind, elements] of created) for (const [key, creations] of elements) {
    if (!IMPORTED_KINDS.includes(kind)) continue;
    const kinds = kind === "list" ? ["list", "list_members"] : [kind];
    const chosen = kinds.flatMap((name) => groups.get(name)?.get(key) ?? []);
    const [first, last] = [creations[0]!, creations.at(-1)!];
    const all = [...creations, ...chosen].sort((a, b) => a.seq - b.seq || a.id - b.id);
    if (chosen.some((change) => change.stateVersion !== null && change.seq < first.seq)) {
      groups.get(kind)!.set(key, all);
      continue;
    }
    const chain = all.filter((change) => change.stateVersion !== null || isCreation(change));
    const current = readElementState(ctx, kind as ImportedKind, key);
    const element: ImportedElement = { kind: kind as ImportedKind, key, name: current?.name ?? last.name,
      id: current && kind !== "counter" ? Number(current.row.id) : null, seq: last.seq,
      seqs: [...new Set(chain.map((change) => change.seq))], wasReserved: first.summary.was_reserved === true };
    const id = `${kind}:${key}`;
    if (current) {
      // What somebody did to the value of a counter is not in its print, but has an entry.
      result.prints[id] = kind !== "counter" ? current.print : `${current.print}@${String(ctx.sql.exec<{ seq: number | null }>(
        "SELECT MAX(seq) AS seq FROM change_element WHERE element_kind = 'counter' AND element_key = ?", key).one().seq)}`;
      const isUnchanged = kind === "list" ? isListUntouchedSince(ctx, chain, current) : isUntouchedSince(ctx, chain, current.print);
      if (!isUnchanged) {
        result.changed.push({ seq: last.seq, kind: element.kind, name: element.name, reason: "changed" });
        continue;
      }
    }
    (current ? result.there : result.gone).set(id, element);
    for (const name of kinds) groups.get(name)?.delete(key);
  }
  return result;
}

/**
 * `isUntouchedSince` for a list, whose members can have entries of their own. Each of those knows only some people, so all
 * changes are taken back one by one from the list of today.
 */
function isListUntouchedSince(ctx: HistoryContext, chain: readonly HistoryElement[], current: ElementState): boolean {
  let row: Record<string, unknown> | null = current.row;
  for (const change of [...chain].reverse()) {
    if (change.kind === "list") {
      if ((row && statePrint("list", row)) !== change.afterPrint) return false;
      if (isCreation(change)) {
        row = null;
        continue;
      }
    }
    const stored = storedState(ctx, change);
    if (!stored.ok) return false;
    if (change.kind === "list") {
      row = stored.row;
      continue;
    }
    if (!row) return false;
    const about = new Set(stored.row.user_ids as string[]);
    const members = row.members as StoredListMember[];
    const after = members.filter(([id]) => about.has(id));
    if (statePrint("list_members", { user_ids: [...about].sort(), members: after }) !== change.afterPrint) return false;
    row = { ...row, members: [...members.filter(([id]) => !about.has(id)), ...stored.row.members as StoredListMember[]]
      .sort(([a], [b]) => a < b ? -1 : 1) };
  }
  return true;
}

/** What a rule of today points to, as `kind:key`. */
export interface RuleNeeds { type: string; isFallback: boolean; needs: string[] }

/** All rules of today by `record_id`, read one by one because together they can be large. */
export function readRuleNeeds(ctx: Pick<ChangeContext, "sql" | "readKv">): Map<string, RuleNeeds> {
  const keys = ctx.sql.exec<{ key: string }>("SELECT record_id AS key FROM rule").toArray();
  return new Map(keys.map(({ key }) => {
    const { row, refs } = readElementState(ctx, "rule", key)!;
    const records = (kind: "alerts" | "lists"): string[] => references(refs, kind).map((record) => String(record.record_id));
    const counters = refs && "counters" in refs ? refs.counters : [];
    return [key, { type: String(row.event_type), isFallback: row.is_fallback === 1, needs: [...records("alerts").map((id) => `alert:${id}`),
      ...records("lists").map((id) => `list:${id}`), ...counters.map((name) => `counter:${name}`)] }];
  }));
}

/** The event types whose rule „Sonst“ one of these imports replaced. What another one of them created does not count. */
export function replacedFallbacks(ctx: HistoryContext, seqs: readonly number[], gone: ReadonlyMap<string, unknown>): Set<string> {
  return new Set(ctx.sql.exec<{ key: string; type: string }>(
    `SELECT element_key AS key, json_extract(before, '$.event_type') AS type FROM change_element
     WHERE seq IN (SELECT value FROM json_each(?)) AND element_kind = 'rule' AND after_print IS NULL
       AND CASE WHEN json_valid(before) THEN json_extract(before, '$.is_fallback') END = 1`, JSON.stringify(seqs)).toArray()
    .filter(({ key }) => !gone.has(`rule:${key}`)).map(({ type }) => type));
}

/** Nobody can use the name of a deleted counter by accident; only a counter that comes back lifts that. */
export function reserveCounterNames(ctx: Pick<ChangeContext, "readKv" | "writeKv">, names: readonly string[]): void {
  const stored = parseJson(ctx.readKv("counter_name_tombstones"));
  const all = new Set([...Array.isArray(stored) ? stored.filter(isCounterName) : [], ...names]);
  ctx.writeKv("counter_name_tombstones", JSON.stringify([...all].sort()));
}
