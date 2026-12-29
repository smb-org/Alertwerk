import { fireEvent } from "@testing-library/react";

/** Ein Bedienelement aus dem Fenster „Testwerte“ einer Regel; öffnet das Fenster, wenn es zu ist. */
export function testSetting<T = HTMLInputElement>(selector: string): T | null {
  if (!document.querySelector("dialog.lv-values")) fireEvent.click(document.querySelector("[data-test-summary]")!);
  return document.querySelector("dialog.lv-values " + selector) as T | null;
}
