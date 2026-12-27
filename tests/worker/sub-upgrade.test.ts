import { afterEach, describe, expect, it, vi } from "vitest";
import { applySubNotice, detectSubUpgrade, eventPlaceholders } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { EVENTSUB_DEFINITIONS } from "../../src/twitch";
import { SUB_NOTICE_HOLD_MS, SUB_NOTICE_TTL_MS, SUB_SNAPSHOT_RETRY_MS, SUB_SWITCH_GRACE_MS } from "../../src/channel";
import { env } from "cloudflare:test";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { cleanupWorkerTestEnvironment, holdFetchRequest } from "./test-lifecycle";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test-internal";

interface SubStateFixture {
  user_id: string;
  login?: string | null;
  tier: "1000" | "2000" | "3000";
  source: "paid" | "gift" | "prime";
  ended_at?: number | null;
  updated_at: number;
  source_event_at?: number;
}

interface UpgradeChannel {
  deferPendingEvalAdoptionForTest(): Promise<void>;
  pendingEvalAdoptionWaitingForTest(): Promise<boolean>;
  resumePendingEvalAdoptionForTest(): Promise<void>;
  alarm(): Promise<void>;
  activate(channelId: string): Promise<boolean>;
  setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<void>;
  onRevocation(type: string, version: string, condition: Record<string, unknown>, status: string,
    subscriptionId: string): Promise<"ignored" | "handled" | "retry">;
  eventSubTypes(): Promise<string[]>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    options?: unknown): Promise<string>;
  setEventSubState(state: { ids: string[]; observedIds?: string[];
    enabledTypesById?: Record<string, string> }): Promise<void>;
  beginEventSubReconcile(waitForLease?: boolean): Promise<{ generation: number;
    state: { ids: string[]; enabledTypesById?: Record<string, string> }; leaseId: string } | null>;
  persistEventSubState(generation: number,
    state: { ids: string[]; enabledTypesById?: Record<string, string> }): Promise<boolean>;
  endEventSubReconcile(leaseId: string, completed?: boolean): Promise<void>;
  setEventSubRetryForTest(attempt: number, delayMs: number): Promise<void>;
  noteSubscriptionCoverageFailures(generation: number, types: string[]): Promise<boolean>;
  setSubStateForTest(rows: SubStateFixture[]): Promise<void>;
  subStateForTest(): Promise<Array<SubStateFixture & { source_event_at: number }>>;
  rowCountsForTest(): Promise<Record<string, number>>;
  statsForTest(): Promise<Array<{ session_id: number; event_type: string; n: number; amount: number }>>;
  storeUserToken(channelId: string, token: { accessToken: string; refreshToken: string; expiresAt: number;
    scopes: string[] }, actor: ChangeActor): Promise<{ ok: boolean; error?: string }>;
  setUserAccessTokenForTest(token: string): Promise<void>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
    error?: string; delayMs?: number }>): Promise<void>;
  deferFetchRequestForTest(path: string): Promise<void>;
  waitForFetchRequestForTest(): Promise<void>;
  resumeFetchRequestForTest(): Promise<void>;
  fetchCallsForTest(): Promise<Array<{ url: string; method: string }>>;
  refreshSubSnapshotForTest(now?: number, deadlineAt?: number): Promise<void>;
  processSubscriptionEndReconciliationsForTest(now?: number): Promise<void>;
  processSubscriptionMessageReconciliationsForTest(now?: number): Promise<void>;
  scheduleSubSnapshotForTest(now?: number, deadlineAt?: number): Promise<void>;
  waitForSubSnapshotForTest(): Promise<void>;
  subSnapshotForTest(): Promise<Record<string, unknown> | null>;
  installVersion11RuleFixtureForTest(rows: Array<Record<string, unknown>>, counters?: string[]): Promise<void>;
  runMigrationsForTest(scheduleAuxReconcile?: boolean): Promise<void>;
  fetch(request: Request): Promise<Response>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  stripSubscriptionNoticeDeadlineForTest(messageId: string): Promise<void>;
  prepareReleasedSubNoticeHoldForTest(messageId: string, deadlineAt: number, noticeReceivedAt: number): Promise<void>;
  setSubNoticeReceivedAtForTest(userId: string, tierKey: string, receivedAt: number): Promise<void>;
  setSubMergeForTest(userId: string, firstReceivedAt: number, messageId: string): Promise<void>;
  processPendingEvaluationsForTest(now?: number): Promise<void>;
  suppressPendingEvalAlarmForTest(suppress: boolean): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  scheduleAlarmForTest(at: number): Promise<void>;
  drainManualOperationsForTest(): Promise<void>;
  setAlarmSuppressionForTest(suppress: boolean): Promise<void>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  deleteAlarmForTest(): Promise<void>;
  barrierEdgesForTest(): Promise<Array<{ dependentSeq: number; predecessorSeq: number }>>;
  arrivalSequencesForTest(): Promise<{ seen: number[]; events: number[]; reconciliations: number[];
    invalidEventReferences: number }>;
  trim(now: number): Promise<number>;
  nextWakeForTest(now: number): Promise<void>;
  totalSqlRowsWrittenForTest(): Promise<number>;
}

const upgradeTestChannels = new Set<UpgradeChannel>();

function channel(name: string): UpgradeChannel {
  const instance = env.CHANNEL.getByName(name) as unknown as UpgradeChannel;
  upgradeTestChannels.add(instance);
  return instance;
}

function expectBarrierGraphAcyclic(edges: Array<{ dependentSeq: number; predecessorSeq: number }>): void {
  const predecessors = new Map<number, number[]>();
  for (const edge of edges) {
    expect(edge.predecessorSeq).toBeLessThan(edge.dependentSeq);
    const incoming = predecessors.get(edge.dependentSeq) ?? [];
    incoming.push(edge.predecessorSeq);
    predecessors.set(edge.dependentSeq, incoming);
  }
  const visiting = new Set<number>();
  const visited = new Set<number>();
  const visit = (seq: number): boolean => {
    if (visiting.has(seq)) return false;
    if (visited.has(seq)) return true;
    visiting.add(seq);
    for (const predecessor of predecessors.get(seq) ?? []) if (!visit(predecessor)) return false;
    visiting.delete(seq);
    visited.add(seq);
    return true;
  };
  for (const edge of edges) expect(visit(edge.dependentSeq)).toBe(true);
}

function expectArrivalSequencesValid(sequences: Awaited<ReturnType<UpgradeChannel["arrivalSequencesForTest"]>>): void {
  const seen = new Set<number>();
  for (const sequence of sequences.seen) {
    expect(Number.isSafeInteger(sequence) && sequence > 0).toBe(true);
    expect(seen.has(sequence)).toBe(false);
    seen.add(sequence);
  }
  for (const sequence of [...sequences.events, ...sequences.reconciliations]) {
    expect(Number.isSafeInteger(sequence) && sequence > 0).toBe(true);
  }
  expect(sequences.invalidEventReferences).toBe(0);
}

async function storeSnapshotToken(instance: UpgradeChannel, channelId: string,
  scopes = ["channel:read:subscriptions"]): Promise<void> {
  await instance.activate(channelId);
  await instance.storeUserToken(channelId, { accessToken: "fixture-access-token", refreshToken: "fixture-refresh-token",
    expiresAt: Date.now() + 60_000, scopes }, testActor);
  await instance.setUserAccessTokenForTest("fixture-access-token");
}

function helixSubscription(userId: string, tier = "1000", isGift = false): Record<string, unknown> {
  return { user_id: userId, user_login: `fixture_${userId}`, tier, is_gift: isGift };
}

async function addUpgradeRule(instance: UpgradeChannel, cooldownSeconds = 0,
  minimumDurationMonths?: number): Promise<number> {
  const response = await instance.fetch(new Request("https://channel.internal/rules", {
    method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: "alertwerk.sub", name: "Upgrade fixture", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
        { field: "ctx.upgrade", op: "eq", value: true },
        ...(minimumDurationMonths === undefined ? [] : [{ field: "ctx.duration_months", op: "gte",
          value: minimumDurationMonths }])] }, text_override: null,
      cooldown_s: cooldownSeconds, cooldown_scope: "rule", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
      expected_revision: 0 })
  }));
  if (response.status !== 201) throw new Error(`upgrade_rule_fixture_failed:${response.status}:${await response.text()}`);
  return (await response.json() as { id: number }).id;
}

async function addDurationRule(instance: UpgradeChannel, minimumDurationMonths: number): Promise<number> {
  const response = await instance.fetch(new Request("https://channel.internal/rules", {
    method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: "alertwerk.sub", name: "Duration fixture", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
        { field: "ctx.duration_months", op: "gte", value: minimumDurationMonths }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
  }));
  if (response.status !== 201) throw new Error(`duration_rule_fixture_failed:${response.status}:${await response.text()}`);
  return (await response.json() as { id: number }).id;
}

async function addBasicRule(instance: UpgradeChannel, eventType: "channel.subscribe" | "channel.subscription.message",
  name: string, conditions: Array<Record<string, unknown>>, actions: Array<Record<string, unknown>>): Promise<number> {
  const response = await instance.fetch(new Request("https://channel.internal/rules", {
    method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: "alertwerk.sub", name, enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq",
        value: eventType === "channel.subscribe" ? "new" : "renewal" }, ...conditions] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: actions.some((action) => action.type === "alert" || action.type === "topfi") ? [] : actions,
      choices: actions.some((action) => action.type === "alert" || action.type === "topfi")
        ? [{ weight_pct: 100, actions }] : [], expected_revision: 0 })
  }));
  if (response.status !== 201) throw new Error(`basic_rule_fixture_failed:${response.status}:${await response.text()}`);
  return (await response.json() as { id: number }).id;
}

async function removeSubscribeFallbackCoverage(instance: UpgradeChannel): Promise<void> {
  const response = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
  const rules = await response.json() as { rules: Array<Record<string, unknown>> };
  const fallback = rules.rules.find((candidate) => candidate.is_fallback === true)!;
  const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(fallback.id)}`, {
    method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: fallback.event_type, name: fallback.name, enabled: true,
      priority: fallback.priority, conditions: fallback.conditions, text_override: fallback.text_override,
      cooldown_s: fallback.cooldown_s, cooldown_scope: fallback.cooldown_scope,
      always_actions: [{ type: "ignore", count_as: null }], choices: [],
      expected_revision: fallback.revision, expected_record_id: fallback.record_id })
  }));
  expect(updated.status).toBe(200);
}

async function addRemoteThenUpgradeRules(instance: UpgradeChannel): Promise<number> {
  for (const [priority, name, condition] of [
    [0, "Older accounts", { field: "ctx.account_age_days", op: "lte", value: 7 }],
    [1, "Prime upgrade", { field: "ctx.upgrade", op: "eq", value: true }]
  ] as const) {
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name, enabled: true, priority,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, condition] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    if (response.status !== 201) throw new Error(`remote_upgrade_rule_fixture_failed:${response.status}:${await response.text()}`);
    if (priority === 1) return (await response.json() as { id: number }).id;
    await response.body?.cancel();
  }
  throw new Error("remote_upgrade_rule_fixture_missing");
}

function subscribe(channelId: string, userId: string, tier: "1000" | "2000" | "3000" = "1000",
  isGift = false): Record<string, unknown> {
  return { ...fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: userId }), tier, is_gift: isGift };
}

async function configureSignals(instance: UpgradeChannel, channelId: string): Promise<void> {
  await instance.activate(channelId);
  // EventSub IDs and condition values are synthetic fixtures.
  await instance.setEventSubState({ ids: ["fixture-end-sub", "fixture-chat-sub"] });
}

function endSignal(channelId: string, userId: string, tier: "1000" | "2000" | "3000" = "1000",
  isGift = false): Record<string, unknown> {
  return { broadcaster_user_id: channelId, user_id: userId, tier, is_gift: isGift };
}

function chatSignal(channelId: string, userId: string, noticeType: string, details: Record<string, unknown>):
  Record<string, unknown> {
  return { broadcaster_user_id: channelId, chatter_user_id: userId, chatter_is_anonymous: false,
    notice_type: noticeType, ...(Object.keys(details).length > 0
      ? { [noticeType === "sub" ? "sub" : noticeType === "resub" ? "resub" : noticeType]: details } : {}) };
}

function signalOptions(channelId: string, kind: "end" | "chat"): Record<string, unknown> {
  return { eventSub: { subscriptionId: kind === "end" ? "fixture-end-sub" : "fixture-chat-sub",
    condition: kind === "end" ? { broadcaster_user_id: channelId } : { broadcaster_user_id: channelId, user_id: channelId } } };
}

async function addLateDurationEvidenceHold(instance: UpgradeChannel, ruleId: number, messageId: string,
  receivedAt: number, beforeRuleUpdate?: () => Promise<void>): Promise<number> {
  await instance.setFetchFixturesForTest([
    { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
    { path: "/helix/users", body: { data: [
      { id: "72", created_at: new Date(receivedAt - 3 * 24 * 60 * 60_000).toISOString() }
    ] } }
  ]);
  await instance.deferFetchRequestForTest("/helix/users");
  const processing = instance.processPendingEvaluationsForTest(receivedAt + 1);
  await instance.waitForFetchRequestForTest();
  await beforeRuleUpdate?.();

  const listed = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
  const rules = (await listed.json() as { rules: Array<Record<string, unknown>> }).rules;
  const rule = rules.find((candidate) => candidate.id === ruleId)!;
  const conditions = rule.conditions as { v: number; all: Array<Record<string, unknown>> };
  const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(ruleId)}`, {
    method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
      priority: rule.priority, conditions: { ...conditions, all: [
        ...conditions.all, { field: "ctx.duration_months", op: "gte", value: 1 }
      ] }, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
      cooldown_scope: rule.cooldown_scope, always_actions: rule.always_actions, choices: rule.choices,
      tts_user_text: rule.tts_user_text, expected_revision: rule.revision,
      expected_record_id: rule.record_id })
  }));
  expect(updated.status).toBe(200);

  await instance.resumeFetchRequestForTest();
  await processing;

  const held = await instance.eventByMessageIdForTest(messageId);
  const plan = JSON.parse(String(held?.plan)) as Record<string, unknown>;
  const deadline = Math.max(Date.now(), receivedAt + 1) + SUB_NOTICE_HOLD_MS;
  expect(held).toMatchObject({ status: "pending_eval" });
  expect(plan).toMatchObject({ notice_hold_required: true, notice_deadline_at: deadline,
    sub_family_barrier: true, notice_evidence_only: true });
  expect(plan.pending_fields).toContain("ctx.duration_months");
  return deadline;
}

afterEach(async () => {
  try {
    for (const instance of upgradeTestChannels) {
      expectBarrierGraphAcyclic(await instance.barrierEdgesForTest());
      expectArrivalSequencesValid(await instance.arrivalSequencesForTest());
    }
  } finally {
    await cleanupWorkerTestEnvironment(upgradeTestChannels, new Set(), new Set());
  }
});

describe("subscription upgrade derivation", () => {
  it("prefers active Prime and gift state before a tier increase", () => {
    expect(detectSubUpgrade({ tier: "1000", source: "prime", active: true }, "3000", true))
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000", known: true });
    expect(detectSubUpgrade({ tier: "2000", source: "gift", active: true }, "3000", true))
      .toMatchObject({ upgrade: true, kind: "gift", previous_tier: "2000", known: true });
  });

  it("detects only a higher tier from an active paid subscription", () => {
    expect(detectSubUpgrade({ tier: "1000", source: "paid", active: true }, "3000", true))
      .toEqual({ v: 1, upgrade: true, kind: "tier", previous_tier: "1000", duration_months: 1,
        known: true, notice: "none" });
    expect(detectSubUpgrade({ tier: "2000", source: "paid", active: false }, "3000", true))
      .toMatchObject({ upgrade: false, kind: "none", previous_tier: null, known: true });
    expect(detectSubUpgrade(null, "3000", false))
      .toEqual({ v: 1, upgrade: false, kind: "none", previous_tier: null, duration_months: 1,
        known: false, notice: "none" });
  });

  it("uses notice details for Prime and gift conversions and preserves multi-month duration", () => {
    const initial = detectSubUpgrade(null, "3000", false);

    expect(applySubNotice(initial, { kind: "prime", is_prime: false, duration_months: 4 }))
      .toEqual({ v: 1, upgrade: true, kind: "prime", previous_tier: "1000", duration_months: 4,
        duration_known: true, known: true, notice: "matched" });
    expect(applySubNotice(initial, { kind: "gift", is_prime: false, duration_months: null }))
      .toEqual({ v: 1, upgrade: true, kind: "gift", previous_tier: null, duration_months: 1,
        duration_known: false, known: true, notice: "matched" });
  });

  it("gives explicit conversion notices precedence over inferred subscription source", () => {
    const inferredPrime = detectSubUpgrade({ tier: "1000", source: "prime", active: true }, "3000", true);
    const inferredGift = detectSubUpgrade({ tier: "1000", source: "gift", active: true }, "3000", true);

    expect(applySubNotice(inferredPrime, { kind: "gift", is_prime: false, duration_months: 2 }))
      .toMatchObject({ upgrade: true, kind: "gift", previous_tier: "1000", duration_months: 2, notice: "matched" });
    expect(applySubNotice(inferredGift, { kind: "prime", is_prime: false, duration_months: 2 }))
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000", duration_months: 2, notice: "matched" });
  });

  it("sets Tier 1 as the prior tier when a Prime notice confirms the conversion", () => {
    const inferredTierUpgrade = detectSubUpgrade({ tier: "2000", source: "paid", active: true }, "3000", true);

    expect(applySubNotice(inferredTierUpgrade, { kind: "prime", is_prime: false, duration_months: 2 }))
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000", duration_months: 2 });
  });

  it("treats a Prime subscribe notice as a new Prime subscription and represents a timeout", () => {
    expect(applySubNotice(detectSubUpgrade(null, "1000", false), {
      kind: "sub", is_prime: true, duration_months: null
    })).toEqual({ v: 1, upgrade: false, kind: "none", previous_tier: null, duration_months: 1,
      duration_known: false, known: false, notice: "matched" });
    expect(applySubNotice(detectSubUpgrade({ tier: "1000", source: "paid", active: true }, "3000", true), null))
      .toEqual({ v: 1, upgrade: true, kind: "tier", previous_tier: "1000", duration_months: 1,
        duration_known: true, known: true, notice: "timeout" });
  });

  it("renders upgrade placeholders from the stamped subscribe payload", () => {
    expect(eventPlaceholders("channel.subscribe", {
      broadcaster_user_id: "fixture-channel", user_id: "fixture-viewer", tier: "3000", is_gift: false,
      alertwerk_sub: { v: 1, upgrade: true, kind: "tier", previous_tier: "1000", duration_months: 3,
        known: true, notice: "matched" }
    })).toMatchObject({ previous_tier: "Stufe 1", upgrade_kind: "Höhere Stufe", duration_months: 3 });
    expect(eventPlaceholders("channel.subscribe", {
      broadcaster_user_id: "fixture-channel", user_id: "fixture-viewer", tier: "3000", is_gift: false
    })).toMatchObject({ previous_tier: "", upgrade_kind: "", duration_months: "" });
  });

  it("fills months and bought months for new subscriptions and resubs", () => {
    const base = { broadcaster_user_id: "fixture-channel", user_id: "fixture-viewer", tier: "1000", is_gift: false };
    const stamp = { v: 1, upgrade: false, kind: "none", previous_tier: null, duration_months: 1, known: true,
      notice: "none" };
    const months = (event: Record<string, unknown>) => eventPlaceholders("channel.subscribe", event).months;

    expect(months(base)).toBe(1);
    expect(eventPlaceholders("channel.subscribe", { ...base, alertwerk_sub: { ...stamp, duration_months: 3 } }))
      .toMatchObject({ months: 1, duration_months: 3 });
    for (const kind of ["tier", "prime", "gift"]) {
      expect(months({ ...base, alertwerk_sub: { ...stamp, upgrade: true, kind } }), kind).toBe("");
    }
    expect(months({ ...base, alertwerk_sub: { ...stamp, prior_sub: true } })).toBe("");
    expect(months({ ...base, is_gift: true })).toBe("");

    const resub = fixtureFor("channel.subscription.message");
    expect(eventPlaceholders("channel.subscription.message", { ...resub, cumulative_months: 6, duration_months: 3 }))
      .toMatchObject({ months: 6, duration_months: 3 });
    expect(eventPlaceholders("channel.subscription.message", { ...resub, duration_months: undefined }).duration_months)
      .toBe("");
    expect(eventPlaceholders("channel.subscription.message", { ...resub, duration_months: 0 }).duration_months).toBe("");
  });

  it("leaves months empty when Alertwerk has already seen a subscription of the viewer", async () => {
    const instance = channel("sub-months-prior-subscription");
    await configureSignals(instance, "71");
    const now = Date.now();
    await instance.setSubStateForTest([
      { user_id: "73", tier: "1000", source: "paid", ended_at: now - 2 * SUB_SWITCH_GRACE_MS, updated_at: now - 60_000 },
      { user_id: "74", tier: "1000", source: "paid", ended_at: null, updated_at: now - 60_000 }
    ]);
    const months = async (messageId: string, userId: string, at: number,
      tier: "1000" | "3000" = "1000"): Promise<unknown> => {
      await instance.ingest("channel.subscribe", "1", messageId, at, subscribe("71", userId, tier));
      const row = await instance.eventByMessageIdForTest(messageId);
      return eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months;
    };

    expect(await months("fixture-months-first", "72", now)).toBe(1);
    expect(await months("fixture-months-returning", "73", now)).toBe("");
    expect(await months("fixture-months-upgrade", "74", now, "3000")).toBe("");
    // The state row is long gone, the viewer is still remembered as a former subscriber.
    await instance.setSubStateForTest([]);
    expect(await months("fixture-months-again", "72", Date.now() + 60_000)).toBe("");
  });

  it("keeps the first month of a held subscription and drops it when a resub notice contradicts it", async () => {
    for (const noticeType of ["sub", "resub"] as const) {
      const instance = channel(`sub-months-held-${noticeType}`);
      await configureSignals(instance, "71");
      await addUpgradeRule(instance);
      const now = Date.now();
      await instance.ingest("channel.subscribe", "1", "fixture-months-held", now, subscribe("71", "72"));
      expect(await instance.eventByMessageIdForTest("fixture-months-held")).toMatchObject({ status: "pending_eval" });
      await instance.ingest("channel.chat.notification", "1", "fixture-months-notice", now,
        chatSignal("71", "72", noticeType, { is_prime: false, duration_months: 1, sub_tier: "1000",
          ...(noticeType === "resub" ? { cumulative_months: 7 } : {}) }), signalOptions("71", "chat"));
      await instance.processPendingEvaluationsForTest(Date.now() + SUB_NOTICE_HOLD_MS + 1);

      const row = await instance.eventByMessageIdForTest("fixture-months-held");
      expect(row?.status).not.toBe("pending_eval");
      expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months, noticeType)
        .toBe(noticeType === "sub" ? 1 : "");
    }
  });

  it("remembers a resub notice that arrives before the subscription without touching rule conditions", async () => {
    for (const [cumulativeMonths, expected] of [[7, ""], [1, 1]] as const) {
      const instance = channel(`sub-months-early-notice-${cumulativeMonths}`);
      await configureSignals(instance, "71");
      const firstSubRule = await addBasicRule(instance, "channel.subscribe", "First sub", [
        { field: "ctx.first_sub", op: "eq", value: true }], [{ type: "alert", alert_id: 1 }]);
      const now = Date.now();
      await instance.ingest("channel.chat.notification", "1", "fixture-months-early-notice", now,
        chatSignal("71", "72", "resub", { is_prime: false, duration_months: 1, sub_tier: "1000",
          cumulative_months: cumulativeMonths }), signalOptions("71", "chat"));
      await instance.ingest("channel.subscribe", "1", "fixture-months-after-notice", now, subscribe("71", "72"));
      await instance.ingest("channel.subscribe", "1", "fixture-months-other-viewer", now, subscribe("71", "73"));

      const months = async (messageId: string) => eventPlaceholders("channel.subscribe",
        JSON.parse(String((await instance.eventByMessageIdForTest(messageId))?.payload))).months;
      expect(await months("fixture-months-after-notice"), String(cumulativeMonths)).toBe(expected);
      expect(await months("fixture-months-other-viewer")).toBe(1);
      expect(await instance.eventByMessageIdForTest("fixture-months-after-notice"))
        .toMatchObject({ rule_id: firstSubRule });
    }
  });

  it("recognizes an older resub that was delivered after the purchase time of the new subscription", async () => {
    const instance = channel("sub-months-late-resub");
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([]);
    const now = Date.now();
    await instance.ingest("channel.subscription.message", "1", "fixture-months-late-resub", now - 20_000,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000" });
    await instance.setSubStateForTest([]);
    await instance.ingest("channel.subscribe", "1", "fixture-months-late-purchase", now - 10_000, subscribe("71", "72"));

    const row = await instance.eventByMessageIdForTest("fixture-months-late-purchase");
    expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months).toBe("");
  });

  it("uses a resub notice for a subscription that waits only for remote data", async () => {
    for (const [arrival, cumulativeMonths, expected] of [["waiting", 7, ""], ["waiting", 1, 1], ["adopting", 7, ""]] as const) {
      const instance = channel(`sub-months-remote-${arrival}-${cumulativeMonths}`);
      await configureSignals(instance, "71");
      const rule = await addBasicRule(instance, "channel.subscribe", "Account age", [
        { field: "ctx.first_sub", op: "eq", value: true },
        { field: "ctx.account_age_days", op: "gte", value: 0 }], [{ type: "alert", alert_id: 1 }]);
      await instance.setFetchFixturesForTest([
        { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600 } },
        { path: "/helix/users", body: { data: [{ id: "72", created_at: "2020-01-01T00:00:00Z" }] } }
      ]);
      const now = Date.now();
      const notice = () => instance.ingest("channel.chat.notification", "1", "fixture-months-remote-notice", now,
        chatSignal("71", "72", "resub", { is_prime: false, duration_months: 1, sub_tier: "1000",
          cumulative_months: cumulativeMonths }), signalOptions("71", "chat"));
      await instance.ingest("channel.subscribe", "1", "fixture-months-remote", now, subscribe("71", "72"));
      const waiting = await instance.eventByMessageIdForTest("fixture-months-remote");
      expect(waiting).toMatchObject({ status: "pending_eval" });
      expect(JSON.parse(String(waiting?.plan))).not.toHaveProperty("notice_deadline_at");

      if (arrival === "waiting") {
        await notice();
        await instance.processPendingEvaluationsForTest();
      } else {
        await instance.deferPendingEvalAdoptionForTest();
        const evaluation = instance.processPendingEvaluationsForTest();
        await vi.waitFor(async () => expect(await instance.pendingEvalAdoptionWaitingForTest()).toBe(true));
        await notice();
        await instance.resumePendingEvalAdoptionForTest();
        await evaluation;
      }

      const row = await instance.eventByMessageIdForTest("fixture-months-remote");
      expect(row?.status).not.toBe("pending_eval");
      expect(row).toMatchObject({ rule_id: rule });
      expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months,
        `${arrival} ${cumulativeMonths}`).toBe(expected);
    }
  });

  it("uses an older resub that arrives while the subscription waits, without a second output", async () => {
    for (const [cumulativeMonths, expected] of [[7, ""], [1, 1]] as const) {
      const instance = channel(`sub-months-resub-while-waiting-${cumulativeMonths}`);
      await configureSignals(instance, "71");
      await addBasicRule(instance, "channel.subscribe", "Account age", [
        { field: "ctx.account_age_days", op: "gte", value: 0 }], [{ type: "alert", alert_id: 1 }]);
      await instance.setFetchFixturesForTest([
        { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600 } },
        { path: "/helix/users", body: { data: [{ id: "72", created_at: "2020-01-01T00:00:00Z" }] } }
      ]);
      const now = Date.now();
      await instance.ingest("channel.subscribe", "1", "fixture-months-waiting", now, subscribe("71", "72"));
      expect(await instance.eventByMessageIdForTest("fixture-months-waiting")).toMatchObject({ status: "pending_eval" });
      await instance.ingest("channel.subscription.message", "1", "fixture-months-older-resub", now - 20_000,
        { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }),
          cumulative_months: cumulativeMonths });
      for (let round = 0; round < 3; round += 1) await instance.processPendingEvaluationsForTest(Date.now() + round);

      const row = await instance.eventByMessageIdForTest("fixture-months-waiting");
      expect(row?.status).not.toBe("pending_eval");
      expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months, String(cumulativeMonths))
        .toBe(expected);
      const resub = await instance.eventByMessageIdForTest("fixture-months-older-resub");
      expect(resub).toMatchObject({ status: "ignored" });
      expect(String(resub?.trace)).toContain("merged_user");
    }
  });

  it("shows the first month when a snapshot run already holds the purchase itself", async () => {
    const page = (cursor?: string) => ({ path: "/helix/subscriptions",
      body: { data: cursor === undefined || cursor === "one" ? [helixSubscription("72")] : [],
        pagination: cursor === undefined ? {} : { cursor } } });
    const runs = {
      complete: [page()],
      running: [page("one"), page("two"), page("three")],
      failed: [page("one"), { path: "/helix/subscriptions", status: 500, body: {} }]
    };
    for (const [run, responses] of Object.entries(runs)) {
      const runAt = Date.now() - 1_000;
      for (const [purchase, eventAt, expected] of [["during", runAt + 500, 1],
        ["later", runAt + 60_000, run === "running" ? 1 : ""]] as const) {
        const instance = channel(`sub-months-snapshot-${run}-${purchase}`);
        await configureSignals(instance, "71");
        await storeSnapshotToken(instance, "71");
        // A viewer whom an earlier run found: this run has not reached them yet.
        await instance.setSubStateForTest([{ user_id: "73", tier: "1000", source: "paid", updated_at: runAt - 60_000,
          source_event_at: 0 }]);
        await instance.setFetchFixturesForTest(responses);
        await instance.refreshSubSnapshotForTest(runAt);
        expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
          .toMatchObject({ updated_at: runAt, source_event_at: 0 });
        const state = await instance.subSnapshotForTest();
        expect([state?.done_at === runAt, state?.run_at === runAt]).toEqual([run === "complete", run === "running"]);

        const months = async (userId: string) => {
          await instance.ingest("channel.subscribe", "1", `fixture-months-snapshot-${userId}`, eventAt, subscribe("71", userId));
          const row = await instance.eventByMessageIdForTest(`fixture-months-snapshot-${userId}`);
          return eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months;
        };
        expect(await months("72"), `${run} ${purchase}`).toBe(expected);
        if (run === "running") expect(await months("73"), `${run} ${purchase}, known before`).toBe("");
      }
    }
  });

  it("counts an unreconciled end of an unknown viewer without treating the purchase as an upgrade", async () => {
    const instance = channel("sub-months-pending-end");
    await configureSignals(instance, "71");
    const now = Date.now();
    await instance.ingest("channel.subscription.end", "1", "fixture-months-end", now - 60_000, endSignal("71", "72"),
      signalOptions("71", "end"));
    await instance.ingest("channel.subscribe", "1", "fixture-months-after-end", now, subscribe("71", "72"));

    const row = await instance.eventByMessageIdForTest("fixture-months-after-end");
    const payload = JSON.parse(String(row?.payload)) as Record<string, unknown>;
    expect(payload.alertwerk_sub).toMatchObject({ upgrade: false, kind: "none", known: false });
    expect(eventPlaceholders("channel.subscribe", payload).months).toBe("");
  });

  it("remembers a reconciled end while the viewer has already bought again", async () => {
    for (const [name, active, known] of [["unknown", true, false], ["snapshot", true, true],
      ["inactive", false, false]] as const) {
      const instance = channel(`sub-months-reconciled-end-${name}`);
      await configureSignals(instance, "71");
      await storeSnapshotToken(instance, "71");
      const now = Date.now();
      if (known) await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
        updated_at: now - 2 * SUB_SWITCH_GRACE_MS, source_event_at: 0 }]);
      await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions",
        body: { data: active ? [helixSubscription("72")] : [] } }]);
      await instance.ingest("channel.subscription.end", "1", "fixture-months-reconciled-end", now - 60_000,
        endSignal("71", "72"), signalOptions("71", "end"));
      await instance.processSubscriptionEndReconciliationsForTest(Date.now() + 1);
      expect((await instance.subStateForTest()).find((row) => row.user_id === "72"), name)
        .toMatchObject({ ended_at: active ? null : expect.any(Number) });
      const [openEnds, hints] = await runInDurableObject(instance, (_instance: unknown, { storage }: DurableObjectState) =>
        ["SELECT seq FROM sub_end_reconcile", "SELECT value FROM kv WHERE key = 'sub_resub_hints'"]
          .map((query) => storage.sql.exec(query).toArray().length)) as number[];
      expect(openEnds, name).toBe(0);

      await instance.ingest("channel.subscribe", "1", "fixture-months-bought-again", now - 1_000, subscribe("71", "72"));
      const row = await instance.eventByMessageIdForTest("fixture-months-bought-again");
      // An inactive viewer needs no hint: the end itself is in `sub_state`.
      expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months, name).toBe("");
      expect(hints, name).toBe(active ? 1 : 0);
    }
  });

  it("does not count a held subscription as its own predecessor, only earlier ones of the viewer", async () => {
    const instance = channel("sub-months-held-queue");
    await configureSignals(instance, "71");
    await addUpgradeRule(instance);
    // The purchase lies before the receipt, so the event's own history row is newer than its purchase time.
    const purchasedAt = Date.now() - 10_000;
    await instance.ingest("channel.subscribe", "1", "fixture-months-queue-first", purchasedAt, subscribe("71", "72"));
    expect(await instance.ingest("channel.subscribe", "1", "fixture-months-queue-first", purchasedAt,
      subscribe("71", "72"))).toBe("duplicate");
    await instance.ingest("channel.subscribe", "1", "fixture-months-queue-second", purchasedAt, subscribe("71", "72"));
    for (let round = 1; round <= 3; round += 1) {
      await instance.processPendingEvaluationsForTest(Date.now() + round * (SUB_NOTICE_HOLD_MS + 1));
    }

    const months = async (messageId: string) => {
      const row = await instance.eventByMessageIdForTest(messageId);
      expect(row?.status).not.toBe("pending_eval");
      return eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))).months;
    };
    expect(await months("fixture-months-queue-first")).toBe(1);
    expect(await months("fixture-months-queue-second")).toBe("");
  });

  it("renders the same months text for a new subscription and a resub in the rule preview", async () => {
    const instance = channel("sub-months-rule-preview");
    await instance.activate("71");
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Months preview", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: "im {months}. Monat, {duration_months} gekauft", cooldown_s: 0,
        cooldown_scope: "rule", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(response.status).toBe(201);
    const rule = await response.json() as { id: number };
    const preview = async (fields: Record<string, unknown>): Promise<unknown> => (await (await instance.fetch(
      new Request(`https://channel.internal/rules/${rule.id}/preview`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ fields }) }))).json() as
      { text: unknown }).text;

    expect(await preview({ "ctx.sub_kind": "new" })).toBe("im 1. Monat, 1 gekauft");
    expect(await preview({ "ctx.sub_kind": "renewal" })).toBe("im 6. Monat, 1 gekauft");
  });

  it("stamps synthetic subscription values before evaluating and rendering a rule preview", async () => {
    const instance = channel("sub-preview-upgrade-stamp");
    await instance.activate("71");
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Upgrade preview", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, { field: "ctx.upgrade", op: "eq", value: true }] },
        text_override: "{previous_tier} · {upgrade_kind} · {duration_months}", cooldown_s: 0,
        cooldown_scope: "rule", always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(response.status).toBe(201);
    const rule = await response.json() as { id: number };

    const preview = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}/preview`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fields: { "ctx.upgrade": true, "ctx.upgrade_kind": "prime",
        "ctx.previous_tier": "1000", "ctx.duration_months": 3 } })
    }));

    await expect(preview.json()).resolves.toMatchObject({ matched: true,
      conditions: [{ field: "ctx.sub_kind", matched: true }, { field: "ctx.upgrade", matched: true }],
      text: "Stufe 1 · Prime zu bezahlt · 3" });
  });

  it("routes subscription-end and chat notices into state without creating event rows", async () => {
    const instance = channel("sub-signal-routing");
    await instance.activate("71");
    await instance.setEventSubState({ ids: ["fixture-end-sub", "fixture-chat-sub"] });
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "gift", ended_at: null,
      updated_at: Date.now() }]);
    const endOptions = { eventSub: { subscriptionId: "fixture-end-sub", condition: { broadcaster_user_id: "71" } } };
    const chatOptions = { eventSub: { subscriptionId: "fixture-chat-sub", condition: {
      broadcaster_user_id: "71", user_id: "71"
    } } };
    const before = await instance.rowCountsForTest();

    await expect(instance.ingest("channel.subscription.end", "1", "fixture-end-message", Date.now(), {
      broadcaster_user_id: "71", user_id: "72", tier: "1000", is_gift: true
    }, endOptions)).resolves.toBe("silent");
    const ended = await instance.subStateForTest();
    expect(ended).toMatchObject([{ user_id: "72", source: "gift", tier: "1000", ended_at: expect.any(Number) }]);

    await expect(instance.ingest("channel.chat.notification", "1", "fixture-chat-message", Date.now(), {
      broadcaster_user_id: "71", chatter_user_id: "72", notice_type: "resub",
      resub: { is_prime: false, duration_months: 3 }
    }, chatOptions)).resolves.toBe("silent");
    const after = await instance.rowCountsForTest();
    expect(after).toMatchObject({ event: before.event, sub_notice: 1, seen_id: before.seen_id + 2, sub_state: 1 });
  });

  it("does not write state or dedupe rows for irrelevant or anonymous chat notifications", async () => {
    const instance = channel("sub-signal-filtering");
    await instance.activate("71");
    await instance.setEventSubState({ ids: ["fixture-chat-sub"] });
    const options = { eventSub: { subscriptionId: "fixture-chat-sub", condition: {
      broadcaster_user_id: "71", user_id: "71"
    } } };
    const before = await instance.rowCountsForTest();
    const writesBefore = await instance.totalSqlRowsWrittenForTest();

    await expect(instance.ingest("channel.chat.notification", "1", "fixture-irrelevant-notice", Date.now(), {
      broadcaster_user_id: "71", chatter_user_id: "72", notice_type: "raid"
    }, options)).resolves.toBe("silent");
    await expect(instance.ingest("channel.chat.notification", "1", "fixture-anonymous-notice", Date.now(), {
      broadcaster_user_id: "71", chatter_user_id: "72", chatter_is_anonymous: true, notice_type: "sub",
      sub: { is_prime: false }
    }, options)).resolves.toBe("silent");

    expect(await instance.rowCountsForTest()).toEqual(before);
    expect(await instance.totalSqlRowsWrittenForTest()).toBe(writesBefore);
  });

  it("returns duplicate for repeated signal deliveries without applying the effect twice", async () => {
    const instance = channel("sub-signal-duplicates");
    await instance.activate("71");
    await instance.setEventSubState({ ids: ["fixture-chat-sub"] });
    const options = { eventSub: { subscriptionId: "fixture-chat-sub", condition: {
      broadcaster_user_id: "71", user_id: "71"
    } } };
    const event = { broadcaster_user_id: "71", chatter_user_id: "72", notice_type: "sub",
      sub: { is_prime: false, duration_months: 1 } };

    await expect(instance.ingest("channel.chat.notification", "1", "fixture-chat-duplicate", Date.now(), event, options))
      .resolves.toBe("silent");
    const afterFirst = await instance.rowCountsForTest();
    await expect(instance.ingest("channel.chat.notification", "1", "fixture-chat-duplicate", Date.now(), event, options))
      .resolves.toBe("duplicate");
    expect(await instance.rowCountsForTest()).toEqual(afterFirst);
  });

  it("skips Helix and defers the first snapshot when no user token exists", async () => {
    const instance = channel("sub-snapshot-no-token");
    await instance.activate("71");
    const now = Date.now();

    await instance.refreshSubSnapshotForTest(now);

    expect(await instance.fetchCallsForTest()).toEqual([]);
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: now + SUB_SNAPSHOT_RETRY_MS });
    expect((await instance.subSnapshotForTest())?.done_at).toBeUndefined();
  });

  it("skips Helix when the stored user token lacks subscriptions scope", async () => {
    const instance = channel("sub-snapshot-no-scope");
    await storeSnapshotToken(instance, "71", ["user:read:chat"]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.refreshSubSnapshotForTest(Date.now());

    expect(await instance.fetchCallsForTest()).toEqual([]);
    expect((await instance.subSnapshotForTest())?.done_at).toBeUndefined();
  });

  it("keeps a subscriber skipped by a barrier present across snapshot pages", async () => {
    const instance = channel("sub-snapshot-skipped-barrier-user");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    await addBasicRule(instance, "channel.subscription.message", "Ignore state hint", [],
      [{ type: "ignore", count_as: null }]);
    const purchaseAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: purchaseAt - 10_000 }]);
    await instance.ingest("channel.subscription.message", "1", "fixture-snapshot-newer-message", purchaseAt + 1,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "2000" });
    await instance.ingest("channel.subscribe", "1", "fixture-snapshot-barrier-subscribe", purchaseAt,
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-snapshot-barrier-subscribe");
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(pending?.plan))).toMatchObject({ sub_family_barrier: true });
    const deadlineAt = Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until);
    const runAt = purchaseAt + 100;
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions", body: { data: [helixSubscription("72")],
        pagination: { cursor: "fixture-snapshot-skip-page-one" } } },
      { path: "/helix/subscriptions", body: { data: [],
        pagination: { cursor: "fixture-snapshot-skip-page-two" } } },
      { path: "/helix/subscriptions", body: { data: [],
        pagination: { cursor: "fixture-snapshot-skip-page-three" } } },
      { path: "/helix/subscriptions", body: { data: [], pagination: {} } }
    ]);

    await instance.refreshSubSnapshotForTest(runAt);
    expect(await instance.subSnapshotForTest()).toMatchObject({ run_at: runAt,
      cursor: "fixture-snapshot-skip-page-three", held_users: ["72"] });
    await instance.processPendingEvaluationsForTest(deadlineAt + 1);
    expect(await instance.eventByMessageIdForTest("fixture-snapshot-barrier-subscribe"))
      .toMatchObject({ status: "queued" });

    await instance.refreshSubSnapshotForTest(runAt + 1_000);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null });
    expect(await instance.subSnapshotForTest()).toMatchObject({ done_at: runAt + 1_000,
      next_at: runAt + 1_000 + SUB_SNAPSHOT_RETRY_MS });
  });

  it("invalidates the subscription baseline and schedules a snapshot when signal coverage resumes", async () => {
    const instance = channel("sub-snapshot-resume-after-suspension");
    await instance.activate("71");
    await addUpgradeRule(instance);
    const priorAt = Date.now() - 20_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "gift", ended_at: null,
      updated_at: priorAt }]);

    await instance.setSuspended(true, null, testActor);
    await instance.setSuspended(false, null, testActor);
    await instance.ingest("channel.subscribe", "1", "fixture-paid-sub-after-resume", Date.now(),
      subscribe("71", "72", "2000"));

    const resumed = await instance.eventByMessageIdForTest("fixture-paid-sub-after-resume");
    expect(JSON.parse(String(resumed?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", previous_tier: null });
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: expect.any(Number) });
  });

  it("invalidates the subscription baseline when migration twelve expands EventSub coverage", async () => {
    const channelId = "71";
    const instance = channel("sub-migration-expands-coverage");
    await storeSnapshotToken(instance, channelId);
    await instance.installVersion11RuleFixtureForTest([
      { event_type: "channel.subscribe", position: 0, name: "New sub", conditions: { v: 1, all: [] },
        always_actions: [{ type: "alert", alert_id: 1 }], choices: [] },
      { event_type: "channel.subscribe", position: 1, name: "Sonst neu", is_fallback: true,
        conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] }
    ]);
    const previousCoverage = ["channel.subscribe", "channel.subscription.end", "channel.chat.notification"];
    await instance.setEventSubState({ ids: previousCoverage,
      enabledTypesById: Object.fromEntries(previousCoverage.map((type) => [type, type])) });
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(Date.now());
    expect(await instance.subSnapshotForTest()).toMatchObject({ done_at: expect.any(Number) });
    expect(await instance.subSnapshotForTest()).not.toHaveProperty("baseline_stale");
    expect(await instance.eventSubTypes()).not.toContain("channel.subscription.message");

    await instance.runMigrationsForTest(false);

    expect(await instance.eventSubTypes()).toContain("channel.subscription.message");
    expect(await instance.subSnapshotForTest()).toMatchObject({ baseline_stale: true });
  });

  it("keeps pre-gap end reconciliation from restoring a stale baseline", async () => {
    const instance = channel("sub-snapshot-resume-stale-end-reconcile");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const upgradeRuleId = await addUpgradeRule(instance);
    const priorAt = Date.now() - SUB_SWITCH_GRACE_MS - 1;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt }]);
    await instance.ingest("channel.subscription.end", "1", "fixture-end-before-baseline-reset", Date.now(),
      endSignal("71", "72"), signalOptions("71", "end"));
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const fallback = rules.rules.find((candidate) => candidate.is_fallback === true)!;
    const fallbackUpdate = await instance.fetch(new Request(`https://channel.internal/rules/${String(fallback.id)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: fallback.event_type, name: fallback.name, enabled: true,
        priority: fallback.priority, conditions: fallback.conditions, text_override: fallback.text_override,
        cooldown_s: fallback.cooldown_s, cooldown_scope: fallback.cooldown_scope,
        always_actions: [{ type: "ignore", count_as: null }], choices: [],
        expected_revision: fallback.revision, expected_record_id: fallback.record_id })
    }));
    expect(fallbackUpdate.status).toBe(200);
    const upgradeRule = rules.rules.find((candidate) => candidate.id === upgradeRuleId)!;
    const deleted = await instance.fetch(new Request(`https://channel.internal/rules/${upgradeRuleId}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: upgradeRule.revision, expected_record_id: upgradeRule.record_id })
    }));
    expect(deleted.status).toBe(204);
    await addUpgradeRule(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);
    await instance.processSubscriptionEndReconciliationsForTest(Date.now() + 1);

    const state = (await instance.subStateForTest()).find((row) => row.user_id === "72");
    expect(state).toMatchObject({ tier: "1000" });
    expect(state?.ended_at).toBeLessThan(Date.now() - SUB_SWITCH_GRACE_MS);
  });

  it("refreshes the subscription baseline when subscription signal coverage returns", async () => {
    const instance = channel("sub-snapshot-coverage-gap-resume");
    await storeSnapshotToken(instance, "71");
    const completedAt = Date.now() - 20_000;
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(completedAt);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: completedAt - 1 }]);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const fallback = rules.rules.find((candidate) => candidate.is_fallback === true)!;
    const disabled = await instance.fetch(new Request(`https://channel.internal/rules/${String(fallback.id)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: fallback.event_type, name: fallback.name, enabled: true,
        priority: fallback.priority, conditions: fallback.conditions, text_override: fallback.text_override,
        cooldown_s: fallback.cooldown_s, cooldown_scope: fallback.cooldown_scope,
        always_actions: [{ type: "ignore", count_as: null }], choices: [],
        expected_revision: fallback.revision, expected_record_id: fallback.record_id })
    }));
    expect(disabled.status).toBe(200);
    expect(await instance.eventSubTypes()).not.toContain("channel.subscribe");
    await addUpgradeRule(instance);
    expect(await instance.eventSubTypes()).toContain("channel.subscribe");
    await instance.ingest("channel.subscribe", "1", "fixture-subscribe-after-coverage-gap", Date.now(),
      subscribe("71", "72", "3000"));

    const event = await instance.eventByMessageIdForTest("fixture-subscribe-after-coverage-gap");
    expect(JSON.parse(String(event?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", previous_tier: null });
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: expect.any(Number) });
  });

  it("invalidates a stale subscription baseline after authorization revocation and reauthorization", async () => {
    const instance = channel("sub-snapshot-reauthorization");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const completedAt = Date.now() - 20_000;
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(completedAt);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: completedAt - 1 }]);
    await (env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>
    }).touchUser("71", "reauthorize_fixture");
    await instance.setEventSubState({ ids: ["fixture-subscribe"] });

    await expect(instance.onRevocation("channel.subscribe", "1", { broadcaster_user_id: "71" },
      "authorization_revoked", "fixture-subscribe")).resolves.toBe("handled");
    const stored = await instance.storeUserToken("71", { accessToken: "fixture-access-token",
      refreshToken: "fixture-refresh-token", expiresAt: Date.now() + 60_000,
      scopes: ["channel:read:subscriptions"] }, testActor);
    expect(stored.ok).toBe(true);
    await instance.setUserAccessTokenForTest("fixture-access-token");
    await expect(instance.activate("71")).resolves.toBe(true);

    await instance.ingest("channel.subscribe", "1", "fixture-after-reauthorization", Date.now(),
      subscribe("71", "72", "2000"));

    const resumed = await instance.eventByMessageIdForTest("fixture-after-reauthorization");
    expect(JSON.parse(String(resumed?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", previous_tier: null });
    expect(await instance.subSnapshotForTest()).toMatchObject({ baseline_stale: true,
      next_at: expect.any(Number) });
  });

  it("pages at most three subscriptions per tick and only ends old rows after completion", async () => {
    const instance = channel("sub-snapshot-pages");
    await storeSnapshotToken(instance, "71");
    const now = Date.now();
    await instance.setSubStateForTest([
      { user_id: "90", tier: "1000", source: "paid", ended_at: null, updated_at: now - 1 },
      { user_id: "91", tier: "1000", source: "paid", ended_at: null, updated_at: now - 1 },
      { user_id: "92", tier: "3000", source: "gift", ended_at: null, updated_at: now + 1 }
    ]);
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions", body: { data: [helixSubscription("71"), helixSubscription("72")],
        pagination: { cursor: "fixture-page-one" } } },
      { path: "/helix/subscriptions", body: { data: [helixSubscription("90", "2000"),
        helixSubscription("92", "1000")], pagination: { cursor: "fixture-page-two" } } },
      { path: "/helix/subscriptions", body: { data: [helixSubscription("73")],
        pagination: { cursor: "fixture-page-three" } } },
      { path: "/helix/subscriptions", body: { data: [helixSubscription("74")], pagination: {} } }
    ]);

    await instance.refreshSubSnapshotForTest(now);
    expect((await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname === "/helix/subscriptions"))
      .toHaveLength(3);
    expect(await instance.subSnapshotForTest()).toMatchObject({ run_at: expect.any(Number), cursor: "fixture-page-three",
      next_at: now + 1_000 });
    const runAt = (await instance.subSnapshotForTest())?.run_at;
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "91", ended_at: null }),
      expect.objectContaining({ user_id: "92", tier: "3000", source: "gift", updated_at: now + 1 })
    ]));
    expect((await instance.subStateForTest()).some((row) => row.user_id === "71")).toBe(false);

    await instance.refreshSubSnapshotForTest(now + 1_000);

    const states = await instance.subStateForTest();
    const snapshot = await instance.subSnapshotForTest();
    expect(snapshot).toMatchObject({ done_at: now + 1_000 });
    expect(states.find((row) => row.user_id === "91")?.ended_at).toBe(runAt);
    expect(states.find((row) => row.user_id === "90")).toMatchObject({ tier: "2000", ended_at: null });
    expect(states.find((row) => row.user_id === "92")).toMatchObject({ tier: "3000", source: "gift" });
    expect(states.some((row) => row.user_id === "71")).toBe(false);
  });

  it("discards a failed partial snapshot without marking absent users ended", async () => {
    const instance = channel("sub-snapshot-error");
    await storeSnapshotToken(instance, "71");
    const now = Date.now();
    await instance.setSubStateForTest([
      { user_id: "91", tier: "1000", source: "paid", ended_at: null, updated_at: now - 1 }
    ]);
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions", body: { data: [helixSubscription("72")],
        pagination: { cursor: "fixture-partial-cursor" } } },
      { path: "/helix/subscriptions", error: "fixture_timeout" }
    ]);

    await instance.refreshSubSnapshotForTest(now);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "91")?.ended_at).toBeNull();
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: expect.any(Number) });
    expect((await instance.subSnapshotForTest())?.run_at).toBeUndefined();
    expect((await instance.subSnapshotForTest())?.cursor).toBeUndefined();
  });

  it("does not end a stored subscriber when Helix reports a malformed snapshot entry", async () => {
    const instance = channel("sub-snapshot-malformed-entry");
    await storeSnapshotToken(instance, "71");
    const now = Date.now();
    await instance.setSubStateForTest([
      { user_id: "91", tier: "1000", source: "paid", ended_at: null, updated_at: now - 1 }
    ]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: {
      data: [{ user_id: "91", user_login: "fixture_91", tier: "3000" }], pagination: {}
    } }]);

    await instance.refreshSubSnapshotForTest(now);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "91")?.ended_at).toBeNull();
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: expect.any(Number) });
    expect((await instance.subSnapshotForTest())?.done_at).toBeUndefined();
    expect((await instance.subSnapshotForTest())?.run_at).toBeUndefined();
  });

  it("follows a continuation cursor through an empty subscription page", async () => {
    const instance = channel("sub-snapshot-empty-cursor");
    await storeSnapshotToken(instance, "71");
    const now = Date.now();
    await instance.setSubStateForTest([
      { user_id: "91", tier: "1000", source: "paid", ended_at: null, updated_at: now - 1 }
    ]);
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions", body: { data: [], pagination: { cursor: "fixture-empty-page-cursor" } } },
      { path: "/helix/subscriptions", body: { data: [helixSubscription("91")], pagination: {} } }
    ]);

    await instance.refreshSubSnapshotForTest(now);

    expect(await instance.fetchCallsForTest()).toHaveLength(2);
    expect((await instance.subStateForTest()).find((row) => row.user_id === "91"))
      .toMatchObject({ ended_at: null, updated_at: now });
    expect(await instance.subSnapshotForTest()).toMatchObject({ done_at: now });
  });

  it("backs off after repeated subscription snapshot deadline deferrals", async () => {
    const instance = channel("sub-snapshot-deadline-backoff");
    await storeSnapshotToken(instance, "71");
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions", error: "tick_deadline_exceeded" },
      { path: "/helix/subscriptions", error: "tick_deadline_exceeded" },
      { path: "/helix/subscriptions", error: "tick_deadline_exceeded" },
      { path: "/helix/subscriptions", body: { data: [], pagination: {} } }
    ]);
    let now = Date.now();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await instance.refreshSubSnapshotForTest(now, now + 8_000);
      now += 1_001;
    }
    const deferredAt = now - 1_001;
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: deferredAt + SUB_SNAPSHOT_RETRY_MS });

    now = deferredAt + SUB_SNAPSHOT_RETRY_MS;
    await instance.refreshSubSnapshotForTest(now, now + 8_000);

    expect(await instance.subSnapshotForTest()).toMatchObject({ done_at: now });
    expect(await instance.fetchCallsForTest()).toHaveLength(4);
  });

  it("keeps an end signal newer than an in-flight snapshot page", async () => {
    const instance = channel("sub-snapshot-end-race");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const runAt = Date.now() - 10;
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: runAt - 1 }
    ]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions",
      body: { data: [helixSubscription("72")], pagination: {} } }]);

    const held = await holdFetchRequest(instance, "/helix/subscriptions");
    const snapshot = instance.refreshSubSnapshotForTest(runAt);
    await held.reached();
    const ended = await instance.ingest("channel.subscription.end", "1", "fixture-race-end", Date.now(),
      endSignal("71", "72"), signalOptions("71", "end"));
    await held.release();
    await snapshot;

    expect(ended).toBe("silent");
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid",
        ended_at: expect.any(Number), updated_at: expect.any(Number) })
    ]));
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72")?.updated_at).toBeGreaterThan(runAt);
  });

  it("preserves the prior tier when a snapshot arrives during end-transition grace", async () => {
    const instance = channel("sub-snapshot-end-transition-grace");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const runAt = Date.now() - 10;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: runAt - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions",
        body: { data: [helixSubscription("72", "3000")], pagination: {} } },
      { path: "/helix/subscriptions", body: { data: [helixSubscription("72", "3000")] } }
    ]);

    const held = await holdFetchRequest(instance, "/helix/subscriptions");
    const snapshot = instance.refreshSubSnapshotForTest(runAt);
    await held.reached();
    const endAt = Date.now();
    await instance.ingest("channel.subscription.end", "1", "fixture-transition-grace-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest(endAt + 1);
    await held.release();
    await snapshot;

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null });
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: expect.any(Number) });
  });

  it("preserves the prior tier through an absent snapshot page during end-transition grace", async () => {
    const instance = channel("sub-snapshot-absent-end-transition-grace");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const runAt = Date.now() - 10;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: runAt - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions", body: { data: [], pagination: {} } },
      { path: "/helix/subscriptions", body: { data: [helixSubscription("72", "3000")] } }
    ]);

    const held = await holdFetchRequest(instance, "/helix/subscriptions");
    const snapshot = instance.refreshSubSnapshotForTest(runAt);
    await held.reached();
    const endAt = Date.now();
    await instance.ingest("channel.subscription.end", "1", "fixture-absent-transition-grace-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest(endAt + 1);
    await held.release();
    await snapshot;

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null });
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: expect.any(Number) });
  });

  it("preserves the prior tier when a recent recorded end is followed by a snapshot tier change", async () => {
    const instance = channel("sub-snapshot-recorded-end-transition-grace");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const runAt = Date.now() - 10;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: runAt }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", delayMs: 200,
      body: { data: [helixSubscription("72", "3000")], pagination: {} } }]);

    const snapshot = instance.refreshSubSnapshotForTest(runAt);
    await vi.waitFor(async () => {
      expect((await instance.fetchCallsForTest()).some((call) => new URL(call.url).pathname ===
        "/helix/subscriptions")).toBe(true);
    }, { interval: 1, timeout: 1_000 });
    const endAt = Date.now();
    await instance.ingest("channel.subscription.end", "1", "fixture-recorded-transition-grace-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await snapshot;
    await instance.ingest("channel.subscribe", "1", "fixture-recorded-transition-grace-subscribe", endAt + 1,
      subscribe("71", "72", "3000"));

    const event = await instance.eventByMessageIdForTest("fixture-recorded-transition-grace-subscribe");
    expect(JSON.parse(String(event?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000" });
  });

  it("preserves the previous tier when a snapshot is the first indication of an upgrade", async () => {
    const instance = channel("sub-snapshot-first-upgrade-signal");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "3000", false)
    ], pagination: {} } }]);

    await instance.refreshSubSnapshotForTest(Date.now());
    await instance.ingest("channel.subscribe", "1", "fixture-snapshot-first-upgrade-subscribe", Date.now(),
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-snapshot-first-upgrade-subscribe");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000" });
  });

  it("retains snapshot transition evidence for a held subscribe through event-time grace", async () => {
    vi.useFakeTimers();
    const snapshotAt = Date.parse("2026-11-29T12:00:00.000Z");
    vi.setSystemTime(new Date(snapshotAt));
    const instance = channel("sub-held-snapshot-transition-expiry");
    // Fake time sits in the real past, so native alarms would release the held event before trim runs.
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: snapshotAt - 1, source_event_at: snapshotAt - SUB_NOTICE_TTL_MS }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "3000")
    ], pagination: {} } }]);

    await instance.refreshSubSnapshotForTest(snapshotAt);
    const eventAt = snapshotAt + SUB_SWITCH_GRACE_MS - SUB_NOTICE_HOLD_MS;
    vi.setSystemTime(new Date(eventAt));
    await instance.ingest("channel.subscribe", "1", "fixture-held-transition-expiry", eventAt,
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-held-transition-expiry");
    expect(pending).toMatchObject({ status: "pending_eval" });
    const holdUntil = Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until);

    vi.setSystemTime(new Date(holdUntil + 1));
    await instance.trim(Date.now());
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_transition: 1 });
    await instance.processPendingEvaluationsForTest(Date.now());

    const released = await instance.eventByMessageIdForTest("fixture-held-transition-expiry");
    expect(released).toMatchObject({ status: "queued" });
    expect(JSON.parse(String(released?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, previous_tier: "1000" });
  });

  it("consumes a snapshot transition after a delayed authoritative subscribe confirms it", async () => {
    vi.useFakeTimers();
    const snapshotAt = Date.parse("2026-11-29T12:00:00.000Z");
    vi.setSystemTime(new Date(snapshotAt));
    const instance = channel("sub-snapshot-transition-consumed");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: snapshotAt - 1, source_event_at: snapshotAt - SUB_NOTICE_TTL_MS }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "2000")
    ], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(snapshotAt);
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_transition: 1 });

    const firstEventAt = snapshotAt - 1;
    vi.setSystemTime(new Date(snapshotAt + 1));
    await instance.ingest("channel.subscribe", "1", "fixture-delayed-snapshot-confirmation",
      firstEventAt, subscribe("71", "72", "2000"));
    const firstPending = await instance.eventByMessageIdForTest("fixture-delayed-snapshot-confirmation");
    expect(firstPending).toMatchObject({ status: "pending_eval" });
    const holdUntil = Number((JSON.parse(String(firstPending?.plan)) as Record<string, unknown>).hold_until);
    vi.setSystemTime(new Date(holdUntil + 1));
    await instance.processPendingEvaluationsForTest(Date.now());

    vi.setSystemTime(new Date(Date.now() + SUB_NOTICE_TTL_MS + 1));
    await instance.ingest("channel.subscribe", "1", "fixture-upgrade-after-snapshot-confirmation",
      Date.now(), subscribe("71", "72", "3000"));

    const later = await instance.eventByMessageIdForTest("fixture-upgrade-after-snapshot-confirmation");
    expect(JSON.parse(String(later?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "2000" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_transition: 0 });
  });

  it("invalidates the subscription baseline when a required EventSub type is revoked and restored", async () => {
    vi.useFakeTimers();
    const snapshotAt = Date.parse("2026-11-29T12:00:00.000Z");
    vi.setSystemTime(new Date(snapshotAt));
    const instance = channel("sub-eventsub-required-coverage-revoked");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions",
      body: { data: [helixSubscription("72", "1000")], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(snapshotAt);
    const requiredTypes = (await instance.eventSubTypes()).filter((type) =>
      ["channel.subscribe", "channel.subscription.end", "channel.subscription.message",
        "channel.chat.notification"].includes(type));
    const enabledTypesById = Object.fromEntries(requiredTypes.map((type, index) =>
      [type === "channel.subscription.end" ? "fixture-end" : "fixture-required-" + String(index), type]));
    const coveredState = { ids: Object.keys(enabledTypesById), enabledTypesById };
    await instance.setEventSubState(coveredState);
    const priorGeneration = Number((await instance.subSnapshotForTest())?.generation ?? 0);

    await expect(instance.onRevocation("channel.subscription.end", "1",
      { broadcaster_user_id: "71" }, "webhook_callback_verification_failed", "fixture-end"))
      .resolves.toBe("handled");
    const interrupted = await instance.subSnapshotForTest();
    expect(interrupted).toMatchObject({ baseline_stale: true });

    const reconciliation = await instance.beginEventSubReconcile();
    if (!reconciliation) throw new Error("expected_coverage_restore_reconcile");
    try {
      await expect(instance.persistEventSubState(reconciliation.generation, coveredState)).resolves.toBe(true);
    } finally {
      await instance.endEventSubReconcile(reconciliation.leaseId, true);
    }

    expect(await instance.subSnapshotForTest()).toMatchObject({ baseline_stale: true });
    expect(Number((await instance.subSnapshotForTest())?.generation)).toBeGreaterThan(priorGeneration + 1);
  });

  it("invalidates a fresh subscription baseline when manual reconciliation reports a required failure", async () => {
    const instance = channel("sub-manual-reconcile-failed-coverage");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(Date.now());
    const before = await instance.subSnapshotForTest();
    expect(before).not.toHaveProperty("baseline_stale");

    const reconciliation = await instance.beginEventSubReconcile();
    expect(reconciliation).not.toBeNull();
    expect(await instance.noteSubscriptionCoverageFailures(reconciliation!.generation, ["channel.subscribe"]))
      .toBe(true);

    expect(await instance.subSnapshotForTest()).toMatchObject({ baseline_stale: true });
    expect(Number((await instance.subSnapshotForTest())?.generation)).toBeGreaterThan(Number(before?.generation ?? 0));
    await instance.endEventSubReconcile(reconciliation!.leaseId, true);
  });

  it("ignores coverage failures from a superseded EventSub reconciliation", async () => {
    const instance = channel("sub-manual-reconcile-superseded-failure");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(Date.now());
    expect(await instance.subSnapshotForTest()).not.toHaveProperty("baseline_stale");

    const reconciliation = await instance.beginEventSubReconcile();
    expect(reconciliation).not.toBeNull();
    await instance.setEventSubState(reconciliation!.state);

    expect(await instance.noteSubscriptionCoverageFailures(reconciliation!.generation, ["channel.subscribe"]))
      .toBe(false);
    expect(await instance.subSnapshotForTest()).not.toHaveProperty("baseline_stale");
    await instance.endEventSubReconcile(reconciliation!.leaseId, true);
  });

  it("resumes baseline coverage when rule changes shrink requirements to enabled EventSub types", async () => {
    vi.useFakeTimers();
    const snapshotAt = Date.parse("2026-11-29T12:00:00.000Z");
    vi.setSystemTime(new Date(snapshotAt));
    const instance = channel("sub-eventsub-rule-coverage-expanded");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const upgradeRuleId = await addUpgradeRule(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions",
      body: { data: [], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(snapshotAt);

    expect(await instance.eventSubTypes()).toContain("channel.subscription.message");
    await instance.setEventSubState({ ids: ["fixture-message"], enabledTypesById: {
      "fixture-message": "channel.subscription.message"
    } });
    const priorSnapshotAt = (await instance.subSnapshotForTest())?.done_at;

    await removeSubscribeFallbackCoverage(instance);
    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const upgradeRule = rules.rules.find((rule) => rule.id === upgradeRuleId);
    if (!upgradeRule || typeof upgradeRule.record_id !== "string" || !Number.isSafeInteger(upgradeRule.revision)) {
      throw new Error("expected_upgrade_rule_for_coverage_fixture");
    }
    const deleted = await instance.fetch(new Request("https://channel.internal/rules/" + String(upgradeRuleId), {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: upgradeRule.revision,
        expected_record_id: upgradeRule.record_id })
    }));
    expect(deleted.status).toBe(204);

    const snapshotAfterRuleChange = await instance.subSnapshotForTest();
    expect(snapshotAfterRuleChange).not.toHaveProperty("baseline_stale");
    expect(snapshotAfterRuleChange?.done_at).toBe(priorSnapshotAt);
  });

  it("stales the subscription baseline when EventSub reconciliation fails a required type", async () => {
    vi.useFakeTimers();
    const snapshotAt = Date.parse("2026-11-29T12:00:00.000Z");
    vi.setSystemTime(new Date(snapshotAt));
    const stub = env.CHANNEL.getByName("sub-eventsub-required-coverage-failure");
    const instance = stub as unknown as UpgradeChannel;
    upgradeTestChannels.add(instance);
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions",
      body: { data: [], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(snapshotAt);

    const desiredTypes = await instance.eventSubTypes();
    const currentTypes = desiredTypes.filter((type) => type !== "channel.subscription.end");
    const callback = "https://alertwerk.test/eventsub";
    const current = currentTypes.map((type, index) => {
      const definition = EVENTSUB_DEFINITIONS.find((item) => item.type === type)!;
      return { id: "fixture-enabled-" + String(index), type, version: definition.version, status: "enabled",
        condition: definition.condition("71"), transport: { method: "webhook", callback } };
    });
    const enabledTypesById: Record<string, string> = {};
    current.forEach((item) => { enabledTypesById[item.id] = item.type; });
    await instance.setEventSubState({ ids: [], observedIds: current.map((item) => item.id),
      enabledTypesById });
    await instance.setFetchFixturesForTest([
      { path: "/helix/eventsub/subscriptions", body: { data: current, pagination: {} } },
      { path: "/helix/eventsub/subscriptions", status: 503, body: {} }
    ]);
    await instance.setAlarmSuppressionForTest(false);
    await instance.setEventSubRetryForTest(0, 0);
    // Fake time sits in the real past, so a past alarm would fire natively before the harness runs it.
    await instance.scheduleAlarmForTest(vi.getRealSystemTime() + 60 * 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(await instance.subSnapshotForTest()).toMatchObject({ baseline_stale: true });
  });

  it("preserves the snapshot upgrade baseline when a later subscription message arrives first", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("sub-snapshot-baseline-survives-message");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const snapshotAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: snapshotAt - 10_000, source_event_at: snapshotAt - 10_000 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "3000")
    ], pagination: {} } }]);

    await instance.refreshSubSnapshotForTest(snapshotAt);
    await instance.ingest("channel.subscription.message", "1", "fixture-snapshot-baseline-message",
      snapshotAt + 1, { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }),
        tier: "3000" });
    await instance.ingest("channel.subscribe", "1", "fixture-snapshot-baseline-subscribe", snapshotAt + 2,
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-snapshot-baseline-subscribe");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000" });
  });

  it("discards a snapshot started before channel resumption", async () => {
    const instance = channel("sub-snapshot-resume-inflight-generation");
    await storeSnapshotToken(instance, "71");
    await instance.setEventSubState({ ids: [] });
    const runAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions",
      body: { data: [helixSubscription("72", "3000")], pagination: {} } }]);

    const held = await holdFetchRequest(instance, "/helix/subscriptions");
    const snapshot = instance.refreshSubSnapshotForTest(runAt);
    await held.reached();
    await instance.setSuspended(true, null, testActor);
    await instance.setSuspended(false, null, testActor);
    const resumedState = await instance.subSnapshotForTest();
    await held.release();
    await snapshot;

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72")).toBeUndefined();
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: resumedState?.next_at });
    expect(await instance.subSnapshotForTest()).not.toHaveProperty("done_at");
  });

  it("keeps an end received during the initial snapshot from adding an absent subscriber", async () => {
    const instance = channel("sub-snapshot-end-without-state");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const runAt = Date.now() - 10;
    await instance.setFetchFixturesForTest([
      { path: "/helix/subscriptions", delayMs: 200,
        body: { data: [helixSubscription("72")], pagination: {} } },
      { path: "/helix/subscriptions", body: { data: [] } }
    ]);

    const snapshot = instance.refreshSubSnapshotForTest(runAt);
    await vi.waitFor(async () => {
      expect((await instance.fetchCallsForTest()).some((call) => new URL(call.url).pathname ===
        "/helix/subscriptions")).toBe(true);
    }, { interval: 1, timeout: 1_000 });
    await instance.ingest("channel.subscription.end", "1", "fixture-initial-snapshot-end", Date.now(),
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest(Date.now() + 1);
    await snapshot;

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: expect.any(Number) });
  });

  it("reconciles a same-tier end after a recent snapshot before clearing the row", async () => {
    const instance = channel("sub-end-recent-snapshot-same-tier");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const snapshotAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "1000", false)
    ], pagination: {} } }]);
    await instance.refreshSubSnapshotForTest(snapshotAt);
    expect(await instance.subSnapshotForTest()).toMatchObject({ done_at: expect.any(Number) });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ updated_at: snapshotAt, source_event_at: 0 });
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "1000", false)
    ] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-recent-snapshot-same-tier-end", Date.now(),
      endSignal("71", "72", "1000", false), signalOptions("71", "end"));

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: null });
    await instance.processSubscriptionEndReconciliationsForTest(Date.now() + 1);
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: null });
    expect((await instance.fetchCallsForTest()).some((call) => {
      const url = new URL(call.url);
      return url.pathname === "/helix/subscriptions" && url.searchParams.get("user_id") === "72";
    })).toBe(true);
  });

  it("uses post-gap subscribe evidence before the replacement snapshot completes", async () => {
    const instance = channel("sub-snapshot-post-gap-event-evidence");
    await storeSnapshotToken(instance, "71", ["user:read:chat"]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() - 10_000 }]);
    await removeSubscribeFallbackCoverage(instance);
    expect(await instance.eventSubTypes()).not.toContain("channel.subscribe");

    await addUpgradeRule(instance);
    expect(await instance.eventSubTypes()).toContain("channel.subscribe");
    await instance.ingest("channel.subscribe", "1", "fixture-post-gap-tier-one", Date.now(),
      subscribe("71", "72", "1000"));
    const tierOne = await instance.eventByMessageIdForTest("fixture-post-gap-tier-one");
    const holdUntil = Number((JSON.parse(String(tierOne?.plan)) as Record<string, unknown>).hold_until);
    await instance.processPendingEvaluationsForTest(holdUntil + 1);
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-post-gap-tier-one"))?.payload))
      .alertwerk_sub).toMatchObject({ upgrade: false, previous_tier: null });

    await instance.ingest("channel.subscribe", "1", "fixture-post-gap-tier-three", Date.now() + 1,
      subscribe("71", "72", "3000"));

    const tierThree = await instance.eventByMessageIdForTest("fixture-post-gap-tier-three");
    expect(JSON.parse(String(tierThree?.payload))
      .alertwerk_sub).toMatchObject({ upgrade: true, previous_tier: "1000" });
    expect(await instance.subSnapshotForTest()).toMatchObject({ baseline_stale: true });
  });

  it("does not revive a pre-gap ended row after an empty replacement snapshot", async () => {
    const instance = channel("sub-snapshot-stale-ended-row");
    await storeSnapshotToken(instance, "71");
    const endedAt = Date.now() - 1_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: endedAt,
      updated_at: endedAt }]);
    await removeSubscribeFallbackCoverage(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [], pagination: {} } }]);
    await addUpgradeRule(instance);
    await instance.refreshSubSnapshotForTest(Date.now() + 10_000);

    expect(await instance.subSnapshotForTest()).toMatchObject({ done_at: expect.any(Number) });
    expect((await instance.subSnapshotForTest())?.baseline_stale).toBeUndefined();
    await instance.ingest("channel.subscribe", "1", "fixture-after-empty-baseline-rebuild", Date.now(),
      subscribe("71", "72", "3000"));

    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-after-empty-baseline-rebuild"))?.payload))
      .alertwerk_sub).toMatchObject({ upgrade: false, previous_tier: null });
  });

  it("discards a pre-gap end reconciliation when its user has no state row", async () => {
    const instance = channel("sub-snapshot-old-end-no-state");
    await configureSignals(instance, "71");
    await instance.ingest("channel.subscription.end", "1", "fixture-old-end-without-state", Date.now(),
      endSignal("71", "72"), signalOptions("71", "end"));

    await removeSubscribeFallbackCoverage(instance);
    await addUpgradeRule(instance);
    await storeSnapshotToken(instance, "71");
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);
    await instance.processSubscriptionEndReconciliationsForTest(Date.now() + SUB_SNAPSHOT_RETRY_MS + 1);

    expect(await instance.subStateForTest()).toEqual([]);
  });

  it("does not carry pre-gap Prime state into a paid replacement snapshot", async () => {
    const instance = channel("sub-snapshot-stale-prime-source");
    await storeSnapshotToken(instance, "71");
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "prime", ended_at: null,
      updated_at: priorAt }]);
    await removeSubscribeFallbackCoverage(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "1000", false)
    ], pagination: {} } }]);
    await addUpgradeRule(instance);
    await instance.refreshSubSnapshotForTest(Date.now() + 10_000);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: null });
  });

  it("keeps a held pre-gap subscribe from refreshing the new baseline on release", async () => {
    const instance = channel("sub-snapshot-held-old-generation");
    const upgradeRuleId = await addUpgradeRule(instance, 0, 3);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "3000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-held-pre-gap-subscribe", subscribeAt,
      subscribe("71", "72", "1000"));
    const held = await instance.eventByMessageIdForTest("fixture-held-pre-gap-subscribe");
    expect(held).toMatchObject({ status: "pending_eval" });
    const plan = JSON.parse(String(held?.plan)) as Record<string, unknown>;
    expect(plan.sub_baseline_generation).toBe(0);

    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const upgradeRule = rules.rules.find((candidate) => candidate.id === upgradeRuleId)!;
    const deleted = await instance.fetch(new Request(`https://channel.internal/rules/${String(upgradeRuleId)}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: upgradeRule.revision,
        expected_record_id: upgradeRule.record_id })
    }));
    expect(deleted.status).toBe(204);
    await removeSubscribeFallbackCoverage(instance);
    await addUpgradeRule(instance, 0, 3);
    await instance.processPendingEvaluationsForTest(Number(plan.hold_until) + 1);

    expect(await instance.eventByMessageIdForTest("fixture-held-pre-gap-subscribe"))
      .toMatchObject({ status: "ignored" });
    await instance.ingest("channel.subscribe", "1", "fixture-fresh-after-held-pre-gap", Date.now(),
      subscribe("71", "72", "3000"));
    const fresh = await instance.eventByMessageIdForTest("fixture-fresh-after-held-pre-gap");

    expect(JSON.parse(String(fresh?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, previous_tier: null });
  });

  it("recomputes a pre-gap held child from its released predecessor without refreshing the baseline", async () => {
    const instance = channel("sub-snapshot-held-fifo-generation");
    const upgradeRuleId = await addUpgradeRule(instance, 0, 3);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-pre-gap-fifo-root", subscribeAt,
      subscribe("71", "72", "2000"));
    const root = await instance.eventByMessageIdForTest("fixture-pre-gap-fifo-root");
    const rootPlan = JSON.parse(String(root?.plan)) as Record<string, unknown>;
    await instance.ingest("channel.subscribe", "1", "fixture-pre-gap-fifo-child", subscribeAt + 1,
      subscribe("71", "72", "3000"));
    const child = await instance.eventByMessageIdForTest("fixture-pre-gap-fifo-child");
    const childPlan = JSON.parse(String(child?.plan)) as Record<string, unknown>;
    expect(childPlan.sub_family_barrier).toBe(true);
    expect(childPlan.sub_baseline_generation).toBe(0);

    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const upgradeRule = rules.rules.find((candidate) => candidate.id === upgradeRuleId)!;
    const deleted = await instance.fetch(new Request(`https://channel.internal/rules/${String(upgradeRuleId)}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: upgradeRule.revision,
        expected_record_id: upgradeRule.record_id })
    }));
    expect(deleted.status).toBe(204);
    await removeSubscribeFallbackCoverage(instance);
    await addUpgradeRule(instance, 0, 3);

    await instance.processPendingEvaluationsForTest(Number(rootPlan.hold_until) + 1);
    await instance.processPendingEvaluationsForTest(Number(childPlan.hold_until) + 1);

    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-pre-gap-fifo-child"))?.payload))
      .alertwerk_sub).toMatchObject({ upgrade: true, kind: "tier", previous_tier: "2000" });
    await instance.ingest("channel.subscribe", "1", "fixture-post-gap-after-fifo", Date.now(),
      subscribe("71", "72", "3000"));

    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-post-gap-after-fifo"))?.payload))
      .alertwerk_sub).toMatchObject({ upgrade: false, previous_tier: null });
  });

  it("keeps a pre-gap pending Prime correction from replacing a fresh snapshot row", async () => {
    const instance = channel("sub-snapshot-pending-prime-old-generation");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const remoteRuleId = await addBasicRule(instance, "channel.subscribe", "Remote age fixture",
      [{ field: "ctx.account_age_days", op: "lte", value: 7 }], [{ type: "alert", alert_id: 1 }]);
    const eventAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-pending-prime-before-gap", eventAt,
      subscribe("71", "72", "1000"));
    const pending = await instance.eventByMessageIdForTest("fixture-pending-prime-before-gap");
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect((JSON.parse(String(pending?.plan)) as Record<string, unknown>).sub_baseline_generation).toBe(0);
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-before-gap", eventAt + 1,
      chatSignal("71", "72", "sub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ source: "prime" });

    const rulesResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = await rulesResponse.json() as { rules: Array<Record<string, unknown>> };
    const remoteRule = rules.rules.find((candidate) => candidate.id === remoteRuleId)!;
    const deleted = await instance.fetch(new Request(`https://channel.internal/rules/${String(remoteRuleId)}`, {
      method: "DELETE", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ expected_revision: remoteRule.revision, expected_record_id: remoteRule.record_id })
    }));
    expect(deleted.status).toBe(204);
    await removeSubscribeFallbackCoverage(instance);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "1000", false)
    ], pagination: {} } }]);
    await addUpgradeRule(instance);
    const snapshotAt = Date.now() + 10_000;
    await instance.refreshSubSnapshotForTest(snapshotAt);
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ source: "paid", tier: "1000" });

    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: "72",
        created_at: new Date(snapshotAt - 30 * 24 * 60 * 60_000).toISOString() }] } }
    ]);
    await instance.processPendingEvaluationsForTest(snapshotAt + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ source: "paid", tier: "1000" });
  });

  it("keeps a completed snapshot from advancing the webhook watermark", async () => {
    const instance = channel("sub-snapshot-webhook-watermark");
    await storeSnapshotToken(instance, "71");
    const snapshotAt = Date.now();
    const purchaseAt = snapshotAt - 1_000;
    const priorEventAt = purchaseAt - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: snapshotAt - 1, source_event_at: priorEventAt }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [], pagination: {} } }]);

    await instance.refreshSubSnapshotForTest(snapshotAt);
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ ended_at: snapshotAt, updated_at: snapshotAt, source_event_at: priorEventAt });
    await instance.ingest("channel.subscribe", "1", "fixture-subscribe-after-absent-snapshot", purchaseAt,
      subscribe("71", "72", "1000"));

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null, source_event_at: purchaseAt });
  });

  it("preserves the prior tier when a Helix snapshot completes during a held upgrade subscribe", async () => {
    const instance = channel("sub-snapshot-held-upgrade-baseline");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const ruleId = await addUpgradeRule(instance);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "3000", false)
    ], pagination: {} } }]);

    await instance.ingest("channel.subscribe", "1", "fixture-snapshot-held-upgrade-subscribe", Date.now(),
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-snapshot-held-upgrade-subscribe");
    const deadlineAt = Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until);
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid" })
    ]));

    await instance.refreshSubSnapshotForTest(Date.now());

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid" })
    ]));
    expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: expect.any(Number) });
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadlineAt - Date.now() + 1)));
    await instance.processPendingEvaluationsForTest(Date.now());

    const resolved = await instance.eventByMessageIdForTest("fixture-snapshot-held-upgrade-subscribe");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, previous_tier: "1000" });
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "3000", source: "paid" })
    ]));
  });

  it("reconciles an old same-tier end against the current subscription", async () => {
    const instance = channel("sub-end-current-state");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const now = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: now - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "3000", user_login: "fixture_72" }
    ] } }]);

    await expect(instance.ingest("channel.subscription.end", "1", "fixture-ambiguous-old-end", now,
      endSignal("71", "72"), signalOptions("71", "end"))).resolves.toBe("silent");
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null });

    await instance.processSubscriptionEndReconciliationsForTest();

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", source: "paid", ended_at: null });
    expect((await instance.fetchCallsForTest()).some((call) => {
      const url = new URL(call.url);
      return url.pathname === "/helix/subscriptions" && url.searchParams.get("user_id") === "72";
    })).toBe(true);
  });

  it("keeps the webhook watermark when a snapshot cannot distinguish Prime from paid Tier 1", async () => {
    const instance = channel("sub-snapshot-prime-watermark");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const purchaseAt = Date.now() - 20_000;
    const priorEventAt = purchaseAt - 20_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "prime", ended_at: null,
      updated_at: priorEventAt, source_event_at: priorEventAt }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "1000" }
    ] } }]);

    await instance.refreshSubSnapshotForTest(Date.now());
    await instance.ingest("channel.subscribe", "1", "fixture-paid-tier-one-after-snapshot", purchaseAt,
      subscribe("71", "72", "1000"));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid", ended_at: null })
    ]));
  });

  it("keeps Prime source correction available after a paid Tier 1 snapshot", async () => {
    const instance = channel("sub-snapshot-prime-source-correction");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const purchaseAt = Date.now() - 20_000;
    const priorEventAt = purchaseAt - 20_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorEventAt, source_event_at: priorEventAt }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "1000" }
    ] } }]);
    await instance.refreshSubSnapshotForTest(Date.now());

    await instance.ingest("channel.subscribe", "1", "fixture-prime-after-paid-snapshot", purchaseAt,
      subscribe("71", "72", "1000"));
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-after-snapshot-notice", purchaseAt - 1,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "prime", ended_at: null })
    ]));
  });

  it("updates paid Tier 1 state from a standalone Prime resub notice", async () => {
    const instance = channel("sub-prime-resub-without-subscribe");
    await configureSignals(instance, "71");
    await addUpgradeRule(instance);
    const noticeAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: noticeAt - 60_000, source_event_at: noticeAt - 60_000 }]);

    await instance.ingest("channel.chat.notification", "1", "fixture-standalone-prime-resub", noticeAt,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 2, sub_tier: "1000" }),
      signalOptions("71", "chat"));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "prime", ended_at: null })
    ]));
    await instance.ingest("channel.subscribe", "1", "fixture-prime-to-tier-three", Date.now() + 1,
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-prime-to-tier-three");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000", known: true });
  });

  it("uses a cached Prime resub notice when a subscription message creates state", async () => {
    const instance = channel("sub-prime-message-first-state");
    await configureSignals(instance, "71");
    const noticeAt = Date.now();
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-before-message", noticeAt,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));

    await instance.ingest("channel.subscription.message", "1", "fixture-message-after-prime-notice", noticeAt + 1,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "1000" });

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "prime", ended_at: null })
    ]));
  });

  it("keeps the webhook watermark when end reconciliation sees an ambiguous Prime replacement", async () => {
    const instance = channel("sub-end-prime-watermark");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const purchaseAt = Date.now() - 20 * 60_000;
    const priorEventAt = purchaseAt - 20 * 60_000;
    const endAt = purchaseAt + 5 * 60_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "prime", ended_at: null,
      updated_at: priorEventAt, source_event_at: priorEventAt }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "1000" }
    ] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-prime-replacement-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest();
    await instance.ingest("channel.subscribe", "1", "fixture-prime-replacement-purchase", purchaseAt,
      subscribe("71", "72", "1000"));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid", ended_at: null })
    ]));
  });

  it("keeps the previous tier available when end reconciliation sees a replacement purchase", async () => {
    const instance = channel("sub-end-reconcile-upgrade-race");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const now = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: now - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "3000", user_login: "fixture_72" }
    ] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-replacement-end", now,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest();

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null });
    await instance.ingest("channel.subscribe", "1", "fixture-replacement-subscribe", Date.now(),
      subscribe("71", "72", "3000"));
    const row = await instance.eventByMessageIdForTest("fixture-replacement-subscribe");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000", known: true });
  });

  it("reconciles an end that a recent subscribe makes ambiguous", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("sub-reconcile-recent-subscribe-end");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const purchaseAt = Date.now();
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscribe", "1", "fixture-recent-purchase", purchaseAt,
      subscribe("71", "72", "1000"));
    await expect(instance.eventByMessageIdForTest("fixture-recent-purchase"))
      .resolves.toMatchObject({ status: "queued" });
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", ended_at: null })
    ]));

    vi.setSystemTime(new Date(purchaseAt + 60_000));
    await expect(instance.ingest("channel.subscription.end", "1", "fixture-end-after-recent-purchase",
      purchaseAt + 60_000, endSignal("71", "72"), signalOptions("71", "end"))).resolves.toBe("silent");
    await instance.processSubscriptionEndReconciliationsForTest();

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", ended_at: expect.any(Number) })
    ]));
    expect(await instance.rowCountsForTest()).not.toHaveProperty("sub_end_reconcile");
  });

  it("measures the recorded-end grace period with webhook timestamps", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("sub-recorded-end-webhook-grace");
    await configureSignals(instance, "71");
    const upgradeRuleId = await addUpgradeRule(instance);
    const endAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: endAt - 1, source_event_at: endAt - 1 }]);

    await expect(instance.ingest("channel.subscription.end", "1", "fixture-recorded-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"))).resolves.toBe("silent");
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ ended_at: endAt });

    vi.setSystemTime(new Date(endAt + SUB_SWITCH_GRACE_MS + 60_000));
    await instance.ingest("channel.subscribe", "1", "fixture-delayed-upgrade-after-end", endAt + 5 * 60_000,
      subscribe("71", "72", "3000"));
    await instance.processPendingEvaluationsForTest(Date.now() + SUB_NOTICE_HOLD_MS + 1);

    const row = await instance.eventByMessageIdForTest("fixture-delayed-upgrade-after-end");
    expect(row).toMatchObject({ status: "queued", rule_id: upgradeRuleId });
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000", notice: "timeout" });
  });

  it("does not extend confirmed end grace from receipt time when the transition record remains", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:06:00.000Z"));
    const instance = channel("sub-late-confirmed-end-grace");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const receivedAt = Date.now();
    const endAt = receivedAt - 6 * 60_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: endAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: endAt - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-late-confirmed-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest(receivedAt);
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", ended_at: receivedAt })
    ]));
    await expect(instance.rowCountsForTest()).resolves.toMatchObject({ sub_transition: 1 });

    vi.setSystemTime(new Date(endAt + 11 * 60_000));
    await instance.ingest("channel.subscribe", "1", "fixture-purchase-after-event-time-grace", endAt + 11 * 60_000,
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-purchase-after-event-time-grace");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", previous_tier: null, known: true });
  });

  it("applies the current subscription after one transition grace when no subscribe webhook arrives", async () => {
    const instance = channel("sub-end-reconcile-grace-limit");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const now = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: now - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "3000", user_login: "fixture_72" }
    ] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-replacement-without-webhook", now,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest();
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null });

    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "3000", user_login: "fixture_72" }
    ] } }]);
    await instance.processSubscriptionEndReconciliationsForTest(Date.now() + SUB_SWITCH_GRACE_MS + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", source: "paid", ended_at: null });
  });

  it("keeps a later subscription end when an older subscribe webhook arrives afterward", async () => {
    const instance = channel("sub-end-reconcile-stale-subscribe");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const endAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: endAt - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-end-before-old-subscribe", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.ingest("channel.subscribe", "1", "fixture-old-subscribe-after-end", endAt - 30_000,
      subscribe("71", "72", "1000"));

    await instance.processSubscriptionEndReconciliationsForTest(endAt + SUB_SWITCH_GRACE_MS + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: expect.any(Number) });
  });

  it("replaces a stale-generation row with a confirmed end and retains its timestamp watermark", async () => {
    const instance = channel("sub-end-confirmed-across-generations");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await instance.setEventSubState({ ids: [] });
    await instance.setSuspended(true, null, testActor);
    await instance.setSuspended(false, null, testActor);
    await instance.setEventSubState({ ids: ["fixture-end-sub", "fixture-chat-sub"] });
    const endAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: endAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: endAt - 1_000 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-stale-generation-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest(endAt + SUB_SWITCH_GRACE_MS + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ ended_at: expect.any(Number), source_event_at: endAt });
    await instance.ingest("channel.subscribe", "1", "fixture-subscribe-before-confirmed-end", endAt - 1_000,
      subscribe("71", "72", "1000"));

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ ended_at: expect.any(Number), source_event_at: endAt });
  });

  it("replaces tier and source when a stale-generation end is confirmed", async () => {
    const instance = channel("sub-end-confirmed-replaces-tier-source");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await instance.setEventSubState({ ids: [] });
    await instance.setSuspended(true, null, testActor);
    await instance.setSuspended(false, null, testActor);
    await instance.setEventSubState({ ids: ["fixture-end-sub", "fixture-chat-sub"] });
    const endAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: endAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: endAt - 1_000 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-stale-end-new-gift-tier", endAt,
      endSignal("71", "72", "2000", true), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest(endAt + SUB_SWITCH_GRACE_MS + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "2000", source: "gift", ended_at: expect.any(Number), source_event_at: endAt });
  });

  it("preserves a known Prime source when a current-generation end is confirmed", async () => {
    const instance = channel("sub-end-confirmed-preserves-prime-source");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const endAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "prime", ended_at: null,
      updated_at: endAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: endAt - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-current-prime-end", endAt,
      endSignal("71", "72", "1000"), signalOptions("71", "end"));
    await instance.processSubscriptionEndReconciliationsForTest(endAt + SUB_SWITCH_GRACE_MS + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "prime", ended_at: expect.any(Number), source_event_at: endAt });
  });

  it("keeps the newest end when an older end and intermediate subscribe arrive later", async () => {
    const instance = channel("sub-end-reconcile-out-of-order-ends");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const newerEndAt = Date.now();
    const olderEndAt = newerEndAt - 30_000;
    const intermediateSubscribeAt = olderEndAt + 15_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: olderEndAt - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-newest-end-first", newerEndAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.ingest("channel.subscription.end", "1", "fixture-older-end-later", olderEndAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.ingest("channel.subscribe", "1", "fixture-intermediate-subscribe-later", intermediateSubscribeAt,
      subscribe("71", "72", "1000"));

    await instance.processSubscriptionEndReconciliationsForTest(newerEndAt + SUB_SWITCH_GRACE_MS + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: expect.any(Number) });
  });

  it("defers an ambiguous end without token scope and does not misclassify a later purchase", async () => {
    const instance = channel("sub-end-reconcile-no-scope");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71", ["user:read:chat"]);
    await addUpgradeRule(instance);
    const now = Date.now();
    const endAt = now - SUB_SWITCH_GRACE_MS - 1;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "prime", ended_at: null,
      updated_at: endAt - 1, source_event_at: endAt - 10_000 }]);

    await instance.ingest("channel.subscription.end", "1", "fixture-prime-end-no-scope", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    const processedAt = Date.now();
    await instance.processSubscriptionEndReconciliationsForTest(processedAt);
    await instance.setAlarmSuppressionForTest(false);
    await instance.nextWakeForTest(processedAt);

    expect(await instance.fetchCallsForTest()).toEqual([]);
    expect(await instance.getAlarmForTest()).toBe(processedAt + SUB_SNAPSHOT_RETRY_MS);

    await instance.ingest("channel.subscribe", "1", "fixture-subscribe-after-ambiguous-end",
      endAt + SUB_SWITCH_GRACE_MS + 1,
      subscribe("71", "72", "3000"));
    const row = await instance.eventByMessageIdForTest("fixture-subscribe-after-ambiguous-end");
    expect(row).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", known: true });
    const holdUntil = Number((JSON.parse(String(row?.plan)) as Record<string, unknown>).hold_until);
    await instance.processPendingEvaluationsForTest(holdUntil);
    expect(await instance.eventByMessageIdForTest("fixture-subscribe-after-ambiguous-end"))
      .toMatchObject({ status: "queued" });
  });
});

describe("subscription upgrade ingest", () => {
  it("keeps subscribe immediate and strips an incoming stamp when no upgrade rule uses it", async () => {
    const instance = channel("sub-upgrade-no-rule");
    await instance.activate("71");
    const event = { ...subscribe("71", "72", "3000"), alertwerk_sub: { upgrade: true, kind: "prime" } };

    await expect(instance.ingest("channel.subscribe", "1", "fixture-immediate-sub", Date.now(), event))
      .resolves.toBe("accepted");

    const row = await instance.eventByMessageIdForTest("fixture-immediate-sub");
    expect(row).toMatchObject({ status: "queued" });
    expect(JSON.parse(String(row?.payload)).alertwerk_sub).toMatchObject({ notice: "none", upgrade: false });
  });

  it("includes the current subscription in event-rate and combo conditions", async () => {
    const instance = channel("sub-upgrade-current-event-history");
    await addBasicRule(instance, "channel.subscribe", "Current event history", [
      { field: "ctx.event_rate", op: "gte", value: 1 },
      { field: "ctx.combo", op: "gte", value: { n: 1, minutes: 1, scope: "any" } }
    ], [{ type: "alert", alert_id: 1 }]);

    await instance.ingest("channel.subscribe", "1", "fixture-current-event-history", Date.now(),
      subscribe("71", "72", "1000"));

    const row = await instance.eventByMessageIdForTest("fixture-current-event-history");
    expect(row).toMatchObject({ status: "queued" });
    expect(JSON.parse(String(row?.plan)).ctx).toMatchObject({ event_rate: 1, combo: { any: 1,
      by_minutes: { "1": { any: 1, same_user: 1 } } } });
  });

  it("does not persist a forged upgrade stamp from a malformed subscribe", async () => {
    const instance = channel("sub-upgrade-forged-stamp");
    await instance.activate("71");
    const event = { ...subscribe("71", "72", "3000"), tier: "9000",
      alertwerk_sub: { v: 1, upgrade: true, kind: "prime", previous_tier: "1000" } };

    await expect(instance.ingest("channel.subscribe", "1", "fixture-malformed-forged-stamp", Date.now(), event))
      .resolves.toBe("invalid_input");

    const row = await instance.eventByMessageIdForTest("fixture-malformed-forged-stamp");
    expect(row).toMatchObject({ status: "failed" });
    expect(JSON.parse(String(row?.payload)).alertwerk_sub).toMatchObject({ upgrade: false, kind: "none" });
  });

  it("does not await a slow Helix snapshot before processing a default subscribe", async () => {
    const instance = channel("sub-upgrade-snapshot-background");
    await storeSnapshotToken(instance, "71");
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions",
      body: { data: [], pagination: {} } }]);

    // The request stays held until the ingest is done: an ingest that waited for it would never return.
    const held = await holdFetchRequest(instance, "/helix/subscriptions");
    await instance.scheduleSubSnapshotForTest();
    await held.reached();
    expect(await instance.ingest("channel.subscribe", "1", "fixture-background-sub", Date.now(),
      subscribe("71", "72", "1000"))).toBe("accepted");
    expect(await instance.eventByMessageIdForTest("fixture-background-sub")).toMatchObject({ status: "queued" });
    await held.release();
    await instance.waitForSubSnapshotForTest();
  });

  it("matches all four delivery orders with event-fed or snapshot-fed prior tier state", async () => {
    vi.useFakeTimers();
    const orders = [
      ["subscribe", "end", "notice"], ["end", "subscribe", "notice"],
      ["notice", "subscribe", "end"], ["subscribe", "notice", "end"]
    ] as const;
    for (const priorSource of ["event", "snapshot"] as const) {
      for (let index = 0; index < orders.length; index += 1) {
        vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
        const channelId = "71";
        const userId = "72";
        const instance = channel(`sub-upgrade-a-${priorSource}-${index}`);
        await configureSignals(instance, channelId);
        if (priorSource === "event") {
          await instance.ingest("channel.subscribe", "1", `fixture-prior-${index}`, Date.now(),
            subscribe(channelId, userId, "1000"));
          vi.setSystemTime(new Date("2026-03-25T07:30:00.000Z"));
        } else {
          await instance.setSubStateForTest([{ user_id: userId, tier: "1000", source: "paid", ended_at: null,
            updated_at: Date.now() }]);
        }
        const ruleId = await addUpgradeRule(instance);
        const send = async (item: "subscribe" | "end" | "notice"): Promise<void> => {
          if (item === "subscribe") {
            await instance.ingest("channel.subscribe", "1", `fixture-upgrade-sub-${index}`, Date.now(),
              subscribe(channelId, userId, "3000"));
          } else if (item === "end") {
            await instance.ingest("channel.subscription.end", "1", `fixture-upgrade-end-${index}`, Date.now(),
              endSignal(channelId, userId), signalOptions(channelId, "end"));
          } else {
            await instance.ingest("channel.chat.notification", "1", `fixture-upgrade-notice-${index}`, Date.now(),
              chatSignal(channelId, userId, "sub", { is_prime: false, duration_months: 3, sub_tier: "3000" }),
              signalOptions(channelId, "chat"));
          }
        };
        for (const item of orders[index]!) await send(item);
        await instance.processPendingEvaluationsForTest(Date.now() + 1);

        const row = await instance.eventByMessageIdForTest(`fixture-upgrade-sub-${index}`);
        const payload = JSON.parse(String(row?.payload)) as Record<string, unknown>;
        expect(payload.alertwerk_sub, JSON.stringify({ order: orders[index], priorSource, payload,
          plan: row?.plan, trace: row?.trace })).toMatchObject({ upgrade: true, kind: "tier",
            previous_tier: "1000", duration_months: 3, notice: "matched" });
        expect(row, JSON.stringify({ order: orders[index], priorSource, payload, plan: row?.plan,
          trace: row?.trace, event: row?.render })).toMatchObject({ status: "queued", rule_id: ruleId });
        expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
          expect.objectContaining({ user_id: userId, tier: "3000", source: "paid", ended_at: null })
        ]));
      }
    }
  });

  it("handles Prime to paid cases with end before and after the new subscribe", async () => {
    vi.useFakeTimers();
    const cases = [
      { key: "prime-notice", prior: "none", notice: "prime_paid_upgrade", expected: "prime" },
      { key: "helix-paid", prior: "snapshot", notice: "resub", expected: "tier" },
      { key: "prime-known", prior: "prime-event", notice: "resub", expected: "prime" },
      { key: "event-paid", prior: "event", notice: "resub", expected: "tier" }
    ] as const;
    for (const [index, scenario] of cases.entries()) {
      for (const endBefore of [true, false]) {
        const channelId = "71";
        const userId = "72";
        vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
        const instance = channel(`sub-upgrade-b-${scenario.key}-${endBefore ? "before" : "after"}`);
        await configureSignals(instance, channelId);
        if (scenario.prior === "snapshot" || scenario.prior === "prime-event") {
          await instance.setSubStateForTest([{ user_id: userId, tier: "1000", source: "paid", ended_at: null,
            updated_at: Date.now() }]);
        }
        if (scenario.prior === "event") {
          await instance.ingest("channel.subscribe", "1", `fixture-prior-paid-${index}`, Date.now(),
            subscribe(channelId, userId, "1000"));
        } else if (scenario.prior === "prime-event") {
          await instance.ingest("channel.chat.notification", "1", `fixture-prime-origin-${index}`, Date.now(),
            chatSignal(channelId, userId, "sub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
            signalOptions(channelId, "chat"));
          await instance.ingest("channel.subscribe", "1", `fixture-prime-origin-sub-${index}`, Date.now(),
            subscribe(channelId, userId, "1000"));
        }
        vi.setSystemTime(new Date("2026-03-25T07:30:00.000Z"));
        const ruleId = await addUpgradeRule(instance);
        const sendEnd = async (): Promise<void> => {
          await instance.ingest("channel.subscription.end", "1", `fixture-b-end-${index}`, Date.now(),
            endSignal(channelId, userId), signalOptions(channelId, "end"));
        };
        const sendNotice = async (): Promise<void> => {
          const type = scenario.notice;
          const details = type === "resub" ? { is_prime: false, duration_months: 4, sub_tier: "3000" }
            : type === "prime_paid_upgrade" ? { sub_tier: "3000" } : {};
          await instance.ingest("channel.chat.notification", "1", `fixture-b-notice-${index}`, Date.now(),
            chatSignal(channelId, userId, type, details), signalOptions(channelId, "chat"));
        };
        if (endBefore) await sendEnd();
        if (endBefore) await sendNotice();
        await instance.ingest("channel.subscribe", "1", `fixture-b-sub-${index}`, Date.now(),
          subscribe(channelId, userId, "3000"));
        if (!endBefore) {
          await sendNotice();
          await sendEnd();
        }
        await instance.processPendingEvaluationsForTest(Date.now());

        const row = await instance.eventByMessageIdForTest(`fixture-b-sub-${index}`);
        const payload = JSON.parse(String(row?.payload)) as Record<string, unknown>;
        expect(row).toMatchObject({ status: "queued", rule_id: ruleId });
        expect(payload.alertwerk_sub).toMatchObject({ upgrade: true, kind: scenario.expected,
          previous_tier: "1000", duration_months: scenario.notice === "resub" ? 4 : 1, notice: "matched" });
        expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
          expect.objectContaining({ user_id: userId, tier: "3000", source: "paid", ended_at: null })
        ]));
      }
    }
  });

  it("detects gift to paid from stored state and from a gift conversion notice", async () => {
    const fromState = channel("sub-upgrade-gift-state");
    await configureSignals(fromState, "71");
    await fromState.setSubStateForTest([{ user_id: "72", tier: "1000", source: "gift", ended_at: null,
      updated_at: Date.now() }]);
    const stateRule = await addUpgradeRule(fromState);
    await fromState.ingest("channel.subscribe", "1", "fixture-gift-state-sub", Date.now(),
      subscribe("71", "72", "3000"));
    const statePlan = await fromState.eventByMessageIdForTest("fixture-gift-state-sub");
    await fromState.processPendingEvaluationsForTest(Number(statePlan?.received_at) + 3_000);
    const stateRow = await fromState.eventByMessageIdForTest("fixture-gift-state-sub");
    expect(stateRow).toMatchObject({ status: "queued", rule_id: stateRule });
    expect(JSON.parse(String(stateRow?.payload)).alertwerk_sub).toMatchObject({ kind: "gift", previous_tier: "1000",
      notice: "timeout" });

    const fromNotice = channel("sub-upgrade-gift-notice");
    await configureSignals(fromNotice, "71");
    const noticeRule = await addUpgradeRule(fromNotice);
    await fromNotice.ingest("channel.chat.notification", "1", "fixture-gift-paid-notice", Date.now(),
      chatSignal("71", "72", "gift_paid_upgrade", {}),
      signalOptions("71", "chat"));
    await fromNotice.ingest("channel.subscribe", "1", "fixture-gift-paid-sub", Date.now(),
      subscribe("71", "72", "3000"));
    const noticeRow = await fromNotice.eventByMessageIdForTest("fixture-gift-paid-sub");
    expect(noticeRow).toMatchObject({ status: "queued", rule_id: noticeRule });
    expect(JSON.parse(String(noticeRow?.payload)).alertwerk_sub).toMatchObject({ upgrade: true, kind: "gift",
      previous_tier: null, duration_months: 1, notice: "matched" });
  });

  it("keeps subscribe pending when an earlier remote rule precedes an upgrade rule", async () => {
    const instance = channel("sub-upgrade-remote-rule-order");
    await configureSignals(instance, "71");
    const upgradeRuleId = await addRemoteThenUpgradeRules(instance);
    const now = Date.now();
    const accountCreatedAt = new Date(now - 30 * 24 * 60 * 60_000).toISOString();
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: "72", created_at: accountCreatedAt }] } }
    ]);

    await instance.ingest("channel.subscribe", "1", "fixture-remote-before-upgrade", now,
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-remote-before-upgrade");
    const holdUntil = (JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until;
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect(holdUntil).toBe(Number(pending?.received_at) + SUB_NOTICE_HOLD_MS);

    await instance.processPendingEvaluationsForTest(now + 1);
    expect(await instance.eventByMessageIdForTest("fixture-remote-before-upgrade"))
      .toMatchObject({ status: "pending_eval" });

    await instance.ingest("channel.chat.notification", "1", "fixture-remote-before-upgrade-notice", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Number(holdUntil));

    const resolved = await instance.eventByMessageIdForTest("fixture-remote-before-upgrade");
    expect(resolved).toMatchObject({ status: "queued", rule_id: upgradeRuleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "prime", notice: "matched" });
  });

  it("does not report failed enrichment from a lower rule after a released rule matches", async () => {
    const instance = channel("sub-upgrade-release-unreached-remote-failure");
    await configureSignals(instance, "71");
    const firstRuleId = await addBasicRule(instance, "channel.subscribe", "Upgrade condition first",
      [{ field: "ctx.upgrade", op: "eq", value: true }], [{ type: "ignore", count_as: null }]);
    await addBasicRule(instance, "channel.subscribe", "Unreached account age",
      [{ field: "ctx.account_age_days", op: "gte", value: 0 }], [{ type: "ignore", count_as: null }]);
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", status: 503 }
    ]);
    const now = Date.now();

    await instance.ingest("channel.subscribe", "1", "fixture-release-unreached-remote-failure", now,
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-release-unreached-remote-failure");
    expect(pending).toMatchObject({ status: "pending_eval" });
    const holdUntil = (JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until as number;

    await instance.ingest("channel.chat.notification", "1", "fixture-release-unreached-remote-notice", now + 1,
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(holdUntil);

    const released = await instance.eventByMessageIdForTest("fixture-release-unreached-remote-failure");
    expect(released).toMatchObject({ status: "ignored", rule_id: firstRuleId });
    expect(String(released?.render)).not.toContain("enrich_failed");
  });

  it("waits for fresh remote enrichment when a released waiter becomes locally applicable", async () => {
    const instance = channel("sub-upgrade-released-waiter-remote-enrichment");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    const savedResponse = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const savedRules = (await savedResponse.json() as { rules: Array<{ id: number; record_id: string; revision: number;
      is_fallback: boolean; enabled: boolean; event_type: string; name: string; priority: 0 | 1;
      conditions: unknown; text_override: string | null; cooldown_s: number; cooldown_scope: "rule" | "user";
      always_actions: Array<Record<string, unknown>>; choices: Array<Record<string, unknown>>;
      tts_user_text: boolean | null }> }).rules;
    for (const rule of savedRules) {
      if (rule.is_fallback) {
        const updated = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}`, {
          method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
          body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: true, priority: rule.priority,
            conditions: rule.conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
            cooldown_scope: rule.cooldown_scope, always_actions: [{ type: "ignore", count_as: null }], choices: [],
            expected_revision: rule.revision, expected_record_id: rule.record_id })
        }));
        expect(updated.status).toBe(200);
        await updated.body?.cancel();
      } else if (rule.enabled) {
        const updated = await instance.fetch(new Request(`https://channel.internal/rules/${rule.id}`, {
          method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
          body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: false, priority: rule.priority,
            conditions: rule.conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
            cooldown_scope: rule.cooldown_scope, always_actions: rule.always_actions, choices: rule.choices,
            ...(rule.tts_user_text === null ? {} : { tts_user_text: rule.tts_user_text }),
            expected_revision: rule.revision, expected_record_id: rule.record_id })
        }));
        expect(updated.status).toBe(200);
        await updated.body?.cancel();
      }
    }
    let remoteRuleId = 0;
    for (const [priority, name, conditions] of [
      [0, "Tier three account age", [
        { field: "twitch.tier", op: "eq", value: "3000" },
        { field: "ctx.account_age_days", op: "lte", value: 7 }
      ]],
      [1, "Tier two prepaid upgrade", [
        { field: "twitch.tier", op: "eq", value: "2000" },
        { field: "ctx.upgrade", op: "eq", value: true },
        { field: "ctx.duration_months", op: "gte", value: 3 }
      ]]
    ] as const) {
      const response = await instance.fetch(new Request("https://channel.internal/rules", {
        method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "alertwerk.sub", name, enabled: true, priority,
          conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, ...conditions] },
          text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
      }));
      expect(response.status).toBe(201);
      if (priority === 0) remoteRuleId = (await response.json() as { id: number }).id;
      else await response.body?.cancel();
    }
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-remote-waiter-root", subscribeAt,
      subscribe("71", "72", "2000"));
    const root = await instance.eventByMessageIdForTest("fixture-remote-waiter-root");
    const deadlineAt = Number((JSON.parse(String(root?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscribe", "1", "fixture-remote-waiter-child", subscribeAt + 1,
      subscribe("71", "72", "3000"));
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(deadlineAt - 24 * 60 * 60_000).toISOString() }
      ] } },
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(deadlineAt - 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);

    await instance.processPendingEvaluationsForTest(deadlineAt + 1);

    expect(await instance.eventByMessageIdForTest("fixture-remote-waiter-root"))
      .toMatchObject({ status: "ignored" });
    const childAfterRelease = await instance.eventByMessageIdForTest("fixture-remote-waiter-child");
    expect(childAfterRelease).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(childAfterRelease?.plan)).pending_fields).toContain("ctx.account_age_days");

    await instance.processPendingEvaluationsForTest(deadlineAt + 2);

    expect(await instance.eventByMessageIdForTest("fixture-remote-waiter-child"))
      .toMatchObject({ status: "queued", rule_id: remoteRuleId });
  });

  it("schedules a cooldown-blocked subscribe after its held predecessor", async () => {
    const instance = channel("sub-upgrade-cooldown-hold-order");
    const ruleId = await addUpgradeRule(instance, 30);
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() },
      { user_id: "73", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() }
    ]);
    const now = Date.now();

    await instance.ingest("channel.subscribe", "1", "fixture-cooldown-held-first", now,
      subscribe("71", "72", "3000"));
    const first = await instance.eventByMessageIdForTest("fixture-cooldown-held-first");
    const firstHold = (JSON.parse(String(first?.plan)) as Record<string, unknown>).hold_until;
    await instance.ingest("channel.chat.notification", "1", "fixture-cooldown-later-notice", now + 1,
      chatSignal("71", "73", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.ingest("channel.subscribe", "1", "fixture-cooldown-held-later", now + 1,
      subscribe("71", "73", "3000"));

    const later = await instance.eventByMessageIdForTest("fixture-cooldown-held-later");
    const laterPlan = JSON.parse(String(later?.plan)) as Record<string, unknown>;
    expect(first).toMatchObject({ status: "pending_eval" });
    expect(later).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(later?.payload)).alertwerk_sub).toMatchObject({ notice: "matched" });
    expect(laterPlan.cooldown_blocked_until).toBe(firstHold);
    expect(await instance.getAlarmForTest()).toBe(firstHold);

    await instance.processPendingEvaluationsForTest(Number(firstHold));
    expect(await instance.eventByMessageIdForTest("fixture-cooldown-held-first"))
      .toMatchObject({ status: "queued", rule_id: ruleId });
    expect(await instance.eventByMessageIdForTest("fixture-cooldown-held-later"))
      .toMatchObject({ status: "cooldown", rule_id: ruleId });
  });

  it("persists Prime source when a cooldown-deferred subscribe receives its notice during a renewed hold", async () => {
    const instance = channel("sub-upgrade-prime-notice-after-cooldown-release");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await addUpgradeRule(instance, 30);
    const now = Date.now();
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: now - 1 },
      { user_id: "73", tier: "1000", source: "prime", ended_at: null, updated_at: now - 1 }
    ]);

    await instance.ingest("channel.subscribe", "1", "fixture-prime-deferred-root", now,
      subscribe("71", "72", "3000"));
    const root = await instance.eventByMessageIdForTest("fixture-prime-deferred-root");
    const rootDeadline = Number((JSON.parse(String(root?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscribe", "1", "fixture-prime-deferred-child", now + 1,
      subscribe("71", "73", "1000"));

    await instance.processPendingEvaluationsForTest(rootDeadline + 1);
    const child = await instance.eventByMessageIdForTest("fixture-prime-deferred-child");
    const childPlan = JSON.parse(String(child?.plan)) as Record<string, unknown>;
    expect(child).toMatchObject({ status: "pending_eval" });
    expect(childPlan.hold_until).toBeGreaterThan(rootDeadline);
    expect((await instance.subStateForTest()).find((row) => row.user_id === "73"))
      .toMatchObject({ source: "paid" });

    await instance.ingest("channel.chat.notification", "1", "fixture-prime-deferred-child-notice", Date.now(),
      chatSignal("71", "73", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Math.max(Date.now(), Number(childPlan.hold_until)));

    expect((await instance.subStateForTest()).find((row) => row.user_id === "73"))
      .toMatchObject({ tier: "1000", source: "prime", ended_at: null });
  });

  it("recomputes a cooldown successor wake after a timely notice", async () => {
    const instance = channel("sub-upgrade-cooldown-late-notice-order");
    await addUpgradeRule(instance, 30);
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() },
      { user_id: "73", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() }
    ]);
    const now = Date.now();

    await instance.ingest("channel.subscribe", "1", "fixture-cooldown-first-waits", now,
      subscribe("71", "72", "3000"));
    const first = await instance.eventByMessageIdForTest("fixture-cooldown-first-waits");
    const firstPlan = JSON.parse(String(first?.plan)) as Record<string, unknown>;
    await instance.ingest("channel.subscribe", "1", "fixture-cooldown-successor-waits", now + 1,
      subscribe("71", "73", "3000"));
    await instance.ingest("channel.chat.notification", "1", "fixture-successor-notice", Date.now(),
      chatSignal("71", "73", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));

    await instance.processPendingEvaluationsForTest(Date.now());
    const successor = await instance.eventByMessageIdForTest("fixture-cooldown-successor-waits");
    expect(successor).toMatchObject({ status: "pending_eval" });
    await instance.nextWakeForTest(Date.now());
    expect(await instance.getAlarmForTest()).toBe(firstPlan.hold_until);

    await instance.ingest("channel.chat.notification", "1", "fixture-predecessor-notice", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());
    expect(await instance.eventByMessageIdForTest("fixture-cooldown-first-waits"))
      .toMatchObject({ status: "queued" });
    expect(await instance.eventByMessageIdForTest("fixture-cooldown-successor-waits"))
      .toMatchObject({ status: "cooldown" });
  });

  it("releases a cached-notice successor when its held predecessor resolves early", async () => {
    const instance = channel("sub-upgrade-cooldown-predecessor-early-release");
    await addUpgradeRule(instance, 30);
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() },
      { user_id: "73", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() }
    ]);
    const now = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-early-release-first", now,
      subscribe("71", "72", "3000"));
    const first = await instance.eventByMessageIdForTest("fixture-early-release-first");
    const firstPlan = JSON.parse(String(first?.plan)) as Record<string, unknown>;

    await instance.ingest("channel.chat.notification", "1", "fixture-early-release-successor-notice", now + 1,
      chatSignal("71", "73", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.ingest("channel.subscribe", "1", "fixture-early-release-successor", now + 2,
      subscribe("71", "73", "3000"));
    const successor = await instance.eventByMessageIdForTest("fixture-early-release-successor");
    expect(successor).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(successor?.plan))).toMatchObject({ cooldown_blocked_until: firstPlan.hold_until });

    await instance.ingest("channel.chat.notification", "1", "fixture-early-release-first-notice", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());

    expect(await instance.eventByMessageIdForTest("fixture-early-release-first"))
      .toMatchObject({ status: "queued" });
    expect(await instance.eventByMessageIdForTest("fixture-early-release-successor"))
      .toMatchObject({ status: "cooldown" });
  });

  it("does not consume a cached chat notice whose tier differs from the subscribe", async () => {
    const instance = channel("sub-upgrade-notice-tier-match");
    await configureSignals(instance, "71");
    await instance.ingest("channel.chat.notification", "1", "fixture-tier-one-prime-resub", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    await addUpgradeRule(instance);

    await instance.ingest("channel.subscribe", "1", "fixture-tier-three-subscribe", Date.now(),
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-tier-three-subscribe");
    const holdUntil = (JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until;
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect(holdUntil).toBe(Number(pending?.received_at) + SUB_NOTICE_HOLD_MS);

    await instance.ingest("channel.chat.notification", "1", "fixture-tier-three-prime-upgrade", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Number(holdUntil));

    const resolved = await instance.eventByMessageIdForTest("fixture-tier-three-subscribe");
    expect(resolved).toMatchObject({ status: "queued" });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "prime", notice: "matched" });
  });

  it("does not combine cached notice details from different subscription tiers", async () => {
    const instance = channel("sub-upgrade-notice-cache-tier-replacement");
    await configureSignals(instance, "71");
    await instance.ingest("channel.chat.notification", "1", "fixture-tier-one-prime-cache", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "1000" }), signalOptions("71", "chat"));
    await instance.ingest("channel.chat.notification", "1", "fixture-tier-three-resub-cache", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    const upgradeRuleId = await addUpgradeRule(instance);

    await instance.ingest("channel.subscribe", "1", "fixture-tier-three-cache-subscribe", Date.now(),
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-tier-three-cache-subscribe");
    expect(row?.rule_id).not.toBe(upgradeRuleId);
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", duration_months: 2, known: false, notice: "matched" });
  });

  it("does not use a gifted resub notice to enrich a paid purchase", async () => {
    const instance = channel("sub-upgrade-gifted-resub-notice");
    await configureSignals(instance, "71");
    await instance.suppressPendingEvalAlarmForTest(true);
    const upgradeRuleId = await addUpgradeRule(instance, 0, 2);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.ingest("channel.chat.notification", "1", "fixture-gifted-resub-notice", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, is_gift: true, duration_months: 3,
        sub_tier: "3000" }), signalOptions("71", "chat"));

    await instance.ingest("channel.subscribe", "1", "fixture-paid-purchase-after-gifted-resub", Date.now(),
      subscribe("71", "72", "3000"));

    const pending = await instance.eventByMessageIdForTest("fixture-paid-purchase-after-gifted-resub");
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(pending?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", duration_months: 1, notice: "none" });
    expect(pending?.rule_id).not.toBe(upgradeRuleId);
  });

  it("populates upgrade placeholders for test subscriptions without writing subscription state", async () => {
    const instance = channel("sub-upgrade-test-placeholders");
    const upgradeRuleId = await addUpgradeRule(instance);

    await instance.ingest("channel.subscribe", "1", "fixture-upgrade-test-placeholders", Date.now(),
      subscribe("71", "72", "3000"), { isTest: true, fields: {
        "ctx.upgrade": true, "ctx.upgrade_kind": "prime", "ctx.previous_tier": "1000", "ctx.duration_months": 3
      } });

    const row = await instance.eventByMessageIdForTest("fixture-upgrade-test-placeholders");
    expect(row).toMatchObject({ status: "queued", rule_id: upgradeRuleId, is_test: 1 });
    expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))))
      .toMatchObject({ previous_tier: "Stufe 1", upgrade_kind: "Prime zu bezahlt", duration_months: 3 });
    expect(await instance.subStateForTest()).toEqual([]);
  });

  it("tests a plain new subscription as a first month unless upgrade fields are given", async () => {
    const instance = channel("sub-months-plain-test");
    await instance.activate("71");
    for (const [messageId, fields] of [["fixture-months-plain", undefined],
      ["fixture-months-kind", { "ctx.upgrade_kind": "prime" }],
      ["fixture-months-tier", { "ctx.previous_tier": "1000" }]] as const) {
      await instance.ingest("channel.subscribe", "1", messageId, Date.now(), subscribe("71", "72"),
        { isTest: true, ...(fields ? { fields } : {}) });
    }
    const placeholders = async (messageId: string) => eventPlaceholders("channel.subscribe",
      JSON.parse(String((await instance.eventByMessageIdForTest(messageId))?.payload)));
    expect(await placeholders("fixture-months-plain")).toMatchObject({ months: 1, duration_months: 1, upgrade_kind: "" });
    expect(await placeholders("fixture-months-kind")).toMatchObject({ months: "", upgrade_kind: "Prime zu bezahlt" });
    expect(await placeholders("fixture-months-tier")).toMatchObject({ months: "", upgrade_kind: "Höhere Stufe" });
  });

  it("uses one synthetic upgrade state for generic and partially overridden subscription tests", async () => {
    const instance = channel("sub-upgrade-test-synthetic-state");
    const upgradeRuleId = await addUpgradeRule(instance);
    const conflictingRuleId = await addBasicRule(instance, "channel.subscribe", "Conflicting test fixture", [
      { field: "ctx.upgrade", op: "eq", value: false },
      { field: "ctx.upgrade_kind", op: "eq", value: "tier" }
    ], [{ type: "alert", alert_id: 1 }]);

    await instance.ingest("channel.subscribe", "1", "fixture-generic-subscription-test", Date.now(),
      subscribe("71", "72", "1000"), { isTest: true, fields: { "ctx.upgrade": true } });
    await instance.ingest("channel.subscribe", "1", "fixture-partial-subscription-test", Date.now(),
      subscribe("71", "73", "1000"), { isTest: true, fields: { "ctx.upgrade": false } });

    const generic = await instance.eventByMessageIdForTest("fixture-generic-subscription-test");
    const partial = await instance.eventByMessageIdForTest("fixture-partial-subscription-test");
    expect(generic).toMatchObject({ status: "queued", rule_id: upgradeRuleId, is_test: 1 });
    expect(JSON.parse(String(generic?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000", duration_months: 1 });
    expect(partial?.rule_id).not.toBe(conflictingRuleId);
    expect(partial).toMatchObject({ is_test: 1 });
    expect(JSON.parse(String(partial?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", previous_tier: null, duration_months: 1 });
    expect(await instance.subStateForTest()).toEqual([]);
  });

  it("keeps a valid notice for one tier when a later notice arrives for another tier", async () => {
    const instance = channel("sub-upgrade-notice-cache-multiple-tiers");
    await configureSignals(instance, "71");
    await instance.ingest("channel.chat.notification", "1", "fixture-tier-three-prime-cache", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.ingest("channel.chat.notification", "1", "fixture-tier-one-resub-cache", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    const upgradeRuleId = await addUpgradeRule(instance);

    await instance.ingest("channel.subscribe", "1", "fixture-tier-three-multiple-notices", Date.now(),
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-tier-three-multiple-notices");
    expect(row?.rule_id).toBe(upgradeRuleId);
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000", notice: "matched" });
    await expect(instance.rowCountsForTest()).resolves.toMatchObject({ sub_notice: 1 });
  });

  it("preserves prepaid duration when a gift conversion follows an ordinary notice", async () => {
    const instance = channel("sub-upgrade-notice-cache-conversion-priority");
    await configureSignals(instance, "71");
    await instance.ingest("channel.chat.notification", "1", "fixture-tier-three-ordinary-cache", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    await instance.ingest("channel.chat.notification", "1", "fixture-tierless-gift-cache", Date.now(),
      chatSignal("71", "72", "gift_paid_upgrade", {}), signalOptions("71", "chat"));
    const upgradeRuleId = await addUpgradeRule(instance, 0, 2);

    await instance.ingest("channel.subscribe", "1", "fixture-tier-three-gift-conversion", Date.now(),
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-tier-three-gift-conversion");
    expect(row?.rule_id).toBe(upgradeRuleId);
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "gift", duration_months: 2, notice: "matched" });
  });

  it("merges both chat notices while a subscribe is held in either arrival order", async () => {
    for (const giftFirst of [true, false]) {
      const instance = channel(`sub-upgrade-held-notice-merge-${giftFirst ? "gift-first" : "resub-first"}`);
      await configureSignals(instance, "71");
      await instance.suppressPendingEvalAlarmForTest(true);
      const ruleId = await addUpgradeRule(instance, 0, 2);

      await instance.ingest("channel.subscribe", "1", `fixture-held-notice-sub-${giftFirst}`, Date.now(),
        subscribe("71", "72", "3000"));
      const held = await instance.eventByMessageIdForTest(`fixture-held-notice-sub-${giftFirst}`);
      expect(held).toMatchObject({ status: "pending_eval" });
      const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).notice_deadline_at);

      const gift = async (): Promise<void> => {
        await instance.ingest("channel.chat.notification", "1", `fixture-held-gift-${giftFirst}`, Date.now(),
          chatSignal("71", "72", "gift_paid_upgrade", {}), signalOptions("71", "chat"));
      };
      const resub = async (): Promise<void> => {
        await instance.ingest("channel.chat.notification", "1", `fixture-held-resub-${giftFirst}`, Date.now(),
          chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
          signalOptions("71", "chat"));
      };
      if (giftFirst) {
        await gift();
        await resub();
      } else {
        await resub();
        await gift();
      }

      const merged = await instance.eventByMessageIdForTest(`fixture-held-notice-sub-${giftFirst}`);
      expect(merged).toMatchObject({ status: "pending_eval" });
      expect(JSON.parse(String(merged?.payload)).alertwerk_sub)
        .toMatchObject({ upgrade: true, kind: "gift", duration_months: 2, notice: "matched" });

      await instance.processPendingEvaluationsForTest(deadlineAt);
      const resolved = await instance.eventByMessageIdForTest(`fixture-held-notice-sub-${giftFirst}`);
      expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    }
  });

  it("keeps prepaid duration when a Prime conversion notice follows a held resub notice", async () => {
    const instance = channel("sub-upgrade-held-prime-duration");
    await configureSignals(instance, "71");
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await addUpgradeRule(instance, 0, 2);
    await instance.ingest("channel.subscribe", "1", "fixture-held-prime-duration-sub", Date.now(),
      subscribe("71", "72", "3000"));
    await instance.ingest("channel.chat.notification", "1", "fixture-held-prime-duration-resub", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    await instance.ingest("channel.chat.notification", "1", "fixture-held-prime-duration-upgrade", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));

    const held = await instance.eventByMessageIdForTest("fixture-held-prime-duration-sub");
    expect(JSON.parse(String(held?.payload)).alertwerk_sub)
      .toMatchObject({ kind: "prime", duration_months: 2, notice: "matched" });
    await instance.processPendingEvaluationsForTest(
      Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).notice_deadline_at));

    expect(await instance.eventByMessageIdForTest("fixture-held-prime-duration-sub"))
      .toMatchObject({ status: "queued", rule_id: ruleId });
  });

  it("rechecks pending evaluation when a matching notice changes during remote enrichment", async () => {
    const instance = channel("sub-upgrade-held-notice-during-fetch");
    await configureSignals(instance, "71");
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await addRemoteThenUpgradeRules(instance);
    const startedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-notice-race-sub", startedAt,
      subscribe("71", "72", "3000"));
    await instance.ingest("channel.chat.notification", "1", "fixture-notice-race-resub", startedAt + 1,
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    const held = await instance.eventByMessageIdForTest("fixture-notice-race-sub");
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).notice_deadline_at);
    const userLookup = { path: "/helix/users", body: { data: [
      { id: "72", created_at: new Date(deadlineAt - 30 * 24 * 60 * 60_000).toISOString() }
    ] } };
    await instance.setFetchFixturesForTest([userLookup, userLookup]);

    const userFetch = await holdFetchRequest(instance, "/helix/users");
    const inFlight = instance.processPendingEvaluationsForTest(deadlineAt);
    await userFetch.reached();
    await instance.ingest("channel.chat.notification", "1", "fixture-notice-race-prime", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await userFetch.release();
    await inFlight;

    const stillPending = await instance.eventByMessageIdForTest("fixture-notice-race-sub");
    expect(stillPending).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(stillPending?.payload)).alertwerk_sub)
      .toMatchObject({ kind: "prime", duration_months: 2, notice: "matched" });
    await instance.processPendingEvaluationsForTest(deadlineAt);
    expect(await instance.eventByMessageIdForTest("fixture-notice-race-sub"))
      .toMatchObject({ status: "queued", rule_id: ruleId });
  });

  it("skips an expired exact-tier notice when a tierless gift notice is still valid", async () => {
    const instance = channel("sub-upgrade-notice-cache-expired-exact");
    await configureSignals(instance, "71");
    await instance.ingest("channel.chat.notification", "1", "fixture-expired-tier-three-notice", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    await instance.ingest("channel.chat.notification", "1", "fixture-valid-tierless-gift-notice", Date.now(),
      chatSignal("71", "72", "gift_paid_upgrade", {}), signalOptions("71", "chat"));
    await instance.setSubNoticeReceivedAtForTest("72", "3000", Date.now() - SUB_NOTICE_TTL_MS - 1);
    const upgradeRuleId = await addUpgradeRule(instance);

    await instance.ingest("channel.subscribe", "1", "fixture-subscribe-with-valid-gift-notice", Date.now(),
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-subscribe-with-valid-gift-notice");
    expect(row?.rule_id).toBe(upgradeRuleId);
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "gift", notice: "matched" });
  });

  it("does not hold for an upgrade rule whose local tier condition fails", async () => {
    const instance = channel("sub-upgrade-hold-local-miss");
    await instance.activate("71");
    for (const [priority, name, conditions] of [
      [0, "Older accounts", [{ field: "ctx.account_age_days", op: "lte", value: 7 }]],
      [1, "Tier three upgrade", [
        { field: "twitch.tier", op: "eq", value: "3000" },
        { field: "ctx.upgrade", op: "eq", value: true }
      ]]
    ] as const) {
      const response = await instance.fetch(new Request("https://channel.internal/rules", {
        method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "alertwerk.sub", name, enabled: true, priority,
          conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, ...conditions] },
          text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
      }));
      if (response.status !== 201) throw new Error(`local_miss_rule_fixture_failed:${response.status}`);
      await response.body?.cancel();
    }

    await instance.ingest("channel.subscribe", "1", "fixture-tier-one-remote-pending", Date.now(),
      subscribe("71", "72", "1000"));
    const row = await instance.eventByMessageIdForTest("fixture-tier-one-remote-pending");

    expect(row).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(row?.plan))).not.toHaveProperty("notice_deadline_at");
    expect(JSON.parse(String(row?.plan))).not.toHaveProperty("hold_until");
  });

  it("does not let a chat notice received after the hold deadline replace the timeout", async () => {
    const instance = channel("sub-upgrade-late-notice");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    await addUpgradeRule(instance);

    await instance.ingest("channel.subscribe", "1", "fixture-late-notice-sub", Date.now(),
      subscribe("71", "72", "3000"));
    // Schema version 10 stored the deadline only in hold_until.
    await instance.stripSubscriptionNoticeDeadlineForTest("fixture-late-notice-sub");
    await new Promise((resolve) => setTimeout(resolve, SUB_NOTICE_HOLD_MS + 10));
    await instance.ingest("channel.chat.notification", "1", "fixture-late-notice-chat", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());

    const resolved = await instance.eventByMessageIdForTest("fixture-late-notice-sub");
    expect(resolved).toMatchObject({ status: "queued" });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ kind: "tier", previous_tier: "1000", duration_months: 1, notice: "timeout" });
    await expect(instance.rowCountsForTest()).resolves.toMatchObject({ sub_notice: 1 });
  });

  it("keeps a newer tier when an older resub message arrives after the purchase", async () => {
    const instance = channel("sub-upgrade-late-resub-message");
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const purchaseAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-tier-three-purchase", purchaseAt,
      subscribe("71", "72", "3000"));

    await instance.ingest("channel.subscription.message", "1", "fixture-delayed-tier-one-message", purchaseAt - 1, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "1000"
    });

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "3000", source: "paid", ended_at: null })
    ]));
  });

  it("does not let an older higher-tier resub overwrite a newer lower-tier purchase", async () => {
    const instance = channel("sub-upgrade-late-higher-resub-message");
    await configureSignals(instance, "71");
    const oldResubAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "3000", source: "paid", ended_at: null,
      updated_at: oldResubAt, source_event_at: oldResubAt }]);
    const purchaseAt = oldResubAt + 1;

    await instance.ingest("channel.subscribe", "1", "fixture-new-tier-one-purchase", purchaseAt,
      subscribe("71", "72", "1000"));
    await instance.ingest("channel.subscription.message", "1", "fixture-old-tier-three-message", oldResubAt, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid", ended_at: null })
    ]));
  });

  it("preserves the prior tier when a newer subscription message arrives before its subscribe webhook", async () => {
    const instance = channel("sub-upgrade-message-before-subscribe");
    await instance.activate("71");
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const ruleId = await addUpgradeRule(instance);
    await instance.ingest("channel.subscription.message", "1", "fixture-tier-three-message-first", Date.now(), {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid", ended_at: null })
    ]));

    await instance.ingest("channel.subscribe", "1", "fixture-tier-three-sub-after-message", Date.now(),
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-tier-three-sub-after-message");
    expect(row).toMatchObject({ status: "ignored" });
    expect(row?.rule_id).not.toBe(ruleId);
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000", known: true });
  });

  it("keeps resub transition evidence after an ordinary alert without an upgrade rule", async () => {
    const instance = channel("sub-upgrade-transition-after-ordinary-resub");
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    await addBasicRule(instance, "channel.subscription.message", "Ordinary resub alert", [],
      [{ type: "alert", alert_id: 1 }]);

    await instance.ingest("channel.subscription.message", "1", "fixture-ordinary-resub-before-upgrade-rule", Date.now(), {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "3000", source: "paid", ended_at: null })
    ]));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_transition: 1 });

    await addUpgradeRule(instance);
    await instance.ingest("channel.subscribe", "1", "fixture-authoritative-sub-after-ordinary-resub", Date.now(),
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-authoritative-sub-after-ordinary-resub");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000" });
  });

  it("consumes a preexisting transition after a direct confirming resub update", async () => {
    const instance = channel("sub-upgrade-direct-message-consumes-existing-transition");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const snapshotAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: snapshotAt - 1, source_event_at: snapshotAt - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "2000")
    ], pagination: {} } }]);

    await instance.refreshSubSnapshotForTest(snapshotAt);
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_transition: 1 });
    await instance.ingest("channel.subscription.message", "1", "fixture-direct-message-transition-confirmation",
      snapshotAt + 1, { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }),
        tier: "3000" });

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "3000", source: "paid" })
    ]));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_transition: 0 });
  });

  it("consumes a preexisting snapshot transition after a confirming resub reconciliation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-resub-reconcile-consumes-snapshot-transition");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const ruleId = await addUpgradeRule(instance);
    const snapshotAt = Date.now();
    const messageAt = snapshotAt - SUB_SWITCH_GRACE_MS;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: messageAt - 1, source_event_at: messageAt - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "2000")
    ], pagination: {} } }]);

    await instance.refreshSubSnapshotForTest(snapshotAt);
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_transition: 1 });
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "2000")
    ] } }]);
    await instance.ingest("channel.subscription.message", "1", "fixture-confirming-late-resub", messageAt, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "2000"
    });
    await instance.processSubscriptionMessageReconciliationsForTest(snapshotAt);

    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 0, sub_transition: 0 });
    const purchaseAt = snapshotAt + SUB_NOTICE_HOLD_MS * 21;
    vi.setSystemTime(new Date(purchaseAt));
    await instance.ingest("channel.subscribe", "1", "fixture-tier-three-after-reconciled-resub", purchaseAt,
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-tier-three-after-reconciled-resub");
    expect(pending).toMatchObject({ status: "pending_eval" });
    const deadline = Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).notice_deadline_at);
    await instance.processPendingEvaluationsForTest(deadline);

    const purchase = await instance.eventByMessageIdForTest("fixture-tier-three-after-reconciled-resub");
    expect(purchase).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(purchase?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, previous_tier: "2000" });
    await expect(instance.ingest("channel.subscribe", "1", "fixture-tier-three-after-reconciled-resub",
      purchaseAt, subscribe("71", "72", "3000"))).resolves.toBe("duplicate");
    expect(await instance.eventByMessageIdForTest("fixture-tier-three-after-reconciled-resub"))
      .toMatchObject({ status: "queued", rule_id: ruleId });
  });

  it("preserves a transition first captured by the resub that is being reconciled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-resub-reconcile-preserves-captured-transition");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const messageAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: messageAt - 1, source_event_at: messageAt - 1 }]);
    await instance.ingest("channel.subscription.message", "1", "fixture-tier-changing-resub-reconcile", messageAt, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "2000"
    });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 1, sub_transition: 1 });
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "2000")
    ] } }]);

    await instance.processSubscriptionMessageReconciliationsForTest(messageAt + SUB_SWITCH_GRACE_MS + 1);

    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 0, sub_transition: 1 });
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "2000", source: "paid", ended_at: null })
    ]));
  });

  it("recalculates remote fields after a released subscribe becomes locally applicable", async () => {
    // Once the fixture below is used up, further category lookups find nothing.
    const guarded = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://api.twitch.tv/helix/channels?")
        ? Response.json({ data: [] }) : guarded(input, init)));
    const instance = channel("sub-upgrade-released-remote-fields-refresh");
    await configureSignals(instance, "71");
    const addRule = async (priority: number, name: string, conditions: Array<Record<string, unknown>>) => {
      const response = await instance.fetch(new Request("https://channel.internal/rules", {
        method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "alertwerk.sub", name, enabled: true, priority,
          conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, ...conditions] },
          text_override: null, cooldown_s: 0, cooldown_scope: "rule",
          always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
      }));
      expect(response.status).toBe(201);
      await response.body?.cancel();
    };
    await addRule(0, "Newly applicable account age", [
      { field: "twitch.tier", op: "eq", value: "2000" },
      { field: "ctx.session_count", op: "gte", value: 2 },
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ]);
    await addRule(1, "Earlier category lookup", [
      { field: "twitch.tier", op: "eq", value: "2000" },
      { field: "ctx.category_id", op: "eq", value: "no-match" }
    ]);
    await addRule(0, "Upgrade hold", [{ field: "ctx.upgrade", op: "eq", value: true }]);
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() },
      { user_id: "73", tier: "1000", source: "paid", ended_at: null, updated_at: Date.now() }
    ]);
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/channels", body: { data: [{ broadcaster_id: "71", game_id: "fixture-category",
        game_name: "Fixture category" }] } }
    ]);
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-remote-fields-waiter", subscribeAt,
      subscribe("71", "72", "2000"));
    const held = await instance.eventByMessageIdForTest("fixture-remote-fields-waiter");
    const holdUntil = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).hold_until);
    expect(held).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(held?.plan))).toMatchObject({ pending_fields: ["ctx.category_id"],
      ctx: { session_count: 1 } });

    await instance.processPendingEvaluationsForTest(subscribeAt + 1);
    await instance.ingest("channel.subscribe", "1", "fixture-remote-fields-session-increment", subscribeAt + 2,
      subscribe("71", "73", "1000", true));
    expect(await instance.eventByMessageIdForTest("fixture-remote-fields-session-increment"))
      .toMatchObject({ status: "ignored" });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: "72", created_at: new Date(subscribeAt - 30 * 24 * 60 * 60_000).toISOString() }] } }
    ]);

    await instance.processPendingEvaluationsForTest(holdUntil + 1);

    const released = await instance.eventByMessageIdForTest("fixture-remote-fields-waiter");
    expect(released).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(released?.plan))).toMatchObject({ ctx: { session_count: 2 } });
    expect(JSON.parse(String(released?.plan)).pending_fields).toContain("ctx.account_age_days");

    await instance.processPendingEvaluationsForTest(holdUntil + 2);

    expect(await instance.eventByMessageIdForTest("fixture-remote-fields-waiter"))
      .toMatchObject({ status: "queued" });
  });

  it("preserves the prior tier when a snapshot arrives during resub-message grace", async () => {
    const instance = channel("sub-snapshot-message-transition-grace");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const messageAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: messageAt - 1 }]);
    await instance.ingest("channel.subscription.message", "1", "fixture-message-transition-grace-first", messageAt,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000" });
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "3000")
    ], pagination: {} } }]);

    await instance.refreshSubSnapshotForTest(messageAt + 1);
    await instance.ingest("channel.subscribe", "1", "fixture-subscribe-after-message-snapshot", messageAt + 2,
      subscribe("71", "72", "3000"));

    const event = await instance.eventByMessageIdForTest("fixture-subscribe-after-message-snapshot");
    expect(JSON.parse(String(event?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000" });
  });

  it("preserves previous tier placeholders when a tier-changing subscription message arrives first", async () => {
    const instance = channel("sub-upgrade-placeholder-message-first");
    await instance.activate("71");
    const ruleResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Upgrade placeholders", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, ] }, text_override: "{previous_tier} {upgrade_kind}",
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
        expected_revision: 0 })
    }));
    expect(ruleResponse.status).toBe(201);
    const silentMessageRule = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Ignore resub message",
        enabled: true, priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }, ] }, text_override: null,
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "ignore", count_as: null }],
        choices: [], expected_revision: 0 })
    }));
    expect(silentMessageRule.status).toBe(201);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const messageAt = Date.now();
    await instance.ingest("channel.subscription.message", "1", "fixture-placeholder-tier-message", messageAt, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });
    expect((await instance.eventByMessageIdForTest("fixture-placeholder-tier-message"))?.status).toBe("ignored");

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: null });
    await instance.ingest("channel.subscribe", "1", "fixture-placeholder-tier-subscribe", messageAt + 1,
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-placeholder-tier-subscribe");
    expect(row?.status).toBe("queued");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000", known: true });
    expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))))
      .toMatchObject({ previous_tier: "Stufe 1", upgrade_kind: "Höhere Stufe" });
  });

  it("applies a mismatched resub message after its grace when no subscribe webhook arrives", async () => {
    const instance = channel("sub-upgrade-message-reconcile-without-webhook");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const messageAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: messageAt, source_event_at: messageAt }]);

    await instance.ingest("channel.subscription.message", "1", "fixture-message-without-subscribe", messageAt + 1, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid", ended_at: null })
    ]));
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "3000" }
    ] } }]);

    await instance.processSubscriptionMessageReconciliationsForTest(Date.now() + SUB_SWITCH_GRACE_MS + 60_000);

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "3000", source: "paid", ended_at: null })
    ]));
  });

  it("does not let an older same-tier resub message advance a queued subscription end", async () => {
    const instance = channel("sub-upgrade-message-before-newer-end");
    await configureSignals(instance, "71");
    const priorAt = Date.now() - SUB_SWITCH_GRACE_MS - 60_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const endAt = Date.now() + 1_000;
    await instance.ingest("channel.subscription.end", "1", "fixture-newer-end-before-old-message", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.ingest("channel.subscription.message", "1", "fixture-old-message-after-newer-end", endAt - 100,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "1000" });

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: null, updated_at: priorAt });
  });

  it("does not let an older Prime resub notice advance a queued subscription end", async () => {
    const instance = channel("sub-prime-notice-before-newer-end");
    await configureSignals(instance, "71");
    const priorAt = Date.now() - SUB_SWITCH_GRACE_MS - 60_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const endAt = Date.now() + 1_000;
    await instance.ingest("channel.subscription.end", "1", "fixture-newer-end-before-prime-notice", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.ingest("channel.chat.notification", "1", "fixture-old-prime-notice-after-newer-end", endAt - 100,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 2, sub_tier: "1000" }),
      signalOptions("71", "chat"));

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: null, updated_at: priorAt });
  });

  it("reconciles valid resub messages while retrying only a malformed Helix row", async () => {
    const instance = channel("sub-upgrade-message-invalid-helix-row");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const receivedAt = Date.now();
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null,
        updated_at: receivedAt - 60_000, source_event_at: receivedAt - 60_000 },
      { user_id: "73", tier: "1000", source: "paid", ended_at: null,
        updated_at: receivedAt - 60_000, source_event_at: receivedAt - 60_000 }
    ]);
    for (const userId of ["72", "73"]) {
      await instance.ingest("channel.subscription.message", "1", `fixture-message-invalid-batch-${userId}`,
        receivedAt + 1, { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: userId }),
          tier: "3000" });
    }
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "3000" },
      { ...helixSubscription("73"), tier: "invalid" }
    ] } }]);

    await instance.processSubscriptionMessageReconciliationsForTest(Date.now() + SUB_SWITCH_GRACE_MS + 60_000);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", source: "paid", ended_at: null });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "73"))
      .toMatchObject({ tier: "1000", source: "paid", ended_at: null });
    expect((await instance.rowCountsForTest()).sub_message_reconcile).toBe(1);
  });

  it("keeps a same-tier resub message from outranking the authoritative subscribe source", async () => {
    const instance = channel("sub-upgrade-same-tier-source-order");
    const oldAt = Date.now() - 10_000;
    const subscribeAt = oldAt + 5_000;
    const messageAt = subscribeAt + 100;
    await instance.activate("71");
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: oldAt, source_event_at: oldAt }]);

    await instance.ingest("channel.subscription.message", "1", "fixture-same-tier-message-before-sub", messageAt, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "1000"
    });
    await instance.ingest("channel.subscribe", "1", "fixture-same-tier-authoritative-gift-sub", subscribeAt,
      subscribe("71", "72", "1000", true));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "gift", source_event_at: subscribeAt })
    ]));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 0 });
  });

  it("does not infer an authoritative source from a first resub message without source evidence", async () => {
    const instance = channel("sub-upgrade-first-message-source-ambiguous");
    await instance.activate("71");
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscription.message", "1", "fixture-first-message-before-gift-sub",
      subscribeAt + 100, {
        ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "1000"
      });

    expect(await instance.subStateForTest()).toEqual([]);
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 1 });
    await instance.ingest("channel.subscribe", "1", "fixture-first-authoritative-gift-sub", subscribeAt,
      subscribe("71", "72", "1000", true));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "gift", source_event_at: subscribeAt })
    ]));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 0 });
  });

  it("defers end reconciliation for placeholder-only upgrade rules", async () => {
    const instance = channel("sub-upgrade-placeholder-reconcile-deferral");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const ruleResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Upgrade placeholders", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, ] }, text_override: "{previous_tier} {upgrade_kind}",
        cooldown_s: 0, cooldown_scope: "rule", always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(ruleResponse.status).toBe(201);
    await ruleResponse.body?.cancel();
    const oldAt = Date.now() - SUB_SWITCH_GRACE_MS - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: oldAt, source_event_at: oldAt }]);
    const endAt = Date.now();
    await instance.ingest("channel.subscription.end", "1", "fixture-placeholder-only-end", endAt,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "3000")
    ] } }]);

    await instance.processSubscriptionEndReconciliationsForTest(endAt + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid" });
    await instance.ingest("channel.subscribe", "1", "fixture-placeholder-only-upgrade", endAt + 2,
      subscribe("71", "72", "3000"));

    const row = await instance.eventByMessageIdForTest("fixture-placeholder-only-upgrade");
    expect(row).toMatchObject({ status: "queued" });
    expect(JSON.parse(String(row?.plan))).not.toHaveProperty("hold_until");
    expect(JSON.parse(String(row?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, previous_tier: "1000" });
    expect(eventPlaceholders("channel.subscribe", JSON.parse(String(row?.payload))))
      .toMatchObject({ previous_tier: "Stufe 1", upgrade_kind: "Höhere Stufe" });
  });

  it("keeps a tier-changed resub candidate across an old Tier 1 end in either delivery order", async () => {
    for (const endFirst of [true, false]) {
      const instance = channel(`sub-upgrade-message-end-order-${endFirst ? "end-first" : "message-first"}`);
      await configureSignals(instance, "71");
      await storeSnapshotToken(instance, "71");
      await addUpgradeRule(instance);
      const now = Date.now();
      const messageAt = now + 1;
      const endAt = endFirst ? now : now + 2;
      await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
        updated_at: now - SUB_SWITCH_GRACE_MS - 1, source_event_at: now - 60_000 }]);
      await instance.setFetchFixturesForTest([
        { path: "/helix/subscriptions", body: { data: [
          { ...helixSubscription("72"), tier: "3000" }
        ] } },
        { path: "/helix/subscriptions", body: { data: [
          { ...helixSubscription("72"), tier: "3000" }
        ] } }
      ]);
      const sendMessage = async (): Promise<void> => {
        await instance.ingest("channel.subscription.message", "1", `fixture-message-old-end-${endFirst}`, messageAt,
          { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000" });
      };
      const sendEnd = async (): Promise<void> => {
        await instance.ingest("channel.subscription.end", "1", `fixture-end-old-cycle-${endFirst}`, endAt,
          endSignal("71", "72"), signalOptions("71", "end"));
      };
      if (endFirst) {
        await sendEnd();
        await sendMessage();
      } else {
        await sendMessage();
        await sendEnd();
      }

      expect((await instance.rowCountsForTest()).sub_message_reconcile).toBe(1);
      await instance.processSubscriptionMessageReconciliationsForTest(Date.now() + SUB_SWITCH_GRACE_MS + 60_000);
      expect((await instance.fetchCallsForTest()).some((call) => new URL(call.url).pathname ===
        "/helix/subscriptions")).toBe(true);
      expect((await instance.rowCountsForTest()).sub_message_reconcile).toBe(0);
      expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
        expect.objectContaining({ user_id: "72", tier: "3000", source: "paid", ended_at: null })
      ]));
    }
  });

  it("lets a same-tier subscribe webhook establish gift state when its resub message arrived first", async () => {
    const instance = channel("sub-upgrade-message-before-gift-subscribe");
    await configureSignals(instance, "71");
    await addUpgradeRule(instance);
    const purchaseAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: purchaseAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: purchaseAt - 60_000 }]);
    await instance.ingest("channel.subscription.message", "1", "fixture-gift-message-before-subscribe", purchaseAt + 1,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000" });

    await instance.ingest("channel.subscribe", "1", "fixture-gift-subscribe-before-message-time", purchaseAt,
      subscribe("71", "72", "3000", true));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "3000", source: "gift", ended_at: null })
    ]));
  });

  it("does not mark a new Prime subscription as an upgrade in either delivery order", async () => {
    for (const noticeFirst of [true, false]) {
      const instance = channel(`sub-upgrade-new-prime-${noticeFirst ? "notice-first" : "sub-first"}`);
      await configureSignals(instance, "71");
      const upgradeRuleId = await addUpgradeRule(instance);
      const sendNotice = async (): Promise<void> => {
        await instance.ingest("channel.chat.notification", "1", "fixture-new-prime-notice", Date.now(),
          chatSignal("71", "72", "sub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
          signalOptions("71", "chat"));
      };
      const sendSubscribe = async (): Promise<void> => {
        await instance.ingest("channel.subscribe", "1", "fixture-new-prime-sub", Date.now(),
          subscribe("71", "72", "1000"));
      };
      if (noticeFirst) await sendNotice();
      await sendSubscribe();
      if (!noticeFirst) await sendNotice();
      await instance.processPendingEvaluationsForTest(Date.now() + 1);

      const row = await instance.eventByMessageIdForTest("fixture-new-prime-sub");
      expect(row).toMatchObject({ status: "queued" });
      expect(row?.rule_id).not.toBe(upgradeRuleId);
      expect(JSON.parse(String(row?.payload)).alertwerk_sub).toMatchObject({ upgrade: false, kind: "none", known: false });
      expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
        expect.objectContaining({ user_id: "72", tier: "1000", source: "prime", ended_at: null })
      ]));
    }
  });

  it("updates Prime state when its matching chat notice predates the subscribe webhook", async () => {
    const instance = channel("sub-upgrade-prime-notice-older-timestamp");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await addUpgradeRule(instance);
    const purchaseAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-prime-older-notice-sub", purchaseAt,
      subscribe("71", "72", "1000"));
    const pending = await instance.eventByMessageIdForTest("fixture-prime-older-notice-sub");
    const deadlineAt = Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).notice_deadline_at);

    await instance.ingest("channel.chat.notification", "1", "fixture-prime-older-chat-notice", purchaseAt - 1,
      chatSignal("71", "72", "sub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));

    expect(await instance.subStateForTest()).toEqual([]);
    await instance.processPendingEvaluationsForTest(deadlineAt);
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-prime-older-notice-sub"))?.payload))
      .alertwerk_sub).toMatchObject({ upgrade: false, kind: "none", notice: "matched" });
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "prime", ended_at: null })
    ]));
  });

  it("keeps a held Prime renewal from becoming a Prime conversion", async () => {
    const instance = channel("sub-upgrade-prime-renewal-held");
    await configureSignals(instance, "71");
    const upgradeRuleId = await addUpgradeRule(instance);
    const purchaseAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "prime", ended_at: null,
      updated_at: purchaseAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: purchaseAt - 60_000 }]);

    await instance.ingest("channel.subscribe", "1", "fixture-prime-renewal-sub", purchaseAt,
      subscribe("71", "72", "1000"));
    const pending = await instance.eventByMessageIdForTest("fixture-prime-renewal-sub");
    const deadlineAt = Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).notice_deadline_at);
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-renewal-notice", purchaseAt,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(deadlineAt);

    const resolved = await instance.eventByMessageIdForTest("fixture-prime-renewal-sub");
    expect(resolved).toMatchObject({ status: "queued" });
    expect(resolved?.rule_id).not.toBe(upgradeRuleId);
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: false, kind: "none", notice: "matched" });
  });

  it("corrects Prime state from an older matching chat timestamp without an upgrade hold", async () => {
    const instance = channel("sub-upgrade-prime-source-no-rule");
    await configureSignals(instance, "71");
    const purchaseAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: purchaseAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: purchaseAt - 60_000 }]);

    await instance.ingest("channel.subscribe", "1", "fixture-prime-no-rule-sub", purchaseAt,
      subscribe("71", "72", "1000"));
    const immediate = await instance.eventByMessageIdForTest("fixture-prime-no-rule-sub");
    expect(immediate).toMatchObject({ status: "queued" });
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-no-rule-notice", purchaseAt - 1,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "prime", ended_at: null })
    ]));
  });

  it("deduplicates subscribe, end, and chat notices, then rejects an old ended upgrade", async () => {
    const instance = channel("sub-upgrade-duplicates-and-end");
    await configureSignals(instance, "71");
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const startCounts = await instance.rowCountsForTest();
    await expect(instance.ingest("channel.subscribe", "1", "fixture-duplicate-sub", Date.now(),
      subscribe("71", "72", "1000"))).resolves.toBe("accepted");
    const afterSubscribe = await instance.rowCountsForTest();
    await expect(instance.ingest("channel.subscribe", "1", "fixture-duplicate-sub", Date.now(),
      subscribe("71", "72", "1000"))).resolves.toBe("duplicate");
    expect(await instance.rowCountsForTest()).toEqual(afterSubscribe);
    expect(afterSubscribe.event).toBe(startCounts.event + 1);

    await expect(instance.ingest("channel.subscription.end", "1", "fixture-duplicate-end", Date.now(),
      endSignal("71", "72"), signalOptions("71", "end"))).resolves.toBe("silent");
    const ended = await instance.subStateForTest();
    await expect(instance.ingest("channel.subscription.end", "1", "fixture-duplicate-end", Date.now(),
      endSignal("71", "72"), signalOptions("71", "end"))).resolves.toBe("duplicate");
    expect(await instance.subStateForTest()).toEqual(ended);

    const notice = chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2 });
    await expect(instance.ingest("channel.chat.notification", "1", "fixture-duplicate-notice", Date.now(), notice,
      signalOptions("71", "chat"))).resolves.toBe("silent");
    const afterNotice = await instance.rowCountsForTest();
    await expect(instance.ingest("channel.chat.notification", "1", "fixture-duplicate-notice", Date.now(), notice,
      signalOptions("71", "chat"))).resolves.toBe("duplicate");
    expect(await instance.rowCountsForTest()).toEqual(afterNotice);

    const beforeUnknownEnd = await instance.rowCountsForTest();
    await expect(instance.ingest("channel.subscription.end", "1", "fixture-end-no-subscribe", Date.now(),
      endSignal("71", "73"), signalOptions("71", "end"))).resolves.toBe("silent");
    expect(await instance.subStateForTest()).toEqual(ended);
    expect((await instance.rowCountsForTest()).seen_id).toBe(beforeUnknownEnd.seen_id + 1);

    const now = Date.now();
    await instance.setSubStateForTest([{ user_id: "74", tier: "1000", source: "paid",
      ended_at: now - SUB_SWITCH_GRACE_MS - 1, updated_at: now - SUB_SWITCH_GRACE_MS - 1 }]);
    const ruleId = await addUpgradeRule(instance);
    await instance.ingest("channel.subscribe", "1", "fixture-old-ended-upgrade", Date.now(),
      subscribe("71", "74", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-old-ended-upgrade");
    const holdUntil = (JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until;
    await instance.processPendingEvaluationsForTest(Number(holdUntil));
    const resolved = await instance.eventByMessageIdForTest("fixture-old-ended-upgrade");
    expect(resolved).toMatchObject({ status: "queued" });
    expect(resolved?.rule_id).not.toBe(ruleId);
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub).toMatchObject({ upgrade: false, known: true,
      notice: "timeout" });
  });

  it("keeps missing-token and missing-scope channels working without Helix calls", async () => {
    for (const tokenState of ["missing", "scope"] as const) {
      const instance = channel(`sub-upgrade-no-token-${tokenState}`);
      if (tokenState === "missing") await instance.activate("71");
      else await storeSnapshotToken(instance, "71", ["user:read:chat"]);
      const snapshotNow = Date.now();
      await instance.refreshSubSnapshotForTest(snapshotNow);
      expect(await instance.fetchCallsForTest()).toEqual([]);
      expect(await instance.subSnapshotForTest()).toMatchObject({ next_at: tokenState === "missing"
        ? snapshotNow + SUB_SNAPSHOT_RETRY_MS : snapshotNow + 24 * 60 * 60_000 });

      const ruleId = await addUpgradeRule(instance);
      await instance.ingest("channel.subscribe", "1", `fixture-unknown-sub-${tokenState}`, Date.now(),
        subscribe("71", "72", "3000"));
      const pending = await instance.eventByMessageIdForTest(`fixture-unknown-sub-${tokenState}`);
      const holdUntil = (JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until;
      await instance.processPendingEvaluationsForTest(Number(holdUntil));
      const resolved = await instance.eventByMessageIdForTest(`fixture-unknown-sub-${tokenState}`);
      expect(resolved).toMatchObject({ status: "queued" });
      expect(resolved?.rule_id).not.toBe(ruleId);
      expect(JSON.parse(String(resolved?.payload)).alertwerk_sub).toMatchObject({ upgrade: false, known: false,
        notice: "timeout" });
      expect(await instance.fetchCallsForTest()).toEqual([]);
    }
  });

  it("holds only a matching upgrade rule until its deadline and never wakes in a loop", async () => {
    const instance = channel("sub-upgrade-hold-timeout");
    const channelId = "71";
    const userId = "72";
    const ruleId = await addUpgradeRule(instance);
    await instance.activate(channelId);
    await instance.setSubStateForTest([{ user_id: userId, tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const now = Date.now();

    await instance.ingest("channel.subscribe", "1", "fixture-timeout-sub", now,
      subscribe(channelId, userId, "3000"));

    const pending = await instance.eventByMessageIdForTest("fixture-timeout-sub");
    expect(pending).toMatchObject({ status: "pending_eval" });
    const holdUntil = (JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until;
    expect(holdUntil).toBe(Number(pending?.received_at) + SUB_NOTICE_HOLD_MS);
    expect(await instance.getAlarmForTest()).toBe(holdUntil);

    await instance.processPendingEvaluationsForTest(Number(holdUntil) - 2_000);
    await instance.nextWakeForTest(Number(holdUntil) - 2_000);
    expect(await instance.eventByMessageIdForTest("fixture-timeout-sub")).toMatchObject({ status: "pending_eval" });
    expect(await instance.getAlarmForTest()).toBe(holdUntil);

    await instance.processPendingEvaluationsForTest(Number(holdUntil));
    await instance.nextWakeForTest(Number(holdUntil));
    const resolved = await instance.eventByMessageIdForTest("fixture-timeout-sub");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub).toMatchObject({ notice: "timeout", duration_months: 1 });
  });

  it("releases a resub after its held subscribe resolves without output", async () => {
    const instance = channel("sub-upgrade-held-merge-release");
    await instance.activate("71");
    const ruleResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Ignore non-upgrades", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, { field: "ctx.upgrade", op: "eq", value: false }] },
        text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 })
    }));
    expect(ruleResponse.status).toBe(201);
    await ruleResponse.body?.cancel();

    await instance.ingest("channel.subscribe", "1", "fixture-held-merge-subscribe", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-held-merge-subscribe");
    const holdUntil = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    expect(parent).toMatchObject({ status: "pending_eval" });

    await instance.ingest("channel.subscription.message", "1", "fixture-held-merge-resub", Date.now(), {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });

    expect(await instance.eventByMessageIdForTest("fixture-held-merge-resub"))
      .toMatchObject({ status: "pending_eval" });
    await instance.processPendingEvaluationsForTest(holdUntil);

    expect(await instance.eventByMessageIdForTest("fixture-held-merge-subscribe"))
      .toMatchObject({ status: "ignored" });
    expect(await instance.eventByMessageIdForTest("fixture-held-merge-resub"))
      .toMatchObject({ status: "queued" });
  });

  it("keeps later resubs out of history and state until their held subscribe releases", async () => {
    const instance = channel("sub-upgrade-held-resub-history");
    await instance.activate("71");
    await addBasicRule(instance, "channel.subscribe", "Held subscribe output",
      [{ field: "ctx.upgrade", op: "eq", value: false }], [{ type: "alert", alert_id: 1 }]);
    const messageRuleId = await addBasicRule(instance, "channel.subscription.message", "One fresh resub",
      [{ field: "ctx.session_count", op: "eq", value: 1 }],
      [{ type: "alert", alert_id: 1 }]);

    await instance.ingest("channel.subscribe", "1", "fixture-history-held-sub", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-history-held-sub");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    const beforeWaiters = await instance.rowCountsForTest();
    const stateBeforeWaiters = await instance.subStateForTest();

    for (const messageId of ["fixture-history-held-resub-one", "fixture-history-held-resub-two"]) {
      await instance.ingest("channel.subscription.message", "1", messageId, Date.now(), {
        ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
      });
    }

    expect(await instance.rowCountsForTest()).toMatchObject({ recent: beforeWaiters.recent,
      stat: beforeWaiters.stat, sub_seen: beforeWaiters.sub_seen, sub_merge: beforeWaiters.sub_merge });
    expect(await instance.subStateForTest()).toEqual(stateBeforeWaiters);
    await instance.processPendingEvaluationsForTest(deadlineAt);

    expect(await instance.eventByMessageIdForTest("fixture-history-held-resub-one"))
      .toMatchObject({ status: "ignored" });
    expect(await instance.eventByMessageIdForTest("fixture-history-held-resub-two"))
      .toMatchObject({ status: "ignored" });
    expect(await instance.rowCountsForTest()).toMatchObject({ recent: beforeWaiters.recent + 1,
      stat: beforeWaiters.stat + 1, sub_seen: beforeWaiters.sub_seen + 1 });

    await instance.ingest("channel.subscription.message", "1", "fixture-history-after-held-resubs", Date.now(), {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "74" }), tier: "1000"
    });
    expect(await instance.eventByMessageIdForTest("fixture-history-after-held-resubs"))
      .toMatchObject({ status: "queued", rule_id: messageRuleId });
  });

  it("holds an enriched subscribe behind a pending shared cooldown predecessor", async () => {
    const instance = channel("sub-upgrade-held-shared-cooldown");
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Remote upgrade cooldown", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "ctx.upgrade", op: "eq", value: true },
          { field: "ctx.account_age_days", op: "lte", value: 7 }
        ] }, text_override: null, cooldown_s: 30, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(response.status).toBe(201);
    await response.body?.cancel();
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: priorAt },
      { user_id: "73", tier: "1000", source: "paid", ended_at: null, updated_at: priorAt }
    ]);

    await instance.ingest("channel.subscribe", "1", "fixture-cooldown-parent", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-cooldown-parent");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscribe", "1", "fixture-cooldown-waiter", Date.now(),
      subscribe("71", "73", "3000"));

    const waiter = await instance.eventByMessageIdForTest("fixture-cooldown-waiter");
    expect(waiter).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(waiter?.plan))).toMatchObject({ defer_until_seq: parent?.seq,
      deferred_by_subscribe: true });
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid" })
    ]));
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "73", tier: "1000", source: "paid", source_event_at: priorAt })
    ]));
    expect(await instance.rowCountsForTest()).toMatchObject({ recent: 0, stat: 0, sub_seen: 0, sub_merge: 0 });
    expect(await instance.getAlarmForTest()).toBe(deadlineAt);
  });

  it("establishes a notice hold for a cooldown deferred subscribe processed in a later batch", async () => {
    const instance = channel("sub-upgrade-later-batch-notice-hold");
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Batched remote upgrade", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "twitch.tier", op: "eq", value: "3000" },
          { field: "ctx.upgrade", op: "eq", value: true },
          { field: "ctx.account_age_days", op: "lte", value: 7 }
        ] }, text_override: null, cooldown_s: 30, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(response.status).toBe(201);
    await response.body?.cancel();
    const ordinaryResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Gift age lookup", enabled: true,
        priority: 1, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "twitch.tier", op: "eq", value: "1000" },
          { field: "ctx.account_age_days", op: "lte", value: 7 }
        ] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(ordinaryResponse.status).toBe(201);
    await ordinaryResponse.body?.cancel();
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest(["72", "73"].map((user_id) => ({ user_id, tier: "1000" as const,
      source: "paid" as const, ended_at: null, updated_at: priorAt, source_event_at: priorAt })));
    await instance.ingest("channel.subscribe", "1", "fixture-later-batch-upgrade-root", Date.now(),
      subscribe("71", "72", "3000"));
    for (const [index, userId] of ["74", "75", "76", "77", "78", "79", "80", "81", "82"].entries()) {
      await instance.ingest("channel.subscribe", "1", `fixture-later-batch-age-${index}`, Date.now(),
        subscribe("71", userId, "1000"));
    }
    await instance.ingest("channel.subscribe", "1", "fixture-later-batch-upgrade-target", Date.now(),
      subscribe("71", "73", "3000"));

    const first = await instance.eventByMessageIdForTest("fixture-later-batch-upgrade-root");
    const firstDeadline = Number((JSON.parse(String(first?.plan)) as Record<string, unknown>).hold_until);
    await instance.processPendingEvaluationsForTest(firstDeadline + 1);
    const later = await instance.eventByMessageIdForTest("fixture-later-batch-upgrade-target");
    expect(later).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(later?.plan))).toMatchObject({ defer_until_seq: first?.seq });

    await instance.processPendingEvaluationsForTest(firstDeadline + 2);

    const afterLaterBatch = await instance.eventByMessageIdForTest("fixture-later-batch-upgrade-target");
    expect(afterLaterBatch).toMatchObject({ status: "pending_eval" });
    expect(Number((JSON.parse(String(afterLaterBatch?.plan)) as Record<string, unknown>).notice_deadline_at))
      .toBeGreaterThan(firstDeadline + 2);
  });

  it("applies deferred subscription evidence in order before expiring held events", async () => {
    const instance = channel("sub-upgrade-expired-barrier-state");
    await addUpgradeRule(instance);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-expired-barrier-parent", receivedAt,
      subscribe("71", "72", "2000"));
    await instance.ingest("channel.subscribe", "1", "fixture-expired-barrier-child", receivedAt + 1,
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-expired-barrier-parent");
    const child = await instance.eventByMessageIdForTest("fixture-expired-barrier-child");
    expect(parent).toMatchObject({ status: "pending_eval" });
    expect(child).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(child?.plan))).toMatchObject({ defer_until_seq: parent?.seq,
      deferred_by_subscribe: true });

    await instance.trim(receivedAt + 6 * SUB_NOTICE_TTL_MS);

    expect(await instance.eventByMessageIdForTest("fixture-expired-barrier-parent"))
      .toMatchObject({ status: "expired" });
    expect(await instance.eventByMessageIdForTest("fixture-expired-barrier-child"))
      .toMatchObject({ status: "expired" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", ended_at: null });
    expect(await instance.rowCountsForTest()).toMatchObject({ recent: 0, stat: 0, sub_seen: 0, sub_merge: 0 });
  });

  it("rechecks the current merge record between waiters released after a held subscribe", async () => {
    const instance = channel("sub-upgrade-held-merge-waiter-chain");
    await instance.activate("71");
    await addBasicRule(instance, "channel.subscribe", "Ignore non-upgrades",
      [{ field: "ctx.upgrade", op: "eq", value: false }], [{ type: "ignore", count_as: null }]);

    await instance.ingest("channel.subscribe", "1", "fixture-waiter-chain-sub", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-waiter-chain-sub");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscription.message", "1", "fixture-waiter-chain-first", Date.now(), {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });
    await instance.ingest("channel.subscription.message", "1", "fixture-waiter-chain-second", Date.now(), {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
    });
    await instance.nextWakeForTest(Date.now());
    expect(await instance.getAlarmForTest()).toBe(deadlineAt);

    await instance.processPendingEvaluationsForTest(deadlineAt);

    expect(await instance.eventByMessageIdForTest("fixture-waiter-chain-sub"))
      .toMatchObject({ status: "ignored" });
    expect(await instance.eventByMessageIdForTest("fixture-waiter-chain-first"))
      .toMatchObject({ status: "queued" });
    expect(await instance.eventByMessageIdForTest("fixture-waiter-chain-second"))
      .toMatchObject({ status: "ignored", render: expect.stringContaining("merged_user") });
  });

  it("replaces an expired merge record before releasing subsequent held waiters", async () => {
    const instance = channel("sub-upgrade-held-merge-replaces-expired");
    await instance.activate("71");
    await addBasicRule(instance, "channel.subscribe", "Ignore non-upgrades",
      [{ field: "ctx.upgrade", op: "eq", value: false }], [{ type: "ignore", count_as: null }]);
    const messageRuleId = await addBasicRule(instance, "channel.subscription.message", "Resub output", [],
      [{ type: "alert", alert_id: 1 }]);
    await instance.setSubMergeForTest("72", Date.now() - 120_000, "fixture-expired-merge-record");

    await instance.ingest("channel.subscribe", "1", "fixture-expired-merge-parent", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-expired-merge-parent");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    for (const messageId of ["fixture-expired-merge-first", "fixture-expired-merge-second"]) {
      await instance.ingest("channel.subscription.message", "1", messageId, Date.now(), {
        ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
      });
    }

    await instance.processPendingEvaluationsForTest(deadlineAt);

    expect(await instance.eventByMessageIdForTest("fixture-expired-merge-first"))
      .toMatchObject({ status: "queued", rule_id: messageRuleId });
    expect(await instance.eventByMessageIdForTest("fixture-expired-merge-second"))
      .toMatchObject({ status: "ignored", render: expect.stringContaining("merged_user") });
  });

  it("keeps long subscription waiter chains asleep until the root hold expires", async () => {
    // The test clock keeps all waiters inside the root hold, however long the ingests really take.
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = Date.now();
    const instance = channel("sub-upgrade-held-long-waiter-chain");
    await instance.activate("71");
    await addUpgradeRule(instance);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    await instance.ingest("channel.subscribe", "1", "fixture-long-chain-parent", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-long-chain-parent");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);

    for (let index = 0; index < 66; index += 1) {
      vi.setSystemTime(startedAt + index + 1);
      await instance.ingest("channel.subscription.message", "1", `fixture-long-chain-${index}`, Date.now(), {
        ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000"
      });
    }

    expect(await instance.getAlarmForTest()).toBe(deadlineAt);
  });

  it("holds a subscribe for duration evidence when its rule becomes applicable at release", async () => {
    const instance = channel("sub-upgrade-release-discovers-duration-rule");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    const remoteResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Remote predecessor", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "twitch.tier", op: "eq", value: "3000" },
          { field: "ctx.upgrade", op: "eq", value: true },
          { field: "ctx.account_age_days", op: "lte", value: 7 }
        ] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(remoteResponse.status).toBe(201);
    await remoteResponse.body?.cancel();
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Duration after held history", [
      { field: "ctx.session_count", op: "eq", value: 3 },
      { field: "ctx.duration_months", op: "gte", value: 3 }
    ], [{ type: "alert", alert_id: 1 }]);
    await addBasicRule(instance, "channel.subscribe", "Ignore unresolved duration misses",
      [{ field: "twitch.tier", op: "in", value: ["1000", "2000", "3000"] }],
      [{ type: "ignore", count_as: null }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);

    await instance.ingest("channel.subscribe", "1", "fixture-release-duration-root", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-release-duration-root");
    const rootDeadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscribe", "1", "fixture-release-duration-middle", Date.now(),
      subscribe("71", "72", "1000"));
    await instance.ingest("channel.subscribe", "1", "fixture-release-duration-last", Date.now(),
      subscribe("71", "72", "2000"));

    await new Promise((resolve) => setTimeout(resolve, Math.max(0, rootDeadlineAt - Date.now() + 1)));
    await instance.processPendingEvaluationsForTest(Date.now());

    const last = await instance.eventByMessageIdForTest("fixture-release-duration-last");
    const lastPlan = JSON.parse(String(last?.plan)) as Record<string, unknown>;
    expect(last).toMatchObject({ status: "pending_eval" });
    expect(lastPlan.pending_fields).toContain("ctx.duration_months");
    expect(Number(lastPlan.notice_deadline_at)).toBeGreaterThan(Date.now());
    const releaseStamp = JSON.parse(String(last?.payload)).alertwerk_sub;
    expect(releaseStamp).toMatchObject({ upgrade: true, notice: "none" });
    expect(releaseStamp.duration_known).not.toBe(true);

    await instance.ingest("channel.chat.notification", "1", "fixture-release-duration-evidence", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 3, sub_tier: "2000" }),
      signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());
    expect(await instance.eventByMessageIdForTest("fixture-release-duration-last"))
      .toMatchObject({ status: "queued", rule_id: ruleId });
  });

  it("holds behind a pending lower-priority rule with a shared cooldown", async () => {
    const instance = channel("sub-upgrade-held-lower-rule-cooldown");
    const remoteResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Remote candidate", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "ctx.upgrade", op: "eq", value: true },
          { field: "ctx.account_age_days", op: "lte", value: 7 }
        ] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(remoteResponse.status).toBe(201);
    await remoteResponse.body?.cancel();
    const cooldownResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Lower shared cooldown", enabled: true,
        priority: 1, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, { field: "ctx.upgrade", op: "eq", value: true }] },
        text_override: null, cooldown_s: 30, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(cooldownResponse.status).toBe(201);
    await cooldownResponse.body?.cancel();
    await instance.activate("71");
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([
      { user_id: "72", tier: "1000", source: "paid", ended_at: null, updated_at: priorAt },
      { user_id: "73", tier: "1000", source: "paid", ended_at: null, updated_at: priorAt }
    ]);

    await instance.ingest("channel.subscribe", "1", "fixture-lower-cooldown-parent", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-lower-cooldown-parent");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    const beforeWaiter = await instance.rowCountsForTest();
    await instance.ingest("channel.subscribe", "1", "fixture-lower-cooldown-waiter", Date.now(),
      subscribe("71", "73", "3000"));

    const waiter = await instance.eventByMessageIdForTest("fixture-lower-cooldown-waiter");
    expect(waiter).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(waiter?.plan))).toMatchObject({ defer_until_seq: parent?.seq,
      deferred_by_subscribe: true });
    expect(await instance.rowCountsForTest()).toMatchObject({ recent: beforeWaiter.recent,
      sub_seen: beforeWaiter.sub_seen });
    expect(await instance.getAlarmForTest()).toBe(deadlineAt);
  });

  it("finds a held cooldown predecessor beyond an earlier ordinary pending event", async () => {
    const instance = channel("sub-upgrade-held-cooldown-behind-pending");
    for (const [name, priority, conditions, cooldownSeconds] of [
      ["Earlier remote", 0, [{ field: "ctx.account_age_days", op: "lte", value: 7 }], 0],
      ["Tier three shared cooldown", 1, [
        { field: "twitch.tier", op: "eq", value: "3000" },
        { field: "ctx.upgrade", op: "eq", value: true },
        { field: "ctx.account_age_days", op: "lte", value: 7 }
      ], 30]
    ] as const) {
      const response = await instance.fetch(new Request("https://channel.internal/rules", {
        method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
        body: JSON.stringify({ event_type: "alertwerk.sub", name, enabled: true, priority,
          conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" }, ...conditions] },
          text_override: null, cooldown_s: cooldownSeconds,
          cooldown_scope: "rule", always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
          expected_revision: 0 })
      }));
      expect(response.status).toBe(201);
      await response.body?.cancel();
    }
    await instance.activate("71");
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([
      { user_id: "73", tier: "1000", source: "paid", ended_at: null, updated_at: priorAt },
      { user_id: "74", tier: "1000", source: "paid", ended_at: null, updated_at: priorAt }
    ]);

    await instance.ingest("channel.subscribe", "1", "fixture-ordinary-cooldown-pending", Date.now(),
      subscribe("71", "72", "1000"));
    const ordinary = await instance.eventByMessageIdForTest("fixture-ordinary-cooldown-pending");
    expect(ordinary).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(ordinary?.plan))).not.toHaveProperty("sub_family_barrier");
    await instance.ingest("channel.subscribe", "1", "fixture-later-held-cooldown", Date.now(),
      subscribe("71", "73", "3000"));
    const held = await instance.eventByMessageIdForTest("fixture-later-held-cooldown");
    expect(held).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(held?.plan))).toMatchObject({ sub_family_barrier: true });
    const beforeWaiter = await instance.rowCountsForTest();

    await instance.ingest("channel.subscribe", "1", "fixture-after-held-cooldown", Date.now(),
      subscribe("71", "74", "3000"));

    const waiter = await instance.eventByMessageIdForTest("fixture-after-held-cooldown");
    expect(waiter).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(waiter?.plan))).toMatchObject({ defer_until_seq: held?.seq,
      deferred_by_subscribe: true });
    expect(await instance.rowCountsForTest()).toMatchObject({ recent: beforeWaiter.recent,
      sub_seen: beforeWaiter.sub_seen });
  });

  it("uses matching cached notice evidence when a held subscribe releases", async () => {
    const instance = channel("sub-upgrade-held-subscribe-uses-cached-notice");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Tier three upgrade", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "twitch.tier", op: "eq", value: "3000" },
          { field: "ctx.upgrade", op: "eq", value: true }
        ] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(response.status).toBe(201);
    await response.body?.cancel();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() - 10_000 }]);

    await instance.ingest("channel.subscribe", "1", "fixture-held-tier-three", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-held-tier-three");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscribe", "1", "fixture-held-prime-tier-one", Date.now(),
      subscribe("71", "72", "1000"));
    const waiter = await instance.eventByMessageIdForTest("fixture-held-prime-tier-one");
    expect(waiter).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(waiter?.plan))).toMatchObject({ defer_until_seq: parent?.seq,
      deferred_by_subscribe: true });
    expect(JSON.parse(String(waiter?.plan))).not.toHaveProperty("notice_deadline_at");

    await instance.ingest("channel.chat.notification", "1", "fixture-held-prime-tier-one-notice", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid" })
    ]));

    await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadlineAt - Date.now() + 1)));
    await instance.processPendingEvaluationsForTest(Date.now());

    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "prime" })
    ]));
    await instance.ingest("channel.subscribe", "1", "fixture-paid-tier-three-after-prime", Date.now(),
      subscribe("71", "72", "3000"));
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-paid-tier-three-after-prime"))?.payload))
      .alertwerk_sub).toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000" });
  });

  it("consumes a notice attached to the held root before releasing same-tier waiters", async () => {
    const instance = channel("sub-upgrade-held-notice-single-owner");
    await configureSignals(instance, "71");
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Tier three upgrade", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "twitch.tier", op: "eq", value: "3000" },
          { field: "ctx.upgrade", op: "eq", value: true }
        ] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(response.status).toBe(201);
    await response.body?.cancel();
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt }]);
    const beforeRoot = await instance.rowCountsForTest();
    const statBeforeRoot = await instance.statsForTest();

    await instance.ingest("channel.subscribe", "1", "fixture-single-owner-root", Date.now(),
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-single-owner-root");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    expect(parent).toMatchObject({ status: "pending_eval" });
    expect(deadlineAt).toBeGreaterThan(0);
    expect(await instance.subStateForTest()).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: "72", tier: "1000", source: "paid" })
    ]));
    expect(await instance.rowCountsForTest()).toMatchObject({ recent: beforeRoot.recent,
      sub_seen: beforeRoot.sub_seen });
    expect(await instance.statsForTest()).toEqual(statBeforeRoot);
    await instance.ingest("channel.subscribe", "1", "fixture-single-owner-first", Date.now(),
      subscribe("71", "72", "3000"));
    await instance.ingest("channel.subscribe", "1", "fixture-single-owner-second", Date.now(),
      subscribe("71", "72", "3000"));
    await instance.ingest("channel.chat.notification", "1", "fixture-single-owner-prime-notice", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "3000" }),
      signalOptions("71", "chat"));

    await instance.processPendingEvaluationsForTest(deadlineAt + 1);

    expect(await instance.eventByMessageIdForTest("fixture-single-owner-first"))
      .toMatchObject({ status: "ignored", render: expect.stringContaining("merged_user") });
    expect(await instance.eventByMessageIdForTest("fixture-single-owner-second"))
      .toMatchObject({ status: "ignored", render: expect.stringContaining("merged_user") });
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-single-owner-root"))?.payload)))
      .toMatchObject({ alertwerk_sub_notice: { kind: "sub", is_prime: true } });
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-single-owner-first"))?.payload)))
      .not.toHaveProperty("alertwerk_sub_notice");
  });

  it("assigns cached notice evidence to only the first matching subscribe deferred behind a root hold", async () => {
    const instance = channel("sub-upgrade-held-notice-cached-single-owner");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    const response = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Tier three upgrade", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "twitch.tier", op: "eq", value: "3000" },
          { field: "ctx.upgrade", op: "eq", value: true }
        ] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(response.status).toBe(201);
    await response.body?.cancel();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() - 10_000 }]);

    await instance.ingest("channel.subscribe", "1", "fixture-cached-single-owner-root", Date.now(),
      subscribe("71", "72", "3000"));
    const root = await instance.eventByMessageIdForTest("fixture-cached-single-owner-root");
    const deadlineAt = Number((JSON.parse(String(root?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.chat.notification", "1", "fixture-cached-single-owner-prime-notice", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 3, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    await instance.ingest("channel.subscribe", "1", "fixture-cached-single-owner-first", Date.now(),
      subscribe("71", "72", "1000"));
    await instance.ingest("channel.subscribe", "1", "fixture-cached-single-owner-second", Date.now(),
      subscribe("71", "72", "1000"));

    for (const messageId of ["fixture-cached-single-owner-first", "fixture-cached-single-owner-second"]) {
      const waiter = await instance.eventByMessageIdForTest(messageId);
      expect(waiter).toMatchObject({ status: "pending_eval" });
      expect(JSON.parse(String(waiter?.payload))).not.toHaveProperty("alertwerk_sub_notice");
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadlineAt - Date.now() + 1)));
    await instance.processPendingEvaluationsForTest(deadlineAt + 1);

    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-cached-single-owner-first"))?.payload)))
      .toMatchObject({ alertwerk_sub_notice: { is_prime: true, duration_months: 3 } });
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-cached-single-owner-second"))?.payload)))
      .not.toHaveProperty("alertwerk_sub_notice");
  });

  it("rederives each held subscribe from the state written by its predecessor", async () => {
    const instance = channel("sub-upgrade-held-subscribe-baseline-chain");
    await instance.suppressAlarmsForTest(true);
    const priorAt = Date.now() - 10_000;
    const subscribeAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    await addBasicRule(instance, "channel.subscribe", "Ignore upgrades",
      [{ field: "ctx.upgrade", op: "eq", value: true }], [{ type: "ignore", count_as: null }]);
    await addBasicRule(instance, "channel.subscribe", "Ignore non-upgrades",
      [{ field: "ctx.upgrade", op: "eq", value: false }], [{ type: "ignore", count_as: null }]);

    await instance.ingest("channel.subscribe", "1", "fixture-baseline-parent", subscribeAt,
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-baseline-parent");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscribe", "1", "fixture-baseline-middle", subscribeAt + 1,
      subscribe("71", "72", "2000"));
    await instance.ingest("channel.subscribe", "1", "fixture-baseline-last", subscribeAt + 2,
      subscribe("71", "72", "3000"));
    const waiterDeadlines = await Promise.all(["fixture-baseline-middle", "fixture-baseline-last"].map(async (id) => {
      const event = await instance.eventByMessageIdForTest(id);
      const plan = JSON.parse(String(event?.plan)) as Record<string, unknown>;
      return Number(plan.hold_until ?? 0);
    }));
    const releaseAt = Math.max(deadlineAt, ...waiterDeadlines);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, releaseAt - Date.now() + 1)));

    await instance.processPendingEvaluationsForTest(Date.now());

    const finalSub = await instance.eventByMessageIdForTest("fixture-baseline-last");
    const finalState = await instance.subStateForTest();
    expect(finalSub).toMatchObject({ status: "ignored" });
    expect(JSON.parse(String(finalSub?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "2000" });
    expect(finalState.find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", source_event_at: subscribeAt + 2 });
  });

  it("defers a later subscription end until its held subscribe resolves", async () => {
    const instance = channel("sub-upgrade-held-subscription-end");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-held-end-parent", subscribeAt,
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-held-end-parent");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscription.end", "1", "fixture-held-end-signal", subscribeAt + 1,
      endSignal("71", "72", "3000"), signalOptions("71", "end"));
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.processSubscriptionEndReconciliationsForTest(Date.now() + 1);

    expect(await instance.eventByMessageIdForTest("fixture-held-end-parent"))
      .toMatchObject({ status: "pending_eval" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", ended_at: null });

    await instance.processPendingEvaluationsForTest(deadlineAt);
    await instance.processSubscriptionEndReconciliationsForTest(deadlineAt + 1);

    expect(await instance.eventByMessageIdForTest("fixture-held-end-parent"))
      .toMatchObject({ status: "queued" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", ended_at: expect.any(Number) });
  });

  it("releases later resubs after a held end enters normal reconciliation", async () => {
    const instance = channel("sub-upgrade-held-end-before-resub");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-held-end-chain-parent", subscribeAt,
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-held-end-chain-parent");
    const deadlineAt = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscription.end", "1", "fixture-held-end-chain-signal", subscribeAt + 1,
      endSignal("71", "72", "3000"), signalOptions("71", "end"));
    await instance.ingest("channel.subscription.message", "1", "fixture-held-end-chain-resub", subscribeAt + 2,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "3000" });
    expect(await instance.eventByMessageIdForTest("fixture-held-end-chain-resub"))
      .toMatchObject({ status: "pending_eval" });
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.processPendingEvaluationsForTest(deadlineAt);

    expect(await instance.eventByMessageIdForTest("fixture-held-end-chain-parent"))
      .toMatchObject({ status: "queued" });
    expect(await instance.eventByMessageIdForTest("fixture-held-end-chain-resub"))
      .toMatchObject({ status: "ignored", render: expect.stringContaining("merged_user") });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", ended_at: null });

    await instance.processSubscriptionEndReconciliationsForTest(deadlineAt + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", ended_at: expect.any(Number) });
  });

  it("keeps released resub reconciliation on its normal grace after a held subscribe", async () => {
    const instance = channel("sub-upgrade-held-resub-reconcile-grace");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt, source_event_at: priorAt }]);
    const subscribeAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-held-resub-grace-root", subscribeAt,
      subscribe("71", "72", "3000"));
    const root = await instance.eventByMessageIdForTest("fixture-held-resub-grace-root");
    const deadlineAt = Number((JSON.parse(String(root?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.subscription.message", "1", "fixture-held-resub-grace-child", subscribeAt + 1,
      { ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "2000" });
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      { ...helixSubscription("72"), tier: "2000" }
    ] } }]);

    await instance.processPendingEvaluationsForTest(deadlineAt + 1);
    expect(await instance.eventByMessageIdForTest("fixture-held-resub-grace-child"))
      .toMatchObject({ status: "ignored", render: expect.stringContaining("merged_user") });
    expect((await instance.rowCountsForTest()).sub_message_reconcile).toBe(1);

    await instance.processSubscriptionMessageReconciliationsForTest(deadlineAt + 2);

    expect((await instance.fetchCallsForTest()).filter((call) => new URL(call.url).pathname ===
      "/helix/subscriptions")).toHaveLength(0);
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", source: "paid", ended_at: null });
    expect((await instance.rowCountsForTest()).sub_message_reconcile).toBe(1);
  });

  it("preserves matched prepaid duration when unresolved conversion classification times out", async () => {
    const instance = channel("sub-upgrade-partial-conversion-duration-timeout");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    const ruleId = await addDurationRule(instance, 3);

    await instance.ingest("channel.subscribe", "1", "fixture-partial-duration-timeout-sub", Date.now(),
      subscribe("71", "72", "3000"));
    const held = await instance.eventByMessageIdForTest("fixture-partial-duration-timeout-sub");
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).notice_deadline_at);
    await instance.ingest("channel.chat.notification", "1", "fixture-partial-duration-timeout-notice", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 3, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadlineAt - Date.now() + 1)));

    await instance.processPendingEvaluationsForTest(Date.now());

    const resolved = await instance.eventByMessageIdForTest("fixture-partial-duration-timeout-sub");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ notice: "timeout", duration_months: 3 });
  });

  it("waits for duration evidence after a conversion notice until the original hold expires", async () => {
    const instance = channel("sub-upgrade-conversion-awaits-duration");
    await configureSignals(instance, "71");
    const ruleId = await addUpgradeRule(instance, 0, 3);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);

    await instance.ingest("channel.subscribe", "1", "fixture-await-duration-sub", Date.now(),
      subscribe("71", "72", "3000"));
    const held = await instance.eventByMessageIdForTest("fixture-await-duration-sub");
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).notice_deadline_at);
    await instance.ingest("channel.chat.notification", "1", "fixture-await-duration-gift", Date.now(),
      chatSignal("71", "72", "gift_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.ingest("channel.chat.notification", "1", "fixture-await-duration-no-duration-resub", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());

    expect(await instance.eventByMessageIdForTest("fixture-await-duration-sub"))
      .toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-await-duration-sub"))?.payload))
      .alertwerk_sub).toMatchObject({ kind: "gift", notice: "matched", duration_known: false });
    expect(await instance.getAlarmForTest()).toBe(deadlineAt);

    await instance.ingest("channel.chat.notification", "1", "fixture-await-duration-resub", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 3, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());

    expect(await instance.eventByMessageIdForTest("fixture-await-duration-sub"))
      .toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-await-duration-sub"))?.payload))
      .alertwerk_sub).toMatchObject({ kind: "gift", duration_months: 3, notice: "matched" });
  });

  it("holds a subscribe when its prior conversion notice lacks required duration", async () => {
    const instance = channel("sub-upgrade-prior-conversion-awaits-duration");
    await configureSignals(instance, "71");
    const ruleId = await addDurationRule(instance, 3);
    await instance.ingest("channel.chat.notification", "1", "fixture-prior-gift-upgrade", Date.now(),
      chatSignal("71", "72", "gift_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));

    await instance.ingest("channel.subscribe", "1", "fixture-prior-duration-subscribe", Date.now(),
      subscribe("71", "72", "3000"));

    const held = await instance.eventByMessageIdForTest("fixture-prior-duration-subscribe");
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).hold_until);
    expect(held).toMatchObject({ status: "pending_eval" });
    await instance.ingest("channel.chat.notification", "1", "fixture-prior-duration-resub", Date.now(),
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 3, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());

    const resolved = await instance.eventByMessageIdForTest("fixture-prior-duration-subscribe");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ kind: "gift", duration_months: 3, duration_known: true });
    expect(deadlineAt).toBeGreaterThan(Date.now());
  });

  it("keeps lower-priority duration rules pending through conversion timeout", async () => {
    const instance = channel("sub-upgrade-lower-duration-timeout");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    const remoteResponse = await instance.fetch(new Request("https://channel.internal/rules", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: "alertwerk.sub", name: "Remote upgrade", enabled: true,
        priority: 0, conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
          { field: "ctx.upgrade", op: "eq", value: true },
          { field: "ctx.account_age_days", op: "lte", value: 7 }
        ] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
        always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], expected_revision: 0 })
    }));
    expect(remoteResponse.status).toBe(201);
    await remoteResponse.body?.cancel();
    const durationRuleId = await addDurationRule(instance, 1);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);

    await instance.ingest("channel.subscribe", "1", "fixture-lower-duration-sub", Date.now(),
      subscribe("71", "72", "3000"));
    const held = await instance.eventByMessageIdForTest("fixture-lower-duration-sub");
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).hold_until);
    await instance.ingest("channel.chat.notification", "1", "fixture-lower-duration-gift", Date.now(),
      chatSignal("71", "72", "gift_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-lower-duration-sub"))?.plan))
      .pending_fields).toContain("ctx.duration_months");
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, deadlineAt - Date.now() + 1)));

    await instance.processPendingEvaluationsForTest(Date.now());

    expect(await instance.eventByMessageIdForTest("fixture-lower-duration-sub"))
      .toMatchObject({ status: "queued", rule_id: durationRuleId });
  });

  it("keeps a generic resub notice pending for later conversion evidence", async () => {
    const instance = channel("sub-upgrade-generic-notice-partial");
    await configureSignals(instance, "71");
    const ruleId = await addUpgradeRule(instance);
    const purchaseAt = Date.now();
    await instance.ingest("channel.chat.notification", "1", "fixture-generic-resub-before-subscribe", purchaseAt - 1,
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
      signalOptions("71", "chat"));

    await instance.ingest("channel.subscribe", "1", "fixture-generic-resub-subscribe", purchaseAt,
      subscribe("71", "72", "3000"));

    const pending = await instance.eventByMessageIdForTest("fixture-generic-resub-subscribe");
    const holdUntil = Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until);
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect(holdUntil).toBe(Number(pending?.received_at) + SUB_NOTICE_HOLD_MS);

    await instance.ingest("channel.chat.notification", "1", "fixture-explicit-prime-conversion", purchaseAt + 1,
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());

    const resolved = await instance.eventByMessageIdForTest("fixture-generic-resub-subscribe");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000", notice: "matched" });
  });

  it("keeps Prime-specific rules pending when a generic resub follows ambiguous Tier 1 state", async () => {
    const instance = channel("sub-upgrade-ambiguous-prime-conversion");
    await configureSignals(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Prime conversion", [
      { field: "ctx.upgrade", op: "eq", value: true },
      { field: "ctx.upgrade_kind", op: "eq", value: "prime" }
    ], [{ type: "alert", alert_id: 1 }]);
    const purchaseAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: purchaseAt - 1, source_event_at: purchaseAt - 1 }]);
    await instance.ingest("channel.chat.notification", "1", "fixture-ambiguous-tier-resub", purchaseAt - 1,
      chatSignal("71", "72", "resub", { is_prime: false, duration_months: 2, sub_tier: "3000" }),
      signalOptions("71", "chat"));

    await instance.ingest("channel.subscribe", "1", "fixture-ambiguous-prime-subscribe", purchaseAt,
      subscribe("71", "72", "3000"));

    const pending = await instance.eventByMessageIdForTest("fixture-ambiguous-prime-subscribe");
    const stamp = JSON.parse(String(pending?.payload)).alertwerk_sub;
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect(stamp).toMatchObject({ kind: "tier", conversion_kind_pending: true, notice: "matched" });
    expect(Number((JSON.parse(String(pending?.plan)) as Record<string, unknown>).hold_until))
      .toBe(Number(pending?.received_at) + SUB_NOTICE_HOLD_MS);

    await instance.ingest("channel.chat.notification", "1", "fixture-ambiguous-prime-upgrade", purchaseAt + 1,
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    await instance.processPendingEvaluationsForTest(Date.now());

    const resolved = await instance.eventByMessageIdForTest("fixture-ambiguous-prime-subscribe");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000", notice: "matched" });
  });

  it("retains a later Prime notice on an unknown resub message reconciliation candidate", async () => {
    const instance = channel("sub-upgrade-prime-notice-reconciliation-candidate");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const messageAt = Date.now();
    await instance.ingest("channel.subscription.message", "1", "fixture-unknown-prime-resub-message", messageAt, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "1000"
    });
    expect(await instance.subStateForTest()).toEqual([]);
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 1 });

    await instance.ingest("channel.chat.notification", "1", "fixture-unknown-prime-resub-notice", messageAt + 1,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [
      helixSubscription("72", "1000", false)
    ] } }]);

    await instance.processSubscriptionMessageReconciliationsForTest(Date.now() + SUB_SWITCH_GRACE_MS + 1);

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "prime", ended_at: null });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 0 });
  });

  it("defers an in-flight older resub reconciliation behind a newer held subscribe", async () => {
    const instance = channel("sub-upgrade-message-reconcile-new-barrier-race");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const ruleId = await addUpgradeRule(instance);
    const messageAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: messageAt - 1, source_event_at: messageAt - 1 }]);
    await instance.ingest("channel.subscription.message", "1", "fixture-message-reconcile-race-resub", messageAt, {
      ...fixtureFor("channel.subscription.message", { broadcasterId: "71", actorId: "72" }), tier: "2000"
    });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_message_reconcile: 1 });
    await instance.setSubMergeForTest("72", messageAt - 61_000, "fixture-expired-message-merge");
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", delayMs: 200, body: { data: [
      helixSubscription("72", "3000", false)
    ] } }]);

    const reconciliation = instance.processSubscriptionMessageReconciliationsForTest(
      Date.now() + SUB_SWITCH_GRACE_MS + 1);
    await vi.waitFor(async () => expect((await instance.fetchCallsForTest()).some((call) =>
      new URL(call.url).pathname === "/helix/subscriptions")).toBe(true), { interval: 1, timeout: 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await instance.ingest("channel.subscribe", "1", "fixture-message-reconcile-race-subscribe", Date.now(),
      subscribe("71", "72", "3000"));
    const held = await instance.eventByMessageIdForTest("fixture-message-reconcile-race-subscribe");
    expect(held).toMatchObject({ status: "pending_eval" });
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).hold_until);

    await reconciliation;

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "3000", source: "paid", ended_at: null, source_event_at: messageAt - 1 });
    await instance.processPendingEvaluationsForTest(deadlineAt);
    const resolved = await instance.eventByMessageIdForTest("fixture-message-reconcile-race-subscribe");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000" });
  });

  it("defers an in-flight older end reconciliation behind a newer held subscribe", async () => {
    const instance = channel("sub-upgrade-end-reconcile-new-barrier-race");
    await instance.suppressAlarmsForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const ruleId = await addUpgradeRule(instance);
    const endAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: endAt - SUB_SWITCH_GRACE_MS - 1, source_event_at: endAt - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.ingest("channel.subscription.end", "1", "fixture-end-reconcile-race-end", endAt,
      endSignal("71", "72", "1000"), signalOptions("71", "end"));
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", delayMs: 200, body: { data: [] } }]);

    const reconciliation = instance.processSubscriptionEndReconciliationsForTest(Date.now() + 1);
    await vi.waitFor(async () => expect((await instance.fetchCallsForTest()).some((call) =>
      new URL(call.url).pathname === "/helix/subscriptions")).toBe(true), { interval: 1, timeout: 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await instance.ingest("channel.subscribe", "1", "fixture-end-reconcile-race-subscribe", endAt + 1,
      subscribe("71", "72", "3000"));
    const held = await instance.eventByMessageIdForTest("fixture-end-reconcile-race-subscribe");
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).hold_until);

    await reconciliation;

    const reconciledState = (await instance.subStateForTest()).find((row) => row.user_id === "72");
    expect(reconciledState).toMatchObject({ tier: "1000", source: "paid", ended_at: expect.any(Number),
      source_event_at: endAt });
    expect(reconciledState?.ended_at).toBeGreaterThanOrEqual(endAt);
    await instance.processPendingEvaluationsForTest(deadlineAt);
    const resolved = await instance.eventByMessageIdForTest("fixture-end-reconcile-race-subscribe");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "tier", previous_tier: "1000" });
  });

  it("expires a later held subscribe after an earlier end and never leaves an immediate alarm", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const stub = env.CHANNEL.getByName("sub-upgrade-end-before-held-expiry");
    const instance = channel("sub-upgrade-end-before-held-expiry");
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    await addUpgradeRule(instance);
    const now = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: now - SUB_SWITCH_GRACE_MS - 1, source_event_at: now - SUB_SWITCH_GRACE_MS - 1 }]);
    await instance.setFetchFixturesForTest([{ path: "/helix/subscriptions", body: { data: [] } }]);

    await instance.ingest("channel.subscribe", "1", "fixture-earlier-held-subscribe", now,
      subscribe("71", "72", "3000"));
    await instance.ingest("channel.subscription.end", "1", "fixture-end-between-held-subscribes", now + 1,
      endSignal("71", "72"), signalOptions("71", "end"));
    await instance.ingest("channel.subscribe", "1", "fixture-later-held-subscribe", now + 2,
      subscribe("71", "72", "3000"));
    await instance.ingest("channel.chat.notification", "1", "fixture-early-held-subscribe-notice", now + 3,
      chatSignal("71", "72", "resub", { duration_months: 3, sub_tier: "3000" }), signalOptions("71", "chat"));

    await instance.processPendingEvaluationsForTest(now + 10);
    await expect(instance.eventByMessageIdForTest("fixture-earlier-held-subscribe"))
      .resolves.toMatchObject({ status: "queued" });
    await instance.processSubscriptionEndReconciliationsForTest(now + 11);
    const expiryAt = now + 5 * 60_000;
    await instance.processPendingEvaluationsForTest(expiryAt);
    await instance.nextWakeForTest(expiryAt);

    await expect(instance.eventByMessageIdForTest("fixture-later-held-subscribe"))
      .resolves.toMatchObject({ status: "expired" });
    // The queued earlier subscribe is past its queue TTL by now, so one alarm is due; it must not reschedule itself.
    vi.setSystemTime(new Date(expiryAt));
    // The alarm also refreshes the live state, which bypasses the fetch fixtures.
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      expect(new URL(input instanceof Request ? input.url : String(input)).pathname).toBe("/helix/streams");
      return Response.json({ data: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(fetcher).toHaveBeenCalledOnce();
    const alarmAt = await instance.getAlarmForTest();
    expect(alarmAt === null || alarmAt > expiryAt).toBe(true);
  });

  it("keeps the original receive time for a subscription resolved after its merge window starts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("sub-upgrade-merge-original-receipt");
    await addUpgradeRule(instance);
    const firstReceivedAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: firstReceivedAt - 1, source_event_at: firstReceivedAt - 1 }]);
    await instance.ingest("channel.subscribe", "1", "fixture-merge-receipt-first", firstReceivedAt,
      subscribe("71", "72", "3000"));
    const held = await instance.eventByMessageIdForTest("fixture-merge-receipt-first");
    const deadlineAt = Number((JSON.parse(String(held?.plan)) as Record<string, unknown>).hold_until);

    vi.setSystemTime(new Date(firstReceivedAt + SUB_NOTICE_HOLD_MS + 7_000));
    await instance.processPendingEvaluationsForTest(Date.now());
    expect(await instance.eventByMessageIdForTest("fixture-merge-receipt-first"))
      .toMatchObject({ status: "queued" });
    expect(deadlineAt).toBeLessThan(Date.now());

    vi.setSystemTime(new Date(firstReceivedAt + 65_000));
    await instance.ingest("channel.subscribe", "1", "fixture-merge-receipt-second", Date.now(),
      subscribe("71", "72", "3000"));

    const second = await instance.eventByMessageIdForTest("fixture-merge-receipt-second");
    expect(String(second?.render)).not.toContain("merged_user");
  });

  it("evaluates a deferred subscription merge against receipt time after release", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("sub-upgrade-deferred-merge-receipt");
    await instance.setAlarmSuppressionForTest(true);
    await addUpgradeRule(instance);
    const firstReceivedAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: firstReceivedAt - 1, source_event_at: firstReceivedAt - 1 }]);
    await instance.ingest("channel.subscribe", "1", "fixture-deferred-merge-first", firstReceivedAt,
      subscribe("71", "72", "3000"));
    const secondReceivedAt = firstReceivedAt + 55_000;
    vi.setSystemTime(new Date(secondReceivedAt));
    await instance.ingest("channel.subscribe", "1", "fixture-deferred-merge-second", secondReceivedAt,
      subscribe("71", "72", "3000"));
    const heldSecond = await instance.eventByMessageIdForTest("fixture-deferred-merge-second");
    expect(heldSecond).toMatchObject({ status: "pending_eval", received_at: secondReceivedAt });

    vi.setSystemTime(new Date(firstReceivedAt + 65_000));
    await instance.processPendingEvaluationsForTest(Date.now());

    const second = await instance.eventByMessageIdForTest("fixture-deferred-merge-second");
    expect(second).toMatchObject({ status: "ignored" });
    expect(String(second?.render)).toContain("merged_user");
  });

  it("starts a successor subscribe notice window from its own receipt", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("sub-upgrade-successor-notice-window");
    await configureSignals(instance, "71");
    await addRemoteThenUpgradeRules(instance);
    const firstReceivedAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: firstReceivedAt - 1, source_event_at: firstReceivedAt - 1 }]);
    await instance.ingest("channel.subscribe", "1", "fixture-successor-notice-parent", firstReceivedAt,
      subscribe("71", "72", "3000"));
    const parent = await instance.eventByMessageIdForTest("fixture-successor-notice-parent");
    const parentDeadline = Number((JSON.parse(String(parent?.plan)) as Record<string, unknown>).notice_deadline_at);
    await instance.ingest("channel.chat.notification", "1", "fixture-successor-notice-parent-prime",
      firstReceivedAt + 1, chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }),
      signalOptions("71", "chat"));
    const pendingParent = await instance.eventByMessageIdForTest("fixture-successor-notice-parent");
    expect(pendingParent).toMatchObject({ status: "pending_eval" });
    expect((JSON.parse(String(pendingParent?.plan)) as Record<string, unknown>).pending_fields)
      .toContain("ctx.account_age_days");

    vi.setSystemTime(new Date(parentDeadline + 1));
    await instance.ingest("channel.subscribe", "1", "fixture-successor-notice-child", Date.now(),
      subscribe("71", "72", "3000"));
    const child = await instance.eventByMessageIdForTest("fixture-successor-notice-child");
    const childPlan = JSON.parse(String(child?.plan)) as Record<string, unknown>;
    expect(Number(childPlan.notice_deadline_at)).toBeGreaterThanOrEqual(
      Number(child?.received_at) + SUB_NOTICE_HOLD_MS);

    await instance.ingest("channel.chat.notification", "1", "fixture-successor-notice-child-prime", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 1 });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);
    await instance.processPendingEvaluationsForTest(Date.now());
    vi.setSystemTime(new Date(Number(childPlan.notice_deadline_at)));
    await instance.processPendingEvaluationsForTest(Date.now());

    const resolvedChild = await instance.eventByMessageIdForTest("fixture-successor-notice-child");
    const childPayload = JSON.parse(String(resolvedChild?.payload));
    expect(childPayload.alertwerk_sub).toMatchObject({ kind: "prime", notice: "matched" });
    expect(childPayload.alertwerk_sub_notice).toMatchObject({ kind: "prime", tier: "3000" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 0 });
  });

  it("reuses the immediate predecessor wake across a three-subscribe barrier chain", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T12:00:00.000Z"));
    const instance = channel("sub-upgrade-three-subscribe-barriers");
    await configureSignals(instance, "71");
    await addRemoteThenUpgradeRules(instance);
    const firstReceivedAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: firstReceivedAt - 1, source_event_at: firstReceivedAt - 1 }]);
    await instance.ingest("channel.subscribe", "1", "fixture-three-barrier-root", firstReceivedAt,
      subscribe("71", "72", "3000"));
    const root = await instance.eventByMessageIdForTest("fixture-three-barrier-root");
    const rootDeadline = Number((JSON.parse(String(root?.plan)) as Record<string, unknown>).notice_deadline_at);
    await instance.ingest("channel.chat.notification", "1", "fixture-three-barrier-root-prime",
      firstReceivedAt + 1, chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }),
      signalOptions("71", "chat"));

    const secondReceivedAt = rootDeadline + 1;
    vi.setSystemTime(new Date(secondReceivedAt));
    await instance.ingest("channel.subscribe", "1", "fixture-three-barrier-second", secondReceivedAt,
      subscribe("71", "72", "3000"));
    const second = await instance.eventByMessageIdForTest("fixture-three-barrier-second");
    const secondDeadline = Number((JSON.parse(String(second?.plan)) as Record<string, unknown>).notice_deadline_at);
    expect(secondDeadline).toBeGreaterThan(secondReceivedAt);

    const thirdReceivedAt = secondReceivedAt + 1;
    vi.setSystemTime(new Date(thirdReceivedAt));
    await instance.ingest("channel.subscribe", "1", "fixture-three-barrier-third", thirdReceivedAt,
      subscribe("71", "72", "3000"));
    const third = await instance.eventByMessageIdForTest("fixture-three-barrier-third");

    expect(Number((JSON.parse(String(third?.plan)) as Record<string, unknown>).notice_deadline_at))
      .toBe(secondDeadline);
  });

  it("consumes a cached notice used by ordinary remote evaluation exactly once", async () => {
    const instance = channel("sub-upgrade-ordinary-remote-notice-owner");
    await configureSignals(instance, "71");
    await instance.suppressPendingEvalAlarmForTest(true);
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Recent account", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-ordinary-remote-notice-owner", receivedAt,
      subscribe("71", "72", "3000"));
    const pending = await instance.eventByMessageIdForTest("fixture-ordinary-remote-notice-owner");
    expect(pending).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(pending?.plan))).not.toHaveProperty("notice_deadline_at");
    await instance.ingest("channel.chat.notification", "1", "fixture-ordinary-remote-prime-notice", receivedAt + 1,
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 1 });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(Date.now() - 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);

    await instance.processPendingEvaluationsForTest(Date.now());

    const resolved = await instance.eventByMessageIdForTest("fixture-ordinary-remote-notice-owner");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ kind: "prime", notice: "matched" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 0 });

    await instance.ingest("channel.subscribe", "1", "fixture-ordinary-remote-notice-successor", Date.now(),
      subscribe("71", "72", "3000"));

    const successor = await instance.eventByMessageIdForTest("fixture-ordinary-remote-notice-successor");
    expect(JSON.parse(String(successor?.payload)).alertwerk_sub)
      .toMatchObject({ kind: "none", notice: "none" });
  });

  it("keeps upgrade notices separate from a delayed gift-recipient subscribe", async () => {
    const instance = channel("sub-upgrade-gift-recipient-keeps-notice");
    await configureSignals(instance, "71");
    await instance.suppressPendingEvalAlarmForTest(true);
    await addUpgradeRule(instance);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-gift-recipient-parent", receivedAt,
      subscribe("71", "72", "2000"));
    await instance.ingest("channel.subscribe", "1", "fixture-delayed-gift-recipient", receivedAt + 1,
      subscribe("71", "72", "3000", true));
    const pending = await instance.eventByMessageIdForTest("fixture-delayed-gift-recipient");
    const root = await instance.eventByMessageIdForTest("fixture-gift-recipient-parent");
    const deadlineAt = Number((JSON.parse(String(root?.plan)) as Record<string, unknown>).hold_until);
    expect(pending).toMatchObject({ status: "pending_eval" });
    await instance.ingest("channel.chat.notification", "1", "fixture-purchase-notice-for-gift-recipient",
      receivedAt + 2, chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }),
      signalOptions("71", "chat"));

    await instance.processPendingEvaluationsForTest(deadlineAt + 1);

    const gift = await instance.eventByMessageIdForTest("fixture-delayed-gift-recipient");
    expect(gift).toMatchObject({ status: "ignored" });
    expect(JSON.parse(String(gift?.payload))).not.toHaveProperty("alertwerk_sub_notice");
    expect(JSON.parse(String(gift?.payload))).not.toHaveProperty("alertwerk_sub");
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 1 });

    await instance.ingest("channel.subscribe", "1", "fixture-real-purchase-after-gift-recipient", deadlineAt + 2,
      subscribe("71", "72", "3000"));
    const purchase = await instance.eventByMessageIdForTest("fixture-real-purchase-after-gift-recipient");
    expect(JSON.parse(String(purchase?.payload)).alertwerk_sub).toMatchObject({ kind: "prime", notice: "matched" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 0 });
  });

  it("keeps upgrade notices out of an expired gift-recipient subscribe", async () => {
    const instance = channel("sub-upgrade-expired-gift-recipient-keeps-notice");
    await configureSignals(instance, "71");
    await instance.suppressPendingEvalAlarmForTest(true);
    await addUpgradeRule(instance);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-expired-gift-recipient-parent", receivedAt,
      subscribe("71", "72", "2000"));
    await instance.ingest("channel.subscribe", "1", "fixture-expired-gift-recipient", receivedAt + 1,
      subscribe("71", "72", "3000", true));
    await instance.ingest("channel.chat.notification", "1", "fixture-purchase-notice-after-gift-recipient",
      receivedAt + 2, chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }),
      signalOptions("71", "chat"));

    const gift = await instance.eventByMessageIdForTest("fixture-expired-gift-recipient");
    const expiresAt = Number(gift?.received_at) + 5 * 60 * 1_000 + 1;
    await instance.setSubNoticeReceivedAtForTest("72", "3000", expiresAt - 5_000);
    await instance.trim(expiresAt);

    const expiredGift = await instance.eventByMessageIdForTest("fixture-expired-gift-recipient");
    expect(expiredGift).toMatchObject({ status: "expired" });
    expect(JSON.parse(String(expiredGift?.payload))).not.toHaveProperty("alertwerk_sub");
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 1 });
  });

  it("does not time out an upgrade notice while only ordinary remote data is pending", async () => {
    const instance = channel("sub-upgrade-no-notice-wait-has-no-timeout");
    await configureSignals(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Account age only", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-ordinary-remote-no-notice", receivedAt,
      subscribe("71", "72", "1000"));
    expect(await instance.eventByMessageIdForTest("fixture-ordinary-remote-no-notice"))
      .toMatchObject({ status: "pending_eval" });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(receivedAt - 3 * 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);

    await instance.processPendingEvaluationsForTest(receivedAt + 1);

    const resolved = await instance.eventByMessageIdForTest("fixture-ordinary-remote-no-notice");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub).toMatchObject({ notice: "none" });
  });

  it("starts an upgrade notice hold when a rule changes during remote enrichment", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-rule-change-during-enrichment");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Age and upgrade fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-upgrade-rule-change-during-enrichment", receivedAt,
      subscribe("71", "72", "3000"));
    const initial = await instance.eventByMessageIdForTest("fixture-upgrade-rule-change-during-enrichment");
    expect(initial).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(initial?.plan))).not.toHaveProperty("notice_deadline_at");

    await instance.deferFetchRequestForTest("/helix/users");
    const processing = instance.processPendingEvaluationsForTest(receivedAt + 1);
    await instance.waitForFetchRequestForTest();

    const listed = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = (await listed.json() as { rules: Array<Record<string, unknown>> }).rules;
    const rule = rules.find((candidate) => candidate.id === ruleId)!;
    const conditions = rule.conditions as { v: number; all: Array<Record<string, unknown>> };
    const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(ruleId)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
        priority: rule.priority, conditions: { ...conditions, all: [
          ...conditions.all, { field: "ctx.upgrade", op: "eq", value: true }
        ] }, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope, always_actions: rule.always_actions, choices: rule.choices,
        tts_user_text: rule.tts_user_text, expected_revision: rule.revision,
        expected_record_id: rule.record_id })
    }));
    expect(updated.status).toBe(200);

    await instance.resumeFetchRequestForTest();
    await processing;

    const held = await instance.eventByMessageIdForTest("fixture-upgrade-rule-change-during-enrichment");
    const plan = JSON.parse(String(held?.plan)) as Record<string, unknown>;
    const deadline = receivedAt + 1 + SUB_NOTICE_HOLD_MS;
    expect(held).toMatchObject({ status: "pending_eval" });
    expect(plan).toMatchObject({ notice_hold_required: true, notice_deadline_at: deadline, hold_until: deadline });
    expect(JSON.parse(String(held?.payload)).alertwerk_sub).toMatchObject({
      upgrade: true, previous_tier: "1000", notice: "none"
    });

    await instance.processPendingEvaluationsForTest(deadline);

    const resolved = await instance.eventByMessageIdForTest("fixture-upgrade-rule-change-during-enrichment");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub).toMatchObject({ notice: "timeout" });
    expect(String(resolved?.render ?? "")).not.toContain("enrich_failed");
    await expect(instance.ingest("channel.subscribe", "1", "fixture-upgrade-rule-change-during-enrichment",
      receivedAt, subscribe("71", "72", "3000"))).resolves.toBe("duplicate");
    expect(await instance.eventByMessageIdForTest("fixture-upgrade-rule-change-during-enrichment"))
      .toMatchObject({ status: "queued", rule_id: ruleId });
  });

  it("keeps cached partial notice evidence behind a late duration rule and subscription barrier", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-duration-rule-cached-notice");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Age and duration fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    await instance.ingest("channel.chat.notification", "1", "fixture-initial-prime-upgrade-notice", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-late-duration-rule-subscribe", receivedAt,
      subscribe("71", "72", "3000"));
    const initial = await instance.eventByMessageIdForTest("fixture-late-duration-rule-subscribe");
    expect(initial).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(initial?.payload)).alertwerk_sub)
      .toMatchObject({ notice: "matched", kind: "prime", duration_known: false });
    expect(JSON.parse(String(initial?.plan))).not.toHaveProperty("notice_deadline_at");
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(receivedAt - 3 * 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);

    await instance.deferFetchRequestForTest("/helix/users");
    const processing = instance.processPendingEvaluationsForTest(receivedAt + 1);
    await instance.waitForFetchRequestForTest();
    await instance.ingest("channel.chat.notification", "1", "fixture-partial-notice-during-enrichment",
      receivedAt + 2, chatSignal("71", "72", "resub", { is_prime: false, sub_tier: "3000" }),
      signalOptions("71", "chat"));
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 1 });

    const listed = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = (await listed.json() as { rules: Array<Record<string, unknown>> }).rules;
    const rule = rules.find((candidate) => candidate.id === ruleId)!;
    const conditions = rule.conditions as { v: number; all: Array<Record<string, unknown>> };
    const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(ruleId)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
        priority: rule.priority, conditions: { ...conditions, all: [
          ...conditions.all,
          { field: "ctx.upgrade", op: "eq", value: true },
          { field: "ctx.duration_months", op: "gte", value: 1 }
        ] }, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope, always_actions: rule.always_actions, choices: rule.choices,
        tts_user_text: rule.tts_user_text, expected_revision: rule.revision,
        expected_record_id: rule.record_id })
    }));
    expect(updated.status).toBe(200);

    await instance.resumeFetchRequestForTest();
    await processing;

    const held = await instance.eventByMessageIdForTest("fixture-late-duration-rule-subscribe");
    const plan = JSON.parse(String(held?.plan)) as Record<string, unknown>;
    const deadline = receivedAt + 1 + SUB_NOTICE_HOLD_MS;
    expect(held).toMatchObject({ status: "pending_eval" });
    expect(plan).toMatchObject({ notice_hold_required: true, notice_deadline_at: deadline,
      sub_family_barrier: true, notice_evidence_only: true });
    expect(plan.pending_fields).toContain("ctx.duration_months");
    expect(plan).not.toHaveProperty("notice_received_at");

    vi.setSystemTime(new Date(deadline));
    await instance.processPendingEvaluationsForTest(deadline);

    const resolved = await instance.eventByMessageIdForTest("fixture-late-duration-rule-subscribe");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ notice: "timeout", kind: "prime", duration_known: true, duration_months: 1 });
    expect(String(resolved?.render ?? "")).not.toContain("enrich_failed");
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 0 });
  });

  it("updates evidence fields without extending an existing late notice deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-duration-existing-deadline");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Age and duration fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    await instance.ingest("channel.chat.notification", "1", "fixture-existing-deadline-prime-notice", Date.now(),
      chatSignal("71", "72", "prime_paid_upgrade", { sub_tier: "3000" }), signalOptions("71", "chat"));
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-existing-deadline-subscribe", receivedAt,
      subscribe("71", "72", "3000"));
    const deadline = receivedAt + SUB_NOTICE_HOLD_MS * 3;
    await instance.prepareReleasedSubNoticeHoldForTest("fixture-existing-deadline-subscribe", deadline,
      receivedAt);
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(receivedAt - 3 * 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);

    await instance.deferFetchRequestForTest("/helix/users");
    const processing = instance.processPendingEvaluationsForTest(receivedAt + 1);
    await instance.waitForFetchRequestForTest();
    await instance.ingest("channel.chat.notification", "1", "fixture-resub-behind-existing-deadline",
      receivedAt + 2, chatSignal("71", "72", "resub", { is_prime: false, sub_tier: "3000" }),
      signalOptions("71", "chat"));

    const listed = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = (await listed.json() as { rules: Array<Record<string, unknown>> }).rules;
    const rule = rules.find((candidate) => candidate.id === ruleId)!;
    const conditions = rule.conditions as { v: number; all: Array<Record<string, unknown>> };
    const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(ruleId)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
        priority: rule.priority, conditions: { ...conditions, all: [
          ...conditions.all,
          { field: "ctx.upgrade", op: "eq", value: true },
          { field: "ctx.duration_months", op: "gte", value: 1 }
        ] }, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope, always_actions: rule.always_actions, choices: rule.choices,
        tts_user_text: rule.tts_user_text, expected_revision: rule.revision,
        expected_record_id: rule.record_id })
    }));
    expect(updated.status).toBe(200);

    await instance.resumeFetchRequestForTest();
    await processing;
    vi.setSystemTime(new Date(receivedAt + 3));
    await instance.processPendingEvaluationsForTest(receivedAt + 3);

    const held = await instance.eventByMessageIdForTest("fixture-existing-deadline-subscribe");
    const plan = JSON.parse(String(held?.plan)) as Record<string, unknown>;
    expect(held).toMatchObject({ status: "pending_eval" });
    expect(plan).toMatchObject({ notice_hold_required: true, notice_deadline_at: deadline,
      sub_family_barrier: true, notice_evidence_only: true });
    expect(plan.pending_fields).toContain("ctx.duration_months");
    expect(plan).not.toHaveProperty("notice_received_at");

    vi.setSystemTime(new Date(deadline));
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(receivedAt - 3 * 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);
    await instance.processPendingEvaluationsForTest(deadline);

    const resolved = await instance.eventByMessageIdForTest("fixture-existing-deadline-subscribe");
    expect(resolved?.status).toBe("queued");
    expect(JSON.parse(String(resolved?.payload)).alertwerk_sub)
      .toMatchObject({ notice: "timeout", kind: "prime", duration_known: true, duration_months: 1 });
    expect(String(resolved?.render ?? "")).not.toContain("enrich_failed");
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 0 });
  });

  it("keeps later subscriptions behind a late evidence hold beyond the merge window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-evidence-hold-fifo");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Age and upgrade fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-fifo-held-subscribe", receivedAt,
      subscribe("71", "72", "3000"));
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [
        { id: "72", created_at: new Date(receivedAt - 3 * 24 * 60 * 60_000).toISOString() }
      ] } }
    ]);

    await instance.deferFetchRequestForTest("/helix/users");
    const processing = instance.processPendingEvaluationsForTest(receivedAt + 1);
    await instance.waitForFetchRequestForTest();
    const listed = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = (await listed.json() as { rules: Array<Record<string, unknown>> }).rules;
    const rule = rules.find((candidate) => candidate.id === ruleId)!;
    const conditions = rule.conditions as { v: number; all: Array<Record<string, unknown>> };
    const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(ruleId)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
        priority: rule.priority, conditions: { ...conditions, all: [
          ...conditions.all, { field: "ctx.upgrade", op: "eq", value: true }
        ] }, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope, always_actions: rule.always_actions, choices: rule.choices,
        tts_user_text: rule.tts_user_text, expected_revision: rule.revision,
        expected_record_id: rule.record_id })
    }));
    expect(updated.status).toBe(200);
    await instance.resumeFetchRequestForTest();
    await processing;

    const held = await instance.eventByMessageIdForTest("fixture-fifo-held-subscribe");
    expect(held).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(held?.plan))).toMatchObject({ notice_evidence_only: true, sub_family_barrier: true });
    const laterAt = receivedAt + SUB_NOTICE_HOLD_MS * 21;
    vi.setSystemTime(new Date(laterAt));
    await instance.ingest("channel.subscribe", "1", "fixture-fifo-later-subscribe", laterAt,
      subscribe("71", "72", "3000"));
    const later = await instance.eventByMessageIdForTest("fixture-fifo-later-subscribe");
    expect(later).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(later?.plan))).toMatchObject({ deferred_by_subscribe: true,
      defer_until_seq: held?.seq });

    await instance.processPendingEvaluationsForTest(laterAt);
    vi.setSystemTime(new Date(laterAt + SUB_NOTICE_HOLD_MS));
    await instance.processPendingEvaluationsForTest(laterAt + SUB_NOTICE_HOLD_MS);

    const firstResolved = await instance.eventByMessageIdForTest("fixture-fifo-held-subscribe");
    const laterResolved = await instance.eventByMessageIdForTest("fixture-fifo-later-subscribe");
    expect(firstResolved).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(JSON.parse(String(firstResolved?.payload)).alertwerk_sub).toMatchObject({ notice: "timeout" });
    expect(laterResolved?.status).toBe("queued");
    await expect(instance.ingest("channel.subscribe", "1", "fixture-fifo-later-subscribe", laterAt,
      subscribe("71", "72", "3000"))).resolves.toBe("duplicate");
  });

  it("does not replay applied subscription state when a late evidence hold expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-evidence-hold-expiry-state");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await addBasicRule(instance, "channel.subscribe", "Age fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-late-evidence-hold-expiry", receivedAt,
      subscribe("71", "72", "3000"));
    const before = (await instance.subStateForTest()).find((row) => row.user_id === "72");
    expect(before).toMatchObject({ tier: "3000", source: "paid", source_event_at: receivedAt });
    const listed = await instance.fetch(new Request("https://channel.internal/rules?event_type=alertwerk.sub"));
    const rules = (await listed.json() as { rules: Array<Record<string, unknown>> }).rules;
    const rule = rules.find((candidate) => candidate.is_fallback !== true)!;
    const conditions = rule.conditions as { v: number; all: Array<Record<string, unknown>> };
    const updated = await instance.fetch(new Request(`https://channel.internal/rules/${String(rule.id)}`, {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ event_type: rule.event_type, name: rule.name, enabled: rule.enabled,
        priority: rule.priority, conditions: { ...conditions, all: [
          ...conditions.all, { field: "ctx.upgrade", op: "eq", value: true }
        ] }, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope, always_actions: rule.always_actions, choices: rule.choices,
        tts_user_text: rule.tts_user_text, expected_revision: rule.revision,
        expected_record_id: rule.record_id })
    }));
    expect(updated.status).toBe(200);

    await instance.processPendingEvaluationsForTest(receivedAt + 1);
    const held = await instance.eventByMessageIdForTest("fixture-late-evidence-hold-expiry");
    expect(JSON.parse(String(held?.plan))).toMatchObject({ notice_evidence_only: true, sub_family_barrier: true });
    const expiredAt = receivedAt + SUB_NOTICE_TTL_MS * 6;
    vi.setSystemTime(new Date(expiredAt));
    await instance.processPendingEvaluationsForTest(expiredAt);

    expect(await instance.eventByMessageIdForTest("fixture-late-evidence-hold-expiry"))
      .toMatchObject({ status: "expired" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72")).toEqual(before);
  });

  it("preserves a newer snapshot tier when Prime evidence completes a held subscribe", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-prime-evidence-preserves-snapshot");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await storeSnapshotToken(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Age and duration fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    const receivedAt = Date.now();
    vi.setSystemTime(new Date(receivedAt));
    await instance.ingest("channel.subscribe", "1", "fixture-prime-evidence-preserves-snapshot", receivedAt,
      subscribe("71", "72", "1000"));
    let snapshotState: Awaited<ReturnType<UpgradeChannel["subStateForTest"]>>[number] | undefined;
    await addLateDurationEvidenceHold(instance, ruleId, "fixture-prime-evidence-preserves-snapshot", receivedAt,
      async () => {
        const snapshotAt = receivedAt + 2;
        vi.setSystemTime(new Date(snapshotAt));
        await instance.setFetchFixturesForTest([
          { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
          { path: "/helix/users", body: { data: [
            { id: "72", created_at: new Date(receivedAt - 3 * 24 * 60 * 60_000).toISOString() }
          ] } },
          { path: "/helix/subscriptions", body: { data: [helixSubscription("72", "3000")], pagination: {} } }
        ]);
        await instance.refreshSubSnapshotForTest(snapshotAt);
        snapshotState = (await instance.subStateForTest()).find((row) => row.user_id === "72");
        expect(snapshotState).toMatchObject({ tier: "3000", source: "paid", source_event_at: receivedAt });
      });

    vi.setSystemTime(new Date(receivedAt + 3));
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-evidence-preserves-snapshot-notice",
      receivedAt + 3, chatSignal("71", "72", "resub", {
        is_prime: true, duration_months: 1, sub_tier: "1000"
      }), signalOptions("71", "chat"));
    vi.setSystemTime(new Date(receivedAt + 4));
    await instance.processPendingEvaluationsForTest(receivedAt + 4);

    const resolved = await instance.eventByMessageIdForTest("fixture-prime-evidence-preserves-snapshot");
    expect(resolved).toMatchObject({ status: "queued", rule_id: ruleId });
    const resolvedPayload = JSON.parse(String(resolved?.payload));
    expect(resolvedPayload.alertwerk_sub).toMatchObject({ notice: "matched", duration_months: 1 });
    expect(resolvedPayload.alertwerk_sub_notice)
      .toMatchObject({ kind: "sub", is_prime: true, duration_months: 1, tier: "1000" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72")).toEqual(snapshotState);
  });

  it("applies Prime source evidence when a late notice hold times out without duration", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-prime-evidence-timeout-source");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    const ruleId = await addBasicRule(instance, "channel.subscribe", "Age and duration fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    const receivedAt = Date.now();
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: receivedAt, source_event_at: receivedAt }]);
    await instance.ingest("channel.subscribe", "1", "fixture-prime-evidence-timeout-source", receivedAt,
      subscribe("71", "72", "1000"));
    const deadline = await addLateDurationEvidenceHold(instance, ruleId,
      "fixture-prime-evidence-timeout-source", receivedAt);

    vi.setSystemTime(new Date(receivedAt + 2));
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-evidence-timeout-source-notice",
      receivedAt + 2, chatSignal("71", "72", "resub", { is_prime: true, sub_tier: "1000" }),
      signalOptions("71", "chat"));
    const notice = await instance.eventByMessageIdForTest("fixture-prime-evidence-timeout-source");
    const noticePayload = JSON.parse(String(notice?.payload));
    expect(noticePayload.alertwerk_sub).toMatchObject({ notice: "matched", duration_known: false });
    expect(noticePayload.alertwerk_sub_notice)
      .toMatchObject({ kind: "sub", is_prime: true, duration_months: null, tier: "1000" });

    vi.setSystemTime(new Date(deadline));
    await instance.processPendingEvaluationsForTest(deadline);

    const resolved = await instance.eventByMessageIdForTest("fixture-prime-evidence-timeout-source");
    expect(resolved).toMatchObject({ status: "queued" });
    const resolvedPayload = JSON.parse(String(resolved?.payload));
    expect(resolvedPayload.alertwerk_sub).toMatchObject({ notice: "timeout" });
    expect(resolvedPayload.alertwerk_sub_notice)
      .toMatchObject({ kind: "sub", is_prime: true, duration_months: null, tier: "1000" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "prime", source_event_at: receivedAt, updated_at: receivedAt });
  });

  it("applies Prime source evidence from a late notice when the held subscribe expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-evidence-hold-prime-expiry");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await addBasicRule(instance, "channel.subscribe", "Age fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-late-prime-evidence-hold", receivedAt,
      subscribe("71", "72", "1000"));
    const pending = await instance.eventByMessageIdForTest("fixture-late-prime-evidence-hold");
    expect(pending).toMatchObject({ status: "pending_eval" });
    await instance.prepareReleasedSubNoticeHoldForTest("fixture-late-prime-evidence-hold",
      receivedAt + SUB_NOTICE_HOLD_MS * 3, receivedAt);

    vi.setSystemTime(new Date(receivedAt + 2));
    await instance.ingest("channel.chat.notification", "1", "fixture-late-prime-evidence-notice", receivedAt + 2,
      chatSignal("71", "72", "resub", { is_prime: true, duration_months: 1, sub_tier: "1000" }),
      signalOptions("71", "chat"));

    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "paid", source_event_at: receivedAt });
    const paidBeforeExpiry = (await instance.subStateForTest()).find((row) => row.user_id === "72");
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-late-prime-evidence-hold"))?.payload))
      .alertwerk_sub_notice).toMatchObject({ kind: "sub", is_prime: true, tier: "1000" });
    expect(await instance.rowCountsForTest()).toMatchObject({ sub_notice: 0 });

    const expiredAt = receivedAt + SUB_NOTICE_TTL_MS * 6;
    vi.setSystemTime(new Date(expiredAt));
    await instance.processPendingEvaluationsForTest(expiredAt);

    expect(await instance.eventByMessageIdForTest("fixture-late-prime-evidence-hold"))
      .toMatchObject({ status: "expired" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "prime", source_event_at: receivedAt,
        updated_at: paidBeforeExpiry?.updated_at });

    const futureAt = expiredAt + 1;
    vi.setSystemTime(new Date(futureAt));
    await instance.ingest("channel.subscribe", "1", "fixture-upgrade-after-late-prime-evidence", futureAt,
      subscribe("71", "72", "3000"));
    expect(JSON.parse(String((await instance.eventByMessageIdForTest("fixture-upgrade-after-late-prime-evidence"))
      ?.payload)).alertwerk_sub)
      .toMatchObject({ upgrade: true, kind: "prime", previous_tier: "1000" });
  });

  it("applies Prime evidence at expiry while a later subscription waits behind the hold", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-08T07:30:00.000Z"));
    const instance = channel("sub-upgrade-late-evidence-hold-prime-expiry-waiter");
    await instance.setAlarmSuppressionForTest(true);
    await configureSignals(instance, "71");
    await addBasicRule(instance, "channel.subscribe", "Age fixture", [
      { field: "ctx.account_age_days", op: "lte", value: 7 }
    ], [{ type: "alert", alert_id: 1 }]);
    await instance.setSubStateForTest([{ user_id: "72", tier: "1000", source: "paid", ended_at: null,
      updated_at: Date.now() }]);
    const receivedAt = Date.now();
    await instance.ingest("channel.subscribe", "1", "fixture-prime-expiry-with-waiter", receivedAt,
      subscribe("71", "72", "1000"));
    const held = await instance.eventByMessageIdForTest("fixture-prime-expiry-with-waiter");
    await instance.prepareReleasedSubNoticeHoldForTest("fixture-prime-expiry-with-waiter",
      receivedAt + SUB_NOTICE_HOLD_MS * 3, receivedAt);
    vi.setSystemTime(new Date(receivedAt + 2));
    await instance.ingest("channel.chat.notification", "1", "fixture-prime-expiry-with-waiter-notice",
      receivedAt + 2, chatSignal("71", "72", "resub", {
        is_prime: true, duration_months: 1, sub_tier: "1000"
      }), signalOptions("71", "chat"));
    const beforeExpiry = (await instance.subStateForTest()).find((row) => row.user_id === "72");

    const laterAt = receivedAt + SUB_NOTICE_HOLD_MS * 21;
    vi.setSystemTime(new Date(laterAt));
    await instance.ingest("channel.subscribe", "1", "fixture-prime-expiry-waiter-upgrade", laterAt,
      subscribe("71", "72", "3000"));
    const waitingUpgrade = await instance.eventByMessageIdForTest("fixture-prime-expiry-waiter-upgrade");
    expect(waitingUpgrade).toMatchObject({ status: "pending_eval" });
    expect(JSON.parse(String(waitingUpgrade?.plan))).toMatchObject({ deferred_by_subscribe: true,
      defer_until_seq: held?.seq });

    const expiredAt = receivedAt + SUB_NOTICE_TTL_MS * 6;
    vi.setSystemTime(new Date(expiredAt));
    await instance.trim(expiredAt);

    expect(await instance.eventByMessageIdForTest("fixture-prime-expiry-with-waiter"))
      .toMatchObject({ status: "expired" });
    expect((await instance.subStateForTest()).find((row) => row.user_id === "72"))
      .toMatchObject({ tier: "1000", source: "prime", source_event_at: receivedAt,
        updated_at: beforeExpiry?.updated_at });
  });
});
