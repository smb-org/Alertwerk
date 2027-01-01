import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { fixtureFor } from "../../src/fixtures";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { uniqueTwitchId } from "./test-ids";

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<unknown>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt: number): Promise<boolean>;
  setStatus(channelId: string, status: "suspended"): Promise<unknown>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface ChannelRpc extends ChannelAlarmStub {
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    opts?: unknown): Promise<string>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  insertMediaForTest(kind: "video", name: string): Promise<number>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
}

const testEnv = env as unknown as WorkerEnvironment;
/* Lang und gleichförmig: Kurze IDs tauchen zufällig in den Ziehungswerten des Trace oder in `test-<uuid>` auf. */
const PERSON_A = "71".repeat(8);
const PERSON_B = "72".repeat(8);
const stubs = new Set<ChannelAlarmStub>();
const directory = () => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;

async function suspendAll(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}
beforeEach(suspendAll);
afterEach(async () => {
  await suspendAll();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

async function setup() {
  const channelId = uniqueTwitchId();
  const login = "owner_person_test";
  await directory().touchUser(channelId, login);
  await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
  await directory().storeIdentityToken(channelId, "fixture-identity-token", Date.now());
  expect((await activateChannel(testEnv, channelId)).ok).toBe(true);
  const channel = env.CHANNEL.getByName(channelId) as unknown as ChannelRpc;
  stubs.add(channel);
  await channel.suppressAlarmsForTest(true);
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
    { uid: channelId, login, epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
  const post = (path: string, body: unknown) => handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}${path}`, {
    method: "POST", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    body: JSON.stringify(body) }), env);
  const videos = [await channel.insertMediaForTest("video", "a"), await channel.insertMediaForTest("video", "b")];
  const addRule = async (conditions: unknown[], patch: Record<string, unknown> = {}): Promise<number> => {
    const response = await post("/rules", { event_type: "alertwerk.sub", name: "Persönlich", enabled: true,
      priority: 0, conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
      expected_revision: 0, ...patch });
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json() as { id: number }).id;
  };
  const table = { field: "twitch.user_id", op: "personal_media", value: { people: [
    { user_id: PERSON_A, login: "person_a", display_name: "Person_A", media_ids: [videos[0]] },
    { user_id: PERSON_B, login: "person_b", display_name: "Person_B", media_ids: videos }] } };
  /** Startet den Test und liefert die gespeicherte Zeile. */
  const test = async (body: Record<string, unknown>) => {
    const response = await post("/test", body);
    expect(response.status, await response.clone().text()).toBe(202);
    const { message_id: messageId } = await response.json() as { message_id: string };
    const row = (await channel.eventByMessageIdForTest(messageId))!;
    return { messageId, row, plan: JSON.parse(String(row.plan)) as Record<string, unknown>,
      payload: JSON.parse(String(row.payload)) as Record<string, unknown> };
  };
  return { channel, channelId, post, addRule, table, videos, test };
}

describe("POST /test mit force_person_id", () => {
  it("trägt die Zeile der Person in den Plan und behält die künstliche ID des Ereignisses", async () => {
    const { addRule, table, videos, test } = await setup();
    const ruleId = await addRule([table]);
    for (const type of ["channel.subscribe", "channel.subscription.message"]) {
      const { row, plan, payload, messageId } = await test({ type, force_rule_id: ruleId, force_person_id: PERSON_B,
        fields: { user_login: "person_b", user_name: "Person_B" } });
      expect(row).toMatchObject({ status: "queued", rule_id: ruleId, is_test: 1 });
      expect(messageId).toMatch(/^test-/u);
      expect(payload.user_id).toMatch(/^test-/u);
      expect(String(row.user_id)).toMatch(/^test-/u);
      expect(plan.personal_media).toEqual({ user_id: PERSON_B, media_ids: videos });
      expect(JSON.parse(String(row.opts))).toMatchObject({ forcePersonId: PERSON_B });
      expect(String(row.payload)).not.toContain(PERSON_B);
      expect(String(row.trace)).not.toContain(PERSON_B);
      expect(String(row.trace)).not.toContain(PERSON_A);
    }
  });

  it("lässt ohne force_person_id das persönliche Video weg", async () => {
    const { addRule, table, test } = await setup();
    const ruleId = await addRule([table]);
    const { plan } = await test({ type: "channel.subscribe", force_rule_id: ruleId });
    expect(plan).not.toHaveProperty("personal_media");
  });

  it("gilt mit „Als Geschenk“ für die schenkende Person", async () => {
    const { addRule, table, videos, test } = await setup();
    const ruleId = await addRule([table], { include_gifts: true });
    const { row, plan, payload } = await test({ type: "channel.subscription.gift", force_rule_id: ruleId,
      force_person_id: PERSON_A });
    expect(row).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(payload.user_id).toMatch(/^test-/u);
    expect(plan.personal_media).toEqual({ user_id: PERSON_A, media_ids: [videos[0]] });
  });

  it("verlangt force_rule_id und die Form einer Twitch-ID", async () => {
    const { post, addRule, table } = await setup();
    const ruleId = await addRule([table]);
    const bodies = [{ force_person_id: PERSON_A }, { force_person_id: PERSON_A, force_alert_id: 1 },
      ...[Number(PERSON_A), "", "person_a", `${PERSON_A} `, "1".repeat(26), null].map((value) =>
        ({ force_rule_id: ruleId, force_person_id: value }))];
    for (const body of bodies) {
      const response = await post("/test", { type: "channel.subscribe", ...body });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_test_event" });
    }
  });

  it("lehnt eine Person ab, die nicht in der Tabelle der gespeicherten Regel steht", async () => {
    const { post, addRule, table } = await setup();
    const ruleId = await addRule([table]);
    const plainId = await addRule([]);
    for (const body of [{ force_rule_id: ruleId, force_person_id: "1003" },
      { force_rule_id: plainId, force_person_id: PERSON_A }]) {
      const response = await post("/test", { type: "channel.subscribe", ...body });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "validation_failed",
        fields: [{ field: "force_person_id", code: "not_in_table" }] });
    }
  });

  it("prüft die Option auch am Kanal selbst", async () => {
    const { channel, channelId, addRule, table } = await setup();
    const ruleId = await addRule([table]);
    const event = fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: "test-fixture" });
    const ingest = (opts: Record<string, unknown>) =>
      channel.ingest("channel.subscribe", "1", "test-fixture-person", Date.now(), event, opts);
    expect(await ingest({ isTest: true, forcePersonId: PERSON_A })).toBe("invalid_input");
    expect(await ingest({ forceRuleId: ruleId, forcePersonId: PERSON_A })).toBe("invalid_input");
    expect(await ingest({ isTest: true, forceRuleId: ruleId, forcePersonId: Number(PERSON_A) })).toBe("invalid_input");
    expect(await ingest({ isTest: true, forceRuleId: ruleId, forcePersonId: "person_a" })).toBe("invalid_input");
    expect(await ingest({ isTest: true, forceRuleId: ruleId, forcePersonId: "1003" })).toBe("force_person_mismatch");
    expect(await channel.eventByMessageIdForTest("test-fixture-person")).toBeNull();
  });
});
