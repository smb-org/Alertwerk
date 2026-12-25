import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const testEnv = env as unknown as WorkerEnvironment;
const directory = () => env.DIRECTORY.getByName("directory");
const stubs = new Set<ChannelAlarmStub>();

afterEach(async () => {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

async function setup() {
  const channelId = uniqueTwitchId();
  await directory().touchUser(channelId, "counter_owner");
  await directory().addChannel({ broadcasterId: channelId, login: "counter_owner", displayName: "Owner",
    createdBy: channelId });
  expect((await activateChannel(testEnv, channelId)).ok).toBe(true);
  const stub = env.CHANNEL.getByName(channelId);
  stubs.add(stub as unknown as ChannelAlarmStub);
  await directory().storeIdentityToken(channelId, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
    { uid: channelId, login: "counter_owner", epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
  const send = (path: string, body: unknown, headers: Record<string, string> = {}) => handleRequest(
    new Request(`https://alertwerk.test/api/c/${channelId}${path}`, { method: "POST",
      headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body) }), testEnv);
  expect((await send("/counters", { label: "Subs" })).status).toBe(201);
  return { channelId, stub, send };
}

describe("POST /counters/:name/value", () => {
  it("sets the value, changes it relatively and updates the goal overlay", async () => {
    const { stub, send } = await setup();
    const broadcast = await runInDurableObject(stub, (instance) =>
      vi.spyOn(instance as unknown as { broadcastCounter(counter: unknown): void }, "broadcastCounter"));

    const set = await send("/counters/subs/value", { value: 7 });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ name: "subs", label: "Subs", value: 7, goal: null });
    expect(await (await send("/counters/subs/value", { delta: 3 })).json()).toMatchObject({ value: 10 });
    expect(await (await send("/counters/subs/value", { delta: -11 })).json()).toMatchObject({ value: -1 });
    expect(broadcast).toHaveBeenLastCalledWith({ name: "subs", label: "Subs", value: -1, goal: null });
    expect(broadcast).toHaveBeenCalledTimes(3);
  });

  it("does not lose parallel relative changes", async () => {
    const { send } = await setup();
    await Promise.all(Array.from({ length: 10 }, () => send("/counters/subs/value", { delta: 1 })));
    expect(await (await send("/counters/subs/value", { delta: 1 })).json()).toMatchObject({ value: 11 });
  });

  it.each([
    {}, { value: 1, delta: 1 }, { value: "1" }, { value: 1.5 }, { value: null }, { delta: 0 },
    { delta: 1_000_001 }, { delta: "{amount}" }, { value: 1, extra: true }, [], "{\"value\":1e300}"
  ])("rejects %j", async (body) => {
    const { send } = await setup();
    const response = await send("/counters/subs/value", body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_counter" });
  });

  it("rejects unknown counters and overflow", async () => {
    const { send } = await setup();
    const missing = await send("/counters/nothing/value", { delta: 1 });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "counter_not_found" });
    await send("/counters/subs/value", { value: Number.MAX_SAFE_INTEGER });
    const overflow = await send("/counters/subs/value", { delta: 1 });
    expect(overflow.status).toBe(409);
    expect(await overflow.json()).toEqual({ error: "counter_overflow" });
  });

  it("requires a session, channel membership and the own origin", async () => {
    const { send } = await setup();
    const other = await setup();
    expect((await send("/counters/subs/value", { delta: 1 }, { cookie: "" })).status).toBe(401);
    const foreign = await send("/counters/subs/value", { delta: 1 }, { origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
    const now = Math.floor(Date.now() / 1_000);
    const strangerCookie = (await createSessionCookie(testEnv.SESSION_KEY!,
      { uid: other.channelId, login: "counter_owner", epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
    expect((await send("/counters/subs/value", { delta: 1 }, { cookie: strangerCookie })).status).toBe(404); // like every channel route for non-members
  });
});
