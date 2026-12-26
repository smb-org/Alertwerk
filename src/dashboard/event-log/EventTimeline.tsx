import { useState } from "react";
import type { KeyboardEvent } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";

type Range = { from: number; to: number };
/** `range`: der Zeitraum der Leiste beim Wählen. Er bleibt stehen, sonst passten die Abschnitte nicht mehr. */
export type Slice = Range & { range: Range };
type Bucket = Range & { count: number };
type Timeline = Range & { stored_from: number | null; buckets: Bucket[] };

/** Schmale Leiste: Anzahl je Zeitabschnitt, ein Klick engt die Liste darauf ein. */
export function EventTimeline({ channelId, active, params, slice, onSelect }: {
  channelId: string; active: boolean; params: Record<string, string>; slice: Slice | null;
  onSelect: (slice: Slice | null) => void;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const shownParams = slice ? { ...params, from: String(slice.range.from), to: String(slice.range.to) } : params;
  const query = useQuery({
    queryKey: keys.events(channelId, { ...shownParams, view: "timeline" }),
    queryFn: ({ signal }) => request<Timeline>(
      `/api/c/${encodeURIComponent(channelId)}/events/timeline?${new URLSearchParams(shownParams).toString()}`, { signal }),
    enabled: active,
    placeholderData: keepPreviousData,
    staleTime: 0
  });
  const data = query.data?.buckets ? query.data : undefined;
  // Am Handy je zwei Abschnitte zusammen, sonst trifft kein Finger.
  const narrow = window.matchMedia?.("(max-width: 899px)").matches ?? false;
  const buckets = pairUp(data?.buckets ?? [], narrow ? 2 : 1);
  const max = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const picked = slice ? buckets.findIndex((bucket) => {
    const middle = (bucket.from + bucket.to) / 2;
    return middle >= slice.from && middle <= slice.to;
  }) : -1;
  // Genau ein Tab-Halt, die Pfeiltasten wandern.
  const lastFilled = buckets.reduce((last, bucket, index) => bucket.count ? index : last, buckets.length - 1);
  const tabStop = Math.min(cursor ?? (picked >= 0 ? picked : lastFilled), buckets.length - 1);
  const stored = data?.stored_from ?? null;
  const { time, span } = timelineTimes(data, buckets[0]);
  const describe = (bucket: Bucket): string =>
    `${span(bucket)}: ${bucket.count} ${bucket.count === 1 ? "Ereignis" : "Ereignisse"}`;
  const described = buckets[shown ?? picked];

  function move(event: KeyboardEvent<HTMLDivElement>): void {
    const next = event.key === "ArrowLeft" ? tabStop - 1 : event.key === "ArrowRight" ? tabStop + 1
      : event.key === "Home" ? 0 : event.key === "End" ? buckets.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const clamped = Math.max(0, Math.min(buckets.length - 1, next));
    setCursor(clamped);
    (event.currentTarget.children[clamped] as HTMLElement | undefined)?.focus();
  }

  return <div className="event-timeline">
    <div className="event-timeline-bars" role="group" aria-label="Ereignisse je Zeitabschnitt" onKeyDown={move}
      onMouseLeave={() => setShown(null)} aria-busy={query.isFetching}>
      {buckets.map((bucket, index) => <button key={index} type="button" tabIndex={index === tabStop ? 0 : -1}
        aria-label={describe(bucket)} aria-pressed={index === picked}
        aria-disabled={bucket.count === 0 && index !== picked}
        onMouseEnter={() => setShown(index)} onFocus={() => { setShown(index); setCursor(index); }} onBlur={() => setShown(null)}
        onClick={() => {
          if (index === picked) onSelect(null);
          else if (bucket.count > 0) onSelect({ from: bucket.from, to: bucket.to, range: { from: data!.from, to: data!.to } });
        }}>
        <i style={{ height: bucket.count ? `max(3px, ${(bucket.count / max) * 100}%)` : 0 }} />
      </button>)}
    </div>
    <div className="event-timeline-text">
      <span title={stored === null ? undefined : "Ältere Ereignisse sind nicht mehr gespeichert."}>
        {!data ? "" : stored === null ? time(data.from) : `gespeichert ab ${time(stored)}`}</span>
      <p>
        {query.isError ? <>
          <span>Zeitleiste nicht geladen.</span>
          <button type="button" onClick={() => { void query.refetch(); }}>Neu laden</button>
        </> : <>
          <span>{described ? describe(described) : !data ? "Zeitleiste wird geladen …"
            : buckets.length === 0 ? "Zeitraum nicht mehr gespeichert"
            : buckets.every((bucket) => bucket.count === 0) ? "Keine Ereignisse im Zeitraum"
              : `Höchstens ${String(max)} je Abschnitt`}</span>
          {slice && <button type="button" onClick={() => onSelect(null)}>Ganzer Zeitraum</button>}
        </>}
      </p>
      <span>{data ? time(data.to) : ""}</span>
    </div>
  </div>;
}

/**
 * Zeiten der Leiste: mit Sekunden, wenn ein Abschnitt kürzer als eine Minute ist, mit Wochentag und Datum, wenn
 * die Leiste über mehrere Tage geht.
 */
export function timelineTimes(range: Range | undefined, step: Range | undefined): {
  time: (ms: number) => string; span: (part: Range) => string;
} {
  const day = (ms: number): string => new Date(ms).toDateString();
  const days = range !== undefined && day(range.from) !== day(range.to);
  const clock: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit",
    ...(step && step.to - step.from + 1 < 60_000 ? { second: "2-digit" } : {}) };
  const short = new Intl.DateTimeFormat("de-DE", clock);
  const full = days ? new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", ...clock })
    : short;
  return {
    time: (ms) => full.format(ms),
    // Am selben Tag steht das Datum nur einmal.
    span: (part) => `${full.format(part.from)} bis ${(day(part.from) === day(part.to) ? short : full).format(part.to)}`
  };
}

function pairUp(buckets: Bucket[], size: number): Bucket[] {
  return Array.from({ length: Math.ceil(buckets.length / size) }, (_, index) => {
    const group = buckets.slice(index * size, (index + 1) * size);
    return { from: group[0]!.from, to: group.at(-1)!.to, count: group.reduce((sum, bucket) => sum + bucket.count, 0) };
  });
}
