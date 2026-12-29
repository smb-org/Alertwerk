import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import type { WidgetRuntime } from "../../src/channel/widgets/chat-tap";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { addChannel, call, manageChannels, sql, type Channel, type Json } from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import { changeWidget, newWidget, openPage, SETTINGS, show, votesOf, withoutReconciliation, withoutWidgetTimer } from "./widget-fixtures";

// What the moderators take out of the chat does not count for Hot Words either.

manageChannels();
withoutReconciliation();

const CHAT = "channel.chat.message";
const DELETED = "channel.chat.message_delete";
const CLEARED = "channel.chat.clear_user_messages";
const SUBSCRIPTIONS = { "sub-chat": CHAT, "sub-deleted": DELETED, "sub-cleared": CLEARED };
const [ANNA, BEN] = [uniqueTwitchId(), uniqueTwitchId()];

interface Round {
  channel: Channel;
  widget: Json;
  /** Times below are in milliseconds since then. */
  shownAt: number;
}

async function running({ isShown = true, answers = "" } = {}): Promise<Round> {
  const channel = await addChannel();
  await withoutWidgetTimer(channel);
  const widget = await changeWidget(channel, await newWidget(channel), { settings: { ...SETTINGS, min_persons: 1 } });
  await channel.rpc.drainBackgroundWorkForTest!();
  await channel.rpc.setEventSubState!({ ids: Object.keys(SUBSCRIPTIONS), enabledTypesById: SUBSCRIPTIONS });
  if (answers) await write({ channel, widget, shownAt: Date.now() }, channel.id, `!hotwords ${answers}`, "befehl", 0);
  else if (isShown) await show(channel, widget);
  return { channel, widget, shownAt: await shownAt(channel) };
}

async function shownAt(channel: Channel): Promise<number> {
  return (await sql(channel, "SELECT shown_at FROM widget_live"))[0]?.shown_at as number | undefined ?? Date.now();
}

let sequence = 0;
/** Delivers a notification the way Twitch does. */
function deliver({ channel, shownAt: start }: Round, type: string, event: Json, at: number, more: Json = {}): Promise<unknown> {
  sequence += 1;
  const { version = "1", eventSub } = more;
  return channel.rpc.ingest!(type, version, `zustellung-${String(sequence)}`, start + at, { broadcaster_user_id: channel.id, ...event },
    { eventSub: { subscriptionId: Object.entries(SUBSCRIPTIONS).find(([, known]) => known === type)![0],
      condition: { broadcaster_user_id: channel.id, user_id: channel.id }, ...eventSub } });
}

const write = (round: Round, person: string, text: string, id: string, at: number): Promise<unknown> =>
  deliver(round, CHAT, { chatter_user_id: person, chatter_user_login: "person", chatter_user_name: "Person", message_id: id,
    message_type: "text", message: { text, fragments: [{ type: "text", text }] }, badges: [], source_broadcaster_user_id: null }, at);
const erase = (round: Round, person: string, id: string, at: number, more: Json = {}): Promise<unknown> =>
  deliver(round, DELETED, { target_user_id: person, message_id: id }, at, more);
const timeOut = (round: Round, person: string, at: number, more: Json = {}): Promise<unknown> =>
  deliver(round, CLEARED, { target_user_id: person }, at, more);

const runtimeOf = ({ channel }: Round): Promise<WidgetRuntime> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) =>
    structuredClone((instance as { widgetContext(): WidgetContext }).widgetContext().runtime));
/** The words that each person counts for. */
const votes = async (round: Round): Promise<Json> => votesOf((await runtimeOf(round)).round!);
const words = async (round: Round): Promise<Json> =>
  Object.fromEntries(Object.entries((await runtimeOf(round)).round!.words).map(([key, { n }]) => [key, n]));

/** Everything in the database, and whether a statement was more than a question. */
const tables = ({ channel }: Round): Promise<Json> => runInDurableObject(env.CHANNEL.getByName(channel.id),
  (_instance: unknown, { storage: { sql: db } }: DurableObjectState) => Object.fromEntries(db.exec<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray()
    .map(({ name }) => [name, db.exec(`SELECT * FROM "${name}"`).toArray()])));

describe("a deleted message", () => {
  it("takes back the vote that it was counted for, and the word with its last one", async () => {
    const round = await running();
    await write(round, ANNA, "ja", "a1", 1);
    await write(round, BEN, "ja", "b1", 2);
    await write(round, ANNA, "nein", "a2", 3);
    expect(await erase(round, ANNA, "a1", 10)).toBe("silent");
    expect(await words(round)).toEqual({ ja: 1, nein: 1 });
    expect(await votes(round)).toEqual({ [ANNA]: ["nein"], [BEN]: ["ja"] });
    await erase(round, ANNA, "a2", 11);
    expect(await words(round)).toEqual({ ja: 1 });
    expect(await votes(round)).toEqual({ [BEN]: ["ja"] });
  });

  it("is the first one with the word: a later one was not counted", async () => {
    const round = await running();
    await write(round, ANNA, "ja", "a1", 1);
    await write(round, ANNA, "ja", "a2", 2);
    await erase(round, ANNA, "a2", 10);
    expect(await words(round)).toEqual({ ja: 1 });
    await erase(round, ANNA, "a1", 11);
    expect(await words(round)).toEqual({});
    await write(round, ANNA, "ja", "a3", 12);
    expect(await words(round)).toEqual({ ja: 1 });
  });

  it("does not count if it arrives after its deletion, nor if it is delivered again", async () => {
    const round = await running();
    await erase(round, ANNA, "a1", 10);
    await write(round, ANNA, "ja", "a1", 1);
    expect(await words(round)).toEqual({});
    await write(round, ANNA, "ja", "a2", 2);
    await erase(round, ANNA, "a2", 11);
    await write(round, ANNA, "ja", "a2", 2);
    expect(await words(round)).toEqual({});
  });

  it("loses its vote after a restart, too", async () => {
    const round = await running();
    await write(round, ANNA, "ja", "a1", 1);
    await sql(round.channel, "UPDATE widget_live SET data = ?", JSON.stringify((await runtimeOf(round)).round));
    await evictDurableObject(env.CHANNEL.getByName(round.channel.id));
    await erase(round, ANNA, "a1", 10);
    expect(await words(round)).toEqual({});
  });

  it("changes nothing for another person or without its fields", async () => {
    const round = await running();
    await write(round, ANNA, "ja", "a1", 1);
    await erase(round, BEN, "a1", 10);
    for (const event of [{ target_user_id: ANNA }, { message_id: "a1" }, { target_user_id: null, message_id: 7 }]) {
      expect(await deliver(round, DELETED, event, 11)).toBe("silent");
    }
    expect(await votes(round)).toEqual({ [ANNA]: ["ja"] });
  });
});

describe("a timeout or a ban", () => {
  it("takes back everything of the person, who can take part again afterwards", async () => {
    const round = await running();
    await write(round, ANNA, "ja", "a1", 1);
    await write(round, ANNA, "nein", "a2", 2);
    await write(round, BEN, "ja", "b1", 3);
    expect(await timeOut(round, ANNA, 10)).toBe("silent");
    expect(await words(round)).toEqual({ ja: 1 });
    expect(await votes(round)).toEqual({ [BEN]: ["ja"] });
    await write(round, ANNA, "ja", "a3", 20);
    expect(await words(round)).toEqual({ ja: 2 });
  });

  it("takes back nothing newer if it is delivered again, or an older one comes late", async () => {
    const round = await running();
    await timeOut(round, ANNA, 10);
    await write(round, ANNA, "ja", "a1", 20);
    await timeOut(round, ANNA, 10);
    await timeOut(round, ANNA, 5);
    expect(await votes(round)).toEqual({ [ANNA]: ["ja"] });
    await timeOut(round, ANNA, 30);
    expect(await votes(round)).toEqual({});
  });

  it("keeps out what the person wrote before it and what comes late", async () => {
    const round = await running();
    await timeOut(round, ANNA, 10);
    await write(round, ANNA, "vorher", "a1", 9);
    await write(round, ANNA, "gleichzeitig", "a2", 10);
    await write(round, BEN, "vorher", "b1", 9);
    await write(round, ANNA, "danach", "a3", 11);
    expect(await words(round)).toEqual({ vorher: 1, danach: 1 });
  });

  it("takes back everything if the first word of it comes after the person writes again: votes have no time", async () => {
    const round = await running();
    await write(round, ANNA, "vorher", "a1", 1);
    await write(round, ANNA, "danach", "a2", 20);
    await timeOut(round, ANNA, 10);
    expect(await votes(round)).toEqual({});
    await write(round, ANNA, "danach", "a3", 21);
    expect(await words(round)).toEqual({ danach: 1 });
  });

  it("leaves the answers of a round with answers", async () => {
    const round = await running({ answers: "1 2" });
    await write(round, ANNA, "2", "a1", 1);
    expect(await words(round)).toEqual({ 1: 0, 2: 1 });
    await timeOut(round, ANNA, 10);
    expect(await words(round)).toEqual({ 1: 0, 2: 0 });
  });
});

describe("a notification of removed messages", () => {
  for (const [what, run] of [["deleted", (round: Round, at: number, more?: Json) => erase(round, ANNA, "a1", at, more)],
    ["cleared", (round: Round, at: number, more?: Json) => timeOut(round, ANNA, at, more)]] as const) {
    it(`is only taken from the own subscription (${what})`, async () => {
      const round = await running();
      const { channel } = round;
      await write(round, ANNA, "ja", "a1", 1);
      expect(await run(round, 10, { version: "2" })).toBe("invalid_input");
      expect(await run(round, 10, { eventSub: { subscriptionId: "fremd" } })).toBe("unsubscribed");
      expect(await run(round, 10, { eventSub: { condition: { broadcaster_user_id: channel.id, user_id: BEN } } })).toBe("unsubscribed");
      const type = what === "deleted" ? DELETED : CLEARED;
      expect(await deliver(round, type, { broadcaster_user_id: BEN, target_user_id: ANNA, message_id: "a1" }, 10)).toBe("unsubscribed");
      const event = { broadcaster_user_id: channel.id, target_user_id: ANNA, message_id: "a1" };
      expect(await channel.rpc.ingest!(type, "1", "ohne-abo", round.shownAt + 10, event)).toBe("invalid_input");
      expect(await words(round)).toEqual({ ja: 1 });
      await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('admin', '{\"suspended\":true}')");
      expect(await run(round, 10)).toBe("suspended");
    });

    it(`from before the round does not count (${what})`, async () => {
      const round = await running();
      await write(round, ANNA, "ja", "a1", 0);
      await run(round, -1);
      expect(await words(round)).toEqual({ ja: 1 });
      expect(await runtimeOf(round)).toMatchObject({ deletedMessages: new Set(), timeouts: new Map() });
      await run(round, 0);
      expect(await words(round)).toEqual({});
    });

    it(`writes nothing, neither without a round nor by itself in one (${what})`, async () => {
      for (const isShown of [false, true]) {
        const round = await running({ isShown });
        const before = await tables(round);
        expect(await run(round, 10)).toBe("silent");
        expect(await tables(round)).toEqual(before);
        expect(await runtimeOf(round)).toMatchObject({ isUnsent: false, unsavedSince: null });
        if (!isShown) expect(await runtimeOf(round)).toMatchObject({ round: null, deletedMessages: new Set(), timeouts: new Map() });
      }
    });

    it(`does not fail if the widgets do (${what})`, async () => {
      const round = await running();
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      await sql(round.channel, "ALTER TABLE widget_live RENAME TO widget_weg");
      expect(await run(round, 10)).toBe("silent");
      await sql(round.channel, "ALTER TABLE widget_weg RENAME TO widget_live");
      expect(log.mock.calls.map(([text]) => String(text))).toEqual([expect.stringMatching(/^widget_moderation_failed: \w+$/u)]);
    });
  }

  it("reaches the pages and the database by the timer", async () => {
    const round = await running();
    const { channel, widget } = round;
    const news = await openPage(channel);
    await channel.rpc.setWidgetTimingForTest!({ sendMs: 1, saveMs: 1 });
    await write(round, ANNA, "ja", "a1", 1);
    await write(round, BEN, "nein", "b1", 2);
    await erase(round, ANNA, "a1", 10);
    const seen: Json[] = [];
    await vi.waitFor(async () => {
      seen.push(...await news());
      expect(seen.at(-1)).toEqual({ t: "widget_data", id: widget.id, data: { persons: 1, rows: [{ label: "nein", emote_id: null, n: 1 }] } });
    });
    await vi.waitFor(async () => {
      const [row] = await sql(channel, "SELECT data FROM widget_live");
      expect(Object.keys((JSON.parse(row!.data as string) as Json).words)).toEqual(["nein"]);
    });
  });

  it("is remembered for this round only, and the latest 200 of each kind", async () => {
    const round = await running();
    for (let index = 0; index < 201; index += 1) {
      await erase(round, ANNA, `n${String(index)}`, 10);
      await timeOut(round, `person-${String(index)}`, 10);
    }
    // Once more: that is the latest one now.
    await timeOut(round, "person-1", 11);
    await timeOut(round, "person-201", 10);
    const { deletedMessages, timeouts } = await runtimeOf(round);
    expect([deletedMessages.size, deletedMessages.has("n0"), deletedMessages.has("n1")]).toEqual([200, false, true]);
    expect([timeouts.size, timeouts.get("person-1"), timeouts.has("person-2"), timeouts.has("person-3")])
      .toEqual([200, round.shownAt + 11, false, true]);

    await call(round.channel, "POST", `/widgets/${String(round.widget.id)}/hide`);
    await show(round.channel, round.widget);
    expect(await runtimeOf(round)).toMatchObject({ deletedMessages: new Set(), timeouts: new Map() });
  });
});
