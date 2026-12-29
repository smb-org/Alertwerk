/**
 * Ob eine Regel mit den Testwerten greift: was an `…/preview` geht, was daraus zurückkommt und wie es in Worten heißt. Ohne React.
 */
import { mergeGiftRules } from "../../shared/gift-rules";
import type { Rule, RuleCondition, RuleEventType } from "../../shared/types";
import { fieldForCondition } from "../../shared/catalog";
import { hasPersonalTable, personalPeople, visibleConditions } from "./personal-media-draft";
import { isListCondition } from "./rule-conditions";
import { rulePayload } from "./rule-draft";
import { isPlaybackAction, previewOfRule, shownChoiceIndex } from "./rule-preview";
import { conditionText, conditionValueText } from "./rule-summary";
import type { RuleDraft, RuleListItem } from "./rule-types";

export interface RuleCheckResult {
  conditions: Array<{ field: string; matched: boolean; actual?: unknown }>; matched: boolean;
  /** Der Text, den der Server für den Alert erzeugt; `null`, wenn keiner spielt. */
  text: string | null;
  /** Die geprüfte Regel samt Bedingungen, wie der Server sie bekam. */
  rule: Rule;
  /** Passt, spielt aber keinen Alert. */
  silent: boolean;
  /** Den Alert spielt Topfi. */
  delegated: boolean;
  /** Geprüft wurde der ungespeicherte Entwurf. */
  draft: boolean;
  history?: { limit: number; checked: number; matched: number; unknown: number } | undefined;
}

/** Eine Prüfung: Weg und Rumpf der Anfrage und die Regel, die sie meint. */
export interface RuleCheck { path: string; body: Record<string, unknown>; rule: Rule; draft: boolean }

/** Antwort von `…/rules/[:id/]preview`, soweit sie gebraucht wird. */
export interface RuleCheckReply {
  matched: boolean; delegated_to_topfi?: boolean; conditions?: Array<{ field: string; matched: boolean }>; text?: string | null;
  history?: RuleCheckResult["history"]; plan?: { actions: Rule["always_actions"] };
  decision?: { trace?: { rules: Array<{ conditions: Array<{ actual: unknown }> }> } };
}

/** `saved` ist die gespeicherte Regel, `null` bei einer neuen; mit `draft` wird statt ihrer `rule` geprüft. */
export function ruleCheck({ rule, saved, draft, forcedChoice, gift, fields }: {
  rule: Rule; saved: Rule | null; draft: boolean; forcedChoice: number | null; gift: boolean; fields: Record<string, unknown>;
}): RuleCheck {
  const sent = draft ? rulePayload(rule, saved ?? undefined) as unknown as Rule : null;
  // Geprüft wird die Variante, die die Vorschau zeigt, sonst fiele der Text auf eine zufällige. Sie zählt in dem, was der
  // Server bekommt: Eine leere Verzweigung steht im Editor als „Nichts“.
  const choice = shownChoiceIndex(sent ?? rule, forcedChoice);
  return {
    path: "/rules/" + (saved ? String(saved.id) + "/" : "") + "preview", draft,
    rule: { ...rule, conditions: (sent ?? rulePayload(rule) as unknown as Rule).conditions },
    body: { ...(choice === null ? {} : { force_choice: choice }), ...(gift ? { as: "gift" } : {}), ...(sent ? { draft: sent } : {}), fields }
  };
}

export function readRuleCheck({ rule, draft }: RuleCheck, reply: RuleCheckReply): RuleCheckResult {
  const actual = reply.decision?.trace?.rules[0]?.conditions;
  return {
    conditions: (reply.conditions ?? []).map((item, index) => ({ ...item, actual: actual?.[index]?.actual })),
    matched: reply.matched, text: reply.text ?? null, rule, draft, history: reply.history,
    silent: Boolean(reply.plan) && !reply.plan!.actions.some(isPlaybackAction), delegated: Boolean(reply.delegated_to_topfi)
  };
}

/** Was der Server aus dem laufenden Stream liest: ob er läuft und die Zähler der Session, die mit ihm neu beginnt. */
const LIVE_FIELDS = new Set(["ctx.is_live", "ctx.session_count", "ctx.session_amount"]);

/** Ob das Ergebnis ein anderes sein kann, sobald der Stream beginnt oder endet. */
export function dependsOnLive(rule: Rule): boolean {
  return rule.conditions.all.some((condition) => LIVE_FIELDS.has(condition.field));
}

/** Der Alert, dessen Text der Server erzeugt: der gespielte oder der Ersatz-Alert von Topfi; `null` ohne beide. */
export function textAlertId(rule: Rule, forcedChoice: number | null): number | null {
  const shown = previewOfRule(rule, forcedChoice);
  return shown.kind === "alert" ? shown.alert_id : shown.kind === "topfi" ? shown.fallback_alert_id : null;
}

/**
 * Ob über der Regel eingeschaltete Regeln stehen, die vor ihr passen könnten. `own` sind die Regeln ihrer Art, `gifts` und `subs` die
 * der verschenkten Subs und der Subs. Ein verschenktes Sub durchläuft beide (`gift`: Test als Geschenk). `undefined` heißt nicht
 * geladen: Entscheidet diese Liste mit, könnte dort eine Regel stehen, also `true`.
 */
export function hasRulesAbove(rule: RuleDraft, { own, gifts, subs, gift }: {
  own: readonly Rule[] | undefined; gifts: readonly Rule[] | undefined; subs: readonly Rule[] | undefined; gift: boolean;
}): boolean {
  // Mitlaufende Sub-Regeln stehen nur über dem „Sonst“ der Geschenke.
  const subsAbove = rule.event_type === "channel.subscription.gift" && rule.is_fallback;
  if (!own || (gift && !gifts) || (subsAbove && !subs)) return true;
  const line = rule.id > 0 ? own.map((item) => item.id === rule.id ? rule : item) : withNewRule(rule, own);
  const order = gift ? mergeGiftRules(gifts!, line) : subsAbove ? mergeGiftRules(line, subs!) : line;
  return order.slice(0, Math.max(0, order.findIndex((item) => item.id === rule.id))).some((item) => item.enabled);
}

/** Eine neue Regel an der Stelle, die sie beim Speichern bekommt: unter ihrem Original, mit Tabelle vorn, sonst unten vor „Sonst“. */
function withNewRule(rule: RuleDraft, own: readonly Rule[]): Rule[] {
  const pinned = own.findIndex((item) => item.is_fallback || item.is_legacy_fallback);
  const end = pinned < 0 ? own.length : pinned;
  const original = rule.copy_of ? own.findIndex((item) => item.record_id === rule.copy_of) : -1;
  const at = original >= 0 ? Math.min(original + 1, end) : hasPersonalTable(rule) ? 0 : end;
  return [...own.slice(0, at), rule, ...own.slice(at)];
}

/** Die Antwort neben den Testwerten: ein kurzer Satz und ob er Ja, Nein oder nur einen Umstand meint. */
export interface ShortVerdict { text: string; tone: "yes" | "no" | "note" }

/** Die Antwort, für die es keine Prüfung braucht: ohne Bedingungen und mit der Tabelle „Video je Person“ allein, sonst `null`. */
export function verdictWithoutCheck(rule: Rule, above: boolean): ShortVerdict | null {
  if (visibleConditions(rule).length > 0) return null;
  if (hasPersonalTable(rule) && personalPeople(rule).length === 0) return misses(rule, "bei niemandem");
  // Ob der Cooldown gerade läuft, prüft hier niemand, also steht er dabei, und „immer“ gilt nicht.
  const cooldown = rule.cooldown_s > 0;
  const verdict = hasPersonalTable(rule) ? matches(rule, above, "greift bei den Personen der Liste", "bei den Personen der Liste greifen")
    : cooldown ? matches(rule, above, "greift", "greifen") : matches(rule, above, "greift immer", "immer greifen");
  return cooldown ? { ...verdict, text: verdict.text + ", außer im Cooldown" } : verdict;
}

export function verdictOfCheck({ rule, matched, conditions }: RuleCheckResult, above: boolean, lists: RuleListItem[]): ShortVerdict {
  if (matched) return matches(rule, above, "würde greifen", "greifen");
  const failed = conditions.flatMap((item, index) => item.matched ? [] : [index]);
  const first = rule.conditions.all[failed[0] ?? -1];
  const more = failed.length > 1 ? " und " + String(failed.length - 1) + " weitere" : "";
  return misses(rule, "nicht" + (first ? ": " + conditionText(rule.event_type, first, lists) + more : ""));
}

function matches(rule: Rule, above: boolean, on: string, off: string): ShortVerdict {
  return { text: (rule.enabled ? on : "ist aus, würde sonst " + off) + (above ? ", wenn keine Regel darüber passt" : ""),
    tone: rule.enabled ? "yes" : "note" };
}

function misses(rule: Rule, how: string): ShortVerdict {
  return { text: (rule.enabled ? "greift " : "ist aus, greift auch sonst ") + how, tone: "no" };
}

/** „12 von 40 hätten gepasst“; was sich nicht nachrechnen lässt, steht daneben. */
export function historyText(history: NonNullable<RuleCheckResult["history"]>): string {
  if (history.checked === 0) return "Noch keine echten Ereignisse dieser Art.";
  return String(history.matched) + " von " + String(history.checked) + " hätten gepasst" +
    (history.unknown > 0 ? ", " + String(history.unknown) + " nicht prüfbar" : "");
}

/** Das Gesamtergebnis in einem Satz, mit dem, was die Prüfung nicht weiß. */
export function verdictText({ rule, matched, silent, delegated, conditions }: RuleCheckResult, above: boolean):
  { verdict: string; open: string } {
  const failed = conditions.filter((condition) => !condition.matched).length;
  const verdict = !matched
    ? "Diese Regel würde nicht greifen" + (failed === 0 ? "." : ": " + String(failed) + " von " + String(conditions.length) +
      (conditions.length === 1 ? " Bedingung" : " Bedingungen") + (failed === 1 ? " passt" : " passen") + " nicht.")
    : (rule.enabled ? "Diese Regel würde greifen" : "Diese Regel ist aus. Eingeschaltet würde sie greifen") +
      (silent ? (rule.choices.length > 1 ? ", spielt in dieser Variante aber nichts ab." : ", spielt aber nichts ab.")
        : delegated ? ". Die Aktion geht an Topfi." : ".");
  const open = [above ? "Regeln darüber" : "", rule.cooldown_s > 0 ? "Cooldown" : ""].filter(Boolean).join(" und ");
  return { verdict: verdict + (!matched && !rule.enabled ? " Außerdem ist sie aus." : ""),
    open: open && "Nicht mitgeprüft: " + open + "." };
}

/** Der Ist-Wert, soweit er sich lesen lässt; Listen und IDs sagen nur passt oder nicht. */
export function actualText(eventType: RuleEventType, condition: RuleCondition, actual: unknown): string {
  if (actual === undefined || actual === null || isListCondition(condition) || condition.field.endsWith("_id") ||
      (typeof actual === "object" && !Array.isArray(actual))) return "";
  return "war: " + conditionValueText(actual, fieldForCondition(eventType, condition.field));
}
