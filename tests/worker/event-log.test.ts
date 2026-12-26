import { env } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runInDurableObject } from "cloudflare:test-internal";
import { afterEach, describe, expect, it } from "vitest";
import { parseEvent } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { addConditionValues, boundDecisionTrace, evaluate, type DecisionTrace, type EvalEnv } from "../../src/rules";
import { eventFilter, TIMELINE_BUCKETS, timelineQuery } from "../../src/channel/event-log";
import type { Rule } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { uniqueTwitchId } from "./test-ids";

const stubs = new Set<ChannelAlarmStub>();
afterEach(async () => cleanupWorkerTestEnvironment(stubs, new Set(), new Set()));

interface Stub {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  ingest(type: string, version: string, messageId: string, occurredAt: number, event: unknown,
    opts?: unknown): Promise<string>;
  insertFixtureEvents(options: { count: number; status: string; receivedAt: number }): Promise<{ seqs: number[] }>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  setStoredSceneForTest(messageId: string, scene: unknown): Promise<void>;
}

async function channel(): Promise<{ instance: Stub; channelId: string; stub: DurableObjectStub }> {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  stubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as Stub;
  await instance.activate(channelId);
  return { instance, channelId, stub: stub as unknown as DurableObjectStub };
}

async function call<T>(instance: Stub, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await instance.fetch(new Request(`https://channel.internal${path}`, {
    method, headers: { ...actorHeaders(), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

type ListItem = { seq: number; rule_id: number | null; rule_record_id: string | null; rule_revision: number | null };
type Detail = { event: ListItem; trace: DecisionTrace };

const raidRule = (name: string, viewers: number) => ({ event_type: "channel.raid", name, enabled: true, priority: 0,
  conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: viewers },
    { field: "twitch.from_broadcaster_user_id", op: "neq", value: "someone-else" }] },
  text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0 });

describe("Regelkennung am Ereignis", () => {
  it("speichert Kennung, Stand und Soll, auch bei erzwungener Regel und Wiederholung", async () => {
    const { instance, channelId } = await channel();
    const alerts = await call<{ alerts: Array<{ id: number }> }>(instance, "/alerts");
    for (const rule of (await call<{ rules: Rule[] }>(instance, "/rules")).rules.filter((item) =>
      item.event_type === "channel.raid" && !item.is_fallback)) {
      await call(instance, `/rules/${rule.id}`, "DELETE", { expected_revision: rule.revision, expected_record_id: rule.record_id });
    }
    const { id } = await call<{ id: number }>(instance, "/rules", "POST", { ...raidRule("Welle", 3),
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }] });
    const rule = (await call<{ rules: Rule[] }>(instance, "/rules")).rules.find((item) => item.id === id)!;
    const raid = fixtureFor("channel.raid", { broadcasterId: channelId, actorId: "test-raider" });
    raid.viewers = 7;
    await instance.ingest("channel.raid", "1", "identity", Date.now(), raid, { isTest: true });
    await instance.ingest("channel.raid", "1", "forced", Date.now(), raid, { isTest: true, forceRuleId: id });

    const ref = { rule_record_id: rule.record_id, rule_revision: rule.revision };
    const seqOf = async (messageId: string) => Number((await instance.eventByMessageIdForTest(messageId))!.seq);
    for (const messageId of ["identity", "forced"]) {
      expect((await call<Detail>(instance, `/events/${await seqOf(messageId)}`)).event, messageId).toMatchObject(ref);
    }
    const detail = await call<Detail>(instance, `/events/${await seqOf("identity")}`);
    expect(detail.trace.rules[0]).toMatchObject({ record_id: rule.record_id, revision: rule.revision });
    // Soll neben Ist; der Vergleichswert zu einer Nutzer-ID wird nicht noch einmal gespeichert.
    expect(detail.trace.rules[0]!.conditions).toEqual([
      { field: "twitch.viewers", op: "gte", result: "true", actual: 7, value: 3 },
      { field: "twitch.from_broadcaster_user_id", op: "neq", result: "true", actual: "test-raider" }
    ]);

    await instance.setStoredSceneForTest("identity", {});
    const replay = await call<{ seq: number }>(instance, `/events/${await seqOf("identity")}/replay`, "POST", {});
    const replayed = await call<Detail>(instance, `/events/${replay.seq}`);
    expect(replayed.event).toMatchObject(ref);
    expect(replayed.trace.rules).toEqual([]);
    const list = await call<{ events: ListItem[] }>(instance, "/events");
    expect(list.events.map((item) => item.rule_record_id)).toEqual([rule.record_id, rule.record_id, rule.record_id]);

    // Eine neue Regel darf die Nummer erben, nie die Kennung.
    await call(instance, `/rules/${id}`, "DELETE", { expected_revision: rule.revision, expected_record_id: rule.record_id });
    const next = await call<{ id: number }>(instance, "/rules", "POST", raidRule("Neu", 1));
    const successor = (await call<{ rules: Rule[] }>(instance, "/rules")).rules.find((item) => item.id === next.id)!;
    expect(successor.record_id).not.toBe(rule.record_id);
    expect((await call<Detail>(instance, `/events/${await seqOf("identity")}`)).event).toMatchObject(ref);
  });

  const base: Rule = { id: 1, record_id: "kennung", revision: 4, event_type: "channel.raid", position: 0, enabled: true,
    name: "Welle", conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    priority: 0, is_fallback: false, include_gifts: false, always_actions: [], choices: [], needs_remote: false,
    tts_user_text: null, updated_at: 0 };
  const environment = (rules: Rule[]): EvalEnv => ({ now: 1_000, rulesFor: () => rules, random: () => 0,
    snapshot: () => ({}), inBlocklist: () => false, nameHitsTerms: () => false, listContains: () => false,
    cooldownUntil: () => 0, remote: () => ({ state: "missing", fields: ["ctx.account_age_days"] }) });

  it("lässt Reihenfolge und Ergebnis der Auswertung unverändert", () => {
    const rules: Rule[] = [
      { ...base, id: 2, position: 1, record_id: "zweite", conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 1 }] } },
      { ...base, conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 100 }] } }
    ];
    const parsed = parseEvent("channel.raid", "1", { ...fixtureFor("channel.raid", { broadcasterId: "c" }), viewers: 5 });
    if (!parsed.ok) throw new Error("fixture");
    const decision = evaluate(parsed.event, environment(rules), { allowRemote: false, isTest: true });
    expect(decision.kind === "match" && decision.rule.id).toBe(2);
    expect(decision.trace.rules.map((entry) => [entry.record_id, entry.outcome, entry.conditions[0]!.value]))
      .toEqual([["kennung", "miss", 100], ["zweite", "matched", 1]]);
    expect(decision.trace.rules.every((entry) => entry.revision === 4)).toBe(true);
    expect(rules[0]!.conditions.all[0]!.value).toBe(1);
  });

  it("lässt Spureinträge ohne passende Bedingung ohne Soll, statt abzubrechen", () => {
    const rule: Rule = { ...base, conditions: { v: 1, all: [{ field: "twitch.viewers", op: "gte", value: 3 },
      { field: "twitch.from_broadcaster_user_id", op: "in_list", value: { list_id: 2 } }] } };
    const condition = (field: string, op: string) => ({ field, op, result: "true" as const, actual: null });
    const trace: DecisionTrace = { v: 1, checked_at: 0, blocked: false, rules: [
      { id: 1, name: "n", position: 0, outcome: "miss", conditions: [condition("twitch.viewers", "lte"),
        condition("twitch.from_broadcaster_user_id", "in_list"), condition("twitch.viewers", "gte")] },
      { id: 2, name: "defekt", position: 1, outcome: "miss", conditions: [condition("twitch.viewers", "gte")] }
    ] };
    addConditionValues(trace, [rule, { ...base, conditions: null as never }]);
    expect(trace.rules.flatMap((entry) => entry.conditions.map((item) => item.value)))
      .toEqual([undefined, { list_id: 2 }, undefined, undefined]);
  });

  it("kürzt Vergleichswerte vor Ist-Werten und hält die Grenze", () => {
    const long = Array.from({ length: 12 }, (_, index) => `${"x".repeat(200)}${index}`);
    const trace = boundDecisionTrace({ v: 1, checked_at: 0, blocked: false,
      rules: Array.from({ length: 12 }, (_, id) => ({ id, name: "n", position: id, record_id: "r", revision: 1,
        outcome: id === 11 ? "matched" as const : "miss" as const,
        conditions: [{ field: "twitch.message", op: "in", result: "false" as const, actual: "a", value: long }] })) });
    expect(new TextEncoder().encode(JSON.stringify(trace)).byteLength).toBeLessThanOrEqual(8_192);
    const kept = trace.rules.at(-1)!;
    expect(kept).toMatchObject({ outcome: "matched", record_id: "r" });
    expect((kept.conditions[0]!.value as string[]).at(-1)).toBe("…");
    expect(trace.rules[0]!.conditions[0]).toMatchObject({ actual: "a" });
    expect(trace.rules[0]!.conditions[0]).not.toHaveProperty("value");
    expect(boundDecisionTrace(structuredClone(trace))).toEqual(trace);
  });
});

describe("Zeitleiste", () => {
  type Timeline = { from: number; to: number; buckets: Array<{ from: number; to: number; count: number }> };

  it("zählt in festen Abschnitten mit denselben Filtern wie die Liste", async () => {
    const { instance, channelId } = await channel();
    await instance.insertFixtureEvents({ count: 3, status: "done", receivedAt: 1_000 });
    await instance.insertFixtureEvents({ count: 2, status: "failed", receivedAt: 5_799 });
    await instance.insertFixtureEvents({ count: 1, status: "done", receivedAt: 90_000 });
    await instance.ingest("channel.follow", "2", "real-follow", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer" }));

    const timeline = await call<Timeline>(instance, "/events/timeline?from=1000&to=5799");
    expect(timeline.buckets).toHaveLength(TIMELINE_BUCKETS);
    expect(timeline.buckets[0]).toEqual({ from: 1_000, to: 1_099, count: 3 });
    expect(timeline.buckets.at(-1)).toEqual({ from: 5_700, to: 5_799, count: 2 });
    expect(timeline.buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(5);
    expect(Object.keys(timeline)).toEqual(["from", "to", "stored_from", "buckets"]);

    for (const query of ["status=failed", "type=alertwerk.test&test=real", "test=test", "user=viewer", ""]) {
      const all = await call<Timeline>(instance, `/events/timeline?${query}`);
      const list = await call<{ events: unknown[] }>(instance, `/events?limit=100&${query}`);
      expect(all.buckets.reduce((sum, bucket) => sum + bucket.count, 0), query).toBe(list.events.length);
    }
    // Jeder Abschnitt liefert über die Liste genau seine Zahl, auch bei krummen Grenzen.
    const odd = await call<Timeline>(instance, "/events/timeline?from=999&to=90000");
    for (const bucket of odd.buckets.filter((item) => item.count > 0)) {
      const list = await call<{ events: unknown[] }>(instance, `/events?limit=100&from=${bucket.from}&to=${bucket.to}`);
      expect(list.events).toHaveLength(bucket.count);
    }

    for (const query of ["before=1", "limit=5", "from=5&to=1", "status=unknown"]) {
      const response = await instance.fetch(new Request(`https://channel.internal/events/timeline?${query}`));
      expect(response.status, query).toBe(400);
    }
  });

  it("beginnt beim ältesten gespeicherten Ereignis, sobald das Log voll ist", async () => {
    const { instance } = await channel();
    await instance.insertFixtureEvents({ count: 20, status: "done", receivedAt: 1_000 });
    await instance.insertFixtureEvents({ count: 500, status: "done", receivedAt: 5_000 });
    type Stored = Timeline & { stored_from: number | null };

    const clipped = await call<Stored>(instance, "/events/timeline?from=0&to=9999&status=done");
    expect(clipped).toMatchObject({ from: 5_000, stored_from: 5_000 });
    expect(clipped.buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(500);
    expect(await call<Stored>(instance, "/events/timeline?from=6000&to=9999")).toMatchObject({ from: 6_000, stored_from: null });
    expect(await call<Stored>(instance, "/events/timeline?from=0&to=4999")).toEqual({ from: 0, to: 4_999,
      stored_from: 5_000, buckets: [] });
  });

  it("liest den Zeitraum über den Index auf received_at", async () => {
    const { stub } = await channel();
    await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
      const filter = eventFilter(new URLSearchParams("from=1&to=2"))!;
      const query = timelineQuery(filter, 1, 2);
      const plan = state.storage.sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query.sql}`, ...query.values)
        .toArray().map((row) => row.detail);
      expect(plan.join("\n")).toContain("SEARCH event USING INDEX event_recent (received_at>? AND received_at<?)");
    });
  });
});
