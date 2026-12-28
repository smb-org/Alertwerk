import { widgetKindInfo, type WidgetChatState } from "../../shared/widgets";
import { CHAT_EVENT_TYPE } from "../changes/chat-activation";
import { isRecord, parseJson } from "../helpers";

/** What the channel has stored about its subscriptions. */
export interface ChatStateContext {
  sql: SqlStorage;
  readKv(key: string): string | null;
  isActivated(): boolean;
  /** How the last reconciliation ended. `chatSlotMissing` says that it found no free slot for the chat. */
  syncStatus(): Record<string, unknown>;
  /** The types whose subscription is active at Twitch. */
  enabledTypes(): string[];
}

/**
 * Whether a widget of this kind hears the chat, and why not. The first case that applies counts. The directory is never
 * asked: „no slot“ would turn into „error“ as soon as another channel gives its slot back, and nothing here would try again.
 */
export function widgetChatState(ctx: ChatStateContext, kind: string): WidgetChatState {
  if (widgetKindInfo(kind)?.needsChat !== true) return "not_needed";
  const { status, chatSlotMissing } = ctx.syncStatus();
  if (!ctx.isActivated() || status === "reauthorize") return "unauthorized";
  if (status === "skipped_local") return "local";
  if (ctx.enabledTypes().includes(CHAT_EVENT_TYPE)) return "ok";
  if (isRecord(parseJson(ctx.readKv("eventsub_reconcile_retry")))) return "pending";
  return chatSlotMissing === true ? "no_slot" : "error";
}

/** Whether a widget may be shown in this state. Hiding is always possible. */
export function chatAllowsShow(state: WidgetChatState): boolean {
  return state === "not_needed" || state === "local" || state === "ok";
}
