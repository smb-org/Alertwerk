import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ChangeActor, TrashedMedia } from "../../shared/changes";
import type { MediaUsage as Usage } from "../../shared/media-limits";
import { effectiveDurationMs } from "../../shared/media-trim";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { roleLabels } from "../labels";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { AudioPreview, mediaKindLabels, mediaSeconds, mediaSize, VideoPreview } from "./MediaPreview";
import { trashShare } from "./MediaUsage";
import "../styles/changes.css";

const DAY_MS = 24 * 60 * 60 * 1000;
export const trashHeadingId = "media-trash-heading";

type Action = "restore" | "purge";

const itemHeadingId = (id: number): string => `media-trash-item-${String(id)}`;

/** What the trash holds, as last loaded; loads nothing itself. */
export function useLoadedTrash(channelId: string): TrashedMedia[] | undefined {
  return useQuery<{ media: TrashedMedia[] }>({ queryKey: keys.mediaTrash(channelId), enabled: false }).data?.media;
}

/** The media that were deleted and can still be brought back. Shown only while there is one. */
export function MediaTrash({ channelId, canPurge, active, onPurged, share }:
  { channelId: string; canPurge: boolean; active: boolean; onPurged: () => void; share?: Usage["trashed"] }) {
  const cardRef = useRef<HTMLElement>(null);
  const trash = useQuery({
    queryKey: keys.mediaTrash(channelId),
    queryFn: ({ signal }) => request<{ media: TrashedMedia[] }>(`${channelApi(channelId)}/media/trash`, { signal })
  });
  const { refetch } = trash;
  useEffect(() => {
    if (active) void refetch();
  }, [active, refetch]);

  const media = trash.data?.media;
  if (!media ? !trash.isError : media.length === 0) return null;

  /** The entry with the focused button is gone or about to go: without a new place the focus would fall back to the page. */
  function moveFocus(from: TrashedMedia): void {
    const focused = document.activeElement;
    if (focused && focused !== document.body && !cardRef.current?.contains(focused)) return;
    const items = media ?? [];
    const next = items[items.findIndex((item) => item.id === from.id) + 1];
    const target = next && document.getElementById(itemHeadingId(next.id)) ||
      items.length > 1 && document.getElementById(trashHeadingId) ||
      document.querySelector<HTMLElement>("[data-panel-heading=media]");
    if (target) target.focus();
  }

  return <section ref={cardRef} className="card media-trash" data-media-trash aria-labelledby={trashHeadingId}>
    <div className="card-head"><h2 id={trashHeadingId} tabIndex={-1}>Papierkorb</h2></div>
    {media ? <>
      <p className="media-trash-intro">Gelöschte Medien bleiben 30 Tage hier und zählen so lange zur Belegung{share ? `, zurzeit ${trashShare(share)}` : ""}.</p>
      <ul className="media-trash-list">
        {media.map((item) => <TrashItem key={item.id} item={item} loadedAt={trash.dataUpdatedAt} channelId={channelId} canPurge={canPurge}
          onGone={() => moveFocus(item)} onPurged={onPurged} />)}
      </ul>
    </> : <p className="media-empty">Der Papierkorb konnte nicht geladen werden. {" "}
      <button type="button" className="btn-small" onClick={() => { void refetch(); }}>Erneut laden</button></p>}
  </section>;
}

/** `loadedAt`: when the list arrived, the moment the time left is counted from. */
function TrashItem({ item, loadedAt, channelId, canPurge, onGone, onPurged }: { item: TrashedMedia; loadedAt: number;
  channelId: string; canPurge: boolean; onGone: () => void; onPurged: () => void }) {
  const write = useWrite<Action, { error?: unknown }>({
    channelId,
    resource: "media",
    // A refusal means the list is out of date, so it is reloaded after a failure too.
    fn: async (action) => {
      try {
        await request(`${channelApi(channelId)}/media/${String(item.id)}/${action}`, { method: "POST",
          // The deletion that is shown: a medium deleted again since then needs a new confirmation.
          body: action === "purge" ? { trashed_at: item.trashed_at } : {} });
        return {};
      } catch (error) {
        return { error };
      }
    }
  });

  async function run(action: Action): Promise<void> {
    const ok = confirmLive(action === "purge" ? "delete" : "restore", action === "purge"
      ? `„${item.name}“ endgültig löschen? Das lässt sich nicht rückgängig machen.` : undefined);
    if (ok !== true && !(await ok)) return;
    const result = await write.run(action, true);
    if (!result) return;
    if (result.error !== undefined) {
      toast(displayError(result.error), "error");
      return;
    }
    onGone();
    if (action === "purge") onPurged();
    else toast("Medium zurückgeholt.");
  }

  const url = `${channelApi(channelId)}/changes/media/${String(item.id)}`;
  const length = effectiveDurationMs(item);
  const duration = length ? ` · ${mediaSeconds(length)}` : "";
  return <li className="media-trash-item" data-kind={item.kind}>
    {item.kind === "video" ? <VideoPreview url={url} volume={item.volume} />
      : item.kind === "image" ? <img loading="lazy" src={url} className="media-preview" alt={item.name} />
        : <AudioPreview url={url} />}
    <h3 id={itemHeadingId(item.id)} tabIndex={-1} title={item.name}>{item.name}</h3>
    <p className="media-trash-meta">
      <span><span className="media-kind">{mediaKindLabels[item.kind] ?? "Medium"}</span><span>{mediaSize(item.bytes)}{duration}</span></span>
      <span>Gelöscht von: {actorText(item.actor)}</span>
      <span>{remainingText(item.expires_at - loadedAt)}</span>
    </p>
    <div className="media-trash-actions">
      <button type="button" className="cl-link" disabled={write.isPending} aria-label={`Zurückholen: ${item.name}`}
        onClick={() => { void run("restore"); }}>Zurückholen</button>
      {canPurge && <button type="button" className="cl-link danger" disabled={write.isPending}
        aria-label={`Endgültig löschen: ${item.name}`} onClick={() => { void run("purge"); }}>Endgültig löschen</button>}
    </div>
  </li>;
}

function actorText(actor: ChangeActor): string {
  if (actor.kind === "user") return [actor.login, actor.role && roleLabels[actor.role]].filter(Boolean).join(" · ");
  if (actor.kind === "admin_token") return "Admin-Zugang (ohne Konto)";
  return actor.kind === "system" ? "Alertwerk" : "Unbekannt (während eines Rückfalls)";
}

function remainingText(ms: number): string {
  if (ms < DAY_MS) return "Noch weniger als 1 Tag";
  const days = Math.ceil(ms / DAY_MS);
  return `Noch ${String(days)} ${days === 1 ? "Tag" : "Tage"}`;
}

function channelApi(channelId: string): string {
  return `/api/c/${encodeURIComponent(channelId)}`;
}
