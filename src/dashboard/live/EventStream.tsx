import { useLayoutEffect, useRef, useState } from "react";
import { EVENT_TYPES } from "../../shared/types";
import { eventClockTime, eventStatusLabel, eventTypeLabel, summaryExtra } from "../event-log/codes";
import { eventLine, Glyph } from "../event-log/icons";
import { ruleLineOf, ruleOfEvent } from "../search/rule-of";
import { useRules } from "../sections/rule-usage";
import type { JumpTarget } from "../shell/jump";
import { useRecentEvents } from "./events";
import "../styles/search.css";

export function EventStream({ channelId, active, onOpenEvent, admin, onJump }: {
  channelId: string; active: boolean; onOpenEvent: (seq: number) => void; admin: boolean; onJump: (target: JumpTarget) => void;
}) {
  const [type, setType] = useState("");
  const [hideTests, setHideTests] = useState(false);
  const query = useRecentEvents(channelId, active, { ...(type ? { type } : {}), ...(hideTests ? { test: "real" as const } : {}) });
  const events = query.data?.events ?? [];
  const rules = useRules(channelId, active);
  const list = useRef<HTMLDivElement>(null);
  /** Oberste sichtbare Zeile samt Abstand zur Listenkante; `null`: Die Liste steht oben und zeigt Neues. */
  const anchor = useRef<{ seq: string; top: number } | null>(null);
  const noteAnchor = () => {
    const box = list.current!;
    const edge = box.getBoundingClientRect().top;
    const row = box.scrollTop === 0 ? undefined
      : [...box.querySelectorAll<HTMLElement>("[data-stream-seq]")].find((item) => item.getBoundingClientRect().bottom > edge);
    anchor.current = row ? { seq: row.dataset.streamSeq!, top: row.getBoundingClientRect().top - edge } : null;
  };
  const rows = events.map((item) => item.seq).join();
  // Neue Ereignisse kommen oben dazu, die gelesene Stelle bleibt stehen.
  useLayoutEffect(() => {
    const box = list.current;
    const held = anchor.current;
    const row = held && box?.querySelector<HTMLElement>(`[data-stream-seq="${held.seq}"]`);
    if (box && held && row) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - held.top;
  }, [rows]);
  const reset = () => { anchor.current = null; if (list.current) list.current.scrollTop = 0; };

  return <section className="lv-stream" aria-labelledby="lv-stream-title">
    <header>
      <h2 id="lv-stream-title">Ereignisstrom</h2>
      <select aria-label="Ereignisart filtern" value={type} onChange={(event) => { setType(event.currentTarget.value); reset(); }}>
        <option value="">Alle Ereignisarten</option>
        {EVENT_TYPES.map((entry) => <option key={entry} value={entry}>{eventTypeLabel(entry)}</option>)}
      </select>
      <label>Tests ausblenden<input type="checkbox" role="switch" checked={hideTests}
        onChange={(event) => { setHideTests(event.currentTarget.checked); reset(); }} /></label>
    </header>
    <div className="lv-list" ref={list} onScroll={noteAnchor} role="region" aria-label="Ereignisse im Strom" tabIndex={0}
      aria-busy={query.isFetching && !query.data}>
      {events.length > 0 ? <ul>
        {events.map((item) => {
          const line = eventLine(item.type);
          const user = item.user_name ? String(item.user_name) : "";
          const label = eventTypeLabel(item.type);
          const extra = summaryExtra(item.type, item.summary);
          const result = item.status === "done" && item.rule_name ? String(item.rule_name) : eventStatusLabel(item.status);
          const marks = `${item.is_test ? " · Test" : ""}${item.replay_of ? " · Wiederholung" : ""}`;
          const ruleLine = ruleLineOf(item.type, admin);
          const match = item.status === "done" && item.rule_name && rules && ruleLine
            ? ruleOfEvent(rules, ruleLine, item) : undefined;
          const rule = match?.rule;
          return <li key={item.seq} className="lv-item">
            <button type="button" className="lv-row" data-stream-seq={item.seq} onClick={() => onOpenEvent(item.seq)}>
              <span data-ev={line}><Glyph name={line} /></span>
              <span className="lv-row-who">
                <strong>{user || label}</strong>
                <span>{extra ? `${label} · ${extra}` : label}</span>
              </span>
              <span className="lv-row-end">
                <span>{eventClockTime(item.received_at)}{marks}</span>
                {/* Unter dem Link hält derselbe Text unsichtbar seinen Platz. */}
                <span title={result} data-linked={rule ? "" : undefined}>{result}</span>
              </span>
            </button>
            {rule && <button type="button" className="lv-link lv-rule" aria-label={`Zur Regel ${result}`}
              title={match.state === "changed" ? `${result} · seitdem geändert` : result}
              onClick={() => onJump({ kind: "rule", ruleId: rule.id })}><span>{result}</span></button>}
          </li>;
        })}
      </ul> : query.isPending ? <div className="lv-skeleton" aria-hidden="true">
        {Array.from({ length: 5 }, (_, index) => <span key={index} />)}
      </div> : query.isError ? <div className="lv-stream-note">
        <p>Ereignisse konnten nicht geladen werden.</p>
        <button type="button" className="lv-link" onClick={() => { void query.refetch(); }}>Neu laden</button>
      </div> : <p className="lv-stream-note">{type || hideTests ? "Keine passenden Ereignisse." : "Noch keine Ereignisse."}</p>}
    </div>
  </section>;
}
