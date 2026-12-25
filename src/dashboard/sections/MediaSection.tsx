import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { validateUpload } from "../../editor";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { markDeleting, useIsDeleting } from "../data/media-deleting";
import { useWrite } from "../data/writes";
import { registerDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { effectiveDurationMs, mediaTrim } from "../../shared/media-trim";
import { MediaUsage, type ReportedUsage } from "./MediaUsage";
import { trimRangeTimes, VideoTrimDialog } from "./VideoTrimDialog";

interface MediaItem {
  id: number;
  name: string;
  kind: "image" | "video" | "audio" | string;
  mime: string;
  bytes: number;
  duration_ms?: number | null;
  trim_start_ms?: number | null;
  trim_end_ms?: number | null;
  url: string;
  used_by?: Array<{ name: string }>;
}

interface MediaResponse {
  media: MediaItem[];
  usage?: ReportedUsage;
}

interface DeleteVariables {
  id: number;
}

type DeleteResult = { ok: true } | { ok: false; error: unknown };
type UploadResult = { ok: true } | { ok: false; error: unknown };

interface UploadVariables {
  file: File;
  onProgress: (value: number) => void;
}

type NameState = "edited" | "saving";

interface MediaFeedback {
  text: string;
  kind: "ok" | "error";
  hidden: boolean;
  retry?: () => void;
}

const acceptedTypes = "image/png,image/jpeg,image/webp,image/gif,video/webm,video/mp4,audio/mpeg,audio/ogg,audio/wav,audio/x-wav";

export function MediaSection({ channelId, active = false, canPurge = false }:
  { channelId: string; active?: boolean; canPurge?: boolean }) {
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<MediaFeedback | null>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const uploadQueue = useRef<File[]>([]);
  const uploadRunning = useRef(false);
  const [queueVersion, setQueueVersion] = useState(0);

  const mediaQuery = useQuery({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<MediaResponse>(channelApi(channelId, "/media"), { signal })
  });
  const refetchMedia = mediaQuery.refetch;

  // The cards report their open names; the save bar sees one entry for all of them.
  const [openNames, setOpenNames] = useState<ReadonlyMap<number, NameState>>(new Map());
  const reportName = useCallback((id: number, state: NameState | null) => {
    setOpenNames((previous) => {
      if (previous.get(id) === state || (state === null && !previous.has(id))) return previous;
      const next = new Map(previous);
      if (state === null) next.delete(id); else next.set(id, state);
      return next;
    });
  }, []);
  const namesOpen = openNames.size > 0;
  const namesSaving = [...openNames.values()].some((state) => state === "saving");
  useEffect(() => {
    if (!namesOpen) return;
    // Each name has its own buttons; the bar only reports them, so there is nothing for it to save or discard.
    return registerDraft("media", { dirty: true, pending: namesSaving, valid: true, save: () => Promise.resolve(), discard: () => undefined });
  }, [namesOpen, namesSaving]);

  useEffect(() => {
    if (active) void refetchMedia();
  }, [active, refetchMedia]);

  const reservedFeedback = useCallback((text: string, error: boolean): void => {
    setFeedback({ text, kind: error ? "error" : "ok", hidden: true });
    toast(text, error ? "error" : "status");
  }, []);

  const uploadWrite = useWrite<UploadVariables, UploadResult>({
    channelId,
    resource: "media",
    fn: async ({ file, onProgress }) => {
      try {
        const validation = validateUpload(file);
        if (validation) return { ok: false, error: validation };
        const duration = file.type.startsWith("video/") || file.type.startsWith("audio/")
          ? await readDuration(file)
          : 0;
        await sendUpload(channelId, file, duration, onProgress);
        return { ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    }
  });
  const uploadPending = uploadWrite.isPending;
  const runUpload = uploadWrite.run;

  const pumpQueue = useCallback(() => {
    if (uploadRunning.current || uploadPending || uploadQueue.current.length === 0) return;
    const file = uploadQueue.current.shift();
    if (!file) return;
    uploadRunning.current = true;
    setUploading(true);
    setQueuedCount(uploadQueue.current.length);
    setProgress(0);
    setFeedback({ text: `Lade ${file.name} hoch …`, kind: "ok", hidden: false });
    // The usage before the upload: a file that arrived although its answer was lost must not count twice.
    const before = loadedUsage(queryClient, channelId);
    void runUpload({ file, onProgress: setProgress }).then((result) => {
      if (!result) return;
      if (result.ok) {
        reservedFeedback("Medium hochgeladen.", false);
      } else {
        // Only a usage that the reload after the failed upload has confirmed may explain a missing answer.
        const confirmed = loadedUsage(queryClient, channelId) !== undefined;
        reservedFeedback(uploadErrorMessage(result.error, file, confirmed ? before : undefined), true);
      }
    }).finally(() => {
      uploadRunning.current = false;
      setUploading(false);
      setProgress(0);
      setQueuedCount(uploadQueue.current.length);
      setQueueVersion((version) => version + 1);
    });
  }, [channelId, queryClient, reservedFeedback, runUpload, uploadPending]);

  useEffect(() => { pumpQueue(); }, [pumpQueue, queueVersion]);

  function enqueue(files: FileList | File[]): void {
    uploadQueue.current.push(...Array.from(files));
    setQueuedCount(uploadQueue.current.length);
    setQueueVersion((version) => version + 1);
  }

  function showDeleteFailure(item: MediaItem, error: unknown, retry: () => void): void {
    const apiError = error instanceof ApiError ? error : null;
    const references = apiError?.data?.used_by;
    if (Array.isArray(references) && references.length > 0) {
      const names = references.map((reference) => isRecord(reference) && typeof reference.name === "string" ? reference.name : "")
        .filter(Boolean).join(", ");
      toast(names ? `Medium wird noch verwendet: ${names}` : displayError(error), "error");
      return;
    }
    const text = apiError?.code === "change_log_failed"
      ? `Medium konnte nicht gelöscht werden. ${displayError(error)}`
      : displayError(error);
    // With a full history, trying again cannot succeed.
    setFeedback({ text, kind: "error", hidden: false, ...(apiError?.code === "change_history_full" ? {} : { retry: () => {
      void retry();
    } }) });
  }

  function beginDelete(): void {
    setFeedback((previous) => ({ text: previous?.text ?? "", kind: previous?.kind ?? "ok", hidden: true }));
  }

  const media = mediaQuery.data?.media ?? [];
  const isUploading = uploading || queuedCount > 0;

  return <>
    <div>
      <h1 className="panel-title" data-panel-heading="media">Medien</h1>
      <p className="panel-intro">Bilder, Videos und Audio für deine Alerts.</p>
    </div>
    <div className="card media-content">
      <label className="upload-drop" data-media-drop data-dragging={dragging ? "true" : undefined}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => { event.preventDefault(); setDragging(false); enqueue(event.dataTransfer.files); }}>
        <input type="file" data-media-upload accept={acceptedTypes} multiple
          onChange={(event) => { enqueue(event.currentTarget.files ?? []); event.currentTarget.value = ""; }} />
        <span>Dateien hierher ziehen oder auswählen</span>
        <span className="btn-small upload-select-button">Dateien auswählen</span>
        <small>Bis zu 50 MB je Datei</small>
      </label>
      <MediaUsage usage={mediaQuery.isError ? undefined : mediaQuery.data?.usage} canPurge={canPurge} />
      <div className="upload-progress-slot">
        <progress data-upload-progress max={100} value={progress} hidden={!isUploading} />
      </div>
      <div className="section-state" data-media-status role="status" aria-live="polite"
        data-kind={feedback?.kind} hidden={feedback?.hidden ?? false}>
        {feedback?.retry
          ? <>{feedback.text} <button type="button" disabled={uploadWrite.isPending} onClick={feedback.retry}>Erneut versuchen</button></>
          : feedback?.text ?? ""}
      </div>
      <div className="media-grid" data-media-list>
        {media.map((item) => <MediaCard key={item.id} item={item} channelId={channelId} onNameState={reportName}
          onDeletePending={beginDelete} onDeleteFailure={showDeleteFailure} onDeleteSuccess={() => toast("Medium gelöscht.")} />)}
        {mediaQuery.isSuccess && media.length === 0 && <p className="media-empty">Noch keine Medien. Nutze die Upload-Zone oben.</p>}
        {mediaQuery.isError && !mediaQuery.data && <p className="media-empty">Medien konnten nicht geladen werden. {" "}
          <button type="button" className="btn-small" onClick={() => { void refetchMedia(); }}>Erneut laden</button></p>}
      </div>
    </div>
  </>;
}

function MediaCard({ item, channelId, onNameState, onDeletePending, onDeleteFailure, onDeleteSuccess }: {
  item: MediaItem;
  channelId: string;
  onNameState: (id: number, state: NameState | null) => void;
  onDeletePending: () => void;
  onDeleteFailure: (item: MediaItem, error: unknown, retry: () => void) => void;
  onDeleteSuccess: () => void;
}) {
  const [trimming, setTrimming] = useState(false);
  const deleteWrite = useWrite<DeleteVariables, DeleteResult>({
    channelId,
    resource: "media",
    fn: async ({ id }) => {
      try {
        await request<void>(channelApi(channelId, `/media/${String(id)}`), { method: "DELETE", body: {} });
        return { ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    }
  });

  async function deleteMedia(skipConfirm: boolean): Promise<void> {
    if (!skipConfirm && !window.confirm(`Medium „${item.name}“ löschen?`)) return;
    onDeletePending();
    const release = markDeleting(channelId, item.id);
    let result: DeleteResult | undefined;
    try { result = await deleteWrite.run({ id: item.id }); }
    finally { release(); }
    if (!result) return;
    if (result.ok) {
      onDeleteSuccess();
      return;
    }
    onDeleteFailure(item, result.error, () => deleteMedia(true));
  }

  const kindLabels: Record<string, string> = { audio: "Audio", image: "Bild", video: "Video" };
  const bytesPerMb = 1024 * 1024;
  const size = item.bytes < bytesPerMb
    ? `${String(Math.max(1, Math.round(item.bytes / 1024)))} kB`
    : `${number(item.bytes / bytesPerMb)} MB`;
  // A trimmed video counts its clip.
  const length = effectiveDurationMs(item);
  const duration = length ? ` · ${number(length / 1000)} s` : "";
  const trim = mediaTrim(item);

  return <article className="media-card" data-kind={item.kind}>
    {item.kind === "image" || item.kind === "video"
      ? item.kind === "video"
        ? <VideoPreview url={item.url} />
        : <img loading="lazy" src={item.url} className="media-preview" alt={item.name} />
      : <AudioPreview url={item.url} />}
    <MediaNameForm item={item} channelId={channelId} onNameState={onNameState}>
      <p className="media-meta muted">
        <span className="media-kind">{kindLabels[item.kind] ?? "Medium"}</span>
        <span>{size}{duration}{item.mime === "video/mp4" ? " · Kein Alpha" : ""}</span>
      </p>
    </MediaNameForm>
    <p className="muted">{item.used_by?.length
      ? `Benutzt von: ${item.used_by.map((entry) => entry.name).join(", ")}`
      : "Nicht verwendet"}</p>
    {trim && <div className="media-trim-label" data-trim-label><span className="mono">{trimRangeTimes(trim)}</span> · zugeschnitten</div>}
    {item.kind === "video" && <button type="button" className="btn-small media-trim-button" aria-label={`${item.name} zuschneiden`}
      onClick={(event) => {
        // The dialog hands the focus back to what had it on opening; not every browser focuses a clicked button.
        event.currentTarget.focus();
        setTrimming(true);
      }}>Zuschneiden</button>}
    {trimming && <VideoTrimDialog channelId={channelId} media={item} onClose={() => setTrimming(false)} />}
    <button type="button" className="media-card-delete" disabled={deleteWrite.isPending}
      aria-label={`Medium ${item.name} löschen`} onClick={() => { void deleteMedia(false); }}>×</button>
  </article>;
}

/** The buttons cover the details in `children` while a name is being edited, so the card keeps its height. */
function MediaNameForm({ item, channelId, onNameState, children }: {
  item: MediaItem;
  channelId: string;
  onNameState: (id: number, state: NameState | null) => void;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  /** `null` while the field shows the stored name, which may then change underneath. */
  const [draft, setDraft] = useState<string | null>(null);
  const renameWrite = useWrite<{ id: number; name: string }, { name: string }>({
    channelId,
    resource: "media",
    parallel: true,
    fn: async ({ id, name }) => {
      const saved = await request<{ name: string }>(channelApi(channelId, `/media/${String(id)}`), {
        method: "PATCH", body: { name }
      });
      // The field shows the saved name even if the list cannot be reloaded afterwards.
      queryClient.setQueryData<MediaResponse>(keys.media(channelId), (current) => current && {
        ...current, media: current.media.map((entry) => entry.id === id ? { ...entry, name: saved.name } : entry)
      });
      return saved;
    },
    onSaved: () => toast("Medienname gespeichert.")
  });
  const saving = renameWrite.isPending;
  const deleting = useIsDeleting(channelId, item.id);
  const editing = saving || draft !== null;
  const name = (draft ?? item.name).trim();

  const id = item.id;
  useEffect(() => {
    if (!editing) return;
    onNameState(id, saving ? "saving" : "edited");
    // A card that is deleted or no longer listed takes its name with it.
    return () => onNameState(id, null);
  }, [editing, id, onNameState, saving]);

  function cancel(): void {
    if (saving) return;
    setDraft(null);
    inputRef.current?.focus();
  }

  async function save(): Promise<void> {
    if (!editing || saving || deleting || !name) return;
    // Before the button disappears, so the focus never falls back to the page.
    inputRef.current?.focus();
    try { if (await renameWrite.run({ id: item.id, name })) setDraft(null); }
    catch { /* useWrite has reported the error, the typed name stays. */ }
  }

  return <form className="media-name-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <input ref={inputRef} className="media-card-name" value={draft ?? item.name} maxLength={120} readOnly={saving || deleting}
      data-editing={editing} placeholder="Name eingeben" aria-label={`Name von ${item.name}`} aria-invalid={editing && !name}
      onChange={(event) => {
        const value = withoutControlCharacters(event.currentTarget.value);
        setDraft(value === item.name ? null : value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && editing && !event.nativeEvent.isComposing) cancel();
      }} />
    <div className="media-name-line" data-editing={editing}>
      {children}
      {editing && <div className="media-name-actions">
        <button type="submit" disabled={saving || deleting || !name} aria-label={`${saving ? "Speichert …" : "Speichern"}: Name von ${item.name}`}>
          {saving ? "Speichert …" : "Speichern"}</button>
        <button type="button" disabled={saving} aria-label={`Abbrechen: Name von ${item.name}`} onClick={cancel}>Abbrechen</button>
      </div>}
    </div>
  </form>;
}

/** Gets its source only when the card comes near the view: up to 100 videos would otherwise load at once. */
function VideoPreview({ url }: { url: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    const video = videoRef.current;
    if (near || !video) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: "300px" });
    observer.observe(video);
    return () => observer.disconnect();
  }, [near]);

  return <video ref={videoRef} src={near ? url : undefined} className="media-preview" muted playsInline controls preload="metadata" />;
}

function AudioPreview({ url }: { url: string }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  return <div className="media-preview media-audio-preview" aria-label="Audio-Vorschau">
    <span className="media-audio-wave" aria-hidden="true">
      <svg viewBox="0 0 48 48"><path d="M8 19h8l10-8v26l-10-8H8zM32 18a9 9 0 0 1 0 12m4-17a16 16 0 0 1 0 22" /></svg>
    </span>
    <button type="button" className="media-audio-play" aria-label={playing ? "Anhalten" : "Abspielen"}
      title={playing ? "Anhalten" : "Abspielen"} aria-pressed={playing} onClick={async () => {
        const audio = audioRef.current;
        if (!audio) return;
        if (audio.paused) {
          try { await audio.play(); setPlaying(true); }
          catch { toast("Audio konnte nicht abgespielt werden.", "error"); }
        } else {
          audio.pause();
          setPlaying(false);
        }
      }}>
      <svg viewBox="0 0 24 24">{playing
        ? <path d="M8 6h3v12H8zM14 6h3v12h-3z" />
        : <path d="m8 5 12 7-12 7z" />}</svg>
    </button>
    <audio ref={audioRef} src={url} preload="none" onEnded={() => setPlaying(false)} />
  </div>;
}

async function sendUpload(channelId: string, file: File, duration: number, onProgress: (value: number) => void): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", channelApi(channelId, "/media"));
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", file.type);
    xhr.setRequestHeader("x-aw-name", encodeURIComponent(file.name));
    if (duration) xhr.setRequestHeader("x-aw-duration-ms", String(Math.min(60_000, duration)));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total * 100);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      try { reject(new Error(JSON.parse(xhr.responseText).error ?? "upload_failed")); }
      catch { reject(new Error("upload_failed")); }
    };
    xhr.onerror = () => reject(new Error("upload_failed"));
    xhr.send(file);
  });
}

function readDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const media = document.createElement(file.type.startsWith("video/") ? "video" : "audio");
    const url = URL.createObjectURL(file);
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(media.duration) ? Math.round(media.duration * 1000) : 0);
    };
    media.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    media.src = url;
  });
}

function loadedUsage(queryClient: QueryClient, channelId: string): ReportedUsage | undefined {
  const key = keys.media(channelId);
  return queryClient.getQueryState(key)?.status === "success" ? queryClient.getQueryData<MediaResponse>(key)?.usage : undefined;
}

function uploadErrorMessage(error: unknown, file: File, usage: ReportedUsage | undefined): string {
  let code = typeof error === "string" ? error : error instanceof Error ? error.message : "upload_failed";
  // The server refuses before it has read a large file; the browser then only sees a broken connection.
  if (code === "upload_failed" && usage && (usage.count >= usage.max_count || usage.bytes + file.size > usage.max_bytes)) {
    code = "media_limit";
  }
  const messages: Record<string, string> = {
    empty: "Datei ist leer.",
    too_large: "Datei ist größer als 50 MB.",
    upload_too_large: "Datei ist größer als 50 MB.",
    unsupported_type: "Dateityp wird nicht unterstützt.",
    upload_length_mismatch: "Die übertragene Dateigröße stimmt nicht mit der angekündigten Größe überein.",
    media_limit: `${file.name} passt nicht mehr in die Medien dieses Kanals (höchstens 100 Medien und 500 MB). Gelöschte Medien zählen mit, solange sie im Papierkorb liegen.`,
    media_storage_failed: "Das Medium konnte gerade nicht gespeichert werden. Bitte erneut versuchen.",
    media_metadata_failed: "Die Dateiinformationen konnten nicht gespeichert werden."
  };
  return messages[code] ?? "Upload fehlgeschlagen. Bitte Dateityp und Verbindung prüfen.";
}

/** The server rejects control characters in names; a name pasted from elsewhere may contain some. */
function withoutControlCharacters(value: string): string {
  return Array.from(value).filter((character) => character > "\u001f" && character !== "\u007f").join("");
}

function channelApi(channelId: string, path: string): string {
  return `/api/c/${encodeURIComponent(channelId)}${path}`;
}

function number(value: number): string {
  return new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
