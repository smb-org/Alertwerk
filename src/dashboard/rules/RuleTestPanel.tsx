import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type Ref } from "react";
import type { Rule } from "../../shared/types";
import { eventLabels } from "../labels";
import { RunActionsCheck } from "../live/RunActionsCheck";
import { TestValuesIcon } from "../live/TestValuesButton";
import { TestValuesDialog } from "../live/TestValuesDialog";
import { CloseButton } from "../shell/close-details";
import { Icon } from "../shell/icons";
import type { PersonalMediaPerson } from "../../shared/personal-media";
import { personLabel } from "./personal-media-draft";
import { actualText, historyText, verdictOfCheck, verdictText, type RuleCheckResult, type ShortVerdict } from "./rule-check";
import { effectiveTestPerson } from "./rule-test-person";
import { SUB_KIND_TYPES, type RuleTestInput, type RuleTestValues, type SubKind } from "./rule-test-values";
import { conditionText } from "./rule-summary";
import type { RuleListItem } from "./rule-types";
import type { RuleCheckState } from "./use-rule-check";

/** Ob die Regel mit den Testwerten greift: ohne Prüfung klar, oder das letzte Ergebnis und ob schon ein neues unterwegs ist. */
export type RuleAnswer = { verdict: ShortVerdict } | RuleCheckState & {
  /** Über ihr stehen eingeschaltete Regeln, oder das ist nicht bekannt; der Server prüft sie hier nicht mit. */
  above: boolean;
};

const toneIcons = { yes: "check", no: "close", note: "info" } as const;

/** Was neben den Testwerten steht. `reason` ist der ausführliche Satz dazu. */
function shortAnswer(answer: RuleAnswer, lists: RuleListItem[]): ShortVerdict & { reason?: string } {
  if ("verdict" in answer) return answer.verdict;
  const { outcome, above } = answer;
  if (!outcome) return { text: "wird geprüft …", tone: "note" };
  if (outcome.kind === "result") return verdictOfCheck(outcome.result, above, lists);
  return outcome.kind === "invalid" ? { text: "Entwurf unvollständig", tone: "note", reason: outcome.reason }
    : { text: "nicht prüfbar", tone: "note", reason: outcome.reason + " Klicken, um es erneut zu versuchen." };
}

/** Regeltest als Zeile oben rechts. Zustand und Anfragen liegen in RulesSection und `use-rule-check.ts`. */
export function RuleTestPanel({ target, pane, who, facts, answer, lists, forceValue, forceChoices, onForceChoice, includesGifts, giftTest, onTestAs,
  sideEffects, topfiByChance = false, runActions, onRunActions, dirty, confirmed, loaded, busy, testReady, testing, onSend,
  people, personId, onPerson, ruleKey, test, input, onInput, onReset }: {
  /** Die getestete Regel, wie sie hinter „für“ steht. */
  target: string; pane: "list" | "edit";
  /** Womit getestet wird: der Name, der bei Platzmangel kürzt, und dahinter die Werte. */
  who: string | null; facts: string[];
  /** `null`, solange keine Regel offen ist. */
  answer: RuleAnswer | null; lists: RuleListItem[]; forceValue: string; forceChoices: Rule["choices"];
  onForceChoice: (value: string) => void; includesGifts: boolean; giftTest: boolean; onTestAs: (value: "sub" | "gift") => void;
  /** Was der Test spielt, hat Zusatzaktionen. Ohne sie und ohne `topfiByChance` gibt es den Haken nicht. */
  sideEffects: boolean;
  /** Nur der Zufall entscheidet, ob Topfi an der Reihe ist; dann spricht es nur mit Haken. */
  topfiByChance?: boolean; runActions: boolean; onRunActions: (value: boolean) => void;
  /** Gezeigt wird ein ungespeicherter Entwurf: Prüfen geht, Abspielen nicht. */
  dirty: boolean; confirmed: boolean; loaded: boolean;
  busy: boolean; testReady: boolean; testing: boolean | undefined; onSend: () => Promise<void>;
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
  const details = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLElement>(null);
  const sendHintId = useId();
  const [editing, setEditing] = useState(false);
  // Wechselt die Regel von selbst, schließt ihr Fenster. Eine neue behält es beim ersten Speichern, wie ihre Werte.
  const [seenRuleKey, setSeenRuleKey] = useState(ruleKey);
  if (seenRuleKey !== ruleKey) {
    setSeenRuleKey(ruleKey);
    if (seenRuleKey !== null) setEditing(false);
  }
  const short = answer && shortAnswer(answer, lists);
  const checked = answer && "outcome" in answer ? answer : null;
  const pending = checked?.pending ?? false;
  const result = checked?.outcome?.kind === "result" ? checked.outcome.result : null;
  // Auf- und zugeklappt wird nur von Hand.
  const open = checked?.open ?? false;
  const show = checked?.show;
  useEffect(() => { if (open) heading.current?.focus({ preventScroll: true }); }, [open]);
  useEffect(() => {
    if (!open) return;
    // Wie bei jedem Fenster schließt ein Klick daneben. Die Testzeile gehört dazu, Dialoge zählen nicht als daneben.
    const closeOutside = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest("dialog") && !bar.current?.contains(event.target)) show?.(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [open, show]);
  /** Das Ergebnis; ist es kein Knopf, der Text mit den Testwerten. */
  function focusTrigger() {
    (details.current ?? values.current)?.focus({ preventScroll: true });
  }
  // Verschwindet das Ergebnis unter dem Fokus, etwa mit der letzten Bedingung, bleibt er in der Zeile.
  const focused = useRef<Element | null>(null);
  const clickable = result !== null || checked?.outcome?.kind === "failed";
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    focusTrigger();
  }, [clickable, open]);
  function close() {
    focusTrigger();
    show?.(false);
  }
  const title = "Testwerte einstellen für " + target + ": " + [who, ...facts].filter(Boolean).join(" · ");
  const content = short && <>
    {/* Ein altes Ergebnis gilt nicht mehr, sobald ein neues unterwegs ist: Dann steht vor dem Text weder Haken noch Kreuz. */}
    <span className="test-tone" data-tone={pending ? "note" : short.tone}><Icon name={pending ? "clock" : toneIcons[short.tone]} size={16} /></span>
    <span className="test-answer-text">{short.text}</span>
  </>;
  const hint = pending ? "Wird geprüft …" : short?.reason ?? short?.text;
  return <div className="test-bar" ref={bar} data-rule-test-bar data-pane={pane} onKeyDown={(event) => {
    if (event.key === "Escape" && open) close();
  }}>
    <button type="button" ref={values} className="link-plain test-values" data-test-summary aria-haspopup="dialog" aria-label={title} title={title}
      // Safari gibt Knöpfen beim Klick keinen Fokus; das Fenster gibt ihn beim Schließen hierher zurück.
      onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setEditing(true); }}>
      <TestValuesIcon />
      {/* Zuerst kürzt der Name. Höchstens 12 schmale Zeichen bleiben, ein kurzer Name braucht nie mehr Platz als er hat. */}
      {who && <span className="test-name" style={{ minWidth: String(Math.min(who.length, 12) * 0.45) + "ch" }}>{who}</span>}
      {facts.length > 0 && <span className="test-facts">{(who ? " · " : "") + facts.join(" · ")}</span>}
    </button>
    {short && <div className="test-act test-answer" onFocus={(event: FocusEvent) => { focused.current = event.target; }}
      onBlur={() => { focused.current = null; }}>
      {/* Während einer Prüfung bleibt der Text stehen, angesagt wird also nur ein neues Ergebnis. */}
      <div role="status" aria-busy={pending} data-rule-answer>
        {clickable ? <button type="button" ref={details} className="link-plain float-trigger" data-rule-check title={hint}
          {...(result ? { "aria-expanded": open } : {})}
          onClick={() => {
            if (result) checked!.show(!open);
            else if (!pending) checked!.retry();
          }}>{content}</button>
          : <span className="test-answer-plain" title={hint}>{content}</span>}
      </div>
      {open && result && <CheckDetails result={result} above={checked!.above} pending={pending} counting={checked!.counting} lists={lists} heading={heading} onClose={close} />}
    </div>}
    <div className="test-act">
      <button type="button" className="btn-primary" data-rule-test-send data-quiet={dirty || undefined}
        disabled={!testReady || busy || Boolean(testing)}
        aria-busy={testing ?? false} aria-describedby={sendHintId}
        onClick={() => { void onSend(); }}>In OBS abspielen</button>
      <div className="test-hint" id={sendHintId} data-rule-send-hint>
        {dirty ? "Zum Abspielen erst speichern" : !confirmed && loaded ? "Regeln werden gerade aktualisiert."
          : topfiByChance && !runActions ? "Fällt die Wahl auf Topfi, spielt der Ersatz-Alert." : ""}
      </div>
    </div>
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
        {(sideEffects || topfiByChance) && <RunActionsCheck topfi={topfiByChance} className="lv-check" data-run-actions checked={runActions} onChange={onRunActions} />}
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

/** Das Ergebnis im Einzelnen: je Bedingung, der Vergleich mit echten Ereignissen und was die Prüfung offen lässt. */
function CheckDetails({ result, above, pending, counting, lists, heading, onClose }: {
  result: RuleCheckResult; above: boolean; pending: boolean; counting: boolean; lists: RuleListItem[]; heading: Ref<HTMLElement>; onClose: () => void;
}) {
  const { verdict, open } = verdictText(result, above);
  const { rule, history, text } = result;
  return <div className="test-pop float" aria-busy={pending}>
    <CloseButton onClose={onClose} />
    <div data-rule-results>
      <p className="check-summary">
        <b ref={heading} className="float-title" tabIndex={-1} data-rule-verdict>{verdict}</b>
        {open && <span>{open}</span>}
        <span>{result.draft ? "Geprüft: ungespeicherter Entwurf" : "Geprüft: gespeicherte Regel"}</span>
        {/* Die Zeile steht vom Aufklappen an da, so rückt nichts nach. */}
        {counting ? <span data-rule-history>Echte Ereignisse: wird geprüft …</span> : history && <span data-rule-history title={"Die letzten " + String(history.limit) +
          " echten Ereignisse, ohne Tests. Reihenfolge, Cooldown und Zufall zählen nicht."}>{historyText(history)}</span>}
        {text && <span data-rule-text>{(result.delegated ? "Text im Ersatz-Alert: „" : "Text im Alert: „") + text + "“"}</span>}
      </p>
      {result.conditions.map((item, index) => {
        const condition = rule.conditions.all[index];
        const was = condition ? actualText(rule.event_type, condition, item.actual) : "";
        return <div className="condition-result" key={item.field + ":" + index}>
          <span>{condition ? conditionText(rule.event_type, condition, lists) : "Bedingung " + String(index + 1)}
            {was && <small>{was}</small>}</span>
          <strong data-match={String(item.matched)}><Icon name={item.matched ? "check" : "close"} size={14} />
            {item.matched ? "passt" : "passt nicht"}</strong>
        </div>;
      })}
    </div>
  </div>;
}
