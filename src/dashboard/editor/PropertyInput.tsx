import { useRef, useState } from "react";
import type { ChangeEvent, FocusEvent, KeyboardEvent } from "react";
import { toast } from "../shell/toast";

export interface PropertyInputProps {
  label: string;
  name: string;
  value: string | number | boolean;
  /** `color` ist ein Textfeld für `#rrggbb` oder `#rrggbbaa`; kurze Formen werden ergänzt. */
  type?: "text" | "number" | "checkbox" | "color";
  step?: string | number;
  min?: number;
  max?: number;
  unit?: string;
  multiline?: boolean;
  immediate?: boolean;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  options?: readonly (readonly [string, string])[];
  /** Options of a select that cannot be chosen. */
  disabledOptions?: readonly string[];
  /** Id of a text that describes the field. */
  describedBy?: string;
  onCommit: (value: string | number | boolean) => void;
}

/** Die Farbe in der Form, die das Dokument verlangt, oder `null`. */
function fullHexColor(value: string): string | null {
  const color = value.trim();
  if (/^#(?:[\da-f]{6}|[\da-f]{8})$/iu.test(color)) return color;
  return /^#[\da-f]{3,4}$/iu.test(color) ? color.replace(/[\da-f]/giu, "$&$&") : null;
}

export function PropertyInput({ label, name, value, type = "text", step, min, max, unit, multiline, immediate, maxLength, options,
  placeholder, disabled, disabledOptions, describedBy, onCommit }: PropertyInputProps) {
  const [raw, setRaw] = useState(String(value));
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const skipBlurCommit = useRef(false);
  const fieldClass = `property-field${unit ? " has-unit" : ""}`;
  if (type === "checkbox") return <label className="property-check">
    <input type="checkbox" data-property={name} checked={Boolean(value)} aria-describedby={describedBy} onChange={(event) => onCommit(event.currentTarget.checked)} />{label}
  </label>;
  if (options) return <label className={fieldClass} data-unit={unit}>{label}<select data-property={name} disabled={disabled} value={String(value)}
    aria-describedby={describedBy} onChange={(event) => onCommit(event.currentTarget.value)}>{options.map(([option, text]) =>
      <option value={option} key={option} disabled={disabledOptions?.includes(option)}>{text}</option>)}</select></label>;

  const commit = (input: HTMLInputElement | HTMLTextAreaElement, finish = false): void => {
    const inputValue = input.value;
    if (type === "number") {
      const number = inputValue === "" ? Number.NaN : Number(inputValue);
      const lower = min ?? Number.NEGATIVE_INFINITY;
      const upper = max ?? Number.POSITIVE_INFINITY;
      if (!Number.isFinite(number) || number < lower || number > upper) {
        setInvalid(true);
        const minimum = Number.isFinite(lower) ? String(lower).replace("-", "−") : "−∞";
        const maximum = Number.isFinite(upper) ? String(upper) : "∞";
        const percentage = ["x", "y", "w", "h", "opacity", "size_pct"].includes(name) ? " Prozent" : unit ? ` ${unit}` : "";
        toast(`${name.includes(".") ? label : name.toUpperCase()} muss zwischen ${minimum} und ${maximum}${percentage} liegen.`, "error");
        return;
      }
      setInvalid(false);
      onCommit(number);
    } else if (type === "color") {
      const color = fullHexColor(inputValue);
      if (color === null) {
        setInvalid(true);
        toast(`${label}: Bitte als #rrggbb oder #rrggbbaa angeben.`, "error");
        return;
      }
      setInvalid(false);
      onCommit(color);
    } else onCommit(inputValue);
    if (finish) setEditing(false);
  };

  const props = { "data-property": name, "aria-invalid": invalid || undefined, "aria-describedby": describedBy,
    value: editing ? raw : String(value), onFocus: () => { setRaw(String(value)); }, onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (skipBlurCommit.current) { skipBlurCommit.current = false; setEditing(false); return; }
    if (!immediate) commit(event.currentTarget, true);
    setEditing(false);
  }, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setEditing(true);
    setRaw(event.currentTarget.value);
    setInvalid(false);
    if (immediate) onCommit(event.currentTarget.value);
    else if (type === "number") commit(event.currentTarget);
  }, onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !multiline) { event.preventDefault(); commit(event.currentTarget, true); }
    if (event.key === "Escape") { setRaw(String(value)); setEditing(false); skipBlurCommit.current = true; event.currentTarget.blur(); }
  } };

  return <label className={fieldClass} data-unit={unit}>{label}{multiline ? <textarea {...props} maxLength={maxLength} placeholder={placeholder} /> : <input
    {...props} type={type === "color" ? "text" : type} step={step} min={min} max={max} maxLength={maxLength} />}</label>;
}
