/** Abfrage und Schreibwege der Szenen. */
import { useEffect, useRef } from "react";
import { useQuery, useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import type { OverlayInfo, SceneContent } from "../../shared/overlays";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { useConnectionStatus, type ConnectionLinks, type ConnectionStatus } from "../sections/connection-data";
import { sceneMessages } from "../sections/channel-errors";
import { copyLoadedText } from "../shell/clipboard";
import { toast } from "../shell/toast";
import { readWidgets } from "../widgets/widget-data";
import { MAIN_SCENE } from "./scene-places";
import { sceneErrorText } from "./scene-texts";

/** Bei diesen Codes stimmt die gezeigte Liste nicht mehr. */
const staleCodes = new Set(["overlay_not_found", "topfi_inside"]);
/** So lange wartet der Szenen-Editor auf eine Antwort. */
const ANSWER_MS = 30_000;
const URL_UNCHECKED = "Adresse konnte nicht geprüft werden. Versuch es noch einmal.";

/** Womit ein Schreibweg prüft, dass er den Stand trifft, von dem er ausging. Die erste Szene hat beides nicht. */
export type SceneIdentity = Pick<OverlayInfo, "key" | "record_id" | "revision">;
export interface SceneCreate { name: string; w: number; h: number; copy_of?: string }
export interface SceneRename { scene: SceneIdentity; name: string }
/** `onDeleted` läuft, sobald der Server gelöscht hat und bevor die Szene aus der Liste fällt. */
export interface SceneDelete { scene: SceneIdentity; onDeleted?: () => void }

export const channelApi = (channelId: string): string => `/api/c/${encodeURIComponent(channelId)}`;

const readScenes = async (channelId: string, signal?: AbortSignal): Promise<OverlayInfo[]> =>
  (await request<{ overlays?: OverlayInfo[] }>(`${channelApi(channelId)}/overlays`, { signal })).overlays ?? [];

/** Die Abfrage der Szenen, auch für einen Abruf ohne Komponente. */
export const scenesQueryOptions = (channelId: string) => ({
  queryKey: keys.overlays(channelId),
  queryFn: ({ signal }: { signal: AbortSignal }) => readScenes(channelId, signal)
});

/**
 * Die Szenen des Kanals, die erste vorn. Nennt die Statusabfrage andere Schlüssel als die Liste, hat jemand anderes eine
 * Szene angelegt oder gelöscht: Dann lädt sie je Abweichung einmal nach.
 */
export function useScenes(channelId: string, { enabled }: { enabled: boolean }) {
  const query = useQuery({ ...scenesQueryOptions(channelId), enabled });
  // Liest nur mit: Abgefragt wird der Status im Kopf der Seite.
  const status = useConnectionStatus(channelId, { enabled: false });
  const handled = useRef<string | null>(null);
  const { data, isFetching, isPlaceholderData, refetch } = query;
  const reported = status.data?.scenes;
  useEffect(() => {
    // Während einer Abfrage nicht: Sie kann vor der Änderung begonnen haben.
    if (!enabled || !data || !reported || isFetching || isPlaceholderData) return;
    const signature = (scenes: ReadonlyArray<{ key: string }>): string => scenes.map(({ key }) => key).sort().join(" ");
    const wanted = signature(reported);
    if (wanted === signature(data)) handled.current = null;
    else if (handled.current !== wanted) {
      handled.current = wanted;
      void refetch();
    }
  }, [enabled, data, reported, isFetching, isPlaceholderData, refetch]);
  return query;
}

/** Hat der Kanal sicher nur eine Szene, fragt eine Wiedergabe wie ein Test nach, sonst nennt die Frage ihre Reichweite. */
export function replayQuestion(scenes: OverlayInfo[] | undefined, status: ConnectionStatus | undefined): "test" | "replayAll" {
  const count = (scenes ?? status?.scenes)?.length;
  return count !== undefined && count < 2 ? "test" : "replayAll";
}

/** Ändert die Liste im Cache; eine laufende Abfrage hätte noch den Stand davor. Ohne Liste bleibt es dabei. */
async function patchScenes(client: QueryClient, channelId: string, patch: (scenes: OverlayInfo[]) => OverlayInfo[]): Promise<void> {
  await client.cancelQueries({ queryKey: keys.overlays(channelId), exact: true });
  client.setQueryData<OverlayInfo[]>(keys.overlays(channelId), (current) => current && patch(current));
}

/** Die alte Adresse einer Szene gilt nicht mehr: Die neue steht sofort da, auch wenn das Nachladen scheitert. */
export async function adoptSceneUrl(client: QueryClient, channelId: string, key: string, url: string): Promise<void> {
  await patchScenes(client, channelId, (scenes) => scenes.map((scene) => scene.key === key ? { ...scene, url } : scene));
  if (key !== MAIN_SCENE) return;
  // Unter „Verbindung“ ist die Adresse der ersten Szene dieselbe.
  await client.cancelQueries({ queryKey: keys.links(channelId) });
  client.setQueryData<ConnectionLinks>(keys.links(channelId),
    (current) => current && { ...current, links: { ...current.links, overlay: url } });
}

const adopt = (saved: OverlayInfo) => (scenes: OverlayInfo[]): OverlayInfo[] => scenes.some(({ key }) => key === saved.key)
  ? scenes.map((scene) => scene.key === saved.key && (scene.revision ?? 0) <= (saved.revision ?? 0) ? saved : scene)
  : [...scenes, saved];

/**
 * Wie alle Schreibwege über `useWrite`: `run` liefert `undefined`, wenn die Rückfrage abgelehnt wurde oder derselbe
 * Vorgang schon läuft, und wirft, wenn der Server ablehnt, nach der Meldung. Nach Rotieren und Löschen fragt der Aufrufer.
 */
export function useSceneWrites(channelId: string) {
  const queryClient = useQueryClient();
  const api = channelApi(channelId);
  const shared = { channelId, resource: "overlays", errorText: sceneErrorText };

  async function send<T>(path: string, method: string, body: unknown): Promise<T> {
    try {
      return await request<T>(`${api}${path}`, { method, body });
    } catch (error) {
      if (error instanceof ApiError && staleCodes.has(error.code)) {
        void queryClient.invalidateQueries({ queryKey: keys.overlays(channelId) });
      }
      throw error;
    }
  }

  const createScene = useWrite<SceneCreate, OverlayInfo>({
    ...shared,
    // Eine neue Szene ist nirgends geöffnet.
    ask: false,
    fn: async (body) => {
      const made = await send<OverlayInfo>("/overlays", "POST", body);
      await patchScenes(queryClient, channelId, adopt(made));
      return made;
    }
  });
  const renameScene = useWrite<SceneRename, OverlayInfo>({
    ...shared,
    ask: false,
    fn: async ({ scene, name }) => {
      const body = scene.key === MAIN_SCENE ? { name }
        : { name, expected_revision: scene.revision, expected_record_id: scene.record_id };
      const saved = await send<OverlayInfo>(`/overlays/${encodeURIComponent(scene.key)}`, "PUT", body);
      await patchScenes(queryClient, channelId, adopt(saved));
      return saved;
    }
  });
  const rotateScene = useWrite<{ key: string }, { url: string }>({
    ...shared,
    ask: false,
    fn: async ({ key }) => {
      const rotated = await send<{ url: string }>(`/overlays/${encodeURIComponent(key)}/rotate`, "POST", {});
      await adoptSceneUrl(queryClient, channelId, key, rotated.url);
      return rotated;
    }
  });
  const deleteScene = useWrite<SceneDelete, null>({
    ...shared,
    ask: false,
    fn: async ({ scene, onDeleted }) => {
      await send(`/overlays/${encodeURIComponent(scene.key)}`, "DELETE",
        { expected_revision: scene.revision, expected_record_id: scene.record_id });
      onDeleted?.();
      await patchScenes(queryClient, channelId, (scenes) => scenes.filter(({ key }) => key !== scene.key));
      return null;
    }
  });
  const moveTopfi = useWrite<{ overlay: string }, { overlay: string }>({
    ...shared,
    fn: async (body) => {
      const moved = await send<{ overlay: string }>("/topfi/overlay", "PUT", body);
      await patchScenes(queryClient, channelId, (scenes) => scenes.map((scene) => ({ ...scene, topfi: scene.key === moved.overlay })));
      return moved;
    }
  });

  /** Die Adresse, wie sie jetzt gilt; wirft nach der Meldung. */
  async function loadSceneUrl(key: string): Promise<string> {
    let scenes: OverlayInfo[];
    try {
      await queryClient.cancelQueries({ queryKey: keys.overlays(channelId), exact: true });
      scenes = await readScenes(channelId);
    } catch (error) {
      toast(URL_UNCHECKED, "error");
      throw error;
    }
    queryClient.setQueryData(keys.overlays(channelId), scenes);
    const scene = scenes.find((item) => item.key === key);
    if (!scene?.url) {
      const message = scene ? URL_UNCHECKED : sceneMessages.overlay_not_found;
      toast(message, "error");
      throw new Error(message);
    }
    return scene.url;
  }

  /**
   * Kopiert die Adresse, wie sie jetzt gilt: Eine Rotation in einem anderen Tab ändert weder Schlüssel noch Revision.
   * `null`: nichts kopiert, die Meldung steht schon da. `copied: false`: Der Browser hat abgelehnt, die Adresse gehört
   * zum Markieren auf die Seite. Gehört direkt in den Klick, davor darf nichts warten.
   */
  async function copySceneUrl(key: string): Promise<{ url: string; copied: boolean } | null> {
    const loading = loadSceneUrl(key);
    const copied = await copyLoadedText(loading, {
      success: "Browserquellen-Adresse kopiert.",
      failure: "Kopieren ging nicht. Markiere die Adresse und kopiere sie selbst."
    });
    return copied === null ? null : { url: await loading, copied };
  }

  return { createScene, renameScene, rotateScene, deleteScene, moveTopfi, copySceneUrl };
}

/** Ohne Schlüssel für Adressen gibt der Server die Liste nie heraus; speichern lässt sich eine Szene trotzdem. */
const hasNoAddresses = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 503 && error.code === "link_signing_unavailable";

/**
 * Holt alles, was ein Szenen-Editor zeigt, und legt es zusammen ab. Anders als `invalidateQueries` wirft es, wenn etwas
 * davon scheitert, auch ohne Netz; dann bleibt der bisherige Stand stehen. Nur die erste Szene braucht die Liste nicht: Kann
 * der Server keine Adressen ausstellen, bleibt für sie die bisherige.
 */
export async function loadSceneContent(client: QueryClient, channelId: string, sceneKey: string): Promise<void> {
  const signal = AbortSignal.timeout(ANSWER_MS);
  const read = (path: string) => (): Promise<unknown> => request(`${channelApi(channelId)}${path}`, { signal });
  const sources: Array<{ queryKey: QueryKey; load: () => Promise<unknown> }> = [
    { queryKey: keys.overlays(channelId), load: () => readScenes(channelId, signal).catch((error: unknown) => {
      if (sceneKey === MAIN_SCENE && hasNoAddresses(error)) return undefined;
      throw error;
    }) },
    { queryKey: keys.widgets(channelId), load: () => readWidgets(channelId, signal) },
    { queryKey: keys.alerts(channelId), load: read("/alerts") },
    { queryKey: keys.topfi(channelId), load: read("/topfi") },
    { queryKey: keys.config(channelId), load: read("/config") }
  ];
  // Laufende Abfragen haben vielleicht noch den Stand davor. `exact`, weil `keys.topfi` auch Anfang von `topfiStatus` ist.
  await Promise.all(sources.map(({ queryKey }) => client.cancelQueries({ queryKey, exact: true })));

  const updates = (queryKey: QueryKey): number => client.getQueryState(queryKey)?.dataUpdateCount ?? 0;
  const loadOne = async (source: typeof sources[number]) => {
    const before = updates(source.queryKey);
    return { source, before, data: await source.load() };
  };
  const isOutdated = ({ source, before }: { source: typeof sources[number]; before: number }): boolean => updates(source.queryKey) !== before;
  let loaded = await Promise.all(sources.map(loadOne));
  // Kam inzwischen etwas Neueres in den Cache, etwa ein nebenan gespeicherter Alert, gilt die Antwort nicht mehr. Oft ist
  // dort aber nur dieses eine Element neu und der Rest der Liste alt: Deshalb wird noch einmal gelesen.
  while (loaded.some(isOutdated)) {
    loaded = await Promise.all(loaded.map((item) => isOutdated(item) ? loadOne(item.source) : item));
  }
  for (const { source, data } of loaded) if (data !== undefined) client.setQueryData(source.queryKey, data);
}

/** Schickt alle Änderungen an einer Szene. Wirft auch, wenn zu lange keine Antwort kommt. */
export const saveSceneContent = (channelId: string, key: string, body: SceneContent): Promise<null> =>
  request(`${channelApi(channelId)}/overlays/${encodeURIComponent(key)}/content`,
    { method: "PUT", body, signal: AbortSignal.timeout(ANSWER_MS) });
