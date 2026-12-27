import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerHelixWithNothing, outboundFetch, takeBlockedRequests } from "./network-guard";

const URL_OUTSIDE = "https://api.twitch.tv/helix/users?login=someone";

describe("network guard of the worker tests", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("rejects and records a request inside a Durable Object, even when the caller catches the error", async () => {
    await runInDurableObject(env.CHANNEL.getByName("network-guard"), async (instance) => {
      // Product code with its own fetch wrapper, not only a call from the test.
      await expect((instance as unknown as { getUserByLogin(login: string): Promise<unknown> })
        .getUserByLogin("someone")).rejects.toThrow(`Unerwartete Anfrage nach außen: GET ${URL_OUTSIDE}`);
    });
    expect(takeBlockedRequests()).toEqual([`GET ${URL_OUTSIDE}`]);
  });

  it("reports the channel as offline and lets a test answer for itself", async () => {
    const streams = "https://api.twitch.tv/helix/streams?user_id=1";
    expect(await (await fetch(streams)).json()).toEqual({ data: [] });
    answerHelixWithNothing("users");
    expect(await (await fetch(URL_OUTSIDE)).json()).toEqual({ data: [] });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: ["own"] })));
    expect(await (await fetch(streams)).json()).toEqual({ data: ["own"] });
    vi.unstubAllGlobals();
    await expect(fetch("https://example.invalid/", { method: "POST" })).rejects.toThrow("Unerwartete Anfrage");
    expect(takeBlockedRequests()).toEqual(["POST https://example.invalid/"]);
  });

  it("has no way out behind the guard either", async () => {
    const response = await outboundFetch("https://api.twitch.tv/helix/streams?user_id=1");
    expect(response.status).toBe(599);
  });
});
