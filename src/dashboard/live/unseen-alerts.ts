/** Welche Alerts ein Test im Pult abspielen kann, ohne dass jemand etwas davon sieht. Ohne React. */
import { testedChoices } from "../../shared/rule-test";
import type { Rule } from "../../shared/types";
import type { PlacedAlert } from "../scenes/scene-places";
import { alertNowhereText } from "../scenes/scene-texts";

type TestableRule = Pick<Rule, "enabled" | "always_actions" | "choices">;

/** Alerts aus eingeschalteten Regeln, auch als Ersatz für Topfi, die in keiner Szene an sind, je mit dem Grund. */
export function unseenAlerts<T extends PlacedAlert & { id: number }>(rules: readonly TestableRule[],
  alerts: readonly T[]): Array<{ alert: T; reason: string }> {
  const played = new Set(rules.filter(({ enabled }) => enabled)
    .flatMap((rule) => [...rule.always_actions ?? [], ...testedChoices(rule, null).flatMap(({ actions }) => actions)])
    .map((action) => action.type === "alert" ? action.alert_id : action.type === "topfi" ? action.fallback_alert_id : null));
  return alerts.flatMap((alert) => {
    const reason = played.has(alert.id) ? alertNowhereText(alert) : null;
    return reason === null ? [] : [{ alert, reason }];
  });
}
