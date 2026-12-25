// Werte für das Testpult: je Ereignistyp die Felder, die der Server beim Test überschreibt (Vorgaben aus den Fixtures).
export type TestField =
  | { path: string; label: string; kind: "text"; hint: string }
  | { path: string; label: string; kind: "number"; value: number; min: number; max: number; step: number }
  | { path: string; label: string; kind: "choice"; options: ReadonlyArray<readonly [string, string]> };

const name = (path = "user_name", hint = "Fixture Viewer", label = "Name"): TestField => ({ path, label, kind: "text", hint });
const amount = (path: string, label: string, value: number, min: number, max: number, step = 1): TestField =>
  ({ path, label, kind: "number", value, min, max, step });
const message = (path = "message.text"): TestField => ({ path, label: "Nachricht", kind: "text", hint: "Fixture message" });
const tier: TestField = { path: "tier", label: "Stufe", kind: "choice",
  options: [["1000", "Stufe 1"], ["2000", "Stufe 2"], ["3000", "Stufe 3"]] };
const level = [amount("level", "Stufe", 2, 1, 10)];
const raider = name("from_broadcaster_user_name", "Fixture Raider");

export const testFields: Record<string, TestField[]> = {
  "channel.raid": [raider, amount("viewers", "Zuschauer", 5, 1, 500)],
  "channel.follow": [name()],
  "channel.subscribe": [name(), tier],
  "channel.subscription.message": [name(), tier, amount("cumulative_months", "Monate", 6, 1, 60), message()],
  "channel.subscription.gift": [name(), tier, amount("total", "Anzahl Subs", 5, 1, 100)],
  "channel.cheer": [name(), amount("bits", "Bits", 100, 1, 5000), message("message")],
  "channel.bits.use": [name(), amount("bits", "Bits", 100, 1, 5000), message()],
  "channel.channel_points_custom_reward_redemption.add": [name(), name("reward.title", "Fixture Reward", "Belohnung"),
    amount("reward.cost", "Punkte", 100, 100, 10_000, 100), message("user_input")],
  "channel.shoutout.create": [name("to_broadcaster_user_name", "Fixture Guest"), amount("viewer_count", "Zuschauer", 4, 1, 500)],
  "channel.shoutout.receive": [raider, amount("viewer_count", "Zuschauer", 4, 1, 500)],
  "channel.hype_train.begin": level,
  "channel.hype_train.progress": level,
  "channel.hype_train.end": level,
  "channel.chat.message": [name("chatter_user_name"), message()],
  "alertwerk.follow_wave": [amount("count", "Follower", 11, 2, 200)],
  "alertwerk.test": [message("message")]
};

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
