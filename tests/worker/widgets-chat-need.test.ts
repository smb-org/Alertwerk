import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { DirectoryObject } from "../../src/directory";
import { addOverlay } from "./overlays-fixtures";
import { addChannel, call, chat, check, directory, identity, lastSeq, manageChannels, newRule, remove, send, sql, type Channel,
  type Json } from "./restore-fixtures";
import {
  exported, exportOf, importInto, LOCAL_CHAT, newWidget, PLACE, placeWidget, putWidgetInScene, stored, widgets
} from "./widget-fixtures";

// A widget that reads the chat needs the subscription and the slot of the channel, as a rule for chat does.

manageChannels();

const CHAT = "channel.chat.message";
/** That a message was deleted, or all of a person: only a widget has a use for it. */
const REMOVED = ["channel.chat.message_delete", "channel.chat.clear_user_messages"];
const NOTHING = { widget: [], widget_place: [], widget_live: [] };

const chatRule = (channel: Channel): Promise<Json> =>
  newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }], { name: "Gruß", event_type: CHAT, cooldown_s: 5 });
const create = (channel: Channel, body: Json = {}): Promise<Response> =>
  send(channel, "POST", "/widgets", { kind: "hot_words", name: "Wörter", ...body });
const kv = async (channel: Channel, key: string): Promise<string | null> =>
  ((await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value ?? null) as string | null;
const revision = async (channel: Channel): Promise<number> => Number(await kv(channel, "chat_rule_revision") ?? 0);
const entries = async (channel: Channel): Promise<number> =>
  (await sql(channel, "SELECT COUNT(*) AS n FROM change_entry"))[0]!.n as number;
const slot = async (channel: Channel): Promise<{ committed: boolean; reserved: boolean }> =>
  ({ committed: await directory().chatSlotCommitted(channel.id), reserved: await directory().chatSlotReserved(channel.id) });

async function readsChat(channel: Channel): Promise<boolean> {
  const [types, state] = [await channel.rpc.eventSubTypes!() as string[], await channel.rpc.chatRuleState!() as Json];
  expect(state.enabled).toBe(types.includes(CHAT));
  return types.includes(CHAT);
}

/** Forgets the planned reconciliation, so that the next one shows. */
const settled = (channel: Channel): Promise<Json[]> =>
  sql(channel, "UPDATE kv SET value = 'null' WHERE key = 'eventsub_reconcile_retry'");
async function isReconciling(channel: Channel): Promise<boolean> {
  await channel.rpc.drainBackgroundWorkForTest!();
  return (await kv(channel, "eventsub_reconcile_retry") ?? "null") !== "null";
}

/** Runs one change and tells what it did to the need for chat. */
async function effectOf(channel: Channel, change: () => Promise<unknown>): Promise<{ chat: boolean; raised: number; reconciles: boolean }> {
  await channel.rpc.drainBackgroundWorkForTest!();
  await settled(channel);
  const before = await revision(channel);
  await change();
  return { chat: await readsChat(channel), raised: await revision(channel) - before, reconciles: await isReconciling(channel) };
}
const GAINED = { chat: true, raised: 1, reconciles: true };
const LOST = { chat: false, raised: 1, reconciles: true };
const KEPT = { chat: true, raised: 0, reconciles: false };
/** The chat was and is read, but the subscriptions for removed messages come or go. */
const RESUBSCRIBED = { chat: true, raised: 0, reconciles: true };

/** So many other channels hold a slot. */
async function occupy(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    expect(await directory().syncChatSlot((await addChannel()).id, true, 1)).toBe(true);
  }
}

async function importWidgets(channel: Channel, ...list: Json[]): Promise<number> {
  const { status, body } = await importInto(channel, { ...await exportOf(channel), widgets: list });
  expect(status, JSON.stringify(body)).toBe(200);
  return lastSeq(channel);
}

async function restore(channel: Channel, seq: number, more: Json = {}): Promise<void> {
  const plan = await check(channel, [seq], more);
  expect(plan.applicable, JSON.stringify(plan)).toBe(true);
  await call(channel, "POST", "/changes/restore", { seqs: [seq], ...more, plan_id: plan.plan_id });
}

describe("before migration 18", () => {
  it("starts an empty channel through every migration", async () => {
    const channel = await addChannel();
    expect(await kv(channel, "schema_version")).toBe("22");
    expect(await readsChat(channel)).toBe(false);
    expect(await readsChat((await newWidget(channel), channel))).toBe(true);
  });

  it("does not ask for a table that is not there, and does not remember the answer", async () => {
    const channel = await addChannel();
    await channel.rpc.prepareSchema16ForTest!();
    expect(await sql(channel, "SELECT name FROM sqlite_master WHERE name = 'widget'")).toEqual([]);
    expect(await channel.rpc.eventSubTypes!()).not.toContain(CHAT);

    await channel.rpc.runMigrationsForTest!(false);
    expect(await readsChat(channel)).toBe(false);
    await newWidget(channel);
    expect(await readsChat(channel)).toBe(true);
  });

  it("goes by the stored version, whatever it remembers", async () => {
    const channel = await addChannel();
    await newWidget(channel);
    // One turn, so that nothing else drops what the object remembers.
    expect(await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, state: DurableObjectState) => {
      const object = instance as { invalidateRuleCache(): void; eventSubTypes(): string[] };
      const answers: boolean[] = [];
      object.invalidateRuleCache();
      for (const version of ["17", "18", "17", "18"]) {
        state.storage.sql.exec("UPDATE kv SET value = ? WHERE key = 'schema_version'", version);
        answers.push(object.eventSubTypes().includes(CHAT));
      }
      return answers;
    })).toEqual([false, true, false, true]);
  });
});

describe("need for chat", () => {
  it("comes with the widget and goes with it", async () => {
    const channel = await addChannel();
    expect(await readsChat(channel)).toBe(false);
    expect(await effectOf(channel, () => newWidget(channel))).toEqual(GAINED);
    expect(await slot(channel)).toEqual({ committed: true, reserved: false });
    const [widget] = await widgets(channel);
    expect(await effectOf(channel, () => remove(channel, "/widgets", widget!))).toEqual(LOST);
  });

  it("does not change when the widget is only changed, shown or hidden", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const path = `/widgets/${String(widget.id)}`;
    expect(await effectOf(channel, () => call(channel, "PUT", path, { name: "Neu", ...identity(widget) }))).toEqual(KEPT);
    const [named] = await widgets(channel);
    await placeWidget(channel, named!, "main", PLACE);
    expect(await effectOf(channel, async () => {
      expect(await putWidgetInScene(channel, named!, "main", { content: { from: named!.content_print, name: "Neuer" } })).toEqual({ status: 204, body: null });
    })).toEqual(KEPT);
    await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);
    expect(await effectOf(channel, () => call(channel, "POST", `${path}/show`))).toEqual(KEPT);
    expect(await effectOf(channel, () => call(channel, "POST", `${path}/hide`))).toEqual(KEPT);
  });

  it("does not change when the widget is added to a scene and shown if it can be", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const scene = await addOverlay(channel.id, { name: "IRL" });
    const add = async (): Promise<unknown> => putWidgetInScene(channel, widget, scene.key, { placed: true, shown: "auto" });
    // The slot for the chat is lost between loading the page and saving.
    await channel.rpc.setEventSubSyncStatus!({ status: "failed", chatSlotMissing: true });
    expect(await effectOf(channel, async () => {
      expect(await add()).toEqual({ status: 200,
        body: { not_shown: [{ id: widget.id, record_id: widget.record_id, reason: "chat_unavailable" }] } });
    })).toEqual(KEPT);
    await putWidgetInScene(channel, widget, scene.key, { placed: false });
    await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);
    expect(await effectOf(channel, async () => {
      expect(await add()).toEqual({ status: 200, body: { not_shown: [] } });
    })).toEqual(KEPT);
    expect((await widgets(channel))[0]!.shown_in).toEqual([scene.key]);
  });

  it("stays while a rule or a widget is left", async () => {
    const channel = await addChannel();
    const rule = await chatRule(channel);
    expect(await effectOf(channel, () => newWidget(channel))).toEqual(RESUBSCRIBED);
    expect(await effectOf(channel, () => remove(channel, "/rules", rule))).toEqual(KEPT);
    expect(await slot(channel)).toMatchObject({ committed: true });

    const again = await chatRule(channel);
    const [widget] = await widgets(channel);
    expect(await effectOf(channel, () => remove(channel, "/widgets", widget!))).toEqual(RESUBSCRIBED);
    expect(await effectOf(channel, () => remove(channel, "/rules", again))).toEqual(LOST);
  });

  it("includes removed messages only for a widget", async () => {
    const channel = await addChannel();
    const removed = async (): Promise<string[]> =>
      (await channel.rpc.eventSubTypes!() as string[]).filter((type) => REMOVED.includes(type));
    expect(await removed()).toEqual([]);
    await chatRule(channel);
    expect(await removed()).toEqual([]);
    const widget = await newWidget(channel);
    expect(await removed()).toEqual(REMOVED);
    await remove(channel, "/widgets", widget);
    expect(await removed()).toEqual([]);
    expect(await readsChat(channel)).toBe(true);
  });

  it("follows an import and taking it back", async () => {
    const channel = await addChannel();
    let seq = 0;
    expect(await effectOf(channel, async () => { seq = await importWidgets(channel, exported()); })).toEqual(GAINED);
    expect(await effectOf(channel, () => restore(channel, seq, { remove_imported: [{ seq }] }))).toEqual(LOST);
    expect(await widgets(channel)).toEqual([]);
  });

  it("follows an import that removes the widget, and taking that back", async () => {
    const channel = await addChannel();
    await newWidget(channel);
    let seq = 0;
    expect(await effectOf(channel, async () => { seq = await importWidgets(channel); })).toEqual(LOST);
    expect(await effectOf(channel, () => restore(channel, seq))).toEqual(GAINED);
    expect(await widgets(channel)).toHaveLength(1);
  });

  it("follows the restore of a deleted widget", async () => {
    const channel = await addChannel();
    const seq = await remove(channel, "/widgets", await newWidget(channel));
    expect(await effectOf(channel, () => restore(channel, seq))).toEqual(GAINED);
  });

  it("is the same after an import that was refused in its transaction", async () => {
    const channel = await addChannel();
    const file = { ...await exportOf(channel), widgets: [exported()] };
    // Fails only after the widget itself is written.
    await sql(channel, "CREATE TRIGGER refuse BEFORE INSERT ON widget_place BEGIN SELECT RAISE(ABORT, 'refused'); END");
    const before = await revision(channel);
    const outcome = await runInDurableObject(env.CHANNEL.getByName(channel.id), async (instance: unknown) => {
      const object = instance as { invalidateRuleCache(): void; importConfig(...args: unknown[]): Promise<{ status: number }> };
      object.invalidateRuleCache();
      try { return (await object.importConfig(file, true, { kind: "admin_token", id: null, login: null, role: null })).status; }
      catch { return "thrown"; }
    });
    expect(outcome).toBe("thrown");
    expect(await stored(channel)).toEqual(NOTHING);
    expect([await readsChat(channel), await revision(channel)]).toEqual([false, before]);
  });
});

describe("a widget from before there were subscriptions for removed messages", () => {
  const MARK = "eventsub_widget_moderation_planned";
  const restart = (channel: Channel): Promise<void> => evictDurableObject(env.CHANNEL.getByName(channel.id));
  /** Its subscriptions were last reconciled by the version before. */
  async function withOldWidget(): Promise<Channel> {
    const channel = await addChannel();
    await newWidget(channel);
    await channel.rpc.drainBackgroundWorkForTest!();
    await settled(channel);
    // A new channel has another reason to reconcile at its next start, from migration 10.
    await sql(channel, "DELETE FROM kv WHERE key = ? OR key LIKE 'migration10_%'", MARK);
    return channel;
  }
  const outcome = async (channel: Channel): Promise<{ reconciles: boolean; isMarked: boolean }> =>
    ({ reconciles: await isReconciling(channel), isMarked: await kv(channel, MARK) === "true" });

  it("has them reconciled at the next start, and only once", async () => {
    const channel = await withOldWidget();
    await restart(channel);
    expect(await outcome(channel)).toEqual({ reconciles: true, isMarked: true });
    await settled(channel);
    await restart(channel);
    expect(await outcome(channel)).toEqual({ reconciles: false, isMarked: true });
  });

  it("leaves an attempt that is planned already as it is", async () => {
    const channel = await withOldWidget();
    await channel.rpc.setEventSubRetryForTest!(5, 60_000);
    const planned = await kv(channel, "eventsub_reconcile_retry");
    await restart(channel);
    expect(await kv(channel, "eventsub_reconcile_retry")).toBe(planned);
    expect(await outcome(channel)).toEqual({ reconciles: true, isMarked: true });
  });

  it("is none that was created since: that was reconciled with them", async () => {
    const channel = await addChannel();
    await newWidget(channel);
    await channel.rpc.drainBackgroundWorkForTest!();
    await settled(channel);
    await sql(channel, "DELETE FROM kv WHERE key LIKE 'migration10_%'");
    await restart(channel);
    expect(await outcome(channel)).toEqual({ reconciles: false, isMarked: true });
  });

  for (const [what, change] of [
    ["without a widget", async (channel) => { await sql(channel, "DELETE FROM widget_place"); await sql(channel, "DELETE FROM widget"); }],
    ["that is suspended", (channel) => sql(channel,
      "INSERT OR REPLACE INTO kv (key, value) VALUES ('admin', '{\"suspended\":true}')")],
    ["that is not authorized", (channel) => sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('channel_active', 'false')")]
  ] as Array<[string, (channel: Channel) => Promise<unknown>]>) {
    it(`is not looked after in a channel ${what}`, async () => {
      const channel = await withOldWidget();
      await change(channel);
      await restart(channel);
      expect(await outcome(channel)).toEqual({ reconciles: false, isMarked: false });
    });
  }
});

describe("slot for chat", () => {
  /** Refused, and nothing is left of it. */
  async function expectRefused(channel: Channel, response: Response): Promise<void> {
    expect([response.status, await response.json()]).toEqual([409, { error: "chat_capacity" }]);
    expect(await stored(channel)).toEqual(NOTHING);
    expect(await entries(channel)).toBe(0);
    expect(await readsChat(channel)).toBe(false);
    expect(await slot(channel)).toEqual({ committed: false, reserved: false });
  }

  it("refuses a widget when two other channels have both", async () => {
    const channel = await addChannel();
    await occupy(2);
    await expectRefused(channel, await create(channel));
  });

  it("refuses it, too, when the last one goes while the widget is created", async () => {
    const [channel, other] = [await addChannel(), await addChannel()];
    await occupy(1);
    const reserve = DirectoryObject.prototype.reserveChatSlot;
    vi.spyOn(DirectoryObject.prototype, "reserveChatSlot").mockImplementationOnce(function (this: DirectoryObject, ...args) {
      expect(this.chatSlotState(channel.id)).toBe("available");
      expect(this.syncChatSlot(other.id, true, 1)).toBe(true);
      return reserve.apply(this, args);
    });
    await expectRefused(channel, await create(channel));
  });

  it("gives the last one to exactly one of two channels that ask at once", async () => {
    const both = [await addChannel(), await addChannel()];
    await occupy(1);
    const responses = await Promise.all(both.map((channel) => create(channel)));
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const winner = responses.findIndex((response) => response.status === 201);
    expect(await slot(both[winner]!)).toEqual({ committed: true, reserved: false });
    expect(await widgets(both[winner]!)).toHaveLength(1);
    await expectRefused(both[1 - winner]!, responses[1 - winner]!);
  });

  it("creates one of two in the same channel, which keeps the slot", async () => {
    const channel = await addChannel();
    await occupy(1);
    const responses = await Promise.all([create(channel, { name: "Eins" }), create(channel, { name: "Zwei" })]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await responses.find((response) => response.status === 409)!.json()).toEqual({ error: "widget_kind_taken" });
    expect(await widgets(channel)).toHaveLength(1);
    expect(await slot(channel)).toEqual({ committed: true, reserved: false });
  });

  it("creates it when the channel already reads the chat for a rule", async () => {
    const channel = await addChannel();
    await chatRule(channel);
    await occupy(1);
    expect(await directory().chatSlotState((await addChannel()).id)).toBe("full");
    expect((await create(channel)).status).toBe(201);
    expect(await slot(channel)).toEqual({ committed: true, reserved: false });
  });

  it("gives the slot back when the widget is refused for another reason", async () => {
    const channel = await addChannel();
    for (const [body, error] of [[{ name: "" }, "validation_failed"], [{ farbe: 1 }, "validation_failed"]] as const) {
      const response = await create(channel, body);
      expect([response.status, ((await response.json()) as Json).error]).toEqual([400, error]);
      expect(await slot(channel)).toEqual({ committed: false, reserved: false });
    }
    expect(await stored(channel)).toEqual(NOTHING);
  });

  it("asks nobody for a kind that does not exist", async () => {
    const channel = await addChannel();
    await occupy(2);
    const response = await create(channel, { kind: "uhr" });
    expect([response.status, await response.json()]).toEqual([400, { error: "widget_kind_unknown" }]);
  });

  it("creates nothing while the directory does not answer", async () => {
    const channel = await addChannel();
    vi.spyOn(DirectoryObject.prototype, "reserveChatSlot").mockImplementationOnce(() => { throw new Error("abgebrochen"); });
    const response = await create(channel);
    expect([response.status, await response.json()]).toEqual([503, { error: "authorization_unavailable" }]);
    expect(await stored(channel)).toEqual(NOTHING);
  });

  it("gives the slot back when the directory fails after it has reserved it", async () => {
    const channel = await addChannel();
    const reserve = DirectoryObject.prototype.reserveChatSlot;
    let wasReserved = false;
    vi.spyOn(DirectoryObject.prototype, "reserveChatSlot").mockImplementationOnce(function (this: DirectoryObject, ...args) {
      wasReserved = reserve.apply(this, args);
      throw new Error("abgebrochen");
    });
    const response = await create(channel);
    expect(wasReserved).toBe(true);
    expect([response.status, await response.json()]).toEqual([503, { error: "authorization_unavailable" }]);
    expect(await stored(channel)).toEqual(NOTHING);
    expect(await slot(channel)).toEqual({ committed: false, reserved: false });
  });

  it("creates it without a slot in a channel that is invited, but not active", async () => {
    const channel = await addChannel("invited");
    await occupy(2);
    const response = await create(channel);
    expect([response.status, await response.json()]).toMatchObject([201, { chat: "unauthorized" }]);
    expect(await widgets(channel)).toHaveLength(1);
    expect(await slot(channel)).toEqual({ committed: false, reserved: false });
  });

  it("keeps the widget when the slot cannot be confirmed afterwards, and leaves the rest to the reconciliation", async () => {
    const channel = await addChannel();
    vi.spyOn(DirectoryObject.prototype, "commitChatSlotReservation").mockImplementationOnce(() => { throw new Error("abgebrochen"); });
    expect(await effectOf(channel, async () => { expect((await create(channel)).status).toBe(201); })).toEqual(GAINED);
    expect(await slot(channel)).toEqual({ committed: false, reserved: false });
  });
});
