import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ChangeActor, TrashedMedia } from "../../shared/changes";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { roleLabels } from "../labels";
import { toast } from "../shell/toast";
import { AudioPreview, mediaKindLabels, mediaSeconds, mediaSize, VideoPreview } from "./MediaPreview";

const DAY_MS = 24 * 60 * 60 * 1000;
export const trashHeadingId = "media-trash-heading";

type Action = "restore" | "purge";

/** The media that were deleted and can still be brought back. Shown only while there is one. */
export function MediaTrash({ channelId, canPurge, active, onPurged }:
  { channelId: string; canPurge: boolean; active: boolean; onPurged: () => void }) {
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
  return <section className="card media-trash" data-media-trash aria-labelledby={trashHeadingId}>
    <div className="card-head"><h2 id={trashHeadingId} tabIndex={-1}>Papierkorb</h2></div>
    {media ? <>
      <p className="media-trash-intro">Gelöschte Medien bleiben 30 Tage hier und zählen so lange zur Belegung.</p>
      <ul className="media-trash-list">
        {media.map((item) => <TrashItem key={item.id} item={item} loadedAt={trash.dataUpdatedAt} channelId={channelId} canPurge={canPurge} onPurged={onPurged} />)}
      </ul>
    </> : <p className="media-empty">Der Papierkorb konnte nicht geladen werden. {" "}
      <button type="button" className="btn-small" onClick={() => { void refetch(); }}>Erneut laden</button></p>}
  </section>;
}

/** `loadedAt`: when the list arrived, the moment the time left is counted from. */
function TrashItem({ item, loadedAt, channelId, canPurge, onPurged }:
  { item: TrashedMedia; loadedAt: number; channelId: string; canPurge: boolean; onPurged: () => void }) {
  const write = useWrite<Action, { error?: unknown }>({
    channelId,
    resource: "media",
    // A refusal means the list is out of date, so it is reloaded after a failure too.
    fn: async (action) => {
      try {
        await request(`${channelApi(channelId)}/media/${String(item.id)}/${action}`, { method: "POST", body: {} });
        return {};
      } catch (error) {
        return { error };
      }
    }
  });

  async function run(action: Action): Promise<void> {
    if (action === "purge" &&
        !window.confirm(`„${item.name}“ endgültig löschen? Das lässt sich nicht rückgängig machen.`)) return;
    const result = await write.run(action);
    if (!result) return;
    if (result.error !== undefined) toast(displayError(result.error), "error");
    else if (action === "purge") onPurged();
    else toast("Medium zurückgeholt.");
  }

  const url = `${channelApi(channelId)}/changes/media/${String(item.id)}`;
  const duration = item.duration_ms ? ` · ${mediaSeconds(item.duration_ms)}` : "";
  return <li className="media-trash-item" data-kind={item.kind}>
    {item.kind === "video" ? <VideoPreview url={url} />
      : item.kind === "image" ? <img loading="lazy" src={url} className="media-preview" alt={item.name} />
        : <AudioPreview url={url} />}
    <h3 title={item.name}>{item.name}</h3>
    <p className="media-meta muted">
      <span className="media-kind">{mediaKindLabels[item.kind] ?? "Medium"}</span>
      <span>{mediaSize(item.bytes)}{duration}</span>
    </p>
    <p className="muted">Gelöscht von: {actorText(item.actor)}</p>
    <p className="muted">{remainingText(item.expires_at - loadedAt)}</p>
    <div className="media-trash-actions">
      <button type="button" className="btn-small" disabled={write.isPending} aria-label={`Zurückholen: ${item.name}`}
        onClick={() => { void run("restore"); }}>Zurückholen</button>
      {canPurge && <button type="button" className="btn-small danger" disabled={write.isPending}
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
