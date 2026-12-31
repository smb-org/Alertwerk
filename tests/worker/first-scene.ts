import { env, runInDurableObject } from "cloudflare:test";
import { DEFAULT_WIDGET_PLACE } from "../../src/shared/widgets";

// What is new is in no scene. These put it into the first one, switched on, for tests that are about something else: past
// the routes and the history and with the same revision, as if it had been there from the start.

const run = (channelId: string, query: string, ...bindings: SqlStorageValue[]): Promise<void> =>
  runInDurableObject(env.CHANNEL.getByName(channelId), (_object, state) => { state.storage.sql.exec(query, ...bindings); });

/** Returns the alert as the API then has it. */
export async function alertInFirstScene<T extends { id?: unknown; doc?: unknown }>(channelId: string, alert: T): Promise<T> {
  await run(channelId, `INSERT INTO overlay_alert (overlay, alert_record_id, "on") SELECT 'main', record_id, 1 FROM alert WHERE id = ?`,
    alert.id as number);
  const frame = (alert.doc as { frame?: Record<"x" | "y" | "sw", number> } | undefined)?.frame;
  return { ...alert, places: [{ overlay: "main", on: true, place: frame ? { x: frame.x, y: frame.y, sw: frame.sw } : null }] };
}

/** Returns the widget as the API then has it. */
export async function widgetInFirstScene<T extends { id?: unknown }>(channelId: string, widget: T): Promise<T> {
  const { x, y, sw } = DEFAULT_WIDGET_PLACE;
  await run(channelId, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, 'main', ?, ?, ?)", widget.id as number, x, y, sw);
  return { ...widget, places: [{ overlay: "main", place: { x, y, sw } }] };
}
