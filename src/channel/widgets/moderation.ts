import type { ChatModerationType } from "../../twitch";
import { noteChange, type WidgetRuntime } from "./chat-tap";
import type { WidgetContext } from "./context";
import { withdrawPerson, withdrawVote } from "./hot-words-round";
import { runningRound } from "./live";

/** How many deleted messages and how many persons with a timeout are remembered. */
const REMEMBERED = 200;

/**
 * Takes out of the round what moderators took out of the chat: the vote of a deleted message, or everything of a person after a
 * timeout or a ban. As for `tapChat`: no network, no trace for the rules, and the caller catches errors. Without a round nothing
 * happens, and what was removed before it began is nothing to it. `sentAt` is the time stamp of Twitch.
 *
 * Twitch promises no order, so the round remembers for a while what was removed; see `wasRemoved`. Votes have no time: if the
 * first notice of a timeout comes when the person already writes again, the newer votes go as well. The person can vote again.
 */
export function moderateChat(ctx: WidgetContext, type: ChatModerationType, event: Record<string, unknown>, sentAt: number,
  now: number): void {
  const { target_user_id: userId, message_id: messageId } = event;
  if (typeof userId !== "string" || !userId) return;
  const running = runningRound(ctx, now);
  if (!running || sentAt < running.shownAt) return;
  const { deletedMessages, timeouts } = ctx.runtime;
  if (type === "channel.chat.message_delete") {
    if (typeof messageId !== "string" || !messageId) return;
    deletedMessages.add(messageId);
    forgetOldest(deletedMessages);
    if (withdrawVote(running.round, userId, messageId)) noteChange(ctx, now);
    return;
  }
  // Delivered again, or older than one that is known: what the person has now is newer.
  if (sentAt <= (timeouts.get(userId) ?? -Infinity)) return;
  timeouts.delete(userId);
  timeouts.set(userId, sentAt);
  forgetOldest(timeouts);
  if (withdrawPerson(running.round, userId)) noteChange(ctx, now);
}

/** Whether a message that only comes now is gone from the chat: it was deleted, or written before the last timeout. */
export function wasRemoved({ deletedMessages, timeouts }: WidgetRuntime, userId: string, messageId: string,
  sentAt: number | null): boolean {
  return deletedMessages.has(messageId) || (sentAt !== null && sentAt <= (timeouts.get(userId) ?? -Infinity));
}

function forgetOldest(remembered: Set<string> | Map<string, number>): void {
  for (const key of remembered.keys()) {
    if (remembered.size <= REMEMBERED) return;
    remembered.delete(key);
  }
}
