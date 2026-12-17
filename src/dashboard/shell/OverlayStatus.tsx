import { overlayState, useConnectionStatus } from "../sections/connection-data";

export function HeaderOverlayStatus({ channelId }: { channelId: string }) {
  const status = useConnectionStatus(channelId, { live: true });
  const socket = status.data?.overlay_socket;
  // Ohne Daten und nach einem gescheiterten Versuch nicht auf "wird geprüft" zurückspringen.
  const failed = status.isError || (status.isPending && status.errorUpdateCount > 0);
  const checking = status.isPending && !failed;
  const overlay = overlayState(socket, failed);
  const count = Number.isSafeInteger(socket?.count) ? socket?.count : null;
  const text = overlay === "ready" ? `Overlay verbunden${count === null ? "" : ` · ${String(count)}`}`
    : overlay === "disconnected" ? "Overlay getrennt" : "Overlay-Status nicht verfügbar";
  const state = overlay === "ready" ? "ok" : overlay === "disconnected" ? "error" : "muted";
  const liveSince = Number(status.data?.live_since);
  const liveLabel = Number.isSafeInteger(liveSince) && liveSince > 0
    ? `Live seit ${new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(liveSince)}` : "";

  return <>
    <span className="status-chip" data-state={checking ? "muted" : state} data-shell-status>
      {checking ? "Verbindung wird geprüft" : text}
    </span>
    <span className="status-chip" data-state="ok" data-live-status hidden={!liveLabel}>{liveLabel}</span>
  </>;
}
