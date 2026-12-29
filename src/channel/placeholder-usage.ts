import type { Rule } from "../shared/types";
import { isRecord, parseJson } from "./helpers";

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/**
 * Whether a rule names one of the placeholders in its text, its actions, any of its variants or the alerts they play,
 * including the one that stands in for Topfi. In any case, as `renderTemplate` fills them. Damaged rules and alerts are
 * no error, because the migrations ask, too.
 */
export function ruleUsesPlaceholder(ctx: { sql: SqlStorage }, rule: Pick<Rule, "text_override" | "always_actions" | "choices">,
  names: readonly string[]): boolean {
  const pattern = new RegExp(`\\{(?:${names.join("|")})\\}`, "iu");
  const isNamedIn = (value: unknown): boolean => typeof value === "string" ? pattern.test(value)
    : Array.isArray(value) ? value.some(isNamedIn) : isRecord(value) && Object.values(value).some(isNamedIn);
  const actions = [...list(rule.always_actions),
    ...list(rule.choices).flatMap((choice) => isRecord(choice) ? list(choice.actions) : [])];
  if (isNamedIn(rule.text_override) || isNamedIn(actions)) return true;
  const alertIds = new Set(actions.flatMap((action) => !isRecord(action) ? [] : action.type === "alert" ? [action.alert_id]
    : action.type === "topfi" ? [action.fallback_alert_id] : []));
  return [...alertIds].some((id) => {
    if (typeof id !== "number") return false;
    const row = ctx.sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", id).toArray()[0];
    return row !== undefined && isNamedIn(parseJson(row.doc));
  });
}
