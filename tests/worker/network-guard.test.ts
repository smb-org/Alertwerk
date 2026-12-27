import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { outboundFetch, takeBlockedRequests } from "./network-guard";

const URL_OUTSIDE = "https://api.twitch.tv/helix/channels?broadcaster_id=1";

describe("network guard of the worker tests", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("rejects and records a request inside a Durable Object, even when the caller catches the error", async () => {
    await runInDurableObject(env.CHANNEL.getByName("network-guard"), async (instance) => {
      // Through the fetch wrapper of the product code, not only a call from the test.
      await expect((instance as unknown as { fetcher(url: string): Promise<Response> }).fetcher(URL_OUTSIDE))
        .rejects.toThrow(`Unerwartete Anfrage nach außen: GET ${URL_OUTSIDE}`);
    });
    expect(takeBlockedRequests()).toEqual([`GET ${URL_OUTSIDE}`]);
  });

  it("answers the side lookups with an empty list and lets a test answer for itself", async () => {
    const streams = "https://api.twitch.tv/helix/streams?user_id=1";
    expect(await (await fetch(streams)).json()).toEqual({ data: [] });
    expect(await (await fetch("https://api.twitch.tv/helix/users?id=1")).json()).toEqual({ data: [] });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: ["own"] })));
    expect(await (await fetch(streams)).json()).toEqual({ data: ["own"] });
    vi.unstubAllGlobals();
    await expect(fetch("https://example.invalid/", { method: "POST" })).rejects.toThrow("Unerwartete Anfrage");
    expect(takeBlockedRequests()).toEqual(["POST https://example.invalid/"]);
  });

  it("has no way out behind the guard either", async () => {
    const response = await outboundFetch("https://outbound.invalid/");
    expect(response.status).toBe(599);
    expect(await response.text()).toBe("outbound_disabled_in_tests");
  });
});
