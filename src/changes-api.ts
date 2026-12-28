import { channelRequest } from "./channel-request";
import type { ApplyRestoreInput } from "./channel/changes/apply";
import { readApiJson } from "./channel/helpers";
import { serveMedia } from "./media";
import { RESTORE_REQUEST_BYTES, type ChangeActor, type ChangeActorRole, type ChatSlotState } from "./shared/changes";

/** What these routes need of the `ChannelObject`. */
export interface ChangesChannel {
  fetch(request: Request): Promise<Response>;
  trashedMediaKey(mediaId: number): Promise<string | null>;
  planRestore(request: unknown, chat: ChatSlotState): Promise<{ status: number; json: string; usesChatSlot: boolean }>;
  applyRestore(input: ApplyRestoreInput): Promise<{ status: number; json: string }>;
  chatRuleState(): Promise<{ enabled: boolean; revision: number }>;
  confirmRestoredChatRules(operationId: string): Promise<string | null>;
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
    let chat: ChatSlotState;
    try { chat = await env.DIRECTORY.getByName("directory").chatSlotState(channelId); }
    catch { return failure("authorization_unavailable", 503); }
    return answered(await channel.planRestore(parsed.value, chat));
  }

  if (path === "/changes/restore" && request.method === "POST") {
    const parsed = await readApiJson(request, RESTORE_REQUEST_BYTES);
    if (!parsed.ok) return failure(parsed.error, parsed.status);
    const { plan_id: planId, ...restore } = parsed.value;
    if (typeof planId !== "string") return failure("invalid_restore_request", 400);
    return applyWithChatSlot(env.DIRECTORY.getByName("directory"), channel, channelId, { request: restore, planId,
      operationId: crypto.randomUUID(), session: { uid: caller.actor.id ?? "", epoch: caller.epoch }, actor: caller.actor });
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

/** What a restore, or a new widget, needs of the `DirectoryObject`. */
export interface ChatSlots {
  chatSlotState(channelId: string): Promise<ChatSlotState>;
  reserveChatSlot(channelId: string, reservationId: string): Promise<boolean>;
  commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
  cancelChatSlotReservation(channelId: string, reservationId: string): Promise<boolean>;
}

/**
 * Applies a restore. If it brings back a rule for chat, a slot is reserved before, committed after, and only then are the
 * rules switched on. A committed slot is reserved, too: the reconciliation may be giving it away right now. Wherever this
 * stops, no rule that was not on with a slot before is on without one, and the alarm of the channel finishes the rest.
 */
async function applyWithChatSlot(slots: ChatSlots, channel: ChangesChannel, channelId: string,
  input: Omit<ApplyRestoreInput, "chat" | "slotReserved">): Promise<Response> {
  const { operationId } = input;
  let mustRelease = false;
  try {
    let slotReserved = false;
    let chat: ChatSlotState;
    try { chat = await slots.chatSlotState(channelId); } catch { return failure("authorization_unavailable", 503); }
    if ((chat === "committed" || chat === "available") && (await channel.planRestore(input.request, chat)).usesChatSlot) {
      mustRelease = true;
      try {
        slotReserved = await slots.reserveChatSlot(channelId, operationId);
        // Taken by another channel since. The plan is a different one then, and the user gets to see it.
        if (!slotReserved) chat = await slots.chatSlotState(channelId) === "inactive" ? "inactive" : "full";
      } catch { return failure("authorization_unavailable", 503); }
    }
    const answer = await channel.applyRestore({ ...input, chat, slotReserved });
    if (answer.status !== 200 || !slotReserved) return answered(answer);
    // From here on the restore is kept. If something fails, the reservation holds the slot until the alarm sees to it.
    mustRelease = false;
    try {
      const { enabled, revision } = await channel.chatRuleState();
      if (!enabled || !await slots.commitChatSlotReservation(channelId, operationId, revision)) {
        mustRelease = true;
        return answered(answer);
      }
      const confirmed = await channel.confirmRestoredChatRules(operationId);
      return answered({ status: 200, json: confirmed ?? answer.json });
    } catch { return answered(answer); }
  } finally {
    // If this fails, the reservation runs out by itself.
    if (mustRelease) await slots.cancelChatSlotReservation(channelId, operationId).catch(() => false);
  }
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
