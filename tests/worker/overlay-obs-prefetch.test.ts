import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { PREFETCH_LOOKAHEAD } from "../../src/channel/constants";
import { cleanupDeliveryTests, setup, type Attachment, type Page } from "./delivery-fixtures";
import { alertInFirstScene } from "./first-scene";
import { addOverlay, placeAlert } from "./overlays-fixtures";
import { mediaDocument, mediaUrl, videoLayer } from "./personal-media-fixtures";

// Which page switches the scene in OBS, and which pages load the media of the next alert ahead.

afterEach(cleanupDeliveryTests);

const PAGE = ["trim", "after_voice", "voice_parts"];
const OBS = [...PAGE, "obs"];
const EXPIRED = 15_001;

interface TestObject {
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  nextWakeForTest(now: number): Promise<void>;
  runAlarmForTest(): Promise<void>;
  setUserAccessTokenForTest(token: string): Promise<void>;
  setMediaRandomForTest(values: number[]): Promise<void>;
  alertMediaStateForTest(alertId: number): Promise<{ media_last_id: number | null; media_next_id: number | null }>;
}
interface Prefetched { url: string; kind: string; full?: true; start_ms?: number }

/** A channel with the further scenes `irl` and `gaming`; its alert is only in the first scene yet. */
async function channel() {
  const test = await setup();
  const object = test.instance as unknown as TestObject;
  await test.instance.setDeliveryOverlaysForTest(null);
  const irl = await addOverlay(test.channelId, { name: "IRL" });
  const gaming = await addOverlay(test.channelId, { name: "Gaming", w: 1000, h: 2000 });
  const place = (overlay: string, alertId = test.alertId, on = true): Promise<void> =>
    placeAlert(test.channelId, overlay, alertId, { on });
  const query = <T>(statement: string, ...values: Array<string | number>): Promise<T[]> =>
    runInDurableObject(test.stub, (_object, state) => state.storage.sql.exec(statement, ...values).toArray() as T[]);
  return { ...test, object, irl, gaming, place, query };
}

describe("OBS-Szenenwechsel", () => {
  async function obsChannel() {
    const test = await channel();
    const obs = (page: Page) => page.messages.filter(({ t }) => t === "obs");
    /** Pages that were asked, in the order given. */
    const asked = (...pages: Page[]): number[] => pages.map((page) => obs(page).length);
    /** An event whose rule only switches the scene. */
    const change = async (id: string, ...pages: Page[]): Promise<void> => {
      await test.instance.setLegacyRuleActionsForTest(test.ruleId, [{ type: "obs_scene", scene: "Pause" }], []);
      await test.enqueue(id, false);
      await test.instance.runFxForTest();
      await test.settle(...pages);
    };
    const action = async (id: string) => (JSON.parse(String((await test.row(id)).plan)) as
      { actions: Array<Record<string, unknown>> }).actions.find(({ type }) => type === "obs_scene")!;
    const answer = async (page: Page, id: unknown, result: Record<string, unknown> = { ok: true }): Promise<void> => {
      page.socket.send(JSON.stringify({ t: "fx_result", id, ...result }));
      await test.settle(page);
    };
    return { ...test, obs, asked, change, action, answer };
  }

  it.each([["der ersten", "main"], ["einer weiteren", "irl"]])(
    "geht von zwei Seiten mit obs nur an die jüngere, auch in %s Szene", async (_name, younger) => {
      const test = await obsChannel();
      const older = await test.connect(younger === "main" ? test.irl.key : "main", OBS);
      const page = await test.connect(younger === "main" ? "main" : test.irl.key, OBS);
      const without = await test.connect(test.gaming.key, PAGE);
      await test.change("two", older, page, without);
      expect(test.asked(older, page, without)).toEqual([0, 1, 0]);
      await test.answer(page, test.obs(page)[0]!.id);
      expect(await test.action("two")).toMatchObject({ state: "done" });
    });

  it("findet die Seite mit obs auch hinter einer jüngeren Seite derselben Szene", async () => {
    const test = await obsChannel();
    const inObs = await test.connect("main", OBS);
    const preview = await test.connect("main", PAGE);
    await test.change("hidden", inObs, preview);
    expect(test.asked(inObs, preview)).toEqual([1, 0]);
    const { id } = test.obs(inObs)[0]!;
    await test.answer(inObs, id);
    expect(await test.action("hidden")).toMatchObject({ state: "done" });
    // Too late or twice is no reason to close the page either.
    await test.answer(inObs, id);
    expect(await test.attachments()).toHaveLength(2);
  });

  it("fragt ohne obs die Seite der ersten Szene, die selbst antwortet", async () => {
    const test = await obsChannel();
    const main = await test.connect("main", null);
    const irl = await test.connect(test.irl.key, PAGE);
    await test.change("old-page", main, irl);
    expect(test.asked(main, irl)).toEqual([1, 0]);
    await test.answer(main, test.obs(main)[0]!.id, { ok: false, error: "obs_not_configured" });
    expect(await test.action("old-page")).toMatchObject({ state: "failed", error: "obs_not_configured" });
  });

  it("scheitert ohne fragbare Seite: nur eine andere offen oder gar keine", async () => {
    const test = await obsChannel();
    const irl = await test.connect(test.irl.key, PAGE);
    await test.change("other", irl);
    expect(test.asked(irl)).toEqual([0]);
    expect(await test.action("other")).toMatchObject({ state: "failed", error: "obs_not_configured" });

    await test.instance.setAutoResponseFreshnessForTest(irl.helloAt, false);
    await test.change("silent", irl);
    expect(await test.action("silent")).toMatchObject({ state: "failed", error: "overlay_unavailable" });
    await test.close(irl);
    await test.change("none");
    expect(await test.action("none")).toMatchObject({ state: "failed", error: "overlay_unavailable" });
  });

  it("nimmt die Antwort nur von der gefragten Seite und trennt keine andere", async () => {
    const test = await obsChannel();
    const former = await test.connect("main", PAGE);
    const main = await test.connect("main", PAGE);
    const irl = await test.connect(test.irl.key, OBS);
    await test.change("foreign", former, main, irl);
    const { id } = test.obs(irl)[0]!;
    for (const page of [former, main]) await test.answer(page, id);
    expect(await test.action("foreign")).toMatchObject({ state: "running" });
    expect(await test.attachments()).toHaveLength(3);
    await test.answer(irl, id);
    expect(await test.action("foreign")).toMatchObject({ state: "done" });
  });

  it("zählt die Antwort nach einem Neustart des Objekts, auch wenn inzwischen eine jüngere Seite offen ist", async () => {
    const test = await obsChannel();
    const irl = await test.connect(test.irl.key, OBS);
    await test.change("asleep", irl);
    const { id } = test.obs(irl)[0]!;
    await evictDurableObject(test.stub);
    const main = await test.connect("main", OBS);
    await test.answer(main, id);
    expect(await test.action("asleep")).toMatchObject({ state: "running" });
    await test.answer(irl, id);
    expect(await test.action("asleep")).toMatchObject({ state: "done" });
  });

  it("wählt die Seite unmittelbar vor dem Senden", async () => {
    const test = await obsChannel();
    const main = await test.connect("main", OBS);
    const irl = await test.connect(test.irl.key, OBS);
    // The page falls silent while the alarm is being written.
    await runInDurableObject(test.stub, (object) => {
      const target = object as unknown as { nextWake(now?: number): Promise<void>;
        setAutoResponseFreshnessForTest(helloAt: number, fresh: boolean): Promise<void> };
      const nextWake = target.nextWake.bind(target);
      target.nextWake = async (now) => { await nextWake(now); await target.setAutoResponseFreshnessForTest(irl.helloAt, false); };
    });
    await test.change("late", main, irl);
    expect(test.asked(main, irl)).toEqual([1, 0]);
  });
});

describe("Vorladen je Szene", () => {
  async function prefetchChannel() {
    const test = await channel();
    await test.object.setUserAccessTokenForTest("fixture-user-token");
    const loads = (page: Page): Prefetched[][] =>
      page.messages.filter(({ t }) => t === "prefetch").map(({ media }) => media as Prefetched[]);
    const enqueue = async (id: string, alertId = test.alertId): Promise<void> => {
      await test.setAction({ type: "alert", alert_id: alertId });
      await test.enqueue(id);
    };
    const createAlert = async (name: string, media: number[]): Promise<number> => (await alertInFirstScene(test.channelId,
      await test.request("/alerts", "POST", { name,
        doc: mediaDocument([videoLayer(media[0]!, media.length > 1 ? { media_list: { ids: media } } : {})]),
        expected_revision: 0 }, 201))).id as number;
    const video = (name: string): Promise<number> => test.instance.insertMediaForTest("video", name, 5_000);
    /** Time until the alarm that is due next, as the scheduler sees it now. */
    const wakeDelay = async (): Promise<number> => {
      const now = Date.now();
      await test.object.nextWakeForTest(now);
      return (await test.instance.getAlarmForTest())! - now;
    };
    const expectOwnToken = (page: Page, token: string): void => {
      for (const { url } of loads(page).flat()) expect(new URL(url, "https://alertwerk.test").searchParams.get("t")).toBe(token);
    };
    return { ...test, loads, enqueue, createAlert, video, wakeDelay, expectOwnToken };
  }

  /** The name of a file as `insertMediaForTest` puts it into the address, whatever the token. */
  const nameOf = (url: string | undefined): string => /media%2F([^?]+)\?/u.exec(url ?? "")?.[1] ?? "";
  const files = (media: Prefetched[] | undefined): string[] => (media ?? []).map(({ url }) => nameOf(url));

  it("geht an zwei von drei Szenen, je einmal und mit eigenem Token", async () => {
    const test = await prefetchChannel();
    await test.place(test.irl.key);
    const pages = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)] as const;
    const [main, irl, gaming] = pages;
    await test.enqueue("current");
    await test.enqueue("next");
    await test.deliver(...pages);
    expect(pages.map((page) => test.loads(page).length)).toEqual([1, 1, 0]);
    expect(files(test.loads(irl)[0])).toEqual(files(test.loads(main)[0]));
    expect(test.loads(main)[0]!.length).toBeGreaterThan(1);
    test.expectOwnToken(main, test.mainToken);
    test.expectOwnToken(irl, test.irl.token);

    // Neither a further alarm nor a restart of the object asks for it again.
    await evictDurableObject(test.stub);
    await test.instance.suppressAlarmsForTest(false);
    expect(await test.wakeDelay()).toBeGreaterThan(1_000);
    await test.object.runAlarmForTest();
    await test.settle(...pages);
    expect(pages.map((page) => test.loads(page).length)).toEqual([1, 1, 0]);
    expect(gaming.packets).toEqual([]);
  });

  it("geht nur an weitere Szenen, wenn der nächste Alert in der ersten aus ist", async () => {
    const test = await prefetchChannel();
    const other = await test.createAlert("Nur IRL", [await test.video("only-irl")]);
    await test.place("main", other, false);
    await test.place(test.irl.key, other);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await test.enqueue("current");
    await test.enqueue("next", other);
    await test.deliver(main, irl);
    expect(test.loads(main)).toEqual([]);
    expect(files(test.loads(irl)[0])).toEqual(["only-irl"]);
    test.expectOwnToken(irl, test.irl.token);
  });

  it("dreht eine Medienliste durch mehrere Seiten nur einmal weiter, auch wenn eine später dazukommt", async () => {
    const test = await prefetchChannel();
    const ids = [await test.video("a"), await test.video("b"), await test.video("c")];
    const list = await test.createAlert("Liste", ids);
    await test.place(test.irl.key, list);
    await test.place(test.gaming.key, list);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key)];
    await test.enqueue("current");
    await test.enqueue("next", list);
    // The first draw is the last entry, any further one would be the first.
    await test.object.setMediaRandomForTest([0.99, 0, 0, 0]);
    await test.deliver(main, irl);
    const gaming = await test.connect(test.gaming.key);
    await runInDurableObject(test.stub, (object) => { (object as unknown as { prefetchIfDue(): void }).prefetchIfDue(); });
    await test.settle(main, irl, gaming);
    const pages = [main, irl, gaming];
    expect(pages.map((page) => test.loads(page).map((media) => files(media)))).toEqual(pages.map(() => [["c"]]));
    expect(await test.object.alertMediaStateForTest(list)).toMatchObject({ media_last_id: null, media_next_id: ids[2] });

    await test.report(main, "done", main.alerts()[0]!);
    await test.deliver(...pages);
    expect(pages.map((page) => nameOf(mediaUrl(page.alerts().at(-1)!)))).toEqual(pages.map(() => "c"));
  });

  it("nennt den Start des Zuschnitts nur, wenn alle Ziele schneiden können, wie bei der Zustellung", async () => {
    const test = await prefetchChannel();
    const id = await test.video("trimmed");
    await test.request(`/media/${String(id)}`, "PATCH", { trim_start_ms: 1_000, trim_end_ms: 4_000 }, 200);
    const list = await test.createAlert("Zuschnitt", [id, await test.video("other")]);
    await test.query("UPDATE alert SET media_next_id = ? WHERE id = ?", id, list);
    await test.place(test.irl.key, list);
    const [main, irl] = [await test.connect(), await test.connect(test.irl.key, [])];
    await test.enqueue("current");
    await test.enqueue("next", list);
    await test.deliver(main, irl);
    expect(test.loads(main)[0]).toEqual([{ url: expect.any(String) as string, kind: "video", full: true }]);
    expect(test.loads(irl)[0]).toEqual([{ url: expect.any(String) as string, kind: "video", full: true }]);
  });

  it.each([["ein unlesbarer Alert", false], ["ein nicht schreibbarer Merker", true]])(
    "%s löst den Alarm nicht endlos aus", async (_name, unwritable) => {
      const test = await prefetchChannel();
      const other = await test.createAlert("Kaputt", [await test.video("broken")]);
      await test.place(test.irl.key, other);
      const pages = [await test.connect(), await test.connect(test.irl.key)];
      await test.enqueue("current");
      await test.deliver(...pages);
      await test.enqueue("next", other);
      if (unwritable) {
        await runInDurableObject(test.stub, (_object, state) => {
          for (const socket of state.getWebSockets("overlay")) {
            socket.serializeAttachment = () => { throw new Error("attachment unavailable"); };
          }
        });
      } else await test.query("UPDATE alert SET doc = '{' WHERE id = ?", other);
      await test.instance.suppressAlarmsForTest(false);
      expect(await test.wakeDelay()).toBe(0);
      for (let round = 0; round < 3; round += 1) {
        await test.object.runAlarmForTest();
        expect(await test.wakeDelay()).toBeGreaterThan(1_000);
      }
      await test.settle(...pages);
      expect(pages.map((page) => test.loads(page).length)).toEqual(unwritable ? [1, 1] : [0, 0]);
    });

  it("lädt den Alert vor, der wirklich spielt, wenn der vorderste verfallen wird", async () => {
    const test = await prefetchChannel();
    const nowhere = await test.createAlert("Nirgends", [await test.video("nowhere")]);
    const closed = await test.createAlert("Szene zu", [await test.video("closed")]);
    const plays = await test.createAlert("Spielt", [await test.video("plays")]);
    await test.place("main", nowhere, false);
    await test.place("main", closed, false);
    await test.place(test.gaming.key, closed);
    const main = await test.connect();
    await test.enqueue("current");
    await test.enqueue("no-scene", nowhere);
    await test.enqueue("scene-closed", closed);
    await test.query("UPDATE event SET received_at = received_at - ? WHERE message_id = 'scene-closed'", EXPIRED);
    await test.enqueue("next", plays);
    await test.deliver(main);
    expect(test.loads(main).map((media) => files(media))).toEqual([["plays"]]);
    // Loading ahead decides nothing: both still wait for their turn.
    for (const id of ["no-scene", "scene-closed"]) expect(await test.row(id)).toMatchObject({ status: "queued" });

    await test.report(main, "done", main.alerts()[0]!);
    await test.deliver(main);
    expect(mediaUrl(main.alerts().at(-1)!)).toBe(test.loads(main)[0]![0]!.url);
    for (const id of ["no-scene", "scene-closed"]) expect(await test.row(id)).toMatchObject({ status: "expired" });
  });

  it.each([[PREFETCH_LOOKAHEAD - 1, 1], [PREFETCH_LOOKAHEAD + 2, 0]])(
    "sieht nur eine feste Zahl von Ereignissen an: hinter %i, die verfallen, lädt es %i Mal vor", async (expiring, loaded) => {
      const test = await prefetchChannel();
      const nowhere = await test.createAlert("Nirgends", [await test.video("nowhere")]);
      const plays = await test.createAlert("Spielt", [await test.video("plays")]);
      await test.place("main", nowhere, false);
      const main = await test.connect();
      await test.enqueue("current");
      await test.deliver(main);
      for (let index = 0; index < expiring; index += 1) await test.enqueue(`nowhere-${String(index)}`, nowhere);
      await test.enqueue("next", plays);
      await test.instance.suppressAlarmsForTest(false);
      if (loaded > 0) { expect(await test.wakeDelay()).toBe(0); await test.object.runAlarmForTest(); }
      for (let round = 0; round < 3; round += 1) {
        expect(await test.wakeDelay()).toBeGreaterThan(1_000);
        await test.object.runAlarmForTest();
      }
      await test.settle(main);
      expect(test.loads(main)).toHaveLength(loaded);

      await test.instance.suppressAlarmsForTest(true);
      await test.report(main, "done", main.alerts()[0]!);
      await test.deliver(main);
      expect(main.alerts()).toHaveLength(2);
      expect(nameOf(mediaUrl(main.alerts()[1]!))).toBe("plays");
      expect(await test.query("SELECT 1 FROM event WHERE status = 'expired'")).toHaveLength(expiring);
    });

  it("überspringt kein Ereignis, das noch auf seine Szene warten darf", async () => {
    const test = await prefetchChannel();
    const closed = await test.createAlert("Szene zu", [await test.video("closed")]);
    await test.place("main", closed, false);
    await test.place(test.gaming.key, closed);
    const main = await test.connect();
    await test.enqueue("current");
    await test.enqueue("waiting", closed);
    await test.enqueue("next");
    await test.deliver(main);
    expect(test.loads(main)).toEqual([]);

    // Once it has waited in vain, the one behind it is next, and the alarm wakes for that.
    await test.query("UPDATE event SET deadline_at = deadline_at + 60000 WHERE message_id = 'current'");
    await test.instance.suppressAlarmsForTest(false);
    const { received_at: receivedAt } = await test.row("waiting");
    await test.object.nextWakeForTest(Date.now());
    expect(await test.instance.getAlarmForTest()).toBe(Number(receivedAt) + 15_000);
    await test.instance.suppressAlarmsForTest(true);

    // Its page opens in time and gets it.
    const gaming = await test.connect(test.gaming.key);
    await runInDurableObject(test.stub, (object) => { (object as unknown as { prefetchIfDue(): void }).prefetchIfDue(); });
    await test.settle(main, gaming);
    expect(test.loads(main)).toEqual([]);
    expect(files(test.loads(gaming)[0])).toEqual(["closed"]);
    test.expectOwnToken(gaming, test.gaming.token);
  });

  it("merkt sich den Versuch an jeder Seite, die gemeint war, und nur dort", async () => {
    const test = await prefetchChannel();
    await test.place(test.irl.key);
    const pages = [await test.connect(), await test.connect(test.irl.key), await test.connect(test.gaming.key)];
    await test.enqueue("current");
    await test.enqueue("next");
    await test.deliver(...pages);
    const attachments = await test.attachments() as Array<Attachment>;
    const keyOf = (overlay?: string) => attachments.find((attachment) => attachment.overlay === overlay)!.prefetchKey;
    expect(keyOf()).toEqual(expect.any(String));
    expect(keyOf(test.irl.key)).toBe(keyOf());
    expect(keyOf(test.gaming.key)).toBeUndefined();
  });
});
