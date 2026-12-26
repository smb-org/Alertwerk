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

/** A variant to put back. `seq` is the entry that removed it, `index` and the weight are those right before. */
export type InsertedVariant = RuleVariant & { seq: number; index: number };

/**
 * Puts variants back into a rule that was changed since. The entries are taken back one by one, the newest first, because
 * weight and place of a variant belong to the state right before its entry. In each step the variants of the entry get
 * their weight and the others shrink in proportion; nothing else changes. If there is no other, they grow to 100 together.
 *
 * A variant with the same actions as one that is in the rule before the first step is left out, whatever its weight. The
 * actions have to name the ids of today, because they are compared with those of the rule and written like that.
 */
export function insertVariants<R extends { choices: readonly RuleVariant[] }>(
  rule: R, variants: readonly InsertedVariant[]
): { ok: true; rule: Omit<R, "choices"> & { choices: RuleVariant[] } } | { ok: false; reason: "too_many" | "no_weight_left" } {
  const present = new Set(rule.choices.map((choice) => canonicalJson(choice.actions)));
  const missing = variants.filter(({ actions }) => !present.has(canonicalJson(actions)));
  if (missing.length > 0 && rule.choices.length + missing.length > RULE_VARIANT_LIMIT) return { ok: false, reason: "too_many" };

  let choices: RuleVariant[] = [...rule.choices];
  for (const seq of [...new Set(missing.map((variant) => variant.seq))].sort((a, b) => b - a)) {
    const step = missing.filter((variant) => variant.seq === seq).sort((a, b) => a.index - b.index);
    const oldWeights = step.map((variant) => variant.weight_pct);
    const inserted = oldWeights.reduce((sum, weight) => sum + weight, 0);
    const isEmpty = choices.length === 0;
    if (inserted > 100 || (inserted === 100 && !isEmpty)) return { ok: false, reason: "no_weight_left" };
    const weights = isEmpty ? scaleWeights(oldWeights, 100) : oldWeights;
    const rest = scaleWeights(choices.map((choice) => choice.weight_pct), 100 - inserted);
    choices = choices.map((choice, index) => ({ ...choice, weight_pct: rest[index]! }));
    for (const [position, { index, actions }] of step.entries()) {
      choices.splice(index, 0, { weight_pct: weights[position]!, actions });
    }
  }
  return { ok: true, rule: { ...rule, choices } };
}

/**
 * The versions from `variantVersions` that can still be put into the rule of today. If one version of a variant is in the
 * rule, the whole variant is there and none of its other versions is offered. Each variant of the rule stands for one
 * variant of the history, the one with the newest equal version. What `insertVariants` would leave out is not named.
 *
 * Limit: if the rule had two equal variants, and one of them got other actions and was removed after that, the one that is
 * still there counts as its old version. So the removed one is not offered.
 *
 * As for `insertVariants`, the actions have to name the ids of today.
 */
export function missingVariants<V extends { variant: number; seq: number; actions: readonly unknown[] }>(
  rule: { choices: readonly RuleVariant[] }, versions: readonly V[]
): V[] {
  const present = rule.choices.map((choice) => canonicalJson(choice.actions));
  const unclaimed = [...present];
  const restored = new Set<number>();
  for (const { variant, actions } of [...versions].sort((a, b) => b.seq - a.seq)) {
    const index = restored.has(variant) ? -1 : unclaimed.indexOf(canonicalJson(actions));
    if (index < 0) continue;
    unclaimed.splice(index, 1);
    restored.add(variant);
  }
  return versions.filter(({ variant, actions }) => !restored.has(variant) && !present.includes(canonicalJson(actions)));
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
   * Versions with the same number are versions of the same variant: only one of them can be put back, and none if one of
   * them is in the rule of today already, which `missingVariants` sorts out. Those with different numbers were in the rule
   * side by side.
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
 *
 * `today` is the rule the variants would be put into. What is in it is not gone, whatever its actions were before, so its
 * versions are left out. Pass the result through `missingVariants` too: it knows variants that are equal by chance.
 */
export function variantVersions(entries: readonly RuleChangeEntry[], alertRecordId: string,
  today?: Pick<RuleChangeEntry, "before" | "refs">): VariantVersion[] {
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
  const left = new Set<TrackedVariant>();
  if (today) {
    const print = actionsPrint(today.refs);
    const present = variantsWithAlert(today, alertRecordId).map(([index, actions]) => [index, print(actions)] as const);
    for (const variant of assignVariants(tracked, present, Number.MAX_SAFE_INTEGER).values()) left.add(variant);
  }
  return tracked.filter((variant) => variant.versions.size > 0 && !left.has(variant)).flatMap(({ versions }, variant) =>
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
    // All pairs are compared before any is taken, so a place does not win only because it comes first.
    const pairs = present.filter(([index]) => !assigned.has(index)).flatMap(([index, print]) =>
      [...free].filter((variant) => matchesPrint(variant, print))
        .map((variant) => ({ index, variant, distance: Math.abs(variant.index - index) })))
      .sort((a, b) => b.variant.seq - a.variant.seq || a.distance - b.distance);
    for (const { index, variant } of pairs) {
      if (assigned.has(index) || !free.delete(variant)) continue;
      assigned.set(index, variant);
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
function variantsWithAlert(entry: Pick<RuleChangeEntry, "before" | "refs">, alertRecordId: string): Array<[number, unknown[]]> {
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
