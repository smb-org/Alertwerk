import {
  defaultHotWordsSettings, HOT_WORDS_FILLERS, matchesHotWordBlockTerms, pickHotWord, type HotWordsSettings
} from "../../shared/hot-words";
import { CHAT_EVENT_TYPE } from "../changes/chat-activation";
import { getEventActor, isRecord } from "../helpers";
import type { EventActor } from "../types";
import type { WidgetContext } from "./context";
import { countWord, type HotWordsRound } from "./hot-words-round";
import { runningRound, type RunningRound } from "./live";
import { decodeWidgetSettings } from "./store";

/**
 * What the object keeps in memory of the round that runs. `round` belongs to exactly one showing, `owner`, and is only to be
 * trusted after `runningRound` or `roundInMemory` (`live.ts`) has compared that with the database.
 */
export interface WidgetRuntime {
  owner: { widget_id: number; record_id: string; shown_at: number } | null;
  round: HotWordsRound | null;
  /** Whether the database was asked for a running round. If there was none, only a showing can change that. */
  loaded: boolean;
  /** When the first change was made that `widget_live.data` does not have yet; null if it has them all. */
  unsavedSince: number | null;
  /** Made of the settings with this text. */
  filter: { settings: string; fillers: ReadonlySet<string>; ignoredLogins: ReadonlySet<string> } | null;
}

export function createWidgetRuntime(): WidgetRuntime {
  return { owner: null, round: null, loaded: false, unsavedSince: null, filter: null };
}

export interface ChatTapContext extends WidgetContext {
  channelId(): string | null;
  /** Reads the database. */
  isBlocked(actor: EventActor): boolean;
}

/**
 * Hears every chat message before the rules do, and must leave no trace for them: no call of `chatSpamGuard`,
 * `trackChatMessage`, `consumeChatActionCapacity` or `rememberChatDelivery`, no change of the event, no network. The caller
 * catches errors. A message that is delivered twice needs no care: a person counts once for each word.
 */
export function tapChat(ctx: ChatTapContext, event: Record<string, unknown>, _messageId: string, now: number): void {
  // `!hotwords` belongs here, before the question for a round: it has to work without one.
  const running = runningRound(ctx);
  if (running) countMessage(ctx, running, event, now);
}

/**
 * The order matters: the blocklist is only asked for a message that would count, and `countWord` notes votes that are lost, so
 * nobody blocked may get there.
 */
function countMessage(ctx: ChatTapContext, { round, settings }: RunningRound, event: Record<string, unknown>, now: number): void {
  const { message, source_broadcaster_user_id: source } = event;
  if (!isRecord(message) || typeof message.text !== "string" || !Array.isArray(message.fragments)) return;
  const actor = getEventActor(event, CHAT_EVENT_TYPE);
  const channelId = ctx.channelId();
  if (!actor.id || actor.id === channelId || (source && source !== channelId)) return;
  const { fillers, ignoredLogins } = filterOf(ctx.runtime, settings);
  if (actor.login && ignoredLogins.has(actor.login.toLowerCase())) return;

  const pick = pickHotWord({ text: message.text, fragments: message.fragments }, fillers);
  if (!pick || matchesHotWordBlockTerms(pick.label, ctx.blockTerms())) return;
  if (round.persons[actor.id]?.includes(pick.key) || ctx.isBlocked(actor)) return;
  const wasCapped = round.capped;
  if (countWord(round, actor.id, pick, now) || round.capped !== wasCapped) ctx.runtime.unsavedSince ??= now;
}

function filterOf(runtime: WidgetRuntime, text: string): NonNullable<WidgetRuntime["filter"]> {
  if (runtime.filter?.settings === text) return runtime.filter;
  // Checked on every way into the database. Should something be missing all the same, chat still counts.
  const settings: HotWordsSettings = { ...defaultHotWordsSettings(), ...decodeWidgetSettings(text)?.settings };
  runtime.filter = { settings: text, fillers: new Set([...HOT_WORDS_FILLERS, ...settings.extra_fillers]),
    ignoredLogins: new Set(settings.ignored_logins) };
  return runtime.filter;
}
