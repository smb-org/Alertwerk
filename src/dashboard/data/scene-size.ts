import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "./api";
import { keys } from "./keys";

export interface SceneSize { w: number; h: number }

interface SceneConfig { alert_box?: { preset?: string; w?: unknown; h?: unknown } }

export function readSceneSize(config: SceneConfig | undefined): SceneSize | null {
  const box = config?.alert_box;
  const { w, h } = box ?? {};
  if (typeof w !== "number" || typeof h !== "number") return null;
  return Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0 ? { w, h } : null;
}

/** The saved scene size from the channel config, never a draft. `loading` tells a missing size from a pending one. */
export function useSceneSizeState(channelId: string): { size: SceneSize | null; loading: boolean } {
  const query = useQuery<{ config?: SceneConfig }>({
    queryKey: keys.config(channelId),
    queryFn: ({ signal }) => request(`/api/c/${encodeURIComponent(channelId)}/config`, { signal })
  });
  return { size: readSceneSize(query.data?.config), loading: query.isPending };
}

/** The box of a scene preview in the side column, in the ratio of the scene (`.scene-ratio-preview`). */
export function sceneRatioStyle(size: SceneSize | null): CSSProperties | undefined {
  return size ? { aspectRatio: `${String(size.w)} / ${String(size.h)}`, "--scene-ratio": String(size.w / size.h) } as CSSProperties
    : undefined;
}

export function useSavedSceneSize(channelId: string): SceneSize | null {
  return useSceneSizeState(channelId).size;
}
