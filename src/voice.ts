import type { GreetEnvironment } from "./greet";
import { spellOrdinals } from "./ordinals";
import { normalizePolicyText } from "./text-policy";

export { speakPolicy, type SpeechPolicyInput, type SpeechPolicyResult } from "./shared/speech";

const encoder = new TextEncoder();
const GOOGLE_TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const googleAccessTokens = new Map<string, { value: string; expiresAt: number }>();
const googleAccessTokenRequests = new WeakMap<typeof fetch, Map<string, Promise<string | null>>>();

export interface VoiceBucket {
  head(key: string): Promise<{ size: number } | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView, options?: unknown): Promise<unknown>;
}
export interface VoiceOptions {
  text: string; channelId: string; voice: string; mediaToken: string;
  timeoutMs?: number;
  /** Gemeinsame Frist mehrerer Audios, s. `speakParts`. */
  signal?: AbortSignal;
  /** Wird nur gefragt, bevor ein neues Audio beim Anbieter entsteht; `false` bricht ab. */
  allowNew?: () => boolean;
  env: GreetEnvironment & { GOOGLE_TTS_API_KEY?: string; GOOGLE_SA_KEY_B64?: string };
  bucket: VoiceBucket; fetcher?: typeof fetch;
}

export async function speak(options: VoiceOptions): Promise<{ url: string; ms: number; cache_hit: boolean } | null> {
  const fetcher = options.fetcher ?? fetch;
  const startedAt = Date.now();
  const timeoutMs = Number.isSafeInteger(options.timeoutMs)
    ? Math.min(4_000, Math.max(1, options.timeoutMs!)) : 4_000;
  const text = normalizePolicyText(options.text);
  if (!text || encoder.encode(text).byteLength > 400 || !options.channelId || !options.voice || !options.mediaToken) return null;
  // Die Grenze oben gilt für den ursprünglichen Text; Cache und Google sehen den gesprochenen.
  const spoken = options.voice.startsWith("de-") ? spellOrdinals(text) : text;
  const digest = await sha256(`google|${options.voice}|${spoken}`);
  const key = `tts/${options.channelId}/${digest}.mp3`;
  try {
    const cached = await options.bucket.head(key);
    if (cached && cached.size > 0) return { ...makeVoiceUrl(options, key, cached.size), cache_hit: true };
    if (options.signal?.aborted) return null;
    if (options.allowNew?.() === false) return null;
    const headers = new Headers({ "Content-Type": "application/json" });
    const url = new URL(GOOGLE_TTS_URL);
    if (options.env.GOOGLE_TTS_API_KEY) headers.set("X-Goog-Api-Key", options.env.GOOGLE_TTS_API_KEY);
    else {
      // Mit gemeinsamer Frist behält die geteilte Anmeldung ihr eigenes Limit, damit das Token nutzbar bleibt.
      const token = await getGoogleAccessToken(options.env.GOOGLE_SA_KEY_B64, fetcher,
        options.signal ? 2_000 : Math.min(2_000, timeoutMs - (Date.now() - startedAt)));
      if (!token || options.signal?.aborted) return null;
      headers.set("Authorization", `Bearer ${token}`);
    }
    const limit = AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, timeoutMs - (Date.now() - startedAt))));
    const response = await fetcher(url, {
      method: "POST", redirect: "manual", headers,
      body: JSON.stringify({
        input: { text: spoken }, voice: { languageCode: options.voice.split("-").slice(0, 2).join("-"), name: options.voice },
        audioConfig: { audioEncoding: "MP3", sampleRateHertz: 24_000, speakingRate: 1.0 }
      }), signal: options.signal ? AbortSignal.any([options.signal, limit]) : limit
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!isRecord(body) || typeof body.audioContent !== "string" || body.audioContent.length > 2_000_000) return null;
    const bytes = decodeBase64(body.audioContent);
    if (bytes.byteLength === 0 || bytes.byteLength > 1_500_000) return null;
    await options.bucket.put(key, bytes, { httpMetadata: { contentType: "audio/mpeg" } });
    return { ...makeVoiceUrl(options, key, bytes.byteLength), cache_hit: false };
  } catch { return null; }
}

export function normalizeSpoken(value: string): string {
  return normalizePolicyText(value);
}

function makeVoiceUrl(options: VoiceOptions, key: string, bytes: number): { url: string; ms: number } {
  return { url: `/media/${key}?t=${encodeURIComponent(options.mediaToken)}`,
    ms: Math.ceil(bytes * 8 / 32_000 * 1_000) };
}

async function getGoogleAccessToken(encoded: string | undefined, fetcher: typeof fetch,
  timeoutMs: number): Promise<string | null> {
  if (!encoded) return null;
  if (timeoutMs < 1) return null;
  let cacheKey: string;
  try { cacheKey = await sha256(encoded); } catch { return null; }
  const cached = googleAccessTokens.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 30_000) return cached.value;
  let requests = googleAccessTokenRequests.get(fetcher);
  if (!requests) { requests = new Map(); googleAccessTokenRequests.set(fetcher, requests); }
  const existing = requests.get(cacheKey);
  if (existing) return existing;
  const pending = fetchGoogleAccessToken(encoded, cacheKey, fetcher, timeoutMs);
  requests.set(cacheKey, pending);
  try { return await pending; } finally {
    if (requests.get(cacheKey) === pending) requests.delete(cacheKey);
    if (requests.size === 0) googleAccessTokenRequests.delete(fetcher);
  }
}

async function fetchGoogleAccessToken(encoded: string, cacheKey: string, fetcher: typeof fetch,
  timeoutMs: number): Promise<string | null> {
  try {
    const account = JSON.parse(decodeUtf8(decodeBase64(encoded))) as unknown;
    if (!isRecord(account) || typeof account.client_email !== "string" || typeof account.private_key !== "string") return null;
    const now = Math.floor(Date.now() / 1_000);
    const unsigned = `${base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.` +
      `${base64Url(JSON.stringify({ iss: account.client_email, scope: GOOGLE_SCOPE,
        aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3_600 }))}`;
    const key = await importRsaPrivateKey(account.private_key);
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
    const assertion = `${unsigned}.${base64Url(new Uint8Array(signature))}`;
    const response = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST", redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(Math.min(2_000, timeoutMs))
    });
    if (!response.ok) return null;
    const tokenBody: unknown = await response.json();
    if (!isRecord(tokenBody) || typeof tokenBody.access_token !== "string" ||
        !Number.isSafeInteger(tokenBody.expires_in)) return null;
    const token = { value: tokenBody.access_token,
      expiresAt: Date.now() + (tokenBody.expires_in as number) * 1_000 };
    googleAccessTokens.set(cacheKey, token);
    return token.value;
  } catch { return null; }
}

async function importRsaPrivateKey(pem: string): Promise<CryptoKey> {
  const base64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/gu, "");
  const encoded = decodeBase64(base64);
  const der = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(der).set(encoded);
  return crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}

async function sha256(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function decodeUtf8(value: Uint8Array): string { return new TextDecoder().decode(value); }

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
