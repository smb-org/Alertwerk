import { useEffect, useState } from "react";
import { useConnectionStatus } from "../sections/connection-data";
import { Icon } from "./icons";

/** `since` ist der Streambeginn; null, wenn der Stream nicht läuft oder der Status nicht bekannt ist (`failed`). */
export function useLiveSince(channelId: string, enabled = true) {
  const status = useConnectionStatus(channelId, { enabled, live: enabled });
  const failed = status.isError || (status.isPending && status.errorUpdateCount > 0);
  const value = Number(status.data?.live_since);
  const since = !failed && Number.isSafeInteger(value) && value > 0 ? value : null;
  return { status, failed, since };
}

/** Sagt, ob der Stream läuft. Die Fläche hat feste Maße, damit ein Wechsel im Kopf nichts verschiebt. */
export function LiveBlock({ channelId, invited }: { channelId: string; invited: boolean }) {
  const { status, failed, since } = useLiveSince(channelId);
  const live = since !== null;
  const unknown = !live && (failed || status.isPending);
  const now = useNow();

  const state = live ? "live" : unknown ? "unknown" : "off";
  const title = live ? "Stream läuft" : unknown ? "Live-Status unbekannt" : "Stream nicht live";
  const detail = live ? liveSinceLabel(since, now)
    : !unknown ? "" : invited ? "Kanal nicht autorisiert" : failed ? "Status nicht erreichbar" : "wird geprüft";

  return <div className="live-block" data-live-status data-state={state}>
    <Icon name={unknown ? "unknown" : "live"} size={22} />
    <span className="live-text">
      <strong role="status">{title}</strong>
      {detail && <span className="live-detail">{detail}</span>}
    </span>
  </div>;
}

export function liveSinceLabel(since: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  const hours = Math.floor(minutes / 60);
  const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(since);
  return `seit ${time}, ${hours ? `${String(hours)} Std. ` : ""}${String(minutes % 60)} Min.`;
}

/** Die Minuten laufen mit, auch wenn der Status dazwischen nichts Neues meldet. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
