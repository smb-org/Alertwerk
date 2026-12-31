import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { effectiveDurationMs, mediaTrim } from "../../shared/media-trim";
import { PERSONAL_MEDIA_MAX_VIDEOS } from "../../shared/personal-media";
import { mediaSeconds } from "../sections/MediaPreview";
import { mediaVolumeLabel } from "../../shared/media-volume";
import { trimRangeLabel } from "../sections/VideoTrimDialog";
import { Icon } from "../shell/icons";
import { hashOf } from "../shell/views";
import type { LibraryItem, PersonalMediaSource } from "./personal-media-library";
import { personalRowState } from "./personal-media-notes";

/**
 * Dialog „Videos für Person_A“: welche Videos der Mediathek für eine Person laufen. Ändert nichts, bis „Übernehmen“
 * gedrückt ist. Beim Schließen geht der Fokus dorthin zurück, wo er beim Öffnen war; wer ihn woanders braucht, setzt
 * ihn danach.
 */
export function VideoPickerDialog({ channelId, personName, source, selected, onApply, onCancel }: {
  channelId: string; personName: string; source: PersonalMediaSource;
  /** Die Videos der Person beim Öffnen, auch solche, die es nicht mehr gibt. */
  selected: readonly number[];
  /** Vorhandene zuerst in ihrer Reihenfolge, danach neue in der des Anhakens. */
  onApply: (mediaIds: number[]) => void;
  onCancel: () => void;
}) {
  const { library, videos, status, reload } = source;
  const ids = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  // Beim ersten Rendern gelesen: Da hat der Auslöser den Fokus noch.
  const [returnFocus] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const [initial] = useState(() => [...selected]);
  const [chosen, setChosen] = useState<readonly number[]>(initial);
  const [query, setQuery] = useState("");
  const [shownId, setShownId] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    searchRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus();
    };
  }, [returnFocus]);

  // Zurück aus der Mediathek im anderen Tab: Dort kann etwas dazugekommen sein.
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);

  const shown = videos.find((item) => item.id === shownId && item.file_missing !== true);
  const playId = shown?.id;
  // Vor dem Start gesetzt: Das Video klingt so laut wie eingestellt.
  const volume = shown?.volume ?? 1;
  useLayoutEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
  }, [playId, volume]);
  useLayoutEffect(() => {
    const video = videoRef.current;
    if (playId === undefined || !video) return;
    start(video, () => setPlaying(false));
    return () => video.pause();
  }, [playId]);

  const ready = status === "ready";
  const full = chosen.length >= PERSONAL_MEDIA_MAX_VIDEOS;
  const usable = new Set(videos.map((item) => item.id));
  // Wer abgewählt wird, bleibt bis zum Schließen stehen: Nichts rückt nach, und der Haken lässt sich zurücknehmen.
  const gone = personalRowState({ user_id: "", login: "", display_name: "",
    media_ids: [...new Set([...initial, ...chosen])].filter((id) => !usable.has(id)) }, library)?.videos ?? [];
  const needle = query.trim().toLocaleLowerCase("de");
  const listed = [...videos.filter((item) => initial.includes(item.id)), ...videos.filter((item) => !initial.includes(item.id))]
    .filter((item) => item.name.toLocaleLowerCase("de").includes(needle));

  function toggle(id: number, checked: boolean): void {
    setChosen((current) => {
      if (!checked) return current.filter((entry) => entry !== id);
      if (current.includes(id) || current.length >= PERSONAL_MEDIA_MAX_VIDEOS) return current;
      // Ein Haken, der weg war und wiederkommt, steht wieder an seinem alten Platz.
      const next = [...current, id];
      return [...initial.filter((entry) => next.includes(entry)), ...next.filter((entry) => !initial.includes(entry))];
    });
  }

  function togglePlay(id: number): void {
    if (id !== shown?.id) {
      setShownId(id);
      setPlaying(true);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (playing) video.pause();
    else start(video, () => setPlaying(false));
    setPlaying(!playing);
  }

  function apply(): void {
    if (ready) onApply([...chosen]);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDialogElement>): void {
    // Was hier getippt wird, erreicht die Seite dahinter nicht.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    } else if (event.key === "Enter" && !(event.target as Element).closest("button,a,video")) {
      event.preventDefault();
      // Noch gehalten vom Eintragen des Namens: Das ist keine Antwort auf diesen Dialog.
      if (!event.repeat) apply();
    }
  }

  const row = (id: number, name: string, meta: string, warning: boolean, video?: LibraryItem) => {
    const checked = chosen.includes(id);
    const locked = !checked && (full || (warning && !initial.includes(id)));
    const pressed = shown?.id === id && playing;
    return <li key={id} className="video-picker-row">
      <label className="video-picker-pick">
        <input type="checkbox" checked={checked} disabled={locked} aria-describedby={`${ids}-meta-${String(id)}`}
          onChange={(event) => toggle(id, event.currentTarget.checked)} />
        <span className="video-picker-name" data-video-name title={name}>{name}</span>
      </label>
      <span className="video-picker-meta" id={`${ids}-meta-${String(id)}`}>{warning && <Icon name="warning" size={16} />}{meta}</span>
      {video && <button type="button" className="video-picker-play" aria-label={`${name} abspielen`} aria-pressed={pressed}
        title={pressed ? "Anhalten" : "Abspielen"} onClick={() => togglePlay(id)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" focusable="false">
          <path d={pressed ? "M7 6h3.5v12H7zM13.5 6H17v12h-3.5z" : "m8 5 12 7-12 7z"} /></svg></button>}
    </li>;
  };

  return createPortal(<dialog ref={dialogRef} className="video-picker" aria-labelledby={`${ids}-title`} data-video-picker
    onKeyDown={onKeyDown} onKeyUp={(event) => event.stopPropagation()}
    onCancel={(event) => { event.preventDefault(); onCancel(); }}>
    <form className="video-picker-form" noValidate onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); apply(); }}>
      <h2 id={`${ids}-title`} title={personName}>Videos für {personName}</h2>
      <div className="video-picker-head">
        <input ref={searchRef} type="search" aria-label="Videos suchen" placeholder="Suchen …" value={query}
          onChange={(event) => setQuery(event.currentTarget.value)} />
        <span className="video-picker-count" aria-live="polite">{chosen.length} gewählt</span>
      </div>
      <div className="video-picker-stage">
        {shown ? <video key={shown.id} ref={videoRef} src={shown.url} aria-label={shown.name} controls playsInline preload="auto"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
          : <p>Hier läuft das Video, das du abspielst.</p>}
      </div>
      <div className="video-picker-body">
        {status === "loading" && <p className="video-picker-empty" role="status">Medien werden geladen …</p>}
        {status === "error" && <p className="video-picker-empty" role="alert">
          <Icon name="warning" size={16} /><span>Die Medien konnten nicht geladen werden.</span>
          {/* Der Knopf verschwindet beim Laden, der Fokus nicht. */}
          <button type="button" className="btn-small" onClick={() => { searchRef.current?.focus(); reload(); }}>Neu laden</button></p>}
        {ready && gone.length + listed.length > 0 && <ul aria-labelledby={`${ids}-title`}>
          {gone.map((item) => row(item.media_id, item.name ?? "Medium fehlt",
            item.state === "trashed" ? "Video liegt im Papierkorb" : "", true))}
          {listed.map((item) => item.file_missing === true ? row(item.id, item.name, "Datei fehlt", true)
            : row(item.id, item.name, lengthText(item), false, item))}
        </ul>}
        {ready && videos.length === 0 && <p className="video-picker-empty">Noch keine Videos hochgeladen.</p>}
        {ready && videos.length > 0 && listed.length === 0 && <p className="video-picker-empty">Keine passenden Medien.</p>}
      </div>
      <p className="video-picker-line" role="status" data-video-picker-line>
        {full ? `Höchstens ${String(PERSONAL_MEDIA_MAX_VIDEOS)} Videos je Person.` : ""}</p>
      <div className="video-picker-foot">
        <a href={`/settings/${encodeURIComponent(channelId)}${hashOf("media")}`} target="_blank" rel="noopener">
          Neue Dateien in der Mediathek hochladen</a>
        <button type="button" onClick={onCancel}>Abbrechen</button>
        <button type="submit" className="btn-primary" disabled={!ready}>Übernehmen</button>
      </div>
    </form>
  </dialog>, document.body);
}

/** `failed` nur, wenn das Video nicht laufen kann; ein Wechsel oder Anhalten bricht den Start ebenfalls ab. */
function start(video: HTMLVideoElement, failed: () => void): void {
  void video.play().catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === "AbortError")) failed();
  });
}

/** Length or clip of a video, and its volume if it was set quieter. */
function lengthText(item: LibraryItem): string {
  return [clipText(item), mediaVolumeLabel(item.volume)].filter(Boolean).join(" · ");
}

function clipText(item: LibraryItem): string {
  const trim = mediaTrim(item);
  if (trim) return trimRangeLabel(trim);
  const length = effectiveDurationMs(item);
  return length ? mediaSeconds(length) : "";
}
