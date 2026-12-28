import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent, RefObject } from "react";
import { CloseButton } from "../shell/close-details";
import { hueName, keepHue, sameColor, toHex, toHsva, type Hsva } from "./color";
import { GAP, placeBeside } from "./placement";

/** Was ein Farbwähler meldet. Auf jede Vorschau folgt genau ein `onCommit` oder `onCancel`. */
export interface ColorEvents {
  /** Die Farbe unterwegs: beim Ziehen und solange eine Pfeiltaste gehalten wird. */
  onPreview: (color: string) => void;
  /** Eine Änderung ist fertig, ein Schritt. Kommt auch ohne Vorschau davor, etwa bei einer benutzten Farbe. */
  onCommit: (color: string) => void;
  /** Der laufende Zug ist verworfen, es gilt die Farbe von vor der ersten Vorschau. */
  onCancel: () => void;
}

export interface ColorPickerProps extends ColorEvents {
  id: string;
  title: string;
  value: string;
  /** Farben zum Anklicken, jede einmal, siehe `uniqueColors`. Ohne Farben entfällt der Abschnitt. */
  used: readonly string[];
  /** Überschrift dazu, etwa „Im Alert benutzt“. */
  usedTitle: string;
  /** Das Feld samt Beschriftung, an dem das Fenster steht. */
  anchor: RefObject<HTMLElement | null>;
  /** Ob das offene Fenster verborgen ist, weil es das Feld verdecken würde, in dem gerade getippt wird. */
  onHidden: (hidden: boolean) => void;
  onClose: () => void;
}

/** Mehr benutzte Farben passen ohne Scrollen nicht ins Fenster. */
const USED_LIMIT = 24;

const percent = (share: number): number => Math.round(share * 100);
const clamp = (share: number): number => Math.min(1, Math.max(0, share));
/** Nächster ganzer Wert auf einer Skala bis `max`, als Anteil; ohne Schritt bleibt er ungerundet. */
const stepped = (share: number, by: number, max: number): number => by === 0 ? share : clamp((Math.round(share * max) + by) / max);
const gradient = (direction: string, colors: readonly string[]): string => `linear-gradient(${direction},${colors.join(",")})`;
const pure = (h: number): string => toHex({ h, s: 1, v: 1, a: 1 });
const RAINBOW = gradient("to right", [0, 60, 120, 180, 240, 300, 360].map(pure));
/** Von Schwarz unten nach oben, darunter von Weiß links nach rechts, beides bis durchsichtig. */
const SHADE = [["to top", 0], ["to right", 1]].map(([direction, v]) =>
  gradient(String(direction), [1, 0].map((a) => toHex({ h: 0, s: 0, v: Number(v), a })))).join(",");

/** Eine Farbe auf Karomuster, damit man ihre Deckkraft sieht. */
export function ColorSwatch({ color }: { color: string }) {
  return <span className="color-swatch" style={{ "--swatch": color } as CSSProperties} />;
}

/** Das schwebende Fenster mit Reglern und benutzten Farben. Geöffnet und geschlossen wird es vom `ColorField`. */
export function ColorPicker({ id, title, value, used, usedTitle, anchor, onPreview, onCommit, onCancel, onHidden, onClose }: ColorPickerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [hsva, setHsva] = useState(() => toHsva(value));
  // Die Liste steht, solange das Fenster offen ist: Nichts rückt, und die bisherige Farbe bleibt zum Zurückgehen da.
  const [shownUsed] = useState(used);
  /** Der laufende Zug; `from` und `before` gelten seit seinem Beginn. */
  const drag = useRef<{ from: string; before: Hsva; last: string; previewed: boolean } | null>(null);
  // Die Regler zeigen immer `value`, nur feiner. Kommt ein Zug dort nicht mehr an, etwa nach dem Neuladen, bleiben sie stehen.
  const given = toHsva(value);
  if (toHex(given) !== toHex(hsva)) setHsva(keepHue(given, hsva));

  function change(next: Partial<Hsva>): void {
    const target = { ...hsva, ...next };
    const current = drag.current ??= { from: value, before: hsva, last: value, previewed: false };
    setHsva(target);
    const hex = toHex(target);
    // Dieselbe Farbe behält ihre gespeicherte Schreibweise.
    const color = sameColor(hex, current.from) ? current.from : hex;
    if (color === current.last) return;
    current.last = color;
    current.previewed = true;
    onPreview(color);
  }
  function finish(): void {
    const ended = drag.current;
    drag.current = null;
    if (ended?.previewed) onCommit(ended.last);
  }
  function cancel(): void {
    const ended = drag.current;
    drag.current = null;
    if (!ended) return;
    setHsva(ended.before);
    if (ended.previewed) onCancel();
  }

  // Verschwindet das Fenster mitten im Zug, gehört das bisher Gezogene noch dem Feld, an dem er begann.
  const finishRef = useRef(finish);
  useLayoutEffect(() => { finishRef.current = finish; });
  useEffect(() => () => finishRef.current(), []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // In der obersten Schicht schneidet kein scrollender Bereich das Fenster ab. Ohne Popover-API bleibt es `fixed`.
    root.showPopover?.();
    const place = (): boolean => {
      const field = anchor.current;
      if (!field || drag.current) return false;
      const visible = window.visualViewport;
      const [left, top] = [visible?.offsetLeft ?? 0, visible?.offsetTop ?? 0];
      const height = visible?.height ?? window.innerHeight;
      // Höher als das Bild wird es nie, dann rollt es in sich. Das Messen darf es dabei nicht zurückrollen.
      const rolled = root.scrollTop;
      root.style.maxHeight = `${String(height - 2 * GAP)}px`;
      const spot = placeBeside(field.getBoundingClientRect(), { width: root.offsetWidth, height: root.offsetHeight },
        { left, top, right: left + (visible?.width ?? window.innerWidth), bottom: top + height });
      root.scrollTop = rolled;
      root.style.left = `${String(spot.left)}px`;
      root.style.top = `${String(spot.top)}px`;
      // Neben der Bildschirmtastatur ist oft nur Platz für eines: Wer tippt, sieht sein Feld.
      const hidden = spot.covers && document.activeElement !== null && document.activeElement.matches("input") && field.contains(document.activeElement);
      root.style.visibility = hidden ? "hidden" : "";
      onHidden(hidden);
      return spot.covers;
    };
    const field = anchor.current;
    // Am Handy ist mitten im Bild weder darüber noch darunter Platz; am oberen Rand schon.
    if (place()) {
      scrollToTop(field!);
      place();
    }
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    // `focusout` zusätzlich, weil Safari Knöpfe beim Klick nicht fokussiert.
    field?.addEventListener("focusin", place);
    field?.addEventListener("focusout", place);
    return () => {
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      field?.removeEventListener("focusin", place);
      field?.removeEventListener("focusout", place);
    };
  }, [anchor, onHidden]);

  const solid = toHex({ ...hsva, a: 1 });
  const shared = { onEnd: finish, onCancel: cancel };
  return <div ref={rootRef} id={id} popover="manual" role="dialog" aria-labelledby={titleId} tabIndex={-1} className="color-picker float" data-color-picker>
    <CloseButton onClose={onClose} />
    <h3 className="float-title" id={titleId}>{title}</h3>
    <Slider {...shared} name="area" label="Sättigung und Helligkeit" now={percent(hsva.s)} max={100}
      text={`Sättigung ${String(percent(hsva.s))} %, Helligkeit ${String(percent(hsva.v))} %`}
      x={hsva.s} y={1 - hsva.v} thumb={solid} paint={{ backgroundColor: pure(hsva.h), backgroundImage: SHADE }}
      onMove={(x, y) => change({ s: x, v: 1 - y })}
      onStep={(right, up) => change({ s: stepped(hsva.s, right, 100), v: stepped(hsva.v, up, 100) })} />
    <div className="color-picker-bars">
      <Slider {...shared} name="hue" label="Farbton" now={Math.round(hsva.h)} max={360}
        text={`${hueName(hsva.h)}, ${String(Math.round(hsva.h))} Grad`} x={hsva.h / 360} thumb={pure(hsva.h)} paint={{ backgroundImage: RAINBOW }}
        onMove={(x) => change({ h: x * 360 })} onStep={(right, up) => change({ h: stepped(hsva.h / 360, right + up, 360) * 360 })} />
      <ColorSwatch color={toHex(hsva)} />
      <Slider {...shared} name="alpha" label="Deckkraft" now={percent(hsva.a)} max={100} text={`${String(percent(hsva.a))} %`}
        x={hsva.a} thumb={toHex(hsva)} paint={{ backgroundImage: gradient("to right", [toHex({ ...hsva, a: 0 }), solid]) }}
        onMove={(x) => change({ a: x })} onStep={(right, up) => change({ a: stepped(hsva.a, right + up, 100) })} />
      <span className="color-picker-alpha" title="Deckkraft" aria-hidden="true">{percent(hsva.a)} %</span>
    </div>
    {shownUsed.length > 0 && <div className="color-picker-used" role="group" aria-label={usedTitle}>
      <h4>{usedTitle}{shownUsed.length > USED_LIMIT && <span> (+{shownUsed.length - USED_LIMIT} weitere)</span>}</h4>
      {shownUsed.slice(0, USED_LIMIT).map((color) => <button type="button" key={color} data-color-used={color} title={color}
        aria-label={`Farbe ${color}, Deckkraft ${String(percent(toHsva(color).a))} %`} aria-pressed={sameColor(color, value)}
        onClick={() => { if (!sameColor(color, value)) onCommit(color); }}><ColorSwatch color={color} /></button>)}
    </div>}
  </div>;
}

/** Rollt nur, was man auch von Hand zurückrollen kann; `scrollIntoView` verschöbe auch abgeschnittene Bereiche. */
function scrollToTop(field: HTMLElement): void {
  for (let area = field.parentElement; area; area = area.parentElement) {
    if (/auto|scroll/u.test(getComputedStyle(area).overflowY)) area.scrollTop += field.getBoundingClientRect().top - area.getBoundingClientRect().top - 4;
  }
}

interface SliderProps {
  name: "area" | "hue" | "alpha";
  label: string;
  now: number;
  max: number;
  text: string;
  /** Stelle des Knopfs als Anteil; ohne `y` gibt es nur die Waagerechte. */
  x: number;
  y?: number;
  thumb: string;
  paint: CSSProperties;
  onMove: (x: number, y: number) => void;
  /** Schritte nach rechts und nach oben. */
  onStep: (right: number, up: number) => void;
  onEnd: () => void;
  onCancel: () => void;
}

/** Bis ans Ende reicht jede Skala: `stepped` hält an ihrem Rand. */
const TO_END = 1_000;
const STEPS: Readonly<Record<string, readonly [right: number, up: number]>> = {
  ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
  PageUp: [0, 10], PageDown: [0, -10], Home: [-TO_END, 0], End: [TO_END, 0]
};

/** Ein Regler in einer oder zwei Richtungen. Ein Zug reicht vom Aufsetzen bis zum Loslassen, mit Tasten bis zur letzten. */
function Slider({ name, label, now, max, text, x, y, thumb, paint, onMove, onStep, onEnd, onCancel }: SliderProps) {
  /** `grabX` und `grabY`: Wer den Knopf neben seiner Mitte greift, verschiebt ihn damit noch nicht. */
  const pointer = useRef<{ id: number; grabX: number; grabY: number } | null>(null);
  const keys = useRef(new Set<string>());

  function moveTo(event: PointerEvent<HTMLElement>): void {
    const box = event.currentTarget.getBoundingClientRect();
    if (!pointer.current || box.width <= 0 || box.height <= 0) return;
    onMove(clamp((event.clientX - pointer.current.grabX - box.left) / box.width), clamp((event.clientY - pointer.current.grabY - box.top) / box.height));
  }
  function onPointerDown(event: PointerEvent<HTMLElement>): void {
    if (event.button !== 0 || !event.isPrimary || pointer.current) return;
    event.preventDefault();
    // Vor dem ersten Schritt: So übernimmt das Farbfeld erst, was darin getippt ist.
    event.currentTarget.focus({ preventScroll: true });
    endKeys();
    const knob = event.target === event.currentTarget ? null : (event.target as HTMLElement).getBoundingClientRect();
    pointer.current = { id: event.pointerId, grabX: knob ? event.clientX - knob.left - knob.width / 2 : 0, grabY: knob ? event.clientY - knob.top - knob.height / 2 : 0 };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in test environments. */ }
    if (!knob) moveTo(event);
  }
  function onPointerEnd(event: PointerEvent<HTMLElement>): void {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    onEnd();
  }
  function endKeys(): void {
    if (keys.current.size === 0) return;
    keys.current.clear();
    onEnd();
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === "Escape" && (pointer.current || keys.current.size > 0)) {
      event.preventDefault();
      event.stopPropagation();
      pointer.current = null;
      keys.current.clear();
      onCancel();
      return;
    }
    const step = STEPS[event.key];
    if (!step || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    // Nach Escape wiederholt sich eine noch gehaltene Taste weiter; sie zählt erst nach dem Loslassen wieder.
    if (pointer.current || (event.repeat && !keys.current.has(event.key))) return;
    keys.current.add(event.key);
    const factor = event.shiftKey && event.key.startsWith("Arrow") ? 10 : 1;
    onStep(step[0] * factor, step[1] * factor);
  }

  return <div role="slider" tabIndex={0} className="color-slider" data-color-slider={name} aria-label={label}
    aria-valuemin={0} aria-valuemax={max} aria-valuenow={now} aria-valuetext={text}
    onPointerDown={onPointerDown} onPointerMove={(event) => { if (pointer.current?.id === event.pointerId) moveTo(event); }}
    onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onLostPointerCapture={onPointerEnd}
    onKeyDown={onKeyDown} onKeyUp={(event) => { if (keys.current.delete(event.key) && keys.current.size === 0) onEnd(); }}
    onBlur={() => {
      endKeys();
      if (!pointer.current) return;
      pointer.current = null;
      onEnd();
    }}>
    <span className="color-slider-track" style={paint} />
    <i style={{ left: `${String(x * 100)}%`, ...(y === undefined ? {} : { top: `${String(y * 100)}%` }), "--swatch": thumb } as CSSProperties} />
  </div>;
}
