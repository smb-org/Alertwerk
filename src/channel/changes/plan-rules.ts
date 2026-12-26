import type { ChatSlotState, RelatedRule, RestoreElement, RestoreIssue, RestoreLastChange, RestoreRequest,
  RestoreRuleMode } from "../../shared/changes";
import { RULE_EVENT_TYPES, type RuleConditions, type RuleEventType } from "../../shared/types";
import { ruleNeedsRemote, validateRule } from "../../rules";
import { ruleCanHaveChatOutput } from "../../shared/chat-output";
import { parseJson } from "../helpers";
import { changesSince, isUntouchedSince, lastOtherChange, latestDeletion, printBefore, ruleLosses, storedState, type HistoryElement } from "./history";
import { validateRuleReferences } from "./lookup";
import { canonicalJson } from "./print";
import { chooseVersions, hadAlert, lostVariants, removedAlerts, withLostVariants, type LostVersion } from "./plan-variants";
import { connectRule, namedChoices, references } from "./repair";
import { readElementState, statePrint } from "./state";
import type { RestoreStep, RuleColumns, RuleStep } from "./steps";
import { IdSpace, limit, selected, type RestoreContext, type RestoreSelection, type TargetState } from "./target";
import type { StateRow } from "./upgrade";

const RULE_LIMIT = 100;
/** Event type of the rules that need a slot. */
const CHAT = "channel.chat.message";

/** A rule that will be written. `deletedAt` and `position` tell where a missing one was. */
interface PlannedRule {
  key: string;
  element: RestoreElement;
  op: "insert" | "update";
  id: number;
  columns: RuleColumns;
  needsSlot: boolean;
  source: number;
  position: number;
  deletedAt: number;
}

export interface PlannedRules { related: RelatedRule[]; steps: RestoreStep[]; needsChoice: boolean; usesChat: boolean }

type Decision = NonNullable<RestoreRequest["rules"]>[number];

/**
 * Plans the selected rules, those that lost variants with one of the returning alerts, and the order of the rules. It
 * asks `target` for everything a rule needs, so call it before the settings and before `finish`.
 */
export function planRules(ctx: RestoreContext, target: TargetState, selection: RestoreSelection,
  decisions: readonly Decision[], chat: ChatSlotState): PlannedRules {
  const result: PlannedRules = { related: [], steps: [], needsChoice: false, usesChat: false };
  const planned: PlannedRule[] = [];
  const returning = target.returningAlerts();
  const chosen = new Map(decisions.map((decision) => [decision.record_id, decision]));
  const rules = new Map(selected(selection, "rule"));
  const losses = groupBy(rules.size + returning.size > 0 ? ruleLosses(ctx) : [], (change) => change.key);
  if (returning.size > 0) {
    const concerned = [...losses].filter(([key, changes]) => !rules.has(key) && !target.isExcluded("rule", key) &&
      changes.some((change) => hadAlert(change, returning)));
    for (const [key] of concerned.sort(([, a], [, b]) => b.at(-1)!.id - a.at(-1)!.id)) rules.set(key, []);
  }
  for (const [key, changes] of rules) {
    const rule = planRule({ ctx, target, returning, chat, result }, key, changes, losses.get(key) ?? [], chosen.get(key));
    if (rule) planned.push(rule);
  }

  const present = ctx.sql.exec<{ event_type: string; count: number }>(
    "SELECT event_type, COUNT(*) AS count FROM rule GROUP BY event_type").toArray();
  for (const [type, all] of groupBy(planned, (rule) => rule.columns.event_type)) {
    refuseSecondFallback(ctx, type, all);
    limit(all.filter(isPossible), RULE_LIMIT - (present.find((row) => row.event_type === type)?.count ?? 0));
  }
  const written = planned.filter(isPossible);
  new IdSpace(ctx, "rule").assign(written.filter((rule) => rule.op === "insert"));
  result.steps.push(...written.map((rule): RuleStep => ({ kind: "rule", op: rule.op, key: rule.key, id: rule.id,
    source_seq: rule.source, columns: rule.columns, needs_chat_slot: rule.needsSlot })));
  result.steps.push(...planOrders(ctx, target, selection, written.filter((rule) => rule.op === "insert")));
  return result;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...groups.get(keyOf(item)) ?? [], item]);
  return groups;
}

function isPossible(rule: { element: RestoreElement }): boolean { return rule.element.status !== "impossible"; }

interface RulePlanning {
  ctx: RestoreContext;
  target: TargetState;
  returning: ReadonlySet<string>;
  chat: ChatSlotState;
  result: PlannedRules;
}

/**
 * One rule. `changes` are its selected elements, `losses` all its changes that removed something. Its base is the rule of
 * today or, if it is missing, the state it was deleted with; taking the changes back starts from there.
 */
function planRule(planning: RulePlanning, key: string, changes: readonly HistoryElement[], losses: readonly HistoryElement[],
  decision: Decision | undefined): PlannedRule | null {
  const { ctx, target, returning, result } = planning;
  const stateful = changes.filter((change) => change.stateVersion !== null);
  if (changes.length > 0 && stateful.length === 0) return target.refuse(changes, "not_restorable");
  const current = readElementState(ctx, "rule", key);
  // Without its deletion the last selected change is all that is known of a missing rule.
  const deletion = current ? null : latestDeletion(ctx, "rule", key) ?? stateful.at(-1) ?? null;
  target.prints[`rule:${key}`] = current?.print ?? null;
  if (!current && !deletion) return null;

  const base = current ? { ok: true as const, row: current.row } : storedState(ctx, deletion!);
  if (!base.ok) return changes.length > 0 ? target.refuse(changes, base.issue) : null;
  const baseRefs: unknown = current ? current.refs : deletion!.refs;
  const basePrint = current ? current.print : printBefore(ctx, deletion!);

  // What the rule and its alert were deleted with together is its state then; older removals are no part of that.
  const together = deletion ? deletedWith(ctx, returning, deletion.seq) : new Set<string>();
  const concerned = new Set([...returning].filter((alert) => !together.has(alert)));
  const selectedIds = new Set(stateful.map((change) => change.id));
  const found = losses.filter((change) => change.afterPrint !== null && !selectedIds.has(change.id) &&
    removedAlerts(change).some((alert) => concerned.has(alert)));
  const taken = [...stateful, ...found].filter((change) => change.id !== deletion?.id).sort((a, b) => a.seq - b.seq);
  const isSelected = stateful.length > 0;
  const isGone = !current && !isSelected;
  if (!isSelected && taken.length === 0 && !isGone) return null;

  const isUntouched = isUntouchedSince(ctx, taken, basePrint);
  // Taking a change back as a whole would also bring variants whose alerts nobody asked for.
  const bringsOthers = taken.some((change) => removedAlerts(change).some((alert) => !returning.has(alert) &&
    (selectedIds.has(change.id) ? target.isExcluded("alert", alert) : !hasAlertToday(ctx, alert))));
  const isPlain = isUntouched && !bringsOthers;

  const choices = namedChoices(base.row, baseRefs);
  const ownAlerts = stateful.filter((change) => change.id !== deletion?.id).flatMap(removedAlerts);
  const wanted = new Set([...concerned, ...ownAlerts].filter((alert) => target.canProvideAlert(alert)));
  const history = taken.length === 0 ? [] : losses.filter((change) => change.afterPrint !== null)
    .map((change) => ({ change, before: rowBefore(planning, change) }));
  const lost = lostVariants(choices, history, wanted);
  const groups = lost.groups.filter((group) => concerned.has(group[0]!.alert) ||
    group.some((version) => stateful.some((change) => change.seq === version.seq)));
  const versions = chooseVersions(groups, decision?.versions ?? []);
  const inserted = withLostVariants(choices, versions.map((version, index) => version ?? groups[index]![0]!), lost.fallbacks);
  const hasLost = groups.length > 0 || lost.fallbacks.length > 0;
  const canInsert = hasLost && inserted !== null && !isPlain;
  // Everything is back already, and nobody asked for more.
  if (!isSelected && !isGone && !hasLost && !isUntouched) return null;

  const modes: RestoreRuleMode[] = [...(canInsert ? ["insert" as const] : []), "replace", "skip"];
  const preselected: RestoreRuleMode | null = isGone ? "skip" : isPlain ? "replace" : canInsert ? "insert"
    : isUntouched && !hasLost ? "skip" : null;
  const isRelated = found.length > 0 || isGone || !isPlain;
  // A choice that is no longer offered has to be made again.
  const mode = !isRelated || !decision ? preselected : modes.includes(decision.mode) ? decision.mode : null;
  const isOpen = mode === null || (mode === "insert" && versions.includes(undefined));

  const related: RelatedRule | null = !isRelated ? null : {
    record_id: key, name: String(base.row.name), state: isGone ? "deleted" : isUntouched ? "unchanged" : "changed",
    ...lastChange(planning, isGone ? deletion! : null, isUntouched, taken),
    selected: mode !== "skip", modes, mode,
    variants: groups.flatMap((group, variant) => group.map((version) => ({ seq: version.seq, index: version.index, variant,
      weight_pct: version.weight_pct, actions: version.actions, alert_name: target.alertName(version.alert) ?? "",
      actor: version.actor, at: version.at, selected: mode === "insert" && versions[variant] === version }))),
    choices: null
  };
  if (related) result.related.push(related);
  if (isOpen) {
    result.needsChoice = true;
    return null;
  }
  // „Skip“ still brings back a rule whose deletion is selected, only without the older changes.
  if (mode === "skip" && (current || isGone)) return null;

  const sources = [...stateful, ...(mode === "skip" ? [] : found), ...(deletion ? [deletion] : [])]
    .filter((change, index, all) => all.findIndex((other) => other.id === change.id) === index).sort((a, b) => a.seq - b.seq);
  let row = base.row;
  let refs = baseRefs;
  let source = deletion?.seq ?? taken[0]!.seq;
  let next = choices;
  if (mode === "replace" && taken.length > 0) {
    const stored = storedState(ctx, taken[0]!);
    if (!stored.ok) return target.refuse(sources, stored.issue);
    ({ row } = stored);
    ({ refs } = taken[0]!);
    source = taken[0]!.seq;
    next = namedChoices(row, refs);
  } else if (mode === "insert") {
    next = inserted!.map((choice) => ({ weight_pct: choice.weight_pct, actions: [...choice.actions] }));
    refs = withNames(refs, versions as LostVersion[]);
  }
  const name = String(row.name);
  if (current && mode === "replace" && statePrint("rule", row) === current.print) {
    target.report(sources, [], { name });
    return null;
  }

  const connected = connectRule(row, refs, next, target, (recordId) => target.alertName(recordId));
  const { issues } = connected;
  const columns = ruleColumns(connected.row);
  let needsSlot = false;
  if (columns.event_type === CHAT && columns.enabled === 1 && ruleCanHaveChatOutput(ruleDraft(columns))) {
    result.usesChat = true;
    if (planning.chat !== "committed" && columns.is_fallback === 1) {
      target.report(sources, [...issues, { code: "chat_slot_full" }], { impossible: true, name });
      return null;
    }
    needsSlot = planning.chat === "available";
    if (planning.chat === "full" || planning.chat === "inactive") {
      columns.enabled = 0;
      issues.push({ code: "chat_slot_full" });
    }
  }
  if (!isValidRule(target, columns)) {
    target.report(sources, issues.length > 0 ? issues : [{ code: "old_format" }] satisfies RestoreIssue[], { impossible: true, name });
    return null;
  }
  if (related) related.choices = compareChoices(columns.choices, current ? String(current.row.choices) : null);
  return {
    key, op: current ? "update" : "insert", id: Number(current ? current.row.id : base.row.id), columns, needsSlot, source,
    element: target.report(sources, issues, { name }), position: Number(base.row.position), deletedAt: deletion?.seq ?? 0
  };
}

/** Alerts whose own deletion is in the same entry as that of the rule. */
function deletedWith(ctx: RestoreContext, alerts: ReadonlySet<string>, seq: number): Set<string> {
  return new Set([...alerts].filter((alert) => latestDeletion(ctx, "alert", alert)?.seq === seq));
}

function hasAlertToday(ctx: RestoreContext, recordId: string): boolean {
  return ctx.sql.exec("SELECT 1 FROM alert WHERE record_id = ?", recordId).toArray().length > 0;
}

function rowBefore({ ctx }: RulePlanning, change: HistoryElement): StateRow | null {
  const stored = storedState(ctx, change);
  return stored.ok ? stored.row : null;
}

function lastChange({ ctx }: RulePlanning, deletion: HistoryElement | null, isUntouched: boolean,
  taken: readonly HistoryElement[]): { last_change?: RestoreLastChange } {
  if (deletion) return { last_change: { actor: deletion.actor, at: deletion.at } };
  return isUntouched ? {} : { last_change: lastOtherChange(ctx, taken, ["rule"]) };
}

/** Names of webhook targets that only the inserted variants know. */
function withNames(refs: unknown, versions: readonly LostVersion[]): unknown {
  const webhooks = [...references(refs, "webhooks"), ...versions.flatMap((version) => references(version.refs, "webhooks"))];
  return { ...refs as Record<string, unknown> | null, webhooks };
}

function ruleColumns(row: StateRow): RuleColumns {
  const conditions = parseJson(String(row.conditions)) as RuleConditions;
  return {
    event_type: String(row.event_type), enabled: Number(row.enabled), name: String(row.name), conditions: String(row.conditions),
    text_override: row.text_override as string | null, cooldown_s: Number(row.cooldown_s), cooldown_scope: String(row.cooldown_scope),
    priority: Number(row.priority), is_fallback: Number(row.is_fallback), is_legacy_fallback: Number(row.is_legacy_fallback),
    include_gifts: Number(row.include_gifts), always_actions: String(row.always_actions), choices: String(row.choices),
    // Also called for a rule that `validateRule` will refuse.
    needs_remote: (RULE_EVENT_TYPES as readonly unknown[]).includes(row.event_type) &&
      conditions.all.every((condition) => typeof (condition as { field?: unknown } | null)?.field === "string") &&
      ruleNeedsRemote(row.event_type as RuleEventType, conditions) ? 1 : 0,
    tts_user_text: row.tts_user_text as number | null
  };
}

/** The rule as the routes for rules take it. */
function ruleDraft(columns: RuleColumns): Record<string, unknown> {
  const draft: Record<string, unknown> = { ...columns, enabled: columns.enabled === 1, is_fallback: columns.is_fallback === 1,
    is_legacy_fallback: columns.is_legacy_fallback === 1, include_gifts: columns.include_gifts === 1,
    tts_user_text: columns.tts_user_text === null ? null : columns.tts_user_text === 1,
    conditions: parseJson(columns.conditions), always_actions: parseJson(columns.always_actions), choices: parseJson(columns.choices) };
  delete draft.needs_remote;
  return draft;
}

function isValidRule(target: TargetState, columns: RuleColumns): boolean {
  const draft = ruleDraft(columns);
  return validateRule(draft, columns.event_type as RuleEventType).length === 0 &&
    !(columns.is_fallback === 1 && columns.enabled !== 1) &&
    validateRuleReferences(target, draft.conditions as RuleConditions, draft.always_actions, draft.choices) === null;
}

/** The variants afterwards, each with its weight today. Equal variants are matched in their order. */
function compareChoices(after: string, today: string | null): RelatedRule["choices"] {
  type Choice = { weight_pct: number; actions: unknown[] };
  const left = (parseJson(today) as Choice[] | null ?? []).map((choice) => ({ print: canonicalJson(choice.actions), weight: choice.weight_pct }));
  return (parseJson(after) as Choice[]).map(({ weight_pct, actions }) => {
    const index = left.findIndex((choice) => choice.print === canonicalJson(actions));
    return { weight_pct, previous_weight_pct: index < 0 ? null : left.splice(index, 1)[0]!.weight, actions };
  });
}

/** An event type has only one rule „Sonst“. Two exist only after an import. */
function refuseSecondFallback(ctx: RestoreContext, type: string, rules: readonly PlannedRule[]): void {
  let holder = ctx.sql.exec<{ record_id: string }>("SELECT record_id FROM rule WHERE event_type = ? AND is_fallback = 1", type)
    .toArray()[0]?.record_id ?? null;
  for (const rule of rules) {
    if (rule.columns.is_fallback !== 1 || rule.key === holder) continue;
    if (holder === null) {
      holder = rule.key;
      continue;
    }
    rule.element.status = "impossible";
    rule.element.issues.push({ code: "fallback_exists" });
  }
}

/**
 * The order of every event type that gets rules back or whose old order is selected. A rule goes back to its old place,
 * those deleted last first, because a place belongs to the state right before the deletion. „Sonst“ stays at the end,
 * behind the migrated rule for resubs.
 */
function planOrders(ctx: RestoreContext, target: TargetState, selection: RestoreSelection, inserted: readonly PlannedRule[]): RestoreStep[] {
  const byType = groupBy(inserted, (rule) => rule.columns.event_type);
  const orders = new Map(selected(selection, "rule_order"));
  return [...new Set([...byType.keys(), ...orders.keys()])].flatMap((type): RestoreStep[] => {
    const today = ctx.sql.exec<{ record_id: string; rank: number }>(
      `SELECT record_id, CASE WHEN is_fallback = 1 THEN 2 WHEN is_legacy_fallback = 1 THEN 1 ELSE 0 END AS rank
       FROM rule WHERE event_type = ? ORDER BY position, id`, type).toArray();
    target.prints[`rule_order:${type}`] = readElementState(ctx, "rule_order", type)?.print ?? null;
    let rules = today.map(({ record_id, rank }) => ({ key: record_id, rank }));
    const back = [...byType.get(type) ?? []].sort((a, b) => b.deletedAt - a.deletedAt || a.position - b.position);
    for (const rule of back) {
      const rank = rule.columns.is_fallback === 1 ? 2 : rule.columns.is_legacy_fallback === 1 ? 1 : 0;
      const end = rules.findIndex((other) => other.rank > rank);
      const last = end < 0 ? rules.length : end;
      rules.splice(rank === 0 ? Math.min(rule.position, last) : last, 0, { key: rule.key, rank });
    }
    const changes = orders.get(type);
    let source: number | null = null;
    if (changes) {
      const oldest = changes.find((change) => change.stateVersion !== null);
      const stored = oldest ? storedState(ctx, oldest) : { ok: false as const, issue: "not_restorable" as const };
      if (stored.ok) {
        source = oldest!.seq;
        const next = inOldOrder(rules, stored.row.record_ids as string[]);
        const isMoved = next.some((rule, index) => rule.key !== rules[index]!.key);
        rules = next;
        const known = new Set(changes.map((change) => change.id));
        // New and deleted rules change the order too, but no work on it is lost with them.
        const other = isMoved ? changesSince(ctx, "rule_order", type, oldest!.seq).filter((change) => !known.has(change.id)).at(-1) : undefined;
        target.report(changes, [], { overwrites: other && { actor: other.actor, at: other.at } });
      } else target.refuse(changes, stored.issue);
    }
    const isSame = rules.length === today.length && rules.every((rule, index) => rule.key === today[index]!.record_id);
    return isSame ? [] : [{ kind: "rule_order", key: type, source_seq: source, record_ids: rules.map((rule) => rule.key) }];
  });
}

/** Known rules in their old order, each new one right behind the rule that is before it now. */
function inOldOrder<R extends { key: string; rank: number }>(rules: readonly R[], old: readonly string[]): R[] {
  const movable = rules.filter((rule) => rule.rank === 0);
  const result = old.flatMap((key) => movable.find((rule) => rule.key === key) ?? []);
  for (const [index, rule] of movable.entries()) {
    if (old.includes(rule.key)) continue;
    result.splice(index === 0 ? 0 : result.indexOf(movable[index - 1]!) + 1, 0, rule);
  }
  return [...result, ...rules.filter((rule) => rule.rank > 0).sort((a, b) => a.rank - b.rank)];
}
