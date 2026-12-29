import { env, evictDurableObject } from "cloudflare:test";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fixtureFor } from "../../src/fixtures";
import { addChannel, call, identity, manageChannels, newRule, openOverlay, play, sql, type Channel,
  type Json } from "./restore-fixtures";
import { leaveSchema19, raiseToSchema19 } from "./schema-19";
import { LOCAL_CHAT, newWidget, show, withoutReconciliation } from "./widget-fixtures";

// The way back from a later version as one run. Going up again follows with real scenes.

manageChannels();
withoutReconciliation();

const HOUR = 60 * 60_000;
/** One event type per alert, so that each rule has its own events. */
const TYPES = [["A", "channel.cheer", "1"], ["B", "channel.follow", "2"], ["C", "channel.raid", "1"]] as const;

const rows = (channel: Channel, table: string, order = "id"): Promise<Json[]> =>
  sql(channel, `SELECT * FROM ${table} ORDER BY ${order}`);
const liveRun = async (channel: Channel): Promise<number> =>
  (await sql(channel, "SELECT shown_at FROM widget_live"))[0]!.shown_at as number;

const createAlert = async (channel: Channel, name: string, frame?: Json): Promise<Json> => {
  const { alerts } = await call(channel, "GET", "/alerts");
  const doc = (alerts as Json[])[0]!.doc as Json;
  return call(channel, "POST", "/alerts", { name, doc: frame ? { ...doc, frame } : doc, expected_revision: 0 });
};

const move = (channel: Channel, alert: Json, frame: Json): Promise<Json> => call(channel, "PUT", `/alerts/${String(alert.id)}`,
  { name: alert.name, doc: { ...(alert.doc as Json), frame }, ...identity(alert) });

const createRuleFor = (channel: Channel, index: number, alert: Json): Promise<Json> =>
  newRule(channel, [play(alert)], { name: TYPES[index]![0], event_type: TYPES[index]![1] });

describe("Rückfall von Schema 19", () => {
  it("ein Rückfall auf Schema 19 als ein Ablauf", async () => {
    const channel = await addChannel();
    const stub = env.CHANNEL.getByName(channel.id);
    onTestFinished(() => leaveSchema19(stub));

    // Before the rollback.
    const a = await createAlert(channel, "A");
    const b = await createAlert(channel, "B");
    await createRuleFor(channel, 0, a);
    await createRuleFor(channel, 1, b);
    const widget = await newWidget(channel);
    await show(channel, widget);
    // The clock of the later version was an hour ahead.
    await sql(channel, "UPDATE widget_live SET shown_at = shown_at + ?, hide_at = hide_at + ?", HOUR, HOUR);
    const oldRun = await liveRun(channel);

    await raiseToSchema19(stub);
    await sql(channel, `INSERT INTO overlay_alert (overlay, alert_record_id, "on")
      SELECT 'main', record_id, 0 FROM alert WHERE id = ?`, a.id);
    const overlayAlert = await rows(channel, "overlay_alert", "overlay, alert_record_id");
    await evictDurableObject(stub);
    await channel.rpc.suppressAlarmsForTest!(true);

    // Creating and moving work.
    const places = [{ w: 800, h: 200, x: 10, y: 20, sw: 30 }, { w: 600, h: 300, x: 40, y: 50, sw: 25 },
      { w: 400, h: 400, x: 60, y: 5, sw: 20 }];
    const c = await createAlert(channel, "C", places[2]);
    await createRuleFor(channel, 2, c);
    await move(channel, a, places[0]!);
    await move(channel, b, places[1]!);

    // Every alert that is on in `main` plays at its place. A is off there and does not play.
    const overlay = await openOverlay(channel);
    const delivered = (): Json[] => overlay.messages.filter((message) => message.t === "alert");
    const trigger = async ([name, type, version]: (typeof TYPES)[number]): Promise<string> => {
      const messageId = `rollback-${name}`;
      const event = fixtureFor(type, { broadcasterId: channel.id, actorId: `viewer-${name}` });
      expect(await channel.rpc.ingest!(type, version, messageId, Date.now(), event, { isTest: true })).toBe("accepted");
      await channel.rpc.processQueuedAlertForTest!();
      return messageId;
    };
    for (const [index, entry] of TYPES.slice(1).entries()) {
      const [name] = entry;
      const messageId = await trigger(entry);
      await vi.waitFor(() => expect(delivered()).toHaveLength(index + 1));
      const message = delivered()[index]!;
      const { x, y, sw } = places[index + 1]!;
      expect(message.scene.place, name).toMatchObject({ x, y, sw });
      for (const t of ["started", "done"]) {
        overlay.socket.send(JSON.stringify({ t, id: message.id, delivery_id: message.delivery_id, reason: "ok" }));
      }
      await vi.waitFor(async () => expect(await sql(channel, "SELECT status FROM event WHERE message_id = ?", messageId))
        .toEqual([{ status: "done" }]));
    }
    const off = await trigger(TYPES[0]);
    expect(await sql(channel, "SELECT status, render ->> '$.reason' AS reason, delivery_id FROM event WHERE message_id = ?", off))
      .toEqual([{ status: "expired", reason: "no_scene", delivery_id: null }]);
    expect(delivered()).toHaveLength(2);

    // What the later version stored about the alerts is as it was, and C has nothing.
    expect(await rows(channel, "overlay_alert", "overlay, alert_record_id")).toEqual(overlayAlert);

    // A new run of the widget gets an earlier time than the old one.
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    // After the restart the state of the subscriptions is no longer the local one in which a chat widget can be shown.
    await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);
    await show(channel, widget);
    const newRun = await liveRun(channel);
    expect(newRun).toBeLessThan(oldRun);

    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: "19" }]);
  });
});
