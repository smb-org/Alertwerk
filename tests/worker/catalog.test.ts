import { describe, expect, it } from "vitest";
import { eventPlaceholderNames, parseEvent, parsePersistedEvent, readEventField } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { evaluate, type EvalEnv } from "../../src/rules";
import { EVENT_FIELDS, ALERT_ONLY_PLACEHOLDERS, PLACEHOLDERS_BY_EVENT, fieldForCondition, fieldsForEvent, uncoveredLeaves } from "../../src/shared/catalog";
import { EVENT_TYPES, ruleEventTypeFor, type EventType, type Rule, type RuleEventType } from "../../src/shared/types";

interface EventFixture { event_type: EventType; version: string; event: Record<string, unknown> }
const fixtures = import.meta.glob("../fixtures/eventsub/*.json", { eager: true, import: "default" }) as
  Record<string, EventFixture>;

const expectedOperators = {
  id: ["eq", "neq", "in", "nin", "in_list", "not_in_list"],
  text: ["eq", "neq", "contains", "in", "nin"],
  int: ["eq", "neq", "gte", "lte", "between", "in", "nin"],
  enum: ["eq", "neq", "in", "nin"],
  bool: ["eq"],
  time: ["gte", "lte", "between"]
} as const;

const expectedFrequent: Partial<Record<EventType, string[]>> = {
  "channel.raid": ["twitch.viewers", "twitch.from_broadcaster_user_id"],
  "channel.follow": ["twitch.user_id"],
  "channel.subscribe": ["twitch.tier", "twitch.user_id", "twitch.is_gift"],
  "channel.subscription.gift": ["twitch.total", "twitch.tier", "twitch.user_id", "twitch.is_anonymous"],
  "channel.subscription.message": ["twitch.tier", "twitch.cumulative_months", "twitch.streak_months",
    "twitch.message.text", "twitch.user_id"],
  "channel.cheer": ["twitch.bits", "twitch.message", "twitch.is_anonymous", "twitch.user_id"],
  "channel.bits.use": ["twitch.bits", "twitch.type", "twitch.message.text", "twitch.custom_power_up.title", "twitch.user_id"],
  "channel.channel_points_custom_reward_redemption.add": ["twitch.reward.title", "twitch.reward.cost",
    "twitch.user_input", "twitch.user_id"],
  "channel.shoutout.create": ["twitch.to_broadcaster_user_id", "twitch.viewer_count"],
  "channel.shoutout.receive": ["twitch.from_broadcaster_user_id", "twitch.viewer_count"],
  "channel.hype_train.begin": ["twitch.level", "twitch.total", "twitch.type", "twitch.is_shared_train",
    "twitch.progress", "twitch.goal"],
  "channel.hype_train.progress": ["twitch.level", "twitch.total", "twitch.type", "twitch.is_shared_train",
    "twitch.progress", "twitch.goal"],
  "channel.hype_train.end": ["twitch.level", "twitch.total", "twitch.type", "twitch.is_shared_train"],
  "channel.chat.message": ["ctx.command", "twitch.message.text", "twitch.chatter_user_id"],
  "alertwerk.test": ["twitch.message"],
  "alertwerk.follow_wave": ["twitch.count"]
};

function leafPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => leafPaths(item, `${prefix}[*]`));
  if (typeof value === "object" && value !== null) return Object.entries(value)
    .flatMap(([key, nested]) => leafPaths(nested, prefix ? `${prefix}.${key}` : key));
  return prefix ? [prefix] : [];
}

function uncovered(type: EventType, path: string): boolean {
  const matches = (pattern: string): boolean => pattern.endsWith("*")
    ? path.startsWith(pattern.slice(0, -1))
    : path === pattern || path.startsWith(pattern + ".");
  return uncoveredLeaves.some((entry) => {
    if (!entry.path.startsWith(type + ".")) return false;
    const pattern = entry.path.slice(type.length + 1);
    const parts = pattern.split("/");
    if (parts.length > 1) {
      const first = parts[0]!;
      const dot = first.lastIndexOf(".");
      const prefix = first.slice(0, dot + 1);
      return [first.slice(dot + 1), ...parts.slice(1)].some((suffix) => matches(prefix + suffix));
    }
    return matches(pattern);
  });
}

function snapshotRule(type: EventType, field: string, op: "eq" | "gte", value: unknown): Rule {
  return { id: 1, event_type: ruleEventTypeFor(type) ?? (type as unknown as RuleEventType), position: 0, enabled: true, name: "Catalog fixture",
    conditions: { v: 1, all: [{ field, op, value }] }, text_override: null, cooldown_s: 0,
    cooldown_scope: "rule", priority: 0, is_fallback: false, include_gifts: false,
    always_actions: [{ type: "ignore", count_as: null }], choices: [], needs_remote: false,
    tts_user_text: null, updated_at: 0, revision: 1 };
}

describe("independent EventSub payload catalog", () => {
  it("parses a realistic versioned fixture for every event type", () => {
    expect(Object.keys(fixtures)).toHaveLength(EVENT_TYPES.length);
    const found = new Set<EventType>();
    for (const fixture of Object.values(fixtures)) {
      expect(EVENT_TYPES).toContain(fixture.event_type);
      expect(found.has(fixture.event_type)).toBe(false);
      found.add(fixture.event_type);
      expect(fixture.version).toMatch(/^\d+$/u);
      expect(parseEvent(fixture.event_type, fixture.version, fixture.event)).toMatchObject({ ok: true });
      expect(fieldsForEvent(fixture.event_type)).not.toHaveLength(0);
      expect(EVENT_FIELDS[fixture.event_type]).toBeDefined();
    }
    expect(found).toEqual(new Set(EVENT_TYPES));
  });

  it("resolves event, channel, amount, and documented numeric placeholders from the source event", () => {
    const raidEvent = fixtureFor("channel.raid");
    raidEvent.viewers = 7;
    raidEvent.to_broadcaster_user_name = "Alertwerk Channel";
    const raid = parseEvent("channel.raid", "1", raidEvent);
    expect(raid).toMatchObject({ ok: true });
    if (!raid.ok) return;
    expect(raid.event.placeholders).toMatchObject({ channel: "Alertwerk Channel", amount: 7,
      event: "raided mit 7 Zuschauern" });

    const gift = fixtureFor("channel.subscription.gift");
    gift.cumulative_total = 7;
    const parsedGift = parseEvent("channel.subscription.gift", "1", gift);
    expect(parsedGift).toMatchObject({ ok: true });
    if (parsedGift.ok) expect(parsedGift.event.placeholders.total_gifted).toBe(7);

    const resub = fixtureFor("channel.subscription.message");
    resub.streak_months = 4;
    const parsedResub = parseEvent("channel.subscription.message", "1", resub);
    expect(parsedResub).toMatchObject({ ok: true });
    if (parsedResub.ok) expect(parsedResub.event.placeholders.streak).toBe(4);

    const hype = fixtureFor("channel.hype_train.progress");
    hype.total = 1_200;
    hype.goal = 2_000;
    hype.progress = 200;
    const parsedHype = parseEvent("channel.hype_train.progress", "2", hype);
    expect(parsedHype).toMatchObject({ ok: true });
    if (parsedHype.ok) expect(parsedHype.event.placeholders).toMatchObject({
      total: 1_200, goal: 2_000, progress: 200
    });
  });

  it("maps every fixture leaf to a rule descriptor or an explicit uncovered reason", () => {
    for (const fixture of Object.values(fixtures)) {
      for (const leaf of leafPaths(fixture.event)) {
        expect(fieldForCondition(fixture.event_type, `twitch.${leaf}`) !== undefined ||
          uncovered(fixture.event_type, leaf), `${fixture.event_type}.${leaf}`).toBe(true);
      }
    }
  });

  it("pins payload variations that are easy to accidentally normalize away", () => {
    const fixturesByType = new Map(Object.values(fixtures).map((fixture) => [fixture.event_type, fixture.event]));
    expect(fixturesByType.get("channel.subscription.message")).toMatchObject({
      message: { text: "", emotes: [{ begin: 0, end: 5 }] }
    });
    const nullableResub = structuredClone(fixturesByType.get("channel.subscription.message")!);
    nullableResub.streak_months = null;
    (nullableResub.message as Record<string, unknown>).emotes = null;
    expect(parseEvent("channel.subscription.message", "1", nullableResub)).toMatchObject({ ok: true });
    expect(fixturesByType.get("channel.bits.use")).toMatchObject({
      message: { fragments: expect.arrayContaining([
        expect.objectContaining({ emote: expect.objectContaining({ format: ["static", "animated"] }) })
      ]) }
    });
    expect(fixturesByType.get("channel.channel_points_custom_reward_redemption.add")).toMatchObject({
      status: "unknown"
    });
    for (const type of ["channel.hype_train.begin", "channel.hype_train.progress", "channel.hype_train.end"] as const) {
      const event = fixturesByType.get(type)!;
      expect(event).not.toHaveProperty("all_time_high_total");
      expect(event).not.toHaveProperty("all_time_high_level");
    }
    for (const type of ["channel.hype_train.begin", "channel.hype_train.progress", "channel.hype_train.end"] as const) {
      expect(fixturesByType.get(type)).not.toHaveProperty("last_contribution");
    }
    expect(fixturesByType.get("channel.hype_train.begin")).toMatchObject({
      top_contributions: [{ type: "other" }]
    });
    expect(fixturesByType.get("channel.chat.message")).not.toHaveProperty("user_intro");
    expect(fixturesByType.get("channel.chat.message")).toMatchObject({ cheer: null, reply: null });
    expect(fixturesByType.get("channel.subscription.gift")).toMatchObject({
      is_anonymous: true, user_id: null, user_login: null, user_name: null
    });
    const anonymousCheer = structuredClone(fixturesByType.get("channel.cheer")!);
    anonymousCheer.is_anonymous = true;
    anonymousCheer.user_id = null;
    anonymousCheer.user_login = null;
    anonymousCheer.user_name = null;
    expect(parseEvent("channel.cheer", "1", anonymousCheer)).toMatchObject({ ok: true });
  });

  it("fails malformed known events when required actor or Hype Train fields are missing", () => {
    const cases: Array<[EventType, string]> = [
      ["channel.subscribe", "user_id"],
      ["channel.subscription.message", "user_id"],
      ["channel.subscription.message", "message.emotes"],
      ["channel.bits.use", "user_id"],
      ["channel.channel_points_custom_reward_redemption.add", "user_id"],
      ["channel.hype_train.begin", "goal"],
      ["channel.hype_train.begin", "progress"],
      ["channel.hype_train.begin", "type"],
      ["channel.hype_train.progress", "type"],
      ["channel.hype_train.end", "cooldown_ends_at"]
    ];
    for (const [type, field] of cases) {
      const fixture = Object.values(fixtures).find((candidate) => candidate.event_type === type)!;
      const event = structuredClone(fixture.event);
      const path = field.split(".");
      let parent = event;
      for (const key of path.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
      delete parent[path.at(-1)!];
      expect(parseEvent(type, fixture.version, event), `${type}.${field}`).toEqual({ ok: false, field });
    }
    const resub = structuredClone(Object.values(fixtures).find((fixture) =>
      fixture.event_type === "channel.subscription.message")!.event);
    (resub.message as Record<string, unknown>).emotes = 5;
    expect(parseEvent("channel.subscription.message", "1", resub)).toEqual({ ok: false, field: "message.emotes" });
  });

  it("requires non-anonymous cheer and gift actors while allowing nullable anonymous identities", () => {
    const cheer = structuredClone(Object.values(fixtures).find((fixture) => fixture.event_type === "channel.cheer")!.event);
    cheer.is_anonymous = false;
    delete cheer.user_id;
    expect(parseEvent("channel.cheer", "1", cheer)).toEqual({ ok: false, field: "user_id" });
    cheer.user_id = 41;
    expect(parseEvent("channel.cheer", "1", cheer)).toEqual({ ok: false, field: "user_id" });
    cheer.is_anonymous = true;
    cheer.user_id = null;
    expect(parseEvent("channel.cheer", "1", cheer)).toMatchObject({ ok: true });

    const gift = structuredClone(Object.values(fixtures).find((fixture) => fixture.event_type ===
      "channel.subscription.gift")!.event);
    gift.is_anonymous = false;
    delete gift.user_id;
    expect(parseEvent("channel.subscription.gift", "1", gift)).toEqual({ ok: false, field: "user_id" });
    gift.user_id = "gift-viewer";
    expect(parseEvent("channel.subscription.gift", "1", gift)).toMatchObject({ ok: true });
  });

  it("normalizes numeric timestamps only when reading legacy follow-wave rows", () => {
    const event = { count: 3, started_at: 1_800_000_000_000, ended_at: 1_800_000_060_000 };
    expect(parseEvent("alertwerk.follow_wave", "1", event)).toEqual({ ok: false, field: "started_at" });
    const persisted = parsePersistedEvent("alertwerk.follow_wave", "1", event);
    expect(persisted).toMatchObject({ ok: true, event: { raw: {
      started_at: "2027-01-15T08:00:00.000Z", ended_at: "2027-01-15T08:01:00.000Z"
    } } });
  });

  it("matches the spec operator set, visible labels, and frequent H fields", () => {
    for (const type of EVENT_TYPES) {
      const fields = fieldsForEvent(type);
      for (const descriptor of fields) {
        expect(descriptor.label.trim(), `${type}.${descriptor.field}`).not.toBe("");
        if (descriptor.field.startsWith("twitch.")) {
          expect(descriptor.operators).toEqual(expectedOperators[descriptor.type]);
        }
      }
      expect(fields.filter((field) => field.group === "Häufig").map((field) => field.field).sort())
        .toEqual([...(expectedFrequent[type] ?? [])].sort());
    }
  });

  it("exposes upgrade conditions only on channel.subscribe with their specified remote operators", () => {
    expect(fieldsForEvent("channel.subscribe").filter((field) => field.field.startsWith("ctx.upgrade") ||
      field.field === "ctx.previous_tier" || field.field === "ctx.duration_months")).toEqual([
      expect.objectContaining({ field: "ctx.upgrade", label: "Ist ein Upgrade", type: "bool", source: "remote",
        operators: ["eq"] }),
      expect.objectContaining({ field: "ctx.upgrade_kind", label: "Upgrade-Art", type: "enum", source: "remote",
        operators: ["eq", "in"], enumValues: ["tier", "prime", "gift"] }),
      expect.objectContaining({ field: "ctx.previous_tier", label: "Vorherige Stufe", type: "enum",
        source: "remote", operators: ["eq", "in"], enumValues: ["1000", "2000", "3000"] }),
      expect.objectContaining({ field: "ctx.duration_months", label: "Monate im Voraus", type: "int",
        source: "remote", operators: ["gte", "lte", "eq", "between"] })
    ]);
    expect(fieldsForEvent("channel.follow").some((field) => field.field.startsWith("ctx.upgrade"))).toBe(false);
    expect(fieldsForEvent("channel.follow").some((field) => field.field === "ctx.previous_tier" ||
      field.field === "ctx.duration_months")).toBe(false);
  });

  it("evaluates every non-stream rule event against one type-specific fixture field", () => {
    const ruleTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");
    for (const type of ruleTypes) {
      const fixture = Object.values(fixtures).find((item) => item.event_type === type)!;
      const parsed = parseEvent(type, fixture.version, fixture.event);
      if (!parsed.ok) throw new Error(`fixture_invalid:${type}:${parsed.field}`);
      const descriptor = fieldsForEvent(type).find((field) => field.field.startsWith("twitch.") &&
        (field.operators.includes("eq") || field.operators.includes("gte")) &&
        (() => {
          const value = readEventField(parsed.event, field.field);
          return value !== null && value !== undefined && !Array.isArray(value) && typeof value !== "object";
        })());
      if (!descriptor) throw new Error(`no_scalar_catalog_field:${type}`);
      const value = readEventField(parsed.event, descriptor.field);
      const op = descriptor.operators.includes("eq") ? "eq" : "gte";
      const rule = snapshotRule(type, descriptor.field, op, value);
      const env: EvalEnv = { now: 10_000, rulesFor: () => [rule], random: () => 0,
        snapshot: () => ({ blocked: false }), inBlocklist: () => false, nameHitsTerms: () => false,
        listContains: () => false, cooldownUntil: () => 0, remote: () => ({ state: "missing", fields: [] }) };
      expect(evaluate(parsed.event, env, { allowRemote: false, isTest: true })).toMatchObject({ kind: "match" });
    }
  });
});

  it("uses direction-aware shoutout phrases for the recipient and sender", () => {
    const created = parseEvent("channel.shoutout.create", "1", fixtureFor("channel.shoutout.create"));
    const received = parseEvent("channel.shoutout.receive", "1", fixtureFor("channel.shoutout.receive"));

    expect(created).toMatchObject({ ok: true, event: { phrase: "bekommt einen Shoutout" } });
    expect(received).toMatchObject({ ok: true, event: { phrase: "gibt dir einen Shoutout" } });
  });

  it("rejects invalid required enums while allowing the catalog's unknown redemption status", () => {
    const invalidBits = fixtureFor("channel.bits.use");
    invalidBits.type = "made_up_power_up";
    expect(parseEvent("channel.bits.use", "1", invalidBits)).toEqual({ ok: false, field: "type" });

    const unknownStatus = fixtureFor("channel.channel_points_custom_reward_redemption.add");
    unknownStatus.status = "unknown";
    expect(parseEvent("channel.channel_points_custom_reward_redemption.add", "1", unknownStatus))
      .toMatchObject({ ok: true });
  });

describe("placeholder list per event type", () => {
  const versions = Object.fromEntries(Object.values(fixtures).map((item) => [item.event_type, item.version])) as
    Record<EventType, string>;
  // Vom Ereignis nicht ableitbar: Die Kategorie des Raiders holt die Bühne erst beim Anzeigen (Get Channel).
  const filledOutsideParse: Partial<Record<EventType, string[]>> = { "channel.raid": ["category"] };
  // Was parseEvent füllt, ohne dass die Liste es nennt: `event` und `channel` gibt es immer, `ai` kommt von Claude.
  const always = ["event", "channel"];

  function liveFilled(type: EventType): string[] {
    // Beginnt die Nachricht mit `!`, füllt parseEvent `command` und `args` für jeden Typ mit Nachricht.
    const payload = fixtureFor(type, { message: "!hallo an alle" });
    // Ein erster Sub füllt `months`, ein Upgrade `previous_tier` und `upgrade_kind`; beides zugleich gibt es nicht.
    const payloads = type === "channel.subscribe" ? [payload,
      { ...payload, alertwerk_sub: { v: 1, previous_tier: "1000", kind: "tier", duration_months: 6 } }] : [payload];
    return [...new Set(payloads.flatMap((item) => {
      const parsed = parseEvent(type, versions[type], item);
      if (!parsed.ok) throw new Error(`fixture invalid: ${type}`);
      return Object.entries(parsed.event.placeholders)
        .filter(([key, value]) => value !== "" && value !== null && !always.includes(key)).map(([key]) => key);
    }))];
  }

  it.each(EVENT_TYPES)("names exactly what %s fills live", (type) => {
    const expected = [...liveFilled(type), ...(filledOutsideParse[type] ?? [])].sort();
    expect([...PLACEHOLDERS_BY_EVENT[type]].sort()).toEqual(expected);
  });

  it("offers actions only what they fill live, so not the raid category of an alert", () => {
    expect(PLACEHOLDERS_BY_EVENT["channel.raid"]).toContain("category");
    expect(eventPlaceholderNames("channel.raid")).not.toContain("category");
    for (const type of EVENT_TYPES) {
      expect(eventPlaceholderNames(type)).toEqual(PLACEHOLDERS_BY_EVENT[type].filter((name) => !ALERT_ONLY_PLACEHOLDERS.includes(name)));
    }
  });
});
