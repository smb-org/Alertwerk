import { useLayoutEffect, useSyncExternalStore, type KeyboardEvent } from "react";

// Was schwebende Fenster mit Suche und rollender Liste gemeinsam haben.

function onResize(notify: () => void): () => void {
  window.addEventListener("resize", notify);
  return () => { window.removeEventListener("resize", notify); };
}

/** Ob das Fenster des Browsers schmaler als `below` ist. */
export function useIsNarrow(below: number): boolean {
  return useSyncExternalStore(onResize, () => window.innerWidth < below);
}

/** Stellt ein Fenster nach jedem Zeichnen hin und wieder, wenn sich Fenster oder Bildschirmtastatur ändern. */
export function useFollowViewport(place: () => void): void {
  useLayoutEffect(() => {
    place();
    const targets = [window.visualViewport, window].filter((target) => target !== null && target !== undefined);
    for (const target of targets) for (const name of ["resize", "scroll"]) target.addEventListener(name, place);
    return () => {
      for (const target of targets) for (const name of ["resize", "scroll"]) target.removeEventListener(name, place);
    };
  });
}

/**
 * Hält an den rollenden Listen eines Fensters die Marke aus `markMore` aktuell: nach jedem Zeichnen und, wenn sich ihre
 * Maße ändern. Ein Dialog, der erst danach aufgeht, hat beim Zeichnen noch keine.
 */
export function useMarkMore(window_: { current: HTMLElement | null }, lists: string): void {
  useLayoutEffect(() => {
    const found = [...window_.current!.querySelectorAll<HTMLElement>(lists)];
    for (const list of found) markMore(list);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { for (const list of found) markMore(list); });
    for (const list of found) observer.observe(list);
    return () => observer.disconnect();
  });
}

/** Sagt einer rollenden Liste in `.more-below` (float.css), ob unter dem Sichtbaren noch etwas steht. */
export function markMore(list: HTMLElement): void {
  list.parentElement!.toggleAttribute("data-more", list.scrollHeight - list.scrollTop - list.clientHeight > 6);
}

/** Tab und Umschalt+Tab bleiben im Fenster. */
export function wrapTab(event: KeyboardEvent, root: HTMLElement): void {
  const all = [...root.querySelectorAll<HTMLElement>("button,input,select,textarea,a[href]")]
    .filter((item) => item.tabIndex >= 0 && item.closest("[hidden]") === null);
  const edge = event.shiftKey ? all[0] : all.at(-1);
  const at = event.target as HTMLElement;
  if (at !== edge && all.includes(at)) return;
  event.preventDefault();
  (event.shiftKey ? all.at(-1) : all[0])?.focus();
}
