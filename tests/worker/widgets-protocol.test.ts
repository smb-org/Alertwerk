import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { describe, expect, it, vi } from "vitest";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { serverKind } from "../../src/channel/widgets/kinds";
import { readWidgetLive, sendWidgetData, sendWidgets, shownWidgets, writeWidgetLiveData } from "../../src/channel/widgets/live";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { DEFAULT_WIDGET_PLACE, widgetKindInfo } from "../../src/shared/widgets";
import { testActor } from "./actor";
import { widgetInFirstScene } from "./first-scene";
import { addChannel, call, check, identity, lastSeq, manageChannels, openOverlay, remove, send, sql, type Channel, type Json } from "./restore-fixtures";
import { placeWidget, SETTINGS, STORED_SETTINGS, unplace, withoutReconciliation } from "./widget-fixtures";

manageChannels();
withoutReconciliation();

const HOT_WORDS = widgetKindInfo("hot_words")!;
const PLACE = { x: 10, y: -20.5, sw: 40 };
const CAPS = ["trim", "after_voice", "voice_parts", "widgets", "text_image"];

type Overlay = Awaited<ReturnType<typeof openOverlay>>;

const newWidget = async (channel: Channel, name = "Wörter"): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "hot_words", name }));
const show = (channel: Channel, widget: Json): Promise<Json> => call(channel, "POST", `/widgets/${String(widget.id)}/show`);
const hide = (channel: Channel, widget: Json): Promise<Json> => call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
/** A place in the first scene is saved as content of that scene, name and settings are a change of the widget. */
const change = (channel: Channel, widget: Json, { place, ...patch }: Json): Promise<Json> => place
  ? placeWidget(channel, widget, "main", place as Json)
  : call(channel, "PUT", `/widgets/${String(widget.id)}`, { ...patch, ...identity(widget) });
const listed = async (channel: Channel): Promise<Json[]> => (await call(channel, "GET", "/widgets")).widgets as Json[];

async function restore(channel: Channel, ...seqs: number[]): Promise<void> {
  const { plan_id } = await check(channel, seqs);
  await call(channel, "POST", "/changes/restore", { seqs, plan_id });
}

const within = <T>(channel: Channel, run: (ctx: WidgetContext, state: DurableObjectState) => T): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, state: DurableObjectState) =>
    run((instance as { widgetContext(): WidgetContext }).widgetContext(), state));

const hello = (overlay: Overlay, caps?: string[]): void =>
  overlay.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, ...(caps ? { caps } : {}) }));

/** The messages about widgets that have arrived when everything sent until now has: a marker sent last is waited for. */
async function widgetMessages(channel: Channel, overlay: Overlay): Promise<Json[]> {
  const mark = crypto.randomUUID();
  await within(channel, (_ctx, state) => {
    for (const socket of state.getWebSockets("overlay")) socket.send(JSON.stringify({ t: "mark", mark }));
  });
  await vi.waitFor(() => expect(overlay.messages.some((message) => message.mark === mark)).toBe(true));
  return overlay.messages.filter((message) => message.t === "widgets" || message.t === "widget_data");
}

/** A page that has already got the message after its `hello`, which is not kept. */
async function openCapable(channel: Channel): Promise<Overlay> {
  const overlay = await openOverlay(channel);
  hello(overlay, CAPS);
  await vi.waitFor(() => expect(overlay.messages.filter((message) => message.t === "widgets")).toHaveLength(1));
  overlay.messages.length = 0;
  return overlay;
}

/** What both pages got since the last call, which has to be the same. */
async function news(channel: Channel, ...overlays: Overlay[]): Promise<Json[]> {
  const received = [];
  for (const overlay of overlays) received.push(await widgetMessages(channel, overlay));
  for (const overlay of overlays) overlay.messages.length = 0;
  for (const other of received) expect(other).toEqual(received[0]);
  return received[0]!;
}

const insertOther = async (channel: Channel, id: number, name: string, place = DEFAULT_WIDGET_PLACE): Promise<void> => {
  await sql(channel, "INSERT INTO widget (id, record_id, kind, name, settings, updated_at) VALUES (?, ?, 'hot_words', ?, ?, 1)",
    id, `record-${String(id)}`, name, STORED_SETTINGS);
  await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, 'main', ?, ?, ?)", id, place.x, place.y, place.sw);
};

describe("after hello", () => {
  it("a page with the capability gets one message with everything that is shown, by id", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    vi.spyOn(serverKind("hot_words"), "view").mockReturnValue(null);
    await insertOther(channel, 7, "Zweites", PLACE);
    await insertOther(channel, 8, "Verborgen");
    await show(channel, { id: 7 });
    await show(channel, widget);
    await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (7, 'zweites', 1, 2, 3)");
    const overlay = await openOverlay(channel);
    expect(await widgetMessages(channel, overlay)).toEqual([]);

    hello(overlay, CAPS);
    const live = await sql(channel, "SELECT * FROM widget_live ORDER BY widget_id");
    await vi.waitFor(async () => expect(await widgetMessages(channel, overlay)).toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 1920, h: 1080 }, items: [
      { id: widget.id, kind: "hot_words", v: 1, name: "Wörter", place: DEFAULT_WIDGET_PLACE, shown_at: live[0]!.shown_at, hide_at: live[0]!.hide_at, settings: { entries: 5, min_persons: 2 }, data: null },
      { id: 7, kind: "hot_words", v: 1, name: "Zweites", place: PLACE, shown_at: live[1]!.shown_at, hide_at: live[1]!.hide_at, settings: { entries: 5, min_persons: 2 }, data: null }
    ] }]));
  });

  it("the list is empty if nothing is shown, and a page without the capability never gets one", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const old = await openOverlay(channel);
    hello(old, CAPS.slice(0, 3));
    const overlay = await openOverlay(channel);
    hello(overlay, CAPS);
    await vi.waitFor(async () => expect(await widgetMessages(channel, overlay))
      .toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 1920, h: 1080 }, items: [] }]));
    await show(channel, widget);
    await within(channel, (ctx) => { sendWidgetData(ctx, widget.id as number); });
    expect(await widgetMessages(channel, overlay)).toHaveLength(3);
    expect(await widgetMessages(channel, old)).toEqual([]);
  });

  it("only the page that said hello gets it, and gets it again with the next hello", async () => {
    const channel = await addChannel();
    const first = await openCapable(channel);
    const second = await openCapable(channel);
    expect(await widgetMessages(channel, first)).toEqual([]);
    hello(second, CAPS);
    await vi.waitFor(async () => expect(await widgetMessages(channel, second)).toHaveLength(1));
    expect(await widgetMessages(channel, first)).toEqual([]);
  });

  it("it names the time of the server, which is not part of what is compared", async () => {
    const channel = await addChannel();
    await show(channel, await newWidget(channel));
    const overlay = await openCapable(channel);
    const later = Date.now() + 60_000;
    const [before, after] = await within(channel, (ctx) => {
      const text = shownWidgets(ctx);
      const clock = vi.spyOn(Date, "now").mockReturnValue(later);
      sendWidgets(ctx);
      const texts = [text, shownWidgets(ctx)];
      clock.mockRestore();
      return texts;
    });
    expect(await widgetMessages(channel, overlay)).toMatchObject([{ t: "widgets", now: later }]);
    expect(before).not.toBeNull();
    expect(after).toBe(before);
  });

  it("the scene is that of the channel", async () => {
    const channel = await addChannel();
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 }, expected_revision: 1 });
    const overlay = await openOverlay(channel);
    hello(overlay, CAPS);
    await vi.waitFor(async () => expect(await widgetMessages(channel, overlay)).toMatchObject([{ scene: { w: 800, h: 600 } }]));
  });
});

describe("every open page hears of", () => {
  async function setup(): Promise<{ channel: Channel; widget: Json; pages: [Overlay, Overlay] }> {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    return { channel, widget, pages: [await openCapable(channel), await openCapable(channel)] };
  }

  it("showing, showing again and hiding, but not of hiding what is not shown", async () => {
    const { channel, widget, pages } = await setup();
    await hide(channel, widget);
    expect(await news(channel, ...pages)).toEqual([]);
    for (let round = 0; round < 2; round += 1) {
      await show(channel, widget);
      const [row] = await sql(channel, "SELECT hide_at FROM widget_live");
      expect(await news(channel, ...pages)).toMatchObject([{ t: "widgets", items: [{ id: widget.id, hide_at: row!.hide_at }] }]);
    }
    await hide(channel, widget);
    expect(await news(channel, ...pages)).toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 1920, h: 1080 }, items: [] }]);
  });

  it("nothing of a show that was refused", async () => {
    const { channel, pages } = await setup();
    expect((await send(channel, "POST", "/widgets/99/show")).status).toBe(404);
    expect(await news(channel, ...pages)).toEqual([]);
  });

  it("another name, other settings and another place of a shown widget", async () => {
    const { channel, widget, pages } = await setup();
    vi.spyOn(HOT_WORDS, "display").mockImplementation((settings) => ({ shown: settings }));
    vi.spyOn(HOT_WORDS, "validate").mockImplementation((raw) => ({ ok: true, settings: raw as Json }));
    await show(channel, widget);
    await news(channel, ...pages);
    let current = widget;
    for (const [patch, item] of [[{ name: "Runde" }, { name: "Runde" }], [{ settings: { entries: 5 } }, { settings: { shown: { entries: 5 } } }],
      [{ place: PLACE }, { place: PLACE }]] as const) {
      current = await change(channel, current, patch);
      const received = await news(channel, ...pages);
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({ t: "widgets", items: [{ id: widget.id, ...item }] });
    }
    expect((await send(channel, "PUT", `/widgets/${String(widget.id)}`, { name: "Alt", ...identity(widget) })).status).toBe(409);
    expect(await news(channel, ...pages)).toEqual([]);
  });

  it("nothing that happens to a hidden widget", async () => {
    const { channel, widget, pages } = await setup();
    const renamed = await change(channel, widget, { name: "Runde", settings: SETTINGS });
    await change(channel, renamed, { place: PLACE });
    await restore(channel, await lastSeq(channel));
    const [current] = await listed(channel);
    expect(current).toMatchObject({ name: "Runde", place: DEFAULT_WIDGET_PLACE, live: null });
    await restore(channel, await remove(channel, "/widgets", current!));
    expect(await listed(channel)).toMatchObject([{ name: "Runde", live: null }]);
    expect(await news(channel, ...pages)).toEqual([]);
  });

  it("nothing of a hidden widget that is restored while another one is shown", async () => {
    const { channel, widget, pages } = await setup();
    await insertOther(channel, 7, "Zweites");
    await show(channel, { id: 7 });
    await news(channel, ...pages);
    await change(channel, widget, { name: "Runde" });
    await restore(channel, await lastSeq(channel));
    expect(await news(channel, ...pages)).toEqual([]);
  });

  it("no other size of the scene while nothing is shown", async () => {
    const { channel, pages } = await setup();
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 }, expected_revision: 1 });
    await restore(channel, await lastSeq(channel));
    expect(await news(channel, ...pages)).toEqual([]);
  });

  it("the deletion of a shown widget", async () => {
    const { channel, widget, pages } = await setup();
    await show(channel, widget);
    await news(channel, ...pages);
    await call(channel, "DELETE", `/widgets/${String(widget.id)}`, identity(widget));
    expect(await news(channel, ...pages)).toMatchObject([{ t: "widgets", items: [] }]);
  });

  it("a restored widget, once for the whole restore", async () => {
    const { channel, widget, pages } = await setup();
    await show(channel, widget);
    const renamed = await change(channel, widget, { name: "Runde" });
    const seqs = [await lastSeq(channel)];
    await change(channel, renamed, { place: PLACE });
    seqs.push(await lastSeq(channel));
    await news(channel, ...pages);
    await restore(channel, ...seqs);
    const received = await news(channel, ...pages);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ t: "widgets", items: [{ id: widget.id, name: "Wörter", place: DEFAULT_WIDGET_PLACE }] });
  });

  it("another size of the scene, by saving and by restoring it", async () => {
    const { channel, widget, pages } = await setup();
    await show(channel, widget);
    await news(channel, ...pages);
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 }, expected_revision: 1 });
    expect(await news(channel, ...pages)).toMatchObject([{ t: "widgets", scene: { w: 800, h: 600 }, items: [{ id: widget.id }] }]);
    const seq = await lastSeq(channel);
    const revision = Number((await sql(channel, "SELECT value FROM kv WHERE key = 'settings_revision'"))[0]!.value);
    await call(channel, "PUT", "/config", { timezone: "Europe/Paris", expected_revision: revision });
    expect(await news(channel, ...pages)).toEqual([]);
    await restore(channel, seq);
    expect(await news(channel, ...pages)).toMatchObject([{ t: "widgets", scene: { w: 1920, h: 1080 }, items: [{ id: widget.id }] }]);
  });

  it("a widget that hides by itself, whether the channel is awake or starts for it", async () => {
    const { channel, widget, pages } = await setup();
    const tick = async (): Promise<void> => {
      await channel.rpc.suppressAlarmsForTest!(false);
      await channel.rpc.nextWakeForTest!(Date.now());
      await runDurableObjectAlarm(env.CHANNEL.getByName(channel.id));
      await channel.rpc.drainBackgroundWorkForTest!();
    };
    await show(channel, widget);
    await news(channel, ...pages);
    await tick();
    expect(await news(channel, ...pages)).toEqual([]);
    await sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now() - 1);
    await tick();
    expect(await news(channel, ...pages)).toMatchObject([{ t: "widgets", items: [] }]);

    await show(channel, widget);
    await news(channel, ...pages);
    await sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now() - 1);
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect(await news(channel, ...pages)).toMatchObject([{ t: "widgets", items: [] }]);
  });

  it("new data of a shown widget", async () => {
    const { channel, widget, pages } = await setup();
    vi.spyOn(serverKind("hot_words"), "read").mockImplementation((stored) => stored);
    vi.spyOn(serverKind("hot_words"), "view").mockImplementation(({ data }) => ({ count: (data as Json | null)?.count ?? 0 }));
    await within(channel, (ctx) => { sendWidgetData(ctx, widget.id as number); });
    expect(await news(channel, ...pages)).toEqual([]);
    await show(channel, widget);
    await news(channel, ...pages);
    await within(channel, (ctx) => {
      const { shown_at } = readWidgetLive(ctx, widget.id as number)!;
      writeWidgetLiveData(ctx, widget.id as number, shown_at, { count: 2, voters: ["geheim"] }, Date.now());
      sendWidgetData(ctx, widget.id as number);
    });
    expect(await news(channel, ...pages)).toEqual([{ t: "widget_data", id: widget.id, data: { count: 2 } }]);
  });
});

describe("what leaves the server", () => {
  it("is display(settings) and view of the data, never what is stored", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await sql(channel, "UPDATE widget SET settings = '{\"v\":1,\"entries\":5,\"intern\":\"geheim\"}'");
    const display = vi.spyOn(HOT_WORDS, "display").mockImplementation(({ entries }) => ({ entries }));
    vi.spyOn(serverKind("hot_words"), "read").mockImplementation((stored) => stored);
    const view = vi.spyOn(serverKind("hot_words"), "view").mockReturnValue({ top: [] });
    const overlay = await openCapable(channel);
    await show(channel, widget);
    await sql(channel, "UPDATE widget_live SET data = '{\"voters\":[\"geheim\"]}'");
    await within(channel, (ctx) => {
      sendWidgets(ctx);
      sendWidgetData(ctx, widget.id as number);
    });
    const received = await widgetMessages(channel, overlay);
    expect(received.slice(-2)).toMatchObject([{ t: "widgets", items: [{ settings: { entries: 5 }, data: { top: [] } }] },
      { t: "widget_data", id: widget.id, data: { top: [] } }]);
    // The version of the settings is nothing a kind gets to see.
    expect(display).toHaveBeenLastCalledWith({ entries: 5, intern: "geheim" });
    expect(view).toHaveBeenCalledTimes(3);
    expect(view).toHaveBeenLastCalledWith({ data: { voters: ["geheim"] }, settings: { entries: 5, intern: "geheim" }, blockTerms: [],
      mediaUrl: expect.any(Function), address: null, since: expect.any(Number) });
    expect(JSON.stringify(received)).not.toContain("geheim");
  });

  it("is nothing of the data for hot_words, neither in a message nor in the list", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const overlay = await openCapable(channel);
    await show(channel, widget);
    await within(channel, (ctx) => {
      const { shown_at } = readWidgetLive(ctx, widget.id as number)!;
      writeWidgetLiveData(ctx, widget.id as number, shown_at, { voters: ["geheim"] }, Date.now());
      sendWidgets(ctx);
      sendWidgetData(ctx, widget.id as number);
    });
    const received = await widgetMessages(channel, overlay);
    expect(received).toHaveLength(3);
    expect(JSON.stringify([received, await listed(channel)])).not.toContain("geheim");
  });

  it("leaves out a shown widget without a place in main", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await insertOther(channel, 7, "Zweites");
    await show(channel, widget);
    await show(channel, { id: 7 });
    await unplace(channel, { id: 7 });
    const overlay = await openOverlay(channel);
    hello(overlay, CAPS);
    await within(channel, (ctx) => { sendWidgetData(ctx, 7); });
    const received = await widgetMessages(channel, overlay);
    expect(received).toHaveLength(1);
    expect((received[0]!.items as Json[]).map((item) => item.id)).toEqual([widget.id]);
  });

  it("leaves out a kind that this version does not know", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await sql(channel, "INSERT INTO widget (id, record_id, kind, name, settings, updated_at) VALUES (7, 'r', 'fixture', 'Neu', '{\"v\":1}', 1)");
    await sql(channel, "INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at) VALUES (7, 1, ?, 1)", Date.now() + 60_000);
    const overlay = await openCapable(channel);
    await show(channel, widget);
    await within(channel, (ctx) => { sendWidgetData(ctx, 7); });
    const received = await widgetMessages(channel, overlay);
    expect(received).toHaveLength(1);
    expect((received[0]!.items as Json[]).map((item) => item.id)).toEqual([widget.id]);
  });
});

describe("overlay_outdated", () => {
  it("is true only while a widget is shown and the owner cannot show it", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const outdated = async (): Promise<unknown> => (await listed(channel))[0]!.overlay_outdated;
    await show(channel, widget);
    expect(await outdated()).toBe(false); // no owner

    const old = await openOverlay(channel);
    expect(await outdated()).toBe(true);
    expect((await change(channel, widget, { place: PLACE })).overlay_outdated).toBe(true);
    await hide(channel, widget);
    expect(await outdated()).toBe(false);
    await show(channel, widget);
    expect(await outdated()).toBe(true);

    await openCapable(channel); // the newest page is the owner
    expect(await outdated()).toBe(false);
    hello(old);
    await vi.waitFor(async () => expect(await outdated()).toBe(true));
  });

  it("is false for a running widget without a place in main, which no page shows", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await show(channel, widget);
    await openOverlay(channel);
    await unplace(channel, widget);
    expect((await listed(channel))[0]).toMatchObject({ overlay_outdated: false, live: { notice: null } });
  });
});

describe("a web page", () => {
  const ADDRESS = "https://widget.example/eins";
  const WEB_CAPS = [...CAPS, "web_page"];
  const DENIED_CAPS = [...CAPS, "web_page_denied"];

  async function openWith(channel: Channel, caps: string[]): Promise<Overlay> {
    const overlay = await openOverlay(channel);
    hello(overlay, caps);
    await vi.waitFor(() => expect(overlay.messages.filter((message) => message.t === "widgets")).toHaveLength(1));
    overlay.messages.length = 0;
    return overlay;
  }
  /** A web page and a „Text und Bild“, both shown. */
  async function webSetup(): Promise<{ channel: Channel; web: Json; banner: Json }> {
    const channel = await addChannel();
    const web = await widgetInFirstScene(channel.id,
      await call(channel, "POST", "/widgets", { kind: "web_page", name: "Seite", address: ADDRESS }));
    const banner = await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } }));
    await show(channel, web);
    await show(channel, banner);
    return { channel, web, banner };
  }
  const itemsOf = async (channel: Channel, overlay: Overlay): Promise<Json[]> => {
    const all = await widgetMessages(channel, overlay);
    overlay.messages.length = 0;
    return all.filter((message) => message.t === "widgets").at(-1)!.items as Json[];
  };

  it("goes only to pages that show web pages; everything else is the same for all", async () => {
    const { channel, web, banner } = await webSetup();
    const capable = await openWith(channel, WEB_CAPS);
    const denied = await openWith(channel, DENIED_CAPS);
    const old = await openWith(channel, CAPS);
    const both = await openWith(channel, [...CAPS, "web_page", "web_page_denied"]);
    await within(channel, (ctx) => { sendWidgets(ctx); });
    const [withAddress, ...others] = [await itemsOf(channel, capable), await itemsOf(channel, denied),
      await itemsOf(channel, old), await itemsOf(channel, both)];
    expect(withAddress!.map(({ id }) => id)).toEqual([web.id, banner.id]);
    expect(withAddress![0]).toMatchObject({ kind: "web_page", settings: { w: 800, h: 600 },
      data: { address: ADDRESS, since: expect.any(Number) } });
    for (const items of others) expect(items).toEqual([withAddress![1]]);
    // Never the state of one widget, which would go to every page of the scene.
    await within(channel, (ctx) => { sendWidgetData(ctx, web.id as number); });
    for (const overlay of [capable, denied, old]) expect(await widgetMessages(channel, overlay)).toEqual([]);
  });

  it("is left out once its origin is one of Topfi, also after it was saved", async () => {
    const { channel, banner } = await webSetup();
    const capable = await openWith(channel, WEB_CAPS);
    const before = await within(channel, (ctx) => shownWidgets(ctx));
    expect(before).toContain(ADDRESS);
    // As if the operator had added this origin to the list afterwards: the one of the tests is in it.
    await sql(channel, "UPDATE kv SET value = replace(value, 'widget.example', 'topfi.example') WHERE key = 'widget_addresses'");
    await within(channel, (ctx) => { sendWidgets(ctx); });
    expect((await itemsOf(channel, capable)).map(({ id }) => id)).toEqual([banner.id]);
    expect(await within(channel, (ctx) => shownWidgets(ctx))).not.toContain("topfi.example");
  });

  it("names the owner outdated if it knows nothing of web pages, denied if it may not show them", async () => {
    const { channel, web } = await webSetup();
    const flags = async (): Promise<unknown[]> => {
      const { overlay_outdated, overlay_denied } = (await listed(channel)).find(({ id }) => id === web.id)!;
      return [overlay_outdated, overlay_denied];
    };
    expect(await flags()).toEqual([false, false]); // no owner
    await openWith(channel, CAPS);
    expect(await flags()).toEqual([true, false]);
    await openWith(channel, DENIED_CAPS);
    expect(await flags()).toEqual([false, true]);
    await hide(channel, web);
    expect(await flags()).toEqual([false, false]);
    await show(channel, web);
    await openWith(channel, WEB_CAPS);
    expect(await flags()).toEqual([false, false]);
  });
});

describe("the owner of the stage", () => {
  it("stays the same through all of these messages, and hears of nothing but widgets", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const first = await openCapable(channel);
    const owner = await openCapable(channel);
    const state = (): Promise<unknown> => within(channel, (ctx) =>
      [ctx.widgetSockets().map((socket) => socket.deserializeAttachment() as unknown), ctx.readKv("overlay_owner_gen")]);
    const before = [await state(), await channel.rpc.ownerHelloAtForTest!("overlay")];

    await show(channel, widget);
    await listed(channel);
    const current = await change(channel, widget, { name: "Runde" });
    await within(channel, (ctx) => { sendWidgetData(ctx, widget.id as number); });
    await hide(channel, widget);
    await show(channel, widget);
    await call(channel, "DELETE", `/widgets/${String(widget.id)}`, identity(current));

    expect([await state(), await channel.rpc.ownerHelloAtForTest!("overlay")]).toEqual(before);
    for (const overlay of [first, owner]) {
      expect(await widgetMessages(channel, overlay)).toHaveLength(6);
      expect(overlay.messages.filter((message) => !["widgets", "widget_data", "mark"].includes(message.t as string))).toEqual([]);
      expect(overlay.isClosed()).toBe(false);
    }
  });

  it("is not looked for by reading the widgets", async () => {
    const channel = await addChannel();
    await show(channel, await newWidget(channel));
    const overlay = await openCapable(channel);
    // After a start the first call that works with the owner sends it the state of Topfi.
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    await widgetMessages(channel, overlay);
    overlay.messages.length = 0;
    expect((await listed(channel))[0]!.overlay_outdated).toBe(false);
    await widgetMessages(channel, overlay);
    expect(overlay.messages.filter((message) => message.t !== "mark")).toEqual([]);
  });
});

describe("a suspension", () => {
  it("closes the pages for a reason they know, and sends no list before", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const overlay = await openCapable(channel);
    await show(channel, widget);
    await widgetMessages(channel, overlay);
    overlay.messages.length = 0;
    const reason = new Promise<string>((resolve) => { overlay.socket.addEventListener("close", (event) => { resolve(event.reason); }); });
    expect(await channel.rpc.setSuspended!(true, channel.id, testActor)).toEqual({ ok: true, status: "suspended" });
    expect(await reason).toBe("channel_suspended");
    expect(overlay.messages).toEqual([]);
  });
});
