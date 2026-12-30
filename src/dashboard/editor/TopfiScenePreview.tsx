import { useQuery } from "@tanstack/react-query";
import type { ScenePlace } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { sceneRatioStyle, useSceneSizeState } from "../data/scene-size";
import { useScenes } from "../scenes/scene-data";
import { MAIN_SCENE } from "../scenes/scene-places";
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
  const mainScene = useSceneSizeState(channelId);
  // Die erste Szene zählt auch ohne Liste; ihre gespeicherte Größe ist frischer als die in der Liste.
  const topfiScene = useScenes(channelId, { enabled: true }).data?.find((item) => item.topfi);
  const scene = topfiScene && topfiScene.key !== MAIN_SCENE
    ? { size: { w: topfiScene.w, h: topfiScene.h }, loading: false } : mainScene;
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
  const frame = sceneRatioStyle(scene.size);

  if (loading || !scene.size || !place) return <div className="aside-preview scene-ratio-preview" data-topfi-scene-preview style={frame}>
    <p>{loading ? "Vorschau wird geladen …" : "Die Vorschau ist nicht verfügbar."}</p>
  </div>;
  return <div className="aside-preview scene-ratio-preview" data-topfi-scene-preview role="img" aria-label="Topfi in der Szene"
    style={frame}>
    <div className="topfi-scene-box" data-topfi-scene-box
      style={{ left: `${String(place.x)}%`, top: `${String(place.y)}%`, width: `${String(place.sw)}%` }}>
      <TopfiWidgetPreview previewUrl={image?.url} subtitles={subtitles ?? topfiQuery.data?.embed?.subtitles !== false} />
    </div>
  </div>;
}
