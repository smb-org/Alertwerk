import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EVENT_TYPES } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useSavedSceneSize } from "../data/scene-size";
import { useWrite } from "../data/writes";
import { useTopfiStatus, delegationOff } from "../editor/topfi-status";
import { ObsHint } from "../scenes/ObsHint";
import { connectionOf, connectionTexts, isStatusUnknown } from "../scenes/scene-connection";
import { useScenes } from "../scenes/scene-data";
import { sceneErrorText } from "../scenes/scene-texts";
import "../styles/scenes.css";
import { eventLabels } from "../labels";
import { copyText } from "../shell/clipboard";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { followView } from "../shell/Rail";
import { hashOf } from "../shell/views";
import { reportTest, type TestAccepted } from "../live/test-result";
import { channelError } from "./channel-errors";
import { confirmLive } from "../shell/live-ask";
import { Station, type StationState } from "./Station";
import {
  overlayOutdatedHints, overlayState, type ConnectionLinks, useConnectionLinks, useConnectionStatus, useSessionChannels, useSubscriptions
} from "./connection-data";

interface LimitsDraft {
  queueMax: string; chatCap: string; timezone: string; waveThreshold: string; waveWindow: string; revision: number;
}
interface ConfigResponse { config?: Record<string, unknown>; revision?: number }

// Vorgaben und Grenzen wie im Server (`prepareSettingsConfig`, `recordFollowWave`).
const LIMITS = {
  queueMax: { min: 1, max: 100, fallback: 20 }, chatCap: { min: 1, max: 1000, fallback: 10 },
  waveThreshold: { min: 1, max: 1000, fallback: 10 }, waveWindow: { min: 1, max: 3600, fallback: 60 }
} as const;
const DEFAULT_TIMEZONE = "Europe/Berlin";
export const genericTestTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");

const authLabels: Record<string, string> = {
  authorized: "Verbunden", active: "Verbunden", not_authorized: "Nicht autorisiert", missing_scopes: "Berechtigung fehlt"
};
const syncLabels: Record<string, string> = {
  ok: "Aktuell", partial: "Teilweise synchronisiert", failed: "Synchronisierung fehlgeschlagen",
  retrying: "Wird erneut versucht", reauthorize: "Neue Autorisierung nötig", skipped_local: "Folgt beim Bereitstellen",
  unknown: "Noch nicht abgeglichen"
};
// Fehlende Dienste mit Name und Folge.
const serviceLabels: Record<string, string> = {
  claude: "KI-Texte", google_tts: "Sprachausgabe", chat_reply: "Chat-Antworten", webhook_encryption: "Webhooks"
};

function limitValid(value: string, limit: { min: number; max: number }): boolean {
  return /^[0-9]{1,4}$/u.test(value.trim()) && Number(value) >= limit.min && Number(value) <= limit.max;
}

function limitsFrom(response: ConfigResponse | undefined): LimitsDraft {
  const read = (value: unknown, limit: { fallback: number }) => String(typeof value === "number" ? value : limit.fallback);
  const config = response?.config;
  const wave = (config?.follow_wave ?? {}) as { threshold?: unknown; window_s?: unknown };
  return {
    queueMax: read(config?.queue_max, LIMITS.queueMax), chatCap: read(config?.chat_global_cap_per_min, LIMITS.chatCap),
    timezone: typeof config?.timezone === "string" ? config.timezone : DEFAULT_TIMEZONE,
    waveThreshold: read(wave.threshold, LIMITS.waveThreshold), waveWindow: read(wave.window_s, LIMITS.waveWindow),
    revision: response?.revision ?? 1
  };
}

/** `role`: eigene Rolle im Kanal. Eine neue Goal-Adresse erlaubt der Server nur Besitzer und Super-Admin. */
export function ConnectionSection({ channelId, role, active = true, onOpenScenes, neverAuthorized = false, foreign = false }: {
  channelId: string; role: string; active?: boolean; onOpenScenes?: () => void; neverAuthorized?: boolean; foreign?: boolean;
}) {
  const api = `/api/c/${encodeURIComponent(channelId)}`;
  const queryClient = useQueryClient();
  const rotates = role === "owner" || role === "admin";
  const status = useConnectionStatus(channelId);
  const subscriptions = useSubscriptions(channelId);
  const links = useConnectionLinks(channelId);
  const scenes = useScenes(channelId, { enabled: active });
  const session = useSessionChannels();
  const topfi = useTopfiStatus(channelId, {});
  const [busy, setBusy] = useState<string | null>(null);

  const configQuery = useQuery({
    queryKey: keys.config(channelId),
    queryFn: ({ signal }) => request<ConfigResponse>(`${api}/config`, { signal })
  });
  const configReady = configQuery.data?.revision !== undefined;
  const serverLimits = useMemo(() => limitsFrom(configQuery.data), [configQuery.data]);
  const configWrite = useWrite<Record<string, unknown>, ConfigResponse>({
    channelId,
    resource: "config",
    draftSection: "connection",
    fn: (body) => request<ConfigResponse>(`${api}/config`, { method: "PUT", body })
  });
  const ok = (draft: LimitsDraft) => ({
    queueMax: limitValid(draft.queueMax, LIMITS.queueMax), chatCap: limitValid(draft.chatCap, LIMITS.chatCap),
    waveThreshold: limitValid(draft.waveThreshold, LIMITS.waveThreshold),
    waveWindow: limitValid(draft.waveWindow, LIMITS.waveWindow)
  });
  const limits = useDraft("connection", serverLimits, {
    validate: (draft) => configReady && !configWrite.isPending && Object.values(ok(draft)).every(Boolean),
    save: async (draft, confirmed) => {
      const body: Record<string, unknown> = { expected_revision: draft.revision };
      if (draft.queueMax.trim() !== serverLimits.queueMax) body.queue_max = Number(draft.queueMax);
      if (draft.chatCap.trim() !== serverLimits.chatCap) body.chat_global_cap_per_min = Number(draft.chatCap);
      if (draft.timezone !== serverLimits.timezone) body.timezone = draft.timezone;
      if (draft.waveThreshold.trim() !== serverLimits.waveThreshold || draft.waveWindow.trim() !== serverLimits.waveWindow) {
        body.follow_wave = { threshold: Number(draft.waveThreshold), window_s: Number(draft.waveWindow) };
      }
      const saved = await configWrite.run(body, confirmed);
      if (!saved) throw new Error("Die Änderungen konnten nicht gespeichert werden.");
      toast("Änderungen gespeichert.");
      return limitsFrom(saved);
    }
  });
  const valid = ok(limits.draft);
  const edit = (patch: Partial<LimitsDraft>) => limits.setDraft({ ...limits.draft, ...patch });
  const timezones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);

  const testWrite = useWrite<{ event_type: string }, TestAccepted>({
    channelId,
    resource: "test",
    ask: "test",
    fn: (body) => request<TestAccepted>(`${api}/test`, { method: "POST", body }),
    onSaved: (sent) => { toast("Test gesendet."); void reportTest(channelId, sent); },
    onError: (error) => toast(`Test konnte nicht gesendet werden: ${channelError(error)}`, "error")
  });
  const [eventType, setEventType] = useState<string>(genericTestTypes[0] ?? "alertwerk.test");
  const sendTest = () => { void testWrite.run({ event_type: eventType }).catch(() => undefined); };

  const owner = session.data?.channels?.find((entry) => (entry.channelId ?? entry.channel_id) === channelId);
  const state = status.data;
  const configured = state?.configured ?? {};
  const missing = Object.entries(configured).filter(([, ready]) => !ready).map(([key]) => serviceLabels[key] ?? key);
  const unconfigured = (state?.unconfigured?.length ?? 0) > 0;
  const authStatus = owner?.oauth?.status ?? (unconfigured ? "missing_scopes" : "authorized");
  const authBroken = owner?.oauth?.status === "not_authorized" || owner?.oauth?.status === "missing_scopes";
  const sync = subscriptions.data?.sync?.status;
  const failedTypes = (subscriptions.data?.sync?.failedTypes ?? []).map((type) => eventLabels[type] ?? type);
  const syncBroken = sync === "failed" || sync === "partial" || sync === "reauthorize";
  const subscriptionCount = subscriptions.data?.subscriptions?.ids?.length;
  const eventTypeCount = genericTestTypes.length;
  const socket = state?.overlay_socket;
  const overlayDown = socket?.connected === false;
  const overlayUnready = overlayState(socket, status.isError) === "unready";
  const outdatedHints = overlayOutdatedHints(socket, status.isError);
  const outdated = outdatedHints.length > 0;
  const linksByKind = links.data?.links ?? {};
  const sceneList = scenes.data;
  const isUnknown = isStatusUnknown(status);

  async function refreshConnection(): Promise<void> {
    await Promise.all([status.refetch(), links.refetch(), scenes.refetch(), session.refetch(),
      subscriptions.refetch()]);
  }

  async function copyGoalUrl(url: string): Promise<void> {
    await copyText(url, { success: "Goal-Browserquellen-URL kopiert.", failure: "Die URL konnte nicht kopiert werden." });
  }

  async function reconcile(): Promise<void> {
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    setBusy("reconcile");
    try {
      const result = await request<{ failedTypes?: string[] }>(`${api}/subscriptions/reconcile`, { method: "POST", body: {} });
      const failed = (result?.failedTypes ?? []).map((type) => eventLabels[type] ?? type);
      toast(failed.length ? `Nicht eingerichtet: ${failed.join(", ")}` : "Abos abgeglichen.", failed.length ? "error" : "status");
    } catch (error) {
      toast(`Abos wurden nicht abgeglichen: ${channelError(error)}`, "error");
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: keys.subscriptions(channelId) });
    }
  }

  /** Nur der Goal-Link: Die Adresse einer Szene erneuert man unter „Szenen“. */
  async function rotateGoal(): Promise<void> {
    const ok = confirmLive("rotate", "Neue Goal-Adresse erzeugen? Die alte funktioniert dann nicht mehr. " +
      "Trage die neue danach in OBS ein.");
    if (ok !== true && !(await ok)) return;
    setBusy("goal");
    try {
      const { url } = await request<{ url?: string }>(`${api}/links/goal/rotate`, { method: "POST", body: {} });
      // Die alte Adresse gilt nicht mehr: Die neue steht sofort da, auch wenn das Nachladen scheitert.
      await queryClient.cancelQueries({ queryKey: keys.links(channelId) });
      if (url) queryClient.setQueryData<ConnectionLinks>(keys.links(channelId),
        (current) => ({ ...current, links: { ...current?.links, goal: url } }));
      await queryClient.invalidateQueries({ queryKey: keys.links(channelId) });
      toast("Neue Goal-Adresse erzeugt. Trage sie in OBS ein.");
    } catch (error) {
      toast(`Die Adresse wurde nicht geändert: ${channelError(error)}`, "error");
    } finally { setBusy(null); }
  }

  const reconcileButton = (className: string) => <button type="button" className={className} disabled={busy !== null}
    data-reconcile onClick={() => { void reconcile(); }}>{busy === "reconcile" ? "Wird abgeglichen …" : "Abos neu abgleichen"}</button>;
  // Bei Twitch zustimmen kann nur, wem der Kanal gehört; alle anderen bekämen dort eine Fehlerseite.
  const authorizeLink = (className: string) => foreign ? null :
    <a className={className} href={`/auth/authorize?c=${encodeURIComponent(channelId)}`}>
      {neverAuthorized ? "Mit Twitch verbinden" : "Neu autorisieren"}</a>;

  // Nur was wirklich bekannt ist, zählt als offen.
  const open = [authBroken, syncBroken, missing.length > 0, overlayDown || overlayUnready || outdated].filter(Boolean).length;
  const known = status.data !== undefined && subscriptions.data !== undefined;
  // Endgültig gescheitert, nicht nur noch unterwegs.
  const subscriptionsFailed = subscriptions.isError && !subscriptions.data;
  const summary = known ? (open === 0 ? "Alles bereit" : open === 1 ? "1 Punkt offen" : `${String(open)} Punkte offen`)
    : status.isError && !status.data ? "Status nicht abrufbar"
    : !subscriptionsFailed ? "Wird geprüft …"
    : open === 0 ? "Abos nicht abrufbar"
    : `${open === 1 ? "1 Punkt" : `${String(open)} Punkte`} offen, Abos nicht abrufbar`;
  const ownerMustAuthorize = "Der Besitzer muss neu autorisieren.";

  const detailLines: Array<{ title: string; detail: string; state?: "ok" | "error" | "warning" }> = [
    { title: "Kanalinhaber", detail: typeof owner?.login === "string" ? owner.login : "Kanal verbunden" },
    { title: "Autorisierung", detail: authLabels[authStatus] ?? "Prüfen erforderlich",
      state: authStatus === "not_authorized" || authStatus === "missing_scopes" ? "error" : "ok" },
    { title: "EventSub-Abos", detail: subscriptionCount === undefined
      ? "Nicht verfügbar" : `${String(subscriptionCount)} / ${String(eventTypeCount)}` },
    { title: "Aktionen", detail: missing.length === 0 ? "Bereit" : "Teilweise verfügbar",
      state: missing.length === 0 ? "ok" : "warning" },
    ...(sync ? [{ title: "EventSub-Synchronisierung", detail: syncLabels[sync] ?? "Status nicht verfügbar",
      state: sync === "ok" ? "ok" as const : sync === "failed" ? "error" as const : "warning" as const }] : []),
    ...(owner?.oauth?.scopes?.length ? [{ title: "Berechtigungen", detail: `${String(owner.oauth.scopes.length)} aktiv` }] : [])
  ];

  const queueSize = state?.queue_size;
  const lastAlert = state?.last_alert;
  let lastAlertText = "—";
  if (typeof lastAlert === "string") lastAlertText = lastAlert;
  else if (lastAlert && Number.isSafeInteger(lastAlert.at) && typeof lastAlert.type === "string") {
    const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(new Date(lastAlert.at!));
    lastAlertText = `${eventLabels[lastAlert.type] ?? "Weiteres Ereignis"} · ${time}`;
  }

  const delegating = topfi.data?.configured === true && !delegationOff(topfi.data);

  const goalUrl = linksByKind.goal;
  const linksFailed = links.isError && typeof goalUrl !== "string";
  const size = useSavedSceneSize(channelId);
  // Mit mehreren Szenen hat jede ihre Größe, hier steht dann keine einzelne.
  const oneSize = (sceneList?.length ?? status.data?.scenes?.length ?? 1) > 1 ? null : size;
  const scenesLink = (className: string) => <a className={className} href={hashOf("scene")}
    onClick={onOpenScenes && ((event) => followView(event, onOpenScenes))}>Zu den Szenen</a>;

  const number = (field: "queueMax" | "chatCap" | "waveThreshold" | "waveWindow", id: string, label: string,
    help: string, attribute: string) => <div className="ch-field">
    <label htmlFor={id}>{label}</label>
    <input id={id} type="number" min={LIMITS[field].min} max={LIMITS[field].max} step={1} disabled={!configReady}
      aria-invalid={!valid[field]} aria-describedby={`${id}-help`} value={limits.draft[field]} {...{ [attribute]: "" }}
      onChange={(event) => edit({ [field]: event.currentTarget.value })} />
    <p id={`${id}-help`} data-kind={valid[field] ? "ok" : "error"}>{help}{" "}
      {valid[field] ? `Erlaubt: ${String(LIMITS[field].min)} bis ${String(LIMITS[field].max)}.`
        : `Nur ganze Zahlen von ${String(LIMITS[field].min)} bis ${String(LIMITS[field].max)}.`}</p>
  </div>;

  // Erledigt ist nur, was der Server bestätigt; beim Laden bleibt alles grau.
  const twitchState: StationState = authBroken ? "broken" : owner?.oauth?.status === "authorized" ? "ok" : "unknown";
  const eventsState: StationState = syncBroken ? "broken" : sync === "ok" ? "ok" : "unknown";
  const alertwerkState: StationState = missing.length ? "broken" : status.data ? "ok" : "unknown";
  const obsState: StationState = overlayDown || overlayUnready || outdated ? "broken" : socket?.connected ? "ok" : "unknown";

  return <div className="ch-page">
    <h1 className="sr-only" data-panel-heading="connection">Verbindung und Status</h1>
    <div className="ch-summary">
      <h2 data-connection-summary>{summary}</h2>
      <p>Warteschlange: <span data-aside-queue>{Number.isFinite(queueSize) ? queueSize : "—"}</span>
        {" · "}Letzter Alert: <span data-aside-last-alert>{lastAlertText}</span></p>
    </div>

    <ol className="ch-track" aria-label="Weg eines Ereignisses">
      <Station label="Twitch" state={twitchState} next={eventsState}>
        <span>{authBroken ? "Autorisierung fehlt" : "Angemeldet"}</span>
        {authBroken && (foreign ? <span>{neverAuthorized ? "Der Besitzer muss den Kanal mit Twitch verbinden."
          : ownerMustAuthorize}</span> : authorizeLink("ch-primary"))}
      </Station>
      <Station label="Ereignisse von Twitch" state={eventsState} next={alertwerkState} path={twitchState}>
        <span>{subscriptionsFailed ? "Abos nicht abrufbar" : syncBroken
          ? failedTypes.length ? `Nicht eingerichtet: ${failedTypes.join(", ")}` : syncLabels[sync!]
          : sync === "ok" ? "Kommen an" : syncLabels[sync ?? "unknown"] ?? "Status nicht verfügbar"}</span>
        {syncBroken && (sync === "reauthorize" ? authorizeLink(authBroken ? "ch-button" : "ch-primary")
          : reconcileButton(authBroken ? "ch-button" : "ch-primary"))}
        {sync === "reauthorize" && foreign && !authBroken && <span>{ownerMustAuthorize}</span>}
      </Station>
      <Station label="Alertwerk" state={alertwerkState} next={obsState}>
        <span>{missing.length ? `Ohne ${missing.join(", ")}: auf dem Server nicht eingerichtet`
          : status.data ? "Bereit" : "Wird geprüft …"}</span>
        <a className="ch-link" href="#kanal/topfi">{delegating ? "Übergabe an Topfi aktiv" : "Topfi"}</a>
      </Station>
      <Station label="OBS" state={obsState}>
        <span>{outdated ? "Overlay veraltet: Browserquelle neu laden" : overlayUnready
          ? "Overlay nicht bereit: Browserquelle neu laden" : overlayDown
          ? "Keine Szene verbunden: Adresse in OBS eintragen" : socket?.connected ? "Verbunden" : "Status unbekannt"}</span>
        {overlayDown && scenesLink(authBroken || syncBroken ? "ch-button" : "ch-primary")}
      </Station>
    </ol>

    <div className="ch-columns">
      <section className="ch-column">
        <h2>OBS-Browserquellen</h2>
        {sceneList ? <ul className="ch-scenes" aria-label="Szenen">
          {sceneList.map((scene) => {
            const connection = connectionOf(scene, status.data, isUnknown);
            return <li key={scene.key}><span className="ch-scene-name">{scene.name}</span>
              <span className="sc-state" data-state={connection}><i aria-hidden="true" />{connectionTexts[connection]}</span></li>;
          })}
        </ul> : scenes.isError ? <p className="ch-warning" role="alert">
          Szenen konnten nicht geladen werden. {sceneErrorText(scenes.error)}{" "}
          <button type="button" className="ch-link" onClick={() => { void scenes.refetch(); }}>Erneut laden</button>
        </p> : <p className="ch-scenes-loading">Szenen werden geladen …</p>}
        {scenesLink("ch-link ch-scenes-link")}
        {outdatedHints.map((hint) => <p className="ch-warning" data-overlay-outdated key={hint}>{hint}</p>)}
        <ObsHint />
        {typeof goalUrl === "string" ? <div className="ch-url connection-source-line">
          <label htmlFor="ch-url-goal">Goal-Browserquelle</label>
          <input id="ch-url-goal" type="text" readOnly value={goalUrl} aria-label="Goal-Browserquellen-URL" data-goal-url="" />
          <div className="ch-actions">
            <button type="button" className="ch-link" data-copy-goal-url="" onClick={() => { void copyGoalUrl(goalUrl); }}>
              URL kopieren</button>
            {rotates && <button type="button" className="ch-link" disabled={busy !== null} data-rotate="goal"
              onClick={() => { void rotateGoal(); }}>{busy === "goal" ? "Wird erzeugt …" : "Neue Adresse"}</button>}
          </div>
        </div> : linksFailed && <p className="ch-warning">Der Goal-Link konnte nicht geladen werden.</p>}
        <div data-obs-help>
          <h3 className="sr-only">OBS einrichten</h3>
          <ol className="obs-steps">
            <li>In OBS unter Quellen eine Browserquelle hinzufügen.</li>
            <li>Unter „Szenen“ bei deiner Szene „URL kopieren“ und die Adresse in der Browserquelle einfügen.</li>
            <li>{oneSize ? `Breite ${String(oneSize.w)} und Höhe ${String(oneSize.h)} eintragen und „Audio über OBS steuern“ anhaken.`
              : "Breite und Höhe der Szene eintragen und „Audio über OBS steuern“ anhaken."}</li>
          </ol>
        </div>
        <div className="ch-test" data-generic-test>
          <label htmlFor="ch-test-type">Testen</label>
          <select id="ch-test-type" data-test-type value={eventType} onChange={(event) => setEventType(event.currentTarget.value)}>
            {genericTestTypes.map((type) => <option value={type} key={type}>{eventLabels[type] ?? "Ereignis"}</option>)}
          </select>
          <button type="button" className="ch-button" data-test-send disabled={testWrite.isPending} onClick={sendTest}>
            {testWrite.isPending ? "Wird gesendet …" : "Test senden"}</button>
        </div>
      </section>

      <section className="ch-column">
        <h2>Twitch</h2>
        <dl className="ch-rows connection-links" data-connection-details>
          {detailLines.map((line) => <div key={line.title}><dt>{line.title}</dt>
            <dd data-state={line.state}>{line.detail}</dd></div>)}
        </dl>
        <div className="ch-actions">
          {authorizeLink("ch-link")}
          <button type="button" className="ch-link" data-refresh-connection onClick={() => { void refreshConnection(); }}>
            Anzeige neu laden</button>
          {!syncBroken && reconcileButton("ch-link")}
        </div>
      </section>

      <section className="ch-column" data-limits-card>
        <h2>Grenzen</h2>
        {number("queueMax", "queue-max", "Warteschlange: höchstens (Alerts)",
          "Voll: Der älteste normale Alert verfällt. Warten nur vorrangige, wird der neue verworfen.", "data-queue-max")}
        {number("chatCap", "chat-cap", "Chat-Regeln: höchstens (Auslösungen pro Minute)",
          "Mehr Nachrichten bleiben in dieser Minute ohne Wirkung.", "data-chat-cap")}
        <div className="ch-field">
          <label htmlFor="ch-timezone">Zeitzone</label>
          <select id="ch-timezone" disabled={!configReady} value={limits.draft.timezone} data-timezone
            aria-describedby="ch-timezone-help" onChange={(event) => edit({ timezone: event.currentTarget.value })}>
            {!timezones.includes(limits.draft.timezone) && <option value={limits.draft.timezone}>{limits.draft.timezone}</option>}
            {timezones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </select>
          <p id="ch-timezone-help">Für die Regelbedingung „Uhrzeit und Wochentag“.</p>
        </div>
        <fieldset className="ch-wave">
          <legend>Follow-Welle</legend>
          {number("waveThreshold", "wave-threshold", "Ab (Follows)", "", "data-wave-threshold")}
          {number("waveWindow", "wave-window", "Zeitfenster (Sekunden)", "", "data-wave-window")}
        </fieldset>
      </section>
    </div>
  </div>;
}
