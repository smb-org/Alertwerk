/** What status, event log and event detail say about the scenes: free functions that only read. */
import { MAIN_OVERLAY } from "../constants";
import { deliveryStates, socketOverlay, type DeliveryState } from "../delivery";
import { isRecord } from "../helpers";
import { overlayOrderOutdated, overlayTrimOutdated, overlayVolumeOutdated } from "../overlay-caps";
import { readPlace, type OverlayPlace } from "./alert-places";
import { readOverlays, type OverlayContext } from "./read";

export interface OverlayStatus {
  overlay_socket: { connected: boolean; count: number; ready: boolean; trim_outdated: boolean; order_outdated: boolean;
    volume_outdated: boolean };
  scenes: Array<{ key: string; name: string; connected: boolean; count: number }>;
}

/** How many pages of each scene are connected, also of a scene that is unknown. */
export function countPages(sockets: WebSocket[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of sockets.map(socketOverlay)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/** `pageOf` is the page of a scene. `overlay_socket` speaks for all scenes: one of them is enough. */
export function overlayStatus(ctx: OverlayContext & { sql: SqlStorage }, sockets: WebSocket[],
  pageOf: (key: string) => WebSocket | null): OverlayStatus {
  const connected = countPages(sockets);
  const scenes = readOverlays(ctx).map(({ key, name }) => {
    const count = connected.get(key) ?? 0;
    return { key, name, connected: count > 0, count };
  });
  const pages = scenes.map(({ key }) => pageOf(key)).filter((page) => page !== null);
  const count = scenes.reduce((sum, scene) => sum + scene.count, 0);
  return {
    overlay_socket: { connected: count > 0, count, ready: pages.length > 0,
      trim_outdated: pages.some((page) => overlayTrimOutdated(ctx.sql, page)),
      order_outdated: pages.some((page) => overlayOrderOutdated(ctx.sql, page)),
      volume_outdated: pages.some((page) => overlayVolumeOutdated(ctx.sql, page)) },
    scenes
  };
}

/**
 * The scenes a delivery went to and how far each got; `name: null` for a deleted one. `place` is where the alert was sent
 * to in a further scene, null if that cannot be read and in the first scene, whose place is the one of the stored scene.
 */
export function playbackOverlays(ctx: OverlayContext,
  render: Record<string, unknown>): Array<{ key: string; name: string | null; state: DeliveryState; place: OverlayPlace | null }> {
  if (!isRecord(render.overlays)) return [];
  const names = new Map(readOverlays(ctx).map(({ key, name }) => [key, name]));
  const places = isRecord(render.overlay_places) ? render.overlay_places : {};
  return Object.entries(deliveryStates(render)).map(([key, state]) => ({ key, name: names.get(key) ?? null, state,
    place: key === MAIN_OVERLAY ? null : readPlace(places[key]) }));
}

/** The same scenes and states for a row of the event list, from the stored `render.overlays` alone; undefined without any. */
export function listedOverlays(stored: unknown): Array<{ key: string; state: DeliveryState }> | undefined {
  return isRecord(stored) ? Object.entries(deliveryStates({ overlays: stored })).map(([key, state]) => ({ key, state })) : undefined;
}

/** Whether an event counts as played while another scene still holds the stage with it. */
export function isStillPlaying(row: { status: string; deadline_at: number | null }, now: number): boolean {
  return row.status === "done" && row.deadline_at !== null && row.deadline_at > now;
}
