/**
 * Ein offenes Fenster über der Ansicht fängt „Zurück“ im Browser ab: Es schließt sich, die Ansicht bleibt. Das Fenster
 * meldet sich an, `useViewHistory` fragt nach dem zuletzt Angemeldeten.
 */
const stops: Array<() => void> = [];

export function registerBackStop(stop: () => void): () => void {
  stops.push(stop);
  return () => {
    const at = stops.lastIndexOf(stop);
    if (at >= 0) stops.splice(at, 1);
  };
}

export const backStop = (): (() => void) | undefined => stops.at(-1);
