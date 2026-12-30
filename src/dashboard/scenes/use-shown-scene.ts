import { useEffect, useMemo, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { OverlayInfo } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import { MAIN_SCENE } from "./scene-places";

export interface ShownScene {
  key: string;
  /**
   * `list`: Die Adresse nennt keine Szene, `key` ist dann die erste. `gone` erst nach einer geladenen Liste ohne sie,
   * nie beim Laden oder nach einem Fehler. Die erste Szene ist immer `ready`: Sie hängt nicht an der Liste.
   */
  state: "list" | "ready" | "loading" | "error" | "gone";
  /** Fehlt, solange die Liste nicht geladen ist. */
  name?: string;
  /** Größe einer weiteren Szene; die der ersten steht in den Einstellungen. */
  size: CanvasSize | null;
}

/** Die Szene aus der Adresse oder die Liste. Solange der Editor nicht zu sehen ist, bleibt es die letzte. */
export function useShownScene(query: UseQueryResult<OverlayInfo[]>, sceneKey: string | null, active: boolean): ShownScene {
  const { data, dataUpdatedAt, isError, isFetching, refetch } = query;
  const wanted = sceneKey ?? MAIN_SCENE;
  // `listAt` ist der Stand der Liste, als die Szene verlangt wurde. Fehlt sie darin, kann sie seitdem entstanden sein.
  const wantsList = sceneKey === null;
  const [asked, setAsked] = useState({ key: wanted, isList: active && wantsList, active, listAt: dataUpdatedAt });
  if (asked.active !== active || (active && (asked.key !== wanted || asked.isList !== wantsList))) {
    setAsked(active ? { key: wanted, isList: wantsList, active, listAt: dataUpdatedAt } : { ...asked, active });
  }
  const { key, isList, listAt } = asked;
  const info = data?.find((scene) => scene.key === key);
  const isMissing = key !== MAIN_SCENE && data !== undefined && !info;
  const isListOlder = dataUpdatedAt === listAt;
  useEffect(() => {
    if (active && isMissing && isListOlder && !isFetching && !isError) void refetch();
  }, [active, isMissing, isListOlder, isFetching, isError, refetch]);

  const width = key === MAIN_SCENE ? undefined : info?.w;
  const height = info?.h;
  const size = useMemo(() => width === undefined || height === undefined ? null : { w: width, h: height }, [height, width]);
  const state = isList ? "list" : key === MAIN_SCENE || info ? "ready" : isMissing && !isListOlder ? "gone"
    : isError && !isFetching ? "error" : "loading";
  return { key, state, size, ...(info ? { name: info.name } : {}) };
}
