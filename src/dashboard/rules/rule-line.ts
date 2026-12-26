// Linien, Zusammenfassungen und Ziele für Linienplan und Regelliste. Ohne React, damit es sich einzeln prüfen lässt.
import { mergeGiftRules } from "../../shared/gift-rules";
import { fieldForCondition } from "../../shared/catalog";
import type { Rule, RuleAction, RuleCondition, RuleEventType } from "../../shared/types";
import { eventLine, type GlyphName } from "../event-log/icons";
import { catalog, eventLabels, operatorLabels } from "../labels";
import { conditionSummary } from "./rule-summary";
import { displayConditionValue, isRecordValue } from "./rule-conditions";
import { choicePlayback } from "./rule-draft";
import { isPlaybackAction } from "./rule-preview";
import type { AlertChoice, CounterItem, RuleListItem } from "./rule-types";

export interface Family {
  label: string; color: string; kinds: readonly RuleEventType[];
  /** Beschriftung des Weges zu den weiteren Arten im Linienplan. */
  more?: string;
}

/** Eine Linie je Familie; weitere Arten sind eigene Gleise, die sich aufklappen lassen. */
export const families: readonly Family[] = [
  { label: "Raid", color: "var(--color-ev-raid)", kinds: ["channel.raid"] },
  { label: "Follower", color: "var(--color-ev-follow)", kinds: ["channel.follow", "alertwerk.follow_wave"], more: "+ Welle" },
  { label: "Sub", color: "var(--color-ev-sub)", kinds: ["alertwerk.sub"] },
  { label: "Verschenkte Subs", color: "var(--color-ev-gift)", kinds: ["channel.subscription.gift"] },
  { label: "Bits", color: "var(--color-ev-bits)", kinds: ["channel.bits.use", "channel.cheer"], more: "+ Cheer" },
  { label: "Kanalpunkte", color: "var(--color-ev-points)", kinds: ["channel.channel_points_custom_reward_redemption.add"] },
  { label: "Hype Train", color: "var(--color-ev-hype)",
    kinds: ["channel.hype_train.begin", "channel.hype_train.progress", "channel.hype_train.end"], more: "+2 Arten" },
  { label: "Chatnachricht", color: "var(--color-ev-chat)", kinds: ["channel.chat.message"] },
  { label: "Shoutout", color: "var(--color-ev-shoutout)", kinds: ["channel.shoutout.create", "channel.shoutout.receive"],
    more: "+ Erhalten" },
  { label: "Test", color: "var(--color-ev-test)", kinds: ["alertwerk.test"] }
];

export const familyIcon = (family: Family): GlyphName => eventLine(family.kinds[0]);

export function familyOf(type: RuleEventType): Family {
  return families.find((family) => family.kinds.includes(type)) ?? families[0]!;
}

export const lineColor = (type: RuleEventType): string => familyOf(type).color;

export const lineName = (type: RuleEventType): string => eventLabels[type] ?? "Ereignis";

/** Die Regeln einer Linie in Prüfreihenfolge, bei verschenkten Subs samt den übernommenen Sub-Regeln. */
export function lineRules(all: readonly Rule[], type: RuleEventType): Rule[] {
  const own = (wanted: RuleEventType) => all.filter((rule) => rule.event_type === wanted).sort((a, b) => a.position - b.position);
  const rules = type === "channel.subscription.gift" ? mergeGiftRules(own(type), own("alertwerk.sub")) : own(type);
  return [...rules.filter((rule) => !rule.is_fallback), ...rules.filter((rule) => rule.is_fallback)];
}

// Einheit in Einzahl, nach „ab“ und sonst in der Mehrzahl.
const viewers = ["Zuschauer", "Zuschauern", "Zuschauer"] as const;
const bits = ["Bit", "Bits", "Bits"] as const;
const together = ["Monat am Stück", "Monaten am Stück", "Monate am Stück"] as const;
const shortUnits: Record<string, readonly [string, string, string]> = {
  "twitch.viewers": viewers, "twitch.viewer_count": viewers, "twitch.bits": bits, "twitch.cheer.bits": bits,
  "twitch.reward.cost": ["Kanalpunkt", "Kanalpunkten", "Kanalpunkte"],
  "twitch.cumulative_months": ["Monat dabei", "Monaten dabei", "Monate dabei"],
  "ctx.sub_months": ["Monat dabei", "Monaten dabei", "Monate dabei"],
  "twitch.streak_months": together, "ctx.sub_streak_months": together,
  "ctx.raid_count": ["früheren Raid", "früheren Raids", "frühere Raids"]
};

/** Die Bedingung so, wie man sie sagt; null, wo nur der ausführliche Text eindeutig ist. */
export function shortCondition(eventType: RuleEventType, { field, op, value }: RuleCondition): string | null {
  if (field === "ctx.local_time" && isRecordValue(value)) {
    return typeof value.from === "string" && typeof value.to === "string" ? `von ${value.from} bis ${value.to}` : null;
  }
  if (field === "ctx.is_live" && typeof value === "boolean" && (op === "eq" || op === "neq")) {
    return value === (op === "eq") ? "nur wenn live" : "nur wenn nicht live";
  }
  if (op === "contains" && typeof value === "string") {
    if (/^twitch\.(from_broadcaster_|chatter_)?user_(name|login)$/.test(field)) return `mit ‚${value}‘ im Namen`;
    return field === "ctx.message" || field === "twitch.message.text" || field === "twitch.message"
      ? `mit ‚${value}‘ in der Nachricht` : null;
  }
  const units = field === "twitch.total" && eventType === "channel.subscription.gift"
    ? ["verschenkten Sub", "verschenkten Subs", "verschenkte Subs"] as const : shortUnits[field];
  if (!units) return null;
  const amount = (count: number, form: 1 | 2) => `${count} ${units[count === 1 ? 0 : form]}`;
  if (op === "between" && Array.isArray(value) && value.length === 2) {
    const [from, to] = value;
    return typeof from === "number" && typeof to === "number" ? `${from} bis ${amount(to, 2)}` : null;
  }
  if (typeof value !== "number") return null;
  if (op === "gte") return "ab " + amount(value, 1);
  if (op === "lte") return "bis " + amount(value, 2);
  return op === "eq" ? "genau " + amount(value, 2) : null;
}

export function conditionText(rule: Rule, condition: RuleCondition, lists: RuleListItem[]): string {
  const fields = catalog[rule.event_type];
  const descriptor = fields.find((field) => field.field === condition.field);
  // Felder, die nur der Server einstellt, tragen trotzdem ihren Namen aus dem Katalog.
  if (!descriptor) {
    const short = shortCondition(rule.event_type, condition);
    if (short !== null) return short;
    const known = fieldForCondition(rule.event_type, condition.field);
    return known ? `${known.label} ${operatorLabels[condition.op] ?? condition.op} ${displayConditionValue(condition.value)}`
      : "Bedingung aus der Servereinrichtung";
  }
  // „ab 20“ zählt nur die weiteren Follows der Welle.
  if (rule.event_type === "alertwerk.follow_wave" && condition.field === "twitch.count" && condition.op === "gte") {
    return "ab " + String(condition.value) + " weiteren Follows in der Welle";
  }
  const short = shortCondition(rule.event_type, condition);
  if (short !== null) return short;
  if (condition.op === "in_list" || condition.op === "not_in_list") {
    const listId = isRecordValue(condition.value) ? condition.value.list_id : null;
    return descriptor.label.replace(/ \(.*\)$/u, "") + (condition.op === "in_list" ? " in " : " nicht in ") +
      (lists.find((list) => list.id === listId)?.name ?? "Liste");
  }
  return descriptor.type === "id" ? descriptor.label + " ausgewählt" : conditionSummary(condition, fields, lists);
}

export function conditionsText(rule: Rule, lists: RuleListItem[] = []): string {
  if (rule.is_fallback) return "Alles, was vorher nicht passt";
  if (rule.is_legacy_fallback === true) return "Aus der Umstellung: alle Verlängerungen";
  if (rule.conditions.all.length === 0) return "Ohne Bedingung: passt immer";
  return rule.conditions.all.map((condition) => conditionText(rule, condition, lists)).join(" und ");
}

export type BranchKind = "alert" | "topfi" | "counter" | "none" | "other";

export interface Branch {
  kind: BranchKind; name: string; share: number | null;
  /** Läuft neben den Anteilen jedes Mal mit. */
  always?: true;
}

function playbackBranch(action: RuleAction, alerts: AlertChoice[]): Omit<Branch, "share"> {
  if (action.type === "alert") return { kind: "alert", name: alerts.find((alert) => alert.id === action.alert_id)?.name ?? "Alert" };
  return action.type === "topfi" ? { kind: "topfi", name: "Topfi" } : { kind: "none", name: "Nichts" };
}

export function actionText(action: RuleAction, counters: CounterItem[]): string | null {
  const counter = (name: string) => counters.find((item) => item.name === name)?.label ?? name;
  if (action.type === "counter") return "Zähler „" + counter(action.counter) + "“";
  if (action.type === "ignore") return action.count_as ? "Zähler „" + counter(action.count_as) + "“" : null;
  if (action.type === "chat_reply") return "Chat-Antwort";
  if (action.type === "obs_scene") return "OBS-Szene";
  return action.type === "webhook" ? "Discord" : null;
}

/** Die Abzweige einer Regel: was am Ziel liegt, mit Anteil, sobald es mehrere gibt. */
export function branches(rule: Rule, alerts: AlertChoice[], counters: CounterItem[] = []): Branch[] {
  const always = rule.always_actions.find(isPlaybackAction);
  const outs: Branch[] = rule.choices.length > 0 ? rule.choices.map((choice) => {
    const action = choicePlayback(choice);
    const shown = action.type === "ignore" && always ? always : action;
    return { ...playbackBranch(shown, alerts), share: rule.choices.length > 1 ? choice.weight_pct : null };
  }) : [{ ...(always ? playbackBranch(always, alerts) : { kind: "none" as const, name: "Nichts" }), share: null }];
  if (!outs.every((out) => out.kind === "none")) return outs;
  const actsOf = (actions: readonly RuleAction[]) => actions.flatMap((action): Branch[] => {
    const name = actionText(action, counters);
    if (name === null) return [];
    return [{ kind: action.type === "counter" || action.type === "ignore" ? "counter" : "other", name, share: null }];
  });
  // Gewichtete Varianten ohne Wiedergabe bleiben einzeln, sonst sähe ihr Tun aus wie „jedes Mal“.
  if (rule.choices.length > 1) {
    const shares = rule.choices.map((choice): Branch => {
      const acts = actsOf(choice.actions);
      return { kind: acts[0]?.kind ?? "none", name: acts.map((act) => act.name).join(", ") || "Nichts", share: choice.weight_pct };
    });
    const always = actsOf(rule.always_actions);
    return always.length === 0 ? shares : [...shares, { kind: always[0]!.kind,
      name: "immer " + always.map((act) => act.name).join(", "), share: null, always: true }];
  }
  const acts = actsOf([...rule.always_actions, ...rule.choices.flatMap((choice) => choice.actions)]);
  return acts.length > 0 ? acts : [{ kind: "none", name: "Nichts", share: null }];
}

export const branchText = (branch: Branch): string => branch.name + (branch.share === null ? "" : " " + String(branch.share) + " %");

/** Die Ausgänge einer Regel als kurze Texte. */
export const outcomes = (rule: Rule, alerts: AlertChoice[], counters: CounterItem[] = []): string[] =>
  branches(rule, alerts, counters).map(branchText);

/** Viele Ausgänge in einer Zeile: der erste und wie viele noch folgen. */
export function destination(rule: Rule, alerts: AlertChoice[], counters: CounterItem[] = []): string {
  const all = branches(rule, alerts, counters);
  const shares = all.filter((out) => !out.always);
  const always = all.find((out) => out.always);
  return branchText(shares[0]!) + (shares.length > 1 ? ", +" + String(shares.length - 1) : "") +
    (always ? ", " + always.name : "");
}
