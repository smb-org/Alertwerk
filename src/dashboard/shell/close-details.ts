import type { KeyboardEvent } from "react";

/** Escape schließt das Fenster eines `<details>` und gibt den Fokus an seinen Auslöser zurück. */
export function closeDetailsOnEscape(event: KeyboardEvent<HTMLDetailsElement>): void {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.stopPropagation();
  event.currentTarget.open = false;
  event.currentTarget.querySelector("summary")?.focus();
}
