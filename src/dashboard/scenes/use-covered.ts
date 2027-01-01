/** Nimmt aus der Tab-Reihenfolge, was „Alert testen“ in der Spalte der Einstellungen verdeckt. */
import { useLayoutEffect, useRef, type RefObject } from "react";

const STOPS = "button,input,select,textarea,summary,a[href],[tabindex='0']";
/** Bildauswahl und Farbwähler stehen im Dokument in der Spalte, zu sehen sind sie in der obersten Ebene. Geschlossen haben sie keine Höhe. */
const ON_TOP = "dialog,[popover]";

/** Erreichbar bleibt, was unter dem Fenster steht oder sich darunter hervorrollen lässt. */
function cover(column: HTMLElement, bottom: number): void {
  const top = column.getBoundingClientRect().top - column.scrollTop;
  const height = Math.max(0, bottom - column.getBoundingClientRect().top);
  // Was den Fokus bekommt, rollt der Browser unter das Fenster, nicht dahinter.
  column.style.scrollPaddingTop = height > 0 ? `${String(height)}px` : "";
  for (const stop of column.querySelectorAll<HTMLElement>(STOPS)) {
    const box = stop.getBoundingClientRect();
    const isCovered = box.height > 0 && stop.closest(ON_TOP) === null && box.top + box.height / 2 - top < height;
    // Wer gerade dort ist, verliert den Fokus nicht.
    stop.toggleAttribute("inert", isCovered && stop !== document.activeElement);
  }
}

function uncover(column: HTMLElement): void {
  column.style.scrollPaddingTop = "";
  for (const stop of column.querySelectorAll("[inert]")) stop.removeAttribute("inert");
}

/** `isOver`: Das Fenster liegt gerade über der Spalte. */
export function useCovered(columnRef: RefObject<HTMLElement | null>, isOver: boolean): void {
  const update = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    const column = columnRef.current;
    if (!isOver || !column) return;
    const over = document.querySelector<HTMLElement>("[data-scene-test-window]");
    if (!over) return;
    update.current = () => cover(column, over.getBoundingClientRect().bottom);
    // Auf- und Zugeklapptes zeichnet die Spalte allein neu.
    const changes = new MutationObserver(() => update.current());
    changes.observe(column, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "open"] });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => update.current());
    sizes?.observe(over);
    sizes?.observe(column);
    return () => {
      changes.disconnect();
      sizes?.disconnect();
      update.current = () => undefined;
      uncover(column);
    };
  }, [columnRef, isOver]);
  // Mit jedem Zeichnen kann in der Spalte etwas anderes stehen.
  useLayoutEffect(() => update.current());
}
