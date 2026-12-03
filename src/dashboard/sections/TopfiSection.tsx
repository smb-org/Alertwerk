import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import type { ScenePlace } from "../../shared/types";
import { topfiStatusLabel, useTopfiStatus } from "../editor/topfi-status";

interface TopfiSettings {
  enabled: boolean;
  preview_media_id: number | null;
  scene_place?: ScenePlace;
  embed: {
    x: number;
    foot: number;
    size: number;
    subtitles: boolean;
  };
}

interface MediaResponse {
  media: Array<{ id: number; kind: string; name: string }>;
}

function normalizeTopfi(value: Partial<TopfiSettings> | undefined): TopfiSettings {
  const embed = value?.embed;
  const x = embed?.x;
  const foot = embed?.foot;
  const size = embed?.size;
  const previewMediaId = value?.preview_media_id;
  return {
    enabled: value?.enabled === true,
    preview_media_id: typeof previewMediaId === "number" && Number.isSafeInteger(previewMediaId) && previewMediaId > 0
      ? previewMediaId : null,
    embed: {
      x: typeof x === "number" && Number.isFinite(x) ? x : 0,
      foot: typeof foot === "number" && Number.isFinite(foot) ? foot : 0,
      size: typeof size === "number" && Number.isFinite(size) ? size : 0,
      subtitles: embed?.subtitles !== false
    }
  };
}

export function TopfiSection({ channelId, isSuperAdmin = false }: { channelId: string; isSuperAdmin?: boolean }) {
  const draftStart = useRef<TopfiSettings | null>(null);
  const editedFields = useRef(new Set<string>());
  const topfiQuery = useQuery({
    queryKey: keys.topfi(channelId),
    queryFn: ({ signal }) => request<TopfiSettings>(`/api/c/${encodeURIComponent(channelId)}/topfi`, { signal })
  });
  const mediaQuery = useQuery({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<MediaResponse>(`/api/c/${encodeURIComponent(channelId)}/media`, { signal })
  });
  const statusQuery = useTopfiStatus(channelId);
  const topfiWrite = useWrite<TopfiSettings, TopfiSettings>({
    channelId,
    resource: "topfi",
    fn: (value) => {
      if (!topfiQuery.data) throw new Error("Topfi-Einstellungen konnten nicht geladen werden.");
      const current = normalizeTopfi(topfiQuery.data);
      const startedFrom = draftStart.current ?? current;
      const embed: Partial<TopfiSettings["embed"]> = {};
      for (const field of ["x", "foot", "size", "subtitles"] as const) {
        if (editedFields.current.has(`embed.${field}`) && value.embed[field] !== startedFrom.embed[field]) {
          if (field === "x") embed.x = value.embed.x;
          else if (field === "foot") embed.foot = value.embed.foot;
          else if (field === "size") embed.size = value.embed.size;
          else embed.subtitles = value.embed.subtitles;
        }
      }
      const body: {
        enabled?: boolean;
        preview_media_id?: number | null;
        embed?: Partial<TopfiSettings["embed"]>;
        scene_place?: Pick<ScenePlace, "x" | "y" | "sw">;
        expected_scene_place?: Pick<ScenePlace, "x" | "y" | "sw">;
      } = {};
      if (value.enabled !== startedFrom.enabled) body.enabled = value.enabled;
      if (editedFields.current.has("preview_media_id") && value.preview_media_id !== startedFrom.preview_media_id) {
        body.preview_media_id = value.preview_media_id;
      }
      if (Object.keys(embed).length) body.embed = embed;
      return request<TopfiSettings>(`/api/c/${encodeURIComponent(channelId)}/topfi`, {
        method: "PUT", body
      });
    }
  });
  const serverValue = useMemo(() => normalizeTopfi(topfiQuery.data), [topfiQuery.data]);
  const draft = useDraft("topfi", serverValue, { validate: () => !topfiWrite.isPending, save: async (value) => {
    const saved = await topfiWrite.run(value);
    if (!saved) return undefined;
    draftStart.current = normalizeTopfi(saved);
    editedFields.current.clear();
    return normalizeTopfi(saved);
  } });
  useEffect(() => {
    if (draft.dirty && draftStart.current === null && topfiQuery.data) draftStart.current = structuredClone(serverValue);
  }, [draft.dirty, serverValue, topfiQuery.data]);
  const [checking, setChecking] = useState(false);
  const [checkMessage, setCheckMessage] = useState("");
  const [checkRequestedAt, setCheckRequestedAt] = useState<number | null>(null);
  const [secretDraft, setSecretDraft] = useState({ origin: "", apiKey: "", widgetKey: "" });
  const [secretSaving, setSecretSaving] = useState(false);
  const [secretMessage, setSecretMessage] = useState("");
  const settings = draft.draft;
  const previewImages = (mediaQuery.data?.media ?? []).filter((item) => item.kind === "image");
  const statusLabel = checking ? "Verbindung wird geprüft …" : topfiStatusLabel(statusQuery.data, statusQuery.isPending);
  const statusState = checking || statusQuery.isPending || statusQuery.data?.checking ? "warning" :
    statusQuery.data?.configured && statusQuery.data.last === null ? "muted" :
      statusQuery.data?.configured && statusQuery.data.last?.reason === "unavailable" ? "error" :
        statusQuery.data?.configured && statusQuery.data.last?.ready && statusQuery.data.last.budget.available
          ? "ok" : "warning";

  useEffect(() => {
    if (checkRequestedAt !== null && (statusQuery.data?.last?.at ?? 0) >= checkRequestedAt) {
      const timeout = window.setTimeout(() => {
        setCheckMessage("");
        setCheckRequestedAt(null);
      }, 0);
      return () => window.clearTimeout(timeout);
    }
  }, [checkRequestedAt, statusQuery.data?.last?.at]);

  function setDraft(value: TopfiSettings, field: string): void {
    if (!draft.dirty) {
      draftStart.current = topfiQuery.data ? structuredClone(serverValue) : null;
      editedFields.current.clear();
    } else if (draftStart.current === null && topfiQuery.data) {
      draftStart.current = structuredClone(serverValue);
    }
    editedFields.current.add(field);
    draft.setDraft(value);
  }

  function setNumber(field: "x" | "foot" | "size", value: string): void {
    setDraft({ ...settings, embed: { ...settings.embed, [field]: Number(value) } }, `embed.${field}`);
  }

  async function checkConnection(): Promise<void> {
    if (!statusQuery.data?.configured) return;
    setChecking(true);
    setCheckMessage("");
    try {
      const requestResult = await request<{ accepted: boolean; requested_at: number }>(
        `/api/c/${encodeURIComponent(channelId)}/topfi/check`, { method: "POST", body: {} });
      setCheckRequestedAt(requestResult.requested_at);
      const startedAt = Date.now();
      let refreshed = false;
      while (Date.now() - startedAt < 5_000) {
        const result = await statusQuery.refetch();
        if ((result.data?.last?.at ?? 0) >= requestResult.requested_at) {
          refreshed = true;
          setCheckRequestedAt(null);
          break;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 250));
      }
      if (!refreshed) setCheckMessage("Die Verbindungsprüfung ist noch nicht abgeschlossen. Der angezeigte Status wurde nicht aktualisiert.");
    }
    catch (error) {
      setCheckMessage(error instanceof ApiError && error.code === "rate_limited"
        ? "Zu viele Prüfungen. Bitte warte eine Minute."
        : `Verbindungsprüfung fehlgeschlagen: ${displayError(error)}`);
    }
    finally { setChecking(false); }
  }

  async function saveSecrets(): Promise<void> {
    setSecretSaving(true);
    setSecretMessage("");
    try {
      await request<{ ok: true }>(`/api/c/${encodeURIComponent(channelId)}/topfi/secrets`, {
        method: "PUT", body: secretDraft
      });
      setSecretDraft({ origin: "", apiKey: "", widgetKey: "" });
      setSecretMessage("Zugangsdaten gespeichert. Sie werden nicht erneut angezeigt.");
      await statusQuery.refetch();
    } catch (error) {
      setSecretMessage(error instanceof Error ? error.message : "Zugangsdaten konnten nicht gespeichert werden.");
    } finally { setSecretSaving(false); }
  }

  return <>
    <div>
      <h1 className="panel-title" data-panel-heading="topfi">Topfi</h1>
      <p className="panel-intro">Position und Darstellung des Topfi-Widgets festlegen.</p>
    </div>
    <div className="card">
      <div className="card-head topfi-card-head">
        <h2>Topfi</h2>
        <div className="topfi-head-actions">
          <span className="topfi-status-slot" data-topfi-status-slot role="status" aria-live="polite">
            {checkMessage ? <span className="topfi-check-feedback" data-topfi-check-error>{checkMessage}</span>
              : <span className="status-chip topfi-status-chip" data-state={statusState} data-topfi-status>{statusLabel}</span>}
          </span>
          <button type="button" data-topfi-check disabled={checking || !statusQuery.data?.configured}
            onClick={() => { void checkConnection(); }}>
            Verbindung prüfen
          </button>
        </div>
      </div>
      <label className="property-check topfi-switch">
        <input type="checkbox" data-topfi-enabled aria-label="Delegation aktiv"
          disabled={topfiWrite.isPending || (!settings.enabled && statusQuery.data?.configured !== true)}
          checked={settings.enabled} onChange={(event) => setDraft({ ...settings, enabled: event.currentTarget.checked }, "enabled")} />
        <span>Delegation aktiv</span>
        <small className="topfi-stable-hint">{statusQuery.data?.configured
          ? "Topfi wird ausschließlich über den Alarm-Worker aufgerufen." : "Zugangsdaten werden für die Delegation benötigt."}</small>
      </label>
      <div className="grid topfi-fields">
        <label>Widget-X<input type="number" min={0} max={1920} data-topfi-x value={settings.embed.x}
          disabled={topfiWrite.isPending} onChange={(event) => setNumber("x", event.currentTarget.value)} /></label>
        <label>Widget-Fuß<input type="number" min={0} max={1080} data-topfi-foot value={settings.embed.foot}
          disabled={topfiWrite.isPending} onChange={(event) => setNumber("foot", event.currentTarget.value)} /></label>
        <label>Widget-Größe<input type="number" min={100} max={1920} data-topfi-size value={settings.embed.size}
          disabled={topfiWrite.isPending} onChange={(event) => setNumber("size", event.currentTarget.value)} /></label>
      </div>
      <label className="property-check topfi-switch">
        <input type="checkbox" data-topfi-subtitles disabled={topfiWrite.isPending} checked={settings.embed.subtitles}
          onChange={(event) => setDraft({ ...settings,
            embed: { ...settings.embed, subtitles: event.currentTarget.checked } }, "embed.subtitles")} />
        <span>Untertitel</span>
      </label>
      <label className="topfi-preview-image-setting">Vorschaubild für die Szene
        <select data-topfi-preview-image value={settings.preview_media_id ?? ""} disabled={mediaQuery.isPending || topfiWrite.isPending}
          onChange={(event) => setDraft({ ...settings, preview_media_id: event.currentTarget.value
            ? Number(event.currentTarget.value) : null }, "preview_media_id")}>
          <option value="">Kein Bild ausgewählt</option>
          {previewImages.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <small>Das Bild erscheint im Szeneneditor als Vorschau des Topfi-Widgets.</small>
      </label>
      {isSuperAdmin ? <section className="topfi-secret-editor" aria-labelledby="topfi-secret-title">
        <h3 id="topfi-secret-title">Zugangsdaten</h3>
        <p className="muted">Nur Super-Admins können diese verschlüsselten Zugangsdaten setzen. Gespeicherte Werte sind nicht auslesbar.</p>
        <label>Erlaubter Ursprung<input type="url" autoComplete="off" data-topfi-origin value={secretDraft.origin}
          onChange={(event) => setSecretDraft({ ...secretDraft, origin: event.currentTarget.value })} /></label>
        <label>API-Schlüssel<input type="password" autoComplete="new-password" data-topfi-api-key value={secretDraft.apiKey}
          onChange={(event) => setSecretDraft({ ...secretDraft, apiKey: event.currentTarget.value })} /></label>
        <label>Widget-Schlüssel<input type="password" autoComplete="new-password" data-topfi-widget-key value={secretDraft.widgetKey}
          onChange={(event) => setSecretDraft({ ...secretDraft, widgetKey: event.currentTarget.value })} /></label>
        <button type="button" data-topfi-save-secrets disabled={secretSaving || !secretDraft.origin.trim() ||
          !secretDraft.apiKey || !secretDraft.widgetKey} onClick={() => { void saveSecrets(); }}>
          {secretSaving ? "Wird gespeichert …" : "Zugangsdaten speichern"}
        </button>
        <p className="topfi-secret-message" role="status" aria-live="polite">{secretMessage}</p>
      </section> : <p className="muted topfi-stable-hint">Die Zugangsdaten können nur von Super-Admins verwaltet werden.</p>}
    </div>
  </>;
}
