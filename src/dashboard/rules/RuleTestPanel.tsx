import { useEffect, useRef } from "react";
import type { Rule } from "../../shared/types";
import type { FieldDescriptor } from "../../shared/catalog";

export interface RuleCheckResult { conditions: Array<{ field: string; matched: boolean }>; text: string; matched: boolean }

/** Die Testwerte in wenigen Worten, etwa „Anzahl Raider 5“. */
export function testSummary(values: Record<string, unknown>, fields: FieldDescriptor[]): string {
  const parts = Object.entries(values).flatMap(([key, value]) => {
    const label = fields.find((field) => field.field === key || field.field === "twitch." + key)?.label;
    return label && (typeof value === "string" || typeof value === "number") ? [label + " " + String(value)] : [];
  });
  return parts.length > 0 ? parts.slice(0, 2).join(", ") : "Beispielwerte";
}

/** Regeltest als Zeile oben rechts. Zustand und Anfragen liegen in RulesSection, weil jede Entwurfsänderung sie verwirft. */
export function RuleTestPanel({ target, pane, summary, preview, fields, forceValue, forceChoices, onForceChoice, includesGifts, giftTest, onTestAs,
  runActions, onRunActions, dirty, confirmed, loaded, busy, testReady, testing, onCheck, onSend }: {
  target: string; pane: "list" | "edit"; summary: string; preview: RuleCheckResult | null; fields: FieldDescriptor[]; forceValue: string; forceChoices: Rule["choices"];
  onForceChoice: (value: string) => void; includesGifts: boolean; giftTest: boolean; onTestAs: (value: "sub" | "gift") => void;
  runActions: boolean; onRunActions: (value: boolean) => void; dirty: boolean; confirmed: boolean; loaded: boolean;
  busy: boolean; testReady: boolean; testing: boolean | undefined; onCheck: () => Promise<void>; onSend: () => Promise<void>;
}) {
  const values = useRef<HTMLDetailsElement>(null);
  // Das Ergebnis steht unter den Testwerten: Nach dem Prüfen klappt es von selbst auf.
  useEffect(() => { if (preview && values.current) values.current.open = true; }, [preview]);
  return <div className="test-bar" data-rule-test-bar data-pane={pane}>
    <details className="test-values" ref={values} onKeyDown={(event) => {
      if (event.key !== "Escape" || !values.current) return;
      values.current.open = false;
      values.current.querySelector("summary")?.focus();
    }}>
      {/* Nur der Name kürzt, die Testwerte bleiben lesbar. */}
      <summary title={"Test " + target + ": " + summary}><span className="test-title">
        <span className="test-name">Test {target}</span><span className="test-facts">: {summary}</span>
      </span></summary>
      <div className="test-pop">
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
        <label className="property-check"><input type="checkbox" data-run-actions checked={runActions}
          onChange={(event) => onRunActions(event.currentTarget.checked)} />Aktionen wirklich ausführen</label>
        <div data-rule-results>
          {preview?.conditions.map((condition, index) => {
            const descriptor = fields.find((field) => field.field === condition.field);
            return <div className="condition-result" key={condition.field + ":" + index}>
              <span>{descriptor?.label ?? "Bedingung " + String(index + 1)}</span>
              <strong data-match={String(condition.matched)}>{condition.matched ? "wahr" : "falsch"}</strong>
            </div>;
          })}
        </div>
      </div>
    </details>
    <div className="rule-check-hint" data-rule-check-hint role="status" aria-live="polite">
      {dirty ? "Speichere die Regel zuerst, um sie zu prüfen."
        : !confirmed && loaded ? "Regeln werden gerade aktualisiert." : ""}
    </div>
    <button type="button" className="link-plain" data-rule-check disabled={dirty || !confirmed || busy}
      onClick={() => { void onCheck(); }}>Nur prüfen</button>
    <button type="button" className="btn-primary" data-rule-test-send data-quiet={dirty || undefined}
      disabled={!testReady || busy || Boolean(testing)}
      aria-busy={testing ?? false}
      onClick={() => { void onSend(); }}>Testen</button>
  </div>;
}
