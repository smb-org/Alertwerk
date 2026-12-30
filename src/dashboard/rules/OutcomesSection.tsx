import { useRef } from "react";
import type { CSSProperties, Dispatch, PointerEvent, SetStateAction } from "react";
import type { Rule, RuleAction, RuleEventType } from "../../shared/types";
import { scenesOfAlert } from "../scenes/scene-places";
import { ALERT_NOWHERE_TEXT } from "../scenes/scene-texts";
import { ControlSelect } from "./ControlSelect";
import { SideEffectAddLink, SideEffectRow } from "./SideEffectRow";
import { hasPersonalTable } from "./personal-media-draft";
import { personalAlertNotes, PERSONAL_MEDIA_HINTS, type PersonalMediaLibrary } from "./personal-media-notes";
import { choicePlayback, distributeShares, makeSideEffect, replaceChoicePlayback } from "./rule-draft";
import { isPlaybackAction } from "./rule-preview";
import { Icon } from "../shell/icons";
import { playbackColor } from "./rule-summary";
import type { TestSample } from "./rule-test-values";
import type { ActionDraft, AlertChoice, CounterItem, WebhookTarget } from "./rule-types";
import { toast } from "../shell/toast";

export function OutcomesSection({ draft, eventType, sample, ruleId, supportsTopfi, mediaLibrary, weightsValid, alerts, counters, targets, sceneNames,
  customCounterDeltaActions, setCustomCounterDeltaActions, setCounterDeltaMode, customSceneModes, setCustomSceneModes,
  updateDraft, updateAction }: {
  draft: Rule; eventType: RuleEventType; sample: TestSample; ruleId: number | undefined; supportsTopfi: boolean; weightsValid: boolean;
  /** Für die Hinweise zu „Video je Person“; `null`, bis sie da ist. */
  mediaLibrary: PersonalMediaLibrary | null;
  alerts: AlertChoice[]; counters: CounterItem[]; targets: WebhookTarget[]; sceneNames: string[];
  customCounterDeltaActions: ReadonlySet<RuleAction>;
  setCustomCounterDeltaActions: Dispatch<SetStateAction<ReadonlySet<RuleAction>>>;
  setCounterDeltaMode: (action: RuleAction, custom: boolean) => void;
  customSceneModes: ReadonlySet<string>; setCustomSceneModes: Dispatch<SetStateAction<ReadonlySet<string>>>;
  updateDraft: (patch: Partial<Rule>) => void;
  updateAction: (list: "choices", index: number, action: ActionDraft, choiceIndex: number) => void;
}) {
  const dragBoundary = useRef<number | null>(null);

  function updateChoice(index: number, patch: Partial<Rule["choices"][number]>): void {
    updateDraft({ choices: draft.choices.map((choice, at) => at === index ? { ...choice, ...patch } : choice) });
  }

  function addChoice(): void {
    if (draft.choices.length >= 10) return;
    const count = draft.choices.length + 1;
    const newShare = Math.round(100 / count);
    const oldShares = distributeShares(draft.choices.map((choice) => choice.weight_pct), 100 - newShare);
    const next = draft.choices.map((choice, index) => ({ ...choice, weight_pct: oldShares[index]! }));
    next.push({ weight_pct: newShare, actions: [{ type: "alert", alert_id: alerts[0]?.id ?? 0 }] });
    updateDraft({ choices: next });
  }

  function setChoiceWeight(index: number, rawValue: number): void {
    if (draft.choices.length < 2) return;
    const share = Math.max(0, Math.min(100, Math.round(Number.isFinite(rawValue) ? rawValue : 0)));
    const otherIndexes = draft.choices.map((_choice, at) => at).filter((at) => at !== index);
    const shares = distributeShares(otherIndexes.map((at) => draft.choices[at]!.weight_pct), 100 - share);
    updateDraft({ choices: draft.choices.map((choice, at) => at === index
      ? { ...choice, weight_pct: share }
      : { ...choice, weight_pct: shares[otherIndexes.indexOf(at)]! }) });
  }

  function setChoiceBoundary(index: number, desiredShare: number): void {
    const before = draft.choices.slice(0, index).reduce((sum, choice) => sum + choice.weight_pct, 0);
    const pair = draft.choices[index]!.weight_pct + draft.choices[index + 1]!.weight_pct;
    const first = Math.max(0, Math.min(pair, Math.round(desiredShare - before)));
    updateDraft({ choices: draft.choices.map((choice, at) => at === index ? { ...choice, weight_pct: first }
      : at === index + 1 ? { ...choice, weight_pct: pair - first } : choice) });
  }

  function equalizeChoices(): void {
    updateDraft({ choices: draft.choices.map((choice, index) => ({
      ...choice, weight_pct: Math.floor(100 / draft.choices.length) + (index < 100 % draft.choices.length ? 1 : 0)
    })) });
  }

  function setChoicePlayback(index: number, type: string): void {
    const choice = draft.choices[index]!;
    if (type === "ignore") {
      const actions = choice.actions.filter((action) => !isPlaybackAction(action));
      const hasAnyActions = draft.always_actions.length > 0 || draft.choices.some((item, at) =>
        at === index ? actions.length > 0 : item.actions.length > 0);
      updateChoice(index, { actions: hasAnyActions ? actions : [{ type: "ignore", count_as: null }] });
      return;
    }
    const hasPlayback = choice.actions.some(isPlaybackAction);
    const sideEffectCount = choice.actions.filter((action) => !isPlaybackAction(action)).length;
    if (!hasPlayback && sideEffectCount > 8) {
      toast("Diese Variante nutzt alle acht Zusatzaktionen. Entferne zuerst eine Zusatzaktion.", "hint");
      return;
    }
    const playback: RuleAction = type === "topfi"
      ? { type: "topfi", fallback_alert_id: alerts[0]?.id ?? 0, after_busy: "fallback" }
      : { type: "alert", alert_id: alerts[0]?.id ?? 0 };
    updateChoice(index, { actions: replaceChoicePlayback(choice.actions, playback) });
  }

  function addChoiceSideEffect(choiceIndex: number): void {
    const choice = draft.choices[choiceIndex]!;
    if (choice.actions.filter((action) => !isPlaybackAction(action)).length >= 8) {
      toast("Diese Variante nutzt alle acht Zusatzaktionen. Entferne zuerst eine Zusatzaktion.", "hint");
      return;
    }
    updateChoice(choiceIndex, { actions: [...choice.actions, makeSideEffect("counter", counters, targets, sceneNames)] });
  }

  function setChoiceSideEffectType(choiceIndex: number, actionIndex: number, type: string): void {
    const choice = draft.choices[choiceIndex]!;
    const previous = choice.actions[actionIndex];
    if (previous?.type === "counter") setCounterDeltaMode(previous, false);
    const replacement = makeSideEffect(type, counters, targets, sceneNames);
    updateChoice(choiceIndex, { actions: choice.actions.map((action, at) => at === actionIndex ? replacement : action) });
  }

  function removeChoiceSideEffect(choiceIndex: number, actionIndex: number): void {
    const choice = draft.choices[choiceIndex]!;
    const action = choice.actions[actionIndex];
    if (action?.type === "counter") setCounterDeltaMode(action, false);
    updateChoice(choiceIndex, { actions: choice.actions.filter((_item, at) => at !== actionIndex) });
  }

  function onSplitPointerDown(event: PointerEvent<HTMLDivElement>): void {
    const handle = (event.target as HTMLElement).closest<HTMLElement>("[data-split-handle]");
    if (!handle) return;
    dragBoundary.current = Number(handle.dataset.splitHandle);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onSplitPointerMove(event: PointerEvent<HTMLDivElement>): void {
    if (dragBoundary.current === null) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    setChoiceBoundary(dragBoundary.current, Math.max(0, Math.min(100, (event.clientX - bounds.left) / bounds.width * 100)));
  }

  function onSplitPointerUp(): void { dragBoundary.current = null; }

  return <section className="satz-section" id="was" tabIndex={-1} aria-labelledby="was-heading">
    <h2 id="was-heading" className="bench-word"><span aria-hidden="true">dann</span><span className="sr-only">Was passiert?</span></h2>
    <div className="bench-outs-head">
      <span>{draft.choices.length > 1 ? "zufällig eines von " + String(draft.choices.length) : "jedes Mal dasselbe"}</span>
      {draft.choices.length >= 2 && <button type="button" className="link-plain" data-even-weights data-balance-weights
        onClick={equalizeChoices}>Gleichmäßig verteilen</button>}
      {!supportsTopfi && <small>Topfi gibt es nur bei Sub, verschenkten Subs und Cheer</small>}
    </div>
    {draft.choices.length > 1 && <div className="satz-split" data-choice-split role="group" aria-label="Anteile verteilen"
      onPointerDown={onSplitPointerDown} onPointerMove={onSplitPointerMove} onPointerUp={onSplitPointerUp}
      onPointerCancel={onSplitPointerUp}>
      {draft.choices.map((choice, index) => {
        const action = choicePlayback(choice);
        const name = action.type === "alert" ? alerts.find((alert) => alert.id === action.alert_id)?.name ?? "Alert"
          : action.type === "topfi" ? "Topfi" : "Nichts";
        return <span key={index} style={{ width: String(choice.weight_pct) + "%",
          "--satz-color": playbackColor(action, index) } as CSSProperties}>
          <em>{choice.weight_pct >= 18 ? name : choice.weight_pct >= 8 ? String(choice.weight_pct) + " %" : ""}</em></span>;
      })}
      {draft.choices.slice(0, -1).map((_choice, index) => {
        const left = draft.choices.slice(0, index + 1).reduce((sum, item) => sum + item.weight_pct, 0);
        return <span key={index} className="satz-split-handle" data-split-handle={index}
          style={{ left: String(left) + "%" }} role="slider" tabIndex={0}
          aria-label={`Grenze zwischen Variante ${String(index + 1)} und ${String(index + 2)}`}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={left}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            setChoiceBoundary(index, event.key === "Home" ? 0 : event.key === "End" ? 100 : left + step);
          }} />;
      })}
    </div>}
    <div className="satz-choices" data-choices>
      {draft.choices.map((choice, choiceIndex) => {
        const playback = choicePlayback(choice);
        const isTopfi = playback.type === "topfi";
        const alertId = playback.type === "alert" ? playback.alert_id : isTopfi ? playback.fallback_alert_id : 0;
        const playbackIndex = choice.actions.findIndex(isPlaybackAction);
        const extraActions = choice.actions.map((action, actionIndex) => ({ action, actionIndex }))
          .filter(({ action, actionIndex }) => actionIndex !== playbackIndex && !isPlaybackAction(action));
        const hasVariantSideEffects = extraActions.some(({ action }) =>
          action.type !== "ignore" || action.count_as !== null);
        const personalNotes = !hasPersonalTable(draft) || playback.type === "ignore" ? []
          : [...(isTopfi ? [{ text: PERSONAL_MEDIA_HINTS.topfi, warning: false }] : []),
            ...personalAlertNotes(alerts.find((alert) => alert.id === alertId), mediaLibrary)];
        const chosen = playback.type === "ignore" ? undefined : alerts.find((alert) => alert.id === alertId);
        const nowhere = chosen !== undefined && scenesOfAlert(chosen).length === 0;
        const playbackTypes = ["alert", ...(supportsTopfi ? ["topfi"] : []), "ignore"];
        return <div className="satz-choice" data-choice-row key={(ruleId ?? "new") + ":" + eventType + ":choice:" + choiceIndex}>
          <span className="satz-choice-swatch" aria-hidden="true"
            style={{ "--satz-color": playbackColor(playback, choiceIndex) } as CSSProperties} />
          {playback.type === "ignore" ? <span className="branch-buffer" aria-hidden="true" />
            : <span className="satz-choice-kind" aria-hidden="true"><Icon name={isTopfi ? "material" : "alerts"} size={16} /></span>}
          <label className="satz-weight" data-choice-weight-group>
            <span className="sr-only">Anteil in Prozent</span>
            {draft.choices.length === 1 ? <span className="satz-weight-fixed" data-choice-weight-fixed>100 %</span> : <>
              <input type="number" min="0" max="100" className="mono" aria-label={`Anteil Zeile ${String(choiceIndex + 1)} in Prozent`}
                data-choice-weight value={choice.weight_pct}
                onChange={(event) => setChoiceWeight(choiceIndex, Number(event.currentTarget.value))} />
              <span aria-hidden="true">%</span>
            </>}
          </label>
          <div className="satz-choice-playback action-list" data-choice-actions>
            <span className="sr-only" data-choice-title>Variante {String(choiceIndex + 1)}</span>
            <ControlSelect aria-label="Aktion" value={playback.type === "ignore" ? "ignore" : playback.type}
              onChange={(type) => setChoicePlayback(choiceIndex, type)}>
              {playbackTypes.map((type) => <option value={type} key={type}>{type === "alert" ? "Alert abspielen"
                : type === "topfi" ? "Topfi spricht" : "Nichts abspielen"}</option>)}
            </ControlSelect>
            <div className="satz-playback-config" data-action-row>
              {playback.type === "alert" && <ControlSelect aria-label="Alert" data-action-alert value={String(alertId)}
                onChange={(value) => updateChoice(choiceIndex, { actions: replaceChoicePlayback(choice.actions,
                  { type: "alert", alert_id: Number(value) }) })}>
                {alertId === 0 ? <option value="0">Alert wählen</option> : !alerts.some((alert) => alert.id === alertId) &&
                  <option value={String(alertId)}>Unbekannter Alert ({String(alertId)})</option>}
                {alerts.map((alert) => <option value={String(alert.id)} key={alert.id}>{alert.name}</option>)}
              </ControlSelect>}
              {isTopfi && <>
                <ControlSelect aria-label="Ersatz-Alert" data-action-alert value={String(alertId)}
                  onChange={(value) => updateChoice(choiceIndex, { actions: replaceChoicePlayback(choice.actions,
                    { ...playback, fallback_alert_id: Number(value) }) })}>
                  {alertId === 0 ? <option value="0">Alert wählen</option> : !alerts.some((alert) => alert.id === alertId) &&
                    <option value={String(alertId)}>Unbekannter Alert ({String(alertId)})</option>}
                  {alerts.map((alert) => <option value={String(alert.id)} key={alert.id}>Ersatz: {alert.name}</option>)}
                </ControlSelect>
                <ControlSelect aria-label="Wenn Topfi belegt" data-topfi-after-busy
                  value={playback.type === "topfi" ? playback.after_busy ?? "fallback" : "fallback"}
                  onChange={(value) => updateChoice(choiceIndex, { actions: replaceChoicePlayback(choice.actions,
                    { ...playback, after_busy: value as "fallback" | "retopfi" }) })}>
                  <option value="fallback">Wenn belegt: Ersatz spielen</option>
                  <option value="retopfi">Wenn belegt: später Topfi</option>
                </ControlSelect>
              </>}
            </div>
            {(isTopfi || playback.type === "ignore" || nowhere || personalNotes.length > 0) && <div className="satz-choice-hint" aria-live="polite">
              {isTopfi ? "Ist Topfi nicht bereit, spielt der Ersatz-Alert."
                : playback.type !== "ignore" ? null : hasVariantSideEffects
                  ? "In diesem Anteil wird nichts abgespielt. Die Zusatzaktionen dieser Variante" +
                    (draft.always_actions.length > 0 ? " und „Zusätzlich jedes Mal“" : "") + " laufen mit."
                  : draft.always_actions.length > 0 ? "In diesem Anteil läuft nur „Zusätzlich jedes Mal“."
                    : "In diesem Anteil wird nichts abgespielt."}
              {nowhere && <div className="personal-warning" data-scene-note>
                <Icon name="warning" size={16} /><span>{ALERT_NOWHERE_TEXT}</span></div>}
              {personalNotes.map((note) => <div key={note.text} className={note.warning ? "personal-warning" : undefined} data-personal-note>
                {note.warning && <Icon name="warning" size={16} />}<span>{note.text}</span></div>)}
            </div>}
            {extraActions.length > 0 && <details className="satz-variant-actions" data-variant-actions-details>
              <summary>Zusatzaktionen ({String(extraActions.length)})</summary>
              <div className="satz-variant-extra-list">
                {extraActions.map(({ action, actionIndex }) => {
                  const customDelta = action.type === "counter" &&
                    ((typeof action.delta === "number" && action.delta !== 1) ||
                      customCounterDeltaActions.has(action));
                  const changeAction = (next: ActionDraft) => updateAction("choices", actionIndex, next, choiceIndex);
                  const sceneModeKey = `${ruleId ?? "new"}:${eventType}:variant:${String(choiceIndex)}:${String(actionIndex)}`;
                  const sceneName = action.type === "obs_scene" ? action.scene : "";
                  return <div className="satz-extra" data-variant-action key={String(actionIndex)}>
                    <SideEffectRow action={action} eventType={eventType} conditions={draft.conditions} sample={sample}
                      counters={counters} targets={targets} sceneNames={sceneNames} variant
                      customCounterDelta={customDelta}
                      customScene={customSceneModes.has(sceneModeKey) || !sceneNames.includes(sceneName)}
                      onChange={changeAction}
                      onTypeChange={(type) => setChoiceSideEffectType(choiceIndex, actionIndex, type)}
                      onCounterDeltaModeChange={(custom) => setCounterDeltaMode(action, custom)}
                      onSceneModeChange={(custom) => setCustomSceneModes((current) => {
                        const next = new Set(current);
                        if (custom) next.add(sceneModeKey);
                        else next.delete(sceneModeKey);
                        return next;
                      })}
                      onRemove={() => {
                        removeChoiceSideEffect(choiceIndex, actionIndex);
                      }} />
                  </div>;
                })}
              </div>
              <SideEffectAddLink variant
                disabled={choice.actions.filter((action) => !isPlaybackAction(action)).length >= 8}
                onClick={() => addChoiceSideEffect(choiceIndex)} />
            </details>}
            {extraActions.length === 0 && <SideEffectAddLink variant
              disabled={choice.actions.filter((action) => !isPlaybackAction(action)).length >= 8}
              onClick={() => addChoiceSideEffect(choiceIndex)} />}
          </div>
          {draft.choices.length > 1 ? <button type="button" className="satz-remove"
            aria-label={`Variante ${String(choiceIndex + 1)} entfernen`}
            onClick={() => {
              const remaining = draft.choices.filter((_item, at) => at !== choiceIndex);
              const shares = distributeShares(remaining.map((item) => item.weight_pct), 100);
              setCustomCounterDeltaActions((current) => {
                const next = new Set(current);
                for (const action of draft.choices[choiceIndex]!.actions) next.delete(action);
                return next;
              });
              updateDraft({ choices: remaining.map((item, index) => ({ ...item, weight_pct: shares[index]! })) });
            }}>×</button> : <span className="satz-remove-space" />}
        </div>;
      })}
    </div>
    <div className="satz-weight-status" data-weight-status data-empty={String(draft.choices.length === 0)}
      data-valid={String(weightsValid)} aria-live="polite">
      <span data-weight-message>{weightsValid ? "" : "Die Anteile müssen zusammen 100 % ergeben."}</span>
    </div>
    <div className="satz-links">
      <button type="button" className="satz-link" data-add-choice disabled={draft.choices.length >= 10}
        onClick={addChoice}>{supportsTopfi ? "+ Zufällig auch anderer Alert oder Topfi" : "+ Zufällig auch anderer Alert"}</button>
    </div>
  </section>;
}
