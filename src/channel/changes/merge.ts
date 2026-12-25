import type { ChangeActor } from "../../shared/changes";
import { isRecord, parseJson } from "../helpers";
import { canonicalJson } from "./print";

/** As in `validateRule`. */
const RULE_VARIANT_LIMIT = 10;
const RESTORED_SUFFIX = " wiederhergestellt";

export interface RuleVariant { weight_pct: number; actions: readonly unknown[] }

/**
 * Whole numbers in the same proportion that add up to exactly `total`. What rounding leaves goes to the largest
 * remainders, on a tie to the earlier one. A weight of 0 stays 0, unless all are: then they are shared out evenly.
 */
export function scaleWeights(weights: readonly number[], total: number): number[] {
  const known = weights.map((weight) => Number.isSafeInteger(weight) && weight > 0 ? weight : 0);
  const shares = known.some((weight) => weight > 0) ? known : known.map(() => 1);
  const sum = shares.reduce((all, share) => all + share, 0);
  // Whole numbers throughout, so equal remainders are really equal.
  const result = shares.map((share) => Math.floor(share * total / sum));
  const order = shares.map((share, index) => ({ index, remainder: share * total % sum }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const left = total - result.reduce((all, share) => all + share, 0);
  for (const { index } of order.slice(0, left)) result[index]! += 1;
  return result;
}

/**
 * Puts variants back into a rule that was changed since. They keep their weight, those of today shrink in proportion;
 * nothing else changes. `index` is the place a variant had, as in `removed`. A variant the rule already has with equal
 * actions is left out, whatever its weight, but each one of the rule stands for only one of `variants`.
 *
 * The actions have to name the ids of today, because they are compared with those of the rule and written like that. If
 * the rule has no variant at all, the inserted ones grow to 100 together.
 */
export function insertVariants<R extends { choices: readonly RuleVariant[] }>(
  rule: R, variants: ReadonlyArray<RuleVariant & { index: number }>
): { ok: true; rule: Omit<R, "choices"> & { choices: RuleVariant[] } } | { ok: false; reason: "too_many" | "no_weight_left" } {
  const present = rule.choices.map((choice) => canonicalJson(choice.actions));
  const missing = variants.filter(({ actions }) => {
    const index = present.indexOf(canonicalJson(actions));
    if (index >= 0) present.splice(index, 1);
    return index < 0;
  }).sort((a, b) => a.index - b.index);
  if (missing.length === 0) return { ok: true, rule: { ...rule, choices: [...rule.choices] } };
  if (rule.choices.length + missing.length > RULE_VARIANT_LIMIT) return { ok: false, reason: "too_many" };

  const inserted = missing.reduce((sum, variant) => sum + variant.weight_pct, 0);
  const isEmpty = rule.choices.length === 0;
  if (inserted > 100 || (inserted === 100 && !isEmpty)) return { ok: false, reason: "no_weight_left" };
  const oldWeights = missing.map((variant) => variant.weight_pct);
  const weights = isEmpty ? scaleWeights(oldWeights, 100) : oldWeights;
  const rest = scaleWeights(rule.choices.map((choice) => choice.weight_pct), 100 - inserted);
  const choices: RuleVariant[] = rule.choices.map((choice, index) => ({ ...choice, weight_pct: rest[index]! }));
  for (const [position, { index, actions }] of missing.entries()) {
    choices.splice(index, 0, { weight_pct: weights[position]!, actions });
  }
  return { ok: true, rule: { ...rule, choices } };
}

/** One change of a rule, from `change_entry` and `change_element`. JSON is parsed; what is missing or broken may be null. */
export interface RuleChangeEntry {
  seq: number;
  at: number;
  actor: ChangeActor;
  /** The rule before the change, as `ElementState.row` has it. */
  before: Record<string, unknown> | null;
  refs: unknown;
  removed: unknown;
}

export interface VariantVersion {
  /**
   * Versions with the same number are versions of the same variant: only one of them can be put back. Those with different
   * numbers were in the rule side by side.
   */
  variant: number;
  /** The entry that removed this version or gave the variant other actions. */
  seq: number;
  at: number;
  actor: ChangeActor;
  /** Place and weight right before. */
  index: number;
  weight_pct: number;
  /** As stored: what their ids meant is in the `refs` of the entry. */
  actions: unknown[];
}

/** A variant while its history is followed. `index` and `seq` are where and when it was last seen. */
interface TrackedVariant { print: string; index: number; seq: number; versions: Map<string, Omit<VariantVersion, "variant">> }

/**
 * The versions of the variants with this alert that changes of one rule removed, by variant, then the newest first. Give
 * it all entries of the rule with `removed`, in any order.
 *
 * Another weight makes no other version; the last weight counts. Two variants that were in the rule at the same time are
 * never versions of each other. Otherwise a variant that turns up later continues the one that was gone last, the
 * nearest one if there are several, so that the user chooses instead of getting both.
 */
export function variantVersions(entries: readonly RuleChangeEntry[], alertRecordId: string): VariantVersion[] {
  const tracked: TrackedVariant[] = [];
  for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) {
    const print = actionsPrint(entry.refs);
    const removed = removedVariants(entry.removed, alertRecordId);
    // Without a readable state at least the removed ones are known to have been there together.
    const present = new Map(removed.map(({ index, actions }) => [index, print(actions)]));
    for (const [index, actions] of variantsWithAlert(entry, alertRecordId)) {
      if (!present.has(index)) present.set(index, print(actions));
    }
    const current = assignVariants(tracked, [...present].sort(([a], [b]) => a - b), entry.seq);
    for (const { index, weight_pct, actions } of removed) {
      const { versions } = current.get(index)!;
      const key = present.get(index)!;
      versions.delete(key); // So that it moves to the end, as the newest one.
      versions.set(key, { seq: entry.seq, at: entry.at, actor: entry.actor, index, weight_pct, actions });
    }
  }
  return tracked.filter(({ versions }) => versions.size > 0).flatMap(({ versions }, variant) =>
    [...versions.values()].reverse().map((version) => ({ variant, ...version })));
}

/** Finds the tracked variant for each one that was in the rule at `seq`, and adds those that are new. */
function assignVariants(tracked: TrackedVariant[], present: ReadonlyArray<readonly [number, string]>, seq: number):
  Map<number, TrackedVariant> {
  const assigned = new Map<number, TrackedVariant>();
  const free = new Set(tracked);
  const matches: ReadonlyArray<(variant: TrackedVariant, print: string) => boolean> = [
    (variant, print) => variant.print === print && !variant.versions.has(print), // Never left the rule.
    (variant, print) => variant.versions.has(print),
    () => true
  ];
  for (const matchesPrint of matches) {
    for (const [index, print] of present) {
      if (assigned.has(index)) continue;
      const nearest = [...free].filter((variant) => matchesPrint(variant, print))
        .sort((a, b) => b.seq - a.seq || Math.abs(a.index - index) - Math.abs(b.index - index))[0];
      if (!nearest) continue;
      free.delete(nearest);
      assigned.set(index, nearest);
    }
  }
  for (const [index, print] of present) {
    let variant = assigned.get(index);
    if (!variant) {
      variant = { print, index, seq, versions: new Map() };
      tracked.push(variant);
      assigned.set(index, variant);
    }
    Object.assign(variant, { print, index, seq });
  }
  return assigned;
}

function removedVariants(removed: unknown, alertRecordId: string): Array<{ index: number; weight_pct: number; actions: unknown[] }> {
  return (Array.isArray(removed) ? removed as unknown[] : []).flatMap((variant) =>
    isRecord(variant) && Number.isSafeInteger(variant.index) && Number.isSafeInteger(variant.weight_pct) &&
      Array.isArray(variant.actions) && Array.isArray(variant.alert_record_ids) && variant.alert_record_ids.includes(alertRecordId)
      ? [{ index: variant.index as number, weight_pct: variant.weight_pct as number, actions: variant.actions as unknown[] }] : []);
}

/** Place and actions of the variants that played this alert before the change. */
function variantsWithAlert(entry: RuleChangeEntry, alertRecordId: string): Array<[number, unknown[]]> {
  const ids = alertRecordIds(entry.refs);
  const choices = typeof entry.before?.choices === "string" ? parseJson(entry.before.choices) : null;
  return (Array.isArray(choices) ? choices as unknown[] : []).flatMap((choice, index): Array<[number, unknown[]]> => {
    if (!isRecord(choice) || !Array.isArray(choice.actions)) return [];
    const actions = choice.actions as unknown[];
    return actions.some((action) => isRecord(action) && action.type === "alert" && ids.get(action.alert_id) === alertRecordId)
      ? [[index, actions]] : [];
  });
}

/** Compares actions of different entries: an id can mean another alert later, so each alert counts by its `record_id`. */
function actionsPrint(refs: unknown): (actions: readonly unknown[]) => string {
  const ids = alertRecordIds(refs);
  const target = (id: unknown): unknown => ids.has(id) ? `record:${ids.get(id)!}` : id;
  return (actions) => canonicalJson(actions.map((action) => !isRecord(action) ? action
    : action.type === "alert" ? { ...action, alert_id: target(action.alert_id) }
      : action.type === "topfi" ? { ...action, fallback_alert_id: target(action.fallback_alert_id) } : action));
}

function alertRecordIds(refs: unknown): Map<unknown, string> {
  const alerts = isRecord(refs) && Array.isArray(refs.alerts) ? refs.alerts as unknown[] : [];
  return new Map(alerts.flatMap((alert): Array<[unknown, string]> =>
    isRecord(alert) && typeof alert.record_id === "string" ? [[alert.id, alert.record_id]] : []));
}

/**
 * The name itself if nobody has it, else with „ wiederhergestellt“, „ wiederhergestellt 2“ and so on. It is shortened to
 * keep `limit`, which counts like `length`, and never within a character, not even one of several code points.
 */
export function restoredName(name: string, isTaken: (name: string) => boolean, limit: number): string {
  if (!isTaken(name)) return name;
  for (let attempt = 1; ; attempt += 1) {
    const suffix = attempt === 1 ? RESTORED_SUFFIX : `${RESTORED_SUFFIX} ${String(attempt)}`;
    const candidate = `${shorten(name, limit - suffix.length)}${suffix}`.trimStart();
    if (!isTaken(candidate)) return candidate;
  }
}

function shorten(name: string, limit: number): string {
  let end = 0;
  for (const { index, segment } of new Intl.Segmenter("de", { granularity: "grapheme" }).segment(name)) {
    if (index + segment.length > limit) break;
    end = index + segment.length;
  }
  return name.slice(0, end).trimEnd();
}
