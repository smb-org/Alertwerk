// Eine Station der Strecke. Zeichen und Linie folgen dem Zustand; der Abschnitt zur nächsten Station
// ist nur grün, wenn beide (und, wo angegeben, der Weg selbst) erledigt sind.
// Die Linie läuft immer durch: Was hakt, zeigt ihre Farbe, nie eine Lücke.
import type { ComponentPropsWithoutRef } from "react";
import { Glyph } from "../event-log/icons";

export type StationState = "ok" | "broken" | "unknown";

const stateLabels = { ok: "erledigt", broken: "offen", unknown: "unbekannt" };

export function Station({ state, next, path = "ok", label, children, ...props }:
  ComponentPropsWithoutRef<"li"> & { state: StationState; next?: StationState; path?: StationState; label: string }) {
  const parts = [state, next, path];
  return <li {...props} data-station={state} data-next={next} data-link={next &&
    (parts.includes("broken") ? "broken" : parts.every((part) => part === "ok") ? "ok" : "unknown")}>
    <i className="ch-node" aria-hidden="true">
      {state === "ok" ? <Glyph name="check" size={18} /> : state === "broken" && "!"}
    </i>
    <strong>{label}</strong>
    <b className="sr-only">{stateLabels[state]}</b>
    {children}
  </li>;
}
