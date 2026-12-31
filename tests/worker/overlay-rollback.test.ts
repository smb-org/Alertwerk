import { env, evictDurableObject } from "cloudflare:test";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fixtureFor } from "../../src/fixtures";
import { handleRequest } from "../../src/index";
import { alertInFirstScene, widgetInFirstScene } from "./first-scene";
import { openPage, putAlertsInScene } from "./overlays-fixtures";
import { addChannel, call, check, element, identity, lastSeq, manageChannels, newAlert, newRule, openOverlay, play,
  remove, send, sockets, sql, testEnv, type Channel, type Json } from "./restore-fixtures";
import { leaveSchema19, raiseToSchema19 } from "./schema-19";
import {
  LOCAL_CHAT, newWidget, show, widgets, withoutReconciliation, placeWidget
} from "./widget-fixtures";

// The way back to an earlier state as one run: first only with schema 19, then with real scenes, down to v0.11.0 and up again.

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
  return alertInFirstScene(channel.id,
    await call(channel, "POST", "/alerts", { name, doc: frame ? { ...doc, frame } : doc, expected_revision: 0 }));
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
    await sql(channel, `INSERT OR REPLACE INTO overlay_alert (overlay, alert_record_id, "on")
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

    // What the later version stored about the alerts is as it was, and C lies in the first scene.
    const placed = await rows(channel, "overlay_alert", "overlay, alert_record_id");
    expect(placed.filter((row) => row.alert_record_id !== c.record_id)).toEqual(overlayAlert);
    expect(placed.filter((row) => row.alert_record_id === c.record_id)).toMatchObject([{ overlay: "main", on: 1 }]);

    // A new run of the widget gets an earlier time than the old one.
    await call(channel, "POST", `/widgets/${String(widget.id)}/hide`);
    // After the restart the state of the subscriptions is no longer the local one in which a chat widget can be shown.
    await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);
    await show(channel, widget);
    const newRun = await liveRun(channel);
    expect(newRun).toBeLessThan(oldRun);

    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: "22" }]);
  });
});

// v0.11.0 runs on schema 19 as well. It knows nothing of the rows of alerts and widget runs in scenes: it neither reads nor
// writes them. Deleting alerts, rules, lists and counters, importing and restoring are locked there, deleting a widget is not.

/**
 * Does `run` as v0.11.0 would: without sight of the rows in `overlay_alert` and `widget_live_overlay`, which stay as they
 * are, and with history entries of version 18, in which the states of alerts name no places.
 */
async function asV0110(channel: Channel, run: () => Promise<unknown>): Promise<void> {
  const tables = ["overlay_alert", "widget_live_overlay"] as const;
  const kept: Json[][] = [];
  for (const table of tables) {
    kept.push(await sql(channel, `SELECT * FROM ${table}`));
    await sql(channel, `DELETE FROM ${table}`);
  }
  const before = (await sql(channel, "SELECT COALESCE(MAX(seq), 0) AS seq FROM change_entry"))[0]!.seq as number;
  await run();
  for (const [index, table] of tables.entries()) {
    await sql(channel, `DELETE FROM ${table}`);
    for (const row of kept[index]!) {
      const columns = Object.keys(row);
      await sql(channel, `INSERT INTO ${table} (${columns.map((column) => `"${column}"`).join(", ")})
        VALUES (${columns.map(() => "?").join(", ")})`, ...columns.map((column) => row[column] as SqlStorageValue));
    }
  }
  await sql(channel, "UPDATE change_element SET state_version = 18 WHERE seq > ? AND state_version IS NOT NULL", before);
  await sql(channel, "UPDATE change_element SET before = json_remove(before, '$.places') WHERE seq > ? AND element_kind = 'alert'",
    before);
}

const call204 = async (channel: Channel, path: string, body: unknown): Promise<void> => {
  const response = await send(channel, "PUT", path, body);
  expect(response.status, await response.text()).toBe(204);
};
const scene = (channel: Channel, name: string): Promise<Json> => call(channel, "POST", "/overlays", { name, w: 1_280, h: 720 });
const alertNow = (channel: Channel, { id }: Json): Promise<Json> => call(channel, "GET", `/alerts/${String(id)}`);
const placeIn = async (channel: Channel, overlay: Json | "main", alert: Json, on: boolean, place: Json = {}): Promise<void> => {
  const now = await alertNow(channel, alert);
  expect(await putAlertsInScene(channel, overlay === "main" ? overlay : overlay.key,
    [{ id: now.id, record_id: now.record_id, placed: true, on, ...place }])).toEqual({ status: 204, body: null });
};
const restore = async (channel: Channel, seq: number): Promise<void> => {
  const { plan_id } = await check(channel, [seq]);
  await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id });
};
const alertRows = (channel: Channel): Promise<Json[]> =>
  sql(channel, "SELECT * FROM overlay_alert ORDER BY overlay, alert_record_id");
const widgetPlaces = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM widget_place ORDER BY widget_id, overlay");
const topfiSettings = async (channel: Channel): Promise<Json> =>
  JSON.parse((await sql(channel, "SELECT value FROM kv WHERE key = 'topfi'"))[0]!.value as string) as Json;

describe("Rückfall auf v0.11.0 mit Szenen", () => {
  it("behält Szenen, Plätze, Zustand und Topfi-Szene, auch beim Weiterarbeiten und Zurückholen", async () => {
    const channel = await addChannel();
    const stub = env.CHANNEL.getByName(channel.id);
    const [irl, gaming, pause] = [await scene(channel, "IRL"), await scene(channel, "Gaming"), await scene(channel, "Pause")];
    const frame = { w: 800, h: 600, x: 10, y: 20, sw: 30 };

    // A is off in the first scene and on in „IRL“, B is on in the first one, in „Gaming“ and in „Pause“.
    const a = await createAlert(channel, "A", frame);
    const b = await createAlert(channel, "B", frame);
    const d = await newAlert(channel, "D");
    await createRuleFor(channel, 0, a);
    await createRuleFor(channel, 1, b);
    await placeIn(channel, "main", a, false);
    await placeIn(channel, irl, a, true, { x: 5, y: 60, sw: 25 });
    await placeIn(channel, gaming, b, true, { x: 40, y: 50, sw: 20 });
    await placeIn(channel, pause, b, true, { x: 1, y: 2, sw: 3 });
    await placeIn(channel, gaming, d, true, { x: 7, y: 8, sw: 9 });

    // A widget that is shown in two scenes, and one that will be deleted by v0.11.0.
    const words = await newWidget(channel);
    await placeWidget(channel, words, irl.key, { x: 1, y: 2, sw: 30 });
    await show(channel, words);
    const image = await widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "text_image", name: "Sponsoren" }));
    await placeWidget(channel, image, gaming.key, { x: 3, y: 4, sw: 20 });

    // Topfi lies in „Gaming“.
    await call(channel, "PUT", "/topfi", { embed: { subtitles: false } });
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.overlay', ?) WHERE key = 'topfi'", gaming.key);

    // Deleted before the way back: a scene, whose places stay, and an alert.
    await call(channel, "DELETE", `/overlays/${String(pause.key)}`, identity(pause));
    const sceneDeleted = await lastSeq(channel);
    const dRows = (await alertRows(channel)).filter((row) => row.alert_record_id === d.record_id);
    const dDeleted = await remove(channel, "/alerts", await alertNow(channel, d));

    const rows = await alertRows(channel);
    const places = await widgetPlaces(channel);
    const scenes = await sql(channel, "SELECT * FROM overlay ORDER BY id");

    // v0.11.0: move an alert, create one with its rule, work with widgets and the settings of Topfi.
    const moved = { w: 800, h: 600, x: 55, y: 45, sw: 15 };
    let c: Json = {};
    let bMoved = 0;
    let settingsSaved = 0;
    let imageDeleted = 0;
    await asV0110(channel, async () => {
      await move(channel, await alertNow(channel, b), moved);
      bMoved = await lastSeq(channel);
      c = await createAlert(channel, "C", frame);
      await createRuleFor(channel, 2, c);
      await call(channel, "POST", `/widgets/${String(words.id)}/hide`);
      await show(channel, words);
      const now = (await widgets(channel)).find(({ id }) => id === image.id)!;
      await call(channel, "DELETE", `/widgets/${String(image.id)}`, identity(now));
      imageDeleted = await lastSeq(channel);
      await call(channel, "PUT", "/topfi", { embed: { subtitles: true } });
      settingsSaved = await lastSeq(channel);
    });
    // Two runs within one millisecond would not be told apart.
    await sql(channel, "UPDATE widget_live SET shown_at = shown_at + 1");

    // Up again. A channel with alerts that have no row in the first scene is one from before schema 22.
    await sql(channel, "UPDATE kv SET value = '21' WHERE key = 'schema_version'");
    await evictDurableObject(stub);
    await channel.rpc.suppressAlarmsForTest!(true);
    await channel.rpc.setEventSubSyncStatus!(LOCAL_CHAT);

    expect(await sql(channel, "SELECT * FROM overlay ORDER BY id")).toEqual(scenes);
    const cRow = { overlay: "main", alert_record_id: c.record_id, x: null, y: null, sw: null, on: 1 };
    const placed = await alertRows(channel);
    expect(placed.filter((row) => row.alert_record_id !== c.record_id)).toEqual(rows);
    expect(placed.filter((row) => row.alert_record_id === c.record_id)).toEqual([cRow]);
    expect(await widgetPlaces(channel)).toEqual(places.filter((row) => row.widget_id === words.id));
    expect(await topfiSettings(channel)).toMatchObject({ overlay: gaming.key, embed: { subtitles: true } });
    expect((await alertNow(channel, c)).places).toMatchObject([{ overlay: "main", on: true }]);
    expect((await alertNow(channel, c)).places).toHaveLength(1);
    expect((await alertNow(channel, a)).places).toMatchObject([{ overlay: "main", on: false }, { overlay: irl.key, on: true }]);
    // The run that v0.11.0 began is in the first scene only, although rows of the run before are left.
    expect((await widgets(channel))[0]).toMatchObject({ id: words.id, shown_in: ["main"] });

    // Each alert plays in its scenes at its place there, and in no other one.
    const main = await openOverlay(channel);
    const pageOf = async (target: Json): Promise<Awaited<ReturnType<typeof openPage>>> => {
      const { overlays } = await call(channel, "GET", "/overlays");
      const { url } = (overlays as Json[]).find(({ key }) => key === target.key)!;
      const page = await openPage((request) => handleRequest(request, testEnv), (url as string).split("/").at(-1)!);
      sockets.add(page.socket);
      await page.settle();
      return page;
    };
    const pages = { main, irl: await pageOf(irl), gaming: await pageOf(gaming) };
    const alertsOf = (name: keyof typeof pages): Json[] => (pages[name].messages as Json[]).filter(({ t }) => t === "alert");
    const expected = [
      { index: 0, at: { irl: { x: 5, y: 60, sw: 25 } } },
      { index: 1, at: { main: { x: 55, y: 45, sw: 15 }, gaming: { x: 40, y: 50, sw: 20 } } },
      { index: 2, at: { main: { x: 10, y: 20, sw: 30 } } }
    ] as const;
    const seen = { main: 0, irl: 0, gaming: 0 };
    for (const { index, at } of expected) {
      const [name, type, version] = TYPES[index];
      const messageId = `rollback-v0110-${name}`;
      const event = fixtureFor(type, { broadcasterId: channel.id, actorId: `viewer-${name}` });
      expect(await channel.rpc.ingest!(type, version, messageId, Date.now(), event, { isTest: true })).toBe("accepted");
      await channel.rpc.processQueuedAlertForTest!();
      const targets = Object.entries(at) as Array<[keyof typeof pages, Json]>;
      for (const [target] of targets) seen[target] += 1;
      await vi.waitFor(() => expect([alertsOf("main").length, alertsOf("irl").length, alertsOf("gaming").length], name)
        .toEqual([seen.main, seen.irl, seen.gaming]));
      for (const [target, place] of targets) {
        const message = alertsOf(target).at(-1)!;
        expect(message.scene.place, `${name} in ${target}`).toMatchObject(place);
        for (const t of ["started", "done"]) {
          pages[target].socket.send(JSON.stringify({ t, id: message.id, delivery_id: message.delivery_id, reason: "ok" }));
        }
      }
      await vi.waitFor(async () => expect(await sql(channel, "SELECT status FROM event WHERE message_id = ?", messageId))
        .toEqual([{ status: "done" }]));
    }

    // Restoring what was deleted before the way back: the places count again.
    await restore(channel, dDeleted);
    expect((await alertRows(channel)).filter((row) => row.alert_record_id === d.record_id)).toEqual(dRows);
    await restore(channel, sceneDeleted);
    expect((await alertNow(channel, b)).places).toContainEqual({ overlay: pause.key, on: true, place: { x: 1, y: 2, sw: 3 } });

    // Restoring what v0.11.0 recorded. Its print of B knows no scenes, so the plan reports B as changed since then, although
    // nobody touched it: a known limit, which does not stand in the way of restoring.
    const bRows = (await alertRows(channel)).filter((row) => row.alert_record_id === b.record_id);
    expect(element(await check(channel, [bMoved]), b.record_id as string)).toMatchObject({ status: "full", overwrites: {} });
    await restore(channel, bMoved);
    expect((await alertNow(channel, b)).doc.frame).toEqual(frame);
    expect((await alertRows(channel)).filter((row) => row.alert_record_id === b.record_id)).toEqual(bRows);
    await restore(channel, imageDeleted);
    expect((await widgets(channel)).find(({ name }) => name === "Sponsoren")!.places)
      .toMatchObject([{ overlay: "main" }, { overlay: gaming.key, place: { x: 3, y: 4, sw: 20 } }]);
    await restore(channel, settingsSaved);
    expect(await topfiSettings(channel)).toMatchObject({ overlay: gaming.key, embed: { subtitles: false } });
  });
});

// v0.12.0 runs on schema 19 as well and has the same history. What saving a scene as a whole writes has to be nothing it
// would not know: the same tables, the same keys in `kv`, ordinary states in one entry. That it restores such an entry is
// tested with the code here, which is that of v0.12.0 for the history.
describe("Rückfall auf v0.12.0 nach gesammeltem Speichern", () => {
  it("der gemischte Eintrag hat nur bekannte Arten von Ständen und kommt zurück, ohne umzuschalten", async () => {
    const channel = await addChannel();
    const irl = await scene(channel, "IRL");
    const key = irl.key as string;
    const a = await createAlert(channel, "A", { w: 800, h: 600, x: 10, y: 20, sw: 30 });
    await placeIn(channel, irl, a, true, { x: 5, y: 60, sw: 25 });
    const words = await newWidget(channel);
    await placeWidget(channel, words, key, { x: 1, y: 2, sw: 30 });
    await call(channel, "PUT", "/topfi", { embed: { subtitles: false } });
    await call(channel, "PUT", "/topfi/overlay", { overlay: key });
    const topfiBefore = await topfiSettings(channel);
    const rowsBefore = await alertRows(channel);
    const placesBefore = await widgetPlaces(channel);
    const kvKeys = (): Promise<Json[]> => sql(channel, "SELECT key FROM kv ORDER BY key");
    const keysBefore = await kvKeys();
    const seqBefore = await lastSeq(channel);

    const { scene_place: topfi } = await call(channel, "GET", "/topfi") as { scene_place: Json };
    const alert = await alertNow(channel, a);
    const current = (await widgets(channel)).find(({ id }) => id === words.id)!;
    await call204(channel, `/overlays/${key}/content`, {
      size: { from: { w: 1_280, h: 720 }, to: { w: 1_920, h: 1_080 } },
      alerts: [{ id: alert.id, record_id: alert.record_id, on: false, x: { from: 5, to: 50 } }],
      widgets: [{ id: current.id, record_id: current.record_id, shown: true, x: { from: 1, to: 40 } }],
      topfi: { x: { from: topfi.x, to: 25 } }
    });

    const elements = await sql(channel, `SELECT element.seq, element_kind AS kind, state_version AS version
      FROM change_element AS element WHERE element.seq > ? ORDER BY element_kind`, seqBefore);
    expect(elements.map(({ kind }) => kind)).toEqual(["alert", "overlay", "settings", "widget"]);
    expect(new Set(elements.map(({ seq }) => seq)).size).toBe(1);
    const earlier = await sql(channel, "SELECT DISTINCT state_version AS version FROM change_element WHERE seq <= ? AND state_version IS NOT NULL",
      seqBefore);
    expect(new Set(elements.map(({ version }) => version))).toEqual(new Set(earlier.map(({ version }) => version)));
    expect(await kvKeys()).toEqual(keysBefore);
    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: "22" }]);

    await restore(channel, elements[0]!.seq as number);
    expect((await call(channel, "GET", "/overlays")).overlays).toContainEqual(expect.objectContaining({ key, w: 1_280, h: 720 }));
    expect(await alertRows(channel)).toEqual(rowsBefore);
    expect(await widgetPlaces(channel)).toEqual(placesBefore);
    expect(await topfiSettings(channel)).toEqual(topfiBefore);
    // Showing is operation: restoring leaves it as it is.
    expect((await widgets(channel))[0]).toMatchObject({ id: words.id, shown_in: [key] });
  });
});
