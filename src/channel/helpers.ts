import type { AlertDocument, EventType } from "../shared/types";
import { WIDGET_OVERLAY_MAX } from "../shared/widgets";
import { createStandardAlertDocument } from "../composition-presets";
import { isCounterName } from "../actions/counter";
import { getEventActor as parseEventActor } from "../events";
import { boundDecisionTrace, type DecisionTrace } from "../rules";
import { knownCaps } from "./overlay-caps";
import type { SocketAttachment, EventActor, SubscriptionTier, SubscriptionNotice } from "./types";
import { SOCKET_ROLES, ACCEPTED_EVENT_TYPES } from "./constants";

export function eventSubTypesChanged(before: readonly string[], after: readonly string[]): boolean {
  const afterTypes = new Set(after);
  return before.length !== afterTypes.size || before.some((type) => !afterTypes.has(type));
}

export function standardDocument(): AlertDocument {
  return createStandardAlertDocument();
}

export function readAttachment(socket: WebSocket): SocketAttachment {
  const value = socket.deserializeAttachment() as Partial<SocketAttachment> | null;
  return {
    role: isSocketRole(value?.role) ? value.role : "overlay",
    helloAt: Number.isSafeInteger(value?.helloAt) ? value!.helloAt! : 0,
    ownerGen: Number.isSafeInteger(value?.ownerGen) ? value!.ownerGen! : 0,
    counter: typeof value?.counter === "string" && isCounterName(value.counter) ? value.counter : null,
    ...(Array.isArray(value?.caps) && knownCaps(value.caps).length > 0 ? { caps: knownCaps(value.caps) } : {}),
    ...(typeof value?.overlay === "string" && value.overlay.length > 0 && value.overlay.length <= WIDGET_OVERLAY_MAX
      ? { overlay: value.overlay } : {}),
    ...(typeof value?.prefetchKey === "string" ? { prefetchKey: value.prefetchKey } : {})
  };
}

export function requiresFx(action: Record<string, unknown>): boolean {
  return action.type === "chat_reply" || action.type === "webhook" || action.type === "obs_scene" ||
    action.type === "counter" || action.type === "ignore" && typeof action.count_as === "string";
}

export function isSocketRole(value: unknown): value is SocketAttachment["role"] {
  return typeof value === "string" && (SOCKET_ROLES as readonly string[]).includes(value);
}

export function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && ACCEPTED_EVENT_TYPES.includes(value as EventType);
}

export function getEventActor(event: Record<string, unknown>, type: EventType): EventActor {
  return parseEventActor(type, event) ?? { id: null, login: null, name: null };
}

export function safeAvatarUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "static-cdn.jtvnw.net" ? url.toString() : null;
  } catch { return null; }
}

export function categoryFromHelix(value: unknown): { id: string | null; name: string | null } | null {
  if (!isRecord(value)) return null;
  return {
    id: typeof value.game_id === "string" && value.game_id ? value.game_id : null,
    name: typeof value.game_name === "string" && value.game_name ? value.game_name.slice(0, 100) : null
  };
}

export function asRecords(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function closeSocket(socket: WebSocket, reason: string): void {
  try { socket.close(1008, reason); } catch { /* The socket may already be closed. */ }
}

export function send(socket: WebSocket, value: unknown): void {
  try { socket.send(JSON.stringify(value)); } catch { /* Hibernated sockets can close during a send. */ }
}

export function isSubscriptionTier(value: unknown): value is SubscriptionTier {
  return value === "1000" || value === "2000" || value === "3000";
}

export function subscriptionNoticeMatchesTier(notice: Pick<SubscriptionNotice, "kind" | "tier">,
  tier: unknown): boolean {
  return isSubscriptionTier(tier) && (notice.tier === tier || notice.tier === null && notice.kind === "gift");
}

export function subscriptionNoticeDeadline(plan: Record<string, unknown>): number | null {
  if (Number.isSafeInteger(plan.notice_deadline_at)) return plan.notice_deadline_at as number;
  if (Number.isSafeInteger(plan.cooldown_blocked_seq)) return null;
  return Number.isSafeInteger(plan.hold_until) ? plan.hold_until as number : null;
}

export function parseJson(value: string | null): unknown | null {
  if (value === null) return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

export function reboundStoredDecisionTrace(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.rules)) return value;
  return boundDecisionTrace(value as unknown as DecisionTrace);
}

export function readGeneration(value: string | null): number {
  const generation = Number(value);
  return Number.isSafeInteger(generation) && generation >= 0 ? generation : 0;
}

export function isTwitchId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value);
}

export function numberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function parseAllowedHttpsOrigin(candidate: unknown, allowedOrigins: string | undefined): string | null {
  if (typeof candidate !== "string" || !allowedOrigins) return null;
  const origin = normalizeHttpsOrigin(candidate);
  if (!origin) return null;
  return readHttpsOrigins(allowedOrigins).includes(origin) ? origin : null;
}

/** The valid origins of a list with commas, like `TOPFI_ALLOWED_ORIGINS`. */
export function readHttpsOrigins(list: string | undefined): string[] {
  return (list ?? "").split(",").map((value) => normalizeHttpsOrigin(value.trim())).filter((origin) => origin !== null);
}

export function topfiApiEndpoint(apiUrl: string, endpoint: "events" | "status"): URL {
  const base = new URL(apiUrl);
  const path = base.pathname === "/" ? "/api/v1/" : `${base.pathname.replace(/\/+$/u, "")}/`;
  return new URL(endpoint, `${base.origin}${path}`);
}

export function normalizeHttpsOrigin(candidate: string): string | null {
  let url: URL;
  try { url = new URL(candidate); } catch { return null; }
  const withoutDefaultPort = candidate.endsWith(":443") ? candidate.slice(0, -4) : candidate;
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password || url.pathname !== "/" ||
      url.search || url.hash || url.origin !== withoutDefaultPort) return null;
  return url.origin;
}

export function parseTokenEncryptionKeys(value: string | undefined): Array<{ kid: string; bytes: Uint8Array }> {
  if (!value) return [];
  const keys: Array<{ kid: string; bytes: Uint8Array }> = [];
  for (const item of value.split(",")) {
    const separator = item.indexOf(":");
    if (separator < 1) continue;
    const kid = item.slice(0, separator).trim();
    const encoded = item.slice(separator + 1).trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/u.test(kid) || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) continue;
    try {
      const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
      if (bytes.byteLength === 32) keys.push({ kid, bytes });
    } catch { /* Malformed stale keys are ignored; a valid older key may still decrypt values. */ }
  }
  return keys;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 31 || code === 127;
  });
}

export function isLogin(value: string): boolean { return /^[a-z0-9_]{1,25}$/iu.test(value); }
export function isDisplayName(value: string): boolean { return value.trim().length > 0 && value.length <= 50; }
export function isListName(value: string): boolean { return /^[\p{L}\p{N}_ -]{1,40}$/u.test(value); }

export function validateAlertName(value: unknown): { field: string; code: string } | null {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 80
    ? null : { field: "name", code: "text" };
}

export function noStoreHeaders(): HeadersInit { return { "Cache-Control": "no-store" }; }

export function apiJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: noStoreHeaders() });
}

export function apiError(error: string, status: number, extra: Record<string, unknown> = {}): Response {
  return apiJson({ error, ...extra }, status);
}

/** Whether `value` is an object without any other keys than these. */
export function hasOnly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).every((key) => keys.includes(key));
}

export function apiValidation(fields: Array<{ field: string; code: string }>): Response {
  return apiJson({ error: "validation_failed", fields }, 400);
}

export function checkRevision(expected: unknown, current: number): Response | null {
  if (!Number.isSafeInteger(expected) || (expected as number) < 0) return apiError("invalid_expected_revision", 400);
  return expected === current ? null : apiError("revision_conflict", 409, { revision: current });
}

/** The body of an answer, or null if it has more than `maxBytes`, breaks off or is no UTF-8. */
export async function readLimitedResponseText(response: Response, maxBytes: number): Promise<string | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return null;
  const announced = response.headers.get("content-length");
  if (announced && /^\d+$/u.test(announced) && Number(announced) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

/** Reads a JSON object of at most `maxBytes`, also if the length in the header is missing or wrong. */
export async function readApiJson(request: Request, maxBytes: number, { allowEmpty = false } = {}): Promise<
  { ok: true; value: Record<string, unknown> } | { ok: false; status: number; error: string }
> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && (!/^\d+$/u.test(contentLength) || Number(contentLength) > maxBytes)) {
    return { ok: false, status: 413, error: "body_too_large" };
  }
  if (!request.body) return allowEmpty ? { ok: true, value: {} } : { ok: false, status: 400, error: "invalid_json" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let value: unknown;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) {
        try { await reader.cancel(); } catch { /* Keep the size rejection. */ }
        return { ok: false, status: 413, error: "body_too_large" };
      }
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    value = allowEmpty && totalBytes === 0 ? {} : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    try { await reader.cancel(); } catch { /* Body may already be closed. */ }
    return { ok: false, status: 400, error: "invalid_json" };
  } finally { reader.releaseLock(); }
  return isRecord(value) ? { ok: true, value } : { ok: false, status: 400, error: "object_required" };
}
