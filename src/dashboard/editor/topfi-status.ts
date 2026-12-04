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
}

export type TopfiStatus = TopfiStatusResponse;

export function mapTopfiWidgetStatus(query: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data?: TopfiStatusResponse;
}): TopfiWidgetStatus {
  if (query.isPending) return "checking";
  if (query.error instanceof ApiError && query.error.code === "topfi_not_configured") return "unconfigured";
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

export function useTopfiStatus(channelId: string, enabled = true) {
  return useQuery({
    queryKey: keys.topfiStatus(channelId),
    queryFn: ({ signal }) => request<TopfiStatus>(`/api/c/${encodeURIComponent(channelId)}/topfi/status`, { signal }),
    enabled,
    retry: false,
    staleTime: 30_000,
    refetchInterval: (query) => query.state.data?.checking ? 1_000 : false
  });
}

export function isTopfiNotConfiguredError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "topfi_not_configured";
}

export function topfiStatusState(status: TopfiStatus | undefined, pending: boolean, error: unknown,
  checking: boolean): "error" | "muted" | "warning" | "ok" {
  if (error !== undefined && error !== null && !isTopfiNotConfiguredError(error)) return "error";
  if (isTopfiNotConfiguredError(error)) return "muted";
  if (checking || pending || status?.checking) return "warning";
  if (status?.configured && status.last === null) return "muted";
  if (status?.configured && status.last?.reason === "unavailable") return "error";
  if (status?.configured && status.last?.ready && status.last.budget.available) return "ok";
  return "warning";
}

export function topfiStatusLabel(status: TopfiStatus | undefined, pending: boolean, error?: unknown): string {
  if (pending) return "Wird geprüft";
  if (isTopfiNotConfiguredError(error)) return "Nicht eingerichtet";
  if (error !== undefined && error !== null) return "Status nicht abrufbar";
  if (!status?.configured) return "Nicht eingerichtet";
  if (status.checking) return "Verbindung wird geprüft …";
  if (!status.last) return "Noch nicht geprüft";
  if (status.last.reason === "unavailable") return "Status nicht abrufbar";
  if (status.last.busy) return "Topfi ist beschäftigt";
  return status.last.ready && status.last.budget.available ? "Bereit" : "Gerade nicht bereit";
}
