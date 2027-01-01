import { createExecutionContext, env, evictDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RULE_EVENT_TYPES, type AlertDocument, type Rule, type RuleEventType, type VideoLayer } from "../../src/shared/types";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { parseEvent } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { cleanupWorkerTestEnvironment, fireAlarmsNatively, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";
import { TOPFI_STAGE_DEADLINE_OFFSET_MS } from "../../src/topfi";
import {
  computeNextAlarm, EVENTSUB_RECONCILE_LEASE_TTL_MS, eventSubGenerationsMatch, reconcileLocalEventSubChatSlot,
  removeEventSubIds, retryEpochInvalidation, runSuspensionUnderEventSubLease, runVersionedMigrations,
  socketAutoResponseIsFresh, type AlarmWork
} from "../../src/channel";
import { boundDecisionTrace, validateRule } from "../../src/rules";
import { evaluate, type EvalEnv } from "../../src/rules";
import { OAUTH_REQUIRED_SCOPES } from "../../src/twitch";
import { signLink } from "../../src/crypto";
import type { WorkerEnvironment } from "../../src/index";
import { createAbortAwareGate } from "../abort-aware-gate";
import { uniqueTwitchId } from "./test-ids";

const workerEnv = env as unknown as WorkerEnvironment;
let syntheticChannelSequence = 0;
let detachedTestWorkSettled = false;
const channelStubs = new Set<ChannelAlarmStub>();
const executionContexts = new Set<ExecutionContext>();
const testSockets = new Set<WebSocket>();
function trackedChannelStub(name: string) {
  const stub = env.CHANNEL.getByName(name);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  return stub;
}

function syntheticChannelId(): string {
  syntheticChannelSequence += 1;
  return uniqueTwitchId();
}

function syntheticTwitchId(): string {
  const words = crypto.getRandomValues(new Uint32Array(2));
  return `${words[0]}${words[1]}`;
}

afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, executionContexts, testSockets));

interface ChannelTestStub {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  checkLink(channelId: string, role: "o" | "g", generation: number): Promise<boolean>;
  overlayMediaTokenWritesForTest(): number;
  overlayMediaTokenForTest(): Promise<string | null>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  rotateLink(role: "overlay" | "goal", actor: ChangeActor): Promise<number | null>;
  setStoredSceneForTest(messageId: string, scene: unknown): Promise<void>;
  setStoredTraceForTest(messageId: string, trace: unknown): Promise<void>;
  rewritePendingEvaluationPlanForTest(messageId: string, patch: Record<string, unknown>): Promise<void>;
  setStoredTtsTextForTest(messageId: string, text: string): Promise<void>;
  setEventPayloadForTest(messageId: string, payload: unknown): Promise<void>;
  setStoredRenderFxForTest(messageId: string, fx: unknown[]): Promise<void>;
  setAlertDocRawForTest(alertId: number, doc: string): Promise<void>;
  setReplayOfForTest(messageId: string, replayOf: number): Promise<void>;
  setBlocklistedUserForTest(userId: string, blocked: boolean): Promise<void>;
  advanceDueTransitionsForTest(now: number): Promise<void>;
  prepareSchema8ForTest(): Promise<void>;
  prepareSchema9ForTest(): Promise<void>;
  prepareSchema10ForTest(): Promise<void>;
  prepareSchema13ForTest(): Promise<void>;
  prepareSchema14ForTest(): Promise<void>;
  prepareSchema15ForTest(): Promise<void>;
  prepareSchema16ForTest(): Promise<void>;
  setEventJsonRawForTest(messageId: string, column: "plan" | "render", value: string | null): Promise<void>;
  insertMediaForTest(kind: "video" | "image", name: string): Promise<number>;
  setAlertMediaStateForTest(alertId: number, lastId: number | null, nextId: number | null): Promise<void>;
  alertColumnsForTest(): Promise<string[]>;
  alertMediaStateForTest(alertId: number): Promise<{
    media_last_id: number | null; media_next_id: number | null; revision: number; updated_at: number;
  }>;
  installVersion11RuleFixtureForTest(rows: Array<Record<string, unknown>>, counters?: string[]): Promise<void>;
  setCooldownForTest(ruleId: number, scopeKey: string, untilMs: number): Promise<void>;
  rulesForTest(eventType: string): Promise<Array<Record<string, unknown>>>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  deleteAlertForTest(alertId: number): Promise<void>;
  storeUserToken(channelId: string, token: {
    accessToken: string; refreshToken: string; expiresAt: number; scopes: string[]
  }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  getUserAccessToken(): Promise<string>;
  setUserAccessTokenForTest(token: string): Promise<void>;
  validateStoredUserTokenForTest(accessToken: string, generation: number): Promise<void>;
  validateCurrentUserTokenForTest(): Promise<string | null>;
  getAppAccessToken(): Promise<string>;
  clearAppTokenForTest(): Promise<void>;
  refreshUserAccessTokenForTest(force?: boolean): Promise<{ accessToken: string }>;
  refreshUserAccessTokenAfterRejectionForTest(accessToken: string): Promise<{ accessToken: string }>;
  getUserByLogin(login: string): Promise<unknown | null>;
  setEventSubState(state: { ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> }): Promise<void>;
  getEventSubState(): Promise<{ ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> }>;
  getEventSubSyncStatus(): Promise<Record<string, unknown>>;
  eventSubTypes(): Promise<string[]>;
  chatRuleState(): Promise<{ enabled: boolean; revision: number }>;
  eventSubRetryForTest(): Promise<Record<string, unknown> | null>;
  migrationAuxEventSubReconcilePendingForTest(): Promise<boolean>;
  queueEventSubReconcileForTest(): Promise<void>;
  setEventSubRetryForTest(attempt: number, delayMs: number): Promise<void>;
  forgetEventSubLeaseOwnerForTest(): Promise<void>;
  beginEventSubReconcile(waitForLease?: boolean): Promise<{ generation: number; state: { ids: string[]; observedIds?: string[];
    secretVersions?: Record<string, string> }; leaseId: string } | null>;
  endEventSubReconcile(leaseId: string, completed?: boolean): Promise<void>;
  isEventSubReconcileCurrent(generation: number): Promise<boolean>;
  persistEventSubState(generation: number, state: { ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> }): Promise<boolean>;
  setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<void>;
  hasEventSub(subscriptionId: string, type: string, version: string, condition: Record<string, unknown>): Promise<boolean>;
  onRevocation(type: string, version: string, condition: Record<string, unknown>, status: string,
    subscriptionId: string): Promise<"ignored" | "handled" | "retry">;
  ensureSeeded(): Promise<void>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown, opts?: unknown): Promise<string>;
  inspectSchema(): Promise<{
    tables: string[];
    indexes: string[];
    indexDefinitions: Record<string, string>;
    fallbackCounts: Record<string, number>;
    alertNames: string[];
    schemaVersion: string | null;
    seededAlerts: Array<{ name: string; doc: string }>;
    soundMetadata: { mime: string; duration_ms: number | null } | null;
    eventColumns: string[];
    ruleColumns: string[];
    mediaColumns: string[];
  }>;
  runMigrationsForTest(scheduleAuxReconcile?: boolean): Promise<void>;
  setLegacyAttemptsForTest(messageId: string, attempts: number, topfiAttempts?: number): Promise<void>;
  scheduleAlarmForTest(at: number): Promise<void>;
  runAlarmForTest(deadlineMs?: number): Promise<void>;
  deferFetchRequestForTest(path: string): Promise<void>;
  waitForFetchRequestForTest(): Promise<void>;
  fetchRequestAbortedForTest(): Promise<boolean>;
  resumeFetchRequestForTest(): Promise<void>;
  cancelAndDrainAlarmForTest(): Promise<void>;
  drainBackgroundWorkForTest(): Promise<void>;
  deleteAlarmForTest(): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  processTopfiForTest(now?: number): Promise<void>;
  suppressPendingEvalAlarmForTest(suppress: boolean): Promise<void>;
  suppressFxAlarmForTest(suppress: boolean): Promise<void>;
  expireCategoryCacheForTest(): Promise<void>;
  expireAccountAgeCacheForTest(userId: string): Promise<void>;
  ownerHelloAtForTest(role: "overlay" | "goal"): number | null;
  setAutoResponseFreshnessForTest(helloAt: number, fresh: boolean): Promise<void>;
  insertFixtureEvents(input: {
    count: number;
    status: string;
    priority?: number;
    deadlineAt?: number | null;
    nextTryAt?: number | null;
    fxPending?: boolean;
    fxDueAt?: number | null;
    receivedAt?: number;
    phase?: string | null;
    startedSeen?: boolean;
    seen?: boolean;
    seenAt?: number;
  }): Promise<{ seqs: number[]; rejected: boolean }>;
  getStageHolder(): Promise<{ seq: number; deadline_at: number } | null>;
  eventStatuses(seqs: number[]): Promise<string[]>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  rowCountsForTest(): Promise<Record<string, number>>;
  seenSequencesForTest(): Promise<Array<{ message_id: string; arrival_seq: number }>>;
  migration10SeenBackfillPlanForTest(): Promise<string[]>;
  subStateForTest(): Promise<Array<{ user_id: string; login: string | null; tier: string; source: string;
    ended_at: number | null; updated_at: number; source_event_at: number; baseline_generation: number }>>;
  setSubStateForTest(rows: Array<{ user_id: string; login?: string | null; tier: "1000" | "2000" | "3000";
    source: "paid" | "gift" | "prime"; ended_at: number | null; updated_at: number;
    source_event_at?: number; baseline_generation?: number }>): Promise<void>;
  totalSqlRowsWrittenForTest(): Promise<number>;
  listCounters(): Promise<Array<{ name: string; label: string; value: number; goal: number | null }>>;
  createCounter(label: string, actor: ChangeActor): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }>;
  updateCounter(name: string, input: { label?: string; goal?: number | null }, actor: ChangeActor): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }
  }>;
  resetCounter(name: string, actor: ChangeActor): Promise<{ ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null } }>;
  deleteCounter(name: string, actor: ChangeActor): Promise<{ ok: boolean; error?: string; rules?: string[] }>;
  setLastChatReplyAtForTest(at: number): Promise<void>;
  followWaveForTest(): Promise<{ active: boolean; ignored: number; started_at: number; below_since: number | null }>;
  streamSnapshotForTest(): Promise<{
    live: boolean | null; session_id: number | null; fetched_at: number | null;
    transition_at: number | null;
    sessions: Array<{ id: number; started_at: number; ended_at: number | null }>;
  }>;
  setUserValidatedAtForTest(at: number): Promise<void>;
  setConfigForTest(patch: Record<string, unknown>): Promise<void>;
  statsForTest(): Promise<Array<{ session_id: number; event_type: string; n: number; amount: number }>>;
  setFollowWaveFixtureForTest(input: {
    threshold: number; windowS: number; recentAt: number[];
    wave: { active: boolean; ignored: number; started_at: number; below_since: number | null };
  }): Promise<void>;
  setBlockTermsForTest(terms: string[]): Promise<void>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown; error?: string;
    delayMs?: number; headers?: Record<string, string> }>): Promise<void>;
  runFxForTest(now?: number): Promise<void>;
  simulateDeletedCounterWithPendingPlanForTest(name: string): Promise<void>;
  processPendingEvaluationsForTest(now?: number): Promise<void>;
  expireFxDeadlineForTest(messageId: string): Promise<void>;
  markFxActionRunningForTest(messageId: string, index: number): Promise<void>;
  setGeneratedChatTextForTest(messageId: string, index: number, text: string): Promise<void>;
  fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string }>>;
  lastTickRequestCountForTest(): Promise<number>;
  tokenRequestsForTest(): Promise<number>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string } |
    { origin: string; apiKey: string; widgetKey: string }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  actionStatus(): Promise<{ last_greet: { at: number; kind: string; reason: string | null } | null;
    greet_failure_reason: string | null; live_since: number | null;
    overlay_socket: { connected: boolean; count: number; ready: boolean; trim_outdated: boolean; order_outdated: boolean; volume_outdated: boolean }; queue_size: number; last_alert: { at: number; type: string } | null }>;
  setThrowNextFxActionForTest(): Promise<void>;
  setThrowCounterActionAfterValueForTest(): Promise<void>;
  setCounterValueForTest(name: string, value: number): Promise<void>;
  setEventStatusForTest(messageId: string, status: "done" | "failed" | "expired" | "queued" | "ignored"): Promise<void>;
  setWebhookTargetFixtureForTest(id: string, url: string): Promise<void>;
  addWebhookTarget(name: string, url: string, actor: ChangeActor): Promise<{ ok: boolean; targetId?: string; error?: string }>;
  listWebhookTargets(): Promise<Array<{ target_id: string; name: string; host: string }>>;
  deleteWebhookTarget(id: string, actor: ChangeActor): { ok: boolean; error?: string };
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setLegacyRuleConditionsForTest(ruleId: number, conditions: { v: 1; all: Array<{ field: string; op: string; value: unknown }> }): Promise<void>;
  failNextIngestAfterEventForTest(): Promise<void>;
  trim(now: number): Promise<number>;
  userCacheCleanupRowsExaminedForTest(): Promise<number>;
  comboWindowReadsForTest(): Promise<number>;
}

function channel(name: string): ChannelTestStub {
  return trackedChannelStub(name) as unknown as ChannelTestStub;
}

describe("worker test lifecycle cleanup", () => {
  it("leaves detached work and an alarm for afterEach", async () => {
    const execution = createExecutionContext();
    executionContexts.add(execution);
    execution.waitUntil(new Promise<void>((resolve) => setTimeout(resolve, 500)).then(() => {
      detachedTestWorkSettled = true;
    }));
    await channel("worker-test-lifecycle").scheduleAlarmForTest(Date.now() + 60_000 * 2);
  });

  it("drains detached work and clears alarms before the next test", async () => {
    const instance = channel("worker-test-lifecycle");
    expect(detachedTestWorkSettled).toBe(true);
    await expect(instance.getAlarmForTest()).resolves.toBeNull();

    detachedTestWorkSettled = false;
    const execution = createExecutionContext();
    executionContexts.add(execution);
    execution.waitUntil(new Promise<void>((resolve) => setTimeout(resolve, 500)).then(() => {
      detachedTestWorkSettled = true;
    }));
    await instance.scheduleAlarmForTest(Date.now() + 60_000 * 2);

    await cleanupWorkerTestEnvironment(channelStubs, executionContexts, testSockets);

    expect(detachedTestWorkSettled).toBe(true);
    await expect(instance.getAlarmForTest()).resolves.toBeNull();
  });

  it("drains detached work with fake timers before restoring real timers", async () => {
    vi.useFakeTimers();
    detachedTestWorkSettled = false;
    const execution = createExecutionContext();
    executionContexts.add(execution);
    execution.waitUntil(new Promise<void>((resolve) => setTimeout(resolve, 500)).then(() => {
      detachedTestWorkSettled = true;
    }));
    const instance = channel("worker-test-lifecycle-fake-timers");
    await instance.scheduleAlarmForTest(Date.now() + 60_000 * 2);

    await cleanupWorkerTestEnvironment(channelStubs, executionContexts, testSockets);

    expect(detachedTestWorkSettled).toBe(true);
    expect(vi.isFakeTimers()).toBe(false);
    await expect(instance.getAlarmForTest()).resolves.toBeNull();
  });

  it("keeps due alarms visible without firing them until a test opts in", async () => {
    const stub = trackedChannelStub(syntheticChannelId());
    const instance = stub as unknown as ChannelTestStub;
    const dueAt = Date.now() - 1_000;
    await instance.scheduleAlarmForTest(dueAt);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(instance.getAlarmForTest()).resolves.toBe(dueAt);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await expect(instance.getAlarmForTest()).resolves.toBeGreaterThan(Date.now());

    await instance.scheduleAlarmForTest(dueAt);
    await fireAlarmsNatively(stub);
    await vi.waitFor(async () => expect(await instance.getAlarmForTest()).toBeGreaterThan(Date.now()));
  });

  it("suppresses alarms before draining fixture work", async () => {
    const phases: string[] = [];
    const stub = {
      setAlarmSuppressionForTest: async (suppress: boolean) => { phases.push(suppress ? "suppress" : "resume"); },
      closeSocketsForTest: async () => { phases.push("close"); await Promise.resolve(); phases.push("close-handlers"); },
      cancelAndDrainAlarmForTest: async () => { phases.push("cancel"); },
      drainBackgroundWorkForTest: async () => { phases.push("background"); },
      drainManualOperationsForTest: async () => { phases.push("manual"); },
      deleteAlarmForTest: async () => { phases.push("delete"); }
    };

    await cleanupWorkerTestEnvironment(new Set([stub]), new Set(), new Set());

    expect(phases).toEqual(["suppress", "close", "close-handlers", "cancel", "background", "manual",
      "background", "delete", "resume"]);
  });
});

async function fallbackRuleId(instance: ChannelTestStub, type: string): Promise<number> {
  const ruleType = type === "channel.subscribe" || type === "channel.subscription.message" ? "alertwerk.sub" : type;
  const response = await instance.fetch(new Request(`https://channel.internal/rules?event_type=${ruleType}`));
  const value = await response.json() as { rules: Array<Record<string, unknown>> };
  const fallback = value.rules.find((rule) => rule.is_fallback === true);
  if (!fallback || !Number.isSafeInteger(fallback.id)) throw new Error(`fallback_rule_missing:${type}`);
  return fallback.id as number;
}

async function setFallbackActions(instance: ChannelTestStub, type: string, actions: unknown[]): Promise<number> {
  const id = await fallbackRuleId(instance, type);
  const parsedActions = actions as Array<{ type?: string }>;
  const playback = parsedActions.filter((action) => action.type === "alert" || action.type === "topfi");
  const alwaysActions = parsedActions.filter((action) => action.type !== "alert" && action.type !== "topfi");
  await instance.setLegacyRuleActionsForTest(id, alwaysActions,
    playback.length ? [{ weight_pct: 100, actions: playback }] : []);
  return id;
}

async function setFallbackAlertTextOverride(instance: ChannelTestStub, type: string, alertId: number,
  textOverride: string): Promise<number> {
  const ruleType = type === "channel.subscribe" || type === "channel.subscription.message" ? "alertwerk.sub" : type;
  const response = await instance.fetch(new Request(`https://channel.internal/rules?event_type=${encodeURIComponent(ruleType)}`));
  const value = await response.json() as { rules: Array<Record<string, unknown>> };
  const rule = value.rules.find((candidate) => candidate.is_fallback === true);
  if (!rule || !Number.isSafeInteger(rule.id) || typeof rule.record_id !== "string" ||
      !Number.isSafeInteger(rule.revision)) throw new Error(`fallback_rule_missing:${type}`);
  const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(rule.id)}`, {
    method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: ruleType, name: rule.name, enabled: rule.enabled, priority: rule.priority,
      conditions: rule.conditions, text_override: textOverride, cooldown_s: rule.cooldown_s,
      cooldown_scope: rule.cooldown_scope, always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }],
      tts_user_text: false, expected_revision: rule.revision,
      expected_record_id: rule.record_id })
  }));
  if (!updated.ok) throw new Error(`fallback_rule_update_failed:${updated.status}`);
  return rule.id as number;
}

async function createRule(instance: ChannelTestStub, input: {
  eventType: string;
  name: string; conditions: Array<{ field: string; op: string; value: unknown }>;
  actions: unknown[]; cooldownS?: number; cooldownScope?: "rule" | "user"; priority?: 0 | 1
}): Promise<number> {
  const isSubscription = input.eventType === "channel.subscribe" || input.eventType === "channel.subscription.message";
  const eventType = isSubscription ? "alertwerk.sub" : input.eventType;
  const actions = input.actions as Array<{ type?: string }>;
  const playback = actions.filter((action) => action.type === "alert" || action.type === "topfi");
  const alwaysActions = actions.filter((action) => action.type !== "alert" && action.type !== "topfi");
  const response = await instance.fetch(new Request("https://channel.internal/rules", {
    method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: eventType, name: input.name, enabled: true, priority: input.priority ?? 0,
      conditions: { v: 1, all: [...(isSubscription ? [{ field: "ctx.sub_kind", op: "eq",
        value: input.eventType === "channel.subscribe" ? "new" : "renewal" }] : []), ...input.conditions] },
      text_override: null, cooldown_s: input.cooldownS ?? 0,
      cooldown_scope: input.cooldownScope ?? "rule", always_actions: alwaysActions,
      choices: playback.length ? [{ weight_pct: 100, actions: playback }] : [], expected_revision: 0 })
  }));
  if (response.status !== 201) throw new Error(`rule_create_failed:${response.status}`);
  const value = await response.json() as { id: number };
  return value.id;
}

function createFollowRule(instance: ChannelTestStub, input: {
  name: string; conditions: Array<{ field: string; op: string; value: unknown }>;
  actions: unknown[]; cooldownS?: number; cooldownScope?: "rule" | "user"; priority?: 0 | 1
}): Promise<number> {
  return createRule(instance, { ...input, eventType: "channel.follow" });
}

async function runTestFx(stub: Parameters<typeof openSocket>[0], instance: ChannelTestStub, type: string,
  version: string, messageId: string, event: Record<string, unknown>, actions: unknown[]): Promise<void> {
  const ruleId = await setFallbackActions(instance, type, actions);
  const result = await instance.ingest(type, version,
    messageId, Date.now(), event, { isTest: true, runFx: true, forceRuleId: ruleId });
  expect(result).toBe("accepted");
  void stub;
  await instance.runFxForTest();
  await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(messageId))
    .toMatchObject({ fx_pending: 0 }));
}

async function replaySource(instance: ChannelTestStub, channelId: string, messageId: string, userId: string,
  userName = "Replay Viewer", scene: Record<string, unknown> = { canvas: { w: 1920, h: 1080 }, layers: [], visible_ms: 5_000 }) {
  const event = fixtureFor("channel.follow", { broadcasterId: channelId, actorId: userId });
  event.user_id = userId;
  event.user_name = userName;
  event.user_login = userName.toLowerCase().replace(/\s+/gu, "_");
  await instance.ingest("channel.follow", "2", messageId, Date.now(), event, { isTest: true });
  await instance.setStoredSceneForTest(messageId, scene);
  await instance.setEventStatusForTest(messageId, "done");
  const row = await instance.eventByMessageIdForTest(messageId);
  if (!row) throw new Error("replay_source_missing");
  return row;
}

describe("ChannelObject schema and seed", () => {
  it("returns enabled rule counts for every event type in one aggregate", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);

    const allRules = await instance.fetch(new Request("https://channel.internal/rules"));
    const allRulesBody = await allRules.json() as { rules: Array<{ event_type: string; enabled: boolean }> };
    const response = await instance.fetch(new Request("https://channel.internal/rules/counts"));
    const body = await response.json() as { counts: Record<string, number> };
    const expected = Object.fromEntries(RULE_EVENT_TYPES.map((eventType) => [eventType,
      allRulesBody.rules.filter((rule) => rule.event_type === eventType && rule.enabled).length]));

    expect(response.status).toBe(200);
    expect(body.counts).toEqual(expected);
    expect(Object.keys(body.counts)).toEqual([...RULE_EVENT_TYPES]);
  });

  it("keeps the application token cache from seeding a channel or scheduling channel cleanup", async () => {
    const appCache = channel("application");
    const schema = await appCache.inspectSchema();

    expect(schema.seededAlerts).toHaveLength(0);
    expect(await appCache.getAlarmForTest()).toBeNull();
  });

  it("ingests a raid once, evaluates the seeded rule, and preserves the first delivery timestamp", async () => {
    const instance = channel("6001");
    await instance.activate("6001");
    const first = await instance.ingest("channel.raid", "1", "raid-message", 123_456,
      { from_broadcaster_user_id: "test-raider", from_broadcaster_user_login: "raider",
        from_broadcaster_user_name: "Raider", to_broadcaster_user_id: "6001", viewers: 5 }, { isTest: true });
    const duplicate = await instance.ingest("channel.raid", "1", "raid-message", 123_456,
      { from_broadcaster_user_id: "test-raider", to_broadcaster_user_id: "6001", viewers: 5 }, { isTest: true });
    const row = await instance.eventByMessageIdForTest("raid-message");

    expect(first).toBe("accepted");
    expect(duplicate).toBe("duplicate");
    expect(row).toMatchObject({ event_type: "channel.raid", occurred_at: 123_456, status: "queued", is_test: 1 });
    expect(JSON.parse(String(row?.plan))).toMatchObject({ actions: [{ type: "alert" }] });
    expect(JSON.parse(String(row?.trace))).toMatchObject({ v: 1, rules: [{ outcome: "matched" }] });
    expect(JSON.parse(String(row?.history))).toEqual([{ status: "queued", phase: null, at: expect.any(Number) }]);
  });

  it("filters and paginates newest events by type, status, origin, time, and user", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const makeFollow = (id: string, name: string) => ({ broadcaster_user_id: channelId, user_id: id,
      user_login: name.toLowerCase().replace(/\s+/gu, "_"), user_name: name, followed_at: new Date().toISOString() });
    await instance.ingest("channel.follow", "2", "log-follow-first", Date.now(), makeFollow("viewer-a", "Alice"), { isTest: true });
    await instance.ingest("channel.follow", "2", "log-follow-second", Date.now(), makeFollow("viewer-b", "Bob"), { isTest: true });

    const filtered = await instance.fetch(new Request("https://channel.internal/events?type=channel.follow&status=queued&test=test&user=bob&limit=1"));
    const filteredBody = await filtered.json() as { events: Array<{ seq: number; user_name: string }>; next_before: number | null };
    expect(filtered.status).toBe(200);
    expect(filteredBody.events.map((entry) => entry.user_name)).toEqual(["Bob"]);
    expect(filteredBody.next_before).toBeNull();

    const paged = await instance.fetch(new Request("https://channel.internal/events?type=channel.follow&test=test&limit=1"));
    const page = await paged.json() as { events: Array<{ seq: number }>; next_before: number | null };
    expect(page.next_before).toBe(page.events[0]?.seq);
    const older = await instance.fetch(new Request(`https://channel.internal/events?type=channel.follow&test=test&limit=1&before=${page.next_before}`));
    expect(await older.json()).toMatchObject({ events: [{ user_name: "Alice" }], next_before: null });
    const realOnly = await instance.fetch(new Request("https://channel.internal/events?test=real"));
    expect(await realOnly.json()).toMatchObject({ events: [] });

    await instance.ingest("channel.follow", "2", "log-underscore-literal", Date.now(),
      makeFollow("viewer-literal", "Wildcard User"), { isTest: true });
    await instance.ingest("channel.follow", "2", "log-underscore-wildcard", Date.now(),
      makeFollow("viewer-wildcard", "WildcardXuser"), { isTest: true });
    const literal = await instance.fetch(new Request("https://channel.internal/events?user=wildcard_"));
    expect(await literal.json()).toMatchObject({ events: [{ user_login: "wildcard_user" }] });

    await instance.ingest("alertwerk.follow_wave", "1", "log-follow-wave-summary", Date.now(), {
      count: 11, started_at: new Date().toISOString(), ended_at: new Date().toISOString()
    }, { isTest: true });
    await instance.setEventPayloadForTest("log-follow-wave-summary", {
      count: 11, started_at: Date.now() - 60_000, ended_at: Date.now()
    });
    const wave = await instance.fetch(new Request("https://channel.internal/events?type=alertwerk.follow_wave&test=test"));
    expect(await wave.json()).toMatchObject({ events: [expect.objectContaining({ summary: "11 neue Follower" })] });
  });

  it("rejects malformed event-log filters with a client error", async () => {
    const instance = channel(syntheticTwitchId());
    for (const query of ["limit=0", "status=unknown", "from=not-a-time", "to=1&from=2"]) {
      const response = await instance.fetch(new Request(`https://channel.internal/events?${query}`));
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toEqual({ error: "invalid_event_filter" });
    }
  });

  it("masks blocked viewer text in the payload and decision trace", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setBlockTermsForTest(["masked viewer"]);
    await createRule(instance, { eventType: "channel.subscription.message", name: "Viewer text check",
      conditions: [{ field: "ctx.message", op: "contains", value: "secret viewer line" }],
      actions: [{ type: "ignore", count_as: null }] });
    const event = fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: "viewer-masked" });
    event.user_name = "Masked Viewer";
    event.user_login = "masked_viewer";
    event.message = { text: "Secret viewer line", emotes: [] };
    const ingested = await instance.ingest("channel.subscription.message", "1", "log-blocked-message", Date.now(), event, { isTest: true });
    expect(ingested).toBe("accepted");
    const source = await instance.eventByMessageIdForTest("log-blocked-message");
    expect(source).not.toBeNull();
    const details = await instance.fetch(new Request(`https://channel.internal/events/${String(source?.seq)}`));
    expect(details.status).toBe(200);
    const detail = await details.json() as { event: { blocked: boolean; payload: { message: { text: string } } };
      trace: { rules: Array<{ conditions: Array<{ field: string; actual: unknown }> }> } };
    expect(detail.event.blocked).toBe(true);
    expect(detail.event.payload.message.text).toBe("[maskiert]");
    expect(detail.trace.rules[0]?.conditions.find((condition) => condition.field === "ctx.message")?.actual)
      .toBe("[maskiert]");
    expect(JSON.stringify(detail)).not.toContain("Secret viewer line");
  });

  it("redacts malformed rows when their identifiable actor is blocked", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setBlockTermsForTest(["masked viewer"]);
    const event = fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: "viewer-malformed" });
    event.user_name = "Masked Viewer";
    event.user_login = "masked_viewer";
    event.message = { text: "Secret malformed line" };

    await expect(instance.ingest("channel.subscription.message", "1", "malformed-blocked-row", Date.now(), event,
      { isTest: true })).resolves.toBe("invalid_input");
    const row = await instance.eventByMessageIdForTest("malformed-blocked-row");
    await instance.setStoredTtsTextForTest("malformed-blocked-row", "Secret malformed TTS line");
    const detailResponse = await instance.fetch(new Request(`https://channel.internal/events/${String(row?.seq)}`));
    const detail = await detailResponse.json() as { event: { blocked: boolean; payload: { message: { text: string } } };
      playback: { tts_text: string } };
    expect(detail.event.blocked).toBe(true);
    expect(detail.event.payload.message.text).toBe("[maskiert]");
    expect(detail.playback.tts_text).toBe("[maskiert]");
    expect(JSON.stringify(detail)).not.toContain("Secret malformed line");
    expect(JSON.stringify(detail)).not.toContain("Secret malformed TTS line");
  });

  it("redacts malformed string message fields for blocked actors", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setBlockTermsForTest(["masked viewer"]);
    const event = fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: "viewer-malformed-string" });
    event.user_name = "Masked Viewer";
    event.user_login = "masked_viewer";
    event.message = "Secret malformed string";

    await expect(instance.ingest("channel.subscription.message", "1", "malformed-blocked-string", Date.now(), event,
      { isTest: true })).resolves.toBe("invalid_input");
    const row = await instance.eventByMessageIdForTest("malformed-blocked-string");
    const detailResponse = await instance.fetch(new Request(`https://channel.internal/events/${String(row?.seq)}`));
    const detail = await detailResponse.json() as { event: { blocked: boolean; payload: { message: string } } };
    expect(detail.event.blocked).toBe(true);
    expect(detail.event.payload.message).toBe("[maskiert]");
    expect(JSON.stringify(detail)).not.toContain("Secret malformed string");
  });

  it("returns unindexed TTS diagnostics in event details", async () => {
    const instance = channel(syntheticTwitchId());
    const fixture = await instance.insertFixtureEvents({ count: 1, status: "done" });
    const messageId = `fixture-${fixture.seqs[0]}`;
    await instance.setStoredRenderFxForTest(messageId, [{ type: "tts", reason: "policy" }]);

    const response = await instance.fetch(new Request(`https://channel.internal/events/${String(fixture.seqs[0])}`));
    const detail = await response.json() as { actions: Array<Record<string, unknown>> };

    expect(detail.actions).toContainEqual(expect.objectContaining({ type: "tts", state: "failed", reason: "policy" }));
  });

  it("reports playback completion time from terminal history after later FX updates", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleId = await setFallbackActions(instance, "channel.follow", [
      { type: "alert", alert_id: alerts.alerts[0]!.id }, { type: "counter", counter: "playback_time", delta: 1 }
    ]);
    await instance.ingest("channel.follow", "2", "playback-time-after-fx", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-playback-time" }),
      { isTest: true, forceRuleId: ruleId });
    await instance.setEventStatusForTest("playback-time-after-fx", "done");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await instance.markFxActionRunningForTest("playback-time-after-fx", 1);

    const row = await instance.eventByMessageIdForTest("playback-time-after-fx");
    const storedRender = JSON.parse(String(row?.render)) as { at: number };
    const response = await instance.fetch(new Request(`https://channel.internal/events/${String(row?.seq)}`));
    const detail = await response.json() as {
      actions: Array<{ type: string; at: number | null }>;
      history: Array<{ status: string; phase: string | null; at: number | null }>;
    };
    const terminalAt = [...detail.history].reverse().find((entry) => entry.status === "done" && entry.phase === null)?.at;

    expect(terminalAt).toEqual(expect.any(Number));
    expect(storedRender.at).not.toBe(terminalAt);
    expect(detail.actions.find((action) => action.type === "alert")).toMatchObject({ type: "alert", at: terminalAt });
  });

  it("keeps stored decision traces within the byte budget when expiry changes the reason", async () => {
    const instance = channel(syntheticTwitchId());
    const fixture = await instance.insertFixtureEvents({ count: 1, status: "pending_eval", receivedAt: 0 });
    const messageId = `fixture-${fixture.seqs[0]}`;
    const encoder = new TextEncoder();
    const trace = boundDecisionTrace({ v: 1, checked_at: Date.now(), blocked: false, reason: "pending_eval",
      rules: Array.from({ length: 80 }, (_value, index) => ({
        id: index + 1, name: `Rule ${String(index)}`, position: index,
        conditions: Array.from({ length: 12 }, () => ({ field: "twitch.user_name", op: "eq" as const,
          result: "false" as const, actual: "x".repeat(160) })),
        outcome: index === 79 ? "matched" as const : "miss" as const
      })) });
    const traceBytes = (): number => encoder.encode(JSON.stringify(trace)).byteLength;
    while (traceBytes() < 8_189) {
      let adjusted = false;
      for (const rule of trace.rules) {
        const originalName = rule.name;
        for (let length = originalName.length + 1; length <= 80; length += 1) {
          rule.name = "x".repeat(length);
          if (traceBytes() <= 8_189) adjusted = true;
          else { rule.name = originalName; break; }
          if (traceBytes() === 8_189) break;
        }
        if (traceBytes() === 8_189) break;
      }
      if (traceBytes() === 8_189) break;
      if (!adjusted) break;
    }
    expect(traceBytes()).toBe(8_189);
    await instance.setStoredTraceForTest(messageId, trace);

    await instance.trim(Date.now() + 1);

    const expired = await instance.eventByMessageIdForTest(messageId);
    expect(expired).toMatchObject({ status: "expired" });
    expect(encoder.encode(String(expired?.trace)).byteLength).toBeLessThanOrEqual(8_192);
  });

  it("applies the seeded follow cooldown per user but skips it for test events", async () => {
    const instance = channel("6002");
    await instance.activate("6002");
    const event = {
      broadcaster_user_id: "6002", user_id: "viewer-a", user_login: "viewer_a",
      user_name: "Viewer A", followed_at: new Date().toISOString()
    };

    await instance.ingest("channel.follow", "2", "follow-one", 100_000, event);
    await instance.ingest("channel.follow", "2", "follow-two", 101_000, event);
    await instance.ingest("channel.follow", "2", "follow-test", 102_000, event, { isTest: true });

    await expect(instance.eventByMessageIdForTest("follow-one")).resolves.toMatchObject({ status: "queued" });
    await expect(instance.eventByMessageIdForTest("follow-two")).resolves.toMatchObject({ status: "cooldown" });
    await expect(instance.eventByMessageIdForTest("follow-test")).resolves.toMatchObject({ status: "queued", is_test: 1 });
  });

  describe("gift system filters", () => {
    async function giftChannel(config: Record<string, unknown>) {
      const channelId = syntheticChannelId();
      const instance = channel(channelId);
      await instance.activate(channelId);
      await instance.suppressAlarmsForTest(true);
      const current = await instance.fetch(new Request("https://channel.internal/config"));
      const { revision } = await current.json() as { revision: number };
      const saved = await instance.fetch(new Request("https://channel.internal/config", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: revision, ...config })
      }));
      expect(saved.status, await saved.clone().text()).toBe(200);
      return { channelId, instance };
    }
    const gift = (channelId: string, extra: Record<string, unknown>) => ({
      broadcaster_user_id: channelId, broadcaster_user_login: "fixture_channel",
      broadcaster_user_name: "Fixture Channel", tier: "1000", total: 2, cumulative_total: 2, ...extra
    });
    const viewerGift = { user_id: "6031", user_login: "fixture_viewer", user_name: "Fixture Viewer", is_anonymous: false };
    const anonymousGift = { user_id: null, user_login: null, user_name: null, is_anonymous: true };
    const platformGift = { user_id: "6032", user_login: "fixture_platform", user_name: "Fixture Platform", is_anonymous: false };

    it("ignores platform gifts once platform_gift_user_id is set and lets viewer gifts through", async () => {
      const { channelId, instance } = await giftChannel({ platform_gift_user_id: "6032" });
      await instance.ingest("channel.subscription.gift", "1", "pg-platform", Date.now(), gift(channelId, platformGift));
      await instance.ingest("channel.subscription.gift", "1", "pg-viewer", Date.now(), gift(channelId, viewerGift));
      const platform = await instance.eventByMessageIdForTest("pg-platform");
      expect(platform).toMatchObject({ status: "ignored" });
      expect(JSON.parse(String(platform?.render))).toMatchObject({ fx: [{ type: "system", reason: "platform_gift" }] });
      await expect(instance.eventByMessageIdForTest("pg-viewer")).resolves.toMatchObject({ status: "queued" });
      expect(await instance.statsForTest()).toEqual([{ session_id: 0, event_type: "channel.subscription.gift", n: 1, amount: 2 }]);
    });

    it("does not filter platform gifts after platform_gift_user_id is cleared", async () => {
      const { channelId, instance } = await giftChannel({ platform_gift_user_id: "6032" });
      const current = await (await instance.fetch(new Request("https://channel.internal/config"))).json() as { revision: number };
      const cleared = await instance.fetch(new Request("https://channel.internal/config", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: current.revision, platform_gift_user_id: null })
      }));
      expect(await cleared.json()).toMatchObject({ config: { platform_gift_user_id: null } });
      await instance.ingest("channel.subscription.gift", "1", "pg-off", Date.now(), gift(channelId, platformGift));
      await expect(instance.eventByMessageIdForTest("pg-off")).resolves.toMatchObject({ status: "queued" });
    });

    it("ignores anonymous gifts only while suppress_anonymous_gifts is on", async () => {
      const on = await giftChannel({ suppress_anonymous_gifts: true });
      await on.instance.ingest("channel.subscription.gift", "1", "an-on", Date.now(), gift(on.channelId, anonymousGift));
      await on.instance.ingest("channel.subscription.gift", "1", "an-viewer", Date.now(), gift(on.channelId, viewerGift));
      const ignored = await on.instance.eventByMessageIdForTest("an-on");
      expect(ignored).toMatchObject({ status: "ignored" });
      expect(JSON.parse(String(ignored?.render))).toMatchObject({ fx: [{ type: "system", reason: "anonymous_gift" }] });
      await expect(on.instance.eventByMessageIdForTest("an-viewer")).resolves.toMatchObject({ status: "queued" });
      expect(await on.instance.statsForTest()).toEqual([{ session_id: 0, event_type: "channel.subscription.gift", n: 1, amount: 2 }]);

      const off = await giftChannel({});
      await off.instance.ingest("channel.subscription.gift", "1", "an-off", Date.now(), gift(off.channelId, anonymousGift));
      await expect(off.instance.eventByMessageIdForTest("an-off")).resolves.toMatchObject({ status: "queued" });
    });

    it("keeps counting gift recipients while the gifter is suppressed", async () => {
      const { channelId, instance } = await giftChannel({ suppress_anonymous_gifts: true });
      await instance.ingest("channel.subscription.gift", "1", "an-bomb", Date.now(), gift(channelId, anonymousGift));
      await instance.ingest("channel.subscribe", "1", "an-recipient", Date.now(), {
        broadcaster_user_id: channelId, user_id: "6033", user_login: "fixture_recipient", user_name: "Fixture Recipient",
        tier: "1000", is_gift: true
      });
      await expect(instance.eventByMessageIdForTest("an-bomb")).resolves.toMatchObject({ status: "ignored" });
      await expect(instance.eventByMessageIdForTest("an-recipient")).resolves.toMatchObject({ status: "ignored" });
      expect(await instance.statsForTest()).toEqual([{ session_id: 0, event_type: "channel.subscribe", n: 1, amount: 1 }]);
    });

    it("starts new channels with both filters off and validates the new config keys", async () => {
      const channelId = syntheticChannelId();
      const instance = channel(channelId);
      await instance.activate(channelId);
      const read = async () => await (await instance.fetch(new Request("https://channel.internal/config"))).json() as
        { config: Record<string, unknown>; revision: number };
      const first = await read();
      expect(first.config).toMatchObject({ platform_gift_user_id: null, suppress_anonymous_gifts: false });
      const put = (body: Record<string, unknown>) => instance.fetch(new Request("https://channel.internal/config", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body)
      }));
      for (const bad of [{ platform_gift_user_id: 6032 }, { platform_gift_user_id: "" }, { platform_gift_user_id: "abc" },
        { platform_gift_user_id: "12 3" }, { platform_gift_user_id: "1".repeat(26) }, { platform_gift_user_id: false }]) {
        const response = await put({ expected_revision: first.revision, ...bad });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "validation_failed",
          fields: [expect.objectContaining({ field: "platform_gift_user_id", code: "twitch_id" })] });
      }
      for (const bad of ["true", 1, null]) {
        const response = await put({ expected_revision: first.revision, suppress_anonymous_gifts: bad });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          fields: [expect.objectContaining({ field: "suppress_anonymous_gifts", code: "boolean" })] });
      }
      expect((await read()).revision).toBe(first.revision);
      const stale = await put({ expected_revision: first.revision - 1, suppress_anonymous_gifts: true });
      expect(stale.status).toBe(409);
      const ok = await put({ expected_revision: first.revision, platform_gift_user_id: "6032", suppress_anonymous_gifts: true });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ config: { platform_gift_user_id: "6032", suppress_anonymous_gifts: true },
        revision: first.revision + 1 });
    });
  });

  it("logs a gift bomb once for the gifter and counts recipients without alerting them", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const broadcaster = {
      broadcaster_user_id: channelId, broadcaster_user_login: "fixture_channel",
      broadcaster_user_name: "Fixture Channel"
    };

    await instance.ingest("channel.subscription.gift", "1", "gift-fixture", Date.now(), {
      ...broadcaster, user_id: "fixture-gifter", user_login: "fixture_gifter", user_name: "Fixture Gifter",
      tier: "1000", total: 3, cumulative_total: 3, is_anonymous: false
    });
    await instance.ingest("channel.subscribe", "1", "gift-recipient-fixture", Date.now(), {
      ...broadcaster, user_id: "6021", user_login: "fixture_recipient", user_name: "Fixture Recipient",
      tier: "1000", is_gift: true
    });

    await expect(instance.eventByMessageIdForTest("gift-fixture")).resolves.toMatchObject({
      status: "queued", event_type: "channel.subscription.gift"
    });
    const recipient = await instance.eventByMessageIdForTest("gift-recipient-fixture");
    expect(recipient).toMatchObject({ status: "ignored", event_type: "channel.subscribe" });
    expect(JSON.parse(String(recipient?.render))).toMatchObject({ fx: [{ type: "system", reason: "gift_recipient" }] });
    await expect(instance.subStateForTest()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "6021", tier: "1000", source: "gift", ended_at: null })
    ]));
    expect(await instance.statsForTest()).toEqual(expect.arrayContaining([
      { session_id: 0, event_type: "channel.subscription.gift", n: 1, amount: 3 },
      { session_id: 0, event_type: "channel.subscribe", n: 1, amount: 1 }
    ]));
  });

  it("starts a follow wave after the seeded threshold and never includes test follows", async () => {
    const instance = channel("6003");
    await instance.activate("6003");
    for (let index = 0; index < 11; index += 1) {
      await instance.ingest("channel.follow", "2", `wave-${index}`, 200_000 + index, {
        broadcaster_user_id: "6003", user_id: `viewer-${index}`, user_login: `viewer_${index}`,
        user_name: `Viewer ${index}`, followed_at: new Date().toISOString()
      });
    }
    await instance.ingest("channel.follow", "2", "wave-test", 300_000, {
      broadcaster_user_id: "6003", user_id: "test-user", user_login: "test_user", user_name: "Test",
      followed_at: new Date().toISOString()
    }, { isTest: true });

    await expect(instance.eventByMessageIdForTest("wave-9")).resolves.toMatchObject({ status: "queued" });
    await expect(instance.eventByMessageIdForTest("wave-10")).resolves.toMatchObject({ status: "ignored" });
    await expect(instance.eventByMessageIdForTest("wave-test")).resolves.toMatchObject({ status: "queued", is_test: 1 });
    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: true, ignored: 1 });
  });

  it("rejects invalid ingest input", async () => {
    const instance = channel("ingest-invalid");
    expect(await instance.ingest("not-an-event", "1", "test-2", Date.now(), {})).toBe("invalid_input");
    await instance.activate("7641");
    expect(await instance.ingest("channel.raid", "1", "missing-required-viewers", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "fixture_raider",
      from_broadcaster_user_name: "Fixture Raider", to_broadcaster_user_id: "7641"
    })).toBe("invalid_input");
    await expect(instance.eventByMessageIdForTest("missing-required-viewers")).resolves.toMatchObject({
      status: "failed", payload: expect.stringContaining("to_broadcaster_user_id")
    });
    expect(await instance.ingest("channel.raid", "1", "wrong-type-viewers", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "fixture_raider",
      from_broadcaster_user_name: "Fixture Raider", to_broadcaster_user_id: "7641", viewers: "many"
    })).toBe("invalid_input");
    await expect(instance.eventByMessageIdForTest("wrong-type-viewers")).resolves.toMatchObject({
      status: "failed", render: expect.stringContaining('"field":"viewers"')
    });
    expect(await instance.ingest("channel.raid", "1", "wrong-type-viewers", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "fixture_raider",
      from_broadcaster_user_name: "Fixture Raider", to_broadcaster_user_id: "7641", viewers: "many"
    })).toBe("duplicate");
  });

  it("accepts only owned, current subscriptions and clears an owned authorization revocation", async () => {
    const instance = channel("6008");
    await (env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>
    }).touchUser("6008", "revoked_channel");
    await instance.activate("6008");
    await instance.setEventSubState({ ids: ["owned-follow"], observedIds: ["observed-follow"] });
    const condition = { broadcaster_user_id: "6008", moderator_user_id: "6008" };

    await expect(instance.hasEventSub("owned-follow", "channel.follow", "2", condition)).resolves.toBe(true);
    await expect(instance.hasEventSub("foreign-follow", "channel.follow", "2", condition)).resolves.toBe(false);
    await expect(instance.hasEventSub("owned-follow", "channel.follow", "2", {
      broadcaster_user_id: "6008", moderator_user_id: "9999"
    })).resolves.toBe(false);
    await expect(instance.hasEventSub("observed-follow", "channel.follow", "2", condition)).resolves.toBe(true);
    await expect(instance.onRevocation("channel.follow", "2", condition, "authorization_revoked", "owned-follow"))
      .resolves.toBe("handled");
    await expect(instance.getEventSubState()).resolves.toEqual({ ids: [], observedIds: ["observed-follow"] });
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "reauthorize" });
    await expect(instance.hasEventSub("owned-follow", "channel.follow", "2", condition)).resolves.toBe(false);
    await instance.onRevocation("channel.follow", "2", condition, "webhook_callback_verification_failed", "observed-follow");
    await expect(instance.getEventSubState()).resolves.toEqual({ ids: [] });
  });

  it("removes suspended chat subscriptions from a fresh state without restoring revoked ids", () => {
    const freshState = {
      ids: ["remaining-owned"],
      observedIds: ["remaining-observed"],
      secretVersions: { "remaining-owned": "a".repeat(64) }
    };
    expect(removeEventSubIds(freshState, new Set(["suspended-chat", "revoked-owned", "revoked-observed"])))
      .toEqual(freshState);
  });

  it("does not let an in-flight subscription reconcile restore an ID removed by revocation", async () => {
    const instance = channel("6014");
    await instance.activate("6014");
    const condition = { broadcaster_user_id: "6014", moderator_user_id: "6014" };
    await instance.setEventSubState({ ids: ["owned-follow"] });
    const reconcile = await instance.beginEventSubReconcile();
    if (!reconcile) throw new Error("expected_active_channel_reconcile");

    await instance.onRevocation("channel.follow", "2", condition, "webhook_callback_verification_failed", "owned-follow");
    await expect(instance.persistEventSubState(reconcile.generation, reconcile.state)).resolves.toBe(false);
    await expect(instance.getEventSubState()).resolves.toEqual({ ids: [] });
    await instance.endEventSubReconcile(reconcile.leaseId, true);
  });

  it("keeps the invalidation marker pending after a Directory failure and clears it on retry", async () => {
    let pending = true;
    const bump = vi.fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error("temporary_directory_failure"))
      .mockResolvedValueOnce(1);
    const clear = () => { pending = false; };

    await expect(retryEpochInvalidation(bump, clear)).resolves.toBe(false);
    expect(pending).toBe(true);
    await expect(retryEpochInvalidation(bump, clear)).resolves.toBe(true);
    expect(pending).toBe(false);
    expect(bump).toHaveBeenCalledTimes(2);
  });

  it("filters WebSocket owners after ninety seconds without an automatic pong", () => {
    const now = Date.now();
    expect(socketAutoResponseIsFresh(null, now)).toBe(true);
    expect(socketAutoResponseIsFresh(null, now, now - 90_001)).toBe(false);
    expect(socketAutoResponseIsFresh(new Date(now - 90_000), now)).toBe(true);
    expect(socketAutoResponseIsFresh(new Date(now - 90_001), now)).toBe(false);
  });

  it("schedules a bounded channel alarm after a recoverable EventSub revocation", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const condition = { broadcaster_user_id: channelId, moderator_user_id: channelId };
    await instance.setEventSubState({ ids: ["recoverable-follow"] });
    await expect(instance.onRevocation("channel.follow", "2", condition,
      "notification_failures_exceeded", "recoverable-follow")).resolves.toBe("handled");
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "retrying" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/oauth2/token")
      ? Response.json({ access_token: "fixture-app-token", expires_in: 3600 })
      : new Response(null, { status: 503 })));
    await instance.scheduleAlarmForTest(Date.now() + 5_001);

    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "retrying" });
  });

  it("reconciles desired rule types under TEST_MODE, preserves backoff on no-op edits, and continues after Helix failures", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const createdTypes: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/oauth2/token")) {
        const body = String(init?.body ?? "");
        return body.includes("grant_type=client_credentials")
          ? Response.json({ access_token: "test-app-token", expires_in: 3600 })
          : new Response(null, { status: 400 });
      }
      if (url.includes("/eventsub/subscriptions") && method === "GET") return Response.json({ data: [] });
      if (url.includes("/eventsub/subscriptions") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { type: string; version: string; condition: Record<string, unknown> };
        createdTypes.push(body.type);
        if (body.type === "channel.follow") return new Response(null, { status: 503 });
        return Response.json({ data: [{ id: `owned-${body.type}`, status: "enabled", ...body }] }, { status: 202 });
      }
      throw new Error(`unexpected_helix_request:${method}:${url}`);
    }));
    await instance.activate(channelId);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.hype_train.progress"));
    const rulesBody = await rulesResponse.json() as { rules: Array<{
      id: number; record_id: string; revision: number; name: string; is_fallback: boolean
    }> };
    const fallback = rulesBody.rules.find((rule) => rule.is_fallback)!;
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertsBody = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const update = (revision: number, name: string, actions: unknown[]) => instance.fetch(new Request(
      `https://channel.internal/rules/${fallback.id}`, { method: "PUT",
        headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "channel.hype_train.progress", name, enabled: true, priority: 0,
          conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [{ type: "ignore", count_as: null }],
          choices: [{ weight_pct: 100, actions }], expected_revision: revision, expected_record_id: fallback.record_id })
    }));
    const enabled = await update(1, "Actionable fallback", [{ type: "alert", alert_id: alertsBody.alerts[0]!.id }]);
    expect(enabled.status).toBe(200);
    expect(await instance.eventSubTypes()).toContain("channel.hype_train.progress");
    const retryBeforeNoOp = await instance.eventSubRetryForTest();
    expect(retryBeforeNoOp).toMatchObject({ attempt: 0, reason: "rules" });
    const noOp = await update(2, "Renamed without type change", [{ type: "alert", alert_id: alertsBody.alerts[0]!.id }]);
    expect(noOp.status).toBe(200);
    expect(await instance.eventSubRetryForTest()).toEqual(retryBeforeNoOp);
    const chatRulesResponse = await instance.fetch(new Request(
      "https://channel.internal/rules?event_type=channel.chat.message"));
    const chatRules = await chatRulesResponse.json() as { rules: Array<{ is_fallback: boolean; always_actions: unknown[] }> };
    expect(chatRules.rules.find((rule) => rule.is_fallback)?.always_actions).toEqual([
      { type: "ignore", count_as: null }
    ]);
    expect(await instance.eventSubTypes()).not.toContain("channel.chat.message");

    await runDurableObjectAlarm(stub);
    expect(createdTypes.slice(0, 2)).toEqual(["stream.online", "stream.offline"]);
    expect(createdTypes).toContain("channel.follow");
    expect(createdTypes).toContain("channel.raid");
    expect(createdTypes).toContain("channel.hype_train.progress");
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({
      status: "partial", failedTypes: ["channel.follow"]
    });
  });

  it("keeps the follow subscription while an actionable follow-wave rule depends on it", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    expect(await instance.eventSubTypes()).toContain("channel.follow");

    const response = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const rules = await response.json() as { rules: Array<{
      id: number; record_id: string; revision: number; name: string; is_fallback: boolean
    }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    const updated = await instance.fetch(new Request(`https://channel.internal/rules/${fallback.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", name: fallback.name, enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: fallback.revision,
        expected_record_id: fallback.record_id })
    }));

    expect(updated.status).toBe(200);
    expect(await instance.eventSubTypes()).toContain("channel.follow");
    expect(await instance.eventSubTypes()).toContain("stream.online");
  });

  it("adds auxiliary EventSub subscriptions exactly when channel.subscribe is useful", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    expect(await instance.eventSubTypes()).toEqual(expect.arrayContaining([
      "channel.subscribe", "channel.subscription.end", "channel.chat.notification"
    ]));

    const response = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await response.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    await instance.setLegacyRuleActionsForTest(fallback.id, [{ type: "ignore", count_as: null }]);
    expect(await instance.eventSubTypes()).not.toContain("channel.subscription.end");
    expect(await instance.eventSubTypes()).not.toContain("channel.chat.notification");

    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    await instance.setLegacyRuleActionsForTest(fallback.id, [{ type: "alert", alert_id: alerts.alerts[0]!.id }]);
    expect(await instance.eventSubTypes()).toEqual(expect.arrayContaining([
      "channel.subscription.end", "channel.chat.notification"
    ]));
  });

  it("reconciles both Twitch subscription types when creating or enabling a combined Sub rule", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    await instance.setLegacyRuleActionsForTest(fallback.id, [{ type: "ignore", count_as: null }]);

    const newRule = { event_type: "alertwerk.sub", name: "Renewal", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
      expected_revision: 0 };
    const beforeCreate = await instance.eventSubRetryForTest();
    const createdResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(newRule)
    }));
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { id: number; revision: number; record_id: string };
    expect(await instance.eventSubTypes()).toEqual(expect.arrayContaining([
      "channel.subscribe", "channel.subscription.message"
    ]));
    expect(await instance.eventSubRetryForTest()).not.toEqual(beforeCreate);

    const updateRule = (enabled: boolean, revision: number) => instance.fetch(new Request(
      `https://channel.internal/rules/${created.id}`, { method: "PUT",
        headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ ...newRule, enabled, expected_revision: revision,
          expected_record_id: created.record_id })
    }));
    const beforeDisable = await instance.eventSubRetryForTest();
    expect((await updateRule(false, created.revision)).status).toBe(200);
    expect(await instance.eventSubTypes()).not.toContain("channel.subscribe");
    expect(await instance.eventSubRetryForTest()).not.toEqual(beforeDisable);

    const beforeEnable = await instance.eventSubRetryForTest();
    expect((await updateRule(true, created.revision + 1)).status).toBe(200);
    expect(await instance.eventSubTypes()).toEqual(expect.arrayContaining([
      "channel.subscribe", "channel.subscription.message"
    ]));
    expect(await instance.eventSubRetryForTest()).not.toEqual(beforeEnable);
  });

  it("keeps subscription-message state source only for an active same-tier resub", async () => {
    const channelId = syntheticChannelId();
    const userId = "7444";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setSubStateForTest([{ user_id: userId, tier: "1000", source: "prime",
      ended_at: null, updated_at: Date.now() }]);
    const message = (tier: "1000" | "3000") => ({ ...fixtureFor("channel.subscription.message", {
      broadcasterId: channelId, actorId: userId
    }), tier });

    await instance.ingest("channel.subscription.message", "1", "fixture-prime-resub", Date.now(), message("1000"));
    await expect(instance.subStateForTest()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: userId, tier: "1000", source: "prime", ended_at: null })
    ]));
    await instance.ingest("channel.subscription.message", "1", "fixture-tier-change-resub", Date.now(), message("3000"));
    await expect(instance.subStateForTest()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: userId, tier: "3000", source: "paid", ended_at: null })
    ]));
  });

  it("does not admit chat for a silent fallback with only a zero-weight alert choice", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.chat.message"));
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };

    await instance.setLegacyRuleActionsForTest(fallback.id, [{ type: "ignore", count_as: "subs" }], [
      { weight_pct: 0, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }
    ]);

    expect(await instance.eventSubTypes()).not.toContain("channel.chat.message");
    await expect(instance.chatRuleState()).resolves.toMatchObject({ enabled: false });
  });

  it("enables an available counter fallback and updates its event subscription", async () => {
    const instance = channel("7671");
    await instance.activate("7671");
    const beforeRetry = await instance.eventSubRetryForTest();
    const response = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.hype_train.progress"));
    const rules = await response.json() as { rules: Array<{ id: number; revision: number; record_id: string; is_fallback: boolean }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    const update = await instance.fetch(new Request(`https://channel.internal/rules/${fallback.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.hype_train.progress", name: "Later action", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "counter", counter: "later", delta: 1 }], choices: [],
        expected_revision: fallback.revision, expected_record_id: fallback.record_id })
    }));
    expect(update.status, await update.clone().text()).toBe(200);
    expect(await instance.eventSubTypes()).toContain("channel.hype_train.progress");
    expect(await instance.eventSubRetryForTest()).not.toEqual(beforeRetry);
  });

  it("defers a due EventSub retry without consuming an attempt while the lease is busy", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 60 * 60_000));
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.queueEventSubReconcileForTest();
    const queued = await instance.eventSubRetryForTest();
    if (!queued) throw new Error("expected_queued_eventsub_retry");
    const lease = await instance.beginEventSubReconcile();
    if (!lease) throw new Error("expected_eventsub_reconcile_lease");

    vi.setSystemTime(new Date(Number(queued.nextAt) + 1));
    await instance.scheduleAlarmForTest(Number(queued.nextAt));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const deferred = await instance.eventSubRetryForTest();
    expect(deferred).toMatchObject({ attempt: queued.attempt, generation: queued.generation,
      reason: queued.reason });
    expect(Number(deferred?.nextAt)).toBeGreaterThan(Date.now());
    await instance.endEventSubReconcile(lease.leaseId, true);
  });

  it("releases a disabled chat slot during local EventSub reconciliation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    const channelId = syntheticChannelId();
    const login = `local_chat_${syntheticChannelSequence}`;
    const directory = env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>;
      addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
      setStatus(channelId: string, status: "active"): Promise<unknown>;
      syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
      chatSlotCommitted(channelId: string): Promise<boolean>;
      chatSlotEnabled(channelId: string): Promise<boolean>;
    };
    await directory.touchUser(channelId, login);
    await directory.addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    await directory.setStatus(channelId, "active");
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const createdResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Local chat", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { id: number; record_id: string; revision: number };
    const activeState = await instance.chatRuleState();
    expect(await directory.syncChatSlot(channelId, true, activeState.revision)).toBe(true);
    await instance.setEventSubState({ ids: ["owned-chat-subscription"] });

    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = init.method ?? "GET";
      calls.push(`${method}:${url.pathname}`);
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [{ id: "owned-chat-subscription", type: "channel.chat.message", version: "1",
          status: "enabled", condition: { broadcaster_user_id: channelId, user_id: channelId },
          transport: { method: "webhook", callback: "https://old.alertwerk.test/eventsub" } }] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown> & { type: string };
        return Response.json({ data: [{ id: `owned-${body.type}`, status: "enabled", ...body }] }, { status: 202 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "DELETE") return new Response(null, { status: 204 });
      throw new Error(`unexpected_local_reconcile_request:${method}:${url.pathname}`);
    }));
    const disabledResponse = await instance.fetch(new Request(`https://channel.internal/rules/${created.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Local chat", enabled: false,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }],
        expected_revision: created.revision, expected_record_id: created.record_id })
    }));
    expect(disabledResponse.status).toBe(200);
    expect(await instance.chatRuleState()).toMatchObject({ enabled: false });
    expect(await instance.eventSubTypes()).not.toContain("channel.chat.message");
    expect(await instance.eventSubRetryForTest()).not.toBeNull();
    const queuedRetry = await instance.eventSubRetryForTest();
    if (!queuedRetry) throw new Error("expected_local_retry_marker");
    const retryAt = Number(queuedRetry.nextAt);
    vi.setSystemTime(new Date(retryAt + 1));
    await instance.scheduleAlarmForTest(retryAt);
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "ok" });
    expect(calls.some((call) => call.startsWith("DELETE:/helix/eventsub/subscriptions")), calls.join("; ")).toBe(true);
    expect(await directory.chatSlotCommitted(channelId)).toBe(false);
    expect(await directory.chatSlotEnabled(channelId)).toBe(false);
    await expect(instance.getEventSubState()).resolves.not.toMatchObject({
      ids: expect.arrayContaining(["owned-chat-subscription"])
    });
  });

  it("keeps an ambiguous chat create observed instead of deleting an unowned subscription", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 60 * 60_000));
    const channelId = syntheticChannelId();
    const login = `lost_chat_${syntheticChannelSequence}`;
    const directory = env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>;
      addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
      setStatus(channelId: string, status: "active"): Promise<unknown>;
      reserveChatSlot(channelId: string, reservationId: string): Promise<boolean>;
      commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
      syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
      chatSlotEnabled(channelId: string): Promise<boolean>;
      allChannels(): Promise<Array<{ channelId: string; status: string }>>;
    };
    await directory.touchUser(channelId, login);
    await directory.addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    await directory.setStatus(channelId, "active");
    const reservationId = crypto.randomUUID();
    expect(await directory.reserveChatSlot(channelId, reservationId)).toBe(true);
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const remote = new Map<string, Record<string, unknown>>();
    let rejectNextSubscriptionList = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        if (rejectNextSubscriptionList) {
          rejectNextSubscriptionList = false;
          return new Response(null, { status: 401 });
        }
        return Response.json({ data: [...remote.values()] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown> & { type: string };
        const id = body.type === "channel.chat.message" ? "accepted-chat-response-lost" : `owned-${body.type}`;
        remote.set(id, { id, status: "enabled", ...body });
        if (body.type === "channel.chat.message") throw new Error("response_lost_after_accept");
        return Response.json({ data: [{ id }] }, { status: 202 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "DELETE") {
        remote.delete(url.searchParams.get("id") ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected_uncertain_create_request:${method}:${url.pathname}`);
    }));
    await instance.activate(channelId);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Lost create response", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(created.status).toBe(201);
    const chatState = await instance.chatRuleState();
    expect(await directory.commitChatSlotReservation(channelId, reservationId, chatState.revision)).toBe(true);
    const retry = await instance.eventSubRetryForTest();
    if (!retry) throw new Error("expected_chat_retry");
    vi.setSystemTime(new Date(Number(retry.nextAt)));
    await instance.scheduleAlarmForTest(Number(retry.nextAt));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(remote.has("accepted-chat-response-lost")).toBe(true);
    await expect(instance.getEventSubState()).resolves.toMatchObject({
      ids: expect.not.arrayContaining(["accepted-chat-response-lost"])
    });

    rejectNextSubscriptionList = true;
    const suspension = instance.setSuspended(true, null, testActor);
    await vi.advanceTimersByTimeAsync(EVENTSUB_RECONCILE_LEASE_TTL_MS + 1);
    await suspension;
    expect(remote.has("accepted-chat-response-lost")).toBe(true);
    await expect(instance.getEventSubState()).resolves.toMatchObject({
      ids: expect.not.arrayContaining(["accepted-chat-response-lost"]),
      observedIds: expect.arrayContaining(["accepted-chat-response-lost"])
    });
    expect(await instance.tokenRequestsForTest()).toBeGreaterThan(1);
    expect(await directory.chatSlotEnabled(channelId)).toBe(false);
    expect(await directory.allChannels()).toEqual(expect.arrayContaining([
      expect.objectContaining({ channelId, status: "suspended" })
    ]));
  });

  it("keeps a conflicting chat subscription observed through suspension", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 60 * 60_000));
    const channelId = syntheticChannelId();
    const login = `conflict_chat_${syntheticChannelSequence}`;
    const directory = env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>;
      addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
      setStatus(channelId: string, status: "active"): Promise<unknown>;
      reserveChatSlot(channelId: string, reservationId: string): Promise<boolean>;
      commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
      syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
      chatSlotEnabled(channelId: string): Promise<boolean>;
    };
    await directory.touchUser(channelId, login);
    await directory.addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    await directory.setStatus(channelId, "active");
    const reservationId = crypto.randomUUID();
    expect(await directory.reserveChatSlot(channelId, reservationId)).toBe(true);
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const remote = new Map<string, Record<string, unknown>>();
    let postConflict = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [...remote.values()] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown> & { type: string };
        if (body.type === "channel.chat.message") {
          const id = "created-by-another-actor";
          remote.set(id, { id, status: "enabled", ...body });
          postConflict = true;
          return new Response(null, { status: 409 });
        }
        const id = `owned-${body.type}`;
        remote.set(id, { id, status: "enabled", ...body });
        return Response.json({ data: [{ id }] }, { status: 202 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "DELETE") {
        remote.delete(url.searchParams.get("id") ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected_conflict_request:${method}:${url.pathname}`);
    }));
    await instance.activate(channelId);
    const alerts = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertRows = await alerts.json() as { alerts: Array<{ id: number }> };
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Conflicting chat create", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertRows.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(created.status).toBe(201);
    const chatState = await instance.chatRuleState();
    expect(await directory.commitChatSlotReservation(channelId, reservationId, chatState.revision)).toBe(true);
    await instance.queueEventSubReconcileForTest();
    const retry = await instance.eventSubRetryForTest();
    if (!retry) throw new Error("expected_conflict_retry");
    vi.setSystemTime(new Date(Number(retry.nextAt)));
    await instance.scheduleAlarmForTest(Number(retry.nextAt));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(postConflict).toBe(true);
    await expect(instance.getEventSubState()).resolves.toMatchObject({
      observedIds: expect.arrayContaining(["created-by-another-actor"])
    });

    await instance.setSuspended(true, null, testActor);
    expect(remote.has("created-by-another-actor")).toBe(true);
    await expect(instance.getEventSubState()).resolves.toMatchObject({
      ids: expect.not.arrayContaining(["created-by-another-actor"]),
      observedIds: expect.arrayContaining(["created-by-another-actor"])
    });
    expect(await directory.chatSlotEnabled(channelId)).toBe(false);
  });

  it("clears the retry marker after the fifth partial Helix failure", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 60 * 60_000));
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const subscriptions = new Map<string, Record<string, unknown>>();
    const attempts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [...subscriptions.values()] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown> & { type: string };
        if (body.type === "channel.follow") {
          attempts.push(body.type);
          return new Response(null, { status: 503 });
        }
        const id = `owned-${body.type}`;
        subscriptions.set(id, { id, status: "enabled", ...body });
        return Response.json({ data: [{ id }] }, { status: 202 });
      }
      if (method === "DELETE") {
        subscriptions.delete(url.pathname.split("/").at(-1)!);
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected_retry_request:${method}:${url}`);
    }));
    await instance.activate(channelId);
    const alerts = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertRows = await alerts.json() as { alerts: Array<{ id: number }> };
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.hype_train.progress", name: "Retry ladder", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertRows.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(created.status).toBe(201);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const retry = await instance.eventSubRetryForTest();
      if (!retry) throw new Error("expected_retry_marker");
      const dueAt = Number(retry.nextAt);
      vi.setSystemTime(new Date(dueAt));
      await instance.scheduleAlarmForTest(dueAt);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    expect(attempts).toHaveLength(5);
    expect(await instance.eventSubRetryForTest()).toBeNull();
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "failed",
      failedTypes: ["channel.follow"] });
  });

  it("does not restart the retry ladder after repeated uncertain Helix failures", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 60 * 60_000));
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    let listAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions")) {
        listAttempts += 1;
        return new Response(null, { status: 503 });
      }
      throw new Error(`unexpected_uncertain_retry_request:${url.pathname}`);
    }));
    await instance.activate(channelId);
    const alerts = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertRows = await alerts.json() as { alerts: Array<{ id: number }> };
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", name: "Uncertain retry ladder", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertRows.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(created.status).toBe(201);
    await instance.queueEventSubReconcileForTest();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const retry = await instance.eventSubRetryForTest();
      if (!retry) throw new Error("expected_uncertain_retry_marker");
      const dueAt = Math.max(Number(retry.nextAt), Date.now() + (attempt === 0 ? 0 : EVENTSUB_RECONCILE_LEASE_TTL_MS + 1));
      vi.setSystemTime(new Date(dueAt));
      await instance.scheduleAlarmForTest(dueAt);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    expect(listAttempts).toBe(5);
    expect(await instance.eventSubRetryForTest()).toBeNull();
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "failed" });

    const settleAt = Date.now() + EVENTSUB_RECONCILE_LEASE_TTL_MS + 1;
    vi.setSystemTime(new Date(settleAt));
    await instance.scheduleAlarmForTest(settleAt);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(listAttempts).toBe(5);
    expect(await instance.eventSubRetryForTest()).toBeNull();
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "failed" });
  });

  it("invalidates an in-flight EventSub generation and keeps the replacement retry marker", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.hype_train.progress"));
    const rulesBody = await rulesResponse.json() as { rules: Array<{
      id: number; record_id: string; revision: number; is_fallback: boolean
    }> };
    const fallback = rulesBody.rules.find((rule) => rule.is_fallback)!;
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertsBody = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const save = (revision: number, actions: unknown[]) => instance.fetch(new Request(
      `https://channel.internal/rules/${fallback.id}`, { method: "PUT",
        headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "channel.hype_train.progress", name: "Retry race", enabled: true,
          priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [{ type: "ignore", count_as: null }],
          choices: actions.some((action) => (action as { type?: string }).type === "alert" ||
            (action as { type?: string }).type === "topfi")
            ? [{ weight_pct: 100, actions }] : [],
          expected_revision: revision, expected_record_id: fallback.record_id })
      }
    ));
    expect((await save(1, [{ type: "alert", alert_id: alertsBody.alerts[0]!.id }])).status).toBe(200);
    const inFlight = await instance.beginEventSubReconcile();
    if (!inFlight) throw new Error("expected_active_reconcile_generation");
    expect((await save(2, [{ type: "ignore", count_as: null }])).status).toBe(200);
    const newerRetry = await instance.eventSubRetryForTest();
    expect(newerRetry).not.toBeNull();
    await expect(instance.isEventSubReconcileCurrent(inFlight.generation)).resolves.toBe(false);
    await expect(instance.persistEventSubState(inFlight.generation, inFlight.state)).resolves.toBe(false);
    expect(await instance.eventSubRetryForTest()).toEqual(newerRetry);
    expect(await instance.eventSubTypes()).not.toContain("channel.hype_train.progress");
    await instance.endEventSubReconcile(inFlight.leaseId, true);
  });

  it("checks both EventSub generations in the caller after slot sync settles", async () => {
    let retryGeneration = 4;
    let reconciliationGeneration = 7;
    const checkedAfterAwait = (async () => {
      await Promise.resolve(true);
      await Promise.resolve();
      return eventSubGenerationsMatch(4, 7, retryGeneration, reconciliationGeneration);
    })();
    queueMicrotask(() => { retryGeneration += 1; });
    await expect(checkedAfterAwait).resolves.toBe(false);

    retryGeneration = 4;
    const reconciliationChanged = (async () => {
      await Promise.resolve(true);
      await Promise.resolve();
      return eventSubGenerationsMatch(4, 7, retryGeneration, reconciliationGeneration);
    })();
    queueMicrotask(() => { reconciliationGeneration += 1; });
    await expect(reconciliationChanged).resolves.toBe(false);
  });

  it("caps alerts, user lists, and list members while paging member reads", async () => {
    const channelId = syntheticChannelId();
    const instance = trackedChannelStub(channelId) as unknown as ChannelTestStub & {
      fillEntityLimitsForTest(listId: number): Promise<void>;
    };
    await instance.activate(channelId);
    const createdList = await instance.fetch(new Request("https://channel.internal/lists", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: "Limit target", expected_revision: 0 })
    }));
    expect(createdList.status).toBe(201);
    const list = await createdList.json() as { id: number; record_id: string; revision: number };
    await instance.fillEntityLimitsForTest(list.id);

    const alerts = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertRows = await alerts.json() as { alerts: Array<{ doc: unknown }> };
    const alert = await instance.fetch(new Request("https://channel.internal/alerts", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: "Over limit", doc: alertRows.alerts[0]!.doc, expected_revision: 0 })
    }));
    expect(alert.status).toBe(409);
    await expect(alert.json()).resolves.toMatchObject({ error: "alert_limit" });

    const anotherList = await instance.fetch(new Request("https://channel.internal/lists", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: "Over limit", expected_revision: 0 })
    }));
    expect(anotherList.status).toBe(409);
    await expect(anotherList.json()).resolves.toMatchObject({ error: "list_limit" });

    const member = await instance.fetch(new Request(`https://channel.internal/lists/${list.id}/members`, {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ user_id: "99999", login: "new_viewer", display_name: "New Viewer",
        expected_revision: list.revision, expected_record_id: list.record_id })
    }));
    expect(member.status).toBe(409);
    await expect(member.json()).resolves.toMatchObject({ error: "list_member_limit" });

    const page = await instance.fetch(new Request(`https://channel.internal/lists/${list.id}/members?limit=100`));
    await expect(page.json()).resolves.toMatchObject({ members: expect.arrayContaining([expect.any(Object)]),
      next_cursor: "100" });
  });

  it("adds one hundred distinct resolved users without exceeding SQLite's bound parameter limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-list-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/users")) {
        const data = url.searchParams.getAll("id").map((id) => ({ id, login: `viewer_${id}`,
          display_name: `Viewer ${id}` }));
        return Response.json({ data });
      }
      throw new Error(`unexpected_list_member_request:${url.pathname}`);
    }));
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const createdList = await instance.fetch(new Request("https://channel.internal/lists", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: "Full Batch", expected_revision: 0 })
    }));
    const list = await createdList.json() as { id: number; record_id: string; revision: number };
    const userIds = Array.from({ length: 100 }, (_, index) => String(index + 1));

    const response = await instance.fetch(new Request(`https://channel.internal/lists/${list.id}/members`, {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ user_ids: userIds, expected_revision: list.revision,
        expected_record_id: list.record_id })
    }));

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ added: 100, revision: list.revision + 1 });
    const membersResponse = await instance.fetch(new Request(`https://channel.internal/lists/${list.id}/members?limit=100`));
    const members = await membersResponse.json() as { members: unknown[]; next_cursor: string | null };
    expect(members.next_cursor).toBeNull();
    expect(members.members).toHaveLength(100);
  });

  it("keeps a newer retry marker when the real alarm observes a chat-slot generation change", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub & {
      setAfterChatSlotSyncForTest(enabled: boolean): Promise<void>;
    };
    const directory = env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>;
      addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
      setStatus(channelId: string, status: "active"): Promise<unknown>;
      reserveChatSlot(channelId: string, reservationId: string): Promise<boolean>;
      commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
      syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
    };
    const login = `generation_chat_${syntheticChannelSequence}`;
    await directory.touchUser(channelId, login);
    await directory.addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    await directory.setStatus(channelId, "active");
    const reservationId = crypto.randomUUID();
    expect(await directory.reserveChatSlot(channelId, reservationId)).toBe(true);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown> & { type: string };
        return Response.json({ data: [{ id: `owned-${body.type}`, status: "enabled", ...body }] }, { status: 202 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "DELETE") return new Response(null, { status: 204 });
      throw new Error(`unexpected_alarm_reconcile_request:${method}:${url.pathname}`);
    }));
    await instance.activate(channelId);
    const alerts = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertRows = await alerts.json() as { alerts: Array<{ id: number }> };
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Generation guard", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertRows.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(created.status).toBe(201);
    const chatState = await instance.chatRuleState();
    expect(await directory.commitChatSlotReservation(channelId, reservationId, chatState.revision)).toBe(true);
    await instance.suppressAlarmsForTest(true);
    await instance.queueEventSubReconcileForTest();
    const retryBefore = await instance.eventSubRetryForTest();
    if (!retryBefore) throw new Error("expected_retry_before_alarm");
    await instance.setAfterChatSlotSyncForTest(true);
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(Date.now() + 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const retryAfter = await instance.eventSubRetryForTest();
    expect(retryAfter).not.toBeNull();
    expect(Number(retryAfter!.generation)).toBeGreaterThan(Number(retryBefore.generation));
    expect(retryAfter).toMatchObject({ reason: "rules", attempt: 1 });
  });

  it("recovers an abandoned EventSub reconcile lease after its bounded TTL", async () => {
    vi.useFakeTimers();
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setEventSubRetryForTest(3, 3_600_000);
    const retryBeforeExpiry = await instance.eventSubRetryForTest();
    if (!retryBeforeExpiry) throw new Error("expected_fixture_retry");
    const abandoned = await instance.beginEventSubReconcile();
    if (!abandoned) throw new Error("expected_abandoned_reconcile_lease");
    const scheduledAlarm = await instance.getAlarmForTest();
    expect(scheduledAlarm).toBe(Date.now() + EVENTSUB_RECONCILE_LEASE_TTL_MS);
    await vi.advanceTimersByTimeAsync(EVENTSUB_RECONCILE_LEASE_TTL_MS - 9_000);
    await expect(instance.isEventSubReconcileCurrent(abandoned.generation)).resolves.toBe(false);
    await expect(instance.persistEventSubState(abandoned.generation, abandoned.state)).resolves.toBe(false);
    await instance.forgetEventSubLeaseOwnerForTest();
    await expect(instance.beginEventSubReconcile(false)).resolves.toBeNull();

    await vi.advanceTimersByTimeAsync(9_001);
    await expect(instance.isEventSubReconcileCurrent(abandoned.generation)).resolves.toBe(false);
    await expect(instance.persistEventSubState(abandoned.generation, abandoned.state)).resolves.toBe(false);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await expect(instance.eventSubRetryForTest()).resolves.toMatchObject({
      reason: "fixture", attempt: 3, nextAt: retryBeforeExpiry.nextAt,
      generation: expect.any(Number)
    });
    const retryAfterExpiry = await instance.eventSubRetryForTest();
    expect(Number(retryAfterExpiry!.generation)).toBeGreaterThan(Number(retryBeforeExpiry.generation));
  });

  it("clears only the matching pending chat create intent after a stale rejection", async () => {
    const channelId = syntheticChannelId();
    const instance = trackedChannelStub(channelId) as unknown as {
      activate(channelId: string): Promise<boolean>;
      beginEventSubReconcile(): Promise<{ generation: number; leaseId: string } | null>;
      endEventSubReconcile(leaseId: string, completed?: boolean): Promise<void>;
      queueEventSubReconcileForTest(): Promise<void>;
      suppressAlarmsForTest(suppress: boolean): Promise<void>;
      persistPendingChatCreateIntent(generation: number, value: {
        type: string; version: string; condition: Record<string, string>; callback: string;
        baselineIds: string[]; secretVersion: string
      }): Promise<boolean>;
      clearPendingChatCreateIntent(generation: number, expected: {
        type: string; version: string; condition: Record<string, string>; callback: string;
        baselineIds: string[]; secretVersion: string
      }, definitiveRejection?: boolean): Promise<boolean>;
    };
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    const original = await instance.beginEventSubReconcile();
    if (!original) throw new Error("expected_original_reconcile");
    const oldIntent = { type: "channel.chat.message", version: "1",
      condition: { broadcaster_user_id: channelId, user_id: channelId },
      callback: "https://alertwerk.test/eventsub", baselineIds: [], secretVersion: "a".repeat(64) };
    expect(await instance.persistPendingChatCreateIntent(original.generation, oldIntent)).toBe(true);
    await instance.queueEventSubReconcileForTest();
    expect(await instance.clearPendingChatCreateIntent(original.generation, oldIntent, true)).toBe(true);
    await instance.endEventSubReconcile(original.leaseId, true);

    const replacement = await instance.beginEventSubReconcile();
    if (!replacement) throw new Error("expected_replacement_reconcile");
    const newIntent = { ...oldIntent, callback: "https://alertwerk.test/eventsub?replacement=only" };
    expect(await instance.persistPendingChatCreateIntent(replacement.generation, newIntent)).toBe(true);
    expect(await instance.clearPendingChatCreateIntent(original.generation, oldIntent, true)).toBe(false);
    expect(await instance.clearPendingChatCreateIntent(replacement.generation, newIntent)).toBe(true);
    await instance.endEventSubReconcile(replacement.leaseId, true);
  });

  it("quarantines an uncertain reconcile failure for a fresh settling window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:30:00.000Z"));
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    const failed = await instance.beginEventSubReconcile();
    if (!failed) throw new Error("expected_failed_reconcile_lease");
    await instance.endEventSubReconcile(failed.leaseId, false);
    await expect(instance.beginEventSubReconcile(false)).resolves.toBeNull();

    await vi.advanceTimersByTimeAsync(EVENTSUB_RECONCILE_LEASE_TTL_MS - 1);
    await expect(instance.beginEventSubReconcile(false)).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(2);
    const recovered = await instance.beginEventSubReconcile();
    if (!recovered) throw new Error("expected_recovered_failed_lease");
    expect(recovered.generation).toBeGreaterThan(failed.generation);
    await instance.endEventSubReconcile(recovered.leaseId, true);
  });

  it("preserves a future retry deadline when an uncertain reconcile lease expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:45:00.000Z"));
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    await instance.setEventSubRetryForTest(4, 3_600_000);
    const queued = await instance.eventSubRetryForTest();
    if (!queued) throw new Error("expected_fixture_retry");
    const failed = await instance.beginEventSubReconcile();
    if (!failed) throw new Error("expected_failed_reconcile_lease");
    await instance.endEventSubReconcile(failed.leaseId, false);

    await vi.advanceTimersByTimeAsync(EVENTSUB_RECONCILE_LEASE_TTL_MS + 1);
    const recovered = await instance.beginEventSubReconcile();
    if (!recovered) throw new Error("expected_recovered_reconcile_lease");
    expect(await instance.eventSubRetryForTest()).toMatchObject({ attempt: 4, nextAt: queued.nextAt,
      reason: "fixture" });
    await instance.endEventSubReconcile(recovered.leaseId, true);
  });

  it("removes a locally owned chat webhook before releasing its slot", async () => {
    const calls: string[] = [];
    await expect(reconcileLocalEventSubChatSlot({
      enabled: false,
      removeOwnedChat: async () => { calls.push("delete"); },
      syncSlot: async () => { calls.push("release"); return true; },
      isCurrent: () => true
    })).resolves.toBe("skipped_local");
    expect(calls).toEqual(["delete", "release"]);

    const staleCalls: string[] = [];
    let current = true;
    await expect(reconcileLocalEventSubChatSlot({
      enabled: false,
      removeOwnedChat: async () => { staleCalls.push("delete"); current = false; },
      syncSlot: async () => { staleCalls.push("release"); return true; },
      isCurrent: () => current
    })).resolves.toBe("stale");
    expect(staleCalls).toEqual(["delete"]);
  });

  it("serializes manual and alarm EventSub reconciliations for one channel", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const first = await instance.beginEventSubReconcile();
    if (!first) throw new Error("expected_first_reconcile_lease");
    await expect(instance.beginEventSubReconcile(false)).resolves.toBeNull();
    let secondResolved = false;
    const secondPromise = instance.beginEventSubReconcile().then((value) => {
      secondResolved = true;
      return value;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(secondResolved).toBe(false);
    await instance.endEventSubReconcile(first.leaseId, true);
    const second = await secondPromise;
    if (!second) throw new Error("expected_second_reconcile_lease");
    expect(second.generation).toBeGreaterThan(first.generation);
    await instance.endEventSubReconcile(second.leaseId, true);
  });

  it("caches app tokens and round-trips an encrypted OAuth token", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.clearAppTokenForTest();
    const validation = { client_id: "test-twitch-client-id", user_id: channelId, login: "channel",
      scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600 };
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "cached-app", expires_in: 3600 } },
      { path: "/oauth2/validate", body: validation }
    ]);

    await expect(instance.getAppAccessToken()).resolves.toBe("cached-app");
    await expect(instance.getAppAccessToken()).resolves.toBe("cached-app");
    await expect(instance.tokenRequestsForTest()).resolves.toBe(1);
    const applicationCache = channel("application-cache-test");
    await applicationCache.clearAppTokenForTest();
    await applicationCache.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "cached-app", expires_in: 3600 } }
    ]);
    await expect(applicationCache.getAppAccessToken()).resolves.toBe("cached-app");
    await expect(applicationCache.getAppAccessToken()).resolves.toBe("cached-app");
    await expect(applicationCache.tokenRequestsForTest()).resolves.toBe(1);

    await instance.storeUserToken(channelId, {
      accessToken: "encrypted-user-token", refreshToken: "encrypted-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["channel:read:redemptions"]
    }, testActor);
    await expect(instance.getUserAccessToken()).resolves.toBe("encrypted-user-token");

    await instance.storeUserToken(channelId, {
      accessToken: "expired-user-token", refreshToken: "refresh-user-token",
      expiresAt: Date.now() - 1, scopes: ["channel:read:redemptions"]
    }, testActor);
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "refreshed-user-token",
        refresh_token: "rotated-refresh-token", expires_in: 3600, scope: ["channel:read:redemptions"] } },
      { path: "/oauth2/validate", body: validation }
    ]);
    const tokenRequestsBeforeRefresh = await instance.tokenRequestsForTest();
    await expect(Promise.all([instance.getUserAccessToken(), instance.getUserAccessToken()]))
      .resolves.toEqual(["refreshed-user-token", "refreshed-user-token"]);
    await expect(instance.tokenRequestsForTest()).resolves.toBe(tokenRequestsBeforeRefresh + 1);
  });

  it("retries a Helix lookup once after Twitch rejects the cached app token", async () => {
    const instance = channel(syntheticChannelId());
    await instance.clearAppTokenForTest();
    const mutableEnv = workerEnv as unknown as { TWITCH_CLIENT_ID: string };
    const originalClientId = mutableEnv.TWITCH_CLIENT_ID;
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "app-token-1", expires_in: 3600 } },
      { path: "/oauth2/token", body: { access_token: "app-token-2", expires_in: 3600 } },
      { path: "/helix/users", status: 401, body: { status: 401, message: "Unauthorized" } },
      { path: "/oauth2/token", body: { access_token: "app-token-3", expires_in: 3600 } },
      { path: "/helix/users", body: { data: [{ id: "1234", login: "caster", display_name: "Caster" }] } }
    ]);

    try {
      mutableEnv.TWITCH_CLIENT_ID = "client-id-one";
      await expect(instance.getAppAccessToken()).resolves.toBe("app-token-1");
      mutableEnv.TWITCH_CLIENT_ID = "client-id-two";
      await expect(instance.getAppAccessToken()).resolves.toBe("app-token-2");
      await expect(instance.getUserByLogin("caster")).resolves.toMatchObject({ id: "1234" });
    } finally {
      mutableEnv.TWITCH_CLIENT_ID = originalClientId;
    }

    await expect(instance.tokenRequestsForTest()).resolves.toBe(3);
    expect((await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/users"))
      .toHaveLength(2);
  });

  it("does not rewrite the overlay media token when activation keeps the same link", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const writes = await instance.overlayMediaTokenWritesForTest();

    await instance.activate(channelId);

    await expect(instance.overlayMediaTokenWritesForTest()).resolves.toBe(writes);
  });

  it("keeps an active channel active while replacement-token validation is temporarily unavailable", async () => {
    const channelId = "6019";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "replacement-access-token", refreshToken: "replacement-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    await instance.setFetchFixturesForTest([{ path: "/oauth2/validate", status: 503 }]);

    await expect(instance.activate(channelId)).resolves.toBe(false);
    await expect(instance.checkLink(channelId, "o", 0)).resolves.toBe(true);
  });

  it("does not invalidate a replacement token when an older token validation returns revoked", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    await instance.storeUserToken(channelId, {
      accessToken: "old-access-token", refreshToken: "old-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/validate", status: 401 },
      { path: "/oauth2/validate", body: { client_id: workerEnv.TWITCH_CLIENT_ID, user_id: channelId, login: "channel",
        scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600 } },
      { path: "/oauth2/token", error: "unexpected_token_refresh" }
    ]);

    const validations = async () => (await instance.fetchCallsForTest())
      .filter((call) => new URL(call.url).pathname === "/oauth2/validate").length;
    const held = await holdFetchRequest(instance, "/oauth2/validate");
    const oldValidation = instance.getUserAccessToken();
    await held.reached();
    await instance.storeUserToken(channelId, {
      accessToken: "new-access-token", refreshToken: "new-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    await held.release();
    await expect(oldValidation).resolves.toBe("new-access-token");

    await expect(instance.getUserAccessToken()).resolves.toBe("new-access-token");
    await expect(validations()).resolves.toBe(2);
    await expect(instance.fetchCallsForTest()).resolves.toHaveLength(2);
    await expect(instance.tokenRequestsForTest()).resolves.toBe(0);
  });

  it("does not pair an old bearer token with a newer stored token generation", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "old-access-token", refreshToken: "old-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    await instance.storeUserToken(channelId, {
      accessToken: "replacement-access-token", refreshToken: "replacement-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    await instance.setFetchFixturesForTest([{ path: "/oauth2/validate", status: 401 }]);

    await expect(instance.validateStoredUserTokenForTest("old-access-token", 1)).resolves.toBeUndefined();

    await expect(instance.fetchCallsForTest()).resolves.toEqual([]);
    await expect(instance.tokenRequestsForTest()).resolves.toBe(0);
    await expect(instance.checkLink(channelId, "o", 0)).resolves.toBe(true);
  });

  it("does not reconcile EventSub subscriptions for an inactive or suspended channel", async () => {
    const instance = channel("eventsub-inactive");

    await expect(instance.beginEventSubReconcile()).resolves.toBeNull();
    await instance.activate("6021");
    const reconciliation = await instance.beginEventSubReconcile();
    if (!reconciliation) throw new Error("expected_active_channel_reconcile");
    await instance.endEventSubReconcile(reconciliation.leaseId, true);
    await instance.setSuspended(true, null, testActor);
    await expect(instance.beginEventSubReconcile()).resolves.toBeNull();
  });

  it("deletes an owned chat webhook before suspension frees the Directory slot", async () => {
    const channelId = syntheticChannelId();
    const login = `suspend_chat_${syntheticChannelSequence}`;
    const directory = env.DIRECTORY.getByName(`directory-suspend-${syntheticChannelSequence}`) as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>;
      addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
      setStatus(channelId: string, status: "active" | "suspended"): Promise<{ ok: boolean }>;
      claimChatSlot(channelId: string): Promise<boolean>;
      chatSlotEnabled(channelId: string): Promise<boolean>;
    };
    await directory.touchUser(channelId, login);
    await directory.addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    await directory.setStatus(channelId, "active");
    expect(await directory.claimChatSlot(channelId)).toBe(true);
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setEventSubState({ ids: ["suspended-chat-subscription"] });
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = init.method ?? "GET";
      calls.push(`${method}:${url.pathname}`);
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [{ id: "suspended-chat-subscription", type: "channel.chat.message", version: "1",
          status: "enabled", condition: { broadcaster_user_id: channelId, user_id: channelId },
          transport: { method: "webhook", callback: "https://old.alertwerk.test/eventsub" } }] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "DELETE") return new Response(null, { status: 204 });
      throw new Error(`unexpected_suspend_request:${method}:${url.pathname}`);
    }));

    await instance.setSuspended(true, null, testActor);
    expect(calls.some((call) => call.startsWith("DELETE:/helix/eventsub/subscriptions")), calls.join("; ")).toBe(true);
    expect(await instance.beginEventSubReconcile()).toBeNull();
    expect((await directory.setStatus(channelId, "suspended")).ok).toBe(true);
    expect(await directory.chatSlotEnabled(channelId)).toBe(false);
    await expect(instance.getEventSubState()).resolves.toEqual({ ids: [] });
  });

  it("waits for suspension cleanup before accepting a duplicate suspend", async () => {
    let owner = false;
    const waiters: Array<() => void> = [];
    const acquire = async () => {
      while (owner) await new Promise<void>((resolve) => waiters.push(resolve));
      owner = true;
      let released = false;
      return { release: () => {
        if (released) return;
        released = true;
        owner = false;
        waiters.shift()?.();
      } };
    };
    let completed = false;
    let cleanupPending = false;
    let cleanupCount = 0;
    let failFirstCleanup!: () => void;
    let firstCleanupStarted!: () => void;
    let finishSecondCleanup!: () => void;
    let secondCleanupStarted!: () => void;
    const firstCleanupGate = new Promise<void>((resolve) => { failFirstCleanup = resolve; });
    const firstCleanupStartedPromise = new Promise<void>((resolve) => { firstCleanupStarted = resolve; });
    const secondCleanupGate = new Promise<void>((resolve) => { finishSecondCleanup = resolve; });
    const secondCleanupStartedPromise = new Promise<void>((resolve) => { secondCleanupStarted = resolve; });
    const suspend = () => runSuspensionUnderEventSubLease(acquire, () => completed, async () => {
      cleanupPending = true;
      cleanupCount += 1;
      if (cleanupCount === 1) {
        firstCleanupStarted();
        await firstCleanupGate;
        throw new Error("helix_delete_failed");
      }
      secondCleanupStarted();
      await secondCleanupGate;
      cleanupPending = false;
      completed = true;
    });

    const first = suspend();
    await firstCleanupStartedPromise;
    let duplicateSettled = false;
    const duplicate = suspend().then(() => { duplicateSettled = true; });
    await Promise.resolve();
    expect(duplicateSettled).toBe(false);
    failFirstCleanup();
    await expect(first).rejects.toThrow("helix_delete_failed");
    await secondCleanupStartedPromise;
    expect(cleanupPending).toBe(true);
    finishSecondCleanup();
    await duplicate;
    expect(cleanupCount).toBe(2);
    expect(cleanupPending).toBe(false);
    expect(completed).toBe(true);
  });

  it("retains signing-secret fingerprints for subscriptions that were not revoked", async () => {
    const channelId = "6026";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setEventSubState({
      ids: ["owned-follow", "owned-raid"],
      secretVersions: { "owned-follow": "a".repeat(64), "owned-raid": "b".repeat(64) }
    });

    await instance.onRevocation("channel.follow", "2", {
      broadcaster_user_id: channelId, moderator_user_id: channelId
    }, "webhook_callback_verification_failed", "owned-follow");

    await expect(instance.getEventSubState()).resolves.toEqual({
      ids: ["owned-raid"], secretVersions: { "owned-raid": "b".repeat(64) }
    });
  });

  it("clears an overdue subscription retry when the broadcaster token is revoked", async () => {
    const channelId = "6027";
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await (env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>
    }).touchUser(channelId, "retry_revoked_token");
    await instance.activate(channelId);
    await instance.setEventSubState({ ids: ["recoverable-retry"] });
    await instance.onRevocation("channel.follow", "2", {
      broadcaster_user_id: channelId, moderator_user_id: channelId
    }, "notification_failures_exceeded", "recoverable-retry");
    await instance.storeUserToken(channelId, {
      accessToken: "revoked-retry-token", refreshToken: "revoked-retry-refresh",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));

    await expect(instance.validateCurrentUserTokenForTest()).resolves.toBe("twitch_token_revoked");

    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeGreaterThan(Date.now() + 60_000);
  });

  it("schedules token validation from the last successful validation time", async () => {
    const channelId = "6022";
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const now = Date.now();
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "hourly-check-token", refreshToken: "hourly-check-refresh",
      expiresAt: now + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    await instance.setUserValidatedAtForTest(now - 60 * 60_000 + 10_000);
    await instance.scheduleAlarmForTest(now + 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeLessThan(now + 20_000);
  });

  it("rejects EventSub ingest and links when broadcaster token validation fails at activation", async () => {
    const channelId = "6018";
    await (env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>
    }).touchUser(channelId, "invalid_channel_token");
    const instance = channel(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "revoked-access-token", refreshToken: "refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    }, testActor);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));

    await expect(instance.activate(channelId)).resolves.toBe(false);
    await expect(instance.checkLink(channelId, "o", 0)).resolves.toBe(false);
    await expect(instance.ingest("channel.follow", "2", "inactive-channel-event", Date.now(), {
      broadcaster_user_id: channelId, user_id: "fixture-viewer"
    }, { eventSub: { subscriptionId: "stored-follow", condition: {
      broadcaster_user_id: channelId, moderator_user_id: channelId
    } } })).resolves.toBe("unsubscribed");
  });

  it("tracks stream sessions without seeding stream events as alerts", async () => {
    const instance = channel("6011");
    await instance.activate("6011");
    const onlineAt = Date.parse("2026-11-28T10:00:00.000Z");
    await expect(instance.ingest("stream.online", "1", "stream-online", onlineAt, {
      broadcaster_user_id: "6011", id: "stream-session", type: "live", started_at: new Date(onlineAt).toISOString()
    })).resolves.toBe("accepted");
    const live = await instance.streamSnapshotForTest();
    await expect(instance.actionStatus()).resolves.toMatchObject({ live_since: onlineAt });
    await instance.ingest("stream.offline", "1", "stale-stream-offline", onlineAt - 1, {
      broadcaster_user_id: "6011", broadcaster_user_login: "channel", broadcaster_user_name: "Channel"
    });
    await expect(instance.streamSnapshotForTest()).resolves.toMatchObject({ live: true, session_id: live.session_id });
    await instance.ingest("channel.follow", "2", "session-test-follow", 123_457, {
      broadcaster_user_id: "6011", user_id: "test-viewer", user_login: "test_viewer", user_name: "Test",
      followed_at: new Date(123_457).toISOString()
    }, { isTest: true });
    await instance.ingest("channel.follow", "2", "session-live-follow", 123_458, {
      broadcaster_user_id: "6011", user_id: "live-viewer", user_login: "live_viewer", user_name: "Live",
      followed_at: new Date(123_458).toISOString()
    });
    expect(live.session_id).not.toBeNull();
    await expect(instance.statsForTest()).resolves.toEqual([
      { session_id: live.session_id, event_type: "channel.follow", n: 1, amount: 1 }
    ]);
    const online = await instance.eventByMessageIdForTest("stream-online");
    await instance.ingest("stream.offline", "1", "stream-offline", onlineAt + 1_000, {
      broadcaster_user_id: "6011", broadcaster_user_login: "channel", broadcaster_user_name: "Channel"
    });
    const offline = await instance.eventByMessageIdForTest("stream-offline");
    const snapshot = await instance.streamSnapshotForTest();
    await expect(instance.actionStatus()).resolves.toMatchObject({ live_since: null });
    const schema = await instance.inspectSchema();

    expect(online).toMatchObject({ status: "done", occurred_at: onlineAt, rule_id: null, plan: null });
    expect(offline).toMatchObject({ status: "done", occurred_at: onlineAt + 1_000, rule_id: null, plan: null });
    expect(await instance.eventByMessageIdForTest("stale-stream-offline")).toMatchObject({ status: "done" });
    expect(snapshot.live).toBe(false);
    expect(snapshot.session_id).toBe(null);
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.sessions[0]).toMatchObject({ started_at: onlineAt });
    expect(snapshot.sessions[0]?.ended_at).not.toBeNull();
    expect(schema.fallbackCounts).not.toHaveProperty("stream.online");
    expect(schema.fallbackCounts).not.toHaveProperty("stream.offline");
  });

  it("refreshes missing and stale live state from Helix and updates stream sessions", async () => {
    vi.useFakeTimers();
    const start = Date.now() + 3_600_000;
    vi.setSystemTime(new Date(start));
    const alreadyLiveId = syntheticChannelId();
    const missedOfflineId = syntheticChannelId();
    const liveByChannel = new Map<string, unknown[]>([[alreadyLiveId, [{ user_id: alreadyLiveId, type: "live",
      started_at: new Date(start - 60_000).toISOString() }]], [missedOfflineId, []]]);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/oauth2/validate")) return Response.json({
        client_id: "test-twitch-client-id", user_id: alreadyLiveId, login: "fixture_channel",
        scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600
      });
      if (url.pathname.endsWith("/streams")) {
        return Response.json({ data: liveByChannel.get(url.searchParams.get("user_id") ?? "") ?? [] });
      }
      throw new Error(`unexpected_live_refresh_request:${url.pathname}`);
    }));

    const alreadyLiveStub = trackedChannelStub(alreadyLiveId);
    const alreadyLive = alreadyLiveStub as unknown as ChannelTestStub;
    await alreadyLive.storeUserToken(alreadyLiveId, { accessToken: "fixture-user-token",
      refreshToken: "fixture-refresh-token", expiresAt: start + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES] }, testActor);
    await alreadyLive.activate(alreadyLiveId);
    expect(await alreadyLive.getAlarmForTest()).toBe(start); // the live state is due for the directory
    await expect(alreadyLive.streamSnapshotForTest()).resolves.toMatchObject({ live: true, sessions: [
      { ended_at: null }
    ] });

    const missedOfflineStub = trackedChannelStub(missedOfflineId);
    const missedOffline = missedOfflineStub as unknown as ChannelTestStub;
    await missedOffline.activate(missedOfflineId);
    await missedOffline.ingest("stream.online", "1", "live-refresh-online", start, {
      broadcaster_user_id: missedOfflineId, id: "stream-refresh", type: "live",
      started_at: new Date(start).toISOString()
    });
    vi.setSystemTime(new Date(start + 11 * 60_000));
    await missedOffline.scheduleAlarmForTest(Date.now());
    expect(await runDurableObjectAlarm(missedOfflineStub)).toBe(true);
    await expect(missedOffline.streamSnapshotForTest()).resolves.toMatchObject({ live: false, session_id: null,
      sessions: [{ ended_at: start + 11 * 60_000 }] });
  });

  it("counts silent chat messages toward the session count without adding a row per message", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const createRule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Second session chat", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.session_count", op: "gte", value: 2 }] },
        text_override: null, cooldown_s: 5, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(createRule.status, await createRule.clone().text()).toBe(201);

    const rowsBefore = await instance.rowCountsForTest();
    const writesBefore = await instance.totalSqlRowsWrittenForTest();
    const first = fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "17" });
    expect(await instance.ingest("channel.chat.message", "1", "silent-chat-one", Date.now(), first)).toBe("silent");
    expect(await instance.totalSqlRowsWrittenForTest()).toBe(writesBefore);
    expect(await instance.rowCountsForTest()).toEqual(rowsBefore);

    vi.setSystemTime(new Date(Date.now() + 1_001));
    const second = fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "18" });
    expect(await instance.ingest("channel.chat.message", "1", "counted-chat-two", Date.now(), second)).toBe("accepted");
    const row = await instance.eventByMessageIdForTest("counted-chat-two");
    expect(JSON.parse(String(row?.plan))).toMatchObject({ ctx: { session_count: 2 } });
  });

  it("rejects a delayed online transition after a newer offline transition", async () => {
    const instance = channel("stream-ordering");
    await instance.activate("6023");
    const base = Date.parse("2026-11-28T10:00:00.000Z");

    await instance.ingest("stream.online", "1", "ordered-online", base, {
      broadcaster_user_id: "6023", id: "stream-session", type: "live", started_at: new Date(base).toISOString()
    });
    await instance.ingest("stream.offline", "1", "ordered-offline", base + 2_000, {
      broadcaster_user_id: "6023"
    });
    await instance.ingest("stream.online", "1", "delayed-online", base + 1_000, {
      broadcaster_user_id: "6023", id: "old-session", type: "live", started_at: new Date(base + 1_000).toISOString()
    });

    const snapshot = await instance.streamSnapshotForTest();
    expect(snapshot.live).toBe(false);
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.transition_at).toBe(base + 2_000);
  });

  it("starts a newer broadcast before rejecting its delayed prior offline transition", async () => {
    const instance = channel("stream-new-online");
    await instance.activate("6028");
    const base = Date.parse("2026-11-28T10:00:00.000Z");
    await instance.ingest("stream.online", "1", "first-broadcast-online", base + 1_000, {
      broadcaster_user_id: "6028", id: "first-broadcast", type: "live", started_at: new Date(base).toISOString()
    });
    await instance.ingest("stream.online", "1", "second-broadcast-online", base + 3_000, {
      broadcaster_user_id: "6028", id: "second-broadcast", type: "live", started_at: new Date(base + 2_000).toISOString()
    });
    await instance.ingest("stream.offline", "1", "delayed-first-broadcast-offline", base + 2_000, {
      broadcaster_user_id: "6028"
    });

    const snapshot = await instance.streamSnapshotForTest();
    expect(snapshot.live).toBe(true);
    expect(snapshot.sessions).toHaveLength(2);
    expect(snapshot.session_id).toBe(snapshot.sessions[1]?.id);
    expect(snapshot.sessions[0]).toMatchObject({ started_at: base, ended_at: base + 2_000 });
    expect(snapshot.sessions[1]).toMatchObject({ started_at: base + 2_000, ended_at: null });
    expect(snapshot.transition_at).toBe(base + 3_000);
  });

  it("keeps follow-wave below time stable across more follows and emits one summary at its alarm", async () => {
    const instance = channel("6012");
    await instance.activate("6012");
    const now = Date.now();
    const belowSince = now - 6_000;
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [now - 7_000, now - 8_000, now - 15_000, now - 16_000],
      wave: { active: true, ignored: 2, started_at: now - 20_000, below_since: belowSince }
    });
    await instance.ingest("channel.follow", "2", "below-wave-follow", 123_459, {
      broadcaster_user_id: "6012", user_id: "wave-viewer", user_login: "wave_viewer", user_name: "Wave",
      followed_at: new Date(123_459).toISOString()
    });
    await expect(instance.followWaveForTest()).resolves.toMatchObject({ below_since: belowSince, ignored: 3 });

    const endedAt = Date.now() - 20_000;
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [],
      wave: { active: true, ignored: 2, started_at: 77, below_since: endedAt }
    });
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(trackedChannelStub("6012"))).toBe(true);
    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: false, ignored: 0 });
    const summary = await instance.eventByMessageIdForTest("wave-77");
    expect(summary).toMatchObject({ status: "queued" });
    const summaryPayload = JSON.parse(String(summary?.payload)) as Record<string, unknown>;
    expect(summaryPayload.started_at).toEqual(expect.stringMatching(/^\d{4}-\d\d-\d\dT/u));
    expect(summaryPayload.ended_at).toEqual(expect.stringMatching(/^\d{4}-\d\d-\d\dT/u));
  });

  it("sets below_since from the previous threshold-th follow when it is null", async () => {
    const instance = channel("6013");
    await instance.activate("6013");
    const now = Date.now();
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [now - 2_000, now - 5_000, now - 12_000, now - 19_000],
      wave: { active: true, ignored: 1, started_at: now - 25_000, below_since: null }
    });

    await instance.ingest("channel.follow", "2", "below-wave-first-follow", now, {
      broadcaster_user_id: "6013", user_id: "wave-new", user_login: "wave_new", user_name: "Wave",
      followed_at: new Date(now).toISOString()
    });

    await expect(instance.followWaveForTest()).resolves.toMatchObject({
      active: true, ignored: 2, below_since: now - 9_000
    });
  });

  it("finishes an overdue follow wave before processing a later follow", async () => {
    const instance = channel("6016");
    await instance.activate("6016");
    const now = Date.now();
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [],
      wave: { active: true, ignored: 3, started_at: 888, below_since: now - 20_000 }
    });

    await instance.ingest("channel.follow", "2", "after-wave-deadline", now, {
      broadcaster_user_id: "6016", user_id: "new-viewer", user_login: "new_viewer", user_name: "New Viewer",
      followed_at: new Date(now).toISOString()
    });

    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: false, ignored: 0 });
    await expect(instance.eventByMessageIdForTest("wave-888")).resolves.toMatchObject({ status: "queued" });
    await expect(instance.eventByMessageIdForTest("after-wave-deadline")).resolves.toMatchObject({ status: "queued" });
  });

  it("returns duplicate follows before finalizing an overdue wave", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const now = Date.now();
    const event = {
      broadcaster_user_id: channelId, user_id: "duplicate-viewer", user_login: "duplicate_viewer", user_name: "Duplicate",
      followed_at: new Date(now).toISOString()
    };
    await instance.ingest("channel.follow", "2", "duplicate-wave-follow", now, event, { isTest: true });
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [],
      wave: { active: true, ignored: 2, started_at: 999, below_since: now - 20_000 }
    });

    await expect(instance.ingest("channel.follow", "2", "duplicate-wave-follow", now, event)).resolves.toBe("duplicate");

    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: true, ignored: 2 });
    await expect(instance.eventByMessageIdForTest("wave-999")).resolves.toBeNull();
  });

  it("applies read-only blocklist filtering to test fixtures and preserves neutral metadata", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setBlockTermsForTest(["blocked viewer", "ＦｏＯ"]);

    await instance.ingest("channel.raid", "1", "blocked-test-raid", Date.now(), {
      to_broadcaster_user_id: channelId, from_broadcaster_user_id: "blocked-viewer-id", from_broadcaster_user_login: "blocked",
      from_broadcaster_user_name: "Blocked Viewer", viewers: 12
    }, { isTest: true });

    const row = await instance.eventByMessageIdForTest("blocked-test-raid");
    expect(row).toMatchObject({ blocked: 1, is_test: 1, status: "queued" });
    expect(JSON.parse(String(row?.plan))).toMatchObject({ ctx: { blocked: true } });

    await instance.ingest("channel.raid", "1", "blocked-nfkc-login", Date.now(), {
      to_broadcaster_user_id: channelId, from_broadcaster_user_id: "blocked-login-id",
      from_broadcaster_user_login: "FOO_VIEWER", from_broadcaster_user_name: "Friendly Viewer", viewers: 1
    }, { isTest: true });
    await instance.ingest("channel.raid", "1", "blocked-display-name", Date.now(), {
      to_broadcaster_user_id: channelId, from_broadcaster_user_id: "other-viewer-id",
      from_broadcaster_user_login: "ordinary_viewer", from_broadcaster_user_name: "Blocked Viewer", viewers: 1
    }, { isTest: true });
    await expect(instance.eventByMessageIdForTest("blocked-nfkc-login")).resolves.toMatchObject({ blocked: 1 });
    await expect(instance.eventByMessageIdForTest("blocked-display-name")).resolves.toMatchObject({ blocked: 1 });
  });

  it("creates every final table and index", async () => {
    const snapshot = await channel("schema").inspectSchema();

    expect(snapshot.tables).toEqual([
      "alert", "change_element", "change_entry", "cooldown", "counter", "event", "kv", "list_member", "media",
      "media_upload_reservation", "overlay", "overlay_alert", "raider", "recent", "rule",
      "seen_id", "session", "stat", "sub_end_reconcile", "sub_merge", "sub_message_reconcile", "sub_notice", "sub_seen", "sub_state",
      "sub_transition",
      "user_cache", "user_list", "widget", "widget_live", "widget_live_overlay", "widget_place"
    ]);
    expect(snapshot.indexes).toEqual([
      "alert_record_identity", "change_element_evictable", "change_element_key", "change_element_seq", "change_entry_at",
      "change_entry_expires", "event_fx", "event_one_holder", "event_queue", "event_recent", "list_member_list",
      "list_record_identity", "overlay_alert_alert", "recent_type_at", "rule_one_fallback", "rule_record_identity", "rule_type_pos",
      "sub_end_reconcile_due", "sub_message_reconcile_due", "sub_state_ended"
    ]);
    expect(snapshot.indexDefinitions.event_one_holder).toContain("WHERE deadline_at IS NOT NULL");
    expect(snapshot.indexDefinitions.sub_state_ended).toContain("WHERE ended_at IS NOT NULL");
  });

  it("matches the spec columns for event and rule", async () => {
    const snapshot = await channel("schema-columns").inspectSchema();

    expect(snapshot.eventColumns).toEqual([
      "seq", "message_id", "event_type", "event_version", "topfi_id", "user_id", "user_login", "user_name",
      "received_at", "occurred_at", "status", "phase", "rule_id", "choice_index", "blocked", "is_test", "opts",
      "priority", "delivery_id", "owner_gen", "started_seen", "deadline_at", "attempts", "next_try_at", "fx_pending",
      "fx_due_at", "payload", "plan", "render", "trace", "history", "delivery_attempts"
    ]);
    expect(snapshot.ruleColumns).toEqual([
      "id", "event_type", "position", "enabled", "name", "conditions", "text_override", "cooldown_s", "cooldown_scope",
      "priority", "is_fallback", "always_actions", "choices", "needs_remote", "tts_user_text", "updated_at", "revision",
      "record_id", "is_legacy_fallback", "include_gifts", "activation_state", "activation_revision", "activation_operation"
    ]);
  });

  it("runs numbered migrations twice and applies a simulated v7 migration once", async () => {
    const instance = channel("migration-twice");
    await instance.runMigrationsForTest();
    await instance.runMigrationsForTest();
    expect((await instance.inspectSchema()).schemaVersion).toBe("22");

    let version = 7;
    let columnAdds = 0;
    const columns = new Set(["seq"]);
    const futureStep = {
      version: 8,
      statements: ["ALTER TABLE event ADD COLUMN retry_metadata TEXT"]
    };
    const applyStep = (): void => {
      if (columns.has("retry_metadata")) throw new Error("duplicate_column");
      columnAdds += 1;
      columns.add("retry_metadata");
    };
    version = runVersionedMigrations(version, [futureStep], applyStep);
    version = runVersionedMigrations(version, [futureStep], applyStep);

    expect(version).toBe(8);
    expect(columnAdds).toBe(1);
    expect([...columns]).toEqual(["seq", "retry_metadata"]);
  });

  it("backfills trimmed seen IDs in deterministic order with one set-based pass", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const now = Date.now();
    const first = await instance.insertFixtureEvents({ count: 1, status: "done", receivedAt: now,
      seen: true, seenAt: now + 200 });
    const second = await instance.insertFixtureEvents({ count: 1, status: "done", receivedAt: now,
      seen: true, seenAt: now + 100 });
    const third = await instance.insertFixtureEvents({ count: 1, status: "done", receivedAt: now,
      seen: true, seenAt: now + 100 });
    const retained = await instance.insertFixtureEvents({ count: 500, status: "done", receivedAt: now,
      seen: true, seenAt: now });
    expect([first.rejected, second.rejected, third.rejected, retained.rejected]).toEqual([false, false, false, false]);

    await instance.trim(now + 1_000);
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 500, seen_id: 503 });
    await instance.prepareSchema9ForTest();
    await instance.runMigrationsForTest(false);

    const seenRows = await instance.seenSequencesForTest();
    const sequenceByMessageId = new Map(seenRows.map((row) => [row.message_id, row.arrival_seq]));
    const maxRetainedSequence = retained.seqs.at(-1)!;
    expect([first.seqs[0], second.seqs[0], third.seqs[0]].map((seq) => sequenceByMessageId.get(`fixture-${String(seq)}`)))
      .toEqual([maxRetainedSequence + 3, maxRetainedSequence + 1, maxRetainedSequence + 2]);
    expect(retained.seqs.map((seq) => sequenceByMessageId.get(`fixture-${String(seq)}`))).toEqual(retained.seqs);
    expect(seenRows.filter((row) => [first.seqs[0], second.seqs[0], third.seqs[0]]
      .some((seq) => row.message_id === `fixture-${String(seq)}`))).toEqual([
      { message_id: `fixture-${String(second.seqs[0])}`, arrival_seq: maxRetainedSequence + 1 },
      { message_id: `fixture-${String(third.seqs[0])}`, arrival_seq: maxRetainedSequence + 2 },
      { message_id: `fixture-${String(first.seqs[0])}`, arrival_seq: maxRetainedSequence + 3 }
    ]);

    const plan = (await instance.migration10SeenBackfillPlanForTest()).join("\n");
    expect(plan).not.toContain("CORRELATED");
    expect(plan).not.toContain("SCAN prior");
    expect(plan.match(/SCAN seen_id/g)).toHaveLength(1);
  });

  it("migrates version nine rows to subscription state tables without changing event data", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.ingest("channel.follow", "2", "schema-nine-event", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "fixture-viewer" }), { isTest: true });
    const before = await instance.eventByMessageIdForTest("schema-nine-event");
    await instance.prepareSchema9ForTest();
    await instance.runMigrationsForTest();

    expect((await instance.inspectSchema()).schemaVersion).toBe("22");
    expect((await instance.inspectSchema()).tables).toEqual(expect.arrayContaining([
      "sub_state", "sub_notice", "sub_end_reconcile", "sub_message_reconcile", "sub_transition"
    ]));
    await expect(instance.eventByMessageIdForTest("schema-nine-event")).resolves.toEqual(before);
    await expect(instance.eventSubRetryForTest()).resolves.toMatchObject({ attempt: 0, reason: "aux_types" });
  });

  it("upgrades version ten rows while preserving subscription state", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const updatedAt = Date.now();
    await instance.setSubStateForTest([{ user_id: userId, login: "migration_subscriber", tier: "2000",
      source: "paid", ended_at: null, updated_at: updatedAt, source_event_at: updatedAt - 1_000,
      baseline_generation: 3 }]);
    const before = await instance.subStateForTest();

    await instance.prepareSchema10ForTest();
    await instance.runMigrationsForTest(false);

    const snapshot = await instance.inspectSchema();
    expect(snapshot.schemaVersion).toBe("22");
    expect(snapshot.eventColumns).toContain("delivery_attempts");
    await expect(instance.subStateForTest()).resolves.toEqual(before);
  });

  it("retries migration ten auxiliary EventSub reconcile after an interrupted initialization", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setEventSubRetryForTest(0, 60_000);
    await instance.prepareSchema9ForTest();

    await instance.runMigrationsForTest(false);

    await expect(instance.eventSubRetryForTest()).resolves.toMatchObject({ reason: "fixture" });
    await expect(instance.migrationAuxEventSubReconcilePendingForTest()).resolves.toBe(true);
    await instance.runMigrationsForTest();
    await expect(instance.eventSubRetryForTest()).resolves.toMatchObject({ attempt: 0, reason: "aux_types" });
    await expect(instance.migrationAuxEventSubReconcilePendingForTest()).resolves.toBe(false);
  });

  it("schedules EventSub reconciliation when migration twelve expands subscription rule types", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.runMigrationsForTest();
    await expect(instance.migrationAuxEventSubReconcilePendingForTest()).resolves.toBe(false);
    await instance.installVersion11RuleFixtureForTest([
      { event_type: "channel.subscription.message", position: 0, name: "Renewal alert",
        conditions: { v: 1, all: [] }, always_actions: [{ type: "alert", alert_id: 1 }], choices: [] },
      { event_type: "channel.subscribe", position: 0, name: "Sonst neu", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] }
    ]);
    expect(await instance.eventSubTypes()).toContain("channel.subscription.message");
    expect(await instance.eventSubTypes()).not.toContain("channel.subscribe");

    await instance.runMigrationsForTest(false);

    await expect(instance.migrationAuxEventSubReconcilePendingForTest()).resolves.toBe(true);
    await instance.runMigrationsForTest();
    await expect(instance.eventSubRetryForTest()).resolves.toMatchObject({ reason: "aux_types" });
    await expect(instance.migrationAuxEventSubReconcilePendingForTest()).resolves.toBe(false);
  });

  it("keeps migration twelve counter labels unique and leaves tombstoned names deleted", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);

    const labelOwner = await instance.createCounter("Existing label owner", testActor);
    expect(await instance.updateCounter(labelOwner.counter!.name, { label: "SUBS" }, testActor)).toMatchObject({ ok: true });
    const deleted = await instance.createCounter("Legacy deleted", testActor);
    expect(await instance.deleteCounter(deleted.counter!.name, testActor)).toEqual({ ok: true });

    await instance.installVersion11RuleFixtureForTest([{
      event_type: "channel.subscribe", position: 0, name: "Counter migration",
      conditions: { v: 1, all: [] },
      always_actions: [
        { type: "counter", counter: "subs", delta: 1 },
        { type: "counter", counter: deleted.counter!.name, delta: 1 }
      ], choices: []
    }]);

    await instance.runMigrationsForTest(false);

    const counters = await instance.listCounters();
    expect(counters).toContainEqual(expect.objectContaining({ name: "subs", label: "subs (automatisch)" }));
    expect(counters).not.toContainEqual(expect.objectContaining({ name: deleted.counter!.name }));
  });

  it("does not schedule EventSub reconciliation when migration keeps the desired types", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.runMigrationsForTest();
    await expect(instance.migrationAuxEventSubReconcilePendingForTest()).resolves.toBe(false);
    await instance.installVersion11RuleFixtureForTest([
      { event_type: "channel.subscribe", position: 0, name: "New sub alert",
        conditions: { v: 1, all: [{ field: "twitch.is_gift", op: "eq", value: false }] },
        always_actions: [{ type: "alert", alert_id: 1 }], choices: [] },
      { event_type: "channel.subscription.message", position: 0, name: "Renewal alert",
        conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" }] },
        always_actions: [{ type: "alert", alert_id: 1 }], choices: [] },
      { event_type: "channel.subscribe", position: 1, name: "Sonst neu", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] },
      { event_type: "channel.subscription.message", position: 1, name: "Sonst resub", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] }
    ]);
    expect(await instance.eventSubTypes()).toEqual(expect.arrayContaining([
      "channel.subscribe", "channel.subscription.message"
    ]));

    await instance.runMigrationsForTest(false);

    await expect(instance.migrationAuxEventSubReconcilePendingForTest()).resolves.toBe(false);
  });

  it("keeps migrated playback variants valid with eight existing side effects", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.installVersion11RuleFixtureForTest([
      { event_type: "channel.subscribe", position: 0, name: "Eight actions plus playback",
        conditions: { v: 1, all: [] }, always_actions: [{ type: "alert", alert_id: 1 }],
        choices: [{ weight_pct: 100, actions: Array.from({ length: 8 }, () =>
          ({ type: "ignore", count_as: null })) }] },
      { event_type: "channel.subscribe", position: 1, name: "Sonst neu", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] }
    ]);

    await instance.runMigrationsForTest(false);

    const migrated = await instance.rulesForTest("alertwerk.sub");
    const rule = migrated.find((row) => row.name === "Eight actions plus playback") as unknown as Rule;
    expect(rule.choices[0]?.actions).toHaveLength(9);
    expect(validateRule({ event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
      priority: rule.priority, conditions: rule.conditions, text_override: rule.text_override,
      cooldown_s: rule.cooldown_s, cooldown_scope: rule.cooldown_scope,
      always_actions: rule.always_actions, choices: rule.choices, is_fallback: rule.is_fallback }, "alertwerk.sub"))
      .toEqual([]);
  });

  it("carries an active renewal fallback cooldown onto an identical surviving fallback", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:00:00.000Z"));
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const identicalFallback = (eventType: string, position: number, name: string) => ({
      event_type: eventType, position, name, is_fallback: true,
      conditions: { v: 1, all: [] }, cooldown_s: 30, cooldown_scope: "user",
      always_actions: [{ type: "ignore", count_as: null }], choices: []
    });
    await instance.installVersion11RuleFixtureForTest([
      identicalFallback("channel.subscribe", 0, "Sonst neu"),
      identicalFallback("channel.subscription.message", 0, "Sonst resub")
    ]);
    const [subscribeFallback] = await instance.rulesForTest("channel.subscribe");
    const [renewalFallback] = await instance.rulesForTest("channel.subscription.message");
    const viewerA = syntheticTwitchId();
    const viewerB = syntheticTwitchId();
    await instance.setCooldownForTest(Number(subscribeFallback!.id), viewerA, Date.now() + 60_000);
    await instance.setCooldownForTest(Number(renewalFallback!.id), viewerA, Date.now() + 30_000);
    await instance.setCooldownForTest(Number(renewalFallback!.id), viewerB, Date.now() + 60_000);

    await instance.runMigrationsForTest(false);

    vi.setSystemTime(new Date(Date.now() + 45_000));
    for (const [label, actorId] of [["surviving", viewerA], ["transferred", viewerB]] as const) {
      const messageId = `resub-after-fallback-merge-${label}`;
      await instance.ingest("channel.subscription.message", "1", messageId, Date.now(),
        fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId }));
      await expect(instance.eventByMessageIdForTest(messageId)).resolves.toMatchObject({ status: "cooldown" });
    }
  });

  it("migrates a version-11 Sub fixture and preserves playback decisions and per-origin order", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const legacyRows = [
      { event_type: "channel.subscribe", position: 0, name: "Subscribe without variants",
        conditions: { v: 1, all: Array.from({ length: 12 }, () =>
          ({ field: "twitch.is_gift", op: "eq", value: false })) },
        always_actions: [{ type: "alert", alert_id: 1 }, { type: "counter", counter: "subs", delta: 1 }],
        choices: [] },
      { event_type: "channel.subscribe", position: 1, name: "Subscribe variant playback",
        conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" }] },
        always_actions: [{ type: "topfi", fallback_alert_id: 1 }],
        choices: [{ weight_pct: 65, actions: [{ type: "alert", alert_id: 1 }] },
          { weight_pct: 35, actions: [{ type: "ignore", count_as: null }] }] },
      { event_type: "channel.subscription.message", position: 0, name: "Resub playback",
        conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" }] },
        always_actions: [{ type: "topfi", fallback_alert_id: 1 }], choices: [] },
      { event_type: "channel.subscribe", position: 2, name: "Sonst neu", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] },
      { event_type: "channel.subscription.message", position: 1, name: "Sonst resub", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] }
    ];
    await instance.installVersion11RuleFixtureForTest(legacyRows);
    const legacyOrdinaryRows = legacyRows.filter((row) => row.is_fallback !== true);
    const beforeRules = legacyOrdinaryRows.map((row, index) => ({
      id: index + 1, record_id: `legacy-${String(index)}`, event_type: "alertwerk.sub" as RuleEventType,
      position: Number(row.position), enabled: true, name: String(row.name),
      conditions: row.conditions as Rule["conditions"], text_override: null, cooldown_s: 0,
      cooldown_scope: "rule" as const, priority: 0 as const, is_fallback: false, include_gifts: false,
      always_actions: row.always_actions as Rule["always_actions"], choices: row.choices as Rule["choices"],
      needs_remote: false, tts_user_text: null, updated_at: 0, revision: 1
    }));
    const envFor = (rules: Rule[]): EvalEnv => ({
      now: 1, rulesFor: () => rules, random: () => 0, snapshot: () => ({ blocked: false }),
      inBlocklist: () => false, nameHitsTerms: () => false, listContains: () => false,
      cooldownUntil: () => 0, remote: () => ({ state: "failed", fields: [] })
    });
    const subscribeEvent = parseEvent("channel.subscribe", "1", fixtureFor("channel.subscribe"));
    const renewalEvent = parseEvent("channel.subscription.message", "1", fixtureFor("channel.subscription.message"));
    if (!subscribeEvent.ok || !renewalEvent.ok) throw new Error("sub_fixture_invalid");
    const beforePlayback = [
      { event: subscribeEvent.event, type: "channel.subscribe" },
      { event: renewalEvent.event, type: "channel.subscription.message" }
    ].map(({ event, type }) => {
      const sourceRules = beforeRules.filter((_rule, index) => legacyOrdinaryRows[index]?.event_type === type);
      const decision = evaluate(event, envFor(sourceRules), { allowRemote: true, isTest: true, draw: 0 });
      const action = decision.kind === "match" ? decision.plan.actions.find((item) => item.type === "alert" ||
        item.type === "topfi") : undefined;
      return action?.type === "alert" ? { type: action.type, alert_id: action.alert_id }
        : action?.type === "topfi" ? { type: action.type, fallback_alert_id: action.fallback_alert_id } : null;
    });

    await instance.runMigrationsForTest(false);

    const migrated = await instance.rulesForTest("alertwerk.sub");
    expect((await instance.inspectSchema()).schemaVersion).toBe("22");
    expect(migrated.map((row) => row.name)).toEqual([
      "Subscribe without variants", "Resub playback", "Subscribe variant playback", "Sonst neu"
    ]);
    for (const row of migrated) {
      const rule = row as unknown as Rule;
      expect(validateRule({
        event_type: rule.event_type,
        name: rule.name,
        enabled: rule.enabled,
        priority: rule.priority,
        conditions: rule.conditions,
        text_override: rule.text_override,
        cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope,
        always_actions: rule.always_actions,
        choices: rule.choices,
        is_fallback: rule.is_fallback
      }, "alertwerk.sub"), `invalid migrated rule ${rule.name}`).toEqual([]);
    }
    expect(migrated[0]?.conditions).toMatchObject({ all: expect.arrayContaining([
      { field: "twitch.is_gift", op: "eq", value: false },
      { field: "ctx.sub_kind", op: "eq", value: "new" }
    ]) });
    expect(migrated[1]?.conditions).toMatchObject({ all: expect.arrayContaining([
      { field: "twitch.tier", op: "eq", value: "1000" },
      { field: "ctx.sub_kind", op: "eq", value: "renewal" }
    ]) });
    expect(migrated[2]?.conditions).toMatchObject({ all: expect.arrayContaining([
      { field: "twitch.tier", op: "eq", value: "1000" },
      { field: "ctx.sub_kind", op: "eq", value: "new" }
    ]) });
    expect(migrated[0]).toMatchObject({ always_actions: [{ type: "counter", counter: "subs", delta: 1 }],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }] });
    expect(migrated[2]).toMatchObject({ always_actions: [], choices: [
      { weight_pct: 65, actions: [{ type: "alert", alert_id: 1 }] },
      { weight_pct: 35, actions: [{ type: "ignore", count_as: null }, { type: "topfi", fallback_alert_id: 1 }] }
    ] });
    expect(migrated.at(-1)).toMatchObject({ is_fallback: true, name: "Sonst neu" });
    await expect(instance.listCounters()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "subs", label: "subs" })
    ]));
    const afterRules = migrated.map((row) => row as unknown as Rule);
    const afterPlayback = [subscribeEvent.event, renewalEvent.event].map((event) => {
      const decision = evaluate(event, envFor(afterRules), { allowRemote: true, isTest: true, draw: 0 });
      const action = decision.kind === "match" ? decision.plan.actions.find((item) => item.type === "alert" ||
        item.type === "topfi") : undefined;
      return action?.type === "alert" ? { type: action.type, alert_id: action.alert_id }
        : action?.type === "topfi" ? { type: action.type, fallback_alert_id: action.fallback_alert_id } : null;
    });
    expect(afterPlayback).toEqual(beforePlayback);
  });

  it("keeps distinct legacy Sonst effects as renewal before the new-sub fallback", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.installVersion11RuleFixtureForTest([
      { event_type: "channel.subscribe", position: 0, name: "Sonst neu", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] },
      { event_type: "channel.subscription.message", position: 0, name: "Sonst resub", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "counter", counter: "legacy", delta: 1 }], choices: [] }
    ]);

    await instance.runMigrationsForTest(false);

    const migrated = await instance.rulesForTest("alertwerk.sub");
    expect(migrated).toHaveLength(2);
    expect(migrated[0]).toMatchObject({ name: "Sonst resub", is_fallback: false, is_legacy_fallback: true, position: 0,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }] } });
    expect(migrated[1]).toMatchObject({ name: "Sonst neu", is_fallback: true, position: 1,
      conditions: { v: 1, all: [] } });
  });

  it("keeps a migrated renewal fallback below rules created afterward", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.installVersion11RuleFixtureForTest([
      { event_type: "channel.subscribe", position: 0, name: "Sonst neu", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] },
      { event_type: "channel.subscription.message", position: 0, name: "Sonst resub", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "counter", counter: "legacy", delta: 1 }], choices: [] }
    ]);

    await instance.runMigrationsForTest(false);
    const specificRuleId = await createRule(instance, {
      eventType: "channel.subscription.message", name: "Specific renewal",
      conditions: [{ field: "twitch.tier", op: "eq", value: "2000" }],
      actions: [{ type: "ignore", count_as: null }]
    });

    const rules = await instance.rulesForTest("alertwerk.sub");
    expect(rules.map((rule) => rule.name)).toEqual(["Specific renewal", "Sonst resub", "Sonst neu"]);
    expect(rules[1]).toMatchObject({ is_legacy_fallback: true, is_fallback: false });
    const parsed = parseEvent("channel.subscription.message", "1", {
      ...fixtureFor("channel.subscription.message"), tier: "2000"
    });
    if (!parsed.ok) throw new Error("renewal_fixture_invalid");
    const decision = evaluate(parsed.event, {
      now: 1,
      rulesFor: () => rules as unknown as Rule[],
      random: () => 0,
      snapshot: () => ({ blocked: false }),
      inBlocklist: () => false,
      nameHitsTerms: () => false,
      listContains: () => false,
      cooldownUntil: () => 0,
      remote: () => ({ state: "failed", fields: [] })
    }, { allowRemote: true, isTest: true, draw: 0 });
    expect(decision).toMatchObject({ kind: "match", rule: { id: specificRuleId } });
  });

  it("migrates version eight rows while leaving their transition time unknown", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.ingest("channel.follow", "2", "legacy-event-row", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "legacy-viewer" }), { isTest: true });
    await instance.setEventStatusForTest("legacy-event-row", "done");
    await instance.prepareSchema8ForTest();
    await instance.runMigrationsForTest();

    const row = await instance.eventByMessageIdForTest("legacy-event-row");
    const history = JSON.parse(String(row?.history)) as Array<{ status: string; at: number | null; reason?: string }>;
    expect((await instance.inspectSchema()).schemaVersion).toBe("22");
    expect(history).toEqual([{ status: "done", phase: null, at: null, reason: "legacy_snapshot" }]);
  });

  it("splits legacy Topfi POST attempts from overlay delivery retries", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const topfiRuleId = await setFallbackActions(instance, "channel.subscribe", [
      { type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }
    ]);
    await instance.ingest("channel.follow", "2", "legacy-delivery-retry", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "legacy-viewer" }), { isTest: true });
    await instance.ingest("channel.subscribe", "1", "legacy-topfi-retries", Date.now(),
      fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: "legacy-subscriber" }),
      { isTest: true, forceRuleId: topfiRuleId });
    await instance.setLegacyAttemptsForTest("legacy-delivery-retry", 1);
    await instance.setLegacyAttemptsForTest("legacy-topfi-retries", 3, 2);

    await instance.prepareSchema8ForTest();
    await instance.runMigrationsForTest();

    await expect(instance.eventByMessageIdForTest("legacy-delivery-retry"))
      .resolves.toMatchObject({ attempts: 0, delivery_attempts: 1 });
    await expect(instance.eventByMessageIdForTest("legacy-topfi-retries"))
      .resolves.toMatchObject({ attempts: 2, delivery_attempts: 1 });
  });

  it("migrates the alert media columns from empty, 8, 9, 10, 11 and 13 up to the current version and keeps alerts", async () => {
    const fixtureRows = [{ event_type: "channel.subscribe", position: 1, name: "Fixture", conditions: {},
      always_actions: [], choices: [] }];
    const starts: Array<[string, (instance: ChannelTestStub) => Promise<void>]> = [
      ["empty", async () => {}],
      ["8", (instance) => instance.prepareSchema8ForTest()],
      ["9", (instance) => instance.prepareSchema9ForTest()],
      ["10", (instance) => instance.prepareSchema10ForTest()],
      ["11", (instance) => instance.installVersion11RuleFixtureForTest(fixtureRows)],
      ["13", (instance) => instance.prepareSchema13ForTest()]
    ];
    for (const [label, prepare] of starts) {
      const channelId = syntheticTwitchId();
      const instance = channel(`migration-14-${label}`);
      await instance.activate(channelId);
      const before = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as
        { alerts: Array<{ id: number; name: string; doc: unknown }> };
      expect(before.alerts.length).toBeGreaterThan(0);
      if (label === "empty") {
        expect(await instance.alertColumnsForTest()).toEqual(expect.arrayContaining(["media_last_id", "media_next_id"]));
        expect((await instance.inspectSchema()).schemaVersion).toBe("22");
      } else {
        await prepare(instance);
        const old = await instance.alertColumnsForTest();
        expect(old).not.toContain("media_last_id");
        expect(old).not.toContain("media_next_id");
      }
      await instance.runMigrationsForTest(false);
      expect((await instance.inspectSchema()).schemaVersion).toBe("22");
      expect(await instance.alertColumnsForTest()).toEqual(expect.arrayContaining(["media_last_id", "media_next_id"]));
      const after = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as
        { alerts: Array<{ id: number; name: string; doc: unknown }> };
      expect(after.alerts.map(({ id, name, doc }) => ({ id, name, doc })))
        .toEqual(before.alerts.map(({ id, name, doc }) => ({ id, name, doc })));
      for (const alert of after.alerts) {
        await expect(instance.alertMediaStateForTest(alert.id)).resolves
          .toMatchObject({ media_last_id: null, media_next_id: null });
      }
    }
  });

  it("adds the rule include_gifts column from empty, 11 and 14 and keeps rules with the flag off", async () => {
    const fixtureRows = [{ event_type: "channel.subscribe", position: 1, name: "Fixture", conditions: {},
      always_actions: [], choices: [] }];
    const starts: Array<[string, (instance: ChannelTestStub) => Promise<void>]> = [
      ["empty", async () => {}],
      ["11", (instance) => instance.installVersion11RuleFixtureForTest(fixtureRows)],
      ["14", (instance) => instance.prepareSchema14ForTest()]
    ];
    for (const [label, prepare] of starts) {
      const instance = channel(`migration-15-${label}`);
      await instance.activate(syntheticTwitchId());
      if (label === "empty") {
        expect((await instance.inspectSchema()).ruleColumns).toContain("include_gifts");
      } else {
        await prepare(instance);
        expect((await instance.inspectSchema()).ruleColumns).not.toContain("include_gifts");
      }
      await instance.runMigrationsForTest(false);
      const snapshot = await instance.inspectSchema();
      expect(snapshot.schemaVersion).toBe("22");
      expect(snapshot.ruleColumns).toContain("include_gifts");
      const rules = await instance.rulesForTest("alertwerk.sub");
      expect(rules.length).toBeGreaterThan(0);
      for (const rule of rules) expect(rule).toMatchObject({ include_gifts: false });
    }
  });

  it("adds the media trim columns from empty, 14 and 15 and keeps media untrimmed", async () => {
    const starts: Array<[string, (instance: ChannelTestStub) => Promise<void>]> = [
      ["empty", async () => {}],
      ["14", (instance) => instance.prepareSchema14ForTest()],
      ["15", (instance) => instance.prepareSchema15ForTest()]
    ];
    for (const [label, prepare] of starts) {
      const instance = channel(`migration-16-${label}`);
      await instance.activate(syntheticTwitchId());
      const before = await (await instance.fetch(new Request("https://channel.internal/media"))).json();
      expect(JSON.stringify(before)).toContain("standard");
      if (label === "empty") {
        expect((await instance.inspectSchema()).mediaColumns).toEqual(expect.arrayContaining(["trim_start_ms", "trim_end_ms"]));
      } else {
        await prepare(instance);
        const old = (await instance.inspectSchema()).mediaColumns;
        expect(old).not.toContain("trim_start_ms");
        expect(old).not.toContain("trim_end_ms");
        expect(old).not.toContain("volume");
        expect(old).not.toContain("loudness");
      }
      await instance.runMigrationsForTest(false);
      const snapshot = await instance.inspectSchema();
      expect(snapshot.schemaVersion).toBe("22");
      expect(snapshot.mediaColumns.slice(-5)).toEqual(["trim_start_ms", "trim_end_ms", "trashed_at", "volume", "loudness"]);
      expect(await (await instance.fetch(new Request("https://channel.internal/media"))).json()).toEqual(before);
      expect(snapshot.soundMetadata).not.toBeNull();
    }
  });

  it("computes eventSubTypes without the include_gifts column and treats the flag as off", async () => {
    const instance = channel("event-sub-types-without-gift-column");
    await instance.activate(syntheticTwitchId());
    for (const type of ["channel.subscription.gift", "alertwerk.sub"]) {
      await instance.setLegacyRuleActionsForTest(await fallbackRuleId(instance, type),
        [{ type: "ignore", count_as: null }], []);
    }
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Mit Geschenken", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
        include_gifts: true, expected_revision: 0 })
    }));
    expect(created.status).toBe(201);
    expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");
    await instance.prepareSchema14ForTest();
    expect((await instance.inspectSchema()).ruleColumns).not.toContain("include_gifts");
    const types = await instance.eventSubTypes();
    expect(types).toContain("channel.subscribe");
    expect(types).not.toContain("channel.subscription.gift");
    await instance.runMigrationsForTest(false);
    expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");
  });

  describe("include_gifts on sub rules", () => {
    const subRule = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
      event_type: "alertwerk.sub", name: "Mit Geschenken", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] }, text_override: null,
      cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0, ...patch
    });
    const send = (instance: ChannelTestStub, method: string, path: string, body: unknown): Promise<Response> =>
      instance.fetch(new Request(`https://channel.internal${path}`, { method,
        headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) }));
    const ruleList = async (instance: ChannelTestStub): Promise<Array<Record<string, unknown>>> =>
      (await (await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub")))
        .json() as { rules: Array<Record<string, unknown>> }).rules;
    const retryGeneration = async (instance: ChannelTestStub): Promise<number> => {
      const retry = await instance.eventSubRetryForTest();
      return typeof retry?.generation === "number" ? retry.generation : 0;
    };
    async function silenceGiftAndSubFallbacks(instance: ChannelTestStub): Promise<void> {
      for (const type of ["channel.subscription.gift", "alertwerk.sub"]) {
        const id = await fallbackRuleId(instance, type);
        await instance.setLegacyRuleActionsForTest(id, [{ type: "ignore", count_as: null }], []);
      }
    }

    it("subscribes to gifts for a ticked rule without a gift rule and unsubscribes when it is switched off", async () => {
      const instance = channel("include-gifts-subscription");
      await instance.activate(syntheticTwitchId());
      await silenceGiftAndSubFallbacks(instance);
      expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");

      const beforeCreate = await instance.eventSubRetryForTest();
      const created = await send(instance, "POST", "/rules", subRule({ include_gifts: true }));
      expect(created.status).toBe(201);
      const rule = await created.json() as { id: number; revision: number; record_id: string; include_gifts: boolean };
      expect(rule.include_gifts).toBe(true);
      expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");
      expect(await instance.eventSubRetryForTest()).not.toEqual(beforeCreate);

      const beforeOff = await retryGeneration(instance);
      const off = await send(instance, "PUT", `/rules/${rule.id}`, subRule({ include_gifts: false,
        expected_revision: rule.revision, expected_record_id: rule.record_id }));
      expect(off.status).toBe(200);
      expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");
      expect(await instance.eventSubRetryForTest()).toMatchObject({ reason: "rules" });
      expect(await retryGeneration(instance)).toBeGreaterThan(beforeOff);
    });

    it("unsubscribes and resubscribes gifts when a ticked rule is disabled and enabled again", async () => {
      const instance = channel("include-gifts-disable-enable");
      await instance.activate(syntheticTwitchId());
      await silenceGiftAndSubFallbacks(instance);
      const rule = await (await send(instance, "POST", "/rules", subRule({ include_gifts: true })))
        .json() as { id: number; revision: number; record_id: string };
      expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");

      const before = await retryGeneration(instance);
      const disabled = await send(instance, "PUT", `/rules/${rule.id}`, subRule({ include_gifts: true,
        enabled: false, expected_revision: rule.revision, expected_record_id: rule.record_id }));
      expect(disabled.status).toBe(200);
      expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");
      expect(await retryGeneration(instance)).toBeGreaterThan(before);

      const afterDisable = await retryGeneration(instance);
      const enabled = await send(instance, "PUT", `/rules/${rule.id}`, subRule({ include_gifts: true,
        enabled: true, expected_revision: rule.revision + 1, expected_record_id: rule.record_id }));
      expect(enabled.status).toBe(200);
      expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");
      expect(await retryGeneration(instance)).toBeGreaterThan(afterDisable);
    });

    it("triggers the reconcile when deleting a ticked rule", async () => {
      const instance = channel("include-gifts-delete-reconcile");
      await instance.activate(syntheticTwitchId());
      await silenceGiftAndSubFallbacks(instance);
      const rule = await (await send(instance, "POST", "/rules", subRule({ include_gifts: true })))
        .json() as { id: number; revision: number; record_id: string };
      const before = await retryGeneration(instance);
      const removed = await send(instance, "DELETE", `/rules/${rule.id}`,
        { expected_revision: rule.revision, expected_record_id: rule.record_id });
      expect(removed.status).toBe(204);
      expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");
      expect(await instance.eventSubRetryForTest()).toMatchObject({ reason: "rules" });
      expect(await retryGeneration(instance)).toBeGreaterThan(before);
    });

    it("keeps the gift type and does not reconcile when the flag is removed next to a firing gift rule", async () => {
      const instance = channel("include-gifts-with-gift-rule");
      await instance.activate(syntheticTwitchId());
      expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");
      const rule = await (await send(instance, "POST", "/rules", subRule({ include_gifts: true })))
        .json() as { id: number; revision: number; record_id: string };
      expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");
      const before = await retryGeneration(instance);
      const off = await send(instance, "PUT", `/rules/${rule.id}`, subRule({ include_gifts: false,
        expected_revision: rule.revision, expected_record_id: rule.record_id }));
      expect(off.status).toBe(200);
      expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");
      expect(await retryGeneration(instance)).toBe(before);
    });

    it("does not subscribe to gifts for a disabled ticked rule, after deleting it, or when it cannot fire", async () => {
      const instance = channel("include-gifts-disabled");
      await instance.activate(syntheticTwitchId());
      await silenceGiftAndSubFallbacks(instance);
      const disabled = await send(instance, "POST", "/rules", subRule({ include_gifts: true, enabled: false }));
      expect(disabled.status).toBe(201);
      expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");
      const silent = await send(instance, "POST", "/rules", subRule({ include_gifts: true, name: "Still",
        always_actions: [{ type: "ignore", count_as: null }], choices: [] }));
      expect(silent.status).toBe(201);
      expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");

      const live = await (await send(instance, "POST", "/rules", subRule({ include_gifts: true, name: "Live" })))
        .json() as { id: number; revision: number; record_id: string };
      expect(await instance.eventSubTypes()).toContain("channel.subscription.gift");
      const removed = await send(instance, "DELETE", `/rules/${live.id}`,
        { expected_revision: live.revision, expected_record_id: live.record_id });
      expect(removed.status).toBe(204);
      expect(await instance.eventSubTypes()).not.toContain("channel.subscription.gift");
    });

    it("defaults to false, keeps the stored value on PUT without the field and bumps the revision on a toggle", async () => {
      const instance = channel("include-gifts-put");
      await instance.activate(syntheticTwitchId());
      const plain = await (await send(instance, "POST", "/rules", subRule())).json() as
        { id: number; include_gifts: boolean };
      expect(plain.include_gifts).toBe(false);

      const ticked = await (await send(instance, "POST", "/rules", subRule({ include_gifts: true, name: "Ticked" })))
        .json() as { id: number; revision: number; record_id: string };
      const kept = await send(instance, "PUT", `/rules/${ticked.id}`, subRule({ name: "Renamed",
        expected_revision: ticked.revision, expected_record_id: ticked.record_id }));
      expect(kept.status).toBe(200);
      const afterRename = await kept.json() as { include_gifts: boolean; revision: number; record_id: string };
      expect(afterRename).toMatchObject({ include_gifts: true, revision: ticked.revision + 1 });

      const toggled = await send(instance, "PUT", `/rules/${ticked.id}`, subRule({ name: "Renamed",
        include_gifts: false, expected_revision: afterRename.revision, expected_record_id: afterRename.record_id }));
      expect(await toggled.json()).toMatchObject({ include_gifts: false, revision: afterRename.revision + 1 });
      const stored = (await ruleList(instance)).find((rule) => rule.id === ticked.id);
      expect(stored).toMatchObject({ include_gifts: false });
    });

    it("rejects the flag on other rule types, on the carried-over resub rule and for non-booleans", async () => {
      const instance = channel("include-gifts-validation");
      await instance.activate(syntheticTwitchId());
      const raid = await send(instance, "POST", "/rules", { event_type: "channel.raid", name: "Raid", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
        include_gifts: true, expected_revision: 0 });
      expect(raid.status).toBe(400);
      expect(await raid.json()).toMatchObject({ fields: expect.arrayContaining([
        { field: "include_gifts", code: "include_gifts" }]) });
      const offOnRaid = await send(instance, "POST", "/rules", { event_type: "channel.raid", name: "Raid",
        enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0,
        cooldown_scope: "rule", always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert",
          alert_id: 1 }] }], include_gifts: false, expected_revision: 0 });
      expect(offOnRaid.status).toBe(201);

      const notBoolean = await send(instance, "POST", "/rules", subRule({ include_gifts: "yes" }));
      expect(notBoolean.status).toBe(400);
      expect(await notBoolean.json()).toMatchObject({ fields: expect.arrayContaining([
        { field: "include_gifts", code: "boolean" }]) });

      const fixtureRows = [
        { event_type: "channel.subscribe", position: 0, name: "Sonst neu", is_fallback: true, conditions: { v: 1, all: [] },
          always_actions: [{ type: "ignore", count_as: null }], choices: [] },
        { event_type: "channel.subscription.message", position: 0, name: "Sonst resub", is_fallback: true,
          conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }],
          choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }] }
      ];
      const legacy = channel("include-gifts-legacy-fallback");
      await legacy.activate(syntheticTwitchId());
      await legacy.installVersion11RuleFixtureForTest(fixtureRows);
      await legacy.runMigrationsForTest(false);
      const carried = (await ruleList(legacy)).find((rule) => rule.is_legacy_fallback === true)!;
      expect(carried).toBeDefined();
      const attempt = await send(legacy, "PUT", `/rules/${String(carried.id)}`, {
        event_type: "alertwerk.sub", name: carried.name, enabled: true, priority: carried.priority,
        conditions: carried.conditions, text_override: carried.text_override, cooldown_s: carried.cooldown_s,
        cooldown_scope: carried.cooldown_scope, always_actions: carried.always_actions, choices: carried.choices,
        include_gifts: true, expected_revision: carried.revision, expected_record_id: carried.record_id });
      expect(attempt.status).toBe(400);
      expect(await attempt.json()).toMatchObject({ fields: expect.arrayContaining([
        { field: "include_gifts", code: "include_gifts" }]) });
    });

    it("allows the flag on the Sonst rule of the sub rules", async () => {
      const instance = channel("include-gifts-fallback");
      await instance.activate(syntheticTwitchId());
      const fallback = (await ruleList(instance)).find((rule) => rule.is_fallback === true)!;
      const response = await send(instance, "PUT", `/rules/${String(fallback.id)}`, {
        event_type: "alertwerk.sub", name: fallback.name, enabled: true, priority: fallback.priority,
        conditions: fallback.conditions, text_override: fallback.text_override, cooldown_s: fallback.cooldown_s,
        cooldown_scope: fallback.cooldown_scope, always_actions: fallback.always_actions, choices: fallback.choices,
        include_gifts: true, expected_revision: fallback.revision, expected_record_id: fallback.record_id });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ include_gifts: true });
    });
  });

  it("keeps the media list of a duplicated alert and leaves both media columns empty", async () => {
    const instance = channel("duplicate-alert-media");
    await instance.activate(syntheticTwitchId());
    const first = await instance.insertMediaForTest("video", "dup-video-a");
    const second = await instance.insertMediaForTest("video", "dup-video-b");
    const list = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as
      { alerts: Array<{ id: number; doc: { layers: Array<Record<string, unknown>> } }> };
    const seed = list.alerts[0]!;
    const template = seed.doc.layers[0]!;
    const doc = { ...seed.doc, layers: [...seed.doc.layers, {
      id: "medialist", type: "video", name: "Clip", media_id: first, audio: false, loop: false,
      x: 0, y: 0, w: 50, h: 50, z: 1, fit: "cover", opacity: 1, enter: template.enter, exit: template.exit,
      states: ["normal"], media_list: { ids: [first, second] }
    }] };
    const post = (name: string, body: unknown): Promise<Response> => instance.fetch(new Request(
      "https://channel.internal/alerts", { method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ name, doc: body, expected_revision: 0 }) }));
    const originalResponse = await post("Original", doc);
    expect(originalResponse.status).toBe(201);
    const original = await originalResponse.json() as { id: number; doc: unknown };
    await instance.setAlertMediaStateForTest(original.id, first, second);
    await expect(instance.alertMediaStateForTest(original.id)).resolves
      .toMatchObject({ media_last_id: first, media_next_id: second });

    const created = await post("Kopie", original.doc);
    expect(created.status).toBe(201);
    const copy = await created.json() as { id: number; doc: { layers: Array<Record<string, unknown>> } };
    expect(copy.doc).toEqual(original.doc);
    expect(copy.doc.layers.at(-1)).toMatchObject({ media_list: { ids: [first, second] } });
    await expect(instance.alertMediaStateForTest(copy.id)).resolves
      .toMatchObject({ media_last_id: null, media_next_id: null, revision: 1 });
  });

  it("seeds once with one Sonst rule per event type and starter alerts", async () => {
    const instance = channel("seed");
    await instance.ensureSeeded();
    await instance.ensureSeeded();
    const snapshot = await instance.inspectSchema();

    expect(snapshot.schemaVersion).toBe("22");
    expect(snapshot.eventColumns).toEqual(expect.arrayContaining(["trace", "history", "delivery_attempts"]));
    expect(snapshot.tables).toContain("media_upload_reservation");
    expect(snapshot.fallbackCounts).toEqual(Object.fromEntries(RULE_EVENT_TYPES
      .map((type) => [type, 1])));
    expect(snapshot.alertNames).toEqual(expect.arrayContaining(["Standard", "Raid", "Follow-Welle"]));

    for (const type of RULE_EVENT_TYPES) {
      const [rule] = await instance.rulesForTest(type);
      expect(rule, `missing seeded rule for ${type}`).toBeDefined();
      expect(validateRule({
        event_type: rule!.event_type,
        name: rule!.name,
        enabled: rule!.enabled,
        priority: rule!.priority,
        conditions: rule!.conditions,
        text_override: rule!.text_override,
        cooldown_s: rule!.cooldown_s,
        cooldown_scope: rule!.cooldown_scope,
        always_actions: rule!.always_actions,
        choices: rule!.choices,
        is_fallback: rule!.is_fallback
      }, type), `invalid seeded rule for ${type}`).toEqual([]);
    }
  });

  it("seeds non-overlapping text rectangles and an audible sound duration", async () => {
    const seeded = await channel("seed-geometry").inspectSchema();

    for (const alert of seeded.seededAlerts) {
      const layers = JSON.parse(alert.doc) as { layers: Array<{ type: string; id: string; x: number; y: number; w: number; h: number }> };
      const text = layers.layers.filter((layer) => layer.type === "text");
      for (let left = 0; left < text.length; left += 1) {
        for (let right = left + 1; right < text.length; right += 1) {
          const a = text[left]!;
          const b = text[right]!;
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlap, `${alert.name}: ${a.id} overlaps ${b.id}`).toBe(false);
        }
      }
    }
    const standard = seeded.seededAlerts.find((alert) => alert.name === "Standard");
    expect(standard).toBeDefined();
    const standardLayers = (JSON.parse(standard!.doc) as { layers: Array<{
      id: string; type: string; text?: string; x: number; y: number; w: number; h: number
    }> }).layers;
    expect(standardLayers.find((layer) => layer.id === "panel")).toMatchObject({ x: 12, y: 66, w: 76, h: 26 });
    expect(standardLayers.map((layer) => layer.id)).toEqual(expect.arrayContaining(["avatar", "title", "name", "message", "speech"]));
    expect(standardLayers.find((layer) => layer.id === "viewers")).toBeUndefined();
    expect(standardLayers.find((layer) => layer.id === "message")).toMatchObject({ type: "text", text: "{event}" });
    expect(standardLayers.some((layer) => layer.type === "image" && layer.w === 100 && layer.h === 100)).toBe(false);
    expect(seeded.soundMetadata).toEqual({ mime: "audio/mpeg", duration_ms: 600 });
  });

  it("rejects a second stage holder through the unique index", async () => {
    const instance = channel("holder");
    const first = await instance.insertFixtureEvents({ count: 1, status: "playing", deadlineAt: 50_000 });
    expect(first.rejected).toBe(false);

    const second = await instance.insertFixtureEvents({ count: 1, status: "delegating", deadlineAt: 60_000 });
    expect(second.rejected).toBe(true);
    expect(await instance.getStageHolder()).toMatchObject({ deadline_at: 50_000 });
  });

  it("trims old completed rows while preserving queued and held rows", async () => {
    const instance = channel("trim");
    const queuedSeq = (await instance.insertFixtureEvents({ count: 1, status: "queued" })).seqs[0]!;
    const pendingEvalSeq = (await instance.insertFixtureEvents({ count: 1, status: "pending_eval" })).seqs[0]!;
    const delegatingSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegating" })).seqs[0]!;
    const retrySeq = (await instance.insertFixtureEvents({ count: 1, status: "done", nextTryAt: 90_000 })).seqs[0]!;
    const fxSeq = (await instance.insertFixtureEvents({ count: 1, status: "done", fxPending: true, fxDueAt: 90_000 })).seqs[0]!;
    const holderSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegating", deadlineAt: 80_000 })).seqs[0]!;
    await instance.insertFixtureEvents({ count: 505, status: "done" });

    const removed = await instance.trim(100_000);
    const snapshot = await instance.inspectSchema();
    const holder = await instance.getStageHolder();

    expect(removed).toBe(5);
    expect(snapshot.tables).toContain("event");
    expect(holder).toMatchObject({ seq: holderSeq, deadline_at: 80_000 });
    expect(await instance.eventStatuses([queuedSeq, pendingEvalSeq, delegatingSeq, retrySeq, fxSeq, holderSeq])).toEqual([
      `${queuedSeq}:queued`, `${pendingEvalSeq}:pending_eval`, `${delegatingSeq}:delegating`, `${retrySeq}:done`,
      `${fxSeq}:done`, `${holderSeq}:delegating`
    ]);
    expect((await instance.insertFixtureEvents({ count: 0, status: "done" })).seqs).toEqual([]);
    expect(queuedSeq).toBeGreaterThan(0);
  });

  it("keeps delegated events terminal and records delegation deadlines accurately", async () => {
    const instance = channel("transition-deadlines");
    const delegatingSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegating", phase: "posting",
      deadlineAt: 50 })).seqs[0]!;

    await instance.advanceDueTransitionsForTest(100);

    const delegatedSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegated", deadlineAt: 140 })).seqs[0]!;
    await instance.advanceDueTransitionsForTest(150);

    expect(await instance.eventStatuses([delegatedSeq, delegatingSeq])).toEqual([
      `${delegatingSeq}:failed`, `${delegatedSeq}:delegated`
    ]);
    const delegated = await instance.eventByMessageIdForTest(`fixture-${delegatedSeq}`);
    const timedOut = await instance.eventByMessageIdForTest(`fixture-${delegatingSeq}`);
    expect(String(delegated?.render ?? "")).not.toContain("stage_ack_timeout");
    expect(JSON.parse(String(timedOut?.render))).toMatchObject({
      reason: "unclear_deadline", topfi: { state: "failed", error: "unclear_deadline" }
    });
    expect(JSON.parse(String(timedOut?.history))).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "failed", reason: "unclear_deadline" })
    ]));
  });

  it("prunes completed event rows to the latest five hundred and keeps replay dedupe", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const now = Date.now();
    const inserted = await instance.insertFixtureEvents({ count: 501, status: "done", receivedAt: now,
      seen: true, seenAt: now });
    expect(inserted.rejected).toBe(false);
    await instance.trim(now + 1_000);
    expect(await instance.rowCountsForTest()).toMatchObject({ event: 500, seen_id: 501 });
    const oldMessageId = `fixture-${inserted.seqs[0]}`;
    expect(await instance.ingest("channel.follow", "2", oldMessageId, now + 1_000,
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: `${channelId}1` }))).toBe("duplicate");
  });

  it("rolls back the full ingest transaction after an event row is inserted", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const before = await instance.rowCountsForTest();
    const event = fixtureFor("channel.follow", { broadcasterId: channelId, actorId: `${channelId}1` });
    await instance.failNextIngestAfterEventForTest();
    await expect(instance.ingest("channel.follow", "2", "rollback-fixture-event", Date.now(), event))
      .resolves.toBe("invalid_input");
    expect(await instance.rowCountsForTest()).toEqual(before);
  });

  it("does not let an ignored subscription merge suppress the next resub", async () => {
    const instance = channel("7639");
    await instance.activate("7639");
    const updated = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Ignore new subscription", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    expect(updated.status).toBe(201);
    const sub = fixtureFor("channel.subscribe", { broadcasterId: "7639", actorId: "7640" });
    const resub = fixtureFor("channel.subscription.message", { broadcasterId: "7639", actorId: "7640" });
    await instance.ingest("channel.subscribe", "1", "ignored-sub-does-not-merge", Date.now(), sub);
    expect(await instance.ingest("channel.subscribe", "1", "ignored-sub-does-not-merge", Date.now() + 1, sub))
      .toBe("duplicate");
    await instance.ingest("channel.subscription.message", "1", "resub-after-ignored-sub", Date.now() + 1, resub);
    await expect(instance.eventByMessageIdForTest("ignored-sub-does-not-merge")).resolves.toMatchObject({ status: "ignored" });
    await expect(instance.eventByMessageIdForTest("resub-after-ignored-sub")).resolves.toMatchObject({ status: "queued" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 1 });
  });

  it("does not write a subscription merge row when a queued subscription is rejected", async () => {
    const instance = channel("7641");
    await instance.activate("7641");
    await instance.suppressAlarmsForTest(true);
    await instance.setConfigForTest({ queue_max: 1 });
    await instance.insertFixtureEvents({ count: 1, status: "queued", priority: 1 });
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const fallback = rules.rules.find((row) => row.is_fallback === true)!;
    const update = await instance.fetch(new Request(`https://channel.internal/rules/${fallback.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Sonst", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
        expected_revision: fallback.revision, expected_record_id: fallback.record_id })
    }));
    expect(update.status).toBe(200);
    const sub = fixtureFor("channel.subscribe", { broadcasterId: "7641", actorId: "7642" });
    const resub = fixtureFor("channel.subscription.message", { broadcasterId: "7641", actorId: "7642" });
    await instance.ingest("channel.subscribe", "1", "queue-rejected-sub", Date.now(), sub);
    await instance.ingest("channel.subscription.message", "1", "resub-after-rejected-sub", Date.now() + 1, resub);
    await expect(instance.eventByMessageIdForTest("queue-rejected-sub")).resolves.toMatchObject({ status: "expired" });
    await expect(instance.eventByMessageIdForTest("resub-after-rejected-sub")).resolves.toMatchObject({ status: "expired" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 0 });
  });

  it("records subscription merging when an fx-only action accepted the event", async () => {
    const instance = channel("7644");
    await instance.activate("7644");
    const response = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await response.json() as { rules: Array<Record<string, unknown>> };
    const fallback = rules.rules.find((row) => row.is_fallback === true)!;
    await instance.setLegacyRuleActionsForTest(Number(fallback.id), [
      { type: "counter", counter: "subs", delta: 1 }
    ]);
    const subscription = fixtureFor("channel.subscribe", { broadcasterId: "7644", actorId: "viewer-sub" });
    const resub = fixtureFor("channel.subscription.message", { broadcasterId: "7644", actorId: "viewer-sub" });

    await expect(instance.ingest("channel.subscribe", "1", "side-effect-sub", Date.now(), subscription))
      .resolves.toBe("accepted");
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 1 });
    await expect(instance.ingest("channel.subscription.message", "1", "side-effect-resub", Date.now() + 1, resub))
      .resolves.toBe("accepted");
    await expect(instance.eventByMessageIdForTest("side-effect-resub")).resolves.toMatchObject({ status: "ignored" });
  });

  it("protects a legacy Topfi fallback alert reference from deletion", async () => {
    const instance = channel("7643");
    await instance.activate("7643");
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const alertResponse = await instance.fetch(new Request(`https://channel.internal/alerts/${alerts.alerts[0]!.id}`));
    const alert = await alertResponse.json() as { doc: unknown };
    const createdResponse = await instance.fetch(new Request("https://channel.internal/alerts", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: "Legacy Topfi fixture", doc: alert.doc, expected_revision: 0 })
    }));
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { id: number; revision: number; record_id: string };
    const ruleResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const rules = await ruleResponse.json() as { rules: Array<Record<string, unknown>> };
    const fallback = rules.rules.find((row) => row.is_fallback === true)!;
    await instance.setLegacyRuleActionsForTest(Number(fallback.id), [{ type: "topfi", fallback_alert_id: created.id }]);
    const deletion = await instance.fetch(new Request(`https://channel.internal/alerts/${created.id}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: created.revision, expected_record_id: created.record_id })
    }));
    expect(deletion.status).toBe(409);
    expect(await deletion.json()).toMatchObject({ error: "in_use",
      used_by: [expect.objectContaining({ kind: "rule", id: fallback.id })] });
  });

  it("expires pending evaluation rows after their TTL", async () => {
    const instance = channel("pending-ttl");
    const pending = await instance.insertFixtureEvents({ count: 1, status: "pending_eval", receivedAt: 1 });
    await instance.trim(5 * 60_000 + 2);
    expect(await instance.eventStatuses(pending.seqs)).toEqual([`${pending.seqs[0]}:expired`]);
    expect(await instance.eventByMessageIdForTest(`fixture-${pending.seqs[0]}`)).toMatchObject({ status: "expired" });
  });

  it("uses an explicitly requested new-sub fixture before stored renewal conditions", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Not a renewal", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "neq", value: "renewal" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: { "ctx.sub_kind": "new" } })
    }));

    await expect(preview.json()).resolves.toMatchObject({ matched: true, conditions: [
      { field: "ctx.sub_kind", matched: true }
    ] });
  });

  it("uses an explicit new-sub preview kind over a stored renewal condition", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Renewal condition", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: { "ctx.sub_kind": "new" } })
    }));

    await expect(preview.json()).resolves.toMatchObject({ matched: false, conditions: [
      { field: "ctx.sub_kind", matched: false }
    ] });
  });

  it("uses explicit renewal preview fields before stored Sub kind conditions", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "New-only Sub", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };

    for (const fields of [{ "ctx.sub_months": 6 }, { "ctx.sub_streak_months": 3 },
      { "twitch.message.text": "Preview" }, { "twitch.duration_months": 2 }]) {
      const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields })
      }));

      await expect(preview.json()).resolves.toMatchObject({ matched: false, conditions: [
        { field: "ctx.sub_kind", matched: false }
      ] });
    }
  });

  it("preserves explicit Twitch aliases and null streak values in renewal previews", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const createRule = async (name: string, conditions: Rule["conditions"]) => {
      const response = await instance.fetch(new Request("https://channel.internal/rules", {
        method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "alertwerk.sub", name, enabled: true, priority: 0,
          conditions, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
      }));
      expect(response.status).toBe(201);
      return (await response.json() as { id: number }).id;
    };
    const monthsRuleId = await createRule("Explicit month alias", { v: 1, all: [
      { field: "ctx.sub_kind", op: "eq", value: "renewal" },
      { field: "twitch.cumulative_months", op: "gte", value: 12 }
    ] });
    const monthsPreview = await instance.fetch(new Request(`https://channel.internal/rules/${monthsRuleId}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: { "ctx.sub_months": 1, "twitch.cumulative_months": 12 } })
    }));
    await expect(monthsPreview.json()).resolves.toMatchObject({ matched: true });

    const streakRuleId = await createRule("Explicit null streak", { v: 1, all: [
      { field: "ctx.sub_kind", op: "eq", value: "renewal" },
      { field: "twitch.streak_months", op: "gte", value: 3 }
    ] });
    const streakPreview = await instance.fetch(new Request(`https://channel.internal/rules/${streakRuleId}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: { "ctx.sub_streak_months": 3, "twitch.streak_months": null } })
    }));
    await expect(streakPreview.json()).resolves.toMatchObject({ matched: false, conditions: [
      { field: "ctx.sub_kind", matched: true }, { field: "twitch.streak_months", matched: false }
    ] });
  });

  it("uses a renewal fixture for a streak-only Sub rule preview", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Streak renewal", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.sub_streak_months", op: "gte", value: 3 }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: {} })
    }));

    await expect(preview.json()).resolves.toMatchObject({ matched: true, conditions: [
      { field: "ctx.sub_streak_months", matched: true }
    ] });
  });

  it("uses a renewal fixture when Sub month conditions exclude a new subscription", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Five-month renewal", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.sub_months", op: "gte", value: 5 }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: {} })
    }));

    await expect(preview.json()).resolves.toMatchObject({ matched: true, conditions: [
      { field: "ctx.sub_months", matched: true }
    ] });
  });

  it("uses a renewal fixture for a Sub message condition", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Message renewal", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.message", op: "contains", value: "Hallo" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields: {} })
    }));

    await expect(preview.json()).resolves.toMatchObject({ matched: true, conditions: [
      { field: "ctx.message", matched: true }
    ] });
  });

  it("uses an explicit renewal event payload for an unconditional Sub rule preview", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Any Sub", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };
    const event = fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: "preview-user" });

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event })
    }));

    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({ matched: true });
  });

  it("uses an explicit renewal event payload over a conflicting Sub kind condition", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "New-only Sub", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const rule = await created.json() as { id: number };
    const event = fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: "preview-user" });

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event })
    }));

    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({ matched: false, conditions: [
      { field: "ctx.sub_kind", matched: false }
    ] });
  });

  it("accepts an account-age rule and stores locally passing events for tick evaluation", async () => {
    const instance = channel("remote-rule-ingest");
    await instance.activate("7601");
    await instance.suppressPendingEvalAlarmForTest(true);
    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", name: "Recent accounts", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.account_age_days", op: "lte", value: 7 }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    const follow = { broadcaster_user_id: "7601", user_id: "fixture-viewer", user_login: "fixture_viewer",
      user_name: "Fixture Viewer", followed_at: new Date().toISOString() };

    expect(created.status).toBe(201);
    const createdRule = await created.json() as { id: number };
    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${createdRule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({})
    }));
    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({ matched: false, conditions: [
      { field: "ctx.account_age_days", matched: false }
    ] });
    expect(await instance.ingest("channel.follow", "2", "remote-account-age-test", Date.now(), follow,
      { isTest: true, forceRuleId: createdRule.id })).toBe("accepted");
    await expect(instance.eventByMessageIdForTest("remote-account-age-test")).resolves.toMatchObject({
      status: "ignored", rule_id: createdRule.id
    });

    expect(await instance.ingest("channel.follow", "2", "remote-account-age", Date.now(), follow)).toBe("accepted");
    const row = await instance.eventByMessageIdForTest("remote-account-age");

    expect(row).toMatchObject({ status: "pending_eval", rule_id: null });
    expect(JSON.parse(String(row?.plan))).toMatchObject({ ctx: { blocked: false } });
    expect(JSON.parse(String(row?.trace))).toMatchObject({ reason: "pending_eval", rules: [expect.objectContaining({
      conditions: [expect.objectContaining({ field: "ctx.account_age_days", result: "pending" })], outcome: "pending"
    })] });
  });

  it("resolves account age from Helix once and uses the fresh cache on the next ingest", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setFollowWaveFixtureForTest({ threshold: 1_000, windowS: 60, recentAt: [],
      wave: { active: false, ignored: 0, started_at: Date.now(), below_since: null } });
    const ruleId = await createFollowRule(instance, { name: "Account age cache",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    const follow = { broadcaster_user_id: channelId, user_id: userId, user_login: "cache_viewer",
      user_name: "Cache Viewer", followed_at: new Date().toISOString() };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: [{ id: userId, login: "cache_viewer",
        display_name: "Cache Viewer", profile_image_url: "https://static-cdn.jtvnw.net/avatar.png",
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] });
      return Response.json({ data: [] });
    }));
    await instance.ingest("channel.follow", "2", "age-first", Date.now(), follow);
    expect(await instance.eventByMessageIdForTest("age-first")).toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest();
    const resolved = await instance.eventByMessageIdForTest("age-first");
    expect(resolved).toMatchObject({ status: "ignored", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.trace))).toMatchObject({ rules: [expect.objectContaining({
      id: ruleId, outcome: "matched", conditions: [expect.objectContaining({
        field: "ctx.account_age_days", result: "true", actual: expect.any(Number)
      })]
    })] });
    const callsBeforeCacheHit = await instance.fetchCallsForTest();
    expect(callsBeforeCacheHit.some((call) => new URL(call.url).pathname === "/helix/users")).toBe(true);

    await instance.ingest("channel.follow", "2", "age-cache-hit", Date.now() + 1, follow);
    await expect(instance.eventByMessageIdForTest("age-cache-hit")).resolves.toMatchObject({
      status: "ignored", rule_id: ruleId
    });
    expect(await instance.fetchCallsForTest()).toHaveLength(callsBeforeCacheHit.length);
  });

  it("preserves cooldown arrival order across subscribe and renewal event types", async () => {
    const channelId = syntheticTwitchId();
    const cachedUserId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await createFollowRule(instance, { name: "Warm the cached account age",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: url.searchParams.getAll("id").map((id) => ({ id,
        created_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() })) });
      return Response.json({ data: [] });
    }));
    await instance.ingest("channel.follow", "2", "warm-sub-rule-cache", Date.now(), {
      broadcaster_user_id: channelId, user_id: cachedUserId, user_login: "cached_viewer",
      user_name: "Cached Viewer", followed_at: new Date().toISOString()
    });
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("warm-sub-rule-cache")).resolves.toMatchObject({ status: "ignored" });

    const created = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Account age cooldown", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.account_age_days", op: "gte", value: 0 }] },
        text_override: null, cooldown_s: 30, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    expect(created.status).toBe(201);
    const firstUserId = syntheticTwitchId();
    await instance.ingest("channel.subscribe", "1", "older-pending-subscribe", Date.now(),
      fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: firstUserId }));
    const first = await instance.eventByMessageIdForTest("older-pending-subscribe");
    expect(first).toMatchObject({ status: "pending_eval" });

    await instance.ingest("channel.subscription.message", "1", "later-cached-renewal", Date.now() + 1,
      fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: cachedUserId }));
    const later = await instance.eventByMessageIdForTest("later-cached-renewal");
    expect(later).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(later?.plan))).toMatchObject({ cooldown_blocked_seq: first?.seq });

    await instance.processPendingEvaluationsForTest();
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("older-pending-subscribe"))
      .resolves.toMatchObject({ status: "ignored" });
    await expect(instance.eventByMessageIdForTest("later-cached-renewal"))
      .resolves.toMatchObject({ status: "cooldown" });
  });

  it("batches account-age users and resolves no more than ten pending events per tick", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setFollowWaveFixtureForTest({ threshold: 1_000, windowS: 60, recentAt: [],
      wave: { active: false, ignored: 0, started_at: Date.now(), below_since: null } });
    await createFollowRule(instance, { name: "Account age batch",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    const ids = Array.from({ length: 12 }, () => syntheticTwitchId());
    for (const [index, userId] of ids.entries()) {
      await instance.ingest("channel.follow", "2", `age-batch-${index}`, Date.now(), {
        broadcaster_user_id: channelId, user_id: userId, user_login: `batch_${index}`,
        user_name: `Batch ${index}`, followed_at: new Date().toISOString()
      });
    }
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: url.searchParams.getAll("id").map((id) => ({
        id, login: `batch_${id}`, created_at: new Date(Date.now() - 86_400_000).toISOString()
      })) });
      return Response.json({ data: [] });
    }));
    await instance.processPendingEvaluationsForTest();
    const rows = await Promise.all(ids.map((_, index) => instance.eventByMessageIdForTest(`age-batch-${index}`)));
    const seqs = rows.map((row) => Number(row?.seq));
    const statuses = await instance.eventStatuses(seqs);
    expect(statuses.slice(0, 10).every((status) => status.endsWith(":ignored"))).toBe(true);
    expect(statuses.slice(10)).toEqual(seqs.slice(10).map((seq) => `${seq}:pending_eval`));
    const userCalls = (await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/users");
    expect(userCalls).toHaveLength(1);
    expect(new URL(userCalls[0]!.url).searchParams.getAll("id")).toEqual(ids.slice(0, 10));
  });

  it("expires account-age cache entries at their TTL and fetches them again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await createFollowRule(instance, { name: "Account age TTL",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    const follow = { broadcaster_user_id: channelId, user_id: userId, user_login: "ttl_viewer",
      user_name: "TTL Viewer", followed_at: new Date().toISOString() };
    await instance.setFetchFixturesForTest([
      { path: "/helix/users", body: { data: [{ id: userId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] } },
      { path: "/helix/users", body: { data: [{ id: userId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }
    ]);

    await instance.ingest("channel.follow", "2", "age-ttl-first", Date.now(), follow);
    await instance.processPendingEvaluationsForTest();
    const firstAgeCalls = (await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/users");
    expect(firstAgeCalls).toHaveLength(1);
    await instance.expireAccountAgeCacheForTest(userId);
    await instance.ingest("channel.follow", "2", "age-ttl-expired", Date.now(), follow);
    await instance.processPendingEvaluationsForTest();

    const expiredRow = await instance.eventByMessageIdForTest("age-ttl-expired");
    expect(expiredRow).toMatchObject({ status: "ignored", rule_id: ruleId });
    expect((await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/users"))
      .toHaveLength(2);
  });

  it("falls through after a Helix failure and records the failed remote field", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const fallbackId = await fallbackRuleId(instance, "channel.follow");
    await createFollowRule(instance, { name: "Account age failure",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new URL(String(input)).pathname.endsWith("/oauth2/token")
      ? Response.json({ access_token: "fixture-app-token", expires_in: 3600 })
      : new Response(null, { status: 503 })));
    await instance.ingest("channel.follow", "2", "age-helix-failure", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "failure_viewer",
      user_name: "Failure Viewer", followed_at: new Date().toISOString()
    });

    await instance.processPendingEvaluationsForTest();
    const row = await instance.eventByMessageIdForTest("age-helix-failure");
    const render = JSON.parse(String(row?.render)) as { fx: Array<Record<string, unknown>> };
    expect(row).toMatchObject({ rule_id: fallbackId });
    expect(render.fx).toContainEqual({ type: "system", reason: "enrich_failed:ctx.account_age_days" });
  });

  it("refreshes and retries a rejected app token during pending evaluation", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await createFollowRule(instance, { name: "App token retry",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token-one", expires_in: 3600 } },
      { path: "/helix/users", status: 401 },
      { path: "/oauth2/token", body: { access_token: "fixture-app-token-two", expires_in: 3600 } },
      { path: "/helix/users", body: { data: [{ id: userId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }
    ]);
    await instance.ingest("channel.follow", "2", "app-token-retry-pending", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "app_retry_viewer", user_name: "App Retry Viewer",
      followed_at: new Date().toISOString()
    });
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("app-token-retry-pending"))
      .resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    const calls = await instance.fetchCallsForTest();
    expect(calls.filter((call) => new URL(call.url).pathname === "/helix/users")).toHaveLength(2);
    await expect(instance.tokenRequestsForTest()).resolves.toBe(2);
  });

  it("marks a Helix lookup failed when its two second request timeout expires", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const fallbackId = await fallbackRuleId(instance, "channel.follow");
    await createFollowRule(instance, { name: "Timed account age",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    const pendingFetchGate = createAbortAwareGate<Response>();
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return pendingFetchGate.wait(init.signal);
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    await instance.ingest("channel.follow", "2", "account-age-timeout", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "timeout_viewer", user_name: "Timeout Viewer",
      followed_at: new Date().toISOString()
    });
    await instance.processPendingEvaluationsForTest();

    const row = await instance.eventByMessageIdForTest("account-age-timeout");
    expect(row).toMatchObject({ rule_id: fallbackId, render: expect.stringContaining("enrich_failed:ctx.account_age_days") });
    expect(fetcher.mock.calls.some(([input]) => new URL(String(input)).pathname === "/helix/users")).toBe(true);
  });

  it("does not resolve a pending row after it changes while enrichment is in flight", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await createFollowRule(instance, { name: "Row changed during lookup",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/users",
      body: { data: [{ id: userId, created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }]);
    await instance.ingest("channel.follow", "2", "row-changed-during-lookup", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "changed_viewer", user_name: "Changed Viewer",
      followed_at: new Date().toISOString()
    });

    const held = await holdFetchRequest(instance, "/helix/users");
    const resolving = instance.processPendingEvaluationsForTest();
    await held.reached();
    await instance.setEventStatusForTest("row-changed-during-lookup", "failed");
    await held.release();
    await resolving;

    await expect(instance.eventByMessageIdForTest("row-changed-during-lookup"))
      .resolves.toMatchObject({ status: "failed", rule_id: null });
  });

  it("resolves remote cooldowns in sequence and queues at most one alert for a user", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleId = await createFollowRule(instance, { name: "Remote cooldown order",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }], cooldownS: 60, cooldownScope: "user" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: [{ id: userId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] });
      return Response.json({ data: [] });
    }));
    const follow = { broadcaster_user_id: channelId, user_id: userId, user_login: "order_viewer",
      user_name: "Order Viewer", followed_at: new Date().toISOString() };
    await instance.ingest("channel.follow", "2", "age-order-first", Date.now(), follow);
    await instance.ingest("channel.follow", "2", "age-order-second", Date.now() + 1, follow);
    await instance.processPendingEvaluationsForTest();
    const first = await instance.eventByMessageIdForTest("age-order-first");
    const second = await instance.eventByMessageIdForTest("age-order-second");

    expect(first).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(second).toMatchObject({ status: "cooldown", rule_id: ruleId });
    expect(await instance.eventStatuses([Number(first?.seq), Number(second?.seq)]))
      .toEqual([`${first?.seq}:queued`, `${second?.seq}:cooldown`]);
    expect(JSON.parse(String(first?.trace))).toMatchObject({ rules: [{ outcome: "matched",
      conditions: [{ field: "ctx.account_age_days", result: "true", actual: 1 }],
      cooldown: { state: "clear" } }] });
    expect(JSON.parse(String(second?.trace))).toMatchObject({ rules: [{ outcome: "cooldown",
      cooldown: { state: "active" } }] });
  });

  it("preserves cooldown order when a later event has a warm remote cache", async () => {
    const channelId = syntheticTwitchId();
    const firstUserId = syntheticTwitchId();
    const warmUserId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setFollowWaveFixtureForTest({ threshold: 1_000, windowS: 60, recentAt: [],
      wave: { active: false, ignored: 0, started_at: Date.now(), below_since: null } });
    const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts")))
      .json() as { alerts: Array<{ id: number }> };
    await createRule(instance, { eventType: "channel.raid", name: "Warm account age",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    const ruleId = await createFollowRule(instance, { name: "Ordered remote cooldown",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }], cooldownS: 60, cooldownScope: "rule" });
    const accountCreatedAt = new Date(Date.now() - 86_400_000).toISOString();
    await instance.setFetchFixturesForTest([
      { path: "/helix/users", body: { data: [{ id: warmUserId, created_at: accountCreatedAt }] } },
      { path: "/helix/users", body: { data: [{ id: firstUserId, created_at: accountCreatedAt }] } }
    ]);
    await instance.ingest("channel.raid", "1", "warm-cooldown-user", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId: warmUserId }));
    await instance.processPendingEvaluationsForTest();
    const follow = (userId: string) => ({ broadcaster_user_id: channelId, user_id: userId,
      user_login: `order_${userId}`, user_name: "Order Viewer", followed_at: new Date().toISOString() });
    await instance.ingest("channel.follow", "2", "earlier-cold-cooldown", Date.now(), follow(firstUserId));
    await instance.ingest("channel.follow", "2", "later-warm-cooldown", Date.now() + 1, follow(warmUserId));

    expect(await instance.eventByMessageIdForTest("earlier-cold-cooldown"))
      .toMatchObject({ status: "pending_eval" });
    expect(await instance.eventByMessageIdForTest("later-warm-cooldown"))
      .toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("earlier-cold-cooldown"))
      .resolves.toMatchObject({ status: "queued", rule_id: ruleId });
    await expect(instance.eventByMessageIdForTest("later-warm-cooldown"))
      .resolves.toMatchObject({ status: "cooldown", rule_id: ruleId });
  });

  it("honors the cooldown on the second rule after the first remote rule fails", async () => {
    const channelId = syntheticTwitchId();
    const primeUserId = syntheticTwitchId();
    const targetUserId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await createFollowRule(instance, { name: "Remote first rule",
      conditions: [
        { field: "ctx.account_age_days", op: "gte", value: 1 },
        { field: "twitch.user_login", op: "eq", value: "target_viewer" }
      ], actions: [{ type: "ignore", count_as: null }] });
    const secondRuleId = await createFollowRule(instance, { name: "Second rule with cooldown",
      conditions: [{ field: "twitch.user_login", op: "in", value: ["prime_viewer", "target_viewer"] }],
      actions: [{ type: "ignore", count_as: null }], cooldownS: 60, cooldownScope: "rule" });
    await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [{ id: targetUserId,
      created_at: new Date(Date.now() - 60_000).toISOString() }] } }]);
    const follow = (userId: string, login: string) => ({ broadcaster_user_id: channelId, user_id: userId,
      user_login: login, user_name: login, followed_at: new Date().toISOString() });
    await instance.ingest("channel.follow", "2", "second-rule-cooldown-prime", Date.now(),
      follow(primeUserId, "prime_viewer"));
    await expect(instance.eventByMessageIdForTest("second-rule-cooldown-prime"))
      .resolves.toMatchObject({ status: "ignored", rule_id: secondRuleId });
    await instance.ingest("channel.follow", "2", "second-rule-cooldown-target", Date.now() + 1,
      follow(targetUserId, "target_viewer"));
    await expect(instance.eventByMessageIdForTest("second-rule-cooldown-target"))
      .resolves.toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("second-rule-cooldown-target"))
      .resolves.toMatchObject({ status: "cooldown", rule_id: secondRuleId });
  });

  it("keeps later same-scope evaluations pending when an earlier lookup is budget-deferred", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    const stub = trackedChannelStub(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await createFollowRule(instance, { name: "Earlier remote condition",
      conditions: [
        { field: "ctx.account_age_days", op: "gte", value: 10 },
        { field: "twitch.user_login", op: "eq", value: "earlier_viewer" }
      ], actions: [{ type: "ignore", count_as: null }] });
    const sharedRuleId = await createFollowRule(instance, { name: "Shared cooldown scope",
      conditions: [{ field: "twitch.user_login", op: "in", value: ["earlier_viewer", "later_viewer", "prime_viewer"] }],
      actions: [{ type: "ignore", count_as: null }], cooldownS: 3, cooldownScope: "rule" });
    const follow = (login: string) => ({ broadcaster_user_id: channelId, user_id: syntheticTwitchId(),
      user_login: login, user_name: login, followed_at: new Date().toISOString() });
    await instance.ingest("channel.follow", "2", "cooldown-sequence-prime", Date.now(), follow("prime_viewer"));
    await expect(instance.eventByMessageIdForTest("cooldown-sequence-prime")).resolves.toMatchObject({
      status: "ignored", rule_id: sharedRuleId
    });
    await instance.setFetchFixturesForTest([{ path: "/helix/users", error: "tick_deadline_exceeded" }]);
    await instance.ingest("channel.follow", "2", "deferred-earlier", Date.now(), follow("earlier_viewer"));
    await instance.ingest("channel.follow", "2", "deferred-later", Date.now() + 1, follow("later_viewer"));
    expect(await instance.eventByMessageIdForTest("deferred-earlier")).toMatchObject({ status: "pending_eval" });
    expect(await instance.eventByMessageIdForTest("deferred-later")).toMatchObject({ status: "pending_eval" });

    await runDurableObjectAlarm(stub);

    await expect(instance.eventByMessageIdForTest("deferred-earlier")).resolves.toMatchObject({ status: "pending_eval" });
    await expect(instance.eventByMessageIdForTest("deferred-later")).resolves.toMatchObject({ status: "pending_eval" });

    await new Promise((resolve) => setTimeout(resolve, 3_100));
    await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [{
      id: (await instance.eventByMessageIdForTest("deferred-earlier"))?.user_id,
      created_at: new Date(Date.now() - 60_000).toISOString()
    }] } }]);
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("deferred-earlier")).resolves.toMatchObject({
      status: "ignored", rule_id: sharedRuleId
    });
    await expect(instance.eventByMessageIdForTest("deferred-later")).resolves.toMatchObject({
      status: "cooldown", rule_id: sharedRuleId
    });
  });

  it("replans a pending event when its selected cooldown rule is deleted during lookup", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    const stub = trackedChannelStub(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await createFollowRule(instance, { name: "Delete during cooldown lookup",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }], cooldownS: 60, cooldownScope: "rule" });
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; record_id: string; revision: number }> };
    const rule = rules.rules.find((item) => item.id === ruleId)!;
    await instance.setFetchFixturesForTest([{ path: "/helix/users",
      body: { data: [{ id: userId, created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }]);
    await instance.ingest("channel.follow", "2", "deleted-cooldown-rule", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "delete_viewer", user_name: "Delete Viewer",
      followed_at: new Date().toISOString()
    });
    // The alarm also refreshes the live state; stream requests bypass the fetch fixtures.
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).startsWith("https://api.twitch.tv/helix/streams?")) throw new Error("unexpected_request");
      return Response.json({ data: [] });
    }));
    const held = await holdFetchRequest(instance, "/helix/users");
    const alarm = runDurableObjectAlarm(stub);
    await held.reached();
    const deleted = await instance.fetch(new Request(`https://channel.internal/rules/${ruleId}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_record_id: rule.record_id, expected_revision: rule.revision })
    }));
    expect(deleted.status).toBe(204);
    await held.release();
    await alarm;

    await expect(instance.eventByMessageIdForTest("deleted-cooldown-rule"))
      .resolves.toMatchObject({ status: "pending_eval", rule_id: null });
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("deleted-cooldown-rule"))
      .resolves.toMatchObject({ status: "queued", rule_id: await fallbackRuleId(instance, "channel.follow") });
  });

  it("uses a fresh cached remote value when another value needed a fetch", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setFollowWaveFixtureForTest({ threshold: 1_000, windowS: 60, recentAt: [],
      wave: { active: false, ignored: 0, started_at: Date.now(), below_since: null } });
    const warmRuleId = await createFollowRule(instance, { name: "Warm account age for raid",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    const raidRuleId = await createRule(instance, { eventType: "channel.raid", name: "Cached age plus same game",
      conditions: [
        { field: "ctx.account_age_days", op: "gte", value: 0 },
        { field: "ctx.same_game", op: "eq", value: true }
      ], actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600 } },
      { path: "/helix/users", body: {
        data: [{ id: userId, created_at: new Date(Date.now() - 86_400_000).toISOString() }]
      } },
      { path: "/helix/channels", body: { data: [channelId, userId]
        .map((id) => ({ broadcaster_id: id, game_id: "fixture-game", game_name: "Game" })) } },
      { path: "/helix/users", status: 503 }
    ]);
    await instance.ingest("channel.follow", "2", "cache-age-before-raid", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "cache_viewer", user_name: "Cache Viewer",
      followed_at: new Date().toISOString()
    });
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("cache-age-before-raid"))
      .resolves.toMatchObject({ status: "ignored", rule_id: warmRuleId });
    await instance.ingest("channel.raid", "1", "cache-age-same-game-raid", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId: userId }));
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("cache-age-same-game-raid"))
      .resolves.toMatchObject({ status: "ignored", rule_id: raidRuleId });
    expect((await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/users"))
      .toHaveLength(1);
  });

  it("does not log enrichment failures from a lower rule after an earlier rule matches", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const firstRuleId = await createRule(instance, { eventType: "channel.raid", name: "Category match first",
      conditions: [{ field: "ctx.category_id", op: "eq", value: "fixture-game" }],
      actions: [{ type: "ignore", count_as: null }] });
    await createRule(instance, { eventType: "channel.raid", name: "Unreached account age",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600 } },
      { path: "/helix/channels", body: { data: [channelId, userId]
        .map((id) => ({ broadcaster_id: id, game_id: "fixture-game", game_name: "Game" })) } },
      { path: "/helix/users", status: 503 }
    ]);
    await instance.ingest("channel.raid", "1", "unreached-age-failure", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId: userId }));
    await instance.processPendingEvaluationsForTest();
    const row = await instance.eventByMessageIdForTest("unreached-age-failure");

    expect(row).toMatchObject({ status: "ignored", rule_id: firstRuleId });
    expect(String(row?.render)).not.toContain("enrich_failed");
  });

  it("evaluates pending enrichment with the same rule revision used to plan it", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await createFollowRule(instance, { name: "Stable pending rule revision",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [{ id: userId,
      created_at: new Date(Date.now() - 86_400_000).toISOString() }] }, delayMs: 100 }]);
    await instance.ingest("channel.follow", "2", "stable-rule-plan", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "revision_viewer", user_name: "Revision Viewer",
      followed_at: new Date().toISOString()
    });
    const evaluating = instance.processPendingEvaluationsForTest();
    await vi.waitFor(async () => expect((await instance.fetchCallsForTest()).some((call) =>
      new URL(call.url).pathname === "/helix/users")).toBe(true));
    await instance.setLegacyRuleConditionsForTest(ruleId, { v: 1, all: [
      { field: "ctx.same_game", op: "eq", value: true }
    ] });
    await evaluating;

    const resolved = await instance.eventByMessageIdForTest("stable-rule-plan");
    expect(resolved, JSON.stringify(resolved)).toMatchObject({ status: "ignored", rule_id: ruleId });
  });

  it("retries pending evaluation when a competing rule changes during enrichment", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const created = await instance.createCounter("Fallback counter", testActor);
    await instance.setLegacyRuleActionsForTest(await fallbackRuleId(instance, "channel.follow"), [
      { type: "counter", counter: created.counter!.name, delta: 1 }
    ]);
    const competingRuleId = await createFollowRule(instance, { name: "Remote competing rule",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 20_000 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/users",
      body: { data: [{ id: userId, created_at: "2020-01-01T00:00:00Z" }] } }]);
    await instance.ingest("channel.follow", "2", "competing-rule-changed", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "competing_viewer", user_name: "Competing Viewer",
      followed_at: new Date().toISOString()
    });

    const held = await holdFetchRequest(instance, "/helix/users");
    const resolving = instance.processPendingEvaluationsForTest();
    await held.reached();
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const rulesBody = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const competingRule = rulesBody.rules.find((item) => item.id === competingRuleId);
    if (!competingRule) throw new Error("competing_rule_not_found");
    const update = await instance.fetch(new Request(`https://channel.internal/rules/${String(competingRuleId)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", name: competingRule.name, enabled: true,
        priority: competingRule.priority, conditions: { v: 1, all: [] }, text_override: competingRule.text_override,
        cooldown_s: competingRule.cooldown_s, cooldown_scope: competingRule.cooldown_scope,
        always_actions: competingRule.always_actions, choices: competingRule.choices,
        expected_revision: competingRule.revision, expected_record_id: competingRule.record_id })
    }));
    expect(update.status).toBe(200);
    await held.release();
    await resolving;

    await expect(instance.eventByMessageIdForTest("competing-rule-changed"))
      .resolves.toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("competing-rule-changed"))
      .resolves.toMatchObject({ status: "ignored", rule_id: competingRuleId });
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: created.counter!.name, label: "Fallback counter", value: 0, goal: null
    });
  });

  it("protects pending counter references and discards a stale rule revision", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const created = await instance.createCounter("Subs", testActor);
    const counterName = created.counter!.name;
    const ruleId = await createFollowRule(instance, { name: "Counter action during enrichment",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "counter", counter: counterName, delta: 1 }] });
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const rulesBody = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const rule = rulesBody.rules.find((item) => item.id === ruleId);
    if (!rule) throw new Error("counter_rule_not_found");
    await instance.setFetchFixturesForTest([{ path: "/helix/users",
      body: { data: [{ id: userId, created_at: "2020-01-01T00:00:00Z" }] } }]);
    await instance.ingest("channel.follow", "2", "counter-rule-revision-race", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "counter_viewer", user_name: "Counter Viewer",
      followed_at: new Date().toISOString()
    });

    const held = await holdFetchRequest(instance, "/helix/users");
    const resolving = instance.processPendingEvaluationsForTest();
    await held.reached();
    expect(await instance.deleteCounter(counterName, testActor)).toEqual({ ok: false, error: "counter_in_use",
      rules: ["Counter action during enrichment"] });
    const update = await instance.fetch(new Request(`https://channel.internal/rules/${String(ruleId)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", name: rule.name, enabled: true, priority: rule.priority,
        conditions: rule.conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope, always_actions: [{ type: "ignore", count_as: null }],
        choices: rule.choices, expected_revision: rule.revision, expected_record_id: rule.record_id })
    }));
    expect(update.status).toBe(200);
    const deletionAfterRuleUpdate = await instance.deleteCounter(counterName, testActor);
    await held.release();
    await resolving;

    expect(deletionAfterRuleUpdate).toEqual({ ok: true });
    await expect(instance.eventByMessageIdForTest("counter-rule-revision-race"))
      .resolves.toMatchObject({ status: "pending_eval",
        trace: expect.stringContaining("rule_changed_during_evaluation") });
    expect(await instance.listCounters()).not.toContainEqual(expect.objectContaining({ name: counterName }));
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("counter-rule-revision-race"))
      .resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    expect(await instance.listCounters()).not.toContainEqual(expect.objectContaining({ name: counterName }));
  });

  it("applies a counter action after pending evaluation of an unchanged combined Sub rule", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.suppressFxAlarmForTest(true);
    const created = await instance.createCounter("Pending Sub counter", testActor);
    const ruleId = await createRule(instance, { eventType: "channel.subscription.message",
      name: "Pending Sub counter action", conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "counter", counter: created.counter!.name, delta: 1 }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/users", delayMs: 100,
      body: { data: [{ id: userId, created_at: "2020-01-01T00:00:00Z" }] } }]);
    await expect(instance.ingest("channel.subscription.message", "1", "pending-sub-counter", Date.now(),
      fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: userId })))
      .resolves.toBe("accepted");

    const resolving = instance.processPendingEvaluationsForTest();
    await vi.waitFor(async () => expect((await instance.fetchCallsForTest()).some((call) =>
      new URL(call.url).pathname === "/helix/users")).toBe(true));
    await resolving;
    await instance.runFxForTest();

    await expect(instance.eventByMessageIdForTest("pending-sub-counter"))
      .resolves.toMatchObject({ status: "done", rule_id: ruleId });
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: created.counter!.name, label: "Pending Sub counter", value: 1, goal: null
    });
  });

  it("releases a pending counter reference after its evaluation plan changes", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const created = await instance.createCounter("Changed plan counter", testActor);
    const counterName = created.counter!.name;
    const ruleId = await createFollowRule(instance, { name: "Changed pending plan",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "counter", counter: counterName, delta: 1 }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/users",
      body: { data: [{ id: userId, created_at: "2020-01-01T00:00:00Z" }] } }]);
    await instance.ingest("channel.follow", "2", "changed-counter-plan", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "changed_plan_viewer",
      user_name: "Changed Plan Viewer", followed_at: new Date().toISOString()
    });

    const held = await holdFetchRequest(instance, "/helix/users");
    const resolving = instance.processPendingEvaluationsForTest();
    await held.reached();
    await instance.setLegacyRuleActionsForTest(ruleId, [{ type: "ignore", count_as: null }]);
    await instance.rewritePendingEvaluationPlanForTest("changed-counter-plan", { test_marker: true });
    await held.release();
    await resolving;

    expect(await instance.deleteCounter(counterName, testActor)).toEqual({ ok: true });
    await instance.setFetchFixturesForTest([{ path: "/helix/users",
      body: { data: [{ id: userId, created_at: "2020-01-01T00:00:00Z" }] } }]);
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("changed-counter-plan"))
      .resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    expect(await instance.listCounters()).not.toContainEqual(expect.objectContaining({ name: counterName }));
  });

  it("batches role lookups, resolves true and false roles, and reuses the role cache", async () => {
    const channelId = syntheticTwitchId();
    const modUserId = syntheticTwitchId();
    const otherUserId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    const ruleId = await createFollowRule(instance, { name: "Moderator role",
      conditions: [{ field: "ctx.role", op: "in", value: ["mod"] }],
      actions: [{ type: "ignore", count_as: null }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/followers") && url.searchParams.getAll("user_id").length !== 1) {
        return new Response(null, { status: 400 });
      }
      if (url.pathname.endsWith("/moderators")) return Response.json({ data: [{ user_id: modUserId }] });
      return Response.json({ data: [] });
    }));
    const follow = (userId: string) => ({ broadcaster_user_id: channelId, user_id: userId,
      user_login: `role_${userId}`, user_name: `Role ${userId}`, followed_at: new Date().toISOString() });
    await instance.ingest("channel.follow", "2", "role-true", Date.now(), follow(modUserId));
    await instance.ingest("channel.follow", "2", "role-false", Date.now() + 1, follow(otherUserId));
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("role-true")).resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    const fallbackId = await fallbackRuleId(instance, "channel.follow");
    await expect(instance.eventByMessageIdForTest("role-false")).resolves.toMatchObject({ status: "queued", rule_id: fallbackId });
    const roleCalls = (await instance.fetchCallsForTest()).filter((call) => ["/helix/moderation/moderators",
      "/helix/channels/vips", "/helix/subscriptions", "/helix/channels/followers"].includes(new URL(call.url).pathname));
    expect(roleCalls).toHaveLength(1);
    expect(roleCalls.every((call) => call.headers.authorization === "Bearer fixture-user-token")).toBe(true);
    expect(new URL(roleCalls[0]!.url).pathname).toBe("/helix/moderation/moderators");
    expect(new URL(roleCalls[0]!.url).searchParams.getAll("user_id")).toEqual([modUserId, otherUserId]);
    const callCount = (await instance.fetchCallsForTest()).length;
    await instance.ingest("channel.follow", "2", "role-cache-hit", Date.now() + 2, follow(modUserId));
    await expect(instance.eventByMessageIdForTest("role-cache-hit")).resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    expect(await instance.fetchCallsForTest()).toHaveLength(callCount);
  });

  it("refreshes a rejected role token once and retries the remote lookups", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    const ruleId = await createFollowRule(instance, { name: "Moderator token retry",
      conditions: [{ field: "ctx.role", op: "in", value: ["mod"] }],
      actions: [{ type: "ignore", count_as: null }] });
    const rolePaths = new Set(["/helix/moderation/moderators"]);
    const roleFixtures = [["/helix/moderation/moderators", { data: [{ user_id: userId }] }]] as const;
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "refreshed-user-token",
        refresh_token: "rotated-refresh-token", expires_in: 3600, scope: [...OAUTH_REQUIRED_SCOPES] } },
      ...roleFixtures.flatMap(([path, body]) => [
        { path, status: 401 },
        { path, body }
      ])
    ]);
    await instance.ingest("channel.follow", "2", "role-token-retry", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "retry_viewer",
      user_name: "Retry Viewer", followed_at: new Date().toISOString()
    });

    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("role-token-retry")).resolves.toMatchObject({
      status: "ignored", rule_id: ruleId
    });
    const calls = await instance.fetchCallsForTest();
    expect(calls.filter((call) => rolePaths.has(new URL(call.url).pathname))).toHaveLength(2);
    await expect(instance.tokenRequestsForTest()).resolves.toBe(1);
    expect(calls.filter((call) => rolePaths.has(new URL(call.url).pathname) &&
      call.headers.authorization === "Bearer refreshed-user-token")).toHaveLength(1);
  });

  it("forces a second user-token refresh when rejection races an unforced refresh", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, { accessToken: "rejected-user-token", refreshToken: "initial-refresh-token",
      expiresAt: Date.now() - 1, scopes: [...OAUTH_REQUIRED_SCOPES] }, testActor);
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", delayMs: 100, body: { access_token: "rejected-user-token",
        refresh_token: "first-rotated-token", expires_in: 3600, scope: [...OAUTH_REQUIRED_SCOPES] } },
      { path: "/oauth2/token", body: { access_token: "fresh-user-token",
        refresh_token: "second-rotated-token", expires_in: 3600, scope: [...OAUTH_REQUIRED_SCOPES] } }
    ]);

    const unforcedRefresh = instance.refreshUserAccessTokenForTest(false);
    await vi.waitFor(async () => expect(await instance.tokenRequestsForTest()).toBe(1));
    const forcedRefresh = instance.refreshUserAccessTokenAfterRejectionForTest("rejected-user-token");
    const [unforced, forced] = await Promise.all([unforcedRefresh, forcedRefresh]);

    expect(unforced.accessToken).toBe("rejected-user-token");
    expect(forced.accessToken).toBe("fresh-user-token");
    await expect(instance.refreshUserAccessTokenForTest(false)).resolves.toMatchObject({ accessToken: "fresh-user-token" });
    await expect(instance.tokenRequestsForTest()).resolves.toBe(2);
  });

  it("does not call or refresh a stored role token that lacks the required scope", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: OAUTH_REQUIRED_SCOPES.filter((scope) =>
        scope !== "moderator:read:followers") }, testActor);
    await createFollowRule(instance, { name: "Needs follower scope",
      conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
      actions: [{ type: "ignore", count_as: null }] });
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      void input;
      return new Response(null, { status: 401 });
    });
    vi.stubGlobal("fetch", fetcher);
    await instance.ingest("channel.follow", "2", "missing-role-scope", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "scope_viewer", user_name: "Scope Viewer",
      followed_at: new Date().toISOString()
    });
    await instance.processPendingEvaluationsForTest();
    await instance.processPendingEvaluationsForTest();

    expect(fetcher.mock.calls.filter(([input]) => {
      const path = new URL(String(input)).pathname;
      return path === "/oauth2/token" || path === "/helix/channels/followers" ||
        path === "/helix/moderation/moderators" || path === "/helix/channels/vips" || path === "/helix/subscriptions";
    })).toHaveLength(0);
    await expect(instance.eventByMessageIdForTest("missing-role-scope"))
      .resolves.toMatchObject({ render: expect.stringContaining("enrich_failed:ctx.role") });
  });

  it("resolves same_game for equal and unequal categories, missing categories, and actor lookup failure", async () => {
    const cases = [
      { name: "same", ownGame: "game-a", actorGame: "game-a", expectedRule: true },
      { name: "different", ownGame: "game-a", actorGame: "game-b", expectedRule: false },
      { name: "missing-actor-game", ownGame: "game-a", actorGame: null, expectedRule: false },
      { name: "actor-fetch-failure", ownGame: "game-a", actorGame: "failure", expectedRule: false, failed: true }
    ];
    for (const scenario of cases) {
      const channelId = syntheticTwitchId();
      const actorId = syntheticTwitchId();
      const instance = channel(channelId);
      await instance.activate(channelId);
      await instance.suppressPendingEvalAlarmForTest(true);
      const ruleId = await createRule(instance, { eventType: "channel.raid", name: `same_game ${scenario.name}`,
        conditions: [{ field: "ctx.same_game", op: "eq", value: true }],
        actions: [{ type: "ignore", count_as: null }] });
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
        if (url.pathname.endsWith("/channels")) {
          if (scenario.failed) return new Response(null, { status: 503 });
          return Response.json({ data: url.searchParams.getAll("broadcaster_id").flatMap((broadcasterId) => {
            const game = broadcasterId === channelId ? scenario.ownGame : scenario.actorGame;
            return game ? [{ broadcaster_id: broadcasterId, game_id: game, game_name: "Game" }] : [];
          }) });
        }
        return Response.json({ data: [] });
      }));
      await instance.ingest("channel.raid", "1", `same-game-${scenario.name}`, Date.now(),
        fixtureFor("channel.raid", { broadcasterId: channelId, actorId }));
      await instance.processPendingEvaluationsForTest();
      const row = await instance.eventByMessageIdForTest(`same-game-${scenario.name}`);
      if (scenario.expectedRule) expect(row).toMatchObject({ status: "ignored", rule_id: ruleId });
      else expect(row).toMatchObject({ status: "queued", rule_id: await fallbackRuleId(instance, "channel.raid") });
      if (scenario.failed) expect(String(row?.render)).toContain("enrich_failed:ctx.same_game");
      vi.unstubAllGlobals();
    }
  });

  it("counts each distinct combo minute window once while capturing context", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await createRule(instance, { eventType: "channel.raid", name: "First combo window",
      conditions: [{ field: "ctx.combo", op: "gte", value: { n: 2, minutes: 3, scope: "any" } }],
      actions: [{ type: "ignore", count_as: null }] });
    await createRule(instance, { eventType: "channel.raid", name: "Duplicate combo window",
      conditions: [{ field: "ctx.combo", op: "gte", value: { n: 4, minutes: 3, scope: "same_user" } }],
      actions: [{ type: "ignore", count_as: null }] });
    const before = await instance.comboWindowReadsForTest();

    await instance.ingest("channel.raid", "1", "deduplicated-combo-window", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId: syntheticTwitchId() }));

    await expect(instance.comboWindowReadsForTest()).resolves.toBe(before + 1);
  });

  it("captures combo windows before an earlier remote rule pauses evaluation", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await createRule(instance, { eventType: "channel.raid", name: "Remote rule before combo",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 10 }],
      actions: [{ type: "ignore", count_as: null }] });
    const comboRuleId = await createRule(instance, { eventType: "channel.raid", name: "Three raids in five minutes",
      conditions: [{ field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } }],
      actions: [{ type: "ignore", count_as: null }] });
    const actorId = syntheticTwitchId();
    for (let index = 0; index < 3; index += 1) {
      await instance.ingest("channel.raid", "1", `combo-pending-${index}`, Date.now() + index,
        fixtureFor("channel.raid", { broadcasterId: channelId, actorId }));
    }
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: [{ id: actorId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] });
      return Response.json({ data: [] });
    }));
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("combo-pending-2"))
      .resolves.toMatchObject({ status: "ignored", rule_id: comboRuleId });
  });

  it("lets a known empty role set satisfy nin for an identified chatter", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await createRule(instance, { eventType: "channel.chat.message", name: "Not a VIP",
      conditions: [{ field: "ctx.role", op: "nin", value: ["vip"] }],
      actions: [{ type: "alert", alert_id: 1 }], cooldownS: 5 });
    const chat = { ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: userId }), badges: [] };
    const ingestResult = await instance.ingest("channel.chat.message", "1", "empty-role-nin", Date.now(), chat);
    expect(ingestResult).toBe("accepted");

    await expect(instance.eventByMessageIdForTest("empty-role-nin"))
      .resolves.toMatchObject({ status: "queued", rule_id: ruleId });
  });

  it("keeps a pending chat event silent when remote roles match no rule", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await createRule(instance, { eventType: "channel.chat.message", name: "Follower-only command",
      conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
      actions: [{ type: "alert", alert_id: 1 }], cooldownS: 5 });
    await instance.setFetchFixturesForTest([{ path: "/helix/channels/followers", body: { data: [] } }]);
    const chat = fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: userId });
    expect(await instance.ingest("channel.chat.message", "1", "pending-chat-silent", Date.now(), chat))
      .toBe("accepted");
    await expect(instance.eventByMessageIdForTest("pending-chat-silent"))
      .resolves.toMatchObject({ status: "pending_eval" });

    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("pending-chat-silent")).resolves.toBeNull();
  });

  it("charges the chat action quota only after pending follower rules actually match", async () => {
    const channelId = syntheticTwitchId();
    const nonFollowerId = syntheticTwitchId();
    const followerId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setConfigForTest({ chat_global_cap_per_min: 1 });
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    const ruleId = await createRule(instance, { eventType: "channel.chat.message", name: "Follower chat only",
      conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
      actions: [{ type: "alert", alert_id: 1 }], cooldownS: 5 });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/followers")) {
        const ids = url.searchParams.getAll("user_id");
        if (ids.length !== 1) return new Response(null, { status: 400 });
        return Response.json({ data: ids[0] === followerId ? [{ user_id: followerId }] : [] });
      }
      return Response.json({ data: [] });
    }));
    const chat = (userId: string, messageId: string) => ({
      ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: userId }), message_id: messageId, badges: []
    });
    await expect(instance.ingest("channel.chat.message", "1", "pending-nonfollower", Date.now(),
      chat(nonFollowerId, "pending-nonfollower"))).resolves.toBe("accepted");
    await expect(instance.ingest("channel.chat.message", "1", "pending-follower", Date.now() + 1,
      chat(followerId, "pending-follower"))).resolves.toBe("accepted");

    await instance.processPendingEvaluationsForTest();

    expect(await instance.eventByMessageIdForTest("pending-nonfollower")).toBeNull();
    await expect(instance.eventByMessageIdForTest("pending-follower"))
      .resolves.toMatchObject({ status: "queued", rule_id: ruleId });
  });

  it("keeps the chat echo guard from receipt time while a remote role is pending", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await createRule(instance, { eventType: "channel.chat.message", name: "Own reply guard after enrichment",
      conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
      actions: [{ type: "chat_reply", mode: "fixed", text: "No echo" }], cooldownS: 5 });
    const receivedAt = Date.now();
    await instance.setLastChatReplyAtForTest(receivedAt);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/followers")) return Response.json({ data: [{ user_id: channelId }] });
      return Response.json({ data: [] });
    }));
    const chat = { ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: channelId }), badges: [] };
    await instance.ingest("channel.chat.message", "1", "own-chat-guard-pending", receivedAt, chat);

    expect(await instance.eventByMessageIdForTest("own-chat-guard-pending"))
      .toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest(receivedAt + 4_000);

    expect(await instance.eventByMessageIdForTest("own-chat-guard-pending")).toBeNull();
  });

  it("does not let stale cached moderator or VIP roles override current chat badges", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await createFollowRule(instance, { name: "Cache VIP role",
      conditions: [{ field: "ctx.role", op: "in", value: ["vip"] }],
      actions: [{ type: "ignore", count_as: null }] });
    await createRule(instance, { eventType: "channel.chat.message", name: "Current VIP badge only",
      conditions: [{ field: "ctx.role", op: "in", value: ["vip"] }],
      actions: [{ type: "alert", alert_id: 1 }], cooldownS: 5 });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/vips")) return Response.json({ data: [{ user_id: userId }] });
      return Response.json({ data: [] });
    }));
    await instance.ingest("channel.follow", "2", "cache-vip-for-chat", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "badge_viewer", user_name: "Badge Viewer",
      followed_at: new Date().toISOString()
    });
    await instance.processPendingEvaluationsForTest();
    const chat = { ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: userId }), badges: [] };

    await expect(instance.ingest("channel.chat.message", "1", "current-no-vip-badge", Date.now() + 2, chat))
      .resolves.toBe("silent");
    expect(await instance.eventByMessageIdForTest("current-no-vip-badge")).toBeNull();
  });

  it("does not inspect a fresh role-only cache row during cleanup", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await createFollowRule(instance, { name: "Warm role-only cache",
      conditions: [{ field: "ctx.role", op: "in", value: ["mod"] }],
      actions: [{ type: "ignore", count_as: null }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/moderators")) return Response.json({ data: [{ user_id: userId }] });
      return Response.json({ data: [] });
    }));
    await instance.ingest("channel.follow", "2", "cleanup-fresh-role", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "cleanup_role", user_name: "Cleanup Role",
      followed_at: new Date().toISOString()
    });
    await instance.processPendingEvaluationsForTest();
    await instance.trim(Date.now() + 1);

    await expect(instance.userCacheCleanupRowsExaminedForTest()).resolves.toBe(0);
  });

  it("honors supplied remote fixture values and chat badges in rule previews", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const ageRuleId = await createFollowRule(instance, { name: "Preview young account",
      conditions: [{ field: "ctx.account_age_days", op: "lte", value: 5 }],
      actions: [{ type: "ignore", count_as: null }] });
    const agePreview = await instance.fetch(new Request(`https://channel.internal/rules/${ageRuleId}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: { "ctx.account_age_days": 2 } })
    }));
    await expect(agePreview.json()).resolves.toMatchObject({ matched: true,
      conditions: [{ field: "ctx.account_age_days", matched: true }] });

    const chatRuleId = await createRule(instance, { eventType: "channel.chat.message", name: "Preview badge",
      conditions: [{ field: "ctx.role", op: "in", value: ["vip"] }],
      actions: [{ type: "ignore", count_as: null }], cooldownS: 5 });
    const chatPreview = await instance.fetch(new Request(`https://channel.internal/rules/${chatRuleId}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: { ...fixtureFor("channel.chat.message", { broadcasterId: channelId,
        actorId: "preview-viewer" }), badges: [] } })
    }));
    await expect(chatPreview.json()).resolves.toMatchObject({ matched: false,
      conditions: [{ field: "ctx.role", matched: false }] });
  });

  it("previews the fallback alert and identifies a matching Topfi delegation", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const ruleId = await createRule(instance, { eventType: "channel.subscribe", name: "Preview Topfi delegation",
      conditions: [], actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] });

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${ruleId}/preview`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}"
    }));

    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({ matched: true, delegated_to_topfi: true,
      text: "hat abonniert (Stufe 1)", plan: { actions: [expect.objectContaining({ type: "topfi", fallback_alert_id: 1 })] } });
  });

  it("reads channel category through Helix, reuses its cache, and refreshes it after sixty seconds", async () => {
    const channelId = syntheticTwitchId();
    const actorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await createRule(instance, { eventType: "channel.raid", name: "Category cache",
      conditions: [{ field: "ctx.category_id", op: "eq", value: "fixture-category" }],
      actions: [{ type: "ignore", count_as: null }] });
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/channels")) return Response.json({ data: [{ game_id: "fixture-category",
        game_name: "Fixture Category" }] });
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    const raid = (eventId: string) => ({ ...fixtureFor("channel.raid", { broadcasterId: channelId, actorId }), id: eventId });

    await instance.ingest("channel.raid", "1", "category-first", Date.now(), raid("raid-first"));
    expect(await instance.eventByMessageIdForTest("category-first")).toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("category-first")).resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    const callsAfterFirst = (await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/channels");
    expect(callsAfterFirst).toHaveLength(1);

    await instance.ingest("channel.raid", "1", "category-cache-hit", Date.now() + 1, raid("raid-second"));
    await expect(instance.eventByMessageIdForTest("category-cache-hit")).resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    expect((await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/channels"))
      .toHaveLength(1);

    await instance.expireCategoryCacheForTest();
    await instance.ingest("channel.raid", "1", "category-cache-expired", Date.now(), raid("raid-third"));
    await expect(instance.eventByMessageIdForTest("category-cache-expired")).resolves.toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("category-cache-expired"))
      .resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
    expect((await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/channels"))
      .toHaveLength(2);
  });

  it("defers category evaluation when the cached category expires during another enrichment", async () => {
    const channelId = syntheticTwitchId();
    const primeActorId = syntheticTwitchId();
    const actorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const primeRuleId = await createRule(instance, { eventType: "channel.raid", name: "Prime category cache",
      conditions: [
        { field: "ctx.category_id", op: "eq", value: "category-cache-test" },
        { field: "twitch.from_broadcaster_user_login", op: "eq", value: "prime_only" }
      ], actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([
      { path: "/helix/channels", body: { data: [{ broadcaster_id: channelId,
        game_id: "category-cache-test", game_name: "Category Cache Test" }] } }
    ]);
    const raid = (eventId: string, userId: string, login: string) => ({
      ...fixtureFor("channel.raid", { broadcasterId: channelId, actorId: userId }), id: eventId,
      from_broadcaster_user_login: login, from_broadcaster_user_name: login
    });
    await instance.ingest("channel.raid", "1", "category-cache-prime", Date.now(),
      raid("category-cache-prime", primeActorId, "prime_only"));
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("category-cache-prime"))
      .resolves.toMatchObject({ status: "ignored", rule_id: primeRuleId });

    const ruleId = await createRule(instance, { eventType: "channel.raid", name: "Category and age",
      conditions: [
        { field: "ctx.category_id", op: "eq", value: "category-cache-test" },
        { field: "ctx.account_age_days", op: "gte", value: 0 }
      ], actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/users",
      body: { data: [{ id: actorId, created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }]);
    await instance.ingest("channel.raid", "1", "category-cache-during-age", Date.now(),
      raid("category-cache-during-age", actorId, "age_viewer"));
    const held = await holdFetchRequest(instance, "/helix/users");
    const evaluating = instance.processPendingEvaluationsForTest();
    await held.reached();
    await instance.expireCategoryCacheForTest();
    await held.release();
    await evaluating;

    await expect(instance.eventByMessageIdForTest("category-cache-during-age"))
      .resolves.toMatchObject({ status: "pending_eval" });
    expect(String((await instance.eventByMessageIdForTest("category-cache-during-age"))?.render))
      .not.toContain("enrich_failed");
    await instance.setFetchFixturesForTest([{ path: "/helix/channels", body: { data: [{ broadcaster_id: channelId,
      game_id: "category-cache-test", game_name: "Category Cache Test" }] } }]);
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("category-cache-during-age"))
      .resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
  });

  it("defers same_game evaluation when its own category expires during enrichment", async () => {
    const channelId = syntheticTwitchId();
    const firstActorId = syntheticTwitchId();
    const secondActorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await createRule(instance, { eventType: "channel.raid", name: "Same game refresh",
      conditions: [{ field: "ctx.same_game", op: "eq", value: true }],
      actions: [{ type: "ignore", count_as: null }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/channels")) return Response.json({ data: url.searchParams.getAll("broadcaster_id")
        .map((id) => ({ broadcaster_id: id, game_id: "same-game", game_name: "Same Game" })) });
      return Response.json({ data: [] });
    }));
    const raid = (actorId: string) => fixtureFor("channel.raid", { broadcasterId: channelId, actorId });
    await instance.ingest("channel.raid", "1", "same-game-cache-prime", Date.now(), raid(firstActorId));
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("same-game-cache-prime"))
      .resolves.toMatchObject({ status: "ignored", rule_id: ruleId });

    await instance.setFetchFixturesForTest([{ path: "/helix/channels",
      body: { data: [{ broadcaster_id: secondActorId, game_id: "same-game", game_name: "Same Game" }] } }]);
    await instance.ingest("channel.raid", "1", "same-game-cache-expiring", Date.now() + 1, raid(secondActorId));
    const held = await holdFetchRequest(instance, "/helix/channels");
    const evaluating = instance.processPendingEvaluationsForTest();
    await held.reached();
    await instance.expireCategoryCacheForTest();
    await held.release();
    await evaluating;

    await expect(instance.eventByMessageIdForTest("same-game-cache-expiring"))
      .resolves.toMatchObject({ status: "pending_eval" });
    expect(String((await instance.eventByMessageIdForTest("same-game-cache-expiring"))?.render))
      .not.toContain("enrich_failed");
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("same-game-cache-expiring"))
      .resolves.toMatchObject({ status: "ignored", rule_id: ruleId });
  });

  it("uses chat badge roles locally without fetching remote role endpoints", async () => {
    const channelId = syntheticTwitchId();
    const actorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleId = await createRule(instance, { eventType: "channel.chat.message", name: "Chat VIP badge",
      conditions: [{ field: "ctx.role", op: "in", value: ["vip"] }],
      actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }], cooldownS: 5 });
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      void input;
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    const chat = (messageId: string, badges: Array<{ set_id: string }>) => ({
      ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId }), message_id: messageId, badges
    });

    await expect(instance.ingest("channel.chat.message", "1", "chat-vip-badge", Date.now(),
      chat("chat-vip-badge", [{ set_id: "vip" }]))).resolves.toBe("accepted");
    await expect(instance.eventByMessageIdForTest("chat-vip-badge"))
      .resolves.toMatchObject({ status: "queued", rule_id: ruleId });
    await expect(instance.ingest("channel.chat.message", "1", "chat-no-vip-badge", Date.now() + 1,
      chat("chat-no-vip-badge", []))).resolves.toBe("silent");
    expect(fetcher.mock.calls.filter(([input]) => ["/helix/channels/followers", "/helix/moderation/moderators",
      "/helix/channels/vips", "/helix/subscriptions"].includes(new URL(String(input)).pathname))).toHaveLength(0);
    expect(await instance.eventByMessageIdForTest("chat-no-vip-badge")).toBeNull();
  });

  it("keeps chat badge role rules usable when an earlier follower lookup fails", async () => {
    const channelId = syntheticTwitchId();
    const actorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await createRule(instance, { eventType: "channel.chat.message", name: "Follower first",
      conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
      actions: [{ type: "chat_reply", mode: "fixed", text: "Follower" }], cooldownS: 5 });
    const vipRuleId = await createRule(instance, { eventType: "channel.chat.message", name: "VIP badge second",
      conditions: [{ field: "ctx.role", op: "in", value: ["vip"] }],
      actions: [{ type: "chat_reply", mode: "fixed", text: "VIP" }], cooldownS: 5 });
    await instance.setFetchFixturesForTest([{ path: "/helix/channels/followers", status: 503 }]);
    const event = { ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId }),
      message_id: "vip-after-follower-failure", badges: [{ set_id: "vip" }] };

    await instance.ingest("channel.chat.message", "1", "vip-after-follower-failure", Date.now(), event);
    expect(await instance.eventByMessageIdForTest("vip-after-follower-failure"))
      .toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("vip-after-follower-failure"))
      .resolves.toMatchObject({ status: "done", rule_id: vipRuleId });
  });

  it("keeps each Helix role result usable when another role endpoint fails", async () => {
    for (const scenario of ["follower-survives-mod-failure", "mod-survives-follower-failure"] as const) {
      const channelId = syntheticTwitchId();
      const userId = syntheticTwitchId();
      const instance = channel(channelId);
      await instance.activate(channelId);
      await instance.suppressPendingEvalAlarmForTest(true);
      await instance.setUserAccessTokenForTest("fixture-user-token");
      const followerRuleId = await createFollowRule(instance, { name: "Follower role source",
        conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
        actions: [{ type: "ignore", count_as: null }] });
      const modRuleId = await createFollowRule(instance, { name: "Moderator role source",
        conditions: [{ field: "ctx.role", op: "in", value: ["mod"] }],
        actions: [{ type: "ignore", count_as: null }] });
      const followerResult = scenario === "follower-survives-mod-failure"
        ? { path: "/helix/channels/followers", body: { data: [{ user_id: userId }] } }
        : { path: "/helix/channels/followers", status: 503 };
      const moderatorResult = scenario === "follower-survives-mod-failure"
        ? { path: "/helix/moderation/moderators", status: 503 }
        : { path: "/helix/moderation/moderators", body: { data: [{ user_id: userId }] } };
      await instance.setFetchFixturesForTest([followerResult, moderatorResult]);
      await instance.ingest("channel.follow", "2", scenario, Date.now(), {
        broadcaster_user_id: channelId, user_id: userId, user_login: "role_source_viewer",
        user_name: "Role Source Viewer", followed_at: new Date().toISOString()
      });
      await instance.processPendingEvaluationsForTest();

      await expect(instance.eventByMessageIdForTest(scenario)).resolves.toMatchObject({
        status: "ignored", rule_id: scenario === "follower-survives-mod-failure" ? followerRuleId : modRuleId
      });
    }
  });

  it("treats actorless role conditions as a known empty role set", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await createRule(instance, { eventType: "channel.cheer", name: "Anonymous role condition",
      conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
      actions: [{ type: "ignore", count_as: null }] });
    const event = { ...fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: syntheticTwitchId() }),
      user_id: null, user_login: null, user_name: null, is_anonymous: true };

    await instance.ingest("channel.cheer", "1", "anonymous-role-condition", Date.now(), event);

    const row = await instance.eventByMessageIdForTest("anonymous-role-condition");
    expect(row?.status).not.toBe("pending_eval");
    expect(String(row?.render)).not.toContain("enrich_failed:ctx.role");
  });

  it("uses the persisted receipt-time echo guard for deferred chat evaluation", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    const ruleId = await createRule(instance, { eventType: "channel.chat.message", name: "Deferred follower reply",
      conditions: [{ field: "ctx.role", op: "in", value: ["follower"] }],
      actions: [{ type: "chat_reply", mode: "fixed", text: "Hello" }], cooldownS: 5 });
    await instance.setFetchFixturesForTest([{ path: "/helix/channels/followers",
      body: { data: [{ user_id: channelId }] } }]);
    const event = { ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: channelId }),
      message_id: "receipt-time-echo", badges: [] };
    await instance.ingest("channel.chat.message", "1", "receipt-time-echo", Date.now(), event);
    await instance.setLastChatReplyAtForTest(Date.now());

    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("receipt-time-echo"))
      .resolves.toMatchObject({ status: "done", rule_id: ruleId });
  });

  it("clears a provisional subscription merge when remote evaluation resolves to ignore", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await createRule(instance, { eventType: "channel.subscribe", name: "Remote subscription ignore",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [{ id: userId,
      created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }]);
    const subscription = fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: userId });
    await instance.ingest("channel.subscribe", "1", "pending-sub-merge", Date.now(), subscription);

    await expect(instance.eventByMessageIdForTest("pending-sub-merge")).resolves.toMatchObject({ status: "pending_eval" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 1 });
    await instance.processPendingEvaluationsForTest();
    await expect(instance.eventByMessageIdForTest("pending-sub-merge")).resolves.toMatchObject({ status: "ignored" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 0 });
  });

  it("removes a provisional subscription merge when its pending row expires", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    await createRule(instance, { eventType: "channel.subscribe", name: "Expiring remote subscription",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.ingest("channel.subscribe", "1", "pending-sub-expiry", Date.now(),
      fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: userId }));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 1 });
    const pending = await instance.eventByMessageIdForTest("pending-sub-expiry");
    expect(pending).toMatchObject({ status: "pending_eval" });
    const receivedAt = Number(pending?.received_at);
    await instance.trim(receivedAt + 5 * 60_000 + 1);

    await expect(instance.eventByMessageIdForTest("pending-sub-expiry")).resolves.toMatchObject({ status: "expired" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 0 });
  });

  it("keeps a newer subscription merge window when an older pending subscription resolves", async () => {
    vi.useFakeTimers();
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts")))
      .json() as { alerts: Array<{ id: number }> };
    await createRule(instance, { eventType: "channel.subscribe", name: "Pending old subscription",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: [{ id: userId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] });
      return Response.json({ data: [] });
    }));
    await instance.ingest("channel.subscribe", "1", "older-pending-sub", Date.now(),
      fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: userId }));
    const newerReceivedAt = Date.now() + 60_001;
    vi.setSystemTime(new Date(newerReceivedAt));
    await instance.ingest("channel.subscription.message", "1", "newer-sub-message", newerReceivedAt,
      fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: userId }));

    await instance.processPendingEvaluationsForTest();
    expect(await instance.eventByMessageIdForTest("older-pending-sub")).toMatchObject({ status: "queued" });
    expect(await instance.eventByMessageIdForTest("newer-sub-message")).toMatchObject({ status: "queued" });
    await instance.ingest("channel.subscription.message", "1", "inside-newer-sub-window", newerReceivedAt + 1_000,
      fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: userId }));

    await expect(instance.eventByMessageIdForTest("inside-newer-sub-window"))
      .resolves.toMatchObject({ status: "ignored", render: expect.stringContaining("merged_user") });
  });

  it("keeps a subscription merge record when a pending subscription resolves with output", async () => {
    const channelId = syntheticTwitchId();
    const userId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts")))
      .json() as { alerts: Array<{ id: number }> };
    const ruleId = await createRule(instance, { eventType: "channel.subscribe", name: "Pending subscription output",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: [{ id: userId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] });
      return Response.json({ data: [] });
    }));
    await instance.ingest("channel.subscribe", "1", "pending-sub-output", Date.now(),
      fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: userId }));
    await instance.processPendingEvaluationsForTest();

    await expect(instance.eventByMessageIdForTest("pending-sub-output"))
      .resolves.toMatchObject({ status: "queued", rule_id: ruleId });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_merge: 1 });
  });

  it("keeps cooldown after queue rejection and makes its redelivery duplicate", async () => {
    const instance = channel("7633");
    await instance.activate("7633");
    await instance.setConfigForTest({ queue_max: 1 });
    const occupied = await instance.insertFixtureEvents({ count: 1, status: "queued", priority: 1 });
    expect(occupied.rejected).toBe(false);
    const alertResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alertBody = await alertResponse.json() as { alerts: Array<{ id: number }> };
    const create = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", name: "Queue cooldown", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "twitch.user_id", op: "eq", value: "5101" }] },
        text_override: null, cooldown_s: 10, cooldown_scope: "user",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertBody.alerts[0]!.id }] }], expected_revision: 0 })
    }));
    expect(create.status).toBe(201);
    const follow = { broadcaster_user_id: "7633", user_id: "5101", user_login: "queue_viewer",
      user_name: "Queue Viewer", followed_at: new Date().toISOString() };
    expect(await instance.ingest("channel.follow", "2", "queue-rejected-follow", Date.now(), follow)).toBe("accepted");
    await expect(instance.eventByMessageIdForTest("queue-rejected-follow")).resolves.toMatchObject({ status: "expired" });
    const countsAfterRejection = await instance.rowCountsForTest();
    expect(countsAfterRejection.cooldown).toBe(1);
    expect(await instance.ingest("channel.follow", "2", "queue-cooldown-redelivery", Date.now() + 1, follow))
      .toBe("accepted");
    await expect(instance.eventByMessageIdForTest("queue-cooldown-redelivery")).resolves.toMatchObject({ status: "cooldown" });
    expect(await instance.ingest("channel.follow", "2", "queue-cooldown-redelivery", Date.now() + 3, follow))
      .toBe("duplicate");
    expect(await instance.ingest("channel.follow", "2", "queue-rejected-follow", Date.now() + 2, follow)).toBe("duplicate");
    expect((await instance.rowCountsForTest()).cooldown).toBe(1);
  });

  it("keeps simulated action results when queue overflow expires the incoming test event", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setConfigForTest({ queue_max: 1 });
    await instance.insertFixtureEvents({ count: 1, status: "queued", priority: 1 });
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleId = await fallbackRuleId(instance, "channel.follow");
    await instance.setLegacyRuleActionsForTest(ruleId, [
      { type: "alert", alert_id: alerts.alerts[0]!.id },
      { type: "counter", counter: "subs", delta: 1 }
    ]);

    await instance.ingest("channel.follow", "2", "queue-full-simulated-result", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }), { isTest: true, forceRuleId: ruleId });

    const row = await instance.eventByMessageIdForTest("queue-full-simulated-result");
    const render = JSON.parse(String(row?.render)) as { fx: Array<Record<string, unknown>> };
    expect(row?.status).toBe("expired");
    expect(render.fx).toEqual(expect.arrayContaining([
      { i: 1, type: "counter", state: "skipped", simulated: true },
      { type: "system", reason: "queue_full" }
    ]));
  });

  it("merges first-sub and resub in either order but not at the sixty-second boundary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("7634");
    await instance.activate("7634");
    const start = Date.now();
    const subscription = (actorId: string) => fixtureFor("channel.subscribe", {
      broadcasterId: "7634", actorId
    });
    const resub = (actorId: string) => fixtureFor("channel.subscription.message", {
      broadcasterId: "7634", actorId
    });

    await instance.ingest("channel.subscribe", "1", "merge-sub-first", start, subscription("601"));
    vi.setSystemTime(new Date(start + 30_000));
    await instance.ingest("channel.subscription.message", "1", "merge-resub-second", start + 30_000,
      resub("601"));
    await expect(instance.eventByMessageIdForTest("merge-resub-second")).resolves.toMatchObject({ status: "ignored" });
    expect(await instance.ingest("channel.subscription.message", "1", "merge-resub-second", start + 31_000,
      resub("601"))).toBe("duplicate");

    vi.setSystemTime(new Date(start + 40_000));
    await instance.ingest("channel.subscription.message", "1", "merge-resub-first", start + 40_000,
      resub("602"));
    vi.setSystemTime(new Date(start + 50_000));
    await instance.ingest("channel.subscribe", "1", "merge-sub-second", start + 50_000, subscription("602"));
    await expect(instance.eventByMessageIdForTest("merge-sub-second")).resolves.toMatchObject({ status: "ignored" });

    vi.setSystemTime(new Date(start + 60_000));
    await instance.ingest("channel.subscribe", "1", "merge-boundary-first", start + 60_000, subscription("603"));
    vi.setSystemTime(new Date(start + 120_000));
    await instance.ingest("channel.subscription.message", "1", "merge-boundary-exact", start + 120_000,
      resub("603"));
    await expect(instance.eventByMessageIdForTest("merge-boundary-exact")).resolves.toMatchObject({ status: "queued" });
  });
});

describe("scene configuration and frame-aware alerts", () => {
  it("accepts all scene background modes and validates uploaded image references", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const current = await instance.fetch(new Request("https://channel.internal/config"));
    let revision = (await current.json() as { revision: number }).revision;
    const backgrounds = [
      { kind: "checker" }, { kind: "black" }, { kind: "white" }, { kind: "image", media_id: 1 }
    ];
    for (const scene_bg of backgrounds) {
      const response = await instance.fetch(new Request("https://channel.internal/config", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: revision, scene_bg })
      }));
      expect(response.status, await response.clone().text()).toBe(200);
      const saved = await response.json() as { config: { scene_bg: unknown }; revision: number };
      expect(saved.config.scene_bg).toEqual(scene_bg);
      revision = saved.revision;
    }

    for (const scene_bg of [
      { kind: "gradient" }, { kind: "black", extra: true }, { kind: "image", media_id: 2 }
    ]) {
      const response = await instance.fetch(new Request("https://channel.internal/config", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ expected_revision: revision, scene_bg })
      }));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "validation_failed",
        fields: [expect.objectContaining({ field: "scene_bg", code: "shape" })] });
    }
    const stale = await instance.fetch(new Request("https://channel.internal/config", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: revision - 1, scene_bg: { kind: "checker" } })
    }));
    expect(stale.status).toBe(409);
  });

  it("exposes the fixed Topfi placement in scene coordinates and rejects removing it", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const current = await instance.fetch(new Request("https://channel.internal/topfi"));
    const topfi = await current.json() as { enabled: boolean; embed: Record<string, unknown>; preview_media_id: number | null };
    expect(topfi.preview_media_id).toBeNull();
    expect(topfi).toMatchObject({ enabled: false, scene_place: {
      x: 1245 / 1920 * 100, y: (818 - 510) / 1080 * 100, sw: 510 / 1920 * 100
    } });

    const move = (body: unknown): Promise<Response> => instance.fetch(new Request("https://channel.internal/overlays/main/content", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) }));
    const from = (topfi as unknown as { scene_place: { x: number; y: number; sw: number } }).scene_place;
    const update = await move({ topfi: { x: { from: from.x, to: 50 }, y: { from: from.y, to: 25 }, sw: { from: from.sw, to: 25 } } });
    expect(update.status, await update.clone().text()).toBe(204);
    const updated = await (await instance.fetch(new Request("https://channel.internal/topfi"))).json() as
      { embed: Record<string, unknown>; scene_place: Record<string, unknown> };
    expect(updated).toMatchObject({ embed: { x: 960, foot: 750, size: 480 },
      scene_place: { x: 50, y: 25, sw: 25 } });

    const previewUpdate = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ enabled: false, embed: updated.embed, preview_media_id: 1 })
    }));
    expect(previewUpdate.status, await previewUpdate.clone().text()).toBe(200);
    expect(await previewUpdate.json()).toMatchObject({ preview_media_id: 1 });
    const previewRead = await instance.fetch(new Request("https://channel.internal/topfi"));
    expect(await previewRead.json()).toMatchObject({ preview_media_id: 1 });
    const invalidPreview = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ enabled: false, embed: updated.embed, preview_media_id: 2 })
    }));
    expect(invalidPreview.status).toBe(400);

    const removal = await move({ topfi: null });
    expect(removal.status).toBe(400);
  });

  it("preserves untouched Topfi coordinates and rejects a stale placement guard", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const read = async (): Promise<{ scene_place: { x: number; y: number; sw: number } }> =>
      (await instance.fetch(new Request("https://channel.internal/topfi"))).json();
    const move = (topfi: unknown): Promise<Response> => instance.fetch(new Request("https://channel.internal/overlays/main/content", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ topfi }) }));
    const { x, y, sw } = (await read()).scene_place;
    const partial = await move({ x: { from: x, to: 40 } });
    expect(partial.status, await partial.clone().text()).toBe(204);
    expect(await read()).toMatchObject({ scene_place: { x: 40, y, sw } });

    const stale = await move({ x: { from: x, to: 45 } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "revision_conflict" });
    expect(await read()).toMatchObject({ scene_place: { x: 40, y, sw } });
  });

  it("round-trips legacy Topfi pixel boundary placements through scene coordinates", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const placements = [0, 1920].flatMap((x) => [0, 1080].flatMap((foot) => [100, 1920].map((size) => ({
      x, foot, size, subtitles: true
    }))));

    for (const embed of placements) {
      const legacyWrite = await instance.fetch(new Request("https://channel.internal/topfi", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ enabled: false, embed })
      }));
      expect(legacyWrite.status, await legacyWrite.clone().text()).toBe(200);

      const read = await instance.fetch(new Request("https://channel.internal/topfi"));
      const value = await read.json() as { embed: typeof embed; scene_place: {
        scene: { w: number; h: number }; x: number; y: number; sw: number
      } };
      const { x: placeX, y: placeY, sw } = value.scene_place;
      // Away from there first, so that the way through scene coordinates really writes.
      await instance.fetch(new Request("https://channel.internal/topfi", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ embed: { x: 700, foot: 700, size: 400 } })
      }));
      const away = (await (await instance.fetch(new Request("https://channel.internal/topfi"))).json() as typeof value).scene_place;
      const sceneWrite = await instance.fetch(new Request("https://channel.internal/overlays/main/content", {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ topfi: { x: { from: away.x, to: placeX }, y: { from: away.y, to: placeY }, sw: { from: away.sw, to: sw } } })
      }));
      expect(sceneWrite.status, await sceneWrite.clone().text()).toBe(204);
      const stored = await instance.fetch(new Request("https://channel.internal/topfi"));
      expect(await stored.json()).toMatchObject({ embed });
    }
  });

  it("rejects non-string kinds for solid scene backgrounds", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const current = await instance.fetch(new Request("https://channel.internal/config"));
    const revision = (await current.json() as { revision: number }).revision;
    const update = await instance.fetch(new Request("https://channel.internal/config", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: revision, scene_bg: { kind: ["black"] } })
    }));

    expect(update.status).toBe(400);
    expect(await update.json()).toMatchObject({ error: "validation_failed", fields: [
      expect.objectContaining({ field: "scene_bg", code: "shape" })
    ] });
  });

  it("round-trips frame and spoken-text fields without migrating existing alert documents", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{
      id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown>
    }> };
    const existing = alerts.alerts[0]!;
    expect(existing.doc).not.toHaveProperty("frame");
    const doc = structuredClone(existing.doc);
    doc.frame = { w: 800, h: 200, x: 10, y: 80, sw: 50 };
    doc.tts = { ...(doc.tts as Record<string, unknown>), text: "Danke {name}" };
    const update = await instance.fetch(new Request(`https://channel.internal/alerts/${existing.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: existing.name, doc, expected_revision: existing.revision,
        expected_record_id: existing.record_id })
    }));
    expect(update.status, await update.clone().text()).toBe(200);
    expect(await update.json()).toMatchObject({ doc: {
      frame: { w: 800, h: 200, x: 10, y: 80, sw: 50 }, tts: { text: "Danke {name}" }
    } });
  });

  it("sends a framed scene to the overlay while legacy alerts omit scene placement", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{
      id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown>
    }> };
    const selected = alerts.alerts[0]!;
    const doc = structuredClone(selected.doc);
    doc.frame = { w: 800, h: 200, x: 10, y: 80, sw: 50 };
    const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
        expected_record_id: selected.record_id })
    }));
    expect(update.status).toBe(200);
    const ruleId = await setFallbackActions(instance, "channel.follow", [{ type: "alert", alert_id: selected.id }]);
    expect(await instance.ingest("channel.follow", "2", "frame-overlay-alert", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-frame" }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const alert = messages.find((message) => message.t === "alert")!;
    expect(alert.scene).toMatchObject({ canvas: { w: 800, h: 200 },
      place: { scene: { w: 1920, h: 1080 }, x: 10, y: 80, sw: 50 } });
    socket.close();
  });

  it("uses tts.text when present, honors viewer-text policy, and allows speech without a main layer", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{
      id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown>
    }> };
    const selected = alerts.alerts.find((row) => (row.doc.tts as Record<string, unknown>).enabled === true)!;
    const doc = structuredClone(selected.doc);
    doc.layers = (doc.layers as Array<Record<string, unknown>>).filter((layer) =>
      !(layer.type === "text" && layer.role === "main"));
    doc.ai = { ...(doc.ai as Record<string, unknown>), enabled: false };
    doc.tts = { ...(doc.tts as Record<string, unknown>), enabled: true, read_user_text: false,
      text: "Hallo {name}: {message}" };
    const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
        expected_record_id: selected.record_id })
    }));
    expect(update.status, await update.clone().text()).toBe(200);
    const ruleId = await setFallbackActions(instance, "channel.subscription.message", [
      { type: "alert", alert_id: selected.id }
    ]);
    await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
    await instance.setFetchFixturesForTest([{ body: { audioContent: btoa("fixture-mp3") } }]);
    expect(await instance.ingest("channel.subscription.message", "1", "spoken-template-only", Date.now(),
      fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: "viewer-spoken",
        message: "private viewer text" }), { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const speech = JSON.parse((await instance.fetchCallsForTest())[0]!.body) as { input: { text: string } };
    expect(speech.input.text).toBe("Hallo Mara:");
    overlay.close();
  });

  for (const [total, expected] of [[1, "verschenkt einen Sub"], [5, "verschenkt 5 Subs"]] as const) {
    it(`speaks "${expected}" for a gift of ${total}, read from the rendered alert`, async () => {
      const channelId = syntheticChannelId();
      const stub = trackedChannelStub(channelId);
      const instance = stub as unknown as ChannelTestStub;
      await instance.activate(channelId);
      const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
      const messages: Array<Record<string, unknown>> = [];
      overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
      overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
      await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
      const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as {
        alerts: Array<{ id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown> }> };
      const selected = alerts.alerts.find((row) => (row.doc.tts as Record<string, unknown>).enabled === true)!;
      const doc = structuredClone(selected.doc);
      doc.ai = { ...(doc.ai as Record<string, unknown>), enabled: false };
      doc.tts = { ...(doc.tts as Record<string, unknown>), enabled: true, read_user_text: false, text: "{event}" };
      const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
          expected_record_id: selected.record_id })
      }));
      expect(update.status, await update.clone().text()).toBe(200);
      const created = await instance.fetch(new Request("https://channel.internal/rules", {
        method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "alertwerk.sub", name: "Mit Haken", enabled: true, priority: 0,
          conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [], include_gifts: true, expected_revision: 0,
          choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: selected.id }] }] })
      }));
      expect(created.status, await created.clone().text()).toBe(201);
      const rule = await created.json() as { id: number };
      await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
      await instance.setFetchFixturesForTest([{ body: { audioContent: btoa("fixture-mp3") } }]);
      const messageId = `gift-singular-${total}`;
      expect(await instance.ingest("channel.subscription.gift", "1", messageId, Date.now(),
        { ...fixtureFor("channel.subscription.gift", { broadcasterId: channelId, actorId: `viewer-gift-${total}` }), total },
        { isTest: true, runFx: true, forceRuleId: rule.id })).toBe("accepted");
      await runDurableObjectAlarm(stub);
      await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
      const stored = await instance.eventByMessageIdForTest(messageId);
      expect(JSON.parse(String(stored?.render)).tts_text).toBe(expected);
      overlay.close();
    });
  }

  for (const [label, terms, shown] of [["shows", [], "schreibt !hallo"],
    ["hides a blocked term in", ["hallo"], "schreibt im Chat"]] as const) {
    it(`${label} the command of {event} on the overlay and never speaks it`, async () => {
      const channelId = syntheticChannelId();
      const stub = trackedChannelStub(channelId);
      const instance = stub as unknown as ChannelTestStub;
      await instance.activate(channelId);
      await instance.setBlockTermsForTest([...terms]);
      const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
      const messages: Array<Record<string, unknown>> = [];
      overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
      overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
      await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
      const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as {
        alerts: Array<{ id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown> }> };
      const selected = alerts.alerts.find((row) => (row.doc.tts as Record<string, unknown>).enabled === true)!;
      const doc = structuredClone(selected.doc);
      doc.ai = { ...(doc.ai as Record<string, unknown>), enabled: false };
      doc.tts = { ...(doc.tts as Record<string, unknown>), enabled: true, read_user_text: false, text: "{event}" };
      const main = (doc.layers as Array<Record<string, unknown>>).find((layer) => layer.role === "main")!;
      main.text = "{event}";
      const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
          expected_record_id: selected.record_id })
      }));
      expect(update.status, await update.clone().text()).toBe(200);
      const ruleId = await setFallbackActions(instance, "channel.chat.message", [{ type: "alert", alert_id: selected.id }]);
      await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
      await instance.setFetchFixturesForTest([{ body: { audioContent: btoa("fixture-mp3") } }]);
      expect(await instance.ingest("channel.chat.message", "1", "chat-command-event", Date.now(),
        fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-command", message: "!hallo du" }),
        { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
      await runDurableObjectAlarm(stub);
      await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
      const scene = messages.find((message) => message.t === "alert")!.scene as { layers: Array<{ text?: string }> };
      expect(scene.layers.map((layer) => layer.text)).toContain(shown);
      const stored = await instance.eventByMessageIdForTest("chat-command-event");
      expect(JSON.parse(String(stored?.render)).tts_text).toBe("schreibt im Chat");
      overlay.close();
    });
  }

  it("gives the AI announcement of a chat alert the event phrase without the command", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as {
      alerts: Array<{ id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown> }> };
    const selected = alerts.alerts.find((row) => (row.doc.tts as Record<string, unknown>).enabled === true)!;
    const doc = structuredClone(selected.doc);
    doc.ai = { enabled: true, prompt: "Sag an" };
    doc.tts = { ...(doc.tts as Record<string, unknown>), enabled: true, read_user_text: true };
    const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
        expected_record_id: selected.record_id })
    }));
    expect(update.status, await update.clone().text()).toBe(200);
    const ruleId = await setFallbackActions(instance, "channel.chat.message", [{ type: "alert", alert_id: selected.id }]);
    await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key", CF_ACCOUNT_ID: "fixture-account",
      AI_GATEWAY_ID: "fixture-gateway", AI_GATEWAY_TOKEN: "fixture-token", ANTHROPIC_API_KEY: "fixture-key" });
    await instance.setFetchFixturesForTest([
      { body: { stop_reason: "end_turn", content: [{ type: "text", text: "Jemand schreibt" }] } },
      { body: { audioContent: btoa("fixture-mp3") } }
    ]);
    expect(await instance.ingest("channel.chat.message", "1", "chat-command-ai", Date.now(),
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-command", message: "!hallo du" }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const call = (await instance.fetchCallsForTest()).find((entry) => entry.url.includes("anthropic"))!;
    const request = JSON.parse(call.body) as { messages: Array<{ content: string }> };
    expect(request.messages[0]!.content).toContain('"event":"schreibt im Chat"');
    overlay.close();
  });

  it("cleans the command of {event} in webhooks like {command} and never pings", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    const target = await instance.addWebhookTarget("Fixture", "https://discord.com/api/webhooks/1/fake-token", testActor);
    await instance.setFetchFixturesForTest([{ status: 200, body: {} }]);
    await runTestFx(stub as unknown as Parameters<typeof openSocket>[0], instance, "channel.chat.message", "1",
      "command-webhook", fixtureFor("channel.chat.message",
        { broadcasterId: channelId, actorId: "viewer-fixture", message: "!<@123>\u200b@everyone" }),
      [{ type: "webhook", target_id: target.targetId, template: "{event} | {command}" }]);
    expect(JSON.parse((await instance.fetchCallsForTest())[0]!.body)).toEqual({
      content: "schreibt !@123@everyone | !@123@everyone", allowed_mentions: { parse: [] } });
  });

  it("keeps a blocked command out of {event} in chat replies", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await instance.setBlockTermsForTest(["hallo"]);
    await instance.setFetchFixturesForTest([{ body: { data: [{ is_sent: true }] } }]);
    await runTestFx(stub as unknown as Parameters<typeof openSocket>[0], instance, "channel.chat.message", "1",
      "blocked-command-reply", fixtureFor("channel.chat.message",
        { broadcasterId: channelId, actorId: "viewer-fixture", message: "!hallo" }),
      [{ type: "chat_reply", mode: "fixed", text: "Jemand {event}" }]);
    const call = (await instance.fetchCallsForTest())[0]!;
    expect((JSON.parse(call.body) as Record<string, unknown>).message).toBe("Jemand schreibt im Chat");
  });

  it("uses the rule text override ahead of tts.text", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{
      id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown>
    }> };
    const selected = alerts.alerts.find((row) => (row.doc.tts as Record<string, unknown>).enabled === true)!;
    const doc = structuredClone(selected.doc);
    doc.ai = { ...(doc.ai as Record<string, unknown>), enabled: false };
    doc.tts = { ...(doc.tts as Record<string, unknown>), enabled: true, text: "Dokumenttext" };
    const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
        expected_record_id: selected.record_id })
    }));
    expect(update.status, await update.clone().text()).toBe(200);
    const ruleId = await setFallbackAlertTextOverride(instance, "channel.follow", selected.id, "Regeltext {name}");
    await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
    await instance.setFetchFixturesForTest([{ body: { audioContent: btoa("fixture-mp3") } }]);
    expect(await instance.ingest("channel.follow", "2", "tts-rule-text-priority", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-rule-text" }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const call = (await instance.fetchCallsForTest()).find((entry) => entry.url.includes("texttospeech.googleapis.com"));
    expect(call).toBeDefined();
    expect(JSON.parse(call!.body)).toMatchObject({ input: { text: "Regeltext Mara" } });
    overlay.close();
  });

  it("uses accepted AI text ahead of the rule override and tts.text", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{
      id: number; name: string; revision: number; record_id: string; doc: Record<string, unknown>
    }> };
    const selected = alerts.alerts.find((row) => (row.doc.tts as Record<string, unknown>).enabled === true)!;
    const doc = structuredClone(selected.doc);
    doc.ai = { enabled: true, prompt: "Schreibe eine kurze Begrüßung" };
    doc.tts = { ...(doc.tts as Record<string, unknown>), enabled: true, read_user_text: false, text: "Dokumenttext" };
    const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
        expected_record_id: selected.record_id })
    }));
    expect(update.status, await update.clone().text()).toBe(200);
    const ruleId = await setFallbackAlertTextOverride(instance, "channel.follow", selected.id, "Regeltext");
    await instance.setActionEnvironmentForTest({ CF_ACCOUNT_ID: "fixture-account", AI_GATEWAY_ID: "fixture-gateway",
      AI_GATEWAY_TOKEN: "fixture-gateway-token", ANTHROPIC_API_KEY: "fixture-anthropic-key",
      GOOGLE_TTS_API_KEY: "fixture-google-key" });
    await instance.setFetchFixturesForTest([
      { path: "/v1/fixture-account/fixture-gateway/anthropic/v1/messages",
        body: { stop_reason: "end_turn", content: [{ type: "text", text: "KI gewinnt" }] } },
      { path: "/helix/users", body: { data: [{ id: "viewer-ai-text", profile_image_url: "https://static-cdn.jtvnw.net/avatar.png" }] } },
      { body: { audioContent: btoa("fixture-mp3") } }
    ]);
    expect(await instance.ingest("channel.follow", "2", "tts-ai-text-priority", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-ai-text" }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const call = (await instance.fetchCallsForTest()).find((entry) => entry.url.includes("texttospeech.googleapis.com"));
    expect(call).toBeDefined();
    expect(JSON.parse(call!.body)).toMatchObject({ input: { text: "KI gewinnt" } });
    overlay.close();
  });
});

describe("computeNextAlarm", () => {
  const noWork: AlarmWork = { cleanupAt: 10_000 };

  it("schedules cleanup when the queue is empty", () => {
    expect(computeNextAlarm(1_000, noWork)).toBe(10_000);
  });

  it("keeps the stage holder deadline as the next wake", () => {
    expect(computeNextAlarm(1_000, { ...noWork, holderDeadline: 5_000 })).toBe(5_000);
  });

  it("waits for expiry when queued work has no owner socket", () => {
    expect(computeNextAlarm(1_000, {
      cleanupAt: 500_000,
      queued: { oldestReceivedAt: 500, deliverable: false }
    })).toBe(120_500);
  });

  it("runs due retries now without creating a future polling loop", () => {
    expect(computeNextAlarm(2_000, { ...noWork, retryAt: 1_500 })).toBe(2_000);
  });

  it("wakes immediately when pending remote evaluations exist", () => {
    expect(computeNextAlarm(2_000, { ...noWork, hasPendingEval: true })).toBe(2_000);
  });

  it("takes a due prefetch into account", () => {
    expect(computeNextAlarm(2_000, { ...noWork, holderDeadline: 5_000, prefetchAt: 2_000 })).toBe(2_000);
    expect(computeNextAlarm(2_000, { ...noWork, holderDeadline: 5_000, prefetchAt: null })).toBe(5_000);
  });
});

describe("ChannelObject alarm", () => {
  it("delivers an already-ready alert while pending enrichment is still waiting", async () => {
    const channelId = syntheticTwitchId();
    const pendingUserId = syntheticTwitchId();
    const alertUserId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressPendingEvalAlarmForTest(true);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.setFollowWaveFixtureForTest({ threshold: 1_000, windowS: 60, recentAt: [],
      wave: { active: false, ignored: 0, started_at: Date.now(), below_since: null } });
    await createFollowRule(instance, { name: "Slow unrelated enrichment",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.ingest("channel.follow", "2", "slow-pending-event", Date.now(), {
      broadcaster_user_id: channelId, user_id: pendingUserId, user_login: "slow_viewer",
      user_name: "Slow Viewer", followed_at: new Date().toISOString()
    });
    await instance.ingest("channel.raid", "1", "ready-while-pending", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId: alertUserId }), { isTest: true });
    const pendingGate = createAbortAwareGate<Response>();
    let pendingFetchStarted = false;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users") && url.searchParams.getAll("id").includes(pendingUserId)) {
        pendingFetchStarted = true;
        return pendingGate.wait(init.signal);
      }
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    await instance.deleteAlarmForTest();
    const alarm = instance.runAlarmForTest();
    await vi.waitFor(() => expect(pendingFetchStarted).toBe(true));
    const deliveredBeforeEnrichment = await vi.waitFor(() =>
      expect(messages.some((message) => message.t === "alert")).toBe(true), { timeout: 500 })
      .then(() => true).catch(() => false);
    await runInDurableObject(stub, () => pendingGate.release(Response.json({ data: [{
      id: pendingUserId, created_at: new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString()
    }] })));
    await alarm;
    expect(deliveredBeforeEnrichment).toBe(true);
    overlay.close();
  });

  it("drains more than ten pending evaluations across real alarms and stops waking immediately", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    await instance.suppressPendingEvalAlarmForTest(true);
    await instance.setFollowWaveFixtureForTest({ threshold: 1_000, windowS: 60, recentAt: [],
      wave: { active: false, ignored: 0, started_at: Date.now(), below_since: null } });
    await createFollowRule(instance, { name: "Alarm drain account age",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    const userIds = Array.from({ length: 11 }, () => syntheticTwitchId());
    for (const [index, userId] of userIds.entries()) {
      await instance.ingest("channel.follow", "2", `alarm-pending-${index}`, Date.now(), {
        broadcaster_user_id: channelId, user_id: userId, user_login: `alarm_${index}`,
        user_name: `Alarm ${index}`, followed_at: new Date().toISOString()
      });
    }
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: url.searchParams.getAll("id").map((id) => ({
        id, created_at: new Date(Date.now() - 86_400_000).toISOString()
      })) });
      return Response.json({ data: [] });
    }));
    vi.useFakeTimers();
    const firstAlarmAt = Date.now() + 60_000;
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(firstAlarmAt);
    vi.setSystemTime(new Date(firstAlarmAt + 1));

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await instance.suppressAlarmsForTest(true);
    const firstTickRequests = await instance.lastTickRequestCountForTest();
    expect(firstTickRequests).toBeGreaterThan(0);
    expect(firstTickRequests).toBeLessThanOrEqual(40);
    const rowsAfterFirstAlarm = await Promise.all(userIds.map((_, index) =>
      instance.eventByMessageIdForTest(`alarm-pending-${index}`)));
    expect(rowsAfterFirstAlarm.slice(0, 10).every((row) => row?.status === "ignored")).toBe(true);
    expect(rowsAfterFirstAlarm[10]).toMatchObject({ status: "pending_eval" });

    const secondAlarmAt = Date.now() + 60_000;
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(secondAlarmAt);
    vi.setSystemTime(new Date(secondAlarmAt + 1));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await expect(instance.eventByMessageIdForTest("alarm-pending-10")).resolves.toMatchObject({ status: "ignored" });
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm === null || nextAlarm > Date.now()).toBe(true);
  });

  it("fails malformed pending rows and continues to later rows on the next alarm", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    await instance.suppressPendingEvalAlarmForTest(true);
    const malformed = await instance.insertFixtureEvents({ count: 10, status: "pending_eval", receivedAt: Date.now() });
    const userId = syntheticTwitchId();
    await createFollowRule(instance, { name: "After malformed rows",
      conditions: [{ field: "ctx.account_age_days", op: "gte", value: 0 }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.ingest("channel.follow", "2", "after-malformed-pending", Date.now(), {
      broadcaster_user_id: channelId, user_id: userId, user_login: "after_bad_rows",
      user_name: "After Bad Rows", followed_at: new Date().toISOString()
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: [{ id: userId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] });
      return Response.json({ data: [] });
    }));
    vi.useFakeTimers();
    const firstAlarmAt = Date.now() + 60_000;
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(firstAlarmAt);
    vi.setSystemTime(new Date(firstAlarmAt + 1));

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await instance.suppressAlarmsForTest(true);
    expect(await instance.eventStatuses(malformed.seqs)).toEqual(malformed.seqs.map((seq) => `${seq}:failed`));
    await expect(instance.eventByMessageIdForTest("after-malformed-pending"))
      .resolves.toMatchObject({ status: "pending_eval" });

    const secondAlarmAt = Date.now() + 60_000;
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(secondAlarmAt);
    vi.setSystemTime(new Date(secondAlarmAt + 1));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await expect(instance.eventByMessageIdForTest("after-malformed-pending"))
      .resolves.toMatchObject({ status: "ignored" });
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm === null || nextAlarm > Date.now()).toBe(true);
  });

  it("does not hot-loop an undeliverable queued alert", async () => {
    const stub = trackedChannelStub("6004");
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate("6004");
    await instance.suppressAlarmsForTest(true);
    await instance.ingest("channel.raid", "1", "queued-without-overlay", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: "6004", viewers: 5
    });
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(Date.now() + 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeGreaterThan(Date.now() + 60_000);
  });

  it("advances expired queue and holder rows without leaving a due alarm loop", async () => {
    const stub = trackedChannelStub("alarm-expiry");
    const instance = stub as unknown as ChannelTestStub;
    const now = Date.now();
    const expiredQueue = await instance.insertFixtureEvents({
      count: 1, status: "queued", receivedAt: now - 120_001
    });
    const expiredHolder = await instance.insertFixtureEvents({
      count: 1, status: "playing", phase: "sent", deadlineAt: now - 1, startedSeen: false
    });
    const pendingRetry = await instance.insertFixtureEvents({
      count: 1, status: "delegating", phase: "retry", nextTryAt: now - 1
    });
    const seqs = [...expiredQueue.seqs, ...expiredHolder.seqs, ...pendingRetry.seqs];
    await instance.scheduleAlarmForTest(now + 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await instance.eventStatuses(seqs)).toEqual([
      `${seqs[0]}:expired`, `${seqs[1]}:expired`, `${seqs[2]}:failed`
    ]);
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm === null || nextAlarm > now).toBe(true);
  });

  it("uses the holder deadline state transitions", async () => {
    const cases = [
      { name: "started", status: "playing", phase: "sent", startedSeen: true, expected: "failed" },
      { name: "retry", status: "delegating", phase: "retry", startedSeen: false, expected: "failed" },
      { name: "delegated", status: "delegated", phase: "delegated", startedSeen: false, expected: "delegated" }
    ];
    for (const fixture of cases) {
      const stub = trackedChannelStub(`alarm-${fixture.name}`);
      const instance = stub as unknown as ChannelTestStub;
      const now = Date.now();
      const result = await instance.insertFixtureEvents({
        count: 1, status: fixture.status, phase: fixture.phase, startedSeen: fixture.startedSeen, deadlineAt: now - 1
      });
      await instance.scheduleAlarmForTest(now + 60_000);

      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await instance.eventStatuses(result.seqs)).toEqual([`${result.seqs[0]}:${fixture.expected}`]);
      expect(await instance.getStageHolder()).toBe(null);
    }
  });
});

describe("ChannelObject action execution", () => {
  it("sends a chat reply through the injected fetcher at the Durable Object boundary", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.chat.message"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const fallback = rules.rules.find((rule) => rule.is_fallback === true)!;
    await instance.setLegacyRuleActionsForTest(Number(fallback.id), [
      { type: "chat_reply", mode: "fixed", text: "Hallo {name}: {message}", max_chars: 80,
        reply_to_trigger: true }
    ]);
    await instance.setFetchFixturesForTest([{ body: { data: [{ is_sent: true, drop_reason: null }] } }]);
    const now = Date.now();
    expect(await instance.ingest("channel.chat.message", "1", "injected-chat-send", now,
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-fixture", message: "hello" }),
      { isTest: true, runFx: true, forceRuleId: Number(fallback.id) })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("injected-chat-send"))
      .toMatchObject({ fx_pending: 0 }));

    const calls = await instance.fetchCallsForTest();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.twitch.tv/helix/chat/messages");
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ message: "Hallo Mara: hello",
      reply_parent_message_id: "chat-message-fixture" });
    await expect(instance.eventByMessageIdForTest("injected-chat-send"))
      .resolves.toMatchObject({ render: expect.stringContaining('"state":"done"') });
    const saved = await instance.eventByMessageIdForTest("injected-chat-send");
    const detail = await instance.fetch(new Request(`https://channel.internal/events/${String(saved?.seq)}`));
    expect((await detail.json() as { actions: Array<{ state: string; http_status: number | null }> }).actions[0])
      .toMatchObject({ state: "done", http_status: 200 });
  });

  it("runs Claude replies, renders the fallback on model failure, and records the failure reason", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    const ruleId = await setFallbackActions(instance, "channel.chat.message", [
      { type: "chat_reply", mode: "claude", prompt: "Say hello", fallback_text: "Fallback {name}", max_chars: 80 }
    ]);
    await instance.setActionEnvironmentForTest({ CF_ACCOUNT_ID: "test-account", AI_GATEWAY_ID: "test-gateway",
      AI_GATEWAY_TOKEN: "test-gateway-token", ANTHROPIC_API_KEY: "test-anthropic-key" });
    await instance.setFetchFixturesForTest([
      { status: 503, body: { error: "unavailable" } },
      { body: { data: [{ is_sent: true, drop_reason: null }] } }
    ]);
    const now = Date.now();
    await instance.ingest("channel.chat.message", "1", "claude-fallback-action", now,
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-fixture" }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("claude-fallback-action"))
      .toMatchObject({ fx_pending: 0 }));

    const calls = await instance.fetchCallsForTest();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toContain("gateway.ai.cloudflare.com");
    expect(JSON.parse(calls[1]!.body)).toMatchObject({ message: "Fallback Mara" });
    await expect(instance.actionStatus()).resolves.toMatchObject({ last_greet: { kind: "template", reason: "http_503" },
      greet_failure_reason: "http_503" });
  });

  it.each([
    { label: "success", status: 200, category: "Strategy", expectedCategory: '"category":"Strategy"' },
    { label: "failure", status: 503, category: "", expectedCategory: '"category":""' }
  ])("includes the raider category in greetings after Helix lookup $label", async ({ status, category, expectedCategory }) => {
    const channelId = syntheticChannelId();
    const raiderId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.setActionEnvironmentForTest({ CF_ACCOUNT_ID: "test-account", AI_GATEWAY_ID: "test-gateway",
      AI_GATEWAY_TOKEN: "test-gateway-token", ANTHROPIC_API_KEY: "test-anthropic-key" });
    const globalFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (url.pathname.endsWith("/users")) return Response.json({ data: [{ id: raiderId, login: "fixture_raider",
        display_name: "Fixture Raider", profile_image_url: "https://static-cdn.jtvnw.net/avatar.png" }] });
      if (url.pathname.endsWith("/channels")) {
        return Response.json(status === 200 ? { data: [{ game_name: category }] } : { error: "unavailable" }, { status });
      }
      if (url.pathname.includes("/anthropic/v1/messages")) {
        return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "Willkommen" }] });
      }
      throw new Error(`unexpected_raid_greeting_request:${url.pathname}`);
    });
    vi.stubGlobal("fetch", globalFetch);
    const ruleId = await fallbackRuleId(instance, "channel.raid");

    await instance.ingest("channel.raid", "1", `raid-category-${status}`, Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId: raiderId }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));

    const calls = await instance.fetchCallsForTest();
    const channelCall = calls.find((call) => call.url.includes("/helix/channels?broadcaster_id="));
    const greetingCall = calls.find((call) => call.url.includes("gateway.ai.cloudflare.com"));
    expect(channelCall?.url).toContain(`broadcaster_id=${raiderId}`);
    expect(greetingCall).toBeDefined();
    const greeting = JSON.parse(greetingCall!.body) as { messages: Array<{ content: string }> };
    expect(greeting.messages[0]?.content).toContain(expectedCategory);
    overlay.close();
  });

  it("sends safe Claude text and omits all viewer text from blocked prompts", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await instance.setBlockTermsForTest(["Mara"]);
    const ruleId = await setFallbackActions(instance, "channel.follow", [
      { type: "chat_reply", mode: "claude", prompt: "Say hello", fallback_text: "Fallback", max_chars: 80 }
    ]);
    await instance.setActionEnvironmentForTest({ CF_ACCOUNT_ID: "test-account", AI_GATEWAY_ID: "test-gateway",
      AI_GATEWAY_TOKEN: "test-gateway-token", ANTHROPIC_API_KEY: "test-anthropic-key" });
    await instance.setFetchFixturesForTest([
      { body: { stop_reason: "end_turn", content: [{ type: "text", text: "Willkommen im Stream" }] } },
      { body: { data: [{ is_sent: true, drop_reason: null }] } }
    ]);
    const now = Date.now();
    expect(await instance.ingest("channel.follow", "2", "claude-blocked-action", now,
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-fixture", message: "private viewer text" }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("claude-blocked-action"))
      .toMatchObject({ fx_pending: 0 }));

    const calls = await instance.fetchCallsForTest();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body).not.toContain("Mara");
    expect(calls[0]?.body).not.toContain("private viewer text");
    expect(JSON.parse(calls[1]!.body)).toMatchObject({ message: "Willkommen im Stream" });
    await expect(instance.eventByMessageIdForTest("claude-blocked-action"))
      .resolves.toMatchObject({ blocked: 1, render: expect.stringContaining('"state":"done"') });
    expect(JSON.parse(calls[1]!.body)).not.toHaveProperty("reply_parent_message_id");
  });

  it("does not send Claude replies without a fallback and stores Twitch rejection reasons", async () => {
    const claudeId = syntheticChannelId();
    const claudeStub = trackedChannelStub(claudeId);
    const claude = claudeStub as unknown as ChannelTestStub;
    await claude.activate(claudeId);
    await claude.storeUserToken(claudeId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await claude.setUserAccessTokenForTest("fixture-user-token");
    await claude.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await claude.setActionEnvironmentForTest({ CF_ACCOUNT_ID: "fixture-account", AI_GATEWAY_ID: "fixture-gateway",
      AI_GATEWAY_TOKEN: "fixture-gateway-token", ANTHROPIC_API_KEY: "fixture-anthropic-key" });
    await claude.setFetchFixturesForTest([{ status: 503, body: {} }]);
    await runTestFx(claudeStub as unknown as Parameters<typeof openSocket>[0], claude, "channel.chat.message", "1",
      "chat-no-fallback", fixtureFor("channel.chat.message", { broadcasterId: claudeId }),
      [{ type: "chat_reply", mode: "claude", prompt: "Say hello" }]);
    expect(await claude.fetchCallsForTest()).toHaveLength(1);
    await expect(claude.eventByMessageIdForTest("chat-no-fallback"))
      .resolves.toMatchObject({ render: expect.stringContaining('"state":"failed"') });

    const rejectedId = syntheticChannelId();
    const rejectedStub = trackedChannelStub(rejectedId);
    const rejected = rejectedStub as unknown as ChannelTestStub;
    await rejected.activate(rejectedId);
    await rejected.storeUserToken(rejectedId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await rejected.setUserAccessTokenForTest("fixture-user-token");
    await rejected.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await rejected.setFetchFixturesForTest([{ body: { data: [{ is_sent: false, drop_reason: "not_allowed" }] } }]);
    await runTestFx(rejectedStub as unknown as Parameters<typeof openSocket>[0], rejected, "channel.chat.message", "1",
      "chat-send-rejected", fixtureFor("channel.chat.message", { broadcasterId: rejectedId }),
      [{ type: "chat_reply", mode: "fixed", text: "Hallo" }]);
    await expect(rejected.eventByMessageIdForTest("chat-send-rejected"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"drop_reason":"not_allowed"') });
  });

  it("reuses persisted Claude text after the action deadline without another request", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await instance.setActionEnvironmentForTest({ CF_ACCOUNT_ID: "fixture-account", AI_GATEWAY_ID: "fixture-gateway",
      AI_GATEWAY_TOKEN: "fixture-gateway-token", ANTHROPIC_API_KEY: "fixture-anthropic-key" });
    const ruleId = await setFallbackActions(instance, "channel.chat.message", [
      { type: "chat_reply", mode: "claude", prompt: "Say hello", fallback_text: "Fallback" },
      { type: "counter", counter: "after_deadline", delta: 1 }
    ]);
    expect(await instance.ingest("channel.chat.message", "1", "chat-deadline-no-retry", Date.now(),
      fixtureFor("channel.chat.message", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await instance.setGeneratedChatTextForTest("chat-deadline-no-retry", 0, "Cached Claude reply");
    await instance.deleteAlarmForTest();
    await instance.setFetchFixturesForTest([{ body: { data: [{ is_sent: true }] } }]);
    await instance.runFxForTest();
    const sentRow = await instance.eventByMessageIdForTest("chat-deadline-no-retry");
    expect(sentRow, JSON.stringify(sentRow)).toMatchObject({ fx_pending: 0,
      render: expect.stringContaining('"state":"done"'),
      plan: expect.stringContaining('"generated_text":"Cached Claude reply"') });
    const calls = await instance.fetchCallsForTest();
    expect(calls, JSON.stringify(sentRow)).toHaveLength(1);
    expect((await instance.fetchCallsForTest())[0]?.url).toBe("https://api.twitch.tv/helix/chat/messages");
    expect(JSON.parse((await instance.fetchCallsForTest())[0]!.body).message).toBe("Cached Claude reply");
  });

  it("drops blocked fixed-chat placeholders before sending and omits reply parenting on non-chat events", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await instance.setBlockTermsForTest(["Mara"]);
    await instance.setFetchFixturesForTest([{ body: { data: [{ is_sent: true }] } }]);
    await runTestFx(stub as unknown as Parameters<typeof openSocket>[0], instance, "channel.follow", "2",
      "blocked-fixed-follow", fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-fixture" }),
      [{ type: "chat_reply", mode: "fixed", text: "{event} auf {channel}: Thanks {name}: {message}", reply_to_trigger: true }]);
    const call = (await instance.fetchCallsForTest())[0]!;
    const body = JSON.parse(call.body) as Record<string, unknown>;
    expect(body.message).toBe("folgt jetzt auf Dein Kanal: Thanks:");
    expect(body).not.toHaveProperty("reply_parent_message_id");
    await expect(instance.eventByMessageIdForTest("blocked-fixed-follow"))
      .resolves.toMatchObject({ blocked: 1, render: expect.stringContaining('"state":"done"') });
  });

  it("fails unsafe fixed replies, caps safe replies, and stores rejected send reasons", async () => {
    for (const [messageId, text, response, expectedState, expectedError, maxChars] of [
      ["unsafe-chat-command", "  \u200b!commands add foo", { data: [{ is_sent: true }] }, "failed", "reply_unavailable", 200],
      ["unsafe-chat-url", "open https://unsafe.test", { data: [{ is_sent: true }] }, "failed", "reply_unavailable", 200],
      ["chat-rate-limited", "Short reply", {}, "failed", "http_429", 12],
      ["chat-max-chars", "A sufficiently long reply", { data: [{ is_sent: true }] }, "done", "", 12]
    ] as const) {
      const channelId = syntheticChannelId();
      const stub = trackedChannelStub(channelId);
      const instance = stub as unknown as ChannelTestStub;
      await instance.activate(channelId);
      await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
        expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
      await instance.setUserAccessTokenForTest("fixture-user-token");
      await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
      const ruleId = await setFallbackActions(instance, "channel.chat.message", [
        { type: "chat_reply", mode: "fixed", text: "{message}", max_chars: maxChars }
      ]);
      await instance.setFetchFixturesForTest([{ status: messageId === "chat-rate-limited" ? 429 : 200, body: response }]);
      const now = Date.now();
      expect(await instance.ingest("channel.chat.message", "1", messageId, now,
        fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-fixture", message: text }),
        { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
      await runDurableObjectAlarm(stub);
      await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(messageId))
        .toMatchObject({ fx_pending: 0 }));
      const row = await instance.eventByMessageIdForTest(messageId);
      const render = JSON.parse(String(row?.render)) as { fx: Array<Record<string, unknown>> };
      expect(render.fx[0]?.state).toBe(expectedState);
      if (expectedError === "http_429") expect(render.fx[0]).toMatchObject({ drop_reason: "http_429" });
      else if (expectedError) expect(render.fx[0]).toMatchObject({ error: expectedError });
      if (expectedError === "http_429") {
        const detail = await instance.fetch(new Request(`https://channel.internal/events/${String(row?.seq)}`));
        expect((await detail.json() as { actions: Array<{ http_status: number | null }> }).actions[0]?.http_status).toBe(429);
      }
      expect(row?.fx_pending).toBe(0);
      if (messageId === "chat-rate-limited") expect(JSON.parse((await instance.fetchCallsForTest())[0]!.body).message).toBe("Short reply");
      if (messageId === "chat-max-chars") expect(JSON.parse((await instance.fetchCallsForTest())[0]!.body).message).toBe("A sufficient");
    }
  });

  it("arms loop protection during an in-flight send and after an unknown send", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    await instance.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    const ruleId = await setFallbackActions(instance, "channel.chat.message", [
      { type: "chat_reply", mode: "fixed", text: "Thanks {name}", reply_to_trigger: true }
    ]);
    await instance.setFetchFixturesForTest([{ delayMs: 100, body: { data: [{ is_sent: true }] } }]);
    const now = Date.now();
    await instance.ingest("channel.chat.message", "1", "chat-loop-source", now,
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-fixture" }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    const alarm = runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.fetchCallsForTest()).toHaveLength(1));
    await expect(instance.ingest("channel.chat.message", "1", "chat-loop-own-message", Date.now(),
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: channelId }))).resolves.toBe("silent");
    await alarm;
    expect(await instance.eventByMessageIdForTest("chat-loop-own-message")).toBeNull();

    await instance.setFetchFixturesForTest([{ error: "fixture_timeout" }]);
    const nextNow = Date.now() + 5_000;
    await instance.ingest("channel.chat.message", "1", "chat-loop-unknown", nextNow,
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-next" }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("chat-loop-unknown"))
      .toMatchObject({ fx_pending: 0 }));
    expect(await instance.eventByMessageIdForTest("chat-loop-unknown")).toMatchObject({ fx_pending: 0,
      render: expect.stringContaining('"state":"unknown"') });
    await expect(instance.ingest("channel.chat.message", "1", "chat-loop-after-unknown", Date.now(),
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: channelId }))).resolves.toBe("silent");
  });

  it("fails chat actions on missing credentials or token refresh errors", async () => {
    const missingId = syntheticChannelId();
    const missingStub = trackedChannelStub(missingId);
    const missing = missingStub as unknown as ChannelTestStub;
    await missing.activate(missingId);
    await missing.storeUserToken(missingId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["user:write:chat", "user:bot"] }, testActor);
    await missing.setUserAccessTokenForTest("fixture-user-token");
    await missing.setUserValidatedAtForTest(Date.now() + 60 * 60_000);
    await missing.setActionEnvironmentForTest({ TWITCH_CLIENT_ID: null });
    await runTestFx(missingStub as unknown as Parameters<typeof openSocket>[0], missing, "channel.chat.message", "1",
      "chat-no-client", fixtureFor("channel.chat.message", { broadcasterId: missingId }),
      [{ type: "chat_reply", mode: "fixed", text: "hello" }]);
    await expect(missing.eventByMessageIdForTest("chat-no-client"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining("chat_unconfigured") });

    const refreshId = syntheticChannelId();
    const refreshStub = trackedChannelStub(refreshId);
    const refresh = refreshStub as unknown as ChannelTestStub;
    await refresh.activate(refreshId);
    await refresh.suppressAlarmsForTest(true);
    await refresh.storeUserToken(refreshId, { accessToken: "fixture-user-token", refreshToken: "fixture-refresh-token",
      expiresAt: Date.now() - 1, scopes: ["user:write:chat", "user:bot"] }, testActor);
    const refreshRule = await setFallbackActions(refresh, "channel.chat.message", [
      { type: "chat_reply", mode: "fixed", text: "hello" }
    ]);
    await refresh.setFetchFixturesForTest([
      { path: "/oauth2/token", error: "token_refresh_failed" },
      { path: "/oauth2/token", error: "token_refresh_failed" }
    ]);
    const now = Date.now();
    await refresh.ingest("channel.chat.message", "1", "chat-refresh-failed", now,
      fixtureFor("channel.chat.message", { broadcasterId: refreshId }),
      { isTest: true, runFx: true, forceRuleId: refreshRule });
    await refresh.suppressAlarmsForTest(false);
    await refresh.scheduleAlarmForTest(Date.now() + 60_000);
    await runDurableObjectAlarm(refreshStub);
    await vi.waitFor(async () => expect(await refresh.eventByMessageIdForTest("chat-refresh-failed"))
      .toMatchObject({ fx_pending: 0 }));
    await expect(refresh.eventByMessageIdForTest("chat-refresh-failed"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining("chat_auth_unavailable") });
    await expect(refresh.tokenRequestsForTest()).resolves.toBe(2);
    await expect(refresh.fetchCallsForTest()).resolves.toEqual([]);
  });

  it("does not retain outbound action requests when TEST_MODE is off", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    const target = await instance.addWebhookTarget("Production path fixture", "https://discord.com/api/webhooks/1/fake-token", testActor);
    expect(target.ok).toBe(true);
    const ruleId = await setFallbackActions(instance, "channel.follow", [
      { type: "webhook", target_id: target.targetId, template: "hello" }
    ]);
    await instance.cancelAndDrainAlarmForTest();
    await instance.drainBackgroundWorkForTest();
    const globalFetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", globalFetch);
    await instance.setFetchFixturesForTest([{ body: { fixture: "must not be used" } }]);
    await instance.setActionEnvironmentForTest({ TEST_MODE: "0" });
    await instance.ingest("channel.follow", "2", "outbound-production-path", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: ruleId });

    await instance.runFxForTest();

    expect(globalFetch).toHaveBeenCalledOnce();
    await expect(instance.fetchCallsForTest()).resolves.toEqual([]);
  });

  it("preserves configured links in Discord webhook templates", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const target = await instance.addWebhookTarget("Configured link fixture", "https://discord.com/api/webhooks/1/fake-token", testActor);
    expect(target.ok).toBe(true);
    const ruleId = await setFallbackActions(instance, "channel.follow", [
      { type: "webhook", target_id: target.targetId, template: "Thanks {name}: https://twitch.tv/fixture_channel" }
    ]);
    await instance.setFetchFixturesForTest([{ body: {} }]);
    await instance.ingest("channel.follow", "2", "discord-template-static-link", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: ruleId });

    await instance.runFxForTest();

    await expect(instance.eventByMessageIdForTest("discord-template-static-link"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"done"') });
    const payload = JSON.parse((await instance.fetchCallsForTest())[0]!.body) as {
      content: string; allowed_mentions: { parse: string[] }
    };
    expect(payload.content).toContain("https://twitch.tv/fixture_channel");
    expect(payload.allowed_mentions).toEqual({ parse: [] });
  });

  it("does not let an active alarm deadline throttle a concurrent API lookup", async () => {
    const channelId = syntheticTwitchId();
    const actorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.deleteAlarmForTest();
    await instance.suppressPendingEvalAlarmForTest(true);
    await createRule(instance, { eventType: "channel.raid", name: "Alarm scoped category lookup",
      conditions: [{ field: "ctx.same_game", op: "eq", value: true }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([
      { path: "/helix/channels", delayMs: 10_000,
        body: { data: [{ broadcaster_id: channelId, game_id: "alarm-game", game_name: "Alarm Game" },
          { broadcaster_id: actorId, game_id: "alarm-game", game_name: "Alarm Game" }] } },
      { path: "/helix/users", body: { data: [{ id: "1234", login: "concurrent_viewer", display_name: "Concurrent Viewer" }] } }
    ]);
    await instance.ingest("channel.raid", "1", "scoped-alarm-request", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId }));
    await instance.deleteAlarmForTest();
    vi.useFakeTimers();
    await instance.deferFetchRequestForTest("/helix/channels");
    const alarm = instance.runAlarmForTest(8_000);
    let alarmSettled = false;
    void alarm.then(() => { alarmSettled = true; }, () => { alarmSettled = true; });
    await instance.waitForFetchRequestForTest();
    const joinedAlarm = instance.runAlarmForTest(8_000);
    vi.setSystemTime(new Date(Date.now() + 8_001));
    await Promise.resolve();
    expect(alarmSettled).toBe(false);
    await expect(instance.getUserByLogin("concurrent_viewer"))
      .resolves.toMatchObject({ id: "1234", login: "concurrent_viewer" });
    expect(alarmSettled).toBe(false);

    await instance.cancelAndDrainAlarmForTest();
    await Promise.all([alarm, joinedAlarm]);
  });

  it("joins a running manual alarm so cancellation drains its work", async () => {
    const channelId = syntheticTwitchId();
    const actorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.deleteAlarmForTest();
    await instance.suppressPendingEvalAlarmForTest(true);
    await createRule(instance, { eventType: "channel.raid", name: "Serialized alarm lookup",
      conditions: [{ field: "ctx.same_game", op: "eq", value: true }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.setFetchFixturesForTest([{ path: "/helix/channels", body: { data: [
      { broadcaster_id: channelId, game_id: "alarm-game", game_name: "Alarm Game" },
      { broadcaster_id: actorId, game_id: "alarm-game", game_name: "Alarm Game" }
    ] } }]);
    await instance.ingest("channel.raid", "1", "serialized-alarm-request", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId }));
    await instance.deleteAlarmForTest();
    await instance.deferFetchRequestForTest("/helix/channels");
    const first = instance.runAlarmForTest(8_000);
    let second = Promise.resolve();
    try {
      await instance.waitForFetchRequestForTest();
      second = instance.runAlarmForTest(8_000);
      await instance.cancelAndDrainAlarmForTest();
      await expect(instance.fetchRequestAbortedForTest()).resolves.toBe(true);
      await Promise.all([first, second]);
    } finally {
      await instance.resumeFetchRequestForTest();
      await instance.cancelAndDrainAlarmForTest();
      await Promise.all([first, second]);
    }
  });

  it("keeps an API token fetch independent while an alarm token fetch is deadline scoped", async () => {
    const channelId = syntheticTwitchId();
    const actorId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.deleteAlarmForTest();
    await instance.suppressPendingEvalAlarmForTest(true);
    await createRule(instance, { eventType: "channel.raid", name: "Alarm token scope",
      conditions: [{ field: "ctx.category_id", op: "eq", value: "alarm-token-category" }],
      actions: [{ type: "ignore", count_as: null }] });
    await instance.clearAppTokenForTest();
    await instance.setFetchFixturesForTest([{ path: "/oauth2/token", delayMs: 10_000,
      body: { access_token: "alarm-token", expires_in: 3600 } }]);
    await instance.ingest("channel.raid", "1", "alarm-token-scope", Date.now(),
      { ...fixtureFor("channel.raid", { broadcasterId: channelId, actorId }), id: "alarm-token-scope" });
    await instance.deleteAlarmForTest();
    const alarm = instance.runAlarmForTest(200);
    await vi.waitFor(async () => expect(await instance.tokenRequestsForTest()).toBe(1));

    await expect(instance.getAppAccessToken()).resolves.toBe("fixture-app-access-token");
    expect(await instance.tokenRequestsForTest()).toBe(2);
    await alarm;
    await expect(instance.eventByMessageIdForTest("alarm-token-scope"))
      .resolves.toMatchObject({ status: "pending_eval" });
  });

  it("sends webhooks after persisting running state and stores only the allowed host", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    const target = await instance.addWebhookTarget("Fixture", "https://discord.com/api/webhooks/1/fake-token", testActor);
    expect(target.ok).toBe(true);
    const ruleId = await setFallbackActions(instance, "channel.follow", [
      { type: "webhook", target_id: target.targetId, template: "{event} auf {channel}" }
    ]);
    await instance.setFetchFixturesForTest([{ status: 200, body: {}, delayMs: 2_300 }]);
    const now = Date.now();
    await instance.ingest("channel.follow", "2", "webhook-action-running", now,
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-fixture" }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    const alarm = runDurableObjectAlarm(stub);
    await vi.waitFor(async () => {
      const row = await instance.eventByMessageIdForTest("webhook-action-running");
      expect(row?.plan).toContain('"state":"running"');
      expect(await instance.fetchCallsForTest()).toHaveLength(1);
    });
    await alarm;
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("webhook-action-running"))
      .toMatchObject({ fx_pending: 0 }), { timeout: 4_000 });

    const calls = await instance.fetchCallsForTest();
    expect(calls[0]?.url).toBe("https://discord.com/api/webhooks/1/fake-token");
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ content: "folgt jetzt auf Dein Kanal",
      allowed_mentions: { parse: [] } });
    const row = await instance.eventByMessageIdForTest("webhook-action-running");
    const render = JSON.parse(String(row?.render)) as { fx: Array<Record<string, unknown>> };
    expect(render.fx[0]).toMatchObject({ i: 0, type: "webhook", state: "done", host: "discord.com" });
    expect(render.fx[0]?.at).toEqual(expect.any(Number));
    expect(String(row?.render)).not.toContain("fake-token");
    const detail = await instance.fetch(new Request(`https://channel.internal/events/${String(row?.seq)}`));
    expect((await detail.json() as { actions: Array<{ http_status: number | null }> }).actions[0]?.http_status).toBe(200);
    expect(await instance.listWebhookTargets()).toEqual([{ target_id: target.targetId, name: "Fixture", host: "discord.com" }]);
  });

  it("fails webhooks for rate limits, unsafe viewer text, and tampered stored URLs without retrying", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    const target = await instance.addWebhookTarget("Fixture", "https://discord.com/api/webhooks/2/fake-token", testActor);
    const ruleId = await setFallbackActions(instance, "channel.cheer", [
      { type: "webhook", target_id: target.targetId, template: "Thanks {name}: {message}" }
    ]);
    await instance.setFetchFixturesForTest([{ status: 429, body: {} }]);
    const cheer = fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: "viewer-fixture", message: "hello" });
    const now = Date.now();
    await instance.ingest("channel.cheer", "1", "webhook-rate-limit", now, cheer,
      { isTest: true, runFx: true, forceRuleId: ruleId });
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("webhook-rate-limit"))
      .toMatchObject({ fx_pending: 0 }));
    await expect(instance.eventByMessageIdForTest("webhook-rate-limit"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"failed"') });
    expect(await instance.fetchCallsForTest()).toHaveLength(1);

    const blockedId = syntheticChannelId();
    const blockedStub = trackedChannelStub(blockedId);
    const blocked = blockedStub as unknown as ChannelTestStub;
    await blocked.activate(blockedId);
    await blocked.setUserAccessTokenForTest("fixture-user-token");
    const blockedTarget = await blocked.addWebhookTarget("Fixture", "https://discord.com/api/webhooks/3/fake-token", testActor);
    const blockedRule = await setFallbackActions(blocked, "channel.cheer", [
      { type: "webhook", target_id: blockedTarget.targetId, template: "Thanks {name}: {message}" }
    ]);
    await blocked.setBlockTermsForTest(["Mara"]);
    await blocked.setFetchFixturesForTest([{ status: 200, body: {} }]);
    const blockedEvent = fixtureFor("channel.cheer", { broadcasterId: blockedId, actorId: "viewer-fixture", message: "private text" });
    await blocked.ingest("channel.cheer", "1", "webhook-blocked-viewer", Date.now(), blockedEvent,
      { isTest: true, runFx: true, forceRuleId: blockedRule });
    await runDurableObjectAlarm(blockedStub);
    await vi.waitFor(async () => expect(await blocked.eventByMessageIdForTest("webhook-blocked-viewer"))
      .toMatchObject({ fx_pending: 0 }));
    expect(JSON.parse((await blocked.fetchCallsForTest())[0]!.body).content).toBe("Thanks:");

    const tamperedId = syntheticChannelId();
    const tamperedStub = trackedChannelStub(tamperedId);
    const tampered = tamperedStub as unknown as ChannelTestStub;
    await tampered.activate(tamperedId);
    await tampered.setUserAccessTokenForTest("fixture-user-token");
    await tampered.setWebhookTargetFixtureForTest("tampered", "https://discord.com.evil.test/api/webhooks/4/bad-token");
    const tamperedRule = await setFallbackActions(tampered, "channel.follow", [
      { type: "webhook", target_id: "tampered", template: "Hello {event}" }
    ]);
    await tampered.ingest("channel.follow", "2", "webhook-tampered-url", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: tamperedId }), { isTest: true, runFx: true, forceRuleId: tamperedRule });
    await runDurableObjectAlarm(tamperedStub);
    await vi.waitFor(async () => expect(await tampered.eventByMessageIdForTest("webhook-tampered-url"))
      .toMatchObject({ fx_pending: 0 }));
    await expect(tampered.eventByMessageIdForTest("webhook-tampered-url"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining("webhook_target_unavailable") });
    expect(await tampered.fetchCallsForTest()).toHaveLength(0);
  });

  it("rejects referenced and unconfigured webhook targets and atomically admits at most twenty", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: null });
    await expect(instance.addWebhookTarget("Missing key", "https://discord.com/api/webhooks/5/token", testActor))
      .resolves.toMatchObject({ ok: false, error: "token_encryption_not_configured" });
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
    const targets = await Promise.all(Array.from({ length: 24 }, (_, index) => instance.addWebhookTarget(
      `Target ${index}`, `https://discord.com/api/webhooks/${index + 1}/fake-token`, testActor)));
    expect(targets.filter((result) => result.ok)).toHaveLength(20);
    const listed = await instance.listWebhookTargets();
    expect(listed).toHaveLength(20);
    expect(new Set(listed.map((target) => target.target_id)).size).toBe(20);
    const targetId = listed[0]!.target_id;
    await instance.setLegacyRuleActionsForTest(await fallbackRuleId(instance, "channel.follow"), [
      { type: "webhook", target_id: targetId, template: "{event}" }
    ]);
    await expect(instance.deleteWebhookTarget(targetId, testActor)).resolves.toMatchObject({ ok: false, error: "webhook_target_in_use" });
  });

  it("resolves amount counters for cheers, bits, gifts, and raids at the DO boundary", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const cases = [
      { type: "channel.cheer", version: "1", name: "cheer_amount", amount: 100 },
      { type: "channel.bits.use", version: "1", name: "bits_amount", amount: 100 },
      { type: "channel.subscription.gift", version: "1", name: "gift_amount", amount: 5 },
      { type: "channel.raid", version: "1", name: "raid_amount", amount: 5 }
    ] as const;
    for (const item of cases) {
      await runTestFx(stub as unknown as Parameters<typeof openSocket>[0], instance, item.type, item.version,
        `amount-${item.name}`, { ...fixtureFor(item.type, { broadcasterId: channelId, actorId: "viewer-fixture" }),
          ...(item.type === "channel.subscription.gift" ? { total: 5 } : {}) },
        [{ type: "counter", counter: item.name, delta: "{amount}" }]);
      await expect(instance.listCounters()).resolves.toContainEqual({
        name: item.name, label: item.name, value: item.amount, goal: null
      });
    }
  });

  it("keeps counter state and fx state atomic, simulates skipped tests, and displays side effects", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);

    const skippedRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "skipped_counter", delta: 1 }
    ]);
    expect(await instance.ingest("channel.follow", "2", "counter-simulated", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, forceRuleId: skippedRule })).toBe("accepted");
    await expect(instance.eventByMessageIdForTest("counter-simulated")).resolves.toMatchObject({
      fx_pending: 0, plan: expect.stringContaining('"state":"skipped"'),
      render: expect.stringContaining('"simulated":true')
    });
    expect(await instance.listCounters()).toEqual([]);

    const negativeRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "below_goal", delta: -2 }
    ]);
    expect(await instance.ingest("channel.follow", "2", "counter-negative", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: negativeRule })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.listCounters()).toContainEqual({
      name: "below_goal", label: "below_goal", value: -2, goal: null
    }));

    await setFallbackActions(instance, "channel.follow", [{ type: "ignore", count_as: "ignored_events" }]);
    await runTestFx(stub as unknown as Parameters<typeof openSocket>[0], instance, "channel.follow", "2",
      "counter-ignore-count", fixtureFor("channel.follow", { broadcasterId: channelId }),
      [{ type: "ignore", count_as: "ignored_events" }]);
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: "ignored_events", label: "ignored_events", value: 1, goal: null
    });

    const failedRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "rolled_back", delta: 1 }
    ]);
    await instance.setThrowCounterActionAfterValueForTest();
    expect(await instance.ingest("channel.follow", "2", "counter-rollback", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: failedRule })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("counter-rollback"))
      .toMatchObject({ fx_pending: 0, render: expect.stringContaining('"error":"fx_exception"') }));
    expect(await instance.listCounters()).not.toContainEqual(expect.objectContaining({ name: "rolled_back" }));

    await instance.setCounterValueForTest("overflow_counter", Number.MAX_SAFE_INTEGER);
    const overflowRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "overflow_counter", delta: 1 }
    ]);
    expect(await instance.ingest("channel.follow", "2", "counter-overflow", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: overflowRule })).toBe("accepted");
    await instance.runFxForTest();
    await expect(instance.eventByMessageIdForTest("counter-overflow"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"error":"counter_overflow"') });
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: "overflow_counter", label: "overflow_counter", value: Number.MAX_SAFE_INTEGER, goal: null
    });
  });

  it("pushes goal updates only to sockets subscribed to that counter", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.updateCounter("one", { label: "One", goal: 2 }, testActor);
    await instance.updateCounter("two", { label: "Two", goal: 3 }, testActor);
    const oneSocket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "goal", "one");
    const twoSocket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "goal", "two");
    const oneMessages: Array<Record<string, unknown>> = [];
    const twoMessages: Array<Record<string, unknown>> = [];
    oneSocket.addEventListener("message", (message) => { oneMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    twoSocket.addEventListener("message", (message) => { twoMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    oneSocket.send(JSON.stringify({ t: "hello", v: 1 }));
    twoSocket.send(JSON.stringify({ t: "hello", v: 1 }));
    await vi.waitFor(() => {
      expect(oneMessages).toContainEqual(expect.objectContaining({ t: "counter", name: "one", value: 0 }));
      expect(twoMessages).toContainEqual(expect.objectContaining({ t: "counter", name: "two", value: 0 }));
    });
    await instance.updateCounter("one", { label: "One", goal: 2 }, testActor);
    await vi.waitFor(() => expect(oneMessages).toHaveLength(2));
    expect(twoMessages).toHaveLength(1);
    oneSocket.close();
    twoSocket.close();
  });

  it("fails OBS without an owner and waits for an explicit failed acknowledgement before continuing", async () => {
    const unavailableId = syntheticChannelId();
    const unavailableStub = trackedChannelStub(unavailableId);
    const unavailable = unavailableStub as unknown as ChannelTestStub;
    await unavailable.activate(unavailableId);
    await runTestFx(unavailableStub as unknown as Parameters<typeof openSocket>[0], unavailable, "channel.raid", "1",
      "obs-no-owner", fixtureFor("channel.raid", { broadcasterId: unavailableId }),
      [{ type: "obs_scene", scene: "Starting" }]);
    await expect(unavailable.eventByMessageIdForTest("obs-no-owner"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"error":"overlay_unavailable"') });

    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const owner = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    owner.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    owner.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const ruleId = await setFallbackActions(instance, "channel.raid", [
      { type: "obs_scene", scene: "Starting" }, { type: "counter", counter: "after_obs", delta: 1 }
    ]);
    await instance.ingest("channel.raid", "1", "obs-failed-ack", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId }), { isTest: true, runFx: true, forceRuleId: ruleId });
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "obs")).toBe(true));
    const action = messages.find((message) => message.t === "obs")!;
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("obs-failed-ack"))
      .toMatchObject({ plan: expect.stringContaining('"state":"running"') }));
    expect(await instance.listCounters()).toEqual([]);
    await fireAlarmsNatively(stub);
    owner.send(JSON.stringify({ t: "fx_result", id: action.id, ok: false, error: "scene_missing" }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("obs-failed-ack"))
      .toMatchObject({ fx_pending: 0, render: expect.stringContaining('"error":"scene_missing"') }));
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: "after_obs", label: "after_obs", value: 1, goal: null
    });
    owner.close();
  });

  it("ignores OBS acknowledgements from non-owners and turns late running actions unknown without resending", async () => {
    const start = Date.now();
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const formerOwner = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    formerOwner.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const owner = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    owner.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    owner.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(start));
    const ruleId = await setFallbackActions(instance, "channel.raid", [
      { type: "obs_scene", scene: "Starting" }, { type: "counter", counter: "after_timeout", delta: 1 }
    ]);
    await instance.ingest("channel.raid", "1", "obs-late-ack", start, fixtureFor("channel.raid", {
      broadcasterId: channelId
    }), { isTest: true, runFx: true, forceRuleId: ruleId });
    await instance.runFxForTest();
    await vi.waitFor(() => expect(messages.filter((message) => message.t === "obs")).toHaveLength(1));
    const action = messages.find((message) => message.t === "obs")!;
    formerOwner.send(JSON.stringify({ t: "fx_result", id: action.id, ok: true }));
    owner.send(JSON.stringify({ t: "fx_result", id: "foreign-action", ok: true }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("obs-late-ack"))
      .toMatchObject({ plan: expect.stringContaining('"state":"running"') }));

    await instance.expireFxDeadlineForTest("obs-late-ack");
    owner.send(JSON.stringify({ t: "fx_result", id: action.id, ok: true }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("obs-late-ack"))
      .toMatchObject({ plan: expect.stringContaining('"state":"unknown"') }));
    owner.send(JSON.stringify({ t: "fx_result", id: action.id, ok: true }));
    await instance.runFxForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("obs-late-ack"))
      .toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"unknown"') }));
    await vi.waitFor(async () => expect(await instance.listCounters()).toContainEqual({
      name: "after_timeout", label: "after_timeout", value: 1, goal: null
    }));
    expect(messages.filter((message) => message.t === "obs")).toHaveLength(1);
    await expect(instance.eventByMessageIdForTest("obs-late-ack"))
      .resolves.toMatchObject({ render: expect.stringContaining('"state":"unknown"') });

    await instance.ingest("channel.raid", "1", "obs-alarm-timeout", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId }), { isTest: true, runFx: true, forceRuleId: ruleId });
    await instance.runFxForTest();
    await vi.waitFor(() => expect(messages.filter((message) => message.t === "obs")).toHaveLength(2));
    const timeoutAction = messages.filter((message) => message.t === "obs")[1]!;
    const timeoutRow = await instance.eventByMessageIdForTest("obs-alarm-timeout");
    await instance.runFxForTest(Number(timeoutRow?.fx_due_at) + 1);
    await expect(instance.eventByMessageIdForTest("obs-alarm-timeout"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"unknown"') });
    owner.send(JSON.stringify({ t: "fx_result", id: timeoutAction.id, ok: true }));
    await expect(instance.eventByMessageIdForTest("obs-alarm-timeout"))
      .resolves.toMatchObject({ render: expect.stringContaining('"state":"unknown"') });
    expect(messages.filter((message) => message.t === "obs")).toHaveLength(2);
    formerOwner.close();
    owner.close();
  });

  it("enforces the five-action alarm budget and fails throwing actions without an alarm loop", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    const actions = Array.from({ length: 6 }, (_value, index) => ({
      type: "counter", counter: `budget_${index}`, delta: 1
    }));
    const ruleId = await setFallbackActions(instance, "channel.follow", actions);
    expect(await instance.ingest("channel.follow", "2", "counter-budget-six", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await instance.runFxForTest();
    const firstPass = await instance.eventByMessageIdForTest("counter-budget-six");
    expect(firstPass?.fx_pending, JSON.stringify(firstPass)).toBe(1);
    expect(JSON.parse(String(firstPass?.plan)).actions.map((action: Record<string, unknown>) => action.state))
      .toEqual(["done", "done", "done", "done", "done", "pending"]);
    await instance.runFxForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("counter-budget-six"))
      .toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"done"') }));

    const throwRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "throw_once", delta: 1 }
    ]);
    await instance.setThrowNextFxActionForTest();
    expect(await instance.ingest("channel.follow", "2", "throwing-fx-action", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: throwRule })).toBe("accepted");
    await instance.runFxForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("throwing-fx-action"))
      .toMatchObject({ fx_pending: 0, render: expect.stringContaining('"error":"fx_exception"') }));
    expect(await instance.listCounters()).not.toContainEqual(expect.objectContaining({ name: "throw_once" }));
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    await runDurableObjectAlarm(stub);
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm === null || nextAlarm > Date.now()).toBe(true);
  });

  it("recovers persisted running chat and webhook actions as unknown without resending", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    const target = await instance.addWebhookTarget("Recovery fixture", "https://discord.com/api/webhooks/6/fake-token", testActor);
    expect(target.ok).toBe(true);
    const cases = [
      { messageId: "recovered-chat", actions: [{ type: "chat_reply", mode: "fixed", text: "hello" }] },
      { messageId: "recovered-webhook", actions: [{ type: "webhook", target_id: target.targetId, template: "hello" }] }
    ] as const;
    for (const item of cases) {
      const ruleId = await setFallbackActions(instance, "channel.follow", [...item.actions]);
      expect(await instance.ingest("channel.follow", "2", item.messageId, Date.now(),
        fixtureFor("channel.follow", { broadcasterId: channelId }),
        { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
      await instance.markFxActionRunningForTest(item.messageId, 0);
      await instance.runFxForTest();
      await expect(instance.eventByMessageIdForTest(item.messageId))
        .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"unknown"') });
    }
    expect(await instance.fetchCallsForTest()).toEqual([]);
  });

  it("runs fx work after alert failure and continues side effects after an alert has expired", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const overlayMessages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { overlayMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const failedAlertRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "alert_failure_side_effect", delta: 1 },
      { type: "alert", alert_id: 1 }
    ]);
    await instance.setThrowNextFxActionForTest();
    expect(await instance.ingest("channel.follow", "2", "alert-fx-failure", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: failedAlertRule })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("alert-fx-failure"))
      .toMatchObject({ render: expect.stringContaining('"error":"fx_exception"') }));
    await vi.waitFor(() => expect(overlayMessages.some((message) => message.t === "alert")).toBe(true));

    const expiredRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "expired_side_effect", delta: 1 }
    ]);
    expect(await instance.ingest("channel.follow", "2", "expired-fx-side-effect", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: expiredRule })).toBe("accepted");
    await instance.setEventStatusForTest("expired-fx-side-effect", "expired");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("expired-fx-side-effect"))
      .toMatchObject({ status: "expired", fx_pending: 0 }));
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: "expired_side_effect", label: "expired_side_effect", value: 1, goal: null
    });

    const failedRule = await setFallbackActions(instance, "channel.follow", [
      { type: "counter", counter: "failed_side_effect", delta: 1 }
    ]);
    expect(await instance.ingest("channel.follow", "2", "failed-fx-side-effect", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { isTest: true, runFx: true, forceRuleId: failedRule })).toBe("accepted");
    await instance.setEventStatusForTest("failed-fx-side-effect", "failed");
    await instance.runFxForTest();
    await expect(instance.eventByMessageIdForTest("failed-fx-side-effect"))
      .resolves.toMatchObject({ status: "failed", fx_pending: 0 });
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: "failed_side_effect", label: "failed_side_effect", value: 1, goal: null
    });
    overlay.close();
  });

  it("skips Claude and Google TTS when the selected composition has no main text layer", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{
      id: number; record_id: string; revision: number; name: string; doc: Record<string, unknown>
    }> };
    const selected = alerts.alerts.find((row) => {
      const ai = row.doc.ai as Record<string, unknown> | undefined;
      return ai?.enabled === true;
    })!;
    const doc = structuredClone(selected.doc);
    doc.layers = (doc.layers as Array<Record<string, unknown>>).filter((layer) =>
      !(layer.type === "text" && layer.role === "main"));
    (doc.ai as Record<string, unknown>).enabled = true;
    (doc.tts as Record<string, unknown>).enabled = true;
    const update = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
        expected_record_id: selected.record_id })
    }));
    expect(update.status, await update.clone().text()).toBe(200);
    const ruleId = await setFallbackActions(instance, "channel.raid", [{ type: "alert", alert_id: selected.id }]);
    await instance.setActionEnvironmentForTest({ CF_ACCOUNT_ID: "fixture-account", AI_GATEWAY_ID: "fixture-gateway",
      AI_GATEWAY_TOKEN: "fixture-gateway-token", ANTHROPIC_API_KEY: "fixture-anthropic-key",
      GOOGLE_TTS_API_KEY: "fixture-google-key" });
    await instance.ingest("channel.raid", "1", "no-main-layer-alert", Date.now(),
      fixtureFor("channel.raid", { broadcasterId: channelId, actorId: "viewer-fixture" }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    expect(await instance.fetchCallsForTest()).toEqual([]);
    const row = await instance.eventByMessageIdForTest("no-main-layer-alert");
    expect(row?.render).not.toContain('"type":"tts"');
    overlay.close();
  });

  it("applies the rule TTS viewer-text override while building the alert scene", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{
      id: number; record_id: string; revision: number; name: string; doc: Record<string, unknown>
    }> };
    const selected = alerts.alerts.find((row) => {
      const tts = row.doc.tts as Record<string, unknown> | undefined;
      return tts?.enabled === true;
    })!;
    const doc = structuredClone(selected.doc);
    (doc.ai as Record<string, unknown>).enabled = false;
    (doc.tts as Record<string, unknown>).enabled = true;
    (doc.tts as Record<string, unknown>).read_user_text = true;
    const mainLayer = (doc.layers as Array<Record<string, unknown>>)
      .find((layer) => layer.type === "text" && layer.role === "main");
    expect(mainLayer).toBeDefined();
    mainLayer!.text = "{name}: {message}";
    const updatedAlert = await instance.fetch(new Request(`https://channel.internal/alerts/${selected.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: selected.name, doc, expected_revision: selected.revision,
        expected_record_id: selected.record_id })
    }));
    expect(updatedAlert.status, await updatedAlert.clone().text()).toBe(200);

    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; record_id: string; revision: number; is_fallback: boolean }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    const updatedRule = await instance.fetch(new Request(`https://channel.internal/rules/${fallback.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "TTS override", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: selected.id }] }], tts_user_text: false,
        expected_revision: fallback.revision, expected_record_id: fallback.record_id })
    }));
    expect(updatedRule.status, await updatedRule.clone().text()).toBe(200);
    await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
    await instance.setFetchFixturesForTest([{ body: { audioContent: btoa("fixture-mp3") } }]);
    await instance.ingest("channel.subscription.message", "1", "tts-user-override", Date.now(),
      fixtureFor("channel.subscription.message", { broadcasterId: channelId, actorId: "viewer-fixture",
        message: "private viewer text" }), { isTest: true, runFx: true, forceRuleId: fallback.id });
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const call = (await instance.fetchCallsForTest())[0]!;
    const speech = JSON.parse(call.body) as { input: { text: string } };
    expect(call.url).toBe("https://texttospeech.googleapis.com/v1/text:synthesize");
    expect(speech.input.text).toContain("Mara:");
    expect(speech.input.text).not.toContain("private viewer text");
    expect(await instance.eventByMessageIdForTest("tts-user-override"))
      .toMatchObject({ plan: expect.stringContaining('"tts_user_text":false') });
    overlay.close();
  });

  it("never synthesizes speech for a neutral blocked alert", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number; doc: Record<string, unknown> }> };
    const selected = alerts.alerts.find((row) => (row.doc.tts as Record<string, unknown>).enabled === true)!;
    const ruleId = await setFallbackActions(instance, "channel.follow", [{ type: "alert", alert_id: selected.id }]);
    await instance.setBlockTermsForTest(["Mara"]);
    await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
    expect(await instance.ingest("channel.follow", "2", "neutral-no-speech", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-fixture" }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await runDurableObjectAlarm(stub);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    expect(await instance.fetchCallsForTest()).toEqual([]);
    await expect(instance.eventByMessageIdForTest("neutral-no-speech")).resolves.toMatchObject({ blocked: 1 });
    overlay.close();
  });

  it("renders named unsupported Cheer fallbacks normally and anonymous ones neutrally", async () => {
    const channelId = syntheticChannelId();
    const actorId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example",
      CF_ACCOUNT_ID: "fixture-account", AI_GATEWAY_ID: "fixture-gateway", AI_GATEWAY_TOKEN: "fixture-gateway-token",
      ANTHROPIC_API_KEY: "fixture-anthropic-key", GOOGLE_TTS_API_KEY: "fixture-google-key",
      TWITCH_CLIENT_ID: "fixture-client", TWITCH_CLIENT_SECRET: "fixture-client-secret"
    });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number; record_id: string; revision: number;
      name: string; doc: Record<string, unknown> }> };
    const alert = alerts.alerts.find((row) => row.id === 1)!;
    const doc = structuredClone(alert.doc);
    (doc.ai as Record<string, unknown>).enabled = true;
    (doc.tts as Record<string, unknown>).enabled = true;
    (doc.tts as Record<string, unknown>).read_user_text = false;
    const main = (doc.layers as Array<Record<string, unknown>>).find((layer) =>
      layer.type === "text" && layer.role === "main");
    expect(main).toBeDefined();
    main!.text = "{name}: {bits} bits";
    const alertUpdate = await instance.fetch(new Request(`https://channel.internal/alerts/${alert.id}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: alert.name, doc, expected_revision: alert.revision,
        expected_record_id: alert.record_id })
    }));
    expect(alertUpdate.status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "channel.cheer", name: "Unsupported Cheer fallback", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: alert.id, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);
    const namedId = "unsupported-named-cheer";
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
        body: { reason: "unsupported_type", fallback: "allowed" } },
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600, token_type: "bearer" } },
      { path: "/helix/users", body: { data: [{ id: actorId, login: "named_cheer", display_name: "Named Cheer",
        profile_image_url: "https://static-cdn.jtvnw.net/cheer.png" }] } },
      { path: "/v1/fixture-account/fixture-gateway/anthropic/v1/messages", body: { stop_reason: "end_turn",
        content: [{ type: "text", text: "Thanks, Named Cheer!" }] } },
      { body: { audioContent: btoa("fixture-audio") } }
    ]);
    await instance.ingest("channel.cheer", "1", namedId, Date.now(), {
      ...fixtureFor("channel.cheer", { broadcasterId: channelId, actorId }), user_name: "Named Cheer"
    });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(namedId)).toMatchObject({ status: "queued" });
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.deleteAlarmForTest();
    await instance.processQueuedAlertForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(namedId))
      .toMatchObject({ status: "playing", phase: "sent" }));
    const named = await instance.eventByMessageIdForTest(namedId);
    const namedRender = JSON.parse(String(named?.render)) as {
      scene: { state: string; layers: Array<{ type: string; text?: string }> };
      ai_origin: string; tts_text: string | null
    };
    expect(namedRender.scene.state).toBe("normal");
    expect(namedRender.scene.layers).toContainEqual(expect.objectContaining({ type: "avatar" }));
    expect(namedRender.scene.layers.some((layer) => layer.text?.includes("Thanks, Named Cheer!"))).toBe(true);
    expect(namedRender.ai_origin).toBe("claude");
    expect(namedRender.tts_text).toBe("Thanks, Named Cheer!");
    expect(await instance.fetchCallsForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: "https://gateway.ai.cloudflare.com/v1/fixture-account/fixture-gateway/anthropic/v1/messages" }),
      expect.objectContaining({ url: "https://texttospeech.googleapis.com/v1/text:synthesize" })
    ]));
    overlay.send(JSON.stringify({ t: "done", id: String(named?.seq), delivery_id: named?.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(namedId)).toMatchObject({ status: "done" }));
    overlay.close();

    const anonymousId = "unsupported-anonymous-cheer";
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 422,
        headers: { "content-type": "application/problem+json" }, body: { reason: "unsupported_type", fallback: "allowed" } }
    ]);
    await instance.ingest("channel.cheer", "1", anonymousId, Date.now(), {
      ...fixtureFor("channel.cheer", { broadcasterId: channelId }), is_anonymous: true,
      user_id: null, user_login: null, user_name: null
    });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(anonymousId))
      .toMatchObject({ status: "queued" }));
    expect(await instance.eventByMessageIdForTest(anonymousId)).toMatchObject({ status: "queued" });
    const anonymousOverlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    anonymousOverlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.deleteAlarmForTest();
    await instance.processQueuedAlertForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(anonymousId))
      .toMatchObject({ status: "playing", phase: "sent" }));
    const anonymous = await instance.eventByMessageIdForTest(anonymousId);
    const anonymousRender = JSON.parse(String(anonymous?.render)) as {
      scene: { state: string; layers: Array<{ type: string; text?: string }> }; ai_origin: string; tts_text: string | null
    };
    expect(anonymousRender.scene.state).toBe("neutral");
    expect(anonymousRender.scene.layers.some((layer) => layer.type === "avatar")).toBe(false);
    expect(JSON.stringify(anonymousRender.scene)).not.toContain("Named Cheer");
    expect(anonymousRender.ai_origin).toBe("neutral");
    expect(anonymousRender.tts_text).toBeNull();
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(1);
    anonymousOverlay.close();
  });

  it("sendet den Ersatz-Alert nach einem Abriss nicht noch einmal", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "channel.cheer", name: "Topfi reconnect fallback", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);
    const eventId = "topfi-fallback-reconnect-budget";
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
        body: { reason: "unsupported_type", fallback: "allowed" } },
      { path: "/helix/users", body: { data: [{ id: "1", login: "fixture_viewer", display_name: "Reconnect Viewer",
        profile_image_url: "https://static-cdn.jtvnw.net/reconnect.png" }] } }
    ]);
    await instance.ingest("channel.cheer", "1", eventId, Date.now(),
      { ...fixtureFor("channel.cheer", { broadcasterId: channelId }), user_name: "Reconnect Viewer" });
    await instance.processTopfiForTest();
    await instance.processTopfiForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({ status: "queued" });
    await fireAlarmsNatively(stub);
    const first = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const firstMessages: Array<Record<string, unknown>> = [];
    first.addEventListener("message", (message) => { firstMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    first.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await vi.waitFor(async () => expect(firstMessages.some((message) => message.t === "alert"),
      JSON.stringify(await instance.eventByMessageIdForTest(eventId))).toBe(true));
    const sent = await instance.eventByMessageIdForTest(eventId);
    expect(sent).toMatchObject({ status: "playing", phase: "sent", attempts: 1,
      delivery_id: firstMessages.find((message) => message.t === "alert")!.delivery_id });
    first.close();
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeNull());

    const second = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const secondMessages: Array<Record<string, unknown>> = [];
    second.addEventListener("message", (message) => { secondMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    second.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.processTopfiForTest();
    await instance.processQueuedAlertForTest();
    expect(await instance.eventByMessageIdForTest(eventId)).toEqual(sent);

    await instance.advanceDueTransitionsForTest(Number(sent?.deadline_at));
    await instance.processTopfiForTest();
    await instance.processQueuedAlertForTest();
    const expired = await instance.eventByMessageIdForTest(eventId);
    expect(expired).toMatchObject({ status: "expired", attempts: 1, phase: null, deadline_at: null });
    expect(JSON.parse(String(expired?.render))).toMatchObject({ reason: "stage_ack_timeout" });
    expect(secondMessages.filter((message) => message.t === "alert")).toEqual([]);
    expect((await instance.fetchCallsForTest()).filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("runs a counter action once, pushes its goal, and resets the value", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "goal", "subs");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });

    expect(await instance.updateCounter("subs", { label: "Subs", goal: 5 }, testActor)).toMatchObject({ ok: true,
      counter: { name: "subs", label: "Subs", value: 0, goal: 5 } });
    socket.send(JSON.stringify({ t: "hello", v: 1 }));
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({
      t: "counter", name: "subs", value: 0, goal: 5
    })));

    const createRule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.raid", name: "Counter action", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "counter", counter: "subs", delta: 1 }], choices: [], expected_revision: 0 })
    }));
    expect(createRule.status, await createRule.clone().text()).toBe(201);
    const rule = await createRule.json() as { id: number };
    expect(await instance.ingest("channel.raid", "1", "counter-action-event", Date.now(), {
      from_broadcaster_user_id: "fixture-raider", from_broadcaster_user_login: "fixture_raider",
      from_broadcaster_user_name: "Fixture Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true, runFx: true, forceRuleId: rule.id })).toBe("accepted");
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(async () => expect(await instance.listCounters()).toContainEqual({
      name: "subs", label: "Subs", value: 1, goal: 5
    }));
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({
      t: "counter", name: "subs", value: 1, goal: 5
    })));
    await expect(instance.eventByMessageIdForTest("counter-action-event")).resolves.toMatchObject({
      render: expect.stringContaining('"state":"done"')
    });
    expect(await instance.resetCounter("subs", testActor)).toMatchObject({ ok: true,
      counter: { name: "subs", label: "Subs", value: 0, goal: 5 } });
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({
      t: "counter", name: "subs", value: 0, goal: 5
    })));
    socket.close();
  });

  it("automatically increments missing counters with unique display labels", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    for (const [label, displayLabel] of [["First", "Subs"], ["Second", "Raids"], ["Third", "raids (automatisch)"]] as const) {
      const created = await instance.createCounter(label, testActor);
      expect(created.ok).toBe(true);
      expect(await instance.updateCounter(created.counter!.name, { label: displayLabel }, testActor)).toMatchObject({ ok: true });
    }
    const ruleId = await createFollowRule(instance, { name: "Automatic counter labels", conditions: [], actions: [
      { type: "counter", counter: "subs", delta: 1 }, { type: "counter", counter: "raids", delta: 2 }
    ] });

    expect(await instance.ingest("channel.follow", "2", "automatic-counter-labels", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: syntheticTwitchId() }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await instance.runFxForTest();

    await expect(instance.listCounters()).resolves.toContainEqual({
      name: "subs", label: "subs (automatisch)", value: 1, goal: null
    });
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: "raids", label: "raids (automatisch) 2", value: 2, goal: null
    });
  });

  it("skips a rule action for a deleted counter and records the reason", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.createCounter("Deleted counter", testActor);
    const counterName = created.counter!.name;
    const ruleId = await createFollowRule(instance, { name: "Deleted counter action", conditions: [],
      actions: [{ type: "ignore", count_as: null }] });
    expect(await instance.deleteCounter(counterName, testActor)).toEqual({ ok: true });
    await instance.setLegacyRuleActionsForTest(ruleId, [{ type: "counter", counter: counterName, delta: 1 }]);

    expect(await instance.ingest("channel.follow", "2", "deleted-counter-action", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: syntheticTwitchId() }),
      { isTest: true, runFx: true, forceRuleId: ruleId })).toBe("accepted");
    await instance.runFxForTest();

    await expect(instance.eventByMessageIdForTest("deleted-counter-action"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"error":"counter_deleted"') });
    const event = await instance.eventByMessageIdForTest("deleted-counter-action");
    expect(String(event?.plan)).toContain('"state":"skipped"');
    expect(await instance.listCounters()).not.toContainEqual(expect.objectContaining({ name: counterName }));
  });

  it("skips an already pending counter action when its name was deleted", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    const created = await instance.createCounter("Pending deleted counter", testActor);
    const counterName = created.counter!.name;
    const ruleId = await createFollowRule(instance, { name: "Pending deleted counter action", conditions: [],
      actions: [{ type: "counter", counter: counterName, delta: 1 }] });
    expect(await instance.ingest("channel.follow", "2", "pending-deleted-counter-action", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: syntheticTwitchId() })))
      .toBe("accepted");
    await expect(instance.eventByMessageIdForTest("pending-deleted-counter-action"))
      .resolves.toMatchObject({ rule_id: ruleId, fx_pending: 1 });

    await instance.simulateDeletedCounterWithPendingPlanForTest(counterName);
    await instance.runFxForTest();

    const event = await instance.eventByMessageIdForTest("pending-deleted-counter-action");
    expect(event).toMatchObject({ fx_pending: 0, render: expect.stringContaining('"error":"counter_deleted"') });
    expect(String(event?.plan)).toContain('"state":"skipped"');
    expect(await instance.listCounters()).not.toContainEqual(expect.objectContaining({ name: counterName }));
  });

  it("applies pending counter actions after rule reorder and replacement without plan metadata", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.suppressFxAlarmForTest(true);
    const created = await instance.createCounter("Stable counter", testActor);
    const action = { type: "counter", counter: created.counter!.name, delta: 1 };
    const otherRule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", name: "Other counter rule", enabled: false,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    expect(otherRule.status, await otherRule.clone().text()).toBe(201);
    const ruleId = await createFollowRule(instance, { name: "Original counter rule", conditions: [], actions: [action] });
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const rulesBody = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const originalRule = rulesBody.rules.find((item) => item.id === ruleId);
    if (!originalRule) throw new Error("original_counter_rule_not_found");
    expect(await instance.ingest("channel.follow", "2", "replaced-counter-rule", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: syntheticTwitchId() }))).toBe("accepted");
    const pending = await instance.eventByMessageIdForTest("replaced-counter-rule");
    expect(pending).toMatchObject({ rule_id: ruleId, fx_pending: 1 });
    const pendingPlan = JSON.parse(String(pending?.plan)) as Record<string, unknown>;
    expect(pendingPlan).not.toHaveProperty("rule_record_id");
    expect(pendingPlan).not.toHaveProperty("rule_revision");

    const reorderListResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=channel.follow"));
    const reorderList = await reorderListResponse.json() as { rules: Array<Record<string, unknown>> };
    const movableRules = reorderList.rules.filter((item) => item.is_fallback === false);
    const reorderedIds = movableRules.map((item) => item.id).reverse();
    const reordered = await instance.fetch(new Request("https://channel.internal/rules/reorder", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.follow", ids: reorderedIds,
        expected_revisions: Object.fromEntries(reorderList.rules.map((item) => [String(item.id), item.revision])),
        expected_record_ids: Object.fromEntries(reorderList.rules.map((item) => [String(item.id), item.record_id])) })
    }));
    expect(reordered.status, await reordered.clone().text()).toBe(200);
    const reorderedBody = await reordered.json() as { rules: Array<Record<string, unknown>> };
    const reorderedRule = reorderedBody.rules.find((item) => item.id === ruleId);
    if (!reorderedRule) throw new Error("reordered_counter_rule_not_found");

    const removed = await instance.fetch(new Request(`https://channel.internal/rules/${String(ruleId)}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: reorderedRule.revision, expected_record_id: reorderedRule.record_id })
    }));
    expect(removed.status).toBe(204);
    const replacementRuleId = await createFollowRule(instance, { name: "Replacement counter rule", conditions: [],
      actions: [action] });
    expect(replacementRuleId).toBe(ruleId);
    await instance.runFxForTest();

    await expect(instance.eventByMessageIdForTest("replaced-counter-rule"))
      .resolves.toMatchObject({ fx_pending: 0, render: expect.stringContaining('"state":"done"') });
    await expect(instance.listCounters()).resolves.toContainEqual({
      name: created.counter!.name, label: "Stable counter", value: 1, goal: null
    });
  });

  it("rejects deleted counter names in rule create and update actions", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const created = await instance.createCounter("Reserved counter", testActor);
    const counterName = created.counter!.name;
    expect(await instance.deleteCounter(counterName, testActor)).toEqual({ ok: true });

    const ruleBody = (actions: unknown[], choices: unknown[] = []) => ({ event_type: "channel.follow",
      name: "Deleted counter reference", enabled: true, priority: 0, conditions: { v: 1, all: [] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: actions, choices });
    const createRule = (actions: unknown[], choices: unknown[] = []) => instance.fetch(new Request(
      "https://channel.internal/rules", { method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ ...ruleBody(actions, choices), expected_revision: 0 }) }));
    const createdCounterReference = await createRule([{ type: "counter", counter: counterName, delta: 1 }]);
    expect(createdCounterReference.status).toBe(400);
    expect(await createdCounterReference.json()).toMatchObject({ fields: [
      { field: "always_actions[0].counter", code: "counter_deleted" }
    ] });

    const createdCountAsReference = await createRule([{ type: "ignore", count_as: null }], [
      { weight_pct: 100, actions: [{ type: "ignore", count_as: counterName }] }
    ]);
    expect(createdCountAsReference.status).toBe(400);
    expect(await createdCountAsReference.json()).toMatchObject({ fields: [
      { field: "choices[0].actions[0].count_as", code: "counter_deleted" }
    ] });

    const baseRuleResponse = await createRule([{ type: "ignore", count_as: null }]);
    expect(baseRuleResponse.status).toBe(201);
    const baseRule = await baseRuleResponse.json() as Record<string, unknown>;
    const updateRule = (actions: unknown[]) => instance.fetch(new Request(
      `https://channel.internal/rules/${String(baseRule.id)}`, {
        method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ ...ruleBody(actions), expected_revision: baseRule.revision,
          expected_record_id: baseRule.record_id })
      }));
    const updatedCounterReference = await updateRule([{ type: "counter", counter: counterName, delta: 1 }]);
    expect(updatedCounterReference.status).toBe(400);
    expect(await updatedCounterReference.json()).toMatchObject({ fields: [
      { field: "always_actions[0].counter", code: "counter_deleted" }
    ] });
    const updatedCountAsReference = await updateRule([{ type: "ignore", count_as: counterName }]);
    expect(updatedCountAsReference.status).toBe(400);
    expect(await updatedCountAsReference.json()).toMatchObject({ fields: [
      { field: "always_actions[0].count_as", code: "counter_deleted" }
    ] });
  });

  it("blocks counter deletion while a pending event plan still references it", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const created = await instance.createCounter("Raid counter", testActor);
    expect(created.ok).toBe(true);
    const counter = created.counter!;
    expect(await instance.updateCounter(counter.name, { goal: 8 }, testActor)).toMatchObject({ ok: true });

    const owner = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    owner.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    owner.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const createRule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.raid", name: "Pending counter action", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "obs_scene", scene: "Starting" },
          { type: "counter", counter: counter.name, delta: 1 }], choices: [], expected_revision: 0 })
    }));
    expect(createRule.status, await createRule.clone().text()).toBe(201);
    const rule = await createRule.json() as { id: number; revision: number; record_id: string };
    expect(await instance.ingest("channel.raid", "1", "pending-counter-delete", Date.now(), {
      from_broadcaster_user_id: "fixture-raider", from_broadcaster_user_login: "fixture_raider",
      from_broadcaster_user_name: "Fixture Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true, runFx: true, forceRuleId: rule.id })).toBe("accepted");
    await instance.runFxForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("pending-counter-delete"))
      .toMatchObject({ fx_pending: 1 }));
    const event = await instance.eventByMessageIdForTest("pending-counter-delete");
    const plan = JSON.parse(String(event?.plan)) as { actions: Array<Record<string, unknown>> };
    expect(plan.actions[0]).toMatchObject({ type: "obs_scene", state: "running" });
    expect(plan.actions[1]).toMatchObject({ type: "counter", counter: counter.name, state: "pending" });

    const removedRule = await instance.fetch(new Request(`https://channel.internal/rules/${String(rule.id)}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: rule.revision, expected_record_id: rule.record_id })
    }));
    expect(removedRule.status).toBe(204);
    expect(await instance.deleteCounter(counter.name, testActor)).toEqual({ ok: false, error: "counter_in_use", rules: [] });
    expect(await instance.listCounters()).toContainEqual({
      name: counter.name, label: "Raid counter", value: 0, goal: 8
    });

    const action = messages.find((message) => message.t === "obs");
    expect(action).toBeDefined();
    await fireAlarmsNatively(stub);
    owner.send(JSON.stringify({ t: "fx_result", id: action!.id, ok: true }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("pending-counter-delete"))
      .toMatchObject({ fx_pending: 0 }));
    await expect(instance.eventByMessageIdForTest("pending-counter-delete"))
      .resolves.toMatchObject({ render: expect.stringContaining('"state":"done"') });
    expect(await instance.listCounters()).toContainEqual({
      name: counter.name, label: "Raid counter", value: 1, goal: 8
    });
    owner.close();
  });

  it("broadcasts counter removal to connected goal overlays", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const created = await instance.createCounter("Stream goal", testActor);
    expect(created.ok).toBe(true);
    const counter = created.counter!;
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "goal", counter.name);
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1 }));
    await vi.waitFor(() => expect(messages).toContainEqual(expect.objectContaining({
      t: "counter", name: counter.name, label: "Stream goal"
    })));

    expect(await instance.deleteCounter(counter.name, testActor)).toEqual({ ok: true });
    await vi.waitFor(() => expect(messages.slice(-2)).toEqual([
      { t: "counter", name: counter.name, label: "", value: 0, goal: null },
      { t: "counter_removed", name: counter.name }
    ]));
    socket.close();

    const reconnected = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "goal", counter.name);
    const reconnectMessages: Array<Record<string, unknown>> = [];
    reconnected.addEventListener("message", (message) => {
      reconnectMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    reconnected.send(JSON.stringify({ t: "hello", v: 1 }));
    await vi.waitFor(() => expect(reconnectMessages).toEqual([
      { t: "counter", name: counter.name, label: "", value: 0, goal: null },
      { t: "counter_removed", name: counter.name }
    ]));
    reconnected.close();
  });

  it("dispatches OBS through the overlay and accepts only the persisted action acknowledgement", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const createRule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.raid", name: "OBS action", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "obs_scene", scene: "Starting" }], choices: [], expected_revision: 0 })
    }));
    expect(createRule.status, await createRule.clone().text()).toBe(201);
    const rule = await createRule.json() as { id: number };
    await instance.ingest("channel.raid", "1", "obs-action-event", Date.now(), {
      from_broadcaster_user_id: "fixture-raider", from_broadcaster_user_login: "fixture_raider",
      from_broadcaster_user_name: "Fixture Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true, runFx: true, forceRuleId: rule.id });
    await instance.suppressAlarmsForTest(false);
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "obs" && message.scene === "Starting")).toBe(true));
    const action = messages.find((message) => message.t === "obs")!;
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("obs-action-event"))
      .toMatchObject({ plan: expect.stringContaining('"state":"running"') }));

    socket.send(JSON.stringify({ t: "fx_result", id: action.id, ok: true }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("obs-action-event"))
      .toMatchObject({ plan: expect.stringContaining('"state":"done"') }));
    socket.close();
  });

  it("enables a chat-only rule and suppresses its own reply loop", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const createRule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Chat reply", enabled: true,
        priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [{ type: "chat_reply", mode: "fixed", text: "Hallo {name}", reply_to_trigger: true }],
        choices: [], expected_revision: 0 })
    }));
    expect(createRule.status, await createRule.clone().text()).toBe(201);
    expect(await instance.chatRuleState()).toMatchObject({ enabled: true });
    const rowsBefore = await instance.rowCountsForTest();
    const now = Date.now();
    await instance.setLastChatReplyAtForTest(now);
    const event = fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: channelId });
    await expect(instance.ingest("channel.chat.message", "1", "own-chat-reply", now, event)).resolves.toBe("silent");
    await expect(instance.eventByMessageIdForTest("own-chat-reply")).resolves.toBeNull();
    expect(await instance.rowCountsForTest()).toEqual(rowsBefore);
  });

  it("applies chat spam throttling when a rule has only a chat reply side effect", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await setFallbackActions(instance, "channel.chat.message", [
      { type: "chat_reply", mode: "fixed", text: "Thanks {name}" }
    ]);
    expect(await instance.eventSubTypes()).toContain("channel.chat.message");
    const event = fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "chat-spam-viewer" });
    expect(await instance.ingest("channel.chat.message", "1", "chat-spam-first", Date.now(), event)).toBe("accepted");
    expect(await instance.ingest("channel.chat.message", "1", "chat-spam-fast-repeat", Date.now() + 500, event))
      .toBe("silent");
    expect(await instance.eventByMessageIdForTest("chat-spam-fast-repeat")).toBeNull();
  });
});

describe("ChannelObject WebSocket roles", () => {
  it("excludes chat-only and malformed failed events from the latest alert status", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await setFallbackActions(instance, "channel.chat.message", [
      { type: "chat_reply", mode: "fixed", text: "Thanks {name}" }
    ]);
    const chatAt = Date.now();
    expect(await instance.ingest("channel.chat.message", "1", "status-chat-only", chatAt,
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "status-chat-viewer" })))
      .toBe("accepted");
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("status-chat-only"))
      .toMatchObject({ status: "done" }));
    expect((await instance.actionStatus()).last_alert).toBeNull();

    expect(await instance.ingest("channel.raid", "1", "status-malformed-failed", chatAt + 1_000, {
      from_broadcaster_user_id: "status-raider", from_broadcaster_user_login: "status_raider",
      from_broadcaster_user_name: "Status Raider", to_broadcaster_user_id: channelId
    })).toBe("invalid_input");
    await expect(instance.eventByMessageIdForTest("status-malformed-failed")).resolves.toMatchObject({ status: "failed" });
    expect((await instance.actionStatus()).last_alert).toBeNull();
  });

  it("reports overlay socket count, queued alerts, and the latest real alert time and type", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    await setFallbackActions(instance, "channel.follow", [{ type: "alert", alert_id: alerts.alerts[0]!.id }]);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const at = Date.now();
    await instance.ingest("channel.follow", "2", "status-last-alert", at, {
      broadcaster_user_id: channelId, user_id: "status-viewer", user_login: "status_viewer",
      user_name: "Status Viewer", followed_at: new Date(at).toISOString()
    });

    const status = await instance.actionStatus();
    expect(status).toMatchObject({ overlay_socket: { connected: true, count: 1 }, queue_size: 1,
      last_alert: { type: "channel.follow" } });
    expect(status.last_alert?.at).toBeGreaterThanOrEqual(at);
    expect(status.last_alert?.at).toBeLessThan(at + 1_000);
    socket.close();
  });

  it("reports an open overlay socket without hello as connected but not ready", async () => {
    const { instance, connect } = await overlayStatusFixture();
    await connect("overlay", false);

    expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: true, count: 1, ready: false, trim_outdated: false, order_outdated: false, volume_outdated: false });
  });

  it("reports an overlay as ready after hello", async () => {
    const { instance, connect } = await overlayStatusFixture();
    expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: false, count: 0, ready: false, trim_outdated: false, order_outdated: false, volume_outdated: false });
    await connect();

    expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: true, count: 1, ready: true, trim_outdated: false, order_outdated: false, volume_outdated: false });
  });

  it("reports an overlay with an expired heartbeat as not ready", async () => {
    const { instance, connect } = await overlayStatusFixture();
    const overlay = await connect();
    await instance.setAutoResponseFreshnessForTest(overlay.helloAt, false);

    expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: true, count: 1, ready: false, trim_outdated: false, order_outdated: false, volume_outdated: false });
  });

  it("stays ready when only the newest of two overlays is stale", async () => {
    const { instance, connect } = await overlayStatusFixture();
    await connect();
    const newest = await connect();
    await instance.setAutoResponseFreshnessForTest(newest.helloAt, false);

    expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: true, count: 2, ready: true, trim_outdated: false, order_outdated: false, volume_outdated: false });
  });

  it("does not count a goal socket as a ready overlay", async () => {
    const { instance, connect } = await overlayStatusFixture();
    await connect("goal");

    expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: false, count: 0, ready: false, trim_outdated: false, order_outdated: false, volume_outdated: false });
  });

  it("behält die Szene am Socket über ein zweites hello", async () => {
    const { stub, instance, connect } = await overlayStatusFixture();
    const overlay = await connect();
    await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
      const socket = state.getWebSockets("overlay")[0]!;
      socket.serializeAttachment({ ...socket.deserializeAttachment() as object, overlay: "irl" });
    });

    overlay.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1280, h: 720 }));

    // The page is not one of the first scene, so only its own scene sees it.
    await vi.waitFor(async () => runInDurableObject(stub, (object: unknown, state: DurableObjectState) => {
      const socket = state.getWebSockets("overlay")[0]!;
      const attachment = socket.deserializeAttachment() as { helloAt: number; overlay?: string };
      expect(attachment.helloAt).toBeGreaterThan(overlay.helloAt);
      expect(attachment.overlay).toBe("irl");
      const channel = object as { findOwner(role: "overlay", key?: string): WebSocket | null };
      expect(channel.findOwner("overlay", "irl")).toBe(socket);
      expect(channel.findOwner("overlay")).toBeNull();
    }));
    expect((await instance.actionStatus()).overlay_socket.ready).toBe(false);
  });

  it("keeps reporting a ready overlay after the object is rebuilt", async () => {
    const { stub, instance, connect } = await overlayStatusFixture();
    await connect();
    await evictDurableObject(stub);

    expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: true, count: 1, ready: true, trim_outdated: false, order_outdated: false, volume_outdated: false });
  });

  it.each([{ ping: true, ready: true }, { ping: false, ready: false }])(
    "trusts a fresh ping over an old hello after a rebuild (ping: $ping)", async ({ ping, ready }) => {
      const { stub, instance, connect } = await overlayStatusFixture();
      const overlay = await connect();
      await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
        const socket = state.getWebSockets("overlay")[0]!;
        const attachment = socket.deserializeAttachment() as { helloAt: number };
        socket.serializeAttachment({ ...attachment, helloAt: attachment.helloAt - 90_001 });
      });
      if (ping) await overlay.ping();
      await evictDurableObject(stub);

      expect((await instance.actionStatus()).overlay_socket).toEqual({ connected: true, count: 1, ready, trim_outdated: false, order_outdated: false, volume_outdated: false });
    });

  it("does not swallow the Topfi sync when the status is read during an owner change", async () => {
    const { instance, connect, settle } = await overlayStatusFixture();
    const first = await connect();
    const second = await connect();
    await settle(first, second);
    expect(first.received("topfi_config")).toHaveLength(1);
    await instance.setAutoResponseFreshnessForTest(second.helloAt, false);

    expect((await instance.actionStatus()).overlay_socket.ready).toBe(true);
    await settle(first);
    expect(first.received("topfi_config")).toHaveLength(1);

    expect(await instance.ownerHelloAtForTest("overlay")).toBe(first.helloAt);
    await settle(first);
    expect(first.received("topfi_config")).toHaveLength(2);
  });

  it.each(["free", "taken"] as const)(
    "stays silent when the status wakes the object, and syncs once work starts (%s stage)", async (stage) => {
      const { channelId, stub, instance, connect, settle } = await overlayStatusFixture();
      const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts")))
        .json() as { alerts: Array<{ id: number }> };
      await setFallbackActions(instance, "channel.follow", [{ type: "alert", alert_id: alerts.alerts[0]!.id }]);
      const follow = async (name: string): Promise<void> => {
        expect(await instance.ingest("channel.follow", "2", name, Date.now(), {
          broadcaster_user_id: channelId, user_id: name, user_login: name, user_name: name,
          followed_at: new Date().toISOString()
        })).toBe("accepted");
      };
      const noAvatar = { path: "/helix/users", body: { data: [] } };
      const overlay = await connect();
      if (stage === "taken") {
        await instance.setFetchFixturesForTest([noAvatar]);
        await follow("cold_start_playing");
        await instance.processQueuedAlertForTest();
        expect(await instance.eventByMessageIdForTest("cold_start_playing"))
          .toMatchObject({ status: "playing", phase: "sent" });
      }
      await follow("cold_start_queued");
      await settle(overlay);
      overlay.messages.length = 0;
      // A new channel still has the reconcile of its migration ahead, so the constructor also plans through that path.
      expect(await instance.migrationAuxEventSubReconcilePendingForTest()).toBe(true);
      await evictDurableObject(stub);

      expect(await instance.actionStatus()).toMatchObject({ queue_size: 1, overlay_socket: { ready: true } });
      await settle(overlay);
      expect(overlay.messages).toEqual([]);
      expect(await instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
      expect(await instance.migrationAuxEventSubReconcilePendingForTest()).toBe(false);

      await instance.setFetchFixturesForTest([noAvatar]);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      await settle(overlay);
      expect(overlay.received("topfi_config")).toHaveLength(1);
      expect(overlay.received("alert")).toHaveLength(stage === "free" ? 1 : 0);
    });

  it("replays a stored scene through the normal stage queue without running side effects", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setUserAccessTokenForTest("fixture-user-token");
    const webhookTarget = await instance.addWebhookTarget("Replay fixture", "https://discord.com/api/webhooks/1/fake-token", testActor);
    expect(webhookTarget.ok).toBe(true);
    await instance.setFetchFixturesForTest([
      { path: "/helix/chat/messages", body: { data: [{ is_sent: true, drop_reason: null }] } },
      { status: 204, body: {} }
    ]);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const alertId = alerts.alerts[0]!.id;
    await instance.setCounterValueForTest("replay_count", 0);
    await createFollowRule(instance, { name: "Replay with effects",
      conditions: [], cooldownS: 60,
      actions: [{ type: "alert", alert_id: alertId }, { type: "counter", counter: "replay_count", delta: 1 },
        { type: "chat_reply", mode: "fixed", text: "Thanks {name}" },
        { type: "webhook", target_id: webhookTarget.targetId, template: "{event} {name}" },
        { type: "obs_scene", scene: "Starting" }] });

    await fireAlarmsNatively(stub);
    await instance.ingest("channel.follow", "2", "replay-source", Date.now(), {
      broadcaster_user_id: channelId, user_id: "viewer-replay", user_login: "replay_viewer",
      user_name: "Replay Viewer", followed_at: new Date().toISOString()
    });
    await vi.waitFor(async () => expect(messages.some((message) => message.t === "alert")).toBe(true), { timeout: 10_000 });
    await vi.waitFor(async () => expect((await instance.listCounters()).find((item) => item.name === "replay_count")?.value).toBe(1));
    const originalAlert = messages.find((message) => message.t === "alert")!;
    await vi.waitFor(() => expect(messages.some((message) => message.t === "obs")).toBe(true));
    await vi.waitFor(async () => expect(await instance.fetchCallsForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: "https://api.twitch.tv/helix/chat/messages" }),
      expect.objectContaining({ url: "https://discord.com/api/webhooks/1/fake-token" })
    ])));
    const originalObs = messages.find((message) => message.t === "obs")!;
    socket.send(JSON.stringify({ t: "fx_result", id: originalObs.id, ok: true }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest("replay-source"))?.fx_pending).toBe(0));
    const source = await instance.eventByMessageIdForTest("replay-source");
    expect(JSON.parse(String(source?.render))).toHaveProperty("scene");
    socket.send(JSON.stringify({ t: "done", id: originalAlert.id, delivery_id: originalAlert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest("replay-source"))?.status).toBe("done"));
    const sourceDetailResponse = await instance.fetch(new Request(`https://channel.internal/events/${String(source?.seq)}`));
    const sourceDetail = await sourceDetailResponse.json() as {
      actions: Array<{ type: string; state: string; http_status: number | null }>
    };
    expect(sourceDetail.actions.find((action) => action.type === "alert")).toMatchObject({ type: "alert", state: "done" });
    expect(sourceDetail.actions.find((action) => action.type === "chat_reply"))
      .toMatchObject({ type: "chat_reply", state: "done", http_status: 200 });
    expect(sourceDetail.actions.find((action) => action.type === "webhook")).toMatchObject({ type: "webhook" });

    const beforeCounts = await instance.rowCountsForTest();
    const beforeStats = await instance.statsForTest();
    const beforeCounter = await instance.listCounters();
    const beforeFetches = await instance.fetchCallsForTest();
    const replayResponse = await instance.fetch(new Request(`https://channel.internal/events/${String(source?.seq)}/replay`, {
      method: "POST"
    }));
    const replayBody = await replayResponse.json() as { seq: number; message_id: string; replay_of: number };
    expect(replayResponse.status).toBe(202);
    expect(replayBody.replay_of).toBe(source?.seq);
    await vi.waitFor(async () => expect(messages.filter((message) => message.t === "alert")).toHaveLength(2), { timeout: 10_000 });

    const replay = await instance.eventByMessageIdForTest(replayBody.message_id);
    expect(replay).toMatchObject({ seq: replayBody.seq, status: "playing", phase: "sent" });
    expect(JSON.parse(String(replay?.plan))).toMatchObject({ replay_of: source?.seq, actions: [] });
    expect(JSON.parse(String(replay?.render))).toHaveProperty("scene");
    expect((await instance.rowCountsForTest()).cooldown).toBe(beforeCounts.cooldown);
    expect((await instance.rowCountsForTest()).seen_id).toBe(beforeCounts.seen_id);
    expect((await instance.rowCountsForTest()).stat).toBe(beforeCounts.stat);
    expect(await instance.statsForTest()).toEqual(beforeStats);
    expect(await instance.listCounters()).toEqual(beforeCounter);
    expect(await instance.fetchCallsForTest()).toEqual(beforeFetches);
    expect(beforeFetches.some((call) => call.url === "https://api.twitch.tv/helix/chat/messages")).toBe(true);
    expect(beforeFetches.some((call) => call.url === "https://discord.com/api/webhooks/1/fake-token")).toBe(true);
    expect(messages.filter((message) => message.t === "obs")).toHaveLength(1);

    const replayAlert = messages.filter((message) => message.t === "alert")[1]!;
    socket.send(JSON.stringify({ t: "done", id: replayAlert.id, delivery_id: replayAlert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest(replayBody.message_id))?.status).toBe("done"));
    const replayDetails = await instance.fetch(new Request(`https://channel.internal/events/${String(replayBody.seq)}`));
    const replayDetail = await replayDetails.json() as {
      history: Array<{ state: string; at: number; reason?: string }>; actions: unknown[]
    };
    expect(replayDetail.history.map((entry) => entry.state)).toEqual(expect.arrayContaining(["queued", "sent", "done"]));
    expect(replayDetail.history.every((entry) => Number.isSafeInteger(entry.at))).toBe(true);
    expect(replayDetail.history.find((entry) => entry.state === "done")?.reason).toBe("ok");
    expect(replayDetail.history.filter((entry) => entry.state !== "done").some((entry) => entry.reason === "ok")).toBe(false);
    expect(replayDetail.actions).toEqual([]);
    socket.close();
  });

  it("refuses replay when an event has no stored scene", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.ingest("channel.follow", "2", "replay-no-scene", Date.now(), {
      broadcaster_user_id: channelId, user_id: "viewer-no-scene", user_login: "viewer_no_scene",
      user_name: "No Scene", followed_at: new Date().toISOString()
    }, { isTest: true });
    const source = await instance.eventByMessageIdForTest("replay-no-scene");
    const response = await instance.fetch(new Request(`https://channel.internal/events/${String(source?.seq)}/replay`, {
      method: "POST"
    }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "replay_scene_unavailable" });
  });

  it("rechecks the current block list and block terms before replay", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const blockedId = syntheticTwitchId();
    const listSource = await replaySource(instance, channelId, "replay-new-blocklist", blockedId);
    await instance.setBlocklistedUserForTest(blockedId, true);
    const listReplay = await instance.fetch(new Request(`https://channel.internal/events/${String(listSource.seq)}/replay`, {
      method: "POST"
    }));
    expect(listReplay.status).toBe(409);
    expect(await listReplay.json()).toEqual({ error: "replay_blocked" });

    const termSource = await replaySource(instance, channelId, "replay-new-block-term", "viewer-term-blocked",
      "Newly Blocked Name");
    await instance.setBlockTermsForTest(["blocked name"]);
    const termReplay = await instance.fetch(new Request(`https://channel.internal/events/${String(termSource.seq)}/replay`, {
      method: "POST"
    }));
    expect(termReplay.status).toBe(409);
    expect(await termReplay.json()).toEqual({ error: "replay_blocked" });
  });

  it("blocks replay when current terms match the saved spoken text", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const source = await replaySource(instance, channelId, "replay-spoken-term", "viewer-spoken-term", "Replay Viewer", {
      canvas: { w: 1920, h: 1080 }, layers: [], sound: null,
      tts: { url: "/media/saved-voice", start_ms: 0, ms: 1_000 }, visible_ms: 5_000
    });
    await instance.setStoredTtsTextForTest("replay-spoken-term", "saved spoken secret");
    await instance.setBlockTermsForTest(["spoken secret"]);

    const response = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "replay_blocked" });
  });

  it("returns 429 for replay attempts beyond five in a sliding minute", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const source = await replaySource(instance, channelId, "replay-rate-source", "viewer-rate");
    let firstReplay: { seq: number; replay_of: number } | null = null;
    let secondReplay: { seq: number; replay_of: number } | null = null;
    for (let index = 0; index < 5; index += 1) {
      vi.setSystemTime(100_000 + index * 10_000);
      const replaySeq = index === 1 ? firstReplay!.seq : Number(source.seq);
      const response = await instance.fetch(new Request(`https://channel.internal/events/${String(replaySeq)}/replay`, {
        method: "POST"
      }));
      expect(response.status).toBe(202);
      const body = await response.json() as { seq: number; replay_of: number };
      if (index === 0) firstReplay = body;
      if (index === 1) secondReplay = body;
    }
    expect(secondReplay).toMatchObject({ replay_of: firstReplay?.seq });
    vi.setSystemTime(160_001);
    const sixth = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    expect(sixth.status).toBe(202);
    vi.setSystemTime(160_002);
    const seventh = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    expect(seventh.status).toBe(429);
    expect(await seventh.json()).toEqual({ error: "replay_rate_limited" });
    expect((await sixth.json() as { replay_of: number }).replay_of).toBe(source.seq);
  });

  it("rejects a full-queue replay without evicting a real alert and never inherits priority", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const source = await replaySource(instance, channelId, "replay-priority-source", "viewer-priority");
    await instance.setConfigForTest({ queue_max: 1 });
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const highPriorityRule = await createFollowRule(instance, { name: "Priority queue alert", conditions: [],
      priority: 1, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] });
    await instance.ingest("channel.follow", "2", "real-queued-alert", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-real-alert" }),
      { isTest: true, forceRuleId: highPriorityRule });
    const realAlert = await instance.eventByMessageIdForTest("real-queued-alert");
    expect(realAlert).toMatchObject({ status: "queued", priority: 1 });
    const rejected = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: "replay_queue_full" });
    await expect(instance.eventByMessageIdForTest("real-queued-alert")).resolves.toMatchObject({ status: "queued" });

    await instance.setConfigForTest({ queue_max: 5 });
    await instance.setEventStatusForTest("real-queued-alert", "done");
    const accepted = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    expect(accepted.status).toBe(202);
    const acceptedBody = await accepted.json() as { message_id: string };
    await expect(instance.eventByMessageIdForTest(acceptedBody.message_id)).resolves.toMatchObject({
      status: "queued", priority: 0
    });
  });

  it("evicts a queued replay before a queued original when admitting a new original", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setConfigForTest({ queue_max: 2 });
    const source = await replaySource(instance, channelId, "replay-eviction-source", "viewer-eviction");
    const olderOriginal = await instance.insertFixtureEvents({ count: 1, status: "queued", priority: 0, receivedAt: Date.now() });
    const replayResponse = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    const replay = await replayResponse.json() as { message_id: string };
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleId = await setFallbackActions(instance, "channel.follow", [
      { type: "alert", alert_id: alerts.alerts[0]!.id }
    ]);
    await instance.ingest("channel.follow", "2", "original-after-replay", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-after-replay" }),
      { isTest: true, forceRuleId: ruleId });

    await expect(instance.eventByMessageIdForTest(`fixture-${olderOriginal.seqs[0]}`))
      .resolves.toMatchObject({ status: "queued" });
    await expect(instance.eventByMessageIdForTest(replay.message_id)).resolves.toMatchObject({ status: "expired" });
    await expect(instance.eventByMessageIdForTest("original-after-replay")).resolves.toMatchObject({ status: "queued" });
  });

  it("expires replay rows through the normal queue TTL", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const source = await replaySource(instance, channelId, "replay-ttl-source", "viewer-ttl");
    const response = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    const replay = await response.json() as { message_id: string };
    const queued = await instance.eventByMessageIdForTest(replay.message_id);
    await instance.setStoredRenderFxForTest(replay.message_id, [
      { i: 0, type: "counter", state: "done", at: 123, status: 200 }
    ]);
    await instance.advanceDueTransitionsForTest(Number(queued?.received_at) + 120_000);

    const expired = await instance.eventByMessageIdForTest(replay.message_id);
    expect(expired).toMatchObject({ status: "expired", render: expect.stringContaining("queue_ttl") });
    expect(JSON.parse(String(expired?.render))).toMatchObject({
      fx: [expect.objectContaining({ type: "counter", state: "done", status: 200 }),
        expect.objectContaining({ type: "system", reason: "queue_ttl" })]
    });
  });

  it("preserves action results when scene preparation fails", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const alertId = alerts.alerts[0]!.id;
    const ruleId = await createFollowRule(instance, { name: "Failure result fixture", conditions: [], actions: [
      { type: "counter", counter: "scene_failure", delta: 1 }, { type: "alert", alert_id: alertId }
    ] });
    await instance.ingest("channel.follow", "2", "scene-build-failure", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: syntheticTwitchId() }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    await instance.runFxForTest();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("scene-build-failure"))
      .toMatchObject({ fx_pending: 0 }));
    await instance.setAlertDocRawForTest(alertId, "{");

    await fireAlarmsNatively(stub);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("scene-build-failure"))
      .toMatchObject({ status: "failed", render: expect.stringContaining("scene_build_failed") }));
    const row = await instance.eventByMessageIdForTest("scene-build-failure");
    expect(JSON.parse(String(row?.render))).toMatchObject({
      fx: [expect.objectContaining({ i: 0, type: "counter", state: "done" }),
        expect.objectContaining({ type: "system", reason: "scene_build_failed" })]
    });
    socket.close();
  });

  it("preserves completed side effects when an overlay owner changes during scene preparation", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.suppressAlarmsForTest(true);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const ruleId = await createFollowRule(instance, { name: "Owner change result fixture", conditions: [], actions: [
      { type: "counter", counter: "owner_change", delta: 1 }, { type: "alert", alert_id: alerts.alerts[0]!.id }
    ] });
    await instance.ingest("channel.follow", "2", "owner-change-result", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: syntheticTwitchId() }),
      { isTest: true, runFx: true, forceRuleId: ruleId });
    await instance.runFxForTest();
    const first = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    first.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    const firstOwnerAt = await vi.waitFor(async () => {
      const ownerAt = await instance.ownerHelloAtForTest("overlay");
      if (!ownerAt) throw new Error("overlay_owner_not_ready");
      return ownerAt;
    });
    await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    const held = await holdFetchRequest(instance, "/helix/users");
    const processing = instance.processQueuedAlertForTest();
    await held.reached();
    const replacement = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    replacement.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(firstOwnerAt));
    await held.release();
    await processing;

    const row = await instance.eventByMessageIdForTest("owner-change-result");
    expect(row).toMatchObject({ status: "queued", render: expect.stringContaining("owner_changed") });
    expect(JSON.parse(String(row?.render))).toMatchObject({
      fx: [expect.objectContaining({ i: 0, type: "counter", state: "done" })]
    });
    first.close(); replacement.close();
  });

  it("refreshes replay media tokens after overlay-link rotation and sanitizes only media URLs", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const oldToken = await instance.overlayMediaTokenForTest();
    const source = await replaySource(instance, channelId, "replay-media-source", "viewer-media", "Media Viewer", {
      canvas: { w: 1920, h: 1080 },
      layers: [
        { id: "media", type: "image", media: { url: `/media/file?t=${oldToken}`, kind: "image" } },
        { id: "caption", type: "text", text: "/media/viewer-caption" }
      ],
      sound: { url: `/media/sound?t=${oldToken}` },
      tts: { url: `/media/voice?t=${oldToken}`, start_ms: 0, ms: 250 },
      caption: "watch?t=12", visible_ms: 5_000
    });
    await instance.rotateLink("overlay", testActor);
    const currentToken = await instance.overlayMediaTokenForTest();
    expect(currentToken).not.toBe(oldToken);
    await fireAlarmsNatively(stub);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const response = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    const body = await response.json() as { seq: number };
    await vi.waitFor(() => expect(messages.some((message) => message.t === "alert")).toBe(true));
    const alert = messages.find((message) => message.t === "alert")!;
    expect(alert.scene).toMatchObject({ layers: [
      { media: { url: `/media/file?t=${currentToken}` } }, { text: "/media/viewer-caption" }
    ], sound: { url: `/media/sound?t=${currentToken}` }, tts: { url: `/media/voice?t=${currentToken}` },
    caption: "watch?t=12" });
    const detail = await instance.fetch(new Request(`https://channel.internal/events/${String(body.seq)}`));
    expect(await detail.json()).toMatchObject({ playback: { scene: { layers: [
      { media: { url: "/media/file" } }, { text: "/media/viewer-caption" }
    ], sound: { url: "/media/sound" }, tts: { url: "/media/voice" }, caption: "watch?t=12" } } });
    socket.close();
  });

  it("prefetches the next queued alert after a replay is dispatched", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const source = await replaySource(instance, channelId, "replay-prefetch-source", "viewer-prefetch");
    expect(await instance.overlayMediaTokenForTest()).not.toBeNull();
    const replayResponse = await instance.fetch(new Request(`https://channel.internal/events/${String(source.seq)}/replay`, {
      method: "POST"
    }));
    expect(replayResponse.status).toBe(202);
    const alertsResponse = await instance.fetch(new Request("https://channel.internal/alerts"));
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const alertId = alerts.alerts[0]!.id;
    const alertResponse = await instance.fetch(new Request(`https://channel.internal/alerts/${String(alertId)}`));
    const alert = await alertResponse.json() as { doc: { layers: unknown[] } };
    alert.doc.layers = [{ id: "prefetch-image", type: "image", name: "Prefetch-Bild", media_id: 1, fit: "contain",
      x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1,
      enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
      states: ["normal", "neutral"] }];
    await instance.setAlertDocRawForTest(alertId, JSON.stringify(alert.doc));
    const ruleId = await createFollowRule(instance, { name: "Queued prefetch fixture", conditions: [],
      actions: [{ type: "alert", alert_id: alertId }] });
    await instance.ingest("channel.follow", "2", "replay-prefetch-waiter", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-prefetch-waiter" }),
      { isTest: true, forceRuleId: ruleId });
    const waiter = await instance.eventByMessageIdForTest("replay-prefetch-waiter");
    expect(waiter).toMatchObject({ status: "queued" });

    await fireAlarmsNatively(stub);
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await vi.waitFor(() => {
      const alertIndex = messages.findIndex((message) => message.t === "alert");
      expect(alertIndex >= 0 && messages.slice(alertIndex + 1).some((message) => message.t === "prefetch" &&
        Array.isArray(message.media) && message.media.length > 0)).toBe(true);
    });

    expect(messages.some((message) => message.t === "alert")).toBe(true);
    socket.close();
  });

  it("retains original events and replay rows in separate bounded windows", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const ruleId = await createFollowRule(instance, { name: "Retention fixture", conditions: [],
      actions: [{ type: "ignore", count_as: null }] });
    const ingest = async (messageId: string): Promise<void> => {
      expect(await instance.ingest("channel.follow", "2", messageId, Date.now(),
        fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-retention" }),
        { isTest: true, forceRuleId: ruleId })).toBe("accepted");
    };
    for (let index = 0; index < 501; index += 1) await ingest(`retention-original-${String(index)}`);
    const original = await instance.eventByMessageIdForTest("retention-original-0");
    if (!original) throw new Error("retention_source_missing");
    for (let index = 0; index < 51; index += 1) {
      const messageId = `retention-replay-${String(index)}`;
      await ingest(messageId);
      await instance.setReplayOfForTest(messageId, Number(original.seq));
    }

    await instance.trim(Date.now() + 1);

    expect((await instance.rowCountsForTest()).event).toBe(550);
    await expect(instance.eventByMessageIdForTest("retention-original-0")).resolves.toBeNull();
    await expect(instance.eventByMessageIdForTest("retention-original-1")).resolves.not.toBeNull();
    await expect(instance.eventByMessageIdForTest("retention-replay-0")).resolves.toBeNull();
    await expect(instance.eventByMessageIdForTest("retention-replay-1")).resolves.not.toBeNull();
  });

  it("keeps active rows outside completed-event retention quotas in list and trim", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const completed = await instance.insertFixtureEvents({ count: 500, status: "done" });
    const active = await instance.insertFixtureEvents({ count: 1, status: "queued" });

    const listed: Array<{ seq: number }> = [];
    let before: number | null = null;
    do {
      const params = new URLSearchParams({ status: "done", limit: "100" });
      if (before !== null) params.set("before", String(before));
      const response = await instance.fetch(new Request(`https://channel.internal/events?${params.toString()}`));
      const page = await response.json() as { events: Array<{ seq: number }>; next_before: number | null };
      listed.push(...page.events);
      before = page.next_before;
    } while (before !== null);

    expect(listed).toHaveLength(500);
    expect(listed.some((event) => event.seq === completed.seqs[0])).toBe(true);
    await instance.trim(Date.now() + 1);
    expect((await instance.rowCountsForTest()).event).toBe(501);
    await expect(instance.eventByMessageIdForTest(`fixture-${completed.seqs[0]}`)).resolves.not.toBeNull();
    await expect(instance.eventByMessageIdForTest(`fixture-${active.seqs[0]}`)).resolves.toMatchObject({ status: "queued" });
  });

  it("persists owner and delivery before playback, then accepts matching started and done acknowledgements", async () => {
    const channelId = "6005";
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await fireAlarmsNatively(stub);
    await instance.ingest("channel.raid", "1", "playback-raid", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true });
    await vi.waitFor(async () => expect(messages.some((message) => message.t === "alert"),
      JSON.stringify(await instance.eventByMessageIdForTest("playback-raid"))).toBe(true), { timeout: 10_000 });
    const alert = messages.find((message) => message.t === "alert")!;
    expect(await instance.eventByMessageIdForTest("playback-raid")).toMatchObject({
      status: "playing", phase: "sent", delivery_id: alert.delivery_id
    });
    expect(alert.scene).toMatchObject({ canvas: { w: 1920, h: 1080 }, state: "normal" });
    socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest("playback-raid"))?.started_seen).toBe(1));
    const originalOwnerAt = await instance.ownerHelloAtForTest("overlay");
    const originalOwnerGen = Number((await instance.eventByMessageIdForTest("playback-raid"))?.owner_gen);
    const replacement = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    replacement.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(originalOwnerAt ?? 0));
    replacement.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    await vi.waitFor(async () => expect(Number((await instance.eventByMessageIdForTest("playback-raid"))?.owner_gen))
      .toBeGreaterThan(originalOwnerGen));
    socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest("playback-raid"))?.status).toBe("done"));
    replacement.close();
  });

  it("lässt den Alert auf der alten Seite, wenn eine neue dazukommt", async () => {
    const { stub, instance, openPage, raid } = await playbackChannel("6006");
    const first = await openPage();
    await raid("reload-raid");
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(() => expect(first.of("alert")).toHaveLength(1));
    const alert = first.of("alert")[0]!;
    const sent = await instance.eventByMessageIdForTest("reload-raid");
    expect(sent).toMatchObject({ status: "playing", phase: "sent", delivery_id: alert.delivery_id });

    const second = await openPage();
    await raid("next-raid");
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await instance.eventByMessageIdForTest("reload-raid")).toEqual(sent);
    expect(await instance.eventByMessageIdForTest("next-raid")).toMatchObject({ status: "queued" });

    first.socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("reload-raid"))
      .toMatchObject({ status: "done", phase: null, deadline_at: null, delivery_id: alert.delivery_id }));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(() => expect(second.of("alert")).toHaveLength(1));
    expect(second.of("alert")[0]!.id).toBe(String((await instance.eventByMessageIdForTest("next-raid"))?.seq));
    expect(first.of("alert")).toHaveLength(1);
    expect([...first.of("stop"), ...second.of("stop")]).toEqual([]);
  });

  it("sendet nach einem Abriss vor started nicht noch einmal", async () => {
    const { stub, instance, openPage, raid } = await playbackChannel("6024");
    const first = await openPage();
    await raid("disconnect-raid");
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(() => expect(first.of("alert")).toHaveLength(1));
    const sent = await instance.eventByMessageIdForTest("disconnect-raid");
    expect(sent).toMatchObject({ status: "playing", phase: "sent", started_seen: 0, delivery_id: first.of("alert")[0]!.delivery_id });
    first.socket.close();
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeNull());

    const second = await openPage();
    await raid("waiting-raid");
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await instance.eventByMessageIdForTest("disconnect-raid")).toEqual(sent);
    expect(await instance.eventByMessageIdForTest("waiting-raid")).toMatchObject({ status: "queued" });

    await instance.advanceDueTransitionsForTest(Number(sent?.deadline_at));
    const expired = await instance.eventByMessageIdForTest("disconnect-raid");
    expect(expired).toMatchObject({ status: "expired", phase: null, deadline_at: null });
    expect(JSON.parse(String(expired?.render))).toMatchObject({ reason: "stage_ack_timeout" });
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(() => expect(second.of("alert")).toHaveLength(1));
    expect(second.of("alert")[0]!.id).toBe(String((await instance.eventByMessageIdForTest("waiting-raid"))?.seq));
    expect(await instance.eventByMessageIdForTest("disconnect-raid")).toEqual(expired);
  });

  it("requires a valid role-specific hello before overlay or goal ownership", async () => {
    const stub = trackedChannelStub("40001") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
    };
    const overlay = await openSocket(stub, "40001", "overlay");

    expect(await stub.ownerHelloAtForTest("overlay")).toBe(null);
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920 }));
    await vi.waitFor(() => expect(overlay.readyState).toBe(WebSocket.CLOSED));
    expect(await stub.ownerHelloAtForTest("overlay")).toBe(null);

    const validOverlay = await openSocket(stub, "40001", "overlay");
    validOverlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    const goal = await openSocket(stub, "40001", "goal");
    goal.send(JSON.stringify({ t: "hello", v: 1 }));
    await vi.waitFor(async () => {
      expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(0);
      expect(await stub.ownerHelloAtForTest("goal")).toBeGreaterThan(0);
    });
    validOverlay.close();
    goal.close();
  });

  it("accepts a Topfi relay only from the overlay owner socket", async () => {
    const stub = trackedChannelStub("40002") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
    };
    const previous = await openSocket(stub, "40002", "overlay");
    previous.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const previousHelloAt = await stub.ownerHelloAtForTest("overlay");
    const owner = await openSocket(stub, "40002", "overlay");
    owner.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(previousHelloAt ?? 0));

    previous.send(JSON.stringify({ t: "topfi_msg", type: "ready" }));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(previous.readyState).toBe(WebSocket.OPEN);
    expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(previousHelloAt ?? 0);
    owner.send(JSON.stringify({ t: "topfi_msg", type: "ready" }));
    await vi.waitFor(() => expect(owner.readyState).toBe(WebSocket.OPEN));
    previous.close();
    owner.close();
  });

  it("recomputes the alarm when a non-owner socket closes", async () => {
    const stub = trackedChannelStub("40003") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      deleteAlarmForTest(): Promise<void>;
      getAlarmForTest(): Promise<number | null>;
      insertFixtureEvents(input: { count: number; status: string; receivedAt: number }): Promise<unknown>;
    };
    const now = Date.now();
    await stub.insertFixtureEvents({ count: 1, status: "queued", receivedAt: now });
    await stub.deleteAlarmForTest();
    const socket = await openSocket(stub, "40003", "overlay");
    socket.close();

    await vi.waitFor(async () => {
      const nextAlarm = await stub.getAlarmForTest();
      expect(nextAlarm).not.toBe(null);
      expect(nextAlarm!).toBeGreaterThan(now);
    });
  });
});

describe("Topfi scheduler integration", () => {
  const enableTopfi = async (instance: ChannelTestStub) => {
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
  };

  it("pushes updated Topfi credentials and embed settings to the overlay owner without reloading", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => {
      messages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `test:${btoa(String.fromCharCode(
      ...crypto.getRandomValues(new Uint8Array(32))))}`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });

    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await enableTopfi(instance);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "topfi_config" &&
      message.src === "https://topfi.example/widget#key=fixture-widget-key&topfiX=1245&topfiFuss=818&topfiGroesse=510&untertitel=1&sichtbar=1"))
      .toBe(true));
    const settings = await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ embed: { x: 1200, foot: 800, size: 500, subtitles: false } })
    }));
    expect(settings.status).toBe(200);
    await vi.waitFor(() => expect(messages.some((message) => message.t === "topfi_config" &&
      message.src === "https://topfi.example/widget#key=fixture-widget-key&topfiX=1200&topfiFuss=800&topfiGroesse=500&untertitel=0&sichtbar=1"))
      .toBe(true));
    expect(messages.some((message) => message.t === "reload")).toBe(false);
    overlay.close();
  });

  it("sends Topfi config only to the current overlay owner and refreshes a successor", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await enableTopfi(instance);

    const previous = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const previousMessages: Array<Record<string, unknown>> = [];
    previous.addEventListener("message", (message) => {
      previousMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    previous.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(() => expect(previousMessages.some((message) => message.t === "topfi_config")).toBe(true));
    const previousHelloAt = await instance.ownerHelloAtForTest("overlay");

    const owner = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const ownerMessages: Array<Record<string, unknown>> = [];
    owner.addEventListener("message", (message) => {
      ownerMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    owner.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(previousHelloAt ?? 0));
    await vi.waitFor(() => expect(ownerMessages.some((message) => message.t === "topfi_config" &&
      typeof message.src === "string" && message.src.includes("key=fixture-widget-key"))).toBe(true));
    expect(previousMessages.filter((message) => message.t === "topfi_config")).toHaveLength(1);

    const goal = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "goal");
    const goalMessages: Array<Record<string, unknown>> = [];
    goal.addEventListener("message", (message) => {
      goalMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    goal.send(JSON.stringify({ t: "hello", v: 1 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("goal")).toBeGreaterThan(0));
    expect(goalMessages).not.toContainEqual(expect.objectContaining({ t: "topfi_config" }));

    owner.close();
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBe(previousHelloAt));
    await vi.waitFor(() => expect(previousMessages.filter((message) => message.t === "topfi_config")).toHaveLength(2));
    expect(previousMessages.at(-1)).toMatchObject({ t: "topfi_config", scene: { w: 1920, h: 1080 },
      src: expect.stringContaining("key=fixture-widget-key") });
    previous.close();
    goal.close();
  });

  it("refreshes Topfi config when a fresh socket becomes owner after the prior owner goes stale", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await enableTopfi(instance);

    const first = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const firstMessages: Array<Record<string, unknown>> = [];
    first.addEventListener("message", (message) => {
      firstMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    first.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await vi.waitFor(() => expect(firstMessages.filter((message) => message.t === "topfi_config")).toHaveLength(1));
    const firstHelloAt = await instance.ownerHelloAtForTest("overlay");

    const second = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const secondMessages: Array<Record<string, unknown>> = [];
    second.addEventListener("message", (message) => {
      secondMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    second.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(firstHelloAt ?? 0));
    await vi.waitFor(() => expect(secondMessages.filter((message) => message.t === "topfi_config")).toHaveLength(1));
    const secondHelloAt = await instance.ownerHelloAtForTest("overlay");
    expect(secondHelloAt).toBeGreaterThan(firstHelloAt ?? 0);

    await instance.setAutoResponseFreshnessForTest(firstHelloAt!, true);
    await instance.setAutoResponseFreshnessForTest(secondHelloAt!, false);
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBe(firstHelloAt));
    expect(await instance.ownerHelloAtForTest("overlay")).not.toBe(secondHelloAt);
    await vi.waitFor(() => expect(firstMessages.filter((message) => message.t === "topfi_config")).toHaveLength(2));
    expect(secondMessages.filter((message) => message.t === "topfi_config")).toHaveLength(1);
    first.close();
    second.close();
  });

  it("pushes updated alert-box geometry and Topfi fragment coordinates to the overlay owner", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await enableTopfi(instance);

    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => {
      messages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(() => expect(messages.some((message) => message.t === "topfi_config")).toBe(true));

    const current = await instance.fetch(new Request("https://channel.internal/config"));
    const revision = (await current.json() as { revision: number }).revision;
    const update = await instance.fetch(new Request("https://channel.internal/config", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: revision, alert_box: { preset: "custom", w: 1600, h: 400 } })
    }));
    expect(update.status).toBe(200);
    await vi.waitFor(() => expect(messages.some((message) => {
      const scene = message.scene as { w?: unknown; h?: unknown } | undefined;
      return message.t === "topfi_config" && scene?.w === 1600 && scene.h === 400 &&
        message.src === "https://topfi.example/widget#key=fixture-widget-key&topfiX=2801&topfiFuss=1456&topfiGroesse=1148&untertitel=1&sichtbar=1";
    }))
      .toBe(true));
    overlay.close();
  });

  it("sends current stage expectations to the successor when the owner disconnects", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example"
    });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Topfi stage owner handoff", enabled: true, priority: 1,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const first = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const firstMessages: Array<Record<string, unknown>> = [];
    first.addEventListener("message", (message) => {
      firstMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    first.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const firstHelloAt = await instance.ownerHelloAtForTest("overlay");

    const owner = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const ownerMessages: Array<Record<string, unknown>> = [];
    owner.addEventListener("message", (message) => {
      ownerMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    owner.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(firstHelloAt ?? 0));

    const eventId = "topfi-stage-owner-handoff";
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, Date.now(), {
      ...fixtureFor("channel.subscribe"), broadcaster_user_id: channelId
    });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: {
        id: "job_ownerhandoff", event_id: eventId, state: "accepted",
        latest_end_at: new Date(Date.now() + 60_000).toISOString(), sent_to_widget: true
      } }]);
    await instance.processTopfiForTest();
    const delegated = await instance.eventByMessageIdForTest(eventId);
    const expected = { t: "stage_expect", event_id: delegated?.topfi_id, job_id: "job_ownerhandoff",
      deadline_at: expect.any(Number) };
    await vi.waitFor(() => expect(ownerMessages).toContainEqual(expected));
    expect(firstMessages).not.toContainEqual(expected);

    first.send(JSON.stringify({ t: "topfi_msg", type: "done", event_id: delegated?.topfi_id,
      job_id: "job_ownerhandoff" }));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(first.readyState).toBe(WebSocket.OPEN);
    expect(await instance.eventByMessageIdForTest(eventId)).toMatchObject({
      status: "delegated", deadline_at: expect.any(Number)
    });

    owner.close();
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBe(firstHelloAt));
    await vi.waitFor(() => expect(firstMessages).toContainEqual(expected));

    first.close();
  });

  it("sends current stage expectations across cascading owner disconnects", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example"
    });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Topfi cascading stage owner handoff", enabled: true, priority: 1,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const first = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const firstMessages: Array<Record<string, unknown>> = [];
    first.addEventListener("message", (message) => {
      firstMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    first.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const firstHelloAt = await instance.ownerHelloAtForTest("overlay");

    const second = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const secondMessages: Array<Record<string, unknown>> = [];
    second.addEventListener("message", (message) => {
      secondMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    second.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(firstHelloAt ?? 0));
    const secondHelloAt = await instance.ownerHelloAtForTest("overlay");

    const third = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const thirdMessages: Array<Record<string, unknown>> = [];
    third.addEventListener("message", (message) => {
      thirdMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    third.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(secondHelloAt ?? 0));

    const eventId = "topfi-cascading-stage-owner-handoff";
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, Date.now(), {
      ...fixtureFor("channel.subscribe"), broadcaster_user_id: channelId
    });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: {
        id: "job_cascade01", event_id: eventId, state: "accepted",
        latest_end_at: new Date(Date.now() + 60_000).toISOString(), sent_to_widget: true
      } }]);
    await instance.processTopfiForTest();
    const delegated = await instance.eventByMessageIdForTest(eventId);
    const expected = { t: "stage_expect", event_id: delegated?.topfi_id, job_id: "job_cascade01",
      deadline_at: expect.any(Number) };
    await vi.waitFor(() => expect(thirdMessages).toContainEqual(expected));
    expect(firstMessages).not.toContainEqual(expected);
    expect(secondMessages).not.toContainEqual(expected);

    third.close();
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBe(secondHelloAt));
    await vi.waitFor(() => expect(secondMessages).toContainEqual(expected));

    second.close();
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBe(firstHelloAt));
    await vi.waitFor(() => expect(firstMessages).toContainEqual(expected));
    first.close();
  });

  it("restores a failed Topfi hold when the overlay owner socket reconnects", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example"
    });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Topfi reconnect hold", enabled: true, priority: 1,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const eventId = "topfi-failed-stage-reconnect";
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", eventId, Date.now(), {
      ...fixtureFor("channel.subscribe"), broadcaster_user_id: channelId
    });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: {
        id: "job_reconnect1", event_id: eventId, state: "accepted",
        latest_end_at: new Date(Date.now() + 60_000).toISOString(), sent_to_widget: true
      } }]);
    await instance.processTopfiForTest();
    const delegated = await instance.eventByMessageIdForTest(eventId);
    expect(delegated).toMatchObject({ status: "delegated", deadline_at: expect.any(Number) });

    await instance.setEventStatusForTest(eventId, "failed");
    overlay.close();
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeNull());

    const reconnectMessages: Array<Record<string, unknown>> = [];
    const reconnect = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    reconnect.addEventListener("message", (message) => {
      reconnectMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    reconnect.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await vi.waitFor(() => expect(reconnectMessages).toContainEqual({
      t: "stage_expect", event_id: delegated?.topfi_id, job_id: "job_reconnect1", deadline_at: expect.any(Number)
    }));

    reconnect.close();
  });

  it("recomputes the alarm after a completion relay releases the stage", async () => {
    vi.useFakeTimers();
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example"
    });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "alertwerk.sub", name: "Topfi relay alarm", enabled: true, priority: 1,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const overlayMessages: Array<Record<string, unknown>> = [];
    overlay.addEventListener("message", (message) => {
      overlayMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    const topfiMessageId = "relay-release-topfi";
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
    } }]);
    await instance.ingest("channel.subscribe", "1", topfiMessageId, Date.now(), {
      ...fixtureFor("channel.subscribe"), broadcaster_user_id: channelId
    });
    await instance.processTopfiForTest();
    await instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202,
      headers: { "content-type": "application/json" }, body: {
        id: "job_relaytest1", event_id: topfiMessageId, state: "accepted",
        latest_end_at: new Date(Date.now() + 60_000).toISOString(), sent_to_widget: true
      } }]);
    await instance.processTopfiForTest();
    const delegated = await instance.eventByMessageIdForTest(topfiMessageId);
    expect(delegated).toMatchObject({ status: "delegated", deadline_at: expect.any(Number) });

    const localMessageId = "relay-release-local";
    await instance.ingest("channel.follow", "2", localMessageId, Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "relay-viewer" }));
    const local = await instance.eventByMessageIdForTest(localMessageId);
    expect(local).toMatchObject({ status: "queued" });
    const holderBeforeDiscard = await instance.getStageHolder();
    overlay.send(JSON.stringify({ t: "topfi_msg", type: "discarded", event_id: delegated?.topfi_id,
      job_id: "job_relaytest1", sent_to_widget: true }));
    await vi.advanceTimersByTimeAsync(10);
    expect(overlay.readyState).toBe(WebSocket.OPEN);
    expect(await instance.getStageHolder()).toEqual(holderBeforeDiscard);
    await expect(instance.eventByMessageIdForTest(localMessageId)).resolves.toMatchObject({ status: "queued" });
    await instance.deleteAlarmForTest();
    await instance.suppressAlarmsForTest(false);

    // The history trigger stamps rows with the SQLite clock, which fake timers do not control.
    const databaseNow = () => runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) =>
      state.storage.sql.exec<{ at: number }>(
        "SELECT CAST((julianday('now') - (2440 * 1000 + 587.5)) * 864 * 1000 * 100 AS INTEGER) AS at").one().at);
    const relayAt = Date.now();
    const databaseRelayAt = await databaseNow();
    overlay.send(JSON.stringify({ t: "topfi_msg", type: "done", event_id: delegated?.topfi_id,
      job_id: "job_relaytest1" }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(topfiMessageId))
      .toMatchObject({ status: "delegated", deadline_at: null }));
    const wakeAt = await vi.waitFor(async () => {
      const at = await instance.getAlarmForTest();
      if (at === null) throw new Error("relay_alarm_not_scheduled");
      return at;
    });
    expect(wakeAt).toBeGreaterThanOrEqual(relayAt);
    expect(wakeAt).toBeLessThanOrEqual(Date.now());
    await fireAlarmsNatively(stub);
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(localMessageId))
      .toMatchObject({ status: "playing", phase: "sent" }));

    const playingLocal = await instance.eventByMessageIdForTest(localMessageId);
    const history = JSON.parse(String(playingLocal?.history)) as Array<{
      status: string; phase: string | null; at: number
    }>;
    const reservedAt = history.find((entry) => entry.status === "playing" && entry.phase === "prep")?.at;
    expect(reservedAt).toBeDefined();
    expect(reservedAt).toBeGreaterThanOrEqual(databaseRelayAt);
    expect(reservedAt).toBeLessThanOrEqual(await databaseNow());
    await vi.waitFor(() => expect(overlayMessages.some((message) => message.t === "alert" &&
      message.id === String(local?.seq))).toBe(true));
    overlay.close();
  });

  it("releases an uncertain Topfi reservation when a completion relay beats the POST response", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example"
    });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "channel.cheer", name: "Topfi early completion relay", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const eventId = "relay-done-before-post-response";
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 503,
      headers: { "content-type": "text/html" }, body: "gateway failure", delayMs: 500 }
    ]);
    await instance.ingest("channel.cheer", "1", eventId, Date.now(), {
      ...fixtureFor("channel.cheer"), broadcaster_user_id: channelId
    });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    const pendingPost = instance.processTopfiForTest();
    await vi.waitFor(async () => expect((await instance.fetchCallsForTest()).some((call) =>
      call.url.endsWith("/api/v1/events"))).toBe(true));
    expect(JSON.parse((await instance.eventByMessageIdForTest(eventId))?.plan as string).topfi)
      .toHaveProperty("may_play_until");

    overlay.send(JSON.stringify({ t: "topfi_msg", type: "done", event_id: eventId, job_id: "job_earlydone1" }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "delegated", deadline_at: null }));
    await pendingPost;

    const completed = await instance.eventByMessageIdForTest(eventId);
    expect(completed).toMatchObject({ status: "delegated", phase: null, deadline_at: null });
    expect(JSON.parse(completed?.plan as string).topfi).not.toHaveProperty("may_play_until");
    expect(JSON.parse(completed?.render as string)).toMatchObject({ topfi: { state: "done" } });
    expect(await instance.getStageHolder()).toBeNull();
    overlay.close();
  });

  it("releases a failed uncertain Topfi reservation when its completion relay arrives", async () => {
    const channelId = syntheticChannelId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channelId);
    await instance.setActionEnvironmentForTest({
      TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example,https://topfi-next.example"
    });
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key", api_url: "https://topfi.example",
      api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    expect((await instance.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }))).status).toBe(200);
    const rule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
        event_type: "channel.cheer", name: "Topfi completion after uncertainty", enabled: true, priority: 1,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
        expected_revision: 0
      })
    }));
    expect(rule.status).toBe(201);

    const overlay = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    const eventId = "relay-done-after-uncertain-failure";
    const occurredAt = Date.now();
    await instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: {
        ready: true, reason: null, busy: false, current_job: null, budget: { available: true }
      } },
      { path: "/api/v1/events", status: 503,
        headers: { "content-type": "text/html" }, body: "gateway failure" }
    ]);
    await instance.ingest("channel.cheer", "1", eventId, occurredAt, {
      ...fixtureFor("channel.cheer"), broadcaster_user_id: channelId
    });
    await instance.deleteAlarmForTest();
    await instance.processTopfiForTest();
    const held = await holdFetchRequest(instance, "/api/v1/events");
    const pendingPost = instance.processTopfiForTest();
    await held.reached();
    expect(JSON.parse((await instance.eventByMessageIdForTest(eventId))?.plan as string).topfi)
      .toHaveProperty("may_play_until");
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi-next.example/widget#key=replacement-widget-key", api_url: "https://topfi-next.example",
      api_key: "replacement-api-key" }, testActor)).toMatchObject({ ok: true });
    await held.release();
    await pendingPost;

    const heldFailure = await instance.eventByMessageIdForTest(eventId);
    expect(heldFailure).toMatchObject({ status: "failed", deadline_at: occurredAt + TOPFI_STAGE_DEADLINE_OFFSET_MS });
    expect(JSON.parse(heldFailure?.plan as string).topfi).toHaveProperty("may_play_until");
    overlay.send(JSON.stringify({ t: "topfi_msg", type: "done", event_id: eventId, job_id: "job_relaydone1" }));
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(eventId))
      .toMatchObject({ status: "delegated", deadline_at: null }));

    const completed = await instance.eventByMessageIdForTest(eventId);
    expect(JSON.parse(completed?.plan as string).topfi).not.toHaveProperty("may_play_until");
    expect(JSON.parse(completed?.render as string)).toMatchObject({ topfi: { state: "done" } });
    expect(await instance.getStageHolder()).toBeNull();
    overlay.close();
  });
});

/** Active channel whose sockets record what they receive. */
async function overlayStatusFixture() {
  const channelId = syntheticTwitchId();
  const stub = trackedChannelStub(channelId);
  const instance = stub as unknown as ChannelTestStub;
  await instance.activate(channelId);
  const connect = async (role: "overlay" | "goal" = "overlay", hello = true) => {
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, role);
    const messages: Array<Record<string, unknown>> = [];
    let pongs = 0;
    socket.addEventListener("message", (message) => {
      if (message.data === "pong") pongs += 1;
      else messages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
    });
    let helloAt = 0;
    if (hello) {
      const before = await instance.ownerHelloAtForTest(role) ?? 0;
      socket.send(JSON.stringify({ t: "hello", v: 1, ...(role === "overlay" ? { w: 1920, h: 1080 } : {}) }));
      await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest(role)).toBeGreaterThan(before));
      helloAt = (await instance.ownerHelloAtForTest(role))!;
    }
    const ping = async (): Promise<void> => {
      const before = pongs;
      socket.send("ping");
      await vi.waitFor(() => expect(pongs).toBe(before + 1));
    };
    return { socket, messages, helloAt, ping, received: (type: string) => messages.filter((message) => message.t === type) };
  };
  /** Everything the channel has sent so far has arrived: the pong travels behind it on the same socket. */
  const settle = async (...sockets: Array<{ ping(): Promise<void> }>): Promise<void> => {
    await instance.drainBackgroundWorkForTest();
    for (const socket of sockets) await socket.ping();
  };
  return { channelId, stub, instance, connect, settle };
}

describe("ChannelObject upgrade from schema 16", () => {
  type TrackedStub = ReturnType<typeof trackedChannelStub>;
  type AlertMessage = { id: string; delivery_id: string; deadline_ms: number; scene: Record<string, unknown> };
  // Shape of `render.trim` as a later version stores it (see "replays by the capability of the current owner").
  const trimFixture = { layers: [{ id: "clip", start_ms: 1_000, end_ms: 3_000, ms: 2_000 }], visual_ms: 2_000,
    visible_ms: 2_000, start_wait_ms: 2_000, audio_end_ms: null, end_uncertain: null, early_end: null, deadline_ms: 6_000 };

  function sql(stub: TrackedStub, query: string, ...bindings: unknown[]): Promise<Array<Record<string, unknown>>> {
    return runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) =>
      state.storage.sql.exec(query, ...bindings as SqlStorageValue[]).toArray());
  }

  function cheer(channelId: string): Record<string, unknown> {
    return fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: "viewer-schema-fallback" });
  }

  async function overlayFixture() {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.suppressAlarmsForTest(true);
    await instance.activate(channelId);
    const messages: Array<Record<string, unknown>> = [];
    const alerts = (): AlertMessage[] => messages.filter((message) => message.t === "alert") as unknown as AlertMessage[];
    const connect = async (): Promise<WebSocket> => {
      const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
      socket.addEventListener("message", (message) => {
        messages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
      });
      const before = await instance.ownerHelloAtForTest("overlay") ?? 0;
      socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
      await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(before));
      return socket;
    };
    /** Delivers the head of the queue, acknowledges it and returns what the overlay received. */
    const deliver = async (socket: WebSocket, messageId: string): Promise<AlertMessage> => {
      const before = alerts().length;
      await instance.processQueuedAlertForTest();
      await vi.waitFor(() => expect(alerts()).toHaveLength(before + 1));
      const alert = alerts().at(-1)!;
      expect(alert.id).toBe(String((await instance.eventByMessageIdForTest(messageId))?.seq));
      socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
      socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
      await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest(messageId))
        .toMatchObject({ status: "done" }));
      return alert;
    };
    return { channelId, stub, instance, alerts, connect, deliver };
  }

  async function listEvents(instance: ChannelTestStub, query = ""): Promise<{
    events: Array<Record<string, unknown>>; next_before: number | null;
  }> {
    const response = await instance.fetch(new Request(`https://channel.internal/events${query}`));
    expect(response.status).toBe(200);
    return await response.json() as { events: Array<Record<string, unknown>>; next_before: number | null };
  }

  async function ingestDoneFollow(instance: ChannelTestStub, channelId: string, messageId: string): Promise<number> {
    expect(await instance.ingest("channel.follow", "2", messageId, Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-event-list" }), { isTest: true }))
      .toBe("accepted");
    await instance.setEventStatusForTest(messageId, "done");
    const row = await instance.eventByMessageIdForTest(messageId);
    if (!row) throw new Error("event_fixture_missing");
    return Number(row.seq);
  }

  it("migrates schema 16 at the start and behaves as before", async () => {
    const { channelId, stub, instance, connect, deliver } = await overlayFixture();
    const videoId = await instance.insertMediaForTest("video", "clip");
    await sql(stub, "UPDATE media SET duration_ms = 8000 WHERE id = ?", videoId);
    const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    const clip: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: videoId, audio: false, loop: false,
      fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still,
      states: ["normal", "neutral"] };
    const standard = createStandardAlertDocument();
    const doc: AlertDocument = { ...standard, layers: [...standard.layers, clip],
      duration: { mode: "media", min_ms: 1_000, max_ms: 30_000, exact: true } };
    const created = await instance.fetch(new Request("https://channel.internal/alerts", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: "Schema-16-Video", doc, expected_revision: 0 })
    }));
    expect(created.status, await created.clone().text()).toBe(201);
    const alertId = (await alertInFirstScene(channelId, await created.json() as { id: number })).id;
    await setFallbackActions(instance, "channel.cheer", [{ type: "alert", alert_id: alertId }]);
    const firstSocket = await connect();
    expect(await instance.ingest("channel.cheer", "1", "schema-15-video", Date.now(), cheer(channelId),
      { isTest: true })).toBe("accepted");
    const onFifteen = await deliver(firstSocket, "schema-15-video");
    const mediaOnFifteen = await (await instance.fetch(new Request("https://channel.internal/media"))).json();

    await instance.prepareSchema16ForTest();
    await evictDurableObject(stub);
    await instance.suppressAlarmsForTest(true);
    expect((await instance.inspectSchema()).schemaVersion).toBe("22");

    const media = await instance.fetch(new Request("https://channel.internal/media"));
    expect(media.status).toBe(200);
    expect(await media.json()).toEqual(mediaOnFifteen);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const uploaded = await instance.fetch(new Request("https://channel.internal/media", {
      method: "POST", body: png as BodyInit,
      // Without an account: an upload asks the directory about the session of a person, and there is none here.
      headers: { "x-alertwerk-actor-kind": "admin_token", "content-type": "image/png",
        "content-length": String(png.byteLength), "x-aw-name": "bild.png" }
    }));
    expect(uploaded.status, await uploaded.clone().text()).toBe(201);
    const imageId = (await uploaded.json() as { id: number }).id;
    const renamed = await instance.fetch(new Request(`https://channel.internal/media/${String(imageId)}`, {
      method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ name: "Umbenannt" })
    }));
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ id: imageId, name: "Umbenannt", kind: "image" });
    const trimPatch = await instance.fetch(new Request(`https://channel.internal/media/${String(videoId)}`, {
      method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ trim_start_ms: 2_000, trim_end_ms: 5_000 })
    }));
    expect(trimPatch.status, await trimPatch.clone().text()).toBe(200);
    expect(await trimPatch.json()).toMatchObject({ id: videoId, trim_start_ms: 2_000, trim_end_ms: 5_000 });
    const secondSocket = await connect();
    expect(await instance.ingest("channel.cheer", "1", "schema-16-video", Date.now(), cheer(channelId),
      { isTest: true })).toBe("accepted");
    const onSixteen = await deliver(secondSocket, "schema-16-video");
    expect(onSixteen.scene).toEqual(onFifteen.scene);
    expect(onSixteen.deadline_ms).toBe(onFifteen.deadline_ms);
    expect(JSON.stringify(onSixteen)).not.toContain("trim");
    expect((await instance.inspectSchema()).schemaVersion).toBe("22");
    expect(await sql(stub, "SELECT trim_start_ms, trim_end_ms FROM media WHERE id = ?", videoId))
      .toEqual([{ trim_start_ms: 2_000, trim_end_ms: 5_000 }]);
  });

  it("still rejects versions above the tolerated one", async () => {
    const channelId = syntheticTwitchId();
    const stub = trackedChannelStub(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    await instance.prepareSchema16ForTest();
    await instance.runMigrationsForTest(false);
    expect((await instance.inspectSchema()).schemaVersion).toBe("22");

    await sql(stub, "UPDATE kv SET value = '24' WHERE key = 'schema_version'");
    // Caught inside the object: a rejected RPC call would also surface there as an unhandled error.
    const outcome = await runInDurableObject(stub, async (object: ChannelTestStub) => {
      try {
        await object.runMigrationsForTest(false);
        return "migrated";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }) as string;
    expect(outcome).toBe("invalid_schema_version");
    await sql(stub, "UPDATE kv SET value = '22' WHERE key = 'schema_version'");
  });

  it("replays the stored scene and ignores its trim", async () => {
    const { channelId, instance, alerts, connect } = await overlayFixture();
    const scene = { canvas: { w: 1920, h: 1080 }, layers: [], visible_ms: 4_000 };
    const source = await replaySource(instance, channelId, "trim-replay-source", "viewer-trim-replay", "Replay Viewer",
      scene);
    const stored = JSON.parse(String(source.render)) as Record<string, unknown>;
    await instance.setEventJsonRawForTest("trim-replay-source", "render",
      JSON.stringify({ ...stored, deadline_ms: 7_000, trim: trimFixture }));
    await connect();
    const response = await instance.fetch(new Request(
      `https://channel.internal/events/${String(source.seq)}/replay`, { method: "POST" }));
    expect(response.status).toBe(202);
    const replay = await response.json() as { seq: number };
    await instance.processQueuedAlertForTest();
    await vi.waitFor(() => expect(alerts()).toHaveLength(1));

    const alert = alerts()[0]!;
    expect(alert.id).toBe(String(replay.seq));
    expect(alert.scene).toEqual(scene);
    expect(alert.deadline_ms).toBe(7_000);
    expect(JSON.stringify(alert)).not.toContain("trim");
  });

  it("drops a stale trim when an event is delivered again", async () => {
    const { channelId, instance, connect, deliver } = await overlayFixture();
    expect(await instance.ingest("channel.cheer", "1", "trim-stale", Date.now(), cheer(channelId), { isTest: true }))
      .toBe("accepted");
    const queued = await instance.eventByMessageIdForTest("trim-stale");
    expect(queued).toMatchObject({ status: "queued" });
    const stored = queued?.render ? JSON.parse(String(queued.render)) as Record<string, unknown> : {};
    await instance.setEventJsonRawForTest("trim-stale", "render", JSON.stringify({ ...stored, trim: trimFixture }));

    await deliver(await connect(), "trim-stale");

    const render = JSON.parse(String((await instance.eventByMessageIdForTest("trim-stale"))?.render)) as
      Record<string, unknown>;
    expect(render).toHaveProperty("scene");
    expect(render).not.toHaveProperty("trim");
  });

  it("lists events without reading whole rows", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const plainSeq = await ingestDoneFollow(instance, channelId, "list-plain");
    const mediaSeq = await ingestDoneFollow(instance, channelId, "list-media");
    const replaySeq = await ingestDoneFollow(instance, channelId, "list-replay");
    const bigScene = { canvas: { w: 1920, h: 1080 }, visible_ms: 5_000,
      layers: [{ id: "big", type: "text", text: "x".repeat(1_500_000) }] };
    await instance.setEventJsonRawForTest("list-media", "render", JSON.stringify({ scene: bigScene, deadline_ms: 5_000,
      media_choice: { media_id: 7, name: "Clip", kind: "video" } }));
    await instance.setReplayOfForTest("list-replay", mediaSeq);

    const { events, next_before } = await listEvents(instance);
    expect(next_before).toBeNull();
    expect(events.map((entry) => entry.seq)).toEqual([replaySeq, mediaSeq, plainSeq]);
    for (const entry of events) {
      expect(Object.keys(entry)).toEqual(["seq", "message_id", "type", "version", "user_id", "user_login", "user_name",
        "summary", "received_at", "occurred_at", "status", "phase", "rule_id", "rule_record_id", "rule_revision", "rule_name",
        "choice_index", "blocked",
        "is_test", "delivery_id", "replay_of"]);
      const detail = await (await instance.fetch(new Request(`https://channel.internal/events/${String(entry.seq)}`)))
        .json() as { event: Record<string, unknown>; trace: { rules?: Array<{ id: unknown; name?: unknown }> } | null };
      const fields = Object.fromEntries(Object.entries(detail.event)
        .filter(([key]) => key !== "payload" && key !== "replayed_by"));
      expect(entry).toMatchObject(fields);
      const matched = detail.trace?.rules?.find((rule) => rule.id === detail.event.rule_id);
      expect(entry.rule_name).toBe(typeof matched?.name === "string" ? matched.name : null);
    }
    const [replay, withMedia, plain] = events as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
    expect(plain.summary).not.toContain("Clip");
    expect(withMedia.summary).toBe(`${String(plain.summary)} · Clip`);
    expect(replay.summary).toBe(plain.summary);
    expect([plain.replay_of, withMedia.replay_of, replay.replay_of]).toEqual([null, null, mediaSeq]);
  });

  it("lists events next to a broken row", async () => {
    const channelId = syntheticTwitchId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const ids = ["broken-valid-old", "broken-render", "broken-plan", "broken-valid-new"];
    const seqs: number[] = [];
    for (const id of ids) seqs.push(await ingestDoneFollow(instance, channelId, id));
    await instance.setEventJsonRawForTest("broken-render", "render", "{\"scene\":");
    await instance.setEventJsonRawForTest("broken-plan", "plan", "{\"replay_of\":");
    const newestFirst = [...seqs].reverse();

    const { events } = await listEvents(instance);
    expect(events.map((entry) => entry.seq)).toEqual(newestFirst);
    const summaries = new Set(events.map((entry) => entry.summary));
    expect(summaries.size).toBe(1);
    expect(events.map((entry) => entry.replay_of)).toEqual([null, null, null, null]);
    for (const limit of [1, 2, 3]) {
      const listed: unknown[] = [];
      let before: number | null = null;
      do {
        const page = await listEvents(instance, `?limit=${String(limit)}${before === null ? "" : `&before=${String(before)}`}`);
        listed.push(...page.events.map((entry) => entry.seq));
        before = page.next_before;
      } while (before !== null);
      expect(listed).toEqual(newestFirst);
    }
  });
});

/** A channel whose alarm runs only on demand, with overlay pages and test raids that need no network. */
async function playbackChannel(channelId: string) {
  const stub = trackedChannelStub(channelId);
  const instance = stub as unknown as ChannelTestStub;
  /** Opens a page; it is the current one when this returns. */
  const openPage = async () => {
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    const before = await instance.ownerHelloAtForTest("overlay") ?? 0;
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(before));
    return { socket, of: (type: string) => messages.filter((message) => message.t === type) };
  };
  /** Queues a raid and leaves an alarm for `runDurableObjectAlarm`. */
  const raid = async (id: string): Promise<void> => {
    expect(await instance.ingest("channel.raid", "1", id, Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true })).toBe("accepted");
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
  };
  return { stub, instance, openPage, raid };
}

async function openSocket(
  stub: { fetch(request: Request): Promise<Response>; activate(channelId: string): Promise<unknown>;
    getLinkGenerations?(): Promise<{ overlay: number; goal: number }> },
  channelId: string,
  role: "overlay" | "goal",
  counter?: string,
): Promise<WebSocket> {
  await stub.activate(channelId);
  const code = role === "overlay" ? "o" : "g";
  const generations = await stub.getLinkGenerations?.();
  const token = await signLink(workerEnv.LINK_KEY!, channelId, code, generations?.[role] ?? 0);
  const counterQuery = role === "goal" && counter ? `&c=${encodeURIComponent(counter)}` : "";
  const response = await stub.fetch(new Request(`https://alertwerk.test/ws?r=${role}${counterQuery}`, {
    headers: {
      upgrade: "websocket",
      "sec-websocket-protocol": `alertwerk.v1, tok.${token}`
    }
  }));
  expect(response.status).toBe(101);
  const socket = (response as Response & { webSocket: WebSocket }).webSocket;
  socket.accept();
  testSockets.add(socket);
  return socket;
}

describe("configurable queue and chat limits", () => {
  const putConfig = (instance: ChannelTestStub, body: Record<string, unknown>) =>
    instance.fetch(new Request("https://channel.internal/config", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body)
    }));

  it("stores valid limits and keeps the rest of the config", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const read = async () => await (await instance.fetch(new Request("https://channel.internal/config"))).json() as
      { config: Record<string, unknown>; revision: number };
    const before = await read();
    expect(before.config).toMatchObject({ queue_max: 20, chat_global_cap_per_min: 10 });
    const response = await putConfig(instance, { expected_revision: before.revision, queue_max: 100,
      chat_global_cap_per_min: 1_000 });
    expect(response.status, await response.clone().text()).toBe(200);
    const after = await read();
    expect(after.config).toMatchObject({ queue_max: 100, chat_global_cap_per_min: 1_000, timezone: before.config.timezone });
    const low = await putConfig(instance, { expected_revision: after.revision, queue_max: 1, chat_global_cap_per_min: 1 });
    expect(low.status).toBe(200);
    expect((await read()).config).toMatchObject({ queue_max: 1, chat_global_cap_per_min: 1 });
  });

  it("rejects out-of-range and non-integer limits with field errors", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const { revision } = await (await instance.fetch(new Request("https://channel.internal/config"))).json() as
      { revision: number };
    for (const [field, values] of [["queue_max", [0, 101, 2.5, "5", null, -1]],
      ["chat_global_cap_per_min", [0, 1_001, 2.5, "5", null, -1]]] as const) {
      for (const value of values) {
        const response = await putConfig(instance, { expected_revision: revision, [field]: value });
        expect(response.status, `${field}=${String(value)}`).toBe(400);
        expect(await response.json()).toMatchObject({ error: "validation_failed",
          fields: [expect.objectContaining({ field, code: "range" })] });
      }
    }
    const unknown = await putConfig(instance, { expected_revision: revision, something_else: 1 });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ fields: [expect.objectContaining({ field: "something_else", code: "unknown_key" })] });
    const unchanged = await (await instance.fetch(new Request("https://channel.internal/config"))).json() as
      { config: Record<string, unknown>; revision: number };
    expect(unchanged.revision).toBe(revision);
    expect(unchanged.config).toMatchObject({ queue_max: 20, chat_global_cap_per_min: 10 });
  });

  it("applies a limit saved through PUT /config to the queue", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const { revision } = await (await instance.fetch(new Request("https://channel.internal/config"))).json() as
      { revision: number };
    expect((await putConfig(instance, { expected_revision: revision, queue_max: 1 })).status).toBe(200);
    expect((await instance.insertFixtureEvents({ count: 1, status: "queued", priority: 1 })).rejected).toBe(false);
    const alerts = await (await instance.fetch(new Request("https://channel.internal/alerts"))).json() as
      { alerts: Array<{ id: number }> };
    const ruleId = await createFollowRule(instance, { name: "Queue limit via config", conditions: [],
      actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] });
    await instance.ingest("channel.follow", "2", "limit-over-queue", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: syntheticTwitchId() }),
      { isTest: true, forceRuleId: ruleId });
    await expect(instance.eventByMessageIdForTest("limit-over-queue")).resolves.toMatchObject({ status: "expired" });
  });

  it("applies the chat cap saved through PUT /config", async () => {
    const channelId = syntheticChannelId();
    const instance = channel(channelId);
    await instance.activate(channelId);
    const { revision } = await (await instance.fetch(new Request("https://channel.internal/config"))).json() as
      { revision: number };
    expect((await putConfig(instance, { expected_revision: revision, chat_global_cap_per_min: 1 })).status).toBe(200);
    const ruleResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Cap via config", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [{ type: "chat_reply", mode: "fixed", text: "Hi" }], choices: [], expected_revision: 0 })
    }));
    expect(ruleResponse.status).toBe(201);
    const chat = (messageId: string) => ({
      ...fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: syntheticTwitchId() }),
      message_id: messageId, badges: []
    });
    expect(await instance.ingest("channel.chat.message", "1", "cap-first", Date.now(), chat("cap-first"))).toBe("accepted");
    expect(await instance.ingest("channel.chat.message", "1", "cap-second", Date.now() + 1, chat("cap-second"))).toBe("silent");
  });
});
