import { useQuery } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";

export interface ConnectionStatus {
  configured?: Record<string, boolean>;
  unconfigured?: string[];
  overlay_socket?: { connected?: boolean; count?: number };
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

export function useConnectionStatus(channelId: string, { enabled = true }: QueryOptions = {}) {
  return useQuery({
    queryKey: keys.status(channelId),
    queryFn: ({ signal }) => request<ConnectionStatus>(`/api/c/${encodeURIComponent(channelId)}/status`, { signal }),
    enabled,
    staleTime: 30_000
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

export function useConnectionLinks(channelId: string) {
  return useQuery({
    queryKey: keys.links(channelId),
    queryFn: ({ signal }) => request<ConnectionLinks>(`/api/c/${encodeURIComponent(channelId)}/links`, { signal })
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
