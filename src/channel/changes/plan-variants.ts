import { isRecord, parseJson } from "../helpers";
import { insertVariants, missingVariants, variantVersions, type RuleChangeEntry, type RuleVariant, type VariantVersion } from "./merge";
import type { RestoreVersionKey } from "../../shared/changes";
import { canonicalJson } from "./print";
import { namedActions, references } from "./repair";
import type { HistoryElement } from "./history";

// Which variants a rule lost with an alert, and how they get back into it. Alerts count by their `record_id` throughout.

/** A version of a removed variant. `actions` are as stored, `named` as `namedActions` gives them. */
export interface LostVersion extends VariantVersion { alert: string; named: unknown[]; refs: unknown }

/** A Topfi action that is still in the rule and only lost its fallback alert: it gets it back in place. `seq` is the entry that took it. */
export interface LostFallback { choice: number; action: number; named: string; seq: number }

export interface LostVariants {
  /** Each group is one variant with its versions, the newest first. */
  groups: LostVersion[][];
  fallbacks: LostFallback[];
}

/** An entry of a rule with its state before, as text columns. */
export interface RuleChange { change: HistoryElement; before: Record<string, unknown> | null }

const MARK = "topfi_action";

/**
 * What of these alerts is missing in the rule `base`, whose variants with `namedActions` are `choices`. `history` has all
 * changes of the rule before it that removed something. A variant that only got other actions is not missing. A variant whose Topfi action used the alert only as its fallback counts like one that played it.
 */
export function lostVariants(base: { row: Record<string, unknown>; refs: unknown }, choices: readonly RuleVariant[],
  history: readonly RuleChange[], alerts: ReadonlySet<string>): LostVariants {
  const today = { before: withAlerts(base.row), refs: base.refs };
  const refs = new Map(history.map(({ change }) => [change.seq, change.refs]));
  const groups: LostVersion[][] = [];
  const fallbacks: LostFallback[] = [];
  for (const alert of alerts) {
    const versions = variantVersions(history.map(asAlertChange), alert, today).map((version): LostVersion => {
      const actions = version.actions.map(unmarked);
      const entryRefs = refs.get(version.seq);
      return { ...version, alert, actions, refs: entryRefs, named: namedActions(actions, entryRefs) };
    });
    const missing = missingVariants({ choices }, versions.map(({ named, ...version }) => ({ ...version, actions: named, version })))
      .map(({ version, actions }): LostVersion => ({ ...version, named: [...actions] }));
    for (const variant of new Set(missing.map((version) => version.variant))) {
      const group = missing.filter((version) => version.variant === variant);
      const reconnected = findFallback(choices, group, fallbacks);
      if (reconnected) fallbacks.push(reconnected); else groups.push(group);
    }
  }
  return { groups, fallbacks };
}

/** The variant of today that differs from one of the versions only in the fallback alert of its Topfi action. */
function findFallback(choices: readonly RuleVariant[], group: readonly LostVersion[], taken: readonly LostFallback[]): LostFallback | null {
  for (const { named } of group) {
    const action = named.findIndex((item) => isRecord(item) && item.type === "topfi");
    if (action < 0) return null;
    const print = withoutFallback(named);
    const choice = choices.findIndex((candidate, index) => withoutFallback(candidate.actions) === print &&
      !taken.some((fallback) => fallback.choice === index));
    if (choice >= 0) return { choice, action, seq: group[0]!.seq,
      named: (named[action] as { fallback_alert_id: string }).fallback_alert_id };
  }
  return null;
}

function withoutFallback(actions: readonly unknown[]): string {
  return canonicalJson(actions.map((action) => isRecord(action) && action.type === "topfi"
    ? { ...action, fallback_alert_id: null } : action));
}

/** The version of each variant that counts: the only one, or the chosen one; undefined if the user has to choose. */
export function chooseVersions(groups: readonly LostVersion[][], chosen: readonly RestoreVersionKey[]): Array<LostVersion | undefined> {
  return groups.map((group) => group.length === 1 ? group[0]
    : group.find((version) => chosen.some((key) => key.seq === version.seq && key.index === version.index)));
}

/** The variants with what was lost; null if there are too many or the old weights leave nothing for the others. */
export function withLostVariants(choices: readonly RuleVariant[], versions: readonly LostVersion[],
  fallbacks: readonly LostFallback[]): RuleVariant[] | null {
  const connected = choices.map((choice, index) => {
    const own = fallbacks.filter((fallback) => fallback.choice === index);
    return own.length === 0 ? choice : { ...choice, actions: choice.actions.map((action, place) => {
      const fallback = own.find((candidate) => candidate.action === place);
      return fallback ? { ...action as Record<string, unknown>, fallback_alert_id: fallback.named } : action;
    }) };
  });
  const result = insertVariants({ choices: connected }, versions.map(({ seq, index, weight_pct, named }) =>
    ({ seq, index, weight_pct, actions: named })));
  return result.ok ? result.rule.choices : null;
}

/** All alerts whose variants or fallbacks a change removed. */
export function removedAlerts(change: HistoryElement): string[] {
  return (Array.isArray(change.removed) ? change.removed as unknown[] : []).flatMap((item) => !isRecord(item) ? []
    : [...(Array.isArray(item.alert_record_ids) ? item.alert_record_ids as unknown[] : []), item.fallback_alert_record_id]
      .filter((id): id is string => typeof id === "string"));
}

/** Whether the rule had this alert in any way before the change. */
export function hadAlert(change: HistoryElement, alerts: ReadonlySet<string>): boolean {
  return references(change.refs, "alerts").some((alert) => alerts.has(alert.record_id as string));
}

/**
 * `variantVersions` follows the variants that play an alert. A Topfi action therefore poses as one that plays its fallback;
 * `unmarked` turns it back.
 */
function asAlertChange({ change, before }: RuleChange): RuleChangeEntry {
  const marked = markedChoices(before);
  const removed = (Array.isArray(change.removed) ? change.removed as unknown[] : []).flatMap((item): unknown[] => {
    if (!isRecord(item)) return [];
    if (typeof item.fallback_alert_record_id !== "string") {
      return [{ ...item, actions: Array.isArray(item.actions) ? item.actions.map(asAlert) : null }];
    }
    // Common actions cannot play anything, so only those of a variant can come back.
    const index = /^choices\[([0-9]+)\]\.actions\[[0-9]+\]$/u.exec(String(item.path))?.[1];
    const choice: unknown = index === undefined ? null : marked?.[Number(index)];
    return isRecord(choice) ? [{ index: Number(index), weight_pct: choice.weight_pct, actions: choice.actions,
      alert_record_ids: [item.fallback_alert_record_id] }] : [];
  });
  return { seq: change.seq, at: change.at, actor: change.actor, refs: change.refs, removed,
    before: withAlerts(before) };
}

function markedChoices(row: Record<string, unknown> | null): unknown[] | null {
  const choices = row && typeof row.choices === "string" ? parseJson(row.choices) : null;
  return Array.isArray(choices) ? (choices as unknown[]).map((choice) => isRecord(choice) && Array.isArray(choice.actions)
    ? { ...choice, actions: choice.actions.map(asAlert) } : choice) : null;
}

function withAlerts(row: Record<string, unknown> | null): Record<string, unknown> | null {
  const marked = markedChoices(row);
  return row && marked ? { ...row, choices: JSON.stringify(marked) } : row;
}

function asAlert(action: unknown): unknown {
  if (!isRecord(action) || action.type !== "topfi") return action;
  return { type: "alert", alert_id: action.fallback_alert_id, [MARK]: { ...action, fallback_alert_id: null } };
}

function unmarked(action: unknown): unknown {
  return isRecord(action) && isRecord(action[MARK]) ? { ...action[MARK], fallback_alert_id: action.alert_id } : action;
}
