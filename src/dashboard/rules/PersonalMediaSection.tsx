import { useId, useLayoutEffect, useRef, useState } from "react";
import { PERSONAL_MEDIA_MAX_PEOPLE, type PersonalMediaPerson } from "../../shared/personal-media";
import type { Rule } from "../../shared/types";
import { Icon } from "../shell/icons";
import {
  addPerson, addPersonalTable, allowsPersonalTable, checkNewPerson, cleanLogin, hasPersonalTable, personalPeople,
  personCountText, personLabel, refreshPersonNames, removePerson, removePersonalTable, setPersonVideos, type PersonName
} from "./personal-media-draft";
import { lookupPerson, useRestoreMedia, type PersonalMediaSource } from "./personal-media-library";
import { personalRowState, PERSONAL_MEDIA_HINTS, playsAlert, type PersonalMediaLibrary } from "./personal-media-notes";
import { VideoPickerDialog } from "./VideoPickerDialog";

/** Ab so vielen Personen gibt es „Person suchen“. */
const SEARCH_FROM = 8;

/** Wohin der Fokus nach dem nächsten Rendern geht. `field` weicht auf die Zeile aus, wenn das Namensfeld gesperrt ist. */
type FocusTarget = { at: "row"; userId: string } | { at: "field"; userId?: string } | { at: "entry" };

/**
 * „für … Video je Person“ im Regel-Editor: Personen eintragen, ihre Videos wählen, entfernen. Ohne Tabelle steht hier nur
 * der Einstieg, bei Regeltypen ohne Tabelle nichts.
 */
export function PersonalMediaSection({ channelId, draft, onChange, editVersion, lostTable, limitReached, source, names }: {
  channelId: string;
  draft: Rule;
  /** Wendet die Änderung auf den heutigen Entwurf an. Kommt derselbe Entwurf zurück, gibt es nichts zu ändern. */
  onChange: (change: (current: Rule) => Rule) => void;
  /** Zähler des Aufrufers. Wechselt er, verfallen laufende Abfrage, Eingaben, Fehlertext und offener Dialog. */
  editVersion: number;
  /** Warnsatz aus `lostTableNote`. */
  lostTable: string | null;
  limitReached: boolean;
  source: PersonalMediaSource;
  names: ReadonlyMap<string, PersonName>;
}) {
  const ids = useId();
  const rootRef = useRef<HTMLElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const draftRef = useRef(draft);
  useLayoutEffect(() => { draftRef.current = draft; }, [draft]);
  const pending = useRef<AbortController | null>(null);
  const [login, setLogin] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<{ userId: string; added: boolean } | null>(null);
  const [announcement, setAnnouncement] = useState({ text: "", count: 0 });
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const { restore, isPending: restoring } = useRestoreMedia(channelId);

  function clearInput(): void {
    setLogin("");
    setQuery("");
    setBusy(false);
    setError(null);
    setPicking(null);
    setAnnouncement({ text: "", count: 0 });
  }

  function cancelLookup(): void {
    pending.current?.abort();
    pending.current = null;
  }

  const [seenVersion, setSeenVersion] = useState(editVersion);
  if (seenVersion !== editVersion) {
    setSeenVersion(editVersion);
    clearInput();
  }
  useLayoutEffect(() => cancelLookup, [channelId, editVersion]);

  useLayoutEffect(() => {
    if (!focusTarget) return;
    const root = rootRef.current;
    const row = (userId: string | undefined) => userId === undefined ? null
      : root?.querySelector<HTMLElement>(`[data-person="${userId}"] [data-person-videos]`);
    const target = focusTarget.at === "row" ? row(focusTarget.userId)
      : focusTarget.at === "entry" ? root?.querySelector<HTMLElement>("[data-person-entry]")
        : fieldRef.current?.disabled ? row(focusTarget.userId) : fieldRef.current;
    target?.focus();
  }, [focusTarget]);

  // Nur zum Zeigen: Gespeichert werden die heutigen Namen erst mit der Regel.
  const people = personalPeople(refreshPersonNames(draft, names));
  const picked = people.find((person) => person.user_id === picking?.userId);
  if (picking && !picked) setPicking(null);
  const searchable = people.length >= SEARCH_FROM;
  if (!searchable && query !== "") setQuery("");

  if (!allowsPersonalTable(draft)) return null;

  const headingId = `${ids}-heading`;
  if (!hasPersonalTable(draft)) return <section ref={rootRef} className="satz-section personal-media" data-personal-media
    aria-labelledby={headingId}>
    <h2 id={headingId} className="bench-word"><span className="sr-only">Video je Person</span></h2>
    {lostTable && <p className="personal-warning" role="status"><Icon name="warning" size={16} /><span>{lostTable}</span></p>}
    <button type="button" className="satz-link personal-entry" data-person-entry disabled={limitReached} onClick={() => {
      onChange(addPersonalTable);
      setFocusTarget({ at: "field" });
    }}>+ Video je Person</button>
  </section>;

  const full = people.length >= PERSONAL_MEDIA_MAX_PEOPLE;
  const needle = query.trim().toLocaleLowerCase("de");
  const visible = people.filter((person) =>
    person.display_name.toLocaleLowerCase("de").includes(needle) || person.login.toLowerCase().includes(needle));

  function announce(text: string): void {
    setAnnouncement((current) => ({ text, count: current.count + 1 }));
  }

  function fail(text: string): void {
    setError(text);
    announce(text);
  }

  /** Die Person steht schon drin: Fokus auf ihre Zeile, auch wenn die Suche sie gerade ausblendet. */
  function showExisting(person: PersonalMediaPerson, moveFocus = true): void {
    fail(`${personLabel(person)} steht schon in der Tabelle.`);
    if (!moveFocus) return;
    setQuery("");
    setFocusTarget({ at: "row", userId: person.user_id });
  }

  async function add(): Promise<void> {
    if (pending.current || full) return;
    const wanted = cleanLogin(login);
    if (wanted === null) {
      fail("Ein Twitch-Name hat höchstens 25 Zeichen: Buchstaben, Ziffern und Unterstrich.");
      setFocusTarget({ at: "field" });
      return;
    }
    const known = checkNewPerson(refreshPersonNames(draftRef.current, names), { login: wanted });
    // Ohne Abfrage nur, wenn Twitch den Namen heute bestätigt hat: Ein gespeicherter kann inzwischen jemand anderem gehören.
    if (known?.issue === "duplicate" && names.has(known.person.user_id)) { showExisting(known.person); return; }
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError(null);
    const answer = await lookupPerson(channelId, wanted, request.signal);
    // Inzwischen eine andere Regel, verworfen oder neu angelegt: Die Antwort gehört nicht mehr hierher.
    if (request.signal.aborted) return;
    pending.current = null;
    setBusy(false);
    // Wer inzwischen in einem anderen Feld ist, bleibt dort. `body`: „Hinzufügen“ verliert den Fokus, wenn es sperrt.
    // Ist die Ansicht versteckt (sie bleibt eingehängt), bleibt es beim Eintragen: kein Fokus, kein Dialog über der anderen.
    const hidden = Boolean(rootRef.current?.closest("[hidden]"));
    const focused = document.activeElement;
    const moveFocus = !hidden && (!focused || [fieldRef.current, addRef.current, document.body].some((element) => element === focused));
    if (answer.state !== "found") {
      fail(answer.state === "not_found" ? `Kein Twitch-Konto mit dem Namen „${wanted}“ gefunden.`
        : "Twitch antwortet gerade nicht. Der Name wurde nicht eingetragen.");
      if (moveFocus) setFocusTarget({ at: "field" });
      return;
    }
    // Seit der Frage kann sich der Entwurf geändert haben; es zählt der heutige.
    const current = draftRef.current;
    if (!hasPersonalTable(current)) return;
    const { user_id, login: name, display_name } = answer.user;
    const issue = checkNewPerson(current, { user_id });
    if (issue?.issue === "duplicate") {
      showExisting(personalPeople(refreshPersonNames(current, names)).find((person) => person.user_id === user_id) ?? issue.person,
        moveFocus);
      return;
    }
    if (issue) return;
    const person: PersonalMediaPerson = { user_id, login: name, display_name, media_ids: [] };
    onChange((rule) => addPerson(rule, person));
    setLogin("");
    setQuery("");
    // Eine inzwischen geöffnete Auswahl bleibt; die neue Zeile sagt selbst, dass ihr ein Video fehlt.
    if (!hidden) setPicking((open) => open ?? { userId: user_id, added: true });
    announce(`${personLabel(person)} hinzugefügt. ${personCountText(personalPeople(current).length + 1)}.`);
  }

  function remove(person: PersonalMediaPerson): void {
    const at = visible.findIndex((item) => item.user_id === person.user_id);
    const next = visible[at + 1] ?? visible[at - 1];
    onChange((rule) => removePerson(rule, person.user_id));
    setError(null);
    announce(`${personLabel(person)} entfernt. ${personCountText(people.length - 1)}.`);
    setFocusTarget(next ? { at: "row", userId: next.user_id } : { at: "field" });
  }

  async function bringBack(userId: string, mediaId: number): Promise<void> {
    const pressed = document.activeElement;
    const restored = await restore(mediaId);
    // Der gedrückte Knopf verschwindet mit dem Hinweis; wer inzwischen woanders ist, bleibt dort.
    const focused = document.activeElement;
    if (!focused || focused === document.body || (restored && focused === pressed)) setFocusTarget({ at: "row", userId });
  }

  const text = busy ? "wird gesucht …" : error ?? (full
    ? `Höchstens ${String(PERSONAL_MEDIA_MAX_PEOPLE)} Personen je Regel. Lege für weitere eine zweite Regel an.` : "");
  return <section ref={rootRef} className="satz-section personal-media" data-personal-media
    aria-labelledby={headingId}>
    <h2 id={headingId} className="bench-word"><span aria-hidden="true">für</span><span className="sr-only">Video je Person</span></h2>
    <div className="personal-head"><span aria-hidden="true">Video je Person</span>
      {people.length > 0 && <small>{personCountText(people.length)}</small>}</div>
    {searchable && <input type="search" className="satz-control personal-search" aria-label="Person suchen"
      placeholder="Person suchen" value={query} onChange={(event) => setQuery(event.currentTarget.value)}
      onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />}
    {people.length === 0 && <div className="personal-none"><p>Noch keine Person eingetragen. Die Regel greift nie.</p>
      <button type="button" className="satz-link" onClick={() => {
        // Nur eine leere Tabelle: Sonst griffe die Regel mit einem Klick für alle.
        onChange((rule) => personalPeople(rule).length === 0 ? removePersonalTable(rule) : rule);
        // Eine laufende Abfrage gehört zur alten Tabelle, nicht zu einer danach neu angelegten.
        cancelLookup();
        clearInput();
        setFocusTarget({ at: "entry" });
      }}>Tabelle entfernen</button></div>}
    {people.length > 0 && visible.length === 0 && <p className="personal-none">Keine Person gefunden.</p>}
    {visible.length > 0 && <ul className="personal-people" aria-labelledby={headingId}>
      {visible.map((person) => {
        const label = personLabel(person);
        const pick = () => setPicking({ userId: person.user_id, added: false });
        return <li key={person.user_id} data-person={person.user_id}>
          <Cut className="personal-name" text={label} title={person.login || undefined} />
          <div className="personal-videos" id={`${ids}-videos-${person.user_id}`}>
            <RowVideos person={person} library={source.library} restoring={restoring} onPick={pick}
              onRestore={(mediaId) => { void bringBack(person.user_id, mediaId); }} /></div>
          <button type="button" className="satz-small-button" data-person-videos aria-label={`Videos für ${label} wählen`}
            aria-describedby={`${ids}-videos-${person.user_id}`} onClick={pick}>Videos</button>
          <button type="button" className="satz-remove" aria-label={`${label} entfernen`} onClick={() => remove(person)}>×</button>
        </li>;
      })}
    </ul>}
    <div className="personal-add">
      <input ref={fieldRef} type="text" className="satz-control" aria-label="Twitch-Name" placeholder="Twitch-Name"
        autoComplete="off" autoCapitalize="none" spellCheck={false} value={login} disabled={full}
        // `readOnly` statt `disabled`: Das Feld behält während der Abfrage den Fokus.
        readOnly={busy} aria-busy={busy || undefined} aria-invalid={(!busy && text !== "") || undefined} aria-describedby={`${ids}-line`}
        onChange={(event) => { setLogin(event.currentTarget.value); setError(null); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) void add();
        }} />
      <button ref={addRef} type="button" className="satz-small-button" disabled={busy || full} onClick={() => { void add(); }}>Hinzufügen</button>
    </div>
    <p className="personal-line" id={`${ids}-line`} data-person-line data-kind={!busy && error ? "error" : undefined}>
      {!busy && error && <Icon name="warning" size={16} />}{text && <span>{text}</span>}</p>
    {people.length > 0 && <p className="personal-note">Greift nur für diese Personen. Alle anderen prüft Alertwerk mit der nächsten Regel.</p>}
    {!playsAlert(draft) && <p className="personal-warning"><Icon name="warning" size={16} /><span>{PERSONAL_MEDIA_HINTS.noAlert}</span></p>}
    {/* Der Schlüssel macht auch denselben Satz zweimal hintereinander zu einer neuen Meldung. */}
    <div className="sr-only" aria-live="polite" data-person-live>
      {announcement.text && <span key={announcement.count}>{announcement.text}</span>}</div>
    {picking && picked && <VideoPickerDialog key={picked.user_id} channelId={channelId} personName={personLabel(picked)}
      source={source} selected={picked.media_ids}
      onApply={(mediaIds) => {
        onChange((rule) => setPersonVideos(rule, picking.userId, mediaIds));
        setPicking(null);
        setFocusTarget({ at: picking.added ? "field" : "row", userId: picking.userId });
      }}
      onCancel={() => {
        setPicking(null);
        setFocusTarget({ at: "row", userId: picking.userId });
      }} />}
  </section>;
}

/** Die Videos einer Zeile: erst die Namen der vorhandenen, dann, was fehlt. Ohne Mediathek nur die Zahl. */
function RowVideos({ person, library, restoring, onPick, onRestore }: {
  person: PersonalMediaPerson; library: PersonalMediaLibrary | null; restoring: boolean;
  onPick: () => void; onRestore: (mediaId: number) => void;
}) {
  if (person.media_ids.length === 0) return <button type="button" className="satz-link" onClick={onPick}
    aria-label={`Video wählen für ${personLabel(person)}`}>Video wählen</button>;
  const state = personalRowState(person, library);
  if (!state) return <span className="personal-count">
    {person.media_ids.length === 1 ? "1 Video" : `${String(person.media_ids.length)} Videos`}</span>;
  const trashed = state.videos.find((video) => video.state === "trashed");
  return <>
    {state.names.length > 0 && <Cut className="personal-files" text={state.names.join(", ")} />}
    {state.videos.filter((video) => video.state === "file_missing").map((video) =>
      <span className="personal-issue" key={video.media_id}><Icon name="warning" size={16} />
        <Cut className="personal-files" text={video.name ?? ""} />{" "}<span>Datei fehlt</span></span>)}
    {trashed && <span className="personal-issue"><Icon name="warning" size={16} /><span title={trashed.name ?? undefined}>Video liegt im Papierkorb</span>
      <button type="button" className="satz-link" disabled={restoring} aria-label={`Zurückholen: ${trashed.name ?? ""}`}
        onClick={() => onRestore(trashed.media_id)}>Zurückholen</button></span>}
    {state.videos.some((video) => video.state === "missing") &&
      <span className="personal-issue"><Icon name="warning" size={16} /><span>Video fehlt</span></span>}
  </>;
}

/** Text mit Auslassung; ganz bei Hover (`title`) und sobald ein Knopf der Zeile den Tastaturfokus hat (`rules.css`). */
function Cut({ className, text, title = text }: { className: string; text: string; title?: string | undefined }) {
  return <span className={`personal-cut ${className}`} data-full={text}><span title={title}>{text}</span></span>;
}
