import type { EventType, Rule, RuleAction, RuleEventType } from "../../shared/types";
import { ControlSelect } from "./ControlSelect";
import { TextTemplateEditor } from "./TextTemplateEditor";
import type { TestSample } from "./rule-test-values";
import type { ActionDraft, CounterItem, WebhookTarget } from "./rule-types";

const COUNTER_AMOUNT_TYPES: EventType[] = ["channel.cheer", "channel.bits.use", "channel.subscription.gift", "channel.raid"];

export function SideEffectAddLink({ variant = false, disabled = false, onClick }: {
  variant?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return <div className="satz-extra-add" data-add-action-link>
    <button type="button" className="satz-link" data-add-always={variant ? undefined : ""}
      data-add-variant-action={variant ? "" : undefined} disabled={disabled} onClick={onClick}>+ Zusatzaktion</button>
  </div>;
}

/** Einstellungen, die nur die API setzt: nennen, damit niemand sie übersieht. Sie bleiben beim Speichern erhalten. */
function serverOnly(action: ActionDraft): string {
  if (action.type === "chat_reply") return [action.mode === "claude" && "Antwort von Claude",
    action.reply_to_trigger && "als Antwort auf die Nachricht",
    action.mode === "claude" && action.max_chars !== undefined && `höchstens ${String(action.max_chars)} Zeichen`]
    .filter(Boolean).join(", ");
  if (action.type !== "obs_scene") return "";
  if (action.return_scene === undefined && action.return_after_ms === undefined) return "";
  return `zurück zu „${String(action.return_scene ?? "vorheriger Szene")}“` +
    (action.return_after_ms === undefined ? "" : ` nach ${String(action.return_after_ms)} ms`);
}

export function SideEffectRow({ action, eventType, conditions, sample, counters, targets, sceneNames, variant = false,
  customCounterDelta = false, customScene = false, allowCounterCreation = false, onChange, onTypeChange,
  onCounterChange, onCounterDeltaModeChange, onSceneModeChange, onRemove }: {
  action: RuleAction; eventType: RuleEventType; conditions: Rule["conditions"]; sample?: TestSample | undefined;
  counters: CounterItem[]; targets: WebhookTarget[]; sceneNames: string[]; variant?: boolean;
  customCounterDelta?: boolean; customScene?: boolean; allowCounterCreation?: boolean;
  onChange: (action: ActionDraft) => void; onTypeChange: (type: string) => void;
  onCounterChange?: (counter: string) => void; onCounterDeltaModeChange?: (custom: boolean) => void;
  onSceneModeChange?: (custom: boolean) => void; onRemove: () => void;
}) {
  const isCustomDelta = action.type === "counter" &&
    ((typeof action.delta === "number" && action.delta !== 1) || customCounterDelta);
  const sceneName = action.type === "obs_scene" ? action.scene : "";
  return <div className="satz-extra-row" data-action-row>
    <ControlSelect aria-label="Zusatzaktion" data-extra-kind data-variant-kind={variant ? "" : undefined}
      value={action.type} onChange={onTypeChange}>
      <option value="counter">Zähler erhöhen</option>
      <option value="chat_reply">Im Chat antworten</option>
      <option value="obs_scene">OBS-Szene wechseln</option>
      <option value="webhook">An Discord senden</option>
      {variant && <option value="ignore">Ignorieren</option>}
    </ControlSelect>
    {action.type === "counter" && <>
      <ControlSelect aria-label="Zähler" data-action-counter data-variant-counter={variant ? "" : undefined}
        value={String(action.counter ?? "")} onChange={(value) => onCounterChange
          ? onCounterChange(value) : onChange({ ...action, counter: value })}>
        {!action.counter && <option value="">Zähler wählen</option>}
        {action.counter && !counters.some((counter) => counter.name === action.counter) &&
          <option value={String(action.counter)}>{String(action.counter)}</option>}
        {counters.map((counter) => <option value={counter.name} key={counter.name}>{counter.label}</option>)}
        {allowCounterCreation && <option value="__new">+ Neuen Zähler anlegen …</option>}
      </ControlSelect>
      <div className="satz-extra-delta">
        <ControlSelect aria-label="Erhöhen um" data-action-delta data-variant-delta={variant ? "" : undefined}
          value={action.delta === "{amount}" ? "amount" : isCustomDelta ? "custom" : "1"}
          onChange={(value) => {
            onCounterDeltaModeChange?.(value === "custom");
            onChange({ ...action, delta: value === "amount" ? "{amount}" : value === "custom"
              ? typeof action.delta === "number" && action.delta !== 1 ? action.delta : 2 : 1 });
          }}>
          <option value="1">um 1</option>
          {(COUNTER_AMOUNT_TYPES.includes(eventType as EventType) || action.delta === "{amount}") &&
            <option value="amount">um die Menge des Events</option>}
          <option value="custom">Eigener Wert</option>
        </ControlSelect>
        {isCustomDelta && typeof action.delta === "number" && <input className="satz-control satz-number"
          aria-label="Eigene Zähleränderung" data-action-delta-custom data-variant-delta-custom={variant ? "" : undefined}
          type="number" step="1" value={action.delta}
          onChange={(event) => {
            onCounterDeltaModeChange?.(true);
            onChange({ ...action, delta: Number(event.currentTarget.value) });
          }} />}
      </div>
    </>}
    {action.type === "chat_reply" && <TextTemplateEditor eventType={eventType} conditions={conditions} sample={sample} ariaLabel="Chat-Antwort"
      hint="Wird von deinem Kanal-Account gesendet."
      value={String(action.mode === "claude" ? action.prompt ?? "" : action.text ?? "")} dataActionText
      dataAttribute={variant ? "data-variant-chat-reply" : undefined}
      onChange={(value) => onChange({ ...action, [action.mode === "claude" ? "prompt" : "text"]: value })} />}
    {serverOnly(action) && <small className="bench-server" data-server-setting>Nur über den Server einstellbar: {serverOnly(action)}</small>}
    {action.type === "obs_scene" && <>
      <ControlSelect aria-label="OBS-Szene" data-action-scene data-variant-scene={variant ? "" : undefined}
        value={customScene ? "__other" : sceneName} onChange={(value) => {
          if (value === "__other") { onSceneModeChange?.(true); return; }
          onSceneModeChange?.(false);
          onChange({ ...action, scene: value });
        }}>
        {sceneNames.map((scene) => <option value={scene} key={scene}>{scene}</option>)}
        <option value="__other">Andere Szene …</option>
      </ControlSelect>
      {customScene && <input className="satz-control" aria-label="Andere OBS-Szene" data-action-scene-other
        data-variant-scene-other={variant ? "" : undefined} value={sceneName} placeholder="Szenenname"
        onChange={(event) => onChange({ ...action, scene: event.currentTarget.value })} />}
    </>}
    {action.type === "webhook" && <>
      <ControlSelect aria-label="Discord-Ziel" data-action-target data-variant-target={variant ? "" : undefined}
        value={String(action.target_id ?? "")} onChange={(value) => onChange({ ...action, target_id: value })}>
        {!action.target_id && <option value="">Kein gespeichertes Ziel vorhanden</option>}
        {action.target_id && !targets.some((target) => target.target_id === action.target_id) &&
          <option value={String(action.target_id)}>{String(action.target_id)}</option>}
        {targets.map((target) => <option value={target.target_id} key={target.target_id}>{target.name}</option>)}
      </ControlSelect>
      <TextTemplateEditor eventType={eventType} conditions={conditions} sample={sample} ariaLabel="Discord-Nachricht"
        value={String(action.template ?? "")} dataActionText
        dataAttribute={variant ? "data-variant-webhook-template" : undefined}
        onChange={(value) => onChange({ ...action, template: value })} />
    </>}
    {action.type === "ignore" && (action.count_as === null ?
      <span>Diese zusätzliche Ignorieren-Aktion bleibt erhalten.</span> : <ControlSelect
        aria-label="Zähler bei ignoriertem Ereignis" value={action.count_as}
        onChange={(value) => onChange({ ...action, count_as: value || null })}>
        {!counters.some((counter) => counter.name === action.count_as) &&
          <option value={action.count_as}>{action.count_as}</option>}
        {counters.map((counter) => <option value={counter.name} key={counter.name}>{counter.label}</option>)}
      </ControlSelect>)}
    <button type="button" className="satz-remove" aria-label="Zusatzaktion entfernen" onClick={onRemove}>×</button>
  </div>;
}
