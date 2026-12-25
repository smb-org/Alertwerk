import { Fragment } from "react";
import type { CSSProperties } from "react";
import type { Rule, RuleAction } from "../../shared/types";
import type { FieldDescriptor } from "../../shared/catalog";
import { actionLabels } from "../labels";
import { choicePlayback } from "./rule-draft";
import { conditionSummary, formatCooldown, playbackColor } from "./rule-summary";
import type { AlertChoice, CounterItem, RuleListItem } from "./rule-types";

function jumpToEditorSection(target: "when" | "what" | "extra" | "pause"): void {
  const id = target === "when" ? "wann" : target === "what" ? "was" : target;
  const section = document.getElementById(id);
  section?.scrollIntoView?.({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start" });
  section?.focus();
}

export function RuleSummary({ draft, fields, lists, alerts, counters, fallback, eventLabel }: {
  draft: Rule; fields: FieldDescriptor[]; lists: RuleListItem[]; alerts: AlertChoice[]; counters: CounterItem[];
  fallback: boolean; eventLabel: string;
}) {
  const extraSummary = (action: RuleAction): string => {
    if (action.type === "counter") return "Zähler „" + (counters.find((item) => item.name === action.counter)?.label ?? action.counter) + "“ erhöhen";
    if (action.type === "chat_reply") return "Im Chat antworten";
    if (action.type === "obs_scene") return "Szene „" + action.scene + "“ wechseln";
    if (action.type === "webhook") return "An Discord senden";
    if (action.type === "ignore") return action.count_as ? "Zähler „" + action.count_as + "“ beim Ignorieren erhöhen" : "Ignorieren";
    return actionLabels[action.type] ?? "Aktion";
  };
  const summaryToken = (target: "when" | "what" | "extra" | "pause", text: string, color?: string) =>
    <button type="button" className="satz-summary-token" data-summary-target={target}
      onClick={() => jumpToEditorSection(target)}>{color && <span className="satz-swatch" style={{ "--satz-color": color } as CSSProperties} />}{text}</button>;
  return <p className="satz-summary" data-summary-sentence aria-live="polite">
    <span>{fallback ? "Sonst, wenn " : "Bei "}</span>{fallback ? summaryToken("when", "keine Regel darüber passt") : <>
      {summaryToken("when", eventLabel)}{draft.conditions.all.map((condition, index) => <Fragment key={condition.field + ":" + index}>
        <span>{index === 0 ? " mit " : " und "}</span>{summaryToken("when", conditionSummary(condition, fields, lists))}
      </Fragment>)}
    </>}
    <span>: </span>{draft.choices.length ? draft.choices.map((choice, index) => {
      const action = choicePlayback(choice);
      const color = playbackColor(action, index);
      const label = action.type === "alert" ? "Alert „" + (alerts.find((alert) => alert.id === action.alert_id)?.name ?? "Alert") + "“"
        : action.type === "topfi" ? "Topfi spricht" : "nichts abspielen";
      return <Fragment key={index}>{index > 0 && <span>, </span>}{summaryToken("what",
        (draft.choices.length > 1 ? String(choice.weight_pct) + " % " : "") + label, color)}</Fragment>;
    }) : summaryToken("what", "nichts abspielen")}
    {draft.always_actions.length > 0 && <><span>, dazu </span>{summaryToken("extra",
      draft.always_actions.map(extraSummary).join(", "))}</>}
    <span>. Danach </span>{summaryToken("pause", formatCooldown(draft.cooldown_s) + (draft.cooldown_s > 0
      ? draft.cooldown_scope === "user" ? " pro Zuschauer" : " für alle" : ""))}.
  </p>;
}
