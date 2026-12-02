import { ApiError } from "../data/api";

export type TopfiWidgetStatus = "checking" | "ready" | "busy" | "disconnected" | "unavailable" | "unconfigured";

export interface TopfiStatusResponse {
  ready: boolean;
  reason?: "busy" | "no_widget" | "budget_exhausted" | null;
  busy?: boolean;
  budget?: { available: boolean };
}

export function mapTopfiWidgetStatus(query: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data?: TopfiStatusResponse;
}): TopfiWidgetStatus {
  if (query.isPending) return "checking";
  if (query.error instanceof ApiError && query.error.code === "topfi_not_configured") return "unconfigured";
  if (query.isError) return "unavailable";
  if (query.data?.ready === true) return "ready";
  if (query.data?.reason === "busy" || query.data?.reason === "budget_exhausted" ||
      query.data?.busy === true || query.data?.budget?.available === false) return "busy";
  return "disconnected";
}

export function topfiWidgetStatusLabel(status: TopfiWidgetStatus): string {
  if (status === "ready") return "Widget bereit";
  if (status === "busy") return "Topfi ausgelastet";
  if (status === "disconnected") return "Topfi ist nicht verbunden";
  if (status === "unconfigured") return "Topfi ist nicht eingerichtet";
  if (status === "unavailable") return "Status nicht abrufbar";
  return "Verbindung wird geprüft …";
}

