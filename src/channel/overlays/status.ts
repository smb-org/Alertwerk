/** What status, event log and event detail say about the scenes: free functions that only read. */
import { deliveryStates, socketOverlay, type DeliveryState } from "../delivery";
import { isRecord } from "../helpers";
import { overlayOrderOutdated, overlayTrimOutdated } from "../overlay-caps";
import { readOverlays, type OverlayContext } from "./read";

export interface OverlayStatus {
  overlay_socket: { connected: boolean; count: number; ready: boolean; trim_outdated: boolean; order_outdated: boolean };
  scenes: Array<{ key: string; name: string; connected: boolean; count: number }>;
}

/** `pageOf` is the page of a scene. `overlay_socket` speaks for all scenes: one of them is enough. */
export function overlayStatus(ctx: OverlayContext & { sql: SqlStorage }, sockets: WebSocket[],
  pageOf: (key: string) => WebSocket | null): OverlayStatus {
  const keys = sockets.map(socketOverlay);
  const scenes = readOverlays(ctx).map(({ key, name }) => {
    const count = keys.filter((other) => other === key).length;
    return { key, name, connected: count > 0, count };
  });
  const pages = scenes.map(({ key }) => pageOf(key)).filter((page) => page !== null);
  const count = scenes.reduce((sum, scene) => sum + scene.count, 0);
  return {
    overlay_socket: { connected: count > 0, count, ready: pages.length > 0,
      trim_outdated: pages.some((page) => overlayTrimOutdated(ctx.sql, page)),
      order_outdated: pages.some((page) => overlayOrderOutdated(ctx.sql, page)) },
    scenes
  };
}

/** The scenes a delivery went to and how far each got; `name: null` for a deleted one. */
export function playbackOverlays(ctx: OverlayContext,
  render: Record<string, unknown>): Array<{ key: string; name: string | null; state: DeliveryState }> {
  if (!isRecord(render.overlays)) return [];
  const names = new Map(readOverlays(ctx).map(({ key, name }) => [key, name]));
  return Object.entries(deliveryStates(render)).map(([key, state]) => ({ key, name: names.get(key) ?? null, state }));
}

/** Whether an event counts as played while another scene still holds the stage with it. */
export function isStillPlaying(row: { status: string; deadline_at: number | null }, now: number): boolean {
  return row.status === "done" && row.deadline_at !== null && row.deadline_at > now;
}
