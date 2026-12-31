/**
 * Was „Video je Person“ vom Server braucht: Stand der Mediathek, heutige Twitch-Namen, einen Namen auflösen und ein
 * Video aus dem Papierkorb zurückholen. Den Entwurf fasst hier nichts an.
 */
import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { TrashedMedia } from "../../shared/changes";
import type { UserLookupResult } from "../../shared/personal-media";
import type { Rule } from "../../shared/types";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { personalPeople, type PersonName } from "./personal-media-draft";
import type { PersonalLibraryMedia, PersonalMediaLibrary } from "./personal-media-notes";

export interface LibraryItem extends PersonalLibraryMedia { id: number; url: string; volume?: number | null }

export interface PersonalMediaSource {
  /** `null`, bis Medien und Papierkorb beide da sind: Sonst gälte ein Video zu Unrecht als fehlend. */
  library: PersonalMediaLibrary | null;
  /** Die Videos der Mediathek, neueste zuerst. */
  videos: readonly LibraryItem[];
  status: "loading" | "error" | "ready";
  reload: () => void;
}

interface Loaded { channelId: string; media: { media: LibraryItem[] }; trash: { media: TrashedMedia[] } }

export type PersonLookup =
  | { state: "found"; user: UserLookupResult["users"][number] }
  | { state: "not_found" }
  | { state: "unreachable" };

const noNames: ReadonlyMap<string, PersonName> = new Map();

/** Stand der Mediathek für Zeilen, Dialog und Regelliste. Ohne `enabled` fragt der Hook nichts ab. */
export function usePersonalMediaLibrary(channelId: string, enabled: boolean): PersonalMediaSource {
  const api = channelApi(channelId);
  const media = useQuery<Loaded["media"]>({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<Loaded["media"]>(`${api}/media`, { signal }),
    enabled,
    placeholderData: () => undefined
  });
  const trash = useQuery<Loaded["trash"]>({
    queryKey: keys.mediaTrash(channelId),
    queryFn: ({ signal }) => request<Loaded["trash"]>(`${api}/media/trash`, { signal }),
    enabled,
    placeholderData: () => undefined
  });
  // Beide Listen wechseln gemeinsam: Zwischen zwei Antworten stünde ein eben gelöschtes Video in keiner von beiden.
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const fetching = media.isFetching || trash.isFetching;
  if (!fetching && media.data && trash.data &&
      (loaded?.channelId !== channelId || loaded.media !== media.data || loaded.trash !== trash.data)) {
    setLoaded({ channelId, media: media.data, trash: trash.data });
  }
  const shown = loaded?.channelId === channelId ? loaded : null;
  const library = useMemo<PersonalMediaLibrary | null>(() => shown && {
    media: new Map(shown.media.media.map((item) => [item.id, item])),
    trash: new Map(shown.trash.media.map((item) => [item.id, item]))
  }, [shown]);
  const videos = useMemo(() => (shown?.media.media ?? []).filter((item) => item.kind === "video")
    .sort((a, b) => b.id - a.id), [shown]);
  const { refetch: refetchMedia } = media;
  const { refetch: refetchTrash } = trash;
  const reload = useCallback(() => {
    void refetchMedia();
    void refetchTrash();
  }, [refetchMedia, refetchTrash]);
  const status = library ? "ready" : !fetching && (media.isError || trash.isError) ? "error" : "loading";
  return useMemo(() => ({ library, videos, status, reload }), [library, videos, status, reload]);
}

/**
 * Die heutigen Namen der Personen der gespeicherten Regel, nach Twitch-ID. Nur Anzeige, bis die Regel das nächste Mal
 * gespeichert wird. Wen Twitch nicht nennt, der fehlt; dann gilt der gespeicherte Name.
 */
export function usePersonNames(channelId: string, stored: Rule | null | undefined, enabled: boolean): ReadonlyMap<string, PersonName> {
  const ids = stored ? [...new Set(personalPeople(stored).map((person) => person.user_id))].sort() : [];
  const { data } = useQuery<UserLookupResult>({
    queryKey: keys.userLookup(channelId, ids),
    queryFn: ({ signal }) => request<UserLookupResult>(
      `${channelApi(channelId)}/users/lookup?${new URLSearchParams({ ids: ids.join(",") }).toString()}`, { signal }),
    enabled: enabled && ids.length > 0,
    retry: false
  });
  return useMemo(() => data ? new Map(data.users.map(({ user_id, login, display_name }) =>
    [user_id, { login, display_name }])) : noNames, [data]);
}

/** Löst einen Twitch-Namen auf. Jeder Fehler heißt „nicht erreichbar“: Eingetragen wird dann niemand. */
export async function lookupPerson(channelId: string, login: string, signal?: AbortSignal): Promise<PersonLookup> {
  try {
    const { users } = await request<UserLookupResult>(
      `${channelApi(channelId)}/users/lookup?${new URLSearchParams({ login }).toString()}`, signal ? { signal } : {});
    return users[0] ? { state: "found", user: users[0] } : { state: "not_found" };
  } catch { return { state: "unreachable" }; }
}

/** Holt ein Medium aus dem Papierkorb zurück, wie die Mediathek: wirkt sofort. Danach sind beide Listen neu geladen. */
export function useRestoreMedia(channelId: string): { restore: (mediaId: number) => Promise<boolean>; isPending: boolean } {
  const write = useWrite<number, { error?: unknown }>({
    channelId,
    resource: "media",
    // Eine Ablehnung heißt, dass die Listen veraltet sind; deshalb laden sie auch dann neu.
    fn: async (mediaId) => {
      try {
        await request(`${channelApi(channelId)}/media/${String(mediaId)}/restore`, { method: "POST", body: {} });
        return {};
      } catch (error) { return { error }; }
    }
  });
  async function restore(mediaId: number): Promise<boolean> {
    const ok = confirmLive("restore");
    if (ok !== true && !(await ok)) return false;
    const result = await write.run(mediaId, true);
    if (!result) return false;
    if (result.error !== undefined) {
      toast(displayError(result.error), "error");
      return false;
    }
    toast("Medium zurückgeholt.");
    return true;
  }
  return { restore, isPending: write.isPending };
}

function channelApi(channelId: string): string {
  return `/api/c/${encodeURIComponent(channelId)}`;
}
