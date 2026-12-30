/** Abfrage und Schreibwege der Szenen. */
import { useEffect, useRef } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { OverlayInfo, PlacedAlertInfo } from "../../shared/overlays";
import type { EditorAlert } from "../editor/preview";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { useConnectionStatus, type ConnectionLinks, type ConnectionStatus } from "../sections/connection-data";
import { sceneMessages } from "../sections/channel-errors";
import { copyLoadedText } from "../shell/clipboard";
import { toast } from "../shell/toast";
import { MAIN_SCENE } from "./scene-places";
import { sceneErrorText } from "./scene-texts";

/** Bei diesen Codes stimmt die gezeigte Liste nicht mehr. */
const staleCodes = new Set(["overlay_not_found", "topfi_inside"]);
const URL_UNCHECKED = "Adresse konnte nicht geprüft werden. Versuch es noch einmal.";

/** Womit ein Schreibweg prüft, dass er den Stand trifft, von dem er ausging. Die erste Szene hat beides nicht. */
export type SceneIdentity = Pick<OverlayInfo, "key" | "record_id" | "revision">;
export interface SceneCreate { name: string; w: number; h: number; copy_of?: string }
/** Nur was sich ändert. Bei der ersten Szene zählt allein `name`: Ihre Größe steht in den Einstellungen. */
export interface SceneSave { scene: SceneIdentity; name?: string; w?: number; h?: number }
/** `onDeleted` läuft, sobald der Server gelöscht hat und bevor die Szene aus der Liste fällt. */
export interface SceneDelete { scene: SceneIdentity; onDeleted?: () => void }

const channelApi = (channelId: string): string => `/api/c/${encodeURIComponent(channelId)}`;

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
  const saveScene = useWrite<SceneSave, OverlayInfo>({
    ...shared,
    ask: ({ scene, w, h }) => scene.key !== MAIN_SCENE && (w !== undefined || h !== undefined) ? "save" : false,
    fn: async ({ scene, name, w, h }) => {
      const body = scene.key === MAIN_SCENE ? { name }
        : { name, w, h, expected_revision: scene.revision, expected_record_id: scene.record_id };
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

  return { createScene, saveScene, rotateScene, deleteScene, moveTopfi, copySceneUrl };
}

/**
 * Zieht die Antwort von `PUT /alerts/places` in Liste und Einzelabfrage nach; sie nennt nur geänderte Alerts. Nummern
 * werden nach dem Löschen wieder vergeben: Passt die `record_id` nicht, fliegt der Eintrag raus und wird neu geladen.
 */
export async function adoptPlacedAlerts(queryClient: QueryClient, channelId: string, placed: PlacedAlertInfo[]): Promise<void> {
  if (placed.length === 0) return;
  const listKey = keys.alerts(channelId);
  const affected = [listKey, ...placed.map(({ id }) => keys.alerts(channelId, id))];
  // Laufende Abfragen haben noch den Stand davor. Ohne Daten ginge eine abgebrochene verloren, sie beginnt neu.
  const unread = affected.filter((queryKey) => queryClient.getQueryState(queryKey)?.fetchStatus === "fetching" &&
    queryClient.getQueryData(queryKey) === undefined);
  await Promise.all(affected.map((queryKey) => queryClient.cancelQueries({ queryKey, exact: true })));

  const patch = (alert: EditorAlert, next: PlacedAlertInfo): EditorAlert => {
    if (next.revision < alert.revision) return alert;
    const doc = { ...alert.doc };
    delete doc.frame;
    return { ...alert, revision: next.revision, places: next.places, doc: next.frame ? { ...doc, frame: next.frame } : doc };
  };
  let isListStale = false;
  queryClient.setQueryData<{ alerts: EditorAlert[] }>(listKey, (current) => current && { alerts: current.alerts.flatMap((alert) => {
    const next = placed.find(({ id }) => id === alert.id);
    if (!next) return [alert];
    if (next.record_id === alert.record_id) return [patch(alert, next)];
    isListStale = true;
    return [];
  }) });
  const reloads = unread.map((queryKey) => queryClient.invalidateQueries({ queryKey, exact: true }));
  if (isListStale) reloads.push(queryClient.invalidateQueries({ queryKey: listKey, exact: true }));
  for (const next of placed) {
    const queryKey = keys.alerts(channelId, next.id);
    const current = queryClient.getQueryData<EditorAlert>(queryKey);
    if (!current) continue;
    if (current.record_id === next.record_id) queryClient.setQueryData(queryKey, patch(current, next));
    else reloads.push(queryClient.resetQueries({ queryKey, exact: true }));
  }
  await Promise.all(reloads);
}
