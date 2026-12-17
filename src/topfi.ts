export const TOPFI_TYPES = [
  "channel.subscribe",
  "channel.subscription.message",
  "channel.subscription.gift",
  "channel.cheer"
] as const;

export const TOPFI_MAX_AGE_MS = 120 * 1_000;
export const TOPFI_MAX_JOB_MS = 63 * 1_000;
export const TOPFI_STAGE_DEADLINE_OFFSET_MS = 183 * 1_000;
export const MAX_ENVELOPE_BYTES = 16_384;
export const TOPFI_POST_LIMIT = 30;
export const TOPFI_POST_WINDOW_MS = 60 * 1_000;
export const TOPFI_STATUS_TIMEOUT_MS = 1_500;
export const TOPFI_POST_TIMEOUT_MS = 3_000;
export const MAX_TOPFI_RESPONSE_BYTES = 64 * 1_024;
export const TOPFI_BACKOFF_SECONDS = [2, 4, 8, 15] as const;

export const TOPFI_JOB_HOLD_GRACE_MS = 2_000;
const TOPFI_KNOWN_REASONS = new Set([
  "disabled", "not_configured", "unsupported_type", "too_large", "blocked", "replay", "simulated", "stale",
  "busy", "no_widget", "budget_exhausted", "after_busy", "unclear", "unclear_deadline", "origin_changed",
  "forbidden", "duplicate", "status_unclear", "busy_unknown", "unknown", "topfi_test", "wrong_channel",
  "channel_mismatch", "widget_mismatch", "token_invalid", "unsupported_event_type", "timeout", "network_error",
  "gift_recipient", "platform_gift", "duplicate_user", "not_eligible", "invalid",
  "start_timeout", "content_check", "generation_failed", "voice_failed", "widget_lost", "canceled", "shutdown"
]);

export function topfiStageHoldDeadline(occurredAt: number, responseReceivedAt: number,
  latestEndAt?: number): number {
  const stageDeadline = occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS;
  if (latestEndAt === undefined) return stageDeadline;
  return Math.min(latestEndAt, responseReceivedAt + TOPFI_MAX_JOB_MS + TOPFI_JOB_HOLD_GRACE_MS);
}

export function normalizeTopfiReason(reason: unknown): string {
  return typeof reason === "string" && TOPFI_KNOWN_REASONS.has(reason) ? reason : "unknown";
}

export interface TopfiEnvelopeInput {
  id: string;
  type: string;
  occurredAt: number;
  payload: unknown;
  /** Test events carry a non-numeric user_id; Topfi accepts digits only, so the envelope gets a derived one. */
  isTest?: boolean;
}

export interface TopfiEnvelope {
  id: string;
  type: string;
  occurred_at: string;
  event: unknown;
}

export interface BuiltTopfiEnvelope {
  envelope: TopfiEnvelope;
  body: string;
  bytes: number;
}

export interface TopfiJob {
  id: string;
  eventId: string;
  state: "accepted" | "speaking" | "done" | "discarded";
  latestEndAt: number;
  sentToWidget: boolean;
  discardReason: string | null;
  duplicate: boolean;
}

export interface TopfiStatus {
  ready: boolean;
  busy: boolean;
  budgetAvailable: boolean;
  reason: "busy" | "no_widget" | "budget_exhausted" | null;
  currentJob: { id: string; latestEndAt: number } | null;
}

export type TopfiPostResult =
  | { kind: "job"; job: TopfiJob }
  | { kind: "allowed"; reason: string }
  | { kind: "after_job"; reason: string; currentJobId: string; latestEndAt: number; retryAfterS: number }
  | { kind: "forbidden"; reason: string }
  | { kind: "unclear"; retryAfterS?: number };

const MESSAGE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const JOB_ID_PATTERN = /^job_[A-Za-z0-9_-]{8,64}$/u;
const TOPFI_JOB_STATES = ["accepted", "speaking", "done", "discarded"] as const;
const FALLBACK_VALUES = ["allowed", "after_job", "forbidden", "retry"] as const;
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

export function isValidTopfiJobId(value: unknown): value is string {
  return typeof value === "string" && JOB_ID_PATTERN.test(value);
}

export async function topfiEventId(messageId: string): Promise<string> {
  if (MESSAGE_ID_PATTERN.test(messageId)) return messageId;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(messageId)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `aw_${btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "")}`;
}

function stripTopfiInternalFields(payload: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !key.startsWith("alertwerk_")));
}

const TOPFI_USER_ID_PATTERN = /^[0-9]{1,32}$/u;

/**
 * Topfi accepts only digit IDs for event.user_id. A rule test stores a non-numeric "test-..." ID, which keeps
 * Helix lookups for real people away. Only the envelope gets a digit ID, derived from the random test ID:
 * the same event always yields the same ID, two tests yield different ones (Topfi blocks a user for 60 s).
 */
export function topfiEnvelopeUserId(userId: string, isTest: boolean): string {
  if (!isTest || userId.length === 0 || TOPFI_USER_ID_PATTERN.test(userId)) return userId;
  let folded = 0n;
  for (const byte of new TextEncoder().encode(userId)) folded = folded * 256n + BigInt(byte);
  // 24 digits without a leading zero.
  return String(10n ** 23n + folded % (9n * 10n ** 23n));
}

export function buildEnvelope(input: TopfiEnvelopeInput): BuiltTopfiEnvelope | null {
  if (!MESSAGE_ID_PATTERN.test(input.id) || !TOPFI_TYPES.includes(input.type as typeof TOPFI_TYPES[number]) ||
      !Number.isSafeInteger(input.occurredAt) || !isRecord(input.payload)) return null;
  const event = stripTopfiInternalFields(input.payload);
  if (input.isTest === true && typeof event.user_id === "string") {
    event.user_id = topfiEnvelopeUserId(event.user_id, true);
  }
  const envelope: TopfiEnvelope = {
    id: input.id,
    type: input.type,
    occurred_at: new Date(input.occurredAt).toISOString(),
    event
  };
  const body = JSON.stringify(envelope);
  return { envelope, body, bytes: new TextEncoder().encode(body).byteLength };
}

export function parseJob(value: unknown, sentId: string): TopfiJob | null {
  if (!isRecord(value) || !isValidTopfiJobId(value.id) ||
      value.event_id !== sentId || typeof value.state !== "string" ||
      !TOPFI_JOB_STATES.includes(value.state as typeof TOPFI_JOB_STATES[number]) ||
      typeof value.latest_end_at !== "string" || !parseTimestamp(value.latest_end_at) ||
      typeof value.sent_to_widget !== "boolean" ||
      value.duplicate !== undefined && typeof value.duplicate !== "boolean") return null;
  return {
    id: value.id,
    eventId: sentId,
    state: value.state as TopfiJob["state"],
    latestEndAt: Date.parse(value.latest_end_at),
    sentToWidget: value.sent_to_widget,
    discardReason: typeof value.discard_reason === "string" ? value.discard_reason : null,
    duplicate: value.duplicate === true
  };
}

export function parseStatus(value: unknown): TopfiStatus | null {
  if (!isRecord(value) || typeof value.ready !== "boolean" || typeof value.busy !== "boolean" ||
      !isRecord(value.budget) || typeof value.budget.available !== "boolean" ||
      value.reason !== null && value.reason !== "busy" && value.reason !== "no_widget" &&
        value.reason !== "budget_exhausted" || !Object.hasOwn(value, "current_job")) return null;
  const reason = value.reason === "busy" || value.reason === "no_widget" || value.reason === "budget_exhausted"
    ? value.reason : null;
  let currentJob: TopfiStatus["currentJob"] = null;
  if (value.current_job !== null) {
    if (!isRecord(value.current_job) || typeof value.current_job.id !== "string" ||
        !JOB_ID_PATTERN.test(value.current_job.id) || typeof value.current_job.latest_end_at !== "string" ||
        !parseTimestamp(value.current_job.latest_end_at)) return null;
    currentJob = { id: value.current_job.id, latestEndAt: Date.parse(value.current_job.latest_end_at) };
  }
  if (value.busy && !currentJob) return null;
  return { ready: value.ready, busy: value.busy, budgetAvailable: value.budget.available, reason, currentJob };
}

export function classifyPost(status: number, contentType: string | null, text: string,
  retryAfter: string | null, sentId: string): TopfiPostResult {
  const retryAfterS = parseRetryAfter(retryAfter);
  if ((status === 200 || status === 202) && isJsonContentType(contentType)) {
    try {
      const job = parseJob(JSON.parse(text) as unknown, sentId);
      if (job) return { kind: "job", job };
    } catch { /* A malformed response leaves the send outcome unclear. */ }
    return unclear(retryAfterS);
  }
  if (status < 400 || status > 499 || !isProblemContentType(contentType)) return unclear(retryAfterS);
  let problem: unknown;
  try { problem = JSON.parse(text) as unknown; } catch { return unclear(retryAfterS); }
  if (!isRecord(problem) || typeof problem.fallback !== "string" ||
      !FALLBACK_VALUES.includes(problem.fallback as typeof FALLBACK_VALUES[number])) return unclear(retryAfterS);
  const reason = typeof problem.reason === "string" ? problem.reason : "unknown";
  if (problem.fallback === "allowed") return { kind: "allowed", reason };
  if (problem.fallback === "forbidden") return { kind: "forbidden", reason };
  if (problem.fallback === "after_job") {
    if (!isValidTopfiJobId(problem.current_job_id) ||
        typeof problem.latest_end_at !== "string" || !parseTimestamp(problem.latest_end_at) ||
        !Number.isSafeInteger(problem.retry_after_s) || (problem.retry_after_s as number) < 0) {
      return unclear(retryAfterS);
    }
    return {
      kind: "after_job",
      reason: normalizeTopfiReason(reason),
      currentJobId: problem.current_job_id,
      latestEndAt: Date.parse(problem.latest_end_at),
      retryAfterS: problem.retry_after_s as number
    };
  }
  return unclear(retryAfterS);
}

export function nextBackoff(attempts: number, retryAfterS?: number | null): number {
  if (Number.isSafeInteger(retryAfterS) && (retryAfterS as number) >= 0) return retryAfterS as number;
  const index = Math.max(0, Math.min(TOPFI_BACKOFF_SECONDS.length - 1, Math.trunc(attempts) - 1));
  return TOPFI_BACKOFF_SECONDS[index] ?? TOPFI_BACKOFF_SECONDS[0];
}

function parseTimestamp(value: string): number | null {
  if (!RFC3339_PATTERN.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || !/^\d{1,6}$/u.test(value.trim())) return undefined;
  const seconds = Number(value.trim());
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

function isJsonContentType(value: string | null): boolean {
  return typeof value === "string" && value.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

function isProblemContentType(value: string | null): boolean {
  return typeof value === "string" && value.split(";", 1)[0]?.trim().toLowerCase() === "application/problem+json";
}

function unclear(retryAfterS: number | undefined): TopfiPostResult {
  return retryAfterS === undefined ? { kind: "unclear" } : { kind: "unclear", retryAfterS };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
