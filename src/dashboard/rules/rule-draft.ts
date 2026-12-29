import type { Rule, RuleAction, RuleEventType } from "../../shared/types";
import { catalog } from "../labels";
import { addPersonalTable } from "./personal-media-draft";
import { isPlaybackAction } from "./rule-preview";
import { parseConditionValue } from "./rule-conditions";
import type { ActionDraft, AlertChoice, CounterItem, RuleDraft, WebhookTarget } from "./rule-types";

export function makeBlankRule(eventType: RuleEventType, alertId: number): Rule {
  return {
    id: 0, event_type: eventType, position: 0, enabled: true, name: "",
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
    is_fallback: false, include_gifts: false, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }],
    needs_remote: false, tts_user_text: null, updated_at: 0, revision: 0
  };
}

/** Die Vorlagen aus „Aus Vorlage“ in der Reihenfolge des Menüs; `eventType` nennt die einzige erlaubte Regelart. */
export const RULE_TEMPLATES: ReadonlyArray<{ kind: string; eventType?: RuleEventType }> = [
  { kind: "Bot-Schutz" },
  { kind: "Stammraider", eventType: "channel.raid" },
  { kind: "Erster Sub", eventType: "alertwerk.sub" },
  { kind: "Upgrade", eventType: "alertwerk.sub" },
  { kind: "Topfi teilweise", eventType: "alertwerk.sub" },
  { kind: "Persönliche Videos", eventType: "alertwerk.sub" }
];

export function ruleTemplateAllowed(kind: string, eventType: RuleEventType): boolean {
  const template = RULE_TEMPLATES.find((item) => item.kind === kind);
  return template !== undefined && (template.eventType ?? eventType) === eventType;
}

/** Entwurf zu einer Vorlage aus „Aus Vorlage“. */
export function makeTemplateRule(kind: string, eventType: RuleEventType, alerts: AlertChoice[]): Rule {
  const next = makeBlankRule(eventType, alerts[0]?.id ?? 0);
  next.name = kind;
  if (kind === "Bot-Schutz") {
    next.conditions.all = [{ field: "ctx.blocked", op: "eq", value: true }];
    next.always_actions = [];
    next.choices = [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }];
  } else if (kind === "Erster Sub") {
    next.conditions.all = [
      { field: "ctx.sub_kind", op: "eq", value: "new" },
      { field: "ctx.first_sub", op: "eq", value: true }
    ];
  } else if (kind === "Upgrade") {
    next.conditions.all = [
      { field: "ctx.sub_kind", op: "eq", value: "new" },
      { field: "ctx.upgrade", op: "eq", value: true }
    ];
  } else if (kind === "Topfi teilweise") {
    next.conditions.all = [{ field: "ctx.sub_kind", op: "eq", value: "new" }];
    next.always_actions = [];
    next.choices = [
      { weight_pct: 30, actions: [{ type: "topfi", fallback_alert_id: alerts[0]?.id ?? 0, after_busy: "fallback" }] },
      { weight_pct: 70, actions: [{ type: "alert", alert_id: alerts[0]?.id ?? 0 }] }
    ];
  } else if (kind === "Persönliche Videos") {
    return addPersonalTable(next);
  } else if (kind === "Stammraider") {
    next.conditions.all = [{ field: "twitch.viewers", op: "gte", value: 10 }];
  }
  return next;
}

const COPY_SUFFIX = " (Kopie)";
const NAME_LIMIT = 80;

/** Name einer Kopie. Namen dürfen doppelt vorkommen; ein zu langer wird vor dem Zusatz gekürzt. */
export function copyName(name: string): string {
  const base = name.trim().slice(0, NAME_LIMIT - COPY_SUFFIX.length);
  // Kein halbes Emoji am Schnitt.
  return base.replace(/[\uD800-\uDBFF]$/u, "").trimEnd() + COPY_SUFFIX;
}

/** Neue Regel mit dem Inhalt von `shown`, wie der Editor ihn zeigt. `original` ist der gespeicherte Stand derselben Regel. */
export function makeRuleCopy(original: Rule, shown: Rule = original): RuleDraft {
  const { event_type, enabled, conditions, text_override, cooldown_s, cooldown_scope, priority, include_gifts, always_actions,
    choices, tts_user_text } = structuredClone(normalizeRuleForSentenceEditor(shown));
  return { ...makeBlankRule(event_type, 0), enabled, conditions, text_override, cooldown_s, cooldown_scope, priority,
    include_gifts, always_actions, choices, tts_user_text, name: copyName(shown.name.trim() || original.name), copy_of: original.record_id };
}

export function rulePayload(rule: Rule, original?: Rule): Record<string, unknown> {
  const conditions = {
    ...rule.conditions,
    all: rule.conditions.all.map((condition) => {
      const descriptor = catalog[rule.event_type].find((field) => field.field === condition.field);
      // Bedingungen, die der Katalog nicht kennt, gehen unverändert zurück an den Server.
      const isRawMultiValue = descriptor !== undefined && typeof condition.value === "string" && ["in", "nin", "between"].includes(condition.op) &&
        condition.field !== "ctx.combo" && condition.field !== "ctx.local_time";
      return isRawMultiValue
        ? { ...condition, value: parseConditionValue(condition, condition.value as string, descriptor) }
        : condition;
    })
  };
  const preserveOriginalChoices = original && !original.always_actions.some(isPlaybackAction) &&
    JSON.stringify(rule.choices) === JSON.stringify(normalizeRuleForSentenceEditor(original).choices) &&
    (rule.always_actions.length > 0 || original.choices.some((choice) => choice.actions.length > 0));
  return {
    event_type: rule.event_type, name: rule.name.trim(), enabled: rule.enabled, priority: rule.priority,
    conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
    cooldown_scope: rule.cooldown_scope, tts_user_text: rule.tts_user_text,
    ...(rule.event_type === "alertwerk.sub" ? { include_gifts: rule.include_gifts } : {}),
    always_actions: rule.always_actions,
    choices: preserveOriginalChoices ? original.choices : rule.choices,
    expected_revision: rule.id > 0 ? rule.revision : 0,
    ...(rule.id > 0 && rule.record_id ? { expected_record_id: rule.record_id } : {})
  };
}

export function normalizeRuleForSentenceEditor(rule: Rule): Rule {
  const migrated = moveAlwaysPlaybackIntoChoices(rule);
  if (migrated.choices.length > 0) return migrated;
  return { ...migrated, choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }] };
}

export function moveAlwaysPlaybackIntoChoices(rule: Rule): Rule {
  const playback = rule.always_actions.find(isPlaybackAction);
  const always_actions = playback
    ? rule.always_actions.filter((action) => !isPlaybackAction(action))
    : rule.always_actions;
  const choices: Rule["choices"] = playback
    ? rule.choices.length === 0
      ? [{ weight_pct: 100, actions: [playback] }]
      : rule.choices.map((choice) => choice.actions.some(isPlaybackAction)
        ? choice : { ...choice, actions: [...choice.actions, playback] })
    : rule.choices;
  return always_actions === rule.always_actions && choices === rule.choices
    ? rule : { ...rule, always_actions, choices };
}

export function distributeShares(shares: number[], target: number): number[] {
  if (shares.length === 0) return [];
  const total = shares.reduce((sum, share) => sum + Math.max(0, share), 0);
  const exact = total > 0 ? shares.map((share) => Math.max(0, share) / total * target)
    : shares.map(() => target / shares.length);
  const result = exact.map(Math.floor);
  let remainder = target - result.reduce((sum, share) => sum + share, 0);
  const order = exact.map((share, index) => ({ index, fraction: share - Math.floor(share) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (const item of order) {
    if (remainder <= 0) break;
    result[item.index]! += 1;
    remainder -= 1;
  }
  return result;
}

/** Die Abspielaktion einer Variante, sonst „nichts abspielen“. */
export const choicePlayback = (choice: Rule["choices"][number]): RuleAction => choice.actions.find(isPlaybackAction) ??
  choice.actions.find(isNoopIgnore) ?? { type: "ignore", count_as: null };

export function isNoopIgnore(action: RuleAction): boolean {
  return action.type === "ignore" && action.count_as === null;
}

export function replaceChoicePlayback(actions: RuleAction[], playback: RuleAction): RuleAction[] {
  const index = actions.findIndex(isPlaybackAction);
  if (index < 0) return [...actions, playback];
  return actions.flatMap((action, at) => isPlaybackAction(action) ? at === index ? [playback] : [] : [action]);
}

export function toRuleAction(action: ActionDraft): RuleAction {
  return action as unknown as RuleAction;
}

export function makeSideEffect(type: string, counters: CounterItem[], targets: WebhookTarget[], sceneNames: string[]): RuleAction {
  if (type === "counter") return { type, counter: counters[0]?.name ?? "", delta: 1 };
  if (type === "chat_reply") return { type, mode: "fixed", text: "" };
  if (type === "obs_scene") return { type, scene: sceneNames[0] ?? "" };
  if (type === "ignore") return { type, count_as: null };
  return { type: "webhook", target_id: targets[0]?.target_id ?? "", template: "" };
}

export function customCooldownValue(seconds: number): { value: string; unit: number } {
  if (seconds === 0 || [60, 3_600, 86_400].includes(seconds)) return { value: "", unit: 60 };
  for (const unit of [86_400, 3_600, 60, 1]) {
    if (seconds % unit === 0) return { value: String(seconds / unit), unit };
  }
  return { value: String(seconds), unit: 1 };
}

export function cooldownValueInUnit(seconds: number, unit: number): string {
  return seconds === 0 ? "" : String(seconds / unit);
}
