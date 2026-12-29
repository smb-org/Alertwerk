import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { Rule, RuleCondition, RuleEventType } from "../../shared/types";
import { eventLabels } from "../labels";
import { RunActionsCheck } from "../live/RunActionsCheck";
import { testFields } from "../live/test-values";
import { TestValuesButton } from "../live/TestValuesButton";
import { TestValuesDialog } from "../live/TestValuesDialog";
import { CloseButton } from "../shell/close-details";
import { Icon } from "../shell/icons";
import type { PersonalMediaPerson } from "../../shared/personal-media";
import { personLabel } from "./personal-media-draft";
import { effectiveTestPerson } from "./rule-test-person";
import { isListCondition } from "./rule-conditions";
import { NO_TEST_INPUT, SUB_KIND_TYPES, type RuleTestInput, type RuleTestValues, type SubKind } from "./rule-test-values";
import { conditionText, conditionValueText } from "./rule-summary";
import type { RuleListItem } from "./rule-types";
import { fieldForCondition, type FieldDescriptor } from "../../shared/catalog";

export interface RuleCheckResult {
  conditions: Array<{ field: string; matched: boolean; actual?: unknown }>; text: string; matched: boolean;
  /** Die geprüfte Regel samt Bedingungen, wie der Server sie bekam. */
  rule: Rule;
  /** Passt, spielt aber keinen Alert. */
  silent: boolean;
  /** Über ihr stehen eingeschaltete Regeln; die prüft der Server hier nicht mit. */
  below: boolean;
  /** Den Alert spielt Topfi. */
  delegated: boolean;
  /** Geprüft wurde der ungespeicherte Entwurf. */
  draft: boolean;
  history?: { limit: number; checked: number; matched: number; unknown: number } | undefined;
}

/** „12 von 40 hätten gepasst“; was sich nicht nachrechnen lässt, steht daneben. */
export function historyText(history: NonNullable<RuleCheckResult["history"]>): string {
  if (history.checked === 0) return "Noch keine echten Ereignisse dieser Art.";
  return String(history.matched) + " von " + String(history.checked) + " hätten gepasst" +
    (history.unknown > 0 ? ", " + String(history.unknown) + " nicht prüfbar" : "");
}

/** Das Gesamtergebnis in einem Satz, mit dem, was die Prüfung nicht weiß. */
export function verdictText({ rule, matched, silent, delegated, below, conditions }: RuleCheckResult): { verdict: string; open: string } {
  const failed = conditions.filter((condition) => !condition.matched).length;
  const verdict = !matched
    ? "Diese Regel würde nicht greifen" + (failed === 0 ? "." : ": " + String(failed) + " von " + String(conditions.length) +
      (conditions.length === 1 ? " Bedingung" : " Bedingungen") + (failed === 1 ? " passt" : " passen") + " nicht.")
    : (rule.enabled ? "Diese Regel würde greifen" : "Diese Regel ist aus. Eingeschaltet würde sie greifen") +
      (silent ? (rule.choices.length > 1 ? ", spielt in dieser Variante aber nichts ab." : ", spielt aber nichts ab.")
        : delegated ? ". Die Aktion geht an Topfi." : ".");
  const open = [below ? "Regeln darüber" : "", rule.cooldown_s > 0 ? "Cooldown" : ""].filter(Boolean).join(" und ");
  return { verdict: verdict + (!matched && !rule.enabled ? " Außerdem ist sie aus." : ""),
    open: open && "Nicht mitgeprüft: " + open + "." };
}

/** Der Ist-Wert, soweit er sich lesen lässt; Listen und IDs sagen nur passt oder nicht. */
function actualText(eventType: RuleEventType, condition: RuleCondition, actual: unknown): string {
  if (actual === undefined || actual === null || isListCondition(condition) || condition.field.endsWith("_id") ||
      (typeof actual === "object" && !Array.isArray(actual))) return "";
  return "war: " + conditionValueText(actual, fieldForCondition(eventType, condition.field));
}

/** Die Testwerte in wenigen Worten, etwa „Anzahl Raider 5“; selbst eingestellte gehen vor. */
export function testSummary({ fields: values, own }: Pick<RuleTestValues, "fields" | "own">, fields: FieldDescriptor[]): string {
  if (own.length > 0) return "eigene Werte: " + own.slice(0, 2).join(", ") + (own.length > 2 ? " …" : "");
  const parts = Object.entries(values).flatMap(([key, value]) => {
    const label = fields.find((field) => field.field === key || field.field === "twitch." + key)?.label;
    return label && (typeof value === "string" || typeof value === "number") ? [label + " " + String(value)] : [];
  });
  return parts.length > 0 ? parts.slice(0, 2).join(", ") : "Beispielwerte";
}

/** Regeltest als Zeile oben rechts. Zustand und Anfragen liegen in RulesSection, weil jede Entwurfsänderung sie verwirft. */
export function RuleTestPanel({ target, pane, summary, preview, lists, forceValue, forceChoices, onForceChoice, includesGifts, giftTest, onTestAs,
  sideEffects, runActions, onRunActions, dirty, confirmed, checkable, loaded, busy, testReady, testing, onCheck, onSend,
  people = [], personId = null, onPerson, ruleKey = null, test, input = NO_TEST_INPUT, onInput }: {
  target: string; pane: "list" | "edit"; summary: string; preview: RuleCheckResult | null; lists: RuleListItem[]; forceValue: string; forceChoices: Rule["choices"];
  onForceChoice: (value: string) => void; includesGifts: boolean; giftTest: boolean; onTestAs: (value: "sub" | "gift") => void;
  /** Die getestete Regel hat Zusatzaktionen; ohne sie gibt es den Haken nicht. */
  sideEffects: boolean; runActions: boolean; onRunActions: (value: boolean) => void; dirty: boolean; confirmed: boolean;
  /** Die gezeigte Regel hat Bedingungen; ohne sie gibt es den Prüfknopf nicht. */
  checkable: boolean; loaded: boolean;
  busy: boolean; testReady: boolean; testing: boolean | undefined; onCheck: () => Promise<void>; onSend: () => Promise<void>;
  /** Personen der Tabelle „Video je Person“; ohne sie gibt es die Auswahl nicht. */
  people?: readonly PersonalMediaPerson[] | undefined; personId?: string | null | undefined;
  onPerson?: ((userId: string) => void) | undefined;
  /** Die gespeicherte Regel, der die eigenen Testwerte gehören; `null` bei einer neuen. */
  ruleKey?: string | null | undefined;
  /** Für das Fenster „Testwerte“; ohne sie gibt es den Regler nicht. */
  test?: RuleTestValues | undefined; input?: RuleTestInput | undefined; onInput?: ((input: RuleTestInput) => void) | undefined;
}) {
  const values = useRef<HTMLDetailsElement>(null);
  const check = useRef<HTMLButtonElement>(null);
  const verdict = useRef<HTMLElement>(null);
  // Merkt sich den Klick: Safari gibt dem Knopf keinen Fokus, an dem man ihn erkennen könnte.
  const fromCheck = useRef(false);
  // Markiert „Bedingungen prüfen“ statt der Testwerte als Auslöser, solange das Ergebnis offen ist.
  const [openedByCheck, setByCheck] = useState(false);
  const byCheck = openedByCheck && checkable;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // Wechselt die Regel von selbst, schließt ihr Fenster. Eine neue behält es beim ersten Speichern, wie ihre Werte.
  const [seenRuleKey, setSeenRuleKey] = useState(ruleKey);
  if (seenRuleKey !== ruleKey) {
    setSeenRuleKey(ruleKey);
    if (seenRuleKey !== null) setEditing(false);
  }
  const pop = useRef<HTMLDivElement>(null);
  // Eine Kante des Fensters steht an der Kante seines Auslösers, solange es ins Bild passt.
  useLayoutEffect(() => {
    if (!open || !pop.current) return;
    const place = () => {
      const box = pop.current!, bar = box.closest(".test-bar")!.getBoundingClientRect();
      const trigger = (byCheck && check.current ? check.current : values.current!.querySelector("summary")!).getBoundingClientRect();
      const width = box.offsetWidth, edge = document.documentElement.clientWidth - 16;
      const left = trigger.left + width <= edge ? trigger.left : Math.min(trigger.right, edge) - width;
      box.style.left = `${String(Math.max(Math.min(16, trigger.left), left) - bar.left)}px`;
      box.style.right = "auto";
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, byCheck]);
  // Das Ergebnis steht unter den Testwerten: Nach dem Prüfen klappt es von selbst auf.
  useEffect(() => {
    if (!preview || !values.current) return;
    values.current.open = true;
    // Wer per Knopf geprüft hat, steht danach auf dem Ergebnis; Escape bringt ihn zurück.
    if (fromCheck.current) verdict.current?.focus();
    setByCheck(fromCheck.current);
  }, [preview]);
  // Verschwinden Ergebnis oder Prüfknopf unter dem Fokus, etwa mit der letzten Bedingung, geht er auf die Testwerte.
  const focused = useRef<HTMLElement | null>(null);
  const keepFocus = {
    onFocus: (event: FocusEvent<HTMLElement>) => { focused.current = event.currentTarget; },
    onBlur: () => { focused.current = null; }
  };
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    values.current?.querySelector("summary")?.focus({ preventScroll: true });
  }, [preview, checkable]);
  function close() {
    values.current!.open = false;
    ((fromCheck.current && check.current) || values.current!.querySelector("summary"))?.focus();
  }
  // Testwerte, „Bedingungen prüfen“ und „In OBS abspielen“ gehören zusammen: Ein Klick darauf lässt das Fenster offen.
  return <div className="test-bar" data-window-scope data-rule-test-bar data-pane={pane} onKeyDown={(event) => {
    if (event.key === "Escape" && values.current?.open) close();
  }}>
    <details className="test-values" ref={values} onToggle={(event) => {
      setOpen(event.currentTarget.open);
      if (!event.currentTarget.open) { setByCheck(false); fromCheck.current = false; }
    }}>
      {/* Nur der Name kürzt, die Testwerte bleiben lesbar. */}
      <summary className={byCheck ? undefined : "float-trigger"} title={"Test " + target + ": " + summary}><span className="test-title">
        <span className="test-name">Test {target}</span><span className="test-facts">: {summary}</span>
      </span></summary>
      <div className="test-pop float" ref={pop}>
        <CloseButton onClose={close} />
        {!preview && <h3 className="float-title">Testwerte</h3>}
        {/* Das Ergebnis steht oben in der Klappe, damit es ohne Rollen zu sehen ist. */}
        <div data-rule-results>
          {preview && <p className="check-summary">
            <b ref={verdict} className="float-title" tabIndex={-1} data-rule-verdict {...keepFocus}>{verdictText(preview).verdict}</b>
            {verdictText(preview).open && <span>{verdictText(preview).open}</span>}
            <span>{preview.draft ? "Geprüft: ungespeicherter Entwurf" : "Geprüft: gespeicherte Regel"}</span>
            {preview.history && <span data-rule-history title={"Die letzten " + String(preview.history.limit) +
              " echten Ereignisse, ohne Tests. Reihenfolge, Cooldown und Zufall zählen nicht."}>{historyText(preview.history)}</span>}
          </p>}
          {preview?.conditions.map((result, index) => {
            const condition = preview.rule.conditions.all[index];
            const was = condition ? actualText(preview.rule.event_type, condition, result.actual) : "";
            return <div className="condition-result" key={result.field + ":" + index}>
              <span>{condition ? conditionText(preview.rule.event_type, condition, lists) : "Bedingung " + String(index + 1)}
                {was && <small>{was}</small>}</span>
              <strong data-match={String(result.matched)}><Icon name={result.matched ? "check" : "close"} size={14} />
                {result.matched ? "passt" : "passt nicht"}</strong>
            </div>;
          })}
        </div>
        {people.length > 0 && <label>Person<select data-test-person value={effectiveTestPerson(people, personId)!.user_id}
          onChange={(event) => onPerson?.(event.currentTarget.value)}>
          {people.map((person) => <option key={person.user_id} value={person.user_id}>{personLabel(person)}</option>)}
        </select></label>}
        <label>Ausgang erzwingen<select data-force-choice value={forceValue}
          onChange={(event) => onForceChoice(event.currentTarget.value)}>
          <option value="">Zufällig wählen</option>
          {forceChoices.map((choice, index) => <option key={index} value={index}>
            {"Variante " + String(index + 1) + " (" + String(choice.weight_pct) + " %)"}
          </option>)}
        </select></label>
        {includesGifts && <fieldset className="test-as" data-test-as-group>
          <legend>Testen als</legend>
          <label className="property-check"><input type="radio" name="rule-test-as" data-test-as="sub" checked={!giftTest}
            onChange={() => onTestAs("sub")} />Als Sub</label>
          <label className="property-check"><input type="radio" name="rule-test-as" data-test-as="gift" checked={giftTest}
            onChange={() => onTestAs("gift")} />Als Geschenk</label>
        </fieldset>}
        {sideEffects && <RunActionsCheck className="property-check" data-run-actions checked={runActions} onChange={onRunActions} />}
      </div>
    </details>
    <div className="rule-check-hint" data-rule-check-hint role="status" aria-live="polite">
      {!confirmed && loaded ? "Regeln werden gerade aktualisiert."
        : preview?.history ? (preview.draft ? "Entwurf: " : "") + historyText(preview.history)
          : dirty && checkable ? "Prüft den ungespeicherten Entwurf." : ""}
    </div>
    {checkable && <button type="button" ref={check} className="link-plain float-trigger" aria-expanded={byCheck} data-rule-check
      title="Spielt nichts ab." disabled={!confirmed || busy} {...keepFocus}
      onClick={() => { fromCheck.current = true; void onCheck(); }}>Bedingungen prüfen</button>}
    <button type="button" className="btn-primary" data-rule-test-send data-quiet={dirty || undefined}
      disabled={!testReady || busy || Boolean(testing)}
      aria-busy={testing ?? false}
      onClick={() => { void onSend(); }}>In OBS abspielen</button>
    {test && testFields[test.type] && <TestValuesButton label="Testwerte einstellen" onClick={() => setEditing(true)} />}
    {test && editing && <TestValuesDialog type={test.type} values={input.values} defaults={test.defaults} hidden={test.hidden}
      onChange={(values) => onInput?.({ ...input, values })} onReset={() => onInput?.(NO_TEST_INPUT)} onClose={() => setEditing(false)}>
      {test.kind && <fieldset className="test-as">
        <legend>Art</legend>
        {(Object.keys(SUB_KIND_TYPES) as SubKind[]).map((kind) => <label className="property-check" key={kind}>
          <input type="radio" name="rule-test-kind" data-test-kind={kind} checked={test.kind === kind}
            onChange={() => onInput?.({ ...input, kind: kind === test.presetKind ? null : kind })} />{eventLabels[SUB_KIND_TYPES[kind]]}</label>)}
      </fieldset>}
    </TestValuesDialog>}
  </div>;
}
