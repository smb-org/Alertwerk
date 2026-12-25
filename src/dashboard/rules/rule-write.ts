import type { Rule } from "../../shared/types";
import { ApiError, historyError, request } from "../data/api";
import { rulePayload } from "./rule-draft";
import type { MutationResult, MutationVariables, RuleList } from "./rule-types";

export async function performRuleWrite(api: string, variables: MutationVariables): Promise<MutationResult> {
  const listPath = api + "/rules?event_type=" + encodeURIComponent(variables.eventType);
  if (variables.kind === "save") {
    const draft = variables.draft;
    const saved = await request<Rule>(draft.id > 0 ? api + "/rules/" + draft.id : api + "/rules", {
      method: draft.id > 0 ? "PUT" : "POST",
      body: rulePayload(draft, variables.original)
    });
    try {
      const data = await request<RuleList>(listPath);
      return { saved, rules: data.rules };
    } catch {
      return { saved };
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
  const data = await request<RuleList>(api + "/rules/reorder", {
    method: "POST",
    body: {
      event_type: variables.eventType,
      ids: variables.ids,
      expected_revisions: variables.expectedRevisions,
      expected_record_ids: variables.expectedRecordIds
    }
  });
  return { rules: data.rules };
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

export function ruleError(error: unknown): string {
  if (!(error instanceof Error)) return "Die Regel konnte nicht gespeichert werden.";
  const history = historyError(error);
  if (history) return history;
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
  return messages[error.message] ?? "Die Regel konnte nicht gespeichert werden.";
}
