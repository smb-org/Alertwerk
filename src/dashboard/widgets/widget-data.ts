/** Abfrage und Schreibwege der Widgets für Seite, Pult und Szene. */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";
import { channelError } from "../sections/channel-errors";
import { widgetErrorText, widgetReplacedText } from "./widget-texts";

const POLL_MS = 5_000;
/** Bei diesen Codes stimmt der gezeigte Stand nicht mehr. */
const staleCodes = new Set(["widget_not_found", "chat_unavailable", "widget_kind_taken", "widget_kind_limit", "widget_empty",
  "widget_not_placed", "overlay_not_found"]);

/** Womit ein Schreibweg prüft, dass er den Stand trifft, von dem er ausging. */
export interface WidgetIdentity {
  id: number;
  expected_revision: number;
  expected_record_id: string;
}

/** `overlay`: die Szene von `place`, ohne Angabe die erste. Herausnehmen (`place: null`) nennt sie immer. */
export type WidgetSave = WidgetIdentity & { name?: string; settings?: Record<string, unknown> } &
  ({ overlay?: string; place?: WidgetPlace } | { overlay: string; place: null });

/** Was Einblenden und Ausblenden schalten: ohne `overlay` in allen Szenen, in denen das Widget liegt. */
export interface WidgetSwitchTarget {
  widget: Pick<WidgetView, "id" | "record_id">;
  overlay?: string;
}

const channelApi = (channelId: string): string => `/api/c/${encodeURIComponent(channelId)}`;

const readWidgets = async (channelId: string, signal?: AbortSignal): Promise<WidgetView[]> =>
  (await request<{ widgets?: WidgetView[] }>(`${channelApi(channelId)}/widgets`, { signal })).widgets ?? [];

export const widgetsQueryOptions = (channelId: string) => ({
  queryKey: keys.widgets(channelId),
  queryFn: ({ signal }: { signal: AbortSignal }) => readWidgets(channelId, signal),
  staleTime: 0
});

/** `poll` fragt alle 5 s neu ab, für Pult und Seite, solange sie sichtbar sind. */
export function useWidgets(channelId: string, { enabled = true, poll = false }: { enabled?: boolean; poll?: boolean } = {}) {
  return useQuery({
    ...widgetsQueryOptions(channelId),
    enabled,
    refetchInterval: enabled && poll ? POLL_MS : false
  });
}

/**
 * Den gespeicherten Stand übernehmen, falls das Nachladen scheiterte oder die Abfrage ruht: Ein offener Entwurf der Seite
 * „Widgets“ gälte sonst weiter als ungespeichert.
 */
export function adoptSavedWidget(queryClient: QueryClient, channelId: string, saved: WidgetView): void {
  queryClient.setQueryData<WidgetView[]>(keys.widgets(channelId), (current) => current?.map((item) =>
    item.record_id === saved.record_id && item.revision < saved.revision ? saved : item));
}

/** Was in einer Szene geschaltet wurde, gilt dort auch, wenn das Nachladen danach scheitert. */
async function adoptShown(queryClient: QueryClient, channelId: string, recordId: string, overlay: string, isShown: boolean): Promise<void> {
  // Eine laufende Abfrage hat noch den Stand davor.
  await queryClient.cancelQueries({ queryKey: keys.widgets(channelId) });
  queryClient.setQueryData<WidgetView[]>(keys.widgets(channelId), (current) => current?.map((item) => {
    if (item.record_id !== recordId) return item;
    const others = item.shown_in.filter((key) => key !== overlay);
    return { ...item, shown_in: isShown ? [...others, overlay] : others };
  }));
}

/**
 * Jedes `run` liefert `undefined`, wenn die Rückfrage abgelehnt wurde oder derselbe Schreibvorgang schon läuft, und wirft,
 * wenn der Server ablehnt. Vor dem Wurf meldet `useWrite` den Fehler, bei einem Konflikt mit „Neu laden“, das den Entwurf
 * der Seite „Widgets“ verwirft.
 *
 * `onSaveError` ersetzt diese Behandlung für `saveWidget` ganz: keine Meldung, kein „Neu laden“, kein verworfener Entwurf.
 * Melden und `keys.widgets` neu laden muss dann der Aufrufer; `run` wirft weiterhin.
 *
 * `queueSwitches`: Ein Aufruf von `showWidget` oder `hideWidget`, während einer läuft, wartet, statt auszufallen. Für
 * Aufrufer mit vielen Widgets, die einen zweiten Klick auf dasselbe selbst abfangen. `queueSaves`: ebenso für `saveWidget`.
 */
export function useWidgetWrites(channelId: string, { onSaveError, queueSwitches = false, queueSaves = false }: {
  onSaveError?: (error: unknown, variables: WidgetSave) => void; queueSwitches?: boolean; queueSaves?: boolean } = {}) {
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
    // Scheitert das Nachladen, fehlte das neue Widget sonst auf der Seite.
    onSaved: (created) => queryClient.setQueryData<WidgetView[]>(keys.widgets(channelId), (current) =>
      current?.some(({ id }) => id === created.id) === false ? [...current, created] : current),
    fn: async ({ kind }) => {
      const names = new Set((await readWidgets(channelId)).map(({ name }) => name));
      return send("", "POST", { kind, name: freeName(widgetKindInfo(kind)?.label ?? kind, names) });
    }
  });
  const saveWidget = useWrite<WidgetSave, WidgetView>({
    ...shared,
    onError: onSaveError,
    queue: queueSaves,
    onSaved: (saved) => adoptSavedWidget(queryClient, channelId, saved),
    fn: ({ id, ...body }) => send(`/${String(id)}`, "PUT", body)
  });
  const deleteWidget = useWrite<WidgetIdentity, null>({
    ...shared,
    ask: "delete",
    fn: ({ id, ...body }) => send(`/${String(id)}`, "DELETE", body)
  });
  // Die Kennung geht immer mit: Ein Import vergibt Nummern neu.
  const switchWidget = (action: "show" | "hide") => async ({ widget, overlay }: WidgetSwitchTarget): Promise<null> => {
    await send(`/${String(widget.id)}/${action}`, "POST", { expected_record_id: widget.record_id, overlay });
    if (overlay !== undefined) await adoptShown(queryClient, channelId, widget.record_id, overlay, action === "show");
    return null;
  };
  const onSwitchError = (error: unknown) => {
    if (error instanceof ApiError && error.code === "record_identity_conflict") {
      void queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) });
      toast(widgetReplacedText, "error");
    } else toast(widgetErrorText(error), "error");
  };
  const showWidget = useWrite<WidgetSwitchTarget, null>({ ...shared, ask: "show", onError: onSwitchError, queue: queueSwitches, fn: switchWidget("show") });
  const hideWidget = useWrite<WidgetSwitchTarget, null>({ ...shared, ask: false, onError: onSwitchError, queue: queueSwitches, fn: switchWidget("hide") });
  // Derselbe Abgleich wie unter „Verbindung“. Er wartet auf Twitch, „Ausblenden“ darf dahinter nicht anstehen.
  const retryChat = useWrite<void, unknown>({
    ...shared,
    parallel: true,
    errorText: channelError,
    fn: async () => {
      try {
        return await request(`${api}/subscriptions/reconcile`, { method: "POST", body: {} });
      } finally {
        void queryClient.invalidateQueries({ queryKey: keys.subscriptions(channelId) });
        void queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) });
      }
    }
  });

  return { createWidget, saveWidget, deleteWidget, showWidget, hideWidget, retryChat };
}

/** „Text und Bild“, danach „Text und Bild 2“ mit der ersten freien Zahl: Ein Name geht nur einmal. */
function freeName(label: string, taken: ReadonlySet<string>): string {
  let name = label;
  for (let number = 2; taken.has(name); number += 1) name = `${label} ${String(number)}`;
  return name;
}

/** Hält einen Platz in den Grenzen von `validateWidgetPlace`, wie bei Alerts. */
export function clampWidgetPlace({ x, y, sw }: WidgetPlace): WidgetPlace {
  return { x: Math.max(-50, Math.min(150, x)), y: Math.max(-50, Math.min(150, y)), sw: Math.max(1, Math.min(150, sw)) };
}
