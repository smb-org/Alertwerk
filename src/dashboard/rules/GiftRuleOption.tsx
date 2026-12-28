import type { Rule } from "../../shared/types";
import { hasPersonalTable } from "./personal-media-draft";
import { PERSONAL_MEDIA_HINTS } from "./personal-media-notes";
import { subOnlyConditionLabels, subOnlyWarning } from "./gift-rules-ui";

/** Sonderfall verschenkte Subs: Haken und Hinweise an einer Sub-Regel. */
export function GiftRuleOption({ draft, updateField }: {
  draft: Rule; updateField: (field: keyof Rule, value: Rule[keyof Rule]) => void;
}) {
  const giftWarning = draft.include_gifts ? subOnlyWarning(subOnlyConditionLabels(draft)) : null;
  const people = hasPersonalTable(draft);
  return <div className="satz-gifts" data-gift-rule>
    <label className="satz-check"><input type="checkbox" data-include-gifts checked={draft.include_gifts}
      aria-describedby={draft.include_gifts ? "gift-note" + (people ? " gift-people" : "") + (giftWarning ? " gift-warning" : "") : undefined}
      onChange={(event) => updateField("include_gifts", event.currentTarget.checked)} />
      <span>Gilt auch für verschenkte Subs</span></label>
    <div className="satz-gift-hints" aria-live="polite">{draft.include_gifts && <>
      <p id="gift-note" className="satz-gift-note" data-gift-note>{"{event} passt sich dem Ereignis an, {months} ist bei verschenkten Subs leer."}</p>
      {people && <p id="gift-people" className="satz-gift-note">{PERSONAL_MEDIA_HINTS.gifts}</p>}
      {giftWarning && <p id="gift-warning" className="satz-gift-note satz-gift-warning" data-gift-warning>{giftWarning}</p>}
    </>}</div>
  </div>;
}
