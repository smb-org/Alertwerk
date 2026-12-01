import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { Aside, HeaderOverlayStatus } from "../sections/Aside";
import { ConnectionSection } from "../sections/ConnectionSection";
import { TopfiSection } from "../sections/TopfiSection";
import { VoiceSection } from "../sections/VoiceSection";
import { LoginScreen } from "./LoginScreen";
import { LogoutButton } from "./LogoutButton";
import { NotFound } from "./NotFound";
import { AlertsSection } from "../editor/AlertsSection";
import { RulesSection } from "../rules/RulesSection";
import { SaveBar } from "./SaveBar";
import { getDraftSnapshot, hasDirtyDrafts } from "./drafts";
import { toast } from "./toast";
import { Toasts } from "./Toasts";
import { ListsSection } from "../sections/ListsSection";
import { MediaSection } from "../sections/MediaSection";
import { EventLogSection } from "../event-log/EventLogSection";
import { useSessionChannels, useSubscriptions } from "../sections/connection-data";

const sections = [
  ["rules", "Regeln"], ["alerts", "Alerts"], ["lists", "Listen"], ["media", "Medien"],
  ["voice", "Stimme"], ["topfi", "Topfi"], ["connection", "Verbindung und Status"], ["event-log", "Event-Log"]
] as const;

interface ChannelSummary {
  channelId: string;
  login: string;
  displayName: string;
  status: string;
  role: string;
}

interface ChannelListResponse {
  channels: ChannelSummary[];
}

const eventSubMessages: Record<string, { text: string; error?: boolean }> = {
  ok: { text: "Twitch wurde autorisiert und EventSub ist eingerichtet." },
  partial: { text: "Twitch wurde autorisiert, aber einige EventSub-Abos konnten nicht eingerichtet werden.", error: true },
  skipped_local: { text: "Twitch wurde autorisiert. Die EventSub-Einrichtung folgt beim Bereitstellen." },
  reconcile_failed: { text: "Twitch wurde autorisiert, aber die EventSub-Abos konnten nicht abgeglichen werden.", error: true }
};

export function SettingsPage({ channelId }: { channelId: string }) {
  const [activeSection, setActiveSection] = useState("rules");
  const [ruleTestMount, setRuleTestMount] = useState<HTMLDivElement | null>(null);
  const [rulePreviewCaption, setRulePreviewCaption] = useState<string | null>(null);
  const updateRulePreviewCaption = useCallback((caption: string | null) => setRulePreviewCaption(caption), []);
  const channelsQuery = useQuery({
    queryKey: keys.channels,
    queryFn: ({ signal }) => request<ChannelListResponse>("/api/channels", { signal })
  });
  const channel = channelsQuery.data?.channels.find((item) => item.channelId === channelId);

  useEffect(() => {
    document.body.dataset.activeSection = activeSection;
    document.body.dataset.editorOpen = "false";
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasDirtyDrafts(getDraftSnapshot())) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      delete document.body.dataset.activeSection;
      delete document.body.dataset.editorOpen;
    };
  }, [activeSection]);

  useEventSubResult(channelId);

  if (channelsQuery.isPending) return <main className="channel-picker-main" aria-busy="true" />;
  if (channelsQuery.error instanceof ApiError && channelsQuery.error.status === 401) return <LoginScreen />;
  if (channelsQuery.error) return <main className="channel-picker-main" role="alert">
    <h1>Kanäle konnten nicht geladen werden</h1>
    <p className="panel-intro">Bitte versuche es erneut.</p>
    <button type="button" className="btn-small" onClick={() => { void channelsQuery.refetch(); }}>Erneut laden</button>
  </main>;
  if (!channel || channel.status !== "active") return <NotFound />;

  function selectSection(name: string, focus = false): void {
    if (activeSection === "alerts" && name !== "alerts" && getDraftSnapshot().get("alerts")?.dirty &&
        !window.confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?")) return;
    setActiveSection(name);
    if (focus) window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-section="${name}"]`)?.focus({ preventScroll: true }));
  }

  const panelContent = {
    voice: <VoiceSection channelId={channelId} />,
    topfi: <TopfiSection channelId={channelId} />,
    connection: <ConnectionSection channelId={channelId} />,
    lists: <ListsSection channelId={channelId} />,
    media: <MediaSection channelId={channelId} active={activeSection === "media"} />,
    rules: <RulesSection channelId={channelId} active={activeSection === "rules"} asideMount={ruleTestMount}
      onPreviewCaption={updateRulePreviewCaption} />,
    alerts: <AlertsSection channelId={channelId} active={activeSection === "alerts"} />
  };

  return <>
    <Toasts />
    <div className="app-shell">
      <nav className="side-nav" aria-label="Einstellungen">
        <div className="brand">Alertwerk</div>
        <div role="tablist" aria-label="Einstellungsbereiche">
          {sections.map(([name, label]) => <button
            key={name}
            id={`tab-${name}`}
            type="button"
            role="tab"
            aria-selected={activeSection === name}
            aria-controls={`panel-${name}`}
            data-section={name}
            tabIndex={activeSection === name ? 0 : -1}
            onClick={() => selectSection(name)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const index = sections.findIndex(([section]) => section === name);
              const offset = event.key === "ArrowRight" ? 1 : -1;
              selectSection(sections[(index + offset + sections.length) % sections.length]![0], true);
            }}
          >{label}</button>)}
        </div>
      </nav>
      <div className="workspace">
        <header className="global-header">
          <div className="global-brand">
            <strong>Alertwerk</strong>
            <span>Einstellungen für {channel.displayName || channel.login}</span>
            <span className="sr-only" data-current-section>{sections.find(([name]) => name === activeSection)?.[1]}</span>
          </div>
          <div className="global-status">
            <HeaderOverlayStatus channelId={channelId} />
            <a className="btn-small" href="/channels">Kanäle</a>
            <LogoutButton />
          </div>
        </header>
        <main className="workspace-main">
          <div className="section-layout" data-active-panel={activeSection}>
            <div className="sections">
              {sections.map(([name, label]) => name === "event-log" ? <EventLogSection
                key={name} channelId={channelId} active={activeSection === name}
              /> : <section
                key={name}
                className="panel"
                id={`panel-${name}`}
                role="tabpanel"
                aria-labelledby={`tab-${name}`}
                data-panel={name}
                hidden={activeSection !== name}
              >{panelContent[name as keyof typeof panelContent] ?? <h1 className="panel-title" data-panel-heading={name}>{label}</h1>}</section>)}
            </div>
            <Aside channelId={channelId} activeSection={activeSection} rulePreviewCaption={rulePreviewCaption}
              onRuleTestMount={setRuleTestMount} />
          </div>
        </main>
      </div>
    </div>
    <SaveBar activeSection={activeSection} />
  </>;
}

function useEventSubResult(channelId: string): void {
  const [enabled] = useState(() => {
    const status = new URLSearchParams(window.location.search).get("eventsub");
    return status !== null && Object.hasOwn(eventSubMessages, status);
  });
  const subscriptionsQuery = useSubscriptions(channelId, { enabled });
  const sessionQuery = useSessionChannels({ enabled });
  const parsedResult = useRef(false);
  const pendingStatus = useRef<string | null>(null);

  useEffect(() => {
    if (!parsedResult.current) {
      parsedResult.current = true;
      const params = new URLSearchParams(window.location.search);
      const status = params.get("eventsub");
      if (!status || !Object.hasOwn(eventSubMessages, status)) return;
      pendingStatus.current = status;
      params.delete("eventsub");
      const query = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
    }

    const status = pendingStatus.current;
    const subscriptions = subscriptionsQuery.data;
    const user = sessionQuery.data;
    if (!status || !subscriptions || !user) return;
    pendingStatus.current = null;
    const expectedSyncStatus: Record<string, string> = {
      ok: "ok", partial: "partial", skipped_local: "skipped_local", reconcile_failed: "failed"
    };
    const sync = subscriptions.sync;
    const updatedAt = sync?.updatedAt;
    const channel = user.channels?.find((item) => (item.channelId ?? item.channel_id) === channelId);
    const age = Date.now() - (updatedAt ?? Number.NaN);
    if (sync?.status !== expectedSyncStatus[status] || !Number.isSafeInteger(updatedAt) || age < 0 ||
        age > 10 * 60 * 1_000 || channel?.oauth?.status !== "authorized") return;
    const result = eventSubMessages[status]!;
    toast(result.text, result.error ? "error" : "status");
  }, [channelId, subscriptionsQuery.data, sessionQuery.data]);
}
