import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import type { ScenePlace } from "../../shared/types";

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

interface TopfiStatus {
  ready: boolean;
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

export function TopfiSection({ channelId }: { channelId: string }) {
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
  const statusQuery = useQuery({
    queryKey: keys.topfiStatus(channelId),
    queryFn: ({ signal }) => request<TopfiStatus>(`/api/c/${encodeURIComponent(channelId)}/topfi/status`, { signal }),
    retry: false
  });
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
  const settings = draft.draft;
  const previewImages = (mediaQuery.data?.media ?? []).filter((item) => item.kind === "image");
  const statusLabel = checking ? "Verbindung wird geprüft …" : statusQuery.isPending ? "Wird geprüft" : statusQuery.error
    ? "Nicht konfiguriert" : statusQuery.data?.ready ? "Verbunden" : "Nicht konfiguriert";
  const statusState = checking || statusQuery.isPending ? "warning" : statusQuery.data?.ready ? "ok" : "warning";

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
    setDraft({ ...settings, enabled: false, embed: { ...settings.embed, [field]: Number(value) } }, `embed.${field}`);
  }

  async function checkConnection(): Promise<void> {
    setChecking(true);
    try { await statusQuery.refetch(); }
    finally { setChecking(false); }
  }

  return <>
    <div>
      <h1 className="panel-title" data-panel-heading="topfi">Topfi</h1>
      <p className="panel-intro">Position und Darstellung des Topfi-Widgets festlegen.</p>
    </div>
    <div className="card">
      <div className="card-head">
        <h2>Topfi</h2>
        <div className="topfi-head-actions">
          <span className="status-chip" data-state={statusState} data-topfi-status>{statusLabel}</span>
          <button type="button" data-topfi-check disabled={checking} onClick={() => { void checkConnection(); }}>
            Verbindung prüfen
          </button>
        </div>
      </div>
      <label className="property-check topfi-switch">
        <input type="checkbox" data-topfi-enabled disabled checked={false} readOnly />
        <span>Delegation aktiv</span>
        <small>Verfügbar, sobald Topfi verbunden ist.</small>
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
          onChange={(event) => setDraft({ ...settings, enabled: false,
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
      <p className="muted">Die Topfi-Zugangsdaten richtet der Betreiber ein.</p>
    </div>
  </>;
}
