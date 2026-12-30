import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { TopfiScenePreview } from "../editor/TopfiScenePreview";
import { delegationOff, topfiLastLabel, topfiStatusLabel, topfiStatusState, useTopfiStatus, type TopfiStatusResponse } from "../editor/topfi-status";
import { eventLabels } from "../labels";
import { connectionOf, isStatusUnknown } from "../scenes/scene-connection";
import { useScenes } from "../scenes/scene-data";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { channelError } from "./channel-errors";
import { useConnectionStatus } from "./connection-data";
import { Station, type StationState } from "./Station";
import { confirmLive } from "../shell/live-ask";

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

export function TopfiSection({ channelId, active, foreignChannelName, onPlaceInScene, onOpenEvent }: {
  channelId: string;
  active: boolean;
  /** Name des Kanals, wenn es nicht der eigene ist. Die Zugangsdaten gelten sofort, deshalb steht er am Knopf. */
  foreignChannelName: string | null;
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
  const scenes = useScenes(channelId, { enabled: active }).data;
  // Ab zwei Szenen zählt die, in der Topfi liegt, und ihr Name steht dabei.
  const topfiScene = scenes && scenes.length > 1 ? scenes.find((scene) => scene.topfi) : undefined;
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
  const draft = useDraft("topfi", serverValue, { validate: () => !topfiWrite.isPending && secretAction !== "remove", save: async (value, confirmed) => {
    const saved = await topfiWrite.run(value, confirmed);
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
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    setSecretsOpen(true);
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
      toast(`${secretsLabel} konnten nicht gespeichert werden: ${channelError(error)}`, "error");
    } finally { setSecretAction(null); }
  }

  async function removeSecrets(): Promise<void> {
    const ok = confirmLive("delete", `Topfi-${secretsLabel} entfernen? Die Delegation wird ausgeschaltet, ` +
      "und das Widget verschwindet aus dem Overlay.");
    if (ok !== true && !(await ok)) return;
    setSecretsOpen(true);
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
      toast(`${secretsLabel} konnten nicht entfernt werden: ${channelError(error)}`, "error");
    } finally { setSecretAction(null); }
  }

  const connection = useConnectionStatus(channelId, { enabled: active });
  const socket = connection.data?.overlay_socket;
  const test = useTopfiTest(channelId);
  const lastDelegation = status?.last_delegation;
  const outcome = lastDelegation && Object.hasOwn(outcomes, lastDelegation.outcome)
    ? outcomes[lastDelegation.outcome]! : { label: "unbekannt", state: "muted" };
  const delegating = status?.configured === true && !delegationOff(status);
  const topfiState = topfiStatusState(status, statusQuery.loading, statusQuery.failed, check.checking);
  const staleSince = statusQuery.failed ? statusQuery.dataUpdatedAt : null;
  const [secretsOpen, setSecretsOpen] = useState<boolean | null>(null);
  const stored = status?.configured === true || status?.credentials_stored === true;
  const eventState: StationState = lastDelegation ? "ok" : "unknown";
  const alertwerkState: StationState = delegating ? "ok" : "unknown";
  // Solange geprüft wird, ist nichts offen.
  const topfiNode: StationState = topfiState === "ok" ? "ok" : topfiState === "muted" || statusQuery.loading
    || check.checking || status?.checking ? "unknown" : "broken";
  // Offen ist nur eine andere Szene: Dann erscheint Topfi nirgends.
  const isTopfiSceneClosed = topfiScene !== undefined && connection.data !== undefined && !isStatusUnknown(connection)
    && connectionOf(topfiScene, connection.data, false) === "closed"
    && (scenes ?? []).some((scene) => connectionOf(scene, connection.data, false) === "connected");
  const overlayNode: StationState = isTopfiSceneClosed || socket?.connected === false ? "broken"
    : socket?.connected ? "ok" : "unknown";

  return <div className="ch-page">
    <h1 className="sr-only" data-panel-heading="topfi">Topfi</h1>
    <ol className="ch-track" aria-label="Weg zu Topfi">
      <Station label="Ereignis" state={eventState} next={alertwerkState} data-topfi-delegation>
        {lastDelegation ? <>
          <span>{eventLabels[lastDelegation.type] ?? "Weiteres Ereignis"}{" · "}
            <span data-state={outcome.state} data-topfi-delegation-outcome>{outcome.label}</span></span>
          <span className="mono">{dateTimeText(lastDelegation.at)}</span>
          <a className="ch-link" href="#event-log" onClick={(event) => {
            event.preventDefault();
            onOpenEvent(lastDelegation.seq);
          }}>Bei den Ereignissen ansehen</a>
        </> : <span>{statusQuery.loading ? "Wird geladen …" : lastDelegation === null
          ? "Keine Delegation bei den Ereignissen." : "Nicht verfügbar."}</span>}
        {lastDelegation !== undefined && staleSince !== null &&
          <span>Stand von <span className="mono">{timeText(staleSince)}</span></span>}
      </Station>
      <Station label="Alertwerk" state={alertwerkState} next={topfiNode}>
        <span>{delegating ? "Übergibt an Topfi" : status ? "Übergibt nichts" : "Wird geprüft …"}</span></Station>
      <Station label="Topfi" state={topfiNode} next={overlayNode}>
        <span data-topfi-status data-state={topfiState}>
          {check.checking ? "Verbindung wird geprüft …" : topfiStatusLabel(status, statusQuery.loading, statusQuery.failed)}
        </span>
      </Station>
      <Station label="Overlay" state={overlayNode}>
        <span className="ch-scene-name">{isTopfiSceneClosed ? `„${topfiScene.name}“ ist nicht geöffnet`
          : socket?.connected === false ? "Nicht verbunden" : socket?.connected ? "Verbunden" : "Status unbekannt"}</span>
      </Station>
    </ol>

    <div className="ch-topfi">
      <section className="ch-column topfi-settings" ref={settingsCard}>
        <div className="ch-column-head"><h2>Einstellungen</h2>
        <p className="topfi-load-state muted" data-topfi-load-state>
        {/* Unsichtbare Kopie als Platzhalter, damit nichts springt, auch nicht bei Zeilenumbruch. */}
        <span className="topfi-load-reserve" aria-hidden="true" inert>{LOAD_ERROR} {" "}
          <button type="button" className="ch-link topfi-retry" tabIndex={-1}>
            <span data-label data-on>Erneut laden</span><span data-label>Lädt …</span></button></span>
          {loadNotice && <span role="alert" data-topfi-load-error>
            {topfiQuery.isPaused ? LOAD_PAUSED : LOAD_ERROR} {" "}
            <button type="button" className="ch-link topfi-retry" ref={retryButton} aria-busy={retryBusy}
              aria-disabled={retryBusy || undefined}
              onFocus={() => { retryHadFocus.current = true; }}
              onClick={() => { if (!retryBusy) void topfiQuery.refetch(); }}>
              <span data-label data-on={!retryBusy} aria-hidden={retryBusy}>Erneut laden</span>
              <span data-label data-on={retryBusy} aria-hidden={!retryBusy}>Lädt …</span></button></span>}
        </p></div>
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

        <div className="ch-actions">
          <button type="button" className="ch-link" data-topfi-check disabled={!status?.configured || check.running}
            onClick={() => { test.clear(); void check.start(); }}>Verbindung prüfen</button>
          <button type="button" className="ch-link" data-topfi-test disabled={!status?.configured || test.busy}
            onClick={() => { void test.start(); }}>Topfi testen</button>
        </div>
        {/* Prüfung und Test teilen sich eine Zeile, damit kein leerer Platz stehen bleibt. */}
        <div className="ch-results" data-testing={test.message !== "" || undefined}>
          <ConnectionResult lineRef={check.lineRef} status={status} loading={statusQuery.loading} running={check.running}
            message={check.message} />
          <p className="ch-line" data-topfi-test-result role="status" aria-live="polite">{test.message}</p>
        </div>

        <details className="ch-secrets" data-topfi-secrets open={secretsOpen ?? (status !== undefined && !stored)}>
          <summary onClick={(event) => {
            event.preventDefault();
            setSecretsOpen(!(secretsOpen ?? (status !== undefined && !stored)));
          }}>
            <h2 id="topfi-secrets-title" ref={secretHeading} tabIndex={-1}>Zugangsdaten</h2>
            <span>{stored ? "gespeichert" : status ? "fehlen" : ""}</span>
          </summary>
          <div className="topfi-secret-fields">
            <p>Wird sofort und verschlüsselt gespeichert. Gespeicherte Werte sind nicht auslesbar.</p>
            <label>Overlay-URL<input type="url" autoComplete="off" data-topfi-overlay-url placeholder={secretPlaceholder}
              disabled={secretAction !== null} value={secretDraft.overlay_url}
              onChange={(event) => setSecretDraft({ ...secretDraft, overlay_url: event.currentTarget.value })} /></label>
            <label>API-URL<input type="url" autoComplete="off" data-topfi-api-url placeholder={secretPlaceholder}
              disabled={secretAction !== null} value={secretDraft.api_url}
              onChange={(event) => setSecretDraft({ ...secretDraft, api_url: event.currentTarget.value })} /></label>
            <label>API-Key<input type="password" autoComplete="new-password" data-topfi-api-key placeholder={secretPlaceholder}
              disabled={secretAction !== null} value={secretDraft.api_key}
              onChange={(event) => setSecretDraft({ ...secretDraft, api_key: event.currentTarget.value })} /></label>
            <div className="ch-actions">
              <button type="button" className="ch-button" ref={secretButton} data-topfi-save-secrets disabled={secretAction !== null ||
                !secretDraft.overlay_url.trim() || !secretDraft.api_url.trim() || !secretDraft.api_key}
                onClick={() => { void saveSecrets(); }}>
                {secretAction === "save" ? "Wird gespeichert …" : `${secretsLabel} speichern`}
              </button>
              {(status?.configured || status?.credentials_stored) && <button type="button" ref={removeButton} className="ch-link ch-danger" data-topfi-remove-secrets
                disabled={secretAction !== null || topfiWrite.isPending} onClick={() => { void removeSecrets(); }}>
                {secretAction === "remove" ? "Wird entfernt …" : `${secretsLabel} entfernen`}
              </button>}
            </div>
          </div>
        </details>
      </section>

      <section className="ch-column">
        <div className="ch-column-head"><h2 className="topfi-preview-title">So erscheint Topfi
          {topfiScene && <>{" "}<span>in „{topfiScene.name}“</span></>}</h2>
          <button type="button" className="ch-link" data-topfi-place onClick={onPlaceInScene}>In der Szene platzieren</button></div>
        {active && <TopfiScenePreview channelId={channelId} subtitles={settings.subtitles} previewMediaId={settings.preview_media_id} />}
        <label className="topfi-preview-image-setting">Vorschaubild für die Szene
          <select data-topfi-preview-image value={settings.preview_media_id ?? ""} disabled={mediaQuery.isPending || settingsLocked}
            onChange={(event) => setDraft("preview_media_id", { ...settings, preview_media_id: event.currentTarget.value
              ? Number(event.currentTarget.value) : null })}>
            <option value="">Kein Bild ausgewählt</option>
            {previewImages.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <small>Das Bild erscheint als Vorschau des Topfi-Widgets im Szeneneditor und hier.</small>
        </label>
      </section>
    </div>
  </div>;
}

const testStates: Record<string, string> = {
  pending_eval: "wartet", queued: "wartet", delegating: "wird an Topfi übergeben", delegated: "läuft", playing: "läuft",
  done: "gespielt", failed: "fehlgeschlagen", expired: "verfallen", ignored: "nicht übergeben"
};
const TEST_FINAL = new Set(["done", "failed", "expired", "ignored"]);

interface TopfiTestJob { status?: string; topfi?: { state?: string; fallback?: boolean; reason?: string } | null }

/** Was geschehen ist: nur simuliert, wirklich an Topfi gegangen oder als Ersatz-Alert gelaufen. */
export function topfiTestResult({ status, topfi }: TopfiTestJob): string {
  const sent = topfi?.state === "done" || status === "delegated";
  const way = topfi?.fallback ? topfi.reason === "simulated" ? "Simulation" : "Ersatz-Alert"
    : sent ? "An Topfi gesendet" : "Test";
  const state = topfi?.state === "done" ? "done" : status;
  return `${way}: ${state ? testStates[state] ?? "Stand unbekannt" : "wartet"}`;
}

/** Testauftrag an Topfi: absenden und den Stand bis zum Ende nachfragen, höchstens 30 Sekunden lang. */
function useTopfiTest(channelId: string) {
  const [job, setJob] = useState<{ id: string; until: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const api = `/api/c/${encodeURIComponent(channelId)}/topfi`;
  const query = useQuery({
    queryKey: keys.channel(channelId, "topfi-job", job?.id),
    queryFn: ({ signal }) => request<TopfiTestJob>(
      `${api}/jobs/${encodeURIComponent(job!.id)}`, { signal }),
    enabled: job !== null,
    placeholderData: undefined,
    refetchInterval: (current) => {
      const data = current.state.data;
      const over = data?.topfi?.state === "done" || TEST_FINAL.has(data?.status ?? "") || Date.now() > (job?.until ?? 0);
      return over ? false : 1_000;
    }
  });

  async function start(): Promise<void> {
    const ok = confirmLive("test");
    if (ok !== true && !(await ok)) return;
    setSending(true);
    setError("");
    setJob(null);
    try {
      const accepted = await request<{ event_id: string }>(`${api}/test`, { method: "POST", body: { run_fx: true } });
      setJob({ id: accepted.event_id, until: Date.now() + 30_000 });
    } catch (caught) {
      setError(`Test nicht gesendet: ${channelError(caught)}`);
    } finally { setSending(false); }
  }

  const message = sending ? "Test wird gesendet …" : error || (job === null ? "" : query.isError
    ? "Test gesendet. Der Stand ist nicht abrufbar." : topfiTestResult(query.data ?? {}));
  const clear = () => { setJob(null); setError(""); };
  return { start, clear, message, busy: sending };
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
    if (mounted.current && (!line || line.closest("[hidden]"))) toast(text, "error");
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
        ? channelError(error) : `Verbindungsprüfung fehlgeschlagen: ${channelError(error)}`);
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

function dateTimeText(at: number): string {
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(at);
}

/** Nur die Uhrzeit, bei einem anderen Tag mit Datum. */
function timeText(at: number): string {
  return new Date(at).toDateString() === new Date().toDateString()
    ? new Intl.DateTimeFormat("de-DE", { timeStyle: "short" }).format(at) : dateTimeText(at);
}
