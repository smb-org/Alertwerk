import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signLink } from "../../src/crypto";
import type { WorkerEnvironment } from "../../src/index";
import type { AlertDocument } from "../../src/shared/types";
import { testActor } from "./actor";
import { CAPS, cleanupDeliveryTests, FRAME, setup, type Page } from "./delivery-fixtures";
import type { AlertMessage } from "./personal-media-fixtures";
import { addOverlay, openPage, placeAlert, removeOverlay, type AlertPlace, type TestOverlay } from "./overlays-fixtures";

// Alerts and scenes as the tables hold them, without the targets that other tests of the delivery hand in.

afterEach(cleanupDeliveryTests);

const MAIN_SIZE = { w: 1920, h: 1080 };
const MAIN_PLACE = { scene: MAIN_SIZE, x: FRAME.x, y: FRAME.y, sw: FRAME.sw };
const PLACE = { x: 5, y: 60, sw: 30 };
const OTHER = { x: 70, y: 10, sw: 25 };
const size = ({ w, h }: TestOverlay) => ({ w, h });

/** A channel with the further scenes `irl` and `gaming`; the alert is only in the first scene yet. */
async function channel(options: { ordered?: boolean } = {}) {
  const test = await setup(options);
  await test.instance.setDeliveryOverlaysForTest(null);
  const irl = await addOverlay(test.channelId, { name: "IRL" });
  const gaming = await addOverlay(test.channelId, { name: "Gaming", w: 1000, h: 2000 });
  const tokens = [test.mainToken, irl.token, gaming.token];
  const place = (overlay: string, at: AlertPlace = {}): Promise<void> =>
    placeAlert(test.channelId, overlay, test.alertId, at);
  const sql = (statement: string, ...values: Array<string | number>): Promise<void> =>
    runInDurableObject(test.stub, (_object, state) => { state.storage.sql.exec(statement, ...values); });
  const recordId = await runInDurableObject(test.stub, (_object, state) => state.storage.sql.exec<{ record_id: string }>(
    "SELECT record_id FROM alert WHERE id = ?", test.alertId).one().record_id);
  /** Deletes the alert. Another one may get its id. */
  const deleteAlert = async (idTaken = false): Promise<void> => {
    if (idTaken) await sql("UPDATE alert SET record_id = ? WHERE id = ?", crypto.randomUUID(), test.alertId);
    else await sql("DELETE FROM alert WHERE id = ?", test.alertId);
  };
  const setFrame = (frame: AlertDocument["frame"] | null): Promise<void> => frame
    ? sql("UPDATE alert SET doc = json_set(doc, '$.frame', json(?)) WHERE id = ?", JSON.stringify(frame), test.alertId)
    : sql("UPDATE alert SET doc = json_remove(doc, '$.frame') WHERE id = ?", test.alertId);
  /** Every media address in the whole message has the token of the page's own scene, and no other token is in it. */
  const expectOwnToken = (page: Page, token: string): void => {
    expect(page.packets.length).toBeGreaterThan(0);
    for (const packet of page.packets) {
      expect(new Set([...packet.matchAll(/[?&]t=([^"&\\]+)/gu)].map((match) => match[1]))).toEqual(new Set([token]));
      for (const other of tokens) if (other !== token) expect(packet).not.toContain(other);
    }
  };
  const count = (...pages: Page[]): number[] => pages.map((page) => page.packets.length);
  const places = (...pages: Page[]) => pages.map((page) => page.alerts().at(-1)?.scene.place);
  /** All of these pages report the end of the alert they got last. */
  const finish = async (...pages: Page[]): Promise<void> => {
    for (const page of pages) await test.report(page, "done", page.alerts().at(-1)!);
  };
  /** Plays the alert on these pages to its end. */
  const played = async (id: string, ...pages: Page[]): Promise<void> => {
    await test.enqueue(id);
    await test.deliver(...pages);
    await finish(...pages);
    expect(await test.row(id)).toMatchObject({ status: "done", deadline_at: null });
  };
  const replayAnswer = async (id: string, status: number): Promise<Record<string, unknown>> =>
    test.request(`/events/${String((await test.row(id)).seq)}/replay`, "POST", {}, status);
  const replay = async (id: string): Promise<string> => (await replayAnswer(id, 202)).message_id as string;
  const plan = async (id: string) => JSON.parse(String((await test.row(id)).plan)) as Record<string, unknown>;
  return { ...test, irl, gaming, place, sql, recordId, deleteAlert, setFrame, expectOwnToken, count, places, finish, played,
    replay, replayAnswer, plan };
}

describe("Zustellung nach den Tabellen", () => {
  it("geht an genau die Szenen, in denen der Alert an ist, mit eigenem Platz und Token", async () => {
    const test = await channel({ ordered: true });
    await test.place(test.irl.key, PLACE);
    await test.place(test.gaming.key, { on: false, ...OTHER });
    const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    await test.enqueue("two");
    await test.deliver(main, irl, gaming);

    expect(test.count(main, irl, gaming)).toEqual([1, 1, 0]);
    expect(test.places(main, irl)).toEqual([MAIN_PLACE, { scene: size(test.irl), ...PLACE }]);
    expect(irl.alerts()[0]!.scene.canvas).toEqual({ w: FRAME.w, h: FRAME.h });
    expect(irl.alerts()[0]!.scene.voice_order?.parts).toHaveLength(2);
    test.expectOwnToken(main, test.mainToken);
    test.expectOwnToken(irl, test.irl.token);

    const render = await test.render("two");
    expect(render).toMatchObject({ alert_record_id: test.recordId, overlay_places: { [test.irl.key]: PLACE } });
    expect(render.overlays).toEqual({ main: "sent", [test.irl.key]: "sent" });
    expect(render.overlay_places).toEqual({ [test.irl.key]: PLACE });
    expect(JSON.stringify(render)).not.toContain(test.irl.token);
  });

  it("spielt nur in weiteren Szenen, wenn der Alert in der ersten aus ist", async () => {
    const test = await channel();
    await test.place("main", { on: false });
    await test.place(test.irl.key, PLACE);
    await test.place(test.gaming.key, OTHER);
    const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    await test.enqueue("further");
    await test.deliver(main, irl, gaming);
    expect(test.count(main, irl, gaming)).toEqual([0, 1, 1]);
    expect(test.places(irl, gaming)).toEqual([{ scene: size(test.irl), ...PLACE }, { scene: size(test.gaming), ...OTHER }]);
    test.expectOwnToken(irl, test.irl.token);
    test.expectOwnToken(gaming, test.gaming.token);
  });

  it("schreibt mit nur der ersten Szene keine Plätze ins Ereignis", async () => {
    const test = await channel();
    const main = await test.connect();
    await test.enqueue("main-only");
    await test.deliver(main);
    const render = await test.render("main-only");
    expect(render).toMatchObject({ alert_record_id: test.recordId, overlays: { main: "sent" } });
    expect(render).not.toHaveProperty("overlay_places");
  });

  it.each([
    ["mit frame an dessen Platz", true, { x: FRAME.x, y: FRAME.y, sw: FRAME.sw }, { w: FRAME.w, h: FRAME.h }],
    ["ohne frame links oben über die volle Breite", false, { x: 0, y: 0, sw: 100 }, MAIN_SIZE]
  ])("zeigt einen Alert ohne eigenen Platz in der Szene %s", async (_name, framed, at, canvas) => {
    const test = await channel();
    if (!framed) await test.setFrame(null);
    await test.place(test.gaming.key);
    const [main, gaming] = [await test.connect(), await test.connect(test.gaming.key)];
    await test.enqueue("no-place");
    await test.deliver(main, gaming);
    expect(test.places(main, gaming)).toEqual([framed ? MAIN_PLACE : undefined, { scene: size(test.gaming), ...at }]);
    expect(gaming.alerts()[0]!.scene.canvas).toEqual(canvas);
  });

  it("nimmt eine Szene ohne Token nicht als Ziel", async () => {
    const test = await channel();
    await test.place(test.irl.key, PLACE);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    // A new link whose token is not there yet.
    await test.sql("UPDATE overlay SET link_id = ? WHERE record_id = ?", "x".repeat(26), test.irl.key);
    await test.enqueue("no-token");
    await test.deliver(main, irl);
    expect(test.count(main, irl)).toEqual([1, 0]);
    expect((await test.render("no-token")).overlays).toEqual({ main: "sent" });
  });

  it("zählt die Zeile einer unbekannten Szene nicht und lässt sie stehen", async () => {
    const test = await channel();
    await test.place(test.irl.key, PLACE);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await removeOverlay(test.channelId, test.irl.key);
    await test.enqueue("unknown");
    await test.deliver(main, irl);
    expect(test.count(main, irl)).toEqual([1, 0]);
    expect(await runInDurableObject(test.stub, (_object, state) =>
      state.storage.sql.exec("SELECT overlay FROM overlay_alert WHERE overlay <> 'main'").toArray())).toEqual([{ overlay: test.irl.key }]);
  });

  it("nimmt beim Senden den Stand von dann, wenn der Alert wartend umgeschaltet wird", async () => {
    const test = await channel();
    await test.place(test.irl.key, PLACE);
    const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    await test.enqueue("waiting");
    await test.place(test.irl.key, { on: false, ...PLACE });
    await test.place(test.gaming.key, OTHER);
    await test.deliver(main, irl, gaming);
    expect(test.count(main, irl, gaming)).toEqual([1, 0, 1]);
  });

  it("nimmt beim Senden den Stand von dann, wenn der Alert in der Vorbereitung umgeschaltet wird", async () => {
    const test = await channel();
    await test.place(test.irl.key, PLACE);
    const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    const work = await test.prepare("preparing");
    await test.place("main", { on: false });
    await test.place(test.irl.key, OTHER);
    await test.place(test.gaming.key, PLACE);
    await work.finish(main, irl, gaming);
    expect(test.count(main, irl, gaming)).toEqual([0, 1, 1]);
    expect(test.places(irl)).toEqual([{ scene: size(test.irl), ...OTHER }]);
    expect((await test.render("preparing")).overlays).toEqual({ [test.irl.key]: "sent", [test.gaming.key]: "sent" });
  });

  describe("wird der Alert in der Vorbereitung verschoben,", () => {
    const MOVED = { ...FRAME, x: 55, y: 5, sw: 33 };
    const place = { x: MOVED.x, y: MOVED.y, sw: MOVED.sw };
    const resize = (test: Awaited<ReturnType<typeof channel>>, w: number, h: number): Promise<void> => test.sql(`INSERT INTO kv (key, value)
      VALUES ('config', ?) ON CONFLICT (key) DO UPDATE SET value = json_set(value, '$.alert_box', json(?))`,
    JSON.stringify({ alert_box: { preset: "custom", w, h } }), JSON.stringify({ preset: "custom", w, h }));

    it("gilt der neue Platz, auch wo er keinen eigenen hat", async () => {
      const test = await channel();
      await test.place(test.irl.key, { on: true });
      await test.place(test.gaming.key, OTHER);
      const pages = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
      const work = await test.prepare("moved");
      await test.setFrame(MOVED);
      await work.finish(...pages);
      expect(test.places(...pages)).toEqual([{ scene: MAIN_SIZE, ...place }, { scene: size(test.irl), ...place }, { scene: size(test.gaming), ...OTHER }]);
      expect((await test.render("moved")).overlay_places).toEqual({ [test.irl.key]: place, [test.gaming.key]: OTHER });
    });

    it("gilt mit ihm auch die neue Größe der Szene, und ohne ihn sie allein", async () => {
      const test = await channel();
      const main = await test.connect();
      const work = await test.prepare("both");
      await test.setFrame(MOVED);
      await resize(test, 1_000, 500);
      await work.finish(main);
      expect(test.places(main)).toEqual([{ scene: { w: 1_000, h: 500 }, ...place }]);
      await test.finish(main);
      const next = await test.prepare("size");
      await resize(test, 600, 600);
      await next.finish(main);
      expect(test.places(main)).toEqual([{ scene: { w: 600, h: 600 }, ...place }]);
    });

    it("bekommt einer ohne Platz den neuen, und einer verliert seinen", async () => {
      const test = await channel();
      const main = await test.connect();
      await test.played("framed", main);
      await test.setFrame(null);
      const work = await test.prepare("gets");
      await test.setFrame(MOVED);
      await work.finish(main);
      expect(test.places(main)).toEqual([{ scene: MAIN_SIZE, ...place }]);
      await test.finish(main);
      const next = await test.prepare("loses");
      await test.setFrame(null);
      await next.finish(main);
      const { packets } = main;
      await test.finish(main);
      await test.played("whole", main);
      const [lost, whole] = main.alerts().slice(-2);
      expect(packets.length).toBeGreaterThan(0);
      expect(lost!.scene).toEqual(whole!.scene);
    });

    it("aber seine Ebenen dazu, spielt er wie vorbereitet", async () => {
      const test = await channel();
      await test.place(test.irl.key, { on: true });
      const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
      const work = await test.prepare("edited");
      await test.setFrame(MOVED);
      await test.sql("UPDATE alert SET doc = json_set(doc, '$.layers[0].x', 77) WHERE id = ?", test.alertId);
      await work.finish(main, irl);
      const { x, y, sw } = FRAME;
      expect(test.places(main, irl)).toEqual([MAIN_PLACE, { scene: size(test.irl), x, y, sw }]);
    });
  });

  it.each([["Ansage und Nachricht als Teile", undefined], ["ein Audio am Anfang", ["trim"]]])(
    "gibt der neuen Seite der ersten Szene nach einem neuen Link auch die Sprache mit dem neuen Token: %s", async (_name, caps) => {
      const test = await channel({ ordered: true });
      await test.place(test.irl.key, PLACE);
      const [main, irl] = [await test.connect("main", caps), await test.connect(test.irl.key, caps)];
      const work = await test.prepare("rotated");
      const object = test.instance as unknown as { rotateLink(role: string, actor: unknown): Promise<number> };
      const generation = await object.rotateLink("overlay", testActor);
      const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, test.channelId, "o", generation);
      const renewed = await openPage((request) => test.instance.fetch(request), token, { caps: caps ?? CAPS });
      await renewed.settle();
      await work.finish(irl);
      await renewed.settle();
      renewed.socket.close();
      expect(test.count(main, irl)).toEqual([0, 1]);
      test.expectOwnToken(irl, test.irl.token);
      const alerts = renewed.messages.filter(({ t }) => t === "alert") as unknown as AlertMessage[];
      expect(alerts.map(({ scene }) => [Boolean(scene.tts), scene.voice_order?.parts.length ?? 0])).toEqual([[true, caps ? 0 : 2]]);
      const packets = alerts.map((alert) => JSON.stringify(alert));
      expect(new Set([...packets[0]!.matchAll(/[?&]t=([^"&\\]+)/gu)].map((match) => match[1]))).toEqual(new Set([token]));
      expect(JSON.stringify(await test.render("rotated"))).not.toContain(test.mainToken);
    });

  it("legt zurück, wenn der Alert in der Vorbereitung überall ausgeschaltet wird, und spielt nach dem Einschalten", async () => {
    const test = await channel();
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    const work = await test.prepare("off");
    await test.place("main", { on: false });
    await work.finish(main, irl);
    expect(test.count(main, irl)).toEqual([0, 0]);
    expect(await test.row("off")).toMatchObject({ status: "queued", deadline_at: null });
    await test.place(test.irl.key, PLACE);
    await test.deliver(main, irl);
    expect(test.count(main, irl)).toEqual([0, 1]);
  });

  it.each([["gelöscht", false], ["durch einen anderen mit derselben Nummer ersetzt", true]])(
    "ein Alert, der in der Vorbereitung %s wird, kommt in keine andere Szene", async (_name, idTaken) => {
      const test = await channel();
      await test.place("main", { on: false });
      await test.place(test.irl.key, PLACE);
      const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
      const work = await test.prepare("gone");
      await test.deleteAlert(idTaken);
      await work.finish(main, irl);
      expect(test.count(main, irl)).toEqual([0, 1]);
      expect(await test.render("gone")).toMatchObject({ alert_record_id: test.recordId });
    });

  it("eine Seite, die mittendrin dazukommt, spielt erst ab dem nächsten mit", async () => {
    const test = await channel();
    await test.place(test.irl.key, PLACE);
    const main = await test.connect();
    await test.enqueue("current");
    await test.enqueue("next");
    await test.deliver(main);
    const irl = await test.connect(test.irl.key);
    await test.expectTaken(main, irl);
    await test.finish(main);
    await test.expectFree(main, irl);
    expect(test.count(main, irl)).toEqual([2, 1]);
  });
});

describe("Erneut abspielen", () => {
  it("spielt, solange es den Alert gibt, in seinen heutigen Szenen am heutigen Platz", async () => {
    const test = await channel({ ordered: true });
    await test.place(test.irl.key, PLACE);
    const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    await test.played("original", main, irl);
    const original = main.alerts()[0]!;
    await test.place(test.irl.key, { on: false, ...PLACE });
    await test.place(test.gaming.key, OTHER);
    await test.setFrame({ ...FRAME, x: 1, y: 2, sw: 3 });

    const id = await test.replay("original");
    expect(await test.plan(id)).toMatchObject({ actions: [],
      replay_alert: { record_id: test.recordId, overlays: { main: null, [test.irl.key]: PLACE } } });
    const queued = await test.render(id);
    for (const key of ["overlays", "overlay_places", "alert_record_id"]) expect(queued).not.toHaveProperty(key);
    await test.deliver(main, irl, gaming);

    expect(test.count(main, irl, gaming)).toEqual([2, 1, 1]);
    expect(test.places(main, gaming)).toEqual([{ scene: MAIN_SIZE, x: 1, y: 2, sw: 3 }, { scene: size(test.gaming), ...OTHER }]);
    expect({ ...main.alerts()[1]!.scene, place: original.scene.place }).toEqual(original.scene);
    for (const [page, token] of [[main, test.mainToken], [irl, test.irl.token], [gaming, test.gaming.token]] as const) {
      test.expectOwnToken(page, token);
    }
    expect(await test.render(id)).toMatchObject({ alert_record_id: test.recordId,
      overlays: { main: "sent", [test.gaming.key]: "sent" }, overlay_places: { [test.gaming.key]: OTHER } });
  });

  it("nimmt der ersten Szene den Platz, wenn der Alert heute keinen mehr hat", async () => {
    const test = await channel();
    const main = await test.connect();
    await test.played("original", main);
    await test.setFrame(null);
    await test.replay("original");
    await test.deliver(main);
    expect(test.count(main)).toEqual([2]);
    expect(main.alerts()[1]!.scene).not.toHaveProperty("place");
  });

  it.each([["gelöscht", false], ["seine Nummer hat ein anderer", true]])(
    "Alert %s: nur in den Szenen von damals, je am Platz von damals", async (_name, idTaken) => {
      const test = await channel({ ordered: true });
      await test.place(test.irl.key, PLACE);
      const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
      await test.played("original", main, irl);
      // What the rows say today does not count for a deleted alert.
      await test.place(test.irl.key, { on: false, ...OTHER });
      await test.place(test.gaming.key, OTHER);
      await test.deleteAlert(idTaken);
      const id = await test.replay("original");
      await test.deliver(main, irl, gaming);
      expect(test.count(main, irl, gaming)).toEqual([2, 2, 0]);
      expect(main.alerts()[1]!.scene).toEqual(main.alerts()[0]!.scene);
      expect(irl.alerts()[1]!.scene).toEqual(irl.alerts()[0]!.scene);
      test.expectOwnToken(main, test.mainToken);
      test.expectOwnToken(irl, test.irl.token);
      expect(await test.render(id)).toMatchObject({ alert_record_id: test.recordId, overlay_places: { [test.irl.key]: PLACE } });
    });

  it.each(["offen", "geschlossen"])(
    "Alert gelöscht, lief nur in einer weiteren Szene, diese ist %s: die erste bekommt nichts", async (state) => {
      const test = await channel();
      await test.place("main", { on: false });
      await test.place(test.irl.key, PLACE);
      const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
      await test.played("original", irl);
      await test.deleteAlert();
      if (state === "geschlossen") await test.close(irl);
      const id = await test.replay("original");
      await test.deliver(...(state === "offen" ? [main, irl] : [main]));
      expect(test.count(main, irl)).toEqual([0, state === "offen" ? 2 : 1]);
      expect(await test.row(id)).toMatchObject({ status: state === "offen" ? "playing" : "queued" });
    });

  it("Alert gelöscht und eine von zwei Szenen weg: nur in der anderen, am alten Platz", async () => {
    const test = await channel();
    await test.place("main", { on: false });
    await test.place(test.irl.key, PLACE);
    await test.place(test.gaming.key, OTHER);
    const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    await test.played("original", irl, gaming);
    await test.deleteAlert();
    await removeOverlay(test.channelId, test.irl.key);
    await test.replay("original");
    await test.deliver(main, irl, gaming);
    expect(test.count(main, irl, gaming)).toEqual([0, 1, 2]);
    expect(test.places(gaming)).toEqual([{ scene: size(test.gaming), ...OTHER }]);
    test.expectOwnToken(gaming, test.gaming.token);
  });

  it("Alert gelöscht und keine der Szenen mehr da: lehnt ab, legt nichts an und zählt nicht", async () => {
    const test = await channel();
    await test.place("main", { on: false });
    await test.place(test.irl.key, PLACE);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await test.played("original", irl);
    await test.deleteAlert();
    await removeOverlay(test.channelId, test.irl.key);
    const stored = () => runInDurableObject(test.stub, (_object, state) => ({
      events: state.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM event").one().n,
      rate: state.storage.sql.exec("SELECT value FROM kv WHERE key = 'event_replay_rate'").toArray()
    }));
    const before = await stored();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      expect(await test.replayAnswer("original", 409)).toEqual({ error: "replay_overlay_gone" });
    }
    expect(await stored()).toEqual(before);
    await test.settle(main);
    expect(test.count(main)).toEqual([0]);
  });

  it("Alert wird gelöscht, während der Replay wartet: wie ein gelöschter, entschieden beim Zustellen", async () => {
    const test = await channel();
    await test.place(test.irl.key, PLACE);
    const [main, irl, gaming] = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    await test.played("original", main, irl);
    await test.place("main", { on: false });
    await test.place(test.gaming.key, OTHER);
    await test.place(test.irl.key, OTHER);
    await test.replay("original");
    await test.deleteAlert();
    await test.deliver(main, irl, gaming);
    expect(test.count(main, irl, gaming)).toEqual([2, 2, 0]);
    expect(test.places(main, irl)).toEqual([MAIN_PLACE, { scene: size(test.irl), ...PLACE }]);
  });

  it.each(["zugestellt", "nie zugestellt"])("ein Replay eines Replays, der %s wurde, übernimmt Alert, Szenen und Plätze", async (first) => {
    const test = await channel();
    await test.place("main", { on: false });
    await test.place(test.irl.key, PLACE);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await test.played("original", irl);
    await test.deleteAlert();
    const once = await test.replay("original");
    if (first === "zugestellt") {
      await test.deliver(main, irl);
      await test.finish(irl);
    } else {
      await test.sql("UPDATE event SET status = 'expired' WHERE message_id = ?", once);
    }
    const twice = await test.replay(once);
    expect((await test.plan(twice)).replay_alert).toEqual({ record_id: test.recordId, overlays: { [test.irl.key]: PLACE } });
    await test.deliver(main, irl);
    expect(test.count(main, irl)).toEqual([0, first === "zugestellt" ? 3 : 2]);
    expect(test.places(irl)).toEqual([{ scene: size(test.irl), ...PLACE }]);
    test.expectOwnToken(irl, test.irl.token);
  });

  it.each<[string, AlertDocument["frame"] | null]>([
    ["am anderen Platz", { ...FRAME, x: 1, y: 2, sw: 3 }], ["ohne Platz", null]
  ])("ein Replay eines Replays, der in der ersten Szene %s lief, spielt nach dem Löschen wie dieser", async (_name, frame) => {
    const test = await channel({ ordered: true });
    const main = await test.connect();
    await test.played("original", main);
    await test.setFrame(frame);
    const once = await test.replay("original");
    await test.deliver(main);
    await test.finish(main);
    await test.deleteAlert();
    await test.replay(once);
    await test.deliver(main);
    await test.finish(main);
    // The original keeps its own place.
    await test.replay("original");
    await test.deliver(main);

    const place = frame ? { scene: MAIN_SIZE, x: 1, y: 2, sw: 3 } : undefined;
    expect(main.alerts().map(({ scene }) => scene.place)).toEqual([MAIN_PLACE, place, place, MAIN_PLACE]);
    const [original, first, second, last] = main.alerts().map(({ scene }) => scene);
    expect(second).toEqual(first);
    expect({ ...second, place: MAIN_PLACE }).toEqual(original);
    expect(last).toEqual(original);
    // Of the stored scene only the place differs.
    const { scene: stored } = await test.render("original") as { scene: Record<string, unknown> };
    const { scene: replayed } = await test.render(once) as { scene: Record<string, unknown> };
    expect({ ...replayed, place: MAIN_PLACE }).toEqual(stored);
    if (!frame) expect(replayed).not.toHaveProperty("place");
  });

  it("eine Zeile ohne Identität spielt in der ersten Szene am gespeicherten Platz, was auch immer ihre Nummer heute meint", async () => {
    const test = await channel();
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await test.played("original", main);
    await test.sql("UPDATE event SET render = json_remove(render, '$.alert_record_id') WHERE message_id = 'original'");
    await test.place("main", { on: false });
    await test.place(test.irl.key, PLACE);
    await test.setFrame({ ...FRAME, x: 1 });
    const id = await test.replay("original");
    expect(await test.plan(id)).not.toHaveProperty("replay_alert");
    await test.deliver(main, irl);
    expect(test.count(main, irl)).toEqual([2, 0]);
    expect(main.alerts()[1]!.scene).toEqual(main.alerts()[0]!.scene);
    expect(await test.render(id)).not.toHaveProperty("alert_record_id");
  });
});

describe("Ein started, das zu spät kommt", () => {
  const stops = (page: Page) => page.messages.filter((message) => message.t === "stop");

  /** Two pages of which only `main` holds the alert, already sent. */
  async function running() {
    const test = await channel();
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await test.enqueue("current");
    await test.enqueue("next");
    await test.deliver(main);
    return { ...test, main, irl, alert: main.alerts()[0]! };
  }

  it.each(["kein Halter", "andere delivery_id", "Frist vorbei"])("%s: genau ein stop an genau diese Seite", async (why) => {
    const test = await running();
    const { main, irl, alert } = test;
    if (why !== "Frist vorbei") await test.passDeadline();
    else await test.sql("UPDATE event SET deadline_at = ? WHERE message_id = 'current'", Date.now() - 1);
    if (why === "andere delivery_id") await test.expectFree(main);
    const rows = [await test.row("current"), await test.row("next")];
    await test.report(main, "started", alert);
    await test.settle(main, irl);
    expect(stops(main)).toEqual([{ t: "stop", delivery_id: alert.delivery_id }]);
    expect(stops(irl)).toEqual([]);
    expect([await test.row("current"), await test.row("next")]).toEqual(rows);
    expect(main.socket.readyState).toBe(WebSocket.OPEN);

    // The page answers with `done`, which never asks for another stop.
    await test.report(main, "done", alert, "stopped");
    await test.settle(main, irl);
    expect(stops(main)).toHaveLength(1);
  });

  it("die laufende Zustellung bekommt kein stop, auch nicht doppelt oder von einer Szene ohne den Alert", async () => {
    const test = await running();
    await test.report(test.main, "started", test.alert);
    await test.report(test.main, "started", test.alert);
    await test.report(test.irl, "started", test.alert);
    await test.settle(test.main, test.irl);
    expect([...stops(test.main), ...stops(test.irl)]).toEqual([]);
    expect(await test.row("current")).toMatchObject({ status: "playing", started_seen: 1 });
  });

  it("eine fertige Szene bekommt kein stop, solange eine andere spielt", async () => {
    const test = await channel();
    await test.place(test.irl.key, PLACE);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await test.enqueue("current");
    await test.deliver(main, irl);
    const alert = main.alerts()[0]!;
    await test.report(main, "done", alert);
    await test.report(main, "started", alert);
    await test.settle(main, irl);
    expect(stops(main)).toEqual([]);
    await vi.waitFor(async () => expect((await test.render("current")).overlays)
      .toEqual({ main: "done", [test.irl.key]: "sent" }));
  });
});
