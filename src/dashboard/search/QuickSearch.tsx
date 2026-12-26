import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { Glyph } from "../event-log/icons";
import { Icon } from "../shell/icons";
import type { JumpTarget } from "../shell/jump";
import { buildEntries, findEntries, type Entry, type SearchData } from "./entries";
import "../styles/search.css";

/** Überlagerung über allem: tippen, mit den Pfeilen wählen, Enter springt. Geladen wird erst beim Öffnen. */
export function QuickSearch({ channelId, admin, onPick, onClose }: {
  channelId: string; admin: boolean; onPick: (target: JumpTarget) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const api = `/api/c/${encodeURIComponent(channelId)}`;
  const load = <T,>(path: string) => ({ signal }: { signal: AbortSignal }) => request<T>(api + path, { signal });
  const rules = useQuery({ queryKey: keys.rules(channelId), queryFn: load<{ rules: SearchData["rules"] }>("/rules") });
  const alerts = useQuery({ queryKey: keys.alerts(channelId), queryFn: load<{ alerts: SearchData["alerts"] }>("/alerts") });
  const media = useQuery({ queryKey: keys.media(channelId),
    queryFn: load<{ media: SearchData["media"]; usage?: { trashed?: unknown } }>("/media") });
  const counters = useQuery({ queryKey: keys.counters(channelId), queryFn: load<{ counters: SearchData["counters"] }>("/counters") });
  const lists = useQuery({ queryKey: keys.lists(channelId), queryFn: load<{ lists: SearchData["lists"] }>("/lists") });
  const sources = [["Regeln", rules], ["Alerts", alerts], ["Medien", media], ["Zähler", counters], ["Listen", lists]] as const;
  const failed = sources.filter(([, source]) => source.isError && !source.data);
  const loading = sources.filter(([, source]) => source.isPending && !source.isError);

  const entries = useMemo(() => buildEntries({
    rules: rules.data?.rules, alerts: alerts.data?.alerts, media: media.data?.media,
    trashed: Boolean(media.data?.usage?.trashed), counters: counters.data?.counters, lists: lists.data?.lists
  }, admin), [rules.data, alerts.data, media.data, counters.data, lists.data, admin]);
  const { hits, total } = useMemo(() => findEntries(entries, query), [entries, query]);
  // Gemerkt wird der Treffer, nicht die Stelle: Nachgeladenes verschiebt die Auswahl nicht.
  const active = Math.max(0, hits.findIndex((entry) => entry.key === activeKey));

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [active, activeKey, query]);

  function onKeyDown(event: KeyboardEvent): void {
    // Die Seiten darunter hören am Dokument auf Escape und Ziffern.
    event.stopPropagation();
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); onClose(); return; }
    if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
    if (event.nativeEvent.isComposing || !hits.length) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      setActiveKey(hits[(active + step + hits.length) % hits.length]!.key);
    } else if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      onPick(hits[active]!.target);
    }
  }

  const groups: Array<[string, Array<[Entry, number]>]> = [];
  hits.forEach((entry, index) => {
    if (groups.at(-1)?.[0] !== entry.group) groups.push([entry.group, []]);
    groups.at(-1)![1].push([entry, index]);
  });

  return <dialog ref={dialog} className="qs" aria-label="Schnellsuche" data-quick-search onKeyDown={onKeyDown}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onPointerDown={(event) => { if (event.target === dialog.current) onClose(); }}>
    <div className="qs-bar">
      <Icon name="search" />
      <input type="text" role="combobox" aria-expanded="true" aria-controls="qs-results" aria-autocomplete="list"
        aria-label="Seite, Regel, Alert oder Material suchen" placeholder="Regel, Alert, Zähler, Seite …"
        aria-activedescendant={hits.length ? `qs-hit-${String(active)}` : undefined} autoComplete="off" spellCheck={false}
        autoFocus value={query} onChange={(event) => { setQuery(event.currentTarget.value); setActiveKey(null); }} />
      <button type="button" className="qs-close" aria-label="Suche schließen" onClick={onClose}><Icon name="close" /></button>
    </div>
    <div className="qs-results" id="qs-results" role="listbox" aria-label="Treffer" ref={list}>
      {groups.map(([group, items]) => <div role="group" aria-label={group} key={group}>
        <div className="qs-group" aria-hidden="true">{group}</div>
        {items.map(([entry, index]) => <div role="option" key={entry.key} id={`qs-hit-${String(index)}`}
          aria-selected={index === active} title={entry.label}
          onPointerDown={(event) => event.preventDefault()}
          onPointerMove={() => { if (index !== active) setActiveKey(entry.key); }}
          onClick={() => onPick(entry.target)}>
          <span className="qs-icon" style={{ color: entry.color }}>
            {entry.glyph ? <Glyph name={entry.glyph} size={18} /> : <Icon name={entry.icon!} size={18} />}
          </span>
          <span className="qs-label">{entry.label}</span>
          {entry.hint && <span className="qs-hint">{entry.hint}</span>}
        </div>)}
      </div>)}
      {!hits.length && <p className="qs-empty">{loading.length ? "Noch nichts gefunden." : "Nichts gefunden."}</p>}
    </div>
    <div className="qs-foot">
      <span role="status">{failed.length ? `Nicht geladen: ${failed.map(([name]) => name).join(", ")}`
        : loading.length ? `Lädt noch: ${loading.map(([name]) => name).join(", ")}`
        : !query.trim() ? "Tippe, um auch Regeln, Alerts und Material zu finden."
        : hits.length < total ? `${String(hits.length)} von ${String(total)} Treffern. Genauer suchen zeigt weniger.`
        : total ? `${String(total)} Treffer` : "Keine Treffer"}</span>
      {failed.length > 0 && <button type="button" className="qs-retry"
        onClick={() => failed.forEach(([, source]) => { void source.refetch(); })}>Erneut laden</button>}
    </div>
  </dialog>;
}
