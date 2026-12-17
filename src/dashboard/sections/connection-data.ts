import { useQuery } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";

export interface ConnectionStatus {
  configured?: Record<string, boolean>;
  unconfigured?: string[];
  overlay_socket?: { connected?: boolean; count?: number; ready?: boolean };
  live_since?: number;
  queue_size?: number;
  last_alert?: string | { at?: number; type?: string };
}

export interface Subscriptions {
  subscriptions?: { ids?: string[] };
  sync?: { status?: string; updatedAt?: number };
}

export interface ConnectionLinks {
  links?: Record<string, string>;
}

export interface ConnectionMember {
  userId?: string;
  user_id?: string;
  login: string;
  role: string;
}

export interface SessionChannels {
  channels?: Array<{
    channelId?: string;
    channel_id?: string;
    login?: string;
    oauth?: { status?: string; scopes?: string[] };
  }>;
}

interface QueryOptions {
  enabled?: boolean;
}

const STATUS_POLL_MS = 15_000;
const STATUS_ATTEMPT_TIMEOUT_MS = 10_000;
const STATUS_RETRY_DELAY_MS = 1_000;

export type OverlayState = "ready" | "disconnected" | "unknown";

/** `ready` fehlt bei einem älteren Worker: Mit offenem Socket ist dann nichts belegt, ohne Socket ist nie ein Overlay bereit. */
export function overlayState(socket: ConnectionStatus["overlay_socket"], failed: boolean): OverlayState {
  if (failed) return "unknown";
  if (typeof socket?.ready === "boolean") return socket.ready ? "ready" : "disconnected";
  return socket?.connected === false ? "disconnected" : "unknown";
}

/** Ein Abbruchsignal je Versuch: das von React Query und eine eigene Frist (kein `AbortSignal.timeout`, damit Fake-Timer greifen). */
async function fetchStatus(channelId: string, signal: AbortSignal): Promise<ConnectionStatus> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, STATUS_ATTEMPT_TIMEOUT_MS);
  try {
    return await request<ConnectionStatus>(`/api/c/${encodeURIComponent(channelId)}/status`, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

export function useConnectionStatus(channelId: string, { enabled = true, live = false }: QueryOptions & { live?: boolean } = {}) {
  return useQuery({
    queryKey: keys.status(channelId),
    queryFn: ({ signal }) => fetchStatus(channelId, signal),
    enabled,
    staleTime: 30_000,
    // Offline soll der Abruf scheitern statt still zu pausieren. Dieser Modus schaltet refetchOnReconnect ab, daher "always".
    networkMode: "always",
    refetchOnReconnect: "always",
    retry: (failureCount, error) => !(error instanceof ApiError && error.status < 500) && failureCount < 1,
    retryDelay: STATUS_RETRY_DELAY_MS,
    ...(live ? { refetchInterval: STATUS_POLL_MS, refetchOnWindowFocus: "always" as const } : {})
  });
}

export function useSubscriptions(channelId: string, { enabled = true }: QueryOptions = {}) {
  return useQuery({
    queryKey: keys.subscriptions(channelId),
    queryFn: ({ signal }) => request<Subscriptions>(`/api/c/${encodeURIComponent(channelId)}/subscriptions`, { signal }),
    enabled,
    staleTime: 30_000
  });
}

export function useConnectionLinks(channelId: string, { enabled = true, reloadOnMount = false }: QueryOptions & { reloadOnMount?: boolean } = {}) {
  return useQuery({
    queryKey: keys.links(channelId),
    queryFn: ({ signal }) => request<ConnectionLinks>(`/api/c/${encodeURIComponent(channelId)}/links`, { signal }),
    enabled,
    ...(reloadOnMount ? { refetchOnMount: "always" as const } : {})
  });
}

export function useConnectionMembers(channelId: string) {
  return useQuery({
    queryKey: keys.members(channelId),
    queryFn: ({ signal }) => request<{ members?: ConnectionMember[] }>(
      `/api/c/${encodeURIComponent(channelId)}/members`, { signal }
    )
  });
}

export function useSessionChannels({ enabled = true }: QueryOptions = {}) {
  return useQuery({
    queryKey: keys.me,
    queryFn: ({ signal }) => request<SessionChannels>("/auth/me", { signal }),
    enabled,
    staleTime: 30_000
  });
}
