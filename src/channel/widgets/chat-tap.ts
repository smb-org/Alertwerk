import { getChatBadgeRoles } from "../../events";
import {
  defaultHotWordsSettings, HOT_WORDS_FILLERS, HOT_WORDS_TIMING, matchesHotWordBlockTerms, parseHotWordsCommand, pickHotWord,
  type HotWordsSettings
} from "../../shared/hot-words";
import { CHAT_EVENT_TYPE } from "../changes/chat-activation";
import { getEventActor, isRecord } from "../helpers";
import type { EventActor } from "../types";
import type { WidgetContext } from "./context";
import { countWord, type HotWordsRound } from "./hot-words-round";
import { announceSwitch, runningRound, writeHidden, writeShown, type RunningRound } from "./live";
import { decodeWidgetSettings } from "./store";

/**
 * Before the id of a message in `seen_id`, for a command that was obeyed. Only this file reads and writes these rows: the
 * rules have their own for the same message.
 */
const COMMAND_SEEN_PREFIX = "w:";
/** An exclamation mark in every form that `parseHotWordsCommand` reads as one. */
const COMMAND_MARK = /[!\uFE15\uFE57\uFF01]/u;

type WidgetTiming = Pick<typeof HOT_WORDS_TIMING, "toggleLockMs">;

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
  /** When a command last showed or hid the widget, 0 for never. Not part of the round: it has to outlive it. */
  lastToggleAt: number;
  timing: WidgetTiming;
}

export function createWidgetRuntime(timing: WidgetTiming = HOT_WORDS_TIMING): WidgetRuntime {
  return { owner: null, round: null, loaded: false, unsavedSince: null, filter: null, lastToggleAt: 0, timing };
}

export interface ChatTapContext extends WidgetContext {
  channelId(): string | null;
  /** Reads the database. */
  isBlocked(actor: EventActor): boolean;
  /** Has the next alarm planned, because the time to hide a widget has changed. */
  wake(): void;
}

/**
 * Hears every chat message before the rules do, and must leave no trace for them: no call of `chatSpamGuard`,
 * `trackChatMessage`, `consumeChatActionCapacity` or `rememberChatDelivery`, no change of the event, no network. The caller
 * catches errors. Only a command needs care if it is delivered twice: a person counts once for each word.
 */
export function tapChat(ctx: ChatTapContext, event: Record<string, unknown>, messageId: string, now: number): void {
  const command = readCommand(event);
  if (command) {
    obeyCommand(ctx, command, event, messageId, now);
    return;
  }
  const running = runningRound(ctx);
  if (running) countMessage(ctx, running, event, now);
}

function readCommand({ message }: Record<string, unknown>): "toggle" | "stop" | null {
  if (!isRecord(message) || typeof message.text !== "string" || !COMMAND_MARK.test(message.text)) return null;
  return parseHotWordsCommand(message.text);
}

/**
 * A command that is refused or locked writes nothing. One that is obeyed is remembered in the transaction that switches, so
 * that it works exactly once: also after a restart, and also if the rules fail afterwards. That includes a stop with nothing
 * to hide, which would otherwise end a later round if it is delivered again.
 */
function obeyCommand(ctx: ChatTapContext, command: "toggle" | "stop", event: Record<string, unknown>, messageId: string,
  now: number): void {
  const widget = ctx.sql.exec<{ id: number; settings: string; shown_at: number | null; hide_at: number | null }>(
    `SELECT widget.id, widget.settings, live.shown_at, live.hide_at
     FROM widget LEFT JOIN widget_live AS live ON live.widget_id = widget.id
     WHERE widget.kind = 'hot_words' ORDER BY widget.id LIMIT 1`).toArray()[0];
  if (!widget || !mayOperate(ctx, event, settingsOf(widget.settings).operators)) return;
  const { lastToggleAt, timing } = ctx.runtime;
  // Showing in any way locks through `shown_at`, also after a restart. That a command hid the widget is only in memory.
  if (command === "toggle" && now - Math.max(widget.shown_at ?? 0, lastToggleAt) < timing.toggleLockMs) return;
  const seenId = COMMAND_SEEN_PREFIX + messageId;
  if (ctx.sql.exec("SELECT 1 FROM seen_id WHERE message_id = ?", seenId).toArray().length > 0) return;

  // The pages have already hidden one that is overdue, even if the alarm is late.
  const isShown = widget.hide_at !== null && widget.hide_at > now;
  let hasSwitched = false as boolean;
  ctx.transaction(() => {
    if (command === "toggle" && !isShown) {
      hasSwitched = writeShown(ctx, widget.id, now).ok;
      if (!hasSwitched) return;
    } else hasSwitched = writeHidden(ctx, widget.id);
    ctx.sql.exec("INSERT INTO seen_id (message_id, seen_at, arrival_seq) VALUES (?, ?, 0)", seenId, now);
  });
  if (!hasSwitched) return;
  ctx.runtime.lastToggleAt = now;
  ctx.wake();
  announceSwitch(ctx, widget.id);
}

function mayOperate(ctx: ChatTapContext, event: Record<string, unknown>, operators: HotWordsSettings["operators"]): boolean {
  const writer = writerOf(ctx, event);
  return writer !== null && (writer.isBroadcaster || operators === "mods" && getChatBadgeRoles(event).includes("mod"));
}

/** Null if the message names nobody, or comes from another channel of a shared chat. */
function writerOf(ctx: ChatTapContext, event: Record<string, unknown>):
  { id: string; actor: EventActor; isBroadcaster: boolean } | null {
  const { source_broadcaster_user_id: source } = event;
  const actor = getEventActor(event, CHAT_EVENT_TYPE);
  const channelId = ctx.channelId();
  if (!actor.id || (source && source !== channelId)) return null;
  return { id: actor.id, actor, isBroadcaster: actor.id === channelId };
}

/**
 * The order matters: the blocklist is only asked for a message that would count, and `countWord` notes votes that are lost, so
 * nobody blocked may get there.
 */
function countMessage(ctx: ChatTapContext, { round, settings }: RunningRound, event: Record<string, unknown>, now: number): void {
  const { message } = event;
  if (!isRecord(message) || typeof message.text !== "string" || !Array.isArray(message.fragments)) return;
  const writer = writerOf(ctx, event);
  if (!writer || writer.isBroadcaster) return;
  const { id, actor } = writer;
  const { fillers, ignoredLogins } = filterOf(ctx.runtime, settings);
  if (actor.login && ignoredLogins.has(actor.login.toLowerCase())) return;

  const pick = pickHotWord({ text: message.text, fragments: message.fragments }, fillers);
  if (!pick || matchesHotWordBlockTerms(pick.label, ctx.blockTerms())) return;
  if (round.persons[id]?.includes(pick.key) || ctx.isBlocked(actor)) return;
  const wasCapped = round.capped;
  if (countWord(round, id, pick, now) || round.capped !== wasCapped) ctx.runtime.unsavedSince ??= now;
}

function filterOf(runtime: WidgetRuntime, text: string): NonNullable<WidgetRuntime["filter"]> {
  if (runtime.filter?.settings === text) return runtime.filter;
  const settings = settingsOf(text);
  runtime.filter = { settings: text, fillers: new Set([...HOT_WORDS_FILLERS, ...settings.extra_fillers]),
    ignoredLogins: new Set(settings.ignored_logins) };
  return runtime.filter;
}

/** Checked on every way into the database. Should something be missing all the same, the chat still works. */
function settingsOf(text: string): HotWordsSettings {
  return { ...defaultHotWordsSettings(), ...decodeWidgetSettings(text)?.settings };
}
