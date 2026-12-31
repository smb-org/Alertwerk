import { runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { DEFAULT_WIDGET_PLACE } from "../../src/shared/widgets";
import { cleanupDeliveryTests, setup as deliverySetup } from "./delivery-fixtures";
import { addOverlay, placeAlert } from "./overlays-fixtures";
import {
  addChannel, call, check, directory, documentWith, lastSeq, manageChannels, newRule, openOverlay, person, play, send, snapshot, sql,
  type Channel, type Json
} from "./restore-fixtures";
import { planAlarms, putWidgetInScene, withoutReconciliation } from "./widget-fixtures";

// Alerts are put into a scene and taken out of it with `placed`; what is new is in no scene. Everything through the routes.

manageChannels();
withoutReconciliation();
afterEach(cleanupDeliveryTests);

const FRAME = { w: 800, h: 600, x: 12.5, y: 20, sw: 40 };
const AT_FRAME = { x: 12.5, y: 20, sw: 40 };
const IN_MAIN = ["main", null, null, null, 1];
const OFF_IN_MAIN = ["main", null, null, null, 0];
const change = (from: number, to: number): Json => ({ from, to });
const meant = ({ id, record_id }: Json, more: Json = {}): Json => ({ id, record_id, ...more });

const created = (channel: Channel, name: string, frame: Json | null = FRAME, more: Json = {}): Promise<Json> =>
  call(channel, "POST", "/alerts", { name, doc: { ...documentWith(null), ...(frame ? { frame } : {}) }, expected_revision: 0, ...more });
const put = async (channel: Channel, key: string, ...alerts: Json[]): Promise<{ status: number; body: Json | null }> => {
  const response = await send(channel, "PUT", `/overlays/${key}/content`, { alerts });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
};
const save = async (channel: Channel, key: string, ...alerts: Json[]): Promise<void> => {
  expect(await put(channel, key, ...alerts)).toEqual({ status: 204, body: null });
};
const refused = (status: number, error: string, more: Json = {}): unknown => ({ status, body: { error, ...more } });
const alertOf = (channel: Channel, { id }: Json): Promise<Json> => call(channel, "GET", `/alerts/${String(id)}`);
/** The rows of an alert, short: scene, x, y, sw, on. */
const rowsOf = async (channel: Channel, { record_id: key }: Json): Promise<unknown[][]> =>
  (await sql(channel, `SELECT overlay, x, y, sw, "on" FROM overlay_alert WHERE alert_record_id = ? ORDER BY overlay = 'main' DESC`,
    key as string)).map(({ overlay, x, y, sw, on }) => [overlay, x, y, sw, on]);
const everything = async (channel: Channel): Promise<unknown> =>
  [await snapshot(channel), await sql(channel, "SELECT * FROM overlay_alert"), await sql(channel, "SELECT * FROM widget_place")];
const testAlert = async (channel: Channel, { id }: Json): Promise<unknown> => {
  const response = await send(channel, "POST", "/test", { type: "channel.cheer", force_alert_id: id });
  return { status: response.status, error: (await response.json() as Json).error };
};
const lastEntry = async (channel: Channel): Promise<Json> => call(channel, "GET", `/changes/${String(await lastSeq(channel))}`);
const restoreLast = async (channel: Channel): Promise<void> => {
  const seqs = [await lastSeq(channel)];
  await call(channel, "POST", "/changes/restore", { seqs, plan_id: (await check(channel, seqs)).plan_id });
};

describe("Neues liegt in keiner Szene", () => {
  it("ein Alert spielt nirgends, bis er hineingelegt ist, und nach dem Entfernen wieder nicht", async () => {
    const channel = await addChannel();
    const counts = async (): Promise<unknown> => ((await call(channel, "GET", "/overlays")).overlays as Json[]).map(({ alerts }) => alerts);
    const before = await counts();
    const alert = await created(channel, "Tanz");
    expect(alert.places).toEqual([]);
    expect(await rowsOf(channel, alert)).toEqual([]);
    expect(await counts()).toEqual(before);
    expect(await testAlert(channel, alert)).toEqual({ status: 409, error: "alert_not_in_scene" });

    await newRule(channel, [play(alert)]);
    const { messages } = await openOverlay(channel);
    const trigger = async (id: string): Promise<unknown> => {
      const event = { broadcaster_user_id: channel.id, broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal", is_anonymous: true,
        user_id: null, user_login: null, user_name: null, message: "Hallo", bits: 100 };
      expect(await channel.rpc.ingest!("channel.cheer", "1", id, Date.now(), event, { isTest: true })).toBe("accepted");
      await channel.rpc.processQueuedAlertForTest!();
      return (await sql(channel, "SELECT status, render ->> '$.reason' AS reason FROM event WHERE message_id = ?", id))[0];
    };
    expect(await trigger("vorher")).toEqual({ status: "expired", reason: "no_scene" });
    await save(channel, "main", meant(alert, { placed: true }));
    expect((await alertOf(channel, alert)).places).toEqual([{ overlay: "main", on: true, place: AT_FRAME }]);
    await save(channel, "main", meant(alert, { placed: false }));
    expect(await testAlert(channel, alert)).toEqual({ status: 409, error: "alert_not_in_scene" });
    expect(await trigger("entfernt")).toEqual({ status: "expired", reason: "no_scene" });
    expect(messages.filter(({ t }) => t === "alert")).toEqual([]);
    await save(channel, "main", meant(alert, { placed: true }));
    await trigger("drin");
    await vi.waitFor(() => expect(messages.filter(({ t }) => t === "alert")).toHaveLength(1));
  });

  it("ein Duplikat liegt, wo das Original liegt, auch nirgends", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await created(channel, "Tanz");
    const copy = async (name: string): Promise<unknown> =>
      rowsOf(channel, await created(channel, name, FRAME, { copy_of: alert.record_id }));
    expect(await copy("Nirgends")).toEqual([]);
    await save(channel, irl.key, meant(alert, { placed: true, on: false }));
    expect(await copy("IRL")).toEqual([[irl.key, 12.5, 20, 40, 0]]);
  });

  it("ein Widget hat keinen Platz und lässt sich erst einblenden, wenn es irgendwo liegt", async () => {
    const channel = await addChannel();
    const widget = await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner",
      settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } });
    expect(widget).toMatchObject({ places: [], shown_in: [], place: DEFAULT_WIDGET_PLACE });
    expect(await sql(channel, "SELECT * FROM widget_place")).toEqual([]);
    const show = async (): Promise<unknown> => {
      const response = await send(channel, "POST", `/widgets/${String(widget.id)}/show`);
      return { status: response.status, error: response.ok ? null : (await response.json() as Json).error };
    };
    expect(await show()).toEqual({ status: 409, error: "widget_not_placed" });
    expect((await putWidgetInScene(channel, widget, "main", { placed: true })).status).toBe(204);
    expect(await show()).toEqual({ status: 204, error: null });
  });
});

describe("Hineinlegen", () => {
  it("in eine weitere Szene: mit eigenem Platz aus frame, ohne Rahmen in voller Breite, an, wenn nichts anderes dasteht", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const [framed, plain, off, moved] = [await created(channel, "Rahmen"), await created(channel, "Ohne", null),
      await created(channel, "Aus"), await created(channel, "Verschoben")];
    const seq = await lastSeq(channel);
    // Nobody can have moved it there, so `from` does not count.
    await save(channel, irl.key, meant(framed, { placed: true }), meant(plain, { placed: true }), meant(off, { placed: true, on: false }),
      meant(moved, { placed: true, on: true, x: change(99, 5), sw: change(99, 60) }));
    expect(await rowsOf(channel, framed)).toEqual([[irl.key, 12.5, 20, 40, 1]]);
    expect(await rowsOf(channel, plain)).toEqual([[irl.key, 0, 0, 100, 1]]);
    expect(await rowsOf(channel, off)).toEqual([[irl.key, 12.5, 20, 40, 0]]);
    expect(await rowsOf(channel, moved)).toEqual([[irl.key, 5, 20, 60, 1]]);
    for (const alert of [framed, plain, off, moved]) {
      expect(await alertOf(channel, alert)).toMatchObject({ revision: (alert.revision as number) + 1, doc: alert.doc });
    }
    expect(await lastSeq(channel)).toBe(seq + 1);
    const { elements } = await lastEntry(channel);
    expect((elements as Json[]).map(({ kind, key, summary }) => [kind, key, summary])).toEqual(
      [framed, plain, off, moved].map((alert) => ["alert", alert.record_id, { fields: ["places"] }]));
  });

  it("in die erste Szene: Der Platz schreibt frame, und der gespeicherte Rahmen wird verglichen", async () => {
    const channel = await addChannel();
    const [alert, plain] = [await created(channel, "Rahmen"), await created(channel, "Ohne", null)];
    await save(channel, "main", meant(alert, { placed: true, x: change(12.5, 30) }), meant(plain, { placed: true, on: false, y: change(0, 10) }));
    expect(await alertOf(channel, alert)).toMatchObject({ revision: (alert.revision as number) + 1, doc: { frame: { ...FRAME, x: 30 } } });
    expect(await rowsOf(channel, alert)).toEqual([IN_MAIN]);
    expect((await alertOf(channel, plain)).doc.frame).toEqual({ w: 1_920, h: 1_080, x: 0, y: 10, sw: 100 });
    expect(await rowsOf(channel, plain)).toEqual([OFF_IN_MAIN]);

    // `frame` is there also while the alert is not: somebody may have changed it meanwhile.
    await save(channel, "main", meant(alert, { placed: false }));
    const before = await everything(channel);
    expect(await put(channel, "main", meant(alert, { placed: true, x: change(12.5, 50) })))
      .toEqual(refused(409, "revision_conflict", { kind: "alert", id: alert.id }));
    expect(await everything(channel)).toEqual(before);
  });

  it("liegt er schon da, ändert es nichts, auch nicht am Auge; was dabeisteht, gilt wie sonst", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await created(channel, "Tanz");
    for (const key of ["main", irl.key]) await save(channel, key, meant(alert, { placed: true, on: false }));
    const before = await everything(channel);
    for (const key of ["main", irl.key]) await save(channel, key, meant(alert, { placed: true }));
    expect(await everything(channel)).toEqual(before);
    expect(await put(channel, irl.key, meant(alert, { placed: true, x: change(99, 5) })))
      .toEqual(refused(409, "revision_conflict", { kind: "alert", id: alert.id }));
    await save(channel, irl.key, meant(alert, { placed: true, on: true, x: change(12.5, 5) }));
    expect(await rowsOf(channel, alert)).toEqual([OFF_IN_MAIN, [irl.key, 5, 20, 40, 1]]);
  });
});

describe("Entfernen", () => {
  it("löscht nur die Zeile dieser Szene, auch in main, mit einem Eintrag, der sich zurückholen lässt", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await created(channel, "Tanz");
    await save(channel, "main", meant(alert, { placed: true }));
    await save(channel, irl.key, meant(alert, { placed: true, x: change(0, 5) }));
    const { revision } = await alertOf(channel, alert);
    const seq = await lastSeq(channel);

    await save(channel, "main", meant(alert, { placed: false }));
    expect(await rowsOf(channel, alert)).toEqual([[irl.key, 5, 20, 40, 1]]);
    expect(await alertOf(channel, alert)).toMatchObject({ revision: revision + 1, doc: alert.doc });
    expect(await lastSeq(channel)).toBe(seq + 1);
    expect(await lastEntry(channel)).toMatchObject({ action: "update", elements: [{ key: alert.record_id, summary: { fields: ["in_main"] },
      after: { in_main: false }, available: true }] });
    await restoreLast(channel);
    expect(await rowsOf(channel, alert)).toEqual([IN_MAIN, [irl.key, 5, 20, 40, 1]]);
    // The state before that restore is one without a row for the first scene.
    expect(await lastEntry(channel)).toMatchObject({ elements: [{ before: { in_main: false } }] });
    await restoreLast(channel);
    expect(await rowsOf(channel, alert)).toEqual([[irl.key, 5, 20, 40, 1]]);

    await save(channel, irl.key, meant(alert, { placed: false }));
    expect((await alertOf(channel, alert)).places).toEqual([]);
    await restoreLast(channel);
    expect(await rowsOf(channel, alert)).toEqual([[irl.key, 5, 20, 40, 1]]);
  });

  it("was nicht da liegt, ist schon entfernt: kein Eintrag, keine Revision", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const alert = await created(channel, "Tanz");
    const before = await everything(channel);
    for (const key of ["main", irl.key]) await save(channel, key, meant(alert, { placed: false }));
    expect(await everything(channel)).toEqual(before);
  });

  it.each([["verfällt, wenn er sonst nirgends an ist", false], ["spielt in der anderen Szene, wenn er dort an ist", true]])(
    "während ein Ereignis wartet: %s", async (_what, further) => {
      const test = await deliverySetup();
      await test.instance.setDeliveryOverlaysForTest(null);
      const owner = await person(test.channelId, `entfernt_${test.channelId}`.slice(0, 25));
      await directory().addChannel({ broadcasterId: owner.id, login: owner.login, displayName: owner.login, createdBy: owner.id });
      const channel: Channel = { ...owner, rpc: test.stub as unknown as Channel["rpc"] };
      const irl = await addOverlay(channel.id);
      const alert = await alertOf(channel, { id: test.alertId });
      await placeAlert(channel.id, "main", test.alertId);
      await placeAlert(channel.id, irl.key, test.alertId, { ...AT_FRAME, on: further });
      const page = await test.connect(irl.key);
      await test.enqueue("wartet");
      await planAlarms(channel);
      await runInDurableObject(test.stub, async (_object, state) => { await state.storage.setAlarm(Date.now() + 600_000); });
      await save(channel, "main", meant(alert, { placed: false }));
      if (further) await test.deliver(page);
      else {
        // Only the route has planned this alarm.
        await test.instance.suppressAlarmsForTest(false);
        expect(await runDurableObjectAlarm(test.stub)).toBe(true);
        await test.instance.drainBackgroundWorkForTest();
        await test.instance.suppressAlarmsForTest(true);
      }
      expect(page.alerts()).toHaveLength(further ? 1 : 0);
      if (further) expect((await test.row("wartet")).status).toBe("playing");
      else expect([(await test.row("wartet")).status, (await test.render("wartet")).reason]).toEqual(["expired", "no_scene"]);
    });
});

describe("Abgelehnt", () => {
  it("Auge und Platz eines Alerts, der nicht hier liegt: nichts wird geschrieben, auch nicht das andere im Auftrag", async () => {
    const channel = await addChannel();
    const irl = await addOverlay(channel.id);
    const [here, away] = [await created(channel, "Hier"), await created(channel, "Weg")];
    for (const key of ["main", irl.key]) await save(channel, key, meant(here, { placed: true }));
    const before = await everything(channel);
    for (const key of ["main", irl.key]) {
      for (const wanted of [{ on: true }, { on: false }, { x: change(12.5, 5) }, { sw: change(40, 40) }]) {
        expect(await put(channel, key, meant(here, { placed: false }), meant(away, wanted)), JSON.stringify(wanted))
          .toEqual(refused(409, "alert_not_placed", { kind: "alert", id: away.id }));
      }
    }
    expect(await everything(channel)).toEqual(before);
  });

  it("Entfernen zusammen mit Auge oder Platz, und ein placed, das kein Schalter ist", async () => {
    const channel = await addChannel();
    const alert = await created(channel, "Tanz");
    await save(channel, "main", meant(alert, { placed: true }));
    const before = await everything(channel);
    const invalid = (code: string): unknown => refused(400, "validation_failed", { fields: [{ field: "alerts[0].placed", code }] });
    for (const wanted of [{ on: true }, { on: false }, { y: change(20, 5) }]) {
      expect(await put(channel, "main", meant(alert, { placed: false, ...wanted }))).toEqual(invalid("mutually_exclusive"));
    }
    for (const placed of [null, 0, "true"]) expect(await put(channel, "main", meant(alert, { placed }))).toEqual(invalid("boolean"));
    expect(await everything(channel)).toEqual(before);
  });
});

it("Szene kopieren nimmt auch mit, was dort aus ist", async () => {
  const channel = await addChannel();
  const [on, off, away] = [await created(channel, "An"), await created(channel, "Aus"), await created(channel, "Weg")];
  await save(channel, "main", meant(on, { placed: true }), meant(off, { placed: true, on: false }));
  const first = await call(channel, "POST", "/overlays", { name: "Kopie", w: 1_280, h: 720, copy_of: "main" });
  await save(channel, first.key as string, meant(off, { x: change(12.5, 5) }));
  const second = await call(channel, "POST", "/overlays", { name: "Kopie 2", w: 1_280, h: 720, copy_of: first.key });
  const { key } = second as { key: string };
  expect((await rowsOf(channel, on)).filter(([overlay]) => overlay === key)).toEqual([[key, 12.5, 20, 40, 1]]);
  expect((await rowsOf(channel, off)).filter(([overlay]) => overlay === key)).toEqual([[key, 5, 20, 40, 0]]);
  expect(await rowsOf(channel, away)).toEqual([]);
  // The three alerts of a new channel are on as well.
  expect(second.alerts).toBe(4);
});
