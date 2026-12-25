import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { hashOf, viewFromHash, type ViewId } from "./views";

/**
 * Jede Ansicht hat ihre Adresse im Hash. `history.state.view` zählt die Einträge mit, damit ein abgelehntes
 * "Zurück" oder "Vorwärts" genau dorthin zurückgeht und der Verlauf unverändert bleibt. Ein Eintrag ohne Zahl
 * stammt aus einer von Hand geänderten Adresse und liegt hinter dem aktuellen.
 */
export function useViewHistory(canLeave: (from: ViewId, to: ViewId) => boolean): [ViewId, (view: ViewId) => boolean, (view: ViewId) => void] {
  const [view, setView] = useState<ViewId>(() => viewFromHash(window.location.hash));
  const current = useRef(view);
  const index = useRef(0);
  const guard = useRef(canLeave);
  useLayoutEffect(() => { guard.current = canLeave; });

  /** Wechselt ohne Rückfrage, etwa für den Umweg über die Medien, bei dem der Entwurf erhalten bleibt. */
  function show(next: ViewId): void {
    if (next !== current.current) {
      // Erst jetzt bekommt auch der Ausgangseintrag seine Zahl.
      window.history.replaceState({ view: index.current }, "", window.location.href);
      index.current += 1;
      window.history.pushState({ view: index.current }, "", hashOf(next));
    }
    current.current = next;
    setView(next);
  }

  function select(next: ViewId): boolean {
    if (!guard.current(current.current, next)) return false;
    show(next);
    return true;
  }

  useEffect(() => {
    let returning = false;
    const stored: unknown = window.history.state?.view;
    index.current = typeof stored === "number" ? stored : 0;
    const address = window.location.hash;
    if (address && address !== hashOf(current.current)) {
      window.history.replaceState(window.history.state, "", hashOf(current.current));
    }
    const onPopState = (event: PopStateEvent) => {
      if (returning) { returning = false; return; }
      const state: unknown = (event.state as { view?: unknown } | null)?.view;
      const nextIndex = typeof state === "number" ? state : index.current + 1;
      const next = viewFromHash(window.location.hash);
      if (next !== current.current && !guard.current(current.current, next)) {
        returning = true;
        window.history.go(index.current - nextIndex);
        return;
      }
      index.current = nextIndex;
      if (typeof state !== "number") window.history.replaceState({ view: nextIndex }, "", window.location.href);
      current.current = next;
      setView(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  return [view, select, show];
}
