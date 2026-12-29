/**
 * Die Testwerte einer Regel samt den eigenen aus dem Fenster „Testwerte“, die eine Quelle für Prüfen, Abspielen,
 * Kurzfassung und Vorschau. Reihenfolge: abgeleitet < eigene < Person; deren Namen legt `rule-test-person.ts` darüber. Ohne React.
 */
import { fieldForCondition, fieldsForEvent, type FieldDescriptor } from "../../shared/catalog";
import { GIFT_RECIPIENT_PATH } from "../../shared/gift-recipient";
import type { PersonalMediaPerson } from "../../shared/personal-media";
import { testedChoices } from "../../shared/rule-test";
import { concreteSubType, isRenewalOnlyField } from "../../shared/subscription";
import type { EventType, Rule, RuleCondition, RuleConditions } from "../../shared/types";
import { presetNumber, testBodyFields, testFields, usablePreset, type TestField } from "../live/test-values";
import { eventLabels } from "../labels";
import { giftTestFields } from "./gift-rules-ui";
import { personLabel } from "./personal-media-draft";
import { ruleTestFields } from "./rule-test-fields";
import { personSendTest } from "./rule-test-person";

export type SubKind = "new" | "renewal";
export const SUB_KIND_TYPES = { new: "channel.subscribe", renewal: "channel.subscription.message" } as const;
const GIFT_EVENT = "channel.subscription.gift";
const fieldNames = (type: EventType) => new Set(fieldsForEvent(type).map(({ field }) => field));
const renewalFields = fieldNames(SUB_KIND_TYPES.renewal);
/** Felder, die es nur beim neuen Sub gibt, etwa `twitch.is_gift` und die eines Upgrades. */
const newOnlyFields = new Set([...fieldNames(SUB_KIND_TYPES.new)].filter((field) => !renewalFields.has(field)));

/** Was im Fenster eingestellt ist: Werte als Text wie im Pult und die Wahl Neu/Resub; `null` folgt den Bedingungen. */
export interface RuleTestInput { values: Record<string, string>; kind: SubKind | null }
export const NO_TEST_INPUT: RuleTestInput = { values: {}, kind: null };

/** Was die Vorschau zeigt. Bedingungen und Werte bleiben getrennt, siehe `testPlaceholders`. */
export interface TestSample { type: EventType; conditions: RuleConditions; values: Record<string, unknown> }

export interface RuleTestValues {
  /** Ereignisart des Tests; `fields` sagen bei einer Sub-Regel dieselbe. */
  type: EventType;
  /** Neu oder Resub; `null` bei anderen Regeln und als Geschenk. */
  kind: SubKind | null;
  /** Die Art, die aus den Bedingungen folgt. */
  presetKind: SubKind | null;
  fields: Record<string, unknown>;
  /** Die abgeleiteten Werte, im Fenster die Vorgabe. */
  defaults: Record<string, unknown>;
  /** Felder, die das Fenster nicht zeigt. */
  hidden: string[];
  /** Wer das Ereignis auslöst, für die Kurzfassung; `null`, wenn es niemanden nennt. */
  who: string | null;
  /** Womit sonst getestet wird, in Worten, etwa „Neuer Sub“ und „Stufe 1“. */
  facts: string[];
  sample: TestSample;
}

/**
 * Ob das, was der Test der Regel spielen kann, Zusatzaktionen hat; `forcedChoice` wie in `testedChoices`. „Ignorieren“ zählt mit, wenn es einen Zähler erhöht: Der Server hält auch das zurück.
 * Topfi ist keine, sondern spielt wie ein Alert; ob `run_fx` darüber entscheidet, sagt `topfiInRuleTest`.
 */
export function hasSideEffects(rule: Pick<Rule, "always_actions" | "choices">, forcedChoice: number | null): boolean {
  return [...rule.always_actions, ...testedChoices(rule, forcedChoice).flatMap((choice) => choice.actions)]
    .some((action) => action.type === "ignore" ? Boolean(action.count_as) : action.type !== "alert" && action.type !== "topfi");
}

export function ruleTestValues(rule: Pick<Rule, "event_type" | "conditions">, catalogFields: FieldDescriptor[], input: RuleTestInput,
  { gift, person }: { gift: boolean; person: PersonalMediaPerson | null }): RuleTestValues {
  const presetKind: SubKind | null = rule.event_type !== "alertwerk.sub" || gift ? null
    : concreteSubType({ conditions: rule.conditions }) === SUB_KIND_TYPES.renewal ? "renewal" : "new";
  const kind = presetKind && (input.kind ?? presetKind);
  const type = gift ? GIFT_EVENT : kind ? SUB_KIND_TYPES[kind] : rule.event_type as EventType;
  const conditions = kind ? { ...rule.conditions, all: conditionsOfKind(rule.conditions.all, kind) } : rule.conditions;
  const derived = ruleTestFields({ event_type: rule.event_type, conditions }, catalogFields);
  const defaults = gift ? giftTestFields(derived) : derived;

  const nameless = person !== null || defaults.is_anonymous === true;
  const values = nameless ? { ...input.values, user_name: "" } : input.values;
  const own = testBodyFields(type, values) ?? {};
  if (Object.hasOwn(own, "cumulative_months")) own["ctx.sub_months"] = own.cumulative_months;
  const fields = { ...defaults, ...own };
  return {
    type, kind, presetKind, defaults, fields, hidden: nameless ? ["user_name"] : [],
    who: person ? personLabel(person) : defaults.is_anonymous === true ? "Anonym" : nameText(type, fields),
    facts: [...(kind ? [eventLabels[type]!] : []), ...(gift ? ["als Geschenk"] : []), ...factTexts(type, fields)],
    sample: { type, values: personSendTest(own, person).fields, conditions: gift ? { ...conditions,
      all: conditions.all.filter((condition) => fieldForCondition(GIFT_EVENT, condition.field) !== undefined) } : conditions }
  };
}

/** Die Bedingungen, als verlangten sie diese Art, ohne die Felder, die nur die andere hat. */
function conditionsOfKind(all: readonly RuleCondition[], kind: SubKind): RuleCondition[] {
  return [{ field: "ctx.sub_kind", op: "eq", value: kind }, ...all.filter(({ field }) => field !== "ctx.sub_kind" &&
    (kind === "renewal" ? !newOnlyFields.has(field) : field !== "ctx.sub_months" && !isRenewalOnlyField(field)))];
}

const isNameField = (field: TestField): boolean => field.kind === "text" && field.path.endsWith("user_name");

function nameText(type: EventType, fields: Record<string, unknown>): string | null {
  const field = (testFields[type] ?? []).find(isNameField);
  return field?.kind === "text" ? String(usablePreset(fields[field.path]) ? fields[field.path] : field.hint) : null;
}

/** Einheit hinter einer Zahl, wo das Feld im Fenster anders heißt oder die Einzahl abweicht. */
const UNITS: Record<string, readonly [one: string, many: string]> = {
  cumulative_months: ["Monat", "Monate"], total: ["Sub", "Subs"], bits: ["Bit", "Bits"], "reward.cost": ["Punkt", "Punkte"]
};

/** Die Werte des Fensters außer dem Namen. Texte nur, wenn sie eingestellt sind oder aus einer Bedingung kommen. */
function factTexts(type: EventType, fields: Record<string, unknown>): string[] {
  return (testFields[type] ?? []).flatMap((field) => {
    const value = fields[field.path];
    if (field.kind === "choice") {
      return [(field.options.find(([option]) => option === String(value)) ?? field.options[0]!)[1]];
    }
    if (field.kind === "number") {
      const number = presetNumber(value, field.value);
      const shown = number.toLocaleString("de-DE");
      const [one, many] = UNITS[field.path] ?? [field.label, field.label];
      return [field.path === "level" ? `${field.label} ${shown}` : `${shown} ${number === 1 ? one : many}`];
    }
    if (isNameField(field) || !usablePreset(value)) return [];
    if (field.path !== GIFT_RECIPIENT_PATH) return [`„${String(value)}“`];
    // Der Beschenkte zählt nur bei genau einem Sub.
    return presetNumber(fields.total, 1) === 1 ? [`an ${String(value)}`] : [];
  });
}
