import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { backStop } from "./back-stop";
import { addressFromHash, hashOf, isSameAddress, type ViewAddress, type ViewId } from "./views";

export interface ViewHistory extends ViewAddress {
  /** Wechselt nach der Rückfrage; `false`, wenn sie abgelehnt wurde. Ohne `detail` die Ansicht selbst. */
  select: (view: ViewId, detail?: string | null) => boolean;
  /** Wechselt ohne Rückfrage, etwa für den Umweg über die Medien, bei dem der Entwurf erhalten bleibt. */
  show: (view: ViewId, detail?: string | null) => void;
}

/**
 * Jede Ansicht hat ihre Adresse im Hash, dahinter vielleicht ein Stück davon (`detail`), etwa eine Szene.
 * `history.state.view` zählt die Einträge mit, damit ein abgelehntes "Zurück" oder "Vorwärts" genau dorthin zurückgeht
 * und der Verlauf unverändert bleibt. Ein Eintrag ohne Zahl stammt aus einer von Hand geänderten Adresse und liegt hinter
 * dem aktuellen.
 */
export function useViewHistory(canLeave: (from: ViewAddress, to: ViewAddress) => boolean): ViewHistory {
  const [address, setAddress] = useState<ViewAddress>(() => addressFromHash(window.location.hash));
  const current = useRef(address);
  const index = useRef(0);
  /** Was in der Adresszeile steht; am Anfang kann es leer sein, obwohl schon eine Ansicht da ist. */
  const hash = useRef("");
  const guard = useRef(canLeave);
  useLayoutEffect(() => { guard.current = canLeave; });

  function show(view: ViewId, detail: string | null = null): void {
    const next = { view, detail };
    if (isSameAddress(next, current.current)) return;
    index.current += 1;
    window.history.pushState({ view: index.current }, "", hashOf(view, detail));
    hash.current = window.location.hash;
    current.current = next;
    setAddress(next);
  }

  function select(view: ViewId, detail: string | null = null): boolean {
    if (!guard.current(current.current, { view, detail })) return false;
    show(view, detail);
    return true;
  }

  useEffect(() => {
    let returning = false;
    index.current = countOf(window.history.state) ?? 0;
    // Auch der erste Eintrag bekommt seine Zahl: Zu ihm führt „Zurück“ von einer eingetippten Adresse.
    stamp(index.current, current.current);
    hash.current = window.location.hash;
    const onPopState = (event: PopStateEvent) => {
      if (returning) { returning = false; return; }
      // Dieselbe Adresse noch einmal aufgerufen ersetzt den Eintrag, jede andere legt einen dahinter an.
      const nextIndex = countOf(event.state) ?? index.current + (window.location.hash === hash.current ? 0 : 1);
      const next = addressFromHash(window.location.hash);
      stamp(nextIndex, next);
      const hasChanged = !isSameAddress(next, current.current);
      // Ein offenes Fenster schließt sich, die Ansicht bleibt: Gefragt wird dann nicht.
      const stop = hasChanged ? backStop() : undefined;
      stop?.();
      if (hasChanged && (stop || !guard.current(current.current, next))) {
        returning = true;
        window.history.go(index.current - nextIndex);
        return;
      }
      index.current = nextIndex;
      hash.current = window.location.hash;
      if (!hasChanged) return;
      current.current = next;
      setAddress(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  return { ...address, select, show };
}

function countOf(state: unknown): number | undefined {
  const count = (state as { view?: unknown } | null)?.view;
  return typeof count === "number" ? count : undefined;
}

/** Schreibt Zahl und gültige Adresse in den aktuellen Eintrag; so bleibt von einer früheren Adresse keiner zurück. */
function stamp(count: number, { view, detail }: ViewAddress): void {
  const hash = hashOf(view, detail);
  const isValid = window.location.hash === "" || window.location.hash === hash;
  if (isValid && countOf(window.history.state) === count) return;
  window.history.replaceState({ view: count }, "", isValid ? window.location.href : hash);
}
