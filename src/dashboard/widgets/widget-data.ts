/** Abfrage und Schreibwege der Widgets für Seite, Pult und Szene. */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import { uniqueWidgetCopyName } from "../../composition-editor-utils";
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
interface WidgetIdentity {
  id: number;
  expected_revision: number;
  expected_record_id: string;
}

type WidgetSave = WidgetIdentity & { name?: string; settings?: Record<string, unknown>; address?: string };
type WidgetCopy = { sourceName: string; retryName?: string; copy_of: string; expected_content_print: string;
  expected_address_revision: number | null; requireFreshSource?: boolean; onSend?: (name: string) => void; answerWithin?: number };

/** Was Einblenden und Ausblenden schalten, in allen Szenen, in denen das Widget liegt. */
interface WidgetSwitchTarget {
  widget: Pick<WidgetView, "id" | "record_id">;
}

const channelApi = (channelId: string): string => `/api/c/${encodeURIComponent(channelId)}`;

export const readWidgets = async (channelId: string, signal?: AbortSignal): Promise<WidgetView[]> =>
  (await request<{ widgets?: WidgetView[] }>(`${channelApi(channelId)}/widgets`, { signal })).widgets ?? [];

const widgetsQueryOptions = (channelId: string) => ({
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
function adoptSavedWidget(queryClient: QueryClient, channelId: string, saved: WidgetView): void {
  queryClient.setQueryData<WidgetView[]>(keys.widgets(channelId), (current) => current?.map((item) =>
    item.record_id === saved.record_id && item.revision < saved.revision ? saved : item));
}

/**
 * Jedes `run` liefert `undefined`, wenn die Rückfrage abgelehnt wurde oder derselbe Schreibvorgang schon läuft, und wirft,
 * wenn der Server ablehnt. Vor dem Wurf meldet `useWrite` den Fehler, bei einem Konflikt mit „Neu laden“, das den Entwurf
 * der Seite „Widgets“ verwirft.
 */
export function useWidgetWrites(channelId: string, { onCreateError, createdReloadMs }: {
  /** Statt der Meldung beim Anlegen: wenn der Aufrufer selbst sagt, was geschehen ist. */
  onCreateError?: () => void;
  /**
   * Das Neue gilt schon mit der Antwort, nachgeladen wird im Hintergrund. Nur wenn sie kein ganzes Widget enthält, wartet das
   * Anlegen so viele Millisekunden auf die Liste. Ohne Angabe wartet es immer, bis sie da ist.
   */
  createdReloadMs?: number;
} = {}) {
  const queryClient = useQueryClient();
  const api = channelApi(channelId);
  const shared = { channelId, resource: "widgets", errorText: (error: unknown) => widgetErrorText(error) };

  async function send<T>(path: string, method: string, body: unknown, signal?: AbortSignal): Promise<T> {
    try {
      return await request<T>(`${api}/widgets${path}`, { method, body, signal });
    } catch (error) {
      if (error instanceof ApiError && staleCodes.has(error.code)) {
        void queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) });
      }
      throw error;
    }
  }

  /**
   * `onSend` kommt unmittelbar vor dem Anlegen, mit dem Namen des Neuen: Was vorher scheitert, hat sicher nichts angelegt. Mit `answerWithin`
   * bricht das Anlegen nach so vielen Millisekunden ohne Antwort ab; eine spätere kommt nicht mehr an.
   */
  const createWidget = useWrite<{ kind: string; onSend?: (name: string) => void; answerWithin?: number }, WidgetView>({
    ...shared,
    onError: onCreateError,
    errorText: (error, { kind }) => widgetErrorText(error, kind),
    ask: false,
    // Scheitert das Nachladen, fehlte das neue Widget sonst auf der Seite.
    onSaved: (created) => {
      if (createdReloadMs !== undefined && !isWholeWidget(created)) return;
      queryClient.setQueryData<WidgetView[]>(keys.widgets(channelId), (current) =>
        current?.some(({ id }) => id === created.id) === false ? [...current, created] : current);
    },
    reloadWithin: createdReloadMs === undefined ? undefined : (created) => isWholeWidget(created) ? 0 : createdReloadMs,
    fn: async ({ kind, onSend, answerWithin }) => {
      const deadline = new AbortController();
      // Kein `AbortSignal.timeout`, damit Fake-Timer greifen.
      const timer = answerWithin === undefined ? undefined : setTimeout(() => deadline.abort(), answerWithin);
      try {
        const names = new Set((await readWidgets(channelId, deadline.signal)).map(({ name }) => name));
        const name = freeName(widgetKindInfo(kind)?.label ?? kind, names);
        onSend?.(name);
        return await send("", "POST", { kind, name }, deadline.signal);
      } finally {
        clearTimeout(timer);
      }
    }
  });
  const saveWidget = useWrite<WidgetSave, WidgetView>({
    ...shared,
    onSaved: (saved) => adoptSavedWidget(queryClient, channelId, saved),
    fn: ({ id, ...body }) => send(`/${String(id)}`, "PUT", body)
  });
  const copyWidget = useWrite<WidgetCopy, unknown>({
    ...shared,
    ask: false,
    onError: onCreateError,
    onSaved: (created) => {
      if (!isWholeWidget(created)) return;
      queryClient.setQueryData<WidgetView[]>(keys.widgets(channelId), (current) =>
        current?.some(({ id }) => id === created.id) === false ? [...current, created] : current);
    },
    reloadWithin: createdReloadMs === undefined ? undefined : (created, variables) =>
      isWholeWidget(created) && !variables.requireFreshSource ? 0 : createdReloadMs,
    fn: async ({ onSend, answerWithin, ...body }) => {
      const deadline = new AbortController();
      const timer = answerWithin === undefined ? undefined : setTimeout(() => deadline.abort(), answerWithin);
      try {
        const names = new Set((await readWidgets(channelId, deadline.signal)).map(({ name }) => name));
        const name = body.retryName ?? uniqueWidgetCopyName(body.sourceName, [...names]);
        onSend?.(name);
        return await send("", "POST", { copy_of: body.copy_of, expected_content_print: body.expected_content_print,
          expected_address_revision: body.expected_address_revision, name }, deadline.signal);
      } finally {
        clearTimeout(timer);
      }
    }
  });
  const deleteWidget = useWrite<WidgetIdentity, null>({
    ...shared,
    ask: "delete",
    fn: ({ id, ...body }) => send(`/${String(id)}`, "DELETE", body)
  });
  // Die Kennung geht immer mit: Ein Import vergibt Nummern neu.
  const switchWidget = (action: "show" | "hide") => ({ widget }: WidgetSwitchTarget): Promise<null> =>
    send(`/${String(widget.id)}/${action}`, "POST", { expected_record_id: widget.record_id });
  const onSwitchError = (error: unknown) => {
    if (error instanceof ApiError && error.code === "record_identity_conflict") {
      void queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) });
      toast(widgetReplacedText, "error");
    } else toast(widgetErrorText(error), "error");
  };
  const showWidget = useWrite<WidgetSwitchTarget, null>({ ...shared, ask: "show", onError: onSwitchError, fn: switchWidget("show") });
  const hideWidget = useWrite<WidgetSwitchTarget, null>({ ...shared, ask: false, onError: onSwitchError, fn: switchWidget("hide") });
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

  return { createWidget, copyWidget, saveWidget, deleteWidget, showWidget, hideWidget, retryChat };
}

/** Ob eine Antwort alles enthält, was Liste und Szene von einem Widget brauchen. */
export function isWholeWidget(answer: unknown): answer is WidgetView {
  const { id, record_id, revision, kind, name, settings, content_print, place, places, shown_in, chat } = (answer ?? {}) as Partial<WidgetView>;
  return typeof id === "number" && typeof revision === "number" && Array.isArray(places) && Array.isArray(shown_in) &&
    [record_id, kind, name, content_print, chat].every((text) => typeof text === "string") &&
    [settings, place].every((part) => typeof part === "object" && part !== null);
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
