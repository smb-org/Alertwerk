import { fixtureFor, fixtureValue } from "../../fixtures";
import { PLACEHOLDER_HINTS } from "../../shared/catalog";
import { GIFT_RECIPIENT_NAME_MAX, GIFT_RECIPIENT_PATH } from "../../shared/gift-recipient";
import type { EventType } from "../../shared/types";

// Werte für das Testpult: je Ereignistyp die Felder, die der Server beim Test überschreibt (Vorgaben aus den Fixtures).
export type TestField =
  | { path: string; label: string; kind: "text"; hint: string; maxLength?: number; only?: FieldLimit }
  | { path: string; label: string; kind: "number"; value: number; min: number; max: number; step: number }
  | { path: string; label: string; kind: "choice"; options: ReadonlyArray<readonly [string, string]> };

/** Das Feld wirkt nur, solange ein anderes diesen Wert hat; `note` sagt das im Fenster. */
export interface FieldLimit { path: string; value: number; note: string }

/** Hinweis und Zahl stehen in der Fixture, damit das Fenster zeigt, was der Test ohne eigene Werte sendet. */
type FieldOf = (sample: Record<string, unknown>) => TestField;

const text = (path: string, label: string): FieldOf => (sample) =>
  ({ path, label, kind: "text", hint: String(fixtureValue(sample, path)) });
const name = (path = "user_name"): FieldOf => text(path, "Name");
const amount = (path: string, label: string, min: number, max: number, step = 1): FieldOf => (sample) =>
  ({ path, label, kind: "number", value: Number(fixtureValue(sample, path)), min, max, step });
const message = (path = "message.text"): FieldOf => text(path, "Nachricht");
const recipient: FieldOf = (sample) => ({ ...text(GIFT_RECIPIENT_PATH, "Beschenkter")(sample) as Extract<TestField, { kind: "text" }>,
  maxLength: GIFT_RECIPIENT_NAME_MAX, only: { path: "total", value: 1, note: PLACEHOLDER_HINTS.recipient! } });
const tier: FieldOf = () => ({ path: "tier", label: "Stufe", kind: "choice",
  options: [["1000", "Stufe 1"], ["2000", "Stufe 2"], ["3000", "Stufe 3"]] });
const level = [amount("level", "Stufe", 1, 10)];
const raider = name("from_broadcaster_user_name");

const fieldsByType: Partial<Record<EventType, FieldOf[]>> = {
  "channel.raid": [raider, amount("viewers", "Zuschauer", 1, 500)],
  "channel.follow": [name()],
  "channel.subscribe": [name(), tier],
  "channel.subscription.message": [name(), tier, amount("cumulative_months", "Monate", 1, 60), message()],
  "channel.subscription.gift": [name(), tier, amount("total", "Anzahl Subs", 1, 100), recipient],
  "channel.cheer": [name(), amount("bits", "Bits", 1, 5000), message("message")],
  "channel.bits.use": [name(), amount("bits", "Bits", 1, 5000), message()],
  "channel.channel_points_custom_reward_redemption.add": [name(), text("reward.title", "Belohnung"),
    amount("reward.cost", "Punkte", 100, 10_000, 100), message("user_input")],
  "channel.shoutout.create": [name("to_broadcaster_user_name"), amount("viewer_count", "Zuschauer", 1, 500)],
  "channel.shoutout.receive": [raider, amount("viewer_count", "Zuschauer", 1, 500)],
  "channel.hype_train.begin": level,
  "channel.hype_train.progress": level,
  "channel.hype_train.end": level,
  "channel.chat.message": [name("chatter_user_name"), message()],
  "alertwerk.follow_wave": [amount("count", "Follower", 2, 200)],
  "alertwerk.test": [message("message")]
};

export const testFields: Record<string, TestField[]> = Object.fromEntries(Object.entries(fieldsByType)
  .map(([type, fields]) => [type, fields.map((field) => field(fixtureFor(type as EventType)))]));

/** Ohne brauchbare Vorgabe, etwa bei einer unfertigen Bedingung, gilt der Wert des Beispielereignisses. */
export const usablePreset = (preset: unknown): boolean =>
  preset !== undefined && preset !== null && preset !== "" && !Number.isNaN(preset);

/** Die Zahl zu einer Vorgabe; ohne brauchbare, etwa bei einer unfertigen Bedingung, die des Beispielereignisses. */
export function presetNumber(preset: unknown, fallback: number): number {
  return preset !== undefined && preset !== null && preset !== "" && Number.isFinite(Number(preset)) ? Number(preset) : fallback;
}

/** Nur Geändertes geht an den Server, alles andere bleibt bei den Fixtures. */
export function testBodyFields(type: string, values: Record<string, string>): Record<string, unknown> | undefined {
  const fields: Record<string, unknown> = {};
  for (const field of testFields[type] ?? []) {
    const value = values[field.path]?.trim();
    if (!value) continue;
    fields[field.path] = field.kind === "number" ? Number(value) : value;
    if (field.path === "message.text") fields["message.fragments"] = [{ type: "text", text: value }];
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}
