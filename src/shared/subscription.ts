import type { RuleCondition, RuleConditions } from "./types";

export type ConcreteSubType = "channel.subscribe" | "channel.subscription.message";

type ConditionsInput = { conditions: RuleConditions | readonly RuleCondition[] };
type PayloadInput = { payload: Record<string, unknown> };
type FieldsWithConditionsInput = { fields: Record<string, unknown>; conditions: RuleConditions | readonly RuleCondition[] };

export function concreteSubType(input: ConditionsInput | PayloadInput | FieldsWithConditionsInput): ConcreteSubType {
  if ("payload" in input) return subTypeFromPayload(input.payload);
  if ("fields" in input) {
    const explicit = subTypeFromExplicitFields(input.fields);
    if (explicit) return explicit;
  }
  return subTypeFromConditions(input.conditions);
}

function subTypeFromConditions(conditionSource: RuleConditions | readonly RuleCondition[]): ConcreteSubType {
  const conditions: readonly RuleCondition[] = Array.isArray(conditionSource)
    ? conditionSource as readonly RuleCondition[] : (conditionSource as RuleConditions).all;
  const allowedKinds = new Set(["new", "renewal"]);
  for (const condition of conditions) {
    if (condition.field !== "ctx.sub_kind") continue;
    const accepted = acceptedSubKinds(condition);
    if (accepted) {
      for (const kind of [...allowedKinds]) if (!accepted.has(kind)) allowedKinds.delete(kind);
    }
  }
  if (allowedKinds.size === 1) return eventForKind([...allowedKinds][0]!);
  if (conditions.some((condition) => isRenewalOnlyField(condition.field))) {
    return "channel.subscription.message";
  }
  if (conditions.some((condition) => condition.field === "ctx.sub_months" && !acceptsNewSubMonth(condition))) {
    return "channel.subscription.message";
  }
  return "channel.subscribe";
}

function acceptedSubKinds(condition: RuleCondition): Set<string> | null {
  const value = condition.value;
  if (condition.op === "eq" && (value === "new" || value === "renewal")) return new Set([value]);
  if (condition.op === "neq" && (value === "new" || value === "renewal")) {
    return new Set(value === "new" ? ["renewal"] : ["new"]);
  }
  if (condition.op === "in" && Array.isArray(value)) {
    const accepted = value.filter((kind): kind is string => kind === "new" || kind === "renewal");
    return new Set(accepted);
  }
  if (condition.op === "nin" && Array.isArray(value)) {
    return new Set(["new", "renewal"].filter((kind) => !value.includes(kind)));
  }
  return null;
}

/** Felder, die es nur beim Resub gibt, mit und ohne `twitch.`. */
export function isRenewalOnlyField(field: string): boolean {
  const path = field.startsWith("twitch.") ? field.slice("twitch.".length) : field;
  return path === "ctx.sub_streak_months" || path === "ctx.message" || path === "streak_months" || path === "cumulative_months" ||
    path === "duration_months" || path.startsWith("message.");
}

function acceptsNewSubMonth(condition: RuleCondition): boolean {
  const value = condition.value;
  switch (condition.op) {
    case "eq": return value === 1;
    case "neq": return value !== 1;
    case "gte": return typeof value === "number" && 1 >= value;
    case "lte": return typeof value === "number" && 1 <= value;
    case "between":
      return Array.isArray(value) && typeof value[0] === "number" && typeof value[1] === "number" &&
        value[0] <= 1 && 1 <= value[1];
    case "in": return Array.isArray(value) && value.includes(1);
    case "nin": return Array.isArray(value) && !value.includes(1);
    default: return true;
  }
}

function subTypeFromPayload(payload: Record<string, unknown>): ConcreteSubType {
  for (const candidate of [payload.event_type, payload.type]) {
    if (candidate === "channel.subscribe" || candidate === "channel.subscription.message") return candidate;
  }
  return subTypeFromExplicitFields(payload) ?? "channel.subscribe";
}

function subTypeFromExplicitFields(fields: Record<string, unknown>): ConcreteSubType | null {
  const explicitKind = fields["ctx.sub_kind"] ?? fields.sub_kind;
  if (explicitKind === "new" || explicitKind === "renewal") return eventForKind(explicitKind);
  if (typeof fields["ctx.sub_streak_months"] === "number" ||
      Object.keys(fields).some(isRenewalOnlyField) || isRecord(fields.message)) {
    return "channel.subscription.message";
  }
  const contextMonths = fields["ctx.sub_months"];
  if (typeof contextMonths === "number") return eventForKind(contextMonths === 1 ? "new" : "renewal");
  if (typeof fields.is_gift === "boolean") return "channel.subscribe";
  return null;
}

function eventForKind(kind: string): ConcreteSubType {
  return kind === "renewal" ? "channel.subscription.message" : "channel.subscribe";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
