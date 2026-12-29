import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { isMac } from "../platform";
import { Icon } from "./icons";
import { Logo } from "./Logo";
import { hashOf, placeOf, places, type Place, type ViewId } from "./views";

const CLOSE_AFTER = 250;

/** Klicks wechseln über `onSelect`, damit die Rückfrage greift. Neuer Tab und Fenster bleiben dem Browser. */
export function followView(event: MouseEvent, onSelect: () => void): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  onSelect();
}

/**
 * Die Leiste mit den Orten. Beim Überfahren und bei Tastaturfokus öffnet daneben ein Menü mit den Ansichten
 * des Orts. Jede Ansicht ist auch ohne Menü erreichbar, über den Umschalter auf der Seite.
 */
export function Rail({ view, onSelect, onSearch }: { view: ViewId; onSelect: (view: ViewId) => void; onSearch: () => void }) {
  const [open, setOpen] = useState<Place["id"] | null>(null);
  const timer = useRef<number | undefined>(undefined);
  // Nach Klick oder Escape bleibt das Menü zu, obwohl Maus oder Fokus noch auf dem Ort stehen.
  const muted = useRef<Place["id"] | null>(null);
  const current = placeOf(view).id;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function show(place: Place): void {
    window.clearTimeout(timer.current);
    if (muted.current !== place.id) setOpen(place.views.length > 1 ? place.id : null);
  }

  function leave(): void {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { muted.current = null; setOpen(null); }, CLOSE_AFTER);
  }

  function choose(place: Place, next: ViewId): void {
    muted.current = place.id;
    setOpen(null);
    onSelect(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>("li[data-rail-item]");
    if (!item) return;
    const link = item.querySelector<HTMLElement>("[data-place]")!;
    const menu = [...item.querySelectorAll<HTMLElement>(".rail-menu a")];
    const at = menu.indexOf(target);
    if (event.key === "Escape") {
      // Nur ein offenes Untermenü verbraucht die Taste; dann schließt nicht auch noch, was darunter liegt.
      if (open !== link.dataset.place) return;
      event.preventDefault();
      event.stopPropagation();
      muted.current = link.dataset.place as Place["id"];
      setOpen(null);
      link.focus();
      return;
    }
    if (at >= 0) {
      const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: menu.length - 1 }[event.key];
      if (next !== undefined) { event.preventDefault(); menu[(next + menu.length) % menu.length]!.focus(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); link.focus(); }
      return;
    }
    // Schmal gibt es das Untermenü nicht (shell.css), dort führt Pfeil rechts zum nächsten Ort.
    if (event.key === "ArrowRight" && link.hasAttribute("aria-expanded") && !window.matchMedia?.("(max-width: 899px)").matches) {
      event.preventDefault();
      // Ein noch laufendes Schließen (Maus hat eben einen Ort verlassen) würde das neue Menü sonst wegnehmen.
      window.clearTimeout(timer.current);
      muted.current = null;
      setOpen(link.dataset.place as Place["id"]);
      window.requestAnimationFrame(() => (item.querySelector<HTMLElement>(".rail-menu [aria-current]") ??
        item.querySelector<HTMLElement>(".rail-menu a"))?.focus());
      return;
    }
    // Pfeile bewegen nur den Fokus, gewechselt wird erst mit Enter.
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const links = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-place]")];
    links[(links.indexOf(link) + step + links.length) % links.length]!.focus();
  }

  const onPointer = (event: PointerEvent, action: () => void) => { if (event.pointerType === "mouse") action(); };

  return <nav className="rail" aria-label="Einstellungsbereiche" onKeyDown={onKeyDown}>
    <div className="rail-brand"><Logo size={26} /><span>Alertwerk</span></div>
    <ul>
      {places.map((place) => <li key={place.id} data-rail-item
        onPointerEnter={(event) => onPointer(event, () => show(place))}
        onPointerLeave={(event) => onPointer(event, leave)}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return;
          if (muted.current === place.id) muted.current = null;
          setOpen((value) => value === place.id ? null : value);
        }}>
        <a href={place.views[0].hash} className="rail-link float-trigger" data-place={place.id}
          id={place.views.length === 1 ? `tab-${place.views[0].id}` : undefined}
          data-section={place.views.length === 1 ? place.views[0].id : undefined}
          aria-current={current === place.id ? "page" : undefined}
          aria-expanded={place.views.length > 1 ? open === place.id : undefined}
          onFocus={(event) => { if (isKeyboardFocus(event.currentTarget)) show(place); }}
          onClick={(event) => followView(event, () => choose(place,
            current === place.id ? view : place.views[0].id))}>
          <Icon name={place.id} size={26} /><span>{place.label}</span>
        </a>
        {/* Safari fokussiert Links beim Klick nicht: ohne preventDefault verliert die Leiste beim Drücken den
            Fokus, und das Menü verschwindet, bevor der Klick ankommt. */}
        {open === place.id && <div className="rail-menu float float-menu" role="group" aria-label={place.label}
          onMouseDown={(event) => event.preventDefault()}>
          {place.views.map((entry) => <a key={entry.id} href={hashOf(entry.id)}
            aria-current={view === entry.id ? "page" : undefined}
            onClick={(event) => followView(event, () => {
              // Per Tastatur gewählt: Das Menü verschwindet gleich, der Fokus geht auf den Ort statt ins Leere.
              const item = event.currentTarget.closest("li")!;
              if (item.contains(document.activeElement)) item.querySelector<HTMLElement>("[data-place]")!.focus();
              choose(place, entry.id);
            })}>{entry.label}</a>)}
        </div>}
      </li>)}
    </ul>
    <button type="button" className="rail-search" aria-label="Schnellsuche öffnen" aria-keyshortcuts="Control+K Meta+K"
      title={`Schnellsuche (${isMac() ? "⌘" : "Strg+"}K)`} onClick={onSearch}>
      <Icon name="search" size={24} /><span>Suchen</span>
    </button>
  </nav>;
}

function isKeyboardFocus(element: HTMLElement): boolean {
  try { return element.matches(":focus-visible"); } catch { return true; }
}

/** Kopf eines Orts mit mehreren Ansichten: Ortsname und Umschalter. */
export function PlaceHead({ view, onSelect, counts = {} }: {
  view: ViewId; onSelect: (view: ViewId) => void; counts?: Partial<Record<ViewId, number>>;
}) {
  const place = placeOf(view);
  if (place.views.length < 2) return null;
  return <div className="place-head">
    <span className="place-name" aria-hidden="true">{place.label}</span>
    <nav className="place-switch" aria-label={place.label}>
      {place.views.map((entry) => <a key={entry.id} id={`tab-${entry.id}`} href={entry.hash} data-section={entry.id}
        aria-current={view === entry.id ? "page" : undefined}
        onClick={(event) => followView(event, () => onSelect(entry.id))}>{entry.label}
        {counts[entry.id] !== undefined && <span className="place-count">{counts[entry.id]}</span>}</a>)}
    </nav>
  </div>;
}
