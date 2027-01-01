import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { CanvasSize } from "../../shared/types";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { readSceneSize } from "../data/scene-size";
import { useWrite } from "../data/writes";
import type { SceneBackground } from "../editor/SceneBackground";
import type { EditorStore } from "../editor/store";
import { toast } from "../shell/toast";

export interface ConfigResponse {
  config?: { alert_box?: { preset?: string; w?: number; h?: number }; scene_bg?: SceneBackground; [key: string]: unknown };
  block_terms?: string[];
  revision?: number;
}

export interface SceneConfig {
  /** Gespeicherte Größe der ersten Szene, nie der Entwurf; ohne Angabe 1920 × 1080. */
  size: CanvasSize;
  /** Ob `size` wirklich gespeichert ist. */
  hasSize: boolean;
  background: SceneBackground | undefined;
  backgroundPending: boolean;
  /** Gesperrte Begriffe des Kanals; eine Vorschau spricht sie nicht. */
  blockTerms: readonly string[];
  /** Schreibt sofort und fragt nie: Den Hintergrund sieht nur das Dashboard. */
  changeBackground: (value: SceneBackground) => Promise<void>;
}

const noTerms: readonly string[] = [];

/** Was in den Einstellungen zu den Szenen steht: Größe der ersten und Hintergrund. Die Abfrage gehört dem Aufrufer. */
export function useSceneConfig({ channelId, store, query }: {
  channelId: string;
  /** Bekommt die gesperrten Begriffe, die der Alert-Editor für seine Vorschau braucht. */
  store: EditorStore;
  query: UseQueryResult<ConfigResponse>;
}): SceneConfig {
  const queryClient = useQueryClient();
  const [backgroundPending, setBackgroundPending] = useState(false);
  const backgroundInFlight = useRef(false);
  const path = `/api/c/${encodeURIComponent(channelId)}/config`;

  const configSize = readSceneSize(query.data?.config);
  const savedWidth = configSize?.w ?? 1920;
  const savedHeight = configSize?.h ?? 1080;
  const size = useMemo(() => ({ w: savedWidth, h: savedHeight }), [savedHeight, savedWidth]);

  const blockTerms = query.data?.block_terms;
  useEffect(() => { if (blockTerms) store.actions.setBlockTerms(blockTerms); }, [blockTerms, store]);

  const backgroundWrite = useWrite<{ value: SceneBackground; baseline: unknown; revision: number }, ConfigResponse>({
    channelId, resource: "config", queue: true, ask: false,
    fn: ({ value, baseline, revision }) => {
      const current = queryClient.getQueryData<ConfigResponse>(keys.config(channelId)) ?? query.data;
      // Eine neuere Revision zählt nur, solange der Hintergrund, der ersetzt wird, noch derselbe ist.
      const isSame = current?.revision !== undefined && JSON.stringify(current.config?.scene_bg) === JSON.stringify(baseline);
      return request<ConfigResponse>(path, { method: "PUT",
        body: { expected_revision: isSame ? current.revision : revision, scene_bg: value } });
    },
    onError: () => undefined
  });

  async function changeBackground(value: SceneBackground): Promise<void> {
    if (backgroundInFlight.current) return;
    const seen = queryClient.getQueryData<ConfigResponse>(keys.config(channelId)) ?? query.data;
    backgroundInFlight.current = true;
    setBackgroundPending(true);
    try {
      await backgroundWrite.run({ value, baseline: seen?.config?.scene_bg, revision: seen?.revision ?? 0 });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.code === "revision_conflict") {
        try {
          await queryClient.fetchQuery<ConfigResponse>({ queryKey: keys.config(channelId),
            queryFn: ({ signal }) => request<ConfigResponse>(path, { signal }), staleTime: 0 });
          toast("Der Szenenhintergrund wurde inzwischen geändert – neu geladen.", "error");
        } catch { toast("Die aktuellen Einstellungen konnten nicht geladen werden. Bitte erneut versuchen.", "error"); }
      } else toast(displayError(error), "error");
    } finally {
      backgroundInFlight.current = false;
      setBackgroundPending(false);
    }
  }

  return { size, hasSize: configSize !== null, background: query.data?.config?.scene_bg, backgroundPending,
    blockTerms: blockTerms ?? noTerms, changeBackground };
}
