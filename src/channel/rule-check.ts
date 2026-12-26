/** Regel prüfen, ohne etwas zu speichern: Entwurf wie beim Speichern prüfen und gegen gespeicherte Ereignisse zählen. */
import { parsePersistedEvent } from "../events";
import { fieldForCondition } from "../shared/catalog";
import { ruleEventTypeFor, RULE_EVENT_TYPES, type CtxSnapshot, type EventType, type Rule, type RuleCondition,
  type RuleEventType } from "../shared/types";
import { matchesCondition, ruleNeedsRemote, subUpgradeConditionsApply, validateRule, type EvalEnv,
  type ValidationIssue } from "../rules";
import { validateRuleReferences, type ReferenceLookup } from "./changes/lookup";
import { isRecord, parseJson } from "./helpers";

/** So viele gespeicherte Ereignisse werden höchstens nachgerechnet. */
export const RULE_HISTORY_LIMIT = 200;

/** Diese Ereignisse kamen nie bis zu den Regeln (Systemfilter in `systemFilter`, Follow-Welle, kaputte Nutzlast). */
const NEVER_EVALUATED = new Set(["gift_recipient", "platform_gift", "anonymous_gift", "merged_user", "follow_wave",
  "malformed_event"]);

/**
 * Die Regel, die ein Entwurf beim Speichern ergäbe, oder die Feldfehler. `saved` ist die gespeicherte Regel dazu,
 * `null` bei einer neuen. Geprüft wird wie in `createRule` und `updateRule`.
 */
export function ruleFromDraft(lookup: ReferenceLookup, value: unknown, saved: Rule | null): Rule | ValidationIssue[] {
  if (!isRecord(value)) return [{ field: "draft", code: "object_required" }];
  const type = saved?.event_type ?? value.event_type;
  if (!(RULE_EVENT_TYPES as readonly unknown[]).includes(type)) return [{ field: "event_type", code: "event_type" }];
  if (value.event_type !== type) return [{ field: "event_type", code: "immutable" }];
  const draft: Record<string, unknown> = { ...value, is_fallback: saved?.is_fallback === true,
    is_legacy_fallback: saved?.is_legacy_fallback === true };
  delete draft.activation;
  const errors = validateRule(draft, type as RuleEventType);
  if (errors.length > 0) return errors;
  const checked = draft as unknown as Rule;
  const reference = validateRuleReferences(lookup, checked.conditions, checked.always_actions, checked.choices);
  if (reference) return [reference];
  return {
    id: saved?.id ?? 0, record_id: saved?.record_id, event_type: type as RuleEventType, position: saved?.position ?? 0,
    enabled: checked.enabled !== false, name: checked.name.trim(), conditions: checked.conditions,
    text_override: typeof checked.text_override === "string" ? checked.text_override : null,
    cooldown_s: checked.cooldown_s, cooldown_scope: checked.cooldown_scope, priority: checked.priority,
    is_fallback: saved?.is_fallback === true, is_legacy_fallback: saved?.is_legacy_fallback === true,
    include_gifts: typeof checked.include_gifts === "boolean" ? checked.include_gifts : saved?.include_gifts === true,
    always_actions: checked.always_actions, choices: checked.choices,
    needs_remote: ruleNeedsRemote(type as RuleEventType, checked.conditions),
    tts_user_text: checked.tts_user_text ?? null, updated_at: saved?.updated_at ?? 0, revision: saved?.revision ?? 0
  };
}

export interface RuleHistoryCount { limit: number; checked: number; matched: number; unknown: number }

interface HistoryRow extends Record<string, SqlStorageValue> {
  event_type: string; event_version: string; payload: string; plan: string | null; trace: string | null; blocked: number;
}

/**
 * Wie viele der letzten echten Ereignisse die Bedingungen erfüllt hätten; Reihenfolge, Pause und Zufall zählen nicht.
 * Nur lesend. Werte, die nicht in der Nutzlast stehen, kommen aus dem damals gespeicherten Plan oder Trace. Fehlt einer,
 * wird nicht geraten: Das Ereignis zählt als nicht prüfbar, außer eine andere Bedingung schließt es sicher aus.
 * Listen sind Einstellung wie die Regel selbst und gelten mit ihrem heutigen Stand.
 */
export function countRuleHistory(sql: SqlStorage, rule: Rule,
  listContains: (listId: number, userId: string) => boolean): RuleHistoryCount {
  const types: EventType[] = rule.event_type === "alertwerk.sub"
    ? ["channel.subscribe", "channel.subscription.message",
      ...(rule.include_gifts ? ["channel.subscription.gift" as const] : [])]
    : [rule.event_type];
  // ponytail: ohne Index auf event_type, die Tabelle wird laufend gekürzt.
  const rows = sql.exec<HistoryRow>(
    `SELECT event_type, event_version, payload, plan, trace, blocked FROM event
     WHERE is_test = 0 AND message_id NOT LIKE 'replay-%' AND event_type IN (${types.map(() => "?").join(",")})
     ORDER BY seq DESC LIMIT ?`, ...types, RULE_HISTORY_LIMIT
  ).toArray();
  const count: RuleHistoryCount = { limit: RULE_HISTORY_LIMIT, checked: 0, matched: 0, unknown: 0 };
  for (const row of rows) {
    const trace = parseJson(row.trace);
    if (isRecord(trace) && typeof trace.reason === "string" && NEVER_EVALUATED.has(trace.reason)) continue;
    count.checked += 1;
    const result = matchStored(row, trace, rule.conditions.all, listContains);
    if (result === null) count.unknown += 1;
    else if (result) count.matched += 1;
  }
  return count;
}

/** `null`: nicht prüfbar. */
function matchStored(row: HistoryRow, trace: unknown, conditions: RuleCondition[],
  listContains: (listId: number, userId: string) => boolean): boolean | null {
  const parsed = parsePersistedEvent(row.event_type as EventType, row.event_version, parseJson(row.payload));
  if (!parsed.ok) return null;
  const event = parsed.event;
  if (!subUpgradeConditionsApply(event, conditions)) return false;
  const plan = parseJson(row.plan);
  const stored: Record<string, unknown> = { ...recordedValues(trace),
    ...(isRecord(plan) && isRecord(plan.ctx) ? plan.ctx : {}), blocked: row.blocked === 1 };
  const env = { listContains } as EvalEnv;
  let open = false;
  for (const condition of conditions) {
    const known = knownSnapshot(condition, event.type, event.derived, stored);
    if (known === null) open = true;
    else if (!matchesCondition(condition, event, known, env)) return false;
  }
  return open ? null : true;
}

/** Der Kontext, mit dem diese eine Bedingung ehrlich nachgerechnet werden kann. */
function knownSnapshot(condition: RuleCondition, type: EventType, derived: Record<string, unknown>,
  stored: Record<string, unknown>): CtxSnapshot | null {
  const ruleType = ruleEventTypeFor(type);
  // Felder, die es für dieses Ereignis nicht gibt (etwa Monate beim Geschenk), treffen auch live nie zu.
  if (!ruleType || !fieldForCondition(ruleType, condition.field)) return {};
  if (condition.field === "ctx.combo") {
    const minutes = isRecord(condition.value) ? String(condition.value.minutes) : "";
    const combo = isRecord(stored.combo) && isRecord(stored.combo.by_minutes) ? stored.combo.by_minutes[minutes] : null;
    return isRecord(combo) ? { combo: { any: 0, same_user: 0, by_minutes: { [minutes]: combo } } } as CtxSnapshot : null;
  }
  if (!condition.field.startsWith("ctx.") || Object.hasOwn(derived, condition.field)) return {};
  const key = condition.field.slice("ctx.".length);
  return stored[key] === undefined || stored[key] === null ? null : { [key]: stored[key] } as CtxSnapshot;
}

/** Die Spur kürzt lange Texte und Listen (`boundDecisionTrace`): Solche Werte sind nicht die echten. */
function isCut(value: unknown): boolean {
  if (typeof value === "string") return value.length === 158 && value.endsWith("…");
  return Array.isArray(value) && (value.length >= 8 || value.some(isCut));
}

/** Ist-Werte aus den damals ausgewerteten Bedingungen, je Kontextfeld. */
function recordedValues(trace: unknown): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  if (!isRecord(trace) || !Array.isArray(trace.rules)) return values;
  for (const rule of trace.rules) {
    if (!isRecord(rule) || !Array.isArray(rule.conditions)) continue;
    for (const condition of rule.conditions) {
      // `ctx.combo` hält nur die Zahl eines unbekannten Zeitfensters und taugt nicht zum Nachrechnen.
      if (isRecord(condition) && typeof condition.field === "string" && condition.field.startsWith("ctx.") &&
          condition.field !== "ctx.combo" && (condition.result === "true" || condition.result === "false") &&
          condition.actual !== null && !isCut(condition.actual)) values[condition.field.slice("ctx.".length)] = condition.actual;
    }
  }
  return values;
}
