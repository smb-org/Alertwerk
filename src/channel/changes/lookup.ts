import { mediaKindsForValidation } from "../../media";
import { validateComposition } from "../../shared/compose";
import { isPersonalMediaCondition } from "../../shared/personal-media";
import { docMediaIds } from "../config-transfer";
import { isRecord, parseJson } from "../helpers";
import type { ChangeContext } from "./context";

/**
 * Where the references of a rule or an alert are looked up: saving asks the tables, the plan of a restore asks the state
 * there will be afterwards.
 */
export interface ReferenceLookup {
  alertExists(id: number): boolean;
  listExists(id: number): boolean;
  /** Null for a medium that does not exist or is in the trash. */
  mediaKind(id: number): string | null;
  /** The name belongs to a deleted counter. */
  counterReserved(name: string): boolean;
  webhookExists(id: string): boolean;
}

/** What there is right now. */
export function tableLookup(ctx: Pick<ChangeContext, "sql" | "readKv">,
  webhookTargets: () => ReadonlyArray<{ id: string }>): ReferenceLookup {
  const exists = (query: string, id: number): boolean =>
    Number.isSafeInteger(id) && ctx.sql.exec(query, id).toArray().length > 0;
  return {
    alertExists: (id) => exists("SELECT 1 FROM alert WHERE id = ?", id),
    listExists: (id) => exists("SELECT 1 FROM user_list WHERE id = ?", id),
    mediaKind: (id) => mediaKindsForValidation(ctx.sql.exec<{ id: number; kind: string; pending_deletion: number }>(
      "SELECT id, kind, pending_deletion FROM media WHERE id = ?", id).toArray()).get(id) ?? null,
    counterReserved: (name) => {
      const names = parseJson(ctx.readKv("counter_name_tombstones"));
      return Array.isArray(names) && names.includes(name);
    },
    webhookExists: (id) => webhookTargets().some((target) => target.id === id)
  };
}

/** The first reference of a rule that leads nowhere, or null. */
export function validateRuleReferences(lookup: ReferenceLookup, conditions: { all: ReadonlyArray<{ op: string; value?: unknown }> },
  always: unknown, choices: unknown): { field: string; code: string } | null {
  for (const [index, condition] of conditions.all.entries()) {
    if (isPersonalMediaCondition(condition)) {
      const error = personalMediaReference(lookup, condition.value, `conditions.all[${String(index)}].value`);
      if (error) return error;
    }
    if (condition.op !== "in_list" && condition.op !== "not_in_list") continue;
    const listId = isRecord(condition.value) ? condition.value.list_id : null;
    if (!lookup.listExists(listId as number)) {
      return { field: `conditions.all[${String(index)}].value.list_id`, code: "reference" };
    }
  }
  const groups: unknown[][] = [Array.isArray(always) ? always : [], ...(Array.isArray(choices) ? choices.map((item: unknown) =>
    isRecord(item) && Array.isArray(item.actions) ? item.actions as unknown[] : []) : [])];
  for (const [groupIndex, actions] of groups.entries()) for (const [actionIndex, action] of actions.entries()) {
    if (!isRecord(action)) continue;
    const path = groupIndex === 0 ? `always_actions[${String(actionIndex)}]`
      : `choices[${String(groupIndex - 1)}].actions[${String(actionIndex)}]`;
    const counter = action.type === "counter" ? action.counter : action.type === "ignore" ? action.count_as : null;
    if (typeof counter === "string" && lookup.counterReserved(counter)) {
      return { field: `${path}.${action.type === "counter" ? "counter" : "count_as"}`, code: "counter_deleted" };
    }
    const alertId = action.type === "alert" ? action.alert_id : action.type === "topfi" ? action.fallback_alert_id : null;
    if (alertId !== null && !lookup.alertExists(alertId as number)) return { field: path, code: "alert_reference" };
    if (action.type === "webhook" && (typeof action.target_id !== "string" || !lookup.webhookExists(action.target_id))) {
      return { field: `${path}.target_id`, code: "webhook_target_reference" };
    }
  }
  return null;
}

/**
 * The first video of a person table that is missing, in the trash or no video. Walks the value as it stands, not
 * through `readPersonalMedia`, which would shift the indices of the path. Every video is looked up once, however many
 * people share it.
 */
function personalMediaReference(lookup: ReferenceLookup, value: unknown, path: string): { field: string; code: string } | null {
  const people: unknown[] = isRecord(value) && Array.isArray(value.people) ? value.people : [];
  const videos = new Set<unknown>();
  for (const [personIndex, person] of people.entries()) {
    const ids: unknown[] = isRecord(person) && Array.isArray(person.media_ids) ? person.media_ids : [];
    for (const [index, id] of ids.entries()) {
      if (videos.has(id)) continue;
      const kind = Number.isSafeInteger(id) ? lookup.mediaKind(id as number) : null;
      if (kind !== "video") {
        return { field: `${path}.people[${String(personIndex)}].media_ids[${String(index)}]`,
          code: kind === null ? "media_reference" : "media_kind" };
      }
      videos.add(id);
    }
  }
  return null;
}

/** `validateComposition` with the kinds of all media the document names. */
export function validateAlertDocument(lookup: ReferenceLookup, doc: unknown): ReturnType<typeof validateComposition> {
  const kinds = new Map<number, string>();
  for (const id of docMediaIds(doc)) {
    const kind = lookup.mediaKind(id);
    if (kind !== null) kinds.set(id, kind);
  }
  return validateComposition(doc, kinds);
}
