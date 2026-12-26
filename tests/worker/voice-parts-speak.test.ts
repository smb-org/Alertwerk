import { afterEach, describe, expect, it, vi } from "vitest";
import { speak } from "../../src/voice";
import { speakParts } from "../../src/voice-parts";

const realSetTimeout = globalThis.setTimeout.bind(globalThis);
// Digest und Schlüsselimport laufen außerhalb der falschen Uhr.
const settle = () => new Promise<void>((resolve) => realSetTimeout(resolve, 20));
const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const hang = () => new Promise<never>(() => undefined);
const audio = () => Response.json({ audioContent: btoa("fixture-audio") });
const textOf = (init?: RequestInit) => (JSON.parse(String(init?.body)) as { input: { text: string } }).input.text;
const emptyBucket = () => ({
  head: vi.fn(async (): Promise<{ size: number } | null> => null),
  put: vi.fn(async (): Promise<unknown> => undefined)
});
const base = { channelId: "fixture-channel", voice: "de-DE-Neural2-B", mediaToken: "media-token" };
const apiKey = { GOOGLE_TTS_API_KEY: "fixture-google-key" };
const done = { url: expect.stringMatching(/^\/media\/tts\/fixture-channel\//u), ms: 4, cache_hit: false };

async function serviceAccount(email: string): Promise<string> {
  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const exported = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey) as ArrayBuffer);
  const privateKey = btoa(Array.from(exported, (byte) => String.fromCharCode(byte)).join(""));
  return btoa(JSON.stringify({ client_email: email,
    private_key: `-----BEGIN PRIVATE KEY-----\n${privateKey}\n-----END PRIVATE KEY-----` }));
}

/** Startet die falsche Uhr und meldet, ob und womit die Zusage erfüllt ist. */
function watch<T>(promise: Promise<T>): { value: T | undefined } {
  const state: { value: T | undefined } = { value: undefined };
  void promise.then((value) => { state.value = value; });
  return state;
}

async function expectAt<T>(state: { value: T | undefined }, ms: number, expected: unknown): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms - 1);
  await settle();
  expect(state.value).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  await settle();
  expect(state.value).toEqual(expected);
  expect(vi.getTimerCount()).toBe(0);
}

afterEach(() => vi.useRealTimers());

describe("speech audio under one deadline", () => {
  it("returns what is finished after exactly 4 s when head hangs for one text", async () => {
    vi.useFakeTimers();
    let heads = 0;
    const bucket = { ...emptyBucket(), head: vi.fn(() => ++heads === 1 ? hang() : later(200, null)) };
    const state = watch(speakParts({ ...base, texts: ["eins", "zwei"], timeoutMs: 9_000, env: apiKey,
      bucket, fetcher: async () => audio() }));
    await settle();
    await expectAt(state, 4_000, [null, done]);
  });

  it("does not wait for a hanging put", async () => {
    vi.useFakeTimers();
    const bucket = { ...emptyBucket(), put: vi.fn(hang) };
    const state = watch(speakParts({ ...base, texts: ["eins"], timeoutMs: 4_000, env: apiKey,
      bucket, fetcher: async () => audio() }));
    await settle();
    await expectAt(state, 4_000, [null]);
    expect(bucket.put).toHaveBeenCalledOnce();
  });

  it("ends after a shorter timeout", async () => {
    vi.useFakeTimers();
    const bucket = { ...emptyBucket(), head: vi.fn(hang) };
    const state = watch(speakParts({ ...base, texts: ["eins"], timeoutMs: 1_500, env: apiKey, bucket }));
    await expectAt(state, 1_500, [null]);
  });

  it("starts neither login nor synthesis when head answers after the deadline", async () => {
    const env = { GOOGLE_SA_KEY_B64: await serviceAccount("late-head@example.test") };
    vi.useFakeTimers();
    const bucket = { ...emptyBucket(), head: vi.fn(() => later(5_000, null)) };
    const fetcher = vi.fn(async () => audio());
    const state = watch(speakParts({ ...base, texts: ["eins"], timeoutMs: 4_000, env, bucket, fetcher }));
    await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(state.value).toEqual([null]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("starts no synthesis when a shared login returns after the deadline", async () => {
    const env = { GOOGLE_SA_KEY_B64: await serviceAccount("shared-login@example.test") };
    vi.useFakeTimers();
    const spoken: string[] = [];
    let logins = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/token")) {
        logins += 1;
        return later(1_500, Response.json({ access_token: "fixture-token", expires_in: 3600 }));
      }
      spoken.push(textOf(init));
      return audio();
    });
    const bucket = emptyBucket();
    const other = watch(speak({ ...base, text: "andere", env, bucket, fetcher }));
    await settle();
    const state = watch(speakParts({ ...base, texts: ["eins"], timeoutMs: 1_000, env, bucket, fetcher }));
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(state.value).toEqual([null]);
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(other.value).not.toBeNull();
    expect(logins).toBe(1);
    expect(spoken).toEqual(["andere"]);
    expect(bucket.put).toHaveBeenCalledOnce();
  });

  it("lets its own login finish after the deadline and reuses the token", async () => {
    const env = { GOOGLE_SA_KEY_B64: await serviceAccount("own-login@example.test") };
    let logins = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith("/token")) return audio();
      logins += 1;
      return new Promise<Response>((resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        realSetTimeout(() => resolve(Response.json({ access_token: "fixture-token", expires_in: 3600 })), 200);
      });
    });
    const bucket = emptyBucket();
    await expect(speakParts({ ...base, texts: ["eins"], timeoutMs: 50, env, bucket, fetcher }))
      .resolves.toEqual([null]);
    await new Promise<void>((resolve) => realSetTimeout(resolve, 300));
    await expect(speak({ ...base, text: "zwei", env, bucket, fetcher })).resolves.not.toBeNull();
    expect(logins).toBe(1);
    expect(bucket.put).toHaveBeenCalledOnce();
  });

  it("aborts an open synthesis at the deadline and stores nothing", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      signal = init!.signal!;
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    const bucket = emptyBucket();
    const state = watch(speakParts({ ...base, texts: ["eins"], timeoutMs: 1_000, env: apiKey, bucket, fetcher }));
    await settle();
    expect(signal?.aborted).toBe(false);
    await expectAt(state, 1_000, [null]);
    expect(signal?.aborted).toBe(true);
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("stores audio received just before the deadline but does not count it", async () => {
    vi.useFakeTimers();
    const bucket = { ...emptyBucket(), put: vi.fn(() => later(10_000, undefined)) };
    const state = watch(speakParts({ ...base, texts: ["eins"], timeoutMs: 1_000, env: apiKey, bucket,
      fetcher: () => later(999, audio()) }));
    await settle();
    await vi.advanceTimersByTimeAsync(999);
    await settle();
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(state.value).toEqual([null]);
    expect(bucket.put).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.value).toEqual([null]);
  });

  it("swallows storage failures that happen after the deadline", async () => {
    vi.useFakeTimers();
    const bucket = { ...emptyBucket(), put: vi.fn(() => new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error("fixture put failure")), 2_000);
    })) };
    const state = watch(speakParts({ ...base, texts: ["eins"], timeoutMs: 1_000, env: apiKey, bucket,
      fetcher: async () => audio() }));
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(state.value).toEqual([null]);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(state.value).toEqual([null]);
  });

  it.each([[["eins"]], [["eins", "zwei"]]])("sends one concurrent request per text %j, none when cached",
    async (texts) => {
      const release: Array<() => void> = [];
      const fetcher = vi.fn(() => new Promise<Response>((resolve) => { release.push(() => resolve(audio())); }));
      const bucket = emptyBucket();
      const pending = speakParts({ ...base, texts, timeoutMs: 4_000, env: apiKey, bucket, fetcher });
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(texts.length));
      for (const resolve of release) resolve();
      await expect(pending).resolves.toEqual(texts.map(() => done));

      bucket.head.mockResolvedValue({ size: 13 });
      fetcher.mockClear();
      await expect(speakParts({ ...base, texts, timeoutMs: 4_000, env: apiKey, bucket, fetcher }))
        .resolves.toEqual(texts.map(() => ({ ...done, cache_hit: true })));
      expect(fetcher).not.toHaveBeenCalled();
    });

  it("clears the timer when everything is finished early", async () => {
    vi.useFakeTimers();
    const state = watch(speakParts({ ...base, texts: ["eins", "zwei"], timeoutMs: 4_000, env: apiKey,
      bucket: emptyBucket(), fetcher: async () => audio() }));
    await settle();
    expect(state.value).toEqual([done, done]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the other audio when the speech service fails for one text", async () => {
    const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) =>
      textOf(init) === "eins" ? Response.json({}, { status: 500 }) : audio();
    await expect(speakParts({ ...base, texts: ["eins", "zwei"], timeoutMs: 4_000, env: apiKey,
      bucket: emptyBucket(), fetcher })).resolves.toEqual([null, done]);
  });

  it("keeps the other audio when head throws for one text", async () => {
    const bucket = emptyBucket();
    bucket.head.mockRejectedValueOnce(new Error("fixture head failure"));
    const result = await speakParts({ ...base, texts: ["eins", "zwei"], timeoutMs: 4_000, env: apiKey,
      bucket, fetcher: async () => audio() });
    // Welcher Text zuerst bei `head` ankommt, hängt am Digest.
    expect(result.filter((spoken) => spoken === null)).toHaveLength(1);
    expect(result).toContainEqual(done);
  });

  it("keeps the other audio when speaking one text throws", async () => {
    // Der Digest liegt in `speak` außerhalb des eigenen Fangblocks.
    const digest = vi.spyOn(crypto.subtle, "digest").mockRejectedValueOnce(new Error("fixture digest failure"));
    try {
      await expect(speakParts({ ...base, texts: ["eins", "zwei"], timeoutMs: 4_000, env: apiKey,
        bucket: emptyBucket(), fetcher: async () => audio() })).resolves.toEqual([null, done]);
    } finally { digest.mockRestore(); }
  });

  it("returns an empty list at once", async () => {
    vi.useFakeTimers();
    const bucket = emptyBucket();
    await expect(speakParts({ ...base, texts: [], timeoutMs: 4_000, env: apiKey, bucket })).resolves.toEqual([]);
    expect(bucket.head).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the call order of speak without a signal", async () => {
    const env = { GOOGLE_SA_KEY_B64: await serviceAccount("order@example.test") };
    const calls: string[] = [];
    const bucket = {
      head: vi.fn(async () => { calls.push("head"); return null; }),
      put: vi.fn(async () => { calls.push("put"); })
    };
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const login = String(input).endsWith("/token");
      calls.push(login ? "login" : "synthesize");
      return login ? Response.json({ access_token: "fixture-token", expires_in: 3600 }) : audio();
    });
    await expect(speak({ ...base, text: "eins", env, bucket, fetcher })).resolves.toEqual(done);
    expect(calls).toEqual(["head", "login", "synthesize", "put"]);
  });
});
