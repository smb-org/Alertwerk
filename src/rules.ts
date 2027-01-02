import { fieldForCondition, isPersonalField, SUB_UPGRADE_CONTEXT_FIELDS } from "./shared/catalog";
import type {
  ConditionOperator, CtxSnapshot, PersonalMediaPlan, Rule, RuleAction, RuleCondition, RuleConditions, RuleEventType
} from "./shared/types";
import { RULE_EVENT_TYPES, RULE_NAME_MAX, ruleEventTypeFor } from "./shared/types";
import { readEventField, type EventActor, type ParsedEvent } from "./events";
import { TOPFI_TYPES } from "./topfi";
import {
  isPersonalMediaCondition, PERSONAL_MEDIA_OP, readPersonalMedia, validatePersonalMedia, validatePersonalMediaRule
} from "./shared/personal-media";

export interface CooldownWrite { ruleId: number; key: string; untilMs: number }
export type TraceConditionResult = "true" | "false" | "pending" | "failed" | "not_checked";
export interface DecisionTrace {
  v: 1;
  checked_at: number;
  blocked: boolean;
  rules: Array<{
    id: number;
    name: string;
    position: number;
    /** Kennung und Stand der Regel zum Zeitpunkt der Entscheidung; ältere Spuren haben beides nicht. */
    record_id?: string;
    revision?: number;
    /** `value` ist das Soll der Bedingung. Es fehlt bei Personenbezug, nach dem Kürzen und in alten Spuren. */
    conditions: Array<{ field: string; op: string; result: TraceConditionResult; actual: unknown; value?: unknown }>;
    outcome: "miss" | "matched" | "cooldown" | "pending" | "not_checked";
    cooldown?: { state: "clear" | "active" | "skipped"; until: number | null };
    choice?: { index: number; weight_pct: number; draw: number };
  }>;
  reason?: string;
  /** Regel einer Wiederholung, die selbst nichts auswertet. */
  rule_ref?: { record_id: string; revision: number };
  truncated?: boolean;
  omitted?: number;
}
export type Decision =
  | { kind: "needs"; fields: string[]; snapshot: CtxSnapshot; trace: DecisionTrace }
  | { kind: "silent"; trace: DecisionTrace }
  | { kind: "cooldown"; rule: Rule; scopeKey: string; snapshot: CtxSnapshot; trace: DecisionTrace }
  | { kind: "match"; rule: Rule; plan: EventPlan; priority: 0 | 1; blocked: boolean;
      cooldownWrite?: CooldownWrite; trace: DecisionTrace };

export interface EventPlan {
  rule_id: number;
  choice_index: number | null;
  draw: number;
  ctx: CtxSnapshot;
  actions: Array<RuleAction & { i: number; source: "always" | "choice"; state: "pending" }>;
  text_override: string | null;
  personal_media?: PersonalMediaPlan;
}

export type RemoteResult =
  | { state: "ok"; values: Record<string, unknown> }
  | { state: "missing"; fields: string[]; values?: Record<string, unknown> }
  | { state: "failed"; fields: string[] };

export interface EvalEnv {
  now: number;
  rulesFor(type: RuleEventType): Rule[];
  random(): number;
  snapshot(event: ParsedEvent): CtxSnapshot;
  inBlocklist(userId: string | null): boolean;
  nameHitsTerms(actor: EventActor): boolean;
  listContains(listId: number, userId: string): boolean;
  cooldownUntil(ruleId: number, key: string): number;
  comboWindow?(minutes: number): { any: number; same_user: number } | undefined;
  remote(rule: Rule, event: ParsedEvent): RemoteResult;
  onRemoteFailure?(fields: string[]): void;
}

export interface EvaluateOptions {
  allowRemote: boolean;
  snapshot?: CtxSnapshot;
  draw?: number;
  forceChoice?: number;
  forceRuleId?: number;
  /** Person eines Regeltests; wirkt nur, wenn die Bedingungen der erzwungenen Regel übersprungen werden. */
  forcePersonId?: string;
  skipConditions?: boolean;
  isTest: boolean;
  boundTrace?: boolean;
}

export interface ValidationIssue { field: string; code: string }

export function weightedPick(weights: number[], draw: number): number {
  if (!Number.isFinite(draw) || draw < 0 || draw >= 100) throw new RangeError("draw_range");
  let sum = 0;
  for (const weight of weights) {
    if (!Number.isInteger(weight) || weight < 0 || weight > 100) throw new RangeError("weight_range");
    sum += weight;
  }
  if (weights.length === 0 || sum !== 100) throw new RangeError("weights_sum");
  let end = 0;
  for (let index = 0; index < weights.length; index += 1) {
    const weight = weights[index]!;
    end += weight;
    if (weight > 0 && draw < end) return index;
  }
  throw new RangeError("weights_sum");
}

export function evaluate(event: ParsedEvent, env: EvalEnv, opts: EvaluateOptions): Decision {
  const actor = event.actor;
  const blocked = actor !== null && (env.inBlocklist(actor.id) || env.nameHitsTerms(actor));
  const trace: DecisionTrace = { v: 1, checked_at: env.now, blocked, rules: [] };
  // Gleiche Reihenfolge wie `trace.rules`.
  const traced: Rule[] = [];
  const finishTrace = (): DecisionTrace => {
    addConditionValues(trace, traced);
    return opts.boundTrace === false ? trace : boundDecisionTrace(trace);
  };
  if (event.type === "channel.chat.message" && blocked) {
    trace.reason = "blocked";
    return { kind: "silent", trace: finishTrace() };
  }
  const snapshot = opts.snapshot ?? env.snapshot(event);
  const eventRuleType = ruleEventTypeFor(event.type);
  const rules = eventRuleType === null ? [] : [...env.rulesFor(eventRuleType)]
    .filter((rule) => rule.enabled || rule.id === opts.forceRuleId)
    .sort((left, right) => left.position - right.position || left.id - right.id);

  for (const rule of rules) {
    if (opts.forceRuleId != null && rule.id !== opts.forceRuleId) continue;
    const conditions = rule.conditions.all;
    const ruleTrace: DecisionTrace["rules"][number] = { id: rule.id, name: rule.name, position: rule.position,
      ...(rule.record_id ? { record_id: rule.record_id, revision: rule.revision } : {}), conditions: [], outcome: "miss" };
    trace.rules.push(ruleTrace);
    traced.push(rule);
    const evaluateConditions = opts.forceRuleId == null || opts.skipConditions === false;
    if (evaluateConditions && !subUpgradeConditionsApply(event, conditions)) {
      ruleTrace.outcome = "miss";
      continue;
    }
    if (evaluateConditions) {
      const remoteConditions = conditions.filter((condition) =>
        fieldForCondition(eventRuleType!, condition.field)?.source === "remote");
      let localFailed = false;
      const local = conditions.map((condition) => {
        if (fieldForCondition(eventRuleType!, condition.field)?.source === "remote" || localFailed) {
          return { condition, evaluation: null };
        }
        const evaluation = conditionEvaluation(condition, event, snapshot, env);
        if (!evaluation.matches) localFailed = true;
        return { condition, evaluation };
      });
      ruleTrace.conditions = local.map(({ condition, evaluation }) => ({ field: condition.field, op: condition.op,
        result: evaluation ? evaluation.matches ? "true" : "false" : "not_checked", actual: evaluation?.actual ?? null }));
      if (local.some(({ evaluation }) => evaluation !== null && !evaluation.matches)) {
        ruleTrace.outcome = "miss";
        continue;
      }
      // Ignore stale needs_remote metadata from older schemas. Only actual fields
      // can require enrichment; unsupported remote fields fail closed below.
      if (remoteConditions.length > 0) {
        const remote = env.remote(rule, event);
        if (remote.state === "missing" && !opts.allowRemote) {
          const missing = new Set(remote.fields.length > 0 ? remote.fields : remoteConditions.map((condition) => condition.field));
          ruleTrace.conditions = conditions.map((condition, index) => {
            const current = ruleTrace.conditions[index];
            if (fieldForCondition(eventRuleType!, condition.field)?.source !== "remote") return current ?? {
              field: condition.field, op: condition.op, result: "not_checked" as const, actual: null
            };
            if (remote.values && Object.hasOwn(remote.values, condition.field)) {
              const evaluated = conditionEvaluation(condition, event, snapshot, env, remote.values);
              return { field: condition.field, op: condition.op, result: evaluated.matches ? "true" as const : "false" as const,
                actual: evaluated.actual };
            }
            return { field: condition.field, op: condition.op,
              result: missing.has(condition.field) ? "pending" as const : "not_checked" as const, actual: null };
          });
          ruleTrace.outcome = "pending";
          trace.reason = "pending_eval";
          return {
            kind: "needs",
            fields: remote.fields.length > 0 ? remote.fields : remoteConditions.map((condition) => condition.field),
            snapshot, trace: finishTrace()
          };
        }
        if (remote.state === "missing" && opts.allowRemote) env.onRemoteFailure?.(remote.fields.length > 0
          ? remote.fields : remoteConditions.map((condition) => condition.field));
        const remoteValues = remote.state === "ok" ? remote.values : remote.state === "missing" ? remote.values ?? {} : {};
        const missing = new Set(remote.state === "missing" ? remote.fields : []);
        const remoteResults = conditions.map((condition) => {
          if (fieldForCondition(eventRuleType!, condition.field)?.source !== "remote") return null;
          const hasValue = Object.hasOwn(remoteValues, condition.field);
          const evaluated = hasValue ? conditionEvaluation(condition, event, snapshot, env, remoteValues) : null;
          const result: TraceConditionResult = remote.state === "failed" ? "failed" : evaluated
            ? evaluated.matches ? "true" : "false"
            : missing.has(condition.field) ? opts.allowRemote ? "failed" : "pending" : "failed";
          return { field: condition.field, op: condition.op, result, actual: evaluated?.actual ?? null,
            matches: result === "true" };
        });
        const localResults = ruleTrace.conditions;
        ruleTrace.conditions = conditions.map((condition, index) => {
          const result = remoteResults[index] ?? localResults[index];
          return result ? { field: result.field, op: result.op, result: result.result, actual: result.actual } : {
            field: condition.field, op: condition.op, result: "not_checked" as const, actual: null
          };
        });
        if (remoteResults.some((item) => item !== null && !item.matches)) {
          ruleTrace.outcome = "miss";
          continue;
        }
      }
    } else {
      ruleTrace.conditions = conditions.map((condition) => ({ field: condition.field, op: condition.op,
        result: "not_checked", actual: null }));
    }

    let cooldownWrite: CooldownWrite | undefined;
    if (rule.cooldown_s > 0 && !opts.isTest && opts.forceRuleId == null) {
      const key = rule.cooldown_scope === "user" ? actor?.id ?? "anon" : "rule";
      const until = env.cooldownUntil(rule.id, key);
      ruleTrace.cooldown = { state: until > env.now ? "active" : "clear", until: until > env.now ? until : null };
      if (until > env.now) {
        ruleTrace.outcome = "cooldown";
        trace.reason = "cooldown";
        return { kind: "cooldown", rule, scopeKey: key, snapshot, trace: finishTrace() };
      }
      cooldownWrite = { ruleId: rule.id, key, untilMs: env.now + rule.cooldown_s * 1000 };
    } else if (rule.cooldown_s > 0) {
      ruleTrace.cooldown = { state: "skipped", until: null };
    }

    let choiceIndex: number | null = null;
    let draw = 0;
    if (rule.choices.length > 0) {
      draw = opts.draw ?? env.random() * 100;
      if (opts.forceChoice != null && (!Number.isInteger(opts.forceChoice) || opts.forceChoice < 0 ||
          opts.forceChoice >= rule.choices.length)) throw new RangeError("force_choice_range");
      if (opts.forceChoice == null) choiceIndex = weightedPick(rule.choices.map((choice) => choice.weight_pct), draw);
      else choiceIndex = opts.forceChoice;
      ruleTrace.choice = { index: choiceIndex, weight_pct: rule.choices[choiceIndex]!.weight_pct, draw };
    } else if (opts.forceChoice != null) {
      throw new RangeError("force_choice_range");
    }
    const selected = choiceIndex === null ? [] : rule.choices[choiceIndex]!.actions;
    const actions = [
      ...rule.always_actions.map((action) => ({ ...action, source: "always" as const })),
      ...selected.map((action) => ({ ...action, source: "choice" as const }))
    ].map((action, index) => ({ ...action, i: index, state: "pending" as const }));
    const onlyIgnore = actions.every((action) => action.type === "ignore");
    ruleTrace.outcome = "matched";
    // Nur im Plan, nie in der Spur. Ein Test mit erzwungener Regel nennt die Person selbst, sein Ereignis hat keine echte.
    const table = conditions.find(isPersonalMediaCondition);
    const person = table && personalMediaRow([table], event,
      evaluateConditions ? readEventField(event, table.field) : opts.forcePersonId);
    if (event.type === "channel.chat.message" && rule.is_fallback && onlyIgnore) {
      return { kind: "silent", trace: finishTrace() };
    }
    return {
      kind: "match", rule, plan: {
        rule_id: rule.id, choice_index: choiceIndex, draw, ctx: snapshot, actions, text_override: rule.text_override,
        ...(person ? { personal_media: { user_id: person.user_id, media_ids: person.media_ids } } : {})
      }, priority: rule.priority, blocked,
      ...(cooldownWrite ? { cooldownWrite } : {}), trace: finishTrace()
    };
  }
  trace.reason = "no_rule";
  return { kind: "silent", trace: finishTrace() };
}

export function matchesLocal(conditions: RuleCondition[], event: ParsedEvent, snapshot: CtxSnapshot, env: EvalEnv): boolean {
  if (!subUpgradeConditionsApply(event, conditions)) return false;
  const ruleType = ruleEventTypeFor(event.type);
  return conditions.filter((condition) => ruleType === null || fieldForCondition(ruleType, condition.field)?.source !== "remote")
    .every((condition) => matchesCondition(condition, event, snapshot, env));
}

export function subUpgradeConditionsApply(event: ParsedEvent, conditions: RuleCondition[]): boolean {
  if (ruleEventTypeFor(event.type) !== "alertwerk.sub" || event.derived["ctx.sub_kind"] === "new") return true;
  return !conditions.some((condition) => SUB_UPGRADE_CONTEXT_FIELDS.includes(
    condition.field as typeof SUB_UPGRADE_CONTEXT_FIELDS[number]
  ));
}

export function remoteFieldsForEvaluation(event: ParsedEvent, rules: Rule[], snapshot: CtxSnapshot,
  env: EvalEnv): string[] {
  const ruleType = ruleEventTypeFor(event.type);
  if (ruleType === null) return [];
  const fields = new Set<string>();
  for (const rule of [...rules].filter((item) => item.enabled)
    .sort((left, right) => left.position - right.position || left.id - right.id)) {
    if (!matchesLocal(rule.conditions.all, event, snapshot, env)) continue;
    const conditions = rule.conditions.all.filter((condition) =>
      fieldForCondition(ruleType, condition.field)?.source === "remote");
    if (conditions.length === 0) continue;
    const result = env.remote(rule, event);
    if (result.state === "failed") continue;
    const missing = new Set(result.state === "missing"
      ? result.fields.length > 0 ? result.fields : conditions.map((condition) => condition.field)
      : []);
    if (conditions.some((condition) => !missing.has(condition.field) &&
        !matchesCondition(condition, event, snapshot, env, result.values ?? {}))) continue;
    for (const field of missing) fields.add(field);
  }
  return [...fields];
}

export function matchesCondition(condition: RuleCondition, event: ParsedEvent, snapshot: CtxSnapshot, env: EvalEnv,
  remoteValues: Record<string, unknown> = {}): boolean {
  return conditionEvaluation(condition, event, snapshot, env, remoteValues).matches;
}

function conditionEvaluation(condition: RuleCondition, event: ParsedEvent, snapshot: CtxSnapshot, env: EvalEnv,
  remoteValues: Record<string, unknown> = {}): { actual: unknown; matches: boolean } {
  const ruleType = ruleEventTypeFor(event.type);
  const descriptor = ruleType === null ? undefined : fieldForCondition(ruleType, condition.field);
  if (!descriptor || !descriptor.operators.includes(condition.op)) return { actual: null, matches: false };
  let actual: unknown;
  if (descriptor.source === "remote") {
    actual = Object.prototype.hasOwnProperty.call(remoteValues, condition.field)
      ? remoteValues[condition.field]
      : snapshotValue(snapshot, condition.field);
  } else if (condition.field.startsWith("ctx.")) {
    actual = Object.hasOwn(event.derived, condition.field) ? event.derived[condition.field] :
      condition.field === "ctx.combo" ? snapshot.combo : snapshotValue(snapshot, condition.field);
  } else {
    actual = readEventField(event, condition.field);
  }
  if (condition.op === PERSONAL_MEDIA_OP) {
    return { actual, matches: personalMediaRow([condition], event, actual) !== undefined };
  }
  if (condition.op === "in_list" || condition.op === "not_in_list") {
    const listId = isRecord(condition.value) ? condition.value.list_id : null;
    if (!Number.isSafeInteger(listId) || (listId as number) <= 0) return { actual, matches: false };
    const values = flatten(actual).filter((value): value is string => typeof value === "string");
    if (values.length === 0) return { actual, matches: false };
    const any = values.some((userId) => env.listContains(listId as number, userId));
    return { actual, matches: condition.op === "in_list" ? any : !any };
  }
  if (condition.field === "ctx.role" && condition.op === "nin" && Array.isArray(actual) && actual.length === 0 &&
      event.actor?.id) return { actual, matches: Array.isArray(condition.value) &&
        condition.value.every((role) => typeof role === "string") };
  if (condition.field === "ctx.local_time" && condition.op === "between") {
    return { actual, matches: matchesLocalTime(snapshot.local_time, condition.value) };
  }
  if (condition.field === "ctx.combo" && condition.op === "gte") {
    if (!isRecord(condition.value) || !Number.isSafeInteger(condition.value.n) ||
        !Number.isSafeInteger(condition.value.minutes) || !["any", "same_user"].includes(String(condition.value.scope))) {
      return { actual, matches: false };
    }
    const requestedWindow = env.comboWindow?.(condition.value.minutes as number);
    if (requestedWindow) {
      snapshot.combo ??= { any: requestedWindow.any, same_user: requestedWindow.same_user, by_minutes: {} };
      snapshot.combo.by_minutes ??= {};
      snapshot.combo.by_minutes[String(condition.value.minutes)] = requestedWindow;
    }
    const window = requestedWindow ?? snapshot.combo?.by_minutes?.[String(condition.value.minutes)] ?? snapshot.combo;
    const count = condition.value.scope === "same_user" ? window?.same_user : window?.any;
    return { actual: count ?? null, matches: typeof count === "number" && count >= (condition.value.n as number) };
  }
  return { actual, matches: compare(actual, condition.op, condition.value, descriptor.type) };
}

/** Zeile der Person in der Tabelle. Ein anonymes Ereignis gehört zu niemandem, auch wenn eine ID dabeisteht. */
function personalMediaRow(table: RuleCondition[], event: ParsedEvent, userId: unknown) {
  if (event.raw.is_anonymous === true) return undefined;
  return readPersonalMedia({ all: table }).find((row) => row.user_id === userId);
}

/**
 * Setzt das Soll an die Spur. Reine Anzeige: Passt ein Eintrag nicht zur Bedingung der Regel, bleibt er ohne Soll,
 * die Auswertung läuft weiter. Twitch-Nutzer (ID, Login, Name) stehen nicht ein zweites Mal am Ereignis;
 * bei Listen ist das Soll nur die Listennummer.
 */
export function addConditionValues(trace: DecisionTrace, rules: Array<Rule | undefined>): void {
  trace.rules.forEach((entry, ruleIndex) => entry.conditions.forEach((condition, index) => {
    const source = rules[ruleIndex]?.conditions?.all?.[index];
    if (!source || source.field !== condition.field || source.op !== condition.op) return;
    if (condition.op === "in_list" || condition.op === "not_in_list" || !isPersonalField(condition.field)) {
      condition.value = source.value;
    }
  }));
}

function boundConditionValue(value: unknown): unknown {
  const bounded = boundTraceValue(value);
  return Array.isArray(value) && value.length > 8 ? [...bounded as unknown[], "…"] : bounded;
}

export function boundDecisionTrace(trace: DecisionTrace): DecisionTrace {
  const encoder = new TextEncoder();
  const bytes = (value: string): number => encoder.encode(value).byteLength;
  for (const rule of trace.rules) {
    rule.name = rule.name.slice(0, 80);
    rule.conditions = rule.conditions.map((condition) => ({ ...condition, actual: boundTraceValue(condition.actual),
      ...(condition.value === undefined ? {} : { value: boundConditionValue(condition.value) }) }));
  }
  let encodedBytes = bytes(JSON.stringify(trace));
  if (encodedBytes <= 8_192) return trace;

  let selectedIndex = -1;
  for (let index = 0; index < trace.rules.length; index += 1) {
    const outcome = trace.rules[index]!.outcome;
    if (outcome === "matched" || outcome === "cooldown" || outcome === "pending") selectedIndex = index;
  }
  const maximumOmitted = trace.rules.length + trace.rules.reduce((total, rule) =>
    total + rule.conditions.length * 3, 0);
  trace.truncated = true;
  trace.omitted = maximumOmitted;
  encodedBytes = bytes(JSON.stringify(trace));
  let omitted = 0;

  // Vergleichswerte der Fehltreffer gehen zuerst: Sie stehen auch in der Regel.
  const dropValues = (rule: DecisionTrace["rules"][number]): void => {
    for (const condition of rule.conditions) {
      if (encodedBytes <= 8_192) break;
      if (condition.value === undefined) continue;
      encodedBytes -= bytes(`,"value":${JSON.stringify(condition.value)}`);
      delete condition.value;
      omitted += 1;
    }
  };
  for (const [ruleIndex, rule] of trace.rules.entries()) {
    if (ruleIndex !== selectedIndex) dropValues(rule);
  }

  // Replace detail values from the oldest misses before dropping routing data.
  for (const [ruleIndex, rule] of trace.rules.entries()) {
    if (ruleIndex === selectedIndex || encodedBytes <= 8_192) continue;
    for (const condition of rule.conditions) {
      if (encodedBytes <= 8_192) break;
      if (condition.actual === null) continue;
      encodedBytes -= bytes(JSON.stringify(condition.actual)) - bytes("null");
      condition.actual = null;
      omitted += 1;
    }
  }

  // Track exact JSON byte savings while removing oldest condition entries.
  const droppedConditions = new Map<number, number>();
  for (const [ruleIndex, rule] of trace.rules.entries()) {
    if (ruleIndex === selectedIndex || encodedBytes <= 8_192) continue;
    let remaining = rule.conditions.length;
    let dropCount = 0;
    for (const condition of rule.conditions) {
      if (encodedBytes <= 8_192) break;
      encodedBytes -= bytes(JSON.stringify(condition)) + (remaining > 1 ? 1 : 0);
      remaining -= 1;
      dropCount += 1;
      omitted += 1;
    }
    if (dropCount > 0) droppedConditions.set(ruleIndex, dropCount);
  }
  for (const [ruleIndex, dropCount] of droppedConditions) {
    trace.rules[ruleIndex]!.conditions = trace.rules[ruleIndex]!.conditions.slice(dropCount);
  }

  // Remove old miss summaries only after their condition details are gone.
  const droppedRules = new Set<number>();
  let remainingRules = trace.rules.length;
  for (const [ruleIndex, rule] of trace.rules.entries()) {
    if (ruleIndex === selectedIndex || encodedBytes <= 8_192) continue;
    encodedBytes -= bytes(JSON.stringify(rule)) + (remainingRules > 1 ? 1 : 0);
    remainingRules -= 1;
    droppedRules.add(ruleIndex);
    omitted += 1;
  }

  // A selected rule's identity and outcome are mandatory; its oldest detail
  // conditions can still be elided if that summary alone approaches the cap.
  if (encodedBytes > 8_192 && selectedIndex >= 0) {
    const selected = trace.rules[selectedIndex]!;
    dropValues(selected);
    let remaining = selected.conditions.length;
    let dropCount = 0;
    for (const condition of selected.conditions) {
      if (encodedBytes <= 8_192) break;
      encodedBytes -= bytes(JSON.stringify(condition)) + (remaining > 1 ? 1 : 0);
      remaining -= 1;
      dropCount += 1;
      omitted += 1;
    }
    selected.conditions = selected.conditions.slice(dropCount);
  }
  if (droppedRules.size > 0) trace.rules = trace.rules.filter((_rule, index) => !droppedRules.has(index));
  trace.omitted = omitted;
  return trace;
}

function boundTraceValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 160 ? `${value.slice(0, 157)}…` : value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return depth >= 2 ? `[${value.length} Werte]` : value.slice(0, 8).map((item) => boundTraceValue(item, depth + 1));
  if (!isRecord(value)) return null;
  if (depth >= 2) return "[Objekt]";
  return Object.fromEntries(Object.entries(value).slice(0, 8).map(([key, item]) => [key.slice(0, 40), boundTraceValue(item, depth + 1)]));
}

export function validateRule(value: unknown, eventType?: RuleEventType): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  const add = (field: string, code: string): void => { errors.push({ field, code }); };
  if (!isRecord(value)) return [{ field: "$", code: "object_required" }];
  const candidateType = eventType ?? value.event_type;
  const type = isRuleEventType(candidateType) ? candidateType : null;
  if (!type) add("event_type", "event_type");
  rejectUnknownKeys(value, ["event_type", "name", "enabled", "priority", "conditions", "text_override", "cooldown_s",
    "cooldown_scope", "always_actions", "choices", "tts_user_text", "expected_revision", "expected_record_id",
    "is_fallback", "is_legacy_fallback", "include_gifts"], "", add);
  if (typeof value.name !== "string" || value.name.trim().length < 1 || value.name.length > RULE_NAME_MAX) add("name", "text");
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") add("enabled", "boolean");
  if (value.tts_user_text !== undefined && value.tts_user_text !== null && typeof value.tts_user_text !== "boolean") {
    add("tts_user_text", "boolean");
  }
  if (value.include_gifts !== undefined) {
    if (typeof value.include_gifts !== "boolean") add("include_gifts", "boolean");
    else if (value.include_gifts && (type !== "alertwerk.sub" || value.is_legacy_fallback === true)) {
      add("include_gifts", "include_gifts");
    }
  }
  if (value.priority !== 0 && value.priority !== 1) add("priority", "enum");
  if (!Number.isSafeInteger(value.cooldown_s) || (value.cooldown_s as number) < 0 || (value.cooldown_s as number) > 86_400) {
    add("cooldown_s", "range");
  }
  if (value.cooldown_scope !== "rule" && value.cooldown_scope !== "user") add("cooldown_scope", "enum");
  if (value.text_override !== undefined && value.text_override !== null &&
      (typeof value.text_override !== "string" || value.text_override.length > 500)) add("text_override", "text");
  if (!isRecord(value.conditions) || value.conditions.v !== 1 || !Array.isArray(value.conditions.all)) {
    add("conditions", "shape");
  } else {
    rejectUnknownKeys(value.conditions, ["v", "all"], "conditions", add);
    const conditionLimit = type === "alertwerk.sub" ? 13 : 12;
    if (value.conditions.all.length > conditionLimit) add("conditions.all", "too_many");
    if (value.is_fallback === true && value.conditions.all.length > 0) add("conditions.all", "fallback_empty");
    if (type) value.conditions.all.forEach((condition, index) => {
      const path = `conditions.all[${index}]`;
      if (!isRecord(condition) || typeof condition.field !== "string" || typeof condition.op !== "string") {
        add(path, "shape");
        return;
      }
      rejectUnknownKeys(condition, ["field", "op", "value"], path, add);
      const descriptor = fieldForCondition(type, condition.field);
      if (!descriptor) {
        add(`${path}.field`, "unknown_field");
        return;
      }
      if (!descriptor.operators.includes(condition.op as ConditionOperator)) {
        add(`${path}.op`, "operator");
        return;
      }
      if ((condition.op === "in" || condition.op === "nin") && Array.isArray(condition.value) &&
          condition.value.length > 100) {
        add(`${path}.value`, "too_many");
        return;
      }
      if (condition.field === "ctx.combo" && isRecord(condition.value)) {
        if (Number.isSafeInteger(condition.value.n) && (condition.value.n as number) > 5_000) {
          add(`${path}.value.n`, "range");
          return;
        }
        if (Number.isSafeInteger(condition.value.minutes) && (condition.value.minutes as number) > 1_440) {
          add(`${path}.value.minutes`, "range");
          return;
        }
      }
      if (condition.op === PERSONAL_MEDIA_OP) {
        const issue = validatePersonalMedia(condition.value, `${path}.value`);
        if (issue) errors.push(issue);
        return;
      }
      if (condition.field === "ctx.local_time" && isRecord(condition.value)) {
        rejectUnknownKeys(condition.value, ["from", "to", "days"], `${path}.value`, add);
      }
      if (condition.field === "ctx.combo" && isRecord(condition.value)) {
        rejectUnknownKeys(condition.value, ["n", "minutes", "scope"], `${path}.value`, add);
      }
      if ((condition.op === "in_list" || condition.op === "not_in_list") && isRecord(condition.value)) {
        rejectUnknownKeys(condition.value, ["list_id"], `${path}.value`, add);
      }
      if (condition.op === "between" && Array.isArray(condition.value) && condition.value.length === 2 &&
          condition.value.every((item) => Number.isSafeInteger(item)) && condition.value[0]! > condition.value[1]!) {
        add(`${path}.value`, "range");
        return;
      }
      if (!validConditionValue(condition.op as ConditionOperator, condition.value, descriptor.type,
          descriptor.enumValues, condition.field)) add(`${path}.value`, "value");
    });
    if (type) errors.push(...validatePersonalMediaRule(value.conditions.all, type, value.is_legacy_fallback === true));
  }
  if (!Array.isArray(value.always_actions)) add("always_actions", "array");
  else {
    if (value.always_actions.length > 8) add("always_actions", "too_many");
    value.always_actions.forEach((action, index) => validateAction(action, `always_actions[${index}]`, add, type));
  }
  if (!Array.isArray(value.choices)) add("choices", "array");
  else {
    const choices = value.choices as unknown[];
    if (choices.length > 10) add("choices", "too_many");
    if (choices.length > 0) {
      if (choices.some((choice) => !isRecord(choice) || !Number.isInteger(choice.weight_pct) ||
          (choice.weight_pct as number) < 0 || (choice.weight_pct as number) > 100)) add("choices", "weight_range");
      else if (choices.reduce<number>((sum, choice) => sum + (choice as Record<string, number>).weight_pct, 0) !== 100) {
        add("choices", "weights_sum");
      }
      choices.forEach((choice, index) => {
        if (!isRecord(choice) || !Array.isArray(choice.actions)) { add(`choices[${index}].actions`, "array"); return; }
        rejectUnknownKeys(choice, ["weight_pct", "actions"], `choices[${index}]`, add);
        const playbackCount = choice.actions.filter((action) => isRecord(action) && isAlertAction(action)).length;
        if (choice.actions.length - playbackCount > 8 || choice.actions.length > 8 && playbackCount !== 1) {
          add(`choices[${index}].actions`, "too_many");
        }
        choice.actions.forEach((action, actionIndex) => validateAction(action,
          `choices[${index}].actions[${actionIndex}]`, add, type));
      });
    }
  }
  if (type === "channel.chat.message" && Number.isSafeInteger(value.cooldown_s) && (value.cooldown_s as number) < 5) {
    add("cooldown_s", "chat_minimum");
  }
  if (Array.isArray(value.always_actions)) value.always_actions.forEach((action, index) => {
    if (isRecord(action) && isAlertAction(action)) add(`always_actions[${index}]`, "always_playback_not_allowed");
  });
  const maxChoiceAlerts = Array.isArray(value.choices) ? Math.max(0, ...value.choices.map((choice) =>
    isRecord(choice) && Array.isArray(choice.actions) ? choice.actions.filter(isRecord).filter(isAlertAction).length : 0)) : 0;
  if (maxChoiceAlerts > 1) add("choices", "multiple_alert_actions");
  const combinedEmpty = alwaysActions(value).length === 0 &&
    (!Array.isArray(value.choices) || value.choices.every((choice) => !isRecord(choice) ||
      !Array.isArray(choice.actions) || choice.actions.length === 0));
  if (combinedEmpty) add("always_actions", "actions_required");
  return errors;
}

export function ruleNeedsRemote(type: RuleEventType, conditions: RuleConditions): boolean {
  return conditions.all.some((condition) => fieldForCondition(type, condition.field)?.source === "remote" &&
    condition.field !== "ctx.is_live");
}

function validConditionValue(op: ConditionOperator, value: unknown, type: string, enumValues?: string[], field = ""):
  boolean {
  if (op === "in_list" || op === "not_in_list") {
    return isRecord(value) && Number.isSafeInteger(value.list_id) && (value.list_id as number) > 0;
  }
  if (field === "ctx.local_time") {
    return op === "between" && isRecord(value) && isClock(value.from) && isClock(value.to) &&
      Array.isArray(value.days) && value.days.length > 0 && value.days.length <= 7 &&
      value.days.every((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  }
  if (field === "ctx.combo") {
    return op === "gte" && isRecord(value) && Number.isSafeInteger(value.n) && (value.n as number) > 0 &&
      (value.n as number) <= 5_000 && Number.isSafeInteger(value.minutes) && (value.minutes as number) > 0 &&
      (value.minutes as number) <= 1_440 && ["any", "same_user"].includes(String(value.scope));
  }
  if (op === "in" || op === "nin") {
    return Array.isArray(value) && value.length > 0 && value.length <= 100 &&
      value.every((item) => validScalar(item, type, enumValues));
  }
  if (op === "between") return Array.isArray(value) && value.length === 2 &&
    value.every((item) => validScalar(item, type)) &&
    (type === "int" ? (value[0] as number) <= (value[1] as number) :
      type === "time" ? Date.parse(value[0] as string) <= Date.parse(value[1] as string) : true);
  return validScalar(value, type, enumValues);
}

function validScalar(value: unknown, type: string, enumValues?: string[]): boolean {
  if (type === "int") return Number.isSafeInteger(value);
  if (type === "bool") return typeof value === "boolean";
  if (type === "time") return isIsoTimestamp(value);
  if (type === "enum") return typeof value === "string" && (!enumValues || enumValues.includes(value));
  if (type === "id") return typeof value === "string" && value.length > 0 && value.length <= 64;
  return typeof value === "string" && value.length <= 500;
}

function validateAction(value: unknown, path: string, add: (field: string, code: string) => void,
  eventType: RuleEventType | null): void {
  if (!isRecord(value) || typeof value.type !== "string") { add(path, "shape"); return; }
  const keysByType: Record<string, string[]> = {
    alert: ["type", "alert_id"], topfi: ["type", "fallback_alert_id", "after_busy"],
    chat_reply: ["type", "mode", "text", "reply_to_trigger", "prompt", "fallback_text", "max_chars"],
    webhook: ["type", "target_id", "template"],
    obs_scene: ["type", "scene", "return_scene", "return_after_ms"],
    counter: ["type", "counter", "delta"], ignore: ["type", "count_as"]
  };
  const allowedKeys = Object.hasOwn(keysByType, value.type) ? keysByType[value.type]! : ["type"];
  rejectUnknownKeys(value, allowedKeys, path, add);
  if (!["alert", "topfi", "ignore", "chat_reply", "webhook", "obs_scene", "counter"].includes(value.type)) {
    add(`${path}.type`, "available_later_version");
  }
  switch (value.type) {
    case "alert": if (!positiveInteger(value.alert_id)) add(`${path}.alert_id`, "reference"); break;
    case "topfi":
      if (!positiveInteger(value.fallback_alert_id)) add(`${path}.fallback_alert_id`, "reference");
      if (value.after_busy !== undefined && value.after_busy !== "fallback" && value.after_busy !== "retopfi") {
        add(`${path}.after_busy`, "enum");
      }
      if (!eventType || eventType !== "alertwerk.sub" && !TOPFI_TYPES.includes(eventType as typeof TOPFI_TYPES[number])) {
        add(`${path}.type`, "topfi_unsupported_type");
      }
      break;
    case "chat_reply":
      if (value.reply_to_trigger !== undefined && typeof value.reply_to_trigger !== "boolean") {
        add(`${path}.reply_to_trigger`, "boolean");
      }
      if (value.reply_to_trigger !== undefined && eventType !== "channel.chat.message") {
        add(`${path}.reply_to_trigger`, "chat_event_required");
      }
      if (value.max_chars !== undefined && (!Number.isSafeInteger(value.max_chars) ||
          (value.max_chars as number) < 1 || (value.max_chars as number) > 300)) add(`${path}.max_chars`, "range");
      if (value.mode === "fixed") { if (typeof value.text !== "string" || value.text.length > 500) add(`${path}.text`, "text"); }
      else if (value.mode === "claude") {
        if (typeof value.prompt !== "string" || value.prompt.length > 1_000) add(`${path}.prompt`, "text");
        if (value.fallback_text !== undefined &&
            (typeof value.fallback_text !== "string" || value.fallback_text.length > 500)) add(`${path}.fallback_text`, "text");
      } else add(`${path}.mode`, "enum");
      break;
    case "webhook":
      if (typeof value.target_id !== "string" || value.target_id.length < 1 || value.target_id.length > 64) {
        add(`${path}.target_id`, "text");
      }
      if (typeof value.template !== "string" || value.template.length > 1_000) add(`${path}.template`, "text");
      break;
    case "obs_scene":
      if (typeof value.scene !== "string" || value.scene.length < 1 || value.scene.length > 80) add(`${path}.scene`, "text");
      if (value.return_scene !== undefined &&
          (typeof value.return_scene !== "string" || value.return_scene.length > 80)) add(`${path}.return_scene`, "text");
      if (value.return_after_ms !== undefined && (!Number.isSafeInteger(value.return_after_ms) ||
          (value.return_after_ms as number) < 0 || (value.return_after_ms as number) > 600_000)) {
        add(`${path}.return_after_ms`, "range");
      }
      break;
    case "counter":
      if (typeof value.counter !== "string" || !/^[a-z0-9_-]{1,32}$/u.test(value.counter)) add(`${path}.counter`, "name");
      if (!(Number.isSafeInteger(value.delta) && Math.abs(value.delta as number) <= 1_000_000) &&
          value.delta !== "{amount}") add(`${path}.delta`, "range");
      if (value.delta === "{amount}" && eventType !== null &&
          !["channel.cheer", "channel.bits.use", "channel.subscription.gift", "channel.raid"].includes(eventType)) {
        add(`${path}.delta`, "amount_unavailable");
      }
      break;
    case "ignore":
      if (value.count_as !== undefined && value.count_as !== null) {
        if (typeof value.count_as !== "string") add(`${path}.count_as`, "text");
        else if (!/^[a-z0-9_-]{1,32}$/u.test(value.count_as)) add(`${path}.count_as`, "name");
      }
      break;
    default: add(`${path}.type`, "action_type");
  }
}

function matchesLocalTime(actual: CtxSnapshot["local_time"], value: unknown): boolean {
  if (!actual || !isRecord(value) || !isClock(value.from) || !isClock(value.to) || !Array.isArray(value.days)) return false;
  const current = clockNumber(actual.time);
  const from = clockNumber(value.from);
  const to = clockNumber(value.to);
  if (from <= to) return value.days.includes(actual.day) && current >= from && current <= to;
  const activeDay = current <= to ? actual.day === 1 ? 7 : actual.day - 1 : actual.day;
  return value.days.includes(activeDay) && (current >= from || current <= to);
}

function compare(actual: unknown, op: ConditionOperator, expected: unknown, type: string): boolean {
  if (actual === null || actual === undefined) return false;
  const values = flatten(actual).filter((value) => value !== null && value !== undefined);
  if (values.length === 0) return false;
  const eq = (left: unknown, right: unknown): boolean => {
    if (typeof left === "string" && typeof right === "string" && type === "text") {
      return normalizeText(left) === normalizeText(right);
    }
    if (type === "time" && typeof left === "string" && typeof right === "string") return Date.parse(left) === Date.parse(right);
    return left === right;
  };
  const positive = (value: unknown): boolean => {
    switch (op) {
      case "eq": return eq(value, expected);
      case "neq": return eq(value, expected);
      case "in": return Array.isArray(expected) && expected.some((item) => eq(value, item));
      case "nin": return Array.isArray(expected) && expected.some((item) => eq(value, item));
      case "contains": return typeof value === "string" && typeof expected === "string" &&
        normalizeText(value).includes(normalizeText(expected));
      case "gte": return comparable(value, type) >= comparable(expected, type);
      case "lte": return comparable(value, type) <= comparable(expected, type);
      case "between": return Array.isArray(expected) && comparable(value, type) >= comparable(expected[0], type) &&
        comparable(value, type) <= comparable(expected[1], type);
      default: return false;
    }
  };
  if (op === "neq" || op === "nin") return values.every((value) => !positive(value));
  return values.some((value) => positive(value));
}

function comparable(value: unknown, type: string): number {
  if (type === "time" && typeof value === "string") return Date.parse(value);
  return typeof value === "number" ? value : Number.NaN;
}
function normalizeText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[\u200B-\u200D\uFEFF]/gu, "");
}
function flatten(value: unknown): unknown[] {
  return Array.isArray(value) ? value.flatMap((item) => flatten(item)) : [value];
}
function snapshotValue(snapshot: CtxSnapshot, field: string): unknown {
  const key = field.slice("ctx.".length) as keyof CtxSnapshot;
  return snapshot[key];
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isClock(value: unknown): value is string { return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/u.test(value); }
function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/u.exec(value);
  if (!match) return false;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  return new Date(timestamp).toISOString() === `${match[1]}.${(match[2] ?? "").padEnd(3, "0")}Z`;
}
function clockNumber(value: string): number { return Number(value.slice(0, 2)) * 60 + Number(value.slice(3)); }
function positiveInteger(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) > 0; }
function isRuleEventType(value: unknown): value is RuleEventType {
  return typeof value === "string" && (RULE_EVENT_TYPES as readonly string[]).includes(value);
}
function rejectUnknownKeys(value: Record<string, unknown>, allowed: string[], path: string,
  add: (field: string, code: string) => void): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) {
    add(path ? `${path}.${key}` : key, "unknown_key");
  }
}
function isAlertAction(action: Record<string, unknown>): boolean { return action.type === "alert" || action.type === "topfi"; }
function alwaysActions(value: Record<string, unknown>): unknown[] {
  return Array.isArray(value.always_actions) ? value.always_actions : [];
}
