import { ruleNeedsRemote, validateRule } from "../rules";
import type { ChangeActor } from "../shared/changes";
import { RULE_EVENT_TYPES, type RuleConditions, type RuleEventType } from "../shared/types";
import type { ChangeContext } from "./changes/context";
import { changeElement } from "./changes/element";
import { validateRuleReferences, type ReferenceLookup } from "./changes/lookup";
import { newRulePosition } from "./rule-position";
import { failure, invalid, type StoreFailure } from "./store-failure";

/*
 * A new rule, for every way that creates one: `POST /rules` and the scene that is saved together with the rule of its alert.
 * What follows for the cache, the subscriptions and the slot for chat is up to the caller, after the transaction.
 */

/** So many rules of one type, „Sonst“ included. */
const RULE_LIMIT = 100;

/** A rule that may be written as it is. */
export interface NewRule {
  eventType: RuleEventType;
  position: number;
  conditions: RuleConditions;
  /** The other fields, checked. */
  value: Record<string, unknown>;
}

/**
 * Checks the body of a request. `ahead` is how many rules of this type the same transaction writes before this one, each at
 * the end. No `await` may come between this and `writeNewRule`.
 */
export function checkNewRule(ctx: { sql: SqlStorage; references: ReferenceLookup }, value: Record<string, unknown>,
  ahead = 0): NewRule | StoreFailure {
  if (!(RULE_EVENT_TYPES as readonly unknown[]).includes(value.event_type)) {
    return invalid([{ field: "event_type", code: "event_type" }]);
  }
  const eventType = value.event_type as RuleEventType;
  const draft: Record<string, unknown> = { ...value, is_fallback: false, is_legacy_fallback: false };
  delete draft.activation;
  delete draft.after_record_id;
  const errors = validateRule(draft, eventType);
  if (errors.length > 0) return invalid(errors);
  const conditions = draft.conditions as RuleConditions;
  const referenceError = validateRuleReferences(ctx.references, conditions, value.always_actions, value.choices);
  if (referenceError) return invalid([referenceError]);
  const count = ctx.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM rule WHERE event_type = ?", eventType).one().n;
  if (count + ahead >= RULE_LIMIT) return failure("rule_limit", 409);
  const position = newRulePosition(ctx.sql, eventType, value.after_record_id);
  if (position === null) return invalid([{ field: "after_record_id", code: "not_found" }]);
  return { eventType, position: position + ahead, conditions, value };
}

/** Writes the rule with its entry in the history and returns its id. Call it inside the transaction of the caller. */
export function writeNewRule(ctx: ChangeContext, { eventType, position, conditions, value }: NewRule, recordId: string,
  actor: ChangeActor, now: number): number {
  return changeElement(ctx, { kind: "rule", key: recordId, actor, now }, () => {
    ctx.sql.exec("UPDATE rule SET position = position + 1 WHERE event_type = ? AND position >= ?", eventType, position);
    ctx.sql.exec(
      `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
         cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, updated_at, record_id,
         include_gifts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      eventType, position, value.enabled === false ? 0 : 1, String(value.name).trim(),
      JSON.stringify(conditions), typeof value.text_override === "string" ? value.text_override : null,
      value.cooldown_s, value.cooldown_scope, value.priority,
      JSON.stringify(value.always_actions), JSON.stringify(value.choices),
      ruleNeedsRemote(eventType, conditions) ? 1 : 0,
      value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, recordId,
      value.include_gifts === true ? 1 : 0
    );
    return ctx.sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id;
  });
}
