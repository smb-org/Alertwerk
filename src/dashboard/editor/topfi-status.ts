import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";

export type TopfiWidgetStatus = "checking" | "unchecked" | "ready" | "busy" | "disconnected" | "unavailable" | "unconfigured";

export interface TopfiStatusResponse {
  configured?: boolean;
  enabled?: boolean;
  checking?: boolean;
  ready?: boolean;
  reason?: string | null;
  busy?: boolean;
  budget?: { available: boolean };
  last?: { at: number; ready: boolean; reason: string | null; busy: boolean;
    budget: { available: boolean } } | null;
  warning?: { at: number; reason: string } | null;
  /** Fehlt bei einem älteren Worker. `null` heißt: keine Delegation im Event-Log. */
  last_delegation?: TopfiLastDelegation | null;
}

export interface TopfiLastDelegation {
  seq: number;
  at: number;
  type: string;
  /** Ein neuerer Worker kann weitere Ergebnisse kennen. */
  outcome: string;
}

const LIVE_POLL_MS = 15_000;

/** Ohne Zugangsdaten antwortet der Server mit 503. Das ist hier ein normaler Status, kein Fehler. */
async function fetchTopfiStatus(channelId: string, signal: AbortSignal): Promise<TopfiStatusResponse> {
  try {
    return await request<TopfiStatusResponse>(`/api/c/${encodeURIComponent(channelId)}/topfi/status`, { signal });
  } catch (error) {
    if (error instanceof ApiError && error.code === "topfi_not_configured") return { ...error.data, configured: false };
    throw error;
  }
}

/** Gemeinsame Abfrage für den Schlüssel `topfiStatus`: Alle Nutzer teilen sich Antwort und Fehler. */
export function topfiStatusQueryOptions(channelId: string) {
  return {
    queryKey: keys.topfiStatus(channelId),
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchTopfiStatus(channelId, signal),
    retry: false as const
  };
}

export function mapTopfiWidgetStatus(query: {
  isPending: boolean;
  isError: boolean;
  data?: TopfiStatusResponse;
}): TopfiWidgetStatus {
  if (query.isPending) return "checking";
  if (query.isError) return "unavailable";
  if (query.data?.configured === false) return "unconfigured";
  if (query.data?.configured === true) {
    if (query.data.checking) return "checking";
    if (query.data.last === null) return "unchecked";
    if (query.data.last) {
      const last = query.data.last;
      if (last.reason === "unavailable") return "unavailable";
      if (last.ready && last.budget.available) return "ready";
      if (last.reason === "busy" || last.reason === "budget_exhausted" || last.busy) return "busy";
      return "disconnected";
    }
  }
  if (query.data?.reason === "unavailable") return "unavailable";
  if (query.data?.ready === true) return "ready";
  if (query.data?.reason === "busy" || query.data?.reason === "budget_exhausted" ||
      query.data?.busy === true || query.data?.budget?.available === false) return "busy";
  return "disconnected";
}

export function topfiWidgetStatusLabel(status: TopfiWidgetStatus): string {
  if (status === "ready") return "Widget bereit";
  if (status === "busy") return "Topfi ausgelastet";
  if (status === "unchecked") return "Noch nicht geprüft";
  if (status === "disconnected") return "Topfi ist nicht verbunden";
  if (status === "unconfigured") return "Topfi ist nicht eingerichtet";
  if (status === "unavailable") return "Status nicht abrufbar";
  return "Verbindung wird geprüft …";
}

/** Mit `live` alle 15 Sekunden, solange der Tab sichtbar ist. Während einer Prüfung einmal je Sekunde. */
export function useTopfiStatus(channelId: string, { live = false }: { live?: boolean } = {}) {
  const query = useQuery({
    ...topfiStatusQueryOptions(channelId),
    staleTime: 30_000,
    refetchInterval: ({ state }) => state.data?.checking && state.data.configured !== false ? 1_000
      : live ? LIVE_POLL_MS : false,
    ...(live ? { refetchOnWindowFocus: "always" as const } : {})
  });
  const { refetch } = query;
  useEffect(() => {
    if (live) void refetch({ cancelRefetch: false });
  }, [live, refetch]);
  // Nach einem gescheiterten Versuch ohne Daten nicht bei jeder Abfrage auf "wird geladen" zurückspringen.
  const failed = query.isError || (query.isPending && query.errorUpdateCount > 0);
  return { ...query, failed, loading: query.isPending && !failed };
}

export function topfiStatusState(status: TopfiStatusResponse | undefined, pending: boolean, failed: boolean,
  checking: boolean): "error" | "muted" | "warning" | "ok" {
  if (failed) return "error";
  if (status?.configured === false) return "muted";
  if (checking || pending || status?.checking) return "warning";
  if (status?.configured && status.last === null) return "muted";
  if (status?.configured && status.last?.reason === "unavailable") return "error";
  if (status?.configured && status.last?.ready && status.last.budget.available) return "ok";
  return "warning";
}

export function topfiStatusLabel(status: TopfiStatusResponse | undefined, pending: boolean, failed: boolean): string {
  if (pending) return "Wird geprüft";
  if (failed) return "Status nicht abrufbar";
  if (!status?.configured) return "Nicht eingerichtet";
  if (status.checking) return "Verbindung wird geprüft …";
  return status.last ? topfiLastLabel(status.last) : "Noch nicht geprüft";
}

/** Der zuletzt gemeldete Zustand, derselbe Text im Chip und in der Ergebniszeile. */
export function topfiLastLabel(last: NonNullable<TopfiStatusResponse["last"]>): string {
  if (last.reason === "unavailable") return "Status nicht abrufbar";
  if (last.busy) return "Topfi ist beschäftigt";
  return last.ready && last.budget.available ? "Bereit" : "Gerade nicht bereit";
}
