import type { ReactNode } from "react";
import { widgetFieldText } from "./widget-texts";
import type { Problems } from "./widget-values";

/**
 * Was die Felder jeder Art bekommen. Sie speichern nichts. `idPrefix` trennt IDs und Radiogruppen, wenn dieselben Felder
 * ein zweites Mal im Dokument stehen.
 */
export interface InputsProps<Values> {
  values: Values & { name: string };
  edit: (patch: Partial<Values & { name: string }>) => void;
  problems: Problems;
  idPrefix?: string;
  /** Für die rechte Spalte der Szene: kürzer, und die Gruppe trägt schon ihre Überschrift. */
  isCompact?: boolean;
}

/** Der Text zum Fehler eines Felds, ohne Fehler leer. */
export const problemText = (problems: Problems, field: string): string =>
  problems[field] === undefined ? "" : widgetFieldText(field, problems[field]);

export interface FieldAria { id: string; "aria-describedby": string; "aria-invalid": boolean }

/** Feldname, auf Wunsch mit `note` daneben, Eingabe mit Einheit und darunter die reservierte Zeile für Fehler oder Hinweis. */
export function Field({ id, label, error, help = "", unit, note, children }: { id: string; label: string; error: string; help?: ReactNode;
  unit?: string; note?: string; children: (aria: FieldAria) => ReactNode }) {
  return <div className="wg-field">
    {note === undefined ? <label htmlFor={id}>{label}</label>
      : <div className="wg-field-head"><label htmlFor={id}>{label}</label><span className="mt-muted">{note}</span></div>}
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
