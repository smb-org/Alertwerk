import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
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
import { createLeaveAsk } from "./leave-ask";
import { LeaveDialog } from "./LeaveDialog";
import { LiveAsk } from "./live-ask";
import { LiveBlock } from "./LiveBlock";
import { PlaceHead, Rail } from "./Rail";
import { revealAnchor, viewOfTarget, type Jump, type JumpTarget } from "./jump";
import { Icon } from "./icons";
import { QuickSearch } from "../search/QuickSearch";
import { useSearchShortcut } from "../search/shortcut";
import { useViewHistory } from "./useViewHistory";
import { isSameAddress, placeOf, places, type ViewAddress, type ViewId } from "./views";
import { toast } from "./toast";
import { Toasts } from "./Toasts";
import { ListsSection } from "../sections/ListsSection";
import { MediaSection } from "../sections/MediaSection";
import { EventLogSection, type EventRequest } from "../event-log/EventLogSection";
import { LiveDesk } from "../live/LiveDesk";
import { CountersSection } from "../sections/CountersSection";
import { WidgetsSection } from "../widgets/WidgetsSection";
import { useSessionChannels, useSubscriptions } from "../sections/connection-data";
import { setOpenChanges } from "../changes/restore";
import { ChangesSection } from "../changes/ChangesSection";
import { trashHeadingId } from "../sections/MediaTrash";
import { scenesQueryOptions } from "../scenes/scene-data";
import { widgetTarget, type SceneRequest, type SceneTarget } from "../scenes/scene-geometry";
import { MAIN_SCENE, sceneOfTopfi } from "../scenes/scene-places";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";

const eventSubMessages: Record<string, { text: string; error?: boolean }> = {
  ok: { text: "Twitch wurde autorisiert und EventSub ist eingerichtet." },
  partial: { text: "Twitch wurde autorisiert, aber einige EventSub-Abos konnten nicht eingerichtet werden.", error: true },
  skipped_local: { text: "Twitch wurde autorisiert. Die EventSub-Einrichtung folgt beim Bereitstellen." },
  reconcile_failed: { text: "Twitch wurde autorisiert, aber die EventSub-Abos konnten nicht abgeglichen werden.", error: true }
};

export function SettingsPage({ channelId }: { channelId: string }) {
  const [mediaDetour, setMediaDetour] = useState(false);
  const queryClient = useQueryClient();
  const [sceneRequest, setSceneRequest] = useState<SceneRequest | undefined>();
  const sceneRequests = useRef(0);
  const [sceneBackVersion, setSceneBackVersion] = useState(0);
  const [leave] = useState(createLeaveAsk);
  const [eventRequest, setEventRequest] = useState<EventRequest | undefined>();
  const { view: activeSection, detail, select, show } = useViewHistory(canLeaveView);

  /**
   * Alerts und Szenen verlieren ungespeicherte Änderungen nur nach Rückfrage, egal über welchen Weg gewechselt wird. Das
   * gilt auch von einer Szene zur nächsten und zur Liste. Bei der Szene fragt `LeaveDialog`; er holt den Wechsel mit
   * `proceed` nach. `name` nennt ein Ziel, das die Adresse allein nicht kennt.
   */
  function canLeaveView(from: ViewAddress, to: ViewAddress, proceed: () => void, name?: string): boolean {
    if ((from.view !== "alerts" && from.view !== "scene") || isSameAddress(from, to) || !getDraftSnapshot().get(from.view)?.dirty) return true;
    if (from.view === "alerts") return window.confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?");
    leave.ask({ destination: name ?? destinationOf(to), proceed });
    return false;
  }

  // Jeder Wechsel, der stattfindet, beendet einen ausstehenden: Sonst überholte ihn der frühere, sobald das Speichern fertig ist.
  useLayoutEffect(() => leave.cancel, [activeSection, detail, leave]);

  function destinationOf({ view, detail: part }: ViewAddress): string {
    if (view === "desk") return "das Pult";
    if (view !== "scene") return placeOf(view).views.find((item) => item.id === view)!.label;
    if (part === null) return "die Liste der Szenen";
    const scenes = queryClient.getQueryData<OverlayInfo[]>(scenesQueryOptions(channelId).queryKey);
    return scenes?.find(({ key }) => key === part)?.name ?? "eine andere Szene";
  }
  // Gilt nur, bis man die Szene verlässt: Wer später zurückkommt, wählt neu.
  if (sceneRequest && (activeSection !== "scene" || detail !== sceneRequest.scene)) setSceneRequest(undefined);
  const channelsQuery = useQuery({
    queryKey: keys.channels,
    queryFn: ({ signal }) => request<ChannelListResponse>("/api/channels", { signal })
  });
  const channel = channelsQuery.data?.channels.find((item) => item.channelId === channelId);
  const [jump, setJump] = useState<Jump | undefined>();
  const [searching, setSearching] = useState(false);
  const searchOrigin = useRef<Element | null>(null);
  const openSearch = () => { searchOrigin.current = document.activeElement; setSearching(true); };
  useSearchShortcut(openSearch);
  // „Rückgängig“ im Toast braucht denselben Ortswechsel wie die Leiste.
  useEffect(() => {
    setOpenChanges((then) => {
      setSceneBackVersion((version) => version + 1);
      select("changes", null, then);
    });
    return () => setOpenChanges(null);
  }, [select]);
  // Die Zahl am Umschalter „Papierkorb“ setzt die Liste der Änderungen, hier wird nur mitgelesen.
  const deletedCount = useQuery<number>({ queryKey: keys.deletedCount(channelId), enabled: false }).data;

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

  useEffect(() => {
    const expireSceneBack = () => setSceneBackVersion((version) => version + 1);
    window.addEventListener("popstate", expireSceneBack);
    return () => window.removeEventListener("popstate", expireSceneBack);
  }, []);

  useEffect(() => () => { delete document.body.dataset.editorOpen; }, []);

  useEventSubResult(channelId);
  const openable = channel !== undefined && canOpenChannel(channel);
  // „In der Szene platzieren“ auf der Seite Topfi führt in seine Szene.
  const isTopfiShown = openable && activeSection === "topfi";
  useEffect(() => {
    if (isTopfiShown) void queryClient.prefetchQuery(scenesQueryOptions(channelId));
  }, [channelId, isTopfiShown, queryClient]);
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

  /** `then` läuft, sobald gewechselt ist, nach einer Rückfrage also erst mit ihrem Ja; `true`, wenn sofort. */
  function selectSection(name: ViewId, focus = false, part: string | null = null, then?: () => void, label?: string): boolean {
    return select(name, part, () => {
      setSceneBackVersion((version) => version + 1);
      if (focus) window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-section="${name}"]`)?.focus({ preventScroll: true }));
      then?.();
    }, label);
  }

  function showSection(name: ViewId): void {
    setSceneBackVersion((version) => version + 1);
    show(name);
  }

  /** Die Szene, in der das Ziel liegt, sonst die erste; `null`, solange die Liste dafür fehlt. */
  function sceneOf(target: SceneTarget | undefined): string | null {
    if (typeof target !== "string") return MAIN_SCENE;
    if (target === "topfi") {
      const { queryKey } = scenesQueryOptions(channelId);
      const scenes = queryClient.getQueryData<OverlayInfo[]>(queryKey);
      // Nach einem Fehler nicht auf die nächsten Versuche warten.
      return scenes || queryClient.getQueryState(queryKey)?.fetchFailureCount ? sceneOfTopfi(scenes) : null;
    }
    // Der Server nennt die Plätze in der Reihenfolge der Szenen.
    return queryClient.getQueryData<WidgetView[]>(keys.widgets(channelId))
      ?.find(({ id }) => target === widgetTarget({ id }))?.places[0]?.overlay ?? MAIN_SCENE;
  }

  /** Öffnet den Editor einer Szene, mit `target` ist es dort gewählt. */
  function openScene(target?: SceneTarget, scene = sceneOf(target), focus = false, add?: string): void {
    if (scene === null) {
      const from = window.location.href;
      void queryClient.fetchQuery(scenesQueryOptions(channelId)).catch(() => undefined).then((scenes) => {
        // Wer inzwischen woanders ist, bleibt dort.
        if (window.location.href === from) openScene(target, sceneOfTopfi(scenes), focus);
      });
      return;
    }
    selectSection("scene", focus, scene, target === undefined ? undefined : () => {
      sceneRequests.current += 1;
      setSceneRequest({ id: sceneRequests.current, target, scene, add });
    });
  }

  function openEvent(seq: number): void {
    selectSection("event-log", false, null, () => setEventRequest((current) => ({ id: (current?.id ?? 0) + 1, seq })));
  }

  function closeSearch(): void {
    setSearching(false);
    if (searchOrigin.current instanceof HTMLElement) searchOrigin.current.focus({ preventScroll: true });
  }

  /** Derselbe Weg wie beim Klick in der Leiste, samt Rückfrage; die Seite wählt dann selbst die Stelle. */
  function jumpTo(target: JumpTarget): void {
    if (target.kind === "scene") {
      // Ein Ziel fokussiert der Editor selbst.
      openScene(target.target, target.scene, target.target === undefined);
      return;
    }
    // Der Dialog beim Verlassen nennt das Widget, nicht nur „Widgets“.
    const widget = target.kind === "widget" ? queryClient.getQueryData<WidgetView[]>(keys.widgets(channelId))
      ?.find(({ id }) => id === target.widgetId)?.name : undefined;
    // Eine Regel fokussiert ihre Zeile selbst.
    selectSection(viewOfTarget(target), target.kind !== "rule" && target.kind !== "newRule", null, () => {
      setJump((current) => ({ ...target, id: (current?.id ?? 0) + 1 }));
      if (target.kind === "view" && target.anchor) revealAnchor(target.anchor, target.click);
    }, widget);
  }

  const admin = channel.role === "admin";
  const panelContent = {
    desk: <LiveDesk channelId={channelId} active={activeSection === "desk"} onOpenEvent={openEvent} admin={admin} onJump={jumpTo}
      onOpenView={(name) => selectSection(name, true)} />,
    voice: <VoiceSection channelId={channelId} active={activeSection === "voice"} />,
    topfi: <TopfiSection channelId={channelId} active={activeSection === "topfi"}
      foreignChannelName={foreign ? identity.name : null}
      onPlaceInScene={() => openScene("topfi")} onOpenEvent={openEvent} />,
    connection: <ConnectionSection channelId={channelId} role={channel.role} active={activeSection === "connection"}
      onOpenScenes={() => selectSection("scene", true)} neverAuthorized={channel.status === "invited"} foreign={foreign} />,
    team: <TeamSection channelId={channelId} role={channel.role} />,
    lists: <ListsSection channelId={channelId} active={activeSection === "lists"} jump={jump} />,
    counters: <CountersSection channelId={channelId} active={activeSection === "counters"} jump={jump} />,
    media: <MediaSection channelId={channelId} active={activeSection === "media"} jump={jump} onJump={jumpTo} />,
    rules: <RulesSection channelId={channelId} active={activeSection === "rules"} jump={jump} showInternalEvents={channel.role === "admin"} />,
    widgets: <WidgetsSection channelId={channelId} active={activeSection === "widgets"} jump={jump}
      onPlaceInScene={(id, scene, add) => openScene(`widget:${id}`, scene, false, add)} />,
  };

  const views = places.flatMap((place) => [...place.views]);
  const place = placeOf(activeSection);

  return <>
    <Toasts />
    <LiveAsk channelId={channelId} channelName={identity.name} />
    <LeaveDialog leave={leave} />
    <div className="app-shell" data-foreign={foreign ? "" : undefined} data-switcher={place.views.length > 1 ? "" : undefined}
      data-invited={invited ? "" : undefined}>
      <Rail view={activeSection} onSelect={(name) => selectSection(name)} onSearch={openSearch} />
      <div className="workspace">
        <ChannelHeader identity={identity} channelId={channelId} channels={channelsQuery.data.channels}
          currentSection={activeSection === "changes" ? place.label : views.find((item) => item.id === activeSection)?.label}
          live={<LiveBlock channelId={channelId} invited={invited} />}>
          <SaveBar activeSection={activeSection} />
          <button type="button" className="header-search header-changes" aria-label="Änderungen"
            aria-current={place.id === "changes" ? "page" : undefined} onClick={() => selectSection("changes")}>
            <Icon name="changes" size={22} />
          </button>
          <button type="button" className="header-search" aria-label="Schnellsuche öffnen" onClick={openSearch}>
            <Icon name="search" size={22} />
          </button>
          <HeaderOverlayStatus channelId={channelId}
            onOpenConnection={(then) => selectSection("connection", true, null, then)}
            onOpenScenes={(then) => selectSection("scene", true, null, then)} />
        </ChannelHeader>
        {invited && <p className="invited-banner" role="status">
          Noch nicht autorisiert: Twitch-Funktionen (Ereignisse, Chat, Abos) starten erst, wenn der Besitzer den Kanal autorisiert.
        </p>}
        <main className="workspace-main">
          <PlaceHead view={activeSection} onSelect={(name) => selectSection(name)} counts={{ trash: deletedCount }} />
          <div className="section-layout" data-active-panel={activeSection}>
            <div className="sections">
              <AlertsSection channelId={channelId}
                active={activeSection === "alerts" || activeSection === "scene"}
                editorActive={activeSection === "alerts"}
                activeSection={activeSection === "scene" ? "scene" : activeSection === "alerts" ? "alerts" : "inactive"}
                sceneKey={detail} role={channel.role} sceneRequest={sceneRequest} jump={jump}
                sceneBackVersion={sceneBackVersion}
                onOpenScene={(target, scene) => openScene(target, scene)} onOpenScenes={() => selectSection("scene")}
                leaveForAlert={(name, open) => {
                  if (canLeaveView({ view: activeSection, detail }, { view: "alerts", detail: null }, open, name)) open();
                }}
                onOpenAlerts={(alertId, leaveChecked) => {
                  if (alertId !== undefined) jumpTo({ kind: "alert", alertId });
                  else if (leaveChecked) show("alerts");
                  else selectSection("alerts");
                }}
                onOpenRules={() => selectSection("rules")}
                onOpenTopfiSettings={() => selectSection("topfi")}
                onOpenWidget={(widgetId) => jumpTo({ kind: "widget", widgetId })}
                onOpenMedia={() => { setMediaDetour(true); showSection("media"); }}
                resumeDraft={mediaDetour} onDraftResumed={() => setMediaDetour(false)} />
              <EventLogSection channelId={channelId} active={activeSection === "event-log"} request={eventRequest}
                admin={admin} onJump={jumpTo} />
              {views.filter((item) => item.id in panelContent).map((item) => <section key={item.id} className="panel"
                id={`panel-${item.id}`} aria-label={item.label} data-panel={item.id} hidden={activeSection !== item.id}
              >{panelContent[item.id as keyof typeof panelContent]}</section>)}
              <section className="panel" id="panel-changes" aria-label="Änderungen" data-panel="changes" hidden={place.id !== "changes"}>
                <ChangesSection channelId={channelId} active={place.id === "changes"} trash={activeSection === "trash"}
                  foreign={foreign ? identity.name : null} onShowEvents={() => selectSection("event-log", true)}
                  onShowMediaTrash={() => jumpTo({ kind: "view", view: "media", anchor: `#${trashHeadingId}` })} />
              </section>
            </div>
          </div>
        </main>
      </div>
    </div>
    {searching && <QuickSearch channelId={channelId} admin={admin} onClose={closeSearch}
      onPick={(target) => { closeSearch(); jumpTo(target); }} />}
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
