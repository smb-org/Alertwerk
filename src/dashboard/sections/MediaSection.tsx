import { useJump, type Jump, type JumpTarget } from "../shell/jump";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { validateUpload } from "../../editor";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { MAIN_SCENE } from "../scenes/scene-places";
import { markDeleting, useIsDeleting } from "../data/media-deleting";
import { useWrite } from "../data/writes";
import { registerDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { effectiveDurationMs, mediaTrim } from "../../shared/media-trim";
import { mediaVolumeLabel } from "../../shared/media-volume";
import { AudioPreview, mediaKindLabels, mediaSeconds, mediaSize, VideoPreview } from "./MediaPreview";
import { MediaTrash, trashHeadingId, useLoadedTrash } from "./MediaTrash";
import { MediaUsage, type ReportedUsage } from "./MediaUsage";
import { personCountText } from "../rules/personal-media-draft";
import { revealStacked } from "./stacked";
import { trimRangeTimes, VideoTrimDialog } from "./VideoTrimDialog";
import { confirmLive } from "../shell/live-ask";
import { toastDeleted } from "../changes/restore";
import { acceptedTypes, readDuration, sendUpload } from "./media-upload";
import { uploadMessages } from "./upload-messages";
import { ReplaceMediaFile } from "./ReplaceMediaFile";
import { measureUploaded } from "../loudness/after-upload";
import { LibraryBar } from "../loudness/LibraryBar";
import { LoudnessMark } from "../loudness/LoudnessMark";
import { useKeptFocus } from "../loudness/use-kept-focus";
import { queueLoudness, useLoudnessAnswer, useLoudnessProgress } from "../loudness/queue";
import { isTooLoud, loudnessReference, type MediaLoudness } from "../../shared/loudness";

/** Eine Stelle, die das Medium nutzt; ein Alert kommt je Ebene einmal. */
interface MediaUse {
  name: string;
  kind?: "alert" | "scene" | "topfi" | "rule" | "widget" | string;
  id?: number;
  /** Nur bei `rule`: Anzeigenamen der Personen, deren Zeile das Medium nennt. */
  people?: string[];
}

interface MediaItem {
  id: number;
  name: string;
  kind: "image" | "video" | "audio" | string;
  mime: string;
  bytes: number;
  duration_ms?: number | null;
  trim_start_ms?: number | null;
  trim_end_ms?: number | null;
  volume?: number | null;
  url: string;
  used_by?: MediaUse[];
  file_missing?: boolean;
  loudness?: MediaLoudness | null;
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

type KindFilter = "all" | "image" | "audio" | "video";
const kindFilters: Array<[KindFilter, string]> = [["all", "Alle"], ["image", "Bild"], ["audio", "Audio"], ["video", "Video"]];
type Order = "date" | "name" | "size";
const orders: Record<Order, { label: string; next: Order; compare: (a: MediaItem, b: MediaItem) => number }> = {
  date: { label: "Nach Datum", next: "name", compare: (a, b) => b.id - a.id },
  name: { label: "Nach Name", next: "size", compare: (a, b) => a.name.localeCompare(b.name, "de") },
  size: { label: "Nach Größe", next: "date", compare: (a, b) => b.bytes - a.bytes }
};

interface MediaFeedback {
  text: string;
  kind: "ok" | "error";
  hidden: boolean;
  retry?: () => void;
}


export function MediaSection({ channelId, active = false, jump, onJump = () => undefined }:
  { channelId: string; active?: boolean; jump?: Jump; onJump?: (target: JumpTarget) => void }) {
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<MediaFeedback | null>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const uploadQueue = useRef<File[]>([]);
  const uploadRunning = useRef(false);
  const [queueVersion, setQueueVersion] = useState(0);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [order, setOrder] = useState<Order>("date");
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  /** Media with a running deletion keep their detail mounted, so the answer is not lost. */
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<number>>(new Set());
  const detailRef = useRef<HTMLElement>(null);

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

  // The next alarm deletes the file within seconds; the usage follows without anybody reloading.
  const purgeReloads = useRef<number[]>([]);
  useEffect(() => () => purgeReloads.current.forEach((timer) => window.clearTimeout(timer)), []);
  function followPurge(): void {
    reservedFeedback("Medium endgültig gelöscht. Der Platz wird gleich frei.", false);
    for (const delay of [1_500, 5_000, 15_000]) {
      purgeReloads.current.push(window.setTimeout(() => { void refetchMedia(); }, delay));
    }
  }

  const uploadWrite = useWrite<UploadVariables, UploadResult>({
    channelId,
    resource: "media",
    // Gefragt wird einmal beim Auswählen, nicht je Datei der Warteschlange.
    ask: false,
    fn: async ({ file, onProgress }) => {
      try {
        const validation = validateUpload(file);
        if (validation) return { ok: false, error: validation };
        const duration = file.type.startsWith("video/") || file.type.startsWith("audio/")
          ? await readDuration(file)
          : 0;
        const saved = await sendUpload(`${channelApi(channelId, "/media")}`, file, duration, onProgress);
        measureUploaded(queryClient, channelId, saved, file);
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

  async function enqueue(files: FileList | File[]): Promise<void> {
    // Vor der Rückfrage kopieren: das Dateifeld wird gleich danach geleert.
    const chosen = Array.from(files);
    if (chosen.length === 0) return;
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    uploadQueue.current.push(...chosen);
    setQueuedCount(uploadQueue.current.length);
    setQueueVersion((version) => version + 1);
  }

  function showDeleteFailure(item: MediaItem, error: unknown, retry: () => void): void {
    const apiError = error instanceof ApiError ? error : null;
    const references = apiError?.data?.used_by;
    if (Array.isArray(references) && references.length > 0) {
      const names = references.map((reference) => !isRecord(reference) || typeof reference.name !== "string" || !reference.name
        ? "" : placeName(reference.kind, reference.name)).filter(Boolean).join(", ");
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
  const reference = loudnessReference(media);
  const isUploading = uploading || queuedCount > 0;
  // Missing with the worker of the fallback version, which has no routes for the trash.
  const trashedCount = mediaQuery.data?.usage?.trashed?.count ?? 0;
  // The card hides itself while its list is empty, although the usage may still count a medium.
  const trashShown = useLoadedTrash(channelId)?.length !== 0;

  const unused = media.filter((item) => !item.used_by?.length);
  // Ohne unbenutzte Dateien verschwindet der Schalter, also darf sein Filter nicht stehen bleiben.
  if (unusedOnly && unused.length === 0) setUnusedOnly(false);
  const needle = search.trim().toLocaleLowerCase("de-DE");
  const shown = media.filter((item) => (kind === "all" || item.kind === kind) && (!unusedOnly || !item.used_by?.length) &&
    item.name.toLocaleLowerCase("de-DE").includes(needle)).sort(orders[order].compare);
  const visual = shown.filter((item) => item.kind !== "audio");
  const sounds = shown.filter((item) => item.kind === "audio");
  const largest = [...media].sort(orders.size.compare).slice(0, 5);
  const selectedShown = media.some((item) => item.id === selected);
  // The selected medium, and every other one with an open name or a running deletion, hidden.
  const details = media.filter((item) => item.id === selected || openNames.has(item.id) || deletingIds.has(item.id));

  function select(id: number): void {
    setSelected(id);
    revealStacked(() => detailRef.current);
  }

  useJump(jump, active, (target) => {
    if (target.kind !== "media" || (!mediaQuery.data && !mediaQuery.isError)) return false;
    select(target.mediaId);
    return true;
  });

  const tile = (item: MediaItem) => <button type="button" className="mt-pick" aria-pressed={selected === item.id}
    onClick={() => select(item.id)}>
    {item.file_missing ? <span className="media-preview mt-nofile" data-media-nofile>Datei fehlt</span>
      : item.kind === "video" ? <VideoPreview url={item.url} controls={false} />
      : item.kind === "image" ? <img loading="lazy" src={item.url} className="media-preview" alt="" /> : null}
    <span className="mt-pick-name" title={item.name}>{item.name}</span>
    {isTooLoud(item, reference) && <span className="mt-loud" data-loudness-tile><LoudnessMark />deutlich lauter</span>}
    {item.kind === "audio" && <span className="mt-muted mono">{itemLength(item) || mediaSize(item.bytes)}</span>}
  </button>;

  return <div className="mt-page mt-media" data-dragging={dragging ? "true" : undefined}
    onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={(event) => { event.preventDefault(); setDragging(false); void enqueue(event.dataTransfer.files); }}>
    <h1 className="panel-title" data-panel-heading="media" tabIndex={-1}>Medien</h1>
    <div className="mt-bar">
      <input type="search" className="mt-search" data-media-search-library aria-label="Medien suchen" placeholder="Medien suchen"
        value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
      <div className="mt-segments" role="group" aria-label="Medienart">
        {kindFilters.map(([value, label]) => <button type="button" key={value} aria-pressed={kind === value}
          onClick={() => setKind(value)}>{label}</button>)}
      </div>
      <button type="button" className="mt-link" aria-label={`Sortierung: ${orders[order].label}`}
        onClick={() => setOrder(orders[order].next)}>{orders[order].label}</button>
      {trashedCount > 0 && trashShown && <button type="button" className="mt-link"
        onClick={() => document.getElementById(trashHeadingId)?.focus()}>Papierkorb ({trashedCount})</button>}
      <label className="btn-primary mt-upload">
        <input type="file" data-media-upload accept={acceptedTypes} multiple
          onChange={(event) => { void enqueue(event.currentTarget.files ?? []); event.currentTarget.value = ""; }} />
        Dateien auswählen
      </label>
    </div>
    <div className="mt-meta">
      <span>{unused.length > 0 && <>{unused.length} unbenutzt ({mediaSize(unused.reduce((sum, item) => sum + item.bytes, 0))}){" "}
        <button type="button" className="mt-link" aria-pressed={unusedOnly}
          onClick={() => setUnusedOnly(!unusedOnly)}>{unusedOnly ? "Alle zeigen" : "Zeigen"}</button></>}</span>
      <MediaUsage usage={mediaQuery.isError ? undefined : mediaQuery.data?.usage} />
    </div>
    <p className="mt-hint" data-media-drop>Bilder, Videos und Audio für deine Alerts. Bis zu 50 MB je Datei, auch per Ziehen auf die Seite.</p>

    <div className="mt-split" data-picked={selectedShown || undefined}>
      <div className="mt-library" data-media-list>
        <LibraryBar channelId={channelId} media={media} />
        {visual.length > 0 && <ul className="media-grid">
          {visual.map((item) => <li key={item.id} className="media-tile" data-kind={item.kind}>{tile(item)}</li>)}
        </ul>}
        {sounds.length > 0 && <ul className="mt-sounds">
          {sounds.map((item) => <li key={item.id} className="media-tile" data-kind="audio">
            {!item.file_missing && <AudioPreview url={item.url} />}{tile(item)}</li>)}
        </ul>}
        {mediaQuery.isPending && <p className="media-empty">Medien werden geladen …</p>}
        {mediaQuery.isSuccess && media.length === 0 && <p className="media-empty">Noch keine Medien. Nutze „Dateien auswählen“ oder ziehe Dateien auf die Seite.</p>}
        {media.length > 0 && shown.length === 0 && <p className="media-empty">Keine Medien passen zu Suche und Filter.</p>}
        {mediaQuery.isError && !mediaQuery.data && <p className="media-empty">Medien konnten nicht geladen werden. {" "}
          <button type="button" className="btn-small" onClick={() => { void refetchMedia(); }}>Erneut laden</button></p>}
      </div>
      <aside ref={detailRef} className="mt-detail" aria-label="Ausgewählte Datei">
        {details.map((item) => <MediaCard key={item.id} item={item} library={media} hidden={item.id !== selected} channelId={channelId}
          onNameState={reportName} onClose={() => setSelected(null)} onJump={onJump}
          onDeletePending={() => { beginDelete(); setDeletingIds((ids) => new Set(ids).add(item.id)); }}
          onDeleteEnd={() => setDeletingIds((ids) => new Set([...ids].filter((id) => id !== item.id)))}
          onDeleteFailure={showDeleteFailure} onDeleteSuccess={() => toastDeleted(channelId, "Medium gelöscht.", { kind: "media", key: String(item.id), id: item.id })} />)}
        {!selectedShown && media.length > 0 && <div className="mt-largest">
          <h2>Größte Dateien</h2>
          <p className="mt-muted">Wähle eine Datei für Vorschau, Verwendung, Schnitt und Name.</p>
          <ul className="mt-uses">
            {largest.map((item) => <li key={item.id}>
              <button type="button" className="mt-link" aria-label={`Große Datei wählen: ${item.name}`}
                onClick={() => select(item.id)}>{item.name}</button>
              <span>{mediaSize(item.bytes)}</span></li>)}
          </ul>
        </div>}
      </aside>
    </div>

    <div className="mt-upload-status float" data-idle={!isUploading && (!feedback || feedback.hidden) || undefined}>
      <progress data-upload-progress max={100} value={progress} hidden={!isUploading} />
      <div data-media-status role="status" aria-live="polite" data-kind={feedback?.kind} hidden={feedback?.hidden ?? false}>
        {feedback?.retry
          ? <>{feedback.text} <button type="button" className="btn-small" disabled={uploadWrite.isPending} onClick={feedback.retry}>Erneut versuchen</button></>
          : feedback?.text ?? ""}
      </div>
    </div>
    {trashedCount > 0 && <MediaTrash channelId={channelId} active={active} onPurged={followPurge}
      share={mediaQuery.data!.usage!.trashed!} />}
  </div>;
}

function itemLength(item: MediaItem): string {
  // A trimmed video counts its clip.
  const length = effectiveDurationMs(item);
  return length ? mediaSeconds(length) : "";
}

function jumpOf({ kind, id }: MediaUse): { target: JumpTarget; label: (name: string) => string } | null {
  if (typeof id !== "number") return null;
  if (kind === "alert") return { target: { kind: "alert", alertId: id }, label: (name) => `Alert ${name} öffnen` };
  // Der Hintergrund steht im Editor der ersten Szene.
  if (kind === "scene") return { target: { kind: "scene", scene: MAIN_SCENE }, label: () => "Szene öffnen" };
  if (kind === "topfi") return { target: { kind: "view", view: "topfi" }, label: () => "Topfi-Einstellungen öffnen" };
  if (kind === "rule") return { target: { kind: "rule", ruleId: id }, label: (name) => `Regel ${name} öffnen` };
  if (kind === "widget") return { target: { kind: "widget", widgetId: id }, label: (name) => `Widget ${name} öffnen` };
  return null;
}

/** Regeln und Widgets nennen ihre Art, Alerts sind der Normalfall. */
const placeName = (kind: unknown, name: string): string =>
  kind === "rule" ? `Regel „${name}“` : kind === "widget" ? `Widget „${name}“` : name;

/** Eine Regel nennt dazu die Person, ab zwei die Anzahl. */
function usageText({ kind, name, people }: MediaUse): string {
  const place = placeName(kind, name);
  if (kind !== "rule") return place;
  const who = people?.length === 1 ? people[0] : people?.length ? personCountText(people.length) : null;
  return who ? `${place} · ${who}` : place;
}

/** Jede Stelle steht nur einmal da, auch wenn sie das Medium mehrfach nutzt. */
function UsedBy({ uses, onJump }: { uses: MediaUse[]; onJump: (target: JumpTarget) => void }) {
  const unique = [...new Map(uses.map((use) => [use.id === undefined ? use.name : `${use.kind}:${use.id}`, use]))];
  return <div className="media-used-by">
    <span className="mt-muted">Benutzt von:</span>
    <ul aria-label="Benutzt von">
      {unique.map(([key, use]) => {
        const link = jumpOf(use);
        return <li key={key}>{link
          ? <button type="button" className="mt-link" aria-label={link.label(use.name)} onClick={() => onJump(link.target)}>{usageText(use)}</button>
          : usageText(use)}</li>;
      })}
    </ul>
  </div>;
}

function MediaCard({ item, library, hidden, channelId, onNameState, onClose, onJump, onDeletePending, onDeleteEnd, onDeleteFailure, onDeleteSuccess }: {
  item: MediaItem;
  library: readonly MediaItem[];
  hidden: boolean;
  channelId: string;
  onNameState: (id: number, state: NameState | null) => void;
  onClose: () => void;
  onJump: (target: JumpTarget) => void;
  onDeletePending: () => void;
  onDeleteEnd: () => void;
  onDeleteFailure: (item: MediaItem, error: unknown, retry: () => void) => void;
  onDeleteSuccess: () => void;
}) {
  const [trimming, setTrimming] = useState(false);
  const trimRef = useRef<HTMLButtonElement>(null);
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
    const ok = confirmLive("delete", skipConfirm ? undefined : `„${item.name}“\nIn den Papierkorb legen? 30 Tage zurückholbar`);
    if (ok !== true && !(await ok)) return;
    onDeletePending();
    const release = markDeleting(channelId, item.id);
    let result: DeleteResult | undefined;
    try { result = await deleteWrite.run({ id: item.id }, true); }
    finally { release(); onDeleteEnd(); }
    if (!result) return;
    if (result.ok) {
      onDeleteSuccess();
      return;
    }
    onDeleteFailure(item, result.error, () => deleteMedia(true));
  }

  const length = itemLength(item);
  const duration = length ? ` · ${length}` : "";
  const trim = mediaTrim(item);
  const volume = item.kind === "video" ? mediaVolumeLabel(item.volume) : null;

  return <article className="media-card" data-kind={item.kind} hidden={hidden}>
    {item.file_missing
      ? <div className="media-preview mt-nofile" data-media-nofile>Datei fehlt</div>
      : item.kind === "video"
      ? <VideoPreview url={item.url} volume={item.volume} />
      : item.kind === "image"
        ? <img loading="lazy" src={item.url} className="media-preview" alt={item.name} />
        : <AudioPreview url={item.url} />}
    <MediaNameForm item={item} channelId={channelId} onNameState={onNameState}>
      <p className="media-meta muted">
        {mediaKindLabels[item.kind] ?? "Medium"}, {mediaSize(item.bytes)}{duration}{item.mime === "video/mp4" ? " · Kein Alpha" : ""}
      </p>
    </MediaNameForm>
    {item.used_by?.length
      ? <UsedBy uses={item.used_by} onJump={onJump} />
      : <p className="mt-muted">Nicht verwendet</p>}
    {trim && <div className="media-trim-label" data-trim-label><span className="mono">{trimRangeTimes(trim)}</span> · zugeschnitten</div>}
    {volume && <div className="media-trim-label" data-volume-label>{volume}</div>}
    <CardLoudness item={item} library={library} channelId={channelId} fallback={() => trimRef.current} />
    <div className="mt-actions">
      {item.file_missing && <ReplaceMediaFile channelId={channelId} media={item} className="btn-small mt-replace" />}
      {item.kind === "video" && !item.file_missing && <button type="button" ref={trimRef} className="btn-small media-trim-button" aria-label={`${item.name}: Zuschnitt und Ton`}
        onClick={(event) => {
          // The dialog hands the focus back to what had it on opening; not every browser focuses a clicked button.
          event.currentTarget.focus();
          setTrimming(true);
        }}>Zuschnitt und Ton</button>}
      <button type="button" className="mt-link mt-danger media-card-delete" disabled={deleteWrite.isPending}
        aria-label={`Medium ${item.name} löschen`} onClick={() => { void deleteMedia(false); }}>Löschen</button>
      <button type="button" className="mt-link mt-push" onClick={onClose}>Schließen</button>
    </div>
    {trimming && <VideoTrimDialog channelId={channelId} media={item} library={library} onClose={() => setTrimming(false)} />}
  </article>;
}

/** What the card says about the loudness of a video: only what stands out. */
function CardLoudness({ item, library, channelId, fallback }: {
  item: MediaItem;
  library: readonly MediaItem[];
  channelId: string;
  /** What gets the focus when „Erneut messen“ goes. */
  fallback: () => HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const measuring = useLoudnessProgress(channelId)?.ids.has(item.id) === true;
  const answer = useLoudnessAnswer(channelId, item.id);
  /** „Erneut messen“ of this card was pressed, so its result is read out. */
  const [asked, setAsked] = useState(false);
  const shown = item.kind === "video" && !item.file_missing;
  const state = item.loudness?.state;
  const keep = useKeptFocus(shown && state === "unreadable", fallback);
  if (!shown) return null;
  const loud = isTooLoud(item, loudnessReference(library));
  return <>
    {(loud || state === "silent" || state === "unreadable") && <div className="media-trim-label media-loudness-label" data-loudness-label>
      {loud && <LoudnessMark />}
      <span>{loud ? "Deutlich lauter als die anderen Videos" : state === "silent" ? "Ohne Ton" : "Lautstärke nicht messbar"}</span>
      {state === "unreadable" && <button type="button" className="mt-link" aria-disabled={measuring} {...keep}
        aria-label={`${item.name}: Lautstärke erneut messen`} onClick={() => {
          if (measuring) return;
          setAsked(true);
          queueLoudness(queryClient, [{ channelId, mediaId: item.id, url: item.url, requested: true,
            trim_start_ms: item.trim_start_ms ?? null, trim_end_ms: item.trim_end_ms ?? null }]);
        }}>Erneut messen</button>}
    </div>}
    {/* A failure is told by the message of the queue. */}
    <span className="sr-only" role="status" data-loudness-result>
      {asked && answer && answer !== "failed" ? resultText(item, library, answer) : ""}</span>
  </>;
}

function resultText(item: MediaItem, library: readonly MediaItem[], loudness: MediaLoudness): string {
  if (loudness.state === "silent") return "Ohne Ton";
  if (loudness.state === "unreadable") return "Lautstärke nicht messbar";
  const measured = { ...item, loudness };
  const reference = loudnessReference(library.map((entry) => entry.id === item.id ? measured : entry));
  return isTooLoud(measured, reference) ? "Deutlich lauter als die anderen Videos" : "Lautstärke gemessen.";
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
  const [renaming, setRenaming] = useState(false);
  const renameRef = useRef<HTMLButtonElement>(null);
  /** Set when the field closes by hand: the focus goes back to „Umbenennen“. */
  const refocus = useRef(false);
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
  // An open draft or a running save keeps the field, whatever the button said.
  const open = renaming || editing;

  useEffect(() => {
    if (open) { if (renaming) inputRef.current?.focus(); return; }
    if (refocus.current) { refocus.current = false; renameRef.current?.focus(); }
  }, [open, renaming]);

  const id = item.id;
  useEffect(() => {
    if (!editing) return;
    onNameState(id, saving ? "saving" : "edited");
    // A card that is deleted or no longer listed takes its name with it.
    return () => onNameState(id, null);
  }, [editing, id, onNameState, saving]);

  function close(): void {
    refocus.current = true;
    setDraft(null);
    setRenaming(false);
  }

  function cancel(): void {
    if (!saving) close();
  }

  async function save(): Promise<void> {
    if (!editing) { close(); return; }
    if (saving || deleting || !name) return;
    // Before the buttons change, so the focus never falls back to the page.
    inputRef.current?.focus();
    try { if (await renameWrite.run({ id: item.id, name })) close(); }
    catch { /* useWrite has reported the error, the typed name stays. */ }
  }

  return <form className="media-name-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    {!open ? <div className="mt-title">
      <h2>{item.name}</h2>
      <button ref={renameRef} type="button" className="mt-link" disabled={deleting} aria-label={`Umbenennen: ${item.name}`}
        onClick={() => setRenaming(true)}>Umbenennen</button>
    </div> : <input ref={inputRef} className="media-card-name" value={draft ?? item.name} maxLength={120} readOnly={saving || deleting}
      data-editing={editing} placeholder="Name eingeben" aria-label={`Name von ${item.name}`} aria-invalid={editing && !name}
      onChange={(event) => {
        const value = withoutControlCharacters(event.currentTarget.value);
        setDraft(value === item.name ? null : value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) cancel();
      }} />}
    <div className="media-name-line" data-editing={open}>
      {children}
      {open && <div className="media-name-actions">
        <button type="submit" disabled={saving || deleting || !name} aria-label={`${saving ? "Speichert …" : "Speichern"}: Name von ${item.name}`}>
          {saving ? "Speichert …" : "Speichern"}</button>
        <button type="button" disabled={saving} aria-label={`Abbrechen: Name von ${item.name}`} onClick={cancel}>Abbrechen</button>
      </div>}
    </div>
  </form>;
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
    ...uploadMessages,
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
