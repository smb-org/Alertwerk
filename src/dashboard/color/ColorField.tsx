import "../styles/color.css";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { toast } from "../shell/toast";
import { ColorPicker, ColorSwatch, type ColorEvents, type ColorPickerProps } from "./ColorPicker";
import { fullHexColor } from "./color";

interface ColorFieldProps extends ColorEvents, Pick<ColorPickerProps, "used" | "usedTitle"> {
  label: string;
  /** Steht als `data-property` am Textfeld. */
  name: string;
  /** `#rrggbb` oder `#rrggbbaa` */
  value: string;
}

/** Meldet einem fremden Knopf, dass sein Farbwähler zu sehen ist und wie er ihn schließt; `null`, sobald er es nicht mehr ist. */
export type ColorFieldReport = (open: { close: () => void } | null) => void;

const openers = new WeakMap<Element, (by: HTMLElement, report: ColorFieldReport) => void>();

/** Öffnet den Farbwähler eines Felds von einem anderen Knopf aus; der bekommt beim Schließen den Fokus zurück. */
export function openColorField(input: Element, by: HTMLElement, report: ColorFieldReport): void {
  openers.get(input)?.(by, report);
}

/**
 * Ein Farbfeld: Hexwert zum Tippen, Fläche mit der Farbe, Farbwähler. Es gehört zu genau einem Wert: Wer es auf etwas
 * anderes richtet oder verbirgt, gibt ihm einen neuen `key`. Das schließt den Farbwähler und beendet einen laufenden
 * Zug noch mit den bisherigen Rückrufen.
 */
export function ColorField({ label, name, value, used, usedTitle, onPreview, onCommit, onCancel }: ColorFieldProps) {
  const pickerId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useState(value);
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const skipBlurCommit = useRef(false);
  /** Offen, mit dem Element, das ihn geöffnet hat, und ob der Fokus hineingeht. */
  const [opened, setOpened] = useState<{ by: HTMLElement; focus: boolean; report?: ColorFieldReport } | null>(null);
  const isOpen = opened !== null;
  /** Der offene Farbwähler lässt dem Feld den Platz, solange darin getippt wird. */
  const [hidden, setHidden] = useState(false);
  const isShown = isOpen && !hidden;
  // Was schon als Farbe lesbar ist, zeigen Fläche und Farbwähler sofort.
  const shown = (editing ? fullHexColor(raw) : null) ?? value;

  const openFrom = useCallback((by: HTMLElement, report?: ColorFieldReport) => setOpened({ by, focus: true, report }), []);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    openers.set(input, openFrom);
    return () => { openers.delete(input); };
  }, [openFrom]);

  useEffect(() => {
    if (!opened?.focus) return;
    // Aus dem Textfeld heraus: Ein verborgener Farbwähler zeigt sich erst danach und nimmt vorher keinen Fokus an.
    if (document.activeElement === inputRef.current) opened.by.focus({ preventScroll: true });
    rootRef.current?.querySelector<HTMLElement>("[data-color-slider]")?.focus({ preventScroll: true });
  }, [opened]);

  useEffect(() => {
    if (!isShown || !opened?.report) return;
    const { by, report } = opened;
    report({ close: () => { by.focus(); setOpened(null); } });
    return () => report(null);
  }, [isShown, opened]);

  useEffect(() => {
    if (!opened) return;
    const closeOutside = (event: Event): void => {
      // Der Knopf, der ihn geöffnet hat, schließt ihn mit seinem Klick selbst.
      if (![rootRef.current, opened.by].some((part) => part?.contains(event.target as Node))) setOpened(null);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [opened]);

  function close(): void {
    opened?.by.focus();
    setOpened(null);
  }

  /** Mit einer gewählten Farbe ist jeder getippte Rest erledigt. */
  function picked(report: (color: string) => void): (color: string) => void {
    return (color) => { setInvalid(false); setEditing(false); report(color); };
  }

  function commit(finish = false): void {
    const color = fullHexColor(inputRef.current!.value);
    if (color === null) {
      setInvalid(true);
      toast(`${label}: Bitte als #rrggbb oder #rrggbbaa angeben.`, "error");
      return;
    }
    setInvalid(false);
    if (color !== value) onCommit(color);
    if (finish) setEditing(false);
  }

  function onFieldKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") { event.preventDefault(); commit(true); }
    // Ist der Farbwähler zu sehen, schließt Escape erst ihn, siehe unten; das gehaltene verwirft danach nichts.
    if (event.key === "Escape" && !isShown && !event.repeat) {
      setOpened(null); setRaw(value); setEditing(false); skipBlurCommit.current = true; event.currentTarget.blur();
    }
  }

  /** Solange der Farbwähler zu sehen ist, gehören ihm alle Tasten ohne Strg und Cmd, nicht der gewählten Ebene. */
  function onKeyDown(event: KeyboardEvent): void {
    if (!isShown || event.ctrlKey || event.metaKey) return;
    event.stopPropagation();
    if (event.key !== "Escape") return;
    event.preventDefault();
    // Ein gehaltenes Escape hat schon den Zug verworfen.
    if (event.repeat) return;
    // Wer tippt, bleibt im Feld: Dessen Text ist weder übernommen noch verworfen.
    if (event.target === inputRef.current) setOpened(null); else close();
  }

  return <div ref={rootRef} className="color-field" onKeyDown={onKeyDown} onBlur={(event) => {
    if (event.relatedTarget && event.relatedTarget !== opened?.by && !event.currentTarget.contains(event.relatedTarget)) setOpened(null);
  }}>
    <label className="property-field">{label}<input ref={inputRef} type="text" data-property={name} aria-invalid={invalid || undefined}
      value={editing ? raw : value} onFocus={() => setRaw(value)}
      onClick={(event) => { if (!isOpen) setOpened({ by: event.currentTarget, focus: false }); }}
      onBlur={() => {
        if (skipBlurCommit.current) skipBlurCommit.current = false; else commit(true);
        setEditing(false);
      }}
      onChange={(event) => { setEditing(true); setRaw(event.currentTarget.value); setInvalid(false); }} onKeyDown={onFieldKeyDown} /></label>
    <button type="button" className="color-field-open float-trigger" data-color-open aria-label={`${label} wählen`} title="Farbe wählen"
      aria-haspopup="dialog" aria-expanded={isShown} aria-controls={isOpen ? pickerId : undefined}
      // Sonst verließe schon das Drücken das Textfeld, und der dadurch gezeigte Farbwähler läge vor dem Loslassen über dem Knopf.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => { if (isShown && opened.by === event.currentTarget) close(); else openFrom(event.currentTarget); }}><ColorSwatch color={shown} /></button>
    {isOpen && <ColorPicker id={pickerId} title={label} value={shown} used={used} usedTitle={usedTitle} anchor={rootRef}
      onPreview={picked(onPreview)} onCommit={picked(onCommit)} onCancel={onCancel} onHidden={setHidden} onClose={close} />}
  </div>;
}
