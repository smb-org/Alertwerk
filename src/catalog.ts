import { EVENT_TYPES, type ConditionOperator, type EventType, type FieldType } from "./types";

export type FieldGroup = "Häufig" | "Alle Felder" | "Kontext";
export type FieldSource = "local" | "remote";

export interface FieldDescriptor {
  field: string;
  label: string;
  type: FieldType;
  operators: ConditionOperator[];
  group: FieldGroup;
  source: FieldSource;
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

function rawField(field: string, label: string, type: FieldType, frequent = false, enumValues?: string[]): FieldDescriptor {
  return {
    field: `twitch.${field}`,
    label,
    type,
    operators: operatorsByType[type],
    group: frequent ? "Häufig" : "Alle Felder",
    source: "local",
    ...(enumValues ? { enumValues } : {})
  };
}

function contextField(
  field: string,
  label: string,
  type: FieldType,
  source: FieldSource = "local",
  operators = operatorsByType[type]
): FieldDescriptor {
  return { field: `ctx.${field}`, label, type, operators, group: "Kontext", source };
}

export const CONTEXT_FIELDS: FieldDescriptor[] = [
  contextField("blocked", "Auf Sperrliste", "bool"),
  contextField("local_time", "Uhrzeit und Wochentag", "time", "local", ["between"]),
  contextField("is_live", "Nur wenn live", "bool", "remote"),
  contextField("message", "Nachricht enthält", "text"),
  contextField("first_sub", "Erster Sub", "bool"),
  contextField("account_age_days", "Kontoalter in Tagen", "int", "remote"),
  contextField("event_rate", "Events pro Minute", "int"),
  contextField("combo", "Ereigniskombination", "int", "local", ["gte"]),
  contextField("raid_count", "Frühere Raids", "int"),
  contextField("role", "Rolle", "enum", "remote", ["in", "nin"]),
  contextField("category_id", "Kategorie (ID)", "enum", "remote"),
  contextField("category_name", "Kategorie", "text", "remote"),
  contextField("same_game", "Gleiches Spiel", "bool", "remote"),
  contextField("session_count", "Events in dieser Session", "int"),
  contextField("session_amount", "Summe in dieser Session", "int")
];

export const EVENT_FIELDS: Partial<Record<EventType, FieldDescriptor[]>> = {
  "channel.raid": [
    rawField("viewers", "Anzahl Raider", "int", true),
    rawField("from_broadcaster_user_id", "Raider (Nutzer)", "id", true),
    rawField("from_broadcaster_user_login", "Raider (Login)", "text"),
    rawField("from_broadcaster_user_name", "Raider (Anzeigename)", "text"),
    rawField("to_broadcaster_user_id", "Ziel-Kanal (Nutzer)", "id"),
    rawField("to_broadcaster_user_login", "Ziel-Kanal (Login)", "text"),
    rawField("to_broadcaster_user_name", "Ziel-Kanal (Anzeigename)", "text")
  ],
  "channel.follow": [
    rawField("user_id", "Follower (Nutzer)", "id", true),
    rawField("user_login", "Follower (Login)", "text"),
    rawField("user_name", "Follower (Anzeigename)", "text"),
    rawField("followed_at", "Follow-Zeitpunkt", "time"),
    rawField("broadcaster_user_id", "Kanal (Nutzer)", "id"),
    rawField("broadcaster_user_login", "Kanal (Login)", "text"),
    rawField("broadcaster_user_name", "Kanal (Anzeigename)", "text")
  ],
  "channel.subscribe": [
    rawField("tier", "Sub-Stufe", "enum", true, ["1000", "2000", "3000"]),
    rawField("user_id", "Abonnent (Nutzer)", "id", true),
    rawField("is_gift", "Ist ein Geschenk-Sub", "bool", true),
    rawField("user_login", "Abonnent (Login)", "text"),
    rawField("user_name", "Abonnent (Anzeigename)", "text"),
    rawField("broadcaster_user_id", "Kanal (Nutzer)", "id"),
    rawField("broadcaster_user_login", "Kanal (Login)", "text"),
    rawField("broadcaster_user_name", "Kanal (Anzeigename)", "text")
  ],
  "channel.subscription.gift": [
    rawField("user_id", "Gifter (Nutzer)", "id", true),
    rawField("tier", "Sub-Stufe", "enum", true, ["1000", "2000", "3000"]),
    rawField("total", "Anzahl verschenkter Subs", "int", true),
    rawField("is_anonymous", "Anonym", "bool", true),
    rawField("user_login", "Gifter (Login)", "text"),
    rawField("user_name", "Gifter (Anzeigename)", "text"),
    rawField("cumulative_total", "Bisher verschenkte Subs", "int"),
    rawField("broadcaster_user_id", "Kanal (Nutzer)", "id"),
    rawField("broadcaster_user_login", "Kanal (Login)", "text"),
    rawField("broadcaster_user_name", "Kanal (Anzeigename)", "text")
  ],
  "channel.subscription.message": [
    rawField("tier", "Sub-Stufe", "enum", true, ["1000", "2000", "3000"]),
    rawField("user_id", "Abonnent (Nutzer)", "id", true),
    rawField("cumulative_months", "Monate insgesamt", "int", true),
    rawField("streak_months", "Monate in Folge", "int"),
    rawField("message.text", "Nachricht", "text", true),
    rawField("user_login", "Abonnent (Login)", "text"),
    rawField("user_name", "Abonnent (Anzeigename)", "text"),
    rawField("broadcaster_user_id", "Kanal (Nutzer)", "id"),
    rawField("broadcaster_user_login", "Kanal (Login)", "text"),
    rawField("broadcaster_user_name", "Kanal (Anzeigename)", "text")
  ],
  "channel.cheer": [
    rawField("bits", "Bits", "int", true),
    rawField("user_id", "Cheerer (Nutzer)", "id", true),
    rawField("is_anonymous", "Anonym", "bool", true),
    rawField("message", "Nachricht", "text"),
    rawField("user_login", "Cheerer (Login)", "text"),
    rawField("user_name", "Cheerer (Anzeigename)", "text"),
    rawField("broadcaster_user_id", "Kanal (Nutzer)", "id"),
    rawField("broadcaster_user_login", "Kanal (Login)", "text"),
    rawField("broadcaster_user_name", "Kanal (Anzeigename)", "text")
  ]
};

// TODO(#3): Die übrigen Event-Felder bekommen ihren vollständigen Twitch-Payload-Katalog in Issue #3.
export const CATALOG_STUB_TYPES = EVENT_TYPES.filter((type) => EVENT_FIELDS[type] === undefined);

export function fieldsForEvent(eventType: EventType): FieldDescriptor[] {
  return [...(EVENT_FIELDS[eventType] ?? []), ...CONTEXT_FIELDS];
}
