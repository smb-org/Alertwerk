const encoder = new TextEncoder();

/** `o`: overlay page of the first scene, `s`: of a further scene, `g`: goal page. */
export type LinkRole = "o" | "s" | "g";

/** Links with a generation are replaced by counting it up, the one of a further scene by giving the scene a new link id. */
export type VerifiedLink = { channelId: string; role: "o" | "g"; generation: number } |
  { channelId: string; role: "s"; linkId: string };

export interface SessionClaims {
  uid: string;
  login: string;
  epoch: number;
  exp: number;
}

export interface OAuthStateClaims {
  state: string;
  purpose: "login" | "authorize";
  issuedAt: number;
  expiresAt: number;
  channelId?: string;
  userId?: string;
  epoch?: number;
}

export interface AesGcmEnvelope {
  iv: string;
  ct: string;
}

export const SESSION_COOKIE_NAME = "__Host-aw_session";
export const OAUTH_COOKIE_NAME = "__Host-aw_oauth";
export const SESSION_TTL_SECONDS = 86_400;
export const OAUTH_STATE_TTL_SECONDS = 600;

const LINK_TOKEN_PATTERN = /^([0-9]{1,25})\.(?:([og])(0|[1-9][0-9]*)|s([a-z0-9]{32,64}))\.([0-9a-f]{64})$/u;
const LINK_ID_PATTERN = /^[a-z0-9]{32,64}$/u;
const SESSION_TOKEN_PATTERN = /^([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/u;

export async function constantTimeEqual(expected: string, supplied: string): Promise<boolean> {
  const [expectedDigest, suppliedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(supplied))
  ]);
  const expectedBytes = new Uint8Array(expectedDigest);
  const suppliedBytes = new Uint8Array(suppliedDigest);
  let difference = 0;
  for (let index = 0; index < expectedBytes.length; index += 1) {
    difference |= expectedBytes[index]! ^ suppliedBytes[index]!;
  }
  return difference === 0;
}

export async function hmacHex(secret: string, value: string | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const bytes = typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.buffer as ArrayBuffer));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signLink(secret: string, channelId: string, role: "o" | "g", generation: number): Promise<string> {
  if (!secret || !isChannelId(channelId) || role !== "o" && role !== "g" || !isGeneration(generation)) {
    throw new TypeError("invalid_link_claims");
  }
  const mac = await hmacHex(secret, `link1|${channelId}|${role}|${generation}`);
  return `${channelId}.${role}${generation}.${mac}`;
}

/** The link of a further scene. */
export async function signSceneLink(secret: string, channelId: string, linkId: string): Promise<string> {
  if (!secret || !isChannelId(channelId) || !isLinkId(linkId)) throw new TypeError("invalid_link_claims");
  return `${channelId}.s${linkId}.${await hmacHex(secret, `link1|${channelId}|s|${linkId}`)}`;
}

/** 128 random bits: nobody can guess the link id of a scene, nor tell it from the one of another. */
export function createLinkId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isLinkId(value: unknown): value is string {
  return typeof value === "string" && LINK_ID_PATTERN.test(value);
}

/** The role of the socket that a page opened by this link may have. */
export function linkSocketRole(role: LinkRole): "overlay" | "goal" {
  switch (role) {
    case "o": return "overlay";
    case "s": return "overlay";
    case "g": return "goal";
  }
}

export async function verifyLink(secret: string, token: string, expectedRole?: LinkRole): Promise<VerifiedLink | null> {
  if (!secret || token.length > 256) return null;
  const match = LINK_TOKEN_PATTERN.exec(token);
  if (!match) return null;
  const channelId = match[1]!;
  const linkId = match[4];
  const generation = Number(match[3]);
  const link: VerifiedLink = linkId === undefined ? { channelId, role: match[2] as "o" | "g", generation }
    : { channelId, role: "s", linkId };
  const suppliedMac = match[5]!;
  if (link.role !== "s" && !isGeneration(generation) || (expectedRole !== undefined && link.role !== expectedRole)) return null;
  try {
    const expectedMac = await hmacHex(secret, `link1|${channelId}|${link.role}|${linkId ?? generation}`);
    return await constantTimeEqual(expectedMac, suppliedMac) ? link : null;
  } catch {
    return null;
  }
}

export async function signSession(secret: string, claims: SessionClaims): Promise<string> {
  if (!secret || !isValidSessionClaims(claims)) throw new TypeError("invalid_session_claims");
  const payload = encodeBase64Url(encoder.encode(JSON.stringify(claims)));
  const mac = await hmacHex(secret, `session1|${payload}`);
  return `${payload}.${mac}`;
}

export async function verifySession(secret: string, token: string, nowSeconds = Math.floor(Date.now() / 1000)):
Promise<SessionClaims | null> {
  if (!secret || token.length > 2_048) return null;
  const match = SESSION_TOKEN_PATTERN.exec(token);
  if (!match) return null;
  const payload = match[1]!;
  try {
    const expectedMac = await hmacHex(secret, `session1|${payload}`);
    if (!await constantTimeEqual(expectedMac, match[2]!)) return null;
    const claims: unknown = JSON.parse(decoder.decode(decodeBase64Url(payload)));
    if (!isValidSessionClaims(claims) || claims.exp <= nowSeconds) return null;
    return claims;
  } catch {
    return null;
  }
}

export async function createSessionCookie(secret: string, claims: SessionClaims,
  nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  if (!Number.isSafeInteger(nowSeconds) || claims.exp !== nowSeconds + SESSION_TTL_SECONDS) {
    throw new TypeError("invalid_session_expiry");
  }
  const token = await signSession(secret, claims);
  const maxAge = Math.max(0, claims.exp - nowSeconds);
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export async function readSessionCookie(cookieHeader: string | null, secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)): Promise<SessionClaims | null> {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== SESSION_COOKIE_NAME) continue;
    return verifySession(secret, part.slice(separator + 1).trim(), nowSeconds);
  }
  return null;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export async function createOAuthStateCookie(secret: string, claims: OAuthStateClaims): Promise<string> {
  if (!isStrongOAuthClaims(claims) || claims.expiresAt - claims.issuedAt !== OAUTH_STATE_TTL_SECONDS) {
    throw new TypeError("invalid_oauth_state");
  }
  const payload = encodeBase64Url(encoder.encode(JSON.stringify(claims)));
  const mac = await hmacHex(secret, `oauth1|${payload}`);
  return `${OAUTH_COOKIE_NAME}=${payload}.${mac}; Path=/; Max-Age=${OAUTH_STATE_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export async function readOAuthStateCookie(cookieHeader: string | null, secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)): Promise<OAuthStateClaims | null> {
  if (!cookieHeader || !secret) return null;
  const part = cookieHeader.split(";").map((value) => value.trim())
    .find((value) => value.startsWith(`${OAUTH_COOKIE_NAME}=`));
  const token = part?.slice(OAUTH_COOKIE_NAME.length + 1);
  if (!token || token.length > 2_048) return null;
  const match = /^([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/u.exec(token);
  if (!match) return null;
  try {
    const expected = await hmacHex(secret, `oauth1|${match[1]!}`);
    if (!await constantTimeEqual(expected, match[2]!)) return null;
    const claims: unknown = JSON.parse(decoder.decode(decodeBase64Url(match[1]!)));
    if (!isStrongOAuthClaims(claims) || claims.expiresAt <= nowSeconds || claims.issuedAt > nowSeconds + 30 ||
        claims.expiresAt - claims.issuedAt !== OAUTH_STATE_TTL_SECONDS) return null;
    return claims;
  } catch {
    return null;
  }
}

export function clearOAuthStateCookie(): string {
  return `${OAUTH_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export async function encryptAesGcm(keyBytes: Uint8Array, plaintext: string, additionalData: string): Promise<AesGcmEnvelope> {
  if (keyBytes.byteLength !== 32) throw new TypeError("invalid_encryption_key");
  const key = await crypto.subtle.importKey("raw", new Uint8Array(keyBytes).buffer as ArrayBuffer, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = encoder.encode(additionalData);
  const ciphertext = await crypto.subtle.encrypt({
    name: "AES-GCM", iv: iv.buffer as ArrayBuffer, additionalData: aad.buffer as ArrayBuffer
  }, key,
    encoder.encode(plaintext).buffer as ArrayBuffer);
  return { iv: encodeBase64Url(iv), ct: encodeBase64Url(new Uint8Array(ciphertext)) };
}

export async function decryptAesGcm(keyBytes: Uint8Array, envelope: AesGcmEnvelope,
  additionalData: string): Promise<string> {
  if (keyBytes.byteLength !== 32) throw new TypeError("invalid_encryption_key");
  const key = await crypto.subtle.importKey("raw", new Uint8Array(keyBytes).buffer as ArrayBuffer, "AES-GCM", false, ["decrypt"]);
  const iv = decodeBase64Url(envelope.iv);
  const ciphertext = decodeBase64Url(envelope.ct);
  const aad = encoder.encode(additionalData);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: iv.buffer as ArrayBuffer, additionalData: aad.buffer as ArrayBuffer
  }, key,
    ciphertext.buffer as ArrayBuffer);
  return decoder.decode(plaintext);
}

function isChannelId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value);
}

function isGeneration(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isValidSessionClaims(value: unknown): value is SessionClaims {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const claims = value as Partial<SessionClaims>;
  return isChannelId(claims.uid) && typeof claims.login === "string" && /^[a-z0-9_]{1,25}$/u.test(claims.login) &&
    isGeneration(claims.epoch) && Number.isSafeInteger(claims.exp) && (claims.exp as number) > 0;
}

function isStrongOAuthClaims(value: unknown): value is OAuthStateClaims {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const claims = value as Partial<OAuthStateClaims>;
  const common = typeof claims.state === "string" && /^[A-Za-z0-9_-]{32,128}$/u.test(claims.state) &&
    (claims.purpose === "login" || claims.purpose === "authorize") && Number.isSafeInteger(claims.issuedAt) &&
    Number.isSafeInteger(claims.expiresAt);
  if (!common) return false;
  if (claims.purpose === "login") return claims.channelId === undefined && claims.userId === undefined && claims.epoch === undefined;
  return isChannelId(claims.channelId) && isChannelId(claims.userId) && claims.channelId === claims.userId &&
    isGeneration(claims.epoch);
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new TypeError("invalid_base64url");
  const padded = value.replace(/-/gu, "+").replace(/_/gu, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

const decoder = new TextDecoder();
