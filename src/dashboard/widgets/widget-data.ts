/** Abfrage und Schreibwege der Widgets für Seite, Pult und Szene. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { channelError } from "../sections/channel-errors";
import { widgetErrorText } from "./widget-texts";

const POLL_MS = 5_000;
/** Bei diesen Codes stimmt der gezeigte Stand nicht mehr. */
const staleCodes = new Set(["widget_not_found", "chat_unavailable"]);

/** Womit ein Schreibweg prüft, dass er den Stand trifft, von dem er ausging. */
export interface WidgetIdentity {
  id: number;
  expected_revision: number;
  expected_record_id: string;
}

export type WidgetSave = WidgetIdentity & { name?: string; settings?: Record<string, unknown>; place?: WidgetPlace };

const channelApi = (channelId: string): string => `/api/c/${encodeURIComponent(channelId)}`;

/** `poll` fragt alle 5 s neu ab, für Pult und Seite, solange sie sichtbar sind. */
export function useWidgets(channelId: string, { enabled = true, poll = false }: { enabled?: boolean; poll?: boolean } = {}) {
  return useQuery({
    queryKey: keys.widgets(channelId),
    queryFn: async ({ signal }) =>
      (await request<{ widgets?: WidgetView[] }>(`${channelApi(channelId)}/widgets`, { signal })).widgets ?? [],
    enabled,
    staleTime: 0,
    refetchInterval: enabled && poll ? POLL_MS : false
  });
}

/**
 * Jedes `run` liefert `undefined`, wenn die Rückfrage abgelehnt wurde, und wirft nach der Meldung, wenn der Server
 * ablehnt. `draftSection`: der Entwurf, den „Neu laden“ nach einem Konflikt beim Speichern verwirft.
 */
export function useWidgetWrites(channelId: string, { draftSection }: { draftSection?: string } = {}) {
  const queryClient = useQueryClient();
  const api = channelApi(channelId);
  const shared = { channelId, resource: "widgets", errorText: widgetErrorText };

  async function send<T>(path: string, method: string, body: unknown): Promise<T> {
    try {
      return await request<T>(`${api}/widgets${path}`, { method, body });
    } catch (error) {
      if (error instanceof ApiError && staleCodes.has(error.code)) {
        void queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) });
      }
      throw error;
    }
  }

  const createWidget = useWrite<{ kind: string }, WidgetView>({
    ...shared,
    ask: false,
    fn: ({ kind }) => send("", "POST", { kind, name: widgetKindInfo(kind)?.label ?? kind })
  });
  const saveWidget = useWrite<WidgetSave, WidgetView>({
    ...shared,
    draftSection,
    fn: ({ id, ...body }) => send(`/${String(id)}`, "PUT", body)
  });
  const deleteWidget = useWrite<WidgetIdentity, null>({
    ...shared,
    ask: "delete",
    fn: ({ id, ...body }) => send(`/${String(id)}`, "DELETE", body)
  });
  const showWidget = useWrite<{ id: number }, null>({
    ...shared,
    ask: "show",
    fn: ({ id }) => send(`/${String(id)}/show`, "POST", {})
  });
  const hideWidget = useWrite<{ id: number }, null>({
    ...shared,
    ask: false,
    fn: ({ id }) => send(`/${String(id)}/hide`, "POST", {})
  });
  // Derselbe Abgleich wie unter „Verbindung“.
  const retryChat = useWrite<void, unknown>({
    ...shared,
    errorText: channelError,
    fn: async () => {
      try {
        return await request(`${api}/subscriptions/reconcile`, { method: "POST", body: {} });
      } finally {
        void queryClient.invalidateQueries({ queryKey: keys.subscriptions(channelId) });
      }
    }
  });

  return { createWidget, saveWidget, deleteWidget, showWidget, hideWidget, retryChat };
}
