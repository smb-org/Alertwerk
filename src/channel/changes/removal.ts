import type { KeptImport } from "../../shared/changes";
import { isCounterName } from "../../actions/counter";
import { parseJson } from "../helpers";
import { readAddresses } from "../widgets/addresses";
import type { ChangeContext } from "./context";
import { hasOtherValue, importsInForce, isCreation, isUntouchedSince, storedState, type HistoryContext,
  type HistoryElement } from "./history";
import { references } from "./repair";
import { readElementState, statePrint, type ElementState, type StoredListMember } from "./state";
import type { ImportedKind } from "./steps";

// What of an import is removed when it is taken back: everything it created that nobody changed since.

const IMPORTED_KINDS: readonly string[] = ["rule", "alert", "list", "counter", "widget"] satisfies ImportedKind[];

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
  /** The selected changes after its creation. They go with it, but if it stays, they are taken back like any others. */
  changes: HistoryElement[];
  /** The creation, if it was a restore and not an import: then only „Sonst“ goes, for the one that comes back. */
  swapped?: HistoryElement;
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

/** Selected changes by kind and key, for each the oldest first. */
export type Groups = Map<string, Map<string, HistoryElement[]>>;

/**
 * Sorts what the imports `created`, for each element the oldest first. Selected later changes of something that goes are
 * taken out of `groups`, because nothing is left of them; `putBack` undoes that. A counter also changed before the import is
 * no new one: its import joins its group and is taken back like any other change. `seqs` are all selected entries.
 */
export function separateImported(ctx: HistoryContext, created: Groups, groups: Groups, seqs: readonly number[]): ImportedElements {
  const result: ImportedElements = { there: new Map(), gone: new Map(), changed: [], prints: {} };
  const inForce = created.has("counter") ? importsInForce(ctx, seqs) : [];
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
    const element: ImportedElement = { kind: kind as ImportedKind, key, name: current?.name ?? all.at(-1)!.name,
      changes: all.filter((change) => change !== first),
      id: current && kind !== "counter" ? Number(current.row.id) : null, seq: last.seq,
      seqs: [...new Set(chain.map((change) => change.seq))], wasReserved: first.summary.was_reserved === true };
    const id = `${kind}:${key}`;
    if (current) {
      // What somebody did to the value of a counter is not in its print, but has an entry.
      result.prints[id] = kind !== "counter" ? current.print : `${current.print}@${String(ctx.sql.exec<{ seq: number | null }>(
        "SELECT MAX(seq) AS seq FROM change_element WHERE element_kind = 'counter' AND element_key = ?", key).one().seq)}`;
      const isUnchanged = kind === "list" ? isListUntouchedSince(ctx, chain, current)
        : isUntouchedSince(ctx, chain, current.print) && !(kind === "counter" && hasOtherValue(ctx, first, chain, inForce)) &&
          // An import never brings an address and it is in no print, so one that is there was entered since.
          !(kind === "widget" && readAddresses(ctx).has(key));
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

/** Whether there is anything to take back but its creation. Another import that created the same counter has no state. */
export function hasSelectedState(element: ImportedElement): boolean {
  return element.changes.some((change) => change.stateVersion !== null);
}

/** The element stays after all, so what was selected of it is taken back on its own. */
export function putBack(groups: Groups, element: ImportedElement): void {
  if (!element.swapped && !hasSelectedState(element)) return;
  for (const change of [...element.swapped ? [element.swapped] : [], ...element.changes]) {
    const group = groups.get(change.kind) ?? new Map<string, HistoryElement[]>();
    groups.set(change.kind, group.set(change.key, [...group.get(change.key) ?? [], change]));
  }
}

/**
 * A selected restore can have put back a rule „Sonst“ for another one, which it removed. An event type has only one and
 * nobody can delete it, so taking that restore back swaps them again: the one of today joins `imported.there`, unless
 * somebody changed it since.
 */
export function separateSwapped(ctx: HistoryContext, groups: Groups, imported: ImportedElements): void {
  const rules = groups.get("rule") ?? new Map<string, HistoryElement[]>();
  const candidates = [...rules].filter(([, [first]]) => first!.action === "restore" && first!.stateVersion === null && first!.afterPrint !== null);
  for (const [key, all] of candidates) {
    const [first, ...changes] = all as [HistoryElement, ...HistoryElement[]];
    const current = readElementState(ctx, "rule", key);
    if (current?.row.is_fallback !== 1) continue;
    const chain = [first, ...changes.filter((change) => change.stateVersion !== null)];
    if (!isUntouchedSince(ctx, chain, current.print)) continue;
    const isReplaced = [...rules.values()].flat().some((change) => {
      if (change.seq !== first.seq || change.stateVersion === null || change.afterPrint !== null) return false;
      const stored = storedState(ctx, change);
      return stored.ok && stored.row.is_fallback === 1 && stored.row.event_type === current.row.event_type;
    });
    if (!isReplaced) continue;
    imported.prints[`rule:${key}`] = current.print;
    imported.there.set(`rule:${key}`, { kind: "rule", key, name: current.name, id: Number(current.row.id), seq: first.seq,
      seqs: [...new Set(chain.map((change) => change.seq))], wasReserved: false, changes, swapped: first });
    rules.delete(key);
  }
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
