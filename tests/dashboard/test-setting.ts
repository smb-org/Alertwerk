import { fireEvent } from "@testing-library/react";
import { expect, vi } from "vitest";

/** Ein Bedienelement aus dem Fenster „Testwerte“ einer Regel; öffnet das Fenster, wenn es zu ist. */
export function testSetting<T = HTMLInputElement>(selector: string): T | null {
  if (!document.querySelector("dialog.lv-values")) fireEvent.click(document.querySelector("[data-test-summary]")!);
  return document.querySelector("dialog.lv-values " + selector) as T | null;
}

/** Was neben den Testwerten steht: ob die Regel greift; `null`, solange dort nichts steht. */
export const ruleAnswer = (): string | null => document.querySelector("[data-rule-answer]")?.textContent ?? null;

/** Wartet, bis die Regel von selbst geprüft ist, und gibt zurück, was dann dort steht. */
export async function ruleAnswered(): Promise<string> {
  await vi.waitFor(() => expect(document.querySelector("[data-rule-answer]")?.getAttribute("aria-busy")).toBe("false"), { timeout: 3_000 });
  return ruleAnswer()!;
}

/** Wartet auf das Ergebnis und klappt es auf, bis auch der Vergleich mit echten Ereignissen da ist. */
export async function openRuleCheck(): Promise<void> {
  await ruleAnswered();
  if (!document.querySelector("[data-rule-verdict]")) fireEvent.click(document.querySelector("[data-rule-check]")!);
  expect(document.querySelector("[data-rule-verdict]")).not.toBeNull();
  await vi.waitFor(() => expect(document.querySelector("[data-rule-history]")?.textContent ?? "").not.toContain("wird geprüft"), { timeout: 3_000 });
}
