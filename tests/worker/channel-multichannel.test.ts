import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptAesGcm, signLink } from "../../src/crypto";
import type { WorkerEnvironment } from "../../src/index";
import { decryptTopfiSecret, parseAllowedHttpsOrigin } from "../../src/channel";
import { CHANGE_RETENTION_MS, type ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface ChannelRpc {
  fetch(request: Request): Promise<Response>;
  activate(channelId: string): Promise<boolean>;
  checkLink(channelId: string, role: "o" | "g", generation: number): Promise<boolean>;
  rotateLink(role: "overlay" | "goal", actor: ChangeActor): Promise<number | null>;
  setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<void>;
  scheduleAlarmForTest(at: number): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  deleteAlarmForTest(): Promise<void>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown,
    event: unknown, opts?: unknown): Promise<string>;
  setTopfiSecret(secret: { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor):
    Promise<{ ok: boolean; error?: string }>;
  overlayConfig(generation: number): Promise<{
    overlayUrl: string; embed: { x: number; foot: number; size: number; subtitles: boolean };
    scene: { w: number; h: number }
  } | null>;
  topfiStatus(): Promise<{ status: number; body: { reason?: unknown; error?: string } }>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown }>): Promise<void>;
  requestTopfiCheck(): Promise<{ ok: boolean; error?: string }>;
  processTopfiForTest(now: number): Promise<void>;
}

const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

function channel(channelId: string): ChannelRpc {
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  return stub as unknown as ChannelRpc;
}

afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets));

describe("ChannelObject multichannel RPCs", () => {
  it("stores link generations, rotates per role, and rejects suspended channel links", async () => {
    const object = channel("5001");
    await object.activate("5001");

    expect(await object.checkLink("5001", "o", 0)).toBe(true);
    expect(await object.checkLink("5002", "o", 0)).toBe(false);
    expect(await object.rotateLink("overlay", testActor)).toBe(1);
    expect(await object.checkLink("5001", "o", 0)).toBe(false);
    expect(await object.checkLink("5001", "o", 1)).toBe(true);
    await object.setSuspended(true, null, testActor);
    expect(await object.checkLink("5001", "o", 1)).toBe(false);
    await object.setSuspended(false, null, testActor);
    expect(await object.checkLink("5001", "o", 1)).toBe(true);
  });

  it("refuses activation while suspended and recomputes the scheduler when activated", async () => {
    const channelId = "5011";
    const object = channel(channelId);
    await object.activate(channelId);
    await object.deleteAlarmForTest();

    await object.activate(channelId);
    expect(await object.getAlarmForTest()).not.toBeNull();
    await object.setSuspended(true, null, testActor);
    await expect(object.activate(channelId)).resolves.toBe(false);
    expect(await object.checkLink(channelId, "o", 0)).toBe(false);
    // Only the entry of the suspension will expire.
    expect(await object.getAlarmForTest()).toBeGreaterThan(Date.now() + CHANGE_RETENTION_MS - 3_600_000);
    await object.setSuspended(false, null, testActor);
    expect(await object.getAlarmForTest()).not.toBeNull();
  });

  it("rejects channel A's signed websocket credential when fetched directly by channel B", async () => {
    const channelA = channel("5012");
    const channelB = channel("5013");
    await channelA.activate("5012");
    await channelB.activate("5013");
    const tokenA = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, "5012", "o", 0);

    const response = await channelB.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${tokenA}` }
    }));

    expect(response.status).toBe(404);
  });

  it("closes existing sockets on link rotation and refuses rotations while suspended", async () => {
    const channelId = "5005";
    const object = channel(channelId);
    await object.activate(channelId);
    const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", 0);
    const upgraded = await object.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }));
    const socket = (upgraded as Response & { webSocket: WebSocket }).webSocket;
    socket.accept();
    testSockets.add(socket);

    expect(await object.rotateLink("overlay", testActor)).toBe(1);

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(await object.checkLink(channelId, "o", 0)).toBe(false);
    expect(await object.checkLink(channelId, "o", 1)).toBe(true);
    await object.setSuspended(true, null, testActor);
    expect(await object.rotateLink("overlay", testActor)).toBeNull();
  });

  it("accepts allowlisted Topfi URLs and supplies the overlay configuration", async () => {
    const object = channel("5003");
    await object.activate("5003");

    await expect(object.setTopfiSecret({
      origin: "https://elsewhere.example", apiKey: "private-api-key", widgetKey: "private-widget-key"
    }, testActor)).resolves.toEqual({ ok: false, error: "topfi_origin_not_allowed" });
    await expect(object.setTopfiSecret({
      origin: "https://topfi.example", apiKey: "private-api-key", widgetKey: "private-widget-key"
    }, testActor)).resolves.toEqual({ ok: true });
    expect(await object.overlayConfig(0)).toBeNull();
    await object.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    await expect(object.overlayConfig(0)).resolves.toMatchObject({
      overlayUrl: "https://topfi.example/widget#key=private-widget-key",
      embed: { x: 1245, foot: 818, size: 510, subtitles: true }
    });
    expect(await object.overlayConfig(1)).toBeNull();
  });

  it("rejects non-default Topfi ports when writing secrets", async () => {
    const object = channel("5014");

    expect(parseAllowedHttpsOrigin("https://topfi.example:8443", "https://topfi.example:8443")).toBeNull();
    await expect(object.setTopfiSecret({
      origin: "https://topfi.example:8443", apiKey: "private-api-key", widgetKey: "private-widget-key"
    }, testActor)).resolves.toEqual({ ok: false, error: "topfi_origin_not_allowed" });
    expect(parseAllowedHttpsOrigin("https://topfi.example:443", "https://topfi.example")).toBe("https://topfi.example");
  });

  it("rejects a stored Topfi secret with a non-default port when reading it for use", async () => {
    const key = new Uint8Array(32).fill(9);
    const stored = await encryptAesGcm(key, JSON.stringify({
      origin: "https://topfi.example:8443", apiKey: "private-api-key", widgetKey: "private-widget-key"
    }), "5014|topfi_secret");

    await expect(decryptTopfiSecret(key, stored, "5014", "https://topfi.example:8443")).resolves.toBeNull();
  });

  it("sanitizes undocumented Topfi status reasons without returning upstream text", async () => {
    const object = channel("5015");
    await object.activate("5015");
    await object.setTopfiSecret({ origin: "https://topfi.example", apiKey: "private", widgetKey: "widget" }, testActor);
    await object.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    await object.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "internal upstream diagnostic", busy: false, current_job: null,
      budget: { available: false }
    } }]);
    expect(await object.requestTopfiCheck()).toMatchObject({ ok: true });
    await object.processTopfiForTest(Date.now() + 1_000);
    const result = await object.topfiStatus();

    const second = channel("5016");
    await second.activate("5016");
    await second.setTopfiSecret({ origin: "https://topfi.example", apiKey: "private", widgetKey: "widget" }, testActor);
    await second.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    await second.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: 42, busy: false, current_job: null, budget: { available: false }
    } }]);
    expect(await second.requestTopfiCheck()).toMatchObject({ ok: true });
    await second.processTopfiForTest(Date.now() + 1_000);
    const nonStringReason = await second.topfiStatus();

    expect(result.status).toBe(200);
    expect(result.body.reason).toBe("unavailable");
    expect(JSON.stringify(result.body)).not.toContain("internal upstream diagnostic");
    expect(nonStringReason.status).toBe(200);
    expect(nonStringReason.body.reason).toBe("unavailable");
  });

  it("closes playback sockets, keeps only the alarm for the history, and rejects ingest while suspended", async () => {
    const channelId = "5004";
    const object = channel(channelId);
    await object.activate(channelId);
    const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", 0);
    const upgraded = await object.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }));
    const socket = (upgraded as Response & { webSocket: WebSocket }).webSocket;
    socket.accept();
    testSockets.add(socket);
    await object.scheduleAlarmForTest(Date.now() + 60_000);

    await object.setSuspended(true, null, testActor);

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(await object.getAlarmForTest()).toBeGreaterThan(Date.now() + CHANGE_RETENTION_MS - 3_600_000);
    expect(await object.ingest("channel.follow", "2", "message-id", Date.now(), { broadcaster_user_id: channelId }))
      .toBe("suspended");
  });
});
