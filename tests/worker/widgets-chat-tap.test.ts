import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { WidgetRuntime } from "../../src/channel/widgets/chat-tap";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { countWord, startRound, withdrawVote, type HotWordsRound } from "../../src/channel/widgets/hot-words-round";
import { hideDueWidgets, hideWidget, sendWidgetData, showWidget } from "../../src/channel/widgets/live";
import { ChannelObject } from "../../src/channel";
import { HOT_WORDS_FILLERS } from "../../src/shared/hot-words";
import { addChannel, call, chat, identity, manageChannels, newRule, remove, sql, type Channel, type Json } from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import {
  changeWidget, exportOf, fillWords, importInto, newWidget, openPage, SETTINGS, show, votesOf, widgets, withoutReconciliation,
  withoutWidgetTimer
} from "./widget-fixtures";

// Hot Words listens to the chat right before a message without a rule is dropped. The rules must not notice.

manageChannels();
withoutReconciliation();

const CHAT = "channel.chat.message";
const PERSONS = Array.from({ length: 8 }, () => uniqueTwitchId());
const [ANNA, BEN] = PERSONS as [string, string];

/** What the parts of the `ChannelObject` that matter here look like from the inside. */
interface Inside {
  widgetContext(): WidgetContext & { runtime: WidgetRuntime };
  chatChatterAt: Map<string, number>;
  chatRecent: unknown[];
  chatSilentCount: number;
  chatActionAt: number[];
  chatSeenIds: Map<string, number>;
}

const inside = <T>(channel: Channel, run: (object: Inside, state: DurableObjectState) => T | Promise<T>): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, state: DurableObjectState) =>
    run(instance as Inside, state));
const within = <T>(channel: Channel, run: (ctx: WidgetContext & { runtime: WidgetRuntime }) => T): Promise<T> =>
  inside(channel, (object) => run(object.widgetContext()));

const words = (text: string): Json[] => [{ type: "text", text }];
function message(channel: Channel, person: string, text: string, more: Json = {}): Json {
  return { broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal",
    chatter_user_id: person, chatter_user_login: `person_${String(PERSONS.indexOf(person))}`, chatter_user_name: "Person",
    message_id: `chat-${String(sequence)}`, message_type: "text", message: { text, fragments: words(text) }, badges: [], color: null, cheer: null,
    reply: null, channel_points_custom_reward_id: null, source_broadcaster_user_id: null, ...more };
}

let sequence = 0;
/** Delivers a message the way Twitch does. */
function write(channel: Channel, person: string, text: string, more: Json = {}): Promise<unknown> {
  sequence += 1;
  return channel.rpc.ingest!(CHAT, "1", `nachricht-${String(sequence)}`, Date.now(), message(channel, person, text, more));
}

const runtimeOf = (channel: Channel): Promise<WidgetRuntime> => within(channel, ({ runtime }) => structuredClone(runtime));
/** How often each word was counted in the round in memory; null if there is none. */
async function counts(channel: Channel): Promise<Record<string, number> | null> {
  const { round } = await runtimeOf(channel);
  return round && Object.fromEntries(Object.entries(round.words).map(([key, { n }]) => [key, n]));
}

const chatRule = (channel: Channel): Promise<Json> =>
  newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }], { name: "Ja", event_type: CHAT, cooldown_s: 5,
    conditions: { v: 1, all: [{ field: "twitch.message.text", op: "contains", value: "ja" }] } });

async function running(channel: Channel, settings: Json = {}): Promise<Json> {
  await withoutWidgetTimer(channel);
  const widget = await changeWidget(channel, await newWidget(channel), { settings: { ...SETTINGS, min_persons: 1, ...settings } });
  await show(channel, widget);
  return widget;
}

const tables = (channel: Channel): Promise<Record<string, string[]>> => inside(channel, (_object, { storage: { sql: db } }) =>
  Object.fromEntries(db.exec<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray()
    .map(({ name }) => [name, db.exec(`SELECT * FROM "${name}"`).toArray().map((row) => JSON.stringify(row))])));

/** Twenty messages of eight persons, faster than the rules allow, with a repeated delivery and a message nobody can read. */
const MESSAGES = Array.from({ length: 20 }, (_, index) => ({ id: `gleich-${String(index === 9 ? 8 : index)}`, at: index * 300,
  person: PERSONS[index % 3 === 0 ? 0 : index % 8]!, text: index % 4 === 0 ? "nein danke" : `ja ${String(index)}`,
  more: index === 13 ? { message: null } : {} }));

/** All that `MESSAGES` leave behind, without what differs from channel to channel. */
async function trace(channel: Channel, start: number): Promise<Json> {
  const before = await tables(channel);
  const answers: unknown[] = [];
  const statements: string[] = [];
  const clock = vi.spyOn(Date, "now");
  for (const { id, at, person, text, more } of MESSAGES) {
    clock.mockReturnValue(start + at);
    const event = message(channel, person, text, more);
    answers.push(await inside(channel, async (object, { storage }) => {
      const exec = vi.spyOn(storage.sql, "exec");
      try { return await (object as unknown as ChannelObject).ingest(CHAT, "1", id, start + at, event); } finally {
        statements.push(...exec.mock.calls.map(([query]) => String(query)));
        exec.mockRestore();
      }
    }));
  }
  await channel.rpc.drainBackgroundWorkForTest!();
  clock.mockRestore();
  const after = await tables(channel);
  const changed = Object.fromEntries(Object.keys(after).filter((name) => !name.startsWith("widget")).map((name) => [name, {
    added: after[name]!.filter((row) => !before[name]!.includes(row)), removed: before[name]!.filter((row) => !after[name]!.includes(row))
  }]).filter(([, rows]) => (rows as Json).added.length + (rows as Json).removed.length > 0));
  const memory = await inside(channel, (object) => ({ chatterAt: [...object.chatChatterAt], recent: [...object.chatRecent],
    silentCount: object.chatSilentCount, actionAt: [...object.chatActionAt], seenIds: [...object.chatSeenIds] }));
  return JSON.parse(JSON.stringify({ answers, statements, changed, memory }).replaceAll(channel.id, "KANAL")
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu, "UUID").replace(/draw\\+":[0-9.e-]+/gu, "draw")) as Json;
}

/** What the rules did and remember. A widget may read more than there was to read without one. */
const effects = ({ answers, changed, memory }: Json): Json => ({ answers, changed, memory });

/** The same in a channel whose chat nobody taps, as before there were widgets. */
async function untapped(start: number, withRule: boolean): Promise<Json> {
  const channel = await addChannel();
  if (withRule) await chatRule(channel);
  const tap = vi.spyOn(ChannelObject.prototype as unknown as { tapChat(): void }, "tapChat").mockReturnValue(undefined);
  const result = await trace(channel, start);
  expect(tap).toHaveBeenCalled();
  tap.mockRestore();
  return result;
}

describe("without a widget", () => {
  it("a channel with a rule for chat answers, remembers, reads and writes as before", async () => {
    const start = Date.now();
    const before = await untapped(start, true);
    const channel = await addChannel();
    await chatRule(channel);
    expect(await trace(channel, start)).toEqual(before);
    // Otherwise the comparison says nothing.
    expect(new Set(before.answers)).toEqual(new Set(["accepted", "silent", "duplicate", "invalid_input"]));
    for (const part of Object.values(before.memory as Json)) expect(part).not.toEqual([]);
    expect(before.memory.silentCount).toBeGreaterThan(0);
  });

  it("a channel without one does nothing with its chat", async () => {
    const start = Date.now();
    const before = await untapped(start, false);
    const channel = await addChannel();
    // Whether a widget wants the chat is read once and then known.
    await write(channel, ANNA, "vorher");
    const now = await trace(channel, start);
    expect(now).toEqual(before);
    expect(now.answers).toEqual(MESSAGES.map(() => "silent"));
    expect(now.changed).toEqual({});
    expect(now.memory).toEqual({ chatterAt: [], recent: [], silentCount: 0, actionAt: [], seenIds: [] });
  });
});

describe("beside a rule for chat", () => {
  for (const isRunning of [false, true]) {
    it(`leaves its state and its events alone ${isRunning ? "in a round" : "outside of a round"}`, async () => {
      const start = Date.now();
      const before = effects(await untapped(start, true));
      const channel = await addChannel();
      await chatRule(channel);
      if (isRunning) {
        await running(channel);
        // The messages are as old as `start`, however long it took to get here.
        await sql(channel, "UPDATE widget_live SET shown_at = ?", start);
      } else await newWidget(channel);
      const now = effects(await trace(channel, start));
      expect(now).toEqual(before);
      expect(now.answers).toContain("accepted");
      expect(now.changed.event.added.length).toBeGreaterThan(0);
      if (isRunning) expect(Object.keys((await counts(channel))!)).toEqual(expect.arrayContaining(["ja", "nein"]));
      else expect(await counts(channel)).toBeNull();
    });
  }
});

describe("in a round", () => {
  it("counts the first word of a message once for each person", async () => {
    const channel = await addChannel();
    await running(channel);
    expect(await write(channel, ANNA, "Ja, klar")).toBe("silent");
    await write(channel, ANNA, "ja!");
    await write(channel, BEN, "JA");
    await write(channel, BEN, "nein");
    expect(await counts(channel)).toEqual({ ja: 2, nein: 1 });
    expect(votesOf((await runtimeOf(channel)).round!)).toEqual({ [ANNA]: ["ja"], [BEN]: ["ja", "nein"] });
  });

  it("counts a message that is delivered twice once", async () => {
    const channel = await addChannel();
    await running(channel);
    for (let delivery = 0; delivery < 2; delivery += 1) {
      await channel.rpc.ingest!(CHAT, "1", "doppelt", Date.now(), message(channel, ANNA, "ja"));
    }
    expect(await counts(channel)).toEqual({ ja: 1 });
  });

  it("counts what was written since it began, not what was written before and comes late", async () => {
    const channel = await addChannel();
    const widget = await running(channel);
    const shownAt = async (): Promise<number> => (await sql(channel, "SELECT shown_at FROM widget_live"))[0]!.shown_at as number;
    const deliver = (id: string, person: string, text: string, sentAt: number): Promise<unknown> =>
      channel.rpc.ingest!(CHAT, "1", id, sentAt, message(channel, person, text));
    const first = await shownAt();
    await deliver("alt", ANNA, "vorher", first - 1);
    expect(await counts(channel)).toEqual({});
    await deliver("genau", ANNA, "ja", first);
    await deliver("danach", BEN, "nein", first + 1);
    expect(await counts(channel)).toEqual({ ja: 1, nein: 1 });

    // Delivered again in the next round, which goes by its own beginning, also after a restart.
    await vi.waitFor(() => { expect(Date.now()).toBeGreaterThan(first + 1); });
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    await show(channel, widget);
    for (const restart of [false, true]) {
      if (restart) await evictDurableObject(env.CHANNEL.getByName(channel.id));
      await deliver("danach", BEN, "nein", first + 1);
      expect(await counts(channel)).toEqual({});
    }
    await deliver("neu", BEN, "nein", await shownAt());
    expect(await counts(channel)).toEqual({ nein: 1 });
  });

  it("remembers a vote by the id of the message, not by that of its delivery", async () => {
    const channel = await addChannel();
    await running(channel);
    await write(channel, ANNA, "ja", { message_id: "eigene-1" });
    await write(channel, BEN, "ja", { message_id: null });
    await within(channel, ({ runtime }) => {
      expect(withdrawVote(runtime.round!, ANNA, `nachricht-${String(sequence - 1)}`)).toBe(false);
      expect(withdrawVote(runtime.round!, ANNA, "eigene-1")).toBe(true);
    });
    expect(await counts(channel)).toEqual({ ja: 1 });
  });

  it("counts a message of which nobody knows when it was written", async () => {
    const channel = await addChannel();
    await running(channel);
    await inside(channel, (object) => {
      (object as unknown as { tapChatForTest(event: unknown, messageId: string): void }).tapChatForTest(message(channel, ANNA, "ja"), "ohne");
    });
    expect(await counts(channel)).toEqual({ ja: 1 });
  });

  it("obeys a command that was written before the round began", async () => {
    const channel = await addChannel();
    await running(channel);
    await channel.rpc.ingest!(CHAT, "1", "befehl", 1, message(channel, channel.id, "!hotwords stop"));
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual([]);
  });

  it("does not count the streamer, an ignored login, or a blocked person", async () => {
    const channel = await addChannel();
    await running(channel, { ignored_logins: ["fossabot"] });
    await write(channel, channel.id, "ja");
    await write(channel, ANNA, "ja", { chatter_user_login: "Fossabot" });
    await channel.rpc.setBlocklistedUserForTest!(BEN, true);
    await write(channel, BEN, "ja");
    expect(await counts(channel)).toEqual({});
    await write(channel, ANNA, "ja");
    expect(await counts(channel)).toEqual({ ja: 1 });
  });

  it("does not count what was written in another channel of a shared chat", async () => {
    const channel = await addChannel();
    await running(channel);
    await write(channel, ANNA, "fremd", { source_broadcaster_user_id: uniqueTwitchId() });
    expect(await counts(channel)).toEqual({});
    await write(channel, ANNA, "eigen", { source_broadcaster_user_id: channel.id });
    await write(channel, ANNA, "leer", { source_broadcaster_user_id: "" });
    await write(channel, ANNA, "null", { source_broadcaster_user_id: null });
    expect(await counts(channel)).toEqual({ eigen: 1, leer: 1, null: 1 });
  });

  it("does not count a blocked term, however it is written, and nothing behind it moves up", async () => {
    const channel = await addChannel();
    await running(channel);
    await channel.rpc.setBlockTermsForTest!(["geht's"]);
    await write(channel, ANNA, "geht’s gut");
    await write(channel, BEN, "ge\u200Bht´s gut");
    expect(await counts(channel)).toEqual({});
  });

  it("does not count a message it cannot read", async () => {
    const channel = await addChannel();
    await running(channel);
    const log = vi.spyOn(console, "error");
    await write(channel, ANNA, "ja", { message: null });
    await write(channel, ANNA, "ja", { message: { text: "ja" } });
    await write(channel, ANNA, "ja", { chatter_user_id: null });
    expect(await counts(channel)).toEqual({});
    expect(log).not.toHaveBeenCalled();
  });

  it("asks for the blocklist only if the message would count, and before it touches the round", async () => {
    const channel = await addChannel();
    await running(channel);
    await write(channel, ANNA, "ja");
    await channel.rpc.setBlockTermsForTest!(["böse"]);
    const isBlocked = vi.spyOn(ChannelObject.prototype as unknown as { isBlockedActor(actor: Json): boolean }, "isBlockedActor");
    await write(channel, ANNA, "ja");
    await write(channel, ANNA, "und");
    await write(channel, ANNA, "böse");
    await write(channel, ANNA, "!hallo");
    await write(channel, channel.id, "neu");
    expect(isBlocked).not.toHaveBeenCalled();
    // A blocked person must not reach the limits either: „capped“ would tell of votes that never were any.
    await within(channel, ({ runtime }) => { fillWords(runtime.round!); });
    isBlocked.mockReturnValue(true);
    await write(channel, BEN, "neu");
    expect(isBlocked).toHaveBeenCalledTimes(1);
    expect((await runtimeOf(channel)).round!.capped).toBe(false);
    expect(await counts(channel)).toMatchObject({ ja: 1 });
    isBlocked.mockReturnValue(false);
    await write(channel, BEN, "neu");
    expect((await runtimeOf(channel)).round!.capped).toBe(true);
  });

  it("knows since when something is unsaved: a count, or a limit that was reached", async () => {
    const channel = await addChannel();
    await running(channel);
    await write(channel, ANNA, "und");
    expect(await runtimeOf(channel)).toMatchObject({ unsavedSince: null });
    const from = Date.now();
    await write(channel, ANNA, "ja");
    const { unsavedSince } = await runtimeOf(channel);
    expect(unsavedSince).toBeGreaterThanOrEqual(from);
    await write(channel, BEN, "ja");
    expect(await runtimeOf(channel)).toMatchObject({ unsavedSince });

    await within(channel, ({ runtime }) => {
      fillWords(runtime.round!);
      runtime.unsavedSince = null;
    });
    await write(channel, ANNA, "neu");
    const capped = await runtimeOf(channel);
    expect(capped.round!.capped).toBe(true);
    expect(capped.unsavedSince).not.toBeNull();
    await within(channel, ({ runtime }) => { runtime.unsavedSince = null; });
    await write(channel, ANNA, "neu");
    expect(await runtimeOf(channel)).toMatchObject({ unsavedSince: null });
  });

  it("follows other settings at once and keeps what is counted", async () => {
    const channel = await addChannel();
    const widget = await running(channel);
    await write(channel, ANNA, "hallo du");
    const { fillers } = (await runtimeOf(channel)).filter!;
    expect(fillers).toEqual(new Set(HOT_WORDS_FILLERS));
    await changeWidget(channel, widget, { settings: { ...SETTINGS, min_persons: 1, extra_fillers: ["hallo"], ignored_logins: ["person_0"] } });
    await write(channel, BEN, "hallo welt");
    await write(channel, ANNA, "nein");
    expect(await counts(channel)).toEqual({ hallo: 1, welt: 1 });
  });

  for (const stored of ['{"v":1}', "kaputt"]) {
    it(`counts with the default settings if ${stored} is stored`, async () => {
      const channel = await addChannel();
      await running(channel);
      await sql(channel, "UPDATE widget SET settings = ?", stored);
      const log = vi.spyOn(console, "error");
      await write(channel, ANNA, "und ja");
      await write(channel, BEN, "nein", { chatter_user_login: "fossabot" });
      expect(await counts(channel)).toEqual({ ja: 1 });
      expect(log).not.toHaveBeenCalled();
    });
  }

  it("puts the fillers together once for a round", async () => {
    const channel = await addChannel();
    await running(channel);
    await write(channel, ANNA, "ja");
    const same = await within(channel, ({ runtime }) => { runtime.filter!.fillers = new Set(["nein"]); return runtime.filter!.settings; });
    await write(channel, ANNA, "nein doch");
    expect(await counts(channel)).toEqual({ ja: 1, doch: 1 });
    expect((await runtimeOf(channel)).filter!.settings).toBe(same);
  });

  it("leaves the event as it is", async () => {
    const channel = await addChannel();
    await running(channel);
    await inside(channel, (object) => {
      const event = message(channel, ANNA, "Geht’s gut");
      const before = structuredClone(event);
      (object as unknown as { tapChatForTest(event: unknown, messageId: string): void }).tapChatForTest(event, "unberührt");
      expect(event).toEqual(before);
    });
    expect(await counts(channel)).toEqual({ "geht's": 1 });
  });
});

describe("outside of a round", () => {
  it("a hundred messages write nothing and do not ask for the blocklist", async () => {
    const channel = await addChannel();
    await newWidget(channel);
    await write(channel, ANNA, "vorher");
    const before = await tables(channel);
    const isBlocked = vi.spyOn(ChannelObject.prototype as unknown as { isBlockedActor(actor: Json): boolean }, "isBlockedActor");
    const queries = await inside(channel, async (object, { storage }) => {
      const exec = vi.spyOn(storage.sql, "exec");
      for (let index = 0; index < 100; index += 1) {
        expect(await (object as unknown as ChannelObject).ingest(CHAT, "1", `außerhalb-${String(index)}`, Date.now(),
          message(channel, PERSONS[index % 8]!, `wort${String(index)}`))).toBe("silent");
      }
      const asked = exec.mock.calls.map(([query]) => String(query));
      exec.mockRestore();
      return asked;
    });
    expect(await tables(channel)).toEqual(before);
    expect(isBlocked).not.toHaveBeenCalled();
    expect(queries.filter((query) => /widget|block/u.test(query))).toEqual([]);
    expect(await runtimeOf(channel)).toMatchObject({ round: null, unsavedSince: null });
  });

  it("messages of a test never get to the widget", async () => {
    const channel = await addChannel();
    await running(channel);
    const tap = vi.spyOn(ChannelObject.prototype as unknown as { tapChat(): void }, "tapChat");
    await channel.rpc.ingest!(CHAT, "1", "probe", Date.now(), message(channel, ANNA, "ja"), { isTest: true });
    expect(tap).not.toHaveBeenCalled();
    await write(channel, ANNA, "ja");
    expect(tap).toHaveBeenCalledTimes(1);
  });
});

describe("an error in the tap", () => {
  it("does not reach the rules", async () => {
    const start = Date.now();
    const before = effects(await untapped(start, true));
    const channel = await addChannel();
    await chatRule(channel);
    await running(channel);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await sql(channel, "ALTER TABLE widget_live RENAME TO widget_weg");
    const now = effects(await trace(channel, start));
    await sql(channel, "ALTER TABLE widget_weg RENAME TO widget_live");
    expect(now).toEqual(before);
    expect(log.mock.calls.filter(([text]) => String(text).startsWith("widget_chat_tap_failed: "))).not.toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(ANNA);
  });
});

describe("the round in memory", () => {
  /** What was saved of a round before the object was gone. */
  async function saved(channel: Channel, change: (round: HotWordsRound) => void): Promise<void> {
    const round = startRound();
    change(round);
    await sql(channel, "UPDATE widget_live SET data = ?", JSON.stringify(round));
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
  }
  const ja = { key: "ja", label: "Ja", emote_id: null };

  it("begins empty with the showing, and is stored so", async () => {
    const channel = await addChannel();
    await running(channel);
    expect(JSON.parse((await sql(channel, "SELECT data FROM widget_live"))[0]!.data as string))
      .toEqual({ v: 2, next: 0, persons: {}, words: {}, removed: [], answers: null, capped: false });
    expect(await widgets(channel)).toMatchObject([{ live: { notice: null } }]);
  });

  it("goes on after a restart with what was saved: nobody counts twice", async () => {
    const channel = await addChannel();
    await running(channel);
    await saved(channel, (round) => { countWord(round, ANNA, ja, "fixture"); });
    await write(channel, ANNA, "ja");
    expect(await counts(channel)).toEqual({ ja: 1 });
    await write(channel, BEN, "ja");
    expect(await counts(channel)).toEqual({ ja: 2 });
  });

  it("begins empty if what was saved cannot be read", async () => {
    const channel = await addChannel();
    await running(channel);
    // The second is a whole round of the version before.
    for (const data of ['{"v":2}', JSON.stringify({ v: 1, next: 1, persons: { [ANNA]: [0] },
      words: { ja: { id: 0, n: 1, label: "ja", emote_id: null } }, capped: false })]) {
      await sql(channel, "UPDATE widget_live SET data = ?", data);
      await evictDurableObject(env.CHANNEL.getByName(channel.id));
      await write(channel, ANNA, "ja");
      expect(await counts(channel)).toEqual({ ja: 1 });
    }
  });

  it("is what every way out reads, although nothing of it is saved", async () => {
    const channel = await addChannel();
    const widget = await running(channel);
    const news = await openPage(channel);
    const stored = await sql(channel, "SELECT * FROM widget_live");
    await write(channel, ANNA, "Ja");
    expect(await sql(channel, "SELECT * FROM widget_live")).toEqual(stored);
    expect(await news()).toEqual([]);
    const data = { persons: 1, rows: [{ label: "Ja", emote_id: null, n: 1 }] };

    await within(channel, (ctx) => { sendWidgetData(ctx, widget.id as number); });
    expect(await news()).toEqual([{ t: "widget_data", id: widget.id, data }]);
    const renamed = await changeWidget(channel, widget, { name: "Runde" });
    expect(await news()).toMatchObject([{ t: "widgets", items: [{ name: "Runde", data }] }]);
    expect((await widgets(channel))[0]!.live.notice).toBeNull();
    await within(channel, ({ runtime }) => { runtime.round!.capped = true; });
    expect((await widgets(channel))[0]!.live.notice).toBe("capped");
    expect(JSON.stringify([await widgets(channel), renamed])).not.toContain(ANNA);
  });

  it("is sent with the first hello of another page", async () => {
    const channel = await addChannel();
    await running(channel);
    await write(channel, ANNA, "Ja");
    const send = vi.spyOn(WebSocket.prototype, "send");
    await openPage(channel);
    const sent = send.mock.calls.map(([text]) => String(text)).filter((text) => text.includes("\"widgets\"") && text.includes("items"));
    expect(sent.map((text) => (JSON.parse(text) as Json).items[0].data)).toEqual([{ persons: 1, rows: [{ label: "Ja", emote_id: null, n: 1 }] }]);
  });

  it("hides a word whose term is blocked later", async () => {
    const channel = await addChannel();
    const widget = await running(channel);
    const news = await openPage(channel);
    await write(channel, ANNA, "Ja");
    await channel.rpc.setBlockTermsForTest!(["ja"]);
    await within(channel, (ctx) => { sendWidgetData(ctx, widget.id as number); });
    expect(await news()).toMatchObject([{ data: { persons: 1, rows: [] } }]);
  });

  it("is gone at once after hiding, and empty after showing again, even in the same millisecond", async () => {
    const channel = await addChannel();
    const { id } = await running(channel);
    const now = Date.now();
    await inside(channel, (object) => {
      const ctx = object.widgetContext();
      const tap = (person: string): void =>
        (object as unknown as { tapChatForTest(event: unknown, messageId: string): void }).tapChatForTest(message(channel, person, "ja"), "x");
      showWidget(ctx, id as number, now);
      tap(ANNA);
      expect(ctx.runtime.round!.words.ja!.n).toBe(1);
      hideWidget(ctx, id as number);
      showWidget(ctx, id as number, now);
      tap(BEN);
      expect(votesOf(ctx.runtime.round!)).toEqual({ [BEN]: ["ja"] });
      hideWidget(ctx, id as number);
      expect(ctx.runtime).toMatchObject({ owner: null, round: null, unsavedSince: null, filter: null });
      tap(ANNA);
      expect(ctx.runtime.round).toBeNull();
    });
  });

  it("stays while another widget is shown or hidden", async () => {
    const channel = await addChannel();
    await running(channel);
    await write(channel, ANNA, "ja");
    await sql(channel, `INSERT INTO widget (id, record_id, kind, name, settings, updated_at)
      SELECT 7, 'zweites', kind, 'Zweites', settings, 1 FROM widget`);
    await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (7, 'main', 1, 2, 3)");
    await show(channel, { id: 7 });
    await call(channel, "POST", "/widgets/7/hide");
    await write(channel, BEN, "ja");
    expect(await counts(channel)).toEqual({ ja: 2 });
  });

  // Nobody of these knows that there is something in memory.
  const ENDS: Array<[string, (channel: Channel, widget: Json) => Promise<unknown>]> = [
    ["it is due", (channel) => within(channel, (ctx) => hideDueWidgets(ctx, Number.MAX_SAFE_INTEGER))],
    ["its widget is deleted", (channel, widget) => remove(channel, "/widgets", widget)],
    ["an import replaces its widget", async (channel) => importInto(channel, await exportOf(channel))]
  ];
  for (const [name, end] of ENDS) {
    it(`is dropped with the next message or request after ${name}`, async () => {
      for (const next of [(channel: Channel) => write(channel, BEN, "ja"), widgets]) {
        const channel = await addChannel();
        const widget = await running(channel);
        await write(channel, ANNA, "ja");
        await end(channel, widget);
        await next(channel);
        expect(await runtimeOf(channel)).toMatchObject({ owner: null, round: null, unsavedSince: null });
        expect(await sql(channel, "SELECT * FROM widget_live")).toEqual([]);
      }
    });
  }

  it("does not go over to another widget with the same id that an import brings", async () => {
    const channel = await addChannel();
    const widget = await running(channel);
    await write(channel, ANNA, "ja");
    await importInto(channel, await exportOf(channel));
    const [other] = await widgets(channel);
    expect(other!.id).toBe(widget.id);
    expect(identity(other!)).not.toEqual(identity(widget));
    await show(channel, other!);
    await write(channel, BEN, "nein");
    const { owner, round } = await runtimeOf(channel);
    expect(owner).toMatchObject({ record_id: other!.record_id });
    expect(votesOf(round!)).toEqual({ [BEN]: ["nein"] });
    expect(await counts(channel)).toEqual({ nein: 1 });
  });
});
