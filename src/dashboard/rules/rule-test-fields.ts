import { ruleEventTypeFor, type EventType, type Rule } from "../../shared/types";
import { concreteSubType } from "../../shared/subscription";
import { fieldsForRuleEvent, type FieldDescriptor } from "../../shared/catalog";
import { isPersonalMediaCondition } from "../../shared/personal-media";
import { EXPECTED_VERSIONS, parseEvent, subscriptionUpgradeTestStamp } from "../../events";
import { fixtureFor, fixtureValue, giftTestStamp, SAMPLE, testFixture } from "../../fixtures";
import { normalizePolicyText } from "../../text-policy";

type Placeholders = Record<string, string | number | null>;

function parsedPlaceholders(type: EventType, fields: Record<string, unknown>): Placeholders | null {
  const event = testFixture(type, fields);
  if (type === "channel.subscribe") event.alertwerk_sub = subscriptionUpgradeTestStamp(fields);
  if (type === "channel.subscription.gift") event.alertwerk_gift = giftTestStamp(fields);
  const parsed = parseEvent(type, EXPECTED_VERSIONS[type], event);
  return parsed.ok ? parsed.event.placeholders : null;
}

/**
 * Die Platzhalter, die ein Test füllt, die eine Stelle für Vorschauen und Beispielstimme. `conditions` sind die der
 * Regel, `values` eigene Testwerte darüber; Pfade wie in `test-values.ts`. Ergibt eine unfertige Bedingung kein
 * gültiges Ereignis, gelten die eigenen Werte allein, notfalls das Beispielereignis.
 */
export function testPlaceholders(type: EventType, conditions?: Rule["conditions"],
  values: Record<string, unknown> = {}): Placeholders {
  const ruleType = ruleEventTypeFor(type);
  const derived = conditions && ruleType
    ? ruleTestFields({ event_type: ruleType, conditions }, fieldsForRuleEvent(ruleType)) : {};
  return parsedPlaceholders(type, { ...derived, ...values }) ?? parsedPlaceholders(type, values) ?? parsedPlaceholders(type, {})!;
}

/**
 * `testPlaceholders` zum Anzeigen: Die Beispielnachricht im Chat ist kein Befehl, deshalb stehen in `{command}` und
 * `{args}` Beispiele. Gesprochen werden sie nie, und `{event}` bleibt der echte Satz.
 */
export function shownPlaceholders(...input: Parameters<typeof testPlaceholders>): Placeholders {
  const placeholders = testPlaceholders(...input);
  return input[0] === "channel.chat.message" && placeholders.message === SAMPLE.message
    ? { ...placeholders, command: SAMPLE.command, args: SAMPLE.args } : placeholders;
}

/** Ein Beispielwert, der nicht in `excluded` steht: der des Beispielereignisses, sonst ein anderer passender. */
function sampleExcept(type: EventType, path: string, isId: boolean, excluded: readonly unknown[]): unknown {
  // Gröber als der Vergleich der Regeln: Was hier verschieden ist, ist es dort auch.
  const comparable = (value: unknown): unknown => typeof value === "string" ? normalizePolicyText(value).toLowerCase() : value;
  const taken = new Set(excluded.map(comparable));
  const others: string[] = isId ? []
    : path.endsWith("_login") ? [SAMPLE.viewer.login, SAMPLE.guest.login]
      : path.endsWith("_name") ? [SAMPLE.viewer.name, SAMPLE.guest.name]
        : path === "message" || path === "message.text" || path === "user_input" ? [SAMPLE.otherMessage] : ["Beispiel"];
  const found = [fixtureValue(fixtureFor(type), path), ...others]
    .find((value) => ["string", "number", "boolean"].includes(typeof value) && !taken.has(comparable(value)));
  if (found !== undefined) return found;
  let count = 2;
  const numbered = (): string => `${others.at(-1) ?? ""}${String(count)}`;
  while (taken.has(comparable(numbered()))) count += 1;
  return numbered();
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
    // Alles, was „ist nicht“ und „ist keines von“ an diesem Feld ausschließen, auch in anderen Bedingungen.
    const excluded: unknown[] = conditions.filter(({ field, op }) => field === condition.field && (op === "neq" || op === "nin"))
      .flatMap((item) => item.value as unknown);
    const sample = (): unknown => sampleExcept(fixtureType ?? rule.event_type as EventType,
      condition.field.replace(/^twitch\./u, ""), descriptor?.type === "id", excluded);
    let value: unknown = condition.value;
    if (Array.isArray(value)) value = value[0] ?? "";
    const enumAlternative = descriptor?.type === "enum"
      ? descriptor.enumValues?.find((item) => !excluded.includes(item)) : undefined;
    const freeNumber = (start: number): number => excluded.reduce<number>((free) => excluded.includes(free) ? free + 1 : free, start);
    if (condition.field === "ctx.sub_kind") {
      explicitFields.add(condition.field);
      continue;
    }
    if (condition.op === "neq" && isUpgradeField) {
      if (condition.field === "ctx.upgrade") value = condition.value !== true;
      else if (descriptor?.type === "enum") value = enumAlternative ?? value;
      else value = typeof value === "number" ? freeNumber(value + 1) : value;
    } else if (condition.op === "neq") {
      value = descriptor?.type === "enum" ? enumAlternative ?? value
        : typeof value === "number" ? freeNumber(value + 1) : sample();
    }
    else if ((condition.op === "gte" || condition.op === "lte") && Number.isFinite(Number(value))) value = Number(value);
    else if (condition.op === "between") {
      if (descriptor?.type !== "int" || !Array.isArray(condition.value) ||
          !condition.value.every((item) => Number.isSafeInteger(item))) continue;
      const low = condition.value[0] as number;
      const high = condition.value[1] as number;
      value = Math.min(Math.floor(high), Math.max(Math.ceil(low), Math.ceil(low)));
    } else if (condition.op === "in" && Array.isArray(condition.value)) value = condition.value[0] ?? "";
    else if (condition.op === "nin") value = descriptor?.type === "int" ? freeNumber(999)
      : descriptor?.type === "enum" ? enumAlternative ?? value
        : sample();
    else if (condition.op === "contains") value = String(value || sample());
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
