import type { AlertDocument, RuleEventType, Rule } from "../../shared/types";

export interface AlertChoice { id: number; name: string; revision?: number; doc?: AlertDocument }
export interface RuleList { rules: Rule[] }
export interface RuleListItem { id: number; name: string }
export interface CounterItem { name: string; label: string; value: number; goal: number | null }
export interface WebhookTarget { target_id: string; name: string; host: string }

export type ActionDraft = { type: string; [key: string]: unknown };

export type MutationVariables =
  | { kind: "save"; eventType: RuleEventType; event_type: RuleEventType; draft: Rule; original?: Rule;
      /** Eine neue Regel nach dem Anlegen an die erste Stelle setzen. */
      toFront?: true }
  | { kind: "toggle"; eventType: RuleEventType; event_type: RuleEventType; rule: Rule; body: Record<string, unknown> }
  | { kind: "delete"; eventType: RuleEventType; event_type: RuleEventType; rule: Rule }
  | { kind: "reorder"; eventType: RuleEventType; event_type: RuleEventType; ids: number[]; expectedRevisions: Record<string, number>;
      expectedRecordIds: Record<string, string | undefined> };

export interface MutationResult {
  saved?: Rule;
  rules?: Rule[];
  /** Nur nach dem Umsortieren einer neuen Regel: die Liste davor, um Entwürfe auf `rules` nachzuziehen. */
  before?: Rule[];
  /** Ob die neue Regel an erster Stelle steht; fehlt ohne `toFront`. */
  atFront?: boolean;
}
