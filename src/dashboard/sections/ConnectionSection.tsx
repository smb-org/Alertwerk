import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EVENT_TYPES } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useSavedSceneSize } from "../data/scene-size";
import { useWrite } from "../data/writes";
import { useTopfiStatus, delegationOff } from "../editor/topfi-status";
import { adoptSceneUrl } from "../scenes/scene-data";
import { MAIN_SCENE } from "../scenes/scene-places";
import { eventLabels } from "../labels";
import { copyText } from "../shell/clipboard";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { reportTest, type TestAccepted } from "../live/test-result";
import { channelError } from "./channel-errors";
import { confirmLive } from "../shell/live-ask";
import { Station, type StationState } from "./Station";
import {
  overlayOutdatedHints, type ConnectionLinks, useConnectionLinks, useConnectionStatus, useSessionChannels, useSubscriptions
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

/** `role`: eigene Rolle im Kanal. Abos, Abgleich und neue Adressen erlaubt der Server nur Besitzer und Super-Admin. */
export function ConnectionSection({ channelId, role, neverAuthorized = false, foreign = false }: {
  channelId: string; role: string; neverAuthorized?: boolean; foreign?: boolean;
}) {
  const api = `/api/c/${encodeURIComponent(channelId)}`;
  const queryClient = useQueryClient();
  const manages = role === "owner" || role === "admin";
  const status = useConnectionStatus(channelId);
  const subscriptions = useSubscriptions(channelId, { enabled: manages });
  const links = useConnectionLinks(channelId);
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
  const outdatedHints = overlayOutdatedHints(socket, status.isError);
  const outdated = outdatedHints.length > 0;
  const linksByKind = links.data?.links ?? {};
  const overlayUrl = linksByKind.overlay;

  async function refreshConnection(): Promise<void> {
    await Promise.all([status.refetch(), links.refetch(), session.refetch(), ...(manages ? [subscriptions.refetch()] : [])]);
  }

  async function copyUrl(url: string, label: string): Promise<void> {
    await copyText(url, { success: `${label}-Browserquellen-URL kopiert.`, failure: "Die URL konnte nicht kopiert werden." });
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

  async function rotate(kind: "overlay" | "goal", label: string): Promise<void> {
    const ok = confirmLive("rotate", `Neue ${label}-Adresse erzeugen? Die alte funktioniert dann nicht mehr. ` +
      "Trage die neue danach in OBS ein.");
    if (ok !== true && !(await ok)) return;
    setBusy(kind);
    try {
      const { url } = await request<{ url?: string }>(`${api}/links/${kind}/rotate`, { method: "POST", body: {} });
      // Die alte Adresse gilt nicht mehr: Die neue steht sofort da, auch wenn das Nachladen scheitert.
      await queryClient.cancelQueries({ queryKey: keys.links(channelId) });
      if (url) queryClient.setQueryData<ConnectionLinks>(keys.links(channelId),
        (current) => ({ ...current, links: { ...current?.links, [kind]: url } }));
      // „Szenen“ kennt dieselbe Adresse der ersten Szene.
      if (url && kind === "overlay") await adoptSceneUrl(queryClient, channelId, MAIN_SCENE, url);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.links(channelId) }),
        ...(kind === "overlay" ? [queryClient.invalidateQueries({ queryKey: keys.overlays(channelId) })] : [])
      ]);
      toast(`Neue ${label}-Adresse erzeugt. Trage sie in OBS ein.`);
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
  const open = [authBroken, syncBroken, missing.length > 0, overlayDown || outdated].filter(Boolean).length;
  const known = status.data !== undefined && (!manages || subscriptions.data !== undefined);

  const detailLines: Array<{ title: string; detail: string; state?: "ok" | "error" | "warning" }> = [
    { title: "Kanalinhaber", detail: typeof owner?.login === "string" ? owner.login : "Kanal verbunden" },
    { title: "Autorisierung", detail: authLabels[authStatus] ?? "Prüfen erforderlich",
      state: authStatus === "not_authorized" || authStatus === "missing_scopes" ? "error" : "ok" },
    ...(manages ? [{ title: "EventSub-Abos", detail: subscriptionCount === undefined
      ? "Nicht verfügbar" : `${String(subscriptionCount)} / ${String(eventTypeCount)}` }] : []),
    { title: "Aktionen", detail: missing.length === 0 ? "Bereit" : "Teilweise verfügbar",
      state: missing.length === 0 ? "ok" : "warning" },
    ...(manages && sync ? [{ title: "EventSub-Synchronisierung", detail: syncLabels[sync] ?? "Status nicht verfügbar",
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

  const urlRows = (["overlay", "goal"] as const).flatMap((kind): ReactNode[] => {
    const url = linksByKind[kind];
    const label = kind === "overlay" ? "Overlay" : "Goal";
    const hints = (kind === "overlay" ? outdatedHints : [])
      .map((hint) => <p className="ch-warning" data-overlay-outdated key={hint}>{hint}</p>);
    if (typeof url !== "string") return hints;
    return [<div className="ch-url connection-source-line" key={kind}>
      <label htmlFor={`ch-url-${kind}`}>{label}-Browserquelle</label>
      <input id={`ch-url-${kind}`} type="text" readOnly value={url} aria-label={`${label}-Browserquellen-URL`}
        {...(kind === "overlay" ? { "data-connection-overlay-url": "" } : { "data-goal-url": "" })} />
      <div className="ch-actions">
        <button type="button" className="ch-link" onClick={() => { void copyUrl(url, label); }}
          {...(kind === "overlay" ? { "data-copy-connection-overlay-url": "" } : { "data-copy-goal-url": "" })}>URL kopieren</button>
        {manages && <button type="button" className="ch-link" disabled={busy !== null} data-rotate={kind}
          onClick={() => { void rotate(kind, label); }}>{busy === kind ? "Wird erzeugt …" : "Neue Adresse"}</button>}
      </div>
    </div>, ...hints];
  });
  const linksFailed = links.isError && typeof overlayUrl !== "string";
  const size = useSavedSceneSize(channelId);
  const settled = !links.isPending && !linksFailed;
  const urlField = "Overlay-Browserquelle";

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
  const eventsState: StationState = syncBroken ? "broken" : manages && sync === "ok" ? "ok" : "unknown";
  const alertwerkState: StationState = missing.length ? "broken" : status.data ? "ok" : "unknown";
  const obsState: StationState = overlayDown || outdated ? "broken" : socket?.connected ? "ok" : "unknown";

  return <div className="ch-page">
    <h1 className="sr-only" data-panel-heading="connection">Verbindung und Status</h1>
    <div className="ch-summary">
      <h2 data-connection-summary>{!known ? (status.isError ? "Status nicht abrufbar" : "Wird geprüft …")
        : open === 0 ? "Alles bereit" : open === 1 ? "1 Punkt offen" : `${String(open)} Punkte offen`}</h2>
      <p>Warteschlange: <span data-aside-queue>{Number.isFinite(queueSize) ? queueSize : "—"}</span>
        {" · "}Letzter Alert: <span data-aside-last-alert>{lastAlertText}</span></p>
    </div>

    <ol className="ch-track" aria-label="Weg eines Ereignisses">
      <Station label="Twitch" state={twitchState} next={eventsState}>
        <span>{authBroken ? "Autorisierung fehlt" : "Angemeldet"}</span>
        {authBroken && (foreign ? <span>{neverAuthorized ? "Der Besitzer muss den Kanal mit Twitch verbinden."
          : "Der Besitzer muss neu autorisieren."}</span> : authorizeLink("ch-primary"))}
      </Station>
      <Station label="Ereignisse von Twitch" state={eventsState} next={alertwerkState} path={twitchState}>
        <span>{!manages ? "Stand sieht nur der Besitzer" : syncBroken
          ? failedTypes.length ? `Nicht eingerichtet: ${failedTypes.join(", ")}` : syncLabels[sync!]
          : sync === "ok" ? "Kommen an" : syncLabels[sync ?? "unknown"] ?? "Status nicht verfügbar"}</span>
        {syncBroken && (sync === "reauthorize" ? authorizeLink(authBroken ? "ch-button" : "ch-primary")
          : reconcileButton(authBroken ? "ch-button" : "ch-primary"))}
      </Station>
      <Station label="Alertwerk" state={alertwerkState} next={obsState}>
        <span>{missing.length ? `Ohne ${missing.join(", ")}: auf dem Server nicht eingerichtet`
          : status.data ? "Bereit" : "Wird geprüft …"}</span>
        <a className="ch-link" href="#kanal/topfi">{delegating ? "Übergabe an Topfi aktiv" : "Topfi"}</a>
      </Station>
      <Station label="OBS" state={obsState}>
        <span>{outdated ? "Overlay veraltet: Browserquelle neu laden" : overlayDown
          ? "Kein Overlay verbunden: Adresse in OBS eintragen" : socket?.connected ? "Verbunden" : "Status unbekannt"}</span>
        {overlayDown && typeof overlayUrl === "string" &&
          <button type="button" className={authBroken || syncBroken ? "ch-button" : "ch-primary"}
            onClick={() => { void copyUrl(overlayUrl, "Overlay"); }}>Adresse kopieren</button>}
      </Station>
    </ol>

    <div className="ch-columns">
      <section className="ch-column">
        <h2>OBS-Browserquellen</h2>
        {urlRows}
        <div data-obs-help>
          <h3 className="sr-only">OBS einrichten</h3>
          <ol className="obs-steps">
            <li>In OBS unter Quellen eine Browserquelle hinzufügen.</li>
            <li>{linksFailed ? "Die URL konnte nicht geladen werden." : settled && typeof overlayUrl !== "string"
              ? "Die URL erscheint hier nach der Freischaltung." : <>Die URL aus dem Feld <span className="no-break">
                „{typeof overlayUrl === "string" ? <button type="button" className="ch-link" data-obs-url-link
                  onClick={() => document.querySelector<HTMLElement>("[data-copy-connection-overlay-url]")?.focus()}>{urlField}</button>
                  : urlField}“</span> auf dieser Seite einfügen.</>}</li>
            <li>{size ? `Breite ${String(size.w)} und Höhe ${String(size.h)} eintragen.` : "Die Größe steht in der Szene."}</li>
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
          {manages && !syncBroken && reconcileButton("ch-link")}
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
