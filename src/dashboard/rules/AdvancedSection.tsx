import type { Rule, RuleEventType } from "../../shared/types";
import { ControlSelect } from "./ControlSelect";
import type { TestSample } from "./rule-test-values";
import { TextTemplateEditor } from "./TextTemplateEditor";

export function AdvancedSection({ draft, eventType, sample, open, updateField }: {
  draft: Rule; eventType: RuleEventType; sample: TestSample; open: boolean;
  updateField: (field: keyof Rule, value: Rule[keyof Rule]) => void;
}) {
  const usesTopfi = [...draft.always_actions, ...draft.choices.flatMap((choice) => choice.actions)]
    .some((action) => action.type === "topfi");
  return <section className="satz-section" id="erweitert" tabIndex={-1} aria-labelledby="erweitert-heading" hidden={!open}>
    <h2 id="erweitert-heading">Erweitert</h2>
    <div className="satz-advanced-fields" data-advanced-fields>
      <div className="satz-advanced-field">
        <label htmlFor="queue-priority">Wenn mehrere Alerts warten</label>
        <ControlSelect id="queue-priority" value={String(draft.priority)}
          onChange={(value) => updateField("priority", Number(value) as Rule["priority"])}>
          <option value="0">Der Reihe nach</option><option value="1">Vor den normalen Alerts</option>
        </ControlSelect>
      </div>
      <div className="satz-advanced-field">
        <label htmlFor="tts-user-text">Nachricht des Zuschauers</label>
        <ControlSelect id="tts-user-text" aria-describedby={usesTopfi ? "tts-user-text-hint" : undefined}
          value={draft.tts_user_text === null ? "default" : String(draft.tts_user_text)}
          onChange={(value) => updateField("tts_user_text", value === "default" ? null : value === "true")}>
          <option value="default">Vorlesen, wenn im Alert an</option><option value="true">Immer vorlesen</option>
          <option value="false">Nie vorlesen</option>
        </ControlSelect>
        {usesTopfi && <p className="satz-template-hint" id="tts-user-text-hint">Gilt nicht, wenn Topfi spricht.</p>}
      </div>
      <div className="satz-own-text"><TextTemplateEditor eventType={eventType} conditions={draft.conditions} sample={sample}
        label="Eigener Text für diese Regel" hint="Leer = Text aus dem Alert. Gilt für Anzeige und Stimme. KI-Text hat Vorrang."
        value={draft.text_override ?? ""} onChange={(value) => updateField("text_override", value || null)} /></div>
      <p className="satz-tts-note">Ob der Alert spricht, stellst du im Alert-Editor im Reiter „Alert“ ein.</p>
    </div>
  </section>;
}
