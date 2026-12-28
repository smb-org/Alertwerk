import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { createSessionCookie } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import type { AlertDocument } from "../../src/shared/types";
import { sceneVoiceTimes } from "../../src/shared/voice-parts-plan";
import {
  cleanupPersonalMedia, EXACT, mediaDocument, mediaUrl, person, personalAlert, setupPersonalMedia, videoLayer
} from "./personal-media-fixtures";

afterEach(cleanupPersonalMedia);

const BOTH = [["mit Medienliste", true], ["ohne Medienliste", false]] as const;
const fixed: AlertDocument["duration"] = { mode: "fixed", min_ms: 8_000, max_ms: 8_000 };

describe("Szene mit dem Video der Person", () => {
  it.each(BOTH)("ist bei genauer Dauer so lang wie das Video, höchstens 30 s (%s)", async (_name, list) => {
    const test = await setupPersonalMedia();
    // Die eigenen Videos des Alerts sind 5 s lang und zählen nicht mit.
    const { alertId, videos } = await personalAlert(test, { list, doc: { duration: EXACT }, durations: [2_000, 12_000, 41_000] });
    for (const [index, ms] of [2_000, 12_000, 30_000].entries()) {
      const userId = String(2001 + index);
      await test.addRule([{ type: "alert", alert_id: alertId }], [person(userId, [videos[index]!])]);
      const alert = await test.play(`exact-${userId}`, userId);
      expect(alert).toMatchObject({ deadline_ms: ms + 4_000, scene: { visual_ms: ms, visible_ms: ms, start_wait_ms: 2_000 } });
      expect(alert.scene.layers.filter((layer) => layer.type === "video").map((layer) => layer.media?.url))
        .toEqual([expect.not.stringContaining("own-")]);
    }
  });

  it.each(BOTH)("lässt eine feste Dauer stehen (%s)", async (_name, list) => {
    const test = await setupPersonalMedia();
    await personalAlert(test, { list, doc: { duration: fixed }, durations: [2_000, 41_000] });
    for (const id of ["one", "two"]) expect((await test.play(id)).scene).toMatchObject({ visual_ms: 8_000, visible_ms: 8_000 });
  });

  it.each(BOTH)("spielt den Ausschnitt des Videos der Person, nicht den des ersetzten (%s)", async (_name, list) => {
    const test = await setupPersonalMedia();
    const { own, videos } = await personalAlert(test, { list, doc: { duration: EXACT }, durations: [20_000] });
    await test.request(`/media/${String(own[0])}`, "PATCH", { trim_start_ms: 1_000, trim_end_ms: 3_000 }, 200);
    const whole = await test.play("whole");
    expect(whole.scene).toMatchObject({ visible_ms: 20_000 });
    expect(whole.scene.layers.find((layer) => layer.id === "clip")?.media).not.toHaveProperty("trim");
    await test.request(`/media/${String(videos[0])}`, "PATCH", { trim_start_ms: 4_000, trim_end_ms: 11_000 }, 200);
    const cut = await test.play("cut");
    expect(cut).toMatchObject({ deadline_ms: 11_000, scene: { visual_ms: 7_000, visible_ms: 7_000 } });
    expect(cut.scene.layers.find((layer) => layer.id === "clip")?.media).toMatchObject({ trim: { start_ms: 4_000, end_ms: 11_000 } });
  });

  it.each(BOTH)("endet mit Ansage davor und Nachricht danach vor der Frist (%s)", async (_name, list) => {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test, { list, durations: [12_000, 41_000], doc: { duration: EXACT,
      tts: { ...createStandardAlertDocument().tts, enabled: true, text: "Danke", read_user_text: true,
        order: { announcement: "before", message: "after" } } } });
    await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
    const speech = (text: string, ms: number) => ({ bodyIncludes: JSON.stringify({ text }),
      body: { audioContent: btoa("x".repeat(ms * 4)) } });
    // Mit 30 s Video bleiben bis zur spätesten Grenze (58 s) nur 2 s: Zählte die Datei mit 41 s, passte die Nachricht nicht.
    const beforeMs = 12_000, afterMs = 14_000;
    await test.instance.setFetchFixturesForTest([speech("Danke", beforeMs), speech("Hallo", afterMs)]);
    for (const [index, videoMs] of [12_000, 30_000].entries()) {
      const userId = String(2001 + index), id = `spoken-${userId}`;
      await test.addRule([{ type: "alert", alert_id: alertId }], [person(userId, [videos[index]!])]);
      expect(await test.instance.ingest("channel.subscription.message", "1", id, Date.now(), {
        ...fixtureFor("channel.subscription.message", { broadcasterId: test.channelId, actorId: userId }),
        message: { text: "Hallo", emotes: [] } }, { isTest: true, runFx: true })).toBe("accepted");
      const alert = await test.deliver();
      await test.finish(id, alert);
      expect(mediaUrl(alert)).toContain(`media%2F${"ab"[index]!}?`);
      const endMs = beforeMs + videoMs + afterMs;
      expect(sceneVoiceTimes(alert.scene)).toMatchObject({ video: { startMs: beforeMs, endMs: beforeMs + videoMs },
        parts: [{ startMs: 0, endMs: beforeMs }, { startMs: beforeMs + videoMs, endMs }] });
      expect(alert.scene.visible_ms).toBeGreaterThanOrEqual(endMs);
      expect((alert.scene.start_wait_ms ?? 0) + alert.scene.visible_ms).toBeLessThan(alert.deadline_ms);
    }
  });

  it.each(BOTH)("nimmt alles andere aus dem Alert und „Eigener Text“ aus der Regel (%s)", async (_name, list) => {
    const test = await setupPersonalMedia();
    const { alertId, videos } = await personalAlert(test, { list, layer: { audio: true, loop: true, x: 10, w: 40 } });
    await test.addRule([{ type: "alert", alert_id: alertId }], null, {}, [{ field: "twitch.user_id", op: "eq", value: "1003" }]);
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1004", videos)], { text_override: "Nur für dich" });
    const general = await test.play("general", "1003");
    const personal = await test.play("personal");
    const strip = (alert: typeof general) => ({ ...alert.scene, layers: alert.scene.layers.map((layer) =>
      layer.id === "clip" ? { ...layer, media: null } : layer) });
    const names = (alert: typeof general) => JSON.stringify(strip(alert)).replaceAll("viewer_fixture", "x");
    expect(names(personal)).toBe(names(general));
    expect(mediaUrl(general)).toContain("media%2Fown-");
    expect(mediaUrl(personal)).not.toContain("media%2Fown-");
    const own = await test.play("own-text", "1004");
    expect(own.scene.layers.some((layer) => layer.text === "Nur für dich")).toBe(true);
    expect(mediaUrl(own)).toMatch(/media%2F[ab]\?/u);
  });

  it("zeigt gesperrten Personen die neutrale Szene mit ihrem Video", async () => {
    const test = await setupPersonalMedia();
    const { videos } = await personalAlert(test, { durations: [5_000] });
    await test.instance.setBlocklistedUserForTest("1001", true);
    const alert = await test.play("blocked");
    expect(alert.scene.state).toBe("neutral");
    expect(mediaUrl(alert)).toContain("media%2Fa?");
    expect((await test.render("blocked")).media_choice).toEqual({ media_id: videos[0], name: "a", kind: "video", personal: true });
    expect(await test.lastPlayed()).toEqual([["1001", videos[0]]]);
  });
});

describe("Alert mit eigenen Ebenen für gesperrte Personen", () => {
  it("zeigt das Video der Person in der Ebene für nicht gesperrte", async () => {
    const test = await setupPersonalMedia();
    const shown = await test.video("shown"), covered = await test.video("covered"), video = await test.video("a");
    const alertId = await test.createAlert(mediaDocument([videoLayer(shown, { states: ["normal"] }),
      videoLayer(covered, { id: "covered", name: "Gesperrt", audio: true, w: 100, h: 100, states: ["neutral"] })]));
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1001", [video])]);
    const videoLayers = (alert: Awaited<ReturnType<typeof test.play>>) =>
      alert.scene.layers.filter((layer) => layer.type === "video").map((layer) => layer.id);

    const alert = await test.play("open");
    expect(videoLayers(alert)).toEqual(["clip"]);
    expect(mediaUrl(alert)).toContain("media%2Fa?");
    expect((await test.render("open")).media_choice).toEqual({ media_id: video, name: "a", kind: "video", personal: true });
    expect(await test.lastPlayed()).toEqual([["1001", video]]);

    // Die Ebene für gesperrte Personen behält ihr eigenes Video.
    await test.instance.setBlocklistedUserForTest("1001", true);
    const blocked = await test.play("blocked");
    expect(videoLayers(blocked)).toEqual(["covered"]);
    expect(mediaUrl(blocked, "covered")).toContain("media%2Fcovered?");
    expect(await test.render("blocked")).not.toHaveProperty("media_choice");
  });

  // Darauf beruht die Warnung im Regel-Editor (`personalAlertNotes`).
  it("spielt ohne Video-Ebene im normalen Alert unverändert und zeigt das Video nur gesperrten Personen", async () => {
    const test = await setupPersonalMedia();
    const covered = await test.video("covered"), video = await test.video("a");
    const alertId = await test.createAlert(mediaDocument([videoLayer(covered, { states: ["neutral"] })]));
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1001", [video])]);

    const alert = await test.play("open");
    expect(alert.scene.state).toBe("normal");
    expect(alert.scene.layers.filter((layer) => layer.type === "video")).toEqual([]);
    expect(await test.render("open")).not.toHaveProperty("media_choice");
    expect(await test.lastPlayed()).toBeNull();

    await test.instance.setBlocklistedUserForTest("1001", true);
    expect(mediaUrl(await test.play("blocked"))).toContain("media%2Fa?");
  });
});

describe("Alert ohne Medienliste mit zwei Videos", () => {
  /** Das Video der Person ersetzt die hörbare Ebene `clip`, daneben läuft `side` mit 12 s. */
  async function twoVideos(doc: Partial<AlertDocument>, personMs: number) {
    const test = await setupPersonalMedia();
    const own = await test.video("own", 5_000), side = await test.video("side", 12_000), video = await test.video("a", personMs);
    const alertId = await test.createAlert(mediaDocument([videoLayer(own, { audio: true }),
      videoLayer(side, { id: "side", name: "Daneben", w: 100, h: 100 })], doc));
    await test.addRule([{ type: "alert", alert_id: alertId }], [person("1001", [video])]);
    return test;
  }

  it.each([[2_000, 12_000], [20_000, 20_000]])("endet mit dem längeren: %i ms der Person ergeben %i ms", async (personMs, ms) => {
    const test = await twoVideos({ duration: EXACT }, personMs);
    const alert = await test.play("both");
    expect(alert.scene).toMatchObject({ visual_ms: ms, visible_ms: ms });
    expect(mediaUrl(alert)).toContain("media%2Fa?");
    expect(mediaUrl(alert, "side")).toContain("media%2Fside?");
  });

  it.each([["genau", EXACT], ["nach Medien", { mode: "media", min_ms: 1_000, max_ms: 30_000 }]] as const)(
    "lässt auch mit Ansage davor und Nachricht danach beide zu Ende laufen (Dauer %s)", async (_name, duration) => {
      const test = await twoVideos({ duration: { ...duration }, tts: { ...createStandardAlertDocument().tts, enabled: true,
        text: "Danke", read_user_text: true, order: { announcement: "before", message: "after" } } }, 2_000);
      await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
      const speech = { body: { audioContent: btoa("x".repeat(3_000 * 4)) } };
      await test.instance.setFetchFixturesForTest([speech, speech]);
      const alert = await test.play("spoken");
      expect(alert.scene.visual_ms).toBe(12_000);
      const video = alert.scene.voice_order!.plan.video!;
      expect(video.layers).toEqual(["clip", "side"]);
      expect(video.ends).toEqual([{ id: "clip", ms: 2_000, by: "clip" }, { id: "side", ms: 12_000, by: "clip" }]);
      expect(video.ms).toBe(12_000);
      expect(alert.scene.visible_ms).toBeGreaterThanOrEqual(12_000);
    });
});

const problem = (body: Record<string, unknown>) => ({ path: "/api/v1/events", status: 422,
  headers: { "content-type": "application/problem+json" }, body });
const accepted = (eventId: string) => ({ path: "/api/v1/events", status: 202, headers: { "content-type": "application/json" },
  body: { id: "job_abcdefgh", event_id: eventId, event_type: "channel.subscribe", state: "accepted",
    latest_end_at: new Date(Date.now() + 30_000).toISOString(), sent_to_widget: true } });

describe("Topfi", () => {
  async function topfiRule() {
    const test = await setupPersonalMedia();
    const video = await test.video("a"), own = await test.video("own");
    const alertId = await test.createAlert(mediaDocument([videoLayer(own)]));
    await test.addRule([{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }], [person("1001", [video])]);
    return { test, video, alertId };
  }

  it("spielt nach einer Ablehnung den Ersatz-Alert mit dem Video der Person", async () => {
    const { test, video, alertId } = await topfiRule();
    await test.useTopfi([problem({ reason: "unsupported_type", fallback: "allowed" })]);
    await test.enqueue("declined");
    const alert = await test.deliver(test.overlay, async () => {
      await test.instance.processTopfiForTest();
      await test.instance.processTopfiForTest();
    });
    expect((await test.instance.fetchCallsForTest()).some((call) => call.method === "POST")).toBe(true);
    expect(mediaUrl(alert)).toContain("media%2Fa?");
    expect(await test.plan("declined")).toMatchObject({ topfi: { local: "unsupported_type" },
      personal_media: { choice: { alert_id: alertId, media_id: video } } });
    expect(await test.lastPlayed()).toEqual([["1001", video]]);
  });

  it("wählt und merkt nichts, wenn Topfi übernimmt", async () => {
    const { test } = await topfiRule();
    await test.useTopfi([accepted("taken")]);
    await test.enqueue("taken");
    await test.instance.processTopfiForTest();
    await test.instance.processTopfiForTest();
    expect(await test.row("taken")).toMatchObject({ status: "delegated" });
    expect(await test.chosen("taken")).toBeUndefined();
    const render = await test.render("taken");
    expect(render).not.toHaveProperty("media_choice");
    expect(render).not.toHaveProperty("personal_media_issue");
    expect(await test.lastPlayed()).toBeNull();
    expect(test.overlay.alerts()).toHaveLength(0);
  });
});

describe("POST /test mit force_person_id bis zum Overlay", () => {
  interface DirectoryRpc {
    touchUser(userId: string, login: string): Promise<unknown>;
    addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
    storeIdentityToken(userId: string, accessToken: string, validatedAt: number): Promise<boolean>;
    setStatus(channelId: string, status: "suspended"): Promise<unknown>;
    allChannels(): Promise<Array<{ channelId: string; status: string }>>;
  }
  const directory = () => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
  const testEnv = env as unknown as WorkerEnvironment;
  const login = "owner_personal_scene";
  // Lang genug, um nicht zufällig in einem Zeitstempel oder einer abgeleiteten ID zu stehen.
  const personId = "70".repeat(9);

  afterEach(async () => {
    for (const channel of await directory().allChannels()) {
      if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
    }
  });

  async function setup() {
    const test = await setupPersonalMedia({ activate: async (channelId) => {
      await directory().touchUser(channelId, login);
      await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
      await directory().storeIdentityToken(channelId, "fixture-identity-token", Date.now());
      expect((await activateChannel(testEnv, channelId)).ok).toBe(true);
    } });
    const now = Math.floor(Date.now() / 1_000);
    const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
      { uid: test.channelId, login, epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
    const start = async (ruleId: number): Promise<string> => {
      const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${test.channelId}/test`, {
        method: "POST", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
        body: JSON.stringify({ type: "channel.subscribe", force_rule_id: ruleId, force_person_id: personId, run_fx: true,
          fields: { user_login: "person_a", user_name: "Person_A" } }) }), env);
      expect(response.status, await response.clone().text()).toBe(202);
      return (await response.json() as { message_id: string }).message_id;
    };
    const video = await test.video("a"), own = await test.video("own");
    const alertId = await test.createAlert(mediaDocument([videoLayer(own)]));
    return { test, start, video, alertId };
  }

  it("zeigt ein Video der Person und behält die künstliche ID", async () => {
    const { test, start, video, alertId } = await setup();
    const ruleId = await test.addRule([{ type: "alert", alert_id: alertId }], [person(personId, [video])]);
    const id = await start(ruleId);
    const alert = await test.deliver();
    await test.finish(id, alert);
    expect(mediaUrl(alert)).toContain("media%2Fa?");
    expect(JSON.stringify(alert)).toContain("Person_A");
    expect(JSON.stringify(alert)).not.toContain(personId);
    const row = await test.row(id);
    expect(row.user_id).toMatch(/^test-/u);
    expect(String(row.payload)).not.toContain(personId);
    expect(await test.lastPlayed()).toEqual([[personId, video]]);
  });

  it("schickt die echte ID nicht an Topfi", async () => {
    const { test, start, video, alertId } = await setup();
    const ruleId = await test.addRule([{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }],
      [person(personId, [video])]);
    await test.useTopfi([problem({ reason: "unsupported_type", fallback: "allowed" })]);
    const id = await start(ruleId);
    const alert = await test.deliver(test.overlay, async () => {
      await test.instance.processTopfiForTest();
      await test.instance.processTopfiForTest();
    });
    const calls = await test.instance.fetchCallsForTest();
    const post = calls.find((call) => call.method === "POST" && call.url.endsWith("/api/v1/events"))!;
    const envelope = JSON.parse(post.body) as { id: string; event: Record<string, unknown> };
    expect(envelope.id).toBe(id);
    expect(envelope.event.user_name).toBe("Person_A");
    expect(envelope.event.user_id).toMatch(/^[0-9]{24}$/u);
    // Die ID steht in `opts` und Plan des Ereignisses, aber in keiner Anfrage.
    expect(String((await test.row(id)).opts)).toContain(personId);
    expect(JSON.stringify(calls)).not.toContain(personId);
    expect(mediaUrl(alert)).toContain("media%2Fa?");
  });
});
