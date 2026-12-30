import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { describe, expect, it, vi } from "vitest";
import type { WidgetRuntime } from "../../src/channel/widgets/chat-tap";
import type { WidgetContext } from "../../src/channel/widgets/context";
import type { HotWordsRound } from "../../src/channel/widgets/hot-words-round";
import { widgetKindInfo } from "../../src/shared/widgets";
import { addChannel, call, chat, manageChannels, newRule, sql, type Channel, type Json } from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import {
  alarmAt, changeWidget, newWidget, openPage, PLACE, planAlarms, SETTINGS, show, unplace, votesOf, widgets, withoutReconciliation, withoutWidgetTimer, placeWidget
} from "./widget-fixtures";

// `!hotwords` in the chat, the way Twitch delivers it.

manageChannels();
withoutReconciliation();

const CHAT = "channel.chat.message";
const [VIEWER, MOD] = [uniqueTwitchId(), uniqueTwitchId()];
const EMPTY_ROUND = { v: 2, next: 0, persons: {}, words: {}, removed: [], answers: null, capped: false };
const MINUTE = 60_000;

/** Sets the clock that the channel reads. */
function clock(): { start: number; at(ms: number): void } {
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  return { start, at: (ms) => { now.mockReturnValue(start + ms); } };
}

let sequence = 0;
function write(channel: Channel, person: string, text: string, id?: string, more: Json = {}): Promise<unknown> {
  sequence += 1;
  return channel.rpc.ingest!(CHAT, "1", id ?? `nachricht-${String(sequence)}`, Date.now(), {
    broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal",
    chatter_user_id: person, chatter_user_login: "person", chatter_user_name: "Person", message_id: `chat-${String(sequence)}`,
    message_type: "text", message: { text, fragments: [{ type: "text", text }] },
    badges: person === MOD ? [{ set_id: "moderator", id: "1", info: "" }] : [], color: null, cheer: null, reply: null,
    channel_points_custom_reward_id: null, source_broadcaster_user_id: null, ...more });
}

const live = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_live");
const isShown = async (channel: Channel): Promise<boolean> => (await live(channel)).length === 1;
/** The words of a round and how often each was counted, in the order in which they came into it. */
const labelsIn = ({ words }: HotWordsRound): Array<[string, number]> =>
  Object.values(words).sort((a, b) => a.id - b.id).map(({ label, n }) => [label, n]);
const labelsOf = async (channel: Channel): Promise<Array<[string, number]>> => labelsIn((await runtimeOf(channel)).round!);
/** The round as it is saved. */
const savedRound = async (channel: Channel): Promise<HotWordsRound> => JSON.parse((await live(channel))[0]!.data as string) as HotWordsRound;
const seen = async (channel: Channel): Promise<string[]> =>
  (await sql(channel, "SELECT message_id FROM seen_id ORDER BY message_id")).map(({ message_id }) => message_id as string);
const chatEvents = (channel: Channel): Promise<Json[]> =>
  sql(channel, "SELECT message_id FROM event WHERE event_type = ?", CHAT);
const restart = (channel: Channel): Promise<void> => evictDurableObject(env.CHANNEL.getByName(channel.id));
const runtimeOf = (channel: Channel): Promise<WidgetRuntime> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
    structuredClone((instance as { widgetContext(): WidgetContext }).widgetContext().runtime));

async function withWidget(settings: Json = {}): Promise<{ channel: Channel; widget: Json }> {
  const channel = await addChannel();
  await withoutWidgetTimer(channel);
  const widget = await changeWidget(channel, await newWidget(channel), { settings: { ...SETTINGS, min_persons: 1, ...settings } });
  return { channel, widget };
}

/** One that `!hotwords` meets. */
const commandRule = (channel: Channel): Promise<Json> =>
  newRule(channel, [{ weight_pct: 100, actions: [chat("Los geht's")] }], { name: "Hot Words", event_type: CHAT, cooldown_s: 5,
    conditions: { v: 1, all: [{ field: "twitch.message.text", op: "contains", value: "!hotwords" }] } });
/** One that no message here meets. */
const otherRule = (channel: Channel): Promise<Json> =>
  newRule(channel, [{ weight_pct: 100, actions: [chat("Nie")] }], { name: "Andere", event_type: CHAT, cooldown_s: 5,
    conditions: { v: 1, all: [{ field: "twitch.message.text", op: "contains", value: "kommt nie vor" }] } });

/** Saving that a command was obeyed fails, which is the last step of its transaction. */
const breakSwitching = (channel: Channel): Promise<Json[]> => sql(channel, `CREATE TRIGGER abbruch BEFORE INSERT ON seen_id
  WHEN NEW.message_id LIKE 'w:%' BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);

describe("who may", () => {
  it("not a viewer, and nothing is stored", async () => {
    const { channel } = await withWidget();
    expect(await write(channel, VIEWER, "!hotwords")).toBe("silent");
    expect(await isShown(channel)).toBe(false);
    await show(channel, (await widgets(channel))[0]!);
    await write(channel, VIEWER, "!hotwords stop");
    expect(await isShown(channel)).toBe(true);
    expect(await seen(channel)).toEqual([]);
  });

  it("a moderator, unless only the broadcaster may", async () => {
    const { channel, widget } = await withWidget({ operators: "broadcaster" });
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(false);
    expect(await seen(channel)).toEqual([]);
    await changeWidget(channel, widget, { settings: { ...SETTINGS, operators: "mods" } });
    await write(channel, MOD, "!hotwords", "vom-mod");
    expect(await live(channel)).toMatchObject([{ widget_id: widget.id, data: JSON.stringify(EMPTY_ROUND) }]);
    expect(await seen(channel)).toEqual(["w:vom-mod"]);
  });

  it("the broadcaster always, without a badge", async () => {
    for (const operators of ["mods", "broadcaster"]) {
      const { channel } = await withWidget({ operators });
      await write(channel, channel.id, "!HotWords");
      expect(await isShown(channel)).toBe(true);
    }
  });

  it("nobody from another channel of a shared chat", async () => {
    const { channel } = await withWidget();
    for (const person of [MOD, channel.id]) {
      await write(channel, person, "!hotwords", undefined, { source_broadcaster_user_id: uniqueTwitchId() });
    }
    expect(await isShown(channel)).toBe(false);
    expect(await seen(channel)).toEqual([]);
    await write(channel, MOD, "!hotwords", undefined, { source_broadcaster_user_id: channel.id });
    expect(await isShown(channel)).toBe(true);
  });

  for (const settings of ['{"v":1}', "kaputt"]) {
    it(`moderators if ${settings} is stored, as by default`, async () => {
      const { channel } = await withWidget({ operators: "broadcaster" });
      await sql(channel, "UPDATE widget SET settings = ?", settings);
      await write(channel, MOD, "!hotwords");
      expect(await isShown(channel)).toBe(true);
    });
  }
});

describe("switching", () => {
  it("shows with an empty round and hides, but not twice within three seconds", async () => {
    const { channel } = await withWidget();
    const { start, at } = clock();
    await write(channel, MOD, "!hotwords", "an");
    expect(await live(channel)).toMatchObject([{ shown_at: start, data: JSON.stringify(EMPTY_ROUND) }]);
    at(1_000);
    await write(channel, channel.id, "!hotwords", "zu-früh");
    expect(await live(channel)).toMatchObject([{ shown_at: start }]);
    at(4_000);
    await write(channel, MOD, "!hotwords", "aus");
    expect(await isShown(channel)).toBe(false);
    // The lock after hiding is in memory, and outlives the round there.
    expect(await runtimeOf(channel)).toMatchObject({ owner: null, round: null, lastToggleAt: start + 4_000 });
    at(6_999);
    await write(channel, MOD, "!hotwords", "wieder-zu-früh");
    expect(await isShown(channel)).toBe(false);
    at(7_000);
    await write(channel, MOD, "!hotwords", "wieder-an");
    expect(await live(channel)).toMatchObject([{ shown_at: start + 7_000 }]);
    expect(await seen(channel)).toEqual(["w:an", "w:aus", "w:wieder-an"]);
  });

  for (const mark of ["\uFF01", "\uFE57", "\uFE15"]) {
    it(`hears the exclamation mark ${mark} as well`, async () => {
      const { channel } = await withWidget();
      await write(channel, MOD, `${mark}hotwords`);
      expect(await isShown(channel)).toBe(true);
      await write(channel, MOD, `${mark}hotwords stop`);
      expect(await isShown(channel)).toBe(false);
    });
  }

  it("is locked for as long as the channel has set", async () => {
    const { channel } = await withWidget();
    await channel.rpc.setWidgetTimingForTest!({ toggleLockMs: 10_000 });
    const { at } = clock();
    await write(channel, MOD, "!hotwords");
    at(9_999);
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(true);
    at(10_000);
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(false);
  });

  it("is locked after showing by hand as well, also after a restart", async () => {
    const { channel, widget } = await withWidget();
    const { at } = clock();
    await show(channel, widget);
    await restart(channel);
    at(1_000);
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(true);
  });

  it("stop always hides, never shows, and locks showing again", async () => {
    const { channel } = await withWidget();
    const { at } = clock();
    await write(channel, MOD, "!hotwords stop");
    expect(await isShown(channel)).toBe(false);
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(true);
    at(1_000);
    await write(channel, MOD, "!hotwords STOP");
    expect(await isShown(channel)).toBe(false);
    at(2_000);
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(false);
  });

  it("begins a new round, without the counts of the one before", async () => {
    const { channel } = await withWidget();
    const { at } = clock();
    await write(channel, MOD, "!hotwords");
    await write(channel, VIEWER, "ja");
    expect(votesOf((await runtimeOf(channel)).round!)).toEqual({ [VIEWER]: ["ja"] });
    at(4_000);
    await write(channel, MOD, "!hotwords");
    at(8_000);
    await write(channel, MOD, "!hotwords");
    await write(channel, VIEWER, "nein");
    expect(votesOf((await runtimeOf(channel)).round!)).toEqual({ [VIEWER]: ["nein"] });
  });

  it("shows one again whose time is over although no alarm has hidden it yet", async () => {
    const { channel } = await withWidget({ auto_hide_min: 1 });
    const { start, at } = clock();
    await write(channel, MOD, "!hotwords");
    at(MINUTE);
    await write(channel, MOD, "!hotwords");
    expect(await live(channel)).toMatchObject([{ shown_at: start + MINUTE }]);
  });

  it("any other addition does nothing, and does not count as a word", async () => {
    const { channel, widget } = await withWidget();
    const others = ["!hotwords 1", "!hotwords stpo", "!hotwords stop 2 3", "!hotwords weg", "!hotwords weg 2 3",
      "!hotwords 1 2 3 4 5 6 7 8 9 10 11", "!hotwordsstop", "hotwords", "ja !hotwords"];
    for (const text of others) await write(channel, MOD, text);
    expect(await isShown(channel)).toBe(false);
    await show(channel, widget);
    for (const text of ["!hotwords 1", "!hotwords stop 2 3", "!hotwords weg 2 3"]) await write(channel, MOD, text);
    await write(channel, VIEWER, "!hotwords");
    expect((await runtimeOf(channel)).round!.words).toEqual({});
    expect(await isShown(channel)).toBe(true);
    expect(await seen(channel)).toEqual([]);
  });

  it("tells every page", async () => {
    const { channel, widget } = await withWidget();
    const { at } = clock();
    const news = await openPage(channel);
    await write(channel, MOD, "!hotwords");
    expect(await news()).toMatchObject([{ t: "widgets", items: [{ id: widget.id, data: { persons: 0, rows: [] } }] }]);
    at(4_000);
    await write(channel, MOD, "!hotwords");
    expect(await news()).toMatchObject([{ t: "widgets", items: [] }]);
    await write(channel, MOD, "!hotwords stop");
    expect(await news()).toEqual([]);
  });

  it("does not show without a chat to hear, but hides", async () => {
    const { channel, widget } = await withWidget();
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(false);
    expect(await seen(channel)).toEqual([]);

    const { at } = clock();
    await channel.rpc.setEventSubSyncStatus!({ status: "skipped_local" });
    await show(channel, widget);
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    at(4_000);
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(false);
  });
});

describe("without a place in main", () => {
  const COMMANDS: Array<[string, string]> = [["toggle", "!hotwords"], ["stop", "!hotwords stop"], ["answers", "!hotwords ja nein"]];
  it.each(COMMANDS.flatMap(([name, text]) => [false, true].map((isRunning) => [name, text, isRunning] as const)))(
    "%s (%s) switches nothing, running: %s", async (name, text, isRunning) => {
      const { channel, widget } = await withWidget();
      const { at } = clock();
      if (isRunning) {
        await show(channel, widget);
        await write(channel, VIEWER, "vielleicht");
      }
      await unplace(channel, widget);
      at(4_000);
      const before = await live(channel);
      await write(channel, MOD, text, "befehl");
      expect(await live(channel)).toEqual(before);
      expect(await seen(channel)).toEqual([]);
      if (isRunning) expect(await labelsOf(channel)).toEqual([["vielleicht", 1]]);

      await placeWidget(channel, (await widgets(channel))[0]!, "main", PLACE);
      await write(channel, MOD, text, "befehl");
      expect(await seen(channel)).toEqual(["w:befehl"]);
      expect(await isShown(channel)).toBe(name === "answers" || name === "toggle" && !isRunning);
    });
});

describe("a round with answers", () => {
  it("shows them at once, counts nothing else, and the next round is free again", async () => {
    const { channel, widget } = await withWidget({ min_persons: 5, entries: 3 });
    const { start, at } = clock();
    const news = await openPage(channel);
    await write(channel, MOD, "!hotwords und 2 3 4", "fragen");
    const row = (label: string, n = 0): Json => ({ label, emote_id: null, n });
    expect(await news()).toMatchObject([{ t: "widgets", items: [{ id: widget.id, v: 1,
      data: { persons: 0, fixed: true, rows: [row("und"), row("2"), row("3"), row("4")] } }] }]);
    expect(await live(channel)).toMatchObject([{ shown_at: start }]);
    expect(await seen(channel)).toEqual(["w:fragen"]);
    await write(channel, VIEWER, "ich nehme 3 und 2");
    await write(channel, VIEWER, "nichts davon");
    expect(await labelsOf(channel)).toEqual([["und", 0], ["2", 0], ["3", 1], ["4", 0]]);
    at(4_000);
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(false);
    at(8_000);
    await write(channel, MOD, "!hotwords");
    await write(channel, VIEWER, "nichts davon");
    expect(await labelsOf(channel)).toEqual([["nichts", 1]]);
  });

  it("goes on with its answers after a restart", async () => {
    const { channel } = await withWidget();
    await write(channel, MOD, "!hotwords ja nein");
    await restart(channel);
    await withoutWidgetTimer(channel);
    await write(channel, VIEWER, "toll, ja");
    expect(await labelsOf(channel)).toEqual([["ja", 1], ["nein", 0]]);
  });

  it("takes the place of a round that runs, but not within three seconds", async () => {
    const { channel, widget } = await withWidget();
    const { start, at } = clock();
    await show(channel, widget);
    await write(channel, VIEWER, "ja");
    at(2_999);
    await write(channel, MOD, "!hotwords ja nein", "zu-früh");
    expect(await labelsOf(channel)).toEqual([["ja", 1]]);
    at(3_000);
    await write(channel, MOD, "!hotwords ja nein", "eins");
    expect(await live(channel)).toMatchObject([{ shown_at: start + 3_000 }]);
    expect(labelsIn(await savedRound(channel))).toEqual([["ja", 0], ["nein", 0]]);
    at(6_000);
    await write(channel, MOD, "!hotwords 1 2", "zwei");
    expect(labelsIn(await savedRound(channel))).toEqual([["1", 0], ["2", 0]]);
    expect(await seen(channel)).toEqual(["w:eins", "w:zwei"]);
  });

  it("does not begin for a viewer, nor with a blocked term", async () => {
    const { channel } = await withWidget();
    await channel.rpc.setBlockTermsForTest!(["böse"]);
    await write(channel, VIEWER, "!hotwords 1 2 3");
    await write(channel, MOD, "!hotwords lieb BÖSE");
    expect(await isShown(channel)).toBe(false);
    expect(await seen(channel)).toEqual([]);
    await write(channel, MOD, "!hotwords lieb nett");
    expect(await isShown(channel)).toBe(true);
  });
});

describe("removing a word", () => {
  const kappa = [{ type: "emote", text: "Kappa", emote: { id: "25", emote_set_id: "0" } }];
  const EMOTE = { message: { text: "Kappa", fragments: kappa } };

  it("takes it out of the round until that ends, and saves that at once with what was not saved yet", async () => {
    const { channel, widget } = await withWidget();
    await show(channel, widget);
    await write(channel, VIEWER, "blöd");
    await write(channel, MOD, "ja");
    // Right after showing: the lock is not for this one.
    await write(channel, MOD, "!hotwords weg Blöd!", "weg");
    const { round, unsavedSince, isUnsent } = await runtimeOf(channel);
    expect(votesOf(round!)).toEqual({ [MOD]: ["ja"] });
    expect({ unsavedSince, isUnsent }).toEqual({ unsavedSince: null, isUnsent: true });
    expect(await savedRound(channel)).toEqual(JSON.parse(JSON.stringify(round)));
    expect(await seen(channel)).toEqual(["w:weg"]);

    // As if the object had crashed right after it.
    await restart(channel);
    await withoutWidgetTimer(channel);
    await write(channel, VIEWER, "blöd");
    expect(await labelsOf(channel)).toEqual([["ja", 1]]);
  });

  it("counts it again in the next round", async () => {
    const { channel, widget } = await withWidget();
    await show(channel, widget);
    await write(channel, MOD, "!hotwords weg blöd");
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    await show(channel, widget);
    await write(channel, VIEWER, "blöd");
    expect(await labelsOf(channel)).toEqual([["blöd", 1]]);
  });

  it("works for a word that nobody has written yet, and does not lock the next command", async () => {
    const { channel, widget } = await withWidget();
    const { at } = clock();
    await show(channel, widget);
    at(3_000);
    await write(channel, MOD, "!hotwords weg blöd");
    await write(channel, VIEWER, "blöd");
    expect((await runtimeOf(channel)).round).toMatchObject({ words: {}, persons: {}, removed: ["blöd"] });
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(false);
  });

  for (const [name, more] of [["the emote", { message: { text: "!hotwords weg Kappa",
    fragments: [{ type: "text", text: "!hotwords weg " }, ...kappa] } }], ["its name", {}]] as const) {
    it(`takes an emote away with ${name}`, async () => {
      const { channel, widget } = await withWidget();
      await show(channel, widget);
      await write(channel, VIEWER, "Kappa", undefined, EMOTE);
      expect(await labelsOf(channel)).toEqual([["Kappa", 1]]);
      await write(channel, MOD, "!hotwords weg kappa", undefined, more);
      await write(channel, VIEWER, "Kappa", undefined, EMOTE);
      expect(await labelsOf(channel)).toEqual([]);
    });
  }

  it("takes an answer away, and leaves the others", async () => {
    const { channel } = await withWidget();
    await write(channel, MOD, "!hotwords 1 2 3");
    await write(channel, VIEWER, "2");
    await write(channel, MOD, "!hotwords weg 2");
    await write(channel, VIEWER, "2");
    await write(channel, VIEWER, "3");
    expect(await labelsOf(channel)).toEqual([["1", 0], ["3", 1]]);
  });

  it("lets the next answer of a message count instead of one that is removed", async () => {
    const { channel } = await withWidget();
    await write(channel, MOD, "!hotwords ja nein");
    await write(channel, MOD, "!hotwords weg ja");
    await write(channel, VIEWER, "ja, also nein");
    expect(await labelsOf(channel)).toEqual([["nein", 1]]);
  });

  it("is only for those who may switch", async () => {
    const { channel, widget } = await withWidget({ operators: "broadcaster" });
    await show(channel, widget);
    await write(channel, VIEWER, "ja");
    for (const person of [VIEWER, MOD]) await write(channel, person, "!hotwords weg ja");
    expect(await labelsOf(channel)).toEqual([["ja", 1]]);
    expect(await seen(channel)).toEqual([]);
    await write(channel, channel.id, "!hotwords weg ja");
    expect(await labelsOf(channel)).toEqual([]);
  });

  it("does nothing without a round, nor if it was written before the round began", async () => {
    const { channel, widget } = await withWidget();
    const { at } = clock();
    await write(channel, MOD, "!hotwords weg ja");
    expect(await seen(channel)).toEqual([]);
    at(1_000);
    await show(channel, widget);
    await write(channel, VIEWER, "ja");
    const rows = await live(channel);
    at(999);
    await write(channel, MOD, "!hotwords weg ja");
    expect(await labelsOf(channel)).toEqual([["ja", 1]]);
    expect(await live(channel)).toEqual(rows);
    expect(await seen(channel)).toEqual([]);
  });
});

describe("beside a rule", () => {
  it("both do their part once", async () => {
    const { channel } = await withWidget();
    await commandRule(channel);
    expect(await write(channel, MOD, "!hotwords", "beide")).toBe("accepted");
    expect(await isShown(channel)).toBe(true);
    expect(await chatEvents(channel)).toEqual([{ message_id: "beide" }]);
    expect(await seen(channel)).toEqual(["beide", "w:beide"]);
  });
});

describe("a message that is delivered again", () => {
  /** What was shown before the command, the command, and whether the widget is shown after it. */
  const COMMANDS: Array<[string, boolean, string, boolean]> = [
    ["showing", false, "!hotwords", true], ["hiding", true, "!hotwords", false], ["stopping", true, "!hotwords stop", false],
    ["asking for answers", true, "!hotwords 1 2 3", true], ["removing", true, "!hotwords weg ja", true]
  ];
  for (const [name, before, text, after] of COMMANDS) {
    for (const withRule of [true, false]) {
      for (const restarts of [false, true]) {
        it(`changes nothing after ${name} ${withRule ? "beside" : "without"} a rule${restarts ? ", also after a restart" : ""}`, async () => {
          const { channel, widget } = await withWidget();
          if (withRule) await commandRule(channel);
          const { at } = clock();
          if (before) await show(channel, widget);
          at(10_000);
          await write(channel, MOD, text, "doppelt");
          expect(await isShown(channel)).toBe(after);
          const left = await live(channel);
          if (restarts) await restart(channel);
          // Later than the lock, which would hide the mistake.
          at(20_000);
          const log = vi.spyOn(console, "error");
          await write(channel, MOD, text, "doppelt");
          expect(log).not.toHaveBeenCalled();
          expect(await live(channel)).toEqual(left);
          expect(await chatEvents(channel)).toHaveLength(withRule ? 1 : 0);
          expect(await seen(channel)).toEqual(withRule ? ["doppelt", "w:doppelt"] : ["w:doppelt"]);
        });
      }
    }
  }

  it("does not hide a round that began after a stop for nothing", async () => {
    const { channel } = await withWidget();
    const { at } = clock();
    await write(channel, MOD, "!hotwords stop", "stop");
    at(10_000);
    await write(channel, MOD, "!hotwords", "an");
    at(20_000);
    await write(channel, MOD, "!hotwords stop", "stop");
    expect(await isShown(channel)).toBe(true);
  });

  for (const restarts of [false, true]) {
    it(`does not switch again if the rules failed in between${restarts ? ", and the rule runs once after a restart" : ""}`, async () => {
      const { channel } = await withWidget();
      await commandRule(channel);
      const { start, at } = clock();
      await channel.rpc.failNextIngestAfterEventForTest!();
      await write(channel, MOD, "!hotwords", "abbruch");
      expect(await live(channel)).toMatchObject([{ shown_at: start }]);
      expect(await chatEvents(channel)).toEqual([]);
      expect(await seen(channel)).toEqual(["w:abbruch"]);
      if (restarts) await restart(channel);
      at(10_000);
      await write(channel, MOD, "!hotwords", "abbruch");
      expect(await live(channel)).toMatchObject([{ shown_at: start }]);
      if (!restarts) return;
      expect(await chatEvents(channel)).toEqual([{ message_id: "abbruch" }]);
      at(20_000);
      await write(channel, MOD, "!hotwords", "abbruch");
      expect(await chatEvents(channel)).toHaveLength(1);
    });
  }
});

describe("if the switch cannot be saved", () => {
  it("showing changes nothing and tells nobody", async () => {
    const { channel } = await withWidget();
    const news = await openPage(channel);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await breakSwitching(channel);
    await write(channel, MOD, "!hotwords");
    expect(log.mock.calls.flat()).toEqual([expect.stringMatching(/^widget_chat_tap_failed: /u)]);
    expect(await isShown(channel)).toBe(false);
    expect(await seen(channel)).toEqual([]);
    expect(await news()).toEqual([]);
    expect(await runtimeOf(channel)).toMatchObject({ lastToggleAt: 0 });
    // Nothing of it locks the next one.
    await sql(channel, "DROP TRIGGER abbruch");
    await write(channel, MOD, "!hotwords");
    expect(await isShown(channel)).toBe(true);
  });

  for (const text of ["!hotwords", "!hotwords stop", "!hotwords 1 2 3", "!hotwords weg ja"]) {
    it(`the round goes on after ${text} with what is not saved yet`, async () => {
      const { channel, widget } = await withWidget();
      const { at } = clock();
      await show(channel, widget);
      await write(channel, VIEWER, "ja");
      const news = await openPage(channel);
      const [rows, runtime] = [await live(channel), await runtimeOf(channel)];
      expect(votesOf(runtime.round!)).toEqual({ [VIEWER]: ["ja"] });
      expect(runtime).toMatchObject({ unsavedSince: Date.now() });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      await breakSwitching(channel);
      at(10_000);
      await write(channel, MOD, text);
      expect(await live(channel)).toEqual(rows);
      // `lastSince` is not part of the round: a time that was given out stays given out, saved or not.
      expect({ ...await runtimeOf(channel), lastSince: 0 }).toEqual({ ...runtime, lastSince: 0 });
      expect(await news()).toEqual([]);
      await write(channel, MOD, "nein");
      expect(votesOf((await runtimeOf(channel)).round!)).toEqual({ [VIEWER]: ["ja"], [MOD]: ["nein"] });
    });
  }
});

describe("the alarm", () => {
  for (const [name, addRule] of [["without a rule", null], ["beside a rule that does not match", otherRule],
    ["beside a rule that matches", commandRule]] as const) {
    it(`is planned for the end after showing, and again after hiding, ${name}`, async () => {
      const { channel } = await withWidget({ auto_hide_min: 1 });
      if (addRule) await addRule(channel);
      const { start, at } = clock();
      await planAlarms(channel);
      expect(await alarmAt(channel)).toBeGreaterThan(start + MINUTE);
      await write(channel, MOD, "!hotwords");
      expect(await live(channel)).toMatchObject([{ hide_at: start + MINUTE }]);
      await channel.rpc.drainBackgroundWorkForTest!();
      if (addRule !== commandRule) expect(await alarmAt(channel)).toBe(start + MINUTE);
      else expect(await alarmAt(channel)).toBeLessThanOrEqual(start + MINUTE);
      at(4_000);
      await write(channel, MOD, "!hotwords stop");
      expect(await isShown(channel)).toBe(false);
      if (addRule !== commandRule) expect(await alarmAt(channel)).toBeGreaterThan(start + MINUTE);
    });
  }

  it("hides after the safety limit if there is no time to hide", async () => {
    const { channel } = await withWidget({ auto_hide_min: null });
    const { start } = clock();
    await write(channel, MOD, "!hotwords");
    expect(await live(channel)).toMatchObject([{ hide_at: start + widgetKindInfo("hot_words")!.safetyMs }]);
  });

  it("forgets a command after an hour", async () => {
    const { channel } = await withWidget();
    const { at } = clock();
    await write(channel, MOD, "!hotwords", "alt");
    await write(channel, MOD, "!hotwords stop", "neuer");
    await sql(channel, "UPDATE seen_id SET seen_at = seen_at - 1000 WHERE message_id = 'w:alt'");
    at(60 * MINUTE);
    await planAlarms(channel);
    await runDurableObjectAlarm(env.CHANNEL.getByName(channel.id));
    expect(await seen(channel)).toEqual(["w:neuer"]);
  });
});

it("a message that is no command reads nothing more", async () => {
  const { channel } = await withWidget();
  await write(channel, VIEWER, "vorher");
  // The emotes of 7TV are read once, for the first word that could be one.
  await write(channel, VIEWER, "!hotwords 1");
  await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, { storage }: DurableObjectState) => {
    const exec = vi.spyOn(storage.sql, "exec");
    const tap = (text: string): void => (instance as { tapChatForTest(event: unknown, messageId: string): void }).tapChatForTest(
      { chatter_user_id: MOD, message: { text, fragments: [{ type: "text", text }] } }, "nichts");
    for (const text of ["ja", "toll!", "!hallo", "!hotwords 1", "!hotwords weg 2 3"]) tap(text);
    expect(exec).not.toHaveBeenCalled();
    tap("!hotwords");
    expect(exec).toHaveBeenCalled();
    exec.mockRestore();
  });
});
