import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { signLink } from "../../src/crypto";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import { serveMedia } from "../../src/media";

describe("protected media delivery", () => {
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
      await workerEnv.CHANNEL.getByName(channelId).activate(channelId);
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
      const channel = workerEnv.CHANNEL.getByName(channelId);
      await channel.activate(channelId);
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
