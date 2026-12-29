import { abortAllDurableObjects, env, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureFor } from "../../src/fixtures";
import { decryptTopfiSecret } from "../../src/channel";
import type { LastDelegation } from "../../src/channel/last-delegation";
import { encryptAesGcm, signLink } from "../../src/crypto";
import { renderOverlayHtml } from "../../src/stage";
import {
  MAX_ENVELOPE_BYTES, TOPFI_MAX_AGE_MS, TOPFI_MAX_JOB_MS, TOPFI_STAGE_DEADLINE_OFFSET_MS, TOPFI_TYPES, buildEnvelope, classifyPost,
  nextBackoff, parseJob, parseStatus, topfiEventId,
  topfiStageHoldDeadline, normalizeTopfiReason, topfiEnvelopeUserId
} from "../../src/topfi";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, fireAlarmsNatively, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";

const sentId = "message-for-test";

const topfiTestChannels = new Set<ChannelAlarmStub>();
const topfiTestSockets = new Set<WebSocket>();

afterEach(async () => cleanupWorkerTestEnvironment(topfiTestChannels, new Set(), topfiTestSockets));

function job(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "job_abcdefgh", event_id: sentId, event_type: "channel.subscribe", state: "accepted",
    latest_end_at: new Date(Date.now() + 60_000).toISOString(), sent_to_widget: true, ...overrides
  };
}

function channelId(): string {
  return uniqueTwitchId();
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

type TopfiTestChannel = {
  activate(id: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
    { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  removeTopfiSecret(actor: ChangeActor): Promise<void>;
  overlayConfig(generation: number): Promise<{ overlayUrl: string; configVersion?: number } | null>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
    headers?: Record<string, string>; text?: string; delayMs?: number }>): Promise<void>;
  setLegacyRuleConditionsForTest(ruleId: number, conditions: { v: 1;
    all: Array<{ field: string; op: string; value: unknown }> }): Promise<void>;
  prepareSchema10ForTest(): Promise<void>;
  runMigrationsForTest(scheduleAuxReconcile?: boolean): Promise<void>;
  runFxForTest(now?: number): Promise<void>;
  deferTopfiPostSecretReadForTest(): Promise<void>;
  topfiPostSecretReadWaitingForTest(): Promise<boolean>;
  resumeTopfiPostSecretReadForTest(): Promise<void>;
  deferTopfiConfigurationSecretReadForTest(): Promise<void>;
  topfiConfigurationSecretReadWaitingForTest(): Promise<boolean>;
  resumeTopfiConfigurationSecretReadForTest(): Promise<void>;
  deferTopfiPostSendForTest(): Promise<void>;
  topfiPostSendWaitingForTest(): Promise<boolean>;
  resumeTopfiPostSendForTest(): Promise<void>;
  deferTopfiConnectionForTest(): Promise<void>;
  topfiConnectionWaitingForTest(): Promise<boolean>;
  resumeTopfiConnectionForTest(): Promise<void>;
  deferTopfiStatusResponseForTest(): Promise<void>;
  topfiStatusResponseWaitingForTest(): Promise<boolean>;
  resumeTopfiStatusResponseForTest(): Promise<void>;
  deferTopfiPostResponseForTest(): Promise<void>;
  topfiPostResponseWaitingForTest(): Promise<boolean>;
  resumeTopfiPostResponseForTest(): Promise<void>;
  ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>,
    options?: Record<string, unknown>): Promise<string>;
  processTopfiForTest(now?: number): Promise<void>;
  processTopfiStepForTest(now?: number): Promise<void>;
  requestTopfiCheckForTest(): Promise<void>;
  processPendingEvaluationsForTest(now?: number): Promise<void>;
  advanceDueTransitionsForTest(now: number): Promise<void>;
  setEventStatusForTest(messageId: string, status: "done" | "failed" | "expired" | "queued" | "ignored"): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  alarmSuppressedForTest(): Promise<boolean>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  drainManualOperationsForTest(): Promise<void>;
  setAlarmSuppressionForTest(suppress: boolean): Promise<void>;
  getStageHolder(): Promise<{ seq: number; deadline_at: number } | null>;
  setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<void>;
  actionStatus(): Promise<{ queue_size: number }>;
  requestTopfiCheck(): Promise<{ ok: boolean; requestedAt?: number; error?: string }>;
  queueTopfiTest(runFx: boolean): Promise<{ ok: boolean; eventId?: string; error?: string }>;
  deleteAlarmForTest(): Promise<void>;
  topfiStatus(): Promise<{ status: number; body: { ready?: boolean; checking?: boolean; reason?: string | null;
    last?: { at: number; ready: boolean; reason: string | null; busy: boolean;
      budget: { available: boolean } } | null; last_delegation?: LastDelegation | null } }>;
  eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
  topfiPostsForTest(): Promise<number[]>;
  topfiJob(eventId: string): Promise<{ ok: boolean; event?: Record<string, unknown>; error?: string }>;
  fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string }>>;
  insertFixtureEvents(input: { count: number; status: string; priority?: number; receivedAt?: number }): Promise<unknown>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  listCounters(): Promise<Array<{ name: string; value: number }>>;
  setBlockTermsForTest(terms: string[]): Promise<void>;
  setAlertDocRawForTest(alertId: number, doc: string): Promise<void>;
  rulesForTest(eventType: string): Promise<Array<Record<string, unknown>>>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
};

async function configuredTopfi(eventType = "channel.subscribe", afterBusy: "fallback" | "retopfi" = "fallback",
  additionalActions: unknown[] = [], manualAlarms = true) {
  const channel = channelId();
  const instance = topfiChannel(channel);
  if (manualAlarms) await instance.suppressAlarmsForTest(true);
  await instance.activate(channel);
  const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
  await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
    TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
  expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
    api_url: "https://topfi.example", api_key: `api-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
  const enabled = await instance.fetch(new Request("https://channel.internal/topfi", {
    method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
  }));
  expect(enabled.status).toBe(200);
  const ruleEventType = eventType === "channel.subscribe" || eventType === "channel.subscription.message"
    ? "alertwerk.sub" : eventType;
  const subKind = eventType === "channel.subscription.message" ? "renewal" : "new";
  const rule = await instance.fetch(new Request("https://channel.internal/rules", {
    method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
      event_type: ruleEventType, name: "Topfi regression", enabled: true, priority: 1,
      conditions: { v: 1, all: eventType === "channel.subscribe" || eventType === "channel.subscription.message"
        ? [{ field: "ctx.sub_kind", op: "eq", value: subKind }] : [] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [],
      choices: [{ weight_pct: 100, actions: [
        { type: "topfi", fallback_alert_id: 1, after_busy: afterBusy }, ...additionalActions
      ] }],
      expected_revision: 0
    })
  }));
  expect(rule.status).toBe(201);
  return { channel, instance };
}

function topfiChannel(channelId: string): TopfiTestChannel {
  const instance = env.CHANNEL.getByName(channelId) as unknown as TopfiTestChannel;
  topfiTestChannels.add(instance);
  return instance;
}

async function trackTopfiChannel(instance: unknown): Promise<void> {
  topfiTestChannels.add(instance as ChannelAlarmStub);
  await (instance as { suppressAlarmsForTest(suppress: boolean): Promise<void> }).suppressAlarmsForTest(true);
}

describe("Topfi protocol helpers", () => {
  it("bounds an accepted job from response receipt time and the original stage deadline", () => {
    const occurredAt = Date.parse("2026-12-02T12:00:00Z");
    const receivedAt = occurredAt + 2_500;
    expect(topfiStageHoldDeadline(occurredAt, receivedAt, receivedAt + 90_000))
      .toBe(receivedAt + 65_000);
    expect(topfiStageHoldDeadline(occurredAt, receivedAt, occurredAt + 40_000))
      .toBe(occurredAt + 40_000);
    expect(topfiStageHoldDeadline(occurredAt, receivedAt))
      .toBe(occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS);
  });

  it("preserves understood Topfi rejection reasons and sanitizes unknown values", () => {
    expect(["gift_recipient", "platform_gift", "duplicate_user", "not_eligible", "invalid"]
      .map(normalizeTopfiReason)).toEqual(["gift_recipient", "platform_gift", "duplicate_user", "not_eligible", "invalid"]);
    expect(normalizeTopfiReason("new_contract_reason" )).toBe("unknown");
  });

  it("preserves the contract's discard reasons and reads them from the job", () => {
    const reasons = ["start_timeout", "content_check", "generation_failed", "voice_failed", "widget_lost",
      "budget_exhausted", "canceled", "shutdown"];
    expect(reasons.map(normalizeTopfiReason)).toEqual(reasons);
    expect(parseJob(job({ state: "discarded", discard_reason: "generation_failed", sent_to_widget: false }), sentId))
      .toMatchObject({ state: "discarded", sentToWidget: false, discardReason: "generation_failed" });
    expect(parseJob(job({ state: "discarded", sent_to_widget: false }), sentId)).toMatchObject({ discardReason: null });
  });

  it("keeps the contract event types and maps invalid message IDs stably", async () => {
    expect(TOPFI_TYPES).toEqual([
      "channel.subscribe", "channel.subscription.message", "channel.subscription.gift", "channel.cheer"
    ]);
    expect(await topfiEventId("message:valid-1")).toBe("message:valid-1");
    const mapped = await topfiEventId("message with spaces");
    expect(mapped).toMatch(/^aw_[A-Za-z0-9_-]{43}$/u);
    expect(await topfiEventId("message with spaces")).toBe(mapped);
  });

  it("builds a stable UTC envelope and counts its UTF-8 bytes", () => {
    const result = buildEnvelope({ id: sentId, type: "channel.cheer", occurredAt: Date.parse("2026-12-02T12:30:00+02:00"),
      payload: { broadcaster_user_id: "channel", message: "Grüße" } });
    expect(result?.envelope).toEqual({ id: sentId, type: "channel.cheer", occurred_at: "2026-12-02T10:30:00.000Z",
      event: { broadcaster_user_id: "channel", message: "Grüße" } });
    expect(result?.bytes).toBe(new TextEncoder().encode(result?.body).byteLength);
    expect(result?.bytes).toBeLessThan(MAX_ENVELOPE_BYTES);
  });

  it("derives a stable digit user ID for test events and leaves everything else alone", () => {
    const testId = "test-Qm9yZWRPZlRoZV9fX0ZpeHR1cmVfUmFuZG9tX0lE";
    const derived = topfiEnvelopeUserId(testId, true);
    expect(derived).toMatch(/^[1-9][0-9]{0,24}$/u);
    expect(topfiEnvelopeUserId(testId, true)).toBe(derived);
    expect(topfiEnvelopeUserId("test-Qm9yZWRPZlRoZV9fX0ZpeHR1cmVfUmFuZG9tX0l-", true)).not.toBe(derived);
    expect(topfiEnvelopeUserId("42", true)).toBe("42");
    expect(topfiEnvelopeUserId("", true)).toBe("");
    expect(topfiEnvelopeUserId(testId, false)).toBe(testId);
  });

  it("replaces only a non-numeric user_id of a test event in the envelope", () => {
    const build = (isTest: boolean | undefined, userId: unknown) => buildEnvelope({ id: sentId,
      type: "channel.subscribe", occurredAt: 1_700_000_000_000, isTest,
      payload: { user_id: userId, user_login: "viewer" } })!.envelope.event as Record<string, unknown>;
    expect(build(true, "test-abc").user_id).toMatch(/^[0-9]{1,32}$/u);
    expect(build(true, "test-abc")).toEqual(build(true, "test-abc"));
    expect(build(true, null).user_id).toBeNull();
    expect(build(true, "42").user_id).toBe("42");
    expect(build(false, "test-abc").user_id).toBe("test-abc");
    expect(build(undefined, "test-abc").user_id).toBe("test-abc");
  });

  it("accepts only a well-formed job for the sent event", () => {
    expect(parseJob(job(), sentId)).toMatchObject({ id: "job_abcdefgh", eventId: sentId,
      state: "accepted", sentToWidget: true });
    expect(parseJob(job({ event_id: "another-event" }), sentId)).toBeNull();
    expect(parseJob(job({ state: "unknown" }), sentId)).toBeNull();
    expect(parseJob(job({ sent_to_widget: "false" }), sentId)).toBeNull();
    expect(parseJob(job({ id: "bad" }), sentId)).toBeNull();
  });

  it("validates status fields needed for readiness decisions", () => {
    expect(parseStatus({ ready: true, busy: false, reason: null, current_job: null, budget: { available: true } })).toMatchObject({
      ready: true, busy: false, budgetAvailable: true, currentJob: null
    });
    expect(parseStatus({ ready: true, busy: false, reason: null, current_job: null, budget: {} })).toBeNull();
    expect(parseStatus({ ready: "yes", busy: false, reason: null, current_job: null,
      budget: { available: true } })).toBeNull();
    expect(parseStatus({ ready: false, busy: true, reason: "busy", budget: { available: true },
      current_job: { id: "job_current1", latest_end_at: "2026-12-02T14:00:00Z" } })).toMatchObject({
      currentJob: { id: "job_current1", latestEndAt: Date.parse("2026-12-02T14:00:00Z") }
    });
    expect(parseStatus({ ready: false, busy: true, reason: "busy", budget: { available: true } })).toBeNull();
  });

  it("classifies only strict problem responses and sends every ambiguous response to retry", () => {
    expect(classifyPost(202, "application/json", JSON.stringify(job()), null, sentId).kind).toBe("job");
    expect(classifyPost(200, "application/json", JSON.stringify(job({ duplicate: true })), null, sentId))
      .toMatchObject({ kind: "job", job: { duplicate: true } });
    expect(classifyPost(200, "application/json", JSON.stringify(job({ state: "done", sent_to_widget: false })),
      null, sentId)).toMatchObject({ kind: "job", job: { state: "done", sentToWidget: false } });
    expect(classifyPost(422, "application/problem+json", JSON.stringify({ reason: "stale", fallback: "allowed" }),
      null, sentId)).toMatchObject({ kind: "allowed", reason: "stale" });
    expect(classifyPost(422, "application/problem+json", JSON.stringify({ reason: "busy", fallback: "after_job",
      current_job_id: "job_current1", latest_end_at: "2026-12-02T14:00:00Z", retry_after_s: 4 }), null, sentId))
      .toMatchObject({ kind: "after_job", currentJobId: "job_current1", retryAfterS: 4 });
    expect(classifyPost(403, "application/problem+json", JSON.stringify({ reason: "wrong_channel", fallback: "forbidden" }),
      null, sentId)).toMatchObject({ kind: "forbidden", reason: "wrong_channel" });
    expect(classifyPost(422, "application/json", JSON.stringify({ reason: "stale", fallback: "allowed" }), null, sentId).kind)
      .toBe("unclear");
    expect(classifyPost(422, "application/problem+json", JSON.stringify({ reason: "new_reason", fallback: "allowed" }),
      null, sentId)).toMatchObject({ kind: "allowed", reason: "new_reason" });
    expect(classifyPost(422, "application/problem+json", JSON.stringify({ reason: "new_reason" }), null, sentId).kind)
      .toBe("unclear");
    expect(classifyPost(302, "text/html", "redirect", null, sentId).kind).toBe("unclear");
    expect(classifyPost(503, "text/html", "gateway", "7", sentId)).toMatchObject({ kind: "unclear", retryAfterS: 7 });
    expect(classifyPost(429, "application/problem+json", JSON.stringify({ reason: "busy", fallback: "retry" }),
      "9", sentId)).toMatchObject({ kind: "unclear", retryAfterS: 9 });
    expect(classifyPost(422, "application/problem+json", JSON.stringify({ reason: "busy", fallback: "after_job",
      current_job_id: "invalid", latest_end_at: "2026-12-02T14:00:00Z", retry_after_s: 4 }), null, sentId).kind)
      .toBe("unclear");
    expect(classifyPost(422, "application/problem+json", JSON.stringify({ reason: "busy", fallback: "unexpected" }),
      null, sentId).kind).toBe("unclear");
    expect(classifyPost(422, "application/problem+json", "not json", null, sentId).kind).toBe("unclear");
  });

  it("uses bounded backoff and honors a valid Retry-After value", () => {
    expect([1, 2, 3, 4, 5].map((attempt) => nextBackoff(attempt))).toEqual([2, 4, 8, 15, 15]);
    expect(nextBackoff(1, 9)).toBe(9);
    expect(nextBackoff(1, -1)).toBe(2);
  });
});

describe("Topfi credentials", () => {
  it("accepts only allowlisted HTTPS origins for both the overlay and API URLs", async () => {
    const channel = channelId();
    const instance = topfiChannel(channel);
    await instance.activate(channel);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${base64(crypto.getRandomValues(new Uint8Array(32)))}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });

    await expect(instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-key",
      api_url: "https://topfi.example", api_key: "api-key" }, testActor)).resolves.toMatchObject({ ok: true });
    await expect(instance.setTopfiSecret({ overlay_url: "https://other.example/widget#key=widget-key",
      api_url: "https://topfi.example", api_key: "api-key" }, testActor)).resolves.toMatchObject({
      ok: false, error: "topfi_origin_not_allowed"
    });
    await expect(instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-key",
      api_url: "http://topfi.example", api_key: "api-key" }, testActor)).resolves.toMatchObject({
      ok: false, error: "topfi_origin_not_allowed"
    });
    await expect(instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-key",
      api_url: "https://other.example", api_key: "api-key" }, testActor)).resolves.toMatchObject({
      ok: false, error: "topfi_origin_not_allowed"
    });
  });

  it("uses the Topfi API URL path as the base for status requests", async () => {
    const channel = channelId();
    const instance = topfiChannel(channel);
    await instance.activate(channel);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${base64(crypto.getRandomValues(new Uint8Array(32)))}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-key",
      api_url: "https://topfi.example/proxy/api/v1", api_key: "api-key" }, testActor)).toMatchObject({ ok: true });
    await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    await instance.setFetchFixturesForTest([{ path: "/proxy/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);

    await instance.requestTopfiCheckForTest();
    await instance.processTopfiStepForTest();

    expect(await instance.fetchCallsForTest()).toMatchObject([
      { url: "https://topfi.example/proxy/api/v1/status", method: "GET" }
    ]);
  });

  it("isolates configured Topfi endpoints with custom base paths from live network requests", async () => {
    const channel = channelId();
    const instance = topfiChannel(channel);
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channel);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${base64(crypto.getRandomValues(new Uint8Array(32)))}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-key",
      api_url: "https://topfi.example/proxy/api/v1", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    await instance.requestTopfiCheckForTest();
    const liveFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ready: true }));

    try {
      await instance.processTopfiStepForTest();

      expect(liveFetch).not.toHaveBeenCalled();
      expect(await instance.fetchCallsForTest()).toMatchObject([{
        url: "https://topfi.example/proxy/api/v1/status", method: "GET",
        headers: { "x-api-key": "[redacted]" }, topfiApiKeyMatchesSecret: true
      }]);
    } finally {
      liveFetch.mockRestore();
    }
  });

  it("rejects URLs whose canonical serialization exceeds the credential limit", async () => {
    const channel = channelId();
    const instance = topfiChannel(channel);
    await instance.activate(channel);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${base64(crypto.getRandomValues(new Uint8Array(32)))}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });

    const overlayUrl = `https://topfi.example/widget?label=${"é".repeat(700)}`;

    await expect(instance.setTopfiSecret({ overlay_url: overlayUrl,
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).resolves.toMatchObject({
      ok: false, error: "topfi_origin_not_allowed"
    });
    await expect(instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-key",
      api_url: `https://topfi.example/${"é".repeat(700)}`, api_key: "fixture-api-key" }, testActor)).resolves.toMatchObject({
      ok: false, error: "topfi_origin_not_allowed"
    });
  });

  it("rejects legacy widget keys whose canonical overlay URL exceeds the credential limit", async () => {
    const channel = channelId();
    const instance = topfiChannel(channel);
    await instance.activate(channel);
    const key = crypto.getRandomValues(new Uint8Array(32));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${base64(key)}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    const legacySecret = { origin: "https://topfi.example", apiKey: "fixture-api-key", widgetKey: "é".repeat(700) };

    await expect(instance.setTopfiSecret(legacySecret, testActor)).resolves.toMatchObject({ ok: false, error: "invalid_topfi_secret" });
    const encrypted = await encryptAesGcm(key, JSON.stringify({ origin: legacySecret.origin,
      api_key: legacySecret.apiKey, widget_key: legacySecret.widgetKey }), `${channel}|topfi_secret`);
    const decrypted = await decryptTopfiSecret(key, encrypted, channel, "https://topfi.example");
    expect(decrypted).toMatchObject({ apiUrl: "https://topfi.example", apiKey: "fixture-api-key" });
    expect(decrypted?.overlayUrl.length).toBeGreaterThan(2_048);
  });

  it.each([
    { origin: "https://topfi.example", apiKey: "api-key", widgetKey: "widget-key" },
    { origin: "https://topfi.example", api_key: "api-key", widget_key: "widget-key" }
  ])("converts an old encrypted Topfi credential block into the same overlay URL", async (storedSecret) => {
    const channel = channelId();
    const key = crypto.getRandomValues(new Uint8Array(32));
    const encrypted = await encryptAesGcm(key, JSON.stringify(storedSecret), `${channel}|topfi_secret`);
    const secret = await decryptTopfiSecret(key, encrypted, channel, "https://topfi.example");
    expect(secret).toMatchObject({ apiUrl: "https://topfi.example", overlayUrl: "https://topfi.example/widget#key=widget-key",
      apiKey: "api-key" });
    if (!secret) throw new Error("legacy_topfi_secret_not_decrypted");
    const rendered = renderOverlayHtml("owner-overlay-token", "https://alertwerk.test", {
      overlayUrl: secret.overlayUrl, embed: { x: 1245, foot: 818, size: 510, subtitles: true },
      scene: { w: 1920, h: 1080 }
    });
    expect(rendered.body).toContain('src="https://topfi.example/widget#key=widget-key&amp;topfiX=1245&amp;topfiFuss=818&amp;topfiGroesse=510&amp;untertitel=1&amp;sichtbar=1"');
  });

  it("never returns saved Topfi URLs or the API key in the settings response", async () => {
    const channel = channelId();
    const instance = topfiChannel(channel);
    await instance.activate(channel);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${base64(crypto.getRandomValues(new Uint8Array(32)))}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    const overlayUrl = "https://topfi.example/widget#key=private-widget-value";
    const apiUrl = "https://topfi.example";
    const apiKey = "private-api-value";
    await expect(instance.setTopfiSecret({ overlay_url: overlayUrl, api_url: apiUrl, api_key: apiKey }, testActor))
      .resolves.toMatchObject({ ok: true });

    const response = await instance.fetch(new Request("https://channel.internal/topfi"));
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).not.toContain(overlayUrl);
    expect(body).not.toContain(apiUrl);
    expect(body).not.toContain(apiKey);
  });
});

describe("Topfi scene of a later version", () => {
  it("keeps the scene that Topfi is in when saving, and adds none", async () => {
    const { channel, instance } = await configuredTopfi();
    const stored = (): Promise<Record<string, unknown>> => runInDurableObject(env.CHANNEL.getByName(channel),
      (_instance: unknown, state: DurableObjectState) =>
        JSON.parse(state.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = 'topfi'").one().value) as
          Record<string, unknown>);
    const put = (body: Record<string, unknown>): Promise<Response> => instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect((await put({ scene_place: { x: 5 } })).status).toBe(200);
    expect(await stored()).not.toHaveProperty("overlay");
    await runInDurableObject(env.CHANNEL.getByName(channel), (_instance: unknown, state: DurableObjectState) => {
      state.storage.sql.exec("UPDATE kv SET value = json_set(value, '$.overlay', 'zweite-szene') WHERE key = 'topfi'");
    });
    for (const body of [{ scene_place: { x: 10 } }, { enabled: false }]) {
      const response = await put(body);
      expect(response.status).toBe(200);
      expect(await response.json()).not.toHaveProperty("overlay");
      expect(await stored()).toMatchObject({ overlay: "zweite-szene" });
    }
    expect((await put({ overlay: "main" })).status).toBe(400);
  });
});

describe("Topfi alarm delivery", () => {
  it("releases and awaits a paused manual Topfi configuration read during cleanup", async () => {
    const { instance } = await configuredTopfi();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.requestTopfiCheckForTest();
    await instance.deferTopfiConfigurationSecretReadForTest();
    let operationSettled = false;
    const operation = instance.processTopfiStepForTest().finally(() => { operationSettled = true; });
    await vi.waitFor(async () => expect(await instance.topfiConfigurationSecretReadWaitingForTest()).toBe(true));

    try {
      await cleanupWorkerTestEnvironment(topfiTestChannels, new Set(), new Set());
      expect(operationSettled).toBe(true);
    } finally {
      await instance.resumeTopfiConfigurationSecretReadForTest();
      await operation;
    }
  });

  it("keeps alarms suppressed until overlapping manual Topfi steps finish", async () => {
    vi.useFakeTimers();
    const { instance } = await configuredTopfi("channel.subscribe", "fallback", [], false);
    const status = { ready: true, reason: null, busy: false, current_job: null, budget: { available: true } };
    await instance.setFetchFixturesForTest(Array.from({ length: 2 }, () => ({ path: "/api/v1/status", body: status })));
    await instance.requestTopfiCheckForTest();
    await instance.deferTopfiStatusResponseForTest();
    let first: Promise<void> | null = null;
    let second: Promise<void> | null = null;
    try {
      first = instance.processTopfiForTest();
      await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));
      vi.setSystemTime(new Date(Date.now() + 1));
      await instance.requestTopfiCheckForTest();
      await instance.deferTopfiConfigurationSecretReadForTest();
      second = instance.processTopfiForTest();
      await vi.waitFor(async () => expect(await instance.topfiConfigurationSecretReadWaitingForTest()).toBe(true));

      await instance.resumeTopfiStatusResponseForTest();
      await first;
      await expect(instance.alarmSuppressedForTest()).resolves.toBe(true);
      await instance.resumeTopfiConfigurationSecretReadForTest();
      await second;
      await expect(instance.alarmSuppressedForTest()).resolves.toBe(false);
    } finally {
      await instance.resumeTopfiStatusResponseForTest();
      await instance.resumeTopfiConfigurationSecretReadForTest();
      await Promise.allSettled([first, second].filter((operation): operation is Promise<void> => operation !== null));
    }
  });

  it("releases every paused manual Topfi status request during cleanup", async () => {
    vi.useFakeTimers();
    const { instance } = await configuredTopfi("channel.subscribe", "fallback", [], false);
    const status = { ready: true, reason: null, busy: false, current_job: null, budget: { available: true } };
    await instance.setFetchFixturesForTest(Array.from({ length: 2 }, () => ({ path: "/api/v1/status", body: status })));
    await instance.requestTopfiCheckForTest();
    await instance.deferTopfiStatusResponseForTest();

    const first = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));
    vi.setSystemTime(new Date(Date.now() + 1));
    await instance.requestTopfiCheckForTest();
    await instance.deferTopfiStatusResponseForTest();
    const second = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));

    await cleanupWorkerTestEnvironment(topfiTestChannels, new Set(), new Set());

    await expect(Promise.allSettled([first, second])).resolves.toHaveLength(2);
  });

  it("rechecks delegation after credential validation and before sending a POST", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-disabled-during-dispatch-validation";
    await instance.ingest("channel.cheer", "1", eventId, Date.now(),
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.setFetchFixturesForTest([readyStatus]);
    await instance.processTopfiForTest();
    await instance.deferTopfiPostSendForTest();

    const postStep = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiPostSendWaitingForTest()).toBe(true));

    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let resumeValidation!: () => void;
    let validationStarted!: () => void;
    const validationBlocked = new Promise<void>((resolve) => { resumeValidation = resolve; });
    const validationReached = new Promise<void>((resolve) => { validationStarted = resolve; });
    let decryptCount = 0;
    const decryptSpy = vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (algorithm, key, data) => {
      decryptCount += 1;
      if (decryptCount === 2) {
        validationStarted();
        await validationBlocked;
      }
      return decrypt(algorithm, key, data);
    });
    try {
      await instance.resumeTopfiPostSendForTest();
      await validationReached;
      const disabled = await instance.fetch(new Request("https://channel.internal/topfi", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
      }));
      expect(disabled.status).toBe(200);
      resumeValidation();
      await postStep;
    } finally {
      resumeValidation();
      decryptSpy.mockRestore();
    }

    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(0);
    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", phase: null, attempts: 0 });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { state: "local", reason: "disabled" } });
  });

  it("allows a configured connection check while delegation is disabled", async () => {
    const { instance } = await configuredTopfi();
    const disabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }));
    expect(disabled.status).toBe(200);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);

    expect(await instance.requestTopfiCheck()).toMatchObject({ ok: true });
    await instance.processTopfiForTest();

    expect(await instance.fetchCallsForTest()).toMatchObject([
      { url: "https://topfi.example/api/v1/status", method: "GET" }
    ]);
    expect((await instance.topfiStatus()).body).toMatchObject({ enabled: false, ready: true,
      last: { ready: true, reason: null } });
  });

  it("returns the persisted delegation setting when credentials cannot be decrypted", async () => {
    const { instance } = await configuredTopfi();
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "" });

    const settings = await instance.fetch(new Request("https://channel.internal/topfi"));

    expect(settings.status).toBe(200);
    expect(await settings.json()).toMatchObject({ enabled: true });
  });

  it("preserves delegation when a partial settings save cannot decrypt credentials", async () => {
    const { instance } = await configuredTopfi();
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "" });

    const response = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ embed: { subtitles: false } })
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ enabled: true, embed: { subtitles: false } });
  });

  it("reads placement after credential validation when enabling delegation", async () => {
    const { instance } = await configuredTopfi();
    const disable = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }));
    expect(disable.status).toBe(200);
    const settingsResponse = await instance.fetch(new Request("https://channel.internal/topfi"));
    const settings = await settingsResponse.json() as { scene_place: { x: number; y: number; sw: number } };
    const expectedScenePlace = { x: settings.scene_place.x, y: settings.scene_place.y, sw: settings.scene_place.sw };

    await instance.deferTopfiConfigurationSecretReadForTest();
    const enabling = instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    await vi.waitFor(async () => expect(await instance.topfiConfigurationSecretReadWaitingForTest()).toBe(true));

    const moved = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ scene_place: { x: 50 }, expected_scene_place: expectedScenePlace })
    }));
    expect(moved.status).toBe(200);
    await instance.resumeTopfiConfigurationSecretReadForTest();
    expect((await enabling).status).toBe(200);

    const savedResponse = await instance.fetch(new Request("https://channel.internal/topfi"));
    expect(await savedResponse.json()).toMatchObject({ enabled: true, scene_place: { x: 50 } });
  });

  it("expires a Topfi event that reaches the queue TTL after the transition sweep", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-queue-ttl-between-sweeps";
    const receivedAt = Date.now();
    const jobEndAt = receivedAt + 2 * 60 * 1_000 + 30 * 1_000;
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "busy", busy: true,
      current_job: { id: "job_queue_ttl_wait", latest_end_at: new Date(jobEndAt).toISOString() },
      budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, receivedAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "wait_job" });
    const reserved = await instance.eventByMessageIdForTest(eventId);
    const queueExpiresAt = Number(reserved?.received_at) + 2 * 60 * 1_000;
    const deadlineAt = reserved?.deadline_at as number;
    await instance.setEventStatusForTest(eventId, "failed");
    await instance.advanceDueTransitionsForTest(deadlineAt);
    await instance.setEventStatusForTest(eventId, "queued");

    const callsBeforeSelection = await instance.fetchCallsForTest();
    await instance.advanceDueTransitionsForTest(queueExpiresAt - 1);
    await instance.processTopfiForTest(queueExpiresAt);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "expired", render: expect.stringContaining("queue_ttl") });
    expect(JSON.parse(String(event?.render))).toMatchObject({ reason: "queue_ttl" });
    expect(await instance.fetchCallsForTest()).toHaveLength(callsBeforeSelection.length);
  });

  it("does not persist Topfi test or connection-check work while suspended", async () => {
    const { instance } = await configuredTopfi();
    await instance.setSuspended(true, null, testActor);

    expect(await instance.requestTopfiCheck()).toEqual({ ok: false, error: "channel_suspended" });
    expect(await instance.queueTopfiTest(false)).toEqual({ ok: false, error: "channel_suspended" });
    expect((await instance.topfiStatus()).body).toMatchObject({ checking: false });
    expect(await instance.actionStatus()).toMatchObject({ queue_size: 0 });
  });

  it("checks delegation before dispatching the initial event status probe", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-disabled-before-initial-status";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.deferTopfiConnectionForTest();
    const pendingStatus = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiConnectionWaitingForTest()).toBe(true));
    const callsBeforeDisable = await instance.fetchCallsForTest();
    const disabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }));
    expect(disabled.status).toBe(200);
    await instance.resumeTopfiConnectionForTest();
    await pendingStatus;

    expect(await instance.fetchCallsForTest()).toHaveLength(callsBeforeDisable.length);
    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", phase: null });
    expect(JSON.parse(String(event?.render))).toMatchObject({ topfi: { state: "local", reason: "disabled" } });
  });

  it("keeps a connection check pending until its result is persisted", async () => {
    const { instance } = await configuredTopfi("channel.subscribe", "fallback", [], false);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.deferTopfiStatusResponseForTest();
    await fireAlarmsNatively(instance);
    expect(await instance.requestTopfiCheck()).toMatchObject({ ok: true });

    await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));

    expect((await instance.topfiStatus()).body).toMatchObject({ checking: true });
    await instance.resumeTopfiStatusResponseForTest();
    await vi.waitFor(async () => expect((await instance.topfiStatus()).body)
      .toMatchObject({ checking: false, last: { ready: true } }));
  });

  it("keeps a connection check pending when its credentials change during the request", async () => {
    const { instance } = await configuredTopfi("channel.subscribe", "fallback", [], false);
    const ready = { ready: true, reason: null, busy: false, current_job: null, budget: { available: true } };
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: ready },
      { path: "/api/v1/status", body: ready }
    ]);
    await instance.deferTopfiStatusResponseForTest();
    await fireAlarmsNatively(instance);
    expect(await instance.requestTopfiCheck()).toMatchObject({ ok: true });

    await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));
    expect((await instance.topfiStatus()).body).toMatchObject({ checking: true });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `rotated-${crypto.randomUUID()}`,
      widgetKey: `rotated-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await instance.resumeTopfiStatusResponseForTest();

    await vi.waitFor(async () => expect((await instance.topfiStatus()).body)
      .toMatchObject({ checking: false, last: { ready: true } }));
    expect((await instance.fetchCallsForTest()).filter((call) => call.url.endsWith("/api/v1/status")))
      .toHaveLength(2);
  });

  it("keeps a connection check pending when credentials change during configuration decryption", async () => {
    const { instance } = await configuredTopfi();
    const ready = { ready: true, reason: null, busy: false, current_job: null, budget: { available: true } };
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: ready }]);
    await instance.deleteAlarmForTest();
    await instance.requestTopfiCheckForTest();
    await instance.deferTopfiConfigurationSecretReadForTest();
    const pendingCheck = instance.processTopfiStepForTest();

    await vi.waitFor(async () => expect(await instance.topfiConfigurationSecretReadWaitingForTest()).toBe(true));
    expect((await instance.topfiStatus()).body).toMatchObject({ checking: true });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `rotated-${crypto.randomUUID()}`,
      widgetKey: `rotated-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await instance.resumeTopfiConfigurationSecretReadForTest();
    await pendingCheck;
    await instance.processTopfiStepForTest();

    await vi.waitFor(async () => expect((await instance.topfiStatus()).body)
      .toMatchObject({ checking: false, last: { ready: true } }));
  });

  it("records the POST quota timestamp when the guarded send actually starts", async () => {
    vi.useFakeTimers();
    const { channel, instance } = await configuredTopfi();
    const occurredAt = Date.now();
    const eventId = "topfi-post-quota-send-time";
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: { ready: true, reason: null, busy: false,
        current_job: null, budget: { available: true } } },
      { path: "/api/v1/events", status: 202, headers: { "content-type": "application/json" },
        body: job({ event_id: eventId, latest_end_at: new Date(occurredAt + 60_000).toISOString() }) }
    ]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.deferTopfiPostSendForTest();
    await instance.processTopfiForTest(occurredAt);
    await expect(instance.eventByMessageIdForTest(eventId)).resolves.toMatchObject({ status: "delegating", phase: "posting" });
    const sending = instance.processTopfiForTest(occurredAt);
    await vi.waitFor(async () => expect(await instance.topfiPostSendWaitingForTest()).toBe(true));
    const reservations = await instance.topfiPostsForTest();
    const reservedAt = reservations.at(-1);
    expect(reservedAt).toBeTypeOf("number");

    vi.setSystemTime(new Date((reservedAt as number) + 2_500));
    await instance.resumeTopfiPostSendForTest();
    await sending;

    expect(await instance.topfiPostsForTest()).toContain((reservedAt as number) + 2_500);
  });

  it("delivers the configured fallback when a busy wait clears after delegation is disabled", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "busy-wait-disabled-fallback";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "busy", busy: true, current_job: { id: "job_busy_wait",
        latest_end_at: new Date(occurredAt + 30_000).toISOString() }, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest(occurredAt);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "delegating", phase: "wait_job", attempts: 0 }));
    const waiting = await instance.eventByMessageIdForTest(eventId);
    expect(waiting).toMatchObject({ status: "delegating", phase: "wait_job", attempts: 0 });

    const disabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }));
    expect(disabled.status).toBe(200);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.processTopfiForTest(waiting?.next_try_at as number);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", phase: null, attempts: 0 });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { state: "local", reason: "after_busy" } });
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("persists a deferred Topfi selection before disabled-delegation fallback", async () => {
    const { channel, instance } = await configuredTopfi();
    const ruleResponse = await instance.fetch(new Request("https://channel.internal/rules"));
    const rules = await ruleResponse.json() as { rules: Array<{ id: number; name: string }> };
    const ruleId = rules.rules.find((rule) => rule.name === "Topfi regression")?.id;
    expect(ruleId).toEqual(expect.any(Number));
    await instance.setLegacyRuleConditionsForTest(ruleId!, { v: 1, all: [
      { field: "ctx.account_age_days", op: "gte", value: 0 }
    ] });
    const actorId = uniqueTwitchId();
    const eventId = "deferred-topfi-fallback-event";
    await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [{ id: actorId,
      login: "deferred_viewer", display_name: "Deferred Viewer",
      created_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString() }] } }]);
    await instance.ingest("channel.subscribe", "1", eventId, Date.now(),
      { ...fixtureFor("channel.subscribe", { broadcasterId: channel, actorId }), broadcaster_user_id: channel });
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "pending_eval", topfi_id: null });

    await instance.processPendingEvaluationsForTest();

    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "queued", topfi_id: eventId });
    const disabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }));
    expect(disabled.status).toBe(200);
    await instance.processTopfiForTest();

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", topfi_id: eventId });
    expect(await instance.topfiJob(eventId)).toMatchObject({ ok: true, event: { event_id: eventId, status: "queued" } });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { state: "local", reason: "disabled" } });
  });

  it("revalidates credentials after a queued outbound connection is acquired", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-connection-wait-credential-race";
    const occurredAt = Date.now();
    await instance.setActionEnvironmentForTest({ TOPFI_ALLOWED_ORIGINS: "https://topfi.example,https://topfi-next.example" });
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    const posting = await instance.eventByMessageIdForTest(eventId);
    expect(posting).toMatchObject({ status: "delegating", phase: "posting" });
    expect(posting?.next_try_at).toBeLessThanOrEqual(Date.now());

    await instance.deferTopfiConnectionForTest();
    const pendingPost = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiConnectionWaitingForTest()).toBe(true));

    expect(await instance.setTopfiSecret({ origin: "https://topfi-next.example", apiKey: `new-api-${crypto.randomUUID()}`,
      widgetKey: `new-widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await instance.resumeTopfiConnectionForTest();
    await pendingPost;

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", phase: null, attempts: 0 });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { reason: "origin_changed" } });
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(0);
    expect(await instance.getStageHolder()).toBeNull();
  });

  it("does not dispatch a Topfi request after the channel is suspended while a connection is queued", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-suspend-connection-race";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest(occurredAt);

    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: job({ event_id: eventId }) }]);
    await instance.deferTopfiConnectionForTest();
    const pendingPost = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiConnectionWaitingForTest()).toBe(true));

    await instance.setSuspended(true, null, testActor);
    await instance.resumeTopfiConnectionForTest();
    await pendingPost;

    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(0);
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "failed", deadline_at: null });
    expect(await instance.getStageHolder()).toBeNull();
  });

  it("falls back without sending when delegation is disabled after readiness", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-disabled-before-first-post";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest(occurredAt);

    const disabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }));
    expect(disabled.status).toBe(200);
    await instance.processTopfiForTest();

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", phase: null, attempts: 0 });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { state: "local", reason: "disabled" } });
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(0);
    expect(await instance.getStageHolder()).toBeNull();
  });

  it("disables legacy Topfi opt-in during migration eleven and keeps stored credentials", async () => {
    const channel = channelId();
    const instance = env.CHANNEL.getByName(channel) as unknown as TopfiTestChannel;
    await trackTopfiChannel(instance);
    await instance.activate(channel);
    const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: "legacy-api-key",
      widgetKey: "legacy-widget-key" }, testActor)).toMatchObject({ ok: true });
    const enabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    expect(enabled.status).toBe(200);
    await instance.prepareSchema10ForTest();

    await instance.runMigrationsForTest(false);

    const settings = await instance.fetch(new Request("https://channel.internal/topfi"));
    expect(await settings.json()).toMatchObject({ enabled: false });
    expect((await instance.topfiStatus()).body).toMatchObject({ configured: true, enabled: false });
  });

  it.each(["unsupported_type", "stale", "not_eligible"] as const)(
    "retains the %s rejection reason through an after-job wait fallback", async (reason) => {
      const { channel, instance } = await configuredTopfi();
      const eventId = `topfi-after-job-${reason}`;
      const occurredAt = Date.now();
      await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
        { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
      await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } }]);
      await instance.processTopfiForTest(occurredAt);
      await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 422,
        headers: { "content-type": "application/problem+json" }, body: { reason, fallback: "after_job",
          current_job_id: "job_current1", latest_end_at: new Date(Date.now() + 5_000).toISOString(), retry_after_s: 2
        } }]);
      await instance.processTopfiForTest();

      const waiting = await instance.eventByMessageIdForTest(eventId);
      expect(waiting).toMatchObject({ status: "delegating", phase: "wait_job" });
      const deadlineAt = waiting?.deadline_at as number;
      await instance.advanceDueTransitionsForTest(deadlineAt);

      const event = await instance.eventByMessageIdForTest(eventId);
      expect(event).toMatchObject({ status: "queued" });
      expect(JSON.parse(event?.plan as string).topfi).toMatchObject({ local: reason, last_reason: reason });
      expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { state: "local", reason } });
    }
  );

  it("strips internal subscription enrichment before sending the EventSub payload to Topfi", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-original-eventsub-payload";
    await instance.setFetchFixturesForTest([readyStatus, { path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: job({ event_id: eventId }) }]);
    await instance.ingest("channel.cheer", "1", eventId, Date.now(), {
      ...fixtureFor("channel.cheer"), broadcaster_user_id: channel,
      alertwerk_sub: { upgrade: true }, alertwerk_sub_notice: { kind: "sub", is_prime: true }
    });

    await instance.processTopfiForTest();
    await instance.processTopfiForTest();

    const post = (await instance.fetchCallsForTest()).find((call) => call.method === "POST");
    expect(post).toBeDefined();
    const envelope = JSON.parse(post!.body) as { event: Record<string, unknown> };
    expect(envelope.event).toMatchObject({ broadcaster_user_id: channel });
    expect(envelope.event).not.toHaveProperty("alertwerk_sub");
    expect(envelope.event).not.toHaveProperty("alertwerk_sub_notice");
  });

  it("allocates a shared arrival sequence before an ordinary event follows a Topfi test", async () => {
    const { channel, instance } = await configuredTopfi();
    const test = await instance.queueTopfiTest(false);
    const ordinaryMessageId = "ordinary-event-after-topfi-test";

    expect(test.ok).toBe(true);
    await expect(instance.ingest("channel.subscribe", "1", ordinaryMessageId, Date.now(),
      { ...fixtureFor("channel.subscribe", { broadcasterId: channel, actorId: "72" }),
        broadcaster_user_id: channel })).resolves.toBe("accepted");

    const testRow = await instance.eventByMessageIdForTest(test.eventId!);
    const ordinaryRow = await instance.eventByMessageIdForTest(ordinaryMessageId);
    expect(testRow?.seq).toEqual(expect.any(Number));
    expect(testRow).toMatchObject({ user_login: "mara", user_name: "Mara" });
    expect(ordinaryRow?.seq).toEqual(expect.any(Number));
    expect(ordinaryRow?.seq).toBeGreaterThan(testRow?.seq as number);
  });

  it("uses a distinct persisted actor for each dedicated Topfi test", async () => {
    const { instance } = await configuredTopfi();
    const first = await instance.queueTopfiTest(false);
    const second = await instance.queueTopfiTest(false);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);

    const firstRow = await instance.eventByMessageIdForTest(first.eventId!);
    const secondRow = await instance.eventByMessageIdForTest(second.eventId!);
    const firstActorId = firstRow?.user_id;
    const secondActorId = secondRow?.user_id;
    expect(firstActorId).toBe(JSON.parse(firstRow?.payload as string).user_id);
    expect(secondActorId).toBe(JSON.parse(secondRow?.payload as string).user_id);
    expect(firstActorId).not.toBe(secondActorId);
  });

  it("keeps webhook ingestion network-free and makes one persisted Topfi step per alarm tick", async () => {
    const channel = channelId();
    const instance = env.CHANNEL.getByName(channel) as unknown as {
      activate(id: string): Promise<boolean>;
      fetch(request: Request): Promise<Response>;
      setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
      setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
        { overlay_url: string; api_url: string; api_key: string } | { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
      setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
        headers?: Record<string, string>; text?: string; delayMs?: number }>): Promise<void>;
      fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string;
        redirect?: RequestRedirect; topfiApiKeyMatchesSecret?: boolean }>>;
      ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>): Promise<string>;
      processTopfiForTest(now?: number): Promise<void>;
      getAlarmForTest(): Promise<number | null>;
      eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
    };
    await trackTopfiChannel(instance);
    await instance.activate(channel);
    const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
    const apiKey = `api-${crypto.randomUUID()}`;
    const widgetKey = `widget-${crypto.randomUUID()}`;
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey, widgetKey }, testActor)).toMatchObject({ ok: true });
    const enabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    expect(enabled.status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Topfi test", enabled: true, priority: 1,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);
    const eventId = "topfi-alarm-event";
    const now = Date.now();
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: { ready: true, reason: null, busy: false, current_job: null,
        budget: { available: true } } },
      { path: "/api/v1/events", status: 503, headers: { "content-type": "text/html" },
        text: "gateway failure" }
    ]);
    await instance.ingest("channel.subscribe", "1", eventId, now,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    expect(await instance.fetchCallsForTest()).toHaveLength(0);

    await instance.processTopfiForTest();
    const afterStatus = await instance.eventByMessageIdForTest(eventId);
    expect(afterStatus).toMatchObject({ status: "delegating", phase: "posting", attempts: 0 });
    expect(await instance.fetchCallsForTest()).toHaveLength(1);
    expect(afterStatus?.next_try_at).toEqual(expect.any(Number));

    const held = await holdFetchRequest(instance, "/api/v1/events");
    const postTick = instance.processTopfiForTest();
    await held.reached();
    const callsBeforeResponse = await instance.fetchCallsForTest();
    expect(callsBeforeResponse).toHaveLength(2);
    const duringPost = await instance.eventByMessageIdForTest(eventId);
    expect(duringPost).toMatchObject({ status: "delegating", phase: "posting", attempts: 1 });
    await held.release();
    await postTick;
    const afterPost = await instance.eventByMessageIdForTest(eventId);
    expect(afterPost).toMatchObject({ status: "delegating", phase: "retry", attempts: 1 });
    const firstPost = callsBeforeResponse[1]!;
    expect(firstPost.headers["x-api-key"]).toBe("[redacted]");
    expect(firstPost).toMatchObject({ url: "https://topfi.example/api/v1/events", method: "POST",
      redirect: "manual", topfiApiKeyMatchesSecret: true });
    const retryAt = afterPost?.next_try_at;
    expect(retryAt).toEqual(expect.any(Number));

    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: job({ event_id: eventId }) }]);
    await instance.processTopfiForTest(retryAt as number);
    const retryCalls = await instance.fetchCallsForTest();
    expect(retryCalls).toHaveLength(1);
    expect(retryCalls[0]).toMatchObject({ method: "POST", body: firstPost.body });
    expect(JSON.parse(retryCalls[0]!.body)).toMatchObject({ id: eventId, type: "channel.subscribe" });
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegated", attempts: 2 });
    expect(await instance.getAlarmForTest()).toBeNull();
  });

  it("retries the same event after an after_busy release when retopfi is selected", async () => {
    vi.useFakeTimers();
    const channel = channelId();
    const instance = env.CHANNEL.getByName(channel) as unknown as {
      activate(id: string): Promise<boolean>;
      fetch(request: Request): Promise<Response>;
      setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
      setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
        { overlay_url: string; api_url: string; api_key: string } | { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
      setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
        headers?: Record<string, string> }>): Promise<void>;
      fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string }>>;
      ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>): Promise<string>;
      processTopfiForTest(now?: number): Promise<void>;
      deleteAlarmForTest(): Promise<void>;
      advanceDueTransitionsForTest(now: number): Promise<void>;
      eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
    };
    await trackTopfiChannel(instance);
    await instance.activate(channel);
    const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `api-${crypto.randomUUID()}`,
      widgetKey: `widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    const enabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    expect(enabled.status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Topfi busy retry", enabled: true, priority: 1,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "retopfi" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const eventId = "busy-release-event";
    const firstAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "busy", busy: true, current_job: { id: "job_current1",
        latest_end_at: new Date(firstAt + 5_000).toISOString() }, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, firstAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "wait_job",
      attempts: 0 });
    expect(await instance.fetchCallsForTest()).toHaveLength(1);

    await instance.advanceDueTransitionsForTest(firstAt + 6_000);
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "retry",
      attempts: 0 });
    expect(await instance.fetchCallsForTest()).toHaveLength(1);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: job({ event_id: eventId }) }]);
    await instance.processTopfiForTest(firstAt + 7_000);
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegated", attempts: 1 });
    const calls = await instance.fetchCallsForTest();
    expect(calls.map((call) => call.url)).toEqual(["https://topfi.example/api/v1/events"]);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ id: eventId, type: "channel.subscribe" });
  });

  it("checks the status before sending a cheer and records the expected unsupported-type fallback", async () => {
    const channel = channelId();
    const instance = env.CHANNEL.getByName(channel) as unknown as {
      activate(id: string): Promise<boolean>;
      fetch(request: Request): Promise<Response>;
      setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
      setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
        { overlay_url: string; api_url: string; api_key: string } | { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
      setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
        headers?: Record<string, string> }>): Promise<void>;
      fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string }>>;
      ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>): Promise<string>;
      processTopfiForTest(now?: number): Promise<void>;
      eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
    };
    await trackTopfiChannel(instance);
    await instance.activate(channel);
    const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `api-${crypto.randomUUID()}`,
      widgetKey: `widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    const enabled = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    expect(enabled.status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "channel.cheer", name: "Topfi cheer", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);
    const eventId = "cheer-unsupported-event";
    const now = Date.now();
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
        body: { reason: "unsupported_type", fallback: "allowed" } }
    ]);
    await instance.ingest("channel.cheer", "1", eventId, now,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();

    const calls = await instance.fetchCallsForTest();
    expect(calls.map((call) => call.url)).toEqual(["https://topfi.example/api/v1/status",
      "https://topfi.example/api/v1/events"]);
    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", attempts: 1, next_try_at: null });
    expect(JSON.parse(event?.plan as string)).toMatchObject({ topfi: { local: "unsupported_type" } });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: {
      state: "local", reason: "unsupported_type", fallback: true
    } });
  });

  it("falls back locally for a cheer when the status probe answers 503 without sending a POST", async () => {
    const channel = channelId();
    const instance = env.CHANNEL.getByName(channel) as unknown as {
      activate(id: string): Promise<boolean>;
      fetch(request: Request): Promise<Response>;
      setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
      setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
        { overlay_url: string; api_url: string; api_key: string } | { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
      setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; text?: string;
        headers?: Record<string, string> }>): Promise<void>;
      fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string }>>;
      ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>): Promise<string>;
      processTopfiForTest(now?: number): Promise<void>;
      eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
    };
    await trackTopfiChannel(instance);
    await instance.activate(channel);
    const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `api-${crypto.randomUUID()}`,
      widgetKey: `widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "channel.cheer", name: "Topfi cheer status fallback", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const eventId = "cheer-status-503";
    const now = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", status: 503,
      headers: { "content-type": "text/html" }, text: "unavailable" }]);
    await instance.ingest("channel.cheer", "1", eventId, now,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.processTopfiForTest();

    expect(await instance.fetchCallsForTest()).toMatchObject([{ url: "https://topfi.example/api/v1/status", method: "GET" }]);
    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", next_try_at: null });
    expect(JSON.parse(event?.plan as string)).toMatchObject({ topfi: { local: "status_unclear" } });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: {
      state: "local", reason: "status_unclear", fallback: true
    } });
  });

  it("falls back locally for a cheer when Topfi is not ready without sending a POST", async () => {
    const channel = channelId();
    const instance = env.CHANNEL.getByName(channel) as unknown as {
      activate(id: string): Promise<boolean>;
      fetch(request: Request): Promise<Response>;
      setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
      setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
        { overlay_url: string; api_url: string; api_key: string } | { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
      setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; text?: string; body?: unknown;
        headers?: Record<string, string> }>): Promise<void>;
      fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string }>>;
      ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>): Promise<string>;
      processTopfiForTest(now?: number): Promise<void>;
      eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
    };
    await trackTopfiChannel(instance);
    await instance.activate(channel);
    const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `api-${crypto.randomUUID()}`,
      widgetKey: `widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "channel.cheer", name: "Topfi cheer status fallback", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const eventId = "cheer-status-not-ready";
    const now = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "no_widget", busy: false, current_job: null, budget: { available: false }
    } }]);
    await instance.ingest("channel.cheer", "1", eventId, now,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.processTopfiForTest();

    expect(await instance.fetchCallsForTest()).toMatchObject([{ url: "https://topfi.example/api/v1/status", method: "GET" }]);
    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", next_try_at: null });
    expect(JSON.parse(event?.plan as string)).toMatchObject({ topfi: { local: "no_widget" } });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: {
      state: "local", reason: "no_widget", fallback: true
    } });
  });

  it("falls back locally after an unclear status probe without sending a POST", async () => {
    const channel = channelId();
    const instance = env.CHANNEL.getByName(channel) as unknown as {
      activate(id: string): Promise<boolean>;
      fetch(request: Request): Promise<Response>;
      setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
      setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
        { overlay_url: string; api_url: string; api_key: string } | { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
      setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; text?: string;
        headers?: Record<string, string> }>): Promise<void>;
      fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string }>>;
      ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>): Promise<string>;
      processTopfiForTest(now?: number): Promise<void>;
      eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
    };
    await trackTopfiChannel(instance);
    await instance.activate(channel);
    const tokenKey = base64(crypto.getRandomValues(new Uint8Array(32)));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${tokenKey}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `api-${crypto.randomUUID()}`,
      widgetKey: `widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Topfi status fallback", enabled: true, priority: 1,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const eventId = "status-failure-event";
    const now = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", status: 502,
      headers: { "content-type": "text/html" }, text: "gateway failure" }]);
    await instance.ingest("channel.subscribe", "1", eventId, now,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest();

    expect(await instance.fetchCallsForTest()).toMatchObject([{ url: "https://topfi.example/api/v1/status", method: "GET" }]);
    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", next_try_at: null });
    expect(JSON.parse(event?.plan as string)).toMatchObject({ topfi: { local: "status_unclear" } });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: {
      state: "local", reason: "status_unclear", fallback: true
    } });
  });

  it.each(["channel.subscribe", "channel.cheer"] as const)(
    "sends the local fallback of a %s to an overlay that connected before the event", async (eventType) => {
      const { channel, instance } = await configuredTopfi(eventType);
      const overlay = await openOverlay(instance, channel);
      const eventId = `fallback-connected-overlay-${eventType}`;
      await instance.setFetchFixturesForTest([{ path: "/api/v1/status", status: 503,
        headers: { "content-type": "text/html" }, text: "unavailable" }, noAvatar]);
      await instance.ingest(eventType, "1", eventId, Date.now(),
        { ...fixtureFor(eventType), broadcaster_user_id: channel });
      await instance.processTopfiForTest();

      await vi.waitFor(() => expect(overlay.alerts()).toHaveLength(1));
      expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "playing", phase: "sent" });
      expect(JSON.parse((await instance.eventByMessageIdForTest(eventId))?.render as string))
        .toMatchObject({ topfi: { state: "fallback", reason: "status_unclear", fallback: true } });
      await finishFallback(instance, overlay, eventId);
      expect(await instance.getStageHolder()).toBeNull();
      expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(0);
    });

  it("keeps a queued event waiting while the stage is held and then sends its fallback to the connected overlay", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const holderId = "fallback-stage-holder";
    const waitingId = "fallback-stage-waiting";
    await delegateToTopfi(instance, channel, holderId);
    await instance.ingest("channel.subscribe", "1", waitingId, Date.now(), { ...fixtureFor("channel.subscribe",
      { actorId: uniqueTwitchId() }), broadcaster_user_id: channel });
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", status: 503,
      headers: { "content-type": "text/html" }, text: "unavailable" }, noAvatar, noAvatar]);
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(waitingId)).toMatchObject({ status: "queued", phase: null });
    expect(overlay.alerts()).toHaveLength(0);

    overlay.relay(holderId);
    await expectQueuedFallback(instance, holderId, "start_timeout");
    await playFallback(instance, overlay, holderId);
    await instance.processTopfiForTest();

    await vi.waitFor(() => expect(overlay.alerts()).toHaveLength(2));
    expect(await instance.eventByMessageIdForTest(waitingId)).toMatchObject({ status: "playing", phase: "sent" });
  });

  it("restores the original stage deadline when a status poll releases a busy job for retopfi", async () => {
    const { channel, instance } = await configuredTopfi("channel.subscribe", "retopfi");
    const eventId = "busy-poll-release-event";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "busy", busy: true,
      current_job: { id: "job_current1", latest_end_at: new Date(occurredAt + 30_000).toISOString() },
      budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(occurredAt + 1_000);

    const beforeRelease = await instance.eventByMessageIdForTest(eventId);
    expect(beforeRelease?.deadline_at).toBe(occurredAt + 30_000);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.processTopfiForTest(occurredAt + 3_000);

    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({
      status: "delegating", phase: "retry", deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS
    });
  });

  it("waits past the original event deadline until the reported job deadline", async () => {
    vi.useFakeTimers();
    const { channel, instance } = await configuredTopfi();
    const eventId = "busy-job-outlasts-event-hold";
    const occurredAt = Date.now() - TOPFI_MAX_AGE_MS + 1_500;
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
        body: { reason: "busy", fallback: "after_job", current_job_id: "job_outlast1",
          latest_end_at: new Date(occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS + 57_000).toISOString(), retry_after_s: 4 } }
    ]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    const processingAt = occurredAt + TOPFI_MAX_AGE_MS - 1_000;
    await instance.processTopfiForTest(processingAt);
    await instance.processTopfiForTest(processingAt);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "delegating", phase: "wait_job" });
    expect(event?.deadline_at).toBeGreaterThan(occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS);

    await instance.advanceDueTransitionsForTest(occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS + 100);

    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "wait_job" });
  });

  it("keeps waiting against a newly reported active job", async () => {
    vi.useFakeTimers();
    const { channel, instance } = await configuredTopfi();
    const eventId = "busy-job-changed-while-waiting";
    const occurredAt = Date.now();
    const firstJobEnd = occurredAt + 30_000;
    const nextJobEnd = occurredAt + 60_000;
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: false, reason: "busy", busy: true,
        current_job: { id: "job_first001", latest_end_at: new Date(firstJobEnd).toISOString() },
        budget: { available: true }
      } },
      { path: "/api/v1/status", body: {
        ready: false, reason: "busy", busy: true,
        current_job: { id: "job_second01", latest_end_at: new Date(nextJobEnd).toISOString() },
        budget: { available: true }
      } }
    ]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(occurredAt + 1);
    const firstWait = await instance.eventByMessageIdForTest(eventId);
    await instance.processTopfiForTest(Number(firstWait?.next_try_at) + 1);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "delegating", phase: "wait_job" });
    expect(JSON.parse(event?.plan as string).topfi).toMatchObject({ current_job_id: "job_second01" });
    expect(event?.deadline_at).toBeGreaterThan(firstJobEnd);
    expect(JSON.parse(event?.plan as string).topfi).not.toHaveProperty("local");
  });

  it("does not extend the stage hold when polling the same job again", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "busy-job-same-id-does-not-extend-hold";
    const occurredAt = Date.now();
    const reportedEnd = new Date(Date.now() + TOPFI_MAX_AGE_MS + TOPFI_MAX_JOB_MS).toISOString();
    const status = {
      ready: false, reason: "busy", busy: true,
      current_job: { id: "job_repeat01", latest_end_at: reportedEnd },
      budget: { available: true }
    };
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: status },
      { path: "/api/v1/status", body: status }
    ]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    const firstWait = await instance.eventByMessageIdForTest(eventId);
    expect(firstWait).toMatchObject({ status: "delegating", phase: "wait_job" });
    await instance.processTopfiForTest(Number(firstWait?.next_try_at) + 1);

    const secondWait = await instance.eventByMessageIdForTest(eventId);
    expect(secondWait).toMatchObject({ status: "delegating", phase: "wait_job" });
    expect(secondWait?.deadline_at).toBe(firstWait?.deadline_at);
  });

  it("starts the accepted-job hold from the POST response receipt time", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-response-receipt-deadline";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "posting" });

    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" },
      body: job({ event_id: eventId,
        latest_end_at: new Date(occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS).toISOString() }), delayMs: 100 }]);

    const requestStartedAt = Date.now();
    await instance.processTopfiForTest(requestStartedAt + 1);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "delegated" });
    const deadlineAt = JSON.parse(event?.plan as string).topfi.latest_end_at as number;
    expect(deadlineAt).toEqual(expect.any(Number));
    expect(deadlineAt).toBeGreaterThan(requestStartedAt + TOPFI_MAX_JOB_MS + 2_000);
  });

  it("keeps the original retry deadline while extending the possible-play bound for later POSTs", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-post-retry-hold";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([
      readyStatus,
      { path: "/api/v1/events", status: 503, headers: { "content-type": "text/html" }, text: "gateway failure" },
      { path: "/api/v1/events", status: 503, headers: { "content-type": "text/html" }, text: "gateway failure" }
    ]);
    await instance.ingest("channel.cheer", "1", eventId, occurredAt,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(occurredAt);
    await instance.processTopfiForTest(occurredAt + 1_000);

    const firstPost = await instance.eventByMessageIdForTest(eventId);
    const originalDeadline = occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS;
    const firstPossiblePlay = JSON.parse(firstPost?.plan as string).topfi.may_play_until as number;
    expect(firstPost).toMatchObject({ status: "delegating", phase: "retry", deadline_at: originalDeadline });

    const nextTry = firstPost?.next_try_at as number;
    await instance.processTopfiForTest(nextTry);

    const secondPost = await instance.eventByMessageIdForTest(eventId);
    const secondPossiblePlay = JSON.parse(secondPost?.plan as string).topfi.may_play_until as number;
    expect(secondPost).toMatchObject({ status: "delegating", phase: "retry", deadline_at: originalDeadline, attempts: 2 });
    expect(secondPossiblePlay).toBeGreaterThan(firstPossiblePlay);
    expect(await instance.fetchCallsForTest()).toHaveLength(3);
  });

  it("keeps the stage reserved to the possible job when credentials change during a POST", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-post-credential-race";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest(occurredAt);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" },
      body: job({ event_id: eventId, latest_end_at: new Date(occurredAt + 60_000).toISOString() }) }]);

    const held = await holdFetchRequest(instance, "/api/v1/events");
    const pendingPost = instance.processTopfiForTest();
    await held.reached();
    await instance.setActionEnvironmentForTest({ TOPFI_ALLOWED_ORIGINS: "https://topfi.example,https://topfi-next.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi-next.example", apiKey: `api-${crypto.randomUUID()}`,
      widgetKey: `widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await held.release();
    await pendingPost;

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", phase: null, deadline_at: occurredAt + 60_000, attempts: 1 });
    expect(JSON.parse(event?.plan as string).topfi).not.toHaveProperty("may_play_until");
    expect(await instance.getStageHolder()).toMatchObject({ deadline_at: event?.deadline_at });

    const queuedId = "topfi-post-race-queued";
    await instance.ingest("channel.subscribe", "1", queuedId, Date.now(),
      { ...fixtureFor("channel.subscribe", { actorId: uniqueTwitchId() }), broadcaster_user_id: channel });
    const callCount = (await instance.fetchCallsForTest()).length;
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(queuedId)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await instance.fetchCallsForTest()).toHaveLength(callCount);
  });

  it("keeps the full original stage reservation when credentials change during an unclear POST", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-post-unclear-credential-race";
    const occurredAt = Date.now();
    await instance.setActionEnvironmentForTest({ TOPFI_ALLOWED_ORIGINS: "https://topfi.example,https://topfi-next.example" });
    await instance.setFetchFixturesForTest([readyStatus, { path: "/api/v1/events", status: 503,
      headers: { "content-type": "text/html" }, text: "gateway failure" }]);
    await instance.ingest("channel.cheer", "1", eventId, occurredAt,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(occurredAt);

    const held = await holdFetchRequest(instance, "/api/v1/events");
    const pendingPost = instance.processTopfiForTest();
    await held.reached();
    expect(await instance.setTopfiSecret({ origin: "https://topfi-next.example", apiKey: `new-api-${crypto.randomUUID()}`,
      widgetKey: `new-widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await held.release();
    await pendingPost;
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "failed" }));

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS });
    expect(JSON.parse(event?.plan as string).topfi).toHaveProperty("may_play_until");
    expect(await instance.getStageHolder()).toMatchObject({ deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS });
  });

  it("keeps the full original stage reservation when delegation is disabled after an unclear POST", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-post-unclear-disabled";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([readyStatus, { path: "/api/v1/events", status: 503,
      headers: { "content-type": "text/html" }, text: "gateway failure", delayMs: 100 }]);
    await instance.ingest("channel.cheer", "1", eventId, occurredAt,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(occurredAt);

    const pendingPost = instance.processTopfiForTest(occurredAt);
    await vi.waitFor(async () => expect((await instance.fetchCallsForTest()).some((call) =>
      call.url.endsWith("/api/v1/events"))).toBe(true));
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }))).status).toBe(200);
    await pendingPost;

    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "delegating", phase: "retry" }));
    const retry = await instance.eventByMessageIdForTest(eventId);
    expect(retry).toMatchObject({ status: "delegating", phase: "retry" });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(retry?.next_try_at as number);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "failed" }));

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS });
    expect(JSON.parse(event?.plan as string).topfi).toHaveProperty("may_play_until");
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("keeps the full original stage reservation when the channel is suspended after an unclear POST", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-post-unclear-suspended";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([readyStatus, { path: "/api/v1/events", status: 503,
      headers: { "content-type": "text/html" }, text: "gateway failure" }]);
    await instance.ingest("channel.cheer", "1", eventId, occurredAt,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(occurredAt);
    await instance.deferTopfiPostResponseForTest();

    const pendingPost = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiPostResponseWaitingForTest()).toBe(true));
    await instance.setSuspended(true, null, testActor);
    await instance.resumeTopfiPostResponseForTest();
    await pendingPost;

    const retry = await instance.eventByMessageIdForTest(eventId);
    expect(retry).toMatchObject({ status: "delegating", phase: "retry",
      deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS });
    expect(JSON.parse(retry?.plan as string).topfi).toHaveProperty("may_play_until");
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest(retry?.next_try_at as number);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", phase: null,
      deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS });
    expect(JSON.parse(event?.plan as string).topfi).toHaveProperty("may_play_until");
    expect(await instance.getStageHolder()).toMatchObject({ deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS });
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("clears uncertain delivery after after_job before a disabled retopfi can fall back", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer", "retopfi");
    const eventId = "topfi-after-job-clears-uncertainty";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([readyStatus, { path: "/api/v1/events", status: 422,
      headers: { "content-type": "application/problem+json" },
      body: { reason: "busy", fallback: "after_job", current_job_id: "job_other001",
        latest_end_at: new Date(occurredAt + 20_000).toISOString(), retry_after_s: 2 } }]);
    await instance.ingest("channel.cheer", "1", eventId, occurredAt,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();

    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "delegating", phase: "wait_job" }));
    const waiting = await instance.eventByMessageIdForTest(eventId);
    expect(waiting).toMatchObject({ status: "delegating", phase: "wait_job" });
    expect(JSON.parse(waiting?.plan as string).topfi).not.toHaveProperty("may_play_until");
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false })
    }))).status).toBe(200);

    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.processTopfiForTest(waiting?.next_try_at as number);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "delegating", phase: "retry" }));
    await instance.processTopfiForTest();

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued", phase: null, deadline_at: null });
    expect(JSON.parse(event?.plan as string).topfi).toMatchObject({ local: "disabled" });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { state: "local", reason: "disabled" } });
  });

  it("releases the stage when credentials change after an attempt is recorded but before POST starts", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-pre-send-credential-race";
    const occurredAt = Date.now();
    await instance.setActionEnvironmentForTest({ TOPFI_ALLOWED_ORIGINS: "https://topfi.example,https://topfi-next.example" });
    await instance.ingest("channel.cheer", "1", eventId, occurredAt,
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.setFetchFixturesForTest([readyStatus]);
    await instance.processTopfiForTest(occurredAt);
    await instance.deferTopfiPostSendForTest();

    const pendingPost = instance.processTopfiForTest(occurredAt + 1_000);
    await vi.waitFor(async () => expect(await instance.topfiPostSendWaitingForTest()).toBe(true));
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({
      status: "delegating", phase: "posting", attempts: 1, deadline_at: expect.any(Number)
    });
    expect(await instance.setTopfiSecret({ origin: "https://topfi-next.example", apiKey: `new-api-${crypto.randomUUID()}`,
      widgetKey: `new-widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await instance.resumeTopfiPostSendForTest();
    await pendingPost;

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", phase: null, deadline_at: null, attempts: 0 });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { reason: "origin_changed" } });
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(0);
    expect(await instance.getStageHolder()).toBeNull();
  });

  it("rejects an in-flight status response after credentials change", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-status-credential-race";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "no_widget", busy: false, current_job: null, budget: { available: false }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe", { actorId: uniqueTwitchId() }), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();

    await instance.deferTopfiStatusResponseForTest();
    const pendingStatus = instance.processTopfiForTest(occurredAt);
    await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `new-api-${crypto.randomUUID()}`,
      widgetKey: `new-widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await instance.resumeTopfiStatusResponseForTest();
    await pendingStatus;

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", phase: null, deadline_at: null });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { reason: "origin_changed" } });
    expect(JSON.parse(event?.plan as string)).not.toHaveProperty("topfi.local");
    expect(await instance.fetchCallsForTest()).toHaveLength(1);
  });

  it("replaces a ready status cache with unavailable after an automatic probe fails", async () => {
    const { channel, instance } = await configuredTopfi();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    expect(await instance.requestTopfiCheck()).toMatchObject({ ok: true });
    await instance.processTopfiForTest();
    expect((await instance.topfiStatus()).body.last).toMatchObject({ ready: true });

    const secondId = "topfi-status-cache-unavailable";
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", status: 502,
      headers: { "content-type": "text/html" }, text: "gateway failure" }]);
    await instance.ingest("channel.subscribe", "1", secondId, Date.now(),
      { ...fixtureFor("channel.subscribe", { actorId: uniqueTwitchId() }), broadcaster_user_id: channel });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    await vi.waitFor(async () => expect((await instance.topfiStatus()).body.last?.reason).toBe("unavailable"));

    expect((await instance.topfiStatus()).body).toMatchObject({ ready: false, reason: "unavailable",
      last: { ready: false, reason: "unavailable", busy: false, budget: { available: false } } });
  });

  it("invalidates a cached readiness result when Topfi credentials are replaced", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-status-cache-credential-change";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 202, headers: { "content-type": "application/json" },
        body: job({ event_id: eventId, state: "done", sent_to_widget: false }) }
    ]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest(occurredAt);
    await instance.processTopfiForTest(occurredAt);
    expect((await instance.topfiStatus()).body.last).toMatchObject({ ready: true });

    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `replacement-${crypto.randomUUID()}`,
      widgetKey: `replacement-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });

    expect((await instance.topfiStatus()).body).toMatchObject({ ready: false, last: null });
  });

  it("clears the Cheer precheck reason when Topfi accepts the event", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-success-clears-rejection";
    await instance.setFetchFixturesForTest([readyStatus, { path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: job({ event_id: eventId }) }]);
    await instance.ingest("channel.cheer", "1", eventId, Date.now(),
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });

    await instance.processTopfiForTest();
    await instance.processTopfiForTest();

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "delegated", attempts: 1 });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { state: "delegated", status: 202 } });
    expect(JSON.parse(event?.render as string).topfi).not.toHaveProperty("reason");
  });

  it("preserves parallel FX results while applying the Topfi POST result after secret validation", async () => {
    const { channel, instance } = await configuredTopfi("channel.subscribe", "fallback",
      [{ type: "counter", counter: "parallel_fx", delta: 1 }]);
    const eventId = "topfi-post-fx-race";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest(occurredAt);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: job({ event_id: eventId }) }]);
    await instance.deferTopfiPostSecretReadForTest();

    const postStep = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiPostSecretReadWaitingForTest()).toBe(true));
    await instance.runFxForTest();
    await instance.resumeTopfiPostSecretReadForTest();
    await postStep;

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "delegated" });
    expect(JSON.parse(event?.plan as string).actions.find((action: { type?: string }) => action.type === "counter"))
      .toMatchObject({ state: "done" });
    expect(JSON.parse(event?.render as string).fx).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "counter", state: "done" })
    ]));
  });

  it("records origin_changed without local playback when an expired busy wait has a changed origin", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "busy-origin-change-event";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "busy", busy: true,
      current_job: { id: "job_current1", latest_end_at: new Date(occurredAt + 2_000).toISOString() },
      budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, occurredAt,
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest(occurredAt);
    await instance.setActionEnvironmentForTest({ TOPFI_ALLOWED_ORIGINS: "https://topfi.example,https://topfi-next.example" });
    expect(await instance.setTopfiSecret({ origin: "https://topfi-next.example", apiKey: `api-${crypto.randomUUID()}`,
      widgetKey: `widget-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });

    await instance.advanceDueTransitionsForTest(occurredAt + 3_000);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "failed", phase: null });
    expect(JSON.parse(event?.render as string)).toMatchObject({ topfi: { reason: "origin_changed" } });
    expect(JSON.parse(event?.plan as string)).not.toHaveProperty("topfi.local");
  });

  it("retains both partial Topfi settings writes that overlap during secret validation", async () => {
    const { instance } = await configuredTopfi();
    const patch = (value: Record<string, unknown>) => instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(value)
    }));
    const [xUpdate, subtitlesUpdate] = await Promise.all([
      patch({ embed: { x: 400 } }), patch({ embed: { subtitles: false } })
    ]);
    expect(xUpdate.status).toBe(200);
    expect(subtitlesUpdate.status).toBe(200);
    const current = await instance.fetch(new Request("https://channel.internal/topfi"));
    expect(await current.json()).toMatchObject({ embed: { x: 400, subtitles: false } });
  });

  it("reschedules the alarm after a Topfi settings write", async () => {
    const { instance } = await configuredTopfi();
    await instance.suppressAlarmsForTest(false);
    await instance.deleteAlarmForTest();
    const updated = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ embed: { x: 500 } })
    }));
    expect(updated.status).toBe(200);
    expect(await instance.getAlarmForTest()).not.toBeNull();
  });

  it("reschedules the alarm after Topfi credentials change", async () => {
    const { instance } = await configuredTopfi();
    await instance.suppressAlarmsForTest(false);
    await instance.deleteAlarmForTest();
    expect(await instance.setTopfiSecret({ origin: "https://topfi.example", apiKey: `updated-${crypto.randomUUID()}`,
      widgetKey: `updated-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    expect(await instance.getAlarmForTest()).not.toBeNull();
  });

  it("does not reserve a later Topfi event ahead of the ordered queue head", async () => {
    const { channel, instance } = await configuredTopfi("channel.subscribe", "fallback", [], false);
    const localHead = await instance.insertFixtureEvents({ count: 1, status: "queued", priority: 1,
      receivedAt: Date.now() - 10 });
    const eventId = "topfi-behind-local-event";
    await instance.ingest("channel.subscribe", "1", eventId, Date.now(),
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    expect(await instance.getAlarmForTest()).toBeGreaterThan(Date.now() + 1_000);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);

    await instance.processTopfiForTest();

    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "queued", phase: null });
    expect(await instance.fetchCallsForTest()).toHaveLength(0);
    expect(localHead).toBeDefined();
  });

  it("returns Topfi fallback diagnostics in the event detail action", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const eventId = "topfi-detail-diagnostic";
    await instance.setFetchFixturesForTest([readyStatus, { path: "/api/v1/events", status: 422,
      headers: { "content-type": "application/problem+json" },
      body: { reason: "unsupported_type", fallback: "allowed" } }]);
    await instance.ingest("channel.cheer", "1", eventId, Date.now(),
      { ...fixtureFor("channel.cheer"), broadcaster_user_id: channel });
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();
    const event = await instance.eventByMessageIdForTest(eventId);
    const detail = await instance.fetch(new Request(`https://channel.internal/events/${String(event?.seq)}`));
    expect(await detail.json()).toMatchObject({ actions: expect.arrayContaining([expect.objectContaining({ type: "topfi",
      reason: "unsupported_type", fallback: true })]) });
  });

  it("records the current HTTP status after a retry is allowed to fall back", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-fallback-current-status";
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 503, headers: { "content-type": "text/html" }, text: "gateway failure" }
    ]);
    await instance.ingest("channel.subscribe", "1", eventId, Date.now(),
      { ...fixtureFor("channel.subscribe"), broadcaster_user_id: channel });
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();
    const retry = await instance.eventByMessageIdForTest(eventId);
    expect(JSON.parse(retry?.render as string).topfi).toMatchObject({ status: 503 });

    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 422,
      headers: { "content-type": "application/problem+json" },
      body: { reason: "unsupported_type", fallback: "allowed" } }]);
    await instance.processTopfiForTest(Number(retry?.next_try_at) + 1);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "queued" });
    expect(JSON.parse(event?.render as string).topfi).toMatchObject({
      state: "local", status: 422, reason: "unsupported_type", fallback: true
    });
  });
});

const discardJobId = "job_discarded1";
/** Answers the avatar lookup of a rendered alert; without it the request would reach the real Twitch API. */
const noAvatar = { path: "/helix/users", body: { data: [] } };

const readyStatus = { path: "/api/v1/status", body: {
  ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
} };

function jobResponse(eventId: string, overrides: Record<string, unknown> = {}, status = 202) {
  return { path: "/api/v1/events", status, headers: { "content-type": "application/json" },
    body: job({ id: discardJobId, event_id: eventId, sent_to_widget: false, ...overrides }) };
}

async function openOverlay(instance: TopfiTestChannel, channel: string) {
  const { overlay: generation } = await instance.getLinkGenerations();
  const token = await signLink((env as unknown as { LINK_KEY: string }).LINK_KEY, channel, "o", generation);
  const response = await instance.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
    headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
  }));
  expect(response.status).toBe(101);
  const socket = (response as Response & { webSocket: WebSocket }).webSocket;
  const messages: Array<Record<string, unknown>> = [];
  socket.accept();
  topfiTestSockets.add(socket);
  socket.addEventListener("message", (message) => {
    messages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
  });
  const hello = async (): Promise<void> => {
    const before = await instance.ownerHelloAtForTest("overlay") ?? 0;
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(before));
  };
  await hello();
  return { socket, hello, received: (type: string) => messages.filter((message) => message.t === type),
    types: () => messages.map((message) => message.t),
    alerts: () => messages.filter((message) => message.t === "alert"),
    relay: (eventId: string, overrides: Record<string, unknown> = {}) => socket.send(JSON.stringify({ t: "topfi_msg",
      type: "discarded", event_id: eventId, job_id: discardJobId, reason: "start_timeout", sent_to_widget: false,
      ...overrides })) };
}

type TestOverlay = Awaited<ReturnType<typeof openOverlay>>;

/** Ingests one subscription event and stops right before its POST to Topfi. */
async function prepareTopfiPost(instance: TopfiTestChannel, channel: string, eventId: string,
  event: Record<string, unknown> = {}, eventType: "channel.subscribe" | "channel.subscription.message" = "channel.subscribe") {
  await instance.setFetchFixturesForTest([readyStatus]);
  await instance.ingest(eventType, "1", eventId, Date.now(),
    { ...fixtureFor(eventType, { actorId: uniqueTwitchId() }), broadcaster_user_id: channel, ...event });
  await instance.processTopfiForTest();
  expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "posting" });
}

async function delegateToTopfi(instance: TopfiTestChannel, channel: string, eventId: string,
  event?: Record<string, unknown>, eventType?: "channel.subscribe" | "channel.subscription.message") {
  await prepareTopfiPost(instance, channel, eventId, event, eventType);
  await instance.setFetchFixturesForTest([jobResponse(eventId)]);
  await instance.processTopfiForTest();
  expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegated",
    deadline_at: expect.any(Number) });
}

async function expectQueuedFallback(instance: TopfiTestChannel, eventId: string, reason: string) {
  await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
    .toMatchObject({ status: "queued", phase: null, deadline_at: null, next_try_at: null }));
  const event = await instance.eventByMessageIdForTest(eventId);
  const topfi = JSON.parse(event?.plan as string).topfi;
  expect(topfi).toMatchObject({ local: reason, last_reason: reason, job_id: discardJobId });
  expect(topfi).not.toHaveProperty("may_play_until");
  expect(JSON.parse(event?.render as string).topfi).toMatchObject({ state: "local", reason, fallback: true });
  expect(await instance.getStageHolder()).toBeNull();
}

/** Plays the queued fallback to its end; the overlay must have received exactly this one alert. */
async function playFallback(instance: TopfiTestChannel, overlay: TestOverlay, eventId: string) {
  await instance.processTopfiForTest();
  await instance.processQueuedAlertForTest();
  const playing = await instance.eventByMessageIdForTest(eventId);
  expect(playing).toMatchObject({ status: "playing", phase: "sent" });
  await finishFallback(instance, overlay, eventId);
  return playing!;
}

async function finishFallback(instance: TopfiTestChannel, overlay: TestOverlay, eventId: string) {
  await vi.waitFor(() => expect(overlay.alerts()).toHaveLength(1));
  const alert = overlay.alerts()[0]!;
  overlay.socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
  overlay.socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
  await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
    .toMatchObject({ status: "done", deadline_at: null }));
}

async function expectNothingLeftToPlay(instance: TopfiTestChannel, overlay: TestOverlay, alerts: number) {
  await overlay.hello();
  await instance.processTopfiForTest();
  await instance.processQueuedAlertForTest();
  expect(overlay.alerts()).toHaveLength(alerts);
}

async function postCount(instance: TopfiTestChannel): Promise<number> {
  return (await instance.fetchCallsForTest()).filter((call) => call.url.endsWith("/api/v1/events")).length;
}

describe("Topfi discards before anything was audible", () => {
  it.each([[202, {}], [200, { duplicate: true }]] as const)(
    "plays the fallback once when the HTTP %i job is already discarded", async (status, extra) => {
      const { channel, instance } = await configuredTopfi();
      const overlay = await openOverlay(instance, channel);
      const eventId = `topfi-http-discard-${status}`;
      await prepareTopfiPost(instance, channel, eventId);
      await instance.setFetchFixturesForTest([jobResponse(eventId,
        { state: "discarded", discard_reason: "generation_failed", ...extra }, status)]);
      await instance.processTopfiForTest();

      await expectQueuedFallback(instance, eventId, "generation_failed");
      expect(await instance.topfiJob(eventId)).toMatchObject({ event: { job_id: discardJobId,
        latest_end_at: expect.any(Number) } });
      overlay.relay(eventId);
      await overlay.hello();
      await expectQueuedFallback(instance, eventId, "generation_failed");

      await instance.processTopfiForTest();
      await instance.processQueuedAlertForTest();
      overlay.relay(eventId);
      await overlay.hello();
      await finishFallback(instance, overlay, eventId);
      overlay.relay(eventId);
      await expectNothingLeftToPlay(instance, overlay, 1);
      expect(await postCount(instance)).toBe(1);

      const event = await instance.eventByMessageIdForTest(eventId);
      const detail = await instance.fetch(new Request(`https://channel.internal/events/${String(event?.seq)}`));
      expect(await detail.json()).toMatchObject({ event: { status: "done" }, actions: [expect.objectContaining({
        type: "topfi", state: "done", reason: "generation_failed", fallback: true, http_status: status })] });
    });

  it("wakes the scheduler and plays the fallback once when the widget reports the discard", async () => {
    const { channel, instance } = await configuredTopfi("channel.subscribe", "fallback", [], false);
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-relay-discard";
    await delegateToTopfi(instance, channel, eventId);
    const calls = (await instance.fetchCallsForTest()).length;

    overlay.relay(eventId);
    overlay.relay(eventId);
    await expectQueuedFallback(instance, eventId, "start_timeout");
    expect(await instance.fetchCallsForTest()).toHaveLength(calls);
    expect(overlay.alerts()).toHaveLength(0);
    await vi.waitFor(async () => expect(await instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now()));

    expect(await runDurableObjectAlarm(instance)).toBe(true);
    await finishFallback(instance, overlay, eventId);
    overlay.relay(eventId);
    await expectNothingLeftToPlay(instance, overlay, 1);
    expect(await postCount(instance)).toBe(1);
  });

  it.each([
    ["accepted", { state: "accepted" }, 202],
    ["discarded", { state: "discarded", discard_reason: "start_timeout", duplicate: true }, 200],
    ["unclear", {}, 503]
  ] as const)("plays the fallback once when the discard beats the %s POST response", async (_name, body, status) => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = `topfi-relay-before-${status}`;
    await prepareTopfiPost(instance, channel, eventId);
    await instance.setFetchFixturesForTest([jobResponse(eventId, body, status)]);
    await instance.deferTopfiPostResponseForTest();
    const pendingPost = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiPostResponseWaitingForTest()).toBe(true));

    overlay.relay(eventId);
    await expectQueuedFallback(instance, eventId, "start_timeout");
    await instance.resumeTopfiPostResponseForTest();
    await pendingPost;
    await expectQueuedFallback(instance, eventId, "start_timeout");

    await playFallback(instance, overlay, eventId);
    await expectNothingLeftToPlay(instance, overlay, 1);
    expect(await postCount(instance)).toBe(1);
  });

  it("plays the fallback when a discard buffered before the send matches the accepted job", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-buffered-discard";
    await prepareTopfiPost(instance, channel, eventId);
    await instance.setFetchFixturesForTest([jobResponse(eventId)]);
    await instance.deferTopfiPostSendForTest();
    const pendingPost = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiPostSendWaitingForTest()).toBe(true));
    overlay.relay(eventId);
    await overlay.hello();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "posting" });
    await instance.resumeTopfiPostSendForTest();
    await pendingPost;

    await expectQueuedFallback(instance, eventId, "start_timeout");
    await playFallback(instance, overlay, eventId);
    expect(await postCount(instance)).toBe(1);
  });

  it("stops the retries of an unclear POST once the widget reports the discard", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-unclear-then-discard";
    await prepareTopfiPost(instance, channel, eventId);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 503 }, jobResponse(eventId)]);
    await instance.processTopfiForTest();
    const retry = await instance.eventByMessageIdForTest(eventId);
    expect(retry).toMatchObject({ status: "delegating", phase: "retry" });

    overlay.relay(eventId);
    await expectQueuedFallback(instance, eventId, "start_timeout");
    await instance.processTopfiForTest(Number(retry?.next_try_at) + 1);
    await playFallback(instance, overlay, eventId);
    expect(await postCount(instance)).toBe(1);
  });

  it.each(["relay", "response"] as const)(
    "plays the fallback when credentials change before the %s reports the discard", async (source) => {
      const { channel, instance } = await configuredTopfi();
      const overlay = await openOverlay(instance, channel);
      const eventId = `topfi-origin-change-${source}`;
      await prepareTopfiPost(instance, channel, eventId);
      await instance.setFetchFixturesForTest([source === "relay" ? { path: "/api/v1/events", status: 503 }
        : jobResponse(eventId, { state: "discarded", discard_reason: "start_timeout" })]);
      await instance.deferTopfiPostResponseForTest();
      const pendingPost = instance.processTopfiForTest();
      await vi.waitFor(async () => expect(await instance.topfiPostResponseWaitingForTest()).toBe(true));
      expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=next-widget-key",
        api_url: "https://topfi.example", api_key: `api-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
      await instance.resumeTopfiPostResponseForTest();
      await pendingPost;
      if (source === "relay") {
        expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "failed",
          deadline_at: expect.any(Number) });
        overlay.relay(eventId);
      }

      await expectQueuedFallback(instance, eventId, "start_timeout");
      await playFallback(instance, overlay, eventId);
      expect(await postCount(instance)).toBe(1);
    });

  it("keeps the single fallback across object restarts and overlay reconnects", async () => {
    const { channel, instance: initial } = await configuredTopfi();
    // A restart breaks existing stubs and drops everything the object only held in memory.
    const restart = async (previous: TopfiTestChannel): Promise<TopfiTestChannel> => {
      await abortAllDurableObjects();
      topfiTestChannels.delete(previous);
      return topfiChannel(channel);
    };
    const first = await openOverlay(initial, channel);
    const eventId = "topfi-discard-restart";
    await delegateToTopfi(initial, channel, eventId);

    const beforeReport = await restart(initial);
    const second = await openOverlay(beforeReport, channel);
    second.relay(eventId);
    await expectQueuedFallback(beforeReport, eventId, "start_timeout");

    const afterReport = await restart(beforeReport);
    const third = await openOverlay(afterReport, channel);
    third.relay(eventId);
    await third.hello();
    await playFallback(afterReport, third, eventId);
    third.relay(eventId);
    await expectNothingLeftToPlay(afterReport, third, 1);
    expect([...first.alerts(), ...second.alerts()]).toHaveLength(0);
    expect(await postCount(afterReport)).toBe(0);
  });

  it.each([
    ["a discard after the send", { sent_to_widget: true }],
    ["done", { type: "done", reason: undefined, sent_to_widget: undefined }],
    ["a discard without sent_to_widget", { sent_to_widget: undefined }],
    ["a discard with a non-boolean sent_to_widget", { sent_to_widget: "false" }],
    ["a discard of another job", { job_id: "job_otherjob1" }]
  ] as Array<[string, Record<string, unknown>]>)("plays no fallback when the widget reports %s", async (_name, overrides) => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-no-fallback-relay";
    await delegateToTopfi(instance, channel, eventId);
    overlay.relay(eventId, overrides);
    const next = await openOverlay(instance, channel);
    await expectNothingLeftToPlay(instance, next, 0);

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "delegated" });
    expect(event?.deadline_at === null).toBe(overrides.type === "done");
    expect(JSON.parse(event?.plan as string).topfi).not.toHaveProperty("local");
    expect(overlay.alerts()).toHaveLength(0);
  });

  it.each([
    ["discarded after the send", { state: "discarded", sent_to_widget: true }, "delegated"],
    ["done", { state: "done", sent_to_widget: true }, "delegated"],
    ["discarded with a non-boolean sent_to_widget", { state: "discarded", sent_to_widget: "false" }, "delegating"]
  ])("plays no fallback when the HTTP job is %s", async (_name, body, status) => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-no-fallback-http";
    await prepareTopfiPost(instance, channel, eventId);
    await instance.setFetchFixturesForTest([jobResponse(eventId, body)]);
    await instance.processTopfiForTest();
    await expectNothingLeftToPlay(instance, overlay, 0);
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status });
  });

  it("plays no fallback when the job deadline passes without a report, even if one follows", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-silent-deadline";
    await delegateToTopfi(instance, channel, eventId);
    const event = await instance.eventByMessageIdForTest(eventId);
    await instance.advanceDueTransitionsForTest(event?.deadline_at as number);
    overlay.relay(eventId);
    await expectNothingLeftToPlay(instance, overlay, 0);
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegated", deadline_at: null });
  });

  it.each([
    ["an accepted job", "delegated", -1], ["an accepted job", "delegated", 0],
    ["an unclear POST", "delegating", -1], ["an unclear POST", "delegating", 0]
  ] as const)("accepts a discard of %s (%s) only before its deadline (%i ms)", async (_name, status, offset) => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = `topfi-discard-deadline-${status}`;
    if (status === "delegated") await delegateToTopfi(instance, channel, eventId);
    else {
      await prepareTopfiPost(instance, channel, eventId);
      await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 503 }]);
      await instance.processTopfiForTest();
    }
    const held = await instance.eventByMessageIdForTest(eventId);
    expect(held).toMatchObject({ status, deadline_at: expect.any(Number) });
    const deadlineAt = held?.deadline_at as number;
    const clock = vi.spyOn(Date, "now").mockReturnValue(deadlineAt + offset);
    try {
      await overlay.hello();
      overlay.relay(eventId);
      await overlay.hello();
      if (offset < 0) await expectQueuedFallback(instance, eventId, "start_timeout");
      else {
        expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status, deadline_at: deadlineAt });
        await instance.advanceDueTransitionsForTest(deadlineAt);
        expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({
          status: status === "delegated" ? "delegated" : "failed", deadline_at: null });
        await expectNothingLeftToPlay(instance, overlay, 0);
      }
    } finally { clock.mockRestore(); }
  });

  it.each([[1, "queued"], [0, "delegated"]] as const)(
    "measures a buffered discard by its receipt time (job deadline %i ms later)", async (offset, status) => {
      const { channel, instance } = await configuredTopfi();
      const overlay = await openOverlay(instance, channel);
      const eventId = `topfi-buffered-deadline-${offset}`;
      await prepareTopfiPost(instance, channel, eventId);
      const receivedAt = Date.now() + 1_000;
      const clock = vi.spyOn(Date, "now").mockReturnValue(receivedAt);
      try {
        await instance.setFetchFixturesForTest([jobResponse(eventId,
          { latest_end_at: new Date(receivedAt + offset).toISOString() })]);
        await instance.deferTopfiPostSendForTest();
        const pendingPost = instance.processTopfiForTest();
        await vi.waitFor(async () => expect(await instance.topfiPostSendWaitingForTest()).toBe(true));
        overlay.relay(eventId);
        await overlay.hello();
        clock.mockReturnValue(receivedAt + 500);
        await instance.resumeTopfiPostSendForTest();
        await pendingPost;
        expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status });
      } finally { clock.mockRestore(); }
    });

  it.each(["delegated", "failed"] as const)(
    "protects the fallback alert while a %s event still holds the stage", async (status) => {
      const { channel, instance } = await configuredTopfi();
      const overlay = await openOverlay(instance, channel);
      const request = (path: string, method: string, body?: unknown): Promise<Response> => instance.fetch(new Request(
        `https://channel.internal${path}`, { method, headers: { ...actorHeaders(), "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      const { alerts } = await (await request("/alerts", "GET")).json() as { alerts: Array<{ doc: unknown }> };
      const alert = await (await request("/alerts", "POST", { name: "Topfi Ersatz", doc: alerts[0]!.doc,
        expected_revision: 0 })).json() as { id: number; revision: number; record_id: string };
      const rule = (await instance.rulesForTest("alertwerk.sub")).find((item) => item.name === "Topfi regression")!;
      const useAlert = (id: number): Promise<void> => instance.setLegacyRuleActionsForTest(Number(rule.id), [],
        [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: id, after_busy: "fallback" }] }]);
      await useAlert(alert.id);
      const eventId = `topfi-alert-in-use-${status}`;
      await delegateToTopfi(instance, channel, eventId);
      await useAlert(1);
      if (status === "failed") await instance.setEventStatusForTest(eventId, "failed");
      const event = await instance.eventByMessageIdForTest(eventId);
      expect(event).toMatchObject({ status, deadline_at: expect.any(Number) });

      const remove = () => request(`/alerts/${alert.id}`, "DELETE",
        { expected_revision: alert.revision, expected_record_id: alert.record_id });
      const refused = await remove();
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: "in_use",
        used_by: [{ kind: "event", id: event?.seq, name: status }] });
      overlay.relay(eventId, { type: "done", reason: undefined, sent_to_widget: undefined });
      await vi.waitFor(async () => expect(await instance.getStageHolder()).toBeNull());
      expect((await remove()).status).toBe(204);
    });

  it("expires the fallback of an event that is older than the queue limit", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-discard-too-old";
    await delegateToTopfi(instance, channel, eventId);
    const event = await instance.eventByMessageIdForTest(eventId);
    overlay.relay(eventId);
    await expectQueuedFallback(instance, eventId, "start_timeout");
    await instance.processQueuedAlertForTest(Number(event?.received_at) + TOPFI_MAX_AGE_MS);

    const expired = await instance.eventByMessageIdForTest(eventId);
    expect(expired).toMatchObject({ status: "expired" });
    expect(JSON.parse(expired?.render as string)).toMatchObject({ reason: "queue_ttl", topfi: { reason: "start_timeout" } });
    await expectNothingLeftToPlay(instance, overlay, 0);
  });

  it("plays the fallback before later events and holds the stage against the next delegation", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-discard-order-first";
    const laterId = "topfi-discard-order-later";
    await delegateToTopfi(instance, channel, eventId);
    await instance.ingest("channel.subscribe", "1", laterId, Date.now(),
      { ...fixtureFor("channel.subscribe", { actorId: uniqueTwitchId() }), broadcaster_user_id: channel });
    overlay.relay(eventId);
    await expectQueuedFallback(instance, eventId, "start_timeout");

    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(laterId)).toMatchObject({ status: "queued", attempts: 0 });
    await instance.processQueuedAlertForTest();
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "playing", phase: "sent" });
    expect(await instance.eventByMessageIdForTest(laterId)).toMatchObject({ status: "queued", attempts: 0 });
    await finishFallback(instance, overlay, eventId);

    await instance.setFetchFixturesForTest([readyStatus]);
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(laterId)).toMatchObject({ status: "delegating", phase: "posting" });
  });

  it("plays a content_check fallback like any other and keeps blocked terms out of the speech", async () => {
    const { channel, instance } = await configuredTopfi("channel.subscription.message");
    const overlay = await openOverlay(instance, channel);
    const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as {
      alerts: Array<{ id: number; doc: { tts: Record<string, unknown> } }> };
    const doc = alerts.alerts.find((alert) => alert.id === 1)!.doc;
    await instance.setAlertDocRawForTest(1, JSON.stringify({ ...doc,
      tts: { ...doc.tts, enabled: true, read_user_text: true } }));
    await instance.setBlockTermsForTest(["sperrwort"]);
    const eventId = "topfi-discard-content-check";
    const message = { ...fixtureFor("channel.subscription.message").message as Record<string, unknown>,
      text: "Das sperrwort steht hier" };
    await delegateToTopfi(instance, channel, eventId, { message }, "channel.subscription.message");
    overlay.relay(eventId, { reason: "content_check" });
    await expectQueuedFallback(instance, eventId, "content_check");
    await playFallback(instance, overlay, eventId);

    const render = JSON.parse((await instance.eventByMessageIdForTest(eventId))?.render as string);
    expect(render).toMatchObject({ ai_origin: "template", tts_text: expect.any(String),
      topfi: { reason: "content_check", fallback: true } });
    expect(render.tts_text).not.toContain("sperrwort");
  });

  it("renders the fallback of a discarded anonymous cheer neutrally", async () => {
    const { channel, instance } = await configuredTopfi("channel.cheer");
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-discard-anonymous";
    await instance.setFetchFixturesForTest([readyStatus, jobResponse(eventId,
      { state: "discarded", discard_reason: "content_check" })]);
    await instance.ingest("channel.cheer", "1", eventId, Date.now(), { ...fixtureFor("channel.cheer"),
      broadcaster_user_id: channel, is_anonymous: true, user_id: null, user_login: null, user_name: null });
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();
    await expectQueuedFallback(instance, eventId, "content_check");
    await playFallback(instance, overlay, eventId);
    expect(JSON.parse((await instance.eventByMessageIdForTest(eventId))?.render as string))
      .toMatchObject({ ai_origin: "neutral", tts_text: null });
  });

  it("repeats neither side effects nor the subscription merge, and replays only the overlay", async () => {
    const { channel, instance } = await configuredTopfi("channel.subscribe", "fallback",
      [{ type: "counter", counter: "discard_fx", delta: 1 }]);
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-discard-effects";
    const actorId = uniqueTwitchId();
    await delegateToTopfi(instance, channel, eventId, { user_id: actorId });
    await instance.runFxForTest();
    const counter = async () => (await instance.listCounters()).find((item) => item.name === "discard_fx")?.value;
    expect(await counter()).toBe(1);

    overlay.relay(eventId);
    await expectQueuedFallback(instance, eventId, "start_timeout");
    await instance.ingest("channel.subscription.message", "1", "topfi-discard-merged", Date.now(),
      { ...fixtureFor("channel.subscription.message", { actorId }), broadcaster_user_id: channel });
    expect(await instance.eventByMessageIdForTest("topfi-discard-merged")).toMatchObject({ status: "ignored" });
    await instance.runFxForTest();
    const played = await playFallback(instance, overlay, eventId);
    await instance.runFxForTest();
    expect(await counter()).toBe(1);

    const replay = await instance.fetch(new Request(`https://channel.internal/events/${String(played.seq)}/replay`,
      { method: "POST" }));
    expect(replay.status).toBe(202);
    await instance.processTopfiForTest();
    await instance.processQueuedAlertForTest();
    await vi.waitFor(() => expect(overlay.alerts()).toHaveLength(2));
    await instance.runFxForTest();
    expect(await counter()).toBe(1);
    expect(await postCount(instance)).toBe(1);
  });

  it("plays the fallback for the dashboard's Topfi test", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    await instance.setFetchFixturesForTest([readyStatus]);
    const { eventId } = await instance.queueTopfiTest(true);
    await instance.processTopfiForTest();
    await instance.setFetchFixturesForTest([jobResponse(eventId!)]);
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId!)).toMatchObject({ status: "delegated", is_test: 1 });
    overlay.relay(eventId!);
    await expectQueuedFallback(instance, eventId!, "start_timeout");
    await playFallback(instance, overlay, eventId!);
  });
});

describe("Last delegation in the Topfi status", () => {
  const lastDelegation = async (instance: TopfiTestChannel) => (await instance.topfiStatus()).body.last_delegation;
  const topfiPlan = async (instance: TopfiTestChannel, eventId: string) =>
    JSON.parse((await instance.eventByMessageIdForTest(eventId))?.plan as string).topfi as Record<string, unknown>;
  const widgetDone = { type: "done", reason: undefined, sent_to_widget: undefined };

  it("reports played after an HTTP done", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-last-http-done";
    await prepareTopfiPost(instance, channel, eventId);
    await instance.setFetchFixturesForTest([jobResponse(eventId, { state: "done", sent_to_widget: true })]);
    await instance.processTopfiForTest();

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "delegated", deadline_at: null });
    expect(await lastDelegation(instance)).toEqual({ seq: event?.seq, at: event?.received_at,
      type: "channel.subscribe", outcome: "played" });
  });

  it("reports played after a WebSocket done", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-last-relay-done";
    await delegateToTopfi(instance, channel, eventId);
    expect(await lastDelegation(instance)).toMatchObject({ outcome: "running" });

    overlay.relay(eventId, widgetDone);
    await vi.waitFor(async () => expect(await lastDelegation(instance)).toMatchObject({ outcome: "played" }));
  });

  it("reports an unconfirmed end after a silent deadline", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-last-silent";
    await delegateToTopfi(instance, channel, eventId);
    const event = await instance.eventByMessageIdForTest(eventId);
    await instance.advanceDueTransitionsForTest(event?.deadline_at as number);
    expect(await lastDelegation(instance)).toMatchObject({ seq: event?.seq, outcome: "unconfirmed" });

    overlay.relay(eventId, widgetDone);
    await overlay.hello();
    expect(await lastDelegation(instance)).toMatchObject({ seq: event?.seq, outcome: "unconfirmed" });
  });

  it("reports the newer discarded job with a fallback alert after an older success", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const olderId = "topfi-last-older-success";
    await prepareTopfiPost(instance, channel, olderId);
    await instance.setFetchFixturesForTest([jobResponse(olderId, { state: "done", sent_to_widget: true })]);
    await instance.processTopfiForTest();
    expect(await lastDelegation(instance)).toMatchObject({ outcome: "played" });

    const newerId = "topfi-last-newer-discard";
    await delegateToTopfi(instance, channel, newerId);
    overlay.relay(newerId);
    await expectQueuedFallback(instance, newerId, "start_timeout");
    await playFallback(instance, overlay, newerId);

    const newer = await instance.eventByMessageIdForTest(newerId);
    expect(newer).toMatchObject({ status: "done" });
    expect(await lastDelegation(instance)).toMatchObject({ seq: newer?.seq, outcome: "fallback" });
  });

  it("skips a newer reservation that never reached the network", async () => {
    const { channel, instance } = await configuredTopfi();
    const olderId = "topfi-last-sent";
    await prepareTopfiPost(instance, channel, olderId);
    await instance.setFetchFixturesForTest([jobResponse(olderId, { state: "done", sent_to_widget: true })]);
    await instance.processTopfiForTest();
    const older = await instance.eventByMessageIdForTest(olderId);

    const newerId = "topfi-last-reserved";
    await prepareTopfiPost(instance, channel, newerId);
    const posts = await postCount(instance);
    await instance.deferTopfiPostSendForTest();
    const pendingPost = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiPostSendWaitingForTest()).toBe(true));
    const reserved = await instance.eventByMessageIdForTest(newerId);
    await instance.advanceDueTransitionsForTest(reserved?.deadline_at as number);
    await instance.resumeTopfiPostSendForTest();
    await pendingPost;

    expect(await instance.eventByMessageIdForTest(newerId)).toMatchObject({ status: "failed", attempts: 1 });
    expect(await postCount(instance)).toBe(posts);
    expect(await lastDelegation(instance)).toMatchObject({ seq: older?.seq, outcome: "played" });
  });

  it("keeps the sent mark through retry and fallback", async () => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-last-unclear";
    await prepareTopfiPost(instance, channel, eventId);
    expect(await topfiPlan(instance, eventId)).not.toHaveProperty("sent_at");
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 503 }]);
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "retry" });
    const { sent_at: sentAt } = await topfiPlan(instance, eventId);
    expect(sentAt).toEqual(expect.any(Number));
    expect(await lastDelegation(instance)).toMatchObject({ outcome: "running" });

    overlay.relay(eventId);
    await expectQueuedFallback(instance, eventId, "start_timeout");
    await playFallback(instance, overlay, eventId);
    expect(await topfiPlan(instance, eventId)).toMatchObject({ sent_at: sentAt });
    expect(await lastDelegation(instance)).toMatchObject({ outcome: "fallback" });
  });

  it("reports a rejected delegation as failed", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-last-forbidden";
    await prepareTopfiPost(instance, channel, eventId);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 403,
      headers: { "content-type": "application/problem+json" }, body: { reason: "wrong_channel", fallback: "forbidden" } }]);
    await instance.processTopfiForTest();

    const event = await instance.eventByMessageIdForTest(eventId);
    expect(event).toMatchObject({ status: "ignored" });
    expect(await lastDelegation(instance)).toMatchObject({ seq: event?.seq, outcome: "failed" });
  });

  it("returns the last delegation without credentials", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-last-unconfigured";
    expect(await lastDelegation(instance)).toBeNull();
    await delegateToTopfi(instance, channel, eventId);
    const event = await instance.eventByMessageIdForTest(eventId);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "" });

    expect(await instance.topfiStatus()).toMatchObject({ status: 503, body: { error: "topfi_not_configured",
      last_delegation: { seq: event?.seq, outcome: "running" } } });
  });
});

/** What a channel does when its credentials are removed or its delegation is switched off. */
describe("Topfi withdrawal", () => {
  const withdrawals = ["removed", "switched off"] as const;
  type Withdrawal = typeof withdrawals[number];

  const putSettings = (instance: TopfiTestChannel, body: Record<string, unknown>) =>
    instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body)
    }));
  const setDelegation = async (instance: TopfiTestChannel, enabled: boolean): Promise<void> => {
    expect((await putSettings(instance, { enabled })).status).toBe(200);
  };
  const withdraw = (instance: TopfiTestChannel, how: Withdrawal): Promise<void> =>
    how === "removed" ? instance.removeTopfiSecret(testActor) : setDelegation(instance, false);
  const settings = async (instance: TopfiTestChannel) =>
    await (await instance.fetch(new Request("https://channel.internal/topfi"))).json() as Record<string, unknown>;
  const kv = (instance: TopfiTestChannel, key: string): Promise<string | null> =>
    runInDurableObject(instance as unknown as DurableObjectStub, (_object: unknown, state: DurableObjectState) =>
      state.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null);
  const newSecret = () => ({ overlay_url: "https://topfi.example/widget#key=second-widget-key",
    api_url: "https://topfi.example", api_key: `api-${crypto.randomUUID()}` });
  const busyStatus = (latestEndAt: number) => ({ path: "/api/v1/status", body: { ready: false, reason: "busy", busy: true,
    current_job: { id: "job_occupying", latest_end_at: new Date(latestEndAt).toISOString() }, budget: { available: true } } });
  const topfiOf = async (instance: TopfiTestChannel, eventId: string, column: "plan" | "render") =>
    JSON.parse((await instance.eventByMessageIdForTest(eventId))?.[column] as string).topfi as Record<string, unknown>;
  const expectLocal = async (instance: TopfiTestChannel, eventId: string, reason: string): Promise<void> => {
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "queued", phase: null,
      deadline_at: null, next_try_at: null });
    expect(await topfiOf(instance, eventId, "plan")).toMatchObject({ local: reason });
    expect(await topfiOf(instance, eventId, "render")).toMatchObject({ state: "local", reason, fallback: true });
    expect(await instance.getStageHolder()).toBeNull();
  };
  const ingestSub = (instance: TopfiTestChannel, channel: string, eventId: string, at = Date.now()) =>
    instance.ingest("channel.subscribe", "1", eventId, at,
      { ...fixtureFor("channel.subscribe", { actorId: uniqueTwitchId() }), broadcaster_user_id: channel });

  it("forgets the credentials, switches the delegation off and keeps the other settings", async () => {
    const { instance } = await configuredTopfi();
    expect((await putSettings(instance, { embed: { x: 900, foot: 700, size: 400, subtitles: false } })).status).toBe(200);
    await instance.setFetchFixturesForTest([readyStatus]);
    await instance.requestTopfiCheckForTest();
    await instance.processTopfiStepForTest();
    expect((await instance.topfiStatus()).body.last).toMatchObject({ ready: true });
    expect(await instance.requestTopfiCheck()).toMatchObject({ ok: true });
    const before = { secret: Number(await kv(instance, "topfi_secret_version")),
      overlay: Number(await kv(instance, "topfi_overlay_config_version")) };

    await instance.removeTopfiSecret(testActor);

    expect(await kv(instance, "topfi_secret")).toBe("null");
    expect(Number(await kv(instance, "topfi_secret_version"))).toBe(before.secret + 1);
    expect(Number(await kv(instance, "topfi_overlay_config_version"))).toBe(before.overlay + 1);
    expect(await settings(instance)).toMatchObject({ enabled: false,
      embed: { x: 900, foot: 700, size: 400, subtitles: false } });
    expect(await instance.topfiStatus()).toMatchObject({ status: 503, body: { configured: false, enabled: false,
      checking: false, last: null, warning: null, error: "topfi_not_configured" } });
    expect(await instance.overlayConfig(0)).toBeNull();
    expect((await putSettings(instance, { enabled: true })).status).toBe(409);

    const calls = (await instance.fetchCallsForTest()).length;
    await instance.processTopfiStepForTest();
    expect(await instance.fetchCallsForTest()).toHaveLength(calls);
    expect((await instance.topfiStatus()).body.last).toBeNull();
  });

  it("changes nothing when the credentials are removed again", async () => {
    const { instance } = await configuredTopfi();
    await instance.removeTopfiSecret(testActor);
    const state = async () => ({ secret: await kv(instance, "topfi_secret_version"),
      overlay: await kv(instance, "topfi_overlay_config_version"), settings: await settings(instance),
      status: await instance.topfiStatus() });
    const first = await state();
    await instance.removeTopfiSecret(testActor);
    expect(await state()).toEqual(first);
  });

  it("is harmless in a channel that never had credentials", async () => {
    const channel = channelId();
    const instance = topfiChannel(channel);
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channel);
    await instance.removeTopfiSecret(testActor);
    expect(await instance.topfiStatus()).toMatchObject({ status: 503, body: { configured: false } });
  });

  it("can be set up again, with a higher credential version and the delegation still off", async () => {
    const { channel, instance } = await configuredTopfi();
    const version = Number(await kv(instance, "topfi_secret_version"));
    await instance.removeTopfiSecret(testActor);
    expect(await instance.setTopfiSecret(newSecret(), testActor)).toMatchObject({ ok: true });

    expect(Number(await kv(instance, "topfi_secret_version"))).toBe(version + 2);
    expect((await instance.topfiStatus()).body).toMatchObject({ configured: true, enabled: false, last: null });
    expect(await instance.overlayConfig(0)).toBeNull();
    await setDelegation(instance, true);
    expect((await instance.overlayConfig(0))?.overlayUrl).toContain("second-widget-key");
    await delegateToTopfi(instance, channel, "topfi-after-second-setup");
  });

  it("does not enable the delegation when the credentials disappear during the validation", async () => {
    const { instance } = await configuredTopfi();
    await setDelegation(instance, false);
    await instance.deferTopfiConfigurationSecretReadForTest();
    const enabling = putSettings(instance, { enabled: true });
    await vi.waitFor(async () => expect(await instance.topfiConfigurationSecretReadWaitingForTest()).toBe(true));
    await instance.removeTopfiSecret(testActor);
    await instance.resumeTopfiConfigurationSecretReadForTest();

    const response = await enabling;
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "topfi_not_configured" });
    expect(await settings(instance)).toMatchObject({ enabled: false });
  });

  it("embeds the widget only while the delegation is on", async () => {
    const { instance } = await configuredTopfi();
    expect((await instance.overlayConfig(0))?.overlayUrl).toContain("fixture-widget-key");
    await setDelegation(instance, false);
    expect(await instance.overlayConfig(0)).toBeNull();
    await setDelegation(instance, true);
    expect((await instance.overlayConfig(0))?.overlayUrl).toContain("fixture-widget-key");
  });

  it("drops the last status when the delegation is switched, because it describes the other state", async () => {
    const { instance } = await configuredTopfi();
    const check = async () => {
      await instance.setFetchFixturesForTest([readyStatus]);
      await instance.requestTopfiCheckForTest();
      await instance.processTopfiStepForTest();
      expect((await instance.topfiStatus()).body.last).toMatchObject({ ready: true });
    };
    await check();
    await putSettings(instance, { enabled: true, embed: { x: 900 } });
    expect((await instance.topfiStatus()).body.last).toMatchObject({ ready: true });
    await setDelegation(instance, false);
    expect((await instance.topfiStatus()).body.last).toBeNull();
    await check();
    await setDelegation(instance, true);
    expect((await instance.topfiStatus()).body.last).toBeNull();
  });

  it.each(withdrawals)("tells every open overlay to drop the widget once it is %s", async (how) => {
    const { channel, instance } = await configuredTopfi();
    const earlier = await openOverlay(instance, channel);
    const owner = await openOverlay(instance, channel);
    await vi.waitFor(() => expect(owner.received("topfi_config")).toHaveLength(1));
    const loaded = owner.received("topfi_config")[0]!;
    expect(loaded.src).toContain("fixture-widget-key");

    await withdraw(instance, how);

    for (const overlay of [earlier, owner]) {
      await vi.waitFor(() => expect(overlay.received("topfi_config").at(-1)).toMatchObject({ src: null,
        scene: { w: 1920, h: 1080 }, version: (loaded.version as number) + 1 }));
    }
    expect(owner.received("topfi_config")).toHaveLength(2);
  });

  it("offers the widget only to the owner when the delegation is switched on", async () => {
    const { channel, instance } = await configuredTopfi();
    await setDelegation(instance, false);
    const earlier = await openOverlay(instance, channel);
    const owner = await openOverlay(instance, channel);
    await vi.waitFor(() => expect(owner.received("topfi_config")).toHaveLength(1));
    expect(owner.received("topfi_config")[0]).toMatchObject({ src: null });

    await setDelegation(instance, true);
    await vi.waitFor(() => expect(owner.received("topfi_config").at(-1)?.src).toContain("fixture-widget-key"));
    await setDelegation(instance, true);
    await owner.hello();
    await vi.waitFor(() => expect(owner.received("topfi_config").filter((message) => message.src !== null)).toHaveLength(2));
    expect(earlier.received("topfi_config").every((message) => message.src === null)).toBe(true);
  });

  it.each(withdrawals)("plays the fallback of a queued event after Topfi was %s", async (how) => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-withdrawn-queued";
    await ingestSub(instance, channel, eventId);
    await withdraw(instance, how);
    await instance.processTopfiForTest();
    await expectLocal(instance, eventId, "disabled");
    expect(await instance.fetchCallsForTest()).toHaveLength(0);
  });

  it("plays the fallback when the credentials are removed while the status is requested", async () => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-removed-status";
    await instance.setFetchFixturesForTest([readyStatus]);
    await ingestSub(instance, channel, eventId);
    await instance.deferTopfiStatusResponseForTest();
    const step = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));
    await instance.removeTopfiSecret(testActor);
    await instance.resumeTopfiStatusResponseForTest();
    await step;

    await expectLocal(instance, eventId, "disabled");
    expect(await postCount(instance)).toBe(0);
    expect((await instance.topfiStatus()).body.last).toBeNull();
  });

  it.each(withdrawals)("plays the fallback of an event that was ready to send when Topfi was %s", async (how) => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-withdrawn-ready";
    await prepareTopfiPost(instance, channel, eventId);
    await withdraw(instance, how);
    await instance.processTopfiForTest();

    expect(await topfiOf(instance, eventId, "plan")).toMatchObject({ local: "disabled" });
    await finishFallback(instance, overlay, eventId);
    expect(await postCount(instance)).toBe(0);
    await expectNothingLeftToPlay(instance, overlay, 1);
  });

  it.each(withdrawals)("takes the reserved POST back when Topfi is %s right before it", async (how) => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-withdrawn-before-post";
    await prepareTopfiPost(instance, channel, eventId);
    await instance.deferTopfiPostSendForTest();
    const step = instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.topfiPostSendWaitingForTest()).toBe(true));
    await withdraw(instance, how);
    await instance.resumeTopfiPostSendForTest();
    await step;

    await expectLocal(instance, eventId, "disabled");
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ attempts: 0 });
    expect(await postCount(instance)).toBe(0);
    expect(await instance.topfiPostsForTest()).toHaveLength(0);
  });

  it.each(withdrawals)("neither repeats nor replaces an unclear POST after Topfi was %s", async (how) => {
    const { channel, instance } = await configuredTopfi();
    const eventId = "topfi-withdrawn-retry";
    await prepareTopfiPost(instance, channel, eventId);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 503 }]);
    await instance.processTopfiForTest();
    const retry = await instance.eventByMessageIdForTest(eventId);
    expect(retry).toMatchObject({ status: "delegating", phase: "retry" });

    await withdraw(instance, how);
    await instance.processTopfiForTest(retry?.next_try_at as number);

    // Topfi may be speaking this event, so it keeps the stage until the deadline and no second voice starts.
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "failed", phase: null,
      next_try_at: null, deadline_at: retry?.deadline_at });
    expect(await topfiOf(instance, eventId, "render")).toMatchObject({ state: "failed", reason: "disabled" });
    expect(await postCount(instance)).toBe(1);
    await instance.advanceDueTransitionsForTest(retry?.deadline_at as number);
    expect(await instance.getStageHolder()).toBeNull();
  });

  describe("a status answer that reports another job", () => {
    const duringStatus = async (instance: TopfiTestChannel, how: Withdrawal, now?: number) => {
      await instance.deferTopfiStatusResponseForTest();
      const step = instance.processTopfiForTest(now);
      await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));
      await withdraw(instance, how);
      await instance.resumeTopfiStatusResponseForTest();
      await step;
    };

    it.each(withdrawals.flatMap((how) => (["fallback", "retopfi"] as const).map((afterBusy) => [how, afterBusy] as const)))(
      "still holds the stage for that job when Topfi was %s meanwhile (%s)", async (how, afterBusy) => {
        const { channel, instance } = await configuredTopfi("channel.subscribe", afterBusy);
        const overlay = await openOverlay(instance, channel);
        const eventId = "topfi-withdrawn-busy-status";
        const end = Date.now() + 30_000;
        await instance.setFetchFixturesForTest([busyStatus(end)]);
        await ingestSub(instance, channel, eventId);
        const clears = overlay.received("stage_clear").length;
        await duringStatus(instance, how);

        const waiting = await instance.eventByMessageIdForTest(eventId);
        expect(waiting).toMatchObject({ status: "delegating", phase: "wait_job", deadline_at: end });
        expect((await instance.topfiStatus()).body.last).toBeNull();
        if (how === "removed") {
          await instance.processTopfiForTest(waiting?.next_try_at as number);
          expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ phase: "wait_job", next_try_at: end });
        }
        expect(await instance.fetchCallsForTest()).toHaveLength(1);
        expect(overlay.received("stage_clear")).toHaveLength(clears);

        await instance.advanceDueTransitionsForTest(end);
        if (how === "switched off") await instance.processTopfiForTest(end);
        await vi.waitFor(() => expect(overlay.received("stage_clear").length).toBeGreaterThan(clears));
        await finishFallback(instance, overlay, eventId);
        expect(await postCount(instance)).toBe(0);
        await expectNothingLeftToPlay(instance, overlay, 1);
      });

    it("takes over the end of a newer job while it waits", async () => {
      const { channel, instance } = await configuredTopfi();
      const eventId = "topfi-removed-next-job";
      const end = Date.now() + 40_000;
      const next = busyStatus(end);
      next.body.current_job.id = "job_following";
      await instance.setFetchFixturesForTest([busyStatus(end - 20_000), next]);
      await ingestSub(instance, channel, eventId);
      await instance.processTopfiForTest();
      const waiting = await instance.eventByMessageIdForTest(eventId);
      expect(waiting).toMatchObject({ phase: "wait_job", deadline_at: end - 20_000 });
      await duringStatus(instance, "removed", waiting?.next_try_at as number);
      expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ phase: "wait_job", deadline_at: end });
      await instance.advanceDueTransitionsForTest(end);
      await expectLocal(instance, eventId, "disabled");
      expect(await instance.fetchCallsForTest()).toHaveLength(2);
    });
  });

  it.each(["fallback", "retopfi"] as const)(
    "waits for the occupying job without asking Topfi once the credentials are removed (%s)", async (afterBusy) => {
      const { channel, instance } = await configuredTopfi("channel.subscribe", afterBusy);
      const eventId = "topfi-removed-waiting";
      const occurredAt = Date.now();
      await instance.setFetchFixturesForTest([busyStatus(occurredAt + 30_000)]);
      await ingestSub(instance, channel, eventId, occurredAt);
      await instance.processTopfiForTest(occurredAt);
      const waiting = await instance.eventByMessageIdForTest(eventId);
      expect(waiting).toMatchObject({ status: "delegating", phase: "wait_job" });
      const calls = (await instance.fetchCallsForTest()).length;

      await instance.removeTopfiSecret(testActor);
      await instance.processTopfiForTest(waiting?.next_try_at as number);
      expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "wait_job",
        deadline_at: waiting?.deadline_at, next_try_at: waiting?.deadline_at });

      await instance.advanceDueTransitionsForTest(waiting?.deadline_at as number);
      await expectLocal(instance, eventId, "disabled");
      expect(await instance.fetchCallsForTest()).toHaveLength(calls);
    });

  it.each(withdrawals)("lets a speaking job finish after Topfi was %s, then clears the stage", async (how) => {
    const { channel, instance } = await configuredTopfi();
    const overlay = await openOverlay(instance, channel);
    const eventId = "topfi-withdrawn-speaking";
    await delegateToTopfi(instance, channel, eventId);
    const speaking = await instance.eventByMessageIdForTest(eventId);
    const clears = overlay.received("stage_clear").length;

    await withdraw(instance, how);
    await vi.waitFor(() => expect(overlay.received("topfi_config").at(-1)).toMatchObject({ src: null }));
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegated",
      deadline_at: speaking?.deadline_at });
    expect(overlay.received("stage_clear")).toHaveLength(clears);

    overlay.relay(eventId, { type: "done", reason: undefined, sent_to_widget: undefined });
    await vi.waitFor(() => expect(overlay.received("stage_clear")).toHaveLength(clears + 1));
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegated", deadline_at: null });
    expect(await topfiOf(instance, eventId, "render")).toMatchObject({ state: "done" });
    await expectNothingLeftToPlay(instance, overlay, 0);
    expect(await postCount(instance)).toBe(1);
  });

  it.each(withdrawals)("lets a job finish in an overlay that does not own the stage after Topfi was %s", async (how) => {
    const { channel, instance } = await configuredTopfi();
    // Topfi serves the widget that connected first, which may be the one in the earlier overlay.
    const earlier = await openOverlay(instance, channel);
    const owner = await openOverlay(instance, channel);
    const eventId = "topfi-withdrawn-elsewhere";
    await delegateToTopfi(instance, channel, eventId);
    const speaking = await instance.eventByMessageIdForTest(eventId);
    const before = earlier.types().length;

    await withdraw(instance, how);
    await vi.waitFor(() => expect(earlier.received("topfi_config").at(-1)).toMatchObject({ src: null }));
    expect(earlier.types().slice(before)).toEqual(["stage_expect", "topfi_config"]);
    expect(earlier.received("stage_expect").at(-1)).toMatchObject({ event_id: speaking?.topfi_id,
      deadline_at: speaking?.deadline_at });

    owner.relay(eventId, { type: "done", reason: undefined, sent_to_widget: undefined });
    await vi.waitFor(() => expect(earlier.types().at(-1)).toBe("stage_clear"));
  });

  it("releases the widget of every overlay when a job never reports its end", async () => {
    const { channel, instance } = await configuredTopfi();
    const earlier = await openOverlay(instance, channel);
    const owner = await openOverlay(instance, channel);
    const eventId = "topfi-removed-silent";
    await delegateToTopfi(instance, channel, eventId);
    await instance.removeTopfiSecret(testActor);
    await vi.waitFor(() => expect(earlier.types().at(-1)).toBe("topfi_config"));
    await instance.advanceDueTransitionsForTest((await instance.eventByMessageIdForTest(eventId))?.deadline_at as number);
    for (const overlay of [earlier, owner]) await vi.waitFor(() => expect(overlay.types().at(-1)).toBe("stage_clear"));
  });

  describe("a new setup before the event of the removed credentials is over", () => {
    const setUpAgain = async (instance: TopfiTestChannel) => {
      expect(await instance.setTopfiSecret(newSecret(), testActor)).toMatchObject({ ok: true });
      await setDelegation(instance, true);
    };
    const waitForJob = async (instance: TopfiTestChannel, channel: string, eventId: string) => {
      const occurredAt = Date.now();
      await instance.setFetchFixturesForTest([busyStatus(occurredAt + 30_000)]);
      await ingestSub(instance, channel, eventId, occurredAt);
      await instance.processTopfiForTest(occurredAt);
      const waiting = await instance.eventByMessageIdForTest(eventId);
      expect(waiting).toMatchObject({ status: "delegating", phase: "wait_job" });
      return waiting!;
    };

    it.each(["fallback", "retopfi"] as const)("still plays the fallback after the occupying job (%s)", async (afterBusy) => {
      const { channel, instance } = await configuredTopfi("channel.subscribe", afterBusy);
      const eventId = "topfi-renewed-waiting";
      const waiting = await waitForJob(instance, channel, eventId);
      const calls = (await instance.fetchCallsForTest()).length;
      await instance.removeTopfiSecret(testActor);
      await setUpAgain(instance);
      await instance.processTopfiForTest(waiting.next_try_at as number);
      expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ phase: "wait_job" });
      await instance.advanceDueTransitionsForTest(waiting.deadline_at as number);
      await expectLocal(instance, eventId, "disabled");
      expect(await instance.fetchCallsForTest()).toHaveLength(calls);
    });

    it("still plays the fallback of an event that was ready to send", async () => {
      const { channel, instance } = await configuredTopfi();
      const eventId = "topfi-renewed-ready";
      await prepareTopfiPost(instance, channel, eventId);
      await instance.removeTopfiSecret(testActor);
      await setUpAgain(instance);
      await instance.processTopfiForTest();
      await expectLocal(instance, eventId, "disabled");
      expect(await postCount(instance)).toBe(0);
    });

    it("plays no fallback when Topfi may have spoken the event", async () => {
      const { channel, instance } = await configuredTopfi();
      const eventId = "topfi-renewed-unclear";
      await prepareTopfiPost(instance, channel, eventId);
      await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 503 }]);
      await instance.processTopfiForTest();
      const retry = await instance.eventByMessageIdForTest(eventId);
      await instance.removeTopfiSecret(testActor);
      await setUpAgain(instance);
      await instance.processTopfiForTest(retry?.next_try_at as number);
      expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "failed",
        deadline_at: retry?.deadline_at });
      expect(await postCount(instance)).toBe(1);
    });

    it("keeps ending an event without fallback when the credentials are only replaced", async () => {
      const { channel, instance } = await configuredTopfi();
      await instance.removeTopfiSecret(testActor);
      await setUpAgain(instance);
      const eventId = "topfi-replaced-waiting";
      const waiting = await waitForJob(instance, channel, eventId);
      expect(await instance.setTopfiSecret(newSecret(), testActor)).toMatchObject({ ok: true });
      await instance.processTopfiForTest(waiting.next_try_at as number);
      expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "failed" });
      expect(await topfiOf(instance, eventId, "render")).toMatchObject({ reason: "origin_changed" });
    });
  });

  describe("a status answer that arrives after the switch", () => {
    const noWidgetStatus = { path: "/api/v1/status", body: { ready: false, reason: "no_widget", busy: false,
      current_job: null, budget: { available: true } } };
    const switchDuringStatus = async (instance: TopfiTestChannel, step: () => Promise<void>, enabled: boolean) => {
      await instance.deferTopfiStatusResponseForTest();
      const running = step();
      await vi.waitFor(async () => expect(await instance.topfiStatusResponseWaitingForTest()).toBe(true));
      await setDelegation(instance, enabled);
      await instance.resumeTopfiStatusResponseForTest();
      await running;
    };

    it("is dropped, and the check asks again", async () => {
      const { instance } = await configuredTopfi();
      await setDelegation(instance, false);
      await instance.setFetchFixturesForTest([noWidgetStatus, readyStatus]);
      await instance.requestTopfiCheckForTest();
      await switchDuringStatus(instance, () => instance.processTopfiStepForTest(), true);
      expect((await instance.topfiStatus()).body).toMatchObject({ last: null, checking: true });
      await instance.processTopfiStepForTest();
      expect((await instance.topfiStatus()).body).toMatchObject({ last: { ready: true }, checking: false });
    });

    it("is dropped when it belongs to an event", async () => {
      const { channel, instance } = await configuredTopfi();
      await instance.setFetchFixturesForTest([readyStatus]);
      await ingestSub(instance, channel, "topfi-late-status");
      await switchDuringStatus(instance, () => instance.processTopfiForTest(), false);
      expect((await instance.topfiStatus()).body.last).toBeNull();
    });
  });

  it.each([
    ["the encryption key is gone", { TOKEN_ENC_KEYS: `other:${btoa("k".repeat(32))}`, TOPFI_ALLOWED_ORIGINS: "https://topfi.example" }],
    ["the origin is no longer allowed", { TOPFI_ALLOWED_ORIGINS: "https://elsewhere.example" }]
  ])("reports and removes stored credentials that are unusable because %s", async (_why, environment) => {
    const { instance } = await configuredTopfi();
    expect((await instance.topfiStatus()).body).toMatchObject({ configured: true, credentials_stored: true });
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${btoa("k".repeat(32))}`, ...environment });
    const unusable = await instance.topfiStatus();
    expect(unusable).toMatchObject({ status: 503, body: { configured: false, credentials_stored: true } });
    expect(JSON.stringify(unusable)).not.toMatch(/topfi\.example|fixture-widget-key|api-|"ct"|"kid"/u);
    await instance.removeTopfiSecret(testActor);
    expect(await instance.topfiStatus()).toMatchObject({ status: 503, body: { configured: false, credentials_stored: false } });
    expect(await kv(instance, "topfi_secret")).toBe("null");
  });

  describe("removal while the POST is on its way", () => {
    const removeDuringPost = async (instance: TopfiTestChannel, channel: string, eventId: string,
      response: Parameters<TopfiTestChannel["setFetchFixturesForTest"]>[0][number]) => {
      await prepareTopfiPost(instance, channel, eventId);
      await instance.setFetchFixturesForTest([response]);
      await instance.deferTopfiPostResponseForTest();
      const step = instance.processTopfiForTest();
      await vi.waitFor(async () => expect(await instance.topfiPostResponseWaitingForTest()).toBe(true));
      await instance.removeTopfiSecret(testActor);
      await instance.resumeTopfiPostResponseForTest();
      await step;
    };
    const problem = (body: Record<string, unknown>) => ({ path: "/api/v1/events", status: 422,
      headers: { "content-type": "application/problem+json" }, body });

    it("keeps an accepted job on the stage until its end", async () => {
      const { channel, instance } = await configuredTopfi();
      const eventId = "topfi-removed-accepted";
      await removeDuringPost(instance, channel, eventId, jobResponse(eventId));
      const event = await instance.eventByMessageIdForTest(eventId);
      expect(event).toMatchObject({ status: "delegated", deadline_at: expect.any(Number) });
      await instance.advanceDueTransitionsForTest(event?.deadline_at as number);
      expect(await instance.getStageHolder()).toBeNull();
    });

    it("plays the fallback when Topfi rejects the event", async () => {
      const { channel, instance } = await configuredTopfi();
      const eventId = "topfi-removed-rejected";
      await removeDuringPost(instance, channel, eventId, problem({ reason: "no_widget", fallback: "allowed" }));
      await expectLocal(instance, eventId, "no_widget");
    });

    it("plays the fallback after the job that occupies Topfi", async () => {
      const { channel, instance } = await configuredTopfi();
      const eventId = "topfi-removed-after-job";
      await removeDuringPost(instance, channel, eventId, problem({ reason: "busy", fallback: "after_job",
        current_job_id: "job_occupying", latest_end_at: new Date(Date.now() + 20_000).toISOString(), retry_after_s: 2 }));
      const waiting = await instance.eventByMessageIdForTest(eventId);
      expect(waiting).toMatchObject({ status: "delegating", phase: "wait_job" });
      await instance.processTopfiForTest(waiting?.next_try_at as number);
      await instance.advanceDueTransitionsForTest(waiting?.deadline_at as number);
      await expectLocal(instance, eventId, "disabled");
    });

    it("holds the stage without a second POST when the outcome stays unclear", async () => {
      const { channel, instance } = await configuredTopfi();
      const eventId = "topfi-removed-unclear";
      await removeDuringPost(instance, channel, eventId, { path: "/api/v1/events", status: 503 });
      const retry = await instance.eventByMessageIdForTest(eventId);
      await instance.processTopfiForTest(Number(retry?.next_try_at));
      expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "failed",
        deadline_at: retry?.deadline_at });
      expect(await postCount(instance)).toBe(1);
    });
  });

  it("wakes the scheduler after the removal", async () => {
    const { instance } = await configuredTopfi();
    await instance.suppressAlarmsForTest(false);
    await instance.deleteAlarmForTest();
    await instance.removeTopfiSecret(testActor);
    expect(await instance.getAlarmForTest()).not.toBeNull();
  });
});

describe("Topfi in a rule test", () => {
  const topfi = { type: "topfi", fallback_alert_id: 1, after_busy: "fallback" };
  const alert = { type: "alert", alert_id: 1 };
  const extras = [{ type: "chat_reply", mode: "fixed", text: "Hallo" }, { type: "webhook", target_id: "a", template: "Hallo" },
    { type: "obs_scene", scene: "Raid" }, { type: "counter", counter: "topfi_rule_test", delta: 1 }];
  const only = (actions: unknown[]) => [{ weight_pct: 100, actions }];
  const mixed = [{ weight_pct: 50, actions: [alert] }, { weight_pct: 50, actions: [topfi, ...extras] }];
  const plan = async (instance: TopfiTestChannel, eventId: string) =>
    JSON.parse((await instance.eventByMessageIdForTest(eventId))?.plan as string) as {
      topfi: Record<string, unknown>; actions: Array<Record<string, unknown>> };

  /**
   * Sends the test; `send` is what the caller of `ingest` sets on top. `force`: the rule is named, `bind`: with the state
   * the dashboard shows.
   */
  async function ruleTest(choices: unknown[], send: Record<string, unknown>,
    options: { always?: unknown[]; force?: boolean; bind?: boolean; result?: string } = {}) {
    const { channel, instance } = await configuredTopfi();
    const rule = (await instance.rulesForTest("alertwerk.sub")).find((item) => item.name === "Topfi regression")!;
    await instance.setLegacyRuleActionsForTest(rule.id as number, options.always ?? [], choices);
    await instance.setFetchFixturesForTest([readyStatus]);
    const eventId = `topfi-rule-test-${crypto.randomUUID()}`;
    expect(await instance.ingest("channel.subscribe", "1", eventId, Date.now(),
      { ...fixtureFor("channel.subscribe", { actorId: uniqueTwitchId() }), broadcaster_user_id: channel },
      { isTest: true, ...(options.force === false ? {} : { forceRuleId: rule.id as number,
        ...(options.bind === false ? {} : { forceRuleRecordId: rule.record_id, forceRuleRevision: rule.revision }) }),
      ...send })).toBe(options.result ?? "accepted");
    return { channel, instance, eventId, rule };
  }

  async function expectDelegated(instance: TopfiTestChannel, eventId: string) {
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegating", phase: "posting", is_test: 1 });
    await instance.setFetchFixturesForTest([jobResponse(eventId)]);
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "delegated" });
    expect(await postCount(instance)).toBe(1);
  }

  async function expectLocal(instance: TopfiTestChannel, eventId: string, reason: string) {
    await instance.processTopfiForTest();
    expect((await plan(instance, eventId)).topfi).toMatchObject({ local: reason });
    expect(await postCount(instance)).toBe(0);
  }

  it("sends the chosen Topfi variant and holds every extra action back", async () => {
    const { instance, eventId } = await ruleTest(mixed, { forceChoice: 1, runFx: false }, { always: [extras[3]] });
    expect((await plan(instance, eventId)).actions.map(({ type, state }) => [type, state])).toEqual([
      ["counter", "skipped"], ["topfi", "pending"], ["chat_reply", "skipped"], ["webhook", "skipped"],
      ["obs_scene", "skipped"], ["counter", "skipped"]]);
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ fx_pending: 0 });
    await expectDelegated(instance, eventId);
    await instance.runFxForTest();
    expect((await instance.listCounters()).find((item) => item.name === "topfi_rule_test")?.value ?? 0).toBe(0);
    expect((await instance.fetchCallsForTest()).filter((call) => !call.url.startsWith("https://topfi.example/"))).toEqual([]);
  });

  it.each([
    ["the only variant", only([topfi]), []],
    ["the only variant with a share", [{ weight_pct: 0, actions: [alert] }, ...only([topfi])], []],
    ["one of several, all with Topfi", [{ weight_pct: 50, actions: [topfi] }, { weight_pct: 50, actions: [topfi, extras[3]] }], []],
    ["an action that always runs", [], [topfi]]
  ])("sends Topfi without the box as %s", async (_name, choices, always) => {
    const { instance, eventId } = await ruleTest(choices, {}, { always });
    await expectDelegated(instance, eventId);
  });

  it("decides from the stored event, even when the rule changed and the object restarted", async () => {
    const { channel, instance, eventId } = await ruleTest(mixed, { forceChoice: 1 });
    const rule = (await instance.rulesForTest("alertwerk.sub")).find((item) => item.name === "Topfi regression")!;
    await instance.setLegacyRuleActionsForTest(rule.id as number, [], mixed);
    await abortAllDurableObjects();
    topfiTestChannels.delete(instance);
    const restarted = topfiChannel(channel);
    await restarted.suppressAlarmsForTest(true);
    // The fixture keeps its encryption key in memory only.
    await restarted.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${base64(crypto.getRandomValues(new Uint8Array(32)))}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await restarted.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await restarted.setFetchFixturesForTest([readyStatus]);
    await expectDelegated(restarted, eventId);
  });

  it.each([[false, "simulated"], [true, null]] as const)("follows the box when chance picks Topfi (run_fx %s)", async (runFx, reason) => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    const { instance, eventId } = await ruleTest(mixed, { runFx }).finally(() => { random.mockRestore(); });
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ choice_index: 1, fx_pending: runFx ? 1 : 0 });
    if (reason) await expectLocal(instance, eventId, reason);
    else await expectDelegated(instance, eventId);
  });

  it("plays the fallback when Topfi is not ready or switched off", async () => {
    const sleeping = await ruleTest(mixed, { forceChoice: 1 });
    await sleeping.instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: false, reason: "no_widget", busy: false, current_job: null, budget: { available: true } } }]);
    await expectLocal(sleeping.instance, sleeping.eventId, "no_widget");

    const off = await ruleTest(mixed, { forceChoice: 1 });
    expect((await off.instance.fetch(new Request("https://channel.internal/topfi", { method: "PUT",
      headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) }))).status).toBe(200);
    await expectLocal(off.instance, off.eventId, "disabled");
  });

  it("leaves the test of a single alert alone", async () => {
    const { instance, eventId } = await ruleTest(only([topfi]), { forceAlertId: 1 }, { force: false });
    const stored = await plan(instance, eventId);
    expect(stored.actions.map(({ type }) => type)).toEqual(["alert"]);
    expect(stored).not.toHaveProperty("topfi");
  });

  it("only simulates a chosen Topfi variant when the test does not say which state of the rule it means", async () => {
    const { instance, eventId } = await ruleTest(mixed, { forceChoice: 1 }, { bind: false });
    await expectLocal(instance, eventId, "simulated");
  });

  it.each([["revision", { forceRuleRevision: 99 }], ["record", { forceRuleRecordId: "replaced-record" }],
    ["rule, now deleted", { forceRuleId: 4_242 }]])(
    "rejects the test of another %s and stores nothing", async (_name, send) => {
      const { instance, eventId } = await ruleTest(mixed, { forceChoice: 1, ...send }, { result: "force_rule_changed" });
      expect(await instance.eventByMessageIdForTest(eventId)).toBeNull();
    });

  it("rejects a rule that changes between the first check and the step that stores the event", async () => {
    const { channel, instance, rule } = await ruleTest(mixed, { forceChoice: 1 });
    const eventId = "topfi-rule-test-race";
    const result = await runInDurableObject(env.CHANNEL.getByName(channel), async (object: unknown, state: DurableObjectState) => {
      const pending = (object as TopfiTestChannel).ingest("channel.subscribe", "1", eventId, Date.now(),
        { ...fixtureFor("channel.subscribe", { actorId: uniqueTwitchId() }), broadcaster_user_id: channel },
        { isTest: true, forceRuleId: rule.id, forceRuleRecordId: rule.record_id, forceRuleRevision: rule.revision, forceChoice: 1 });
      // `ingest` has passed its first check and waits for the event id.
      state.storage.sql.exec("UPDATE rule SET revision = revision + 1 WHERE id = ?", rule.id as number);
      return pending;
    });
    expect(result).toBe("force_rule_changed");
    expect(await instance.eventByMessageIdForTest(eventId)).toBeNull();
  });

  it("only simulates Topfi for a test without a rule, like the one of the desk", async () => {
    const { instance, eventId } = await ruleTest(only([topfi]), {}, { force: false });
    await expectLocal(instance, eventId, "simulated");
  });
});
