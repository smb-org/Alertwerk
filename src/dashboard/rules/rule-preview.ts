import type { Rule, RuleConditions, RuleEventType } from "../../shared/types";

export type RulePreviewResult = (
  | { kind: "alert"; alert_id: number }
  /** Topfi spielt; der Ersatz-Alert liefert den Text und springt ein. */
  | { kind: "topfi"; fallback_alert_id: number }
  | { kind: "none" }
) & { variant?: { index: number; count: number; weight: number } };

export function isPlaybackAction(action: { type: string }): boolean {
  return action.type === "alert" || action.type === "topfi";
}

/**
 * Was die Vorschau einer Regel zeigt: die erzwungene Variante, sonst die erste mit Anteil über 0 %,
 * die einen Alert oder Topfi spielt. Ein Alert unter den Aktionen, die immer laufen, zählt in jeder
 * Variante ohne eigene Wiedergabe mit. Die Anteile müssen zusammen nicht 100 % ergeben.
 */
export function previewOfRule(rule: Pick<Rule, "always_actions" | "choices">, forcedIndex: number | null): RulePreviewResult {
  const { choices } = rule;
  const always = rule.always_actions.find(isPlaybackAction);
  const playbackAt = (index: number) => choices[index]?.actions.find(isPlaybackAction) ?? always;
  const index = shownChoiceIndex(rule, forcedIndex) ?? 0;
  const shown = choices[index];
  const variant = shown && choices.length > 1 ? { variant: { index, count: choices.length, weight: shown.weight_pct } } : {};
  const playback = shown && forcedIndex !== index && shown.weight_pct <= 0 ? undefined : playbackAt(index);
  if (playback?.type === "alert") return { kind: "alert", alert_id: playback.alert_id, ...variant };
  if (playback?.type === "topfi") return { kind: "topfi", fallback_alert_id: playback.fallback_alert_id, ...variant };
  return { kind: "none", ...variant };
}

/** Die Variante, die die Vorschau zeigt; `null`, wenn die Regel keine Varianten hat. */
export function shownChoiceIndex(rule: Pick<Rule, "always_actions" | "choices">, forcedIndex: number | null): number | null {
  const { choices } = rule;
  if (choices.length === 0) return null;
  const always = rule.always_actions.find(isPlaybackAction);
  const withShare = choices.flatMap((choice, index) => choice.weight_pct > 0 ? [index] : []);
  return forcedIndex !== null && choices[forcedIndex] ? forcedIndex
    : withShare.find((at) => choices[at]?.actions.find(isPlaybackAction) ?? always) ?? withShare[0] ?? 0;
}

/**
 * Ob live die neutrale Szene käme: Nur wenn die Bedingungen es eindeutig verlangen. `resolveScene` macht
 * eine gesperrte Person (`ctx.blocked`) und einen anonymen Cheer neutral, einen anonymen Gift-Sub nicht.
 */
export function neutralPreview(eventType: RuleEventType, conditions: RuleConditions): boolean {
  return conditions.all.some((condition) => condition.op === "eq" && condition.value === true &&
    (condition.field === "ctx.blocked" || (eventType === "channel.cheer" && condition.field === "twitch.is_anonymous")));
}
