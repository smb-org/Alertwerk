import type { WidgetView } from "../../shared/widgets";
import type { ChangeContext } from "../changes/context";
import { MAIN_OVERLAY } from "../constants";
import { overlayExists } from "../overlays/read";
import { writeHidden } from "./live";

/*
 * In which scenes a widget is, and in which of them its run is shown. A row of `widget_live_overlay` only counts if its
 * `run_at` is the `shown_at` of the run. The state this version falls back to writes no such rows, so a run without one that
 * counts is shown in the first scene, since it began. Nothing here sends a message.
 */

type Sql = Pick<ChangeContext, "sql">;

/** The scenes the widget is in, shown or not. A place in a scene that is unknown does not count. */
export function placedOverlays(ctx: Sql, id: number): string[] {
  return ctx.sql.exec<{ overlay: string }>("SELECT overlay FROM widget_place WHERE widget_id = ? ORDER BY overlay", id).toArray()
    .map(({ overlay }) => overlay).filter((overlay) => overlayExists(ctx, overlay));
}

/** Where a widget is, and in which of these scenes it is shown. */
export interface WidgetScenes {
  places: WidgetView["places"];
  shownIn: string[];
}

/**
 * `shownOverlays` and the places of one widget or with null of all, in one go and in the order of `known`, which names the
 * scenes that exist. A run that is overdue still counts here, as it does for the pages until the alarm has hidden it.
 */
export function readWidgetScenes(ctx: Sql, known: readonly string[], id: number | null): (widgetId: number) => WidgetScenes {
  const bindings = id === null ? [] : [id];
  const places = ctx.sql.exec<{ widget_id: number; overlay: string; x: number; y: number; sw: number }>(
    `SELECT widget_id, overlay, x, y, sw FROM widget_place ${id === null ? "" : "WHERE widget_id = ?"}`, ...bindings).toArray();
  const runs = ctx.sql.exec<{ widget_id: number; overlay: string | null }>(`SELECT live.widget_id, here.overlay
    FROM widget_live AS live LEFT JOIN widget_live_overlay AS here ON here.widget_id = live.widget_id AND here.run_at = live.shown_at
    ${id === null ? "" : "WHERE live.widget_id = ?"}`, ...bindings).toArray();
  return (widgetId) => {
    const own = known.flatMap((key) => places.filter((place) => place.widget_id === widgetId && place.overlay === key)
      .map(({ overlay, x, y, sw }) => ({ overlay, place: { x, y, sw } })));
    const run = runs.filter((row) => row.widget_id === widgetId).map((row) => row.overlay ?? MAIN_OVERLAY);
    return { places: own, shownIn: own.map(({ overlay }) => overlay).filter((overlay) => run.includes(overlay)) };
  };
}

/** How many widgets are in a scene, shown or not. */
export function widgetCountIn(ctx: Sql, overlay: string): number {
  return ctx.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM widget_place WHERE overlay = ? AND widget_id IN (SELECT id FROM widget)",
    overlay).one().n;
}

/** The scenes the widget is shown in at `now`; none for a run that is overdue and only waits for the alarm. */
export function shownOverlays(ctx: Sql, id: number, now: number): string[] {
  const run = ctx.sql.exec<{ shown_at: number }>("SELECT shown_at FROM widget_live WHERE widget_id = ? AND hide_at > ?", id, now)
    .toArray()[0];
  if (!run) return [];
  const placed = placedOverlays(ctx, id);
  return runOverlays(ctx, id, run.shown_at).filter((overlay) => placed.includes(overlay));
}

/** The scenes of a run, whether the widget is still in them or not. */
function runOverlays(ctx: Sql, id: number, runAt: number): string[] {
  const rows = ctx.sql.exec<{ overlay: string }>("SELECT overlay FROM widget_live_overlay WHERE widget_id = ? AND run_at = ?", id, runAt)
    .toArray().map(({ overlay }) => overlay);
  return rows.length > 0 ? rows : [MAIN_OVERLAY];
}

/** Writes down where a run is shown, before anything about that changes: what does not count goes, and one row always counts. */
export function settleRun(ctx: Sql, id: number, runAt: number): void {
  const overlays = runOverlays(ctx, id, runAt);
  ctx.sql.exec("DELETE FROM widget_live_overlay WHERE widget_id = ? AND run_at <> ?", id, runAt);
  // Only the first scene can be without its row, and has been shown since the run began.
  ctx.sql.exec("INSERT OR IGNORE INTO widget_live_overlay (widget_id, overlay, run_at, shown_at) SELECT ?, value, ?, ? FROM json_each(?)",
    id, runAt, runAt, JSON.stringify(overlays));
}

/** Shows a settled run in further scenes from `since` on. */
export function addToRun(ctx: Sql, id: number, runAt: number, overlays: readonly string[], since: number): void {
  for (const overlay of overlays) {
    ctx.sql.exec("INSERT INTO widget_live_overlay (widget_id, overlay, run_at, shown_at) VALUES (?, ?, ?, ?)", id, overlay, runAt, since);
  }
}

/**
 * The one way to hide widgets where they are no longer: call it in the transaction that takes their places away or deletes a
 * scene, for one widget or with null for all. The run goes on in the other scenes and ends with the last one. Returns whether
 * anything was hidden; then the caller sends the message (`sendWidgets`) and plans the alarm (`nextWake()`) once that is saved.
 */
export function hideUnplacedWidgets(ctx: Sql, id: number | null): boolean {
  const runs = ctx.sql.exec<{ widget_id: number; shown_at: number }>(
    `SELECT widget_id, shown_at FROM widget_live ${id === null ? "" : "WHERE widget_id = ?"}`, ...(id === null ? [] : [id])).toArray();
  let hasHidden = false;
  for (const { widget_id: widgetId, shown_at: runAt } of runs) {
    const placed = placedOverlays(ctx, widgetId);
    const overlays = runOverlays(ctx, widgetId, runAt);
    for (const overlay of overlays.filter((key) => !placed.includes(key))) {
      hasHidden = true;
      writeHidden(ctx, widgetId, overlay);
    }
  }
  return hasHidden;
}
