import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { flushWidgets } from "../../src/channel/widgets/chat-tap";
import type { WidgetContext } from "../../src/channel/widgets/context";
import {
  nextSevenTvAt, parseSevenTvEmotes, SEVENTV_CHANNEL_KEY, SEVENTV_PAUSE_MS, sevenTvEmote, storeSevenTv
} from "../../src/channel/widgets/seventv";
import { HOT_WORDS_LIMITS } from "../../src/shared/hot-words";
import { testActor } from "./actor";
import {
  addChannel, call, lastSeq, manageChannels, openOverlay, remove, send, snapshot, sql, type Channel, type Json
} from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import { holdFetchRequest } from "./test-lifecycle";
import {
  changeWidget, exported, exportOf, importInto, newWidget, openPage, SETTINGS, show, withoutReconciliation, withoutWidgetTimer
} from "./widget-fixtures";

// The emotes of 7TV: fetched after the alarm tick, kept in `kv`, and read by the chat without the network.

manageChannels();
withoutReconciliation();

const GLOBAL_PATH = "/v3/emote-sets/global";
const channelPath = (channel: Channel): string => `/v3/users/twitch/${channel.id}`;

/** An entry of a set. The name of the emote itself is another one, as after a channel has renamed it. */
const entry = (name: unknown, id: unknown = `id${String(name).replace(/\W/gu, "x")}`, animated: unknown = false): Json =>
  ({ id, name, flags: 0, data: { id, name: "Original", animated } });
const setOf = (...emotes: Json[]): Json => ({ id: "satz", name: "Emotes", emotes });
const userOf = (...emotes: Json[]): Json => ({ id: "konto", platform: "TWITCH", emote_set: setOf(...emotes) });

interface Answer { status?: number; body?: unknown; text?: string; headers?: Record<string, string>; error?: string }
const answers = (channel: Channel, own: Answer, global: Answer): Promise<unknown> => channel.rpc.setFetchFixturesForTest!([
  { path: channelPath(channel), ...own }, { path: GLOBAL_PATH, ...global }]);

const within = <T>(channel: Channel, run: (ctx: WidgetContext) => T): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
    run((instance as { widgetContext(): WidgetContext }).widgetContext()));
const emote = (channel: Channel, name: string): Promise<Json | null> => within(channel, (ctx) => sevenTvEmote(ctx, name) ?? null);
const nextAt = (channel: Channel): Promise<number | null> => within(channel, (ctx) => nextSevenTvAt(ctx, Date.now()));
const cache = async (channel: Channel): Promise<Json> => Object.fromEntries((await sql(channel,
  "SELECT key, value FROM kv WHERE key LIKE 'seventv%' ORDER BY key")).map(({ key, value }) => [key, JSON.parse(value as string) as unknown]));
/** Asked in this order since the fixtures were set. */
const asked = async (channel: Channel): Promise<string[]> =>
  (await channel.rpc.fetchCallsForTest!() as Array<{ url: string }>).map(({ url }) => url).filter((url) => url.includes("7tv"));
const plannedAt = (channel: Channel): Promise<number> => channel.rpc.getAlarmForTest!() as Promise<number>;

/** The alarm, but not what it leaves running. */
const tick = (channel: Channel): Promise<unknown> => channel.rpc.runAlarmForTest!();
async function alarm(channel: Channel): Promise<void> {
  await tick(channel);
  await channel.rpc.drainBackgroundWorkForTest!();
}

async function listening(): Promise<{ channel: Channel; widget: Json }> {
  const channel = await addChannel();
  await channel.rpc.fetchSevenTvForTest!();
  const widget = await newWidget(channel);
  await channel.rpc.suppressAlarmsForTest!(false);
  await channel.rpc.nextWakeForTest!(Date.now());
  return { channel, widget };
}

/** One that has fetched `Alt` as its own emote and `Welt` as a global one. */
async function fetched(): Promise<{ channel: Channel; widget: Json }> {
  const made = await listening();
  await answers(made.channel, { body: userOf(entry("Alt")) }, { body: setOf(entry("Welt")) });
  await alarm(made.channel);
  expect(await emote(made.channel, "Alt")).not.toBeNull();
  return made;
}

/** Ten minutes later, as far as the next attempt is concerned; also for an object that has just started. */
async function letPause(channel: Channel): Promise<void> {
  await within(channel, (ctx) => {
    const triedAt = Date.now() - SEVENTV_PAUSE_MS;
    ctx.runtime.sevenTvTriedAt = triedAt;
    ctx.writeKv("seventv_tried_at", String(triedAt));
  });
}

describe("the emotes of 7TV", () => {
  it("are fetched by the alarm once there is a widget, first those of the channel", async () => {
    const { channel } = await listening();
    expect(await plannedAt(channel)).toBeLessThanOrEqual(Date.now());
    await answers(channel, { body: userOf(entry("catJAM", "id1", true), entry("D:", "id2"), entry("Beide", "id3")) },
      { body: setOf(entry("Beide", "id4"), entry(":tf:", "id5")) });
    const before = Date.now();
    await alarm(channel);
    expect(await asked(channel)).toEqual([`https://7tv.io${channelPath(channel)}`, `https://7tv.io${GLOBAL_PATH}`]);
    const stored = await cache(channel);
    expect(stored).toEqual({ seventv_channel: [["catJAM", "id1", 1], ["D:", "id2", 0], ["Beide", "id3", 0]],
      seventv_global: [["Beide", "id4", 0], [":tf:", "id5", 0]], seventv_tried_at: expect.any(Number) as number });
    expect(stored.seventv_tried_at).toBeGreaterThanOrEqual(before);

    expect(await emote(channel, "catJAM")).toEqual({ id: "id1", animated: true });
    expect(await emote(channel, "Beide")).toEqual({ id: "id3", animated: false });
    expect(await emote(channel, ":tf:")).toEqual({ id: "id5", animated: false });
    for (const name of ["catjam", "d:", "Original", "constructor", "__proto__", ""]) expect(await emote(channel, name), name).toBeNull();
    // Nothing is left to do as long as Hot Words is not shown.
    expect(await nextAt(channel)).toBeNull();
    expect(await plannedAt(channel)).toBeGreaterThan(Date.now());
  });

  it("are read from the database after a restart, and only once", async () => {
    const { channel } = await fetched();
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect(await emote(channel, "Alt")).not.toBeNull();
    await sql(channel, "DELETE FROM kv WHERE key LIKE 'seventv%'");
    expect(await emote(channel, "Welt")).not.toBeNull();
  });

  it("are fetched again every ten minutes while Hot Words is shown", async () => {
    const { channel, widget } = await fetched();
    await show(channel, widget);
    const { seventv_tried_at: triedAt } = await cache(channel);
    expect(await nextAt(channel)).toBe(triedAt + SEVENTV_PAUSE_MS);
    expect(await plannedAt(channel)).toBeLessThanOrEqual(triedAt + SEVENTV_PAUSE_MS);
    // Not before: a request without a fixture would fail this test.
    await alarm(channel);
    await letPause(channel);
    await channel.rpc.nextWakeForTest!(Date.now());
    expect(await plannedAt(channel)).toBeLessThanOrEqual(Date.now());
    await answers(channel, { body: userOf(entry("Neu")) }, { body: setOf() });
    await alarm(channel);
    expect(await emote(channel, "Neu")).not.toBeNull();
    for (const name of ["Alt", "Welt"]) expect(await emote(channel, name)).toBeNull();
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    expect(await nextAt(channel)).toBeNull();
  });

  it("leave no trace in an export or in the history", async () => {
    const { channel } = await fetched();
    const { change_entry, change_element } = await snapshot(channel);
    expect(JSON.stringify([await exportOf(channel), change_entry, change_element])).not.toMatch(/seventv|idAlt/u);
  });
});

describe("an answer of 7TV", () => {
  it("has the name of the entry, and what is broken is left out", () => {
    const good = entry("Gut", "id1", true);
    expect(parseSevenTvEmotes([null, "Text", {}, entry(5), entry(""), entry("zwei Wörter"), entry("x".repeat(HOT_WORDS_LIMITS.wordLength + 1)), entry("Pfad", "../x"),
      entry("Zahl", 5), entry("Leer", ""), entry("Offen", "id2", null), { name: "Ohne", id: "id3" }, good])).toEqual([["Gut", "id1", 1]]);
    const longest = "😂".repeat(HOT_WORDS_LIMITS.wordLength);
    expect(parseSevenTvEmotes([entry(longest, "id1")])).toEqual([[longest, "id1", 0]]);
  });

  it("has at most 3000 emotes that count", () => {
    const emotes = parseSevenTvEmotes(Array.from({ length: 3_100 }, (_, index) => entry(`e${String(index)}`)));
    expect(emotes).toHaveLength(3_000);
    expect(emotes.at(-1)![0]).toBe("e2999");
  });

  it("fits into its row, also with the longest names", async () => {
    const channel = await addChannel();
    await channel.rpc.setSevenTvForTest!(Array.from({ length: 3_000 }, (_, index) =>
      entry(`${"字".repeat(21)}${String(index)}`, `${"x".repeat(60)}${String(index)}`, true)));
    expect(await emote(channel, `${"字".repeat(21)}2999`)).toEqual({ id: `${"x".repeat(60)}2999`, animated: true });
  });

  it.each<[string, Answer]>([
    ["says that the channel is unknown", { status: 404, body: { error_code: 12_000 } }],
    ["has no set", { body: { id: "konto", emote_set: null } }],
    ["has a set without emotes", { body: { id: "konto", emote_set: { id: "satz" } } }]
  ])("%s: then the channel has none, and nobody asks again at once", async (_, answer) => {
    const { channel } = await listening();
    await answers(channel, answer, { body: setOf(entry("Welt")) });
    await alarm(channel);
    expect(await cache(channel)).toMatchObject({ seventv_channel: [], seventv_global: [["Welt", "idWelt", 0]] });
    expect(await nextAt(channel)).toBeNull();
  });

  const failures: Array<[string, Answer]> = [
    ["an error of the server", { status: 500, body: userOf(entry("Neu")) }], ["no connection", { error: "connection_lost" }],
    ["broken JSON", { text: '{"id":"konto","emote_set":' }], ["no object", { body: [userOf(entry("Neu"))] }],
    ["another form", { body: { error: "neu" } }], ["emotes that are no list", { body: { id: "konto", emote_set: { id: "satz", emotes: {} } } }],
    ["a size that is announced as too large", { body: userOf(entry("Neu")), headers: { "content-length": String(8 * 1024 * 1024 + 1) } }],
    ["a size that turns out to be too large", { body: { ...userOf(entry("Neu")), mehr: "x".repeat(8 * 1024 * 1024) } }]
  ];
  it.each(failures)("with %s changes nothing but the time of the next attempt", async (_, answer) => {
    const { channel, widget } = await fetched();
    await show(channel, widget);
    await letPause(channel);
    const before = Date.now();
    await answers(channel, answer, { body: setOf(entry("Global")) });
    await alarm(channel);
    expect(await emote(channel, "Alt")).not.toBeNull();
    expect(await emote(channel, "Neu")).toBeNull();
    // The other list does not depend on it.
    expect(await emote(channel, "Global")).not.toBeNull();
    expect(await nextAt(channel)).toBeGreaterThanOrEqual(before + SEVENTV_PAUSE_MS);
    expect(await plannedAt(channel)).toBeGreaterThan(Date.now());
    await alarm(channel);
    expect(await asked(channel)).toHaveLength(2);
  });

  it("that is missing for the global emotes does not keep those of the channel out", async () => {
    const { channel } = await listening();
    const before = Date.now();
    await answers(channel, { body: userOf(entry("Neu")) }, { status: 404 });
    await alarm(channel);
    expect(await emote(channel, "Neu")).not.toBeNull();
    expect(await cache(channel)).not.toHaveProperty("seventv_global");
    // Also while it is not shown: otherwise the list would be missing from the next round.
    expect(await nextAt(channel)).toBeGreaterThanOrEqual(before + SEVENTV_PAUSE_MS);
  });

  it.each([["the lists", "seventv_channel"], ["the time of the attempt", "seventv_tried_at"]])(
    "is not asked for again at once if saving %s fails", async (_, key) => {
      const { channel } = await listening();
      await answers(channel, { body: userOf(entry("Neu")) }, { body: setOf(entry("Welt")) });
      await sql(channel, `CREATE TRIGGER abbruch BEFORE INSERT ON kv WHEN NEW.key = '${key}' BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);
      const before = Date.now();
      await alarm(channel);
      expect(await nextAt(channel)).toBeGreaterThanOrEqual(before + SEVENTV_PAUSE_MS);
      expect(await plannedAt(channel)).toBeGreaterThan(Date.now());
      const count = (await asked(channel)).length;
      await alarm(channel);
      expect(await asked(channel)).toHaveLength(count);
      await sql(channel, "DROP TRIGGER abbruch");
    });
});

describe("a request that hangs", () => {
  it("delays neither the alarm nor an alert, and is not sent twice", async () => {
    const { channel } = await listening();
    const { messages } = await openOverlay(channel);
    await answers(channel, { body: userOf(entry("Neu")) }, { body: setOf() });
    const request = await holdFetchRequest(channel.rpc, channelPath(channel));
    await tick(channel);
    await request.reached();
    expect(await plannedAt(channel)).toBeGreaterThan(Date.now());

    await channel.rpc.ingest!("channel.follow", "2", "waehrenddessen", Date.now(), { broadcaster_user_id: channel.id,
      broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal", user_id: "77", user_login: "beispiel", user_name: "Beispiel",
      followed_at: new Date().toISOString() });
    await tick(channel);
    await vi.waitFor(() => expect(messages.some(({ t }) => t === "alert")).toBe(true));
    expect(await asked(channel)).toHaveLength(1);
    expect(await cache(channel)).not.toHaveProperty("seventv_channel");

    await request.release();
    await channel.rpc.drainBackgroundWorkForTest!();
    expect(await emote(channel, "Neu")).not.toBeNull();
  });

  it("does not wake the channel again and again if a new widget takes the place of the old one meanwhile", async () => {
    const { channel, widget } = await listening();
    await answers(channel, { body: userOf(entry("Neu")) }, { body: setOf() });
    const request = await holdFetchRequest(channel.rpc, channelPath(channel));
    await tick(channel);
    await request.reached();
    await remove(channel, "/widgets", widget);
    await tick(channel);
    await newWidget(channel);
    await tick(channel);
    expect(await plannedAt(channel)).toBeGreaterThan(Date.now());
    expect(await asked(channel)).toHaveLength(1);
    await request.release();
    await channel.rpc.drainBackgroundWorkForTest!();
    expect(await emote(channel, "Neu")).not.toBeNull();
  });

  it("is given up after ten seconds, and the other list is fetched all the same", async () => {
    const { channel } = await listening();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limits = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(Math.min(ms, 50)));
    await channel.rpc.setFetchFixturesForTest!([{ path: channelPath(channel), body: userOf(entry("Neu")), delayMs: 10_000 },
      { path: GLOBAL_PATH, body: setOf(entry("Welt")) }]);
    await alarm(channel);
    expect(limits.mock.calls.filter(([ms]) => ms === 10_000)).toHaveLength(2);
    expect(await cache(channel)).toMatchObject({ seventv_global: [["Welt", "idWelt", 0]] });
    expect(await cache(channel)).not.toHaveProperty("seventv_channel");
  });

  it.each<[string, (channel: Channel, widget: Json) => Promise<unknown>]>([
    ["the widget is gone", (channel, widget) => remove(channel, "/widgets", widget)],
    ["the channel is suspended", (channel) => channel.rpc.setSuspended!(true, channel.id, testActor)]
  ])("leaves nothing behind if %s meanwhile, and the other list is not fetched", async (_, end) => {
    const { channel, widget } = await listening();
    await answers(channel, { body: userOf(entry("Neu")) }, { body: setOf() });
    const request = await holdFetchRequest(channel.rpc, channelPath(channel));
    await tick(channel);
    await request.reached();
    await end(channel, widget);
    await request.release();
    await channel.rpc.drainBackgroundWorkForTest!();
    expect(await cache(channel)).not.toHaveProperty("seventv_channel");
    expect(await asked(channel)).toHaveLength(1);
  });
});

describe("nothing is fetched", () => {
  it.each<[string, () => Promise<Channel>]>([
    ["without a widget", () => addChannel()],
    ["with a widget of another kind", async () => {
      const channel = await addChannel();
      await sql(channel, "INSERT INTO widget (record_id, kind, name, settings, updated_at) VALUES ('r', 'fixture', 'Andere', '{}', 1)");
      return channel;
    }],
    ["before the channel is authorized", async () => {
      const channel = await addChannel("invited");
      await newWidget(channel);
      return channel;
    }],
    ["for a suspended channel", async () => {
      const channel = await addChannel();
      await newWidget(channel);
      await channel.rpc.setSuspended!(true, channel.id, testActor);
      return channel;
    }]
  ])("%s", async (_, make) => {
    const channel = await make();
    await channel.rpc.fetchSevenTvForTest!();
    await channel.rpc.suppressAlarmsForTest!(false);
    expect(await nextAt(channel)).toBeNull();
    await alarm(channel);
    expect(await asked(channel)).toEqual([]);
  });
});

describe("without Hot Words the lists are forgotten", () => {
  const importWidgets = async (channel: Channel, ...widgets: Json[]): Promise<void> => {
    const { status, body } = await importInto(channel, { ...await exportOf(channel), widgets });
    expect(status, JSON.stringify(body)).toBe(200);
  };
  it.each<[string, (channel: Channel, widget: Json) => Promise<unknown>]>([
    ["deleted", (channel, widget) => remove(channel, "/widgets", widget)],
    ["replaced by an import without one", (channel) => importWidgets(channel)],
    ["taken back with the import that brought it", async (channel, widget) => {
      await remove(channel, "/widgets", widget);
      await importWidgets(channel, exported());
      const seq = await lastSeq(channel);
      const request = { seqs: [seq], remove_imported: [{ seq }] };
      const { plan_id } = await call(channel, "POST", "/changes/restore/plan", request);
      expect((await send(channel, "POST", "/changes/restore", { ...request, plan_id })).status).toBe(200);
    }]
  ])("%s", async (_, end) => {
    const { channel, widget } = await fetched();
    await end(channel, widget);
    expect(await sql(channel, "SELECT id FROM widget")).toEqual([]);
    await alarm(channel);
    expect(await cache(channel)).toEqual({});
    expect(await emote(channel, "Alt")).toBeNull();

    // A new widget does not wait for the pause of the old one.
    await newWidget(channel);
    expect(await nextAt(channel)).toBeLessThanOrEqual(Date.now());
  });
});

describe("in the chat", () => {
  const [ANNA, BEN] = [uniqueTwitchId(), uniqueTwitchId()];
  let sequence = 0;
  const write = (channel: Channel, person: string, text: string): Promise<unknown> => {
    sequence += 1;
    return channel.rpc.ingest!("channel.chat.message", "1", `nachricht-${String(sequence)}`, Date.now(), {
      broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal", chatter_user_id: person,
      chatter_user_login: "person", chatter_user_name: "Person", message_id: `m${String(sequence)}`, message_type: "text",
      message: { text, fragments: [{ type: "text", text }] }, badges: [], color: null, cheer: null, reply: null,
      channel_points_custom_reward_id: null, source_broadcaster_user_id: null });
  };
  /** The rows as a page that is opened now gets them. */
  const rowsOf = async (channel: Channel): Promise<Json[]> => {
    const news = await openPage(channel);
    await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => (instance as { notifyWidgets(): void }).notifyWidgets());
    return (await news()).at(-1)!.items[0].data.rows as Json[];
  };
  const CATJAM = { label: "catJAM", emote_id: null, seventv: { id: "id1", animated: true } };
  const EMOTES = [entry("catJAM", "id1", true), entry("D:", "id2"), entry("und", "id3")];

  async function shown(...emotes: Json[]): Promise<Channel> {
    const channel = await addChannel();
    await withoutWidgetTimer(channel);
    await channel.rpc.setSevenTvForTest!(emotes);
    await show(channel, await changeWidget(channel, await newWidget(channel), { settings: { ...SETTINGS, min_persons: 1 } }));
    await channel.rpc.setFetchFixturesForTest!([]);
    return channel;
  }

  it("an emote counts as itself, without the network", async () => {
    const channel = await shown(...EMOTES);
    await channel.rpc.fetchSevenTvForTest!();
    for (const person of [ANNA, BEN]) await write(channel, person, "der catJAM");
    await write(channel, ANNA, "D:");
    await write(channel, BEN, "und ja");
    await write(channel, BEN, "catjam");
    expect(await rowsOf(channel)).toEqual([{ ...CATJAM, n: 2 }, { label: "D:", emote_id: null, seventv: { id: "id2", animated: false }, n: 1 },
      { label: "und", emote_id: null, seventv: { id: "id3", animated: false }, n: 1 }, { label: "catjam", emote_id: null, n: 1 }]);
    expect(await asked(channel)).toEqual([]);
  });

  it("without the lists its name is a word, and what was counted stays when they come", async () => {
    const channel = await shown();
    await write(channel, ANNA, "catJAM");
    await channel.rpc.setSevenTvForTest!(EMOTES);
    await write(channel, BEN, "catJAM");
    expect(await rowsOf(channel)).toEqual([{ label: "catJAM", emote_id: null, n: 1 }, { ...CATJAM, n: 1 }]);
  });

  it("a blocked term applies to its name", async () => {
    const channel = await shown(...EMOTES);
    await channel.rpc.setBlockTermsForTest!(["catjam"]);
    await write(channel, ANNA, "catJAM");
    expect(await rowsOf(channel)).toEqual([]);
  });

  it("one with a name that is longer than a word does not count, so that no blocked term hides at its end", async () => {
    const name = `${"x".repeat(HOT_WORDS_LIMITS.wordLength)}blöd`;
    const channel = await shown(entry(name, "id1"));
    await channel.rpc.setBlockTermsForTest!(["blöd"]);
    await write(channel, ANNA, name);
    expect(await rowsOf(channel)).toEqual([]);
    // Also if it was stored before.
    await within(channel, (ctx) => { storeSevenTv(ctx, SEVENTV_CHANNEL_KEY, [[name, "id1", 0], ["Kurz", "id2", 0]]); });
    expect(await emote(channel, name)).toBeNull();
    await write(channel, BEN, name);
    await write(channel, BEN, "Kurz");
    expect(await rowsOf(channel)).toMatchObject([{ label: "Kurz", n: 1 }]);
  });

  it.each<[string, Json[]]>([["", EMOTES], [", also if the set has lost it since", []]])(
    "`!hotwords weg d:` takes `D:` and leaves the word `d`%s", async (_, later) => {
      const channel = await shown(...EMOTES);
      await write(channel, ANNA, "D:");
      await write(channel, BEN, "d");
      await channel.rpc.setSevenTvForTest!(later);
      // After a restart the round is read from the database for the command.
      await channel.rpc.setWidgetTimingForTest!({ saveMs: 0 });
      await within(channel, (ctx) => { flushWidgets(ctx, Date.now()); });
      await evictDurableObject(env.CHANNEL.getByName(channel.id));
      await withoutWidgetTimer(channel);
      // The second one, perhaps of another moderator, does not go on to the word.
      for (const name of ["d:", "d:", "D:"]) {
        await write(channel, channel.id, `!hotwords weg ${name}`);
        expect(await rowsOf(channel)).toEqual([{ label: "d", emote_id: null, n: 1 }]);
      }
      await channel.rpc.setSevenTvForTest!(EMOTES);
      await write(channel, BEN, "D:");
      expect(await rowsOf(channel)).toEqual([{ label: "d", emote_id: null, n: 1 }]);
    });

  it.each([true, false])("`!hotwords weg :TF:` keeps `:tf:` out, counted before: %s", async (isCounted) => {
    const channel = await shown(entry(":tf:", "id1"));
    if (isCounted) await write(channel, ANNA, ":tf:");
    await write(channel, channel.id, "!hotwords weg :TF:");
    for (const text of [":tf:", "ja"]) await write(channel, BEN, text);
    expect(await rowsOf(channel)).toMatchObject([{ label: "ja", n: 1 }]);
  });

  it.each(["catJAM", "catjam"])("`!hotwords weg %s` keeps it out until the round ends, also after a restart", async (name) => {
    const channel = await shown(...EMOTES);
    await write(channel, ANNA, "catJAM");
    await write(channel, channel.id, `!hotwords weg ${name}`);
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    await withoutWidgetTimer(channel);
    for (const text of ["catJAM", "catjam", "D:"]) await write(channel, BEN, text);
    expect(await rowsOf(channel)).toMatchObject([{ label: "D:", n: 1 }]);
  });

  it("an answer typed before its emote was known still counts it, once the emote is there", async () => {
    const channel = await shown();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 4_000);
    await write(channel, channel.id, "!hotwords D: ja");
    await channel.rpc.setSevenTvForTest!(EMOTES);
    await write(channel, ANNA, "D:");
    expect(await rowsOf(channel)).toMatchObject([{ label: "D", n: 1 }, { label: "ja", n: 0 }]);
  });

  it("an emote whose answer is removed does not count for the answer that is left without its punctuation", async () => {
    const channel = await shown(...EMOTES);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 4_000);
    await write(channel, channel.id, "!hotwords D: d");
    await write(channel, channel.id, "!hotwords weg D:");
    await write(channel, ANNA, "D:");
    expect(await rowsOf(channel)).toEqual([{ label: "d", emote_id: null, n: 0 }]);
  });

  it("it can be an answer, which its name in small letters gives as well", async () => {
    const channel = await shown(...EMOTES);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 4_000);
    await write(channel, channel.id, "!hotwords catJAM D: 2");
    await write(channel, ANNA, "ich bin catJAM");
    await write(channel, BEN, "catjam!");
    await write(channel, BEN, "oh D:");
    expect(await rowsOf(channel)).toMatchObject([{ ...CATJAM, n: 2 }, { label: "D:", n: 1 }, { label: "2", n: 0 }]);
    await write(channel, ANNA, "d:");
    await channel.rpc.setSevenTvForTest!([]);
    await write(channel, uniqueTwitchId(), "D:");
    expect(await rowsOf(channel)).toMatchObject([{ label: "D:", n: 3 }, { ...CATJAM, n: 2 }, { label: "2", n: 0 }]);
  });
});
