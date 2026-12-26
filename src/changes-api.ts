import { channelRequest } from "./channel-request";
import type { ApplyRestoreInput } from "./channel/changes/apply";
import { readApiJson } from "./channel/helpers";
import { serveMedia } from "./media";
import { RESTORE_REQUEST_BYTES, type ChangeActor, type ChangeActorRole, type ChatSlotState } from "./shared/changes";

/** What these routes need of the `ChannelObject`. */
export interface ChangesChannel {
  fetch(request: Request): Promise<Response>;
  trashedMediaKey(mediaId: number): Promise<string | null>;
  planRestore(request: unknown, chat: ChatSlotState): Promise<{ status: number; json: string }>;
  applyRestore(input: ApplyRestoreInput): Promise<{ status: number; json: string }>;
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
export async function handleChangesApi(request: Request, env: Env, channel: ChangesChannel, channelId: string, path: string,
  caller: ChangesCaller): Promise<Response | null> {
  if (path === "/media/trash" && request.method === "GET") return channel.fetch(channelRequest(path, request));

  const entry = path.match(/^\/changes\/[1-9][0-9]*$/u);
  if ((path === "/changes" || entry) && request.method === "GET") {
    return channel.fetch(channelRequest(`${path}${new URL(request.url).search}`, request));
  }

  if (path === "/changes/restore/plan" && request.method === "POST") {
    const parsed = await readApiJson(request, RESTORE_REQUEST_BYTES);
    if (!parsed.ok) return failure(parsed.error, parsed.status);
    const chat = await env.DIRECTORY.getByName("directory").chatSlotState(channelId);
    return answered(await channel.planRestore(parsed.value, chat));
  }

  if (path === "/changes/restore" && request.method === "POST") {
    const parsed = await readApiJson(request, RESTORE_REQUEST_BYTES);
    if (!parsed.ok) return failure(parsed.error, parsed.status);
    const { plan_id: planId, ...restore } = parsed.value;
    if (typeof planId !== "string") return failure("invalid_restore_request", 400);
    let chat: ChatSlotState;
    try { chat = await env.DIRECTORY.getByName("directory").chatSlotState(channelId); }
    catch { return failure("authorization_unavailable", 503); }
    return answered(await channel.applyRestore({ request: restore, planId, chat, operationId: crypto.randomUUID(),
      session: { uid: caller.actor.id ?? "", epoch: caller.epoch }, actor: caller.actor }));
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

function answered({ status, json }: { status: number; json: string }): Response {
  return new Response(json, { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

function failure(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}
