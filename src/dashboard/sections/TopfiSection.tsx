import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { TopfiScenePreview } from "../editor/TopfiScenePreview";
import { delegationOff, topfiLastLabel, topfiStatusLabel, topfiStatusState, useTopfiStatus, type TopfiStatusResponse } from "../editor/topfi-status";
import { eventLabels } from "../labels";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";

interface TopfiResponse {
  enabled?: boolean;
  preview_media_id?: number | null;
  embed?: { subtitles?: boolean };
}

/** Platziert wird nur in der Szene, deshalb kennt der Entwurf keine Lage. */
interface TopfiDraft {
  enabled: boolean;
  preview_media_id: number | null;
  subtitles: boolean;
}

interface MediaResponse {
  media: Array<{ id: number; kind: string; name: string }>;
}

const emptySecrets = { overlay_url: "", api_url: "", api_key: "" };

const secretErrors: Record<string, string> = {
  topfi_origin_not_allowed: "Diese Adresse ist für Topfi nicht freigegeben.",
  invalid_topfi_secret: "Die Zugangsdaten sind unvollständig oder ungültig."
};

const outcomes: Record<string, { label: string; state: string }> = {
  running: { label: "läuft", state: "warning" },
  played: { label: "gespielt", state: "ok" },
  unconfirmed: { label: "Ende nicht bestätigt", state: "muted" },
  fallback: { label: "Ersatz-Alert", state: "warning" },
  failed: { label: "fehlgeschlagen", state: "error" }
};

/** Der längste der Hinweise unter dem Schalter. Er steht als unsichtbare Reserve im Rahmen, damit nichts springt. */
const HINT_READY = "Topfi läuft im Alert-Overlay. Eine zusätzliche OBS-Quelle ist nicht erforderlich.";

const LOAD_ERROR = "Topfi-Einstellungen konnten nicht geladen werden.";

const LOAD_PAUSED = "Topfi-Einstellungen warten auf die Verbindung.";

function delegationHint(status: TopfiStatusResponse | undefined, failed: boolean): string {
  if (failed) return "Status nicht abrufbar. Ob Zugangsdaten gespeichert sind, ist unbekannt.";
  if (!status?.configured) return status?.credentials_stored
    ? "Die gespeicherten Zugangsdaten sind nicht nutzbar. Bitte neu eintragen."
    : "Zugangsdaten werden für die Delegation benötigt.";
  return delegationOff(status) ? "Das Widget erscheint im Alert-Overlay, sobald die Delegation aktiv ist." : HINT_READY;
}

function toDraft(value: TopfiResponse | undefined): TopfiDraft {
  const previewMediaId = value?.preview_media_id;
  return {
    enabled: value?.enabled === true,
    preview_media_id: typeof previewMediaId === "number" && Number.isSafeInteger(previewMediaId) && previewMediaId > 0
      ? previewMediaId : null,
    subtitles: value?.embed?.subtitles !== false
  };
}

export function TopfiSection({ channelId, active, foreignChannelName, asideMount, onPlaceInScene, onOpenEvent }: {
  channelId: string;
  active: boolean;
  /** Name des Kanals, wenn es nicht der eigene ist. Die Zugangsdaten gelten sofort, deshalb steht er am Knopf. */
  foreignChannelName: string | null;
  asideMount: HTMLElement | null;
  onPlaceInScene: () => void;
  onOpenEvent: (seq: number) => void;
}) {
  const secretsLabel = foreignChannelName === null ? "Zugangsdaten" : `Zugangsdaten für ${foreignChannelName}`;
  const queryClient = useQueryClient();
  const draftStart = useRef<TopfiDraft | null>(null);
  const editedFields = useRef(new Set<keyof TopfiDraft>());
  const topfiQuery = useQuery({
    queryKey: keys.topfi(channelId),
    queryFn: ({ signal }) => request<TopfiResponse>(`/api/c/${encodeURIComponent(channelId)}/topfi`, { signal })
  });
  const mediaQuery = useQuery({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<MediaResponse>(`/api/c/${encodeURIComponent(channelId)}/media`, { signal })
  });
  const statusQuery = useTopfiStatus(channelId, { live: active });
  const topfiWrite = useWrite<TopfiDraft, TopfiResponse>({
    channelId,
    resource: "topfi",
    fn: (value) => {
      if (!topfiQuery.data) throw new Error("Topfi-Einstellungen konnten nicht geladen werden.");
      const startedFrom = draftStart.current ?? toDraft(topfiQuery.data);
      const changed = (field: keyof TopfiDraft) => editedFields.current.has(field) && value[field] !== startedFrom[field];
      return request<TopfiResponse>(`/api/c/${encodeURIComponent(channelId)}/topfi`, { method: "PUT", body: {
        ...(value.enabled !== startedFrom.enabled ? { enabled: value.enabled } : {}),
        ...(changed("preview_media_id") ? { preview_media_id: value.preview_media_id } : {}),
        ...(changed("subtitles") ? { embed: { subtitles: value.subtitles } } : {})
      } });
    }
  });
  const [secretAction, setSecretAction] = useState<"save" | "remove" | null>(null);
  const serverValue = useMemo(() => toDraft(topfiQuery.data), [topfiQuery.data]);
  const draft = useDraft("topfi", serverValue, { validate: () => !topfiWrite.isPending && secretAction !== "remove", save: async (value) => {
    const saved = await topfiWrite.run(value);
    if (!saved) return undefined;
    draftStart.current = toDraft(saved);
    editedFields.current.clear();
    return toDraft(saved);
  } });
  useEffect(() => {
    if (draft.dirty && draftStart.current === null && topfiQuery.data) draftStart.current = structuredClone(serverValue);
  }, [draft.dirty, serverValue, topfiQuery.data]);
  const settings = draft.draft;
  const latestDraft = useRef(draft);
  useLayoutEffect(() => { latestDraft.current = draft; }, [draft]);
  // Vor dem Laden stehen hier nur Vorgaben. Ein Entwurf daraus schaltete beim Speichern eine aktive Delegation aus.
  const settingsLocked = !topfiQuery.data || topfiWrite.isPending || secretAction === "remove";
  // Der Hinweis bleibt während des erneuten Abrufs stehen, bis Daten da sind oder ein neuer Fehler kommt.
  const loadNotice = !topfiQuery.data && (topfiQuery.errorUpdateCount > 0 || topfiQuery.isPaused);
  const retryBusy = topfiQuery.isFetching || topfiQuery.isPaused;
  const retryButton = useRef<HTMLButtonElement>(null);
  const retryHadFocus = useRef(false);
  const settingsCard = useRef<HTMLDivElement>(null);
  // Der Fokus des Knopfs gilt, bis er woandershin wandert. Fällt der Knopf weg, hat `body` den Fokus.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => { if (event.target !== retryButton.current) retryHadFocus.current = false; };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  useEffect(() => {
    if (loadNotice || !topfiQuery.data || !retryHadFocus.current) return;
    retryHadFocus.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    settingsCard.current?.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled)")?.focus();
  }, [loadNotice, topfiQuery.data]);
  const status = statusQuery.data;
  const secretPlaceholder = status?.configured ? "••••••••" : "";
  const previewImages = (mediaQuery.data?.media ?? []).filter((item) => item.kind === "image");
  const check = useConnectionCheck(channelId, statusQuery);

  const [secretDraft, setSecretDraft] = useState(emptySecrets);
  const secretHeading = useRef<HTMLHeadingElement>(null);
  const secretButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const focusAfterAction = useRef<RefObject<HTMLElement | null> | null>(null);
  // Der gesperrte Knopf hat den Fokus verloren. Hat der Nutzer ihn selbst woanders hingesetzt, bleibt er dort.
  useLayoutEffect(() => {
    const next = focusAfterAction.current;
    if (secretAction !== null || !next) return;
    focusAfterAction.current = null;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== secretButton.current && focused !== removeButton.current) return;
    next.current?.focus();
  }, [secretAction]);

  function setDraft(field: keyof TopfiDraft, value: TopfiDraft): void {
    if (!draft.dirty) {
      draftStart.current = topfiQuery.data ? structuredClone(serverValue) : null;
      editedFields.current.clear();
    } else if (draftStart.current === null && topfiQuery.data) {
      draftStart.current = structuredClone(serverValue);
    }
    editedFields.current.add(field);
    draft.setDraft(value);
  }

  async function saveSecrets(): Promise<void> {
    setSecretAction("save");
    try {
      await request<{ ok: true }>(`/api/c/${encodeURIComponent(channelId)}/topfi/secrets`, {
        method: "PUT", body: secretDraft
      });
      setSecretDraft(emptySecrets);
      focusAfterAction.current = secretHeading;
      toast(`${secretsLabel} gespeichert.`);
      check.clearMessage();
      void statusQuery.refetch();
    } catch (error) {
      focusAfterAction.current = secretButton;
      const known = error instanceof ApiError && Object.hasOwn(secretErrors, error.code) ? secretErrors[error.code] : undefined;
      toast(known !== undefined && foreignChannelName === null ? known
        : `${secretsLabel} konnten nicht gespeichert werden: ${known ?? displayError(error)}`, "error");
    } finally { setSecretAction(null); }
  }

  async function removeSecrets(): Promise<void> {
    if (!window.confirm(`Topfi-${secretsLabel} entfernen? Die Delegation wird ausgeschaltet, ` +
      "und das Widget verschwindet aus dem Overlay.")) return;
    setSecretAction("remove");
    try {
      await request<null>(`/api/c/${encodeURIComponent(channelId)}/topfi/secrets`, { method: "DELETE", body: {} });
      const queryKey = keys.topfi(channelId);
      await queryClient.cancelQueries({ queryKey });
      // Der Server hat die Delegation mit ausgeschaltet. Der Entwurf zieht nach, sonst wollte er sie wieder einschalten.
      const { dirty, draft: value, setDraft: replaceDraft } = latestDraft.current;
      if (dirty) {
        if (draftStart.current) draftStart.current = { ...draftStart.current, enabled: false };
        editedFields.current.delete("enabled");
        replaceDraft({ ...value, enabled: false });
      }
      queryClient.setQueryData<TopfiResponse>(queryKey, (current) => current && { ...current, enabled: false });
      queryClient.setQueryData<TopfiStatusResponse>(keys.topfiStatus(channelId), (current) => ({ ...current,
        configured: false, credentials_stored: false, enabled: false, checking: false, last: null, warning: null }));
      focusAfterAction.current = secretHeading;
      toast(`${secretsLabel} entfernt.`);
      check.clearMessage();
      void queryClient.invalidateQueries({ queryKey });
    } catch (error) {
      focusAfterAction.current = removeButton;
      toast(`${secretsLabel} konnten nicht entfernt werden: ${displayError(error)}`, "error");
    } finally { setSecretAction(null); }
  }

  const aside = <>
    <section className="card aside-card">
      <h2>Vorschau</h2>
      <TopfiScenePreview channelId={channelId} subtitles={settings.subtitles} previewMediaId={settings.preview_media_id} />
      <button type="button" data-topfi-place onClick={onPlaceInScene}>In der Szene platzieren</button>
    </section>
    <section className="card aside-card">
      <h2>Verbindung</h2>
      <button type="button" data-topfi-check disabled={!status?.configured || check.running}
        onClick={() => { void check.start(); }}>Verbindung prüfen</button>
      <ConnectionResult lineRef={check.lineRef} status={status} loading={statusQuery.loading} running={check.running}
        message={check.message} />
    </section>
    <LastDelegation status={status} loading={statusQuery.loading}
      staleSince={statusQuery.failed ? statusQuery.dataUpdatedAt : null} onOpenEvent={onOpenEvent} />
  </>;

  return <>
    <div className="panel-head">
      <h1 className="panel-title" data-panel-heading="topfi">Topfi</h1>
      <p className="panel-intro">Delegation an Topfi einrichten. Platziert wird das Widget in der Szene.</p>
    </div>
    <div className="panel-body">
      <div className="card topfi-settings" ref={settingsCard}>
        <div className="card-head">
          <h2>Topfi</h2>
          <span className="status-chip" data-topfi-status
            data-state={topfiStatusState(status, statusQuery.loading, statusQuery.failed, check.checking)}>
            {check.checking ? "Verbindung wird geprüft …" : topfiStatusLabel(status, statusQuery.loading, statusQuery.failed)}
          </span>
        </div>
        <p className="topfi-load-state muted" data-topfi-load-state>
        {/* Unsichtbare Kopie als Platzhalter, damit nichts springt, auch nicht bei Zeilenumbruch. */}
        <span className="topfi-load-reserve" aria-hidden="true" inert>{LOAD_ERROR} {" "}
          <button type="button" className="btn-small topfi-retry" tabIndex={-1}>
            <span data-label data-on>Erneut laden</span><span data-label>Lädt …</span></button></span>
          {loadNotice && <span role="alert" data-topfi-load-error>
            {topfiQuery.isPaused ? LOAD_PAUSED : LOAD_ERROR} {" "}
            <button type="button" className="btn-small topfi-retry" ref={retryButton} aria-busy={retryBusy}
              aria-disabled={retryBusy || undefined}
              onFocus={() => { retryHadFocus.current = true; }}
              onClick={() => { if (!retryBusy) void topfiQuery.refetch(); }}>
              <span data-label data-on={!retryBusy} aria-hidden={retryBusy}>Erneut laden</span>
              <span data-label data-on={retryBusy} aria-hidden={!retryBusy}>Lädt …</span></button></span>}
        </p>
        <label className="property-check topfi-switch">
          <input type="checkbox" data-topfi-enabled aria-label="Delegation aktiv"
            disabled={settingsLocked || (!settings.enabled && (statusQuery.failed || status?.configured !== true))}
            checked={settings.enabled}
            onChange={(event) => setDraft("enabled", { ...settings, enabled: event.currentTarget.checked })} />
          <span>Delegation aktiv</span>
          <small className="topfi-stable-hint" data-reserve={HINT_READY}>
            <span data-topfi-hint>{delegationHint(status, statusQuery.failed)}</span>
          </small>
        </label>
        <label className="property-check topfi-switch">
          <input type="checkbox" data-topfi-subtitles disabled={settingsLocked} checked={settings.subtitles}
            onChange={(event) => setDraft("subtitles", { ...settings, subtitles: event.currentTarget.checked })} />
          <span>Untertitel</span>
        </label>
        <label className="topfi-preview-image-setting">Vorschaubild für die Szene
          <select data-topfi-preview-image value={settings.preview_media_id ?? ""} disabled={mediaQuery.isPending || settingsLocked}
            onChange={(event) => setDraft("preview_media_id", { ...settings, preview_media_id: event.currentTarget.value
              ? Number(event.currentTarget.value) : null })}>
            <option value="">Kein Bild ausgewählt</option>
            {previewImages.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <small>Das Bild erscheint als Vorschau des Topfi-Widgets im Szeneneditor und in der Seitenspalte.</small>
        </label>
      </div>
      <section className="card" aria-labelledby="topfi-secrets-title" data-topfi-secrets>
        <div className="card-head"><h2 id="topfi-secrets-title" ref={secretHeading} tabIndex={-1}>Zugangsdaten</h2></div>
        <div className="topfi-secret-fields">
          <p className="muted">Wird sofort und verschlüsselt gespeichert. Gespeicherte Werte sind nicht auslesbar.</p>
          <label>Overlay-URL<input type="url" autoComplete="off" data-topfi-overlay-url placeholder={secretPlaceholder}
            disabled={secretAction !== null} value={secretDraft.overlay_url}
            onChange={(event) => setSecretDraft({ ...secretDraft, overlay_url: event.currentTarget.value })} /></label>
          <label>API-URL<input type="url" autoComplete="off" data-topfi-api-url placeholder={secretPlaceholder}
            disabled={secretAction !== null} value={secretDraft.api_url}
            onChange={(event) => setSecretDraft({ ...secretDraft, api_url: event.currentTarget.value })} /></label>
          <label>API-Key<input type="password" autoComplete="new-password" data-topfi-api-key placeholder={secretPlaceholder}
            disabled={secretAction !== null} value={secretDraft.api_key}
            onChange={(event) => setSecretDraft({ ...secretDraft, api_key: event.currentTarget.value })} /></label>
          <div className="topfi-secret-actions">
            <button type="button" ref={secretButton} data-topfi-save-secrets disabled={secretAction !== null ||
              !secretDraft.overlay_url.trim() || !secretDraft.api_url.trim() || !secretDraft.api_key}
              onClick={() => { void saveSecrets(); }}>
              {secretAction === "save" ? "Wird gespeichert …" : `${secretsLabel} speichern`}
            </button>
            {(status?.configured || status?.credentials_stored) && <button type="button" ref={removeButton} className="danger" data-topfi-remove-secrets
              disabled={secretAction !== null || topfiWrite.isPending} onClick={() => { void removeSecrets(); }}>
              {secretAction === "remove" ? "Wird entfernt …" : `${secretsLabel} entfernen`}
            </button>}
          </div>
        </div>
      </section>
    </div>
    {active && asideMount && createPortal(aside, asideMount)}
  </>;
}

/** Die Prüfung läuft beim Wechsel des Bereichs weiter, deshalb liegt ihr Zustand nicht in der Spalte. */
function useConnectionCheck(channelId: string, statusQuery: ReturnType<typeof useTopfiStatus>) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [requestedAt, setRequestedAt] = useState<number | null>(null);
  const lineRef = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(false);
  const status = statusQuery.data;
  const lastAt = status?.last?.at ?? 0;
  const lastAtRef = useRef(lastAt);
  /** Stand von `last.at`, als die Meldung entstand. Erst ein jüngerer Status macht sie hinfällig. */
  const [messageAt, setMessageAt] = useState(0);

  useEffect(() => { lastAtRef.current = lastAt; }, [lastAt]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (requestedAt === null || lastAt < requestedAt) return;
    const timeout = window.setTimeout(() => {
      setMessage("");
      setRequestedAt(null);
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [requestedAt, lastAt]);

  useEffect(() => {
    if (!message || lastAt <= messageAt) return;
    const timeout = window.setTimeout(() => setMessage(""), 0);
    return () => window.clearTimeout(timeout);
  }, [message, messageAt, lastAt]);

  function fail(text: string): void {
    setMessageAt(lastAtRef.current);
    setMessage(text);
    // Ist die Spalte inzwischen zu oder ein anderer Bereich offen, sieht die Zeile niemand.
    const line = lineRef.current;
    if (mounted.current && (!line || line.closest("details")?.open === false)) toast(text, "error");
  }

  async function start(): Promise<void> {
    if (!status?.configured) return;
    setChecking(true);
    setMessage("");
    try {
      const accepted = await request<{ accepted: boolean; requested_at: number }>(
        `/api/c/${encodeURIComponent(channelId)}/topfi/check`, { method: "POST", body: {} });
      setRequestedAt(accepted.requested_at);
      const startedAt = Date.now();
      let refreshed = false;
      while (Date.now() - startedAt < 5_000) {
        const result = await statusQuery.refetch();
        // Die Zugangsdaten wurden inzwischen entfernt, der Server hat den Auftrag verworfen.
        if (result.data?.configured === false) {
          refreshed = true;
          setRequestedAt(null);
          break;
        }
        if ((result.data?.last?.at ?? 0) >= accepted.requested_at) {
          refreshed = true;
          setRequestedAt(null);
          break;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 250));
      }
      if (!refreshed) fail("Die Verbindungsprüfung ist noch nicht abgeschlossen. Der angezeigte Status wurde nicht aktualisiert.");
    } catch (error) {
      fail(error instanceof ApiError && error.code === "rate_limited"
        ? "Zu viele Prüfungen. Bitte warte eine Minute."
        : `Verbindungsprüfung fehlgeschlagen: ${displayError(error)}`);
    } finally { setChecking(false); }
  }

  // Nach einer Meldung bleibt der Knopf frei, auch wenn der Server den Auftrag noch nicht beendet hat.
  const running = checking || (status?.configured === true && status.checking === true && !message);
  return { checking, running, message, lineRef, start, clearMessage: () => setMessage("") };
}

function ConnectionResult({ lineRef, status, loading, running, message }: {
  lineRef: Ref<HTMLParagraphElement>; status: TopfiStatusResponse | undefined; loading: boolean; running: boolean; message: string;
}) {
  let content: ReactNode;
  if (running) content = "Verbindung wird geprüft …";
  else if (message) content = message;
  else if (loading) content = "Wird geladen …";
  else if (!status) content = "Status nicht abrufbar.";
  else if (!status.configured) content = "Zuerst die Zugangsdaten speichern.";
  else if (!status.last) content = "Noch nicht geprüft.";
  else content = <>Letzter Verbindungsstatus: {topfiLastLabel(status)} · <span className="mono">{timeText(status.last.at)}</span></>;
  return <p ref={lineRef} className="topfi-check-result" data-topfi-check-result role="status" aria-live="polite">{content}</p>;
}

/** `staleSince`: Zeitpunkt der letzten Antwort, wenn der jüngste Abruf gescheitert ist. */
function LastDelegation({ status, loading, staleSince, onOpenEvent }: {
  status: TopfiStatusResponse | undefined; loading: boolean; staleSince: number | null; onOpenEvent: (seq: number) => void;
}) {
  const last = status?.last_delegation;
  const outcome = last && Object.hasOwn(outcomes, last.outcome) ? outcomes[last.outcome]! : { label: "unbekannt", state: "muted" };
  return <section className="card aside-card" data-topfi-delegation>
    <h2>Letzte Delegation</h2>
    {last ? <>
      <div className="status-list">
        <div className="status-line"><span>Ereignis</span><span>{eventLabels[last.type] ?? "Weiteres Ereignis"}</span></div>
        <div className="status-line"><span>Zeit</span><span className="mono">{dateTimeText(last.at)}</span></div>
        <div className="status-line topfi-delegation-outcome"><span>Ergebnis</span>
          <span className="status-chip" data-state={outcome.state} data-topfi-delegation-outcome>{outcome.label}</span></div>
      </div>
      <a className="aside-link" href="#event-log" onClick={(event) => {
        event.preventDefault();
        onOpenEvent(last.seq);
      }}>Im Event-Log ansehen</a>
    </> : <p className="aside-note">{loading ? "Wird geladen …" : last === null ? "Keine Delegation im Event-Log." : "Nicht verfügbar."}</p>}
    {last !== undefined && staleSince !== null && <p className="aside-note">Stand von <span className="mono">{timeText(staleSince)}</span></p>}
  </section>;
}

function dateTimeText(at: number): string {
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(at);
}

/** Nur die Uhrzeit, bei einem anderen Tag mit Datum. */
function timeText(at: number): string {
  return new Date(at).toDateString() === new Date().toDateString()
    ? new Intl.DateTimeFormat("de-DE", { timeStyle: "short" }).format(at) : dateTimeText(at);
}
