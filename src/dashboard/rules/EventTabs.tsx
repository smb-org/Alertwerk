import type { RuleEventType } from "../../shared/types";
import { Glyph } from "../event-log/icons";
import { eventLabels } from "../labels";
import { useTabStrip } from "../shell/tab-strip";
import { families, familyIcon, familyOf } from "./rule-line";

/** Ein Reiter je Linie; die Art innerhalb der Linie wählt `KindSwitch` neben der Überschrift. */
export function EventTabs({ eventType, visibleEventTypes, counts, onSwitch }: {
  eventType: RuleEventType; visibleEventTypes: readonly RuleEventType[];
  counts: Record<string, number> | undefined; onSwitch: (next: RuleEventType) => void;
}) {
  const eventTabs = useTabStrip(eventType);
  const lines = families.map((family) => ({ family, kinds: family.kinds.filter((kind) => visibleEventTypes.includes(kind)) }))
    .filter((line) => line.kinds.length > 0);
  const current = familyOf(eventType);
  return <div className="event-tabs" ref={eventTabs} role="tablist" aria-label="Ereignistypen" data-rule-tabs>
    {lines.map(({ family, kinds }, index) => {
      const type = kinds[0]!;
      const selected = family === current;
      const label = kinds.length > 1 ? family.label : eventLabels[type] ?? family.label;
      return <button
        key={family.label}
        type="button"
        role="tab"
        data-event={type}
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        onClick={() => { if (!selected) onSwitch(type); }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const offset = event.key === "ArrowRight" ? 1 : -1;
          const next = lines[(index + offset + lines.length) % lines.length]!.kinds[0]!;
          // Brechen die Reiter um (ab 900 px), kann die Zielzeile unter der klebenden Navigation liegen: dann scrollt der
          // Browser den Fokus mit `scroll-padding` ins Sichtbare. Auf der einzeiligen Leiste kümmert sich `useTabStrip`
          // nur um die Waagerechte.
          document.querySelector<HTMLButtonElement>('[data-rule-tabs] [data-event="' + next + '"]')
            ?.focus({ preventScroll: !window.matchMedia("(min-width: 900px)").matches });
          onSwitch(next);
          event.preventDefault();
        }}
      ><span className="tab-icon" style={{ color: selected ? undefined : family.color }}>
        <Glyph name={familyIcon(family)} size={16} /></span><span className="tab-label" data-label={label}>{label}</span>
        <span className="mono sr-only">{counts ? String(kinds.reduce((sum, kind) => sum + (counts[kind] ?? 0), 0)) : "—"}</span>
      </button>;
    })}
  </div>;
}

export function KindSwitch({ eventType, visibleEventTypes, onSwitch }: {
  eventType: RuleEventType; visibleEventTypes: readonly RuleEventType[]; onSwitch: (next: RuleEventType) => void;
}) {
  const kinds = familyOf(eventType).kinds.filter((kind) => visibleEventTypes.includes(kind));
  if (kinds.length < 2) return null;
  return <div className="kind-switch" role="group" aria-label="Art in dieser Linie">
    {kinds.map((kind) => <button type="button" key={kind} data-kind={kind} aria-pressed={kind === eventType}
      onClick={() => onSwitch(kind)}>{eventLabels[kind] ?? kind}</button>)}
  </div>;
}
