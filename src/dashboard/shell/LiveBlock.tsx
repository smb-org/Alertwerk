import { useEffect, useState } from "react";
import { useConnectionStatus } from "../sections/connection-data";
import { Icon } from "./icons";

/** Sagt, ob der Stream läuft. Die Fläche hat feste Maße, damit ein Wechsel im Kopf nichts verschiebt. */
export function LiveBlock({ channelId, invited }: { channelId: string; invited: boolean }) {
  const status = useConnectionStatus(channelId, { live: true });
  const failed = status.isError || (status.isPending && status.errorUpdateCount > 0);
  const since = Number(status.data?.live_since);
  const live = !failed && Number.isSafeInteger(since) && since > 0;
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
