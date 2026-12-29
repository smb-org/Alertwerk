import type { Rule } from "../../shared/types";
import { ApiError, historyError, request } from "../data/api";
import { draftKey } from "./kept-drafts";
import { hasPersonalTable } from "./personal-media-draft";
import { rulePayload } from "./rule-draft";
import { personTestError } from "./rule-test-person";
import type { MutationResult, MutationVariables, RuleList } from "./rule-types";

export async function performRuleWrite(api: string, variables: MutationVariables): Promise<MutationResult> {
  const listPath = api + "/rules?event_type=" + encodeURIComponent(variables.eventType);
  if (variables.kind === "save") {
    const draft = variables.draft;
    const saved = await request<Rule>(draft.id > 0 ? api + "/rules/" + draft.id : api + "/rules", {
      method: draft.id > 0 ? "PUT" : "POST",
      body: { ...rulePayload(draft, variables.original), ...(variables.after ? { after_record_id: variables.after } : {}) }
    });
    try {
      const data = await request<RuleList>(listPath);
      // Der Server hat die Regeln darunter verschoben, ohne neue Revision: Ihre Entwürfe übernehmen nur die Stelle.
      if (variables.after) return { saved, rules: data.rules, before: data.rules };
      return variables.toFront ? await moveToFront(api, listPath, saved, data.rules, variables.toFront) : { saved, rules: data.rules };
    } catch {
      return { saved, ...(variables.toFront ? { atFront: false } : {}) };
    }
  }
  if (variables.kind === "toggle") {
    const saved = await request<unknown>(api + "/rules/" + variables.rule.id, { method: "PUT", body: variables.body });
    try {
      const data = await request<RuleList>(listPath);
      const current = data.rules.find((rule) => rule.id === variables.rule.id);
      return { ...(current ? { saved: current } : isRule(saved) ? { saved } : {}), rules: data.rules };
    } catch {
      return isRule(saved) ? { saved } : {};
    }
  }
  if (variables.kind === "delete") {
    await request(api + "/rules/" + variables.rule.id, {
      method: "DELETE",
      body: { expected_revision: variables.rule.revision, expected_record_id: variables.rule.record_id }
    });
    try {
      const data = await request<RuleList>(listPath);
      return { rules: data.rules };
    } catch {
      return {};
    }
  }
  return { rules: await reorderRules(api, variables) };
}

async function reorderRules(api: string, { eventType, ids, expectedRevisions, expectedRecordIds }:
  Pick<Extract<MutationVariables, { kind: "reorder" }>, "eventType" | "ids" | "expectedRevisions" | "expectedRecordIds">): Promise<Rule[]> {
  const data = await request<RuleList>(api + "/rules/reorder", {
    method: "POST",
    body: { event_type: eventType, ids, expected_revisions: expectedRevisions, expected_record_ids: expectedRecordIds }
  });
  return data.rules;
}

/**
 * Setzt die eben angelegte Regel nach vorn. Scheitert das, bleibt sie, wo sie ist: kein zweiter Versuch. `known` ist die Liste,
 * auf der die offenen Entwürfe beruhen.
 */
async function moveToFront(api: string, listPath: string, created: Rule, listed: Rule[], known: readonly Rule[]): Promise<MutationResult> {
  const isCreated = (rule: Rule) => rule.id === created.id && rule.record_id === created.record_id;
  const movable = (rules: Rule[]) => rules.filter((rule) => !rule.is_fallback && !rule.is_legacy_fallback);
  const atFront = (rules: Rule[]) => movable(rules).findIndex(isCreated) === 0;
  // Auch ohne eigenes Umsortieren kann der Server verschoben haben: Es zählt immer die zuletzt gelesene Liste.
  const result = (rules: Rule[]): MutationResult => ({ saved: rules.find(isCreated) ?? created, created, rules,
    before: [...known, created, ...listed].filter((rule) => onlyMoved(rule, rules)), atFront: atFront(rules) });
  if (atFront(listed) || !listed.some(isCreated)) return result(listed);
  try {
    return result(await reorderRules(api, {
      eventType: created.event_type,
      ids: [created.id, ...movable(listed).filter((rule) => !isCreated(rule)).map((rule) => rule.id)],
      expectedRevisions: Object.fromEntries(listed.map((rule) => [String(rule.id), rule.revision])),
      expectedRecordIds: Object.fromEntries(listed.map((rule) => [String(rule.id), rule.record_id]))
    }));
  } catch {
    // Vielleicht hat gerade jemand anderes sortiert, oder nur die Antwort ging verloren: Die Liste zeigt den heutigen Stand.
    return result(await request<RuleList>(listPath).then((data) => data.rules, () => listed));
  }
}

/** Ob sich eine Regel seither nur verschoben hat. Verglichen wird, was ein Speichern überschriebe. */
function onlyMoved(rule: Rule, after: readonly Rule[]): boolean {
  const content = (value: Rule) => JSON.stringify({ ...rulePayload(value), expected_revision: 0 });
  const next = after.find((item) => draftKey(item) === draftKey(rule));
  return next !== undefined && next.revision !== rule.revision && content(next) === content(rule);
}

export function applyWriteResult(previous: RuleList | undefined, variables: MutationVariables, result: MutationResult): RuleList {
  if (result.rules) return { rules: result.rules };
  const rules = [...(previous?.rules ?? [])];
  if (variables.kind === "delete") return { rules: rules.filter((rule) => rule.id !== variables.rule.id) };
  if (variables.kind === "save" && result.saved) {
    const withoutSaved = rules.filter((rule) => rule.id !== result.saved!.id);
    const fallback = withoutSaved.findIndex((rule) => rule.is_fallback || rule.is_legacy_fallback);
    const position = Number.isSafeInteger(result.saved.position)
      ? Math.min(Math.max(result.saved.position, 0), withoutSaved.length)
      : fallback < 0 ? withoutSaved.length : fallback;
    withoutSaved.splice(position, 0, result.saved);
    return { rules: withoutSaved };
  }
  if (variables.kind === "toggle") {
    const index = rules.findIndex((rule) => rule.id === variables.rule.id);
    if (index >= 0) rules[index] = { ...rules[index]!, enabled: !variables.rule.enabled };
  }
  return { rules };
}

export function isRule(value: unknown): value is Rule {
  return typeof value === "object" && value !== null && "id" in value && "event_type" in value && "revision" in value;
}

/** Die Regel, unter der eine Kopie stehen soll, gibt es nicht mehr. */
export const originalMissing = (error: unknown): boolean =>
  error instanceof ApiError && error.data?.fields?.[0]?.field === "after_record_id";

/** Eigener Satz für eine abgelehnte Kopie oder Regel mit „Video je Person“; `null` heißt: der übliche. */
export function ruleWriteErrorText(error: unknown, variables: MutationVariables): string | null {
  if (!(error instanceof ApiError)) return null;
  const rule = variables.kind === "save" ? variables.draft : variables.kind === "toggle" ? variables.rule : null;
  if (error.code === "body_too_large" && rule && hasPersonalTable(rule)) {
    return "Die Regel ist zu groß. Verteile die Personen auf zwei Regeln.";
  }
  if (originalMissing(error)) {
    return "Das Original wurde inzwischen gelöscht. Speichere noch einmal, dann steht die Kopie dort, wo neue Regeln hinkommen.";
  }
  const first = error.data?.fields?.[0];
  return (first?.code === "media_reference" || first?.code === "media_kind") && /^conditions\..*\.people\[/u.test(first.field ?? "")
    ? "Ein Video in „Video je Person“ fehlt. Öffne die Regel und wähle es ab oder hol es zurück." : null;
}

export function ruleError(error: unknown, fallback = "Die Regel konnte nicht gespeichert werden."): string {
  if (!(error instanceof Error)) return fallback;
  const history = historyError(error);
  if (history) return history;
  const person = personTestError(error);
  if (person) return person;
  if (error instanceof ApiError) {
    const first = error.data?.fields?.[0];
    if (first?.field === "as" && first.code === "include_gifts") {
      return "Der Haken für verschenkte Subs ist nicht gespeichert. Speichere die Regel und prüfe erneut.";
    }
    if (first?.field === "as" && first.code === "enum") return "Diese Testart gibt es nicht. Wähle „Als Sub“ oder „Als Geschenk“.";
    if (first?.field === "include_gifts") {
      return first.code === "boolean" ? "Der Haken für verschenkte Subs ist ungültig."
        : "Der Haken für verschenkte Subs gilt nur für Sub-Regeln, nicht für die übernommene Verlängerungsregel.";
    }
  }
  const messages: Record<string, string> = {
    not_authorized: "Für diese Aktion fehlt die Twitch-Autorisierung.",
    forbidden: "Du darfst diese Regel nicht ändern.",
    fallback_protected: "Die Sonst-Regel kann nicht gelöscht werden.",
    fallback_always_on: "Die Sonst-Regel bleibt immer aktiv.",
    weights_sum: "Die Varianten müssen zusammen 100 % ergeben.",
    actions_required: "Füge mindestens eine Aktion hinzu.",
    multiple_alert_actions: "Pro Variante ist nur eine Alert- oder Topfi-Aktion möglich.",
    always_playback_not_allowed: "Alert und Topfi gehören in eine Variante, nicht zu „Immer ausführen“.",
    invalid_event_type: "Dieser Ereignistyp ist nicht verfügbar.",
    revision_conflict: "Die Regel wurde zwischenzeitlich geändert. Lade sie neu.",
    record_identity_conflict: "Die Regel wurde zwischenzeitlich ersetzt. Lade sie neu.",
    request_failed: "Die Anfrage konnte nicht abgeschlossen werden."
  };
  return messages[error.message] ?? fallback;
}
