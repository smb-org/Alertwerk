import type { RuleCondition } from "../../shared/types";
import type { FieldDescriptor } from "../../shared/catalog";
import { readPersonalMedia } from "../../shared/personal-media";
import { operatorLabels } from "../labels";

export function displayConditionValue(value: unknown): string {
  if (Array.isArray(value)) return value.join(", ");
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "");
}

export function isListCondition(condition: RuleCondition): boolean {
  return condition.op === "in_list" || condition.op === "not_in_list";
}

/** Die Tabelle „Video je Person“ in Worten: nur die Zahl der Personen, weder Namen noch IDs. */
export function personalMediaText(condition: RuleCondition): string {
  const count = readPersonalMedia({ all: [condition] }).length;
  return `${operatorLabels.personal_media}: ${count} ${count === 1 ? "Person" : "Personen"}`;
}

export function normalizeRangeBound(value: unknown, descriptor?: FieldDescriptor): unknown {
  const scalar = Array.isArray(value) ? value[0] : value;
  if (descriptor?.type === "int" && typeof scalar === "string" && scalar.trim() !== "") {
    const number = Number(scalar);
    return Number.isFinite(number) ? number : scalar;
  }
  return scalar ?? 0;
}

export function rangeFromValues(values: unknown[], descriptor?: FieldDescriptor): unknown[] {
  const normalized = values.map((value) => normalizeRangeBound(value, descriptor));
  if (normalized.length === 0) return normalized;
  if (normalized.length === 1) return [normalized[0], normalized[0]];
  const comparable = normalized.map((value) => {
    if (descriptor?.type === "int" && typeof value === "number" && Number.isFinite(value)) return value;
    if (descriptor?.type === "time" && typeof value === "string") return Date.parse(value);
    return Number.NaN;
  });
  if (comparable.some((value) => !Number.isFinite(value))) return normalized;
  const first = comparable.reduce((minimum, value, index) => value < comparable[minimum]! ? index : minimum, 0);
  const last = comparable.reduce((maximum, value, index) => value > comparable[maximum]! ? index : maximum, 0);
  return [normalized[first], normalized[last]];
}

/** Die Einheit hinter einer Zahl. Leer nur bei der Session-Summe: Sie zählt je Ereignisart etwas anderes. */
export function conditionUnit(descriptor: FieldDescriptor): string {
  const field = descriptor.field.toLowerCase();
  if (field === "ctx.session_amount") return "";
  if (field.includes("month")) return "Monate";
  if (field.includes("age")) return "Tage";
  if (field.endsWith("bits")) return "Bits";
  if (field.endsWith("tier")) return "Stufe";
  if (field.includes("viewer")) return "Zuschauer";
  if (field.includes("cost")) return "Kanalpunkte";
  if (field.endsWith("level")) return "Level";
  if (field.endsWith("begin") || field.endsWith("end")) return "Zeichen";
  if (field === "ctx.raid_count") return "Raids";
  if (field === "twitch.count") return "Follows";
  // `total` zählt bei Geschenken Abos, beim Hype Train Punkte.
  if (field.endsWith("total")) return /gift|verschenkt/iu.test(descriptor.label) ? "Subs" : "Punkte";
  if (field.endsWith("progress") || field.endsWith("goal")) return "Punkte";
  return "Events";
}

export function conditionObject(value: unknown): Record<string, unknown> {
  if (isRecordValue(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecordValue(parsed) ? parsed : {};
    } catch { return {}; }
  }
  return {};
}

export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function defaultConditionValue(field: string, descriptor: FieldDescriptor | undefined): unknown {
  if (field === "ctx.combo") return { n: 2, minutes: 5, scope: "any" };
  if (field === "ctx.local_time") return { from: "20:00", to: "23:00", days: [1, 2, 3, 4, 5, 6, 7] };
  if (descriptor?.type === "bool") return false;
  if (descriptor?.type === "int") return 0;
  if (descriptor?.type === "enum") return descriptor.enumValues?.[0] ?? "";
  if (descriptor?.type === "id") return "";
  return "";
}

export function isoToLocalDateTime(value: unknown): string {
  if (typeof value !== "string" || value === "") return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (part: number): string => String(part).padStart(2, "0");
  return String(date.getFullYear()) + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
    "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

export function parseConditionValue(condition: RuleCondition, text: string, descriptor?: FieldDescriptor): unknown {
  if (condition.field === "ctx.combo" || condition.field === "ctx.local_time" ||
      condition.op === "in_list" || condition.op === "not_in_list") {
    try { return JSON.parse(text) as unknown; } catch { return text; }
  }
  if (descriptor?.type === "bool") return text === "true";
  if (["in", "nin", "between"].includes(condition.op)) {
    if (text.trim().startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed;
      } catch { /* Keep comma separated values. */ }
    }
    return text.split(",").map((item) => item.trim()).filter(Boolean).map((item) => descriptor?.type === "int"
      ? Number(item) : item);
  }
  if (descriptor?.type === "int") return text.trim() === "" ? Number.NaN : Number(text);
  return text;
}

export function conditionPlaceholder(condition: RuleCondition, descriptor?: FieldDescriptor): string {
  if (condition.field === "ctx.local_time") return "Zeitfenster und Wochentage";
  if (condition.field === "ctx.combo") return "Ereignisanzahl, Minuten und Bereich";
  if (condition.op === "in_list" || condition.op === "not_in_list") return "Listen-ID";
  if (condition.op === "in" || condition.op === "nin" || condition.op === "between") return "Werte getrennt durch Komma";
  return descriptor?.type === "time" ? "ISO-Zeitstempel" : "Wert";
}
