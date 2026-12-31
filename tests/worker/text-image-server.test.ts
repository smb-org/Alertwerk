import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { describe, expect, it, vi } from "vitest";
import type { WidgetRuntime } from "../../src/channel/widgets/chat-tap";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { startRound, countWord } from "../../src/channel/widgets/hot-words-round";
import { handleRequest } from "../../src/index";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { widgetInFirstScene } from "./first-scene";
import { addChannel, call, identity, manageChannels, openOverlay, remove, send, sql, testEnv, video, type Channel, type Json } from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import {
  alarmAt, changeWidget, exportOf, newWidget, openPage, planAlarms, SETTINGS, show, stored, widgets, withoutReconciliation, withoutWidgetTimer
} from "./widget-fixtures";

manageChannels();
withoutReconciliation();

const HOUR = 60 * 60 * 1000;
const CHAT = "channel.chat.message";

const settingsWith = (...items: Json[]): Json =>
  ({ ...defaultTextImageSettings(), items: items.map((item) => ({ ...defaultTextImageItem(), ...item })) });
const newBanner = async (channel: Channel, settings: Json = settingsWith({ text: "Hallo" }), name = "Banner"): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name, settings }));
const image = (channel: Channel, name: string): Promise<number> => channel.rpc.insertMediaForTest!("image", name) as Promise<number>;
const hide = (channel: Channel, widget: Json): Promise<Json> => call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
const tokenOf = (channel: Channel): Promise<string> => channel.rpc.overlayMediaTokenForTest!() as Promise<string>;
const runtimeOf = (channel: Channel): Promise<WidgetRuntime> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
    structuredClone((instance as { widgetContext(): WidgetContext }).widgetContext().runtime));

describe("the images of the items", () => {
  it("have to exist when a widget is saved, and each one that does not is named", async () => {
    const channel = await addChannel();
    const own = await image(channel, "logo");
    const trashed = await image(channel, "alt");
    await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ?", Date.now(), trashed);
    const shipped = await image(channel, "mitgeliefert");
    await sql(channel, "UPDATE media SET r2_key = 'default/bild.png' WHERE id = ?", shipped);
    await sql(channel, "INSERT INTO media (r2_key, kind, mime, bytes, name, created_at) VALUES ('c/fixture/media/ton', 'audio', 'audio/mpeg', 1, 'ton', 1)");
    const [sound] = await sql(channel, "SELECT id FROM media WHERE name = 'ton'");
    const refused = settingsWith({ media_id: own }, { media_id: 9_999 }, { text: "ohne" }, { media_id: trashed, text: "Alt" },
      { media_id: await video(channel, "film") }, { media_id: sound!.id });
    const error = { error: "validation_failed", fields: [1, 3, 4, 5].map((index) =>
      ({ field: `items[${String(index)}].media_id`, code: "media_missing" })) };
    const before = await stored(channel);
    const post = await send(channel, "POST", "/widgets", { kind: "text_image", name: "Banner", settings: refused });
    expect([post.status, await post.json()]).toEqual([400, error]);
    expect(await stored(channel)).toEqual(before);

    const items = [{ media_id: own }, { media_id: shipped }];
    const widget = await newBanner(channel, settingsWith(...items));
    expect(widget.settings).toEqual(settingsWith(...items));
    const saved = await stored(channel);
    const put = await send(channel, "PUT", `/widgets/${String(widget.id)}`, { settings: refused, ...identity(widget) });
    expect([put.status, await put.json()]).toEqual([400, error]);
    expect(await stored(channel)).toEqual(saved);
  });

  it("reach the page with an address that delivers them, and nobody else gets to see it", async () => {
    const channel = await addChannel();
    const logo = await image(channel, "logo");
    const second = await image(channel, "zweites");
    const key = `c/${channel.id}/media/logo`;
    await sql(channel, "UPDATE media SET r2_key = ? WHERE id = ?", key, logo);
    await testEnv.MEDIA!.put(key, "bild", { httpMetadata: { contentType: "image/png" } });
    const widget = await newBanner(channel, settingsWith({ media_id: logo }, { text: "Hallo" }, { media_id: second }, { media_id: logo }));
    const news = await openPage(channel);
    await show(channel, widget);
    const token = await tokenOf(channel);
    const [live] = await sql(channel, "SELECT * FROM widget_live");
    const address = (path: string): string => `/media/${encodeURIComponent(path)}?t=${encodeURIComponent(token)}`;
    const [message] = await news();
    expect(message).toMatchObject({ t: "widgets", items: [{ id: widget.id, kind: "text_image", v: 1, shown_at: live!.shown_at,
      hide_at: live!.hide_at, settings: widget.settings }] });
    expect(message!.items[0].data).toEqual({ media: { [logo]: address(key), [second]: address("c/fixture/media/zweites") } });
    expect(live!.data).toBeNull();

    const file = await handleRequest(new Request(`https://alertwerk.test${String(message!.items[0].data.media[logo])}`), testEnv);
    expect([file.status, new TextDecoder().decode(await file.arrayBuffer())]).toEqual([200, "bild"]);
    expect(token).not.toBe("");
    expect(JSON.stringify([widget, await widgets(channel), await exportOf(channel), await stored(channel),
      await call(channel, "GET", "/changes")])).not.toContain(token);
  });

  it("that are gone all the same have no address, and the rest is still shown", async () => {
    const channel = await addChannel();
    const [deleted, trashed, kept] = [await image(channel, "weg"), await image(channel, "alt"), await image(channel, "da")];
    const widget = await newBanner(channel, settingsWith({ media_id: deleted }, { media_id: trashed }, { media_id: kept }));
    await sql(channel, "DELETE FROM media WHERE id = ?", deleted);
    await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ?", Date.now(), trashed);
    const news = await openPage(channel);
    await show(channel, widget);
    expect(Object.keys((await news())[0]!.items[0].data.media as Json)).toEqual([String(kept)]);
  });

  it("have no address while the channel has no token", async () => {
    const channel = await addChannel();
    const widget = await newBanner(channel, settingsWith({ media_id: await image(channel, "logo"), text: "Hallo" }));
    const news = await openPage(channel);
    await sql(channel, "UPDATE kv SET value = '' WHERE key = 'overlay_media_token'");
    await show(channel, widget);
    expect((await news())[0]!.items[0].data).toEqual({ media: {} });
  });
});

describe("showing", () => {
  it("is refused without an item; one that loses its items stays shown", async () => {
    const channel = await addChannel();
    const widget = await newBanner(channel, settingsWith());
    const refused = await send(channel, "POST", `/widgets/${String(widget.id)}/show`);
    expect([refused.status, await refused.json()]).toEqual([409, { error: "widget_empty" }]);
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual([]);

    const filled = await changeWidget(channel, widget, { settings: settingsWith({ text: "Hallo" }) });
    await show(channel, filled);
    const [before] = await sql(channel, "SELECT * FROM widget_live");
    const news = await openPage(channel);
    const emptied = await changeWidget(channel, filled, { settings: settingsWith() });
    expect(emptied.live).toMatchObject({ shown_at: before!.shown_at });
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual([before]);
    expect(await news()).toMatchObject([{ t: "widgets", items: [{ id: widget.id, shown_at: before!.shown_at, settings: { items: [] }, data: { media: {} } }] }]);
  });

  it("works in a channel that nobody has authorized", async () => {
    const channel = await addChannel("invited");
    const widget = await newBanner(channel);
    expect(widget.chat).toBe("not_needed");
    await show(channel, widget);
    expect(await widgets(channel)).toMatchObject([{ id: widget.id, live: { notice: null } }]);
    await hide(channel, widget);
    expect(await widgets(channel)).toMatchObject([{ live: null }]);
  });

  it("goes on after six hours, and does not plan an alarm of its own", async () => {
    const channel = await addChannel();
    const widget = await newBanner(channel);
    // One fixed point in time, so that the two alarms can be compared.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    await planAlarms(channel);
    const without = await alarmAt(channel);
    await show(channel, widget);
    expect(await alarmAt(channel)).toBe(without);
    const [live] = await sql(channel, "SELECT * FROM widget_live");
    expect(live!.hide_at).toBeGreaterThan(now + 9 * 365 * 24 * HOUR);

    await hide(channel, widget);
    expect(await alarmAt(channel)).toBe(without);
    clock.mockRestore();

    // As if it had been shown seven hours ago.
    await show(channel, widget);
    await sql(channel, "UPDATE widget_live SET shown_at = shown_at - ?, hide_at = hide_at - ?", 7 * HOUR, 7 * HOUR);
    const [old] = await sql(channel, "SELECT * FROM widget_live");
    await runDurableObjectAlarm(env.CHANNEL.getByName(channel.id));
    await channel.rpc.drainBackgroundWorkForTest!();
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual([old]);
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual([old]);
  });

  it("lets the alarm take a time that is ten years away", async () => {
    const channel = await addChannel();
    await show(channel, await newBanner(channel));
    const [live] = await sql(channel, "SELECT hide_at FROM widget_live");
    await runInDurableObject(env.CHANNEL.getByName(channel.id), async (_instance: unknown, { storage }: DurableObjectState) => {
      await storage.setAlarm(live!.hide_at as number);
      expect(await storage.getAlarm()).toBe(live!.hide_at);
      await storage.deleteAlarm();
    });
  });
});

describe("overlay_outdated", () => {
  it("is about the kind of each widget, and only of one that is shown", async () => {
    const channel = await addChannel();
    const words = await newWidget(channel);
    const banner = await newBanner(channel);
    await newBanner(channel, settingsWith({ text: "Aus" }), "Verborgen");
    await show(channel, words);
    await show(channel, banner);
    const outdated = async (): Promise<unknown[]> => (await widgets(channel)).map((widget) => widget.overlay_outdated);
    expect(await outdated()).toEqual([false, false, false]);
    const { socket } = await openOverlay(channel);
    expect(await outdated()).toEqual([true, true, false]);
    for (const [caps, answer] of [[["widgets"], [false, true, false]], [["widgets", "text_image"], [false, false, false]]] as const) {
      socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
      await vi.waitFor(async () => expect(await outdated()).toEqual(answer));
    }
  });
});

describe("the round of Hot Words beside it", () => {
  const [anna, ben] = [uniqueTwitchId(), uniqueTwitchId()];
  let sequence = 0;
  function write(channel: Channel, person: string, text: string): Promise<unknown> {
    sequence += 1;
    return channel.rpc.ingest!(CHAT, "1", `nachricht-${String(sequence)}`, Date.now(), {
      broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal",
      chatter_user_id: person, chatter_user_login: "person", chatter_user_name: "Person", message_id: `chat-${String(sequence)}`,
      message_type: "text", message: { text, fragments: [{ type: "text", text }] }, badges: [], color: null, cheer: null,
      reply: null, channel_points_custom_reward_id: null, source_broadcaster_user_id: null });
  }
  async function setup(): Promise<{ channel: Channel; banner: Json }> {
    const channel = await addChannel();
    await withoutWidgetTimer(channel);
    const words = await changeWidget(channel, await newWidget(channel), { settings: { ...SETTINGS, min_persons: 1 } });
    await show(channel, words);
    return { channel, banner: await newBanner(channel) };
  }

  it("stays as it is in memory while the other one is shown, changed, hidden and deleted", async () => {
    const { channel, banner } = await setup();
    await write(channel, anna, "ja");
    const before = await runtimeOf(channel);
    expect(before.round!.words.ja!.n).toBe(1);
    expect(before.unsavedSince).not.toBeNull();
    const news = await openPage(channel);
    const unchanged = async (): Promise<void> => {
      // Neither is part of the round.
      expect({ ...await runtimeOf(channel), lastSent: null, lastSince: 0 }).toEqual({ ...before, lastSent: null, lastSince: 0 });
      expect((await news()).at(-1)!.items[0].data).toEqual({ persons: 1, rows: [{ label: "ja", emote_id: null, n: 1 }] });
    };
    await show(channel, banner);
    await unchanged();
    const changed = await changeWidget(channel, banner, { settings: settingsWith({ text: "Neu" }) });
    await unchanged();
    await hide(channel, banner);
    await unchanged();
    await show(channel, banner);
    await unchanged();
    await remove(channel, "/widgets", changed);
    await unchanged();
    await write(channel, ben, "ja");
    expect((await runtimeOf(channel)).round!.words.ja!.n).toBe(2);
  });

  it("goes on with what was saved if the other one switches before the round is loaded", async () => {
    const { channel, banner } = await setup();
    const round = startRound();
    countWord(round, anna, { key: "ja", label: "ja", emote_id: null }, "fixture");
    await sql(channel, "UPDATE widget_live SET data = ?", JSON.stringify(round));
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    const before = await sql(channel, "SELECT * FROM widget_live");
    await show(channel, banner);
    expect((await runtimeOf(channel)).owner).toBeNull();
    await hide(channel, banner);
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual(before);
    await withoutWidgetTimer(channel);
    await write(channel, anna, "ja");
    await write(channel, ben, "ja");
    expect((await runtimeOf(channel)).round!.words.ja!.n).toBe(2);
  });
});
