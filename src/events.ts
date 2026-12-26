import { EVENT_TYPES, type EventType } from "./shared/types";
import { ALERT_ONLY_PLACEHOLDERS, PLACEHOLDERS_BY_EVENT, fieldsForEvent } from "./shared/catalog";

export interface EventActor {
  id: string | null;
  login: string | null;
  name: string | null;
}

export type ChatBadgeRole = "vip" | "mod" | "sub";

export interface ParsedEvent {
  type: EventType;
  version: string;
  raw: Record<string, unknown>;
  actor: EventActor | null;
  phrase: string;
  placeholders: Record<string, string | number | null>;
  derived: Record<string, unknown>;
}

export type ParseEventResult = { ok: true; event: ParsedEvent } | { ok: false; field: string };

export interface SubUpgradeInfo {
  v: 1;
  upgrade: boolean;
  kind: "none" | "tier" | "prime" | "gift";
  previous_tier: "1000" | "2000" | "3000" | null;
  duration_months: number;
  duration_known?: boolean;
  known: boolean;
  notice: "none" | "matched" | "timeout";
  partial_conversion?: boolean;
  conversion_kind_pending?: boolean;
  /** Set when the viewer is known to have subscribed before, so this is not the first month. */
  prior_sub?: boolean;
}

type SubscriptionTier = "1000" | "2000" | "3000";

export function detectSubUpgrade(prev: { tier: SubscriptionTier; source: string; active: boolean } | null,
  tier: string, tableReady: boolean): SubUpgradeInfo {
  const previousRank = prev ? subscriptionTierRank(prev.tier) : 0;
  const currentRank = subscriptionTierRank(tier);
  const kind = prev?.active && prev.source === "prime" ? "prime"
    : prev?.active && prev.source === "gift" ? "gift"
      : prev?.active && currentRank > previousRank ? "tier" : "none";
  return {
    v: 1,
    upgrade: kind !== "none",
    kind,
    previous_tier: kind === "none" || !prev ? null : prev.tier,
    duration_months: 1,
    known: prev !== null || tableReady,
    notice: "none"
  };
}

export function applySubNotice(info: SubUpgradeInfo,
  notice: { kind: "sub" | "prime" | "gift"; is_prime: boolean; duration_months: number | null } | null): SubUpgradeInfo {
  if (!notice) {
    const updated = { ...info, duration_known: true, notice: "timeout" as const };
    delete updated.partial_conversion;
    delete updated.conversion_kind_pending;
    return updated;
  }
  let kind = info.kind;
  let previousTier = info.previous_tier;
  let known = info.known;
  if (notice.kind === "sub" && notice.is_prime) {
    kind = "none";
    previousTier = null;
  } else if (notice.kind === "prime") {
    kind = "prime";
    previousTier = "1000";
    known = true;
  } else if (notice.kind === "gift") {
    kind = "gift";
    known = true;
  }
  const updated: SubUpgradeInfo = {
    ...info,
    upgrade: kind !== "none",
    kind,
    previous_tier: previousTier,
    duration_months: Number.isSafeInteger(notice.duration_months) && (notice.duration_months as number) > 0
      ? notice.duration_months as number : info.duration_months,
    duration_known: info.duration_known === true ||
      (Number.isSafeInteger(notice.duration_months) && (notice.duration_months as number) > 0),
    known,
    notice: "matched"
  };
  delete updated.partial_conversion;
  delete updated.conversion_kind_pending;
  if (notice.kind === "sub" && !notice.is_prime) {
    if (kind === "none") updated.partial_conversion = true;
    else if (kind === "tier" && previousTier === "1000") updated.conversion_kind_pending = true;
  }
  return updated;
}

/** The stamp of a tested `channel.subscribe`, from the `ctx.` fields of the test; also used by the rule previews. */
export function subscriptionUpgradeTestStamp(fields: Record<string, unknown>): SubUpgradeInfo {
  const kindValue = fields["ctx.upgrade_kind"];
  // Without upgrade fields the test is a plain first sub, like most new subs on stream.
  const defaultKind = fields["ctx.upgrade"] === true || testTier(fields["ctx.previous_tier"]) ? "tier" : "none";
  let kind: SubUpgradeInfo["kind"] = kindValue === "tier" || kindValue === "prime" || kindValue === "gift" ||
      kindValue === "none" ? kindValue : defaultKind;
  const explicitUpgrade = typeof fields["ctx.upgrade"] === "boolean" ? fields["ctx.upgrade"] : null;
  const upgrade = explicitUpgrade ?? kind !== "none";
  if (!upgrade) kind = "none";
  else if (kind === "none") kind = "tier";
  const previousTier = upgrade
    ? Object.hasOwn(fields, "ctx.previous_tier")
      ? testTier(fields["ctx.previous_tier"])
      : "1000"
    : null;
  const durationValue = fields["ctx.duration_months"];
  const durationMonths = Number.isSafeInteger(durationValue) && (durationValue as number) > 0
    ? durationValue as number : 1;
  return { v: 1, upgrade, kind, previous_tier: previousTier, duration_months: durationMonths,
    known: true, notice: "matched" };
}

function testTier(value: unknown): SubscriptionTier | null {
  return value === "1000" || value === "2000" || value === "3000" ? value : null;
}

function subscriptionTierRank(tier: string): number {
  return tier === "1000" ? 1 : tier === "2000" ? 2 : tier === "3000" ? 3 : 0;
}

export const EXPECTED_VERSIONS: Record<EventType, string> = {
  "channel.raid": "1", "channel.follow": "2", "stream.online": "1", "stream.offline": "1",
  "channel.subscribe": "1", "channel.subscription.gift": "1", "channel.subscription.message": "1",
  "channel.cheer": "1", "channel.bits.use": "1",
  "channel.channel_points_custom_reward_redemption.add": "1", "channel.shoutout.create": "1",
  "channel.shoutout.receive": "1", "channel.hype_train.begin": "2", "channel.hype_train.progress": "2",
  "channel.hype_train.end": "2", "channel.chat.message": "1", "alertwerk.test": "1",
  "alertwerk.follow_wave": "1"
};

const REQUIRED_FIELDS: Partial<Record<EventType, string[]>> = {
  "channel.raid": ["from_broadcaster_user_id", "to_broadcaster_user_id", "viewers"],
  "channel.follow": ["broadcaster_user_id", "user_id", "followed_at"],
  "stream.online": ["broadcaster_user_id", "id", "type", "started_at"],
  "stream.offline": ["broadcaster_user_id"],
  "channel.subscribe": ["broadcaster_user_id", "user_id", "tier", "is_gift"],
  "channel.subscription.gift": ["broadcaster_user_id", "tier", "total", "is_anonymous"],
  "channel.subscription.message": ["broadcaster_user_id", "user_id", "tier", "message.text", "message.emotes",
    "cumulative_months", "streak_months", "duration_months"],
  "channel.cheer": ["broadcaster_user_id", "bits", "message", "is_anonymous"],
  "channel.bits.use": ["broadcaster_user_id", "user_id", "bits", "type", "message.text", "message.fragments"],
  "channel.channel_points_custom_reward_redemption.add": ["broadcaster_user_id", "id", "status", "redeemed_at",
    "user_id", "user_input", "reward.id", "reward.title", "reward.cost"],
  "channel.shoutout.create": ["broadcaster_user_id", "moderator_user_id", "to_broadcaster_user_id", "viewer_count",
    "started_at"],
  "channel.shoutout.receive": ["broadcaster_user_id", "from_broadcaster_user_id", "viewer_count", "started_at"],
  "channel.hype_train.begin": ["broadcaster_user_id", "id", "level", "total", "type", "progress", "goal", "expires_at",
    "started_at", "is_shared_train", "top_contributions"],
  "channel.hype_train.progress": ["broadcaster_user_id", "id", "level", "total", "type", "progress", "goal", "expires_at",
    "started_at", "is_shared_train", "top_contributions"],
  "channel.hype_train.end": ["broadcaster_user_id", "id", "level", "total", "type", "started_at", "ended_at",
    "cooldown_ends_at", "is_shared_train", "top_contributions"],
  "channel.chat.message": ["broadcaster_user_id", "chatter_user_id", "message_id", "message.text",
    "message.fragments", "badges", "message_type", "cheer", "reply"],
  "alertwerk.test": ["message", "is_test"],
  "alertwerk.follow_wave": ["count", "started_at", "ended_at"]
};

const PHRASES: Partial<Record<EventType, string>> = {
  "channel.raid": "raided mit {viewers} Zuschauern",
  "channel.follow": "folgt jetzt",
  "channel.subscribe": "hat abonniert",
  "channel.subscription.gift": "verschenkt {amount} Abos",
  "channel.subscription.message": "hat erneut abonniert",
  "channel.cheer": "cheert mit {amount} Bits",
  "channel.bits.use": "nutzt ein Power-up",
  "channel.channel_points_custom_reward_redemption.add": "löst {reward} ein",
  "channel.shoutout.create": "bekommt einen Shoutout",
  "channel.shoutout.receive": "gibt dir einen Shoutout",
  "channel.hype_train.begin": "startet einen Hype Train",
  "channel.hype_train.progress": "Hype Train erreicht Level {level}",
  "channel.hype_train.end": "beendet einen Hype Train",
  "channel.chat.message": "schreibt im Chat",
  "alertwerk.test": "testet Alertwerk",
  "alertwerk.follow_wave": "{count} neue Follower"
};

export function parseEvent(type: EventType, version: string, value: unknown): ParseEventResult {
  if (!EVENT_TYPES.includes(type) || version !== EXPECTED_VERSIONS[type]) {
    return { ok: false, field: "type" };
  }
  if (!isRecord(value)) return { ok: false, field: "event" };
  for (const path of REQUIRED_FIELDS[type] ?? []) {
    if (!hasPath(value, path)) return { ok: false, field: path };
    const fieldValue = readPath(value, path);
    if (path === "message.emotes" && fieldValue === null) continue;
    if (path === "streak_months" && fieldValue === null) continue;
    if (path === "message.emotes" || path === "message.fragments" || path === "badges" ||
        path === "top_contributions") {
      if (!Array.isArray(fieldValue)) return { ok: false, field: path };
      continue;
    }
    if (path === "last_contribution") {
      if (fieldValue !== null && !isRecord(fieldValue)) return { ok: false, field: path };
      continue;
    }
    if ((path === "cheer" || path === "reply") && fieldValue !== null && !isRecord(fieldValue)) {
      return { ok: false, field: path };
    }
    const descriptor = fieldsForEvent(type).find((field) => field.field === `twitch.${path}`);
    if (descriptor && !validRequiredValue(descriptor.type, fieldValue, descriptor.enumValues)) {
      return { ok: false, field: path };
    }
  }
  if (type === "channel.follow" && (typeof value.user_id !== "string" || typeof value.followed_at !== "string" ||
      !Number.isFinite(Date.parse(value.followed_at)))) return { ok: false, field: "user_id" };
  if ((type === "channel.cheer" || type === "channel.subscription.gift") && value.is_anonymous !== true &&
      typeof value.user_id !== "string") return { ok: false, field: "user_id" };
  if ((type === "channel.cheer" || type === "channel.subscription.gift") && value.is_anonymous === true &&
      value.user_id !== undefined && value.user_id !== null && typeof value.user_id !== "string") {
    return { ok: false, field: "user_id" };
  }
  if (type === "channel.chat.message" && (!isRecord(value.message) || !Array.isArray(value.message.fragments))) {
    return { ok: false, field: "message.fragments" };
  }
  if (type === "channel.bits.use" && (!isRecord(value.message) || !Array.isArray(value.message.fragments))) {
    return { ok: false, field: "message.fragments" };
  }
  if (type === "alertwerk.follow_wave" && [value.started_at, value.ended_at].some((item) =>
    typeof item !== "string" || !Number.isFinite(Date.parse(item)))) return { ok: false, field: "started_at" };
  const actor = getEventActor(type, value);
  const placeholders = eventPlaceholders(type, value, actor);
  const channelName = type === "channel.raid"
    ? text(value.to_broadcaster_user_name) ?? text(value.to_broadcaster_user_login)
    : text(value.broadcaster_user_name) ?? text(value.broadcaster_user_login) ??
      (type === "channel.shoutout.create"
        ? text(value.broadcaster_user_name) : "");
  placeholders.channel = channelName;
  const phrase = type === "channel.subscription.gift" && placeholders.amount === 1
    ? "verschenkt {amount} Abo" : PHRASES[type] ?? "";
  placeholders.event = phrase.replace(/\{([a-z_]+)\}/giu, (_match, key: string) => {
    const placeholder = placeholders[key.toLowerCase()];
    return placeholder === null || placeholder === undefined ? "" : String(placeholder);
  }).replace(/\s+/gu, " ").trim();
  const message = messageText(type, value);
  const commandMatch = typeof message === "string" ? message.match(/^\s*(![^\s]+)(?:\s+([\s\S]*))?$/u) : null;
  placeholders.command = commandMatch?.[1] ?? "";
  placeholders.args = commandMatch?.[2]?.trim() ?? "";
  return {
    ok: true,
    event: {
      type,
      version,
      raw: value,
      actor,
      phrase,
      placeholders,
      derived: {
        "ctx.message": message,
        "ctx.command": commandMatch?.[1] ?? null,
        "ctx.command_args": commandMatch?.[2]?.trim() ?? "",
        ...(type === "channel.subscribe" ? {
          "ctx.sub_kind": "new",
          "ctx.sub_months": 1,
          "ctx.sub_streak_months": null
        } : {}),
        ...(type === "channel.subscription.message" ? {
          "ctx.sub_kind": "renewal",
          "ctx.sub_months": numeric(value.cumulative_months),
          "ctx.sub_streak_months": numeric(value.streak_months)
        } : {})
      }
    }
  };
}

export function parsePersistedEvent(type: EventType, version: string, value: unknown): ParseEventResult {
  if (type !== "alertwerk.follow_wave" || !isRecord(value)) return parseEvent(type, version, value);
  const normalized = { ...value };
  for (const field of ["started_at", "ended_at"] as const) {
    const timestamp = normalized[field];
    if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)) continue;
    const date = new Date(timestamp);
    if (Number.isFinite(date.getTime())) normalized[field] = date.toISOString();
  }
  return parseEvent(type, version, normalized);
}

function hasPath(value: Record<string, unknown>, path: string): boolean {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (!isRecord(current) || !Object.hasOwn(current, key)) return false;
    current = current[key];
  }
  return true;
}

function readPath(value: Record<string, unknown>, path: string): unknown {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function validRequiredValue(type: string, value: unknown, enumValues?: string[]): boolean {
  if (type === "bool") return typeof value === "boolean";
  if (type === "int") return Number.isSafeInteger(value) && (value as number) >= 0;
  if (type === "time") return typeof value === "string" && Number.isFinite(Date.parse(value));
  if (type === "text") return typeof value === "string" && value.length <= 4_096;
  if (type === "enum") return typeof value === "string" && enumValues?.includes(value) === true;
  return typeof value === "string" && value.length > 0 && value.length <= 4_096;
}

export function getEventActor(type: EventType, event: Record<string, unknown>): EventActor | null {
  if (type === "stream.online" || type === "stream.offline" || type === "alertwerk.test" ||
      type === "alertwerk.follow_wave" || type.startsWith("channel.hype_train")) return null;
  const prefix = type === "channel.raid" ? "from_broadcaster_user" :
    type === "channel.shoutout.create" ? "to_broadcaster_user" :
      type === "channel.shoutout.receive" ? "from_broadcaster_user" :
        type === "channel.chat.message" ? "chatter_user" : "user";
  const id = event[`${prefix}_id`];
  const login = event[`${prefix}_login`];
  const name = event[`${prefix}_name`];
  if (typeof id !== "string" && typeof login !== "string" && typeof name !== "string") return null;
  return {
    id: typeof id === "string" ? id : null,
    login: typeof login === "string" ? login : null,
    name: typeof name === "string" ? name : null
  };
}

export function getChatBadgeRoles(event: Record<string, unknown>): ChatBadgeRole[] {
  if (!Array.isArray(event.badges)) return [];
  const roles = new Set<ChatBadgeRole>();
  for (const badge of event.badges) {
    if (!isRecord(badge) || typeof badge.set_id !== "string") continue;
    if (badge.set_id === "vip") roles.add("vip");
    if (badge.set_id === "moderator") roles.add("mod");
    if (badge.set_id === "lead_mod") roles.add("mod");
    if (badge.set_id === "subscriber" || badge.set_id === "founder") roles.add("sub");
  }
  return [...roles];
}

export function eventPlaceholders(type: EventType, event: Record<string, unknown>, actor = getEventActor(type, event)):
  Record<string, string | number | null> {
  const reward = isRecord(event.reward) ? event.reward : {};
  const message = isRecord(event.message) ? event.message : {};
  const tier = typeof event.tier === "string" ? Number.parseInt(event.tier, 10) / 1000 : Number.NaN;
  const sub = type === "channel.subscribe" && isRecord(event.alertwerk_sub) && event.alertwerk_sub.v === 1
    ? event.alertwerk_sub : null;
  const previousTier = typeof sub?.previous_tier === "string" && ["1000", "2000", "3000"].includes(sub.previous_tier)
    ? `Stufe ${subscriptionTierRank(sub.previous_tier)}` : "";
  const upgradeKinds: Record<string, string> = {
    tier: "Höhere Stufe", prime: "Prime zu bezahlt", gift: "Geschenk zu bezahlt"
  };
  return {
    name: actor?.name ?? actor?.login ?? "",
    viewers: numeric(event.viewers) ?? numeric(event.viewer_count),
    amount: numeric(event.total) ?? numeric(event.bits) ?? (type === "channel.raid" ? numeric(event.viewers) : null) ?? "",
    total_gifted: numeric(event.cumulative_total) ?? "",
    reward: text(reward.title) ?? "",
    cost: numeric(reward.cost) ?? "",
    message: messageText(type, event) ?? text(event.user_input) ?? text(message.text) ?? "",
    tier: Number.isFinite(tier) ? `Stufe ${tier}` : "",
    months: type === "channel.subscribe" ? newSubMonths(event, sub) : numeric(event.cumulative_months) ?? "",
    streak: numeric(event.streak_months) ?? "",
    total: numeric(event.total) ?? "",
    goal: numeric(event.goal) ?? "",
    progress: numeric(event.progress) ?? "",
    count: numeric(event.count) ?? "",
    category: text(event.category_name) ?? "",
    type: text(event.type) ?? "",
    level: numeric(event.level) ?? "",
    previous_tier: previousTier,
    upgrade_kind: typeof sub?.kind === "string" ? upgradeKinds[sub.kind] ?? "" : "",
    duration_months: type === "channel.subscription.message" ? positive(event.duration_months)
      : numeric(sub?.duration_months) ?? ""
  };
}

/**
 * Twitch sends no month count with `channel.subscribe`, but also sends it for upgrades and for viewers who come back.
 * A first sub is month 1; where that is known to be wrong, the placeholder stays empty instead of naming a wrong month.
 */
function newSubMonths(event: Record<string, unknown>, stamp: Record<string, unknown> | null): 1 | "" {
  const upgrade = stamp?.upgrade === true || stamp?.kind === "tier" || stamp?.kind === "prime" || stamp?.kind === "gift";
  return event.is_gift === true || upgrade || stamp?.prior_sub === true ? "" : 1;
}

/** Die Platzhalter für Aktionen (Chat, Discord, Webhook): ohne die, die nur Alerts füllen. */
export function eventPlaceholderNames(type: EventType): string[] {
  return PLACEHOLDERS_BY_EVENT[type].filter((name) => !ALERT_ONLY_PLACEHOLDERS.includes(name));
}

export function readEventField(event: ParsedEvent, field: string): unknown {
  if (field.startsWith("ctx.")) return event.derived[field] ?? null;
  if (!field.startsWith("twitch.")) return null;
  const segments = field.slice("twitch.".length).split(".");
  let current: unknown = event.raw;
  for (const segment of segments) {
    const array = segment.endsWith("[*]");
    const key = array ? segment.slice(0, -3) : segment;
    if (Array.isArray(current)) {
      current = current.map((item) => isRecord(item) ? item[key] : null);
    } else if (isRecord(current)) {
      current = current[key];
    } else return null;
    if (array && !Array.isArray(current)) return null;
  }
  return current;
}

export function messageText(type: EventType, event: Record<string, unknown>): string | null {
  if (type === "channel.cheer") return text(event.message);
  if (type === "channel.channel_points_custom_reward_redemption.add") return text(event.user_input);
  if (type === "channel.chat.message" || type === "channel.subscription.message" || type === "channel.bits.use") {
    const message = isRecord(event.message) ? event.message : null;
    return message ? text(message.text) : null;
  }
  return null;
}

function numeric(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function positive(value: unknown): number | "" { return typeof value === "number" && value > 0 ? value : ""; }
function text(value: unknown): string | null { return typeof value === "string" ? value : null; }
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
