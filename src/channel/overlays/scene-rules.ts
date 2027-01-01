import { SCENE_RULE_LIMIT, SCENE_RULE_TYPES, type SceneRule } from "../../shared/overlays";
import { isRecorded } from "../changes/history";
import type { ReferenceLookup } from "../changes/lookup";
import { ruleReferences } from "../changes/references";
import { hasOnly, isRecord, parseJson } from "../helpers";
import { checkNewRule, type NewRule } from "../rule-create";
import { failure, type StoreFailure } from "../store-failure";
import { readAlertRows, type AlertChange } from "./place-alerts";

/*
 * Rules that come with a saved scene, each for an alert that is on in it afterwards. Before „Sonst“ such a rule takes every
 * event of its type that no rule above it takes: it must never be there without the place of its alert, nor twice.
 */

/** A rule that is not there yet. */
export interface PlannedSceneRule { recordId: string; rule: NewRule }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Everything that keeps `rules` from being a list of `SceneRule`, but for what every new rule is checked for. */
export function ruleListProblems(list: unknown): Array<{ field: string; code: string }> {
  if (!Array.isArray(list)) return [{ field: "rules", code: "array_required" }];
  if (list.length > SCENE_RULE_LIMIT) return [{ field: "rules", code: "scene_rule_limit" }];
  const known = new Set<unknown>();
  return (list as unknown[]).flatMap((item, index) => {
    const at = `rules[${String(index)}]`;
    if (!isRecord(item)) return [{ field: at, code: "object_required" }];
    const { record_id: recordId, event_type: type, alert } = item;
    const isUuid = typeof recordId === "string" && UUID.test(recordId);
    const isTaken = known.has(recordId);
    known.add(recordId);
    const isAlert = hasOnly(alert, ["id", "record_id"]) && Number.isSafeInteger(alert.id) && (alert.id as number) > 0 &&
      typeof alert.record_id === "string" && alert.record_id !== "";
    return [
      ...Object.keys(item).filter((key) => !["record_id", "event_type", "name", "alert"].includes(key))
        .map((key) => ({ field: `${at}.${key}`, code: "unknown_key" })),
      ...(!isUuid ? [{ field: `${at}.record_id`, code: "uuid" }] : isTaken ? [{ field: `${at}.record_id`, code: "duplicate" }] : []),
      ...((SCENE_RULE_TYPES as readonly unknown[]).includes(type) ? [] : [{ field: `${at}.event_type`, code: "event_type" }]),
      ...(isAlert ? [] : [{ field: `${at}.alert`, code: "shape" }])
    ];
  });
}

/**
 * The rules that have to be written, or why one of them cannot be. `alerts` is what the same request changes in the scene
 * `key`: what counts is the scene afterwards. Writes nothing.
 */
export function planSceneRules(ctx: { sql: SqlStorage; references(): ReferenceLookup }, key: string, wanted: readonly SceneRule[],
  alerts: readonly AlertChange[]): PlannedSceneRule[] | StoreFailure {
  if (wanted.length === 0) return [];
  const rows = readAlertRows(ctx, key, wanted.map(({ alert }) => alert.id));
  const changes = new Map(alerts.map((change) => [change.row.id, change]));
  const references = ctx.references();
  const planned: PlannedSceneRule[] = [];
  for (const [index, { record_id, event_type, name, alert }] of wanted.entries()) {
    const refuse = ({ fields, ...problem }: StoreFailure): StoreFailure => ({ ...problem, kind: "rule", record_id,
      ...(fields ? { fields: fields.map(({ field, code }) => ({ field: `rules[${String(index)}].${field}`, code })) } : {}) });
    const row = rows.get(alert.id);
    if (row?.record_id !== alert.record_id) return refuse(failure("record_identity_conflict", 409));
    const state = ruleState(ctx.sql, record_id, event_type, alert.id);
    // It came with an earlier attempt, whose answer was lost. What became of it since is not the business of this one.
    if (state === "done") continue;
    if (state === "other") return refuse(failure("record_identity_conflict", 409));
    const change = changes.get(alert.id);
    if (change ? change.takeOut || !change.on : row.on !== 1) return refuse(failure("rule_alert_off", 409));
    const ahead = planned.filter(({ rule }) => rule.eventType === event_type).length;
    const rule = checkNewRule({ sql: ctx.sql, references }, emptyRule(event_type, name, alert.id), ahead);
    if ("ok" in rule) return refuse(rule);
    planned.push({ recordId: record_id, rule });
  }
  return planned;
}

/** `other`: the id belongs to another rule, or to one that is gone. */
function ruleState(sql: SqlStorage, recordId: string, eventType: string, alertId: number): "new" | "done" | "other" {
  const row = sql.exec<{ event_type: string; conditions: string; always_actions: string; choices: string }>(
    "SELECT event_type, conditions, always_actions, choices FROM rule WHERE record_id = ?", recordId).toArray()[0];
  if (!row) return isRecorded({ sql }, "rule", recordId) ? "other" : "new";
  const references = ruleReferences({ conditions: parseJson(row.conditions), always_actions: parseJson(row.always_actions),
    choices: parseJson(row.choices) });
  return row.event_type === eventType && references?.get("alert")?.has(alertId) === true ? "done" : "other";
}

/** As „Neue Regel“ starts in the dashboard. */
function emptyRule(eventType: string, name: string, alertId: number): Record<string, unknown> {
  return { event_type: eventType, name, enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0,
    cooldown_scope: "rule", always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }],
    tts_user_text: null };
}
