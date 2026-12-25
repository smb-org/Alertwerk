import { channelRequest } from "./channel-request";
import { serveMedia } from "./media";
import type { ChangeActor, ChangeActorRole } from "./shared/changes";

/** What these routes need of the `ChannelObject`. */
export interface ChangesChannel {
  fetch(request: Request): Promise<Response>;
  trashedMediaKey(mediaId: number): Promise<string | null>;
}

/** Who asks, as the Worker checked it at the start of the request. */
export interface ChangesCaller {
  role: ChangeActorRole;
  actor: ChangeActor;
  epoch: number;
}

/**
 * The routes of a channel for the history and the trash, or null for any other path. Call it behind the checks of origin
 * and content type that every write passes. Writes are checked a second time by the `ChannelObject`.
 */
export async function handleChangesApi(request: Request, env: Env, channel: ChangesChannel, path: string,
  caller: ChangesCaller): Promise<Response | null> {
  if (path === "/media/trash" && request.method === "GET") return channel.fetch(channelRequest(path, request));

  const entry = path.match(/^\/changes\/[1-9][0-9]*$/u);
  if ((path === "/changes" || entry) && request.method === "GET") {
    return channel.fetch(channelRequest(`${path}${new URL(request.url).search}`, request));
  }

  const preview = path.match(/^\/changes\/media\/([1-9][0-9]*)$/u);
  if (preview && request.method === "GET") return previewTrashed(request, env, channel, Number(preview[1]));

  const action = path.match(/^\/media\/[1-9][0-9]*\/(restore|purge)$/u);
  if (action && request.method === "POST") {
    // Only the owner and super admins empty the trash.
    if (action[1] === "purge" && caller.role === "manager") return failure("forbidden", 403);
    return channel.fetch(channelRequest(path, request, { actor: caller.actor, sessionEpoch: caller.epoch }));
  }
  return null;
}

/** The file of a medium in the trash, for the session that asks; no overlay link reaches it, and nothing may keep it. */
async function previewTrashed(request: Request, env: Env, channel: ChangesChannel, mediaId: number): Promise<Response> {
  const key = await channel.trashedMediaKey(mediaId);
  if (key === null) return failure("media_not_in_trash", 404);
  const served = await serveMedia(request, env, key);
  const headers = new Headers(served.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(served.body, { status: served.status, headers });
}

function failure(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}
