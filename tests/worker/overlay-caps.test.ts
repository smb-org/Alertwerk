import { env, evictDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signLink } from "../../src/crypto";
import type { WorkerEnvironment } from "../../src/index";
import { actorHeaders } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface CapsChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  actionStatus(): Promise<{ overlay_socket: { connected: boolean; count: number; ready: boolean; trim_outdated: boolean } }>;
}

const workerEnv = env as unknown as WorkerEnvironment;
const channelStubs = new Set<ChannelAlarmStub>();
const sockets = new Set<WebSocket>();
afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), sockets));

async function setup() {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as CapsChannel;
  await instance.activate(channelId);
  const generations = await instance.getLinkGenerations();
  const open = async (role: "overlay" | "goal"): Promise<{ socket: WebSocket; closed: Promise<{ code: number; reason: string }> }> => {
    const token = await signLink(workerEnv.LINK_KEY!, channelId, role === "overlay" ? "o" : "g", generations[role]);
    const response = await stub.fetch(new Request(`https://alertwerk.test/ws?r=${role}`, {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }));
    expect(response.status).toBe(101);
    const socket = (response as Response & { webSocket: WebSocket }).webSocket;
    socket.accept();
    sockets.add(socket);
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason }));
    });
    return { socket, closed };
  };
  const hello = async (role: "overlay" | "goal", extra: Record<string, unknown> = {}) => {
    const opened = await open(role);
    const before = await instance.ownerHelloAtForTest(role) ?? 0;
    opened.socket.send(JSON.stringify({ t: "hello", v: 1, ...(role === "overlay" ? { w: 1920, h: 1080 } : {}), ...extra }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest(role)).toBeGreaterThan(before));
    return opened;
  };
  const trimVideo = async (trim: Record<string, number | null> = { trim_start_ms: 0, trim_end_ms: 4_000 }) => {
    const id = await instance.insertMediaForTest("video", "clip", 10_000);
    const response = await instance.fetch(new Request(`https://channel.internal/media/${String(id)}`, {
      method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(trim)
    }));
    expect(response.status, await response.clone().text()).toBe(200);
    return id;
  };
  const outdated = async () => (await instance.actionStatus()).overlay_socket.trim_outdated;
  return { stub, instance, open, hello, trimVideo, outdated };
}

describe("overlay capabilities", () => {
  it("reports an outdated overlay only when a video is trimmed", async () => {
    const { hello, trimVideo, instance, outdated } = await setup();
    expect(await outdated()).toBe(false); // no owner, no trim

    await hello("overlay"); // owner without trim, nothing trimmed
    await instance.insertMediaForTest("video", "plain", 5_000);
    expect(await outdated()).toBe(false);

    await trimVideo();
    expect(await outdated()).toBe(true); // owner without trim, trimmed video

    await hello("overlay", { caps: ["trim"] }); // newest owner can trim
    expect(await outdated()).toBe(false);
  });

  it("is false for a capable owner and for no owner, even with a trimmed video", async () => {
    const { hello, trimVideo, outdated } = await setup();
    await trimVideo();
    expect(await outdated()).toBe(false);
    await hello("overlay", { caps: ["trim"] });
    expect(await outdated()).toBe(false);
  });

  it("becomes false again when the trim is removed", async () => {
    const { hello, trimVideo, instance, outdated } = await setup();
    const id = await trimVideo();
    await hello("overlay");
    expect(await outdated()).toBe(true);
    const response = await instance.fetch(new Request(`https://channel.internal/media/${String(id)}`, {
      method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ trim_start_ms: null, trim_end_ms: null })
    }));
    expect(response.status).toBe(200);
    expect(await outdated()).toBe(false);
  });

  it("keeps caps across hibernation", async () => {
    const { stub, hello, trimVideo, outdated } = await setup();
    await trimVideo();
    await hello("overlay", { caps: ["trim", "future_thing"] });
    await evictDurableObject(stub);
    expect(await outdated()).toBe(false);
  });

  it("keeps a missing capability across hibernation", async () => {
    const { stub, hello, trimVideo, outdated } = await setup();
    await trimVideo();
    await hello("overlay");
    await evictDurableObject(stub);
    expect(await outdated()).toBe(true);
  });

  it("ignores unknown entries and never closes a hello without caps", async () => {
    const { hello, trimVideo, outdated } = await setup();
    await trimVideo();
    const plain = await hello("overlay");
    const unknownOnly = await hello("overlay", { caps: ["future_thing"] });
    let closed = false;
    void plain.closed.then(() => { closed = true; });
    void unknownOnly.closed.then(() => { closed = true; });
    expect(await outdated()).toBe(true);
    expect(closed).toBe(false);
  });

  it.each([
    ["not an array", "trim"],
    ["too many entries", Array.from({ length: 9 }, () => "trim")],
    ["upper case", ["Trim"]],
    ["too long", ["a".repeat(17)]],
    ["not a string", [1]]
  ])("rejects malformed caps: %s", async (_name, caps) => {
    const { open } = await setup();
    const { socket, closed } = await open("overlay");
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
    expect(await closed).toMatchObject({ reason: "foreign_message" });
  });

  it("leaves the goal socket alone", async () => {
    const { hello, trimVideo, outdated } = await setup();
    await trimVideo();
    await hello("goal");
    expect(await outdated()).toBe(false);
  });
});
