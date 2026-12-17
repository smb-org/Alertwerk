import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ScenePlace } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useSceneSizeState } from "../data/scene-size";
import { TopfiWidgetPreview } from "./TopfiWidgetPreview";

interface TopfiResponse {
  preview_media_id?: number | null;
  embed?: { subtitles?: boolean };
  scene_place?: Partial<ScenePlace>;
}

/**
 * Topfi an seiner gespeicherten Stelle in der Szene, nicht bedienbar. `subtitles` und `previewMediaId`
 * ersetzen die gespeicherten Werte durch einen Entwurf. Ohne Daten steht hier nie eine Standardlage.
 */
export function TopfiScenePreview({ channelId, subtitles, previewMediaId }: {
  channelId: string; subtitles?: boolean; previewMediaId?: number | null;
}) {
  const api = `/api/c/${encodeURIComponent(channelId)}`;
  const scene = useSceneSizeState(channelId);
  const topfiQuery = useQuery({
    queryKey: keys.topfi(channelId),
    queryFn: ({ signal }) => request<TopfiResponse>(`${api}/topfi`, { signal })
  });
  const mediaQuery = useQuery({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<{ media: Array<{ id: number; kind: string; url: string }> }>(`${api}/media`, { signal })
  });

  const { x, y, sw } = topfiQuery.data?.scene_place ?? {};
  const place = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(sw) ? { x, y, sw } : null;
  const mediaId = previewMediaId === undefined ? topfiQuery.data?.preview_media_id ?? null : previewMediaId;
  const loading = scene.loading || topfiQuery.isPending || (mediaId !== null && mediaQuery.isPending);
  const image = mediaQuery.data?.media.find((item) => item.id === mediaId && item.kind === "image");
  const frame: CSSProperties | undefined = scene.size ? { aspectRatio: `${String(scene.size.w)} / ${String(scene.size.h)}`,
    "--scene-ratio": String(scene.size.w / scene.size.h) } as CSSProperties : undefined;

  if (loading || !scene.size || !place) return <div className="aside-preview topfi-scene-preview" data-topfi-scene-preview style={frame}>
    <p>{loading ? "Vorschau wird geladen …" : "Die Vorschau ist nicht verfügbar."}</p>
  </div>;
  return <div className="aside-preview topfi-scene-preview" data-topfi-scene-preview role="img" aria-label="Topfi in der Szene"
    style={frame}>
    <div className="topfi-scene-box" data-topfi-scene-box
      style={{ left: `${String(place.x)}%`, top: `${String(place.y)}%`, width: `${String(place.sw)}%` }}>
      <TopfiWidgetPreview previewUrl={image?.url} subtitles={subtitles ?? topfiQuery.data?.embed?.subtitles !== false} />
    </div>
  </div>;
}
