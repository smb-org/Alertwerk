import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { describe, expect, it, vi } from "vitest";
import type { WidgetContext } from "../../src/channel/widgets/context";
import { serverKind } from "../../src/channel/widgets/kinds";
import {
  clearWidgetLive, hideDueWidgets, hideWidget, nextWidgetDueAt, readWidgetLive, showWidget, writeWidgetLiveData
} from "../../src/channel/widgets/live";
import { ChannelObject } from "../../src/channel";
import { deleteWidget, listWidgets } from "../../src/channel/widgets/store";
import { DEFAULT_WIDGET_PLACE, widgetKindInfo } from "../../src/shared/widgets";
import { testActor } from "./actor";
import { widgetInFirstScene } from "./first-scene";
import {
  addChannel, addManager, call, identity, manageChannels, newAlert, newRule, openOverlay, person, play, send, sql,
  type Channel, type Json
} from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";
import {
  LOCAL_CHAT, unplace, withoutReconciliation, placeWidget
} from "./widget-fixtures";

manageChannels();
withoutReconciliation();

const NOW = Date.UTC(2026, 11, 28);
const HOT_WORDS = widgetKindInfo("hot_words")!;
const FAILED = { ok: false };

/** Runs `check` with the context the routes get. */
const within = <T>(channel: Channel, check: (ctx: WidgetContext, state: DurableObjectState) => T | Promise<T>): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, state: DurableObjectState) =>
    check((instance as { widgetContext(): WidgetContext }).widgetContext(), state));

const newWidget = async (channel: Channel): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "hot_words", name: "Wörter" }));
const live = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_live ORDER BY widget_id");
const history = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM change_entry ORDER BY seq");
const alarmAt = (channel: Channel): Promise<number | null> => channel.rpc.getAlarmForTest!() as Promise<number | null>;
const hideAt = (channel: Channel, at: number): Promise<Json[]> => sql(channel, "UPDATE widget_live SET hide_at = ?", at);

/** The channel plans its alarms again, as outside of tests. */
async function planAlarms(channel: Channel): Promise<void> {
  await channel.rpc.suppressAlarmsForTest!(false);
  await channel.rpc.nextWakeForTest!(Date.now());
}

async function alarm(channel: Channel): Promise<void> {
  await runDurableObjectAlarm(env.CHANNEL.getByName(channel.id));
  await channel.rpc.drainBackgroundWorkForTest!();
}

describe("showing and hiding", () => {
  it("begins with the time and the data of the kind, and anew only after hiding", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await sql(channel, "UPDATE widget SET settings = '{\"v\":1,\"entries\":5}'");
    const hideAfterMs = vi.spyOn(HOT_WORDS, "hideAfterMs").mockReturnValue(5_000);
    const start = vi.spyOn(serverKind("hot_words"), "start").mockReturnValueOnce({ round: 1 }).mockReturnValueOnce(null);
    await within(channel, (ctx) => {
      expect(showWidget(ctx, id as number, NOW)).toEqual({ ok: true });
      expect(ctx.sql.exec("SELECT * FROM widget_live").toArray())
        .toEqual([{ widget_id: id, shown_at: NOW, hide_at: NOW + 5_000, saved_at: NOW, data: '{"round":1}' }]);
      expect(readWidgetLive(ctx, id as number)).toEqual({ shown_at: NOW, hide_at: NOW + 5_000, data: { round: 1 } });
      // The version of the settings is nothing a kind gets to see.
      expect(hideAfterMs).toHaveBeenCalledWith({ entries: 5 });
      expect(start).toHaveBeenCalledWith({ entries: 5 });

      expect(showWidget(ctx, id as number, NOW + 500)).toEqual({ ok: true });
      expect(readWidgetLive(ctx, id as number)).toEqual({ shown_at: NOW, hide_at: NOW + 5_000, data: { round: 1 } });
      expect(start).toHaveBeenCalledTimes(1);

      hideWidget(ctx, id as number);
      expect(showWidget(ctx, id as number, NOW + 1_000)).toEqual({ ok: true });
      expect(ctx.sql.exec("SELECT * FROM widget_live").toArray())
        .toEqual([{ widget_id: id, shown_at: NOW + 1_000, hide_at: NOW + 6_000, saved_at: NOW + 1_000, data: null }]);
      expect(readWidgetLive(ctx, id as number)).toEqual({ shown_at: NOW + 1_000, hide_at: NOW + 6_000, data: null });
    });
  });

  it("hides at the safety limit of hot_words, and stores nothing for a kind that begins without data", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    vi.spyOn(serverKind("hot_words"), "start").mockReturnValue(null);
    await within(channel, (ctx) => {
      showWidget(ctx, id as number, NOW);
      expect(readWidgetLive(ctx, id as number)).toEqual({ shown_at: NOW, hide_at: NOW + HOT_WORDS.safetyMs, data: null });
      expect(listWidgets(ctx)[0]!.live).toEqual({ shown_at: NOW, hide_at: NOW + HOT_WORDS.safetyMs, notice: null });
    });
  });

  it("hiding removes the widget from the live ones, and does nothing for one that is not shown", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await within(channel, (ctx) => {
      hideWidget(ctx, id as number);
      showWidget(ctx, id as number, NOW);
      hideWidget(ctx, 99);
      expect(readWidgetLive(ctx, id as number)).not.toBeNull();
      hideWidget(ctx, id as number);
      expect(readWidgetLive(ctx, id as number)).toBeNull();
      hideWidget(ctx, id as number);
      expect(listWidgets(ctx)).toMatchObject([{ id, live: null }]);
    });
  });

  it("does not show a widget without a place in main", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await unplace(channel, widget);
    const refused = await send(channel, "POST", `/widgets/${String(widget.id)}/show`);
    expect([refused.status, await refused.json()]).toEqual([409, { error: "widget_not_placed" }]);
    expect(await live(channel)).toEqual([]);
    await placeWidget(channel, widget, "main", DEFAULT_WIDGET_PLACE);
    await call(channel, "POST", `/widgets/${String(widget.id)}/show`);
    expect(await live(channel)).toHaveLength(1);
  });

  it("refuses a widget that is missing or of an unknown kind", async () => {
    const channel = await addChannel();
    await sql(channel, "INSERT INTO widget (id, record_id, kind, name, settings, updated_at) VALUES (7, 'r', 'fixture', 'Neu', '{\"v\":1}', 1)");
    await within(channel, (ctx) => {
      expect(showWidget(ctx, 99, NOW)).toEqual({ ...FAILED, error: "widget_not_found", status: 404 });
      expect(showWidget(ctx, 7, NOW)).toEqual({ ...FAILED, error: "widget_kind_unknown", status: 400 });
    });
    expect(await live(channel)).toEqual([]);
  });

  it("writes no entry in the history and leaves the widget as it is", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    const state = () => Promise.all([history(channel), sql(channel, "SELECT * FROM change_element"), sql(channel, "SELECT * FROM widget"),
      sql(channel, "SELECT * FROM widget_place")]);
    const before = await state();
    await call(channel, "POST", `/widgets/${String(widget.id)}/show`);
    expect(await live(channel)).toHaveLength(1);
    expect(await state()).toEqual(before);
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    expect(await live(channel)).toEqual([]);
    expect(await state()).toEqual(before);
  });

  it("saves the data of a shown widget only", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await within(channel, (ctx) => {
      writeWidgetLiveData(ctx, id as number, NOW, { votes: 1 }, NOW);
      expect(ctx.sql.exec("SELECT * FROM widget_live").toArray()).toEqual([]);
      showWidget(ctx, id as number, NOW);
      writeWidgetLiveData(ctx, id as number, NOW, { votes: 2 }, NOW + 10);
      expect(ctx.sql.exec("SELECT shown_at, hide_at, saved_at, data FROM widget_live").toArray()).toEqual([
        { shown_at: NOW, hide_at: NOW + HOT_WORDS.safetyMs, saved_at: NOW + 10, data: '{"votes":2}' }]);
      expect(readWidgetLive(ctx, id as number)?.data).toEqual({ votes: 2 });
    });
  });

  it("shows the notice that the kind reads from the data, and nothing else of it", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    vi.spyOn(serverKind("hot_words"), "read").mockImplementation((stored) => stored);
    const notice = vi.spyOn(serverKind("hot_words"), "notice").mockReturnValue("word_limit");
    await within(channel, (ctx) => {
      expect(listWidgets(ctx)[0]!.live).toBeNull();
      expect(notice).not.toHaveBeenCalled();
      showWidget(ctx, id as number, NOW);
      writeWidgetLiveData(ctx, id as number, NOW, { secret: 1 }, NOW);
      expect(listWidgets(ctx)[0]!.live).toEqual({ shown_at: NOW, hide_at: NOW + HOT_WORDS.safetyMs, notice: "word_limit" });
      expect(notice).toHaveBeenCalledWith({ secret: 1 });
    });
  });
});

describe("hiding by itself", () => {
  /** Shown widgets with the ids 1, 2, 3 … that hide at these times. */
  function insertShown(ctx: WidgetContext, ...times: number[]): void {
    for (const [index, at] of times.entries()) {
      ctx.sql.exec("INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at) VALUES (?, ?, ?, ?)", index + 1, NOW, at, NOW);
    }
  }

  it("takes the earliest time, and hides what is due by then", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      expect(nextWidgetDueAt(ctx)).toBeNull();
      expect(hideDueWidgets(ctx, NOW)).toBe(0);
      insertShown(ctx, NOW + 30, NOW + 10, NOW + 20);
      expect(nextWidgetDueAt(ctx)).toBe(NOW + 10);
      expect(hideDueWidgets(ctx, NOW + 9)).toBe(0);
      expect(hideDueWidgets(ctx, NOW + 20)).toBe(2);
      expect(ctx.sql.exec("SELECT widget_id FROM widget_live").toArray()).toEqual([{ widget_id: 1 }]);
      expect(nextWidgetDueAt(ctx)).toBe(NOW + 30);
      clearWidgetLive(ctx);
      expect(nextWidgetDueAt(ctx)).toBeNull();
    });
  });

  it("asks only a schema that has the table, also a later one", async () => {
    const channel = await addChannel();
    await within(channel, (ctx) => {
      insertShown(ctx, NOW);
      for (const [version, at] of [["17", null], ["18", NOW], ["19", NOW], ["20", NOW], ["21", NOW], ["22", NOW]] as const) {
        ctx.writeKv("schema_version", version);
        expect(nextWidgetDueAt(ctx), version).toBe(at);
      }
      ctx.writeKv("schema_version", "22");
    });
  });

  it("a start from schema 11, which plans the alarm in the middle of the migrations, plans it without an error", async () => {
    const channel = await addChannel();
    await channel.rpc.installVersion11RuleFixtureForTest!([{ event_type: "channel.subscribe", position: 0, name: "Alt",
      conditions: { v: 1, all: [] }, always_actions: [{ type: "alert", alert_id: 1 }], choices: [] }]);
    await channel.rpc.suppressAlarmsForTest!(false);
    // Nobody waits for that alarm, and `drainBackgroundWorkForTest` hides its error.
    const prototype = ChannelObject.prototype as unknown as { nextWake(...args: unknown[]): Promise<void> };
    const real = prototype.nextWake;
    const versions: string[] = [];
    const nextWake = vi.spyOn(prototype, "nextWake").mockImplementation(function (this: unknown, ...args) {
      versions.push((this as { readKv(key: string): string }).readKv("schema_version"));
      return real.apply(this as typeof prototype, args);
    });
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: "22" }]);
    await channel.rpc.drainBackgroundWorkForTest!();
    expect(versions).toContain("12");
    expect(versions).toContain("22");
    expect(new Set(nextWake.mock.settledResults.map((result) => result.type))).toEqual(new Set(["fulfilled"]));
  });

  it("the route plans the alarm for the time to hide, and hiding by hand plans it again without", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await planAlarms(channel);
    const without = await alarmAt(channel);
    expect(without).toBeGreaterThan(Date.now() + 5_000);
    vi.spyOn(HOT_WORDS, "hideAfterMs").mockReturnValue(5_000);

    await call(channel, "POST", `/widgets/${String(id)}/show`);
    const [row] = await live(channel);
    expect(row!.hide_at).toBe(row!.shown_at + 5_000);
    expect(await alarmAt(channel)).toBe(row!.hide_at);

    await call(channel, "POST", `/widgets/${String(id)}/hide`);
    expect(await alarmAt(channel)).toBeGreaterThan(row!.hide_at as number);
  });

  it("deleting a shown widget plans the alarm again", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await planAlarms(channel);
    vi.spyOn(HOT_WORDS, "hideAfterMs").mockReturnValue(5_000);
    await call(channel, "POST", `/widgets/${String(widget.id)}/show`);
    const [row] = await live(channel);
    expect(await alarmAt(channel)).toBe(row!.hide_at);
    await call(channel, "DELETE", `/widgets/${String(widget.id)}`, identity(widget));
    expect(await live(channel)).toEqual([]);
    expect(await alarmAt(channel)).toBeGreaterThan(row!.hide_at as number);
  });

  it("the alarm hides what is due and nothing else", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await call(channel, "POST", `/widgets/${String(id)}/show`);
    const later = Date.now() + 60_000;
    await sql(channel, "INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at) VALUES (99, 1, ?, 1)", later);
    await sql(channel, "UPDATE widget_live SET hide_at = ? WHERE widget_id = ?", Date.now() - 1, id as number);
    const before = await history(channel);
    await planAlarms(channel);
    expect(await alarmAt(channel)).toBeLessThanOrEqual(Date.now());

    await alarm(channel);
    expect((await live(channel)).map((row) => row.widget_id)).toEqual([99]);
    expect(await alarmAt(channel)).toBeLessThanOrEqual(later);
    expect(await alarmAt(channel)).toBeGreaterThan(Date.now());
    expect(await history(channel)).toEqual(before);
  });

  it("the alarm also hides a shown widget without a place in main", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await call(channel, "POST", `/widgets/${String(widget.id)}/show`);
    await unplace(channel, widget);
    await hideAt(channel, Date.now() - 1);
    await planAlarms(channel);
    await alarm(channel);
    expect(await live(channel)).toEqual([]);
  });

  it("a start hides what is overdue without waiting for the alarm, and plans the rest", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await call(channel, "POST", `/widgets/${String(id)}/show`);
    await planAlarms(channel);
    const later = Date.now() + 60_000;
    await sql(channel, "INSERT INTO widget_live (widget_id, shown_at, hide_at, saved_at) VALUES (99, 1, ?, 1)", later);
    await sql(channel, "UPDATE widget_live SET hide_at = ? WHERE widget_id = ?", Date.now() - 1, id as number);
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect((await live(channel)).map((row) => row.widget_id)).toEqual([99]);
    expect(await alarmAt(channel)).toBeLessThanOrEqual(later);
  });
});

describe("suspension", () => {
  const suspend = (channel: Channel, suspended: boolean): Promise<unknown> =>
    channel.rpc.setSuspended!(suspended, channel.id, testActor);

  it("hides every widget, refuses to show one, and hiding stays possible", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await call(channel, "POST", `/widgets/${String(id)}/show`);
    expect(await suspend(channel, true)).toEqual({ ok: true, status: "suspended" });
    expect(await live(channel)).toEqual([]);

    await within(channel, (ctx) => {
      expect(showWidget(ctx, id as number, NOW)).toEqual({ ...FAILED, error: "channel_suspended", status: 409 });
    });
    // Only a super admin still gets into a suspended channel.
    const admin = await person("9001", "super_admin");
    const shown = await send(channel, "POST", `/widgets/${String(id)}/show`, {}, admin);
    expect([shown.status, await shown.json()]).toEqual([409, { error: "channel_suspended" }]);
    expect((await send(channel, "POST", `/widgets/${String(id)}/hide`, {}, admin)).status).toBe(204);
    expect(await live(channel)).toEqual([]);

    expect(await suspend(channel, false)).toMatchObject({ ok: true });
    expect(await live(channel)).toEqual([]);
    await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);
    expect((await send(channel, "POST", `/widgets/${String(id)}/show`)).status).toBe(204);
  });

  it("hides them only together with the suspension itself", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await call(channel, "POST", `/widgets/${String(id)}/show`);
    const before = await live(channel);
    await sql(channel, "CREATE TRIGGER abbruch BEFORE INSERT ON change_entry BEGIN SELECT RAISE(ABORT, 'abbruch'); END");
    expect(await suspend(channel, true)).toMatchObject({ ok: false });
    expect(await live(channel)).toEqual(before);
    await sql(channel, "DROP TRIGGER abbruch");
    expect(await suspend(channel, true)).toEqual({ ok: true, status: "suspended" });
    expect(await live(channel)).toEqual([]);
  });

  it("does not keep a due widget waiting while the suspension is unfinished", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await call(channel, "POST", `/widgets/${String(id)}/show`);
    await hideAt(channel, Date.now() - 1);
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('suspension_cleanup_pending', 'true')");
    await sql(channel, "CREATE TRIGGER abbruch BEFORE INSERT ON change_entry BEGIN SELECT RAISE(ABORT, 'abbruch'); END");
    await planAlarms(channel);
    await alarm(channel);
    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'suspension_cleanup_pending'")).toEqual([{ value: "true" }]);
    expect(await live(channel)).toEqual([]);
    await within(channel, (ctx) => {
      expect(showWidget(ctx, id as number, NOW)).toEqual({ ...FAILED, error: "channel_suspended", status: 409 });
    });
    await sql(channel, "DROP TRIGGER abbruch");
  });

  it("plans the alarm for a widget that is due before the next attempt to finish the suspension", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    await call(channel, "POST", `/widgets/${String(id)}/show`);
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('suspension_cleanup_pending', 'true')");
    const now = Date.now();
    await planAlarms(channel);
    const retryAt = await alarmAt(channel);
    expect(retryAt).toBeGreaterThanOrEqual(now + 5_000);
    await hideAt(channel, now + 3_000);
    await planAlarms(channel);
    expect(await alarmAt(channel)).toBe(now + 3_000);
  });
});

describe("deleting", () => {
  it("hides the widget in the same transaction", async () => {
    const channel = await addChannel();
    const widget = await newWidget(channel);
    await within(channel, (ctx) => {
      showWidget(ctx, widget.id as number, NOW);
      const expected = { expected_revision: widget.revision, expected_record_id: widget.record_id };
      ctx.sql.exec("CREATE TRIGGER abbruch BEFORE DELETE ON widget BEGIN SELECT RAISE(ABORT, 'abbruch'); END");
      expect(() => deleteWidget(ctx, widget.id as number, expected, testActor, NOW)).toThrow();
      expect(readWidgetLive(ctx, widget.id as number)).not.toBeNull();
      ctx.sql.exec("DROP TRIGGER abbruch");
      expect(deleteWidget(ctx, widget.id as number, expected, testActor, NOW)).toMatchObject({ ok: true });
      expect(readWidgetLive(ctx, widget.id as number)).toBeNull();
    });
  });
});

describe("whoever holds the stage", () => {
  const holder = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM event WHERE deadline_at IS NOT NULL");

  // Every state in which an alert or an order to Topfi keeps the stage.
  const HOLDERS = [
    ["playing", "prep"], ["playing", "sent"], ["playing", "stopping"], ["delegating", "status"], ["delegating", "posting"],
    ["delegating", "retry"], ["delegating", "wait_job"], ["delegated", null], ["failed", null]
  ] as const;

  for (const [status, phase] of HOLDERS) {
    it(`keeps its deadline and its alarm while widgets come and go: ${status} ${phase ?? ""}`, async () => {
      const channel = await addChannel();
      const { id } = await newWidget(channel);
      const deadlineAt = Date.now() + 20_000;
      expect(await channel.rpc.insertFixtureEvents!({ count: 1, status, phase: phase ?? undefined, deadlineAt,
        receivedAt: Date.now(), startedSeen: phase === "sent" })).toMatchObject({ rejected: false });
      await planAlarms(channel);
      const before = await holder(channel);
      expect(before).toMatchObject([{ status, phase, deadline_at: deadlineAt }]);
      expect(await alarmAt(channel)).toBe(deadlineAt);

      for (const action of ["show", "show", "hide", "hide", "show"]) {
        expect((await send(channel, "POST", `/widgets/${String(id)}/${action}`)).status, action).toBe(204);
        expect(await holder(channel), action).toEqual(before);
        expect(await alarmAt(channel), action).toBe(deadlineAt);
      }

      // A widget that is due earlier wakes the channel earlier; after that the holder's alarm is back.
      await hideAt(channel, deadlineAt - 10_000);
      await channel.rpc.nextWakeForTest!(Date.now());
      expect(await alarmAt(channel)).toBe(deadlineAt - 10_000);
      await hideAt(channel, Date.now() - 1);
      await alarm(channel);
      expect(await live(channel)).toEqual([]);
      expect(await holder(channel)).toEqual(before);
      expect(await alarmAt(channel)).toBe(deadlineAt);
    });
  }

  it("an alert on a real overlay plays on: it is neither sent again nor stopped", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    const { socket, messages, isClosed } = await openOverlay(channel);
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps: ["widgets"] }));
    await vi.waitFor(() => expect(messages.filter((message) => message.t === "widgets")).toHaveLength(1));
    const rule = await newRule(channel, [play(await newAlert(channel, "Läuft"))]);
    expect((await send(channel, "POST", "/test", { type: "channel.cheer", force_rule_id: rule.id })).status).toBe(202);
    await channel.rpc.processQueuedAlertForTest!();
    await vi.waitFor(() => expect(messages.filter((message) => message.t === "alert")).toHaveLength(1));
    const playing = messages.find((message) => message.t === "alert")!;
    socket.send(JSON.stringify({ t: "started", id: playing.id, delivery_id: playing.delivery_id }));
    await vi.waitFor(async () => expect(await holder(channel)).toMatchObject([{ started_seen: 1 }]));
    const before = await holder(channel);
    const sent = messages.length;

    await call(channel, "POST", `/widgets/${String(id)}/show`);
    await hideAt(channel, Date.now() - 1);
    await planAlarms(channel);
    await alarm(channel);
    expect(await live(channel)).toEqual([]);
    await call(channel, "POST", `/widgets/${String(id)}/show`);
    await call(channel, "POST", `/widgets/${String(id)}/hide`);
    expect(await holder(channel)).toEqual(before);
    // Shown, hidden by the alarm, shown and hidden by hand.
    await vi.waitFor(() => expect(messages.slice(sent).filter((message) => message.t === "widgets")).toHaveLength(4));
    expect(messages.slice(sent).filter((message) => ["alert", "stop"].includes(message.t as string))).toEqual([]);
    expect(isClosed()).toBe(false);
    socket.send(JSON.stringify({ t: "done", id: playing.id, delivery_id: playing.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await holder(channel)).toEqual([]));
  });
});

describe("routes", () => {
  it("answer owner, manager and super admin", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    const manager = await addManager(channel);
    for (const by of [channel, manager, await person("9001", "super_admin")]) {
      for (const [action, shown] of [["show", 1], ["hide", 0]] as const) {
        const response = await send(channel, "POST", `/widgets/${String(id)}/${action}`, {}, by);
        expect([response.status, await response.text()], `${by.login} ${action}`).toEqual([204, ""]);
        expect(await live(channel)).toHaveLength(shown);
      }
    }
  });

  it("answer nobody without a role, and no other method", async () => {
    const channel = await addChannel();
    const { id } = await newWidget(channel);
    const stranger = await person(uniqueTwitchId(), "fremd");
    for (const action of ["show", "hide"]) {
      expect((await send(channel, "POST", `/widgets/${String(id)}/${action}`, {}, stranger)).status).toBe(404);
      for (const method of ["GET", "PUT", "DELETE"]) {
        expect((await send(channel, method, `/widgets/${String(id)}/${action}`)).status, `${method} ${action}`).toBe(404);
      }
    }
    expect(await live(channel)).toEqual([]);
  });

  it("showing a missing widget is an error, hiding one never", async () => {
    const channel = await addChannel();
    const missing = await send(channel, "POST", "/widgets/99/show");
    expect([missing.status, await missing.json()]).toEqual([404, { error: "widget_not_found" }]);
    expect((await send(channel, "POST", "/widgets/99/hide")).status).toBe(204);
  });
});
