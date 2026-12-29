import { useEffect, useRef, useState, type ReactNode } from "react";
import { eventLabels } from "../labels";
import { RunActionsCheck } from "./RunActionsCheck";
import { testFields, type TestField } from "./test-values";
import "../styles/test-values.css";

type Values = Record<string, string>;

/**
 * Testwerte als Überlagerung: ein natives Dialogfenster, Escape und „Zurück“ im Browser schließen, der Fokus geht zurück.
 * Mit `send` sendet der Fuß den Test (Pult); ohne gelten Änderungen sofort, der Fuß setzt zurück oder schließt.
 */
export function TestValuesDialog({ type, values, onChange, defaults, hidden, children, send, onReset, onClose }: {
  type: string; values: Values; onChange: (values: Values) => void;
  /** Vorgaben je Pfad statt der Werte aus dem Beispielereignis. */
  defaults?: Record<string, unknown>;
  /** Pfade, die kein Feld bekommen. */
  hidden?: readonly string[];
  /** Weitere Bedienelemente über den Feldern; Knöpfe darin brauchen `type="button"`, sonst nimmt Enter sie. */
  children?: ReactNode;
  send?: { runActions: boolean; onRunActions: (value: boolean) => void; onSend: (values: Values) => void };
  /** „Zurücksetzen“, wenn dazu mehr gehört als die Felder. */
  onReset?: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const dialog = ref.current!;
    dialog.showModal();
    // „Zurück“ blendet die Ansicht nur aus; das Fenster sperrte sonst die nächste. In der Capture-Phase, also
    // vor `useViewHistory`: Danach kann es schon weg sein, samt der getippten Werte.
    const leave = () => close.current();
    window.addEventListener("popstate", leave, true);
    return () => {
      window.removeEventListener("popstate", leave, true);
      dialog.close();
      if (!trigger?.closest("[hidden]")) trigger?.focus({ preventScroll: true });
    };
  }, []);
  const set = (path: string, value: string) => onChange({ ...values, [path]: value });
  /** Die Zahl, mit der der Test läuft: eigene, sonst Vorgabe, sonst die des Beispielereignisses. */
  const effective = (path: string): number => {
    const field = testFields[type]?.find((item) => item.path === path);
    return Number(values[path] || (defaults?.[path] ?? (field?.kind === "number" ? field.value : undefined)));
  };

  return <dialog ref={ref} className="lv-values" aria-labelledby="lv-values-title"
    // Was hier getippt wird, erreicht die Seite dahinter nicht.
    onKeyDown={(event) => event.stopPropagation()}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <form onSubmit={(event) => { event.preventDefault(); if (send) send.onSend(values); else onClose(); }}>
      <h2 id="lv-values-title">Testwerte: {eventLabels[type] ?? "Ereignis"}</h2>
      {children}
      {(testFields[type] ?? []).filter((field) => !hidden?.includes(field.path)).map((field) => {
        const only = field.kind === "text" ? field.only : undefined;
        const off = only !== undefined && effective(only.path) !== only.value;
        return <label key={field.path}>
          <span>{field.label}</span>
          <Control field={field} own={values[field.path]} preset={defaults?.[field.path]} disabled={off}
            onChange={(value) => set(field.path, value)} />
          {off && <small>{only.note}</small>}
        </label>;
      })}
      {send && <RunActionsCheck className="lv-check" checked={send.runActions} onChange={send.onRunActions} />}
      <footer>
        {send ? <>
          <button type="button" onClick={onClose}>Abbrechen</button>
          <button type="submit" className="btn-primary">Test senden</button>
        </> : <>
          <button type="button" onClick={onReset ?? (() => onChange({}))}>Zurücksetzen</button>
          <button type="submit" className="btn-primary">Fertig</button>
        </>}
      </footer>
    </form>
  </dialog>;
}

/** Ohne brauchbare Vorgabe, etwa bei einer unfertigen Bedingung, gilt der Wert des Beispielereignisses. */
const usable = (preset: unknown): boolean => preset !== undefined && preset !== null && preset !== "" && !Number.isNaN(preset);

function Control({ field, own, preset, disabled, onChange }: {
  field: TestField; own: string | undefined; preset: unknown; disabled: boolean; onChange: (value: string) => void;
}) {
  if (field.kind === "choice") {
    const fallback = field.options.find(([value]) => value === String(preset)) ?? field.options[0]!;
    return <select value={own === fallback[0] ? "" : own ?? ""} onChange={(event) => onChange(event.currentTarget.value)}>
      <option value="">{fallback[1]} (Vorgabe)</option>
      {field.options.filter((option) => option !== fallback).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>;
  }
  if (field.kind === "number") return <NumberControl field={field} own={own} preset={preset} onChange={onChange} />;
  return <input type="text" maxLength={field.maxLength ?? 200} disabled={disabled} autoComplete="off" placeholder={String(usable(preset) ? preset : field.hint)} value={own ?? ""}
    onChange={(event) => onChange(event.currentTarget.value)} />;
}

function NumberControl({ field, own, preset, onChange }: {
  field: Extract<TestField, { kind: "number" }>; own: string | undefined; preset: unknown; onChange: (value: string) => void;
}) {
  const base = usable(preset) && Number.isFinite(Number(preset)) ? Number(preset) : field.value;
  const value = own ? Number(own) : base;
  // Eine Vorgabe aus einer Bedingung darf außerhalb liegen: Grenzen und Schritt geben nach, statt sie zu kappen.
  // Solange das Fenster offen ist, geben sie nur weiter nach; sonst spränge die Skala beim Ziehen.
  const [range, setRange] = useState({ min: field.min, max: field.max, step: field.step });
  const min = Math.min(range.min, base, value);
  const max = Math.max(range.max, base, value);
  const step = [base, value].every((number) => (number - field.min) % field.step === 0) ? range.step : 1;
  if (min !== range.min || max !== range.max || step !== range.step) setRange({ min, max, step });
  return <span className="lv-range">
    <input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(event.currentTarget.value)} />
    <output>{value.toLocaleString("de-DE")}</output>
  </span>;
}
