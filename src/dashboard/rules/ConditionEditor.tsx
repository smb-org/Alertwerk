import type { ReactNode } from "react";
import type { ConditionOperator, RuleCondition, RuleEventType } from "../../shared/types";
import { fieldForCondition, type FieldDescriptor } from "../../shared/catalog";
import { isPersonalMediaCondition, PERSONAL_MEDIA_OP } from "../../shared/personal-media";
import { enumValueLabels, operatorLabels } from "../labels";
import { ControlSelect } from "./ControlSelect";
import { conditionObject, conditionPlaceholder, conditionUnit, defaultConditionValue, displayConditionValue, isListCondition,
  isoToLocalDateTime, isRecordValue, normalizeRangeBound, parseConditionValue, personalMediaText, rangeFromValues } from "./rule-conditions";
import { conditionValueText } from "./rule-summary";
import type { RuleListItem } from "./rule-types";

export function ConditionEditor({ condition, eventType, fields, lists, listsLoading, listsEmpty, onChange, onRemove }: {
  condition: RuleCondition; eventType: RuleEventType; fields: FieldDescriptor[]; lists: RuleListItem[]; listsLoading: boolean; listsEmpty: boolean;
  onChange: (condition: RuleCondition) => void; onRemove: () => void;
}) {
  const descriptor = fields.find((field) => field.field === condition.field);
  // Die Tabelle „Video je Person“ lässt sich hier weder wählen noch bearbeiten.
  const operators: ConditionOperator[] = descriptor?.operators.filter((operator) => operator !== PERSONAL_MEDIA_OP) ?? [];
  const value = conditionObject(condition.value);
  const isCombo = condition.field === "ctx.combo";
  const isLocalTime = condition.field === "ctx.local_time";
  const isList = condition.op === "in_list" || condition.op === "not_in_list";
  const isEnum = descriptor?.type === "enum";
  const isBool = descriptor?.type === "bool";
  const isBetween = condition.op === "between";
  const isMembership = condition.op === "in" || condition.op === "nin";
  const savedListId = isRecordValue(condition.value) && Object.hasOwn(condition.value, "list_id")
    ? condition.value.list_id : undefined;
  const selectedListId = savedListId === undefined ? "" : String(savedListId);
  const unresolvedList = savedListId !== undefined && !lists.some((list) => String(list.id) === selectedListId);

  function updateField(fieldName: string): void {
    const next = fields.find((field) => field.field === fieldName);
    const op = next?.operators[0] ?? "eq";
    onChange({ field: fieldName, op, value: defaultConditionValue(fieldName, next) });
  }

  function updateOperator(operator: ConditionOperator): void {
    let nextValue = condition.value;
    if (operator === "in_list" || operator === "not_in_list") {
      nextValue = isListCondition(condition) ? condition.value : { list_id: lists[0]?.id ?? 0 };
    } else if (operator === "between") {
      if (Array.isArray(condition.value) && condition.value.length === 2) {
        nextValue = rangeFromValues(condition.value, descriptor);
      } else if (Array.isArray(condition.value)) {
        nextValue = rangeFromValues(condition.value, descriptor);
      } else if (typeof condition.value === "string" &&
          (isMembership || condition.value.includes(",") || condition.value.trim().startsWith("["))) {
        const parsed = parseConditionValue({ ...condition, op: "between" }, condition.value, descriptor);
        nextValue = rangeFromValues(Array.isArray(parsed) ? parsed : [parsed], descriptor);
      } else {
        const bound = normalizeRangeBound(condition.value, descriptor);
        nextValue = [bound, bound];
      }
    } else if (operator === "in" || operator === "nin") {
      nextValue = isMembership && typeof condition.value === "string" ? condition.value
        : Array.isArray(condition.value) ? condition.value : [condition.value];
    } else if (Array.isArray(condition.value)) {
      nextValue = condition.value[0] ?? defaultConditionValue(condition.field, descriptor);
    }
    onChange({ ...condition, op: operator, value: nextValue });
  }

  function updateScalar(raw: string): void {
    let nextValue: unknown;
    if (isBool) nextValue = raw === "true";
    else if (isMembership) nextValue = raw;
    else if (isEnum) nextValue = raw;
    else nextValue = parseConditionValue(condition, raw, descriptor);
    onChange({ ...condition, value: nextValue });
  }

  function updateRange(index: number, raw: string): void {
    const current = Array.isArray(condition.value) ? [...condition.value] : ["", ""];
    current[index] = descriptor?.type === "int" ? Number(raw) : raw;
    onChange({ ...condition, value: current });
  }

  function updateTimeRange(index: number, raw: string): void {
    const current = Array.isArray(condition.value) ? [...condition.value] : ["", ""];
    current[index] = raw ? new Date(raw).toISOString() : "";
    onChange({ ...condition, value: current });
  }

  function updateLocalTime(key: "from" | "to", raw: string): void {
    onChange({ ...condition, value: { ...value, [key]: raw } });
  }

  function updateCombo(key: "n" | "minutes" | "scope", raw: string): void {
    onChange({ ...condition, value: { ...value, [key]: key === "scope" ? raw : Number(raw) } });
  }

  const options = ["Häufig", "Alle Felder", "Kontext"] as const;
  const timeDays = Array.isArray(value.days) ? value.days.filter((day): day is number => typeof day === "number") : [1, 2, 3, 4, 5, 6, 7];
  const range = Array.isArray(condition.value) ? condition.value : ["", ""];

  let valueControl: ReactNode;
  if (isCombo) valueControl = <div className="satz-structured satz-combo">
    <label>Anzahl<input className="satz-control satz-number" aria-label="Anzahl" type="number" min="1" max="5000"
      value={String(value.n ?? 2)} onChange={(event) => updateCombo("n", event.currentTarget.value)} /></label>
    <label>Minuten<input className="satz-control satz-number" aria-label="Minuten" type="number" min="1" max="1440"
      value={String(value.minutes ?? 5)} onChange={(event) => updateCombo("minutes", event.currentTarget.value)} /></label>
    <label>Bereich<ControlSelect aria-label="Bereich" value={String(value.scope ?? "any")}
      onChange={(next) => updateCombo("scope", next)}>
      <option value="any">alle</option><option value="same_user">pro Zuschauer</option>
    </ControlSelect></label>
  </div>;
  else if (isLocalTime) valueControl = <div className="satz-time-window">
    <div className="satz-time-range">
      <label>Von<input className="satz-control" type="time" aria-label="Von" value={String(value.from ?? "20:00")}
        onChange={(event) => updateLocalTime("from", event.currentTarget.value)} /></label>
      <span>bis</span>
      <label>Bis<input className="satz-control" type="time" aria-label="Bis" value={String(value.to ?? "23:00")}
        onChange={(event) => updateLocalTime("to", event.currentTarget.value)} /></label>
    </div>
    <div className="satz-days" role="group" aria-label="Wochentage">
      {["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((day, index) => {
        const number = index + 1;
        return <button type="button" data-time-day key={day} aria-pressed={timeDays.includes(number)}
          onClick={() => onChange({ ...condition, value: { ...value, days: timeDays.includes(number)
            ? timeDays.filter((item) => item !== number) : [...timeDays, number].sort((a, b) => a - b) } })}>{day}</button>;
      })}
    </div>
  </div>;
  else if (isList) valueControl = <ControlSelect aria-label="Liste" value={selectedListId} data-condition-value
    onChange={(next) => onChange({ ...condition, value: { list_id: Number(next) } })}>
    {unresolvedList && <option value={selectedListId}>{listsLoading ? "wird geladen" :
      "Liste nicht gefunden (" + selectedListId + ")"}</option>}
    {lists.length === 0 && !unresolvedList && <option value="">{listsLoading ? "wird geladen" : "Keine Listen vorhanden"}</option>}
    {lists.map((list) => <option value={String(list.id)} key={list.id}>{list.name}</option>)}
  </ControlSelect>;
  else if (isEnum && isMembership) valueControl = <input className="satz-control" aria-label="Wert" type="text"
    value={displayConditionValue(condition.value)} placeholder={conditionPlaceholder(condition, descriptor)}
    data-condition-value onChange={(event) => updateScalar(event.currentTarget.value)} />;
  else if (isEnum || isBool) valueControl = <ControlSelect aria-label="Wert" value={displayConditionValue(
    Array.isArray(condition.value) ? condition.value[0] : condition.value)} data-condition-value onChange={updateScalar}>
    {isBool ? <><option value="true">Ja</option><option value="false">Nein</option></> :
      (descriptor?.enumValues ?? []).map((item) => <option key={item} value={item}>{enumValueLabels[item] ?? item}</option>)}
  </ControlSelect>;
  else if (descriptor?.type === "time" && isBetween) valueControl = <div className="satz-time-range">
    <label>Von<input className="satz-control" type="datetime-local" aria-label="Von" value={isoToLocalDateTime(range[0])}
      onChange={(event) => updateTimeRange(0, event.currentTarget.value)} /></label>
    <span>bis</span>
    <label>Bis<input className="satz-control" type="datetime-local" aria-label="Bis" value={isoToLocalDateTime(range[1])}
      onChange={(event) => updateTimeRange(1, event.currentTarget.value)} /></label>
  </div>;
  else if (descriptor?.type === "int" && isBetween) valueControl = <div className="satz-time-range">
    <label>Mindestens<input className="satz-control satz-number" type="number" aria-label="Von"
      value={String(range[0] ?? "")} onChange={(event) => updateRange(0, event.currentTarget.value)} /></label>
    <span>bis</span>
    <label>Höchstens<input className="satz-control satz-number" type="number" aria-label="Bis"
      value={String(range[1] ?? "")} onChange={(event) => updateRange(1, event.currentTarget.value)} /></label>
  </div>;
  else if (descriptor?.type === "time") valueControl = <input className="satz-control" type="datetime-local" aria-label="Wert"
    value={isoToLocalDateTime(condition.value)} onChange={(event) => updateScalar(event.currentTarget.value
      ? new Date(event.currentTarget.value).toISOString() : "")} />;
  else valueControl = <div className="satz-number-value">
    <input className="satz-control" aria-label="Wert" type={descriptor?.type === "int" && !isMembership ? "number" : "text"}
      step={descriptor?.type === "int" ? "1" : undefined} value={displayConditionValue(condition.value)}
      placeholder={conditionPlaceholder(condition, descriptor)} onChange={(event) => updateScalar(event.currentTarget.value)} />
    {descriptor?.type === "int" && <span className="satz-unit">{conditionUnit(descriptor)}</span>}
  </div>;

  // Ohne „Bedingung entfernen“: Ohne die Tabelle griffe die Regel für alle.
  if (isPersonalMediaCondition(condition)) return <div className="condition satz-condition-row satz-condition-server"
    data-server-condition>
    <div><strong>{personalMediaText(condition)}</strong>
      <span>Nur über den Server einstellbar. Bleibt beim Speichern unverändert.</span></div>
  </div>;

  // Feld oder Operator kennt nur der Server: anzeigen und entfernen, aber nie umschreiben.
  if (!descriptor || !operators.includes(condition.op)) return <div className="condition satz-condition-row satz-condition-server"
    data-server-condition>
    <div><strong title={condition.field}>{descriptor?.label ?? fieldForCondition(eventType, condition.field)?.label ?? "Bedingung"}</strong>{" "}
      {operatorLabels[condition.op] ?? condition.op} <code>{conditionValueText(condition.value, fieldForCondition(eventType, condition.field))}</code>
      <span>Nur über den Server einstellbar. Bleibt beim Speichern unverändert.</span></div>
    <button type="button" className="satz-remove" aria-label="Bedingung entfernen" onClick={onRemove}>×</button>
  </div>;

  return <div className="condition satz-condition-row" data-dirty="true">
    <ControlSelect aria-label="Feld" value={condition.field} onChange={updateField}>
      {options.map((group) => {
        const items = fields.filter((field) => field.group === group);
        if (!items.length) return null;
        const sections = [...new Set(items.map((field) => field.section)
          .filter((section): section is string => Boolean(section)))];
        return <optgroup label={group} key={group}>
          {sections.flatMap((section) => items.filter((field) => field.section === section).map((field) =>
            <option value={field.field} key={field.field}>{field.label}</option>))}
          {items.filter((field) => !field.section).map((field) =>
            <option value={field.field} key={field.field}>{field.label}</option>)}
        </optgroup>;
      })}
    </ControlSelect>
    <ControlSelect aria-label="Operator" value={condition.op} onChange={(next) => updateOperator(next as ConditionOperator)}>
      {operators.map((operator) => <option key={operator} value={operator}>{operatorLabels[operator] ?? "ist"}</option>)}
    </ControlSelect>
    <div className="satz-condition-value">{valueControl}
      {isList && listsEmpty && <div className="satz-condition-hint">Lege zuerst eine Liste unter „Listen“ an.</div>}
    </div>
    <button type="button" className="satz-remove" aria-label="Bedingung entfernen" onClick={onRemove}>×</button>
  </div>;
}
