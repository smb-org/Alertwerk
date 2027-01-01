import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { backStop } from "./back-stop";
import { addressFromHash, hashOf, isSameAddress, type ViewAddress, type ViewId } from "./views";

export interface ViewHistory extends ViewAddress {
  /**
   * Wechselt nach der Rückfrage; `false`, wenn nicht sofort. `then` ist, was der Aufrufer danach tun will: Es läuft mit dem
   * Wechsel, auch wenn der erst später kommt. `name` nennt ein Ziel, das die Adresse allein nicht kennt. Ohne `detail` die
   * Ansicht selbst.
   */
  select: (view: ViewId, detail?: string | null, then?: () => void, name?: string) => boolean;
  /** Wechselt ohne Rückfrage, etwa für den Umweg über die Medien, bei dem der Entwurf erhalten bleibt. */
  show: (view: ViewId, detail?: string | null) => void;
}

/**
 * Jede Ansicht hat ihre Adresse im Hash, dahinter vielleicht ein Stück davon (`detail`), etwa eine Szene.
 * `history.state.view` zählt die Einträge mit, damit ein abgelehntes "Zurück" oder "Vorwärts" genau dorthin zurückgeht
 * und der Verlauf unverändert bleibt. Ein Eintrag ohne Zahl stammt aus einer von Hand geänderten Adresse und liegt hinter
 * dem aktuellen.
 *
 * Lehnt `canLeave` ab, kann der Aufrufer den Wechsel später mit `proceed` ohne zweite Frage nachholen. Nach „Zurück“ geht
 * `proceed` denselben Weg im Verlauf noch einmal, statt einen Eintrag anzulegen.
 */
export function useViewHistory(
  canLeave: (from: ViewAddress, to: ViewAddress, proceed: () => void, name?: string) => boolean
): ViewHistory {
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

  function select(view: ViewId, detail: string | null = null, then?: () => void, name?: string): boolean {
    const proceed = () => {
      show(view, detail);
      then?.();
    };
    if (!guard.current(current.current, { view, detail }, proceed, name)) return false;
    proceed();
    return true;
  }

  useEffect(() => {
    let returning = false;
    /** Ein nachgeholter Wechsel, dessen Rückweg noch unterwegs war. */
    let queued: (() => void) | null = null;
    /** Das Ziel eines nachgeholten Wechsels: Dafür wird nicht noch einmal gefragt. */
    let approved: ViewAddress | null = null;
    index.current = countOf(window.history.state) ?? 0;
    // Auch der erste Eintrag bekommt seine Zahl: Zu ihm führt „Zurück“ von einer eingetippten Adresse.
    stamp(index.current, current.current);
    hash.current = window.location.hash;
    const onPopState = (event: PopStateEvent) => {
      if (returning) {
        returning = false;
        queued?.();
        queued = null;
        return;
      }
      // Dieselbe Adresse noch einmal aufgerufen ersetzt den Eintrag, jede andere legt einen dahinter an.
      const nextIndex = countOf(event.state) ?? index.current + (window.location.hash === hash.current ? 0 : 1);
      const next = addressFromHash(window.location.hash);
      stamp(nextIndex, next);
      const hasChanged = !isSameAddress(next, current.current);
      const isApproved = approved !== null && isSameAddress(next, approved);
      approved = null;
      // Ein offenes Fenster schließt sich, die Ansicht bleibt: Gefragt wird dann nicht.
      const stop = hasChanged ? backStop() : undefined;
      stop?.();
      const proceed = () => {
        const again = () => {
          approved = next;
          window.history.go(nextIndex - index.current);
        };
        if (returning) queued = again;
        else again();
      };
      if (hasChanged && (stop || (!isApproved && !guard.current(current.current, next, proceed)))) {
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
