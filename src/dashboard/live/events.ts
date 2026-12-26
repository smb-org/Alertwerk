// Die letzten Ereignisse für Bühne und Strom: dieselbe Abfrage wie unter „Ereignisse“, nur mit fester Menge.
import { useQuery } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";

export type EventItem = Record<string, unknown> & { seq: number };

export const RECENT_LIMIT = 50;

/** `limit` kommt unter „Ereignisse“ nie vor, die Schlüssel stoßen also nicht zusammen. */
export function useRecentEvents(channelId: string, active: boolean, filters: { type?: string; test?: "real" } = {}) {
  const params = { limit: String(RECENT_LIMIT), ...filters };
  return useQuery({
    queryKey: keys.events(channelId, params),
    queryFn: ({ signal }) => request<{ events?: EventItem[] }>(
      `/api/c/${encodeURIComponent(channelId)}/events?${new URLSearchParams(params).toString()}`, { signal }),
    enabled: active,
    staleTime: 0,
    refetchInterval: active ? 5_000 : false
  });
}
