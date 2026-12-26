// Lesende Teile des Event-Logs: Filter der Liste, Zählung für die Zeitleiste, Regelkennung am Ereignis.
import type { EventStatus } from "../shared/types";
import { apiError, apiJson, isEventType, isRecord } from "./helpers";

export const TIMELINE_BUCKETS = 48;
/** So viele abgeschlossene Originalereignisse bleiben gespeichert (Aufräumen in `channel.ts`). */
const KEPT_EVENTS = 500;

const STATUSES: readonly EventStatus[] = ["pending_eval", "queued", "playing", "done", "failed", "expired",
  "ignored", "cooldown", "delegating", "delegated"];

export function parseEventFilterNumber(value: string | null): number | null {
  if (value === null || !/^(?:0|[1-9][0-9]*)$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

const completed = "status NOT IN ('queued','playing','pending_eval','delegating') " +
  "AND deadline_at IS NULL AND next_try_at IS NULL AND fx_pending = 0";
const replayOf = "(CASE WHEN json_valid(plan) THEN json_extract(plan, '$.replay_of') END)";

export interface EventFilter { where: string[]; values: Array<string | number>; from: number | null; to: number | null }

/** WHERE der Ereignisliste; `null` heißt ungültiger Filter. Liste und Zeitleiste zählen so dieselben Zeilen. */
export function eventFilter(params: URLSearchParams, extra: string[] = []): EventFilter | null {
  const allowed = new Set(["type", "status", "test", "from", "to", "user", ...extra]);
  if ([...params.keys()].some((key) => !allowed.has(key))) return null;
  const type = params.get("type");
  const status = params.get("status");
  const origin = params.get("test") ?? "all";
  const from = parseEventFilterNumber(params.get("from"));
  const to = parseEventFilterNumber(params.get("to"));
  const user = params.get("user")?.trim() ?? "";
  if ((type !== null && !isEventType(type)) || (status !== null && !STATUSES.includes(status as EventStatus)) ||
      !["all", "test", "real"].includes(origin) || from === null && params.has("from") ||
      to === null && params.has("to") || from !== null && to !== null && from > to || user.length > 80) return null;
  const where = [`(seq IN (SELECT seq FROM event WHERE ${completed} AND ${replayOf} IS NULL
    ORDER BY seq DESC LIMIT ${KEPT_EVENTS}) OR seq IN (SELECT seq FROM event WHERE ${completed} AND
    ${replayOf} IS NOT NULL ORDER BY seq DESC LIMIT 50) OR
    status IN ('queued','playing','pending_eval','delegating') OR deadline_at IS NOT NULL OR next_try_at IS NOT NULL OR fx_pending = 1)`];
  const values: Array<string | number> = [];
  if (type) { where.push("event_type = ?"); values.push(type); }
  if (status) { where.push("status = ?"); values.push(status); }
  if (origin === "test") where.push("is_test = 1");
  if (origin === "real") where.push("is_test = 0");
  if (from !== null) { where.push("received_at >= ?"); values.push(from); }
  if (to !== null) { where.push("received_at <= ?"); values.push(to); }
  if (user) {
    const like = `%${user.replace(/[\\%_]/gu, "\\$&")}%`;
    where.push(`(user_id = ? OR lower(COALESCE(user_login, '')) LIKE lower(?) ESCAPE '\\' ` +
      `OR lower(COALESCE(user_name, '')) LIKE lower(?) ESCAPE '\\')`);
    values.push(user, like, like);
  }
  return { where, values, from, to };
}

export function timelineQuery(filter: EventFilter, from: number, to: number): { sql: string; values: Array<string | number> } {
  return {
    sql: `SELECT MIN(?, CAST((received_at - ?) * ? / ? AS INTEGER)) AS slot, COUNT(*) AS count FROM event
      WHERE ${[...filter.where, "received_at >= ?", "received_at <= ?"].join(" AND ")} GROUP BY slot`,
    values: [TIMELINE_BUCKETS - 1, from, TIMELINE_BUCKETS, to - from + 1, ...filter.values, from, to]
  };
}

/** Ab wann das Log vollständig ist; `null`, solange noch nichts hinausgefallen ist. */
function storedFrom(sql: SqlStorage): number | null {
  const full = sql.exec(`SELECT 1 FROM event WHERE ${completed} AND ${replayOf} IS NULL LIMIT 1 OFFSET ${KEPT_EVENTS - 1}`)
    .toArray().length > 0;
  if (!full) return null;
  const all = eventFilter(new URLSearchParams())!;
  return sql.exec<{ first: number | null }>(`SELECT MIN(received_at) AS first FROM event WHERE ${all.where.join(" AND ")}`)
    .one().first;
}

/**
 * Ereignisse je Zeitabschnitt, nur Zeiten und Anzahlen. Reicht der Zeitraum weiter zurück als das Gespeicherte,
 * beginnt die Leiste dort und meldet `stored_from`; liegt er ganz davor, hat sie keine Abschnitte.
 */
export function eventTimeline(sql: SqlStorage, url: URL): Response {
  const filter = eventFilter(url.searchParams);
  if (!filter) return apiError("invalid_event_filter", 400);
  const to = filter.to ?? Math.max(Date.now(), filter.from ?? 0);
  // Ohne Anfang (nur bei eigenem Zeitraum) beginnt die Leiste beim ältesten passenden Ereignis.
  const asked = filter.from ?? sql.exec<{ first: number | null }>(
    `SELECT MIN(received_at) AS first FROM event WHERE ${filter.where.join(" AND ")}`, ...filter.values).one().first ?? to;
  const kept = storedFrom(sql);
  const clipped = kept !== null && (filter.from === null || filter.from < kept);
  if (clipped && to < kept) return apiJson({ from: Math.min(asked, to), to, stored_from: kept, buckets: [] });
  const start = clipped ? Math.max(asked, kept) : Math.min(asked, to);
  const query = timelineQuery(filter, start, to);
  const counts = new Map(sql.exec<{ slot: number; count: number }>(query.sql, ...query.values).toArray()
    .map((row) => [row.slot, row.count]));
  const edge = (index: number): number => start + Math.ceil(index * (to - start + 1) / TIMELINE_BUCKETS);
  return apiJson({ from: start, to, stored_from: clipped ? kept : null,
    buckets: Array.from({ length: TIMELINE_BUCKETS }, (_, index) => ({
      from: edge(index), to: edge(index + 1) - 1, count: counts.get(index) ?? 0 })) });
}

/** Kennung und Stand der Regel, die dieses Ereignis entschieden hat. Ältere Ereignisse haben beides nicht. */
export function eventRuleRef(trace: unknown, ruleId: unknown): { rule_record_id: string | null; rule_revision: number | null } {
  const stored = isRecord(trace) ? trace : {};
  const entry = isRecord(stored.rule_ref) ? stored.rule_ref
    : Array.isArray(stored.rules) ? stored.rules.filter(isRecord).find((rule) => rule.id === ruleId) : undefined;
  return typeof entry?.record_id === "string" && typeof entry.revision === "number"
    ? { rule_record_id: entry.record_id, rule_revision: entry.revision }
    : { rule_record_id: null, rule_revision: null };
}
