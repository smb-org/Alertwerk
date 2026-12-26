import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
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
  const counters = async () => (await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/counters`,
    { headers: { cookie } }), testEnv)).json<{ generation: number; counters: unknown[] }>();
  return { channelId, stub, send, counters };
}

describe("POST /counters/:name/value", () => {
  it("sets the value, changes it relatively and updates the goal overlay", async () => {
    const { stub, send } = await setup();
    const broadcast = await runInDurableObject(stub, (instance) =>
      vi.spyOn(instance as unknown as { broadcastCounter(counter: unknown): void }, "broadcastCounter"));

    const set = await send("/counters/subs/value", { value: 7, generation: 0 });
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
    {}, { value: 1 }, { value: 1, generation: "0" }, { delta: 1, generation: 0 }, { value: 1, delta: 1 }, { value: "1" }, { value: 1.5 }, { value: null }, { delta: 0 },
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
    await send("/counters/subs/value", { value: Number.MAX_SAFE_INTEGER, generation: 0 });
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

  it("refuses an absolute value entered before an import replaced the counters", async () => {
    const { stub, send, counters } = await setup();
    const { generation } = await counters();
    // Counting does not change what the entry was made for.
    await send("/counters/subs/value", { delta: 1 });
    expect((await send("/counters/subs/value", { value: 5, generation })).status).toBe(200);
    await runInDurableObject(stub, async (instance) => {
      const channel = instance as unknown as {
        exportConfig(): Promise<{ json: string }>;
        importConfig(body: unknown, allow: boolean, actor: ChangeActor): Promise<{ status: number }>;
      };
      const exported = JSON.parse((await channel.exportConfig()).json) as unknown;
      expect((await channel.importConfig(exported, false,
        { kind: "admin_token", id: null, login: null, role: null })).status).toBe(200);
    });
    const stale = await send("/counters/subs/value", { value: 9, generation });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "counter_replaced" });
    expect((await counters()).counters).toContainEqual(expect.objectContaining({ name: "subs", value: 5 }));
    expect((await send("/counters/subs/value", { value: 9, generation: (await counters()).generation })).status).toBe(200);
  });

  it("refuses a value of a manager whose role is taken away while the request is read", async () => {
    const { channelId, counters } = await setup();
    const manager = uniqueTwitchId();
    await directory().touchUser(manager, "counter_manager");
    await directory().storeIdentityToken(manager, "fixture-identity-token", Date.now());
    await directory().addMember(channelId, manager, "counter_manager", "manager", channelId);
    const now = Math.floor(Date.now() / 1_000);
    const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
      { uid: manager, login: "counter_manager", epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await directory().removeMember(channelId, manager);
        controller.enqueue(new TextEncoder().encode('{"value":99,"generation":0}'));
        controller.close();
      }
    }, { highWaterMark: 0 });
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/counters/subs/value`, {
      method: "POST", body, duplex: "half",
      headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" }
    } as RequestInit & { duplex: "half" }), testEnv);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
    expect((await counters()).counters).toContainEqual(expect.objectContaining({ name: "subs", value: 0 }));
  });

  it("checks the generation of delete, rename and reset only when it is named", async () => {
    const { channelId, send, counters } = await setup();
    const now = Math.floor(Date.now() / 1_000);
    const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
      { uid: channelId, login: "counter_owner", epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
    const call = (method: string, path: string, body: unknown = {}) => handleRequest(
      new Request(`https://alertwerk.test/api/c/${channelId}/counters/subs${path}`, { method,
        headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
        body: JSON.stringify(body) }), testEnv);
    await send("/counters/subs/value", { value: 4, generation: 0 });
    for (const [method, path, body] of [["DELETE", "?generation=1", {}], ["PATCH", "?generation=1", { goal: 9 }],
      ["POST", "/reset?generation=1", {}]] as const) {
      const stale = await call(method, path, body);
      expect(stale.status, method).toBe(409);
      expect(await stale.json()).toEqual({ error: "counter_replaced" });
    }
    expect((await counters()).counters).toEqual([{ name: "subs", label: "Subs", value: 4, goal: null }]);
    expect((await call("PATCH", "?generation=0", { goal: 9 })).status).toBe(200);
    expect((await call("POST", "/reset")).status).toBe(200);
    expect((await call("DELETE", "?generation=0")).status).toBe(204);
  });
});
