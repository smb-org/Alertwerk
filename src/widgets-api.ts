import type { ChangesCaller, ChatSlots } from "./changes-api";
import { channelRequest } from "./channel-request";
import { WIDGET_REQUEST_BYTES } from "./channel/constants";
import { apiError, readApiJson } from "./channel/helpers";
import { widgetKindInfo } from "./shared/widgets";

/** What these routes need of the `ChannelObject`. */
export interface WidgetsChannel {
  fetch(request: Request): Promise<Response>;
  chatRuleState(): Promise<{ enabled: boolean; revision: number }>;
}

/**
 * The routes of a channel for widgets, or null for any other path. Every role of a channel may use them. Call it behind the
 * checks of origin and content type that every write passes.
 */
export async function handleWidgetsApi(request: Request, env: Env, channel: WidgetsChannel, channelId: string, path: string,
  caller: ChangesCaller): Promise<Response | null> {
  if (path === "/widgets" && request.method === "POST") {
    const parsed = await readApiJson(request, WIDGET_REQUEST_BYTES);
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    const create = (): Promise<Response> => channel.fetch(channelRequest(path, request, { json: parsed.value, actor: caller.actor }));
    // A copy names no kind and needs no slot: of a kind that reads the chat there is only one.
    const { kind } = parsed.value;
    const needsChat = typeof kind === "string" && widgetKindInfo(kind)?.needsChat === true;
    // Also if the channel already needs the chat for a rule: one that came with an import can still wait for its slot.
    if (!needsChat) return create();
    return createWithChatSlot(env.DIRECTORY.getByName("directory"), channel, channelId, create);
  }
  const widget = path.match(/^\/widgets\/[1-9][0-9]*$/u);
  const live = path.match(/^\/widgets\/[1-9][0-9]*\/(?:show|hide)$/u);
  if (path === "/widgets" && request.method === "GET" ||
      widget && (request.method === "PUT" || request.method === "DELETE") ||
      live && request.method === "POST") {
    return channel.fetch(channelRequest(path, request, { actor: caller.actor }));
  }
  return null;
}

/**
 * Creates a widget that reads the chat. The slot is reserved before, so that of two channels that ask for the last one, one
 * is refused and has nothing to take back. A channel that already has a slot needs no second one, and keeps it if this fails.
 * One that is only invited gets its widget without a slot, and asks for one once it is active. One whose authorization at
 * Twitch was withdrawn is still active for the directory: it can take a slot here, as it can with a rule.
 */
async function createWithChatSlot(slots: ChatSlots, channel: WidgetsChannel, channelId: string,
  create: () => Promise<Response>): Promise<Response> {
  const reservationId = crypto.randomUUID();
  // If this fails, the reservation runs out by itself.
  const cancel = (): Promise<boolean> => slots.cancelChatSlotReservation(channelId, reservationId).catch(() => false);
  let isReserved: boolean;
  try {
    isReserved = await slots.reserveChatSlot(channelId, reservationId);
    if (!isReserved && await slots.chatSlotState(channelId) !== "inactive") return apiError("chat_capacity", 409);
  } catch {
    // The directory can have reserved the slot before the call failed.
    await cancel();
    return apiError("authorization_unavailable", 503);
  }
  if (!isReserved) return create();
  let isCommitted = false;
  try {
    const response = await create();
    if (response.ok) {
      try {
        const { enabled, revision } = await channel.chatRuleState();
        isCommitted = enabled && await slots.commitChatSlotReservation(channelId, reservationId, revision);
      } catch { /* The widget is there. The reconciliation of the channel asks for the slot itself. */ }
    }
    return response;
  } finally {
    if (!isCommitted) await cancel();
  }
}
