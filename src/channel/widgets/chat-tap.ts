import { getChatBadgeRoles } from "../../events";
import {
  defaultHotWordsSettings, HOT_WORDS_FILLERS, HOT_WORDS_TIMING, matchesHotWordBlockTerms, parseHotWordsCommand, pickHotWord,
  pickHotWordAnswer, type HotWordsCommand, type HotWordsSettings, type SevenTvEmote
} from "../../shared/hot-words";
import { CHAT_EVENT_TYPE } from "../changes/chat-activation";
import { getEventActor, isRecord } from "../helpers";
import type { EventActor } from "../types";
import type { WidgetContext } from "./context";
import { countWord, hasCounted, isRemoved, parseRound, removeWord, type HotWordsRound } from "./hot-words-round";
import {
  announceSwitch, roundInMemory, runningRound, sendWidgetData, writeHidden, writeShown, writeWidgetLiveData, type RunningRound
} from "./live";
import { wasRemoved } from "./moderation";
import { sevenTvEmote } from "./seventv";
import { placedOverlays, shownOverlays } from "./scenes";
import { decodeWidgetSettings } from "./store";

/**
 * Before the id of a message in `seen_id`, for a command that was obeyed. Only this file reads and writes these rows: the
 * rules have their own for the same message.
 */
const COMMAND_SEEN_PREFIX = "w:";
/** An exclamation mark in every form that `parseHotWordsCommand` reads as one. */
const COMMAND_MARK = /[!\uFE15\uFE57\uFF01]/u;

export type WidgetTiming = typeof HOT_WORDS_TIMING;

/**
 * What the object keeps in memory of the round that runs. `round` belongs to exactly one showing, `owner`, and is only to be
 * trusted after `runningRound` or `roundInMemory` (`live.ts`) has compared that with the database.
 */
export interface WidgetRuntime {
  owner: { widget_id: number; record_id: string; shown_at: number } | null;
  round: HotWordsRound | null;
  /** Whether the database was asked for a running round. If there was none, only a showing can change that. */
  loaded: boolean;
  /** When the first change was made that `widget_live.data` does not have yet, or saving last failed; null if it has them all. */
  unsavedSince: number | null;
  /** Whether something was counted since the pages were last looked after. */
  isUnsent: boolean;
  /** When the timer last looked after the pages, also if there was nothing to send. Not part of the round. */
  lastSentAt: number;
  /** The latest time from which a widget was shown in a scene, so that the next one is later. Not part of the round. */
  lastSince: number;
  /** What every open page of a scene shows of each widget, by the key of the scene: its view as a text. Without an entry nobody knows. */
  lastSent: Map<string, Map<number, string>>;
  /** Set exactly while something is unsent or unsaved. */
  timer: ReturnType<typeof setTimeout> | null;
  /** Made of the settings with this text. */
  filter: { settings: string; fillers: ReadonlySet<string>; ignoredLogins: ReadonlySet<string> } | null;
  /** The ids of messages that were deleted since the round began. Like `timeouts` only the latest, and never stored: `moderation.ts`. */
  deletedMessages: Set<string>;
  /** When each person last had a timeout or a ban since the round began, by the time stamp of Twitch. */
  timeouts: Map<string, number>;
  /** When a command last showed or hid the widget, 0 for never. Not part of the round: it has to outlive it. */
  lastToggleAt: number;
  /** The emotes of 7TV by their name, null to read them again. Like the time of the last attempt not part of the round: `seventv.ts`. */
  sevenTv: ReadonlyMap<string, SevenTvEmote> | null;
  sevenTvTriedAt: number;
  /** To be replaced, never changed: it can be the constant that all channels share. */
  timing: WidgetTiming;
}

export function createWidgetRuntime(timing: WidgetTiming = HOT_WORDS_TIMING): WidgetRuntime {
  return { owner: null, round: null, loaded: false, unsavedSince: null, isUnsent: false, lastSentAt: 0, lastSince: 0,
    lastSent: new Map(),
    timer: null, filter: null, deletedMessages: new Set(), timeouts: new Map(), lastToggleAt: 0,
    sevenTv: null, sevenTvTriedAt: 0, timing };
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
 * catches errors. Only a command needs care if it is delivered twice: a person counts once for each word, and what was
 * written before the round began does not count. `sentAt` is the time stamp of Twitch, null if there is none.
 */
export function tapChat(ctx: ChatTapContext, event: Record<string, unknown>, messageId: string, sentAt: number | null,
  now: number): void {
  const command = readCommand(ctx, event, now);
  if (command && command.type !== "remove") {
    obeySwitch(ctx, command, event, messageId, now);
    return;
  }
  const running = runningRound(ctx, now);
  if (!running || (sentAt !== null && sentAt < running.shownAt)) return;
  if (command) obeyRemoval(ctx, running, command, event, messageId, now);
  else countMessage(ctx, running, event, sentAt, now);
}

function readCommand(ctx: ChatTapContext, { message }: Record<string, unknown>, now: number): HotWordsCommand | null {
  if (!isRecord(message) || typeof message.text !== "string" || !COMMAND_MARK.test(message.text)) return null;
  return parseHotWordsCommand({ text: message.text, fragments: Array.isArray(message.fragments) ? message.fragments : [] },
    (name) => sevenTvEmote(ctx, name), () => Object.values(runningRound(ctx, now)?.round.words ?? {}));
}

/**
 * A command that is refused or locked writes nothing. One that is obeyed is remembered in the transaction that switches, so
 * that it works exactly once: also after a restart, and also if the rules fail afterwards. That includes a stop with nothing
 * to hide, which would otherwise end a later round if it is delivered again.
 */
function obeySwitch(ctx: ChatTapContext, command: Exclude<HotWordsCommand, { type: "remove" }>, event: Record<string, unknown>,
  messageId: string, now: number): void {
  // Not `readWidgets`: anybody in the chat gets here, and the data of a round can be large.
  const widget = ctx.sql.exec<{ id: number; settings: string; last_shown_at: number | null }>(
    `SELECT widget.id, widget.settings, MAX(live.shown_at, COALESCE((SELECT MAX(shown_at) FROM widget_live_overlay AS here
       WHERE here.widget_id = widget.id AND here.run_at = live.shown_at), 0)) AS last_shown_at
     FROM widget LEFT JOIN widget_live AS live ON live.widget_id = widget.id
     WHERE widget.kind = 'hot_words' ORDER BY widget.id LIMIT 1`).toArray()[0];
  if (!widget || !mayOperate(ctx, event, settingsOf(widget.settings).operators)) return;
  // Without a place nothing is switched: `writeShown` would refuse, but a running one would still be hidden.
  if (placedOverlays(ctx, widget.id).length === 0) return;
  const { lastToggleAt, timing } = ctx.runtime;
  // Showing in any way and in any scene locks through `shown_at`, also after a restart. That a command hid the widget is only in memory.
  if (command.type !== "stop" && now - Math.max(widget.last_shown_at ?? 0, lastToggleAt) < timing.toggleLockMs) return;
  if (wasObeyed(ctx, messageId)) return;
  const answers = command.type === "answers" ? command.answers : null;
  if (answers?.some(({ label }) => matchesHotWordBlockTerms(label, ctx.blockTerms()))) return;

  // In any scene. The pages have already hidden one that is overdue, even if the alarm is late.
  const isShown = shownOverlays(ctx, widget.id, now).length > 0;
  let hasSwitched = false as boolean;
  ctx.transaction(() => {
    if (answers || command.type === "toggle" && !isShown) {
      hasSwitched = writeShown(ctx, widget.id, now, { answers }).ok;
      if (!hasSwitched) return;
    } else hasSwitched = writeHidden(ctx, widget.id) !== null;
    noteObeyed(ctx, messageId, now);
  });
  if (!hasSwitched) return;
  ctx.runtime.lastToggleAt = now;
  ctx.wake();
  // Showing met no run that goes on, so it began one; hiding ended one.
  announceSwitch(ctx, widget.id, "run");
}

/**
 * Saves the round at once, together with the note that the command was obeyed: a crash must not bring the word back. The round
 * in memory is only replaced once that has worked. The pages hear of it from the timer.
 */
function obeyRemoval(ctx: ChatTapContext, running: RunningRound, { word, typed }: Extract<HotWordsCommand, { type: "remove" }>,
  event: Record<string, unknown>, messageId: string, now: number): void {
  const { runtime } = ctx;
  if (!runtime.owner || !mayOperate(ctx, event, settingsOf(running.settings).operators) || wasObeyed(ctx, messageId)) return;
  const { widget_id, shown_at } = runtime.owner;
  const round = parseRound(running.round);
  if (!round) throw new TypeError("invalid_round");
  removeWord(round, word, typed);
  ctx.transaction(() => {
    writeWidgetLiveData(ctx, widget_id, shown_at, round, now);
    noteObeyed(ctx, messageId, now);
  });
  runtime.round = round;
  runtime.unsavedSince = null;
  runtime.isUnsent = true;
  setWidgetTimer(ctx, now);
}

function wasObeyed(ctx: ChatTapContext, messageId: string): boolean {
  return ctx.sql.exec("SELECT 1 FROM seen_id WHERE message_id = ?", COMMAND_SEEN_PREFIX + messageId).toArray().length > 0;
}

function noteObeyed(ctx: ChatTapContext, messageId: string, now: number): void {
  ctx.sql.exec("INSERT INTO seen_id (message_id, seen_at, arrival_seq) VALUES (?, ?, 0)", COMMAND_SEEN_PREFIX + messageId, now);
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
function countMessage(ctx: ChatTapContext, { round, settings }: RunningRound, event: Record<string, unknown>, sentAt: number | null,
  now: number): void {
  const { message } = event;
  if (!isRecord(message) || typeof message.text !== "string" || !Array.isArray(message.fragments)) return;
  const writer = writerOf(ctx, event);
  if (!writer || writer.isBroadcaster) return;
  const { id, actor } = writer;
  const { fillers, ignoredLogins } = filterOf(ctx.runtime, settings);
  if (actor.login && ignoredLogins.has(actor.login.toLowerCase())) return;
  // Not the id of the delivery: Twitch names a deleted message by its own.
  const messageId = typeof event.message_id === "string" ? event.message_id : "";
  if (wasRemoved(ctx.runtime, id, messageId, sentAt)) return;

  const text = { text: message.text, fragments: message.fragments };
  const seventv = (name: string): SevenTvEmote | undefined => sevenTvEmote(ctx, name);
  const pick = round.answers ? pickHotWordAnswer(text, round.answers, (answer) => !isRemoved(round, answer))
    : pickHotWord(text, fillers, seventv);
  if (!pick || matchesHotWordBlockTerms(pick.label, ctx.blockTerms())) return;
  if (isRemoved(round, pick) || hasCounted(round, id, pick.key) || ctx.isBlocked(actor)) return;
  const wasCapped = round.capped;
  if (countWord(round, id, pick, messageId) || round.capped !== wasCapped) noteChange(ctx, now);
}

/** For a round that was changed in memory. Sends and saves nothing itself: a message costs no write, however many there are. */
export function noteChange(ctx: WidgetContext, now: number): void {
  const { runtime } = ctx;
  // Then the timer is already set for both.
  if (runtime.isUnsent && runtime.unsavedSince !== null) return;
  runtime.isUnsent = true;
  runtime.unsavedSince ??= now;
  setWidgetTimer(ctx, now);
}

/**
 * Sends and saves what is due by `now`: at most one message each `sendMs`, the first one at once, and at most one write each
 * `saveMs`. Only the timer calls it. If the round is gone or its time is over, nothing happens.
 */
export function flushWidgets(ctx: WidgetContext, now: number): void {
  const { runtime } = ctx;
  const isSendDue = sendDueAt(runtime) <= now;
  const isSaveDue = saveDueAt(runtime) <= now;
  // Noted before it is tried, so that what fails is tried again after the same pause and not at once.
  if (isSendDue) runtime.lastSentAt = now;
  if (isSaveDue) runtime.unsavedSince = now;
  try {
    const running = roundInMemory(ctx, now);
    if (!running || !runtime.owner) return;
    const { widget_id, shown_at } = runtime.owner;
    if (isSaveDue) {
      writeWidgetLiveData(ctx, widget_id, shown_at, running.round, now);
      runtime.unsavedSince = null;
    }
    if (isSendDue) {
      sendWidgetData(ctx, widget_id, true);
      runtime.isUnsent = false;
    }
  } finally { setWidgetTimer(ctx, now); }
}

/** For the next thing that is due, instead of the timer before. While it is set, the object stays in memory. */
function setWidgetTimer(ctx: WidgetContext, now: number): void {
  const { runtime } = ctx;
  stopWidgetTimer(runtime);
  const dueAt = Math.min(sendDueAt(runtime), saveDueAt(runtime));
  if (dueAt === Infinity) return;
  runtime.timer = setTimeout(() => {
    runtime.timer = null;
    try { flushWidgets(ctx, Date.now()); } catch (error) {
      console.error(`widget_timer_failed: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }, Math.max(0, dueAt - now));
}

/** Only for `dropRound` (`live.ts`) and for setting another one: a round that goes on needs its timer. */
export function stopWidgetTimer(runtime: WidgetRuntime): void {
  if (runtime.timer !== null) clearTimeout(runtime.timer);
  runtime.timer = null;
}

function sendDueAt({ isUnsent, lastSentAt, timing }: WidgetRuntime): number {
  return isUnsent ? lastSentAt + timing.sendMs : Infinity;
}

function saveDueAt({ unsavedSince, timing }: WidgetRuntime): number {
  return unsavedSince === null ? Infinity : unsavedSince + timing.saveMs;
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
