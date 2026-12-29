import { EVENT_TYPES, type ConditionOperator, type EventType, type FieldType,
  type RuleEventType, ruleEventTypeFor } from "./types";

export type FieldGroup = "Häufig" | "Alle Felder" | "Kontext";
export type FieldSource = "local" | "remote";

export interface FieldDescriptor {
  field: string;
  label: string;
  type: FieldType;
  operators: ConditionOperator[];
  group: FieldGroup;
  source: FieldSource;
  section?: string;
  enumValues?: string[];
}

const operatorsByType: Record<FieldType, ConditionOperator[]> = {
  id: ["eq", "neq", "in", "nin", "in_list", "not_in_list"],
  text: ["eq", "neq", "contains", "in", "nin"],
  int: ["eq", "neq", "gte", "lte", "between", "in", "nin"],
  enum: ["eq", "neq", "in", "nin"],
  bool: ["eq"],
  time: ["gte", "lte", "between"]
};

function field(fieldPath: string, label: string, type: FieldType, frequent = false, enumValues?: string[],
  section?: string): FieldDescriptor {
  return {
    field: `twitch.${fieldPath}`,
    label,
    type,
    operators: [...operatorsByType[type]],
    group: frequent ? "Häufig" : "Alle Felder",
    source: "local",
    ...(section ? { section } : {}),
    ...(enumValues ? { enumValues } : {})
  };
}

function context(fieldName: string, label: string, type: FieldType, source: FieldSource = "local",
  operators = operatorsByType[type], enumValues?: string[], group: FieldGroup = "Kontext"): FieldDescriptor {
  return {
    field: `ctx.${fieldName}`, label, type, operators: [...operators], group, source,
    ...(enumValues ? { enumValues } : {})
  };
}

const broadcaster = (name = "Kanal"): FieldDescriptor[] => [
  field("broadcaster_user_id", `${name} (Nutzer-ID)`, "id", false, undefined, "Kanal (konstant)"),
  field("broadcaster_user_login", `${name} (Login)`, "text", false, undefined, "Kanal (konstant)"),
  field("broadcaster_user_name", `${name} (Anzeigename)`, "text", false, undefined, "Kanal (konstant)")
];
const enumField = (path: string, label: string, values: string[], frequent = false) =>
  field(path, label, "enum", frequent, values);
const giftTier = ["1000", "2000", "3000"];
export const SUB_UPGRADE_CONTEXT_FIELDS = [
  "ctx.upgrade", "ctx.upgrade_kind", "ctx.previous_tier", "ctx.duration_months"
] as const;

export const CONTEXT_FIELDS: FieldDescriptor[] = [
  context("blocked", "Auf Sperrliste", "bool"),
  context("local_time", "Uhrzeit und Wochentag", "time", "local", ["between"]),
  context("is_live", "Nur wenn live", "bool", "local"),
  context("message", "Nachricht enthält", "text", "local", ["contains"]),
  context("command", "Befehl", "text", "local", operatorsByType.text, undefined, "Häufig"),
  context("command_args", "Befehlsargumente", "text"),
  context("first_sub", "Erster Sub", "bool"),
  context("upgrade", "Ist ein Upgrade", "bool", "remote"),
  context("upgrade_kind", "Upgrade-Art", "enum", "remote", ["eq", "in"], ["tier", "prime", "gift"]),
  context("previous_tier", "Vorherige Stufe", "enum", "remote", ["eq", "in"], ["1000", "2000", "3000"]),
  context("duration_months", "Monate im Voraus", "int", "remote", ["gte", "lte", "eq", "between"]),
  context("account_age_days", "Kontoalter in Tagen", "int", "remote", ["gte", "lte", "between", "eq"]),
  context("event_rate", "Events pro Minute", "int", "local", ["gte"]),
  context("combo", "Ereigniskombination", "int", "local", ["gte"]),
  context("raid_count", "Frühere Raids", "int"),
  context("role", "Rolle", "enum", "remote", ["in", "nin"], ["vip", "mod", "sub", "follower"]),
  context("category_id", "Kategorie (ID)", "enum", "remote", ["eq", "in"]),
  context("category_name", "Kategorie", "text", "remote", ["eq", "in", "contains"]),
  context("same_game", "Gleiches Spiel", "bool", "remote"),
  context("session_count", "Events in dieser Session", "int"),
  context("session_amount", "Summe in dieser Session", "int")
];

const SUB_RULE_CONTEXT_FIELDS: FieldDescriptor[] = [
  context("sub_kind", "Art", "enum", "local", ["eq", "neq", "in", "nin"], ["new", "renewal"]),
  context("sub_months", "Monate dabei", "int"),
  context("sub_streak_months", "Monate am Stück", "int")
];

export const EVENT_FIELDS: Record<EventType, FieldDescriptor[]> = {
  "channel.raid": [
    field("viewers", "Anzahl Raider", "int", true),
    field("from_broadcaster_user_id", "Raider (Nutzer)", "id", true),
    field("from_broadcaster_user_login", "Raider (Login)", "text"),
    field("from_broadcaster_user_name", "Raider (Anzeigename)", "text"),
    field("to_broadcaster_user_id", "Ziel-Kanal (Nutzer-ID)", "id", false, undefined, "Kanal (konstant)"),
    field("to_broadcaster_user_login", "Ziel-Kanal (Login)", "text", false, undefined, "Kanal (konstant)"),
    field("to_broadcaster_user_name", "Ziel-Kanal (Anzeigename)", "text", false, undefined, "Kanal (konstant)")
  ],
  "channel.follow": [
    field("user_id", "Follower (Nutzer)", "id", true), field("user_login", "Follower (Login)", "text"),
    field("user_name", "Follower (Anzeigename)", "text"), field("followed_at", "Follow-Zeitpunkt", "time"),
    ...broadcaster()
  ],
  "stream.online": [field("id", "Stream-ID", "text"), enumField("type", "Stream-Art", ["live"]),
    field("started_at", "Stream-Start", "time"), ...broadcaster()],
  "stream.offline": [...broadcaster()],
  "channel.subscribe": [
    enumField("tier", "Sub-Stufe", giftTier, true), field("user_id", "Abonnent (Nutzer)", "id", true),
    field("is_gift", "Ist ein Geschenk-Sub", "bool", true), field("user_login", "Abonnent (Login)", "text"),
    field("user_name", "Abonnent (Anzeigename)", "text"), ...broadcaster()
  ],
  "channel.subscription.gift": [
    field("total", "Gift-Anzahl", "int", true), enumField("tier", "Gift-Stufe", giftTier, true),
    field("user_id", "Verschenker (Nutzer)", "id", true), field("is_anonymous", "Anonym", "bool", true),
    field("cumulative_total", "Insgesamt verschenkt (Kanal)", "int"),
    field("user_login", "Verschenker (Login)", "text"), field("user_name", "Verschenker (Anzeigename)", "text"),
    ...broadcaster()
  ],
  "channel.subscription.message": [
    enumField("tier", "Sub-Stufe", giftTier, true), field("cumulative_months", "Monate insgesamt", "int", true),
    field("streak_months", "Streak (Monate in Folge)", "int", true), field("message.text", "Nachricht", "text", true),
    field("duration_months", "Gekaufte Monate", "int"), field("message.emotes[*].id", "Emote-ID", "text"),
    field("message.emotes[*].begin", "Emote-Anfang", "int"), field("message.emotes[*].end", "Emote-Ende", "int"),
    field("user_id", "Abonnent (Nutzer)", "id", true), field("user_login", "Abonnent (Login)", "text"),
    field("user_name", "Abonnent (Anzeigename)", "text"), ...broadcaster()
  ],
  "channel.cheer": [
    field("bits", "Anzahl Bits", "int", true), field("message", "Nachricht", "text", true),
    field("is_anonymous", "Anonym", "bool", true), field("user_id", "Cheerer (Nutzer)", "id", true),
    field("user_login", "Cheerer (Login)", "text"), field("user_name", "Cheerer (Anzeigename)", "text"),
    ...broadcaster()
  ],
  "channel.bits.use": [
    field("bits", "Anzahl Bits", "int", true), enumField("type", "Bits-Art", ["cheer", "power_up", "custom_power_up"], true),
    field("message.text", "Nachricht", "text", true), field("user_id", "Nutzer", "id", true),
    enumField("power_up.type", "Power-up-Art", ["message_effect", "celebration", "gigantify_an_emote"]),
    field("power_up.emote.id", "Power-up-Emote-ID", "text"), field("power_up.emote.name", "Power-up-Emote-Name", "text"),
    field("power_up.message_effect_id", "Nachrichteneffekt-ID", "text"), field("custom_power_up.title", "Eigenes Power-up", "text", true),
    field("custom_power_up.reward_id", "Belohnungs-ID", "text"),
    enumField("message.fragments[*].type", "Nachrichtenteil-Art", ["text", "cheermote", "emote"]),
    field("message.fragments[*].text", "Nachrichtenteil-Text", "text"),
    field("message.fragments[*].cheermote.prefix", "Cheermote-Präfix", "text"),
    field("message.fragments[*].cheermote.bits", "Cheermote-Bits", "int"),
    field("message.fragments[*].cheermote.tier", "Cheermote-Stufe", "int"),
    field("message.fragments[*].emote.id", "Emote-ID", "text"),
    field("message.fragments[*].emote.emote_set_id", "Emote-Set-ID", "text"),
    field("message.fragments[*].emote.owner_id", "Emote-Besitzer-ID", "text"),
    field("message.fragments[*].emote.format[*]", "Emote-Format", "enum", false, ["static", "animated"]),
    field("user_login", "Nutzer (Login)", "text"), field("user_name", "Nutzer (Anzeigename)", "text"), ...broadcaster()
  ],
  "channel.channel_points_custom_reward_redemption.add": [
    field("reward.title", "Belohnung", "text", true), field("reward.cost", "Kanalpunkte-Kosten", "int", true),
    field("user_input", "Eingabe des Zuschauers", "text", true), field("user_id", "Einlöser (Nutzer)", "id", true),
    field("reward.id", "Belohnungs-ID", "text"), field("reward.prompt", "Belohnungs-Beschreibung", "text"),
    enumField("status", "Status", ["unfulfilled", "fulfilled", "canceled", "unknown"]),
    field("id", "Einlösungs-ID", "text"), field("redeemed_at", "Einlösezeitpunkt", "time"),
    field("user_login", "Einlöser (Login)", "text"), field("user_name", "Einlöser (Anzeigename)", "text"), ...broadcaster()
  ],
  "channel.shoutout.create": [
    field("to_broadcaster_user_id", "Empfänger (Nutzer)", "id", true), field("viewer_count", "Zuschauer des eigenen Kanals", "int", true),
    field("to_broadcaster_user_login", "Empfänger (Login)", "text"), field("to_broadcaster_user_name", "Empfänger (Anzeigename)", "text"),
    field("moderator_user_id", "Auslösender Moderator (Nutzer)", "id"), field("moderator_user_login", "Auslösender Moderator (Login)", "text"),
    field("moderator_user_name", "Auslösender Moderator (Anzeigename)", "text"), field("started_at", "Start", "time"),
    field("cooldown_ends_at", "Cooldown-Ende", "time"), field("target_cooldown_ends_at", "Ziel-Cooldown-Ende", "time"),
    ...broadcaster()
  ],
  "channel.shoutout.receive": [
    field("from_broadcaster_user_id", "Absender (Nutzer)", "id", true), field("viewer_count", "Zuschauer des Absenders", "int", true),
    field("from_broadcaster_user_login", "Absender (Login)", "text"), field("from_broadcaster_user_name", "Absender (Anzeigename)", "text"),
    field("started_at", "Start", "time"), ...broadcaster()
  ],
  "channel.hype_train.begin": hypeFields("begin"),
  "channel.hype_train.progress": hypeFields("progress"),
  "channel.hype_train.end": hypeFields("end"),
  "channel.chat.message": [
    field("message.text", "Nachrichtentext", "text", true), field("chatter_user_id", "Chatter (Nutzer)", "id", true),
    field("chatter_user_login", "Chatter (Login)", "text"), field("chatter_user_name", "Chatter (Anzeigename)", "text"),
    enumField("message_type", "Nachrichtenart", ["text", "channel_points_highlighted", "channel_points_sub_only",
      "power_ups_message_effect", "power_ups_gigantified_emote"]), field("badges[*].set_id", "Abzeichen", "text"),
    field("cheer.bits", "Bits in der Nachricht", "int"), field("reply.parent_message_id", "Antwort auf Nachricht", "text"),
    field("channel_points_custom_reward_id", "Belohnungs-ID", "text"), field("color", "Namensfarbe", "text"),
    field("message_id", "Nachrichten-ID", "text"), enumField("message.fragments[*].type", "Nachrichtenteil-Art", ["text", "cheermote", "emote"]),
    field("message.fragments[*].text", "Nachrichtenteil", "text"), ...broadcaster()
  ],
  "alertwerk.test": [field("message", "Testtext", "text", true), field("is_test", "Testereignis", "bool")],
  "alertwerk.follow_wave": [field("count", "Anzahl ignorierter Follows", "int", true),
    field("started_at", "Beginn der Welle", "time"), field("ended_at", "Ende der Welle", "time")]
};

function hypeFields(phase: "begin" | "progress" | "end"): FieldDescriptor[] {
  const fields: FieldDescriptor[] = [
    field("level", "Hype-Train-Level", "int", true), field("total", "Gesamtpunkte", "int", true),
    enumField("type", "Hype-Train-Art", ["treasure", "golden_kappa", "mythic", "regular"], true),
    field("is_shared_train", "Geteilter Train", "bool", true), field("id", "Train-ID", "text"),
    field("started_at", "Start", "time"), field("top_contributions[*].user_id", "Top-Beitragender (Nutzer)", "id"),
    field("top_contributions[*].user_login", "Top-Beitragender (Login)", "text"),
    field("top_contributions[*].user_name", "Top-Beitragender (Name)", "text"),
    enumField("top_contributions[*].type", "Beitragsart", ["bits", "subscription", "other"]),
    field("top_contributions[*].total", "Beitragshöhe", "int"),
    field("last_contribution.user_id", "Letzter Beitrag (Nutzer)", "id"),
    field("last_contribution.user_login", "Letzter Beitrag (Login)", "text"),
    field("last_contribution.user_name", "Letzter Beitrag (Name)", "text"),
    enumField("last_contribution.type", "Letzte Beitragsart", ["bits", "subscription", "other"]),
    field("last_contribution.total", "Letzte Beitragshöhe", "int"),
    field("shared_train_participants[*].broadcaster_user_id", "Teilnehmender Kanal (Nutzer)", "id"),
    field("shared_train_participants[*].broadcaster_user_login", "Teilnehmender Kanal (Login)", "text"),
    field("shared_train_participants[*].broadcaster_user_name", "Teilnehmender Kanal (Name)", "text"),
    ...broadcaster()
  ];
  if (phase === "begin" || phase === "progress") fields.push(field("progress", "Fortschritt im Level", "int", true),
    field("goal", "Ziel des Levels", "int", true), field("expires_at", "Ablauf", "time"));
  if (phase === "end") fields.push(field("ended_at", "Ende", "time"), field("cooldown_ends_at", "Cooldown-Ende", "time"));
  return fields;
}

export const uncoveredLeaves: Array<{ path: string; reason: string }> = [
  { path: "channel.chat.message.source_*", reason: "Shared-Chat-Quellfelder werden nicht für Regeln verwendet." },
  { path: "channel.chat.message.cheer", reason: "Das nullable Cheer-Objekt wird nur über cheer.bits ausgewertet." },
  { path: "channel.chat.message.reply", reason: "Das nullable Reply-Objekt wird nur über parent_message_id ausgewertet." },
  { path: "channel.chat.message.reply.*", reason: "Nur parent_message_id ist für Regeln freigegeben." },
  { path: "channel.chat.message.badges[*].id/info", reason: "Badges werden ausschließlich über set_id ausgewertet." },
  { path: "channel.chat.message.message.fragments[*].cheermote/emote/mention", reason: "Der lesbare Nachrichtentext ist message.text." }
];

if (EVENT_TYPES.some((type) => !EVENT_FIELDS[type])) throw new Error("event_catalog_incomplete");

export function fieldsForEvent(eventType: EventType): FieldDescriptor[] {
  const actorless = eventType === "stream.online" || eventType === "stream.offline" ||
    eventType === "alertwerk.test" || eventType === "alertwerk.follow_wave" ||
    eventType.startsWith("channel.hype_train");
  const hasMessage = ["channel.chat.message", "channel.cheer", "channel.subscription.message", "channel.bits.use",
    "channel.channel_points_custom_reward_redemption.add"].includes(eventType);
  const contexts = CONTEXT_FIELDS.filter((descriptor) => {
    if (["ctx.upgrade", "ctx.upgrade_kind", "ctx.previous_tier", "ctx.duration_months"].includes(descriptor.field)) {
      return eventType === "channel.subscribe";
    }
    if (descriptor.field === "ctx.message") return hasMessage;
    if (descriptor.field === "ctx.command" || descriptor.field === "ctx.command_args") return eventType === "channel.chat.message";
    if (descriptor.field === "ctx.first_sub") return eventType === "channel.subscribe" ||
      eventType === "channel.subscription.message";
    if (descriptor.field === "ctx.raid_count") return eventType === "channel.raid";
    if (descriptor.field === "ctx.same_game") return eventType === "channel.raid" ||
      eventType === "channel.shoutout.create" || eventType === "channel.shoutout.receive";
    if (descriptor.field === "ctx.role" || descriptor.field === "ctx.account_age_days") return !actorless;
    return true;
  });
  return [...EVENT_FIELDS[eventType], ...contexts];
}

/** Regeln zu Subs und verschenkten Subs kennen an der Person zusätzlich die Tabelle „Video je Person“. */
function withPersonalMedia(fields: FieldDescriptor[]): FieldDescriptor[] {
  return fields.map((descriptor) => descriptor.field === "twitch.user_id"
    ? { ...descriptor, operators: [...descriptor.operators, "personal_media"] } : descriptor);
}

export function fieldsForRuleEvent(eventType: RuleEventType): FieldDescriptor[] {
  if (eventType === "channel.subscription.gift") return withPersonalMedia(fieldsForEvent(eventType));
  if (eventType !== "alertwerk.sub") return fieldsForEvent(eventType as EventType);
  const combined = [...fieldsForEvent("channel.subscribe"), ...fieldsForEvent("channel.subscription.message")];
  const unique = new Map<string, FieldDescriptor>();
  for (const descriptor of [...combined, ...SUB_RULE_CONTEXT_FIELDS]) {
    unique.set(descriptor.field, descriptor);
  }
  return withPersonalMedia([...unique.values()]);
}

/** Felder, deren Wert einen Twitch-Nutzer benennt. */
export function isPersonalField(fieldName: string): boolean {
  return /user_(id|login|name)$/u.test(fieldName);
}

export function fieldForCondition(eventType: EventType | RuleEventType, fieldName: string): FieldDescriptor | undefined {
  if (eventType === "alertwerk.sub") return fieldsForRuleEvent(eventType).find((candidate) => candidate.field === fieldName);
  const ruleType = ruleEventTypeFor(eventType as EventType);
  const fields = ruleType === "alertwerk.sub" || ruleType === "channel.subscription.gift"
    ? fieldsForRuleEvent(ruleType) : fieldsForEvent(eventType as EventType);
  return fields.find((candidate) => candidate.field === fieldName);
}

/**
 * Die Platzhalter, die ein Ereignis live füllt, ohne `{event}`, `{channel}` und `{ai}` (die gibt es immer).
 * Einzige Quelle für die Chips im Editor und die Vorschau der Regel; ein Test hält sie gegen `parseEvent`.
 * Alle anderen Platzhalter bleiben dort leer. `command` und `args` stehen bei jedem Typ mit Nachricht: Beginnt sie
 * mit `!`, füllt `parseEvent` beide.
 */
export const PLACEHOLDERS_BY_EVENT: Record<EventType, readonly string[]> = {
  "channel.raid": ["name", "viewers", "amount", "category"],
  "channel.follow": ["name"],
  "stream.online": ["type"],
  "stream.offline": [],
  "channel.subscribe": ["name", "tier", "months", "previous_tier", "upgrade_kind", "duration_months"],
  "channel.subscription.gift": ["name", "recipient", "amount", "total", "total_gifted", "tier"],
  "channel.subscription.message": ["name", "tier", "months", "streak", "duration_months", "message", "command", "args"],
  "channel.cheer": ["name", "amount", "message", "command", "args"],
  "channel.bits.use": ["name", "amount", "type", "message", "command", "args"],
  "channel.channel_points_custom_reward_redemption.add": ["name", "reward", "cost", "message", "command", "args"],
  "channel.shoutout.create": ["name", "viewers"],
  "channel.shoutout.receive": ["name", "viewers"],
  "channel.hype_train.begin": ["amount", "level", "total", "goal", "progress", "type"],
  "channel.hype_train.progress": ["amount", "level", "total", "goal", "progress", "type"],
  "channel.hype_train.end": ["amount", "level", "total", "type"],
  "channel.chat.message": ["name", "message", "command", "args"],
  "alertwerk.test": [],
  "alertwerk.follow_wave": ["count"]
};

/** Erklärt an den Chips, wann ein Platzhalter leer bleibt. */
export const PLACEHOLDER_HINTS: Readonly<Record<string, string>> = { recipient: "Nur bei genau einem verschenkten Sub" };

/** Nur in Alerts gefüllt, nicht in Aktionen: Die Bühne holt die Kategorie des Raiders erst beim Anzeigen. */
export const ALERT_ONLY_PLACEHOLDERS: readonly string[] = ["category"];
