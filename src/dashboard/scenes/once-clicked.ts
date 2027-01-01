import type { KeyboardEvent, MouseEvent } from "react";

/** Eine gehaltene Eingabetaste löst keinen weiteren Klick aus, auch nicht dort, wohin der Fokus inzwischen gesprungen ist. */
export function ignoreHeldEnter(event: KeyboardEvent): boolean {
  const isHeld = event.key === "Enter" && event.repeat;
  if (isHeld) event.preventDefault();
  return isHeld;
}

/**
 * Für Knöpfe, die umschalten oder sofort schreiben: Ein Doppelklick zählt einmal, sonst höbe der zweite Klick den ersten
 * auf oder träfe das, was dem Knopf danach gilt, ebenso eine gehaltene Eingabetaste. Der Klick erreicht die Zeile darum nicht.
 */
export function onceClicked(run: () => void) {
  return {
    onClick: (event: MouseEvent) => {
      event.stopPropagation();
      if (event.detail <= 1) run();
    },
    onKeyDown: (event: KeyboardEvent) => { ignoreHeldEnter(event); }
  };
}
