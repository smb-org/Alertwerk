import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  RESTORE_ENTRY_LIMIT, type ChangeElementKind, type ChangeListEntry, type ChangeListResponse, type TrashedMedia
} from "../../shared/changes";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { confirmLive } from "../shell/live-ask";
import { Icon } from "../shell/icons";
import { toast } from "../shell/toast";
import { lineColor } from "../rules/rule-line";
import type { RuleEventType } from "../../shared/types";
import { Check } from "./Check";
import { Detail } from "./Detail";
import { channelApi, isSimple, planRestore, reloadChannel, requestCheck, resultText, usePendingCheck, type CheckEntry } from "./restore";
import {
  actorName, actorRole, canRestore, DAY_MS, dayLabel, entryNames, entryTitle, fullTime, isBringBack,
  isLogOnly, kindInfo, kindOf, noRestoreText, remainingText, timeText
} from "./texts";
import { useApplyRestore } from "./useRestore";
import "../styles/changes.css";

const periods = [["", "Gesamter Zeitraum", 0], ["day", "Letzte 24 Stunden", DAY_MS], ["week", "Letzte 7 Tage", 7 * DAY_MS],
  ["month", "Letzte 30 Tage", 30 * DAY_MS]] as const;

const checkEntry = (entry: ChangeListEntry): CheckEntry => ({ seq: entry.seq, action: entry.action, title: entryTitle(entry) });

export function ChangesSection({ channelId, active, trash, foreign, onShowMediaTrash, onShowEvents }: {
  channelId: string; active: boolean; trash: boolean; foreign: string | null;
  onShowMediaTrash: () => void; onShowEvents: () => void;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState("");
  const [person, setPerson] = useState("");
  const [period, setPeriod] = useState("");
  const [typed, setTyped] = useState("");
  // Gesucht wird erst, wenn kurz nichts mehr getippt wurde.
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const span = periods.find((item) => item[0] === period)?.[2] ?? 0;
  const [selected, setSelected] = useState<ReadonlyMap<number, CheckEntry>>(new Map());
  const [openSeq, setOpenSeq] = useState<number | null>(null);
  const [ownCheck, setOwnCheck] = useState<CheckEntry[] | null>(null);
  const [working, setWorking] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  useEffect(() => { activeRef.current = active; }, [active]);
  // Zählt jeden Ortswechsel in der Seite: Eine späte Antwort öffnet nichts mehr über das inzwischen Gewählte.
  const moved = useRef(0);
  const busy = useRef(false);
  const write = useApplyRestore(channelId);

  const list = useInfiniteQuery({
    queryKey: keys.changes(channelId, { kind, deleted: trash, person, period, search }),
    // Beim Umstellen bleibt die alte Liste stehen, bis die neue da ist.
    placeholderData: keepPreviousData,
    enabled: active,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams();
      if (trash) query.set("deleted", "1");
      if (kind) query.set("kind", kind);
      if (person) query.set("actor", person);
      if (span) query.set("since", String(Date.now() - span));
      if (search) query.set("q", search);
      if (pageParam) query.set("cursor", pageParam);
      return request<ChangeListResponse>(`${channelApi(channelId)}/changes?${query.toString()}`, { signal });
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined
  });
  const { refetch } = list;
  useEffect(() => { if (active) void refetch(); }, [active, refetch]);

  // Medien haben ihren eigenen Papierkorb mit eigener Frist.
  const bin = useQuery({
    queryKey: keys.mediaTrash(channelId), enabled: active && trash,
    queryFn: ({ signal }) => request<{ media: TrashedMedia[] }>(`${channelApi(channelId)}/media/trash`, { signal })
  });

  const deletedCount = list.data?.pages[0]?.deleted_count;
  useEffect(() => {
    if (deletedCount !== undefined) client.setQueryData(keys.deletedCount(channelId), deletedCount);
  }, [client, channelId, deletedCount]);

  // Ein Wechsel zwischen „Alle“ und „Papierkorb“ oder ein anderer Filter beginnt ohne Auswahl und offene Ansicht.
  const filterKey = JSON.stringify([trash, kind, person, period, search]);
  const [shownFilter, setShownFilter] = useState(filterKey);
  if (shownFilter !== filterKey) {
    setShownFilter(filterKey);
    setSelected(new Map());
    setOpenSeq(null);
    setOwnCheck(null);
  }
  // Aus dem Toast geöffnet gilt die Prüfung von außen, bis sie geschlossen wird.
  const pending = usePendingCheck();
  const check = active && pending?.channelId === channelId ? pending.entries : ownCheck;
  function setCheck(next: CheckEntry[] | null): void {
    requestCheck(null);
    setOwnCheck(next);
  }

  const loadedAt = list.dataUpdatedAt;
  const entries = list.data?.pages.flatMap((page) => page.entries) ?? [];
  const people = list.data?.pages[0]?.people ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  const filtered = Boolean(kind || person || period || search);
  const hasMore = list.hasNextPage;
  const pickable = entries.filter(canRestore);
  const wide = Math.min(pickable.length, RESTORE_ENTRY_LIMIT);
  const everySelected = wide > 0 && !(trash && hasMore && selected.size < RESTORE_ENTRY_LIMIT) &&
    pickable.slice(0, wide).every((entry) => selected.has(entry.seq));

  const shown = openSeq ?? entries.find((entry) => entry.action === "delete" && canRestore(entry))?.seq ?? entries[0]?.seq ?? null;

  function toggle(entry: ChangeListEntry, checked: boolean): void {
    if (checked && selected.size >= RESTORE_ENTRY_LIMIT) {
      toast(`Höchstens ${String(RESTORE_ENTRY_LIMIT)} Einträge auf einmal.`, "error");
      return;
    }
    const next = new Map(selected);
    if (checked) next.set(entry.seq, checkEntry(entry)); else next.delete(entry.seq);
    setSelected(next);
    setCheck(null);
  }

  async function selectAll(): Promise<void> {
    if (everySelected) { setSelected(new Map()); return; }
    let found = pickable;
    // „Alle“ meint im Papierkorb auch die nicht geladenen Einträge.
    if (trash && hasMore) {
      setWorking(true);
      for (;;) {
        const result = await list.fetchNextPage();
        found = (result.data?.pages.flatMap((page) => page.entries) ?? []).filter(canRestore);
        if (result.isError || !result.hasNextPage || found.length >= RESTORE_ENTRY_LIMIT) break;
      }
      setWorking(false);
    }
    setSelected(new Map(found.slice(0, RESTORE_ENTRY_LIMIT).map((entry) => [entry.seq, checkEntry(entry)])));
    setCheck(null);
  }

  const focusLater = (target: () => HTMLElement | null | undefined) =>
    window.requestAnimationFrame(() => target()?.focus());

  /** Ohne Einschränkung und ohne Wahl gleich zurückholen, sonst erst prüfen. In fremden Kanälen immer erst prüfen. */
  async function bringBack(entry: CheckEntry): Promise<void> {
    if (busy.current) return;
    opener.current = document.activeElement as HTMLElement | null;
    if (foreign) { setCheck([entry]); return; }
    busy.current = true;
    setWorking(true);
    const from = moved.current;
    // Wer inzwischen weitergegangen ist, bekommt weder eine Prüfansicht noch eine späte Änderung.
    const left = () => moved.current !== from || !activeRef.current;
    try {
      const body = { seqs: [entry.seq] };
      const plan = await planRestore(channelId, body);
      if (left()) return;
      if (!isSimple(plan)) { setCheck([entry]); return; }
      const ok = confirmLive(isBringBack(entry.action) ? "restore" : "reset");
      if (ok !== true && !(await ok)) return;
      const result = await write.run({ body, planId: plan.plan_id }, true);
      if (!result) return;
      // Inzwischen anders: Die Prüfansicht zeigt, was jetzt gilt.
      if (result.error) { toast(displayError(result.error), "error"); if (!left()) setCheck([entry]); return; }
      toast(resultText(result.response, [entry.action], foreign));
      await reloadChannel(client, channelId);
      done([entry.seq]);
    } catch (error) {
      toast(displayError(error), "error");
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  function done(seqs: number[]): void {
    setSelected((current) => new Map([...current].filter(([seq]) => !seqs.includes(seq))));
    setCheck(null);
    setOpenSeq(null);
    // Die Zeile bleibt, wenn sie noch da ist, sonst die erste; in einer leeren Liste der Listenbereich.
    if (activeRef.current) focusLater(() => root.current?.querySelector<HTMLElement>(`[data-seq="${String(seqs[0])}"] .cl-text`)
      ?? root.current?.querySelector<HTMLElement>(".cl-text") ?? root.current?.querySelector<HTMLElement>(".cl-main"));
  }

  function open(seq: number, from: HTMLElement): void {
    opener.current = from;
    moved.current += 1;
    setCheck(null);
    setOpenSeq(seq);
  }

  function back(): void {
    const seq = openSeq ?? check?.[0]?.seq;
    moved.current += 1;
    setCheck(null);
    setOpenSeq(null);
    focusLater(() => opener.current?.isConnected ? opener.current
      : root.current?.querySelector<HTMLElement>(`[data-seq="${String(seq)}"] .cl-text`) ?? root.current?.querySelector<HTMLElement>(".cl-text"));
  }

  function row(entry: ChangeListEntry) {
    const title = entryTitle(entry);
    const names = entryNames(entry);
    const restorable = canRestore(entry);
    const first = entry.elements[0];
    const mixed = entry.action === "import" || new Set(entry.elements.map((element) => element.kind)).size > 1;
    const info = mixed ? { icon: "mixed" as const } : kindOf(first?.kind ?? "");
    const eventType = first?.kind === "rule" ? first.summary.event_type as RuleEventType | undefined : undefined;
    const left = entry.expires_at - loadedAt;
    const current = !check && shown === entry.seq;
    return <li key={entry.seq} className={"cl-row" + (selected.has(entry.seq) ? " is-checked" : "") +
      (current ? " is-current" : "") + (openSeq === entry.seq ? " is-open" : "") + (isLogOnly(entry) ? " is-log" : "")}
      data-seq={entry.seq}>
      {restorable ? <label className="cl-check"><input type="checkbox" checked={selected.has(entry.seq)}
        aria-label={`${title} auswählen`} onChange={(event) => toggle(entry, event.target.checked)} /></label> : <span />}
      <time title={fullTime(entry.at)}>{timeText(entry.at)}</time>
      <span className="cl-icon" style={eventType ? { color: lineColor(eventType) } : undefined}>
        <Icon name={info.icon} size={18} />
        {entry.action === "delete" && <span className="cl-icon-del"><Icon name="trash" size={11} /></span>}
      </span>
      <button type="button" className="cl-text" aria-current={current || undefined}
        title={names ? `${title}: ${names}` : title} onClick={(event) => open(entry.seq, event.currentTarget)}>
        <span className="cl-title">{title}{names && <span className="cl-names"> · {names}</span>}</span>
        <span className="cl-sub">
          <span className="cl-time" aria-hidden="true">{timeText(entry.at)}</span>
          <span className="cl-who">{actorName(entry.actor)}{actorRole(entry.actor) &&
            <span className="cl-role"> · {actorRole(entry.actor)}</span>}</span>
          {restorable ? <span className={"cl-left" + (left <= 7 * DAY_MS ? " is-soon" : "")}>{remainingText(left)}</span>
            : <span className="cl-flag">{noRestoreText(entry)}</span>}
        </span>
      </button>
      {restorable && entry.action === "delete" ? <button type="button" className="cl-link cl-undo" disabled={working}
        aria-label={`Zurückholen: ${title}`} onClick={() => { void bringBack(checkEntry(entry)); }}>Zurückholen</button> : <span />}
    </li>;
  }

  const days: Array<[string, ChangeListEntry[]]> = [];
  for (const entry of entries) {
    const label = dayLabel(entry.at, loadedAt);
    const last = days.at(-1);
    if (last?.[0] === label) last[1].push(entry); else days.push([label, [entry]]);
  }

  const reset = () => { setKind(""); setPerson(""); setPeriod(""); setTyped(""); setSearch(""); };
  const binned = bin.data?.media.length;

  return <div ref={root} className={"cl" + (openSeq !== null || check ? " is-open" : "")}>
    <div className="cl-main" tabIndex={-1}>
      <h1 className="sr-only">{trash ? "Papierkorb" : "Änderungen"}</h1>
      <div className="cl-head">
        <label className="cl-check cl-all">
          <input type="checkbox" checked={everySelected} disabled={!wide || working || list.isPlaceholderData}
            ref={(box) => { if (box) box.indeterminate = !everySelected && selected.size > 0; }}
            onChange={() => { void selectAll(); }} />
          <span>{selected.size ? `${String(selected.size)} ausgewählt${selected.size >= RESTORE_ENTRY_LIMIT ? " (Höchstzahl)" : ""}`
            : !wide ? "Nichts auswählbar"
              : trash && hasMore ? `Alle auswählen (höchstens ${String(RESTORE_ENTRY_LIMIT)})` : wide === 1 ? "Eintrag auswählen" : `Alle ${String(wide)} auswählen`}</span>
        </label>
        {selected.size > 0 ? <div className="cl-actions">
          <button type="button" className="cl-link" onClick={() => { setSelected(new Map()); setCheck(null); }}>Aufheben</button>
          <button type="button" className={check ? "btn-small" : "btn-primary"}
            onClick={(event) => {
              opener.current = event.currentTarget; moved.current += 1; setOpenSeq(null); setCheck([...selected.values()]);
            }}>{selected.size} prüfen</button>
        </div> : <div className="cl-filters">
          <select aria-label="Zeitraum" value={period} onChange={(event) => setPeriod(event.target.value)}>
            {periods.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="Art" value={kind} onChange={(event) => { setKind(event.target.value); setOpenSeq(null); }}>
            <option value="">Alle Arten</option>
            {(Object.keys(kindInfo) as ChangeElementKind[]).map((value) =>
              <option key={value} value={value}>{value === "list_members" ? "Mitglieder" : kindInfo[value].many}</option>)}
          </select>
          <select aria-label="Person" value={person} onChange={(event) => setPerson(event.target.value)}>
            <option value="">Alle Personen</option>
            {people.map((item) => ({ value: item.id ? `${item.kind}:${item.id}` : item.kind, name: actorName({ ...item, role: null }) }))
              .sort((a, b) => a.name.localeCompare(b.name, "de"))
              .map(({ value, name }) => <option key={value} value={value}>{name}</option>)}
          </select>
          <input type="search" aria-label="Name suchen" placeholder="Name suchen" maxLength={100} value={typed}
            onChange={(event) => setTyped(event.target.value)} />
        </div>}
      </div>
      <div className="cl-status">
        {list.isError && list.data ? <span role="alert">Neues konnte nicht geladen werden. <button type="button"
          className="cl-link" onClick={() => { void refetch(); }}>Erneut laden</button></span>
          : <span className="cl-muted">{!list.data ? "\u00a0"
            : filtered ? `${String(total)} Treffer`
              : `${String(entries.length)} ${entries.length === 1 ? "Eintrag" : "Einträge"}${hasMore ? " geladen" : ""}`}</span>}
        {trash && Boolean(binned) && <span className="cl-muted cl-bin">
          {binned} {binned === 1 ? "Datei" : "Dateien"} im Medien-Papierkorb, je 30 Tage.{" "}
          <button type="button" className="cl-link" onClick={onShowMediaTrash}>Dort ansehen</button></span>}
        {hasMore && <button type="button" className="cl-link cl-more" disabled={list.isFetchingNextPage}
          onClick={() => { void list.fetchNextPage(); }}>{list.isFetchingNextPage ? "Lädt …" : "Ältere laden"}</button>}
      </div>
      {!list.data ? list.isError
        ? <div className="cl-empty" role="alert"><Icon name="warning" size={32} /><p>Der Verlauf konnte nicht geladen werden.</p>
          <p className="cl-muted">{displayError(list.error)}</p>
          <button type="button" className="btn-small" onClick={() => { void refetch(); }}>Erneut laden</button></div>
        : <ul className="cl-skeleton" aria-busy="true" aria-label="Verlauf wird geladen">
          {Array.from({ length: 8 }, (_, index) => <li key={index} />)}</ul>
        : entries.length === 0 ? <div className="cl-empty">
          <Icon name={filtered ? "search" : trash ? "check" : "changes"} size={32} />
          <p>{filtered ? "Keine passenden Änderungen." : trash ? "Nichts gelöscht." : "Noch keine Änderungen. Der Verlauf beginnt mit dem Einbau dieser Funktion."}</p>
          {filtered && <button type="button" className="btn-small" onClick={reset}>Filter zurücksetzen</button>}
        </div>
          : days.map(([label, items]) => <section key={label} className="cl-day">
            <h2>{label}</h2>
            <ul>{items.map(row)}</ul>
          </section>)}
    </div>
    <aside className="cl-side" aria-label={check ? "Zurückholen prüfen" : "Eintrag"}>
      {check ? <Check key={check.map((entry) => entry.seq).join()} channelId={channelId} entries={check} foreign={foreign}
        onClose={back} onDone={done} />
        : shown !== null && active ? <Detail key={shown} channelId={channelId} seq={shown} foreign={foreign} working={working}
          primary={selected.size === 0} focus={openSeq !== null} onBack={back} onBringBack={(entry) => { void bringBack(entry); }} />
          : <p className="cl-muted cl-body">Einträge bleiben 90 Tage, gelöschte Medien 30 Tage.</p>}
      <p className="cl-about cl-muted">Änderungen macht das Team. Was von Twitch kam, steht unter{" "}
        <button type="button" className="cl-link" onClick={onShowEvents}>Ereignisse</button>.</p>
    </aside>
  </div>;
}
