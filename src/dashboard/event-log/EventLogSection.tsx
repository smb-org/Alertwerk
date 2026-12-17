import { Fragment, startTransition, useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { EVENT_TYPES, type EventType } from "../../shared/types";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { actionLabels, actionStateLabels, catalog, eventLabels, operatorLabels, outcomeLabels, phaseLabels, reasonLabels, statusLabels } from "../labels";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";

type JsonRecord = Record<string, unknown>;
type EventRow = JsonRecord & { seq: number };
type EventPage = { events?: EventRow[]; next_before?: number | null };
type EventFilters = Record<string, string>;
type FilterSnapshot = { params: EventFilters; period: string };

const statusOptions = [
  ["queued", statusLabels.queued], ["playing", statusLabels.playing], ["pending_eval", statusLabels.pending_eval],
  ["done", statusLabels.done], ["expired", statusLabels.expired], ["failed", statusLabels.failed], ["ignored", statusLabels.ignored],
  ["cooldown", statusLabels.cooldown], ["delegating", statusLabels.delegating], ["delegated", statusLabels.delegated]
] as const;

/** Ein Klick, der das Event-Log mit einem Ereignis öffnet. Jede Kennung gilt einmal. */
export interface EventRequest { id: number; seq: number }

export function EventLogSection({ channelId, active = false, request: eventRequest }: {
  channelId: string; active?: boolean; request?: EventRequest;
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
  /** Kennung der angeforderten Anzeige, deren Überschrift noch ins Bild gehört. */
  const [revealId, setRevealId] = useState<number | undefined>(undefined);
  const revealedId = useRef<number | undefined>(undefined);

  const listKey = keys.events(channelId, applied.params);
  const eventList = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams(applied.params);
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

  const replayWrite = useWrite<number, { seq?: number }>({
    channelId,
    resource: "event-replay",
    fn: (seq) => request<{ seq?: number }>(`/api/c/${encodeURIComponent(channelId)}/events/${String(seq)}/replay`, {
      method: "POST", body: {}
    })
  });

  const entries = (eventList.data?.pages ?? []).flatMap((page) => Array.isArray(page.events) ? page.events : []);
  const detail = asRecord(detailQuery.data);
  const playback = asRecord(detail.playback);
  const hasScene = !detailQuery.isPlaceholderData && Boolean(playback.scene);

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
    const next = refreshRelativeRange(applied);
    startTransition(() => {
      if (!sameParams(next.params, applied.params)) setApplied(next);
      setQueryEnabled(true);
    });
  }, [active, applied, eventRequest]);

  useEffect(() => {
    if (eventList.isFetching) toast("Ereignisse werden geladen …");
    else if (eventList.isSuccess) toast(entries.length ? "Ereignisse geladen." : "Keine passenden Ereignisse.");
  }, [eventList.isFetching, eventList.isSuccess, entries.length]);

  useEffect(() => {
    if (eventList.error) toast(`Event-Log konnte nicht geladen werden: ${displayError(eventList.error)}`, "error");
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
      if (keyboardEvent.key !== "Escape") return;
      setSelectedSeq(null);
      focusRow(selectedSeq);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [active, focusRow, selectedSeq]);

  function applyFilters(): void {
    const next = buildFilters(formRef.current ? readForm(formRef.current) : { period: "today" });
    const unchanged = sameParams(next.params, applied.params);
    setApplied(next);
    setSelectedSeq(null);
    if (unchanged) void queryClient.resetQueries({ queryKey: keys.events(channelId, next.params), exact: true });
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
      await queryClient.resetQueries({ queryKey: keys.events(channelId, applied.params), exact: true });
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

  return <section
    className="panel event-log-panel"
    id="panel-event-log"
    role="tabpanel"
    data-panel="event-log"
    aria-labelledby="tab-event-log"
    hidden={!active}
  >
    <div>
      <h1 className="panel-title" data-panel-heading="event-log">Event-Log</h1>
      <p className="panel-intro">Gespeicherte Ereignisse mit Routing-Spur, Abspielverlauf und erneuter Wiedergabe.</p>
    </div>
    <form
      ref={formRef}
      className="event-log-filters"
      data-event-log-filters
      onChange={onFilterChange}
      onSubmit={(submitEvent) => { submitEvent.preventDefault(); applyFilters(); }}
    >
      <label>Ereignistyp<select name="type" data-log-type defaultValue="">
        <option value="">Alle Ereignistypen</option>
        {EVENT_TYPES.map((type) => <option key={type} value={type}>{eventTypeLabel(type)}</option>)}
      </select></label>
      <label>Status<select name="status" data-log-status defaultValue="">
        <option value="">Alle Status</option>
        {statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Quelle<select name="origin" data-log-origin defaultValue="all">
        <option value="all">Echt und Test</option><option value="real">Echt</option><option value="test">Test</option>
      </select></label>
      <div className="event-log-period" data-log-period-wrap>
        <label>Zeitraum<select name="period" data-log-period defaultValue="today">
          <option value="today">Heute</option><option value="24h">24 Stunden</option><option value="7d">7 Tage</option>
          <option value="custom">Eigener Zeitraum</option>
        </select></label>
        <details className="event-log-custom-range" data-log-custom-range open={customRangeOpen}>
          <summary>Eigener Zeitraum</summary>
          <div className="event-log-custom-fields">
            <label>Von<input name="from" type="datetime-local" data-log-from onBlur={applyFilters} /></label>
            <label>Bis<input name="to" type="datetime-local" data-log-to onBlur={applyFilters} /></label>
          </div>
        </details>
      </div>
      <label>Nutzer<input name="user" data-log-user maxLength={80} autoComplete="off" onBlur={applyFilters} /></label>
      <div className="event-log-toolbar">
        <button
          type="button"
          className="btn-small btn-quiet"
          data-log-reset
          onClick={() => {
            formRef.current?.reset();
            setCustomRangeOpen(false);
            applyFilters();
          }}
        >Zurücksetzen</button>
      </div>
    </form>
    <div className="event-log-layout" data-detail-open={String(selectedSeq !== null)}>
      <section className="card event-log-column">
        <div className="card-head"><h2 id="event-log-list-heading">Neueste Ereignisse</h2>
          <span className="chip" data-log-count>{entries.length} {entries.length === 1 ? "Ereignis" : "Ereignisse"}</span></div>
        <div ref={listRef} className="event-log-scroll" data-event-log-list role="region" aria-labelledby="event-log-list-heading" tabIndex={0}>
          {entries.length === 0 ? <p className="muted">Keine passenden Ereignisse.</p> : <table className="event-log-table">
            <thead><tr>{["Zeit", "Typ", "Nutzer · Inhalt", "Regel", "Status"].map((label) =>
              <th key={label} scope="col">{label}</th>)}</tr></thead>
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
          </table>}
        </div>
        <div className="event-log-toolbar">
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
      <aside className="card event-log-column" data-open={String(selectedSeq !== null)} aria-labelledby="event-log-detail-heading">
        <div className="card-head">
          <h2 id="event-log-detail-heading" data-event-log-detail-heading ref={detailHeadingRef} tabIndex={-1}>Ereignisdetails</h2>
          <div className="event-log-toolbar">
            <button type="button" className="btn-small event-log-close" data-log-close aria-label="Schließen" title="Schließen"
              hidden={selectedSeq === null} onClick={() => closeDetail(true)}>×</button>
            <button type="button" className="btn-small" data-log-replay disabled={!hasScene || replayWrite.isPending}
              hidden={selectedSeq === null} onClick={() => { void replaySelected(); }}>
              Erneut abspielen
            </button>
          </div>
        </div>
        <div className="event-log-detail" data-event-log-detail role="region" aria-live="polite"
          aria-busy={selectedSeq !== null && (detailQuery.isPending || detailQuery.isPlaceholderData)} aria-atomic="true">
          {selectedSeq === null ? <p className="event-log-empty">Wähle ein Ereignis aus der Liste.</p>
            : detailQuery.isPending || detailQuery.isPlaceholderData ? <p className="muted">Ereignisdetails werden geladen …</p>
              : detailQuery.error ? <p className="muted">Ereignisdetails konnten nicht geladen werden: {displayError(detailQuery.error)}</p>
                : <EventDetail data={detail} />}
        </div>
      </aside>
    </div>
  </section>;
}

function EventRowView({ entry, selected, buttonRef, onSelect }: {
  entry: EventRow; selected: boolean; buttonRef: (node: HTMLButtonElement | null) => void; onSelect: () => void;
}) {
  const status = eventStatusLabel(entry.status);
  const values = [eventClockTime(entry.received_at), eventTypeLabel(entry.type),
    `${entry.user_name ? `${String(entry.user_name)} · ` : ""}${entry.summary ?? "–"}`,
    entry.rule_name ?? (entry.rule_id ? "Regel zugeordnet" : "–"),
    `${status}${entry.is_test ? " · Test" : ""}${entry.replay_of ? " · Wiederholung" : ""}`];
  return <tr>
    <td className="event-log-time mono">
      <button ref={buttonRef} type="button" className="event-log-row" data-event-seq={String(entry.seq)}
        aria-pressed={selected} title={eventTime(entry.received_at)}
        aria-label={`Details zu ${values.slice(1).join(", ")}`} onClick={onSelect}>{String(values[0])}</button>
    </td>
    {values.slice(1).map((value, index) => <td key={index} title={String(value)}>
      {index === 3 ? <span className="status-chip" data-state={rowStatusState(entry.status)} title={String(value)}>{String(value)}</span>
        : String(value)}
    </td>)}
  </tr>;
}

function EventDetail({ data }: { data: JsonRecord }) {
  const event = asRecord(data.event);
  const trace = asRecord(data.trace);
  const playback = asRecord(data.playback);
  const mediaChoice = playback.media_choice ? asRecord(playback.media_choice) : null;
  const rules = asRecords(trace.rules);
  const history = asRecords(data.history);
  const actions = asRecords(data.actions);
  const selectedRule = rules.find((rule) => rule.id === event.rule_id);
  const ruleName = selectedRule?.name ?? (event.rule_id ? "Regel zugeordnet" : "Keine passende Regel");
  const terminalHistory = [...history].reverse().find((entry) => ["done", "delegated", "failed", "expired"]
    .includes(String(entry.state ?? entry.status)));
  const eventType = isEventType(event.type) ? event.type : undefined;
  const fields = eventType ? catalog[eventType] : [];
  // A gift can pass through sub rules with the gift flag, whose sub-only fields the gift catalog does not know.
  const fallbackFields = eventType === "channel.subscription.gift" ? catalog["alertwerk.sub"] : [];
  const subUpgrade = eventType === "channel.subscribe" ? subscriptionUpgradeSummary(event) : null;

  return <>
    <DetailSection title="Eingang">
      <Pairs pairs={[["Quelle / Version", `${event.is_test ? "Test" : "Echt"} · ${event.version ?? "–"}`],
        ["Nachrichten-ID", event.message_id], ["Empfangen", eventTime(event.received_at)], ["Ereigniszeit", eventTime(event.occurred_at)],
        ["Nutzer", event.user_name ?? event.user_login], ["Quelle", event.is_test ? "Test" : "Echt"],
        ["Gesperrt", event.blocked ? "Ja" : "Nein"], ["Wiederholung von", event.replay_of ?? null],
        ...(subUpgrade ? [["Abo-Wechsel", subUpgrade] as [string, unknown]] : []),
        ["Ausgelöst von", event.replayed_by ?? null]]} />
      <EventJson value={event.payload} />
    </DetailSection>
    <DetailSection title="Routing">
      <Pairs pairs={[["Grund", eventReasonLabel(trace.reason)], ...(trace.reason === "alert_test" ? [] : [["Ausgewählte Regel", ruleName] as [string, unknown]]),
        ["Variante", event.choice_index ?? null]]} />
      {rules.length === 0 ? <p className="muted">Keine Regel geprüft.</p> : rules.map((rule, index) => {
        const position = Number.isSafeInteger(rule.position) ? Number(rule.position) + 1 : index + 1;
        const conditions = asRecords(rule.conditions);
        return <article key={`${String(rule.id ?? "rule")}-${index}`}>
          <h4>Schritt {String(position)} · {String(rule.name ?? "Unbenannt")}</h4>
          <Pairs pairs={[["Ergebnis", outcomeLabels[String(rule.outcome)] ?? "Nicht geprüft"],
            ["Cooldown", cooldownSummary(rule.cooldown)], ["Variante / Gewicht", choiceSummary(rule.choice)]]} />
          {conditions.map((condition, conditionIndex) => {
            const field = (fields.find((item) => item.field === condition.field) ??
              fallbackFields.find((item) => item.field === condition.field))?.label ?? "Bedingung";
            const result = condition.result === "true" ? "Erfüllt" : condition.result === "false" ? "Nicht erfüllt" :
              condition.result === "pending" ? "Ausstehend" : condition.result === "failed" ? "Fehlgeschlagen" : "Nicht geprüft";
            const actual = condition.actual === undefined ? "–" : typeof condition.actual === "string"
              ? condition.actual : JSON.stringify(condition.actual);
            return <Pairs key={conditionIndex} pairs={[[`${field} ${operatorLabels[String(condition.op)] ?? "ist"}`,
              `${result} · ${actual}`]]} />;
          })}
        </article>;
      })}
    </DetailSection>
    <DetailSection title="Abspielen">
      <Pairs pairs={[["Status", `${eventStatusLabel(event.status)}${event.phase ? ` · ${eventPhaseLabel(event.phase)}` : ""}`],
        ...(mediaChoice ? [["Medium", `${String(mediaChoice.name)} (${mediaChoice.kind === "video" ? "Video" : "Bild"})`] as [string, unknown]] : []),
        ["Abgespielt um", terminalHistory?.at ? eventTime(terminalHistory.at) : null], ["Abspiel-ID", playback.delivery_id],
        ["KI-Ursprung", ({ template: "Vorlage", claude: "Claude", cache: "Zwischenspeicher" } as Record<string, string>)[String(playback.ai_origin)] ?? "Automatisch"],
        ["TTS-Text", playback.tts_text], ["Stimme", playback.tts_voice],
        ["Cache-Treffer", playback.cache_hit === null ? null : playback.cache_hit ? "Ja" : "Nein"]]} />
      <EventJson value={playback.scene} label="Szenen-Daten anzeigen" />
      <p className="muted replay-note">Nur Overlay: Chat, Webhook, OBS und Zähler laufen nicht erneut.</p>
      {history.map((entry, index) => <p key={index}>{eventTime(entry.at)} · {eventHistoryLabel(entry.state ?? entry.status)}
        {entry.reason ? ` · ${eventReasonLabel(entry.reason)}` : ""}</p>)}
    </DetailSection>
    <DetailSection title="Aktionen">
      {actions.length === 0 ? <p className="muted">Keine Aktionen gespeichert.</p> : actions.map((action, index) =>
        <Pairs key={index} pairs={[["Aktion", actionLabels[String(action.type)] ?? "Weitere Aktion"],
          ["Zustand", eventActionStateLabel(action.state)],
          ["Grund", action.reason ? eventReasonLabel(action.reason) : null],
          ["Fallback", action.fallback === true ? "Lokaler Ersatz-Alert" : null],
          ["HTTP", action.http_status], ["Zeit", eventTime(action.at)]]} />)}
    </DetailSection>
  </>;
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

function eventTypeLabel(value: unknown): string {
  return typeof value === "string" ? eventLabels[value] ?? "Weiteres Ereignis" : "Weiteres Ereignis";
}

function eventStatusLabel(value: unknown): string {
  return typeof value === "string" ? statusLabels[value] ?? "Unbekannt" : "Unbekannt";
}

function eventReasonLabel(value: unknown): string {
  if (typeof value !== "string") return "–";
  if (eventLabels[value]) return eventLabels[value]!;
  if (reasonLabels[value]) return reasonLabels[value]!;
  return /^[a-z][a-z0-9_]{0,63}$/u.test(value) ? `Weitere Information (${value})` : "Weitere Information";
}

function eventPhaseLabel(value: unknown): string {
  return typeof value === "string" ? phaseLabels[value] ?? "Bearbeitung" : "";
}

function eventActionStateLabel(value: unknown): string {
  return typeof value === "string" ? actionStateLabels[value] ?? "Unbekannt" : "Unbekannt";
}

function eventHistoryLabel(value: unknown): string {
  if (typeof value !== "string") return "Unbekannt";
  const [status, phase] = value.split("/", 2);
  return `${eventStatusLabel(status)}${phase ? ` · ${eventPhaseLabel(phase)}` : ""}`;
}

function eventStatusState(status: unknown): string {
  return status === "done" || status === "delegated" ? "ok" :
    status === "failed" || status === "expired" ? "error" : "warning";
}

function rowStatusState(status: unknown): string {
  return eventStatusState(status);
}

function eventTime(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "–";
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "medium" }).format(new Date(value));
}

function eventClockTime(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "–";
  return new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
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
  return `${String(choice.index)} · ${String(choice.weight_pct)}%`;
}

function replayErrorMessage(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "";
  const messages: Record<string, string> = {
    replay_scene_unavailable: "Für dieses Ereignis ist keine gespeicherte Szene vorhanden.",
    replay_blocked: "Dieses Ereignis ist inzwischen durch Sperrliste oder Sperrbegriffe blockiert.",
    replay_rate_limited: "Zu viele Wiedergaben. Bitte warte eine Minute.",
    replay_queue_full: "Die Wiedergabe-Warteschlange ist voll.",
    replay_event_not_found: "Dieses Ereignis ist nicht mehr verfügbar."
  };
  return messages[code] ?? "Wiedergabe fehlgeschlagen.";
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
