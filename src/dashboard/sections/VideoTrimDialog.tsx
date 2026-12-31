import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useIsDeleting } from "../data/media-deleting";
import { useWrite } from "../data/writes";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { refreshConnectionStatus } from "./connection-data";
import { DialogLine } from "../loudness/DialogLine";
import { queueLoudness, useLoudnessAnswer, useLoudnessProgress } from "../loudness/queue";
import { loudnessReference, type ComparedMedia, type MediaLoudness } from "../../shared/loudness";
import {
  clipLength, fileLength, normalizeMediaTrim, validateMediaTrim,
  type MediaTrim, type MediaTrimInput, type TrimErrorCode, type TrimField, type TrimSource
} from "../../shared/media-trim";

/** What the dialog needs from a video of the library. */
export interface TrimDialogMedia {
  id: number;
  name: string;
  url: string;
  duration_ms?: number | null;
  trim_start_ms?: number | null;
  trim_end_ms?: number | null;
  volume?: number | null;
  loudness?: MediaLoudness | null;
}

interface SavedMedia {
  id: number;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
  volume?: number | null;
  loudness?: MediaLoudness | null;
}

/** What „Speichern“ sends: only the parts that changed, so the other one stays as it is stored. */
type MediaPatch = Partial<MediaTrimInput> & { volume?: number | null };

/** Text of a field; `bad` is the browser's own verdict on a number field whose text is no number. */
interface FieldState {
  text: string;
  bad: boolean;
}

type FieldCode = TrimErrorCode | "number";

interface FieldError {
  field: TrimField;
  code: FieldCode;
}

interface Problem {
  errors: FieldError[];
  /** A reason that belongs to no field, such as a video that is gone. */
  message?: string;
  /** Saving again cannot help before something changes: a field the server refused or a video that is gone. */
  blocking?: boolean;
}

interface Metadata {
  ready: boolean;
  /** Real end of the file from the video, `null` while the video does not tell it. */
  lengthMs: number | null;
}

/**
 * Dialog „Zuschnitt und Ton“: start, end and volume of a video, stored at the medium for every alert that shows it.
 * Saves at once with its own buttons, not through the save bar. Opens as a modal `<dialog>` in `document.body`; key
 * presses stay inside it, so Ctrl+Z never reaches the undo of an editor behind it. The focus goes back to the element
 * that had it when the dialog opened.
 */
export function VideoTrimDialog({ channelId, media, library = [], onClose }: {
  channelId: string;
  media: TrimDialogMedia;
  /** All media of the channel, what the loudness of this video is compared with. */
  library?: ReadonlyArray<ComparedMedia & { id: number }>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const startRef = useRef<HTMLInputElement>(null);
  const stopAtRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);
  const titleId = useId();
  const startId = useId();
  const endId = useId();
  const volumeId = useId();
  const loudnessId = useId();
  const volumeRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  // Read during the first render: the trigger still has the focus then, also when effects run twice.
  const [returnFocus] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const [initialStart] = useState(() => initialField(media.trim_start_ms));
  const [initialEnd] = useState(() => initialField(media.trim_end_ms));
  const [start, setStart] = useState<FieldState>({ text: initialStart.text, bad: false });
  const [end, setEnd] = useState<FieldState>({ text: initialEnd.text, bad: false });
  const [initialPercent] = useState(() => Math.round((media.volume ?? 1) * 100));
  const [percent, setPercent] = useState(initialPercent);
  const [meta, setMeta] = useState<Metadata>({ ready: false, lengthMs: null });
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<Problem | null>(null);

  const source: TrimSource = { kind: "video", duration_ms: media.duration_ms ?? null };
  const stored: MediaTrimInput = { trim_start_ms: media.trim_start_ms ?? null, trim_end_ms: media.trim_end_ms ?? null };
  const startMs = readField(start, initialStart);
  const endMs = readField(end, initialEnd);
  const evaluation = evaluate(startMs, endMs, source, meta.lengthMs);
  const body = evaluation.body;
  const normalized = body ? normalizeMediaTrim(body, source) : null;
  const fieldsInvalid = evaluation.errors.length > 0;
  // A stored trim can turn out invalid once the real length is known. Untouched fields then leave it as it is, so the
  // volume can still be saved.
  const trimUntouched = !start.bad && !end.bad && start.text === initialStart.text && end.text === initialEnd.text;
  const trimChanged = !(trimUntouched && fieldsInvalid) && normalized !== null &&
    (normalized.trim_start_ms !== stored.trim_start_ms || normalized.trim_end_ms !== stored.trim_end_ms);
  // The slider shows whole percents; an untouched one keeps what is stored.
  const volumeChanged = percent !== initialPercent;
  const changed = trimChanged || volumeChanged;
  const deleting = useIsDeleting(channelId, media.id);
  const measuring = useLoudnessProgress(channelId)?.ids.has(media.id) === true;
  const loudness = media.loudness ?? null;
  const measureFailed = useLoudnessAnswer(channelId, media.id) === "failed";
  // The reference stays for as long as the dialog is open, from when this video has a value.
  const [fixedReference, setFixedReference] = useState<number | null>(null);
  const liveReference = loudnessReference(library);
  if (fixedReference === null && liveReference !== null && loudness?.state === "ok") setFixedReference(liveReference);

  function measureAgain(): void {
    queueLoudness(queryClient, [{ channelId, mediaId: media.id, url: media.url, requested: true,
      trim_start_ms: stored.trim_start_ms, trim_end_ms: stored.trim_end_ms }]);
    // The button goes; the focus stays in the dialog.
    volumeRef.current?.focus();
  }
  const problem: Problem = evaluation.errors.length > 0 ? { errors: evaluation.errors }
    : deleting ? { errors: [], message: "Das Video wird gerade gelöscht." } : refused ?? { errors: [] };
  const invalid = (field: TrimField) => problem.errors.some((error) => error.field === field);
  const errorText = problem.errors[0] ? errorMessage(problem.errors[0]) : problem.message ?? "";
  const canSave = !saving && !deleting && (!fieldsInvalid || trimUntouched) && changed && refused?.blocking !== true;

  const write = useWrite<MediaPatch, SavedMedia>({
    channelId,
    resource: "media",
    parallel: true,
    fn: async (patch) => {
      const saved = await request<SavedMedia>(`/api/c/${encodeURIComponent(channelId)}/media/${String(media.id)}`, {
        method: "PATCH", body: patch
      });
      // The cards and the editor show the new trim and volume even if the list cannot be reloaded afterwards.
      queryClient.setQueryData<{ media: TrimDialogMedia[] }>(keys.media(channelId), (current) => current && {
        ...current, media: current.media.map((entry) => entry.id === saved.id
          ? { ...entry, trim_start_ms: saved.trim_start_ms, trim_end_ms: saved.trim_end_ms, volume: saved.volume ?? null,
            loudness: saved.loudness ?? null }
          : entry)
      });
      return saved;
    },
    onError: (error) => setRefused(refusal(error))
  });

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    startRef.current?.focus();
    const video = videoRef.current;
    if (video && video.readyState >= 1) setMeta(readMetadata(video));
    return () => {
      cancelClipWatch(video, frameRef, stopAtRef);
      if (dialog.open) dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus();
    };
  }, [returnFocus]);

  // The video plays as loud as the slider says, at once.
  useLayoutEffect(() => {
    if (videoRef.current) videoRef.current.volume = percent / 100;
  }, [percent]);

  function close(): void {
    if (!saving) onClose();
  }

  function edit(setter: (state: FieldState) => void, input: HTMLInputElement): void {
    setter({ text: input.value, bad: input.validity?.badInput === true });
    setRefused(null);
  }

  function stopClip(): void {
    const video = videoRef.current;
    cancelClipWatch(video, frameRef, stopAtRef);
    if (video && !video.paused) video.pause();
    setPlaying(false);
  }

  /** Stops at the end of the clip; called on `timeupdate` and, where the browser offers it, on every frame. */
  function checkClipEnd(): void {
    const video = videoRef.current;
    const stopAt = stopAtRef.current;
    if (video && stopAt !== null && video.currentTime >= stopAt) stopClip();
  }

  function playClip(): void {
    const video = videoRef.current;
    if (!video || !body) return;
    if (playing) { stopClip(); return; }
    // The fields decide, not the stored trim: the preview shows what "Speichern" would store.
    video.currentTime = (body.trim_start_ms ?? 0) / 1_000;
    stopAtRef.current = body.trim_end_ms === null ? null : body.trim_end_ms / 1_000;
    setPlaying(true);
    if (stopAtRef.current !== null && typeof video.requestVideoFrameCallback === "function") {
      const onFrame = (): void => {
        checkClipEnd();
        if (stopAtRef.current !== null) frameRef.current = video.requestVideoFrameCallback(onFrame);
      };
      frameRef.current = video.requestVideoFrameCallback(onFrame);
    }
    void video.play().catch(() => { cancelClipWatch(video, frameRef, stopAtRef); setPlaying(false); });
  }

  function takePosition(field: "start" | "end"): void {
    const video = videoRef.current;
    if (!video) return;
    const ms = Math.round(video.currentTime * 10) * 100;
    if (field === "start") {
      setStart({ text: fieldText(ms), bad: false });
    } else {
      const atEnd = video.ended || (meta.lengthMs !== null && ms >= Math.floor(meta.lengthMs / 100) * 100);
      setEnd({ text: atEnd ? "" : fieldText(ms), bad: false });
    }
    setRefused(null);
  }

  function reset(): void {
    setStart({ text: "", bad: false });
    setEnd({ text: "", bad: false });
    setRefused(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canSave || !body) return;
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    setSaving(true);
    setRefused(null);
    stopClip();
    try {
      const saved = await write.run({ ...(trimChanged ? body : {}),
        ...(volumeChanged ? { volume: percent === 100 ? null : percent / 100 } : {}) }, true);
      if (!saved) return;
      // The stored value belongs to the old trim; measuring goes on behind the closed dialog.
      if (trimChanged) {
        queueLoudness(queryClient, [{ channelId, mediaId: media.id, url: media.url,
          trim_start_ms: saved.trim_start_ms, trim_end_ms: saved.trim_end_ms }]);
      }
      void refreshConnectionStatus(queryClient, channelId);
      toast(!trimChanged ? "Lautstärke gespeichert." : volumeChanged ? "Zuschnitt und Ton gespeichert."
        : saved.trim_start_ms !== null || saved.trim_end_ms !== null ? "Zuschnitt gespeichert." : "Zuschnitt entfernt.");
      onClose();
    } catch {
      // onError has put the reason into the dialog.
    } finally {
      setSaving(false);
    }
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDialogElement>): void {
    // Nothing typed here reaches the page: an editor behind the dialog would otherwise undo with Ctrl+Z.
    event.stopPropagation();
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      close();
    }
  }

  const locked = !meta.ready;
  const field = (name: TrimField, id: string, label: string, state: FieldState, setter: (value: FieldState) => void,
    placeholder: string, take: "start" | "end", takeLabel: string, takeText: string) =>
    <div className="trim-dialog-field">
      <label htmlFor={id}>{label}</label>
      <div className="trim-dialog-row">
        <span className="trim-dialog-input">
          <input ref={name === "trim_start_ms" ? startRef : undefined} id={id} type="number" inputMode="decimal" min={0} step={0.1}
            value={state.text} placeholder={placeholder} readOnly={saving} aria-invalid={invalid(name) || undefined}
            aria-describedby={invalid(name) ? errorId : undefined} onChange={(event) => edit(setter, event.currentTarget)} />
          <span className="trim-dialog-unit" aria-hidden="true">s</span>
        </span>
        <button type="button" className="btn-small" disabled={locked || saving} aria-label={takeLabel}
          onClick={() => takePosition(take)}>{takeText}</button>
      </div>
    </div>;

  return createPortal(<dialog ref={dialogRef} className="trim-dialog" aria-labelledby={titleId} data-video-trim-dialog
    onKeyDown={onKeyDown} onKeyUp={(event) => event.stopPropagation()}
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <form className="trim-dialog-form" noValidate onSubmit={(event) => { void submit(event); }}>
      <div className="trim-dialog-head">
        <h2 id={titleId}>Zuschnitt und Ton</h2>
        <p className="trim-dialog-name">{media.name}</p>
      </div>
      <video ref={videoRef} className="trim-dialog-video" src={media.url} aria-label={media.name} controls playsInline
        preload="metadata" onPlay={(event) => { event.currentTarget.volume = percent / 100; }}
        onLoadedMetadata={(event) => setMeta(readMetadata(event.currentTarget))}
        onDurationChange={(event) => setMeta(readMetadata(event.currentTarget))}
        onError={() => { stopClip(); setMeta({ ready: false, lengthMs: null }); }}
        onTimeUpdate={checkClipEnd}
        onPause={() => { cancelClipWatch(videoRef.current, frameRef, stopAtRef); setPlaying(false); }}
        onEnded={() => { cancelClipWatch(videoRef.current, frameRef, stopAtRef); setPlaying(false); }} />
      <p className="trim-dialog-length">{lengthText(meta.lengthMs, source)}</p>
      <div className="trim-dialog-fields">
        {field("trim_start_ms", startId, "Start bei", start, setStart, "0,0", "start", "Aktuelle Stelle als Start übernehmen", "Start hier")}
        {field("trim_end_ms", endId, "Ende bei", end, setEnd, "Ende", "end", "Aktuelle Stelle als Ende übernehmen", "Ende hier")}
      </div>
      <div className="trim-dialog-play">
        <button type="button" className="btn-small" disabled={!playing && (locked || fieldsInvalid || saving)} onClick={playClip}>
          {playing ? "Anhalten" : "Ausschnitt abspielen"}</button>
        <p className="trim-dialog-result">{clipText(evaluation, source, meta.lengthMs)}</p>
      </div>
      <div className="trim-dialog-volume">
        <label htmlFor={volumeId}>Lautstärke</label>
        <input ref={volumeRef} id={volumeId} type="range" min={0} max={100} step={1} value={percent} disabled={saving}
          aria-describedby={loudnessId}
          aria-valuetext={`${String(percent)} %`} onChange={(event) => {
            setPercent(Number(event.currentTarget.value));
            setRefused(null);
          }} />
        <output htmlFor={volumeId} className="mono">{percent} %</output>
      </div>
      <DialogLine id={loudnessId} percent={percent} trimEdited={!trimUntouched && (trimChanged || fieldsInvalid)}
        measuring={measuring} failed={measureFailed} loudness={loudness} reference={fixedReference ?? liveReference} disabled={saving}
        onMeasure={measureAgain} onApply={(suggested) => {
          setPercent(suggested);
          setRefused(null);
          volumeRef.current?.focus();
        }} />
      <p className="trim-dialog-hint">Gilt in allen Alerts, die dieses Video zeigen. Die Datei bleibt unverändert.</p>
      <p id={errorId} className="trim-dialog-error" role="alert" data-trim-error-line>{errorText}</p>
      <div className="trim-dialog-actions">
        <button type="button" disabled={saving || (start.text === "" && end.text === "" && !start.bad && !end.bad)}
          onClick={reset}>Zuschnitt zurücksetzen</button>
        <span className="trim-dialog-actions-end">
          <button type="button" disabled={saving} onClick={close}>Abbrechen</button>
          <button type="submit" className="btn-primary" disabled={!canSave}>{saving ? "Speichert …" : "Speichern"}</button>
        </span>
      </div>
    </form>
  </dialog>, document.body);
}

/** Ends the watch for the end of the clip that „Ausschnitt abspielen“ started. */
function cancelClipWatch(video: HTMLVideoElement | null, frame: { current: number | null }, stopAt: { current: number | null }): void {
  stopAt.current = null;
  if (frame.current !== null && video && typeof video.cancelVideoFrameCallback === "function") video.cancelVideoFrameCallback(frame.current);
  frame.current = null;
}

/** Range of a trim for cards and lists, e.g. „0:02–0:08 · zugeschnitten“ or „0:02,5–Ende · zugeschnitten“. */
export function trimRangeLabel(trim: MediaTrim): string {
  return `${trimRangeTimes(trim)} · zugeschnitten`;
}

/** Only the times of `trimRangeLabel`, for a place that sets them in Mono. */
export function trimRangeTimes(trim: MediaTrim): string {
  return `${clock(trim.start_ms)}–${trim.end_ms === null ? "Ende" : clock(trim.end_ms)}`;
}

/** `m:ss`, tenths with a comma only when they are not 0. */
function clock(ms: number): string {
  const tenths = Math.round(ms / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor((tenths % 600) / 10);
  const tenth = tenths % 10;
  return `${String(minutes)}:${String(seconds).padStart(2, "0")}${tenth ? `,${String(tenth)}` : ""}`;
}

function initialField(ms: number | null | undefined): { text: string; ms: number | null } {
  return ms === null || ms === undefined ? { text: "", ms: null } : { text: fieldText(ms), ms };
}

/** Value of a number field: seconds with a dot, tenths as typed. */
function fieldText(ms: number): string {
  return ms % 100 === 0 ? (ms / 1_000).toFixed(1) : String(ms / 1_000);
}

/**
 * Milliseconds of a field, rounded to 100; `null` when it is empty. An untouched field keeps the stored value, also one
 * that is not a multiple of 100.
 */
function readField(state: FieldState, initial: { text: string; ms: number | null }): number | null | "invalid" {
  if (state.bad) return "invalid";
  const text = state.text.trim();
  if (text === "") return null;
  if (state.text === initial.text) return initial.ms;
  const seconds = Number(text.replace(",", "."));
  if (!Number.isFinite(seconds) || seconds < 0) return "invalid";
  return Math.round(seconds * 10) * 100;
}

/**
 * What „Speichern“ sends and what is wrong with it. A known real length counts as the end of the file, also above the
 * upload cap. R-END: is the stored length capped or unknown, the real one known, a start set and the end empty, the
 * real end goes along (rounded down to 0.1 s); without the real length a start needs an end (R-OPEN).
 */
function evaluate(start: number | null | "invalid", end: number | null | "invalid", source: TrimSource,
  lengthMs: number | null): { body: MediaTrimInput | null; errors: FieldError[] } {
  const errors: FieldError[] = [];
  if (start === "invalid") errors.push({ field: "trim_start_ms", code: "number" });
  if (end === "invalid") errors.push({ field: "trim_end_ms", code: "number" });
  if (start === "invalid" || end === "invalid") return { body: null, errors };
  const realEnd = end === null && start !== null && start > 0 && lengthMs !== null && fileLength(source).state !== "known"
    ? Math.floor(lengthMs / 100) * 100
    : end;
  const body: MediaTrimInput = { trim_start_ms: start, trim_end_ms: realEnd };
  return { body, errors: validateMediaTrim(body, source, lengthMs) };
}

function readMetadata(video: HTMLVideoElement): Metadata {
  const duration = video.duration;
  return { ready: video.readyState >= 1, lengthMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1_000) : null };
}

function lengthText(lengthMs: number | null, source: TrimSource) {
  if (lengthMs !== null) return <>Video: <span className="mono">{seconds(lengthMs)} s</span></>;
  const file = fileLength(source);
  if (file.state === "known") return <>Video: <span className="mono">{seconds(file.ms)} s</span></>;
  if (file.state === "capped") return <>Video: mindestens <span className="mono">{seconds(60_000)} s</span></>;
  return "Länge des Videos unbekannt";
}

function clipText(evaluation: { body: MediaTrimInput | null; errors: FieldError[] }, source: TrimSource, lengthMs: number | null) {
  const body = evaluation.body;
  if (!body || evaluation.errors.length > 0) return "Ausschnitt: –";
  const normalized = normalizeMediaTrim(body, source);
  if (normalized.trim_start_ms === null && normalized.trim_end_ms === null) return "Ausschnitt: ganzes Video";
  const startMs = body.trim_start_ms ?? 0;
  if (lengthMs !== null) {
    return <>Ausschnitt: <span className="mono">{seconds(Math.min(body.trim_end_ms ?? lengthMs, lengthMs) - startMs)} s</span></>;
  }
  const clip = clipLength({ ...source, trim_start_ms: body.trim_start_ms, trim_end_ms: body.trim_end_ms });
  if (clip.state === "unknown") return "Ausschnitt: –";
  return <>Ausschnitt: {clip.state === "at_most" ? "höchstens " : ""}<span className="mono">{seconds(clip.ms)} s</span></>;
}

function errorMessage(error: FieldError): string {
  const name = error.field === "trim_start_ms" ? "„Start bei“" : "„Ende bei“";
  const messages: Record<FieldCode, string> = {
    number: "Gib eine Zahl ab 0 ein.",
    range: `${name} liegt hinter dem Ende des Videos.`,
    order: "„Ende bei“ muss nach „Start bei“ liegen.",
    too_short: "Der Ausschnitt muss mindestens 1 Sekunde lang sein.",
    end_required: "Bei diesem Video braucht der Ausschnitt ein „Ende bei“.",
    not_video: "Nur Videos lassen sich zuschneiden."
  };
  return messages[error.code];
}

const FIELD_CODES = new Set<string>(["range", "order", "too_short", "end_required", "not_video"]);

/** Reason of a refused save, at the field the server names where it names one. */
function refusal(error: unknown): Problem {
  if (error instanceof ApiError && error.status === 404) return { errors: [], message: "Das Video gibt es nicht mehr.", blocking: true };
  const fields = error instanceof ApiError ? error.data?.fields ?? [] : [];
  const errors = fields.flatMap((entry): FieldError[] =>
    (entry.field === "trim_start_ms" || entry.field === "trim_end_ms") && typeof entry.code === "string" && FIELD_CODES.has(entry.code)
      ? [{ field: entry.field, code: entry.code as TrimErrorCode }] : []);
  return errors.length > 0 ? { errors, blocking: true } : { errors: [], message: displayError(error) };
}

function seconds(ms: number): string {
  return new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / 1_000);
}
