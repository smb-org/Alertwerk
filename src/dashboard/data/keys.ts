import type { QueryKey } from "@tanstack/react-query";

export const keys = {
  me: ["me"] as const,
  channels: ["channels"] as const,
  channel: (channelId: string, ...parts: readonly unknown[]) => ["c", channelId, ...parts] as const,
  config: (channelId: string) => ["c", channelId, "config"] as const,
  rules: (channelId: string, eventType?: string) => eventType
    ? ["c", channelId, "rules", eventType] as const
    : ["c", channelId, "rules"] as const,
  ruleCounts: (channelId: string) => ["c", channelId, "rules", "counts"] as const,
  alerts: (channelId: string, alertId?: number | string) => alertId === undefined
    ? ["c", channelId, "alerts"] as const
    : ["c", channelId, "alerts", alertId] as const,
  lists: (channelId: string) => ["c", channelId, "lists"] as const,
  // Sortiert: Dieselben Personen in anderer Reihenfolge sind dieselbe Abfrage.
  userLookup: (channelId: string, ids: readonly string[]) => ["c", channelId, "users", "lookup", [...ids].sort()] as const,
  counters: (channelId: string) => ["c", channelId, "counters"] as const,
  overlays: (channelId: string) => ["c", channelId, "overlays"] as const,
  widgets: (channelId: string) => ["c", channelId, "widgets"] as const,
  listMembers: (channelId: string, listId: number | string, filters: { q?: string; cursor?: string }) =>
    ["c", channelId, "lists", listId, "members", filters] as const,
  media: (channelId: string) => ["c", channelId, "media"] as const,
  // Below `media`, so whatever reloads the library after a write reloads the trash with it.
  mediaTrash: (channelId: string) => ["c", channelId, "media", "trash"] as const,
  changes: (channelId: string, filters: { kind: string; deleted: boolean; person?: string; period?: string; search?: string }) => ["c", channelId, "changes", filters] as const,
  // Außerhalb von `changes`: nur eine Zahl, die der Umschalter liest und die Liste setzt.
  deletedCount: (channelId: string) => ["c", channelId, "deleted-count"] as const,
  change: (channelId: string, seq: number) => ["c", channelId, "changes", seq] as const,
  restorePlan: (channelId: string, body: unknown) => ["c", channelId, "changes", "plan", body] as const,
  voices: (channelId: string) => ["c", channelId, "voices"] as const,
  topfi: (channelId: string) => ["c", channelId, "topfi"] as const,
  topfiStatus: (channelId: string) => ["c", channelId, "topfi", "status"] as const,
  status: (channelId: string) => ["c", channelId, "status"] as const,
  subscriptions: (channelId: string) => ["c", channelId, "subscriptions"] as const,
  links: (channelId: string) => ["c", channelId, "links"] as const,
  members: (channelId: string) => ["c", channelId, "members"] as const,
  events: (channelId: string, filters: Record<string, unknown>) => ["c", channelId, "events", filters] as const,
  event: (channelId: string, seq: number) => ["c", channelId, "events", seq] as const
};

export function resourceKey(channelId: string, resource: string): QueryKey {
  return keys.channel(channelId, resource);
}
