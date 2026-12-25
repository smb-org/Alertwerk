import { useEffect, useRef } from "react";
import { eventLabels } from "../labels";
import { testFields } from "./test-values";

/** Testwerte als Überlagerung: ein natives Dialogfenster, Escape schließt und der Fokus geht zurück. */
export function TestValuesDialog({ type, values, onChange, runActions, onRunActions, onClose, onSend }: {
  type: string; values: Record<string, string>; onChange: (values: Record<string, string>) => void;
  runActions: boolean; onRunActions: (value: boolean) => void;
  onClose: () => void; onSend: (values: Record<string, string>) => void;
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
    <form onSubmit={(event) => { event.preventDefault(); onSend(values); }}>
      <h2 id="lv-values-title">Testwerte: {eventLabels[type] ?? "Ereignis"}</h2>
      {(testFields[type] ?? []).map((field) => <label key={field.path}>
        <span>{field.label}</span>
        {field.kind === "choice" ? <select value={values[field.path] ?? ""} onChange={(event) => set(field.path, event.currentTarget.value)}>
          <option value="">Stufe 1 (Vorgabe)</option>
          {field.options.slice(1).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select> : field.kind === "number" ? <span className="lv-range">
          <input type="range" min={field.min} max={field.max} step={field.step} value={values[field.path] ?? field.value}
            onChange={(event) => set(field.path, event.currentTarget.value)} />
          <output>{Number(values[field.path] ?? field.value).toLocaleString("de-DE")}</output>
        </span> : <input type="text" maxLength={200} autoComplete="off" placeholder={field.hint} value={values[field.path] ?? ""}
          onChange={(event) => set(field.path, event.currentTarget.value)} />}
      </label>)}
      <label className="lv-check"><input type="checkbox" checked={runActions}
        onChange={(event) => onRunActions(event.currentTarget.checked)} />Aktionen ausführen</label>
      <footer>
        <button type="button" onClick={onClose}>Abbrechen</button>
        <button type="submit" className="btn-primary">Test senden</button>
      </footer>
    </form>
  </dialog>;
}
