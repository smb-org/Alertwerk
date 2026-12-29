import { useId, type ComponentProps } from "react";
import "../styles/test-values.css";

export const RUN_ACTIONS_ASK = "Die Zusatzaktionen wirken echt, etwa im Chat oder in Discord. Test senden?";
const HINT = "Chat, Discord, OBS-Szene, Zähler, Topfi. Der Alert spielt immer.";

/** Haken neben einem Test, im Pult und an der Regel. `compact`: Der Hinweis steht nur im Tooltip und für Screenreader. */
export function RunActionsCheck({ checked, onChange, compact = false, className, ...input }: {
  checked: boolean; onChange: (value: boolean) => void; compact?: boolean; className?: string;
} & Omit<ComponentProps<"input">, "onChange">) {
  const hintId = useId();
  return <div className="run-actions">
    <label className={className} title={compact ? HINT : undefined}><input type="checkbox" {...input} checked={checked}
      aria-describedby={hintId} onChange={(event) => onChange(event.currentTarget.checked)} />Zusatzaktionen ausführen</label>
    <small id={hintId} className={compact ? "sr-only" : undefined}>{HINT}</small>
  </div>;
}
