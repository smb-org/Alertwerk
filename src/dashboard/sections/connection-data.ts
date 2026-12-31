import { useQuery, type QueryClient } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";

export interface ConnectionStatus {
  configured?: Record<string, boolean>;
  unconfigured?: string[];
  overlay_socket?: { connected?: boolean; count?: number; ready?: boolean; trim_outdated?: boolean; order_outdated?: boolean;
    volume_outdated?: boolean };
  /** Je Szene; fehlt bei einem älteren Worker. */
  scenes?: Array<{ key: string; name: string; connected: boolean; count: number }>;
  live_since?: number;
  queue_size?: number;
  last_alert?: string | { at?: number; type?: string };
}

export interface Subscriptions {
  subscriptions?: { ids?: string[] };
  sync?: { status?: string; updatedAt?: number; failedTypes?: string[] };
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

export const STATUS_POLL_MS = 15_000;
const STATUS_ATTEMPT_TIMEOUT_MS = 10_000;
const STATUS_RETRY_DELAY_MS = 1_000;

/** `unready`: Eine Seite ist offen, kann aber nicht abspielen, etwa weil sie sich nicht mehr meldet. */
export type OverlayState = "ready" | "unready" | "disconnected" | "unknown";

/** `ready` fehlt bei einem älteren Worker: Mit offenem Socket ist dann nichts belegt, ohne Socket ist nie ein Overlay bereit. */
export function overlayState(socket: ConnectionStatus["overlay_socket"], failed: boolean): OverlayState {
  if (failed) return "unknown";
  if (typeof socket?.ready === "boolean") return socket.ready ? "ready" : socket.connected ? "unready" : "disconnected";
  return socket?.connected === false ? "disconnected" : "unknown";
}

export const OVERLAY_UNREADY_HINT =
  "Eine Overlay-Seite ist geöffnet, kann aber gerade nichts abspielen. Lade die Browserquelle in OBS neu.";
const TRIM_OUTDATED_HINT =
  "Die Overlay-Seite in OBS ist älter als der Zuschnitt. Lade die Browserquelle in OBS neu, bis dahin laufen zugeschnittene Videos in voller Länge.";
const ORDER_OUTDATED_HINT =
  "Die Overlay-Seite in OBS kennt den eingestellten Ablauf der Sprachausgabe noch nicht. Lade die Browserquelle in OBS neu. Bis dahin spricht die Stimme am Anfang, und manche Ebenen erscheinen zu früh.";

const VOLUME_OUTDATED_HINT =
  "Die Overlay-Seite in OBS kennt die Lautstärke einzelner Videos noch nicht. Lade die Browserquelle in OBS neu, bis dahin spielen leiser oder stumm gestellte Videos in der Lautstärke des Alerts.";

/** Texte an der Overlay-Zeile in "Verbindung und Status" und im Hinweis am Kopf, einer je Grund. Nur bei verbundenem Overlay; ein älterer Worker meldet die Felder nicht. */
export function overlayOutdatedHints(socket: ConnectionStatus["overlay_socket"], failed: boolean): string[] {
  if (overlayState(socket, failed) !== "ready") return [];
  return [
    ...(socket?.trim_outdated === true ? [TRIM_OUTDATED_HINT] : []),
    ...(socket?.order_outdated === true ? [ORDER_OUTDATED_HINT] : []),
    ...(socket?.volume_outdated === true ? [VOLUME_OUTDATED_HINT] : [])
  ];
}

/** Die Overlay-Seite in OBS kennt den Zuschnitt, die Videolautstärke oder den eingestellten Ablauf der Sprachausgabe nicht. */
export function overlayOutdated(socket: ConnectionStatus["overlay_socket"], failed: boolean): boolean {
  return overlayOutdatedHints(socket, failed).length > 0;
}

/** Holt die Statusabfrage neu, etwa nach dem Speichern eines Zuschnitts, damit der Hinweis sofort erscheint. */
export function refreshConnectionStatus(client: QueryClient, channelId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: keys.status(channelId) });
}

/** Ein Abbruchsignal je Versuch: das von React Query und eine eigene Frist (kein `AbortSignal.timeout`, damit Fake-Timer greifen). */
async function fetchWithDeadline<T>(path: string, signal: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, STATUS_ATTEMPT_TIMEOUT_MS);
  try {
    return await request<T>(path, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

/** Offline soll der Abruf scheitern statt still zu pausieren; bei 4xx keine, sonst höchstens eine Wiederholung. */
const deadlineRetry = {
  // Dieser Modus schaltet refetchOnReconnect ab, daher bei Bedarf "always".
  networkMode: "always" as const,
  retry: (failureCount: number, error: Error) => !(error instanceof ApiError && error.status < 500) && failureCount < 1,
  retryDelay: STATUS_RETRY_DELAY_MS
};

/** Gemeinsame Abfrage für den Schlüssel `links`: Wer ihn nutzt, bekommt dieselbe Frist, egal wer zuerst abruft. */
export function linksQueryOptions(channelId: string) {
  return {
    queryKey: keys.links(channelId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchWithDeadline<ConnectionLinks>(`/api/c/${encodeURIComponent(channelId)}/links`, signal),
    ...deadlineRetry
  };
}

export function useConnectionStatus(channelId: string, { enabled = true, live = false }: QueryOptions & { live?: boolean } = {}) {
  return useQuery({
    queryKey: keys.status(channelId),
    queryFn: ({ signal }) => fetchWithDeadline<ConnectionStatus>(`/api/c/${encodeURIComponent(channelId)}/status`, signal),
    enabled,
    staleTime: 30_000,
    ...deadlineRetry,
    refetchOnReconnect: "always",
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
    ...linksQueryOptions(channelId),
    enabled,
    ...(reloadOnMount ? { refetchOnMount: "always" as const } : {})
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
