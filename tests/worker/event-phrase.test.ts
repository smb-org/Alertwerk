import { describe, expect, it } from "vitest";
import { sampleTextForTemplate } from "../../src/dashboard/editor/preview";
import { EXPECTED_VERSIONS, parseEvent, subscriptionUpgradeTestStamp } from "../../src/events";
import { fixtureFor } from "../../src/fixtures";
import { eventPhrase, guardedEventPhrase } from "../../src/shared/compose";
import { EVENT_TYPES, type EventType } from "../../src/shared/types";

/** Was die Editor-Vorschau als Beispiel zeigt, als Felder eines echten Ereignisses; dazu der erwartete Satz. */
const samples: Record<EventType, { fields: Record<string, unknown>; sentence: string }> = {
  "channel.raid": { fields: { viewers: 5 }, sentence: "raidet mit 5 Zuschauern" },
  "channel.follow": { fields: {}, sentence: "folgt jetzt" },
  "stream.online": { fields: {}, sentence: "" },
  "stream.offline": { fields: {}, sentence: "" },
  "channel.subscribe": { fields: { tier: "1000", is_gift: false }, sentence: "hat abonniert (Stufe 1)" },
  "channel.subscription.gift": { fields: { total: 1 }, sentence: "verschenkt einen Sub" },
  "channel.subscription.message": { fields: { cumulative_months: 6 }, sentence: "ist seit 6 Monaten dabei" },
  "channel.cheer": { fields: { bits: 100 }, sentence: "schenkt 100 Bits" },
  "channel.bits.use": { fields: { bits: 100, type: "power_up" }, sentence: "nutzt Bits für ein Power-up" },
  "channel.channel_points_custom_reward_redemption.add": {
    fields: { reward: { id: "reward", title: "Hydrate", prompt: "", cost: 100 } }, sentence: "löst Hydrate ein" },
  "channel.shoutout.create": { fields: {}, sentence: "bekommt einen Shoutout" },
  "channel.shoutout.receive": { fields: {}, sentence: "gibt dir einen Shoutout" },
  "channel.hype_train.begin": { fields: { level: 2 }, sentence: "Hype Train gestartet" },
  "channel.hype_train.progress": { fields: { level: 2 }, sentence: "Hype Train Level 2" },
  "channel.hype_train.end": { fields: { level: 2 }, sentence: "Hype Train beendet bei Level 2" },
  "channel.chat.message": { fields: {}, sentence: "schreibt im Chat" },
  "alertwerk.test": { fields: {}, sentence: "testet Alertwerk" },
  "alertwerk.follow_wave": { fields: { count: 11 }, sentence: "11 neue Follower" }
};

function parsed(type: EventType, fields: Record<string, unknown>) {
  const event: Record<string, unknown> = { ...fixtureFor(type, { broadcasterId: "1", actorId: "2" }), ...fields };
  if (type === "channel.subscribe") event.alertwerk_sub = subscriptionUpgradeTestStamp({});
  const result = parseEvent(type, EXPECTED_VERSIONS[type], event);
  if (!result.ok) throw new Error(`parse_failed: ${type} ${result.field}`);
  return result.event;
}

describe("{event} in Vorschau und Stream", () => {
  it.each(EVENT_TYPES)("sagt bei %s dasselbe", (type) => {
    const { fields, sentence } = samples[type];
    expect(parsed(type, fields).placeholders.event).toBe(sentence);
    expect(sampleTextForTemplate("{event}", type)).toBe(sentence);
  });

  it.each<[EventType, Record<string, unknown>, string]>([
    ["channel.raid", { viewers: 1 }, "raidet mit 1 Zuschauer"],
    ["channel.subscription.gift", { total: 1 }, "verschenkt einen Sub"],
    ["channel.subscription.gift", { total: 5 }, "verschenkt 5 Subs"],
    ["channel.subscription.message", { cumulative_months: 1 }, "ist seit einem Monat dabei"],
    ["channel.cheer", { bits: 1 }, "schenkt 1 Bit"],
    ["channel.bits.use", { bits: 1, type: "cheer" }, "nutzt 1 Bit"],
    ["channel.bits.use", { bits: 100, type: "cheer" }, "nutzt 100 Bits"],
    ["channel.bits.use", { type: "custom_power_up" }, "nutzt Bits für ein Power-up"],
    ["alertwerk.follow_wave", { count: 1 }, "1 neuer Follower"],
    ["channel.subscription.message", { cumulative_months: 0 }, "hat erneut abonniert"],
    ["channel.chat.message", { message: { text: "Hallo", fragments: [] } }, "schreibt im Chat"],
    ["channel.chat.message", { message: { text: "!hallo an alle", fragments: [] } }, "schreibt !hallo"]
  ])("bildet bei %s %o den Satz", (type, fields, sentence) => {
    expect(parsed(type, fields).placeholders.event).toBe(sentence);
  });

  it.each<[EventType, string]>([
    ["channel.raid", "raidet"],
    ["channel.subscribe", "hat abonniert"],
    ["channel.subscription.gift", "verschenkt Subs"],
    ["channel.subscription.message", "hat erneut abonniert"],
    ["channel.cheer", "schenkt Bits"],
    ["channel.bits.use", "nutzt Bits"],
    ["channel.channel_points_custom_reward_redemption.add", "löst eine Belohnung ein"],
    ["channel.hype_train.progress", "Hype Train läuft"],
    ["channel.hype_train.end", "Hype Train beendet"],
    ["channel.chat.message", "schreibt im Chat"],
    ["alertwerk.follow_wave", "neue Follower"]
  ])("kommt bei %s ohne Werte aus", (type, sentence) => {
    expect(eventPhrase(type, {})).toBe(sentence);
    expect(eventPhrase(type, { amount: "", viewers: "", months: "", level: "", tier: "", reward: "", command: "",
      count: "", type: "" })).toBe(sentence);
  });

  it("setzt Platzhalter in Fremdtext nicht noch einmal ein", () => {
    expect(parsed("channel.chat.message", { message: { text: "!{message} geheim", fragments: [] } }).placeholders.event)
      .toBe("schreibt !{message}");
  });

  it.each([
    ["!<b>x\u200b\u0007", "schreibt !bx"],
    ["!<@123>", "schreibt !@123"],
    ["!<>", "schreibt im Chat"]
  ])("setzt den Befehl %j bereinigt ein", (command, sentence) => {
    expect(guardedEventPhrase("channel.chat.message", { command }, { blocked: false, blockTerms: [] })).toBe(sentence);
  });

  it("lässt den Befehl weg, wenn er nicht gezeigt werden darf", () => {
    const values = { command: "!böse" };
    expect(guardedEventPhrase("channel.chat.message", values, { blocked: false, blockTerms: [] })).toBe("schreibt !böse");
    expect(guardedEventPhrase("channel.chat.message", values, { blocked: true, blockTerms: [] })).toBe("schreibt im Chat");
    expect(guardedEventPhrase("channel.chat.message", values, { blocked: false, blockTerms: ["böse"] }))
      .toBe("schreibt im Chat");
    expect(guardedEventPhrase("channel.chat.message", { command: "!www.example.com" },
      { blocked: false, blockTerms: [] })).toBe("schreibt im Chat");
  });
});
