import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { fixtureFor } from "../../src/fixtures";
import { parseEvent } from "../../src/events";
import { mergeGiftRules } from "../../src/shared/gift-rules";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { cleanupWorkerTestEnvironment, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";
import { uniqueTwitchId } from "./test-ids";

interface GiftChannel extends ChannelAlarmStub {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    opts?: unknown): Promise<string>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  processPendingEvaluationsForTest(now?: number): Promise<void>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setConfigForTest(patch: Record<string, unknown>): Promise<void>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown }>): Promise<void>;
  setCooldownForTest(ruleId: number, scopeKey: string, untilMs: number): Promise<void>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  rewritePendingEvaluationPlanForTest(messageId: string, patch: Record<string, unknown>): Promise<void>;
  deferPendingEvalAdoptionForTest(): Promise<void>;
  pendingEvalAdoptionWaitingForTest(): Promise<boolean>;
  resumePendingEvalAdoptionForTest(): Promise<void>;
  runAlarmForTest(deadlineMs?: number): Promise<void>;
  setSubStateForTest(rows: Array<{ user_id: string; tier: "1000" | "2000" | "3000"; source: "paid" | "gift" | "prime";
    ended_at: number | null; updated_at: number }>): Promise<void>;
  createCounter(label: string, actor: ChangeActor): Promise<{ counter?: { name: string } }>;
  nextWakeForTest(now: number): Promise<void>;
  deleteAlarmForTest(): Promise<void>;
  eventStatuses(seqs: number[]): Promise<string[]>;
  barrierEdgesForTest(): Promise<Array<{ dependentSeq: number; predecessorSeq: number }>>;
}

type RuleJson = Record<string, unknown> & { id: number; revision: number; record_id: string; is_fallback: boolean };
const stubs = new Set<GiftChannel>();
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

const ALERT = [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }];
const GIFT = "channel.subscription.gift";
const SUB = "channel.subscribe";
const RESUB = "channel.subscription.message";
let counter = 0;

async function setup(name: string, suppressAlarms = true): Promise<{ instance: GiftChannel; channelId: string }> {
  const instance = env.CHANNEL.getByName(`gift-rules-${name}`) as unknown as GiftChannel;
  stubs.add(instance);
  const channelId = uniqueTwitchId();
  await instance.activate(channelId);
  if (suppressAlarms) await instance.suppressAlarmsForTest(true);
  return { instance, channelId };
}

async function call(instance: GiftChannel, method: string, path: string, body?: unknown): Promise<Response> {
  return instance.fetch(new Request(`https://channel.internal${path}`, { method,
    headers: { ...actorHeaders(), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
}

async function rules(instance: GiftChannel, type: string): Promise<Array<RuleJson>> {
  return (await (await call(instance, "GET", `/rules?event_type=${type}`)).json() as
    { rules: Array<RuleJson> }).rules;
}

async function addRule(instance: GiftChannel, type: "alertwerk.sub" | typeof GIFT, name: string,
  patch: Record<string, unknown> = {}): Promise<{ id: number; revision: number; record_id: string }> {
  const response = await call(instance, "POST", "/rules", { event_type: type, name, enabled: true, priority: 0,
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    always_actions: [], choices: ALERT, expected_revision: 0, ...patch });
  if (response.status !== 201) throw new Error(`rule_failed:${response.status}:${await response.text()}`);
  return await response.json() as { id: number; revision: number; record_id: string };
}

/** Makes the stock fallbacks silent so only the rules a test adds can play. */
async function silenceFallbacks(instance: GiftChannel): Promise<void> {
  for (const type of [GIFT, "alertwerk.sub"]) {
    const fallback = (await rules(instance, type)).find((rule) => rule.is_fallback === true)!;
    await instance.setLegacyRuleActionsForTest(fallback.id, [{ type: "ignore", count_as: null }], []);
  }
}

async function setFlag(instance: GiftChannel, ruleId: number, include: boolean): Promise<void> {
  const rule = (await rules(instance, "alertwerk.sub")).find((item) => item.id === ruleId)!;
  const keep = ["event_type", "name", "enabled", "priority", "conditions", "text_override", "cooldown_s",
    "cooldown_scope", "always_actions", "choices", "tts_user_text", "is_fallback"];
  const response = await call(instance, "PUT", `/rules/${ruleId}`, {
    ...Object.fromEntries(keep.map((key) => [key, rule[key]])), include_gifts: include,
    expected_revision: rule.revision, expected_record_id: rule.record_id });
  if (response.status !== 200) throw new Error(`flag_failed:${response.status}:${await response.text()}`);
}

async function reorder(instance: GiftChannel, type: string, ids: number[]): Promise<void> {
  const all = await rules(instance, type);
  const response = await call(instance, "POST", "/rules/reorder", { event_type: type, ids,
    expected_revisions: Object.fromEntries(all.map((rule) => [String(rule.id), rule.revision])),
    expected_record_ids: Object.fromEntries(all.map((rule) => [String(rule.id), rule.record_id])) });
  if (response.status !== 200) throw new Error(`reorder_failed:${response.status}:${await response.text()}`);
}

function gift(channelId: string, actorId: string, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...fixtureFor(GIFT, { broadcasterId: channelId, actorId }), ...patch };
}

async function send(instance: GiftChannel, type: string, event: Record<string, unknown>, now = Date.now()):
  Promise<Record<string, unknown>> {
  counter += 1;
  const id = `fixture-gift-rules-${counter}`;
  expect(await instance.ingest(type, "1", id, now, event)).toBe("accepted");
  return (await instance.eventByMessageIdForTest(id))!;
}

describe("mergeGiftRules", () => {
  const rule = (id: number, position: number, flags: { fb?: boolean; gifts?: boolean } = {}) =>
    ({ id, position, is_fallback: flags.fb === true, include_gifts: flags.gifts === true });

  it("orders gift rules, flagged sub rules and the gift fallback with consecutive positions, without touching inputs", () => {
    const giftRules = [rule(9, 0), rule(2, 1), rule(5, 7, { fb: true })];
    const subRules = [rule(1, 0), rule(8, 1, { gifts: true }), rule(3, 2, { gifts: true }), rule(7, 3, { fb: true, gifts: true })];
    const merged = mergeGiftRules(giftRules, subRules);
    expect(merged.map((item) => [item.id, item.position])).toEqual([[9, 0], [2, 1], [8, 2], [3, 3], [7, 4], [5, 5]]);
    expect(giftRules.map((item) => item.position)).toEqual([0, 1, 7]);
    expect(subRules.map((item) => item.position)).toEqual([0, 1, 2, 3]);
    expect(merged[0]).not.toBe(giftRules[0]);
  });

  it("keeps the gift fallback last when no sub rule is flagged", () => {
    const merged = mergeGiftRules([rule(1, 0), rule(2, 1, { fb: true })], [rule(3, 0), rule(4, 1, { fb: true })]);
    expect(merged.map((item) => item.id)).toEqual([1, 2]);
  });
});

describe("merged order for gifted subs", () => {
  it("checks gift rules, flagged sub rules in sub order, then the gift fallback; a flagged sub fallback hides the gift fallback", async () => {
    const { instance, channelId } = await setup("order");
    const g1 = await addRule(instance, GIFT, "Geschenk 1", { conditions: { v: 1, all: [
      { field: "twitch.total", op: "gte", value: 10 }] } });
    const g2 = await addRule(instance, GIFT, "Geschenk 2", { conditions: { v: 1, all: [
      { field: "twitch.total", op: "gte", value: 5 }] } });
    const s1 = await addRule(instance, "alertwerk.sub", "Sub 1", { include_gifts: true });
    expect(g1.id).toBeLessThan(g2.id);
    // Sub rule S0 is later in id but earlier in position than S1 after reordering.
    const s0 = await addRule(instance, "alertwerk.sub", "Sub 0 ohne Haken");
    const s2 = await addRule(instance, "alertwerk.sub", "Sub 2", { include_gifts: true });
    await reorder(instance, "alertwerk.sub", [s2.id, s0.id, s1.id]);
    await reorder(instance, GIFT, [g2.id, g1.id]);
    const giftFallback = (await rules(instance, GIFT)).find((rule) => rule.is_fallback)!;
    const subFallback = (await rules(instance, "alertwerk.sub")).find((rule) => rule.is_fallback)!;

    const pick = async (total: number): Promise<number | null> =>
      (await send(instance, GIFT, gift(channelId, "71", { total })) as { rule_id: number | null }).rule_id;
    // total 12: g2 (position 0 after reordering, total >= 5) wins over g1.
    expect(await pick(12)).toBe(g2.id);
    // total 2: no gift rule; the first flagged sub rule in sub order wins (s2).
    expect(await pick(2)).toBe(s2.id);
    // Removing the flag of s2 and s1 leaves the gift fallback; flagging the sub fallback hides it.
    await setFlag(instance, s2.id, false);
    await setFlag(instance, s1.id, false);
    expect(await pick(2)).toBe(giftFallback.id);
    await setFlag(instance, subFallback.id, true);
    expect(await pick(2)).toBe(subFallback.id);
    // Gift rules still win over the flagged sub fallback.
    expect(await pick(12)).toBe(g2.id);
  });

  it("writes the merged position into the trace, never into the database", async () => {
    const { instance, channelId } = await setup("trace");
    await addRule(instance, GIFT, "Nur gross", { conditions: { v: 1, all: [
      { field: "twitch.total", op: "gte", value: 100 }] } });
    const flagged = await addRule(instance, "alertwerk.sub", "Mit Haken", { include_gifts: true });
    const before = await rules(instance, "alertwerk.sub");
    const event = await send(instance, GIFT, gift(channelId, "72", { total: 1 }));
    expect(event.rule_id).toBe(flagged.id);
    const trace = JSON.parse(String(event.trace)) as { rules: Array<{ id: number; position: number }> };
    expect(trace.rules.map((rule) => rule.position)).toEqual([0, 1]);
    expect(await rules(instance, "alertwerk.sub")).toEqual(before);
  });
});

const subEvent = (channelId: string, actorId: string) => fixtureFor(SUB, { broadcasterId: channelId, actorId });
const resubEvent = (channelId: string, actorId: string) => fixtureFor(RESUB, { broadcasterId: channelId, actorId });
const ANONYMOUS = { is_anonymous: true, user_id: null, user_login: null, user_name: null };

describe("forced rules", () => {
  it("lets a test gift force a flagged sub rule and rejects an unflagged one", async () => {
    const { instance, channelId } = await setup("force");
    const flagged = await addRule(instance, "alertwerk.sub", "Mit Haken", { include_gifts: true });
    const plain = await addRule(instance, "alertwerk.sub", "Ohne Haken");
    const event = gift(channelId, "7951");
    expect(await instance.ingest(GIFT, "1", "fixture-force-plain", Date.now(), event,
      { isTest: true, forceRuleId: plain.id })).toBe("force_rule_mismatch");
    expect(await instance.ingest(GIFT, "1", "fixture-force-flagged", Date.now(), event,
      { isTest: true, forceRuleId: flagged.id })).toBe("accepted");
    expect(await instance.eventByMessageIdForTest("fixture-force-flagged")).toMatchObject({ rule_id: flagged.id });
  });
});

describe("random choice with the flag", () => {
  it("fires an 80/20 rule for a sub, a resub and a gift, for both variants", async () => {
    const { instance, channelId } = await setup("random");
    const rule = await addRule(instance, "alertwerk.sub", "80 zu 20", { include_gifts: true, choices: [
      { weight_pct: 80, actions: [{ type: "alert", alert_id: 1 }] },
      { weight_pct: 20, actions: [{ type: "alert", alert_id: 1 }] }] });
    const cases: Array<[string, (user: string) => Record<string, unknown>]> = [
      [SUB, (user) => subEvent(channelId, user)], [RESUB, (user) => resubEvent(channelId, user)],
      [GIFT, (user) => gift(channelId, user)]];
    let user = 200;
    for (const [draw, expected] of [[0.5, 0], [0.9, 1]] as const) {
      for (const [type, build] of cases) {
        user += 1;
        const random = vi.spyOn(Math, "random").mockReturnValue(draw);
        try {
          const event = await send(instance, type, build(String(user)));
          expect({ type, rule_id: event.rule_id, choice_index: event.choice_index, status: event.status })
            .toEqual({ type, rule_id: rule.id, choice_index: expected, status: "queued" });
        } finally {
          random.mockRestore();
        }
      }
    }
  });
});

describe("personal alerts", () => {
  it("keeps a personal sub rule to subs, lets gifts fall through, and extends it with the flag", async () => {
    const { instance, channelId } = await setup("personal");
    await silenceFallbacks(instance);
    const personal = await addRule(instance, "alertwerk.sub", "Persönlich", { conditions: { v: 1, all: [
      { field: "twitch.user_id", op: "in", value: ["7001", "7002"] }] } });
    const general = await addRule(instance, "alertwerk.sub", "Allgemein", { include_gifts: true });
    const ruleOf = async (type: string, event: Record<string, unknown>) => (await send(instance, type, event)).rule_id;
    let other = 7100;
    const next = () => String(other += 1);

    expect(await ruleOf(SUB, subEvent(channelId, "7001"))).toBe(personal.id);
    expect(await ruleOf(RESUB, resubEvent(channelId, "7002"))).toBe(personal.id);
    expect(await ruleOf(GIFT, gift(channelId, "7001"))).toBe(general.id);
    expect(await ruleOf(GIFT, gift(channelId, next()))).toBe(general.id);
    expect(await ruleOf(SUB, subEvent(channelId, next()))).toBe(general.id);
    expect(await ruleOf(RESUB, resubEvent(channelId, next()))).toBe(general.id);

    await setFlag(instance, personal.id, true);
    expect(await ruleOf(GIFT, gift(channelId, "7001"))).toBe(personal.id);
    expect(await ruleOf(GIFT, gift(channelId, next()))).toBe(general.id);
    expect(await ruleOf(GIFT, gift(channelId, next(), ANONYMOUS))).toBe(general.id);
  });

  it("never lets an anonymous gift hit a personal rule, whatever the operator", async () => {
    const { instance, channelId } = await setup("personal-anonymous");
    await silenceFallbacks(instance);
    const giftFallback = (await rules(instance, GIFT)).find((rule) => rule.is_fallback)!;
    for (const condition of [
      { field: "twitch.user_id", op: "eq", value: "7001" },
      { field: "twitch.user_id", op: "in", value: ["7001", "7002"] },
      { field: "twitch.user_login", op: "eq", value: "fixture_viewer" }]) {
      await addRule(instance, "alertwerk.sub", `Persönlich ${condition.op}`, { include_gifts: true,
        conditions: { v: 1, all: [condition] } });
    }
    const event = await send(instance, GIFT, gift(channelId, "7003", ANONYMOUS));
    expect(event.rule_id).toBe(giftFallback.id);
    const trace = JSON.parse(String(event.trace)) as { rules: Array<{ id: number; outcome: string }> };
    expect(trace.rules.filter((rule) => rule.id !== giftFallback.id).map((rule) => rule.outcome))
      .toEqual(["miss", "miss", "miss"]);
  });
});

describe("conditions that only exist for subs", () => {
  it("never match a gift, not even negated, and do not hold it as pending", async () => {
    const { instance, channelId } = await setup("sub-only");
    await silenceFallbacks(instance);
    const conditions: Array<Record<string, unknown>> = [
      { field: "ctx.duration_months", op: "gte", value: 1 },
      { field: "ctx.duration_months", op: "lte", value: 99 },
      { field: "ctx.upgrade", op: "eq", value: false },
      { field: "twitch.streak_months", op: "eq", value: 0 },
      { field: "twitch.message.text", op: "neq", value: "kein Treffer" },
      { field: "ctx.message", op: "contains", value: "x" },
      { field: "twitch.is_gift", op: "eq", value: false },
      { field: "ctx.sub_kind", op: "neq", value: "renewal" },
      { field: "ctx.first_sub", op: "eq", value: false }];
    for (const [index, condition] of conditions.entries()) {
      await addRule(instance, "alertwerk.sub", `Nur Sub ${index}`, { include_gifts: true,
        conditions: { v: 1, all: [condition] } });
    }
    const reachable = await addRule(instance, "alertwerk.sub", "Erreichbar", { include_gifts: true });
    const event = await send(instance, GIFT, gift(channelId, "7301"));
    expect(event).toMatchObject({ status: "queued", rule_id: reachable.id });
    const trace = JSON.parse(String(event.trace)) as { rules: Array<{ outcome: string }> };
    expect(trace.rules.slice(0, conditions.length).map((rule) => rule.outcome))
      .toEqual(conditions.map(() => "miss"));
    expect(trace.rules.some((rule) => rule.outcome === "pending")).toBe(false);
  });
});

describe("cooldown shared by subs and gifts", () => {
  it("applies in both directions", async () => {
    for (const [name, first, second] of [["sub-first", SUB, GIFT], ["gift-first", GIFT, SUB],
      ["resub-first", RESUB, GIFT], ["gift-then-resub", GIFT, RESUB]] as const) {
      const { instance, channelId } = await setup(`cooldown-${name}`);
      await silenceFallbacks(instance);
      const rule = await addRule(instance, "alertwerk.sub", "Geteilt", { include_gifts: true, cooldown_s: 60 });
      const build = (type: string, user: string) => type === SUB ? subEvent(channelId, user)
        : type === RESUB ? resubEvent(channelId, user) : gift(channelId, user);
      expect(await send(instance, first, build(first, "7401"))).toMatchObject({ status: "queued", rule_id: rule.id });
      expect(await send(instance, second, build(second, "7402"))).toMatchObject({ status: "cooldown", rule_id: rule.id });
    }
  });

  it("counts the gifting person for a per-person cooldown", async () => {
    const { instance, channelId } = await setup("cooldown-user");
    await silenceFallbacks(instance);
    const rule = await addRule(instance, "alertwerk.sub", "Je Person", { include_gifts: true, cooldown_s: 60,
      cooldown_scope: "user" });
    expect(await send(instance, GIFT, gift(channelId, "7501"))).toMatchObject({ status: "queued", rule_id: rule.id });
    expect(await send(instance, SUB, subEvent(channelId, "7501"))).toMatchObject({ status: "cooldown" });
    expect(await send(instance, SUB, subEvent(channelId, "7502"))).toMatchObject({ status: "queued", rule_id: rule.id });
    expect(await send(instance, GIFT, gift(channelId, "7502"))).toMatchObject({ status: "cooldown" });
    expect(await send(instance, GIFT, gift(channelId, "7503"))).toMatchObject({ status: "queued" });
  });

  it("does not let a waiting sub hold a gift back", async () => {
    const { instance, channelId } = await setup("cooldown-waiting");
    await silenceFallbacks(instance);
    await addRule(instance, "alertwerk.sub", "Wartet auf Kontoalter", { conditions: { v: 1, all: [
      { field: "ctx.account_age_days", op: "lte", value: 7 }] }, always_actions: [{ type: "ignore", count_as: null }],
      choices: [] });
    const shared = await addRule(instance, "alertwerk.sub", "Geteilt", { include_gifts: true, cooldown_s: 60 });
    const waiting = await send(instance, SUB, subEvent(channelId, "7601"));
    expect(waiting.status).toBe("pending_eval");
    expect(await send(instance, GIFT, gift(channelId, "7602"))).toMatchObject({ status: "queued", rule_id: shared.id });
  });

  it.each([
    { waiting: "sub", other: "gift" },
    { waiting: "gift", other: "sub" }
  ] as const)("keeps a $waiting pending when a $other took the cooldown during adoption, then ends it as cooldown without an alarm loop",
    async ({ waiting: waitingKind }) => {
    // The full tick at the end reconciles the EventSub subscriptions; Twitch is unavailable for that.
    const guarded = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://api.twitch.tv/helix/eventsub/subscriptions")
        ? new Response(null, { status: 503 }) : guarded(input, init)));
    const { instance, channelId } = await setup(`cooldown-gap-${waitingKind}`, false);
    await silenceFallbacks(instance);
    await addRule(instance, waitingKind === "sub" ? "alertwerk.sub" : GIFT, "Wartet auf Kontoalter", { conditions: { v: 1, all: [
      { field: "ctx.account_age_days", op: "lte", value: 7 }] }, always_actions: [{ type: "ignore", count_as: null }],
      choices: [] });
    const shared = await addRule(instance, "alertwerk.sub", "Geteilt", { include_gifts: true, cooldown_s: 60,
      choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1 }] }] });
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: "7701", created_at: "2020-01-01T00:00:00Z" }] } }]);
    const waiting = waitingKind === "sub" ? await send(instance, SUB, subEvent(channelId, "7701"))
      : await send(instance, GIFT, gift(channelId, "7701"));
    expect(waiting.status).toBe("pending_eval");

    await instance.deferPendingEvalAdoptionForTest();
    const resolving = instance.processPendingEvaluationsForTest(Date.now());
    await vi.waitFor(async () => expect(await instance.pendingEvalAdoptionWaitingForTest()).toBe(true),
      { timeout: 10_000 });
    const otherEvent = waitingKind === "sub" ? await send(instance, GIFT, gift(channelId, "7702"))
      : await send(instance, SUB, subEvent(channelId, "7702"));
    expect(otherEvent).toMatchObject({ status: "queued", rule_id: shared.id });
    await instance.resumePendingEvalAdoptionForTest();
    await resolving;

    expect(await instance.eventByMessageIdForTest(String(waiting.message_id))).toMatchObject({ status: "pending_eval" });
    // The alarm so far comes from the other event's ingest. Clear it and let the scheduler derive the wake from the
    // pending row alone: the event that stayed pending must make the next tick due by itself.
    await instance.deleteAlarmForTest();
    expect(await instance.getAlarmForTest()).toBeNull();
    await instance.nextWakeForTest(Date.now());
    const due = await instance.getAlarmForTest();
    expect(due).not.toBeNull();
    expect(due!).toBeLessThanOrEqual(Date.now());

    await instance.runAlarmForTest();
    expect(await instance.eventByMessageIdForTest(String(waiting.message_id)))
      .toMatchObject({ status: "cooldown", rule_id: shared.id });
    // Exactly one alert: the other event's. The waiting one ended as cooldown.
    expect(await instance.eventStatuses([Number(waiting.seq), Number(otherEvent.seq)]))
      .toEqual([`${String(waiting.seq)}:cooldown`, `${String(otherEvent.seq)}:queued`]);
    // No pending evaluation is left, so nothing is due immediately: no loop without progress.
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm === null || nextAlarm > Date.now()).toBe(true);
  });

  it("orders a second waiting gift behind the first when a later flagged sub rule has a cooldown", async () => {
    const { instance, channelId } = await setup("cooldown-pending-scopes");
    await silenceFallbacks(instance);
    await addRule(instance, GIFT, "Kontoalter", { conditions: { v: 1, all: [
      { field: "ctx.account_age_days", op: "gte", value: 0 }] }, always_actions: [{ type: "ignore", count_as: null }],
      choices: [] });
    await addRule(instance, "alertwerk.sub", "Geteilt", { include_gifts: true, cooldown_s: 60 });
    const first = await send(instance, GIFT, gift(channelId, "7801"));
    const second = await send(instance, GIFT, gift(channelId, "7802"));
    expect([first.status, second.status]).toEqual(["pending_eval", "pending_eval"]);
    expect(JSON.parse(String(first.plan))).not.toHaveProperty("cooldown_blocked_seq");
    expect(JSON.parse(String(second.plan))).toMatchObject({ cooldown_blocked_seq: first.seq });
  });
});

describe("recipients of a gift", () => {
  it("stay silent before and after the gift, also when their release is delayed: exactly one alert", async () => {
    const { instance, channelId } = await setup("recipients");
    await silenceFallbacks(instance);
    await addRule(instance, "alertwerk.sub", "Upgrade", { always_actions: [{ type: "ignore", count_as: null }],
      choices: [], conditions: { v: 1, all: [{ field: "ctx.sub_kind", op: "eq", value: "new" },
        { field: "ctx.upgrade", op: "eq", value: true }] } });
    const shared = await addRule(instance, "alertwerk.sub", "Alle", { include_gifts: true });
    const priorAt = Date.now() - 10_000;
    await instance.setSubStateForTest([{ user_id: "7803", tier: "1000", source: "paid", ended_at: null,
      updated_at: priorAt }]);

    const before = await send(instance, SUB, { ...subEvent(channelId, "7801"), is_gift: true });
    const giftEvent = await send(instance, GIFT, gift(channelId, "7800"));
    const after = await send(instance, SUB, { ...subEvent(channelId, "7802"), is_gift: true });
    // A held upgrade of the same person defers their gift receipt; its release must stay silent as well.
    const waiting = await send(instance, SUB, { ...subEvent(channelId, "7803"), tier: "3000" });
    const delayed = await send(instance, SUB, { ...subEvent(channelId, "7803"), is_gift: true });
    expect(waiting.status).toBe("pending_eval");
    expect(delayed.status).toBe("pending_eval");
    expect(JSON.parse(String(delayed.plan))).toMatchObject({ deferred_by_subscribe: true });
    const holdUntil = Number((JSON.parse(String(waiting.plan)) as Record<string, unknown>).hold_until);
    for (let step = 1; step <= 3; step += 1) await instance.processPendingEvaluationsForTest(holdUntil + step);

    const final = async (event: Record<string, unknown>) =>
      (await instance.eventByMessageIdForTest(String(event.message_id)))!;
    expect(giftEvent).toMatchObject({ status: "queued", rule_id: shared.id });
    for (const event of [before, after, await final(delayed)]) {
      expect(event).toMatchObject({ status: "ignored", rule_id: null });
      expect(String(event.render)).toContain("gift_recipient");
    }
    expect((await final(waiting)).status).not.toBe("pending_eval");
    // The held sub is the person's own purchase, not the receipt, and plays as a sub; the receipt never does.
  });
});

describe("rule changes during a pending gift evaluation", () => {
  const rename = async (instance: GiftChannel, rule: RuleJson): Promise<void> => {
    const keep = ["event_type", "name", "enabled", "priority", "conditions", "text_override", "cooldown_s",
      "cooldown_scope", "always_actions", "choices", "tts_user_text", "include_gifts"];
    const response = await call(instance, "PUT", `/rules/${rule.id}`, {
      ...Object.fromEntries(keep.map((key) => [key, rule[key]])), name: "Umbenannt",
      expected_revision: rule.revision, expected_record_id: rule.record_id });
    expect(response.status).toBe(200);
  };
  /** Edits one sub rule while a gift waits for its account age; returns the gift event afterwards. */
  const prepare = async (name: string, counterOn: "flagged" | "gift" | null, edit: "flagged" | "unflagged") => {
    const { instance, channelId } = await setup(name);
    await silenceFallbacks(instance);
    await instance.suppressAlarmsForTest(false);
    const counter = counterOn ? (await instance.createCounter("Subs", testActor)).counter!.name : null;
    const counting = counter ? [{ type: "counter", counter, delta: 1 }] : [];
    await addRule(instance, GIFT, "Kontoalter", { conditions: { v: 1, all: [
      { field: "ctx.account_age_days", op: "gte", value: 0 }] },
    always_actions: [{ type: "ignore", count_as: null }, ...(counterOn === "gift" ? counting : [])], choices: [] });
    const flagged = await addRule(instance, "alertwerk.sub", "Mit Haken", { include_gifts: true,
      ...(counterOn === "flagged" ? { always_actions: counting } : {}) });
    const unflagged = await addRule(instance, "alertwerk.sub", "Ohne Haken");
    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: "7901", created_at: "2020-01-01T00:00:00Z" }] } }]);
    const pending = await send(instance, GIFT, gift(channelId, "7901"));
    expect(pending.status).toBe("pending_eval");
    const held = await holdFetchRequest(instance, "/helix/users");
    const resolving = instance.processPendingEvaluationsForTest(Date.now());
    await held.reached();
    const target = edit === "flagged" ? flagged.id : unflagged.id;
    await rename(instance, (await rules(instance, "alertwerk.sub")).find((item) => item.id === target)!);
    await held.release();
    await resolving;
    return (await instance.eventByMessageIdForTest(String(pending.message_id)))!;
  };

  it("restarts the evaluation when a flagged sub rule changes and counters are involved", async () => {
    for (const counterOn of ["flagged", "gift"] as const) {
      const event = await prepare(`snapshot-counter-${counterOn}`, counterOn, "flagged");
      expect(event.status).toBe("pending_eval");
      expect(String(event.trace)).toContain("rule_changed_during_evaluation");
    }
  });

  it("ignores a change to a sub rule without the flag, even with counters", async () => {
    const event = await prepare("snapshot-unflagged", "gift", "unflagged");
    expect(event.status).toBe("done");
    expect(String(event.trace)).not.toContain("rule_changed_during_evaluation");
  });

  it("keeps the state from the start of the evaluation without counters", async () => {
    const event = await prepare("snapshot-plain", null, "flagged");
    expect(event.status).toBe("ignored");
    expect(String(event.trace)).not.toContain("rule_changed_during_evaluation");
  });
});

describe("rule preview as a gift", () => {
  const preview = (instance: GiftChannel, ruleId: number, body: Record<string, unknown>) =>
    call(instance, "POST", `/rules/${ruleId}/preview`, body);

  it("checks a flagged sub rule as a gift: text with the amount, months left empty", async () => {
    const { instance } = await setup("preview-gift");
    const rule = await addRule(instance, "alertwerk.sub", "Mit Haken", { include_gifts: true });
    const response = await preview(instance, rule.id, { as: "gift", fields: { "twitch.total": 3,
      "twitch.cumulative_months": 9, "ctx.sub_months": 9 } });
    expect(response.status).toBe(200);
    const body = await response.json() as { matched: boolean; text: string | null; decision: { kind: string } };
    expect(body.matched).toBe(true);
    expect(body.text).toContain("3");
    expect(body.text).not.toContain("9");
    expect(String(body.text)).toMatch(/Subs/u);
  });

  it("shows a sub-only condition as not met and does not match", async () => {
    const { instance } = await setup("preview-gift-subonly");
    const rule = await addRule(instance, "alertwerk.sub", "Nur-Sub-Bedingung", { include_gifts: true,
      conditions: { v: 1, all: [{ field: "ctx.duration_months", op: "gte", value: 3 }] } });
    const body = await (await preview(instance, rule.id, { as: "gift" })).json() as
      { matched: boolean; conditions: Array<{ field: string; matched: boolean }> };
    expect(body.matched).toBe(false);
    expect(body.conditions).toEqual([expect.objectContaining({ field: "ctx.duration_months", matched: false })]);
  });

  it("rejects the gift preview without the flag, for a gift rule and for an unknown value", async () => {
    const { instance } = await setup("preview-gift-reject");
    const plain = await addRule(instance, "alertwerk.sub", "Ohne Haken");
    const giftRule = await addRule(instance, GIFT, "Geschenk");
    for (const id of [plain.id, giftRule.id]) {
      const response = await preview(instance, id, { as: "gift" });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ fields: [{ field: "as", code: "include_gifts" }] });
    }
    const unknown = await preview(instance, plain.id, { as: "raid" });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ fields: [{ field: "as", code: "enum" }] });
  });

  it("leaves sub-only fields out of a gift preview that brings its own event", async () => {
    const { instance, channelId } = await setup("preview-gift-event");
    const rule = await addRule(instance, "alertwerk.sub", "Mit Haken", { include_gifts: true, text_override: "{months}x" });
    const event = { ...fixtureFor(GIFT, { broadcasterId: channelId, actorId: "7981" }), cumulative_months: 9 };
    const body = await (await preview(instance, rule.id, { as: "gift", event })).json() as { text: string | null };
    expect(body.text).toBe("x");
  });

  it("treats an anonymous gift preview as a gift without a person, on both paths", async () => {
    const { instance, channelId } = await setup("preview-gift-anon");
    const rule = await addRule(instance, "alertwerk.sub", "Persoenlich", { include_gifts: true,
      conditions: { v: 1, all: [{ field: "twitch.user_login", op: "eq", value: "fixture_viewer" }] } });
    const viaFields = await (await preview(instance, rule.id, { as: "gift", fields: { is_anonymous: true } })).json() as
      { matched: boolean };
    expect(viaFields.matched).toBe(false);
    const event = { ...fixtureFor(GIFT, { broadcasterId: channelId, actorId: "7982" }), is_anonymous: true };
    const viaEvent = await (await preview(instance, rule.id, { as: "gift", event })).json() as { matched: boolean };
    expect(viaEvent.matched).toBe(false);
    const named = await (await preview(instance, rule.id, { as: "gift" })).json() as { matched: boolean };
    expect(named.matched).toBe(true);
  });

  it("keeps the preview without as and with as sub unchanged", async () => {
    const { instance } = await setup("preview-sub-same");
    const rule = await addRule(instance, "alertwerk.sub", "Mit Haken", { include_gifts: true });
    const stable = (body: Record<string, unknown>) => JSON.parse(JSON.stringify(body)
      .replace(/"checked_at":\d+/gu, '"checked_at":0')) as Record<string, unknown>;
    const plain = await (await preview(instance, rule.id, {})).json() as Record<string, unknown>;
    const asSub = await (await preview(instance, rule.id, { as: "sub" })).json() as Record<string, unknown>;
    expect(stable(asSub)).toEqual(stable(plain));
    expect(plain.text).not.toMatch(/Subs?\b/u);
  });

  it("plays the flagged sub rule for a test gift", async () => {
    const { instance, channelId } = await setup("test-gift");
    const rule = await addRule(instance, "alertwerk.sub", "Mit Haken", { include_gifts: true });
    const messageId = "fixture-test-gift";
    expect(await instance.ingest(GIFT, "1", messageId, Date.now(), gift(channelId, "7961"),
      { isTest: true, forceRuleId: rule.id })).toBe("accepted");
    expect(await instance.eventByMessageIdForTest(messageId)).toMatchObject({ rule_id: rule.id, is_test: 1 });
  });
});

describe("singular for one gifted sub", () => {
  it("says einen Sub in the phrase for one, and Subs for five or an unknown amount", () => {
    const phrase = (patch: Record<string, unknown>) => {
      const parsed = parseEvent(GIFT, "1", { ...fixtureFor(GIFT, { broadcasterId: "1", actorId: "2" }), ...patch });
      if (!parsed.ok) throw new Error("parse_failed");
      return parsed.event.placeholders.event;
    };
    expect(phrase({ total: 1 })).toBe("verschenkt einen Sub");
    expect(phrase({ total: 5 })).toBe("verschenkt 5 Subs");
    expect(phrase({ total: 0 })).toBe("verschenkt 0 Subs");
  });

  it("writes 1 Sub and 5 Subs into the event log summary", async () => {
    const { instance, channelId } = await setup("summary");
    await send(instance, GIFT, gift(channelId, "7971", { total: 1 }));
    await send(instance, GIFT, gift(channelId, "7972", { total: 5 }));
    const log = await (await call(instance, "GET", `/events?type=${GIFT}&limit=10`)).json() as
      { events: Array<{ summary: string }> };
    expect(log.events.map((item) => item.summary).sort()).toEqual(["1 Sub", "5 Subs"]);
  });
});
