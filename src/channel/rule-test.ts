export type RuleTestError = "force_rule_changed";

/** The rule a test means, as the dashboard showed it. Without a state the test plays whatever is stored under the id. */
export interface ShownRule { ruleId: number; recordId: string; revision: number }

/** Reads the state from the options of `ingest`: `null` if the test names none, `undefined` if it is not valid. */
export function readShownRule(opts: Record<string, unknown>): ShownRule | null | undefined {
  const { forceRuleId, forceRuleRecordId: recordId, forceRuleRevision: revision } = opts;
  if (recordId === undefined && revision === undefined) return null;
  return opts.isTest === true && typeof forceRuleId === "number" && typeof recordId === "string" && recordId.length > 0 &&
    recordId.length <= 64 && Number.isSafeInteger(revision) && (revision as number) >= 0
    ? { ruleId: forceRuleId, recordId, revision: revision as number } : undefined;
}

/** Rule ids are reused after a delete, so both the record and its revision have to match. */
export function checkShownRule(sql: SqlStorage, shown: ShownRule | null): RuleTestError | null {
  if (!shown) return null;
  const stored = sql.exec<{ record_id: string; revision: number }>(
    "SELECT record_id, revision FROM rule WHERE id = ?", shown.ruleId).toArray()[0];
  return stored?.record_id === shown.recordId && stored.revision === shown.revision ? null : "force_rule_changed";
}
