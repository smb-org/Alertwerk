import type { Dispatch, SetStateAction } from "react";
import type { Rule, RuleAction, RuleEventType } from "../../shared/types";
import { ControlSelect } from "./ControlSelect";
import { SideEffectAddLink, SideEffectRow } from "./SideEffectRow";
import { isPlaybackAction } from "./rule-preview";
import type { TestSample } from "./rule-test-values";
import type { ActionDraft, CounterItem, WebhookTarget } from "./rule-types";

export function ExtrasSection({ draft, eventType, sample, ruleId, counters, targets, sceneNames, scenesFailed, customCounterDeltaActions,
  setCounterDeltaMode, customSceneModes, setCustomSceneModes, creatingCounterAt, newCounterLabel, setNewCounterLabel,
  counterCreateStatus, counterPending, updateAction, onTypeChange, onCounterSelect, onCreateCounter, onAdd, onRemove }: {
  draft: Rule; eventType: RuleEventType; sample: TestSample; ruleId: number | undefined;
  counters: CounterItem[]; targets: WebhookTarget[]; sceneNames: string[]; scenesFailed: boolean;
  customCounterDeltaActions: ReadonlySet<RuleAction>;
  setCounterDeltaMode: (action: RuleAction, custom: boolean) => void;
  customSceneModes: ReadonlySet<string>; setCustomSceneModes: Dispatch<SetStateAction<ReadonlySet<string>>>;
  creatingCounterAt: number | null; newCounterLabel: string; setNewCounterLabel: (label: string) => void;
  counterCreateStatus: string; counterPending: (action: RuleAction) => boolean;
  updateAction: (list: "always_actions", index: number, action: ActionDraft) => void;
  onTypeChange: (index: number, type: string) => void;
  onCounterSelect: (index: number, action: RuleAction, value: string) => void;
  onCreateCounter: (index: number) => Promise<void>; onAdd: () => void; onRemove: (index: number) => void;
}) {
  return <section className="satz-section" id="extra" tabIndex={-1} aria-labelledby="extra-heading">
    <h2 id="extra-heading" className="bench-word"><span aria-hidden="true">dazu</span><span className="sr-only">Zusätzlich jedes Mal</span><small>läuft immer mit, spielt nichts ab</small></h2>
    <div className="satz-extras action-list" data-always-actions>
      {draft.always_actions.map((action, index) => ({ action, index }))
        .filter(({ action }) => !isPlaybackAction(action) && action.type !== "ignore")
        .map(({ action, index }) => {
        const type = action.type;
        const customDelta = action.type === "counter" &&
          ((typeof action.delta === "number" && action.delta !== 1) ||
            customCounterDeltaActions.has(action));
        const sceneModeKey = `${ruleId ?? "new"}:${eventType}:always:${String(index)}`;
        const sceneName = action.type === "obs_scene" ? action.scene : "";
        const customScene = customSceneModes.has(sceneModeKey) || !sceneNames.includes(sceneName);
        const showExtraMeta = (type === "obs_scene" && (scenesFailed || sceneNames.length === 0)) ||
          (type === "webhook" && targets.length === 0) || (type === "counter" && Boolean(counterCreateStatus));
        return <div className="satz-extra" data-action-editor-item key={(ruleId ?? "new") + ":extra:" + index}>
          <SideEffectRow action={action} eventType={eventType} conditions={draft.conditions} sample={sample}
            counters={counters} targets={targets} sceneNames={sceneNames}
            customCounterDelta={customDelta} customScene={customScene} onChange={(next) =>
              updateAction("always_actions", index, next)} onTypeChange={(value) => onTypeChange(index, value)}
            onCounterChange={(value) => onCounterSelect(index, action, value)} allowCounterCreation
            onCounterDeltaModeChange={(custom) => setCounterDeltaMode(action, custom)}
            onSceneModeChange={(custom) => setCustomSceneModes((current) => {
              const next = new Set(current);
              if (custom) next.add(sceneModeKey);
              else next.delete(sceneModeKey);
              return next;
            })} onRemove={() => onRemove(index)} />
          {type === "counter" && creatingCounterAt === index && <div className="satz-create-counter">
            <label className="sr-only" htmlFor="new-counter-label">Name des neuen Zählers</label>
            <input id="new-counter-label" className="satz-control" data-new-counter-label value={newCounterLabel}
              placeholder="Name des neuen Zählers" aria-label="Name des neuen Zählers"
              onChange={(event) => setNewCounterLabel(event.currentTarget.value)} />
            <button type="button" className="satz-small-button" data-create-counter disabled={counterPending(action)}
              onClick={() => { void onCreateCounter(index); }}>Anlegen</button>
          </div>}
          {showExtraMeta && <div className="satz-extra-meta" aria-live="polite">
            {type === "obs_scene" && (scenesFailed || sceneNames.length === 0) &&
              <span>Szenen lassen sich hier über „Andere Szene …“ eintragen.</span>}
            {type === "webhook" && targets.length === 0 && <span>Wähle ein gespeichertes Discord-Ziel aus.</span>}
            {type === "counter" && counterCreateStatus && <span data-counter-create-status role="status">{counterCreateStatus}</span>}
          </div>}
        </div>;
      })}
      {draft.always_actions.map((action, index) => {
        if (action.type !== "ignore") return null;
        if (action.count_as === null) return <div className="satz-preserved-action" data-preserved-action key={`ignore:${String(index)}`}>
          <strong>Ignorieren</strong><span>Diese gespeicherte Aktion bleibt unter „Immer ausführen“ erhalten.</span>
          <button type="button" className="satz-remove" aria-label="Ignorieraktion entfernen"
            onClick={() => onRemove(index)}>×</button>
        </div>;
        return <div className="satz-preserved-action" data-counted-ignore key={`counted-ignore:${String(index)}`}>
          <strong>Ignorieren und Zähler erhöhen</strong>
          <ControlSelect aria-label="Zähler bei ignoriertem Ereignis" data-count-ignore-counter value={action.count_as ?? ""}
            onChange={(value) => updateAction("always_actions", index, { ...action, count_as: value || null })}>
            {!counters.some((counter) => counter.name === action.count_as) &&
              <option value={String(action.count_as)}>{String(action.count_as)}</option>}
            {counters.map((counter) => <option value={counter.name} key={counter.name}>{counter.label}</option>)}
          </ControlSelect>
          <span>Wird in diesem Ausführungsschritt mitgezählt.</span>
          <button type="button" className="satz-remove" aria-label="Ignorieraktion entfernen"
            onClick={() => onRemove(index)}>×</button>
        </div>;
      })}
    </div>
    {draft.always_actions.some((action) => action.type === "counter") &&
      <p className="satz-extra-section-meta">Zähler findest du außerdem unter „Zähler“.</p>}
    <SideEffectAddLink onClick={onAdd} />
  </section>;
}
