import type { EventType, Rule } from "../../shared/types";
import { concreteSubType } from "../../shared/subscription";
import { fieldsForRuleEvent, type FieldDescriptor } from "../../shared/catalog";
import { isPersonalMediaCondition } from "../../shared/personal-media";
import { EXPECTED_VERSIONS, parseEvent, subscriptionUpgradeTestStamp } from "../../events";
import { fixtureFor, testFixture } from "../../fixtures";

/** Die Platzhalter, die ein Test mit diesen Werten füllt; Pfade wie in `test-values.ts` und aus `ruleTestFields`. */
export function testPlaceholders(type: EventType, fields: Record<string, unknown> = {}): Record<string, string | number | null> {
  const event = testFixture(type, fields);
  if (type === "channel.subscribe") event.alertwerk_sub = subscriptionUpgradeTestStamp(fields);
  const parsed = parseEvent(type, EXPECTED_VERSIONS[type], event);
  return parsed.ok ? parsed.event.placeholders : {};
}

/** Die Platzhalter, die ein Test dieser Sub-Regel füllt; ein neuer Sub ist ein Erstsub oder, wenn verlangt, ein Upgrade. */
export function subTestPlaceholders(type: EventType, conditions: Rule["conditions"],
  values: Record<string, unknown> = {}): Record<string, string | number | null> {
  return testPlaceholders(type, { ...ruleTestFields({ event_type: "alertwerk.sub", conditions },
    fieldsForRuleEvent("alertwerk.sub")), ...values });
}

export function ruleTestFields(rule: Pick<Rule, "event_type" | "conditions">, fields: FieldDescriptor[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const explicitFields = new Set<string>();
  const conditions = rule.conditions?.all ?? [];
  const fixtureType = rule.event_type === "alertwerk.sub"
    ? concreteSubType({ conditions: rule.conditions ?? { v: 1, all: [] } }) : null;
  const fixtureKind = fixtureType === "channel.subscription.message" ? "renewal" : "new";
  if (rule.event_type === "alertwerk.sub") {
    // A plain first sub, unless a condition asks about an upgrade.
    const upgrade = conditions.some(({ field }) =>
      field === "ctx.upgrade" || field === "ctx.upgrade_kind" || field === "ctx.previous_tier");
    Object.assign(values, { "ctx.sub_kind": fixtureKind,
      "ctx.sub_months": fixtureKind === "renewal" ? fixtureFor("channel.subscription.message").cumulative_months : 1,
      "ctx.upgrade": upgrade, "ctx.upgrade_kind": upgrade ? "tier" : "none",
      "ctx.previous_tier": upgrade ? "1000" : null, "ctx.duration_months": 1 });
  }
  for (const condition of conditions) {
    if (condition.op === "in_list" || condition.op === "not_in_list" || isPersonalMediaCondition(condition)) continue;
    const isTwitchField = condition.field.startsWith("twitch.");
    const isUpgradeField = rule.event_type === "alertwerk.sub" && condition.field !== "ctx.sub_kind" &&
      ["ctx.upgrade", "ctx.upgrade_kind", "ctx.previous_tier", "ctx.duration_months"].includes(condition.field);
    const isSubField = rule.event_type === "alertwerk.sub" &&
      ["ctx.sub_kind", "ctx.sub_months", "ctx.sub_streak_months"].includes(condition.field);
    if (!isTwitchField && !isUpgradeField && !isSubField) continue;
    const descriptor = fields.find((item) => item.field === condition.field);
    let value = condition.value;
    if (Array.isArray(value)) value = value[0] ?? "";
    const enumAlternative = descriptor?.type === "enum"
      ? descriptor.enumValues?.find((item) => !((condition.op === "neq" ? [condition.value] :
        Array.isArray(condition.value) ? condition.value : [condition.value]).includes(item)))
      : undefined;
    if (condition.field === "ctx.sub_kind") {
      explicitFields.add(condition.field);
      continue;
    }
    if (condition.op === "neq" && isUpgradeField) {
      if (condition.field === "ctx.upgrade") value = condition.value !== true;
      else if (descriptor?.type === "enum") value = enumAlternative ?? value;
      else value = typeof value === "number" ? value + 1 : value;
    } else if (condition.op === "neq") {
      value = descriptor?.type === "enum" ? enumAlternative ?? value
        : typeof value === "number" ? value + 1 : String(value) === "Preview" ? "Preview 2" : "Preview";
    }
    else if ((condition.op === "gte" || condition.op === "lte") && Number.isFinite(Number(value))) value = Number(value);
    else if (condition.op === "between") {
      if (descriptor?.type !== "int" || !Array.isArray(condition.value) ||
          !condition.value.every((item) => Number.isSafeInteger(item))) continue;
      const low = condition.value[0] as number;
      const high = condition.value[1] as number;
      value = Math.min(Math.floor(high), Math.max(Math.ceil(low), Math.ceil(low)));
    } else if (condition.op === "in" && Array.isArray(condition.value)) value = condition.value[0] ?? "";
    else if (condition.op === "nin") value = descriptor?.type === "int" ? 999
      : descriptor?.type === "enum" ? enumAlternative ?? value : "Preview";
    else if (condition.op === "contains") value = String(value || "Preview");
    const fixtureField = isTwitchField ? condition.field.slice(7) : condition.field;
    values[fixtureField] = value;
    explicitFields.add(fixtureField);
  }
  if (rule.event_type === "alertwerk.sub" && values["ctx.sub_kind"] === "renewal") {
    if (Object.hasOwn(values, "ctx.sub_months") && !explicitFields.has("cumulative_months")) {
      values.cumulative_months = values["ctx.sub_months"];
    }
    if (Object.hasOwn(values, "ctx.sub_streak_months") && !explicitFields.has("streak_months")) {
      values.streak_months = values["ctx.sub_streak_months"];
    }
  }
  if (values["ctx.upgrade"] === false) {
    values["ctx.upgrade_kind"] = "none";
    values["ctx.previous_tier"] = null;
  }
  return values;
}
