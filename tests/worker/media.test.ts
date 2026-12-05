import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signLink } from "../../src/crypto";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import { deleteMediaObject, exceedsChannelMediaQuota, MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT,
  mediaKindsForValidation, persistMediaMetadata, serveMedia, type StoredUpload } from "../../src/media";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const mediaChannels = new Set<ChannelAlarmStub>();

function channel(channelId: string) {
  const stub = env.CHANNEL.getByName(channelId);
  mediaChannels.add(stub as unknown as ChannelAlarmStub);
  return stub;
}

afterEach(async () => cleanupWorkerTestEnvironment(mediaChannels, new Set(), new Set()));

describe("protected media delivery", () => {
  it("enforces documented per-channel media count and byte quotas", () => {
    expect(exceedsChannelMediaQuota(MAX_CHANNEL_MEDIA_COUNT, 0, 1)).toBe(true);
    expect(exceedsChannelMediaQuota(0, MAX_CHANNEL_MEDIA_BYTES - 1, 2)).toBe(true);
    expect(exceedsChannelMediaQuota(0, 0, 1)).toBe(false);
  });

  it("deletes the uploaded R2 object when metadata persistence fails", async () => {
    const upload: StoredUpload = { key: "c/7000/media/failure.png", kind: "image", mime: "image/png",
      bytes: 9, durationMs: null, name: "failure.png" };
    const remove = vi.fn(async () => undefined);
    const persisted = await persistMediaMetadata(upload, { delete: remove }, () => { throw new Error("sqlite_failed"); });
    expect(persisted).toBe(false);
    expect(remove).toHaveBeenCalledWith(upload.key);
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
