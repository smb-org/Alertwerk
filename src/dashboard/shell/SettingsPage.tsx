import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { Aside } from "../sections/Aside";
import { HeaderOverlayStatus } from "./OverlayStatus";
import { ConnectionSection } from "../sections/ConnectionSection";
import { TopfiSection } from "../sections/TopfiSection";
import { TeamSection } from "../sections/TeamSection";
import { VoiceSection } from "../sections/VoiceSection";
import { ChannelHeader, canOpenChannel, channelIdentity, isInvitedGuest, useChannelTitle, type ChannelListResponse } from "./ChannelHeader";
import { LoginScreen } from "./LoginScreen";
import { NotFound } from "./NotFound";
import { AlertsSection } from "../editor/AlertsSection";
import { RulesSection } from "../rules/RulesSection";
import { SaveBar } from "./SaveBar";
import { getDraftSnapshot, hasDirtyDrafts } from "./drafts";
import { LiveAsk } from "./live-ask";
import { LiveBlock } from "./LiveBlock";
import { PlaceHead, Rail } from "./Rail";
import { useViewHistory } from "./useViewHistory";
import { placeOf, places, type ViewId } from "./views";
import { toast } from "./toast";
import { Toasts } from "./Toasts";
import { ListsSection } from "../sections/ListsSection";
import { MediaSection } from "../sections/MediaSection";
import { EventLogSection, type EventRequest } from "../event-log/EventLogSection";
import { LiveDesk } from "../live/LiveDesk";
import { CountersSection } from "../sections/CountersSection";
import { useSessionChannels, useSubscriptions } from "../sections/connection-data";
import type { SceneRequest, SceneTarget } from "../editor/SceneView";

const eventSubMessages: Record<string, { text: string; error?: boolean }> = {
  ok: { text: "Twitch wurde autorisiert und EventSub ist eingerichtet." },
  partial: { text: "Twitch wurde autorisiert, aber einige EventSub-Abos konnten nicht eingerichtet werden.", error: true },
  skipped_local: { text: "Twitch wurde autorisiert. Die EventSub-Einrichtung folgt beim Bereitstellen." },
  reconcile_failed: { text: "Twitch wurde autorisiert, aber die EventSub-Abos konnten nicht abgeglichen werden.", error: true }
};

export function SettingsPage({ channelId }: { channelId: string }) {
  const [mediaDetour, setMediaDetour] = useState(false);
  const [sceneRequest, setSceneRequest] = useState<SceneRequest | undefined>();
  const [eventRequest, setEventRequest] = useState<EventRequest | undefined>();
  const [rulePreviewMount, setRulePreviewMount] = useState<HTMLDivElement | null>(null);
  const [ruleTestMount, setRuleTestMount] = useState<HTMLDivElement | null>(null);
  const [activeSection, select, show] = useViewHistory(canLeaveView);
  const channelsQuery = useQuery({
    queryKey: keys.channels,
    queryFn: ({ signal }) => request<ChannelListResponse>("/api/channels", { signal })
  });
  const channel = channelsQuery.data?.channels.find((item) => item.channelId === channelId);

  useEffect(() => {
    document.body.dataset.activeSection = activeSection;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasDirtyDrafts(getDraftSnapshot())) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      delete document.body.dataset.activeSection;
    };
  }, [activeSection]);

  useEffect(() => () => { delete document.body.dataset.editorOpen; }, []);

  useEventSubResult(channelId);
  const openable = channel !== undefined && canOpenChannel(channel);
  const identity = openable ? channelIdentity(channelsQuery.data, channelId) : null;
  useChannelTitle(identity);

  if (channelsQuery.isPending) return <main className="channel-picker-main" aria-busy="true" />;
  if (channelsQuery.error instanceof ApiError && channelsQuery.error.status === 401) return <LoginScreen />;
  if (channelsQuery.error) return <main className="channel-picker-main" role="alert">
    <h1>Kanäle konnten nicht geladen werden</h1>
    <p className="panel-intro">Bitte versuche es erneut.</p>
    <button type="button" className="btn-small" onClick={() => { void channelsQuery.refetch(); }}>Erneut laden</button>
  </main>;
  if (!channel || !identity) return <NotFound />;
  const invited = isInvitedGuest(channel);
  const foreign = identity.ownership === "foreign";

  function selectSection(name: ViewId, focus = false): boolean {
    if (!select(name)) return false;
    if (focus) window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-section="${name}"]`)?.focus({ preventScroll: true }));
    return true;
  }

  function openScene(target?: SceneTarget): void {
    if (selectSection("scene") && target !== undefined) setSceneRequest((current) => ({ id: (current?.id ?? 0) + 1, target }));
  }

  function openEvent(seq: number): void {
    if (selectSection("event-log")) setEventRequest((current) => ({ id: (current?.id ?? 0) + 1, seq }));
  }

  const panelContent = {
    desk: <LiveDesk channelId={channelId} active={activeSection === "desk"} onOpenEvent={openEvent}
      onOpenView={(name) => selectSection(name, true)} />,
    voice: <VoiceSection channelId={channelId} active={activeSection === "voice"} />,
    topfi: <TopfiSection channelId={channelId} active={activeSection === "topfi"}
      foreignChannelName={foreign ? identity.name : null}
      onPlaceInScene={() => openScene("topfi")} onOpenEvent={openEvent} />,
    connection: <ConnectionSection channelId={channelId} role={channel.role} />,
    team: <TeamSection channelId={channelId} role={channel.role} />,
    lists: <ListsSection channelId={channelId} active={activeSection === "lists"} />,
    counters: <CountersSection channelId={channelId} active={activeSection === "counters"} />,
    media: <MediaSection channelId={channelId} active={activeSection === "media"} canPurge={channel.role !== "manager"} />,
    rules: <RulesSection channelId={channelId} active={activeSection === "rules"} asideMount={ruleTestMount}
      previewMount={rulePreviewMount} showInternalEvents={channel.role === "admin"} />,
  };

  const views = places.flatMap((place) => [...place.views]);
  const place = placeOf(activeSection);

  return <>
    <Toasts />
    <LiveAsk channelId={channelId} channelName={identity.name} />
    <div className="app-shell" data-foreign={foreign ? "" : undefined} data-switcher={place.views.length > 1 ? "" : undefined}
      data-invited={invited ? "" : undefined}>
      <Rail view={activeSection} onSelect={(name) => selectSection(name)} />
      <div className="workspace">
        <ChannelHeader identity={identity} channelId={channelId} channels={channelsQuery.data.channels}
          currentSection={views.find((item) => item.id === activeSection)?.label}
          live={<LiveBlock channelId={channelId} invited={invited} />}>
          <SaveBar activeSection={activeSection} />
          <HeaderOverlayStatus channelId={channelId} invited={invited}
            onOpenConnection={() => selectSection("connection", true)} />
        </ChannelHeader>
        {invited && <p className="invited-banner" role="status">
          Noch nicht autorisiert: Twitch-Funktionen (Ereignisse, Chat, Abos) starten erst, wenn der Besitzer den Kanal autorisiert.
        </p>}
        <main className="workspace-main">
          <PlaceHead view={activeSection} onSelect={(name) => selectSection(name)} />
          <div className="section-layout" data-active-panel={activeSection}>
            <div className="sections">
              <AlertsSection channelId={channelId}
                active={activeSection === "alerts" || activeSection === "scene"}
                editorActive={activeSection === "alerts"}
                activeSection={activeSection === "scene" ? "scene" : activeSection === "alerts" ? "alerts" : "inactive"}
                sceneRequest={sceneRequest}
                onOpenScene={openScene} canOpenAlerts={() => canLeaveView(activeSection, "alerts")}
                onOpenAlerts={() => show("alerts")}
                onOpenTopfiSettings={() => selectSection("topfi")}
                onOpenMedia={() => { setMediaDetour(true); show("media"); }}
                resumeDraft={mediaDetour} onDraftResumed={() => setMediaDetour(false)} />
              <EventLogSection channelId={channelId} active={activeSection === "event-log"} request={eventRequest} />
              {views.filter((item) => item.id in panelContent).map((item) => <section key={item.id} className="panel"
                id={`panel-${item.id}`} aria-label={item.label} data-panel={item.id} hidden={activeSection !== item.id}
              >{panelContent[item.id as keyof typeof panelContent]}</section>)}
            </div>
            <Aside activeSection={activeSection} onRulePreviewMount={setRulePreviewMount}
              onRuleTestMount={setRuleTestMount} />
          </div>
        </main>
      </div>
    </div>
  </>;
}

/** Alerts und Szene verlieren ungespeicherte Änderungen nur nach Rückfrage, egal über welchen Weg gewechselt wird. */
function canLeaveView(from: ViewId, to: ViewId): boolean {
  if ((from !== "alerts" && from !== "scene") || from === to || !getDraftSnapshot().get(from)?.dirty) return true;
  return window.confirm(from === "scene"
    ? "In der Szene gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?"
    : "Im Alert-Editor gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?");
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
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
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
