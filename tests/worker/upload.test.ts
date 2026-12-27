import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { VOICE_PREVIEWS_PER_MINUTE } from "../../src/channel/voice-preview";
import { MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT } from "../../src/media";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const workerEnv = env as unknown as WorkerEnvironment;
let sequence = 0;
const uploadChannels = new Set<ChannelAlarmStub>();

function uploadChannel(channelId: string): { setMediaUsageForTest(count: number, bytes: number): Promise<void> } {
  const stub = env.CHANNEL.getByName(channelId);
  uploadChannels.add(stub as unknown as ChannelAlarmStub);
  return stub as unknown as { setMediaUsageForTest(count: number, bytes: number): Promise<void> };
}

function nextId(): string {
  sequence += 1;
  return String(3000 + sequence);
}

async function setup(): Promise<{ channelId: string; cookie: string }> {
  const channelId = nextId();
  const login = `upload_${sequence}`;
  await env.DIRECTORY.getByName("directory").touchUser(channelId, login);
  await env.DIRECTORY.getByName("directory").addChannel({
    broadcasterId: channelId, login, displayName: login, createdBy: channelId
  });
  await env.DIRECTORY.getByName("directory").storeIdentityToken(channelId, "fixture-identity-token", Date.now());
  const active = await activateChannel(workerEnv, channelId);
  if (!active.ok) throw new Error("channel_setup_failed");
  uploadChannel(channelId);
  const now = Math.floor(Date.now() / 1000);
  const cookie = (await createSessionCookie(workerEnv.SESSION_KEY!, {
    uid: channelId, login, epoch: 0, exp: now + 86_400
  }, now)).split(";")[0]!;
  return { channelId, cookie };
}

/** Waits until a running upload holds its quota. Its body is read earlier, so a sent chunk does not prove that. */
async function quotaReserved(channelId: string): Promise<void> {
  await vi.waitFor(async () => expect(await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance, state) =>
    state.storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM media_upload_reservation").one().count
  )).toBe(1), { timeout: 10_000 });
}

function imageBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
}

function uploadRequest(channelId: string, cookie: string, bytes = imageBytes(), mime = "image/png",
  length = bytes.byteLength): Request {
  return new Request(`https://alertwerk.test/api/c/${channelId}/media`, {
    method: "POST",
    headers: {
      cookie,
      origin: "https://alertwerk.test",
      "content-type": mime,
      "content-length": String(length),
      "x-aw-name": encodeURIComponent("sample.png")
    },
    body: bytes as BodyInit
  });
}

async function mediaUsage(channelId: string, cookie: string): Promise<unknown> {
  const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, { headers: { cookie } }), env);
  expect(response.status).toBe(200);
  return (await response.json() as { usage?: unknown }).usage;
}

describe("media upload API", () => {
  beforeEach(async () => {
    for (const channel of await env.DIRECTORY.getByName("directory").allChannels()) {
      if (channel.status === "active") await env.DIRECTORY.getByName("directory").setStatus(channel.channelId, "suspended");
    }
  });

  afterEach(async () => {
    for (const channel of await env.DIRECTORY.getByName("directory").allChannels()) {
      if (channel.status === "active") await env.DIRECTORY.getByName("directory").setStatus(channel.channelId, "suspended");
    }
    await cleanupWorkerTestEnvironment(uploadChannels, new Set(), new Set());
  });

  it("requires a known length and rejects unsupported or mismatched media", async () => {
    const { channelId, cookie } = await setup();
    const headers = new Headers(uploadRequest(channelId, cookie).headers);
    headers.delete("content-length");
    const missingLength = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, {
      method: "POST", headers
    }), env);
    const unsupported = await handleRequest(uploadRequest(channelId, cookie, imageBytes(), "image/svg+xml"), env);
    const wrongMagic = await handleRequest(uploadRequest(channelId, cookie, imageBytes(), "image/jpeg"), env);

    expect(missingLength.status).toBe(411);
    expect(unsupported.status).toBe(415);
    expect(wrongMagic.status).toBe(400);
  });

  it("rejects oversized and unequal content lengths before saving metadata", async () => {
    const { channelId, cookie } = await setup();
    const oversized = await handleRequest(uploadRequest(channelId, cookie, imageBytes(), "image/png",
      50 * 1024 * 1024 + 1), env);
    const longerBytes = new Uint8Array([...imageBytes(), 0x01]);
    const longer = await handleRequest(uploadRequest(channelId, cookie, longerBytes, "image/png",
      imageBytes().byteLength), env);
    const shorter = await handleRequest(uploadRequest(channelId, cookie, imageBytes(), "image/png",
      imageBytes().byteLength + 1), env);

    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ error: "upload_too_large" });
    expect(longer.status).toBe(400);
    expect(await longer.json()).toMatchObject({ error: "upload_length_mismatch" });
    expect(shorter.status).toBe(400);
    expect(await shorter.json()).toMatchObject({ error: "upload_length_mismatch" });
  });

  it("requires a same-origin upload and a session authorized for the target channel", async () => {
    const first = await setup();
    const second = await setup();
    const missingOriginHeaders = new Headers(uploadRequest(first.channelId, first.cookie).headers);
    missingOriginHeaders.delete("origin");
    const missingOrigin = await handleRequest(new Request(`https://alertwerk.test/api/c/${first.channelId}/media`, {
      method: "POST", headers: missingOriginHeaders, body: imageBytes() as BodyInit
    }), env);
    const foreignOriginHeaders = new Headers(uploadRequest(first.channelId, first.cookie).headers);
    foreignOriginHeaders.set("origin", "https://elsewhere.example");
    const foreignOrigin = await handleRequest(new Request(`https://alertwerk.test/api/c/${first.channelId}/media`, {
      method: "POST", headers: foreignOriginHeaders, body: imageBytes() as BodyInit
    }), env);
    const otherChannel = await handleRequest(uploadRequest(second.channelId, first.cookie), env);

    expect(missingOrigin.status).toBe(403);
    expect(foreignOrigin.status).toBe(403);
    expect(otherChannel.status).toBe(404);
  });

  it("serves shared default media to an authenticated settings session", async () => {
    const { channelId, cookie } = await setup();
    const response = await handleRequest(new Request("https://alertwerk.test/media/default/standard.png", {
      headers: { cookie }
    }), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/png");
    const listed = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, { headers: { cookie } }), env);
    const media = await listed.json() as { media: Array<{ id: number; name: string }> };
    const standard = media.media.find((item) => item.name === "Standard");
    expect(standard).toBeDefined();
    const protectedDelete = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media/${standard!.id}`, {
      method: "DELETE", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    expect(protectedDelete.status).toBe(403);
    expect(await protectedDelete.json()).toMatchObject({ error: "system_media_protected" });
  });

  it("sanitizes upload names, renames and deletes media, and never reuses a deleted ID", async () => {
    const { channelId, cookie } = await setup();
    const firstRequest = uploadRequest(channelId, cookie);
    const firstHeaders = new Headers(firstRequest.headers);
    firstHeaders.set("x-aw-name", encodeURIComponent("sample\u0001.png"));
    const firstResponse = await handleRequest(new Request(firstRequest.url, {
      method: "POST", headers: firstHeaders, body: imageBytes() as BodyInit
    }), env);
    expect(firstResponse.status).toBe(201);
    const first = await firstResponse.json() as { id: number; name: string };
    expect(first.name).toBe("sample.png");
    expect(first).toMatchObject({ trim_start_ms: null, trim_end_ms: null });

    const renamed = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media/${first.id}`, {
      method: "PATCH", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ name: "renamed.png" })
    }), env);
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ id: first.id, name: "renamed.png" });

    const listed = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, { headers: { cookie } }), env);
    const list = await listed.json() as { media: Array<{ id: number; name: string; url: string }> };
    const firstRow = list.media.find((item) => item.id === first.id)!;
    const firstKey = decodeURIComponent(new URL(firstRow.url, "https://alertwerk.test").pathname.slice("/media/".length));
    const deleted = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media/${first.id}`, {
      method: "DELETE", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    expect(deleted.status).toBe(204);
    // The file stays in the trash.
    expect(await env.MEDIA.head(firstKey)).not.toBeNull();

    const second = await handleRequest(uploadRequest(channelId, cookie), env);
    expect(second.status).toBe(201);
    const secondRow = await second.json() as { id: number };
    expect(secondRow.id).not.toBe(first.id);
  });

  it("rate limits paid voice previews per channel", async () => {
    const { channelId, cookie } = await setup();
    const makeRequest = () => new Request(`https://alertwerk.test/api/c/${channelId}/voices/preview`, {
      method: "POST", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ text: "Probe", voice: "de-DE-Neural2-B" })
    });
    const statuses = [];
    for (let attempt = 0; attempt < VOICE_PREVIEWS_PER_MINUTE; attempt += 1) statuses.push((await handleRequest(makeRequest(), env)).status);
    // Without a key of the provider nothing is made, but the attempt counts.
    expect(new Set(statuses)).toEqual(new Set([502]));
    const limited = await handleRequest(makeRequest(), env);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: "rate_limited" });
  });

  it("streams a valid image, returns it in the media list, and protects referenced media", async () => {
    const { channelId, cookie } = await setup();
    const uploaded = await handleRequest(uploadRequest(channelId, cookie), env);
    expect(uploaded.status).toBe(201);
    const media = await uploaded.json() as { id: number; kind: string; bytes: number; name: string };
    expect(media).toMatchObject({ kind: "image", bytes: imageBytes().byteLength, name: "sample.png" });

    const alertsResponse = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/alerts`, {
      headers: { cookie }
    }), env);
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number; name: string; doc: Record<string, unknown> }> };
    const seed = alerts.alerts[0]!;
    const doc = structuredClone(seed.doc) as { layers: Array<Record<string, unknown>> };
    let image = doc.layers.find((layer) => layer.type === "image");
    if (!image) {
      image = { id: "upload_image", type: "image", name: "Uploaded image", media_id: media.id, fit: "contain",
        x: 0, y: 0, w: 100, h: 100, z: -1, opacity: 1,
        enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
        states: ["normal", "neutral"] };
      doc.layers.push(image);
    }
    image.media_id = media.id;
    const saved = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/alerts`, {
      method: "POST",
      headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ name: "Referenced upload", doc, expected_revision: 0 })
    }), env);
    expect(saved.status).toBe(201);

    const deletion = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media/${media.id}`, {
      method: "DELETE",
      headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), env);
    expect(deletion.status).toBe(409);
    expect(await deletion.json()).toMatchObject({ error: "in_use", used_by: [{ name: "Referenced upload" }] });

    const listed = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, { headers: { cookie } }), env);
    expect(await listed.json()).toMatchObject({
      media: expect.arrayContaining([expect.objectContaining({ id: media.id, name: "sample.png" })])
    });
  });

  it("protects uploaded images referenced only by the scene background", async () => {
    const { channelId, cookie } = await setup();
    const uploaded = await handleRequest(uploadRequest(channelId, cookie), env);
    expect(uploaded.status).toBe(201);
    const media = await uploaded.json() as { id: number };
    const configResponse = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/config`, {
      headers: { cookie }
    }), env);
    const config = await configResponse.json() as { revision: number };
    const savedConfig = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/config`, {
      method: "PUT", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: config.revision, scene_bg: { kind: "image", media_id: media.id } })
    }), env);
    expect(savedConfig.status).toBe(200);

    const listed = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, { headers: { cookie } }), env);
    const listedMedia = await listed.json() as { media: Array<{ id: number; used_by: unknown[] }> };
    expect(listedMedia.media.find((item) => item.id === media.id)).toMatchObject({
      used_by: [expect.objectContaining({ kind: "scene", name: "Szene", layer: "Hintergrund" })]
    });
    const deletion = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media/${media.id}`, {
      method: "DELETE", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);

    expect(deletion.status).toBe(409);
    expect(await deletion.json()).toMatchObject({ error: "in_use",
      used_by: [expect.objectContaining({ kind: "scene", name: "Szene", layer: "Hintergrund" })] });
  });

  it("enforces the documented per-channel media count and byte quotas before writing to R2", async () => {
    const { channelId, cookie } = await setup();
    const channel = uploadChannel(channelId);
    await channel.setMediaUsageForTest(100, 0);
    const response = await handleRequest(uploadRequest(channelId, cookie), env);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "media_limit" });
    expect(await env.MEDIA.list({ prefix: `c/${channelId}/media/` })).toMatchObject({ objects: [] });
  });

  it("reports an empty usage for a channel that only has the shared default media", async () => {
    const { channelId, cookie } = await setup();
    expect(await mediaUsage(channelId, cookie)).toEqual({
      count: 0, bytes: 0, deleting: 0, trashed: { count: 0, bytes: 0 }, max_count: MAX_CHANNEL_MEDIA_COUNT, max_bytes: MAX_CHANNEL_MEDIA_BYTES
    });
  });

  it("counts uploaded media in the usage, also in the trash", async () => {
    const { channelId, cookie } = await setup();
    const uploaded = await handleRequest(uploadRequest(channelId, cookie), env);
    const { id } = await uploaded.json() as { id: number };
    expect(await mediaUsage(channelId, cookie)).toMatchObject({ count: 1, bytes: imageBytes().byteLength, deleting: 0 });

    await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media/${id}`, {
      method: "DELETE", headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    expect(await mediaUsage(channelId, cookie)).toMatchObject({ count: 1, bytes: imageBytes().byteLength, deleting: 0,
      trashed: { count: 1, bytes: imageBytes().byteLength } });
  });

  it("keeps media marked for deletion in the usage because the upload check counts them too", async () => {
    const { channelId, cookie } = await setup();
    await uploadChannel(channelId).setMediaUsageForTest(MAX_CHANNEL_MEDIA_COUNT, 1_000);
    await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance, state) => {
      state.storage.sql.exec("UPDATE media SET pending_deletion = 1 WHERE name IN ('Quota fixture 0', 'Quota fixture 1')");
    });
    expect(await mediaUsage(channelId, cookie)).toMatchObject({ count: MAX_CHANNEL_MEDIA_COUNT, bytes: 1_000, deleting: 2 });
    const rejected = await handleRequest(uploadRequest(channelId, cookie), env);
    expect(rejected.status).toBe(413);
  });

  it("reports exactly the free bytes the upload check still accepts and leaves reservations out", async () => {
    const { channelId, cookie } = await setup();
    const size = imageBytes().byteLength;
    await uploadChannel(channelId).setMediaUsageForTest(3, MAX_CHANNEL_MEDIA_BYTES - size);
    await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance, state) => {
      state.storage.sql.exec("INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES ('running', 1, ?)", Date.now());
    });
    expect(await mediaUsage(channelId, cookie)).toMatchObject({ count: 3, bytes: MAX_CHANNEL_MEDIA_BYTES - size });
    expect((await handleRequest(uploadRequest(channelId, cookie), env)).status).toBe(413);

    await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM media_upload_reservation");
    });
    expect((await handleRequest(uploadRequest(channelId, cookie), env)).status).toBe(201);
    expect(await mediaUsage(channelId, cookie)).toMatchObject({ count: 4, bytes: MAX_CHANNEL_MEDIA_BYTES });
    expect((await handleRequest(uploadRequest(channelId, cookie), env)).status).toBe(413);
  });

  it("releases a reserved quota slot after an upload fails validation", async () => {
    const { channelId, cookie } = await setup();
    const channel = uploadChannel(channelId);
    await channel.setMediaUsageForTest(99, 0);
    const invalid = await handleRequest(uploadRequest(channelId, cookie, new Uint8Array(9).fill(1)), env);
    const valid = await handleRequest(uploadRequest(channelId, cookie), env);

    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "media_signature_mismatch" });
    expect(valid.status).toBe(201);
  });

  it("reserves channel quota while an upload stream is still in progress", async () => {
    const { channelId, cookie } = await setup();
    const channel = uploadChannel(channelId);
    await channel.setMediaUsageForTest(99, 0);
    let releaseBody!: () => void;
    const bodyGate = new Promise<void>((resolve) => { releaseBody = resolve; });
    let pulled = false;
    const slowBody = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!pulled) {
          pulled = true;
          controller.enqueue(imageBytes().slice(0, 8));
          return;
        }
        await bodyGate;
        controller.enqueue(imageBytes().slice(8));
        controller.close();
      }
    });
    const slowRequest = new Request(`https://alertwerk.test/api/c/${channelId}/media`, {
      method: "POST",
      headers: { cookie, origin: "https://alertwerk.test", "content-type": "image/png",
        "content-length": String(imageBytes().byteLength), "x-aw-name": "slow.png" },
      body: slowBody as unknown as BodyInit
    });
    const firstUpload = handleRequest(slowRequest, env);
    let overlapping: Response;
    let first: Response;
    try {
      await quotaReserved(channelId);
      overlapping = await handleRequest(uploadRequest(channelId, cookie, imageBytes(), "image/png", imageBytes().byteLength), env);
    } finally {
      releaseBody();
      first = await firstUpload;
    }

    expect(overlapping.status).toBe(413);
    expect(await overlapping.json()).toMatchObject({ error: "media_limit" });
    expect(first.status).toBe(201);
  });

  it("reserves byte quota while an upload stream is still in progress", async () => {
    const { channelId, cookie } = await setup();
    const channel = uploadChannel(channelId);
    await channel.setMediaUsageForTest(1, MAX_CHANNEL_MEDIA_BYTES - 10);
    let releaseBody!: () => void;
    const bodyGate = new Promise<void>((resolve) => { releaseBody = resolve; });
    let pulled = false;
    const slowBody = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!pulled) {
          pulled = true;
          controller.enqueue(imageBytes().slice(0, 8));
          return;
        }
        await bodyGate;
        controller.enqueue(imageBytes().slice(8));
        controller.close();
      }
    });
    const firstUpload = handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, {
      method: "POST", headers: { cookie, origin: "https://alertwerk.test", "content-type": "image/png",
        "content-length": String(imageBytes().byteLength), "x-aw-name": "slow.png" }, body: slowBody as unknown as BodyInit
    }), env);
    let overlapping: Response;
    let first: Response;
    try {
      await quotaReserved(channelId);
      overlapping = await handleRequest(uploadRequest(channelId, cookie), env);
    } finally {
      releaseBody();
      first = await firstUpload;
    }

    expect(overlapping.status).toBe(413);
    expect(await overlapping.json()).toMatchObject({ error: "media_limit" });
    expect(first.status).toBe(201);
  });
});
