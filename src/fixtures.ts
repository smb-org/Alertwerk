import { GIFT_RECIPIENT_NAME_MAX, GIFT_RECIPIENT_PATH, type GiftStamp } from "./shared/gift-recipient";
import { EVENT_TYPES, type EventType } from "./shared/types";

/** Die Namen und Texte aller Beispielereignisse, die einzige Quelle für Test, Regelvorschau und Dashboard. */
export const SAMPLE = {
  viewer: { login: "mara", name: "Mara" },
  raider: { login: "raider42", name: "Raider42" },
  /** Ein weiterer Kanal: Shoutout und gemeinsamer Hype Train. */
  guest: { login: "tom", name: "Tom" },
  channel: { login: "dein_kanal", name: "Dein Kanal" },
  reward: "Hydrate",
  category: "Just Chatting",
  message: "Hallo zusammen!",
  /** Für Bedingungen, die die Nachricht des Beispielereignisses ausschließen. */
  otherMessage: "Schönen Abend!",
  /** Nur für Vorschauen: Als Nachricht der Fixture träfe der Befehl beim Test echte Befehlsregeln. */
  command: "!hallo",
  args: "an alle"
} as const;

/** Der Stempel eines Test-Geschenks. Aus den Testwerten zählt nur der Name, geprüft und gekürzt. */
export function giftTestStamp(fields: Record<string, unknown> = {}): GiftStamp {
  const given = fields[GIFT_RECIPIENT_PATH];
  const own = typeof given === "string"
    ? Array.from(given.replace(/\s+/gu, " ").trim()).slice(0, GIFT_RECIPIENT_NAME_MAX).join("").trim() : "";
  return { v: 1, state: "matched",
    recipient: { id: "3", login: SAMPLE.guest.login, name: own || SAMPLE.guest.name } };
}

export interface FixtureOptions {
  broadcasterId?: string;
  actorId?: string;
  now?: string;
  message?: string;
}

export function fixtureFor(type: EventType, options: FixtureOptions = {}): Record<string, unknown> {
  if (!EVENT_TYPES.includes(type)) throw new TypeError("unknown_event_type");
  const broadcasterId = options.broadcasterId ?? "2";
  const actorId = options.actorId ?? "1";
  const now = options.now ?? "2026-01-02T12:00:00.000Z";
  const messageText = options.message ?? SAMPLE.message;
  const broadcaster = {
    broadcaster_user_id: broadcasterId,
    broadcaster_user_login: SAMPLE.channel.login,
    broadcaster_user_name: SAMPLE.channel.name
  };
  const actor = { user_id: actorId, user_login: SAMPLE.viewer.login, user_name: SAMPLE.viewer.name };
  const emptyMessage = { text: messageText, fragments: [{ type: "text", text: messageText }] };
  const hype = {
    ...broadcaster,
    id: "train-fixture",
    level: 2,
    total: 300,
    type: "regular",
    is_shared_train: false,
    started_at: now,
    top_contributions: [{ user_id: actorId, user_login: SAMPLE.viewer.login, user_name: SAMPLE.viewer.name,
      type: "bits", total: 100 }],
    shared_train_participants: [{ broadcaster_user_id: "3", broadcaster_user_login: SAMPLE.guest.login,
      broadcaster_user_name: SAMPLE.guest.name }]
  };

  switch (type) {
    case "channel.raid":
      return {
        ...broadcaster, to_broadcaster_user_id: broadcasterId, to_broadcaster_user_login: SAMPLE.channel.login,
        to_broadcaster_user_name: SAMPLE.channel.name, from_broadcaster_user_id: actorId,
        from_broadcaster_user_login: SAMPLE.raider.login, from_broadcaster_user_name: SAMPLE.raider.name, viewers: 5
      };
    case "channel.follow":
      return { ...broadcaster, ...actor, followed_at: now };
    case "stream.online":
      return { ...broadcaster, id: "stream-fixture", type: "live", started_at: now };
    case "stream.offline":
      return { ...broadcaster };
    case "channel.subscribe":
      return { ...broadcaster, ...actor, tier: "1000", is_gift: false };
    case "channel.subscription.gift":
      return { ...broadcaster, ...actor, tier: "1000", total: 1, cumulative_total: 10, is_anonymous: false,
        alertwerk_gift: giftTestStamp() };
    case "channel.subscription.message":
      return { ...broadcaster, ...actor, tier: "1000", cumulative_months: 6, streak_months: 3,
        duration_months: 1, message: { ...emptyMessage, emotes: [{ id: "emote-fixture", begin: 0, end: 4 }] } };
    case "channel.cheer":
      return { ...broadcaster, ...actor, bits: 100, message: messageText, is_anonymous: false };
    case "channel.bits.use":
      return {
        ...broadcaster, ...actor, bits: 100, type: "custom_power_up",
        message: { ...emptyMessage, fragments: [{ type: "text", text: messageText }] },
        power_up: { type: "message_effect", message_effect_id: "effect-fixture" },
        custom_power_up: { title: "Konfetti", reward_id: "reward-fixture" }
      };
    case "channel.channel_points_custom_reward_redemption.add":
      return { ...broadcaster, ...actor, id: "redemption-fixture", redeemed_at: now, status: "unfulfilled",
        user_input: messageText, reward: { id: "reward-fixture", title: SAMPLE.reward, prompt: "Trink einen Schluck", cost: 100 } };
    case "channel.shoutout.create":
      return { ...broadcaster, to_broadcaster_user_id: actorId, to_broadcaster_user_login: SAMPLE.guest.login,
        to_broadcaster_user_name: SAMPLE.guest.name, moderator_user_id: broadcasterId,
        moderator_user_login: SAMPLE.channel.login, moderator_user_name: SAMPLE.channel.name, viewer_count: 4,
        started_at: now, cooldown_ends_at: now, target_cooldown_ends_at: now };
    case "channel.shoutout.receive":
      return { ...broadcaster, from_broadcaster_user_id: actorId, from_broadcaster_user_login: SAMPLE.raider.login,
        from_broadcaster_user_name: SAMPLE.raider.name, viewer_count: 4, started_at: now };
    case "channel.hype_train.begin":
      return { ...hype, progress: 0, goal: 100, expires_at: now };
    case "channel.hype_train.progress":
      return { ...hype, progress: 75, goal: 100, expires_at: now };
    case "channel.hype_train.end":
      return { ...hype, ended_at: now, cooldown_ends_at: now };
    case "channel.chat.message":
      return {
        ...broadcaster, chatter_user_id: actorId, chatter_user_login: SAMPLE.viewer.login,
        chatter_user_name: SAMPLE.viewer.name, message_id: "chat-message-fixture", message_type: "text",
        message: { ...emptyMessage, emotes: [] }, badges: [{ set_id: "subscriber" }], cheer: { bits: null },
        reply: { parent_message_id: null }, channel_points_custom_reward_id: null, color: "#ffffff"
      };
    case "alertwerk.test":
      return { message: messageText, is_test: true };
    case "alertwerk.follow_wave":
      return { count: 11, started_at: now, ended_at: now };
  }
}

/** Der Wert eines Beispielereignisses an einem Pfad wie `reward.title`. */
export function fixtureValue(event: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown> | null | undefined)?.[key], event);
}

/** Fixture plus Testwerte: ein anonymes Ereignis hat keine Person, auch wenn ein Name in den Werten steht. */
export function testFixture(type: EventType, fields: Record<string, unknown> = {}, options: FixtureOptions = {}): Record<string, unknown> {
  const event = mergeFixtureFields(fixtureFor(type, options), fields);
  return event.is_anonymous === true ? { ...event, user_id: null, user_login: null, user_name: null } : event;
}

/** The fixture with the `twitch.` fields of a test set, also nested ones. */
export function mergeFixtureFields(base: Record<string, unknown>, fields: Record<string, unknown>): Record<string, unknown> {
  const merged = structuredClone(base);
  for (const [rawPath, value] of Object.entries(fields)) {
    const path = rawPath.startsWith("twitch.") ? rawPath.slice("twitch.".length) : rawPath;
    const segments = path.split(".");
    if (segments.some((segment) => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(segment) ||
        ["__proto__", "prototype", "constructor"].includes(segment))) continue;
    let target: Record<string, unknown> = merged;
    for (const segment of segments.slice(0, -1)) {
      const child = target[segment];
      if (typeof child !== "object" || child === null || Array.isArray(child)) target[segment] = {};
      target = target[segment] as Record<string, unknown>;
    }
    target[segments.at(-1)!] = value;
  }
  return merged;
}
