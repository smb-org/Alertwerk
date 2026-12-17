import type { Rule } from "../../shared/types";

export type RulePreviewResult = (
  | { kind: "alert"; alert_id: number }
  | { kind: "topfi" }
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
  const withShare = choices.flatMap((choice, index) => choice.weight_pct > 0 ? [index] : []);
  const index = forcedIndex !== null && choices[forcedIndex] ? forcedIndex
    : withShare.find((at) => playbackAt(at)) ?? withShare[0] ?? 0;
  const shown = choices[index];
  const variant = shown && choices.length > 1 ? { variant: { index, count: choices.length, weight: shown.weight_pct } } : {};
  const playback = shown && forcedIndex !== index && shown.weight_pct <= 0 ? undefined : playbackAt(index);
  if (playback?.type === "alert") return { kind: "alert", alert_id: playback.alert_id, ...variant };
  return { kind: playback?.type === "topfi" ? "topfi" : "none", ...variant };
}
