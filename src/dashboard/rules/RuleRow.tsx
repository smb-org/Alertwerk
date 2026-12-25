import type { Rule } from "../../shared/types";
import { ruleSentence } from "./rule-summary";
import type { AlertChoice } from "./rule-types";

export function RuleRow({ rule, selected, rules, busy, alerts, personal, includesGifts, warning, onSelect, onEdit, onToggle, onDelete, onMove }: {
  rule: Rule;
  selected: boolean;
  rules: Rule[];
  busy: boolean;
  alerts: AlertChoice[];
  personal: boolean;
  includesGifts: boolean;
  warning: string | null;
  onSelect: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onMove: (offset: -1 | 1) => void;
}) {
  const isLegacyFallback = rule.is_legacy_fallback === true;
  const isPinned = rule.is_fallback || isLegacyFallback;
  const movable = rules.filter((item) => !item.is_fallback && !item.is_legacy_fallback);
  const index = movable.findIndex((item) => item.id === rule.id);
  const describedBy = [personal ? "rule-personal-" + String(rule.id) : "", includesGifts ? "rule-gifts-" + String(rule.id) : "",
    warning ? "rule-hint-" + String(rule.id) : ""].filter(Boolean).join(" ");
  const topfi = [...(rule.always_actions ?? []), ...(rule.choices ?? []).flatMap((choice) => choice.actions)]
    .some((action) => action.type === "topfi");

  const info = (
    <button type="button" className="rule-info rule-edit" aria-label={"Regel bearbeiten: " + rule.name} onClick={onSelect}
      aria-describedby={describedBy || undefined}>
      <span className="rule-title">
        <strong>{rule.is_fallback ? "Sonst" : isLegacyFallback ? "Alle Verlängerungen" : rule.name}</strong>
        {personal && <span className="chip" id={"rule-personal-" + String(rule.id)} data-chip="personal">Persönlich</span>}
        {includesGifts && <span className="chip" id={"rule-gifts-" + String(rule.id)} data-chip="gifts">auch Geschenke</span>}
      </span>
      <span className="rule-sentence">{ruleSentence(rule, alerts)}</span>
      {warning && <span className="rule-hint" id={"rule-hint-" + String(rule.id)} data-rule-warning>{warning}</span>}
    </button>
  );
  const tags = (
    <div className="rule-tags">
      {rule.is_fallback ? <span className="chip fallback-lock">fest</span> : <>
        {isLegacyFallback && <span className="chip">Umstellung</span>}
        {rule.priority === 1 && <span className="chip">Vorrang</span>}
        {rule.cooldown_s > 0 && <span className="chip">Cooldown {rule.cooldown_s} s</span>}
        {topfi && <span className="chip">Topfi</span>}
        <button type="button" className="rule-edit" onClick={onEdit}>Bearbeiten</button>
        {!isLegacyFallback && <>
          <button type="button" className="rule-edit" aria-label="Nach oben verschieben" disabled={index === 0 || busy}
            onClick={() => onMove(-1)}>↑</button>
          <button type="button" className="rule-edit" aria-label="Nach unten verschieben"
            disabled={index === movable.length - 1 || busy} onClick={() => onMove(1)}>↓</button>
        </>}
        <button type="button" className="rule-edit" aria-label="Regel löschen" disabled={busy} onClick={onDelete}>Löschen</button>
      </>}
    </div>
  );

  return <article className={"rule-row" + (selected ? " is-selected" : "") +
    (rule.is_fallback ? " fallback-row" : isLegacyFallback ? " legacy-fallback-row" : "")} data-rule-id={rule.id}>
    <button type="button" className="rule-edit" aria-label="Verschieben" disabled={isPinned || busy}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        onMove(event.key === "ArrowUp" ? -1 : 1);
        event.preventDefault();
      }}>{isPinned ? "" : "⠿"}</button>
    {!rule.is_fallback && <button type="button" className="rule-toggle" role="switch"
      aria-checked={Boolean(rule.enabled)} aria-label={"Regel " + rule.name + (rule.enabled ? " deaktivieren" : " aktivieren")} disabled={busy}
      onClick={onToggle} />}
    {rule.is_fallback ? <>{info}{tags}</> : <div className="rule-body">{info}{tags}</div>}
  </article>;
}
