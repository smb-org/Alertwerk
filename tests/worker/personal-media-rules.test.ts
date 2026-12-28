import { afterEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { validateRuleReferences, type ReferenceLookup } from "../../src/channel/changes/lookup";
import { parseEvent } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { boundDecisionTrace, evaluate, matchesCondition, type EvalEnv } from "../../src/rules";
import type { EventType, Rule, RuleCondition, RuleEventType } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { uniqueTwitchId } from "./test-ids";

const SUB = "channel.subscribe";
const GIFT = "channel.subscription.gift";

const person = (userId: string, mediaIds: number[] = [12, 15]) =>
  ({ user_id: userId, login: `person_${userId}`, display_name: `Person_${userId}`, media_ids: mediaIds });
const table = (...people: unknown[]): RuleCondition =>
  ({ field: "twitch.user_id", op: "personal_media", value: { people } });

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 1, event_type: "alertwerk.sub", position: 0, enabled: true, name: "Sub",
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    priority: 0, is_fallback: false, include_gifts: false, always_actions: [{ type: "ignore", count_as: null }],
    choices: [], needs_remote: false, tts_user_text: null, updated_at: 0, revision: 1, ...overrides
  };
}

const personal = (all: RuleCondition[] = [table(person("1001"))], overrides: Partial<Rule> = {}) =>
  rule({ name: "Persönlich", conditions: { v: 1, all }, ...overrides });
const general = (overrides: Partial<Rule> = {}) => rule({ id: 2, position: 1, name: "Allgemein", ...overrides });

function evalEnv(rules: Rule[], patch: Partial<EvalEnv> = {}): EvalEnv {
  return {
    now: 1_000, rulesFor: () => rules, random: () => 0.5, snapshot: () => ({ blocked: false }),
    inBlocklist: () => false, nameHitsTerms: () => false, listContains: () => false, cooldownUntil: () => 0,
    remote: () => ({ state: "missing", fields: [] }), ...patch
  };
}

function parsed(type: EventType, patch: Record<string, unknown> = {}) {
  const result = parseEvent(type, "1", { ...fixtureFor(type), ...patch });
  if (!result.ok) throw new Error(`fixture_invalid:${type}:${result.field}`);
  return result.event;
}

const run = (rules: Rule[], userId = "1001", patch: Partial<EvalEnv> = {}) =>
  evaluate(parsed(SUB, { user_id: userId }), evalEnv(rules, patch), { allowRemote: false, isTest: false });

describe("evaluate mit Personentabelle", () => {
  it("trifft die Person der Tabelle und trägt ihre Zeile in den Plan", () => {
    const rules = [personal([table(person("1002", [3]), person("1001"))]), general()];
    expect(run(rules)).toMatchObject({ kind: "match", rule: { id: 1 } });
    expect((run(rules) as { plan: { personal_media?: unknown } }).plan.personal_media)
      .toEqual({ user_id: "1001", media_ids: [12, 15] });
  });

  it("lässt für alle anderen die nächste Regel greifen, ohne personal_media", () => {
    const decision = run([personal(), general()], "1002");
    expect(decision).toMatchObject({ kind: "match", rule: { id: 2 } });
    expect((decision as { plan: object }).plan).not.toHaveProperty("personal_media");
    expect(decision.trace.rules[0]).toMatchObject({ outcome: "miss",
      conditions: [{ field: "twitch.user_id", op: "personal_media", result: "false" }] });
  });

  it("trifft bei Resubs", () => {
    const event = parsed("channel.subscription.message", { user_id: "1001" });
    expect(evaluate(event, evalEnv([personal()]), { allowRemote: false, isTest: false }))
      .toMatchObject({ kind: "match", plan: { personal_media: { user_id: "1001" } } });
  });

  it.each([null, "1001"])("trifft ein anonymes Geschenk nie (user_id %s)", (userId) => {
    const event = parsed(GIFT, { user_id: userId, is_anonymous: true });
    const condition = table(person("1001"));
    expect(matchesCondition(condition, event, { blocked: false }, evalEnv([]))).toBe(false);
    expect(evaluate(event, evalEnv([personal([condition], { include_gifts: true })]),
      { allowRemote: false, isTest: false })).toMatchObject({ kind: "silent" });
  });

  it("greift auch für gesperrte Personen", () => {
    expect(run([personal(), general()], "1001", { inBlocklist: () => true }))
      .toMatchObject({ kind: "match", rule: { id: 1 }, blocked: true, plan: { personal_media: { user_id: "1001" } } });
  });

  it("verlangt weitere Bedingungen zusätzlich", () => {
    const rules = (tier: string) => [personal([table(person("1001")),
      { field: "twitch.tier", op: "eq", value: tier }]), general()];
    expect(run(rules("1000"))).toMatchObject({ rule: { id: 1 } });
    expect(run(rules("3000"))).toMatchObject({ rule: { id: 2 } });
  });

  it("endet in der Pause mit cooldown und prüft die nächste Regel nicht", () => {
    const decision = run([personal(undefined, { cooldown_s: 60 }), general()], "1001", { cooldownUntil: () => 2_000 });
    expect(decision).toMatchObject({ kind: "cooldown", rule: { id: 1 } });
    expect(decision.trace.rules).toHaveLength(1);
  });

  it("berührt die Pause nicht für Personen außerhalb der Tabelle", () => {
    const asked: number[] = [];
    const decision = run([personal(undefined, { cooldown_s: 60 }), general()], "1002",
      { cooldownUntil: (ruleId) => { asked.push(ruleId); return 2_000; } });
    expect(decision).toMatchObject({ kind: "match", rule: { id: 2 } });
    expect(decision).not.toHaveProperty("cooldownWrite");
    expect(asked).toEqual([]);
  });

  it("gibt jeder Variante die Zeile der Person mit", () => {
    const choices = [{ weight_pct: 50, actions: [{ type: "alert" as const, alert_id: 1 }] },
      { weight_pct: 50, actions: [{ type: "topfi" as const, fallback_alert_id: 1 }] }];
    for (const forceChoice of [0, 1]) {
      expect(evaluate(parsed(SUB, { user_id: "1001" }), evalEnv([personal(undefined, { choices })]),
        { allowRemote: false, isTest: false, forceChoice }))
        .toMatchObject({ plan: { choice_index: forceChoice, personal_media: { user_id: "1001", media_ids: [12, 15] } } });
    }
  });

  it("trifft bei einer Zeile ohne Videos und trägt die leere Liste", () => {
    expect(run([personal([table(person("1001", []))])]))
      .toMatchObject({ kind: "match", plan: { personal_media: { user_id: "1001", media_ids: [] } } });
  });

  it("nennt in der Spur Feld und Operator, aber weder Tabelle noch fremde IDs", () => {
    const people = Array.from({ length: 100 }, (_, index) => person(String(2000 + index), [31]));
    for (const userId of ["2000", "1002"]) {
      const decision = run([personal([table(...people)]), general()], userId);
      for (const trace of [decision.trace, boundDecisionTrace(structuredClone(decision.trace))]) {
        expect(trace.rules[0]!.conditions[0]).toMatchObject({ field: "twitch.user_id", op: "personal_media" });
        expect(trace.rules[0]!.conditions[0]).not.toHaveProperty("value");
        const text = JSON.stringify(trace);
        for (const secret of ["people", "media_ids", "Person_", "person_", "2001", "2099"]) {
          expect(text).not.toContain(secret);
        }
      }
    }
  });

  it("trifft mit einem unbekannten Operator nie", () => {
    const unknown = { ...table(person("1001")), op: "personal_media_next" } as unknown as RuleCondition;
    expect(run([personal([unknown]), general()])).toMatchObject({ rule: { id: 2 } });
  });

  it("trägt bei erzwungener Regel nur die verlangte Person ein", () => {
    const force = (forcePersonId?: string) => evaluate(parsed(SUB, { user_id: "test-fixture" }),
      evalEnv([personal([table(person("1001"), person("1002", [7]))])]),
      { allowRemote: false, isTest: true, forceRuleId: 1, ...(forcePersonId ? { forcePersonId } : {}) });
    expect(force("1002")).toMatchObject({ plan: { personal_media: { user_id: "1002", media_ids: [7] } } });
    expect((force() as { plan: object }).plan).not.toHaveProperty("personal_media");
  });

  it("gibt einem anonymen Ereignis auch im erzwungenen Test keine Person", () => {
    const decision = evaluate(parsed(GIFT, { user_id: null, is_anonymous: true }),
      evalEnv([personal(undefined, { include_gifts: true })]),
      { allowRemote: false, isTest: true, forceRuleId: 1, forcePersonId: "1001" });
    expect(decision).toMatchObject({ kind: "match" });
    expect((decision as { plan: object }).plan).not.toHaveProperty("personal_media");
  });

  it("übergeht forcePersonId, wenn die Bedingungen geprüft werden", () => {
    expect(evaluate(parsed(SUB, { user_id: "1002" }), evalEnv([personal()]),
      { allowRemote: false, isTest: true, forceRuleId: 1, skipConditions: false, forcePersonId: "1001" }))
      .toMatchObject({ kind: "silent" });
  });
});

describe("verschenkte Subs", () => {
  const gift = (include: boolean) => evaluate(parsed(GIFT, { user_id: "1001", is_anonymous: false }),
    // Wie im Kanal: Eine Sub-Regel steht nur mit Haken in der Prüfliste der Geschenke.
    evalEnv([], { rulesFor: (type: RuleEventType) => type === GIFT && include
      ? [personal(undefined, { include_gifts: true })] : [] }), { allowRemote: false, isTest: false });

  it("greift mit Haken für die schenkende Person, ohne Haken gar nicht", () => {
    expect(gift(true)).toMatchObject({ kind: "match", plan: { personal_media: { user_id: "1001" } } });
    expect(gift(false)).toMatchObject({ kind: "silent", trace: { rules: [] } });
  });
});

describe("Verweise der Tabelle", () => {
  /** Prüft die Regel und zählt mit, welche Medien nachgeschlagen werden. */
  function check(kinds: Record<number, string>, ...people: unknown[]) {
    const asked: number[] = [];
    const lookup: ReferenceLookup = { alertExists: () => true, listExists: () => true, counterReserved: () => false,
      webhookExists: () => true, mediaKind: (id) => { asked.push(id); return kinds[id] ?? null; } };
    return { error: validateRuleReferences(lookup, { all: [table(...people)] }, [], []), asked };
  }

  it("schlägt jedes Video nur einmal nach", () => {
    const people = Array.from({ length: 100 }, (_, index) => person(String(2000 + index), [12, 15]));
    expect(check({ 12: "video", 15: "video", 16: "video" }, ...people, person("1001", [16, 12])))
      .toEqual({ error: null, asked: [12, 15, 16] });
  });

  it.each<[string, Record<number, string>, string]>([
    ["fehlt", {}, "media_reference"], ["keines ist", { 13: "image" }, "media_kind"]])(
    "nennt die erste Stelle für ein Video, das %s, und fragt danach nichts mehr", (_name, kinds, code) => {
      expect(check({ 12: "video", ...kinds }, person("1001", [12]), person("1002", [12, 13]), person("1003", [13, 14])))
        .toEqual({ error: { field: "conditions.all[0].value.people[1].media_ids[1]", code }, asked: [12, 13] });
    });

  it("schlägt eine ungültige ID nicht nach", () => {
    expect(check({ 12: "video" }, person("1001", [12, 0.5])))
      .toEqual({ error: { field: "conditions.all[0].value.people[0].media_ids[1]", code: "media_reference" }, asked: [12] });
  });
});

interface PersonalChannel extends ChannelAlarmStub {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    opts?: unknown): Promise<string>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  processPendingEvaluationsForTest(now?: number): Promise<void>;
  insertMediaForTest(kind: "video", name: string): Promise<number>;
  setFetchFixturesForTest(responses: Array<{ path?: string; body?: unknown }>): Promise<void>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
}

const stubs = new Set<PersonalChannel>();
afterEach(async () => {
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

async function setup(name: string) {
  const instance = env.CHANNEL.getByName(`personal-media-rules-${name}`) as unknown as PersonalChannel;
  stubs.add(instance);
  const channelId = uniqueTwitchId();
  await instance.activate(channelId);
  await instance.suppressAlarmsForTest(true);
  const videos = [await instance.insertMediaForTest("video", "a"), await instance.insertMediaForTest("video", "b")];
  return { instance, channelId, videos };
}

async function addRule(instance: PersonalChannel, conditions: RuleCondition[],
  patch: Record<string, unknown> = {}): Promise<number> {
  const response = await instance.fetch(new Request("https://channel.internal/rules", { method: "POST",
    headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({
      event_type: "alertwerk.sub", name: "Persönlich", enabled: true, priority: 0,
      conditions: { v: 1, all: conditions }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }],
      expected_revision: 0, ...patch }) }));
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json() as { id: number }).id;
}

const stored = async (instance: PersonalChannel, messageId: string) => {
  const row = (await instance.eventByMessageIdForTest(messageId))!;
  return { row, plan: JSON.parse(String(row.plan)) as Record<string, unknown> };
};

describe("gespeicherter Plan", () => {
  it("trägt bei einem Sub der eingetragenen Person Person und Videos", async () => {
    const { instance, channelId, videos } = await setup("direct");
    const ruleId = await addRule(instance, [table(person("1001", videos))]);
    const event = fixtureFor(SUB, { broadcasterId: channelId, actorId: "1001" });
    expect(await instance.ingest(SUB, "1", "fixture-personal-direct", Date.now(), event)).toBe("accepted");
    const { row, plan } = await stored(instance, "fixture-personal-direct");
    expect(row).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(plan.personal_media).toEqual({ user_id: "1001", media_ids: videos });
  });

  it("trägt sie auch nach einer wartenden Auswertung", async () => {
    const { instance, channelId, videos } = await setup("pending");
    const ruleId = await addRule(instance, [table(person("1001", videos)),
      { field: "ctx.account_age_days", op: "gte", value: 0 }]);
    const event = fixtureFor(SUB, { broadcasterId: channelId, actorId: "1001" });
    expect(await instance.ingest(SUB, "1", "fixture-personal-pending", Date.now(), event)).toBe("accepted");
    const waiting = await stored(instance, "fixture-personal-pending");
    expect(waiting.row).toMatchObject({ status: "pending_eval" });
    expect(waiting.plan).not.toHaveProperty("personal_media");

    await instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: "1001", created_at: "2020-01-01T00:00:00Z" }] } }]);
    await instance.processPendingEvaluationsForTest(Date.now());

    const { row, plan } = await stored(instance, "fixture-personal-pending");
    expect(row).toMatchObject({ status: "queued", rule_id: ruleId });
    expect(plan.personal_media).toEqual({ user_id: "1001", media_ids: videos });
  });
});
