import type { ChatSlotState, RelatedRule, RestoreElement, RestoreIssue, RestoreIssueCode, RestoreLastChange, RestoreRequest,
  RestoreRuleMode } from "../../shared/changes";
import { RULE_LIMIT } from "../../shared/limits";
import { RULE_EVENT_TYPES, type RuleConditions, type RuleEventType } from "../../shared/types";
import { ruleNeedsRemote, validateRule } from "../../rules";
import { parseJson } from "../helpers";
import { needsChatSlot } from "./chat-activation";
import { changesSince, isUntouchedSince, lastMediaName, lastOtherChange, latestDeletion, printBefore, ruleLosses, storedState,
  type HistoryElement } from "./history";
import { validateRuleReferences } from "./lookup";
import { canonicalJson } from "./print";
import { chooseVersions, hadAlert, lostVariants, removedAlerts, withLostVariants, type LostVersion } from "./plan-variants";
import { connectRule, namedChoices, namedRecord, references, rulePrint, type RuleTargets } from "./repair";
import { readElementState } from "./state";
import { setContent, type RestoreStep, type RuleColumns, type RuleStep } from "./steps";
import { IdSpace, limit, removedIds, requireState, selected, type RestoreContext, type RestoreSelection, type TargetState } from "./target";
import type { StateRow } from "./upgrade";

/** A rule that will be written. `deletedAt` and `position` tell where a missing one was. */
interface PlannedRule {
  key: string;
  element: RestoreElement;
  op: "insert" | "update";
  id: number;
  type: string;
  isFallback: boolean;
  isLegacyFallback: boolean;
  /** `columns` are made of a state that cannot get lost, so they need not be held until they are written. */
  isKept: boolean;
  columns: () => RuleColumns;
  needsSlot: boolean;
  source: number;
  position: number;
  deletedAt: number;
}

export interface PlannedRules {
  related: RelatedRule[];
  steps: RestoreStep[];
  needsChoice: boolean;
  usesChat: boolean;
  /** The event types that get a rule „Sonst“ back. */
  fallbacks: ReadonlySet<string>;
}

type Decision = NonNullable<RestoreRequest["rules"]>[number];

/**
 * Plans the selected rules, those that lost variants with one of the returning alerts, and the order of the rules. It
 * asks `target` for everything a rule needs, so call it before the settings and before `finish`. `gone` are missing rules
 * that no returning alert may bring back.
 */
export function planRules(ctx: RestoreContext, target: TargetState, selection: RestoreSelection,
  gone: ReadonlyMap<string, unknown>, decisions: readonly Decision[], chat: ChatSlotState): PlannedRules {
  const result: PlannedRules = { related: [], steps: [], needsChoice: false, usesChat: false, fallbacks: new Set() };
  const planned: PlannedRule[] = [];
  const returning = target.returningAlerts();
  const chosen = new Map(decisions.map((decision) => [decision.record_id, decision]));
  const rules = new Map(selected(selection, "rule"));
  const losses = groupBy(rules.size + returning.size > 0 ? ruleLosses(ctx) : [], (change) => change.key);
  if (returning.size > 0) {
    const concerned = [...losses].filter(([key, changes]) => !rules.has(key) && !target.isExcluded("rule", key) &&
      !selection.removed.has(`rule:${key}`) && !gone.has(`rule:${key}`) && changes.some((change) => hadAlert(change, returning)));
    for (const [key] of concerned.sort(([, a], [, b]) => b.at(-1)!.id - a.at(-1)!.id)) rules.set(key, []);
  }
  for (const [key, changes] of rules) {
    const rule = planRule({ ctx, target, returning, chat, result }, key, changes, losses.get(key) ?? [], chosen.get(key));
    if (rule) planned.push(rule);
  }

  const present = groupBy(ctx.sql.exec<PresentRule>(
    `SELECT record_id, event_type, CASE WHEN is_fallback = 1 THEN 2 WHEN is_legacy_fallback = 1 THEN 1 ELSE 0 END AS rank
     FROM rule ORDER BY position, id`).toArray(), (rule) => rule.event_type);
  const stays = (rule: PresentRule): boolean => !selection.removed.has(`rule:${rule.record_id}`);
  const staying = new Map([...present].map(([type, all]) => [type, all.filter(stays)]));
  for (const [type, all] of groupBy(planned, (rule) => rule.type)) {
    refuseSecondFallback(staying.get(type)?.find((rule) => rule.rank === 2)?.record_id ?? null, all);
    limit(all.filter(isPossible), RULE_LIMIT - (staying.get(type)?.length ?? 0));
  }
  const written = planned.filter(isPossible);
  new IdSpace(ctx, "rule", removedIds(selection, "rule")).assign(written.filter((rule) => rule.op === "insert"));
  result.fallbacks = new Set(written.filter((rule) => rule.isFallback).map((rule) => rule.type));
  result.steps.push(...written.map(ruleStep));
  const shrunk = [...present].filter(([, all]) => !all.every(stays)).map(([type]) => type);
  result.steps.push(...planOrders(ctx, target, selection, written.filter((rule) => rule.op === "insert"), staying, shrunk));
  return result;
}

/** A rule of today; `rank` is higher for those at the end. */
interface PresentRule extends Record<string, SqlStorageValue> { record_id: string; event_type: string; rank: number }

function ruleStep({ op, key, id, source, needsSlot, isKept, columns }: PlannedRule): RuleStep {
  const step = { kind: "rule", op, key, id, source_seq: source, needs_chat_slot: needsSlot } as RuleStep;
  setContent(step, "columns", isKept, columns);
  return step;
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
 * One rule. `changes` are its selected elements, `losses` all its changes that removed something.
 *
 * It starts from the rule of today or, if it is missing, from the state it was deleted with. If nothing happened since the
 * selected changes, they are taken back first, exactly. What returning alerts lost in other entries is looked for in the
 * result and offered on top of it; only an entry whose variant is really missing there counts as a removal.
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

  const stored = current ? { ok: true as const, row: current.row } : storedState(ctx, deletion!);
  if (!stored.ok) return changes.length > 0 ? target.refuse(changes, stored.issue) : null;
  const base: RuleBase = { row: stored.row, refs: current ? current.refs : deletion!.refs, change: deletion };
  const basePrint = current ? current.print : printBefore(ctx, deletion!);
  const isSelected = stateful.length > 0;
  const isGone = !current && !isSelected;

  const own = stateful.filter((change) => change.id !== deletion?.id);
  const before = own[0] ? stateBefore(ctx, own[0]) : null;
  const isBack = current !== null && before?.ok === true &&
    rulePrint(before.base.row, before.base.refs) === rulePrint(current.row, current.refs);
  const isOwnUntouched = isBack || isUntouchedSince(ctx, own, basePrint);
  // Taking a change back as a whole would also bring variants whose alerts nobody asked for.
  const bringsExcluded = own.some((change) => removedAlerts(change).some((alert) => !returning.has(alert) && target.isExcluded("alert", alert)));
  const isExact = isBack || (isOwnUntouched && !bringsExcluded);
  if (isExact && before?.ok === false) return target.refuse(changes, before.issue);
  const start = isExact && before?.ok ? before.base : base;

  // What the rule and its alert were deleted with together is its state then; older removals are no part of that.
  const together = deletion ? deletedWith(ctx, returning, [deletion.seq]) : new Set<string>();
  const concerned = new Set([...returning].filter((alert) => !together.has(alert)));
  const wanted = new Set([...concerned, ...(isExact ? [] : own.flatMap(removedAlerts))].filter((alert) => target.canProvideAlert(alert)));
  const history = wanted.size === 0 ? [] : losses.filter((change) => change.afterPrint !== null && (!isExact || !own[0] || change.seq < own[0].seq))
    .map((change) => ({ change, before: rowBefore(planning, change) }));
  const choices = namedChoices(start.row, start.refs);
  const lost = lostVariants(start, choices, history, wanted);
  const groups = lost.groups.filter((group) => concerned.has(group[0]!.alert) ||
    group.some((version) => own.some((change) => change.seq === version.seq)));
  const versions = chooseVersions(groups, decision?.versions ?? []);
  const inserted = withLostVariants(choices, versions.map((version, index) => version ?? groups[index]![0]!), lost.fallbacks);
  const hasLost = groups.length > 0 || lost.fallbacks.length > 0;
  if (!isSelected && !isGone && !hasLost) return null;

  // The newest version of a variant is the one that was removed, the older ones only got other actions.
  const removals = new Set([...groups.map((group) => group[0]!.seq), ...lost.fallbacks.map((fallback) => fallback.seq)]);
  const found = losses.filter((change) => removals.has(change.seq) && !own.some((item) => item.id === change.id));
  const bringsOthers = found.some((change) => removedAlerts(change).some((alert) => !returning.has(alert) && !hasAlertToday(ctx, alert)));
  const isPlain = isSelected ? isExact && !hasLost
    : !isGone && isUntouchedSince(ctx, found, basePrint) && !bringsOthers && groups.every((group) => group.length === 1);
  // With the alert the rule goes back to what it was right before that deletion; more is only an offer.
  const deletedHere = deletedWith(ctx, returning, own.map((change) => change.seq));
  const isOffer = isSelected && isExact && [...groups.map((group) => group[0]!.alert),
    ...lost.fallbacks.map((fallback) => namedRecord(fallback.named)!)].every((alert) => deletedHere.has(alert));
  const canInsert = hasLost && inserted !== null && !isPlain;
  // If the variants do not fit in, only a state from before they were removed has them.
  const taken = !isSelected ? found : hasLost && inserted === null && !isOffer ? [...own, ...found].sort((a, b) => a.seq - b.seq) : own;
  const isUntouched = taken === own ? isOwnUntouched : isUntouchedSince(ctx, taken, basePrint);

  const modes: RestoreRuleMode[] = [...(canInsert ? ["insert" as const] : []), "replace", "skip"];
  const preselected: RestoreRuleMode | null = isGone ? "skip" : isPlain || isOffer ? "replace" : canInsert ? "insert"
    : isUntouched && !hasLost ? "skip" : null;
  const isRelated = !isSelected || !isPlain;
  // A choice that is no longer offered has to be made again.
  const mode = !isRelated || !decision ? preselected : modes.includes(decision.mode) ? decision.mode : null;
  const isOpen = mode === null || (mode === "insert" && versions.includes(undefined));

  const related: RelatedRule | null = !isRelated ? null : {
    record_id: key, name: String(base.row.name), state: isGone ? "deleted" : isUntouched ? "unchanged" : "changed",
    ...lastChange(planning, isGone ? deletion! : null, isUntouched, [...taken, ...stateful]),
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
  if (mode === "skip" && (current || !stateful.some((change) => change.id === deletion!.id))) return null;

  const chosen = new Set(versions.map((version) => version?.seq));
  const undone = mode === "insert" ? losses.filter((change) => found.includes(change) || chosen.has(change.seq))
    : mode === "replace" && !isGone ? taken : [];
  const sources = [...stateful, ...undone, ...(deletion ? [deletion] : [])]
    .filter((change, index, all) => all.findIndex((other) => other.id === change.id) === index).sort((a, b) => a.seq - b.seq);
  let goal = base;
  if (mode === "insert") goal = { ...start, refs: withNames(start.refs, versions as LostVersion[]) };
  const oldest = isGone ? undefined : taken[0];
  if (mode === "replace" && oldest) {
    const old = stateBefore(ctx, oldest);
    if (!old.ok) return target.refuse(sources, old.issue);
    goal = old.base;
  }
  const { row, refs } = goal;
  const source = goal.change?.seq ?? sources[0]!.seq;
  const next = mode === "insert" ? inserted!.map((choice) => ({ weight_pct: choice.weight_pct, actions: [...choice.actions] }))
    : namedChoices(row, refs);
  const name = String(row.name);
  if (current && mode === "replace" && rulePrint(row, refs) === rulePrint(current.row, current.refs)) {
    target.report(sources, [], { name });
    return null;
  }

  const { targets, answers } = recordAnswers(target);
  const connected = target.askFor(`rule:${key}`, () => connectRule(withoutWaiting(row), refs, next, targets,
    { alert: (recordId) => target.alertName(recordId), media: (id) => lastMediaName(ctx, id) }));
  const { issues } = connected;
  const columns = ruleColumns(connected.row);
  let needsSlot = false;
  if (needsChatSlot(columns)) {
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
  // Inserted variants come from several entries, and a rule of today is no stored state at all.
  const change = mode !== "insert" && goal.change?.guarded ? goal.change : null;
  return {
    key, op: current ? "update" : "insert", id: Number(current ? current.row.id : base.row.id), needsSlot, source,
    type: columns.event_type, isFallback: columns.is_fallback === 1, isLegacyFallback: columns.is_legacy_fallback === 1,
    isKept: change !== null, columns: change ? storedColumns(ctx, change, answers, columns.enabled) : heldColumns(columns),
    element: target.report(sources, issues, { name }), position: Number(base.row.position), deletedAt: deletion?.seq ?? 0
  };
}

/** A state of a rule, and the change it is from; null for the one of today. */
interface RuleBase { row: StateRow; refs: unknown; change: HistoryElement | null }

/** `targets` pass on everything a rule asks for, and `answers` say the same again later. */
function recordAnswers(target: RuleTargets): { targets: RuleTargets; answers: RuleTargets } {
  const known = new Map<string, unknown>();
  const record = <K extends string | number, T>(name: string, ask: (key: K) => T) => (key: K): T => {
    const answer = ask(key);
    known.set(`${name}:${String(key)}`, answer);
    return answer;
  };
  const again = <K extends string | number, T>(name: string) => (key: K): T => known.get(`${name}:${String(key)}`) as T;
  return {
    targets: { alertId: record("alert", (key) => target.alertId(key)), listId: record("list", (key) => target.listId(key)),
      provideCounter: record("counter", (key) => target.provideCounter(key)),
      webhookExists: record("webhook", (key) => target.webhookExists(key)),
      provideMedia: record("media", (key) => target.provideMedia(key)), counterName: (key) => target.counterName(key) },
    answers: { alertId: again("alert"), listId: again("list"), provideCounter: again("counter"), webhookExists: again("webhook"),
      provideMedia: again("media"), counterName: () => undefined }
  };
}

function heldColumns(columns: RuleColumns): () => RuleColumns { return () => columns; }

/** The columns of a stored rule, connected by the `answers` of the plan. What it returns holds on to no state. */
function storedColumns(ctx: RestoreContext, change: HistoryElement, answers: RuleTargets, enabled: number): () => RuleColumns {
  return () => {
    const row = withoutWaiting(requireState(ctx, change));
    return { ...ruleColumns(connectRule(row, change.refs, namedChoices(row, change.refs), answers,
      { alert: () => undefined, media: () => undefined }).row), enabled };
  };
}

function stateBefore(ctx: RestoreContext, change: HistoryElement): { ok: true; base: RuleBase } | { ok: false; issue: RestoreIssueCode } {
  const stored = storedState(ctx, change);
  return stored.ok ? { ok: true, base: { row: stored.row, refs: change.refs, change } } : stored;
}

/** Alerts whose own deletion is in one of these entries. */
function deletedWith(ctx: RestoreContext, alerts: ReadonlySet<string>, seqs: readonly number[]): Set<string> {
  return new Set(seqs.length === 0 ? [] : [...alerts].filter((alert) => seqs.includes(latestDeletion(ctx, "alert", alert)?.seq ?? 0)));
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

/**
 * A rule that waits for its slot is only off until then, so it comes back as one that is on. Ask this before `connectRule`,
 * which switches a rule off for good if its list is missing.
 */
function withoutWaiting(row: StateRow): StateRow {
  return row.activation_state === "pending" && row.activation_revision === row.revision ? { ...row, enabled: 1, activation_state: null } : row;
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
function refuseSecondFallback(today: string | null, rules: readonly PlannedRule[]): void {
  let holder = today;
  for (const rule of rules) {
    if (!rule.isFallback || rule.key === holder) continue;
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
 * behind the migrated rule for resubs. `staying` are the rules of today that are not removed. In the `shrunk` types some are,
 * so the others always move together.
 */
function planOrders(ctx: RestoreContext, target: TargetState, selection: RestoreSelection, inserted: readonly PlannedRule[],
  staying: ReadonlyMap<string, readonly PresentRule[]>, shrunk: readonly string[]): RestoreStep[] {
  const byType = groupBy(inserted, (rule) => rule.type);
  const orders = new Map(selected(selection, "rule_order"));
  return [...new Set([...byType.keys(), ...orders.keys(), ...shrunk])].flatMap((type): RestoreStep[] => {
    const today = staying.get(type) ?? [];
    target.prints[`rule_order:${type}`] = readElementState(ctx, "rule_order", type)?.print ?? null;
    let rules = today.map(({ record_id, rank }) => ({ key: record_id, rank }));
    const back = [...byType.get(type) ?? []].sort((a, b) => b.deletedAt - a.deletedAt || a.position - b.position);
    for (const rule of back) {
      const rank = rule.isFallback ? 2 : rule.isLegacyFallback ? 1 : 0;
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
    const isSame = !shrunk.includes(type) && rules.length === today.length && rules.every((rule, index) => rule.key === today[index]!.record_id);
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
