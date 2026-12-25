import type { Rule } from "../../shared/types";
import type { FieldDescriptor } from "../../shared/catalog";

export interface RuleCheckResult { conditions: Array<{ field: string; matched: boolean }>; text: string; matched: boolean }

/** Regeltest in der Seitenspalte. Zustand und Anfragen liegen in RulesSection, weil jede Entwurfsänderung sie verwirft. */
export function RuleTestPanel({ preview, fields, forceValue, forceChoices, onForceChoice, includesGifts, giftTest, onTestAs,
  runActions, onRunActions, dirty, confirmed, loaded, busy, testReady, testing, onCheck, onSend }: {
  preview: RuleCheckResult | null; fields: FieldDescriptor[]; forceValue: string; forceChoices: Rule["choices"];
  onForceChoice: (value: string) => void; includesGifts: boolean; giftTest: boolean; onTestAs: (value: "sub" | "gift") => void;
  runActions: boolean; onRunActions: (value: boolean) => void; dirty: boolean; confirmed: boolean; loaded: boolean;
  busy: boolean; testReady: boolean; testing: boolean | undefined; onCheck: () => Promise<void>; onSend: () => Promise<void>;
}) {
  return <>
    <div className="aside-fields" data-rule-results>
      {preview?.conditions.map((condition, index) => {
        const descriptor = fields.find((field) => field.field === condition.field);
        return <div className="condition-result" key={condition.field + ":" + index}>
          <span>{descriptor?.label ?? "Bedingung " + String(index + 1)}</span>
          <strong data-match={String(condition.matched)}>{condition.matched ? "wahr" : "falsch"}</strong>
        </div>;
      })}
    </div>
    <label>Variante erzwingen<select data-force-choice value={forceValue}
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
    <div className="rule-check-hint" data-rule-check-hint role="status" aria-live="polite">
      {dirty ? "Speichere die Regel zuerst, um sie zu prüfen."
        : !confirmed && loaded ? "Regeln werden gerade aktualisiert." : ""}
    </div>
    <div className="rule-test-actions">
      <button type="button" className="btn-small" data-rule-check disabled={dirty || !confirmed || busy}
        onClick={() => { void onCheck(); }}>Regel prüfen</button>
      <button type="button" className="btn-primary" data-rule-test-send
        disabled={!testReady || busy || Boolean(testing)}
        aria-busy={testing ?? false}
        onClick={() => { void onSend(); }}>Test senden</button>
    </div>
  </>;
}
