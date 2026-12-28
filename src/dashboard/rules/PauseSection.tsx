import type { Rule } from "../../shared/types";
import { ControlSelect } from "./ControlSelect";
import { hasPersonalTable } from "./personal-media-draft";
import { PERSONAL_MEDIA_HINTS } from "./personal-media-notes";
import { cooldownValueInUnit, customCooldownValue } from "./rule-draft";

export function PauseSection({ draft, selectionKey, customCooldown, setCustomCooldown, updateDraft, updateField }: {
  draft: Rule; selectionKey: string; customCooldown: { selection: string; unit: number } | null;
  setCustomCooldown: (value: { selection: string; unit: number }) => void;
  updateDraft: (patch: Partial<Rule>) => void; updateField: (field: keyof Rule, value: Rule[keyof Rule]) => void;
}) {
  const customCooldownUnit = customCooldown?.selection === selectionKey
    ? customCooldown.unit : customCooldownValue(draft.cooldown_s).unit;
  const cooldownInputValue = cooldownValueInUnit(draft.cooldown_s, customCooldownUnit);
  return <section className="satz-section" id="pause" tabIndex={-1} aria-labelledby="pause-heading">
    <h2 id="pause-heading" className="bench-word"><span aria-hidden="true">danach</span><span className="sr-only">Pause danach</span></h2>
    <div className="satz-pause-row">
      <div className="satz-segmented" role="group" aria-label="Pause danach">
        {[["0", "Keine"], ["60", "1 Min"], ["3600", "1 Std"], ["86400", "1× pro Tag"]].map(([value, label]) =>
          <button type="button" key={value} data-pause={value} aria-pressed={String(draft.cooldown_s) === value}
            onClick={() => updateDraft({ cooldown_s: Number(value) })}>{label}</button>)}
      </div>
      <div className="satz-custom-pause">
        <input id="cooldown" className="satz-control satz-number" aria-label="Eigene Pause" type="number" min="1" max="86400"
          value={cooldownInputValue} placeholder="Eigene Pause"
          onChange={(event) => updateDraft({ cooldown_s: Number(event.currentTarget.value) * customCooldownUnit })} />
        <ControlSelect aria-label="Pause-Einheit" value={String(customCooldownUnit)}
          onChange={(value) => {
            const unit = Number(value);
            setCustomCooldown({ selection: selectionKey, unit });
            updateDraft({ cooldown_s: Number(cooldownInputValue || 1) * unit });
          }}>
          <option value="1">Sek</option><option value="60">Min</option><option value="3600">Std</option><option value="86400">Tage</option>
        </ControlSelect>
      </div>
      {draft.cooldown_s > 0 && <div className="satz-segmented" role="group" aria-label="Pause gilt">
        <button type="button" data-pause-scope="rule" aria-pressed={draft.cooldown_scope === "rule"}
          onClick={() => updateField("cooldown_scope", "rule")}>für alle</button>
        <button type="button" data-pause-scope="user" aria-pressed={draft.cooldown_scope === "user"}
          onClick={() => updateField("cooldown_scope", "user")}>pro Zuschauer</button>
      </div>}
    </div>
    {draft.cooldown_s > 0 && hasPersonalTable(draft) && <p className="personal-note">{PERSONAL_MEDIA_HINTS.cooldown}</p>}
  </section>;
}
