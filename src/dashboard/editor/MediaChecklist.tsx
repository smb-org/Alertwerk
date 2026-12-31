import { useEffect, useId, useRef, useState } from "react";
import { EXACT_MAX_MS, MEDIA_LIST_MAX } from "../../shared/media-list";
import { effectiveDurationMs, mediaTrim } from "../../shared/media-trim";
import type { ImageLayer, VideoLayer } from "../../shared/types";
import { Icon } from "./AlertOverview";
import { EditorIcon } from "./EditorIcon";
import { useEditor } from "./hooks";
import { otherListLayer, selectedMediaIds, setLayerMedia } from "./media-selection";
import type { EditorMedia } from "./preview";
import type { EditorStore } from "./store";
import { ReplaceMediaFile } from "../sections/ReplaceMediaFile";
import { mediaVolumeLabel } from "../../shared/media-volume";
import { isTooLoud, loudnessReference } from "../../shared/loudness";
import { trimRangeLabel, VideoTrimDialog } from "../sections/VideoTrimDialog";

type Filter = "all" | "video" | "image";

const FILTERS: readonly (readonly [Filter, string])[] = [["all", "Alle"], ["video", "Videos"], ["image", "Bilder"]];

interface MediaChecklistProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  layer: VideoLayer | ImageLayer;
  channelId: string;
  onOpenMedia?: () => void;
  /** Until the media list has loaded, no entry may be called deleted and nothing may be changed. */
  status?: "ready" | "loading" | "error";
}

function seconds(ms: number): string {
  return String(Math.round(ms / 100) / 10).replace(".", ",");
}

function kindLabel(item: EditorMedia): string {
  if (item.kind === "video") return "Video";
  return item.mime === "image/gif" ? "GIF" : "Bild";
}

type Sort = "kind" | "newest" | "name" | "selected";
const SORTS: ReadonlyArray<readonly [Sort, string]> = [
  ["kind", "Videos zuerst"], ["newest", "Neueste zuerst"], ["name", "Name"], ["selected", "Gewählte zuerst"]
];

/**
 * The API delivers newest first. `pinned` is the selection at the moment „Gewählte zuerst“ was picked, so ticking
 * never reorders.
 */
function listedMedia(media: readonly EditorMedia[], sort: Sort, pinned: ReadonlySet<number>): EditorMedia[] {
  const usable = media.filter((item) => item.kind === "video" || item.kind === "image");
  if (sort === "newest") return usable;
  if (sort === "name") return usable.sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }));
  const byKind = [...usable.filter((item) => item.kind === "video"), ...usable.filter((item) => item.kind === "image")];
  return sort === "selected"
    ? [...byKind.filter((item) => pinned.has(item.id)), ...byKind.filter((item) => !pinned.has(item.id))] : byKind;
}

export function MediaChecklist({ store, media, layer, channelId, onOpenMedia, status = "ready" }: MediaChecklistProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const previewMedia = useEditor(store, (snapshot) => snapshot.preview.media);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("kind");
  const [pinned, setPinned] = useState<{ layerId: string; ids: ReadonlySet<number> }>({ layerId: "", ids: new Set() });
  // Id of the video whose trim dialog is open; the dialog saves at the medium, never in the alert.
  const [trimming, setTrimming] = useState<number | null>(null);
  const ids = useId();
  const rootRef = useRef<HTMLElement>(null);
  const focusAfter = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const target = focusAfter.current;
    if (target === undefined) return;
    focusAfter.current = undefined;
    const root = rootRef.current;
    const next = target === null ? null : root?.querySelector<HTMLElement>(`[data-media-option="${String(target)}"]`);
    (next ?? root?.querySelector<HTMLElement>("[data-media-search]"))?.focus();
  });

  if (!doc) return null;

  const selected = selectedMediaIds(layer);
  const selectedSet = new Set(selected);
  const other = otherListLayer(doc, layer.id);
  // Another layer has its own selection.
  if (sort === "selected" && pinned.layerId !== layer.id) setPinned({ layerId: layer.id, ids: selectedSet });
  const ready = status === "ready";
  const usable = new Map(media.filter((item) => item.kind === "image" || item.kind === "video").map((item) => [item.id, item]));
  const byId = new Map(media.map((item) => [item.id, item]));
  // Compared with all videos of the channel, not only those of the list.
  const reference = loudnessReference(media);
  const unusable = ready ? selected.filter((id) => !usable.has(id)) : [];
  const exactMedia = doc.duration.exact === true && doc.duration.mode === "media";
  const mayCreateList = layer.media_list === undefined && other === null && selected.length >= 1 && doc.duration.exact !== true;
  const full = selected.length >= MEDIA_LIST_MAX && !other;
  const stillText = seconds(doc.duration.min_ms);
  const needle = query.trim().toLocaleLowerCase("de");
  const visible = ready ? listedMedia(media, sort, pinned.ids).filter((item) => (filter === "all" || item.kind === filter) &&
    (needle === "" || item.name.toLocaleLowerCase("de").includes(needle))) : [];
  const hasLibrary = usable.size > 0;
  const rowOrder = [...unusable, ...visible.map((item) => item.id)];

  function choose(next: readonly number[]): void {
    store.actions.mutate((draft) => { setLayerMedia(draft, layer.id, next, media); });
  }

  function toggle(id: number, checked: boolean): void {
    if (!ready) return;
    if (!checked && unusable.includes(id)) {
      const index = rowOrder.indexOf(id);
      focusAfter.current = rowOrder[index + 1] ?? rowOrder[index - 1] ?? null;
    }
    if (other) choose(checked ? [id] : []);
    else choose(checked ? [...selected, id] : selected.filter((entry) => entry !== id));
  }

  function togglePreview(id: number): void {
    const active = previewMedia?.layerId === layer.id && previewMedia.mediaId === id;
    store.actions.setPreview({ media: active ? null : { layerId: layer.id, mediaId: id } });
  }

  /** Hints go by the length that plays: the clip of a trimmed video, otherwise the file. */
  function note(item: EditorMedia): string | null {
    if (item.kind !== "video") return null;
    const length = effectiveDurationMs(item);
    if (length === null) return `Länge unbekannt, läuft ${stillText} s`;
    const cut = exactMedia || (mayCreateList && !selectedSet.has(item.id));
    return cut && length > EXACT_MAX_MS ? `wird nach ${String(EXACT_MAX_MS / 1000)} s abgeschnitten` : null;
  }

  function meta(item: EditorMedia): string {
    if (item.file_missing) return `${kindLabel(item)} · Datei fehlt`;
    const loudness = soundNotes(item).map((part) => ` · ${part}`).join("");
    const trim = mediaTrim(item);
    if (trim) return `${kindLabel(item)} · ${trimRangeLabel(trim)}${loudness}`;
    const length = item.kind === "video" ? effectiveDurationMs(item) : null;
    return `${kindLabel(item)}${length !== null && length > 0 ? ` · ${seconds(length)} s` : ""}${loudness}`;
  }

  /** A volume of its own and „deutlich lauter“. */
  function soundNotes(item: EditorMedia): string[] {
    const volume = item.kind === "video" ? mediaVolumeLabel(item.volume) : null;
    return [volume, isTooLoud(item, reference) ? "deutlich lauter als die anderen" : null].filter((part) => part !== null);
  }

  const trimmingMedia = trimming === null ? undefined : media.find((item) => item.id === trimming && item.kind === "video");

  return <section className="media-checklist" data-media-checklist aria-label="Medien" ref={rootRef}>
    <div className="media-checklist-head">
      <h4 id={`${ids}-title`}>Medien</h4>
      <span className="media-checklist-count" data-media-count aria-live="polite">{selected.length} gewählt</span>
    </div>
    {status === "loading" && <p className="media-checklist-empty" data-media-loading role="status">Medien werden geladen …</p>}
    {status === "error" && <p className="media-checklist-error" data-media-load-error role="alert">
      Die Medien konnten nicht geladen werden. Öffne den Alert später erneut.</p>}
    {ready && <>
      <input type="search" className="media-checklist-search" data-media-search placeholder="Suchen …" aria-label="Medien suchen"
        value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      <div className="media-checklist-filters" role="group" aria-label="Medienart">
        {FILTERS.map(([value, label]) => <button type="button" key={value} data-media-filter={value}
          aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
        <select data-media-sort aria-label="Sortierung" value={sort} onChange={(event) => {
          setPinned({ layerId: layer.id, ids: selectedSet });
          setSort(event.currentTarget.value as Sort);
        }}>{SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      </div>
      <ul className="media-checklist-list" data-media-list aria-labelledby={`${ids}-title`}>
        {unusable.map((id) => {
          const known = byId.get(id);
          const hint = known ? "ist kein Bild oder Video, abwählen zum Entfernen" : "wurde gelöscht, abwählen zum Entfernen";
          return <li key={`unusable-${String(id)}`} className="media-checklist-row is-missing">
            <label className="media-checklist-pick">
              <input type="checkbox" data-media-option={id} checked onChange={() => toggle(id, false)}
                aria-describedby={`${ids}-missing-${String(id)}`} />
              <span className="media-checklist-name">{known ? `${known.name} (kein Bild oder Video)` : `Medium fehlt (Nr. ${String(id)})`}</span>
            </label>
            <span className="media-checklist-meta" id={`${ids}-missing-${String(id)}`}>{hint}</span>
          </li>;
        })}
        {visible.map((item) => {
          const text = note(item);
          const previewing = previewMedia?.layerId === layer.id && previewMedia.mediaId === item.id;
          const describedBy = `${ids}-meta-${String(item.id)}${text ? ` ${ids}-note-${String(item.id)}` : ""}`;
          return <li key={item.id} className={`media-checklist-row${item.file_missing ? " is-nofile" : mediaTrim(item) ? " is-trimmed" : soundNotes(item).length > 0 ? " is-quiet" : ""}${previewing ? " is-shown" : ""}`}>
            <label className="media-checklist-pick">
              <input type="checkbox" data-media-option={item.id} checked={selectedSet.has(item.id)}
                disabled={full && !selectedSet.has(item.id)}
                aria-describedby={describedBy} onChange={(event) => toggle(item.id, event.currentTarget.checked)} />
              <span className="media-checklist-name" title={item.name}>{item.name}</span>
            </label>
            <span className="media-checklist-meta" id={`${ids}-meta-${String(item.id)}`}>{meta(item)}</span>
            {item.file_missing ? <ReplaceMediaFile channelId={channelId} media={item} className="media-checklist-replace" /> : <>
            <button type="button" className="media-checklist-preview" data-media-preview={item.id} aria-pressed={previewing}
              aria-label={`${item.name} in der Vorschau zeigen`} title="In der Vorschau zeigen"
              onClick={() => togglePreview(item.id)}><EditorIcon name="shown" /></button>
            {item.kind === "video"
              ? <button type="button" className="media-checklist-trim" data-media-trim={item.id}
                aria-label={`${item.name}: Zuschnitt und Ton`} title="Zuschnitt und Ton"
                onClick={(event) => {
                  // The dialog hands the focus back to what had it on opening; not every browser focuses a clicked button.
                  event.currentTarget.focus();
                  setTrimming(item.id);
                }}><Icon name="scissors" /></button>
              : <span className="media-checklist-trim-gap" data-media-trim-gap aria-hidden="true" />}
            </>}
            {text && <span className="media-checklist-note" data-media-note id={`${ids}-note-${String(item.id)}`}>{text}</span>}
          </li>;
        })}
      </ul>
      {hasLibrary && visible.length === 0 && <p className="media-checklist-empty" data-media-no-match>Keine passenden Medien.</p>}
      {!hasLibrary && <p className="media-checklist-empty" data-media-library-empty>Noch keine Videos oder Bilder hochgeladen.</p>}
      {selected.length === 0 && <p className="media-checklist-error" data-media-required>Mindestens ein Medium wählen</p>}
      {full && <p className="media-checklist-help" data-media-limit role="status">
        Höchstens {String(MEDIA_LIST_MAX)} Medien pro Liste. Wähle erst eines ab.</p>}
      {other ? <p className="media-checklist-help" data-media-single-only>
        Die Ebene „{other.name}“ hat schon eine Liste. Diese Ebene zeigt nur ein Medium.
      </p> : <p className="media-checklist-help">Bei jedem Alert läuft zufällig eines der gewählten Medien.</p>}
    </>}
    <a className="media-checklist-link" data-media-open href={`/settings/${encodeURIComponent(channelId)}`}
      onClick={(event) => { if (!onOpenMedia) return; event.preventDefault(); onOpenMedia(); }}>
      Neue Dateien in der Mediathek hochladen →
    </a>
    {trimmingMedia && <VideoTrimDialog channelId={channelId} media={trimmingMedia} library={media} onClose={() => setTrimming(null)} />}
  </section>;
}
