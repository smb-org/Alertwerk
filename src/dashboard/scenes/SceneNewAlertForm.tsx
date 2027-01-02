/** Das kurze Formular für einen Alert mit Vorlage im Fenster „Hinzufügen“. */
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { RULE_LIMIT } from "../../shared/limits";
import { SCENE_RULE_LIMIT, type SceneRule, type SceneRuleType } from "../../shared/overlays";
import { newSceneRuleRecordId, rulesForSceneTrigger, sceneAlertTriggers, type SceneAlertPreset, type SavedSceneRule } from "./scene-new-alert";
import type { CreateProblem } from "./scene-add";
import { ALERT_NAME_LONG_TEXT, NO_ALERT_NAME_TEXT, SCENE_RULE_LIMIT_TEXT } from "./scene-texts";

const NAME_LIMIT = 80;

interface SceneNewAlertFormProps {
  pending: boolean;
  locked: boolean;
  problem: CreateProblem | null;
  rules: readonly SavedSceneRule[] | undefined;
  pendingRules: readonly SceneRule[];
  onBack: () => void;
  onCreate: (input: { name: string; preset: SceneAlertPreset; eventType?: SceneRuleType; ruleRecordId?: string }) => void;
}

export type NewAlertSubmit = Parameters<SceneNewAlertFormProps["onCreate"]>[0];

/** Behält die Eingaben, bis das Fenster geschlossen oder der Alert angelegt wird. */
export function SceneNewAlertForm({ pending, locked, problem, rules, pendingRules, onBack, onCreate }: SceneNewAlertFormProps) {
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<SceneAlertPreset>("card");
  const [eventType, setEventType] = useState<SceneRuleType | "">("");
  const [ruleRecordId, setRuleRecordId] = useState<string>();
  const [fieldError, setFieldError] = useState<string>();
  const [wasSubmitted, setWasSubmitted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);

  useLayoutEffect(() => { nameInput.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    if (problem?.field === "name") nameInput.current?.focus({ preventScroll: true });
  }, [problem]);

  const ordered = (type: string) => rulesForSceneTrigger(type, rules ?? []);
  const ruleCount = (type: string): number => (rules?.filter((rule) => rule.event_type === type).length ?? 0) +
    pendingRules.filter((rule) => rule.event_type === type).length;
  const hasGiftSubRules = rules !== undefined && ordered("channel.subscription.gift")
    .some((rule) => rule.event_type === "alertwerk.sub" && rule.include_gifts === true);
  const sceneRuleLimitReached = pendingRules.length >= SCENE_RULE_LIMIT;
  const selectedRuleIsFull = eventType !== "" && rules !== undefined && ruleCount(eventType) >= RULE_LIMIT;
  const activeEventType = sceneRuleLimitReached || selectedRuleIsFull ? "" : eventType;
  const selectedTrigger = sceneAlertTriggers.find((trigger) => trigger.eventType === activeEventType)?.label;
  const help = activeEventType && selectedTrigger
    ? `Legt mit „Speichern“ die Regel „Bei ${selectedTrigger}“ an. Sie gilt für „${selectedTrigger}“, wenn keine Regel darüber fängt; bis dahin spielt dein bisheriger Alert.`
      + (activeEventType === "channel.subscription.gift" && hasGiftSubRules
        ? " Verschenkte Subs werden auch vor Sub-Regeln geprüft, die dafür gelten." : "")
    : "Ohne Auslöser spielt er nie. Du kannst ihn später unter „Regeln“ wählen.";
  const displayedError = problem?.field === "name" ? problem.text : fieldError;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (pending || locked) return;
    const trimmed = name.trim();
    if (trimmed === "") { setFieldError(NO_ALERT_NAME_TEXT); nameInput.current?.focus(); return; }
    if (name.length > NAME_LIMIT) { setFieldError(ALERT_NAME_LONG_TEXT); nameInput.current?.focus(); return; }
    if (submitted.current) {
      if (problem?.isUnclear) return;
      submitted.current = false;
    }
    submitted.current = true;
    setWasSubmitted(true);
    onCreate({ name: trimmed, preset, ...(activeEventType ? { eventType: activeEventType, ruleRecordId } : {}) });
  }

  return <form className="scene-new-alert" data-scene-new-alert tabIndex={-1} onSubmit={submit}>
    <h3>Neuer Alert</h3>
    <label className="scene-new-alert-field scene-new-alert-name">
      <span>Name</span>
      <input ref={nameInput} value={name} maxLength={NAME_LIMIT} autoComplete="off" aria-invalid={Boolean(displayedError) || undefined}
        aria-describedby={displayedError ? "scene-alert-name-error" : undefined} disabled={locked}
        onChange={(event) => {
          const value = event.currentTarget.value;
          setName(value);
          setFieldError(value.length > NAME_LIMIT ? ALERT_NAME_LONG_TEXT : undefined);
          submitted.current = false;
          setWasSubmitted(false);
        }} />
    </label>
    {displayedError && <p className="scene-new-alert-error" id="scene-alert-name-error" role="alert">{displayedError}</p>}
    <div className="scene-new-alert-field">
      <span>Vorlage</span>
      <div className="seg scene-new-alert-presets" role="group" aria-label="Vorlage">
        {(["banner", "card"] as const).map((value) => <button key={value} type="button" aria-pressed={preset === value} disabled={locked}
          onClick={() => setPreset(value)}>{value === "banner" ? "Banner" : "Karte"}</button>)}
      </div>
    </div>
    <label className="scene-new-alert-field scene-new-alert-trigger">
      <span>Ausgelöst durch</span>
      <select aria-label="Ausgelöst durch" aria-describedby="scene-alert-trigger-help" value={activeEventType} disabled={locked || rules === undefined}
        onChange={(event) => {
          const next = event.currentTarget.value as SceneRuleType | "";
          setEventType(next);
          setRuleRecordId(next ? newSceneRuleRecordId() : undefined);
        }}>
        <option value="">Noch nichts</option>
        {sceneAlertTriggers.map(({ eventType: type, label }) => {
          const isFull = rules !== undefined && ruleCount(type) >= RULE_LIMIT;
          return <option key={type} value={type} disabled={isFull || sceneRuleLimitReached}>{label}{isFull ? " · Liste voll" : ""}</option>;
        })}
      </select>
    </label>
    {sceneRuleLimitReached && <p className="scene-new-alert-error" role="status">{SCENE_RULE_LIMIT_TEXT}</p>}
    {selectedRuleIsFull && <p className="scene-new-alert-error" role="status">Für diesen Auslöser gibt es schon {String(RULE_LIMIT)} Regeln.</p>}
    <p className="scene-new-alert-help" id="scene-alert-trigger-help">{help}</p>
    <div className="scene-new-alert-actions">
      <button type="button" className="scene-link" disabled={locked} onClick={onBack}>Zurück</button>
      <button type="submit" className="btn-primary" disabled={locked || (wasSubmitted && problem?.isUnclear === true)}
      >
        {pending ? "Wird angelegt …" : "Anlegen"}
      </button>
    </div>
  </form>;
}
