import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signLink } from "../../src/crypto";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import { deleteMediaObject, exceedsChannelMediaQuota, MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT,
  MEDIA_UPLOAD_MAX_MS, mediaKindsForValidation, serveMedia, storeMediaUpload } from "../../src/media";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const mediaChannels = new Set<ChannelAlarmStub>();

function channel(channelId: string) {
  const stub = env.CHANNEL.getByName(channelId);
  mediaChannels.add(stub as unknown as ChannelAlarmStub);
  return stub;
}

afterEach(async () => cleanupWorkerTestEnvironment(mediaChannels, new Set(), new Set()));

/** The row an upload leaves behind for a file under `c/`. */
async function addMediaRow(channelId: string, key: string): Promise<void> {
  await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance: unknown, state: DurableObjectState) => {
    state.storage.sql.exec(`INSERT INTO media (r2_key, kind, mime, bytes, name, created_at)
      VALUES (?, 'image', 'image/png', 6, ?, 1)`, key, key);
  });
}

/** What deleting a medium leaves behind while its file still exists. */
async function markPendingDeletion(channelId: string, key: string): Promise<void> {
  await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance: unknown, state: DurableObjectState) => {
    state.storage.sql.exec("UPDATE media SET pending_deletion = 1 WHERE r2_key = ?", key);
  });
}

/** An active channel and a fetch of one of its media through the overlay link. */
async function overlayChannel(channelId: string) {
  const workerEnv = env as unknown as WorkerEnvironment;
  await channel(channelId).activate(channelId);
  const token = await signLink(workerEnv.LINK_KEY!, channelId, "o", 0);
  return (key: string, headers: Record<string, string> = {}) => handleRequest(new Request(
    `https://alertwerk.test/media/${encodeURIComponent(key)}?t=${encodeURIComponent(token)}`, { headers }
  ), workerEnv);
}

describe("overlay link and the deletion status", () => {
  const bucket = (env as unknown as WorkerEnvironment).MEDIA;

  it("no longer serves a medium that is being deleted", async () => {
    const channelId = "7003";
    const key = `c/${channelId}/media/trashed`;
    const get = await overlayChannel(channelId);
    await bucket.put(key, "abcdef");
    await addMediaRow(channelId, key);
    for (const [headers, status] of [[{}, 200], [{ Range: "bytes=1-3" }, 206]] as const) {
      const response = await get(key, headers);
      expect(response.status).toBe(status);
      await response.arrayBuffer();
    }

    await markPendingDeletion(channelId, key);

    expect((await get(key)).status).toBe(404);
    expect((await get(key, { Range: "bytes=1-3" })).status).toBe(404);
    expect(await bucket.head(key)).not.toBeNull();
    await bucket.delete(key);
  });

  it("needs no media row for default and TTS files", async () => {
    const channelId = "7004";
    const get = await overlayChannel(channelId);
    for (const key of [`tts/${channelId}/voice.mp3`, "default/without-row.png"]) {
      await bucket.put(key, "abcdef");
      const response = await get(key);
      expect(response.status, key).toBe(200);
      await response.arrayBuffer();
      await bucket.delete(key);
    }
  });

  it("answers 404 for a channel file without a media row", async () => {
    const channelId = "7005";
    const key = `c/${channelId}/media/orphan`;
    const get = await overlayChannel(channelId);
    await bucket.put(key, "abcdef");

    expect((await get(key)).status).toBe(404);
    await bucket.delete(key);
  });
});

describe("cache rules of media answers", () => {
  const bucket = (env as unknown as WorkerEnvironment).MEDIA;
  const cached = `private, max-age=${60 * 60 * 24 * 7}`;

  it("does not let a missing file be remembered, and serves the same URL once it is back", async () => {
    const channelId = "7006";
    const key = `c/${channelId}/media/comes-back`;
    const get = await overlayChannel(channelId);
    await addMediaRow(channelId, key);
    for (const headers of [{}, { Range: "bytes=1-3" }, { Range: "items=1" }] as Record<string, string>[]) {
      const missing = await get(key, headers);
      expect(missing.status).toBe(404);
      expect(missing.headers.get("cache-control")).toBe("no-store");
    }

    await bucket.put(key, "abcdef");
    try {
      for (const [headers, status] of [[{}, 200], [{ Range: "bytes=1-3" }, 206]] as const) {
        const response = await get(key, headers);
        expect(response.status).toBe(status);
        expect(response.headers.get("cache-control")).toBe(cached);
        await response.arrayBuffer();
      }
      for (const range of ["bytes=8-9", "items=1"]) {
        const outside = await get(key, { Range: range });
        expect(outside.status, range).toBe(416);
        expect(outside.headers.get("cache-control"), range).toBe("no-store");
      }
    } finally {
      await bucket.delete(key);
    }
  });

  it("does not let a missing default file be remembered", async () => {
    const get = await overlayChannel("7007");
    const response = await get("default/missing.png");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("does not let a failure of ASSETS be remembered or cut into a range", async () => {
    for (const [status, expected] of [[500, 500], [307, 404], [404, 404]] as const) {
      const fakeEnv = {
        MEDIA: { get: async () => null, head: async () => null },
        ASSETS: { fetch: async () => new Response("failure", { status }) }
      } as unknown as WorkerEnvironment;
      for (const headers of [{}, { Range: "bytes=1-3" }] as Record<string, string>[]) {
        const response = await serveMedia(new Request("https://alertwerk.test/media/file.png", { headers }),
          fakeEnv, "default/file.png");
        expect(response.status, String(status)).toBe(expected);
        expect(response.headers.get("cache-control"), String(status)).toBe("no-store");
      }
    }
  });
});

describe("protected media delivery", () => {
  it("enforces documented per-channel media count and byte quotas", () => {
    expect(exceedsChannelMediaQuota(MAX_CHANNEL_MEDIA_COUNT, 0, 1)).toBe(true);
    expect(exceedsChannelMediaQuota(0, MAX_CHANNEL_MEDIA_BYTES - 1, 2)).toBe(true);
    expect(exceedsChannelMediaQuota(0, 0, 1)).toBe(false);
  });

  it("keeps metadata available for retry when R2 deletion fails", async () => {
    const removeMetadata = vi.fn();
    const deleteObject = vi.fn(async () => { throw new Error("r2_unavailable"); });
    await expect(deleteMediaObject("c/7000/media/retry.png", { delete: deleteObject }, removeMetadata)).rejects.toThrow("r2_unavailable");
    expect(removeMetadata).not.toHaveBeenCalled();
  });

  it("marks media unavailable before R2 delete and restores it when R2 fails", async () => {
    let releaseDelete!: () => void;
    let deleteStarted!: () => void;
    const gate = new Promise<void>((resolve) => { releaseDelete = resolve; });
    const started = new Promise<void>((resolve) => { deleteStarted = resolve; });
    let pending = false;
    const removeMetadata = vi.fn();
    const deletion = Reflect.apply(deleteMediaObject, undefined, ["c/7000/media/pending.png", {
      delete: async () => { deleteStarted(); await gate; throw new Error("r2_unavailable"); }
    }, removeMetadata, () => { pending = true; }, () => { pending = false; }]) as Promise<void>;
    await started;
    expect(pending).toBe(true);
    releaseDelete();
    await expect(deletion).rejects.toThrow("r2_unavailable");
    expect(pending).toBe(false);
    expect(removeMetadata).not.toHaveBeenCalled();
  });

  it("omits pending deletions from the media kinds used for alert validation", () => {
    expect(mediaKindsForValidation([
      { id: 1, kind: "image", pending_deletion: 0 },
      { id: 2, kind: "video", pending_deletion: 1 }
    ])).toEqual(new Map([[1, "image"]]));
  });

  it("uses one ranged R2 read and returns only the requested bytes", async () => {
    const get = vi.fn(async () => ({
      body: new Response("bcd").body!, size: 6, httpMetadata: { contentType: "text/plain" },
      httpEtag: "fixture-etag", uploaded: new Date()
    }));
    const fakeEnv = { MEDIA: { get } } as unknown as WorkerEnvironment;
    const response = await serveMedia(new Request("https://alertwerk.test/media/file.txt", {
      headers: { range: "bytes=1-3" }
    }), fakeEnv, "c/fixture/media/file.txt");

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 1-3/6");
    expect(await response.text()).toBe("bcd");
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("c/fixture/media/file.txt", { range: { offset: 1, length: 3 } });
  });

  it("implements byte ranges for default assets served from ASSETS", async () => {
    const workerEnv = env as unknown as WorkerEnvironment;
    const key = "default/standard.png";
    const original = await workerEnv.MEDIA.get(key);
    const originalBytes = original ? new Uint8Array(await original.arrayBuffer()) : null;
    const originalMetadata = original?.httpMetadata;
    const originalCustomMetadata = original?.customMetadata;
    await workerEnv.MEDIA.delete(key);
    try {
      const asset = await workerEnv.ASSETS.fetch(new Request("https://alertwerk-assets.invalid/default/standard.png"));
      const bytes = new Uint8Array(await asset.arrayBuffer());
      const channelId = "7002";
      await channel(channelId).activate(channelId);
      const token = await signLink(workerEnv.LINK_KEY!, channelId, "o", 0);
      const url = `https://alertwerk.test/media/${key}?t=${encodeURIComponent(token)}`;
      const partial = await handleRequest(new Request(url, { headers: { Range: "bytes=0-3" } }), workerEnv);

      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(partial.headers.get("content-range")).toBe(`bytes 0-3/${bytes.byteLength}`);
      expect(new Uint8Array(await partial.arrayBuffer())).toEqual(bytes.slice(0, 4));

      const invalid = await handleRequest(new Request(url, {
        headers: { Range: `bytes=${bytes.byteLength}-` }
      }), workerEnv);
      expect(invalid.status).toBe(416);
      expect(invalid.headers.get("cache-control")).toBe("no-store");
      expect(invalid.headers.get("content-range")).toBe(`bytes */${bytes.byteLength}`);
    } finally {
      if (originalBytes) {
        await workerEnv.MEDIA.put(key, originalBytes, {
          ...(originalMetadata ? { httpMetadata: originalMetadata } : {}),
          ...(originalCustomMetadata ? { customMetadata: originalCustomMetadata } : {})
        });
      }
    }
  });

  it("streams R2 media with byte ranges and rejects unsatisfiable ranges", async () => {
    const workerEnv = env as unknown as WorkerEnvironment;
    const channelId = "7001";
    const key = `c/${channelId}/media/range-fixture.txt`;
    await workerEnv.MEDIA.put(key, "abcdef", { httpMetadata: { contentType: "text/plain" } });
    try {
      const instance = channel(channelId);
      await instance.activate(channelId);
      await addMediaRow(channelId, key);
      const token = await signLink(workerEnv.LINK_KEY!, channelId, "o", 0);
      const rangeResponse = await handleRequest(new Request(
        `https://alertwerk.test/media/${encodeURIComponent(key)}?t=${encodeURIComponent(token)}`,
        { headers: { Range: "bytes=1-3" } }
      ), workerEnv);

      expect(rangeResponse.status).toBe(206);
      expect(rangeResponse.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(rangeResponse.headers.get("content-range")).toBe("bytes 1-3/6");
      expect(rangeResponse.headers.get("content-length")).toBe("3");
      expect(await rangeResponse.text()).toBe("bcd");

      const invalidResponse = await handleRequest(new Request(
        `https://alertwerk.test/media/${encodeURIComponent(key)}?t=${encodeURIComponent(token)}`,
        { headers: { Range: "bytes=8-9" } }
      ), workerEnv);
      expect(invalidResponse.status).toBe(416);
      expect(invalidResponse.headers.get("content-range")).toBe("bytes */6");
    } finally {
      await workerEnv.MEDIA.delete(key);
    }
  });
});

describe("storeMediaUpload", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const request = (body: BodyInit): Request => new Request("https://channel.internal/media", { method: "POST", body,
    headers: { "content-type": "image/png", "content-length": String(PNG.byteLength), "x-aw-name": "bild.png" } });
  /** Sends `first` and then nothing more. */
  const stalled = (first: Uint8Array, cancel = vi.fn()) => ({ cancel, body: new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(first); }, cancel
  }) as unknown as BodyInit });
  const steps = () => ({ reserve: vi.fn(() => true), putStarted: vi.fn() });
  const withBucket = (put: (...args: unknown[]) => Promise<unknown>, remove = vi.fn()): WorkerEnvironment =>
    ({ MEDIA: { put, delete: remove } }) as unknown as WorkerEnvironment;

  afterEach(() => { vi.useRealTimers(); });

  it("reserves under the id that ends the key, then says that the put begins, then puts", async () => {
    const calls: string[] = [];
    const reserve = vi.fn((id: string, bytes: number) => { calls.push(`reserve ${id} ${String(bytes)}`); return true; });
    const result = await storeMediaUpload(request(PNG.slice()), withBucket(async (key, body) => {
      calls.push(`put ${String(key)}`);
      await new Response(body as ReadableStream).arrayBuffer();
    }), "7000", { reserve, putStarted: () => { calls.push("started"); } });
    const id = reserve.mock.calls[0]![0];
    expect(calls).toEqual([`reserve ${id} 9`, "started", `put c/7000/media/${id}`]);
    expect(result).toMatchObject({ ok: true, media: { key: `c/7000/media/${id}` } });
  });

  it("does not delete after a failed put", async () => {
    const remove = vi.fn();
    const watched = steps();
    expect(await storeMediaUpload(request(PNG.slice()), withBucket(async () => { throw new Error("r2_down"); }, remove),
      "7000", watched)).toEqual({ ok: false, status: 502, error: "media_storage_failed" });
    expect(watched.putStarted).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
  });

  it("gives up a stalled stream after the longest duration, before the put and during it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    for (const [first, puts] of [[PNG.slice(0, 4), 0], [PNG.slice(0, 8), 1]] as const) {
      const watched = steps();
      const { body, cancel } = stalled(first);
      const put = vi.fn(async (_key: unknown, stream: unknown) => { await new Response(stream as ReadableStream).arrayBuffer(); });
      let settled = false;
      const result = storeMediaUpload(request(body), withBucket(put), "7000", watched).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(MEDIA_UPLOAD_MAX_MS - 1);
      expect(settled).toBe(false);
      expect(put).toHaveBeenCalledTimes(puts);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toEqual({ ok: false, status: 408, error: "upload_timeout" });
      expect(cancel).toHaveBeenCalledOnce();
      expect(watched.putStarted).toHaveBeenCalledTimes(puts);
    }
  });

  it("does not wait longer for R2 itself either", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const result = storeMediaUpload(request(PNG.slice()), withBucket(() => new Promise(() => {})), "7000", steps());
    await vi.advanceTimersByTimeAsync(MEDIA_UPLOAD_MAX_MS);
    expect(await result).toEqual({ ok: false, status: 408, error: "upload_timeout" });
  });
});
