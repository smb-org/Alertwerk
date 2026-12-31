import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, onTestFinished, vi } from "vitest";
import { ChannelObject } from "../../src/channel";
import { countWord, type HotWordsRound } from "../../src/channel/widgets/hot-words-round";
import { handleRequest } from "../../src/index";
import { HOT_WORDS_LIMITS } from "../../src/shared/hot-words";
import { DEFAULT_WIDGET_PLACE, widgetKindInfo } from "../../src/shared/widgets";
import { widgetInFirstScene } from "./first-scene";
import { call, identity, openOverlay, send, sql, testEnv, type Channel, type Json } from "./restore-fixtures";

// Widgets, exports and pages for the tests of moving a configuration with widgets.

/** The settings of a new hot_words widget, and the text of them in the database. */
export const SETTINGS = widgetKindInfo("hot_words")!.defaults();
export const STORED_SETTINGS = JSON.stringify({ ...SETTINGS, v: 1 });
export const PLACE = { x: 10, y: -20.5, sw: 40 };
const TOKEN = { authorization: `Bearer ${testEnv.ADMIN_TOKEN!}` };

/** Hot Words in the first scene. */
export const newWidget = async (channel: Channel, name = "Wörter"): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "hot_words", name }));
export const changeWidget = (channel: Channel, widget: Json, patch: Json): Promise<Json> =>
  call(channel, "PUT", `/widgets/${String(widget.id)}`, { ...patch, ...identity(widget) });
export const show = (channel: Channel, widget: Json): Promise<Json> => call(channel, "POST", `/widgets/${String(widget.id)}/show`);
export const widgets = async (channel: Channel): Promise<Json[]> => (await call(channel, "GET", "/widgets")).widgets as Json[];
/** `PUT /overlays/:key/content` with this one widget. */
export async function putWidgetInScene(channel: Channel, widget: Json, overlay: string, wanted: Json):
Promise<{ status: number; body: Json | null }> {
  const response = await send(channel, "PUT", `/overlays/${overlay}/content`,
    { widgets: [{ id: widget.id, record_id: widget.record_id ?? "unknown", ...wanted }] });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
}

/** Puts the widget into a scene or moves it there, or with null takes it out; returns it as `GET /widgets` then has it. */
export async function placeWidget(channel: Channel, widget: Json, overlay: string, place: Json | null): Promise<Json> {
  const listed = async (): Promise<Json> => (await widgets(channel)).find(({ id }) => id === widget.id)!;
  const found = (await listed()).places.find((item: Json) => item.overlay === overlay)?.place as Json | undefined;
  const wanted = place === null ? { placed: false } : { ...(found ? {} : { placed: true }),
    ...Object.fromEntries(Object.entries(place).map(([field, to]) =>
      [field, { from: (found ?? DEFAULT_WIDGET_PLACE as unknown as Json)[field], to }])) };
  expect(await putWidgetInScene(channel, widget, overlay, wanted)).toEqual({ status: 204, body: null });
  return listed();
}

export const addPlace = (channel: Channel, widget: Json, overlay = "zweites"): Promise<Json[]> =>
  sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, 1, 2, 3)", widget.id as number, overlay);

/** Leaves the widget with a place in another scene only, as a later version can. */
export const unplace = (channel: Channel, widget: Json): Promise<Json[]> =>
  sql(channel, "UPDATE widget_place SET overlay = 'zweites' WHERE widget_id = ?", widget.id as number);

/** Everything that is stored of widgets. */
export async function stored(channel: Channel): Promise<Record<"widget" | "widget_place" | "widget_live", Json[]>> {
  return { widget: await sql(channel, "SELECT * FROM widget ORDER BY id"),
    widget_place: await sql(channel, "SELECT * FROM widget_place ORDER BY widget_id, overlay"),
    widget_live: await sql(channel, "SELECT * FROM widget_live ORDER BY widget_id") };
}

export async function exportOf(channel: Channel): Promise<Json> {
  const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/export`, { headers: TOKEN }), testEnv);
  expect(response.status).toBe(200);
  return await response.json() as Json;
}

export async function importInto(channel: Channel, body: Json): Promise<{ status: number; body: Json }> {
  const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/import`, { method: "POST",
    body: JSON.stringify(body), headers: { ...TOKEN, origin: "https://alertwerk.test", "content-type": "application/json" } }), testEnv);
  return { status: response.status, body: await response.json() };
}

/** A widget as an export has it. */
export const exported = (values: Json = {}): Json =>
  ({ kind: "hot_words", name: "Importiert", settings: SETTINGS, places: [{ overlay: "main", ...PLACE }], ...values });

/** A page that can show widgets, and what it got about them since the last call: a marker sent last is waited for. */
export async function openPage(channel: Channel, caps = ["widgets"]): Promise<() => Promise<Json[]>> {
  const { socket, messages } = await openOverlay(channel);
  socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
  await vi.waitFor(() => expect(messages.some((message) => message.t === "widgets")).toBe(true));
  messages.length = 0;
  return async () => {
    const mark = crypto.randomUUID();
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) => {
      for (const page of state.getWebSockets("overlay")) page.send(JSON.stringify({ t: "mark", mark }));
    });
    await vi.waitFor(() => expect(messages.some((message) => message.mark === mark)).toBe(true));
    return messages.splice(0).filter((message) => message.t === "widgets" || message.t === "widget_data");
  };
}

/** As if Hot Words were not released yet, until the end of the test. In test mode it can be created all the same. */
export function hotWordsUnavailable(): void {
  const available = vi.spyOn(widgetKindInfo("hot_words")!, "available", "get").mockReturnValue(false);
  onTestFinished(() => { available.mockRestore(); });
}

/** The state of a channel in local operation, where a widget can be shown without a subscription for the chat. */
export const LOCAL_CHAT = { status: "skipped_local" };

/**
 * Call it once per file, for tests of the alarm: a widget that comes or goes has the EventSub subscriptions reconciled, which
 * is due at once and asks Twitch. Here that is over at once, as in local operation, so that the widget can be shown.
 * `widgets-chat-need.test.ts` and `widgets-chat-state.test.ts` are about the real one.
 */
export function withoutReconciliation(): void {
  beforeEach(() => {
    vi.spyOn(ChannelObject.prototype as unknown as { queueEventSubReconcile(): Promise<void> }, "queueEventSubReconcile")
      .mockImplementation(function (this: ChannelObject) {
        this.setEventSubSyncStatus(LOCAL_CHAT);
        return Promise.resolve();
      });
  });
}

/** Until the object restarts, counts stay in memory: nobody sends or saves them by itself. */
export async function withoutWidgetTimer(channel: Channel): Promise<void> {
  await channel.rpc.setWidgetTimingForTest!({ sendMs: Infinity, saveMs: Infinity });
}

/** The words that each person has been counted for; null for one that is no longer in the round. */
export function votesOf({ persons, words }: HotWordsRound): Record<string, Array<string | null>> {
  const keys = new Map(Object.entries(words).map(([key, { id }]) => [id, key]));
  return Object.fromEntries(Object.entries(persons).map(([person, ids]) => [person, ids.map(([id]) => keys.get(id) ?? null)]));
}

/** Takes the room that is left for words. Each one has two persons, so that none of them gives way to another. */
export function fillWords(round: HotWordsRound): void {
  for (let index = Object.keys(round.words).length; index < HOT_WORDS_LIMITS.words; index += 1) {
    const word = { key: `wort${String(index)}`, label: "wort", emote_id: null };
    for (const side of ["a", "b"]) expect(countWord(round, `${side}${String(index % 100)}`, word, word.key)).toBe(true);
  }
}

/** The channel plans its alarms again, as outside of tests. */
export async function planAlarms(channel: Channel): Promise<void> {
  await channel.rpc.suppressAlarmsForTest!(false);
  await channel.rpc.nextWakeForTest!(Date.now());
}

export async function alarmAt(channel: Channel): Promise<number | null> {
  await channel.rpc.drainBackgroundWorkForTest!();
  return await channel.rpc.getAlarmForTest!() as number | null;
}
