import { useEffect, useRef, type ReactNode } from "react";
import { eventLabels } from "../labels";
import { testFields, type TestField } from "./test-values";
import "../styles/test-values.css";

type Values = Record<string, string>;

/**
 * Testwerte als Überlagerung: ein natives Dialogfenster, Escape schließt und der Fokus geht zurück.
 * Mit `send` sendet der Fuß den Test (Pult); ohne gelten Änderungen sofort, der Fuß setzt zurück oder schließt.
 */
export function TestValuesDialog({ type, values, onChange, defaults, hidden, children, send, onClose }: {
  type: string; values: Values; onChange: (values: Values) => void;
  /** Vorgaben je Pfad statt der Werte aus dem Beispielereignis. */
  defaults?: Record<string, unknown>;
  /** Pfade, die kein Feld bekommen. */
  hidden?: readonly string[];
  /** Weitere Bedienelemente über den Feldern; Knöpfe darin brauchen `type="button"`, sonst nimmt Enter sie. */
  children?: ReactNode;
  send?: { runActions: boolean; onRunActions: (value: boolean) => void; onSend: (values: Values) => void };
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const dialog = ref.current!;
    dialog.showModal();
    return () => { dialog.close(); trigger?.focus({ preventScroll: true }); };
  }, []);
  const set = (path: string, value: string) => onChange({ ...values, [path]: value });

  return <dialog ref={ref} className="lv-values" aria-labelledby="lv-values-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); if (send) send.onSend(values); else onClose(); }}>
      <h2 id="lv-values-title">Testwerte: {eventLabels[type] ?? "Ereignis"}</h2>
      {children}
      {(testFields[type] ?? []).filter((field) => !hidden?.includes(field.path)).map((field) => <label key={field.path}>
        <span>{field.label}</span>
        <Control field={field} own={values[field.path]} preset={defaults?.[field.path]}
          onChange={(value) => set(field.path, value)} />
      </label>)}
      {send && <label className="lv-check"><input type="checkbox" checked={send.runActions}
        onChange={(event) => send.onRunActions(event.currentTarget.checked)} />Aktionen ausführen</label>}
      <footer>
        {send ? <>
          <button type="button" onClick={onClose}>Abbrechen</button>
          <button type="submit" className="btn-primary">Test senden</button>
        </> : <>
          <button type="button" onClick={() => onChange({})}>Zurücksetzen</button>
          <button type="submit" className="btn-primary">Fertig</button>
        </>}
      </footer>
    </form>
  </dialog>;
}

function Control({ field, own, preset, onChange }: {
  field: TestField; own: string | undefined; preset: unknown; onChange: (value: string) => void;
}) {
  if (field.kind === "choice") {
    const fallback = field.options.find(([value]) => value === String(preset)) ?? field.options[0]!;
    return <select value={own === fallback[0] ? "" : own ?? ""} onChange={(event) => onChange(event.currentTarget.value)}>
      <option value="">{fallback[1]} (Vorgabe)</option>
      {field.options.filter((option) => option !== fallback).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>;
  }
  if (field.kind === "number") {
    const base = Number(preset ?? field.value);
    const value = Number(own ?? base);
    // Eine Vorgabe aus einer Bedingung darf außerhalb liegen: Grenzen und Schritt geben nach, statt sie zu kappen.
    const min = Math.min(field.min, base, value);
    const step = [base, value].every((number) => (number - min) % field.step === 0) ? field.step : 1;
    return <span className="lv-range">
      <input type="range" min={min} max={Math.max(field.max, base, value)} step={step} value={value}
        onChange={(event) => onChange(event.currentTarget.value)} />
      <output>{value.toLocaleString("de-DE")}</output>
    </span>;
  }
  return <input type="text" maxLength={200} autoComplete="off" placeholder={String(preset ?? field.hint)} value={own ?? ""}
    onChange={(event) => onChange(event.currentTarget.value)} />;
}
