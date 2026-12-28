import { useId, useRef } from "react";
import type { EventType, Rule, RuleEventType } from "../../shared/types";
import { concreteSubType } from "../../shared/subscription";
import { eventPlaceholderNames } from "../../events";
import { renderActionTemplate } from "../../actions/template";
import { subTestPlaceholders, testPlaceholders } from "./rule-test-fields";

export function TextTemplateEditor({ eventType, conditions, ariaLabel, label, hint, value, onChange, dataActionText = false, disabled = false,
  dataAttribute }: {
  eventType: RuleEventType; conditions: Rule["conditions"]; value: string; onChange: (value: string) => void;
  /** Ohne sichtbare Beschriftung dient `ariaLabel` als Name und Platzhalter des Felds. */
  ariaLabel?: string; label?: string; hint?: string;
  dataActionText?: boolean; disabled?: boolean; dataAttribute?: "data-variant-chat-reply" | "data-variant-webhook-template";
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const hintId = id + "-hint";
  function insertPlaceholder(placeholder: string): void {
    const input = inputRef.current;
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? start;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before && !/\s$/.test(before) ? " " : "";
    const suffix = after && !/^\s/.test(after) ? " " : "";
    const insertion = prefix + placeholder + suffix;
    const next = before + insertion + after;
    onChange(next);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(start + insertion.length, start + insertion.length);
    });
  }
  const previewEventType: EventType = eventType === "alertwerk.sub"
    ? concreteSubType({ conditions }) : eventType;
  const placeholders = eventPlaceholderNames(previewEventType);
  const previewValues = samplePlaceholders(previewEventType, conditions);
  const preview = renderActionTemplate(value, previewValues);
  return <div className="satz-template-field">
    {label && <label htmlFor={id}>{label}</label>}
    <input ref={inputRef} id={id} className="satz-control" aria-label={ariaLabel}
      aria-describedby={hint ? hintId : undefined} data-action-text={dataActionText ? "" : undefined}
      {...(dataAttribute ? { [dataAttribute]: "" } : {})} disabled={disabled}
      value={value} placeholder={ariaLabel} onChange={(event) => onChange(event.currentTarget.value)} />
    {hint && <p className="satz-template-hint" id={hintId}>{hint}</p>}
    <div className="satz-placeholder-chips" aria-label="Platzhalter">
      {placeholders.map((name) => <button type="button" key={name}
        data-placeholder={name} disabled={disabled} onClick={() => insertPlaceholder("{" + name + "}")}>{"{" + name + "}"}</button>)}
    </div>
    <div className="satz-text-preview" aria-live="polite"><span className="satz-preview-label">Vorschau:</span>{" "}
      <span data-text-preview>{preview || "—"}</span>
    </div>
  </div>;
}

/**
 * Beispielwerte für die Textvorschau, dieselben wie beim Test: So füllt sich genau, was live gefüllt wird. Nur der
 * Chat trägt eine Befehlsnachricht, bei den anderen bleiben `{command}` und `{args}` leer wie bei einer Nachricht
 * ohne `!`. Die Raid-Kategorie fehlt, denn sie füllen nur Alerts.
 */
function samplePlaceholders(type: EventType, conditions: Rule["conditions"]): Record<string, string | number | null> {
  if (type === "channel.subscribe" || type === "channel.subscription.message") return subTestPlaceholders(type, conditions);
  return testPlaceholders(type, type === "channel.chat.message" ? { "message.text": "!hallo an alle" } : {});
}
