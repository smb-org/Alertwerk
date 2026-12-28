import { widgetKindInfo } from "../../shared/widgets";
import type { ChangeContext } from "../changes/context";
import { parseJson } from "../helpers";
import type { WidgetContext } from "./context";
import { serverKind } from "./kinds";
import { decodeWidgetSettings } from "./store";

/*
 * Which widgets are shown: the rows of `widget_live`. It is operation, not configuration, so nothing here writes an entry
 * in the history. Nothing here plans an alarm either: whoever shows or hides calls `nextWake()` afterwards, which asks
 * `nextWidgetDueAt`.
 */

type Sql = Pick<ChangeContext, "sql">;

/** Always begins anew, also for a widget that is already shown. */
export function showWidget(ctx: WidgetContext, id: number, now: number):
  { ok: true } | { ok: false; error: string; status: number } {
  if (ctx.isSuspended()) return { ok: false, error: "channel_suspended", status: 409 };
  const row = ctx.sql.exec<{ kind: string; settings: string }>("SELECT kind, settings FROM widget WHERE id = ?", id).toArray()[0];
  if (!row) return { ok: false, error: "widget_not_found", status: 404 };
  const info = widgetKindInfo(row.kind);
  if (!info) return { ok: false, error: "widget_kind_unknown", status: 400 };
  const settings = decodeWidgetSettings(row.settings)?.settings ?? info.defaults();
  ctx.sql.exec("INSERT OR REPLACE INTO widget_live (widget_id, shown_at, hide_at, saved_at, data) VALUES (?, ?, ?, ?, ?)",
    id, now, now + info.hideAfterMs(settings), now, encodeData(serverKind(row.kind).start(settings)));
  return { ok: true };
}

/** Works in every state of the channel, and for a widget that is not shown. */
export function hideWidget(ctx: Sql, id: number): void {
  ctx.sql.exec("DELETE FROM widget_live WHERE widget_id = ?", id);
}

/** Hides what is due by `now` and returns how many widgets that were. */
export function hideDueWidgets(ctx: Sql, now: number): number {
  return ctx.sql.exec("DELETE FROM widget_live WHERE hide_at <= ? RETURNING widget_id", now).toArray().length;
}

/** When the next widget has to be hidden, null if none is shown. */
export function nextWidgetDueAt(ctx: Sql): number | null {
  return ctx.sql.exec<{ at: number | null }>("SELECT MIN(hide_at) AS at FROM widget_live").one().at;
}

/** Hides every widget. */
export function clearWidgetLive(ctx: Sql): void {
  ctx.sql.exec("DELETE FROM widget_live");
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
