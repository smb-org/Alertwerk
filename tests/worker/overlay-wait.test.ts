import { env, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decideQueueTurn, type QueueHead } from "../../src/channel/delivery";
import { createLinkId, createSessionCookie } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import { testActor } from "./actor";
import { cleanupDeliveryTests, setup, type Page } from "./delivery-fixtures";
import { alertInFirstScene } from "./first-scene";
import { addOverlay, placeAlert, removeOverlay } from "./overlays-fixtures";
import { uniqueTwitchId } from "./test-ids";

// What becomes of an alert whose turn it is while it has no page to play on, and that the alarm wakes once for it.

afterEach(cleanupDeliveryTests);

const WAIT = 15_000;
const TTL = 120_000;

interface WaitObject {
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  setUserAccessTokenForTest(token: string): Promise<void>;
  nextWakeForTest(now: number): Promise<void>;
  addWebhookTarget(name: string, url: string, actor: unknown): Promise<{ ok: boolean; targetId?: string }>;
}

/**
 * A channel with the alerts `a` and `b`, both on in the first scene, and with a clock that only `at` and `ticks` move.
 * Alarms do not fire by themselves: `ticks` runs those that are due, in their order, and counts them.
 */
async function channel(options: { further?: boolean } = {}) {
  const test = await setup();
  const object = test.instance as unknown as WaitObject;
  await test.instance.setDeliveryOverlaysForTest(null);
  await object.setUserAccessTokenForTest("fixture-user-token");
  const irl = options.further === false ? null : await addOverlay(test.channelId, { name: "IRL" });
  const query = <T>(statement: string, ...values: Array<string | number>): Promise<T[]> =>
    runInDurableObject(test.stub, (_object, state) => state.storage.sql.exec(statement, ...values).toArray() as T[]);
  const [{ doc }] = await query<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", test.alertId) as [{ doc: string }];
  const b = (await alertInFirstScene(test.channelId, await test.request("/alerts", "POST",
    { name: "Anderer", doc: JSON.parse(doc) as unknown, expected_revision: 0 }, 201))).id as number;
  const a = test.alertId;
  const place = (overlay: string, alertId: number, on = true): Promise<void> => placeAlert(test.channelId, overlay, alertId, { on });
  /** The alert is only in the further scene. */
  const onlyIrl = async (alertId: number): Promise<void> => {
    await place("main", alertId, false);
    await place(irl!.key, alertId);
  };
  const enqueue = async (id: string, alertId: number, more: unknown[] = [], isTest = true): Promise<void> => {
    await test.instance.setLegacyRuleActionsForTest(test.ruleId, more,
      [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }]);
    await test.enqueue(id, isTest);
  };
  const outcome = async (id: string) => {
    const row = await test.row(id);
    const render = row.render === null ? null : JSON.parse(String(row.render)) as { reason?: string; at?: number };
    return { status: row.status, reason: render?.reason ?? null };
  };
  const expiredAfter = async (id: string): Promise<number> =>
    Number((await test.render(id)).at) - Number((await test.row(id)).received_at);

  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  /** Moves the clock to `ms` after the start and runs nothing. */
  const at = (ms: number): void => { vi.setSystemTime(start + ms); };
  /** The times of the alarms up to `ms` after the start, each run at its time. */
  const ticks = async (ms: number, ...pages: Page[]): Promise<number[]> => {
    const ran: number[] = [];
    // Waiting for a page moves the clock a little further than `at` did.
    const until = Math.max(Date.now(), start + ms);
    await test.instance.drainBackgroundWorkForTest();
    for (;;) {
      const next = await test.instance.getAlarmForTest();
      if (next === null || next > until) break;
      vi.setSystemTime(Math.max(Date.now(), next));
      ran.push(Date.now() - start);
      expect(await runDurableObjectAlarm(test.stub)).toBe(true);
      await test.settle(...pages);
      if (ran.length > 40) throw new Error("alarm_loop");
    }
    vi.setSystemTime(Math.max(Date.now(), until));
    return ran;
  };
  const wake = (): Promise<void> => object.nextWakeForTest(Date.now());
  await object.suppressAlarmsForTest(false);
  await wake();
  // What an active channel does on its first alarms has nothing to do with the queue.
  await ticks(0);
  return { ...test, object, irl: irl!, a, b, query, place, onlyIrl, enqueue, enqueueRule: (id: string) => test.enqueue(id, false), outcome, expiredAfter, start, at, ticks, wake };
}

describe("decideQueueTurn", () => {
  const head = (patch: Partial<QueueHead>): QueueHead =>
    ({ receivedAt: 1_000, topfi: false, enabled: true, open: false, othersOpen: false, ...patch });

  it.each<[string, Partial<QueueHead>, ReturnType<typeof decideQueueTurn>]>([
    ["eine Seite ist offen", { open: true, othersOpen: true }, { state: "play", expiresAt: 1_000 + TTL, reason: "queue_ttl" }],
    ["keine Seite ist offen", {}, { state: "wait", expiresAt: 1_000 + TTL, reason: "queue_ttl" }],
    ["nur eine andere Szene ist offen", { othersOpen: true }, { state: "wait", expiresAt: 1_000 + WAIT, reason: "scene_closed" }],
    ["nirgends eingeschaltet", { enabled: false }, { state: "wait", expiresAt: 1_000, reason: "no_scene" }],
    ["nirgends eingeschaltet, andere offen", { enabled: false, othersOpen: true },
      { state: "wait", expiresAt: 1_000, reason: "no_scene" }],
    ["Topfi kann noch", { topfi: true, enabled: false, othersOpen: true }, { state: "topfi" }]
  ])("%s", (_name, patch, turn) => expect(decideQueueTurn(head(patch))).toEqual(turn));
});

describe("Die Szene des Alerts ist zu, eine andere offen", () => {
  it("acht verfallen 15 s nach Eingang, der neunte spielt sofort", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    const waiting = Array.from({ length: 8 }, (_, index) => `closed-${String(index)}`);
    for (const [index, id] of waiting.entries()) { test.at(index * 10); await test.enqueue(id, test.a); }
    test.at(80);
    await test.enqueue("open", test.b);

    expect(await test.ticks(WAIT - 1, main)).toEqual([]);
    for (const id of waiting) expect(await test.outcome(id)).toMatchObject({ status: "queued" });
    const ran = await test.ticks(WAIT + 100, main);
    expect(ran[0]).toBeGreaterThanOrEqual(WAIT);
    expect(ran.length).toBeLessThanOrEqual(waiting.length + 1);
    for (const id of waiting) {
      expect(await test.outcome(id)).toEqual({ status: "expired", reason: "scene_closed" });
      const after = await test.expiredAfter(id);
      expect(after).toBeGreaterThanOrEqual(WAIT);
      expect(after).toBeLessThan(WAIT + 1_000);
    }
    expect(await test.outcome("open")).toMatchObject({ status: "playing" });
    expect(main.alerts().map(({ id }) => id)).toEqual([String((await test.row("open")).seq)]);
  });

  it("verfallen zusammen in einem Durchlauf, wenn die Bühne so lange belegt war", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("current", test.b);
    expect(await test.ticks(0, main)).toHaveLength(1);
    await test.query("UPDATE event SET deadline_at = ? WHERE message_id = 'current'", test.start + 40_000);
    for (const id of ["closed-1", "closed-2"]) await test.enqueue(id, test.a);
    await test.enqueue("open", test.b);
    expect(await test.ticks(20_000, main)).toHaveLength(1); // The media of the next alert are loaded ahead.
    expect(await test.outcome("closed-1")).toMatchObject({ status: "queued" });

    await test.report(main, "done", main.alerts()[0]!);
    expect(await test.ticks(20_000, main)).toHaveLength(1);
    for (const id of ["closed-1", "closed-2"]) {
      expect(await test.outcome(id)).toEqual({ status: "expired", reason: "scene_closed" });
    }
    expect(main.alerts()).toHaveLength(2);
    expect(await test.outcome("open")).toMatchObject({ status: "playing" });
  });

  it("öffnet die Szene rechtzeitig, spielt er dort", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("late", test.a);
    expect(await test.ticks(10_000, main)).toEqual([]);
    const irl = await test.connect(test.irl.key);
    await test.wake();
    expect(await test.ticks(10_100, main, irl)).toHaveLength(1);
    expect([main.packets.length, irl.packets.length]).toEqual([0, 1]);
    expect(await test.outcome("late")).toMatchObject({ status: "playing" });
  });

  it("öffnet die Szene nach den 15 s, aber vor dem fälligen Durchlauf, spielt er noch dort", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("due", test.a);
    test.at(WAIT + 1_000);
    const irl = await test.connect(test.irl.key);
    expect(await test.outcome("due")).toMatchObject({ status: "queued" });
    expect(await test.ticks(WAIT + 1_100, main, irl)).toHaveLength(1);
    expect([main.packets.length, irl.packets.length]).toEqual([0, 1]);
    expect(await test.outcome("due")).toMatchObject({ status: "playing" });
  });

  it("schließt auch die andere, gelten 120 s; öffnet sie wieder, zählen die 15 s ab Eingang", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("first", test.a);
    test.at(5_000);
    await test.close(main);
    expect(await test.ticks(60_000)).toEqual([]);
    expect(await test.outcome("first")).toMatchObject({ status: "queued" });

    const again = await test.connect();
    expect(await test.ticks(60_000, again)).toHaveLength(1);
    expect(await test.outcome("first")).toEqual({ status: "expired", reason: "scene_closed" });
    // From the start on: waiting for a page can move the clock a little before the event comes in.
    expect(Number((await test.render("first")).at) - test.start).toBeGreaterThanOrEqual(60_000);
  });

  it("ein nicht fälliges Ereignis weckt nicht, auch nicht nach einem Alarm zwischendurch", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("waiting", test.a);
    const due = Number((await test.row("waiting")).received_at) + WAIT;
    expect(await test.instance.getAlarmForTest()).toBe(due);
    for (const ms of [1_000, 7_000, 14_000]) {
      test.at(ms);
      expect(await runDurableObjectAlarm(test.stub)).toBe(true);
      expect(await test.instance.getAlarmForTest()).toBe(due);
      await test.sayHello(main);
      await test.settle(main);
      expect(await test.instance.getAlarmForTest()).toBe(due);
    }
    expect(await test.outcome("waiting")).toMatchObject({ status: "queued" });
    expect(await test.ticks(WAIT + 100, main)).toHaveLength(1);
  });

  it("eine andere Seite ohne frisches Lebenszeichen zählt nicht als offen und löst keine Schleife aus", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("waiting", test.a);
    await test.instance.setAutoResponseFreshnessForTest(main.helloAt, false);
    expect(await test.ticks(WAIT + 100, main)).toHaveLength(1);
    expect(await test.outcome("waiting")).toMatchObject({ status: "queued" });
    expect(await test.instance.getAlarmForTest()).toBe(Number((await test.row("waiting")).received_at) + TTL);
  });
});

describe("Gar keine Seite offen", () => {
  it.each([["mit einer weiteren Szene", true], ["mit nur einer Szene", false]])("120 s, %s", async (_name, further) => {
    const test = await channel({ further });
    if (further) await test.onlyIrl(test.a);
    await test.enqueue("alone", test.a);
    expect(await test.ticks(TTL - 1)).toEqual([]);
    expect(await test.outcome("alone")).toMatchObject({ status: "queued" });
    expect(await test.ticks(TTL + 100)).toHaveLength(1);
    expect(await test.outcome("alone")).toEqual({ status: "expired", reason: "queue_ttl" });
  });

  it("nur eine Szene und jeder Alert an: er wartet über 15 s hinaus und spielt, sobald sie öffnet", async () => {
    const test = await channel({ further: false });
    for (const [id, alertId] of [["one", test.a], ["two", test.b]] as const) await test.enqueue(id, alertId);
    expect(await test.ticks(60_000)).toEqual([]);
    const main = await test.connect();
    await test.ticks(60_000, main);
    expect(await test.outcome("one")).toMatchObject({ status: "playing", reason: null });
    expect(await test.outcome("two")).toMatchObject({ status: "queued", reason: null });
  });
});

describe("In keiner Szene eingeschaltet", () => {
  it.each([["zwei Szenen, Seite offen", true, true], ["zwei Szenen, keine Seite", false, true],
    ["eine Szene, Seite offen", true, false], ["eine Szene, keine Seite", false, false]])(
    "verfällt sofort, Chat, Zähler und Webhook laufen: %s", async (_name, open, further) => {
      const test = await channel({ further });
      await test.place("main", test.a, false);
      const target = await test.object.addWebhookTarget("Fixture", "https://discord.com/api/webhooks/1/fake-token", testActor);
      await test.instance.setFetchFixturesForTest([
        { path: "/helix/chat/messages", body: { data: [{ message_id: "sent", is_sent: true }] } }, { status: 200, body: {} }]);
      const pages = open ? [await test.connect()] : [];
      await test.enqueue("nowhere", test.a, [{ type: "counter", counter: "tore", delta: 1 },
        { type: "chat_reply", mode: "fixed", text: "Danke" },
        { type: "webhook", target_id: target.targetId, template: "Hallo" }], false);
      const ran = await test.ticks(1_000, ...pages);
      expect(ran.length).toBeGreaterThan(0);
      expect(ran.length).toBeLessThanOrEqual(3);

      expect(await test.outcome("nowhere")).toEqual({ status: "expired", reason: "no_scene" });
      expect(await test.expiredAfter("nowhere")).toBeLessThan(1_000);
      expect((await test.render("nowhere")).fx).toEqual(expect.arrayContaining(
        ["counter", "chat_reply", "webhook"].map((type) => expect.objectContaining({ type, state: "done" }) as unknown)));
      expect(await test.query("SELECT value FROM counter WHERE name = 'tore'")).toEqual([{ value: 1 }]);
      expect(pages.flatMap((page) => page.packets)).toEqual([]);
    });

  it("auch bei scene_closed laufen die Aktionen, und zwar gleich", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("closed", test.a, [{ type: "counter", counter: "tore", delta: 1 }], false);
    await test.ticks(100, main);
    expect(await test.outcome("closed")).toMatchObject({ status: "queued" });
    expect(await test.query("SELECT value FROM counter WHERE name = 'tore'")).toEqual([{ value: 1 }]);
    await test.ticks(WAIT + 100, main);
    expect(await test.outcome("closed")).toEqual({ status: "expired", reason: "scene_closed" });
    expect((await test.render("closed")).fx).toContainEqual(expect.objectContaining({ type: "counter", state: "done" }));
  });

  it("eine eingeschaltete Szene ohne Token zählt als eingeschaltet, auch wenn sie kein Ziel ist", async () => {
    const test = await channel();
    // Written past the fixture, so the object has no token for it, as without a LINK_KEY.
    await test.query("INSERT INTO overlay (record_id, name, w, h, link_id, updated_at) VALUES ('no-token', 'X', 1, 1, ?, 0)",
      createLinkId());
    await test.place("main", test.a, false);
    await test.place("no-token", test.a);
    await test.enqueue("no-token", test.a);
    expect(await test.ticks(WAIT + 100)).toEqual([]);
    expect(await test.outcome("no-token")).toMatchObject({ status: "queued" });
    const main = await test.connect();
    expect(await test.ticks(WAIT + 100, main)).toHaveLength(1);
    expect(await test.outcome("no-token")).toEqual({ status: "expired", reason: "scene_closed" });
  });

  it("ein wartender Replay, dessen letzte Szene verschwindet", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const irl = await test.connect(test.irl.key);
    await test.enqueue("original", test.a);
    await test.ticks(0, irl);
    await test.report(irl, "done", irl.alerts()[0]!);
    await test.close(irl);
    await test.query("DELETE FROM alert WHERE id = ?", test.a);
    const { message_id: replay } = await test.request(
      `/events/${String((await test.row("original")).seq)}/replay`, "POST", {}, 202) as { message_id: string };
    await test.ticks(100);
    expect(await test.outcome(replay)).toMatchObject({ status: "queued" });
    await removeOverlay(test.channelId, test.irl.key);
    await test.wake();
    expect(await test.ticks(100)).toHaveLength(1);
    expect(await test.outcome(replay)).toEqual({ status: "expired", reason: "no_scene" });
  });
});

describe("Nach einer Änderung spielt der nächste ohne weiteren Anstoß", () => {
  /** After the change one alarm drops the first and plays the second. */
  async function expectNext(test: Awaited<ReturnType<typeof channel>>, main: Page): Promise<void> {
    await test.wake();
    expect(await test.ticks(100, main)).toHaveLength(1);
    expect(await test.outcome("first")).toEqual({ status: "expired", reason: "no_scene" });
    expect(await test.outcome("second")).toMatchObject({ status: "playing" });
    expect(main.alerts().map(({ id }) => id)).toEqual([String((await test.row("second")).seq)]);
  }

  it("nur eine Szene, der vorderste ist in main aus", async () => {
    const test = await channel({ further: false });
    const main = await test.connect();
    await test.place("main", test.a, false);
    await test.enqueue("first", test.a);
    await test.enqueue("second", test.b);
    await expectNext(test, main);
  });

  it("der vorderste wird ausgeschaltet, während er auf seine geschlossene Szene wartet", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("first", test.a);
    await test.enqueue("second", test.b);
    expect(await test.ticks(50, main)).toEqual([]);
    await test.place(test.irl.key, test.a, false);
    await expectNext(test, main);
  });

  it("die schon geschlossene Szene, auf die er wartet, wird gelöscht", async () => {
    const test = await channel();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueue("first", test.a);
    await test.enqueue("second", test.b);
    expect(await test.ticks(50, main)).toEqual([]);
    await removeOverlay(test.channelId, test.irl.key);
    await expectNext(test, main);
  });
});

describe("Topfi", () => {
  /** The fallback alert is `a`; Topfi refuses the event and allows the fallback. */
  async function withTopfi() {
    const test = await channel();
    await test.instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `v1:${"A".repeat(43)}=`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await test.instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await test.request("/topfi", "PUT", { enabled: true }, 200);
    await test.instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: { ready: true, reason: null, busy: false, current_job: null, budget: { available: true } } },
      { path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
        body: { reason: "unsupported_type", fallback: "allowed" } }
    ]);
    await test.setAction({ type: "topfi", fallback_alert_id: test.a, after_busy: "fallback" });
    return test;
  }

  it("der Auftrag verfällt nicht nach 15 s, sein Ersatz-Alert schon", async () => {
    const test = await withTopfi();
    await test.onlyIrl(test.a);
    const main = await test.connect();
    await test.enqueueRule("job");
    test.at(WAIT + 5_000);
    await test.instance.processQueuedAlertForTest();
    expect(await test.outcome("job")).toMatchObject({ status: "queued" });

    const ran = await test.ticks(WAIT + 6_000, main);
    expect(ran.length).toBeLessThanOrEqual(5);
    const calls = await runInDurableObject(test.stub, async (object) =>
      (await (object as unknown as { fetchCallsForTest(): Promise<Array<{ url: string }>> }).fetchCallsForTest()).map(({ url }) => url));
    expect(calls).toContain("https://topfi.example/api/v1/events");
    expect(await test.outcome("job")).toEqual({ status: "expired", reason: "scene_closed" });
    expect(main.packets).toEqual([]);
  });

  it("Topfi bekommt den Auftrag auch, wenn der Ersatz-Alert in keiner Szene an ist", async () => {
    const test = await withTopfi();
    await test.place("main", test.a, false);
    const main = await test.connect();
    await test.enqueueRule("job");
    await test.instance.processQueuedAlertForTest();
    expect(await test.outcome("job")).toMatchObject({ status: "queued" });
    await test.ticks(1_000, main);
    expect(await test.outcome("job")).toEqual({ status: "expired", reason: "no_scene" });
    expect((await test.render("job")).topfi).toMatchObject({ state: "local", reason: "unsupported_type" });
  });
});

describe("Alert-Test", () => {
  const testEnv = env as unknown as WorkerEnvironment;

  it("lehnt einen Alert ab, der in keiner Szene an ist, und nimmt ihn danach wieder an", async () => {
    const test = await channel();
    const ingest = (id: string, options: Record<string, unknown>): Promise<string> => test.instance.ingest("channel.cheer", "1", id,
      Date.now(), fixtureFor("channel.cheer", { broadcasterId: test.channelId }), { isTest: true, ...options });
    await test.place("main", test.a, false);
    expect(await ingest("nowhere", { forceAlertId: test.a })).toBe("alert_not_in_scene");
    expect(await test.instance.eventByMessageIdForTest("nowhere")).toBeNull();
    // A test of a rule is no test of the alert, it expires like any other event.
    expect(await ingest("rule", { forceRuleId: test.ruleId })).toBe("accepted");
    await test.ticks(100);
    expect(await test.outcome("rule")).toEqual({ status: "expired", reason: "no_scene" });

    await test.place(test.irl.key, test.a);
    expect(await ingest("irl", { forceAlertId: test.a })).toBe("accepted");
  });

  it("antwortet über die Route mit 409", async () => {
    const test = await channel();
    await test.place("main", test.a, false);
    const directory = env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<{ epoch: number }>;
      storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
      addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
    };
    const login = `wait_${uniqueTwitchId()}`.slice(0, 25);
    const { epoch } = await directory.touchUser(test.channelId, login);
    await directory.storeIdentityToken(test.channelId, "fixture-identity-token", Date.now());
    await directory.addChannel({ broadcasterId: test.channelId, login, displayName: login, createdBy: test.channelId });
    const now = Math.floor(Date.now() / 1_000);
    const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
      { uid: test.channelId, login, epoch, exp: now + 86_400 }, now)).split(";")[0]!;
    const send = (alertId: number): Promise<Response> => handleRequest(new Request(
      `https://alertwerk.test/api/c/${test.channelId}/test`, { method: "POST",
        headers: { origin: "https://alertwerk.test", "content-type": "application/json", cookie },
        body: JSON.stringify({ type: "channel.cheer", force_alert_id: alertId }) }), testEnv);
    const refused = await send(test.a);
    expect([refused.status, await refused.json()]).toEqual([409, { error: "alert_not_in_scene" }]);
    expect((await send(test.b)).status).toBe(202);
  });
});
