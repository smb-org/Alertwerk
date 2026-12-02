import { useEffect, useState } from "react";
import { EVENT_TYPES } from "../../shared/types";
import { displayError, request } from "../data/api";
import { eventLabels } from "../labels";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";
import { useConnectionStatus, useSubscriptions } from "./connection-data";
import { AlertPreview } from "./AlertPreview";

const genericTestTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");

export function HeaderOverlayStatus({ channelId }: { channelId: string }) {
  const status = useConnectionStatus(channelId);
  const socket = status.data?.overlay_socket;
  const connected = typeof socket?.connected === "boolean" ? socket.connected : null;
  const count = Number.isSafeInteger(socket?.count) ? socket?.count : null;
  const text = connected === true ? `Overlay verbunden${count === null ? "" : ` · ${String(count)}`}`
    : connected === false ? "Overlay getrennt" : "Overlay-Status nicht verfügbar";
  const state = connected === true ? "ok" : connected === false ? "error" : "muted";
  const liveSince = Number(status.data?.live_since);
  const liveLabel = Number.isSafeInteger(liveSince) && liveSince > 0
    ? `Live seit ${new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(liveSince)}` : "";

  return <>
    <span className="status-chip" data-state={status.isPending ? "muted" : state} data-shell-status>
      {status.isPending ? "Verbindung wird geprüft" : text}
    </span>
    <span className="status-chip" data-state="ok" data-live-status hidden={!liveLabel}>{liveLabel}</span>
  </>;
}

export function Aside({ channelId, activeSection, rulePreviewCaption, onRuleTestMount }: {
  channelId: string; activeSection: string; rulePreviewCaption?: string | null;
  onRuleTestMount?: (element: HTMLDivElement | null) => void;
}) {
  const status = useConnectionStatus(channelId);
  const subscriptions = useSubscriptions(channelId);
  const [detailsOpen, setDetailsOpen] = useState(() => window.innerWidth >= 1280);
  const [eventType, setEventType] = useState<string>(genericTestTypes[0] ?? "alertwerk.test");
  const testWrite = useWrite<{ event_type: string }, unknown>({
    channelId,
    resource: "test",
    fn: ({ event_type }) => fetchTest(channelId, event_type),
    onSaved: () => toast("Test gesendet.")
  });

  useEffect(() => {
    const resize = () => setDetailsOpen(window.innerWidth >= 1280);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  async function sendGenericTest(): Promise<void> {
    try {
      await testWrite.run({ event_type: eventType });
    } catch (error) {
      toast(`Test konnte nicht gesendet werden: ${displayError(error)}`, "error");
    }
  }

  const queueSize = status.data?.queue_size;
  const lastAlert = status.data?.last_alert;
  let lastAlertText = "—";
  if (typeof lastAlert === "string") lastAlertText = lastAlert;
  else if (lastAlert && Number.isSafeInteger(lastAlert.at) && typeof lastAlert.type === "string") {
    const label = eventLabels[lastAlert.type] ?? "Weiteres Ereignis";
    const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(new Date(lastAlert.at!));
    lastAlertText = `${label} · ${time}`;
  }

  return <aside className="section-aside" data-settings-aside hidden={activeSection === "alerts" || activeSection === "scene" || activeSection === "event-log"}>
    <details open={detailsOpen} onToggle={(event) => {
      const open = event.currentTarget.open;
      setDetailsOpen((current) => current === open ? current : open);
    }}>
      <summary>Vorschau, Test und Status</summary>
      <div className="aside-content">
        <section className="card aside-card">
          <h2>Vorschau</h2>
          <AlertPreview channelId={channelId} caption={activeSection === "rules" ? rulePreviewCaption : null} />
        </section>
        <section className="card aside-card" data-rule-test hidden={activeSection !== "rules"}>
          <h2>Testen</h2>
          <div className="contents" data-rule-test-mount ref={onRuleTestMount} />
        </section>
        <section className="card aside-card" data-generic-test hidden={activeSection === "rules" || activeSection === "alerts"}>
          <h2>Testen</h2>
          <label>Ereignis<select data-test-type value={eventType} onChange={(event) => setEventType(event.currentTarget.value)}>
            {genericTestTypes.map((type) => <option value={type} key={type}>{eventLabels[type] ?? "Ereignis"}</option>)}
          </select></label>
          <button type="button" className="btn-primary" data-test-send disabled={testWrite.isPending}
            onClick={() => { void sendGenericTest(); }}>{testWrite.isPending ? "Wird gesendet …" : "Test senden"}</button>
        </section>
        <section className="card aside-card">
          <h2>Status</h2>
          <div className="status-list">
            <div className="status-line"><span>EventSub-Abos</span>
              <span className="mono" data-aside-eventsub>{subscriptions.data?.subscriptions?.ids?.length ?? "—"}</span>
            </div>
            <div className="status-line"><span>Warteschlange</span>
              <span className="mono" data-aside-queue>{Number.isFinite(queueSize) ? queueSize : "—"}</span>
            </div>
            <div className="status-line"><span>Letzter Alert</span>
              <span className="mono" data-aside-last-alert>{lastAlertText}</span>
            </div>
          </div>
        </section>
      </div>
    </details>
  </aside>;
}

async function fetchTest(channelId: string, eventType: string): Promise<unknown> {
  return request(`/api/c/${encodeURIComponent(channelId)}/test`, { method: "POST", body: { event_type: eventType } });
}
