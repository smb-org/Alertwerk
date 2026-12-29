import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { describe, expect, it, vi } from "vitest";
import { ChannelObject } from "../../src/channel";
import type { WidgetRuntime } from "../../src/channel/widgets/chat-tap";
import type { WidgetContext } from "../../src/channel/widgets/context";
import type { HotWordsRound } from "../../src/channel/widgets/hot-words-round";
import { serverKind } from "../../src/channel/widgets/kinds";
import { writeWidgetLiveData } from "../../src/channel/widgets/live";
import { HOT_WORDS_TIMING } from "../../src/shared/hot-words";
import { testActor } from "./actor";
import {
  addChannel, call, chat, check, identity, lastSeq, manageChannels, newRule, remove, sql, type Channel, type Json
} from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import {
  changeWidget, exportOf, fillWords, importInto, newWidget, openPage, SETTINGS, show, votesOf, widgets, withoutReconciliation
} from "./widget-fixtures";

// What the timer in memory does with the counts: it sends and saves them, nobody else does.

manageChannels();
withoutReconciliation();

const CHAT = "channel.chat.message";
const { sendMs, saveMs } = HOT_WORDS_TIMING;
const PERSONS = Array.from({ length: 60 }, () => uniqueTwitchId());
const [ANNA, BEN, CARO] = PERSONS as [string, string, string];

const inside = <T>(channel: Channel, run: (ctx: WidgetContext) => T): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
    run((instance as { widgetContext(): WidgetContext }).widgetContext()));
const runtimeOf = (channel: Channel): Promise<WidgetRuntime> => inside(channel, ({ runtime }) => structuredClone(runtime));

interface Time {
  start: number;
  /** Lets this much time pass for the channel, and fires in it what is due, one after the other. */
  pass(channel: Channel, ms: number): Promise<void>;
  /** How long until each timer that is set fires. */
  timers(): number[];
  restart(channel: Channel): Promise<void>;
}

/**
 * The clock and the timer of the widget stand still until the test lets time pass, so that no machine is too slow for it.
 * Only what the tap or the timer itself sets is held: everything else keeps its real timers.
 */
function holdTime(): Time {
  const start = Date.now();
  let now = start;
  let isHeld = false;
  let last = 0;
  const held = new Map<unknown, { at: number; run: () => void }>();
  const { setTimeout: realSet, clearTimeout: realClear } = globalThis;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay = 0, ...args: unknown[]) => {
    if (!isHeld) return realSet(run, delay, ...args as []);
    last -= 1;
    held.set(last, { at: now + delay, run });
    return last;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => {
    if (!held.delete(id)) realClear(id);
  }) as typeof clearTimeout);
  const holding = (run: () => void): void => {
    isHeld = true;
    try { run(); } finally { isHeld = false; }
  };
  const proto = ChannelObject.prototype as unknown as { tapChat(...args: unknown[]): void };
  const tapChat = proto.tapChat;
  vi.spyOn(proto, "tapChat").mockImplementation(function (this: unknown, ...args) { holding(() => { tapChat.apply(this, args); }); });
  return {
    start,
    timers: () => [...held.values()].map(({ at }) => at - now),
    async pass(channel, ms) {
      const end = now + ms;
      for (let fired = 0; ; fired += 1) {
        // A timer that sets itself again at once would never let the time pass.
        if (fired > 100) throw new Error("timer_does_not_rest");
        const [next] = [...held].filter(([, { at }]) => at <= end).sort(([, a], [, b]) => a.at - b.at);
        if (!next) break;
        const [id, { at, run }] = next;
        held.delete(id);
        now = Math.max(now, at);
        await inside(channel, () => { holding(run); });
      }
      now = end;
    },
    async restart(channel) {
      held.clear();
      await evictDurableObject(env.CHANNEL.getByName(channel.id));
    }
  };
}

let sequence = 0;
/** Delivers a message the way Twitch does. */
function write(channel: Channel, person: string, text: string, more: Json = {}): Promise<unknown> {
  sequence += 1;
  return channel.rpc.ingest!(CHAT, "1", `nachricht-${String(sequence)}`, Date.now(), {
    broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal",
    chatter_user_id: person, chatter_user_login: "person", chatter_user_name: "Person", message_id: `chat-${String(sequence)}`,
    message_type: "text", message: { text, fragments: [{ type: "text", text }] }, badges: [], color: null, cheer: null,
    reply: null, channel_points_custom_reward_id: null, source_broadcaster_user_id: null, ...more });
}

async function running(settings: Json = {}): Promise<{ channel: Channel; widget: Json }> {
  const channel = await addChannel();
  const widget = await changeWidget(channel, await newWidget(channel), { settings: { ...SETTINGS, min_persons: 1, ...settings } });
  await show(channel, widget);
  return { channel, widget };
}

const live = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_live");
/** Who was counted for what, as it is saved. */
const savedPersons = async (channel: Channel): Promise<Json> =>
  votesOf(JSON.parse((await live(channel))[0]!.data as string) as HotWordsRound);
const row = (label: string, n: number): Json => ({ label, emote_id: null, n });

/** From now on every save is noted, with its time. */
async function noteSaves(channel: Channel): Promise<() => Promise<number[]>> {
  await sql(channel, "CREATE TABLE merker (at INTEGER)");
  await sql(channel, `CREATE TRIGGER merken AFTER UPDATE ON widget_live BEGIN INSERT INTO merker VALUES (NEW.saved_at); END`);
  return async () => (await sql(channel, "SELECT at FROM merker ORDER BY rowid")).map(({ at }) => at as number);
}

const breakSaving = (channel: Channel): Promise<Json[]> => sql(channel,
  "CREATE TRIGGER abbruch BEFORE UPDATE ON widget_live BEGIN SELECT RAISE(ABORT, 'abbruch'); END");

describe("saving", () => {
  it("happens at most three times in a round of twelve seconds in which somebody always writes", async () => {
    const { channel } = await running();
    const time = holdTime();
    const saves = await noteSaves(channel);
    for (const [index, person] of PERSONS.entries()) {
      await write(channel, person, `wort${String(index % 7)}`);
      await time.pass(channel, saveMs / 25);
    }
    expect(Date.now() - time.start).toBe(saveMs * 12 / 5);
    expect((await saves()).length).toBeGreaterThan(0);
    await time.pass(channel, saveMs);
    const all = await saves();
    expect(all.length).toBeLessThanOrEqual(3);
    for (const [index, at] of all.entries()) expect(at - (all[index - 1] ?? time.start)).toBeGreaterThanOrEqual(saveMs);
    expect(Object.keys(await savedPersons(channel)).sort()).toEqual([...PERSONS].sort());
  });

  it("does not happen without a change", async () => {
    const { channel } = await running();
    const time = holdTime();
    const saves = await noteSaves(channel);
    await write(channel, ANNA, "und");
    expect(time.timers()).toEqual([]);
    await write(channel, ANNA, "ja");
    await time.pass(channel, saveMs);
    expect(await saves()).toEqual([time.start + saveMs]);
    await write(channel, ANNA, "ja");
    expect(time.timers()).toEqual([]);
    await time.pass(channel, 10 * saveMs);
    expect(await saves()).toHaveLength(1);
  });

  it("happens in time after the first count, and with the last one", async () => {
    const { channel } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    await time.pass(channel, saveMs - 1);
    await write(channel, BEN, "nein");
    expect(await savedPersons(channel)).toEqual({});
    await time.pass(channel, 1);
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"], [BEN]: ["nein"] });
    expect(await live(channel)).toMatchObject([{ shown_at: expect.any(Number), saved_at: time.start + saveMs }]);
    expect(await runtimeOf(channel)).toMatchObject({ unsavedSince: null });
  });

  it("is what a page gets after a restart, and nobody in it counts twice", async () => {
    const { channel } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    await write(channel, BEN, "ja");
    await time.pass(channel, saveMs);
    await time.restart(channel);
    const send = vi.spyOn(WebSocket.prototype, "send");
    await openPage(channel);
    const sent = send.mock.calls.map(([text]) => JSON.parse(String(text)) as Json).filter(({ t }) => t === "widgets");
    expect(sent).toMatchObject([{ items: [{ data: { persons: 2, rows: [row("ja", 2)] } }] }]);
    await write(channel, ANNA, "ja");
    expect(time.timers()).toEqual([]);
    await write(channel, CARO, "ja");
    expect((await runtimeOf(channel)).round!.words.ja!.n).toBe(3);
  });

  it("does not bring back a round that ended while the object was gone", async () => {
    const { channel } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    await time.pass(channel, saveMs);
    await sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now());
    await time.restart(channel);
    expect(await live(channel)).toEqual([]);
    await write(channel, BEN, "ja");
    expect(await runtimeOf(channel)).toMatchObject({ owner: null, round: null, timer: null });
  });
});

describe("sending", () => {
  it("happens at most twice for fifty counts in a second, and brings the last one without another message", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    for (const person of PERSONS.slice(0, 50)) {
      await write(channel, person, "ja");
      await time.pass(channel, sendMs / 50 - 1);
    }
    await time.pass(channel, sendMs);
    expect(await news()).toEqual([
      { t: "widget_data", id: widget.id, data: { persons: 1, rows: [row("ja", 1)] } },
      { t: "widget_data", id: widget.id, data: { persons: 50, rows: [row("ja", 50)] } }]);
  });

  it("keeps the pause from one round to the next", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await time.pass(channel, 0);
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    await show(channel, widget);
    await write(channel, BEN, "nein");
    await time.pass(channel, sendMs - 1);
    expect((await news()).map(({ t }) => t as string)).toEqual(["widget_data", "widgets", "widgets"]);
    await time.pass(channel, 1);
    expect(await news()).toMatchObject([{ t: "widget_data", data: { rows: [row("nein", 1)] } }]);
  });

  it("follows the number of persons, also while the list is empty or stays the same", async () => {
    const { channel, widget } = await running({ min_persons: 2 });
    const time = holdTime();
    const news = await openPage(channel);
    const data = async (): Promise<unknown[]> => {
      await time.pass(channel, sendMs);
      return news();
    };
    const sent = (persons: number, ...rows: Json[]): Json[] => [{ t: "widget_data", id: widget.id, data: { persons, rows } }];
    await write(channel, ANNA, "selten");
    expect(await data()).toEqual(sent(1));
    await write(channel, BEN, "selten");
    expect(await data()).toEqual(sent(2, row("selten", 2)));
    await write(channel, CARO, "kaum");
    expect(await data()).toEqual(sent(3, row("selten", 2)));
  });

  it("does not happen if somebody who takes part adds a word below the list, but the count is saved", async () => {
    const { channel } = await running({ min_persons: 2 });
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await write(channel, BEN, "ja");
    await time.pass(channel, saveMs);
    expect((await news()).at(-1)).toMatchObject({ data: { persons: 2, rows: [row("ja", 2)] } });
    await write(channel, BEN, "nie");
    await time.pass(channel, saveMs);
    expect(await news()).toEqual([]);
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"], [BEN]: ["ja", "nie"] });
  });

  it("brings the list without a removed word within a second, and there is nothing left to save", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await write(channel, BEN, "böse");
    await time.pass(channel, 0);
    await news();
    await write(channel, channel.id, "!hotwords weg böse");
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"] });
    expect(time.timers()).toEqual([sendMs]);
    await time.pass(channel, sendMs);
    expect(await news()).toEqual([{ t: "widget_data", id: widget.id, data: { persons: 1, rows: [row("ja", 1)] } }]);
    expect(time.timers()).toEqual([]);
    // Counting goes on as before.
    await write(channel, CARO, "ja");
    await time.pass(channel, saveMs);
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"], [CARO]: ["ja"] });
  });

  it("does not repeat what a page already got with everything else", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await changeWidget(channel, widget, { name: "Runde" });
    await time.pass(channel, sendMs);
    expect(await news()).toMatchObject([{ t: "widgets", items: [{ name: "Runde", data: { rows: [row("ja", 1)] } }] }]);
  });

  it("reaches the older page as well if a newer one already has the counts", async () => {
    const { channel } = await running();
    const time = holdTime();
    const older = await openPage(channel);
    await write(channel, ANNA, "ja");
    await openPage(channel);
    await time.pass(channel, sendMs);
    expect(await older()).toMatchObject([{ t: "widget_data", data: { rows: [row("ja", 1)] } }]);
  });

  it("corrects a newer page as well if a term is blocked before the older one got the word", async () => {
    const { channel } = await running();
    const time = holdTime();
    const older = await openPage(channel);
    await write(channel, ANNA, "ja");
    await time.pass(channel, 0);
    expect(await older()).toMatchObject([{ data: { persons: 1, rows: [row("ja", 1)] } }]);
    await write(channel, ANNA, "böse");
    const send = vi.spyOn(WebSocket.prototype, "send");
    const newer = await openPage(channel);
    const sent = send.mock.calls.map(([text]) => JSON.parse(String(text)) as Json).filter(({ t }) => t === "widgets");
    send.mockRestore();
    expect(sent).toMatchObject([{ items: [{ data: { rows: [row("ja", 1), row("böse", 1)] } }] }]);
    await channel.rpc.setBlockTermsForTest!(["böse"]);
    await time.pass(channel, sendMs);
    // For the older page nothing has changed.
    expect(await newer()).toMatchObject([{ t: "widget_data", data: { persons: 1, rows: [row("ja", 1)] } }]);
  });

  it("is not needed without a page, but saving is", async () => {
    const { channel } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    await time.pass(channel, saveMs);
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"] });
    expect(time.timers()).toEqual([]);
  });
});

describe("before anything is saved", () => {
  /** Every message about all widgets has the newest counts. */
  const NEWEST = { data: { persons: 1, rows: [row("ja", 1)] } };

  it("another page, another name and another scene bring the newest counts", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    const send = vi.spyOn(WebSocket.prototype, "send");
    await openPage(channel);
    const sent = send.mock.calls.map(([text]) => JSON.parse(String(text)) as Json).filter(({ t }) => t === "widgets");
    expect(sent).toMatchObject([{ items: [NEWEST] }]);
    send.mockRestore();
    await changeWidget(channel, widget, { name: "Runde" });
    expect(await news()).toMatchObject([{ t: "widgets", items: [{ name: "Runde", ...NEWEST }] }]);
    await call(channel, "PUT", "/config", { alert_box: { preset: "custom", w: 800, h: 600 }, expected_revision: 1 });
    expect(await news()).toMatchObject([{ t: "widgets", scene: { w: 800, h: 600 }, items: [NEWEST] }]);
    expect(await savedPersons(channel)).toEqual({});
    expect(time.timers()).toHaveLength(1);
  });

  it("an import that brings another widget with the same id does not get the old round", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    await importInto(channel, await exportOf(channel));
    const [other] = await widgets(channel);
    expect(other!.id).toBe(widget.id);
    expect(identity(other!)).not.toEqual(identity(widget));
    await show(channel, other!);
    await time.pass(channel, saveMs);
    expect(await savedPersons(channel)).toEqual({});
    await write(channel, BEN, "ja");
    await time.pass(channel, saveMs);
    expect(await savedPersons(channel)).toEqual({ [BEN]: ["ja"] });
  });

  it("neither does the same widget that is hidden and shown again", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    expect(time.timers()).toEqual([]);
    await show(channel, widget);
    await write(channel, BEN, "ja");
    await time.pass(channel, saveMs);
    expect(await savedPersons(channel)).toEqual({ [BEN]: ["ja"] });
  });

  it("a save that comes late writes only into its own showing", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    // Nobody tells the memory of this.
    await sql(channel, "UPDATE widget_live SET shown_at = shown_at + 1");
    await time.pass(channel, saveMs);
    expect(await live(channel)).toMatchObject([{ widget_id: widget.id, data: expect.stringContaining('"persons":{}') }]);
    expect(await runtimeOf(channel)).toMatchObject({ owner: null, round: null, timer: null });
  });
});

it("data is only written into the showing it is for", async () => {
  const { channel, widget } = await running();
  const before = await live(channel);
  const [id, shownAt] = [widget.id as number, before[0]!.shown_at as number];
  await inside(channel, (ctx) => { writeWidgetLiveData(ctx, id, shownAt - 1, { alt: 1 }, 1); });
  expect(await live(channel)).toEqual(before);
  await inside(channel, (ctx) => { writeWidgetLiveData(ctx, id, shownAt, { neu: 1 }, 1); });
  expect(await live(channel)).toEqual([{ ...before[0], saved_at: 1, data: '{"neu":1}' }]);
});

describe("after the round", () => {
  const ENDS: Array<[string, (channel: Channel, widget: Json) => Promise<unknown>]> = [
    ["hiding", (channel, widget) => call(channel, "POST", `/widgets/${String(widget.id)}/hide`)],
    ["its time is over", async (channel) => {
      await sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now());
      await channel.rpc.suppressAlarmsForTest!(false);
      await channel.rpc.nextWakeForTest!(Date.now());
      await runDurableObjectAlarm(env.CHANNEL.getByName(channel.id));
    }],
    ["a suspension", (channel) => channel.rpc.setSuspended!(true, channel.id, testActor)],
    ["deleting the widget", (channel, widget) => remove(channel, "/widgets", widget)]
  ];
  for (const [name, end] of ENDS) {
    it(`nothing is left of it after ${name}, except what a rule stored`, async () => {
      const { channel, widget } = await running();
      await newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }], { name: "Ja", event_type: CHAT, cooldown_s: 5,
        conditions: { v: 1, all: [{ field: "twitch.message.text", op: "contains", value: "sonnenblume" }] } });
      const time = holdTime();
      const news = await openPage(channel);
      expect(await write(channel, channel.id, "!hotwords stop")).toBe("silent");
      await show(channel, widget);
      expect(await write(channel, ANNA, "sonnenblume")).toBe("accepted");
      await time.pass(channel, saveMs);
      expect(await savedPersons(channel)).toEqual({ [ANNA]: ["sonnenblume"] });
      expect(await write(channel, BEN, "sonnenblume")).not.toBe("invalid_input");
      expect(time.timers()).not.toEqual([]);
      const event = (): Promise<Json[]> => sql(channel, "SELECT message_id, event_type, user_id, payload FROM event WHERE user_id = ?", ANNA);
      const before = await event();
      expect(before).toHaveLength(1);
      expect(before[0]!.payload).toContain("sonnenblume");

      await end(channel, widget);
      expect(await live(channel)).toEqual([]);
      const seen = JSON.stringify(await sql(channel, "SELECT * FROM seen_id WHERE message_id LIKE 'w:%'"));
      expect(seen).toContain("w:");
      for (const secret of [ANNA, BEN, "sonnenblume"]) expect(seen).not.toContain(secret);
      expect(await event()).toEqual(before);
      if (name !== "a suspension") await news();

      const log = vi.spyOn(console, "error");
      await time.pass(channel, saveMs);
      expect(await live(channel)).toEqual([]);
      if (name !== "a suspension") expect(await news()).toEqual([]);
      const runtime = await runtimeOf(channel);
      expect(runtime).toMatchObject({ owner: null, round: null, unsavedSince: null, isUnsent: false, timer: null });
      expect(runtime.lastSent).toEqual(new Map());
      expect(time.timers()).toEqual([]);
      expect(log.mock.calls.filter(([text]) => String(text).startsWith("widget_"))).toEqual([]);
    });
  }
});

describe("once its time is over, before an alarm has hidden it", () => {
  const expire = (channel: Channel): Promise<Json[]> => sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now());

  it("nobody counts, saves or sends any more, and the row is left to the alarm", async () => {
    const { channel } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await time.pass(channel, sendMs);
    expect(await news()).toHaveLength(1);
    await write(channel, BEN, "ja");
    await expire(channel);
    const rows = await live(channel);
    expect(rows).toHaveLength(1);
    await time.pass(channel, 0);
    expect(await runtimeOf(channel)).toMatchObject({ owner: null, round: null, timer: null });
    await write(channel, CARO, "ja");
    expect((await runtimeOf(channel)).round).toBeNull();
    expect(time.timers()).toEqual([]);
    await time.pass(channel, saveMs);
    expect(await live(channel)).toEqual(rows);
    expect(await news()).toEqual([]);
  });

  it("a message ends the round as well, and a new showing begins empty", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    await expire(channel);
    await write(channel, BEN, "ja");
    expect(await runtimeOf(channel)).toMatchObject({ round: null, timer: null });
    expect(time.timers()).toEqual([]);
    await time.pass(channel, 1);
    await show(channel, widget);
    await write(channel, CARO, "ja");
    expect(votesOf((await runtimeOf(channel)).round!)).toEqual({ [CARO]: ["ja"] });
  });

  it("counts until the very last moment", async () => {
    const { channel } = await running();
    holdTime();
    await sql(channel, "UPDATE widget_live SET hide_at = ?", Date.now() + 1);
    await write(channel, ANNA, "ja");
    expect(votesOf((await runtimeOf(channel)).round!)).toEqual({ [ANNA]: ["ja"] });
  });
});

describe("other block terms during the round", () => {
  const revisionOf = async (channel: Channel): Promise<unknown> => (await call(channel, "GET", "/config")).revision;
  const block = async (channel: Channel, ...terms: string[]): Promise<Json> =>
    call(channel, "PUT", "/config", { block_terms: terms, expected_revision: await revisionOf(channel) });
  const restore = async (channel: Channel, seq: number): Promise<void> => {
    const { plan_id } = await check(channel, [seq]);
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id });
  };
  const list = (...rows: Json[]): Json[] => [{ t: "widgets", items: [{ data: { persons: 2, rows } }] }];

  /** Two words are counted and sent, but not saved yet. */
  async function counted(): Promise<{ channel: Channel; time: Time; news: () => Promise<Json[]> }> {
    const { channel } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await write(channel, BEN, "ja");
    await write(channel, BEN, "böse");
    await time.pass(channel, sendMs);
    expect((await news()).at(-1)).toMatchObject({ data: { rows: [row("ja", 2), row("böse", 1)] } });
    return { channel, time, news };
  }

  it("take a word off the pages at once and bring it back, with nobody writing", async () => {
    const { channel, time, news } = await counted();
    await block(channel, "böse");
    expect(await news()).toMatchObject(list(row("ja", 2)));
    await block(channel);
    expect(await news()).toMatchObject(list(row("ja", 2), row("böse", 1)));
    expect((await runtimeOf(channel)).round!.words).toHaveProperty("böse");
    await time.pass(channel, saveMs);
    expect(await news()).toEqual([]);
  });

  it("send nothing if the pages show the same as before", async () => {
    const { channel, news } = await counted();
    await block(channel, "nirgends");
    await block(channel, "nirgends");
    await call(channel, "PUT", "/config", { timezone: "Europe/Paris", expected_revision: await revisionOf(channel) });
    expect(await news()).toEqual([]);
  });

  it("do the same if they are restored", async () => {
    const { channel, news } = await counted();
    await block(channel, "böse");
    const added = await lastSeq(channel);
    await news();
    await restore(channel, added);
    expect(await news()).toMatchObject(list(row("ja", 2), row("böse", 1)));
    await block(channel, "böse");
    await block(channel);
    const removed = await lastSeq(channel);
    await news();
    await restore(channel, removed);
    expect(await news()).toMatchObject(list(row("ja", 2)));
  });

  it("come with an import, which hides the widget, and count for the next round", async () => {
    const { channel, time, news } = await counted();
    const body = await exportOf(channel);
    expect((await importInto(channel, { ...body, settings: { ...body.settings, block_terms: ["böse"] } })).status).toBe(200);
    expect(await news()).toMatchObject([{ t: "widgets", items: [] }]);
    await show(channel, (await widgets(channel))[0]!);
    await write(channel, BEN, "böse");
    await write(channel, ANNA, "ja");
    await time.pass(channel, sendMs);
    expect((await news()).at(-1)).toMatchObject({ t: "widget_data", data: { persons: 1, rows: [row("ja", 1)] } });
  });
});

describe("what leaves the server", () => {
  it("never names a person", async () => {
    const { channel, widget } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await time.pass(channel, saveMs);
    const renamed = await changeWidget(channel, widget, { name: "Runde" });
    const received = await news();
    expect(received.map(({ t }) => t as string)).toEqual(["widget_data", "widgets"]);
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"] });
    expect(JSON.stringify([received, renamed, await widgets(channel)])).not.toContain(ANNA);
  });

  it("says that votes were lost, not that a limit is reached, also after a restart", async () => {
    const { channel } = await running();
    const time = holdTime();
    const notice = async (): Promise<unknown> => (await widgets(channel))[0]!.live.notice;
    await write(channel, ANNA, "wort");
    await inside(channel, ({ runtime }) => { fillWords(runtime.round!); });
    await write(channel, BEN, "wort");
    expect(await notice()).toBeNull();
    await time.pass(channel, saveMs);
    await write(channel, BEN, "zuviel");
    expect(await notice()).toBe("capped");
    await time.pass(channel, saveMs);
    await time.restart(channel);
    expect(await notice()).toBe("capped");
  });
});

describe("if something fails", () => {
  it("saving is tried again after the same pause, and the pages still hear of the counts", async () => {
    const { channel } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await breakSaving(channel);
    await write(channel, ANNA, "ja");
    await time.pass(channel, 3 * saveMs);
    expect(log.mock.calls).toEqual(Array.from({ length: 3 }, () => [expect.stringMatching(/^widget_timer_failed: \w+$/u)]));
    await write(channel, BEN, "ja");
    await time.pass(channel, sendMs);
    expect(await news()).toMatchObject([{ data: { rows: [row("ja", 1)] } }, { data: { rows: [row("ja", 2)] } }]);
    await sql(channel, "DROP TRIGGER abbruch");
    await time.pass(channel, saveMs);
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"], [BEN]: ["ja"] });
    expect(time.timers()).toEqual([]);
  });

  it("sending is tried again after the pause", async () => {
    const { channel } = await running();
    const time = holdTime();
    const news = await openPage(channel);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(serverKind("hot_words"), "view").mockImplementationOnce(() => { throw new TypeError(ANNA); });
    await write(channel, ANNA, "ja");
    await time.pass(channel, 0);
    expect(log.mock.calls).toEqual([["widget_timer_failed: TypeError"]]);
    expect(await runtimeOf(channel)).toMatchObject({ isUnsent: true, lastSentAt: time.start });
    await time.pass(channel, sendMs - 1);
    expect(await news()).toEqual([]);
    await time.pass(channel, 1);
    expect(await news()).toMatchObject([{ t: "widget_data", data: { rows: [row("ja", 1)] } }]);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("a switch, the round is still saved", async () => {
    const { channel } = await running();
    const time = holdTime();
    await write(channel, ANNA, "ja");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await sql(channel, `CREATE TRIGGER abbruch BEFORE INSERT ON seen_id
      WHEN NEW.message_id LIKE 'w:%' BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);
    await write(channel, channel.id, "!hotwords stop");
    expect(time.timers()).toHaveLength(1);
    await time.pass(channel, saveMs);
    expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"] });
  });
});

describe("with the timers of the runtime", () => {
  it("sends and saves by itself, with nobody writing any more", async () => {
    const { channel } = await running();
    await channel.rpc.setWidgetTimingForTest!({ sendMs: 50, saveMs: 200 });
    const news = await openPage(channel);
    await write(channel, ANNA, "ja");
    await write(channel, BEN, "ja");
    // Asks only for what has to come at some time: how late it may be is what the tests above are for.
    await vi.waitFor(async () => { expect(await savedPersons(channel)).toEqual({ [ANNA]: ["ja"], [BEN]: ["ja"] }); }, 10_000);
    expect((await news()).at(-1)).toMatchObject({ t: "widget_data", data: { rows: [row("ja", 2)] } });
    expect(await runtimeOf(channel)).toMatchObject({ timer: null, unsavedSince: null, isUnsent: false });
  });

  it("other times are only for one channel", async () => {
    const { channel } = await running();
    const before = { ...HOT_WORDS_TIMING };
    await channel.rpc.setWidgetTimingForTest!({ saveMs: 1 });
    expect((await runtimeOf(channel)).timing).toEqual({ ...before, saveMs: 1 });
    expect(HOT_WORDS_TIMING).toEqual(before);
    await inside(channel, ({ runtime }) => { expect(runtime.timing).not.toBe(HOT_WORDS_TIMING); });
  });
});
