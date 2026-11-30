import type { GreetEnvironment } from "./greet";
import { capCharacters, hasUrlOrDomain, matchesBlockTerms, normalizePolicyText } from "./text-policy";

const encoder = new TextEncoder();
const GOOGLE_TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const googleAccessTokens = new Map<string, { value: string; expiresAt: number }>();
const googleAccessTokenRequests = new WeakMap<typeof fetch, Map<string, Promise<string | null>>>();

export interface SpeechPolicyInput {
  template: string; placeholders: Record<string, string | number | null>; literal?: boolean;
  readUserText: boolean; blockTerms: string[]; viewerText?: string;
}
export type SpeechPolicyResult = { ok: true; text: string } | { ok: false; reason: "policy" };
export interface VoiceBucket {
  head(key: string): Promise<{ size: number } | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView, options?: unknown): Promise<unknown>;
}
export interface VoiceOptions {
  text: string; channelId: string; voice: string; mediaToken: string;
  timeoutMs?: number;
  env: GreetEnvironment & { GOOGLE_TTS_API_KEY?: string; GOOGLE_SA_KEY_B64?: string };
  bucket: VoiceBucket; fetcher?: typeof fetch;
}

export function speakPolicy(input: SpeechPolicyInput): SpeechPolicyResult {
  const placeholders = { ...input.placeholders };
  const viewerText = capCharacters(normalizePolicyText(input.viewerText ?? [placeholders.message, placeholders.args]
    .filter((value) => value !== null && value !== undefined).map(String).filter(Boolean).join(" ")), 200);
  if (!input.readUserText) {
    placeholders.message = "";
    placeholders.args = "";
  } else {
    placeholders.message = capCharacters(normalizePolicyText(String(placeholders.message ?? "")), 200);
    placeholders.args = capCharacters(normalizePolicyText(String(placeholders.args ?? "")), 200);
  }
  const hasViewerPlaceholder = !input.literal && /\{(?:message|args)\}/iu.test(input.template);
  const rendered = input.literal ? input.template : renderTemplate(input.template, placeholders);
  const candidate = input.readUserText && viewerText && !hasViewerPlaceholder
    ? `${rendered} ${viewerText}`.trim() : rendered;
  const accepted = validateSpoken(candidate, input.blockTerms);
  if (accepted !== null) return { ok: true, text: accepted };
  if (input.readUserText && viewerText) {
    const safePlaceholders = { ...input.placeholders, message: "", args: "" };
    const withoutViewer = renderTemplate(input.template, safePlaceholders);
    const retry = validateSpoken(withoutViewer, input.blockTerms);
    if (retry !== null) return { ok: true, text: retry };
  }
  return { ok: false, reason: "policy" };
}

export async function speak(options: VoiceOptions): Promise<{ url: string; ms: number; cache_hit: boolean } | null> {
  const fetcher = options.fetcher ?? fetch;
  const startedAt = Date.now();
  const timeoutMs = Number.isSafeInteger(options.timeoutMs)
    ? Math.min(4_000, Math.max(1, options.timeoutMs!)) : 4_000;
  const text = normalizePolicyText(options.text);
  if (!text || encoder.encode(text).byteLength > 400 || !options.channelId || !options.voice || !options.mediaToken) return null;
  const digest = await sha256(`google|${options.voice}|${text}`);
  const key = `tts/${options.channelId}/${digest}.mp3`;
  try {
    const cached = await options.bucket.head(key);
    if (cached && cached.size > 0) return { ...makeVoiceUrl(options, key, cached.size), cache_hit: true };
    const headers = new Headers({ "Content-Type": "application/json" });
    const url = new URL(GOOGLE_TTS_URL);
    if (options.env.GOOGLE_TTS_API_KEY) headers.set("X-Goog-Api-Key", options.env.GOOGLE_TTS_API_KEY);
    else {
      const token = await getGoogleAccessToken(options.env.GOOGLE_SA_KEY_B64, fetcher,
        Math.min(2_000, timeoutMs - (Date.now() - startedAt)));
      if (!token) return null;
      headers.set("Authorization", `Bearer ${token}`);
    }
    const response = await fetcher(url, {
      method: "POST", redirect: "manual", headers,
      body: JSON.stringify({
        input: { text }, voice: { languageCode: options.voice.split("-").slice(0, 2).join("-"), name: options.voice },
        audioConfig: { audioEncoding: "MP3", sampleRateHertz: 24_000, speakingRate: 1.0 }
      }), signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, timeoutMs - (Date.now() - startedAt))))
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

function validateSpoken(value: string, terms: string[]): string | null {
  const normalized = capCharacters(normalizePolicyText(value), 200);
  if (!normalized) return null;
  const safe = normalized;
  let output = "";
  for (const character of safe) {
    if (encoder.encode(output + character).byteLength > 400) break;
    output += character;
  }
  if (output.length < safe.length) {
    const boundary = output.lastIndexOf(" ");
    output = boundary > 0 ? output.slice(0, boundary) : "";
  }
  output = normalizePolicyText(output);
  if (!output || matchesBlockTerms(output, terms) || hasUrlOrDomain(output)) return null;
  return output;
}

function renderTemplate(template: string, values: Record<string, string | number | null>): string {
  return template.replace(/\{([a-z_]+)\}/giu, (_match, key: string) => {
    const value = values[key.toLowerCase()];
    return value === null || value === undefined ? "" : String(value);
  });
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
