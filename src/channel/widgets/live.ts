import { widgetKindInfo, type WidgetItem } from "../../shared/widgets";
import { storedSchemaVersion, type ChangeContext } from "../changes/context";
import { parseJson } from "../helpers";
import { supportsWidgets } from "../overlay-caps";
import { chatAllowsShow, widgetChatState } from "./chat-state";
import type { WidgetContext } from "./context";
import { serverKind } from "./kinds";
import { decodeWidgetSettings, placeOf, readWidgets } from "./store";

/*
 * Which widgets are shown: the rows of `widget_live`. It is operation, not configuration, so nothing here writes an entry
 * in the history. Nothing here plans an alarm either: whoever shows or hides calls `nextWake()` afterwards, which asks
 * `nextWidgetDueAt`.
 *
 * Every open overlay page that can show widgets hears of them, not only the one that gets the alerts. Showing and hiding
 * by hand send the message themselves; whoever changes what is shown in any other way calls `sendWidgets` once it is saved.
 */

type Sql = Pick<ChangeContext, "sql">;

/** The version that brought the tables for widgets. */
export const WIDGET_SCHEMA_VERSION = 18;

/** Always begins anew, also for a widget that is already shown. One that needs the chat is only shown while it hears it. */
export function showWidget(ctx: WidgetContext, id: number, now: number):
  { ok: true } | { ok: false; error: string; status: number } {
  if (ctx.isSuspended()) return { ok: false, error: "channel_suspended", status: 409 };
  const row = ctx.sql.exec<{ kind: string; settings: string }>("SELECT kind, settings FROM widget WHERE id = ?", id).toArray()[0];
  if (!row) return { ok: false, error: "widget_not_found", status: 404 };
  const info = widgetKindInfo(row.kind);
  if (!info) return { ok: false, error: "widget_kind_unknown", status: 400 };
  if (!chatAllowsShow(widgetChatState(ctx, row.kind))) return { ok: false, error: "chat_unavailable", status: 409 };
  const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
  ctx.sql.exec("INSERT OR REPLACE INTO widget_live (widget_id, shown_at, hide_at, saved_at, data) VALUES (?, ?, ?, ?, ?)",
    id, now, now + info.hideAfterMs(settings), now, encodeData(serverKind(row.kind).start(settings)));
  sendWidgets(ctx);
  return { ok: true };
}

/** Works in every state of the channel, and for a widget that is not shown. */
export function hideWidget(ctx: WidgetContext, id: number): void {
  if (ctx.sql.exec("DELETE FROM widget_live WHERE widget_id = ? RETURNING widget_id", id).toArray().length > 0) sendWidgets(ctx);
}

/** Hides what is due by `now` and returns how many widgets that were. The caller sends the message. */
export function hideDueWidgets(ctx: Sql, now: number): number {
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
  ctx.sql.exec("DELETE FROM widget_live");
}

/** Sends all shown widgets, also if there are none: to this page, or to every open one. */
export function sendWidgets(ctx: WidgetContext, socket?: WebSocket): void {
  const sockets = (socket ? [socket] : ctx.widgetSockets()).filter(supportsWidgets);
  if (sockets.length === 0) return;
  const message = { t: "widgets", scene: ctx.sceneSize(), items: shownItems(ctx) };
  for (const receiver of sockets) ctx.send(receiver, message);
}

/**
 * Sends the new state of one widget to every open page. `data` is what the server keeps, as for `writeWidgetLiveData`:
 * only what the kind makes of it is sent. Does nothing for a widget that is not shown.
 */
export function sendWidgetData(ctx: WidgetContext, id: number, data: unknown): void {
  const sockets = ctx.widgetSockets().filter(supportsWidgets);
  const row = sockets.length === 0 ? undefined : readWidgets(ctx, id)[0];
  const info = row && widgetKindInfo(row.kind);
  if (!row || !info || row.hide_at === null) return;
  const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
  const message = { t: "widget_data", id, data: serverKind(row.kind).view(data, settings) };
  for (const receiver of sockets) ctx.send(receiver, message);
}

/**
 * What the pages show, as a text to compare: only if it differs do they need a message. Null if no widget is shown, whatever
 * the size of the scene.
 */
export function shownWidgets(ctx: Pick<WidgetContext, "sql" | "sceneSize">): string | null {
  const items = shownItems(ctx);
  return items.length === 0 ? null : JSON.stringify({ scene: ctx.sceneSize(), items });
}

/** By id, without a kind that this version does not know. */
function shownItems(ctx: Sql): WidgetItem[] {
  return readWidgets(ctx, null).flatMap((row): WidgetItem[] => {
    const info = widgetKindInfo(row.kind);
    if (!info || row.hide_at === null) return [];
    const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
    return [{ id: row.id, kind: row.kind, v: info.v, name: row.name, place: placeOf(row), hide_at: row.hide_at,
      settings: info.display(settings), data: serverKind(row.kind).view(parseJson(row.data), settings) }];
  });
}

/** Does nothing for a widget that is not shown: data that comes late must not show it again. */
export function writeWidgetLiveData(ctx: Sql, id: number, data: unknown, now: number): void {
  ctx.sql.exec("UPDATE widget_live SET data = ?, saved_at = ? WHERE widget_id = ?", encodeData(data), now, id);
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
