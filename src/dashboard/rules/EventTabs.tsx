import type { RuleEventType } from "../../shared/types";
import { eventLabels } from "../labels";
import { useTabStrip } from "../shell/tab-strip";

export function EventTabs({ eventType, visibleEventTypes, counts, onSwitch }: {
  eventType: RuleEventType; visibleEventTypes: readonly RuleEventType[];
  counts: Record<string, number> | undefined; onSwitch: (next: RuleEventType) => void;
}) {
  const eventTabs = useTabStrip(eventType);
  return <div className="event-tabs" ref={eventTabs} role="tablist" aria-label="Ereignistypen" data-rule-tabs>
    {visibleEventTypes.map((type) => <button
      key={type}
      type="button"
      role="tab"
      data-event={type}
      aria-selected={type === eventType}
      tabIndex={type === eventType ? 0 : -1}
      onClick={() => onSwitch(type)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        const index = visibleEventTypes.indexOf(type);
        const offset = event.key === "ArrowRight" ? 1 : -1;
        const next = visibleEventTypes[(index + offset + visibleEventTypes.length) % visibleEventTypes.length]!;
        // Brechen die Reiter um (ab 900 px), kann die Zielzeile unter der klebenden Navigation liegen: dann scrollt der Browser
        // den Fokus mit `scroll-padding` ins Sichtbare. Auf der einzeiligen Leiste kümmert sich `useTabStrip` nur um die Waagerechte.
        document.querySelector<HTMLButtonElement>('[data-rule-tabs] [data-event="' + next + '"]')
          ?.focus({ preventScroll: !window.matchMedia("(min-width: 900px)").matches });
        onSwitch(next);
        event.preventDefault();
      }}
    ><span className="tab-label" data-label={eventLabels[type] ?? "Ereignis"}>{eventLabels[type] ?? "Ereignis"}</span><span className="mono">
      {counts ? String(counts[type] ?? 0) : "—"}
    </span></button>)}
  </div>;
}
