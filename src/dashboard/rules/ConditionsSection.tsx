import type { Rule, RuleCondition, RuleEventType } from "../../shared/types";
import type { FieldDescriptor } from "../../shared/catalog";
import { ConditionEditor } from "./ConditionEditor";
import { GiftRuleOption } from "./GiftRuleOption";
import type { RuleListItem } from "./rule-types";

export function ConditionsSection({ draft, eventType, eventLabel, fallback, ruleId, fields, lists, listsLoading, listsEmpty,
  onConditionChange, onConditionRemove, onConditionAdd, updateField }: {
  draft: Rule; eventType: RuleEventType; eventLabel: string; fallback: boolean; ruleId: number | undefined;
  fields: FieldDescriptor[]; lists: RuleListItem[]; listsLoading: boolean; listsEmpty: boolean;
  onConditionChange: (index: number, next: RuleCondition) => void; onConditionRemove: (index: number) => void;
  onConditionAdd: () => void; updateField: (field: keyof Rule, value: Rule[keyof Rule]) => void;
}) {
  return <section className="satz-section" id="wann" tabIndex={-1} aria-labelledby="wann-heading">
    <h2 id="wann-heading">Wann?<small>{fallback ? "feste Regel am Ende" : "alle Bedingungen müssen passen"}</small></h2>
    {fallback ? <p className="satz-fixed">Immer, wenn keine Regel darüber passt. Diese Regel steht fest ganz unten.</p> : <>
      <div id="conditions" className="satz-conditions">
        {draft.conditions.all.map((condition, index) => <ConditionEditor
          key={(ruleId ?? "new") + ":" + eventType + ":" + index}
          condition={condition} fields={fields} lists={lists} listsLoading={listsLoading}
          listsEmpty={listsEmpty}
          onChange={(next) => onConditionChange(index, next)} onRemove={() => onConditionRemove(index)} />)}
      </div>
      {draft.conditions.all.length === 0 && <p className="satz-fixed">Bei jedem {eventLabel}, ohne weitere Bedingung.</p>}
      <button type="button" className="satz-link" id="add-condition"
        disabled={draft.conditions.all.length >= (eventType === "alertwerk.sub" ? 13 : 12)}
        onClick={() => onConditionAdd()}>+ Bedingung</button>
    </>}
    {eventType === "alertwerk.sub" && draft.is_legacy_fallback !== true && <GiftRuleOption draft={draft} updateField={updateField} />}
  </section>;
}
