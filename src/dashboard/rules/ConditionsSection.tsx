import { useState } from "react";
import type { Rule, RuleCondition, RuleEventType } from "../../shared/types";
import { Icon, type IconName } from "../shell/icons";
import type { FieldDescriptor } from "../../shared/catalog";
import { isPersonalMediaCondition } from "../../shared/personal-media";
import { ConditionEditor } from "./ConditionEditor";
import { GiftRuleOption } from "./GiftRuleOption";
import { allowsPersonalTable, conditionLimitReached, hasPersonalTable, visibleConditions } from "./personal-media-draft";
import { conditionText } from "./rule-summary";
import type { RuleListItem } from "./rule-types";

export function ConditionsSection({ draft, eventType, eventLabel, fallback, ruleId, fields, lists, listsLoading, listsEmpty,
  onConditionChange, onConditionRemove, onConditionAdd, updateField }: {
  draft: Rule; eventType: RuleEventType; eventLabel: string; fallback: boolean; ruleId: number | undefined;
  fields: FieldDescriptor[]; lists: RuleListItem[]; listsLoading: boolean; listsEmpty: boolean;
  onConditionChange: (index: number, next: RuleCondition) => void; onConditionRemove: (index: number) => void;
  onConditionAdd: () => void; updateField: (field: keyof Rule, value: Rule[keyof Rule]) => void;
}) {
  // Die Tabelle „Video je Person“ steht im Abschnitt darunter. `index` zählt sie mit, `at` ist die Stelle in dieser Liste.
  const shown = allowsPersonalTable(draft) ? visibleConditions(draft)
    : draft.conditions.all.map((condition, index) => ({ condition, index }));
  // Eine neue Bedingung steht gleich offen zum Bearbeiten.
  const [openAt, setOpenAt] = useState<number | null>(null);
  const icon = (field: string): IconName => field.includes("time") ? "clock" : field === "ctx.is_live" ? "live" : "rules";
  return <section className="satz-section" id="wann" tabIndex={-1} aria-labelledby="wann-heading">
    <h2 id="wann-heading" className="bench-word"><span aria-hidden="true">und</span><span className="sr-only">Wann?</span></h2>
    <small className="sr-only">{fallback ? "feste Regel am Ende" : "alle Bedingungen müssen passen"}</small>
    {fallback ? <p className="satz-fixed">Immer, wenn keine Regel darüber passt. Diese Regel steht fest ganz unten.</p> : <>
      <div id="conditions" className="satz-conditions">
        {shown.map(({ condition, index }, at) => {
          const editor = <ConditionEditor condition={condition} eventType={eventType} fields={fields} lists={lists}
            listsLoading={listsLoading} listsEmpty={listsEmpty}
            onChange={(next) => onConditionChange(index, next)} onRemove={() => { setOpenAt(null); onConditionRemove(index); }} />;
          const key = (ruleId ?? "new") + ":" + eventType + ":" + at;
          // Nur über den Server einstellbar: nichts zu öffnen, die Zeile steht so da.
          const editable = !isPersonalMediaCondition(condition) &&
            fields.find((field) => field.field === condition.field)?.operators.includes(condition.op);
          if (!editable) return <div className="bench-cond" key={key}>{at > 0 && <span className="bench-and">und</span>}{editor}</div>;
          // Immer nur eine offen. Verlassen schließt nicht: Die Zeilen rückten sonst unter dem Zeiger weg. `name` taugt nicht: Eine neu eingefügte ginge zu.
          return <details className="bench-cond" key={key} open={openAt === at ? true : undefined}
            onToggle={(event) => {
              const opened = event.currentTarget;
              if (opened.open) opened.parentElement?.querySelectorAll<HTMLDetailsElement>("details.bench-cond[open]")
                .forEach((other) => { if (other !== opened) other.open = false; });
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }}>
            <summary>{at > 0 && <span className="bench-and">und</span>}<Icon name={icon(condition.field)} size={16} />
              <span>{conditionText(draft.event_type, condition, lists)}</span></summary>
            <div className="bench-cond-edit">{editor}</div>
          </details>;
        })}
      </div>
      {shown.length === 0 && <p className="satz-fixed">
        {hasPersonalTable(draft) ? "Ohne weitere Bedingung." : `Immer bei ${eventLabel}, ohne weitere Bedingung.`}</p>}
      <button type="button" className="satz-link" id="add-condition"
        disabled={conditionLimitReached(draft)}
        onClick={() => { setOpenAt(shown.length); onConditionAdd(); }}>+ Bedingung</button>
    </>}
    {eventType === "alertwerk.sub" && draft.is_legacy_fallback !== true && <GiftRuleOption draft={draft} updateField={updateField} />}
  </section>;
}
