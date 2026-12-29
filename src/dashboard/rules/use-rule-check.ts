import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { ApiError, request } from "../data/api";
import { readRuleCheck, type RuleCheck, type RuleCheckReply, type RuleCheckResult } from "./rule-check";
import { ruleError } from "./rule-write";

/** So lange ruhen die Eingaben, bevor geprüft wird. */
const REST_MS = 400;

export type RuleCheckOutcome =
  | { kind: "result"; result: RuleCheckResult }
  /** Der Server nimmt den Entwurf so nicht an, oder die Prüfung kam nicht zustande. */
  | { kind: "invalid" | "failed"; reason: string };

/**
 * Prüft von selbst, ob die Regel greift: einmal je Stand, sobald die Eingaben ruhen. `subject` ist die geöffnete Regel; nur zu ihr bleibt
 * das letzte Ergebnis stehen, bis das neue da ist (`pending`). `stamp` nennt, was sonst noch zum Stand gehört. Ohne `check` ruht alles.
 */
export function useRuleCheck({ api, subject, check, stamp, ready }: {
  api: string; subject: string; check: RuleCheck | null; stamp: unknown; ready: boolean;
}): { outcome: RuleCheckOutcome | null; pending: boolean; retry: () => void } {
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const [settled, setSettled] = useState<{ key: string; subject: string; outcome: RuleCheckOutcome } | null>(null);
  const key = check && JSON.stringify([subject, check.path, check.body, stamp, attempt]);
  // Wer zurückkommt, etwa aus einer anderen Ansicht, bekommt einen frischen Stand: Dort können sich Listen geändert haben.
  if (key === null && settled !== null) setSettled(null);
  const pending = key !== null && settled?.key !== key;
  const latest = useRef(check);
  useLayoutEffect(() => { latest.current = check; });

  useEffect(() => {
    if (!pending || !ready) return;
    const controller = new AbortController();
    const run = async () => {
      const asked = latest.current!;
      let outcome: RuleCheckOutcome;
      try {
        outcome = { kind: "result", result: readRuleCheck(asked, await request<RuleCheckReply>(api + asked.path,
          { method: "POST", body: asked.body, signal: controller.signal })) };
      } catch (error) {
        outcome = asked.draft && error instanceof ApiError && error.code === "validation_failed"
          ? { kind: "invalid", reason: ruleError(error, "Der Entwurf lässt sich so nicht speichern und darum nicht prüfen.") }
          : { kind: "failed", reason: ruleError(error, "Die Regel konnte nicht geprüft werden.") };
      }
      // Überholt: Inzwischen gilt ein anderer Stand.
      if (!controller.signal.aborted) setSettled({ key: key!, subject, outcome });
    };
    const timer = window.setTimeout(() => { void run(); }, REST_MS);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [api, key, subject, pending, ready]);

  return { outcome: settled?.subject === subject ? settled.outcome : null, pending, retry };
}
