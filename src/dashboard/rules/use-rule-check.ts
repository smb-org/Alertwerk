import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { ApiError, request } from "../data/api";
import { readRuleCheck, type RuleCheck, type RuleCheckReply, type RuleCheckResult } from "./rule-check";
import { ruleError } from "./rule-write";

/** So lange ruhen die Eingaben, bevor geprüft wird. */
const REST_MS = 400;

export type RuleCheckOutcome =
  | { kind: "result"; result: RuleCheckResult }
  /** Der Server nimmt den Entwurf so nicht an, oder die Prüfung kam nicht zustande. */
  | { kind: "invalid" | "failed"; reason: string };

export interface RuleCheckState {
  outcome: RuleCheckOutcome | null;
  /** Das Ergebnis gilt nicht mehr, ein neues ist unterwegs. */
  pending: boolean;
  /** Der Vergleich mit echten Ereignissen steht noch aus. */
  counting: boolean;
  /** Die Einzelheiten sind aufgeklappt. */
  open: boolean; show: (open: boolean) => void; retry: () => void;
}

/**
 * Prüft von selbst, ob die Regel greift: einmal je Stand, sobald die Eingaben ruhen. `subject` ist die geöffnete Regel; nur zu ihr bleibt
 * das letzte Ergebnis stehen, bis das neue da ist (`pending`). `stamp` nennt, was sonst noch zum Stand gehört. Ohne `check` ruht alles.
 *
 * Den Vergleich mit echten Ereignissen holt nur, wer die Einzelheiten offen hat: beim Aufklappen einmal frisch, dann je Stand.
 */
export function useRuleCheck({ api, subject, check, stamp, ready }: {
  api: string; subject: string; check: RuleCheck | null; stamp: unknown; ready: boolean;
}): RuleCheckState {
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  // `count` zählt, wie oft aufgeklappt wurde: Jedes Mal wird frisch geprüft.
  const [details, setDetails] = useState({ open: false, count: 0 });
  const show = useCallback((open: boolean) => setDetails((current) => ({ open, count: current.count + (open ? 1 : 0) })), []);
  const [settled, setSettled] = useState<{ key: string; subject: string; outcome: RuleCheckOutcome; opening: number | null } | null>(null);
  const key = check && JSON.stringify([subject, check.path, check.body, stamp, attempt]);
  // Wer zurückkommt, etwa aus einer anderen Ansicht, bekommt einen frischen Stand: Dort können sich Listen geändert haben.
  if (key === null && settled !== null) setSettled(null);
  const outcome = settled?.subject === subject ? settled.outcome : null;
  // Mit dem Ergebnis gehen auch seine Einzelheiten und kommen nicht von selbst wieder.
  if (details.open && outcome?.kind !== "result") show(false);
  const opening = details.open ? details.count : null;
  const pending = key !== null && settled?.key !== key;
  const counting = key !== null && opening !== null && (pending || settled?.opening !== opening);
  const latest = useRef(check);
  useLayoutEffect(() => { latest.current = check; });

  useEffect(() => {
    if (!(pending || counting) || !ready) return;
    const controller = new AbortController();
    const run = async () => {
      const asked = latest.current!;
      let outcome: RuleCheckOutcome;
      try {
        outcome = { kind: "result", result: readRuleCheck(asked, await request<RuleCheckReply>(api + asked.path, { method: "POST",
          body: { ...asked.body, ...(opening === null ? { history: false } : {}) }, signal: controller.signal })) };
      } catch (error) {
        outcome = asked.draft && error instanceof ApiError && error.code === "validation_failed"
          ? { kind: "invalid", reason: ruleError(error, "Der Entwurf lässt sich so nicht speichern und darum nicht prüfen.") }
          : { kind: "failed", reason: ruleError(error, "Die Regel konnte nicht geprüft werden.") };
      }
      // Überholt: Inzwischen gilt ein anderer Stand.
      if (!controller.signal.aborted) setSettled({ key: key!, subject, outcome, opening });
    };
    // Beim Aufklappen ruht nichts, da zählt der Klick.
    const timer = window.setTimeout(() => { void run(); }, pending ? REST_MS : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [api, key, subject, pending, counting, opening, ready]);

  return { outcome, pending, counting, open: details.open, show, retry };
}
