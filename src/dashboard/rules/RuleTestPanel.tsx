import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { Rule, RuleCondition, RuleEventType } from "../../shared/types";
import { eventLabels } from "../labels";
import { RunActionsCheck } from "../live/RunActionsCheck";
import { TestValuesButton } from "../live/TestValuesButton";
import { TestValuesDialog } from "../live/TestValuesDialog";
import { CloseButton } from "../shell/close-details";
import { Icon } from "../shell/icons";
import type { PersonalMediaPerson } from "../../shared/personal-media";
import { personLabel } from "./personal-media-draft";
import { effectiveTestPerson } from "./rule-test-person";
import { isListCondition } from "./rule-conditions";
import { SUB_KIND_TYPES, type RuleTestInput, type RuleTestValues, type SubKind } from "./rule-test-values";
import { conditionText, conditionValueText } from "./rule-summary";
import type { RuleListItem } from "./rule-types";
import { fieldForCondition } from "../../shared/catalog";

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

/** Regeltest als Zeile oben rechts. Zustand und Anfragen liegen in RulesSection, weil jede Entwurfsänderung sie verwirft. */
export function RuleTestPanel({ target, pane, who, facts, preview, lists, forceValue, forceChoices, onForceChoice, includesGifts, giftTest, onTestAs,
  sideEffects, runActions, onRunActions, dirty, confirmed, checkable, loaded, busy, testReady, testing, onCheck, onSend,
  people, personId, onPerson, ruleKey, test, input, onInput, onReset }: {
  target: string; pane: "list" | "edit";
  /** Womit getestet wird: der Name, der bei Platzmangel kürzt, und dahinter die Werte. */
  who: string | null; facts: string[];
  preview: RuleCheckResult | null; lists: RuleListItem[]; forceValue: string; forceChoices: Rule["choices"];
  onForceChoice: (value: string) => void; includesGifts: boolean; giftTest: boolean; onTestAs: (value: "sub" | "gift") => void;
  /** Die getestete Regel hat Zusatzaktionen; ohne sie gibt es den Haken nicht. */
  sideEffects: boolean; runActions: boolean; onRunActions: (value: boolean) => void;
  /** Gezeigt wird ein ungespeicherter Entwurf: Prüfen geht, Abspielen nicht. */
  dirty: boolean; confirmed: boolean;
  /** Die gezeigte Regel hat Bedingungen neben der Tabelle „Video je Person“; ohne sie gibt es den Prüfknopf nicht. */
  checkable: boolean; loaded: boolean;
  busy: boolean; testReady: boolean; testing: boolean | undefined; onCheck: () => Promise<void>; onSend: () => Promise<void>;
  /** Personen der Tabelle „Video je Person“; ohne sie gibt es die Auswahl nicht. */
  people: readonly PersonalMediaPerson[]; personId: string | null; onPerson: (userId: string) => void;
  /** Die gespeicherte Regel, der die eigenen Testwerte gehören; `null` bei einer neuen. */
  ruleKey: string | null;
  test: RuleTestValues; input: RuleTestInput; onInput: (input: RuleTestInput) => void;
  /** Setzt alles zurück, was das Fenster einstellt. */
  onReset: () => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const values = useRef<HTMLButtonElement>(null);
  const check = useRef<HTMLButtonElement>(null);
  const verdict = useRef<HTMLElement>(null);
  const sendHintId = useId();
  const [editing, setEditing] = useState(false);
  // Wechselt die Regel von selbst, schließt ihr Fenster. Eine neue behält es beim ersten Speichern, wie ihre Werte.
  const [seenRuleKey, setSeenRuleKey] = useState(ruleKey);
  if (seenRuleKey !== ruleKey) {
    setSeenRuleKey(ruleKey);
    if (seenRuleKey !== null) setEditing(false);
  }
  // Jedes neue Ergebnis klappt auf, bis man genau dieses schließt.
  const [closed, setClosed] = useState<RuleCheckResult | null>(null);
  const open = checkable && preview !== null && closed !== preview;
  // Wer geprüft hat, steht danach auf dem Ergebnis; Escape bringt ihn zurück.
  useEffect(() => { if (preview) verdict.current?.focus(); }, [preview]);
  useEffect(() => {
    if (!open) return;
    // Wie bei jedem Fenster schließt ein Klick daneben. Die Testzeile gehört dazu, Dialoge zählen nicht als daneben.
    const closeOutside = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest("dialog") && !bar.current?.contains(event.target)) setClosed(preview);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [open, preview]);
  // Verschwinden Ergebnis oder Prüfknopf unter dem Fokus, etwa mit der letzten Bedingung, bleibt er in der Zeile.
  const focused = useRef<HTMLElement | null>(null);
  const keepFocus = {
    onFocus: (event: FocusEvent<HTMLElement>) => { focused.current = event.currentTarget; },
    onBlur: () => { focused.current = null; }
  };
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    focusTrigger();
  }, [preview, checkable]);
  /** Der Prüfknopf; fehlt er oder ist er gerade gesperrt, der Text mit den Testwerten. */
  function focusTrigger() {
    (check.current?.disabled === false ? check.current : values.current)?.focus({ preventScroll: true });
  }
  function close() {
    focusTrigger();
    setClosed(preview);
  }
  const waiting = !confirmed && loaded ? "Regeln werden gerade aktualisiert." : "";
  const title = "Test " + target + ": " + [who, ...facts].filter(Boolean).join(" · ");
  return <div className="test-bar" ref={bar} data-rule-test-bar data-pane={pane} onKeyDown={(event) => {
    if (event.key === "Escape" && open) close();
  }}>
    <button type="button" ref={values} className="link-plain test-values" data-test-summary aria-haspopup="dialog" aria-label={title} title={title}
      onClick={() => setEditing(true)}>
      {/* Zuerst kürzt der Name. Höchstens 12 schmale Zeichen bleiben, ein kurzer Name braucht nie mehr Platz als er hat. */}
      {who && <span className="test-name" style={{ minWidth: String(Math.min(who.length, 12) * 0.45) + "ch" }}>{who}</span>}
      {facts.length > 0 && <span className="test-facts">{(who ? " · " : "") + facts.join(" · ")}</span>}
    </button>
    {checkable && <div className="test-act">
      <button type="button" ref={check} className="link-plain float-trigger" aria-expanded={open} data-rule-check
        title="Spielt nichts ab." disabled={!confirmed || busy} {...keepFocus}
        onClick={() => { void onCheck(); }}>Würde die Regel greifen?</button>
      <div className="test-hint" data-rule-check-hint role="status" aria-live="polite">
        {waiting || (preview?.history ? (preview.draft ? "Entwurf: " : "") + historyText(preview.history)
          : dirty ? "Prüft den ungespeicherten Entwurf." : "")}
      </div>
      {open && <div className="test-pop float">
        <CloseButton onClose={close} />
        <div data-rule-results>
          <p className="check-summary">
            <b ref={verdict} className="float-title" tabIndex={-1} data-rule-verdict {...keepFocus}>{verdictText(preview).verdict}</b>
            {verdictText(preview).open && <span>{verdictText(preview).open}</span>}
            <span>{preview.draft ? "Geprüft: ungespeicherter Entwurf" : "Geprüft: gespeicherte Regel"}</span>
            {preview.history && <span data-rule-history title={"Die letzten " + String(preview.history.limit) +
              " echten Ereignisse, ohne Tests. Reihenfolge, Cooldown und Zufall zählen nicht."}>{historyText(preview.history)}</span>}
          </p>
          {preview.conditions.map((result, index) => {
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
      </div>}
    </div>}
    <div className="test-act">
      <button type="button" className="btn-primary" data-rule-test-send data-quiet={dirty || undefined}
        disabled={!testReady || busy || Boolean(testing)}
        aria-busy={testing ?? false} aria-describedby={sendHintId}
        onClick={() => { void onSend(); }}>In OBS abspielen</button>
      <div className="test-hint" id={sendHintId} data-rule-send-hint>
        {dirty ? "Zum Abspielen erst speichern" : checkable ? "" : waiting}
      </div>
    </div>
    <TestValuesButton label="Testwerte einstellen" onClick={() => setEditing(true)} />
    {editing && <TestValuesDialog type={test.type} values={input.values} defaults={test.defaults} hidden={test.hidden}
      onChange={(next) => onInput({ ...input, values: next })} onReset={onReset} onClose={() => setEditing(false)}
      below={<>
        <label><span>Variante</span><select data-force-choice value={forceValue}
          onChange={(event) => onForceChoice(event.currentTarget.value)}>
          <option value="">Zufällig wählen</option>
          {forceChoices.map((choice, index) => <option key={index} value={index}>
            {"Variante " + String(index + 1) + " (" + String(choice.weight_pct) + " %)"}
          </option>)}
        </select></label>
        {sideEffects && <RunActionsCheck className="lv-check" data-run-actions checked={runActions} onChange={onRunActions} />}
      </>}>
      {/* Was die Felder bestimmt, steht über ihnen. */}
      {includesGifts && <fieldset className="test-as" data-test-as-group>
        <legend>Testen als</legend>
        <label className="property-check"><input type="radio" name="rule-test-as" data-test-as="sub" checked={!giftTest}
          onChange={() => onTestAs("sub")} />Als Sub</label>
        <label className="property-check"><input type="radio" name="rule-test-as" data-test-as="gift" checked={giftTest}
          onChange={() => onTestAs("gift")} />Als Geschenk</label>
      </fieldset>}
      {test.kind && <fieldset className="test-as">
        <legend>Art</legend>
        {(Object.keys(SUB_KIND_TYPES) as SubKind[]).map((kind) => <label className="property-check" key={kind}>
          <input type="radio" name="rule-test-kind" data-test-kind={kind} checked={test.kind === kind}
            onChange={() => onInput({ ...input, kind: kind === test.presetKind ? null : kind })} />{eventLabels[SUB_KIND_TYPES[kind]]}</label>)}
      </fieldset>}
      {people.length > 0 && <label><span>Person</span><select data-test-person value={effectiveTestPerson(people, personId)!.user_id}
        onChange={(event) => onPerson(event.currentTarget.value)}>
        {people.map((person) => <option key={person.user_id} value={person.user_id}>{personLabel(person)}</option>)}
      </select></label>}
    </TestValuesDialog>}
  </div>;
}
