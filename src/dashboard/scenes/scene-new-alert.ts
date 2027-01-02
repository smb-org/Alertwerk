/** Vorlagen und ausstehende Regeln für Alerts aus einer Szene. */
import { createSceneAlertPreset, type SceneAlertPreset } from "../../composition-presets";
import { SCENE_RULE_TYPES, type SceneRule, type SceneRuleType } from "../../shared/overlays";
import type { AlertDocument } from "../../shared/types";
import type { EditorAlert } from "../editor/preview";
import { eventLabels } from "../labels";
import { rulesForEvaluation, type GiftMergeRule } from "../../shared/gift-rules";
import type { SceneData, SceneDraft } from "./scene-draft";
import { alertInScene } from "./scene-places";

export type { SceneAlertPreset } from "../../composition-presets";

export const sceneAlertTriggers = SCENE_RULE_TYPES.map((eventType) => ({ eventType, label: eventLabels[eventType]! }));

/** Die UUID bleibt bei jedem Versuch für denselben Szenenauftrag gleich. */
export function newSceneRuleRecordId(): string {
  return crypto.randomUUID().toLowerCase();
}

/** Eine fertige Vorlage ohne Medien, Stimme oder KI. */
export function createSceneAlertDocument(preset: SceneAlertPreset, eventType?: SceneRuleType): AlertDocument {
  const document = createSceneAlertPreset(preset);
  const title = document.layers.find((layer) => layer.id === "title");
  if (title?.type === "text") title.text = eventType ? eventLabels[eventType]! : "ALERT";
  return document;
}

/** Eine einfache Regel aus dem Szenenauftrag, passend zu Platz und Schalter des Alerts. */
export function createSceneRule(alert: Pick<EditorAlert, "id" | "record_id">, eventType: SceneRuleType,
  recordId: string): SceneRule {
  return { record_id: recordId, event_type: eventType, name: `Bei ${eventLabels[eventType]!}`,
    alert: { id: alert.id, record_id: alert.record_id } };
}

export interface PendingSceneRule extends SceneRule {
  alert_name: string;
  /** Die Regel bleibt im Entwurf, zählt aber nicht als Änderung und geht nicht in den Auftrag. */
  isResting?: true;
}

export interface SavedSceneRule {
  record_id?: string;
  event_type?: string;
  position?: number;
  is_fallback?: boolean;
  include_gifts?: boolean;
  always_actions?: Array<{ type?: string; alert_id?: number }>;
  choices?: Array<{ actions?: Array<{ type?: string; alert_id?: number }> }>;
}

type OrderedSceneRule = SavedSceneRule & GiftMergeRule;

/** Nutzt für verschenkte Subs dieselbe Reihenfolge wie die Auswertung. */
export function rulesForSceneTrigger(type: string, rules: readonly SavedSceneRule[]): OrderedSceneRule[] {
  const read = (eventType: string | null): OrderedSceneRule[] => rules.filter((rule) => rule.event_type === eventType)
    .map((rule) => ({ ...rule, position: rule.position ?? 0, is_fallback: rule.is_fallback ?? false, include_gifts: rule.include_gifts ?? false }))
    .sort((left, right) => left.position - right.position);
  return rulesForEvaluation(type, read);
}

export function removePendingSceneRule(draft: SceneDraft, alertRecordId: string): SceneDraft {
  const pending = pendingRuleForAlert(draft, alertRecordId);
  if (!pending) return draft;
  const pendingRules = { ...draft.pendingRules };
  delete pendingRules[pending.record_id];
  return { ...draft, pendingRules };
}

export function addPendingSceneRule(draft: SceneDraft, rule: SceneRule, alertName: string): SceneDraft {
  return { ...draft, pendingRules: { ...draft.pendingRules, [rule.record_id]: { ...rule, alert_name: alertName } } };
}

/** Gibt die ausstehende Regel eines Alerts zurück, auch wenn sie ruht. */
export function pendingRuleForAlert(draft: SceneDraft, alertRecordId: string): PendingSceneRule | undefined {
  return Object.values(draft.pendingRules).find(({ alert }) => alert.record_id === alertRecordId);
}

/** Nur aktive Regeln gehören in den Änderungsauftrag. */
export function activePendingSceneRules(draft: SceneDraft): SceneRule[] {
  return Object.values(draft.pendingRules).filter(({ isResting }) => !isResting)
    .map(({ record_id, event_type, name, alert }) => ({ record_id, event_type, name, alert }));
}

function matchesSavedRule(pending: SceneRule, saved: SavedSceneRule): boolean {
  if (pending.record_id !== saved.record_id || pending.event_type !== saved.event_type) return false;
  const actions = [...(saved.always_actions ?? []), ...(saved.choices ?? []).flatMap(({ actions: choice }) => choice ?? [])];
  return actions.some((action) => action.type === "alert" && action.alert_id === pending.alert.id);
}

/** Gleicht ausstehende Regeln mit Alerts und Regeln ab, ohne eine Platzänderung als Erledigung zu werten. */
export function syncPendingSceneRules(draft: SceneDraft, saved: SceneData, dropMissing = false): { draft: SceneDraft; removed: PendingSceneRule[] } {
  if (Object.keys(draft.pendingRules).length === 0) return { draft, removed: [] };
  const rules = { ...draft.pendingRules };
  const removed: PendingSceneRule[] = [];
  for (const [recordId, pending] of Object.entries(rules)) {
    const storedRule = saved.rules?.some((rule) => matchesSavedRule(pending, rule));
    if (storedRule) {
      delete rules[recordId];
      continue;
    }
    const alert = saved.alerts?.find(({ id, record_id }) => id === pending.alert.id && record_id === pending.alert.record_id);
    if (dropMissing && saved.alerts && !alert) {
      delete rules[recordId];
      removed.push(pending);
      continue;
    }
    if (!alert) continue;
    const entry = draft.alerts[pending.alert.record_id];
    const stored = alertInScene(alert, draft.scene);
    const placed = entry?.placed ?? stored.isPlaced;
    const on = entry?.on ?? (entry?.placed ? true : stored.on);
    if (!placed || !on) rules[recordId] = { ...pending, isResting: true };
    else {
      const active = { ...pending };
      delete active.isResting;
      rules[recordId] = active;
    }
  }
  const next = Object.keys(rules).length === 0 ? { ...draft, pendingRules: {} } : { ...draft, pendingRules: rules };
  return { draft: JSON.stringify(next) === JSON.stringify(draft) ? draft : next, removed };
}

/** Nach verlorener Antwort bestätigt die Kennung den Auftrag, auch wenn ein anderer Tab die Regel danach ändert. */
export function hasSavedRuleRecord(saved: SceneData, recordId: string): boolean {
  return saved.rules?.some(({ record_id }) => record_id === recordId) ?? false;
}
