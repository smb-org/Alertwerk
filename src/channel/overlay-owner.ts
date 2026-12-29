import { MAIN_OVERLAY } from "./constants";
import { socketOverlay } from "./delivery";
import { readAttachment } from "./helpers";
import { supportsObs } from "./overlay-caps";
import type { SocketAttachment } from "./types";

export function socketAutoResponseIsFresh(timestamp: Date | null, now = Date.now(), fallbackAt = now): boolean {
  if (timestamp === null) return now - fallbackAt <= 90_000;
  const timestampMs = timestamp.getTime();
  return Number.isFinite(timestampMs) && now - timestampMs <= 90_000;
}

/** The socket that gets the alerts: open, past its `hello`, with a fresh heartbeat; the latest `hello` wins. */
export function selectSocketOwner(sockets: WebSocket[], role: SocketAttachment["role"], now: number,
  autoResponseAt: (socket: WebSocket, helloAt: number) => Date | null): WebSocket | null {
  const candidates = sockets.filter((socket) => {
    const attachment = readAttachment(socket);
    if (socket.readyState !== WebSocket.OPEN || attachment.role !== role || attachment.helloAt <= 0) return false;
    try {
      return socketAutoResponseIsFresh(autoResponseAt(socket, attachment.helloAt), now, attachment.helloAt);
    } catch { return true; }
  });
  candidates.sort((a, b) => readAttachment(b).helloAt - readAttachment(a).helloAt);
  return candidates[0] ?? null;
}

/**
 * The one page that is asked to switch the scene in OBS, or the error. `latest` picks from sockets as above. In any scene
 * a page with `obs` will do. Without one the page of the first scene is asked and answers for itself: it may be older
 * than this capability.
 */
export function selectObsPage(sockets: WebSocket[], latest: (sockets: WebSocket[]) => WebSocket | null):
WebSocket | "obs_not_configured" | "overlay_unavailable" {
  return latest(sockets.filter(supportsObs)) ??
    latest(sockets.filter((socket) => socketOverlay(socket) === MAIN_OVERLAY)) ??
    (latest(sockets) ? "obs_not_configured" : "overlay_unavailable");
}
