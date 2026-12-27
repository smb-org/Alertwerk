import type { KeyboardEvent } from "react";
import { Icon } from "./icons";

// Alles rund ums Schließen der schwebenden Fenster (`.float`).

/** Escape schließt das Fenster eines `<details>` und gibt den Fokus an seinen Auslöser zurück. */
export function closeDetailsOnEscape(event: KeyboardEvent<HTMLDetailsElement>): void {
  if (event.key !== "Escape" || !event.currentTarget.open) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.open = false;
  event.currentTarget.querySelector("summary")?.focus();
}

/**
 * Ein Klick daneben schließt jedes offene `<details>` mit Fenster; der Klick selbst wirkt weiter. `pointerdown` statt
 * `blur`: Safari gibt Knöpfen beim Klick keinen Fokus, und ein Ziehen, das im Fenster beginnt, schließt so nicht.
 * Was außerhalb steht und trotzdem zum Fenster gehört, fasst `data-window-scope` zusammen.
 */
function closeOutside(event: Event): void {
  const target = event.target;
  // Rückfragen und Auswahldialoge, die ein Fenster öffnet, zählen nicht als daneben.
  if (!(target instanceof Element) || target.closest("dialog")) return;
  for (const details of document.querySelectorAll<HTMLDetailsElement>("details[open]")) {
    if (details.querySelector(":scope > .float") && !(details.closest("[data-window-scope]") ?? details).contains(target)) {
      details.open = false;
    }
  }
}
if (typeof document !== "undefined") document.addEventListener("pointerdown", closeOutside, true);

/** Der Schließen-Knopf oben rechts in Fenstern mit Inhalt. Ohne `onClose` schließt er sein `<details>`. */
export function CloseButton({ onClose }: { onClose?: () => void }) {
  return <button type="button" className="float-close" aria-label="Schließen" onClick={(event) => {
    if (onClose) { onClose(); return; }
    const details = event.currentTarget.closest("details")!;
    details.open = false;
    details.querySelector("summary")?.focus();
  }}><Icon name="close" size={18} /></button>;
}
