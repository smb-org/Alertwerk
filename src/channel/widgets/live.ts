import type { HotWordPick } from "../../shared/hot-words";
import { widgetKindInfo, type WidgetItem } from "../../shared/widgets";
import { storedSchemaVersion, type ChangeContext } from "../changes/context";
import { socketOverlay } from "../delivery";
import { parseJson } from "../helpers";
import { supportsWebPages, supportsWidgets } from "../overlay-caps";
import { overlayExists, readOverlay, readOverlays } from "../overlays/read";
import { readAddresses, shownAddress } from "./addresses";
import { chatAllowsShow, widgetChatState } from "./chat-state";
import { stopWidgetTimer, type WidgetRuntime } from "./chat-tap";
import type { WidgetContext } from "./context";
import { parseRound, startRound, type HotWordsRound } from "./hot-words-round";
import { serverKind } from "./kinds";
import { addToRun, placedOverlays, settleRun, shownOverlays } from "./scenes";
import { decodeWidgetSettings, placeOf, readWidgets } from "./store";

/*
 * Which widgets are shown: the rows of `widget_live`. It is operation, not configuration, so nothing here writes an entry
 * in the history. A widget has one run, whatever the number of scenes: one state, one `shown_at`, one time to hide.
 * `widget_live_overlay` says in which scenes it is shown (`shown_at`: since when there; `run_at`: the `shown_at` of the
 * run): whoever writes or removes a row of `widget_live` does that with its rows there. `scenes.ts` reads them. Nothing here
 * plans an alarm: whoever shows or hides calls `nextWake()` afterwards, which asks `nextWidgetDueAt`.
 *
 * Every open page that can show widgets hears of those in its scene, not only the one that gets the alerts. Showing and
 * hiding by hand send the message themselves; whoever changes what is shown in any other way calls `sendWidgets` once it is
 * saved. New counts are sent and saved by the timer in `chat-tap.ts`.
 *
 * The address of a web page leaves the server only here, and only for pages that show web pages (`supportsWebPages`).
 *
 * The round of Hot Words that runs is in memory and newer than its row. Everything that reads it goes through
 * `roundInMemory`, so whoever removes a row needs to know nothing of the memory.
 */

type Sql = Pick<ChangeContext, "sql">;
type RoundContext = Pick<WidgetContext, "sql" | "runtime">;

/** The version that brought the tables for widgets. */
export const WIDGET_SCHEMA_VERSION = 18;

export interface SwitchFailure { ok: false; error: string; status: number }
type SwitchResult = { ok: true } | SwitchFailure;
/** `run`: the run began anew or ended; `scenes`: it goes on, but in other scenes than before; null: all is as it was. */
export type SwitchChange = "run" | "scenes" | null;

const OVERLAY_NOT_FOUND: SwitchFailure = { ok: false, error: "overlay_not_found", status: 404 };

/**
 * Shows the widget in all scenes it is in. A run goes on as it is: only scenes that do not show it yet are added, with the
 * state it has. One that needs the chat is only shown while it hears it.
 */
export function showWidget(ctx: WidgetContext, id: number, now: number): SwitchResult {
  let result = OVERLAY_NOT_FOUND as ReturnType<typeof writeShown>;
  ctx.transaction(() => { result = writeShown(ctx, id, now); });
  if (!result.ok) return result;
  announceSwitch(ctx, id, result.change);
  return { ok: true };
}

/** Hides the widget everywhere and ends its run. Works in every state of the channel, and for a widget that is not shown. */
export function hideWidget(ctx: WidgetContext, id: number): void {
  let change = null as SwitchChange;
  ctx.transaction(() => { change = writeHidden(ctx, id); });
  if (change) announceSwitch(ctx, id, change);
}

/**
 * `showWidget` without `announceSwitch`, for a transaction that writes more than this. With `answers`, only for Hot Words,
 * nothing else counts: then a new run begins in any case, and where the widget was shown it stays shown since then.
 */
export function writeShown(ctx: WidgetContext, id: number, now: number,
  { overlay = null, answers = null }: { overlay?: string | null; answers?: HotWordPick[] | null } = {}):
  { ok: true; change: SwitchChange } | SwitchFailure {
  if (ctx.isSuspended()) return { ok: false, error: "channel_suspended", status: 409 };
  const row = ctx.sql.exec<{ record_id: string; kind: string; settings: string }>(
    "SELECT record_id, kind, settings FROM widget WHERE id = ?", id).toArray()[0];
  if (!row) return { ok: false, error: "widget_not_found", status: 404 };
  const info = widgetKindInfo(row.kind);
  if (!info) return { ok: false, error: "widget_kind_unknown", status: 400 };
  if (overlay !== null && !overlayExists(ctx, overlay)) return OVERLAY_NOT_FOUND;
  const wanted = placedOverlays(ctx, id).filter((key) => overlay === null || key === overlay);
  if (wanted.length === 0) return { ok: false, error: "widget_not_placed", status: 409 };
  if (!chatAllowsShow(widgetChatState(ctx, row.kind))) return { ok: false, error: "chat_unavailable", status: 409 };
  const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
  if (serverKind(row.kind).isEmpty(settings, readAddresses(ctx).has(row.record_id))) return { ok: false, error: "widget_empty", status: 409 };

  // Later than any given out before, also within one millisecond: a page tells by it that the widget was hidden in between.
  const since = Math.max(now, ctx.runtime.lastSince + 1);
  ctx.runtime.lastSince = since;
  const shown = shownOverlays(ctx, id, now);
  const missing = wanted.filter((key) => !shown.includes(key));
  const runAt = shown.length === 0 ? null : readWidgetLive(ctx, id)!.shown_at;
  if (runAt !== null) {
    settleRun(ctx, id, runAt);
    if (!answers) {
      addToRun(ctx, id, runAt, missing, since);
      return { ok: true, change: missing.length > 0 ? "scenes" : null };
    }
    ctx.sql.exec("UPDATE widget_live_overlay SET run_at = ? WHERE widget_id = ?", now, id);
  } else ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id = ?", id);
  ctx.sql.exec("INSERT OR REPLACE INTO widget_live (widget_id, shown_at, hide_at, saved_at, data) VALUES (?, ?, ?, ?, ?)",
    id, now, now + info.hideAfterMs(settings), now, encodeData(answers ? startRound(answers) : serverKind(row.kind).start(settings)));
  addToRun(ctx, id, now, missing, since);
  return { ok: true, change: "run" };
}

/** `hideWidget` without `announceSwitch`, and without a check of the scene. Null if the widget was not shown there. */
export function writeHidden(ctx: Sql, id: number, overlay: string | null = null): SwitchChange {
  const run = readWidgetLive(ctx, id);
  if (!run) return null;
  if (overlay !== null) {
    settleRun(ctx, id, run.shown_at);
    const removed = ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id = ? AND overlay = ? RETURNING overlay", id, overlay).toArray();
    if (removed.length === 0) return null;
    if (ctx.sql.exec("SELECT 1 FROM widget_live_overlay WHERE widget_id = ? LIMIT 1", id).toArray().length > 0) return "scenes";
  }
  ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id = ?", id);
  ctx.sql.exec("DELETE FROM widget_live WHERE widget_id = ?", id);
  return "run";
}

/**
 * What follows once a widget was shown or hidden. Never call it before that is saved: if saving fails, the round in memory
 * goes on, with the counts that are not saved yet. It also goes on if only the scenes have changed.
 */
export function announceSwitch(ctx: WidgetContext, id: number, change: SwitchChange): void {
  announceSwitches(ctx, change === "run" ? [id] : []);
}

/** `announceSwitch` for several widgets, with one message. `runs`: those whose run began anew or ended. */
export function announceSwitches(ctx: WidgetContext, runs: readonly number[]): void {
  for (const id of runs) forgetRound(ctx.runtime, id);
  sendWidgets(ctx);
}

/** The round that runs, and the settings of its widget as they are stored: as a text it is easy to see that they changed. */
export interface RunningRound {
  round: HotWordsRound;
  /** When it began, from the row that the round belongs to. */
  shownAt: number;
  settings: string;
}

/**
 * The round in memory, if it still belongs to what is shown. If its row is gone, is of another showing, or is overdue and only
 * waits for the alarm, the round is dropped here, unsaved counts included: this is the only place that compares the two.
 */
export function roundInMemory(ctx: RoundContext, now: number): RunningRound | null {
  const { owner, round } = ctx.runtime;
  if (!owner || !round) return null;
  const row = ctx.sql.exec<{ settings: string; shown_at: number }>(`SELECT widget.settings, widget_live.shown_at
    FROM widget_live JOIN widget ON widget.id = widget_live.widget_id
    WHERE widget_live.widget_id = ? AND widget_live.shown_at = ? AND widget_live.hide_at > ? AND widget.record_id = ?`,
  owner.widget_id, owner.shown_at, now, owner.record_id).toArray()[0];
  if (row) return { round, shownAt: row.shown_at, settings: row.settings };
  dropRound(ctx.runtime);
  return null;
}

/** The round that chat counts for, also after a restart of the object: then it goes on with what was saved. */
export function runningRound(ctx: RoundContext, now: number): RunningRound | null {
  const { runtime } = ctx;
  const known = roundInMemory(ctx, now);
  if (known || runtime.loaded) return known;
  const row = ctx.sql.exec<{ widget_id: number; record_id: string; shown_at: number; settings: string; data: string | null }>(
    `SELECT widget_live.widget_id, widget.record_id, widget_live.shown_at, widget.settings, widget_live.data
     FROM widget_live JOIN widget ON widget.id = widget_live.widget_id
     WHERE widget.kind = 'hot_words' AND widget_live.hide_at > ? ORDER BY widget_live.widget_id LIMIT 1`, now).toArray()[0];
  runtime.loaded = true;
  if (!row) return null;
  const { widget_id, record_id, shown_at, settings } = row;
  const round = parseRound(parseJson(row.data)) ?? startRound();
  runtime.owner = { widget_id, record_id, shown_at };
  runtime.round = round;
  return { round, shownAt: shown_at, settings };
}

/** For a widget that was just shown or hidden. `shown_at` alone would not tell two showings in the same millisecond apart. */
function forgetRound(runtime: WidgetRuntime, id: number): void {
  if (runtime.owner === null || runtime.owner.widget_id === id) dropRound(runtime);
}

/**
 * The next message asks the database again. This is the only place that ends a round, and with it its timer. `lastToggleAt`
 * stays, because hiding ends the round but not the lock after it, and so does `lastSentAt`: the pause between two messages
 * is for the pages, whatever round they are about.
 */
function dropRound(runtime: WidgetRuntime): void {
  stopWidgetTimer(runtime);
  runtime.owner = null;
  runtime.round = null;
  runtime.loaded = false;
  runtime.unsavedSince = null;
  runtime.isUnsent = false;
  runtime.lastSent.clear();
  runtime.filter = null;
  runtime.deletedMessages.clear();
  runtime.timeouts.clear();
}

/** What the server has of a shown widget now: the round in memory if it is the one that runs, else what was last saved. */
export function currentData(ctx: RoundContext): (row: { id: number; kind: string; data: string | null }) => unknown {
  const running = roundInMemory(ctx, Date.now());
  const ownId = ctx.runtime.owner?.widget_id;
  return ({ id, kind, data }) => running && id === ownId ? running.round : serverKind(kind).read(parseJson(data));
}

/** Hides what is due by `now` and returns how many widgets that were. The caller sends the message. */
export function hideDueWidgets(ctx: Sql, now: number): number {
  // First, while `widget_live` still says which ones are due.
  ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id IN (SELECT widget_id FROM widget_live WHERE hide_at <= ?)", now);
  return ctx.sql.exec("DELETE FROM widget_live WHERE hide_at <= ? RETURNING widget_id", now).toArray().length;
}

/**
 * When the next widget has to be hidden, null if none is shown. `nextWake` can already ask in the middle of the migrations,
 * when there is no table yet. Unlike for `canCleanUp`, a later version counts: widgets have to be hidden there, too.
 */
export function nextWidgetDueAt(ctx: ChangeContext): number | null {
  if (storedSchemaVersion(ctx) < WIDGET_SCHEMA_VERSION) return null;
  return ctx.sql.exec<{ at: number | null }>("SELECT MIN(hide_at) AS at FROM widget_live").one().at;
}

/** Hides every widget, without a message: this is for a suspension, which closes the pages, and they clear themselves then. */
export function clearWidgetLive(ctx: Sql): void {
  ctx.sql.exec("DELETE FROM widget_live_overlay");
  ctx.sql.exec("DELETE FROM widget_live");
}

/** Sends each page the widgets that are shown in its scene, also if there are none: to this page, or to every open one. */
export function sendWidgets(ctx: WidgetContext, socket?: WebSocket): void {
  const { runtime } = ctx;
  const pages = pagesByOverlay(ctx);
  const receivers = socket ? new Map(supportsWidgets(socket) ? [[socketOverlay(socket), [socket]]] : []) : pages;
  if (receivers.size === 0) return;
  const dataOf = currentData(ctx);
  for (const [key, sockets] of receivers) {
    const overlay = readOverlay(ctx, key);
    if (!overlay) continue;
    const items = shownItems(ctx, key, dataOf);
    // `now` is for the clock of the page. `shownWidgets` leaves it out, or every look would find a difference.
    const message = { t: "widgets", now: Date.now(), scene: { w: overlay.w, h: overlay.h }, items };
    const withoutWebPages = { ...message, items: items.filter(({ kind }) => kind !== "web_page") };
    for (const receiver of sockets) ctx.send(receiver, supportsWebPages(receiver) ? message : withoutWebPages);
    const shown = new Map(items.map(({ id, data }) => [id, JSON.stringify(data)]));
    const known = runtime.lastSent.get(key);
    // Another page did not get this. Where the two now differ, no text is right for both, and the next look has to send.
    if (sockets.length !== pages.get(key)?.length) {
      for (const [id, text] of known ?? []) if (shown.get(id) !== text) known!.delete(id);
    } else if (shown.size > 0) runtime.lastSent.set(key, shown);
    else runtime.lastSent.delete(key);
  }
}

/**
 * Sends the state of one widget to every open page of the scenes it is shown in: only what the kind makes of it leaves the
 * server. Does nothing in the other scenes, nor with `onlyIfChanged` where every page already shows the same.
 */
export function sendWidgetData(ctx: WidgetContext, id: number, onlyIfChanged = false): void {
  const { lastSent } = ctx.runtime;
  const pages = pagesByOverlay(ctx);
  if (pages.size === 0) return;
  const dataOf = currentData(ctx);
  for (const [key, sockets] of pages) {
    const row = readWidgets(ctx, id, key)[0];
    const info = row && widgetKindInfo(row.kind);
    // A web page has no state of its own, and this message goes to every page.
    if (!row || !info || !row.is_here || row.kind === "web_page") continue;
    const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
    const data = serverKind(row.kind).view({ data: dataOf(row), settings, blockTerms: ctx.blockTerms(),
      mediaUrl: (media) => ctx.mediaUrl(media, key), address: null, since: row.since! });
    const shown = JSON.stringify(data);
    // For each scene on its own: another one may have got the same text already.
    if (onlyIfChanged && lastSent.get(key)?.get(id) === shown) continue;
    for (const receiver of sockets) ctx.send(receiver, { t: "widget_data", id, data });
    lastSent.set(key, (lastSent.get(key) ?? new Map<number, string>()).set(id, shown));
  }
}

/** The open pages that can show widgets, by the scene they belong to. */
function pagesByOverlay(ctx: Pick<WidgetContext, "widgetSockets">): Map<string, WebSocket[]> {
  const pages = new Map<string, WebSocket[]>();
  for (const socket of ctx.widgetSockets().filter(supportsWidgets)) {
    const key = socketOverlay(socket);
    const sockets = pages.get(key);
    if (sockets) sockets.push(socket);
    else pages.set(key, [socket]);
  }
  return pages;
}

/**
 * What the pages show in all scenes, as a text to compare: only if it differs do they need a message. Null if no widget is
 * shown; a scene without one does not count, whatever its size. It holds the addresses of web pages: never store or log it.
 */
export function shownWidgets(
  ctx: Pick<WidgetContext, "sql" | "readKv" | "sceneSize" | "runtime" | "blockTerms" | "mediaUrl" | "blockedOrigins">): string | null {
  const dataOf = currentData(ctx);
  const scenes = readOverlays(ctx).flatMap(({ key, w, h }) => {
    const items = shownItems(ctx, key, dataOf);
    return items.length === 0 ? [] : [{ overlay: key, scene: { w, h }, items }];
  });
  return scenes.length === 0 ? null : JSON.stringify(scenes);
}

/**
 * What is shown in a scene, by id, without a kind that this version does not know and without a web page whose address must
 * not be given out. Web pages are among them: whoever sends this takes them out for pages that do not show them.
 */
function shownItems(ctx: Pick<WidgetContext, "sql" | "readKv" | "blockTerms" | "mediaUrl" | "blockedOrigins">, overlay: string,
  dataOf: ReturnType<typeof currentData>): WidgetItem[] {
  return readWidgets(ctx, null, overlay).flatMap((row): WidgetItem[] => {
    const info = widgetKindInfo(row.kind);
    if (!info || !row.is_here || row.shown_at === null || row.hide_at === null) return [];
    const address = row.kind === "web_page" ? shownAddress(ctx, row.record_id) : null;
    if (row.kind === "web_page" && address === null) return [];
    const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
    return [{ id: row.id, kind: row.kind, v: info.v, name: row.name, place: placeOf(row), shown_at: row.shown_at,
      hide_at: row.hide_at, settings: info.display(settings),
      data: serverKind(row.kind).view({ data: dataOf(row), settings, blockTerms: ctx.blockTerms(),
        mediaUrl: (media) => ctx.mediaUrl(media, overlay), address, since: row.since! }) }];
  });
}

/** Only for the showing that began at `shownAt`: data that comes late must neither show the widget again nor get into a new round. */
export function writeWidgetLiveData(ctx: Sql, id: number, shownAt: number, data: unknown, now: number): void {
  ctx.sql.exec("UPDATE widget_live SET data = ?, saved_at = ? WHERE widget_id = ? AND shown_at = ?",
    encodeData(data), now, id, shownAt);
}

/** `data` is only for the server. The overlay gets what `serverKind(…).view` makes of it. */
export function readWidgetLive(ctx: Sql, id: number): { shown_at: number; hide_at: number; data: unknown } | null {
  const row = ctx.sql.exec<{ shown_at: number; hide_at: number; data: string | null }>(
    "SELECT shown_at, hide_at, data FROM widget_live WHERE widget_id = ?", id).toArray()[0];
  return row ? { ...row, data: parseJson(row.data) } : null;
}

function encodeData(data: unknown): string | null {
  return data === null || data === undefined ? null : JSON.stringify(data);
}
