import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewVoice, VOICE_PREVIEWS_PER_MINUTE } from "../../src/channel/voice-preview";

/* Hörprobe: Grenze für neu erzeugte Audios und Textlänge. Der Anbieter ist immer nachgestellt. */

const voice = "de-DE-Neural2-B";
let sequence = 0;

describe("Hörprobe", () => {
  let kv: Map<string, string>;
  let channelId: string;
  const provider = vi.fn<typeof fetch>();

  beforeEach(() => {
    sequence += 1;
    channelId = `hoerprobe-${String(sequence)}`;
    kv = new Map([["channel_id", channelId], ["overlay_media_token", "fixture-token"]]);
    provider.mockReset();
    provider.mockImplementation(async () => {
      await new Promise((done) => setTimeout(done, 1));
      return Response.json({ audioContent: btoa("audio".repeat(80)) });
    });
  });

  /** Alle Texte gleichzeitig. */
  function preview(...texts: string[]): Promise<Array<{ status: number; body: Record<string, unknown> }>> {
    return runInDurableObject(env.CHANNEL.getByName(channelId), (_instance, state) => Promise.all(texts.map(async (text) => {
      const response = await previewVoice({ storage: state.storage, readKv: (key) => kv.get(key) ?? null,
        writeKv: (key, value) => { kv.set(key, value); }, blockTerms: () => ["verboten"],
        env: { GOOGLE_TTS_API_KEY: "fixture-google-key" }, bucket: env.MEDIA, fetcher: provider }, { text, voice });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    })));
  }
  const texts = (count: number, name = "Text"): string[] => Array.from({ length: count }, (_, index) => `${name} ${String(index)}`);

  it("zählt gespeicherte Audios nicht mit, auch nicht an der Grenze", async () => {
    const [first] = await preview("Hallo");
    expect(first).toMatchObject({ status: 200, body: { cache_hit: false, ms: 100 } });
    for (let round = 0; round < VOICE_PREVIEWS_PER_MINUTE + 5; round += 1) {
      expect((await preview("Hallo"))[0]).toMatchObject({ status: 200, body: { cache_hit: true, url: first!.body.url } });
    }
    expect((await preview(...texts(VOICE_PREVIEWS_PER_MINUTE - 1))).map(({ status }) => status)).not.toContain(429);
    expect((await preview("Zu viel"))[0]).toMatchObject({ status: 429, body: { error: "rate_limited" } });
    expect((await preview("Hallo"))[0]!.status).toBe(200);
    expect(provider).toHaveBeenCalledTimes(VOICE_PREVIEWS_PER_MINUTE);
  });

  it("hält die Grenze bei gleichzeitigen Aufrufen und gibt sie nach einer Minute frei", async () => {
    const results = await preview(...texts(VOICE_PREVIEWS_PER_MINUTE + 10));
    expect(results.filter(({ status }) => status === 200)).toHaveLength(VOICE_PREVIEWS_PER_MINUTE);
    expect(results.filter(({ status }) => status === 429)).toHaveLength(10);
    expect(provider).toHaveBeenCalledTimes(VOICE_PREVIEWS_PER_MINUTE);
    const rate = JSON.parse(kv.get("voice_preview_rate")!) as { startedAt: number; count: number };
    kv.set("voice_preview_rate", JSON.stringify({ ...rate, startedAt: rate.startedAt - 60_000 }));
    expect((await preview("Danach"))[0]!.status).toBe(200);
  });

  it("zählt auch Aufrufe, bei denen der Anbieter scheitert", async () => {
    provider.mockImplementation(async () => new Response(null, { status: 500 }));
    const failed = await preview(...texts(VOICE_PREVIEWS_PER_MINUTE));
    expect(new Set(failed.map(({ body }) => body.error))).toEqual(new Set(["voice_preview_failed"]));
    expect((await preview("Noch einer"))[0]!.status).toBe(429);
  });

  it("spricht genau, was der Stream sprechen darf: 200 Zeichen und 400 Bytes", async () => {
    // 200 Zeichen, 400 Bytes, aber mehr als 200 UTF-16-Einheiten.
    const emoji = "😀".repeat(60) + "a".repeat(120) + "ä".repeat(20);
    expect([[...emoji].length, emoji.length, new TextEncoder().encode(emoji).byteLength]).toEqual([200, 260, 400]);
    for (const text of [emoji, "ä".repeat(200)]) expect((await preview(text))[0]!.status).toBe(200);
    for (const text of ["a".repeat(201), "😀".repeat(101), " ", ""]) {
      expect((await preview(text))[0]).toMatchObject({ status: 400, body: { error: "validation_failed" } });
    }
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("lehnt Sperrbegriffe ab, ohne zu zählen", async () => {
    expect((await preview("Das ist verboten"))[0]).toMatchObject({ status: 400, body: { error: "voice_policy_rejected" } });
    expect(kv.has("voice_preview_rate")).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });
});
