/**
 * Der ausstehende Wechsel weg von einer ungespeicherten Szene. Gemerkt ist die ganze Aktion, nicht nur die Adresse: Sie
 * läuft erst nach „Verwerfen“ oder gelungenem „Speichern“. Den Dialog dazu zeichnet `LeaveDialog`. Ohne React.
 */
import type { SaveResult } from "./live-ask";

export interface LeaveRequest {
  /** Wie das Ziel im Satz des Dialogs heißt. */
  destination: string;
  /** Wechselt ohne zweite Frage und tut, was der Aufrufer danach tun wollte. */
  proceed: () => void;
}

export interface LeaveState {
  /** Das zuletzt verlangte Ziel, `null` ohne offene Frage. */
  request: LeaveRequest | null;
  /** „Speichern“ läuft, sein Ausgang steht noch aus. */
  isSaving: boolean;
}

export interface LeaveAsk {
  subscribe: (listener: () => void) => () => void;
  get: () => LeaveState;
  /** Eine Frage: Kommt ein weiterer Wechsel dazu, gilt sein Ziel. */
  ask: (request: LeaveRequest) => void;
  /** Man bleibt oder ist schon anders gewechselt. Ein laufendes Speichern wechselt danach nicht mehr. */
  cancel: () => void;
  proceed: () => void;
  /** Wechselt nur nach „gespeichert“. */
  saveAndProceed: (save: () => Promise<SaveResult>) => Promise<void>;
}

export function createLeaveAsk(): LeaveAsk {
  const listeners = new Set<() => void>();
  let state: LeaveState = { request: null, isSaving: false };
  /** Zählt die Abbrüche: Was davor begonnen hat, gilt danach nicht mehr. */
  let round = 0;
  const set = (next: LeaveState): void => {
    state = next;
    for (const listener of listeners) listener();
  };
  const cancel = (): void => {
    if (!state.request) return;
    round += 1;
    set({ request: null, isSaving: false });
  };
  const proceed = (): void => {
    const { request } = state;
    if (!request) return;
    set({ request: null, isSaving: false });
    request.proceed();
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    get: () => state,
    ask: (request) => set({ ...state, request }),
    cancel,
    proceed,
    saveAndProceed: async (save) => {
      if (!state.request || state.isSaving) return;
      const own = round;
      set({ ...state, isSaving: true });
      const result = await save();
      // Erst im nächsten Takt: „Zurück“ bricht eine Live-Rückfrage ab, noch bevor der Verlauf selbst davon hört, und soll
      // dort „Abbrechen“ sein, nicht eine neue Frage.
      if (result !== "saved") await new Promise((done) => { setTimeout(done, 0); });
      if (own !== round) return;
      if (result === "saved") proceed();
      else cancel();
    }
  };
}
