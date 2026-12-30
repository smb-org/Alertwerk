import { Fragment, startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OverlayInfo } from "../../shared/overlays";
import { EVENT_TYPES, type EventType } from "../../shared/types";
import { conditionValueText } from "../rules/rule-summary";
import { conditionField, expectedText } from "./condition-text";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { actionLabels, actionStateLabels, outcomeLabels, statusLabels } from "../labels";
import { eventClockTime, eventStatusLabel, eventTypeLabel, loadError, phaseTexts, reasonText, replayErrorMessage, sceneStatesText, summaryExtra } from "./codes";
import { useWrite } from "../data/writes";
import { replayQuestion, useScenes } from "../scenes/scene-data";
import { MAIN_SCENE } from "../scenes/scene-places";
import { useConnectionStatus } from "../sections/connection-data";
import { toast } from "../shell/toast";
import { eventLine, Glyph, type GlyphName } from "./icons";
import { EventTimeline, type Slice } from "./EventTimeline";
import { RuleLinks } from "../search/RuleLinks";
import type { JumpTarget } from "../shell/jump";
import "../styles/events.css";
import "../styles/search.css";
import { CloseButton } from "../shell/close-details";

type JsonRecord = Record<string, unknown>;
type EventRow = JsonRecord & { seq: number };
type EventPage = { events?: EventRow[]; next_before?: number | null };
type EventFilters = Record<string, string>;
type FilterSnapshot = { params: EventFilters; period: string };

/** Warum trotz Treffer kein Video der Person lief (`playback.personal_media_issue`). */
const personalIssueTexts: Record<string, string> = {
  no_video: "Kein Video der Person vorhanden, der Alert lief unverändert.",
  no_layer: "Der Alert hat keine Video-Ebene, er lief unverändert."
};

const statusOptions = [
  ["queued", statusLabels.queued], ["playing", statusLabels.playing], ["pending_eval", statusLabels.pending_eval],
  ["done", statusLabels.done], ["expired", statusLabels.expired], ["failed", statusLabels.failed], ["ignored", statusLabels.ignored],
  ["cooldown", statusLabels.cooldown], ["delegating", statusLabels.delegating], ["delegated", statusLabels.delegated]
] as const;

/** Ein Klick, der das Event-Log mit einem Ereignis öffnet. Jede Kennung gilt einmal. */
export interface EventRequest { id: number; seq: number }

export function EventLogSection({ channelId, active = false, request: eventRequest, admin = false, onJump }: {
  channelId: string; active?: boolean; request?: EventRequest; admin?: boolean; onJump?: (target: JumpTarget) => void;
}) {
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const previousActive = useRef(active);
  const usedRequestId = useRef<number | undefined>(undefined);
  const listRef = useRef<HTMLDivElement>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const rowButtons = useRef(new Map<number, HTMLButtonElement>());
  /** Ein angefordertes Ereignis kann außerhalb des Filters liegen, dann nimmt die Liste den Fokus. */
  const focusRow = useCallback((seq: number): void => {
    window.requestAnimationFrame(() => (rowButtons.current.get(seq) ?? listRef.current)?.focus({ preventScroll: true }));
  }, []);
  const [customRangeOpen, setCustomRangeOpen] = useState(false);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [applied, setApplied] = useState<FilterSnapshot>(() => buildFilters({ period: "today" }));
  const [queryEnabled, setQueryEnabled] = useState(active);
  /** Auf der Zeitleiste gewählter Abschnitt; er engt nur die Liste ein, die Leiste zeigt weiter den Zeitraum. */
  const [slice, setSlice] = useState<Slice | null>(null);
  /** Kennung der angeforderten Anzeige, deren Überschrift noch ins Bild gehört. */
  const [revealId, setRevealId] = useState<number | undefined>(undefined);
  const revealedId = useRef<number | undefined>(undefined);

  const listParams = slice ? { ...applied.params, from: String(slice.from), to: String(slice.to) } : applied.params;
  const listKey = keys.events(channelId, listParams);
  const eventList = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams(listParams);
      if (pageParam !== undefined) params.set("before", String(pageParam));
      return request<EventPage>(`/api/c/${encodeURIComponent(channelId)}/events?${params.toString()}`, { signal });
    },
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => Number.isSafeInteger(lastPage.next_before) ? lastPage.next_before : undefined,
    enabled: active && queryEnabled,
    staleTime: 0
  });

  const detailQuery = useQuery({
    queryKey: keys.event(channelId, selectedSeq ?? 0),
    queryFn: ({ signal }) => request<JsonRecord>(`/api/c/${encodeURIComponent(channelId)}/events/${String(selectedSeq)}`, { signal }),
    enabled: active && selectedSeq !== null,
    staleTime: 30_000
  });

  // Nur für die Reichweite von „Erneut abspielen“ und die Zeile „Szenen“; ohne Liste zählt der Status, den der Kopf holt.
  const { data: scenes, dataUpdatedAt: scenesAt } = useScenes(channelId, { enabled: active && selectedSeq !== null });
  const status = useConnectionStatus(channelId, { enabled: false }).data;
  const manyScenes = (scenes ?? status?.scenes ?? []).length > 1;

  const replayWrite = useWrite<number, { seq?: number }>({
    ask: () => replayQuestion(scenes, status),
    channelId,
    resource: "event-replay",
    fn: (seq) => request<{ seq?: number }>(`/api/c/${encodeURIComponent(channelId)}/events/${String(seq)}/replay`, {
      method: "POST", body: {}
    })
  });

  const entries = (eventList.data?.pages ?? []).flatMap((page) => Array.isArray(page.events) ? page.events : []);
  // Nur für Vorleser: Eine sichtbare Meldung bei jedem Laden verdeckt am Handy die Liste.
  const loadState = eventList.isFetching ? "Ereignisse werden geladen …"
    : eventList.isSuccess ? entries.length ? "Ereignisse geladen." : "Keine passenden Ereignisse." : "";
  const detail = asRecord(detailQuery.data);
  const playback = asRecord(detail.playback);
  const hasScene = !detailQuery.isPlaceholderData && Boolean(playback.scene);

  /** Oberste sichtbare Zeile samt Abstand zur Listenkante; `null` heißt: Die Liste steht oben und darf wachsen. */
  const anchor = useRef<{ seq: number; top: number } | null>(null);
  const rowOffset = (box: HTMLElement, button: HTMLElement): DOMRect & { offset: number } => {
    const rect = (button.closest("tr") ?? button).getBoundingClientRect();
    return Object.assign(rect, { offset: rect.top - box.getBoundingClientRect().top });
  };
  const noteAnchor = (): void => {
    const box = listRef.current;
    anchor.current = null;
    if (!box || (box.scrollTop === 0 && selectedSeq === null)) return;
    for (const { seq } of entries) {
      const button = rowButtons.current.get(seq);
      if (!button) continue;
      const row = rowOffset(box, button);
      if (row.offset + row.height > 0) { anchor.current = { seq, top: row.offset }; return; }
    }
  };
  const rowKey = entries.map((entry) => entry.seq).join();
  useLayoutEffect(() => {
    if (!active) return;
    const box = listRef.current;
    const button = anchor.current && rowButtons.current.get(anchor.current.seq);
    if (box && button) box.scrollTop += rowOffset(box, button).offset - anchor.current!.top;
    noteAnchor();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nur bei geänderten Zeilen oder neuer Auswahl
  }, [active, rowKey, selectedSeq]);

  useEffect(() => {
    const activated = active && !previousActive.current;
    previousActive.current = active;
    if (!active) {
      startTransition(() => setQueryEnabled(false));
      return;
    }
    const requested = eventRequest && eventRequest.id !== usedRequestId.current ? eventRequest : null;
    if (requested) usedRequestId.current = requested.id;
    if (activated || requested) setSelectedSeq(requested?.seq ?? null);
    if (requested) setRevealId(requested.id);
    if (!activated) return;
    setSlice(null);
    const next = refreshRelativeRange(applied);
    startTransition(() => {
      if (!sameParams(next.params, applied.params)) setApplied(next);
      setQueryEnabled(true);
    });
  }, [active, applied, eventRequest]);

  useEffect(() => {
    if (eventList.error) toast(`Ereignisse konnten nicht geladen werden. ${loadError(eventList.error)}`, "error");
  }, [eventList.error]);

  useEffect(() => {
    if (selectedSeq === null || !active) return;
    detailHeadingRef.current?.focus({ preventScroll: true });
    // Nur beim angeforderten Sprung: Die Seite des Herkunftsbereichs kann weit unten stehen, dann läge die
    // Überschrift hinter Kopf und Reiterleiste. Normales Auswählen verschiebt nichts.
    if (revealId !== revealedId.current) {
      revealedId.current = revealId;
      window.scrollTo({ top: 0 });
    }
  }, [selectedSeq, active, revealId]);

  useEffect(() => {
    if (!active || selectedSeq === null) return;
    const closeOnEscape = (keyboardEvent: KeyboardEvent) => {
      if (keyboardEvent.key !== "Escape" || keyboardEvent.defaultPrevented) return;
      setSelectedSeq(null);
      focusRow(selectedSeq);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [active, focusRow, selectedSeq]);

  function selectSlice(next: Slice | null): void {
    setSlice(next);
    setSelectedSeq(null);
    anchor.current = null;
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  function applyFilters(): void {
    const next = buildFilters(formRef.current ? readForm(formRef.current) : { period: "today" });
    const unchanged = sameParams(next.params, applied.params);
    setApplied(next);
    // Ein Verlassen der Felder ohne Änderung behält den Abschnitt.
    selectSlice(unchanged ? slice : null);
    if (unchanged) {
      void queryClient.resetQueries({ queryKey: keys.events(channelId, slice ? listParams : next.params), exact: true });
      void queryClient.invalidateQueries({ queryKey: keys.events(channelId, { ...next.params, view: "timeline" }) });
    }
  }

  function closeDetail(returnFocus: boolean): void {
    const previous = selectedSeq;
    setSelectedSeq(null);
    if (returnFocus && previous !== null) focusRow(previous);
  }

  async function replaySelected(): Promise<void> {
    if (selectedSeq === null || detailQuery.isPlaceholderData || replayWrite.isPending || !hasScene) return;
    try {
      const result = await replayWrite.run(selectedSeq);
      if (!result) return;
      // Die Wiederholung läge außerhalb eines früheren Abschnitts.
      setSlice(null);
      await queryClient.resetQueries({ queryKey: keys.events(channelId, applied.params), exact: true });
      void queryClient.invalidateQueries({ queryKey: keys.events(channelId, { ...applied.params, view: "timeline" }) });
      if (Number.isSafeInteger(result?.seq)) {
        const replayedSeq = Number(result?.seq);
        try {
          await queryClient.fetchQuery({
            queryKey: keys.event(channelId, replayedSeq),
            queryFn: ({ signal }) => request<JsonRecord>(`/api/c/${encodeURIComponent(channelId)}/events/${String(replayedSeq)}`, { signal })
          });
        } catch { /* The detail panel renders its own load error, as it does for a selected row. */ }
        setSelectedSeq(replayedSeq);
      }
      toast("Wiedergabe wurde eingereiht.");
    } catch (error) {
      toast(replayErrorMessage(error), "error");
    }
  }

  const onFilterChange = (event: ChangeEvent<HTMLFormElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.matches("[data-log-period]")) setCustomRangeOpen(target.value === "custom");
    applyFilters();
  };

  const narrow = window.matchMedia?.("(max-width: 899px)").matches ?? false;

  return <section
    className="panel event-log-panel"
    id="panel-event-log"
    data-panel="event-log"
    aria-label="Ereignisse"
    hidden={!active}
  >
    <h1 className="panel-title" data-panel-heading="event-log">Ereignisse</h1>
    <p className="sr-only" role="status" data-log-load-state>{loadState}</p>
    <form
      ref={formRef}
      className="event-log-filters"
      data-event-log-filters
      onChange={onFilterChange}
      onSubmit={(submitEvent) => { submitEvent.preventDefault(); applyFilters(); }}
    >
      <label><span className="sr-only">Ereignistyp</span><select name="type" data-log-type defaultValue="">
        <option value="">Alle Ereignistypen</option>
        {EVENT_TYPES.map((type) => <option key={type} value={type}>{eventTypeLabel(type)}</option>)}
      </select></label>
      <label><span className="sr-only">Status</span><select name="status" data-log-status defaultValue="">
        <option value="">Alle Status</option>
        {statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label><span className="sr-only">Quelle</span><select name="origin" data-log-origin defaultValue="all">
        <option value="all">Echt und Test</option><option value="real">Echt</option><option value="test">Test</option>
      </select></label>
      <div className="event-log-period" data-log-period-wrap data-window-scope
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !customRangeOpen) return;
          event.stopPropagation();
          // Erst der Fokus (er würde wieder öffnen), dann schließen.
          event.currentTarget.querySelector("select")?.focus();
          setCustomRangeOpen(false);
        }}
        // Das Feld schließt, sobald der Fokus den Zeitraum verlässt: Sonst verdeckt es Zeitleiste und Liste.
        onFocus={(event) => setCustomRangeOpen(event.currentTarget.querySelector("select")?.value === "custom")}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setCustomRangeOpen(false); }}>
        <label><span className="sr-only">Zeitraum</span><select name="period" data-log-period defaultValue="today">
          <option value="today">Heute</option><option value="24h">24 Stunden</option><option value="7d">7 Tage</option>
          <option value="custom">Eigener Zeitraum</option>
        </select></label>
        <details className="event-log-custom-range" data-log-custom-range open={customRangeOpen}
          // Der Klick daneben schließt am DOM, der Zustand zieht hier nach.
          onToggle={(event) => setCustomRangeOpen(event.currentTarget.open)}>
          <summary>Eigener Zeitraum</summary>
          <div className="event-log-custom-fields float">
            {/* Erst der Fokus (er würde wieder öffnen), dann schließen. */}
            <CloseButton onClose={() => {
              formRef.current?.querySelector<HTMLElement>("[data-log-period]")?.focus();
              setCustomRangeOpen(false);
            }} />
            <h3 className="float-title">Zeitraum wählen</h3>
            <label>Von<input name="from" type="datetime-local" data-log-from onBlur={applyFilters} /></label>
            <label>Bis<input name="to" type="datetime-local" data-log-to onBlur={applyFilters} /></label>
          </div>
        </details>
      </div>
      <label className="event-log-user"><span className="sr-only">Nutzer</span><input name="user" data-log-user maxLength={80}
        autoComplete="off" placeholder="Name, Login, ID" onBlur={applyFilters} /></label>
      <button
        type="button"
        className="btn-small"
        data-log-reset
        onClick={() => {
          formRef.current?.reset();
          setCustomRangeOpen(false);
          setSlice(null);
          applyFilters();
        }}
      >Zurücksetzen</button>
      <span className="event-log-count" data-log-count>{entries.length}{eventList.hasNextPage ? "+" : ""} {entries.length === 1 && !eventList.hasNextPage ? "Ereignis" : "Ereignisse"}</span>
    </form>
    <EventTimeline channelId={channelId} active={active && queryEnabled} params={applied.params} slice={slice}
      onSelect={selectSlice} />
    <div className="event-log-layout" data-detail-open={String(selectedSeq !== null)}>
      <section className="event-log-column">
        <h2 className="sr-only" id="event-log-list-heading">Neueste Ereignisse</h2>
        <div ref={listRef} className="event-log-scroll" data-event-log-list role="region" aria-labelledby="event-log-list-heading"
          aria-busy={eventList.isFetching} tabIndex={0} onScroll={noteAnchor}>
          {entries.length > 0 ? <table className="event-log-table">
            <thead><tr>
              <th scope="col"><span className="sr-only">Art</span></th>
              <th scope="col">Nutzer · Typ · Inhalt</th>
              <th scope="col" className="event-log-rule">Regel</th>
              <th scope="col">Zeit</th>
              <th scope="col">Status</th>
            </tr></thead>
            <tbody>{entries.map((entry) => <EventRowView
              key={entry.seq}
              entry={entry}
              selected={entry.seq === selectedSeq}
              buttonRef={(node) => {
                if (node) rowButtons.current.set(entry.seq, node);
                else rowButtons.current.delete(entry.seq);
              }}
              onSelect={() => setSelectedSeq(entry.seq)}
            />)}</tbody>
          </table> : eventList.isFetching ? <div className="event-log-skeleton" aria-hidden="true">
            {Array.from({ length: 6 }, (_, index) => <span key={index} />)}
          </div> : eventList.error ? <div className="event-log-state">
            <p>Ereignisse konnten nicht geladen werden. {loadError(eventList.error)}</p>
            <button type="button" className="btn-small" onClick={() => { void eventList.refetch(); }}>Neu laden</button>
          </div> : <p className="event-log-state">Keine passenden Ereignisse.</p>}
        </div>
        <div className="event-log-more">
          <button
            type="button"
            className="btn-small"
            data-log-more
            hidden={!eventList.hasNextPage}
            disabled={eventList.isFetchingNextPage}
            onClick={() => { void eventList.fetchNextPage(); }}
          >Ältere laden</button>
        </div>
      </section>
      <aside className="event-log-column" data-open={String(selectedSeq !== null)} aria-labelledby="event-log-detail-heading">
        <div className="event-log-detail-head">
          <h2 id="event-log-detail-heading" data-event-log-detail-heading ref={detailHeadingRef} tabIndex={-1}>Ereignisdetails</h2>
          <button type="button" className="btn-small event-log-close" data-log-close
            hidden={selectedSeq === null} onClick={() => closeDetail(true)}>{narrow ? "Zurück" : "Schließen"}</button>
          <button type="button" className="btn-small event-log-replay" data-log-replay disabled={!hasScene || replayWrite.isPending}
            hidden={selectedSeq === null} onClick={() => { void replaySelected(); }}>
            Erneut abspielen
          </button>
        </div>
        <div className="event-log-detail" data-event-log-detail role="region" aria-live="polite"
          aria-busy={selectedSeq !== null && (detailQuery.isPending || detailQuery.isPlaceholderData)} aria-atomic="true">
          {selectedSeq === null ? <p className="event-log-empty">Wähle ein Ereignis aus der Liste.</p>
            : detailQuery.isPending || detailQuery.isPlaceholderData ? <p className="muted">Ereignisdetails werden geladen …</p>
              : detailQuery.error ? <div className="event-log-state">
                <p>Ereignisdetails konnten nicht geladen werden. {loadError(detailQuery.error)}</p>
                <button type="button" className="btn-small" onClick={() => { void detailQuery.refetch(); }}>Neu laden</button>
              </div> : <EventDetail key={selectedSeq} data={detail} channelId={channelId}
                manyScenes={manyScenes} scenes={scenesAt >= detailQuery.dataUpdatedAt ? scenes : undefined}
                links={onJump && <RuleLinks channelId={channelId} type={asRecord(detail.event).type}
                  event={asRecord(detail.event)} admin={admin} className="btn-small" onJump={onJump} />} />}
        </div>
      </aside>
    </div>
  </section>;
}

function EventRowView({ entry, selected, buttonRef, onSelect }: {
  entry: EventRow; selected: boolean; buttonRef: (node: HTMLButtonElement | null) => void; onSelect: () => void;
}) {
  const type = eventTypeLabel(entry.type);
  const user = entry.user_name ? String(entry.user_name) : "";
  const summary = summaryExtra(entry.type, entry.summary);
  const rule = String(entry.rule_name ?? (entry.rule_id ? "Regel zugeordnet" : "–"));
  const status = `${eventStatusLabel(entry.status)}${entry.is_test ? " · Test" : ""}${entry.replay_of ? " · Wiederholung" : ""}`;
  const state = eventStatusState(entry.status);
  const line = eventLine(entry.type);
  // Die ganze Zeile wählt aus; Tastatur und Vorleser nutzen den Knopf darin, dessen Klick hier mit ankommt.
  return <tr data-selected={selected} onClick={onSelect}>
    <td className="event-log-icon" data-ev={line}><Glyph name={line} /></td>
    <td className="event-log-who">
      <button ref={buttonRef} type="button" className="event-log-row" data-event-seq={String(entry.seq)}
        aria-pressed={selected} title={[user, type, summary].filter(Boolean).join(" · ")}
        aria-label={`Details zu ${[type, user, summary, rule, status].filter(Boolean).join(", ")}`}>
        {user && <strong>{user}</strong>}<span>{summary ? `${type} · ${summary}` : type}</span>
      </button>
    </td>
    <td className="event-log-rule" title={rule}>{rule}</td>
    <td className="event-log-time" title={eventTime(entry.received_at)}>{eventClockTime(entry.received_at)}</td>
    <td className="event-log-status"><span className="status-chip" data-state={state} title={status}>
      <Glyph name={statusGlyphs[state]} size={14} />{status}
    </span></td>
  </tr>;
}

/** `scenes`: die Liste der Szenen, falls sie neuer ist als `data`; sonst gelten die Namen aus dem Ereignis. */
function EventDetail({ data, channelId, manyScenes, scenes, links }: {
  data: JsonRecord; channelId: string; manyScenes: boolean; scenes?: OverlayInfo[]; links?: ReactNode;
}) {
  const event = asRecord(data.event);
  const trace = asRecord(data.trace);
  const playback = asRecord(data.playback);
  const mediaChoice = playback.media_choice ? asRecord(playback.media_choice) : null;
  const personalIssue = personalIssueTexts[String(playback.personal_media_issue)];
  const rules = asRecords(trace.rules);
  // Mit nur der ersten Szene sagt die Zeile nichts.
  const targets = asRecords(playback.overlays).map((target) => scenes
    ? { ...target, name: scenes.find((scene) => scene.key === target.key)?.name } : target);
  const sceneStates = manyScenes || targets.some((target) => target.key !== MAIN_SCENE) ? sceneStatesText(targets) : null;
  const history = asRecords(data.history);
  const actions = asRecords(data.actions);
  const selectedRule = rules.find((rule) => rule.id === event.rule_id);
  const ruleName = selectedRule?.name ?? (event.rule_id ? "Regel zugeordnet" : "Keine passende Regel");
  const terminalHistory = [...history].reverse().find((entry) => ["done", "delegated", "failed", "expired"]
    .includes(String(entry.state ?? entry.status)));
  const eventType = isEventType(event.type) ? event.type : undefined;
  // Namen nur laden, wenn eine Bedingung auf eine Liste zeigt.
  const lists = useQuery({
    queryKey: keys.lists(channelId),
    queryFn: ({ signal }) => request<{ lists?: Array<{ id: number; name: string }> }>(
      `/api/c/${encodeURIComponent(channelId)}/lists`, { signal }),
    enabled: rules.some((rule) => asRecords(rule.conditions).some((condition) =>
      condition.op === "in_list" || condition.op === "not_in_list"))
  }).data?.lists;
  const subUpgrade = eventType === "channel.subscribe" ? subscriptionUpgradeSummary(event) : null;

  const line = eventLine(event.type);
  // Alte oder fremde Spuren: Was nicht in die Linie passt, bleibt als Rohdaten lesbar.
  const unknownTrace = Object.keys(trace).length > 0 && !Array.isArray(trace.rules);

  return <>
    <p className="event-log-who-head" data-ev={line}>
      <Glyph name={line} size={24} />
      <strong>{[event.user_name ?? event.user_login, eventTypeLabel(event.type)].filter(Boolean).join(" · ")}</strong>
      <span>{eventTime(event.received_at)}, {event.is_test ? "Test" : "Echt"}</span>
    </p>
    <p className="replay-note">Nur Overlay: Chat, Webhook, OBS und Zähler laufen nicht erneut.{manyScenes &&
      " „Erneut abspielen“ spielt in allen Szenen des Alerts."}</p>
    {links && <div className="event-log-rule-links">{links}</div>}
    <DetailSection title="So wurde entschieden">
      <Pairs pairs={[["Weil", decisionText(trace, rules)], ...(trace.reason === "alert_test" ? [] : [["Ausgewählte Regel", ruleName] as [string, unknown]]),
        ["Variante", variantNumber(event.choice_index)]]} />
      {typeof trace.omitted === "number" && trace.omitted > 0 &&
        <p className="muted">Die Spur wurde beim Speichern gekürzt, {trace.omitted} Angaben fehlen.</p>}
      {unknownTrace ? <>
        <p className="muted">Die Spur dieses Ereignisses hat ein unbekanntes Format.</p>
        <EventJson value={trace} label="Spur anzeigen" />
      </> : rules.length === 0 ? <p className="muted">Keine Regel geprüft.</p> : <ol className="event-path" data-ev={line}>
        {rules.map((rule, index) => {
          const position = Number.isSafeInteger(rule.position) ? Number(rule.position) + 1 : index + 1;
          const conditions = asRecords(rule.conditions);
          const outcome = String(rule.outcome);
          return <li key={`${String(rule.id ?? "rule")}-${index}`}>
            <span className="event-station"><Glyph name={outcomeGlyphs[outcome] ?? "unknown"} size={12} /></span>
            <article>
              <h4>Schritt {String(position)} · {String(rule.name ?? "Unbenannt")}</h4>
              <Pairs pairs={([["Ergebnis", outcomeLabels[outcome] ?? "Nicht geprüft"],
                ["Cooldown", cooldownSummary(rule.cooldown)], ["Variante", choiceSummary(rule.choice)]] as Array<[string, unknown]>)
                .filter(([, value]) => value !== null)} />
              {conditions.length > 0 && <div className="event-conditions">
                <p className="muted">{conditions.some((condition) => condition.value !== undefined)
                  ? "Bedingungen: Soll, Ergebnis und Ist" : "Bedingungen mit Ergebnis und Ist-Wert"}</p>
                {conditions.map((condition, conditionIndex) => {
                  const descriptor = conditionField(eventType, String(condition.field));
                  const result = condition.result === "true" ? "Erfüllt" : condition.result === "false" ? "Nicht erfüllt" :
                    condition.result === "pending" ? "Ausstehend" : condition.result === "failed" ? "Fehlgeschlagen" : "Nicht geprüft";
                  const expected = expectedText(condition, descriptor,
                    { known: typeof rule.record_id === "string", truncated: trace.truncated === true, lists, eventType });
                  return <Pairs key={conditionIndex} pairs={[[expected,
                    `${result} · Ist: ${conditionValueText(condition.actual, descriptor)}`]]} />;
                })}
              </div>}
            </article>
          </li>;
        })}
        <li className="event-path-end">
          <span className="event-station"><Glyph name={statusGlyphs[eventStatusState(event.status)]} size={12} /></span>
          <strong>Ende: {eventStatusLabel(event.status)}</strong>
        </li>
      </ol>}
    </DetailSection>
    <DetailSection title="Eingang">
      <Pairs pairs={[["Quelle / Version", `${event.is_test ? "Test" : "Echt"} · ${event.version ?? "–"}`],
        ["Nachrichten-ID", event.message_id], ["Empfangen", eventTime(event.received_at)], ["Ereigniszeit", eventTime(event.occurred_at)],
        ["Nutzer", event.user_name ?? event.user_login], ["Quelle", event.is_test ? "Test" : "Echt"],
        ["Gesperrt", event.blocked ? "Ja" : "Nein"], ["Wiederholung von", event.replay_of ?? null],
        ...(subUpgrade ? [["Abo-Wechsel", subUpgrade] as [string, unknown]] : []),
        ["Ausgelöst von", event.replayed_by ?? null]]} />
      <EventJson value={event.payload} />
    </DetailSection>
    <DetailSection title="Abspielen">
      <Pairs pairs={[["Status", `${eventStatusLabel(event.status)}${event.phase ? ` · ${eventPhaseLabel(event.phase)}` : ""}`],
        ...(sceneStates ? [["Szenen", sceneStates] as [string, unknown]] : []),
        ...(mediaChoice ? [mediaPair(mediaChoice)] : []),
        ["Abgespielt um", terminalHistory?.at ? eventTime(terminalHistory.at) : null], ["Abspiel-ID", playback.delivery_id],
        ["KI-Ursprung", ({ template: "Vorlage", claude: "Claude", cache: "Zwischenspeicher" } as Record<string, string>)[String(playback.ai_origin)] ?? "Automatisch"],
        ["TTS-Text", playback.tts_text], ["Stimme", playback.tts_voice],
        ["Cache-Treffer", playback.cache_hit === null ? null : playback.cache_hit ? "Ja" : "Nein"]]} />
      {personalIssue && <p>{personalIssue}</p>}
      <EventJson value={playback.scene} label="Szenen-Daten anzeigen" />
      {history.map((entry, index) => <p key={index}>{eventTime(entry.at)} · {eventHistoryLabel(entry.state ?? entry.status)}
        {entry.reason ? ` · ${reasonText(entry.reason)}` : ""}</p>)}
    </DetailSection>
    <DetailSection title="Aktionen">
      {actions.length === 0 ? <p className="muted">Keine Aktionen gespeichert.</p> : actions.map((action, index) =>
        <Pairs key={index} pairs={[["Aktion", actionLabels[String(action.type)] ?? "Weitere Aktion"],
          ["Zustand", eventActionStateLabel(action.state)],
          ["Grund", action.reason ? reasonText(action.reason) : null],
          ["Fallback", action.fallback === true ? "Lokaler Ersatz-Alert" : null],
          ["HTTP", action.http_status], ["Zeit", eventTime(action.at)]]} />)}
    </DetailSection>
  </>;
}

function mediaPair(choice: JsonRecord): [string, unknown] {
  return choice.personal === true ? ["Persönliches Video", choice.name]
    : ["Medium", `${String(choice.name)} (${choice.kind === "video" ? "Video" : "Bild"})`];
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return <><h3>{title}</h3><section>{children}</section></>;
}

function Pairs({ pairs }: { pairs: Array<[string, unknown]> }) {
  return <dl>{pairs.map(([label, value], index) => {
    const text = value === null || value === undefined || value === "" ? "–" : String(value);
    const monospace = ["Empfangen", "Ereigniszeit", "Abgespielt um", "Abspiel-ID"].includes(label);
    return <Fragment key={`${label}-${index}`}>
      <dt>{label}</dt>
      <dd className={label === "Nachrichten-ID" && text !== "–" ? "event-message-id" : monospace ? "mono" : undefined}>
        {label === "Nachrichten-ID" && text !== "–" ? <>
          <code className="mono" title={text}>{text.length > 12 ? `${text.slice(0, 4)}…${text.slice(-4)}` : text}</code>
          <button type="button" className="event-copy-id" data-message-id-copy="true" aria-label="Nachrichten-ID kopieren"
            title="Nachrichten-ID kopieren" onClick={() => {
              const clipboard = navigator.clipboard;
              if (!clipboard?.writeText) { toast("Kopieren nicht möglich.", "error"); return; }
              void clipboard.writeText(text).then(() => toast("Nachrichten-ID kopiert."))
                .catch(() => toast("Kopieren nicht möglich.", "error"));
            }}>Kopieren</button>
        </> : text}
      </dd>
    </Fragment>;
  })}</dl>;
}

function EventJson({ value, label = "Payload anzeigen" }: { value: unknown; label?: string }) {
  return <details className="event-json"><summary>{label}</summary>
    <pre>{JSON.stringify(value ?? null, null, 2)}</pre>
  </details>;
}

function subscriptionUpgradeSummary(event: JsonRecord): string | null {
  const payload = asRecord(event.payload);
  const stamp = asRecord(payload.alertwerk_sub);
  if (stamp.v !== 1 || typeof stamp.upgrade !== "boolean") return null;
  const tierLabels: Record<string, string> = { "1000": "Stufe 1", "2000": "Stufe 2", "3000": "Stufe 3" };
  const currentTier = typeof payload.tier === "string" ? tierLabels[payload.tier] ?? "Stufe unbekannt" : "Stufe unbekannt";
  const previousTier = typeof stamp.previous_tier === "string" ? tierLabels[stamp.previous_tier] ?? "Stufe unbekannt" : null;
  const summary = stamp.kind === "tier" ? `${previousTier ?? "Unbekannt"} → ${currentTier}`
    : stamp.kind === "prime" ? `Prime → ${currentTier}`
      : stamp.kind === "gift" ? `Geschenk → ${currentTier}` : "Kein Upgrade";
  const parts = [summary];
  if (typeof stamp.duration_months === "number" && stamp.duration_months > 1) {
    parts.push(`${stamp.duration_months} Monate im Voraus`);
  }
  parts.push(stamp.known === false ? "Vorzustand unbekannt" : "Vorzustand bekannt");
  parts.push(stamp.notice === "matched" ? "Chat-Meldung zugeordnet"
    : stamp.notice === "timeout" ? "keine Chat-Meldung (Zeitlimit)" : "nicht abgewartet");
  return parts.join(" · ");
}

function buildFilters(values: Record<string, string>): FilterSnapshot {
  const params: EventFilters = {};
  const period = values.period ?? "today";
  const now = Date.now();
  if (period === "today") {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    params.from = String(start.getTime());
  } else if (period === "24h") params.from = String(now - 24 * 60 * 60 * 1_000);
  else if (period === "7d") params.from = String(now - 7 * 24 * 60 * 60 * 1_000);
  else if (period === "custom") {
    if (values.from) params.from = String(Date.parse(values.from));
    if (values.to) params.to = String(Date.parse(values.to) + 59_999);
  }
  if (values.type) params.type = values.type;
  if (values.status) params.status = values.status;
  if (values.origin && values.origin !== "all") params.test = values.origin;
  const user = (values.user ?? "").trim();
  if (user) params.user = user;
  return { params, period };
}

function readForm(form: HTMLFormElement): Record<string, string> {
  const values = new FormData(form);
  return Object.fromEntries(["period", "from", "to", "type", "status", "origin", "user"].map((name) =>
    [name, String(values.get(name) ?? "")])) as Record<string, string>;
}

function refreshRelativeRange(applied: FilterSnapshot): FilterSnapshot {
  if (!["today", "24h", "7d"].includes(applied.period)) return applied;
  const params = { ...applied.params };
  const now = Date.now();
  if (applied.period === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    params.from = String(start.getTime());
  } else if (applied.period === "24h") params.from = String(now - 24 * 60 * 60 * 1_000);
  else params.from = String(now - 7 * 24 * 60 * 60 * 1_000);
  return { params, period: applied.period };
}

function sameParams(left: EventFilters, right: EventFilters): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function eventPhaseLabel(value: unknown): string {
  return typeof value === "string" ? phaseTexts[value] ?? "Bearbeitung" : "";
}

/** Ein Treffer hinterlässt keinen Grund in der Spur, nur das Ergebnis der Regel. */
function decisionText(trace: JsonRecord, rules: JsonRecord[]): string {
  if (trace.reason === undefined && rules.some((rule) => rule.outcome === "matched")) return "Die Regel passte";
  return reasonText(trace.reason);
}

/** Lesefehler: displayError redet bei Unbekanntem vom Speichern, das passt hier nicht. */

function eventActionStateLabel(value: unknown): string {
  return typeof value === "string" ? actionStateLabels[value] ?? "Unbekannt" : "Unbekannt";
}

function eventHistoryLabel(value: unknown): string {
  if (typeof value !== "string") return "Unbekannt";
  const [status, phase] = value.split("/", 2);
  return `${eventStatusLabel(status)}${phase ? ` · ${eventPhaseLabel(phase)}` : ""}`;
}

function eventStatusState(status: unknown): StatusState {
  return status === "done" || status === "delegated" ? "ok" :
    status === "failed" || status === "expired" ? "error" :
      status === "ignored" || status === "cooldown" ? "muted" : "warning";
}

type StatusState = "ok" | "error" | "muted" | "warning";
const statusGlyphs: Record<StatusState, GlyphName> = { ok: "check", error: "warning", muted: "none", warning: "clock" };
const outcomeGlyphs: Record<string, GlyphName> = {
  matched: "check", miss: "close", cooldown: "clock", pending: "clock", not_checked: "none"
};

/** Varianten zählen für Menschen ab 1. */
function variantNumber(index: unknown): number | null {
  return Number.isSafeInteger(index) ? Number(index) + 1 : null;
}

function eventTime(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "–";
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "medium" }).format(new Date(value));
}

function cooldownSummary(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const cooldown = value as JsonRecord;
  const state = cooldown.state === "clear" ? "Nicht aktiv" : cooldown.state === "active" ? "Aktiv" : "Übersprungen";
  return `${state}${cooldown.until ? ` · ${eventTime(cooldown.until)}` : ""}`;
}

function choiceSummary(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const choice = value as JsonRecord;
  const draw = typeof choice.draw === "number" ? ` · Zug ${choice.draw.toLocaleString("de-DE", { maximumFractionDigits: 1 })}` : "";
  return `${String(variantNumber(choice.index) ?? "–")} · Anteil ${String(choice.weight_pct ?? "–")} %${draw}`;
}

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonRecord : {};
}

function asRecords(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && (EVENT_TYPES as readonly string[]).includes(value);
}
