import type { ReactNode } from "react";

export interface FieldAria { id: string; "aria-describedby": string; "aria-invalid": boolean }

/** Feldname, Eingabe mit Einheit und darunter die reservierte Zeile für Fehler oder Hinweis. */
export function Field({ id, label, error, help = "", unit, children }: { id: string; label: string; error: string; help?: ReactNode;
  unit?: string; children: (aria: FieldAria) => ReactNode }) {
  return <div className="wg-field">
    <label htmlFor={id}>{label}</label>
    <div className="wg-input">
      {children({ id, "aria-describedby": `${unit ? `${id}-unit ` : ""}${id}-help`, "aria-invalid": error !== "" })}
      {unit && <span id={`${id}-unit`} className="mt-muted">{unit}</span>}
    </div>
    <FieldHelp id={id} error={error} help={help} />
  </div>;
}

export function FieldHelp({ id, error, help = "" }: { id: string; error: string; help?: ReactNode }) {
  return <p id={`${id}-help`} className="mt-help wg-help" data-kind={error ? "error" : "ok"}>
    <span role="alert">{error}</span>{!error && help}</p>;
}
