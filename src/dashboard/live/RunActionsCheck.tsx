import { useId, type ComponentProps } from "react";
import "../styles/test-values.css";

export const RUN_ACTIONS_ASK = "Die Zusatzaktionen wirken echt, etwa im Chat oder in Discord. Test senden?";
/** Statt `RUN_ACTIONS_ASK`, wenn der Haken nur über Topfi entscheidet. */
export const RUN_TOPFI_ASK = "Fällt die Wahl auf Topfi, spricht Topfi wirklich. Test senden?";
export const TOPFI_FALLBACK_NOTE = "Ohne Haken spielt statt Topfi der Ersatz-Alert.";
const HINT = "Chat, Discord, OBS-Szene, Zähler. Der Alert spielt immer.";
const TOPFI_HINT = "Chat, Discord, OBS-Szene, Zähler, Topfi. " + TOPFI_FALLBACK_NOTE;

/**
 * Haken neben einem Test, im Pult und an der Regel. `topfi`: Er entscheidet auch über Topfi, weil nicht feststeht, was
 * der Test spielt. `compact`: Der Hinweis steht nur im Tooltip und für Screenreader.
 */
export function RunActionsCheck({ checked, onChange, topfi, compact = false, className, ...input }: {
  checked: boolean; onChange: (value: boolean) => void; topfi: boolean; compact?: boolean; className?: string;
} & Omit<ComponentProps<"input">, "onChange">) {
  const hintId = useId();
  const hint = topfi ? TOPFI_HINT : HINT;
  return <div className="run-actions">
    <label className={className} title={compact ? hint : undefined}><input type="checkbox" {...input} checked={checked}
      aria-describedby={hintId} onChange={(event) => onChange(event.currentTarget.checked)} />Zusatzaktionen ausführen</label>
    <small id={hintId} className={compact ? "sr-only" : undefined}>{hint}</small>
  </div>;
}
