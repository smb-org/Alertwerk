import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { actorHeaders } from "./actor";
import { CAPS, cleanupDeliveryTests, setup } from "./delivery-fixtures";
import { addOverlay, openPage, placeAlert, removeOverlay } from "./overlays-fixtures";

// What status, event log and event detail say about the scenes, with one scene and with two.

afterEach(cleanupDeliveryTests);

interface Status {
  overlay_socket: { connected: boolean; count: number; ready: boolean; trim_outdated: boolean; order_outdated: boolean;
    volume_outdated: boolean };
  scenes: Array<{ key: string; name: string; connected: boolean; count: number }>;
}

const PLACE = { x: 5, y: 60, sw: 30 };

async function channel() {
  const test = await setup({ ordered: true });
  await test.instance.setDeliveryOverlaysForTest(null);
  const status = () => (test.instance as unknown as { actionStatus(): Promise<Status> }).actionStatus();
  const get = async <T>(path: string): Promise<T> => {
    const response = await test.instance.fetch(new Request(`https://channel.internal${path}`, { headers: actorHeaders() }));
    expect(response.status).toBe(200);
    return await response.json() as T;
  };
  /** The second scene, which holds the alert too. */
  const second = async () => {
    const irl = await addOverlay(test.channelId, { name: "IRL" });
    await placeAlert(test.channelId, irl.key, test.alertId, PLACE);
    return irl;
  };
  const listed = async (id: string) => (await get<{ events: Array<Record<string, unknown>> }>("/events"))
    .events.find((event) => event.message_id === id)!;
  const overlays = async (id: string): Promise<unknown> =>
    (await get<{ playback: { overlays: unknown } }>(`/events/${String((await test.row(id)).seq)}`)).playback.overlays;
  return { ...test, status, second, listed, overlays };
}

const socket = (connected: boolean, count: number, ready: boolean, outdated = false) =>
  ({ connected, count, ready, trim_outdated: outdated, order_outdated: outdated, volume_outdated: false });
const main = (count: number) => ({ key: "main", name: "Hauptszene", connected: count > 0, count });

describe("GET /status", () => {
  it("nennt mit einer Szene die Hauptszene und lässt overlay_socket, wie er war", async () => {
    const test = await channel();
    expect(await test.status()).toMatchObject({ overlay_socket: socket(false, 0, false), scenes: [main(0)] });
    await test.connect();
    expect(await test.status()).toMatchObject({ overlay_socket: socket(true, 1, true), scenes: [main(1)] });
  });

  it("gilt als verbunden und bereit, sobald es eine Szene ist", async () => {
    const test = await channel();
    const irl = await test.second();
    const entry = (count: number) => ({ key: irl.key, name: "IRL", connected: count > 0, count });
    expect((await test.status()).scenes).toEqual([main(0), entry(0)]);

    await openPage((request) => test.instance.fetch(request), irl.token, { hello: false });
    expect(await test.status()).toMatchObject({ overlay_socket: socket(true, 1, false), scenes: [main(0), entry(1)] });
    const page = await openPage((request) => test.instance.fetch(request), irl.token, { caps: CAPS });
    await page.settle();
    expect(await test.status()).toMatchObject({ overlay_socket: socket(true, 2, true), scenes: [main(0), entry(2)] });
  });

  it("meldet eine veraltete Seite irgendeiner Szene", async () => {
    const test = await channel();
    const irl = await test.second();
    await test.connect();
    expect((await test.status()).overlay_socket).toEqual(socket(true, 1, true));
    const page = await openPage((request) => test.instance.fetch(request), irl.token);
    await page.settle();
    expect((await test.status()).overlay_socket).toEqual(socket(true, 2, true, true));
  });
});

describe("GET /events/:seq", () => {
  it("nennt je Szene den Stand, mit einer Szene nur die Hauptszene", async () => {
    const test = await channel();
    const page = await test.connect();
    await test.enqueue("one");
    expect(await test.overlays("one")).toEqual([]);
    await test.deliver(page);
    expect(await test.overlays("one")).toEqual([{ key: "main", name: "Hauptszene", state: "sent", place: null }]);
    await test.report(page, "done", page.alerts()[0]!);
    expect(await test.overlays("one")).toEqual([{ key: "main", name: "Hauptszene", state: "done", place: null }]);
  });

  it("nennt zwei Szenen, eine gelöschte ohne Namen", async () => {
    const test = await channel();
    const irl = await test.second();
    const first = await test.connect();
    const other = await test.connect(irl.key);
    await test.enqueue("two");
    await test.deliver(first, other);
    await test.report(other, "started", other.alerts()[0]!);
    expect(await test.overlays("two")).toEqual([
      { key: "main", name: "Hauptszene", state: "sent", place: null },
      { key: irl.key, name: "IRL", state: "started", place: PLACE }]);
    await removeOverlay(test.channelId, irl.key);
    expect(await test.overlays("two")).toEqual([
      { key: "main", name: "Hauptszene", state: "sent", place: null },
      { key: irl.key, name: null, state: "started", place: PLACE }]);
  });

  it("nennt den Platz, an dem gesendet wurde, nicht den heutigen", async () => {
    const test = await channel();
    const irl = await test.second();
    const other = await test.connect(irl.key);
    await test.enqueue("moved");
    await test.deliver(other);
    await placeAlert(test.channelId, irl.key, test.alertId, { x: 70, y: 10, sw: 25 });
    expect(await test.overlays("moved")).toContainEqual({ key: irl.key, name: "IRL", state: "sent", place: PLACE });
  });

  it("nennt keinen Platz, wenn die Angabe fehlt oder unlesbar ist", async () => {
    const test = await channel();
    const irl = await test.second();
    const first = await test.connect();
    const other = await test.connect(irl.key);
    await test.enqueue("broken");
    await test.deliver(first, other);
    const places = async (stored: unknown): Promise<unknown> => {
      await runInDurableObject(test.stub, (_object, state) => {
        state.storage.sql.exec("UPDATE event SET render = json_set(render, '$.overlay_places', json(?)) WHERE message_id = 'broken'",
          JSON.stringify(stored));
      });
      return (await test.overlays("broken") as Array<{ key: string; place: unknown }>).map(({ key, place }) => [key, place]);
    };
    const none = [["main", null], [irl.key, null]];
    for (const stored of [null, "kaputt", [PLACE], {}, { [irl.key]: null }, { [irl.key]: { x: 5, y: "60", sw: 30 } },
      { [irl.key]: { x: 5, y: 60 } }]) expect(await places(stored)).toEqual(none);
    // The place in the first scene is the one of the stored scene, whatever stands here.
    expect(await places({ main: PLACE, [irl.key]: { ...PLACE, mehr: 1 } })).toEqual([["main", null], [irl.key, PLACE]]);
    await runInDurableObject(test.stub, (_object, state) => {
      state.storage.sql.exec("UPDATE event SET render = json_remove(render, '$.overlay_places') WHERE message_id = 'broken'");
    });
    expect(await test.overlays("broken")).toMatchObject([{ place: null }, { place: null }]);
  });
});

describe("GET /events", () => {
  it("nennt mit einer Szene nie still_playing", async () => {
    const test = await channel();
    const page = await test.connect();
    await test.enqueue("one");
    await test.deliver(page);
    expect(await test.listed("one")).not.toHaveProperty("still_playing");
    await test.report(page, "done", page.alerts()[0]!);
    expect(await test.listed("one")).toMatchObject({ status: "done" });
    expect(await test.listed("one")).not.toHaveProperty("still_playing");
  });

  it("nennt still_playing, solange eine andere Szene die Bühne hält", async () => {
    const test = await channel();
    const irl = await test.second();
    const first = await test.connect();
    const other = await test.connect(irl.key);
    await test.enqueue("two");
    await test.deliver(first, other);
    expect(await test.listed("two")).not.toHaveProperty("still_playing");
    await test.report(first, "done", first.alerts()[0]!);
    expect(await test.listed("two")).toMatchObject({ status: "done", still_playing: true });
    await test.report(other, "done", other.alerts()[0]!);
    expect(await test.listed("two")).not.toHaveProperty("still_playing");
  });

  it("nennt je Szene, an die der Alert ging, den Stand und sonst nichts", async () => {
    const test = await channel();
    const irl = await test.second();
    const first = await test.connect();
    const other = await test.connect(irl.key);
    await test.enqueue("two");
    expect(await test.listed("two")).not.toHaveProperty("overlays");
    await test.deliver(first, other);
    await test.report(first, "done", first.alerts()[0]!);
    expect((await test.listed("two")).overlays).toEqual([{ key: "main", state: "done" }, { key: irl.key, state: "sent" }]);
    await removeOverlay(test.channelId, irl.key);
    expect((await test.listed("two")).overlays).toEqual([{ key: "main", state: "done" }, { key: irl.key, state: "sent" }]);
  });

  it("lässt overlays weg, wo die Angabe fehlt, und liest eine kaputte wie die Einzelansicht", async () => {
    const test = await channel();
    const page = await test.connect();
    await test.enqueue("old");
    await test.deliver(page);
    const store = (render: string) => runInDurableObject(test.stub, (_object, state) => {
      state.storage.sql.exec(`UPDATE event SET render = ${render} WHERE message_id = 'old'`);
    });
    await store("json_set(render, '$.overlays', json('{\"main\":\"anders\"}'))");
    expect((await test.listed("old")).overlays).toEqual([{ key: "main", state: "sent" }]);
    await store("json_remove(render, '$.overlays')");
    expect(await test.listed("old")).not.toHaveProperty("overlays");
    await store("'{kaputt'");
    expect(await test.listed("old")).not.toHaveProperty("overlays");
  });

  it("nennt still_playing nicht für delegated mit offener Frist", async () => {
    const test = await channel();
    await test.enqueue("topfi");
    await runInDurableObject(test.stub, (_object, state) => {
      state.storage.sql.exec("UPDATE event SET status = 'delegated', deadline_at = ? WHERE message_id = 'topfi'",
        Date.now() + 60_000);
    });
    expect(await test.listed("topfi")).toMatchObject({ status: "delegated" });
    expect(await test.listed("topfi")).not.toHaveProperty("still_playing");
  });
});
