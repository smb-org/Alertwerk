import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextPrefetchKey } from "../../src/channel/prefetch";
import { actorHeaders } from "./actor";
import {
  cleanupPersonalMedia, imageLayer, mediaDocument, mediaUrl, person, personalAlert, setupPersonalMedia, videoLayer,
  type Overlay, type PersonalMediaChannel, type PersonalMediaFixture
} from "./personal-media-fixtures";

afterEach(cleanupPersonalMedia);

const BOTH = [["mit Medienliste", true], ["ohne Medienliste", false]] as const;

interface Prefetched { url: string; kind: string; full?: true; start_ms?: number }
interface AlarmChannel extends PersonalMediaChannel {
  runAlarmForTest(deadlineMs?: number): Promise<void>;
  nextWakeForTest(now: number): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
}

const alarms = (test: PersonalMediaFixture) => test.instance as AlarmChannel;
const prefetches = (overlay: Overlay): Prefetched[][] =>
  overlay.messages.filter((message) => message.t === "prefetch").map((message) => message.media as Prefetched[]);
/** Namen der Medien einer Nachricht, wie `insertMediaForTest` sie in den Pfad schreibt. */
const names = (media: Prefetched[] | undefined): string[] =>
  (media ?? []).map(({ url }) => /media%2F([^?]+)\?/u.exec(url)![1]!);

/** Alarme werden gestellt, laufen aber nur von Hand. */
async function setup(): Promise<PersonalMediaFixture> {
  const test = await setupPersonalMedia();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new URL(String(input)).pathname.endsWith("/oauth2/token")
    ? Response.json({ access_token: "fixture-app-token", expires_in: 3_600 }) : Response.json({ data: [] })));
  await test.instance.suppressAlarmsForTest(false);
  return test;
}

/** Belegt die Bühne mit dem Alert einer anderen Person. */
async function occupy(test: PersonalMediaFixture, userId = "1002") {
  await test.enqueue("playing", userId);
  return test.deliver();
}

async function wakeDelay(test: PersonalMediaFixture): Promise<number> {
  const now = Date.now();
  await alarms(test).nextWakeForTest(now);
  return (await alarms(test).getAlarmForTest())! - now;
}

/** Schlüssel, den `prefetchOnce` nach dem letzten Versuch an der Verbindung abgelegt hat. */
const storedKey = (test: PersonalMediaFixture): Promise<string | undefined> => runInDurableObject(test.stub, (instance) =>
  ((instance as unknown as { getOwner(role: "overlay"): WebSocket }).getOwner("overlay").deserializeAttachment() as
    { prefetchKey?: string }).prefetchKey);

/** Ob `prefetchTarget` gerade einen Versuch verlangt. */
const isDue = (test: PersonalMediaFixture): Promise<boolean> => runInDurableObject(test.stub, (instance) =>
  (instance as unknown as { prefetchTarget(now: number): WebSocket | null }).prefetchTarget(Date.now()) !== null);

/** Liest den Schlüssel und zählt dabei die schreibenden Anweisungen. */
const readKey = (test: PersonalMediaFixture) => runInDurableObject(test.stub, (_instance, state) => {
  let writes = 0;
  const sql = { exec: (query: string, ...bindings: SqlStorageValue[]) => {
    if (!/^\s*SELECT/u.test(query)) writes += 1;
    return state.storage.sql.exec(query, ...bindings);
  } } as unknown as SqlStorage;
  return { key: nextPrefetchKey(sql), writes };
});

/** Ein Versuch ist fällig; danach verlangt weder `prefetchTarget` noch ein weiterer Alarm einen zweiten. */
async function expectSingleAttempt(test: PersonalMediaFixture, sent: number): Promise<void> {
  expect(await isDue(test)).toBe(true);
  expect(await wakeDelay(test)).toBe(0);
  await alarms(test).runAlarmForTest();
  const key = await storedKey(test);
  expect(key).toEqual(expect.any(String));
  for (let round = 0; round < 3; round += 1) {
    expect(await isDue(test)).toBe(false);
    expect(await readKey(test)).toEqual({ key, writes: 0 });
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
    await alarms(test).runAlarmForTest();
    expect(await storedKey(test)).toBe(key);
  }
  expect(prefetches(test.overlay)).toHaveLength(sent);
}

const preload = async (test: PersonalMediaFixture, id: string): Promise<unknown> =>
  ((await test.plan(id)).personal_media as { preload?: number }).preload;

describe("Vorladen des Videos der Person", () => {
  it.each(BOTH)("lädt es ganz und zuerst, und die Auswahl spielt es (%s)", async (_name, list) => {
    const test = await setup();
    const { alertId, own, videos, layer } = await personalAlert(test, { list });
    await test.instance.setAlertDocRawForTest(alertId, JSON.stringify(mediaDocument([
      imageLayer(await test.image("backdrop")), layer])));
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    const media = await test.instance.alertMediaStateForTest(alertId);
    await test.instance.setMediaRandomForTest([0, 0.99]);
    const playing = await occupy(test, "1001");
    const last = await test.lastPlayed();
    expect(last).toEqual([["1001", videos[0]]]);

    await test.enqueue("next");
    const before = await test.plan("next");
    await expectSingleAttempt(test, 1);
    expect(prefetches(test.overlay)[0]).toEqual([
      { url: expect.stringContaining("media%2Fb?") as string, kind: "video", full: true },
      { url: expect.stringContaining("media%2Fbackdrop?") as string, kind: "image" }]);
    // Geschrieben ist nur der Vorschlag.
    expect(await test.plan("next")).toEqual({ ...before,
      personal_media: { user_id: "1001", media_ids: videos, preload: videos[1] } });
    expect(await test.lastPlayed()).toEqual(last);
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual(media);

    await test.finish("playing", playing);
    expect(mediaUrl(await test.deliver())).toBe(prefetches(test.overlay)[0]![0]!.url);
    expect(await test.chosen("next")).toBe(videos[1]);
  });

  it("schlägt das zuletzt gespielte Video nie vor, außer es ist das einzige", async () => {
    const test = await setup();
    const { alertId, videos } = await personalAlert(test, { durations: [5_000, 5_000, 5_000] });
    await occupy(test);
    await test.setLastPlayed(JSON.stringify([["1001", videos[0]], ["1003", videos[0]]]));
    await test.instance.setMediaRandomForTest([0, 0]);
    await test.enqueue("several");
    await expectSingleAttempt(test, 1);
    expect(await preload(test, "several")).toBe(videos[1]);

    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1003", [videos[0]!])]);
    await test.enqueue("single", "1003");
    await test.sql("UPDATE event SET priority = 1 WHERE message_id = 'single'");
    await expectSingleAttempt(test, 2);
    expect(await preload(test, "single")).toBe(videos[0]);
  });

  it("weicht aus, wenn ein Ereignis derselben Person mit genau diesem Video überholt", async () => {
    const test = await setup();
    const { videos } = await personalAlert(test);
    await test.instance.setMediaRandomForTest([0, 0, 0, 0]);
    const playing = await occupy(test);
    await test.enqueue("overtaken");
    await expectSingleAttempt(test, 1);
    await test.enqueue("overtaking");
    await test.sql("UPDATE event SET priority = 1 WHERE message_id = 'overtaking'");
    await expectSingleAttempt(test, 2);
    expect([await preload(test, "overtaken"), await preload(test, "overtaking")]).toEqual([videos[0], videos[0]]);

    await test.finish("playing", playing);
    const overtaking = await test.deliver();
    expect(await test.chosen("overtaking")).toBe(videos[0]);
    // Ein vorhandener Vorschlag bleibt, erst die Auswahl weicht aus.
    await vi.waitFor(() => expect(prefetches(test.overlay)).toHaveLength(3));
    expect(await isDue(test)).toBe(false);
    expect(await preload(test, "overtaken")).toBe(videos[0]);
    await test.finish("overtaking", overtaking);
    await test.deliver();
    expect(await test.chosen("overtaken")).toBe(videos[1]);
  });

  it("lädt die verbindliche Wahl des Ereignisses vor einem Vorschlag und schreibt dann nichts", async () => {
    const test = await setup();
    const { alertId, videos } = await personalAlert(test, { durations: [5_000, 5_000, 5_000] });
    await occupy(test);
    await test.enqueue("bound");
    await test.patchPlan("bound", "$.personal_media.preload", videos[1]);
    await test.patchPlan("bound", "$.personal_media.choice", { alert_id: alertId, layer_id: "clip", media_id: videos[2] });
    const plan = await test.plan("bound");
    await expectSingleAttempt(test, 1);
    expect(names(prefetches(test.overlay)[0])).toEqual(["c"]);
    expect(await test.plan("bound")).toEqual(plan);

    // Eine Wahl für einen anderen Alert zählt nicht, der vorhandene Vorschlag schon.
    await test.patchPlan("bound", "$.personal_media.choice.alert_id", alertId + 1);
    await expectSingleAttempt(test, 2);
    expect(names(prefetches(test.overlay)[1])).toEqual(["b"]);
  });

  it("behält den Schlüssel einer Wahl, die inzwischen das zuletzt gespielte Video ist", async () => {
    const test = await setup();
    const { alertId, videos } = await personalAlert(test);
    await occupy(test);
    await test.enqueue("bound");
    await test.patchPlan("bound", "$.personal_media.choice", { alert_id: alertId, layer_id: "clip", media_id: videos[0] });
    await expectSingleAttempt(test, 1);
    const key = await storedKey(test);
    // Wie beim Vorschlag weicht erst die Auswahl aus.
    await test.setLastPlayed(JSON.stringify([["1001", videos[0]]]));
    expect(await isDue(test)).toBe(false);
    expect(await readKey(test)).toEqual({ key, writes: 0 });
  });

  it("lädt ab dem Zuschnitt und nach dessen Änderung genau einmal neu", async () => {
    const test = await setup();
    const { videos } = await personalAlert(test, { durations: [20_000] });
    await occupy(test);
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    expect(prefetches(test.overlay)[0]![0]).not.toHaveProperty("start_ms");
    await test.request(`/media/${String(videos[0])}`, "PATCH", { trim_start_ms: 4_000, trim_end_ms: 15_000 }, 200);
    await expectSingleAttempt(test, 2);
    expect(prefetches(test.overlay)[1]).toEqual([{ url: prefetches(test.overlay)[0]![0]!.url, kind: "video", full: true,
      start_ms: 4_000 }]);
  });

  it.each(BOTH)("steht auch bei mehr als zehn Medien an erster Stelle (%s)", async (_name, list) => {
    const test = await setup();
    const { alertId, layer } = await personalAlert(test, { list, durations: [5_000] });
    const others = [];
    for (let index = 0; index < 11; index += 1) {
      others.push(videoLayer(await test.video(`other-${String(index)}`), { id: `other-${String(index)}`, w: 10, h: 10 }));
    }
    await test.instance.setAlertDocRawForTest(alertId, JSON.stringify(mediaDocument([...others, layer])));
    await occupy(test);
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    const media = prefetches(test.overlay)[0]!;
    expect(names(media)).toEqual(["a", ...others.slice(0, 9).map(({ id }) => id)]);
    expect(media.filter(({ full }) => full)).toEqual([media[0]]);
  });
});

describe("Schlüssel des Vorladens", () => {
  it("nennt das Video der Person und ändert sich nicht durch Ereignisse dahinter", async () => {
    const test = await setup();
    const { videos } = await personalAlert(test);
    await occupy(test);
    await test.enqueue("next");
    const open = (await readKey(test)).key;
    await expectSingleAttempt(test, 1);
    expect(await storedKey(test)).not.toBe(open);
    expect(await storedKey(test)).toContain(`:person-${String(await preload(test, "next"))}:`);
    expect(videos).toContain(await preload(test, "next"));
    await test.enqueue("behind");
    expect(await isDue(test)).toBe(false);
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
  });

  it("bleibt für Ereignisse ohne Tabelle, wie er war", async () => {
    const test = await setup();
    const { alertId, own } = await personalAlert(test, { list: true });
    await test.addRule([{ type: "alert", alert_id: alertId }], null, {}, [{ field: "twitch.user_id", op: "eq", value: "1003" }]);
    await occupy(test);
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    await test.enqueue("plain", "1003");
    const { revision } = await test.instance.alertMediaStateForTest(alertId);
    const prefix = [(await test.row("plain")).seq, alertId, revision].join(":");
    expect((await readKey(test)).key).toBe(`${prefix}:none:full:0`);
    await expectSingleAttempt(test, 1);
    expect(await storedKey(test)).toBe(`${prefix}:${String(own[1])}:full:0`);
    expect(names(prefetches(test.overlay)[0])).toEqual(["own-b"]);
  });

  it("lädt genau einmal das Ersatzvideo, wenn das vorgeladene in den Papierkorb kommt", async () => {
    const test = await setup();
    const { alertId, ruleId, videos } = await personalAlert(test, { durations: [5_000, 5_000] });
    const playing = await occupy(test);
    await test.instance.setMediaRandomForTest([0, 0]);
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    expect(names(prefetches(test.overlay)[0])).toEqual(["a"]);

    // Erst die Zuordnung entfernen, sonst schützt die Regel das Video vor dem Löschen.
    const rule = ((await test.request("/rules", "GET", null, 200)).rules as Array<Record<string, unknown>>)
      .find(({ id }) => id === ruleId)!;
    await test.request(`/rules/${String(ruleId)}`, "PUT", { event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
      priority: rule.priority, text_override: rule.text_override, cooldown_s: rule.cooldown_s, cooldown_scope: rule.cooldown_scope,
      always_actions: rule.always_actions, choices: rule.choices, expected_revision: rule.revision, expected_record_id: rule.record_id,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "personal_media", value: { people: [person("1001", [videos[1]!])] } }] }
    }, 200);
    expect(await isDue(test)).toBe(false);
    const response = await test.instance.fetch(new Request(`https://channel.internal/media/${String(videos[0])}`,
      { method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" }, body: "{}" }));
    expect(response.status, await response.clone().text()).toBe(204);
    // Die Löschroute weckt den Kanal selbst.
    expect(await alarms(test).getAlarmForTest()).toBeLessThanOrEqual(Date.now());
    await expectSingleAttempt(test, 2);
    expect(prefetches(test.overlay)[1]).toEqual([
      { url: expect.stringContaining("media%2Fb?") as string, kind: "video", full: true }]);
    expect((await test.plan("next")).personal_media).toEqual({ user_id: "1001", media_ids: videos, preload: videos[1] });

    await test.finish("playing", playing);
    expect(mediaUrl(await test.deliver())).toBe(prefetches(test.overlay)[1]![0]!.url);
    expect((await test.plan("next")).personal_media).toMatchObject({ choice: { alert_id: alertId, media_id: videos[1] } });
  });

  it("wechselt zur Medienliste, wenn das letzte Video verschwindet, und zurück", async () => {
    const test = await setup();
    const { alertId, own, videos } = await personalAlert(test, { list: true, durations: [5_000] });
    await occupy(test);
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    await test.trash(videos[0]!);
    await expectSingleAttempt(test, 2);
    await test.trash(videos[0]!, false);
    await expectSingleAttempt(test, 3);
    expect(prefetches(test.overlay).map(names)).toEqual([["a"], ["own-b"], ["a"]]);
  });

  it("wirft bei kaputten Daten nicht und verlangt keinen zweiten Versuch", async () => {
    const test = await setup();
    const { alertId, videos } = await personalAlert(test);
    await occupy(test);
    await test.enqueue("next");
    const plan = await test.plan("next");
    const setPlan = (value: string): Promise<unknown> => test.sql("UPDATE event SET plan = ? WHERE message_id = 'next'", value);
    const valid = { user_id: "1001", media_ids: videos };
    for (const value of ["{", "null", "[]", ...[null, 7, "x", {}, { ...valid, user_id: 1001 }, { ...valid, media_ids: "x" },
      { ...valid, media_ids: [null, {}, 0.5] }, { ...valid, preload: "x", choice: "x" }, { ...valid, preload: {}, choice: { alert_id: alertId } }]
      .map((personal) => JSON.stringify({ ...plan, personal_media: personal }))]) {
      await setPlan(value);
      if (await isDue(test)) await alarms(test).runAlarmForTest();
      expect(await isDue(test), value).toBe(false);
      expect((await readKey(test)).writes).toBe(0);
      expect(await wakeDelay(test), value).toBeGreaterThan(1_000);
    }
    await setPlan(JSON.stringify(plan));
    await test.instance.setAlertDocRawForTest(alertId, "{");
    if (await isDue(test)) await alarms(test).runAlarmForTest();
    expect(await isDue(test)).toBe(false);
    await test.sql("DELETE FROM alert WHERE id = ?", alertId);
    if (await isDue(test)) await alarms(test).runAlarmForTest();
    expect(await isDue(test)).toBe(false);
  });

  it("zählt auch einen Versuch, dessen Vorschlag scheitert", async () => {
    const test = await setup();
    await personalAlert(test);
    await occupy(test);
    await test.enqueue("next");
    await runInDurableObject(test.stub, (instance) => {
      (instance as unknown as { mediaRandom: () => number }).mediaRandom = () => { throw new Error("fixture_random"); };
    });
    await expectSingleAttempt(test, 0);
    expect(await preload(test, "next")).toBeUndefined();
  });
});

describe("wann das Vorladen nichts vorschlägt", () => {
  const topfi = (alertId: number) => [{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }];

  it.each(BOTH)("meldet nur die Medien des Dokuments an, solange Topfi übernehmen kann (%s)", async (_name, list) => {
    const test = await setup();
    const { alertId, own, videos, layer } = await personalAlert(test, { list, durations: [5_000] });
    await test.instance.setAlertDocRawForTest(alertId, JSON.stringify(mediaDocument([
      imageLayer(await test.image("backdrop")), layer])));
    await test.addRule(topfi(alertId), [person("1003", videos)]);
    await occupy(test);
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    await test.enqueue("open", "1003");
    await expectSingleAttempt(test, 1);
    const media = prefetches(test.overlay)[0]!;
    expect(names(media)).toEqual(list ? ["backdrop"] : ["backdrop", "own-a"]);
    expect(media.some(({ full }) => full)).toBe(false);
    expect(await preload(test, "open")).toBeUndefined();
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: own[0], media_next_id: null });

    // Steht der lokale Ersatz fest, gilt der Vorschlag wie bei jedem anderen Ereignis.
    await test.patchPlan("open", "$.topfi", { local: "disabled" });
    await expectSingleAttempt(test, 2);
    expect(prefetches(test.overlay)[1]![0]).toEqual({ url: expect.stringContaining("media%2Fa?") as string, kind: "video", full: true });
    expect(await preload(test, "open")).toBe(videos[0]);
    expect((await test.instance.alertMediaStateForTest(alertId)).media_next_id).toBeNull();
  });

  it("reserviert für eine Topfi-Regel, deren Personen keine Videos mehr haben, den Listeneintrag wie zuvor", async () => {
    const test = await setup();
    const { alertId, own, videos } = await personalAlert(test, { list: true, durations: [5_000] });
    await test.addRule(topfi(alertId), [person("1003", videos)]);
    await occupy(test);
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    await test.enqueue("open", "1003");
    await expectSingleAttempt(test, 0);
    await test.trash(videos[0]!);
    await expectSingleAttempt(test, 1);
    expect(prefetches(test.overlay)[0]).toEqual([{ url: expect.stringContaining("media%2Fown-b?") as string, kind: "video" }]);
    expect((await test.instance.alertMediaStateForTest(alertId)).media_next_id).toBe(own[1]);
  });

  it("lädt für eine Topfi-Regel ohne Tabelle den Listeneintrag wie zuvor vor und spielt ihn nach der Ablehnung", async () => {
    const test = await setup();
    const { alertId, own } = await personalAlert(test, { list: true });
    await test.addRule(topfi(alertId), null, {}, [{ field: "twitch.user_id", op: "eq", value: "1003" }]);
    const playing = await occupy(test);
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    await test.enqueue("declined", "1003");
    await expectSingleAttempt(test, 1);
    expect(prefetches(test.overlay)[0]).toEqual([{ url: expect.stringContaining("media%2Fown-b?") as string, kind: "video" }]);
    expect((await test.instance.alertMediaStateForTest(alertId)).media_next_id).toBe(own[1]);

    await test.useTopfi([{ path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
      body: { reason: "unsupported_type", fallback: "allowed" } }]);
    await test.finish("playing", playing);
    const alert = await test.deliver(test.overlay, async () => {
      await test.instance.processTopfiForTest();
      await test.instance.processTopfiForTest();
    });
    expect((await test.instance.fetchCallsForTest()).some((call) => call.method === "POST")).toBe(true);
    expect(mediaUrl(alert)).toBe(prefetches(test.overlay)[0]![0]!.url);
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: own[1], media_next_id: null });
  });

  it("lädt ohne Ziel-Ebene oder ohne Video die Medienliste wie zuvor vor", async () => {
    const test = await setup();
    const { alertId, own } = await personalAlert(test, { list: true });
    const pictures = [await test.image("one"), await test.image("two")];
    const clip = await test.video("clip");
    const listed = await test.createAlert(mediaDocument([imageLayer(pictures[0]!, { media_list: { ids: pictures } })]));
    await test.addRule([{ type: "alert", alert_id: listed }], [person("1003", [clip])]);
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1004", [])]);
    await occupy(test);
    await test.instance.setAlertMediaStateForTest(listed, pictures[0]!, null);
    await test.instance.setAlertMediaStateForTest(alertId, own[0]!, null);
    await test.enqueue("no-layer", "1003");
    await expectSingleAttempt(test, 1);
    await test.sql("UPDATE event SET status = 'done' WHERE message_id = 'no-layer'");
    await test.enqueue("no-video", "1004");
    await expectSingleAttempt(test, 2);
    expect(prefetches(test.overlay).map(names)).toEqual([["two"], ["own-b"]]);
    expect(prefetches(test.overlay)[1]![0]).toMatchObject({ full: true });
    expect((await test.instance.alertMediaStateForTest(listed)).media_next_id).toBe(pictures[1]);
    expect((await test.instance.alertMediaStateForTest(alertId)).media_next_id).toBe(own[1]);
    for (const id of ["no-layer", "no-video"]) expect(await preload(test, id)).toBeUndefined();
  });

  it("lädt für ein Replay nichts vor und ändert nichts", async () => {
    const test = await setup();
    const { alertId } = await personalAlert(test, { list: true });
    await test.play("original");
    await occupy(test);
    const before = { last: await test.lastPlayed(), media: await test.instance.alertMediaStateForTest(alertId) };
    await test.request(`/events/${String((await test.row("original")).seq)}/replay`, "POST", {}, 202);
    await expectSingleAttempt(test, 0);
    expect({ last: await test.lastPlayed(), media: await test.instance.alertMediaStateForTest(alertId) }).toEqual(before);
  });
});
