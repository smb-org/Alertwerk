import { afterEach, describe, expect, it, vi } from "vitest";
import { speak, speakPolicy } from "../../src/voice";

afterEach(() => vi.useRealTimers());

describe("voice policy and synthesis", () => {
  it("removes viewer placeholders when viewer text is disabled", () => {
    expect(speakPolicy({ template: "Hallo {name}: {message} {args}", placeholders: {
      name: "Ada", message: "hi", args: "there"
    }, readUserText: false, blockTerms: [] })).toEqual({ ok: true, text: "Hallo Ada:" });
  });

  it("adds viewer text when enabled, filters the final string, then retries without viewer text", () => {
    expect(speakPolicy({ template: "Willkommen {name}", placeholders: { name: "Ada", message: "see bad.test" },
      readUserText: true, blockTerms: [] })).toEqual({ ok: true, text: "Willkommen Ada" });
    expect(speakPolicy({ template: "Willkommen www.bad.test", placeholders: {}, readUserText: false,
      blockTerms: [] })).toEqual({ ok: false, reason: "policy" });
  });

  it("renders shared event and channel placeholders for speech", () => {
    expect(speakPolicy({ template: "{event} auf {channel}", placeholders: {
      event: "folgt jetzt", channel: "Fixture Channel"
    }, readUserText: false, blockTerms: [] })).toEqual({ ok: true, text: "folgt jetzt auf Fixture Channel" });
  });

  it("keeps accepted Claude output literal for speech", () => {
    const input = { template: "Claude: {message} {user}", placeholders: { message: "private text", user: "Mira" },
      readUserText: false, blockTerms: [], literal: true } as Parameters<typeof speakPolicy>[0] & { literal: true };
    expect(speakPolicy(input)).toEqual({ ok: true, text: "Claude: {message} {user}" });
  });

  it("drops blocked viewer text before retrying safe speech and rejects empty audio", async () => {
    expect(speakPolicy({ template: "Welcome {name}: {message}", placeholders: {
      name: "Ada", message: "bad<word"
    }, readUserText: true, blockTerms: ["badword"] })).toEqual({ ok: true, text: "Welcome Ada:" });
    const bucket = { head: vi.fn(async () => null), put: vi.fn() };
    const fetcher = vi.fn(async () => Response.json({ audioContent: btoa("") }));
    await expect(speak({ text: "Welcome Ada:", channelId: "fixture-channel", voice: "en-US-Neural2-A",
      mediaToken: "media-token", env: { GOOGLE_TTS_API_KEY: "fixture-google-key" }, bucket, fetcher }))
      .resolves.toBeNull();
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("normalizes hidden characters and markup before block-term and URL checks", () => {
    for (const value of ["bad<word", "bad&word", "bad\u00adword", "bad\u200eword", "bad\u2060word"]) {
      expect(speakPolicy({ template: "{message}", placeholders: { message: value }, readUserText: true,
        blockTerms: ["badword"] })).toEqual({ ok: false, reason: "policy" });
    }
    expect(speakPolicy({ template: "{message}", placeholders: { message: "evil.<com" }, readUserText: true,
      blockTerms: [] })).toEqual({ ok: false, reason: "policy" });
  });

  it.each([
    { template: "Danke {name}", placeholders: { name: "bad<word" }, readUserText: false },
    { template: "{message}", placeholders: { message: "bad&word" }, readUserText: true },
    { template: "Claude sagt bad\u00adword", placeholders: {}, readUserText: false }
  ])("checks block terms after normalizing text from templates, overrides, and Claude output", (input) => {
    expect(speakPolicy({ ...input, blockTerms: ["badword"] } as Parameters<typeof speakPolicy>[0]))
      .toEqual({ ok: false, reason: "policy" });
  });

  it("caps viewer placeholders before interpolation and caps the final spoken text", () => {
    const result = speakPolicy({ template: "Hallo {message}", placeholders: { message: "x".repeat(240) },
      readUserText: true, blockTerms: [] });
    expect(result).toEqual({ ok: true, text: `Hallo ${"x".repeat(194)}` });
    expect(speakPolicy({ template: "<>&", placeholders: {}, readUserText: false, blockTerms: [] }))
      .toEqual({ ok: false, reason: "policy" });
  });

  it("truncates at a UTF-8 word boundary and removes markup characters", () => {
    const result = speakPolicy({ template: `<b>${"ä ".repeat(250)}</b>`, placeholders: {},
      readUserText: false, blockTerms: [] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(new TextEncoder().encode(result.text).byteLength).toBeLessThanOrEqual(400);
  });

  it("uses cached mp3 bytes and Google text:synthesize for uncached speech", async () => {
    const objects = new Map<string, Uint8Array>();
    const bucket = {
      head: vi.fn(async (key: string) => {
        const bytes = objects.get(key);
        return bytes ? { size: bytes.byteLength } : null;
      }),
      put: vi.fn(async (key: string, value: ArrayBuffer | ArrayBufferView) => {
        objects.set(key, value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer,
          value.byteOffset, value.byteLength));
      })
    };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://texttospeech.googleapis.com/v1/text:synthesize");
      expect(new Headers(init?.headers).get("X-Goog-Api-Key")).toBe("api-key");
      expect(new URL(String(input)).search).toBe("");
      expect(JSON.parse(String(init?.body))).toMatchObject({ input: { text: "Hallo Ada" },
        voice: { languageCode: "de-DE" }, audioConfig: { audioEncoding: "MP3" } });
      return Response.json({ audioContent: btoa("mp3 audio") });
    });
    const options = { text: "Hallo Ada", channelId: "test-channel", voice: "de-DE-Neural2-B",
      mediaToken: "media-token", env: { GOOGLE_TTS_API_KEY: "api-key" }, bucket, fetcher };
    const first = await speak(options);
    const second = await speak(options);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first!.url).toBe(second!.url);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(bucket.head).toHaveBeenCalledWith(expect.stringMatching(/^tts\/test-channel\//u));
    expect(bucket.put).toHaveBeenCalledOnce();
  });

  it("derives the TTS language, uses integer durations, and probes cache without fetching on a hit", async () => {
    const keys: string[] = [];
    const bucket = {
      head: vi.fn(async (key: string) => {
        keys.push(key);
        return keys.length === 2 ? { size: 5 } : null;
      }), put: vi.fn(async () => undefined)
    };
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ voice: { languageCode: "en-US" } });
      return Response.json({ audioContent: btoa("12345") });
    });
    const options = { text: "Hello", channelId: "fixture-channel", voice: "en-US-Neural2-A", mediaToken: "media-token",
      env: { GOOGLE_TTS_API_KEY: "test-api-key" }, bucket, fetcher };

    const first = await speak(options);
    const second = await speak(options);
    const otherVoice = await speak({ ...options, voice: "de-DE-Neural2-B" });

    expect(first?.ms).toBe(2);
    expect(first?.cache_hit).toBe(false);
    expect(second).toEqual({ url: first?.url, ms: 2, cache_hit: true });
    expect(otherVoice?.url).not.toBe(first?.url);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(keys[0]).toMatch(/^tts\/fixture-channel\//u);
    expect(keys[0]).not.toBe(keys[2]);
  });

  it("sends spelled-out ordinals to German voices and derives the cache key from them", async () => {
    const sent: string[] = [];
    const keys: string[] = [];
    const bucket = { head: vi.fn(async (key: string) => { keys.push(key); return null; }), put: vi.fn(async () => undefined) };
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push((JSON.parse(String(init?.body)) as { input: { text: string } }).input.text);
      return Response.json({ audioContent: btoa("audio") });
    });
    const base = { channelId: "fixture-channel", voice: "de-DE-Neural2-B", mediaToken: "media-token",
      env: { GOOGLE_TTS_API_KEY: "test-api-key" }, bucket, fetcher };
    const keyFor = async (voice: string, text: string): Promise<string> => {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`google|${voice}|${text}`));
      return `tts/fixture-channel/${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}.mp3`;
    };

    await speak({ ...base, text: "Mara subt im 6. Monat" });
    await speak({ ...base, text: "Stufe 3. Danke" });
    await speak({ ...base, voice: "en-US-Neural2-A", text: "Mara subt im 6. Monat" });

    expect(sent).toEqual(["Mara subt im sechsten Monat", "Stufe 3. Danke", "Mara subt im 6. Monat"]);
    expect(keys).toEqual([
      await keyFor(base.voice, "Mara subt im sechsten Monat"),
      await keyFor(base.voice, "Stufe 3. Danke"),
      await keyFor("en-US-Neural2-A", "Mara subt im 6. Monat")
    ]);
  });

  it("applies the byte limit to the original text, not to the spelled-out one", async () => {
    const bucket = { head: vi.fn(async () => null), put: vi.fn(async () => undefined) };
    const fetcher = vi.fn(async () => Response.json({ audioContent: btoa("audio") }));
    const text = "im 999. Mal ".repeat(33).trim();
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(400);
    await expect(speak({ text, channelId: "fixture-channel", voice: "de-DE-Neural2-B", mediaToken: "media-token",
      env: { GOOGLE_TTS_API_KEY: "test-api-key" }, bucket, fetcher })).resolves.not.toBeNull();
  });

  it.each([429, 503])("returns no voice for Google HTTP %i without throwing", async (status) => {
    const bucket = { head: vi.fn(async () => null), put: vi.fn() };
    await expect(speak({ text: "Hallo", channelId: "fixture-channel", voice: "de-DE-Neural2-B",
      mediaToken: "media-token", env: { GOOGLE_TTS_API_KEY: "test-api-key" }, bucket,
      fetcher: async () => new Response(null, { status }) })).resolves.toBeNull();
  });

  it("does not call Google without credentials or for empty and oversized audio", async () => {
    const bucket = { head: vi.fn(async () => null), put: vi.fn() };
    const fetcher = vi.fn(async () => Response.json({ audioContent: btoa("x".repeat(1_500_001)) }));
    const base = { text: "Hallo", channelId: "fixture-channel", voice: "de-DE-Neural2-B", mediaToken: "media-token",
      bucket, fetcher };
    await expect(speak({ ...base, env: {} })).resolves.toBeNull();
    await expect(speak({ ...base, text: "  ", env: { GOOGLE_TTS_API_KEY: "test-api-key" } })).resolves.toBeNull();
    await expect(speak({ ...base, env: { GOOGLE_TTS_API_KEY: "test-api-key" } })).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("uses a service-account JWT bearer token when an API key is absent", async () => {
    const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
    const privateKeyBase64 = btoa(Array.from(privateKey, (byte) => String.fromCharCode(byte)).join(""));
    const serviceAccount = btoa(JSON.stringify({ client_email: "fixture@example.test",
      private_key: `-----BEGIN PRIVATE KEY-----\n${privateKeyBase64}\n-----END PRIVATE KEY-----` }));
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/token")) {
        const form = new URLSearchParams(String(init?.body));
        expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
        expect(form.get("assertion")).toContain(".");
        return Response.json({ access_token: "fixture-google-token", expires_in: 3600 });
      }
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-google-token");
      return Response.json({ audioContent: btoa("fixture-audio") });
    });
    const bucket = { head: vi.fn(async () => null), put: vi.fn(async () => undefined) };
    const result = await speak({ text: "Hallo", channelId: "test-channel", voice: "de-DE-Neural2-B",
      mediaToken: "media-token", env: { GOOGLE_SA_KEY_B64: serviceAccount }, bucket, fetcher });

    expect(result).not.toBeNull();
    expect(calls).toHaveLength(2);
    expect(bucket.put).toHaveBeenCalledOnce();
  });

  it("keeps cached service-account tokens scoped to their credentials", async () => {
    vi.resetModules();
    const { speak: isolatedSpeak } = await import("../../src/voice");
    const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
    const privateKeyBase64 = btoa(Array.from(privateKey, (byte) => String.fromCharCode(byte)).join(""));
    const account = (email: string): string => btoa(JSON.stringify({ client_email: email,
      private_key: `-----BEGIN PRIVATE KEY-----\n${privateKeyBase64}\n-----END PRIVATE KEY-----` }));
    const makeFetcher = (token: string) => vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/token")) return Response.json({ access_token: token, expires_in: 3600 });
      expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${token}`);
      return Response.json({ audioContent: btoa("fixture-audio") });
    });
    const firstFetcher = makeFetcher("first-account-token");
    const secondFetcher = makeFetcher("second-account-token");
    const bucket = { head: vi.fn(async () => null), put: vi.fn(async () => undefined) };
    const base = { channelId: "fixture-channel", voice: "de-DE-Neural2-B", mediaToken: "media-token", bucket };

    await isolatedSpeak({ ...base, text: "first", env: { GOOGLE_SA_KEY_B64: account("first@example.test") }, fetcher: firstFetcher });
    await isolatedSpeak({ ...base, text: "second", env: { GOOGLE_SA_KEY_B64: account("second@example.test") }, fetcher: secondFetcher });

    expect(firstFetcher).toHaveBeenCalledTimes(2);
    expect(secondFetcher).toHaveBeenCalledTimes(2);
  });

  it("reuses a service-account token until expiry and fetches a replacement after expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    vi.resetModules();
    const { speak: isolatedSpeak } = await import("../../src/voice");
    const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
    const privateKeyBase64 = btoa(Array.from(privateKey, (byte) => String.fromCharCode(byte)).join(""));
    const serviceAccount = btoa(JSON.stringify({ client_email: "cache@example.test",
      private_key: `-----BEGIN PRIVATE KEY-----\n${privateKeyBase64}\n-----END PRIVATE KEY-----` }));
    let tokenCalls = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/token")) {
        tokenCalls += 1;
        return Response.json({ access_token: `fixture-token-${tokenCalls}`, expires_in: 60 });
      }
      return Response.json({ audioContent: btoa("audio") });
    });
    const bucket = { head: vi.fn(async () => null), put: vi.fn(async () => undefined) };
    const options = { channelId: "cache-channel", voice: "de-DE-Neural2-B", mediaToken: "media-token",
      env: { GOOGLE_SA_KEY_B64: serviceAccount }, bucket, fetcher };
    await isolatedSpeak({ ...options, text: "first" });
    await isolatedSpeak({ ...options, text: "second" });
    expect(tokenCalls).toBe(1);
    vi.setSystemTime(new Date(Date.now() + 31_000));
    await isolatedSpeak({ ...options, text: "third" });
    expect(tokenCalls).toBe(2);
  });

  it("returns null when the service-account token endpoint fails", async () => {
    vi.resetModules();
    const { speak: isolatedSpeak } = await import("../../src/voice");
    const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const privateKey = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
    const privateKeyBase64 = btoa(Array.from(privateKey, (byte) => String.fromCharCode(byte)).join(""));
    const serviceAccount = btoa(JSON.stringify({ client_email: "failure@example.test",
      private_key: `-----BEGIN PRIVATE KEY-----\n${privateKeyBase64}\n-----END PRIVATE KEY-----` }));
    const bucket = { head: vi.fn(async () => null), put: vi.fn() };
    const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
    await expect(isolatedSpeak({ text: "hello", channelId: "failure-channel", voice: "en-US-Neural2-A",
      mediaToken: "media-token", env: { GOOGLE_SA_KEY_B64: serviceAccount }, bucket, fetcher })).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
