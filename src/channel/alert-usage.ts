import { validateRule, type ValidationIssue } from "../rules";
import type { Rule, RuleAction } from "../shared/types";
import { ruleReferences } from "./changes/references";
import { isRecord, parseJson } from "./helpers";

/** Who uses an alert, and how those rules look once they no longer do. Reads only; the caller writes. */

export function alertEvents(sql: SqlStorage, alertId: number): Array<{ seq: number; status: string }> {
  return sql.exec<{ seq: number; plan: string | null; status: string }>(
    `SELECT seq, plan, status FROM event
     WHERE status IN ('queued','playing','pending_eval','delegating') OR deadline_at IS NOT NULL ORDER BY seq`
  ).toArray().filter((event) => {
    const plan = parseJson(event.plan);
    return isRecord(plan) && Array.isArray(plan.actions) && plan.actions.some((action) => isRecord(action) &&
      (action.type === "alert" && action.alert_id === alertId ||
        action.type === "topfi" && action.fallback_alert_id === alertId));
  }).map(({ seq, status }) => ({ seq, status }));
}

function usingRules(rules: Rule[], alertId: number): Array<{ rule: Rule; topfiFallback: boolean }> {
  return rules.flatMap((rule) => {
    const references = ruleReferences(rule);
    const topfiFallback = references?.get("fallback_alert")?.has(alertId) === true;
    return topfiFallback || references?.get("alert")?.has(alertId) ? [{ rule, topfiFallback }] : [];
  });
}

export function alertRuleUsage(rules: Rule[], alertId: number): Array<Record<string, unknown>> {
  // Rank within its event type, as the rules page lists it; `rules` comes ordered by event type and position.
  const counted = new Map<string, number>();
  const ranks = new Map(rules.map((rule) => {
    const rank = (counted.get(rule.event_type) ?? 0) + 1;
    counted.set(rule.event_type, rank);
    return [rule.id, rank];
  }));
  return usingRules(rules, alertId).map(({ rule, topfiFallback }) => ({ id: rule.id, record_id: rule.record_id,
    position: ranks.get(rule.id),
    revision: rule.revision, event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
    is_fallback: rule.is_fallback, is_legacy_fallback: rule.is_legacy_fallback === true,
    topfi_fallback: topfiFallback }));
}

interface Choice {
  id: number; expected_revision: number; expected_record_id: string;
  replacement_alert_id: number | null; replacement_expected_record_id?: string;
}

function isChoice(value: unknown): value is Choice {
  return isRecord(value) && Number.isSafeInteger(value.id) && Number.isSafeInteger(value.expected_revision) &&
    typeof value.expected_record_id === "string" &&
    (value.replacement_alert_id === null || (Number.isSafeInteger(value.replacement_alert_id) &&
      typeof value.replacement_expected_record_id === "string"));
}

/** Without a replacement the alert is dropped; a variant with nothing left ignores, as the dashboard writes it. */
function replaceIn(actions: RuleAction[], alertId: number, replacement: number | null): RuleAction[] {
  return actions.flatMap((action): RuleAction[] => {
    if (action.type === "alert" && action.alert_id === alertId) {
      return replacement === null ? [] : [{ ...action, alert_id: replacement }];
    }
    if (action.type === "topfi" && action.fallback_alert_id === alertId && replacement !== null) {
      return [{ ...action, fallback_alert_id: replacement }];
    }
    return [action];
  });
}

export type AlertReplacement =
  | { rules: Rule[] }
  | { error: string; status: number; extra?: Record<string, unknown> };

/**
 * `requested` names every rule that uses the alert, each with what it should play instead. It has to match the current
 * state exactly, so nothing changes that the person has not seen.
 */
export function planAlertReplacement(rules: Rule[], alertId: number, requested: unknown,
  alertRecordId: (id: number) => string | undefined): AlertReplacement {
  const invalid = (fields: ValidationIssue[]): AlertReplacement =>
    ({ error: "validation_failed", status: 400, extra: { fields } });
  if (!Array.isArray(requested) || !requested.every(isChoice)) return invalid([{ field: "rules", code: "shape" }]);
  const choices = new Map(requested.map((choice) => [choice.id, choice]));
  if (choices.size !== requested.length) return invalid([{ field: "rules", code: "duplicate" }]);
  for (const [index, { replacement_alert_id: replacement, replacement_expected_record_id: record }] of
    requested.entries()) {
    const field = `rules[${index}].replacement_alert_id`;
    if (replacement === alertId) return invalid([{ field, code: "alert_reference" }]);
    // Numbers are handed out again: the chosen alert is gone even if another one answers to its number.
    if (replacement !== null && alertRecordId(replacement) !== record) {
      return { error: "replacement_not_found", status: 409 };
    }
  }
  const using = usingRules(rules, alertId);
  const changed = (): AlertReplacement =>
    ({ error: "usage_changed", status: 409, extra: { rules: alertRuleUsage(rules, alertId) } });
  if (using.length !== requested.length) return changed();
  const next: Rule[] = [];
  for (const { rule, topfiFallback } of using) {
    const choice = choices.get(rule.id);
    if (!choice || choice.expected_revision !== rule.revision || choice.expected_record_id !== rule.record_id) {
      return changed();
    }
    const replacement = choice.replacement_alert_id;
    const field = `rules[${requested.indexOf(choice)}]`;
    // A spoken alert cannot be saved without its fallback alert.
    if (replacement === null && topfiFallback) {
      return invalid([{ field: `${field}.replacement_alert_id`, code: "replacement_required" }]);
    }
    const updated: Rule = { ...rule,
      always_actions: replaceIn(rule.always_actions, alertId, replacement),
      choices: rule.choices.map((variant) => {
        const actions = replaceIn(variant.actions, alertId, replacement);
        return { ...variant, actions: actions.length > 0 || variant.actions.length === 0 ? actions
          : [{ type: "ignore" as const, count_as: null }] };
      }) };
    // The rule check knows only what an editor sends, not the stored columns.
    const draft: Record<string, unknown> = { ...updated };
    for (const key of ["id", "record_id", "position", "revision", "needs_remote", "updated_at"]) delete draft[key];
    const errors = validateRule(draft, rule.event_type);
    if (errors.length > 0) return invalid(errors.map((issue) => ({ ...issue, field: `${field}.${issue.field}` })));
    next.push(updated);
  }
  return { rules: next };
}
