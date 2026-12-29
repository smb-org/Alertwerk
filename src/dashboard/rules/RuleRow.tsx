import type { MutableRefObject } from "react";
import type { Rule } from "../../shared/types";
import { BranchMark } from "./BranchMark";
import { Icon } from "../shell/icons";
import { RuleMenu } from "./RuleMenu";
import { branchText, type Branch } from "./rule-line";

/** Zeichen an einer Regel, deren Entwurf noch nicht gespeichert ist. */
export function DraftMark() {
  return <span className="draft-mark" title="Ungespeicherter Entwurf">Entwurf</span>;
}

/** Warnungen der Tabelle „Video je Person“, je eine eigene Zeile mit Warnzeichen. */
export function TableWarnings({ warnings }: { warnings: readonly string[] }) {
  return warnings.map((warning) => <span key={warning} className="rule-table-warning" data-table-warning>
    <Icon name="warning" size={14} />{warning}</span>);
}

export function RuleRow({ rule, selected, rules, busy, conditions, outs, draggedRef, onDrop, personal, includesGifts, warning, tableWarnings = [], unsaved, onSelect, onEdit, onDuplicate, onToggle, onDelete, onMove }: {
  rule: Rule;
  selected: boolean;
  rules: Rule[];
  busy: boolean;
  conditions: string;
  outs: Branch[];
  draggedRef: MutableRefObject<number | null>;
  onDrop: (fromId: number) => void;
  personal: boolean;
  includesGifts: boolean;
  warning: string | null;
  tableWarnings?: readonly string[];
  unsaved: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onMove: (offset: -1 | 1) => void;
}) {
  const isLegacyFallback = rule.is_legacy_fallback === true;
  const isPinned = rule.is_fallback || isLegacyFallback;
  const movable = rules.filter((item) => !item.is_fallback && !item.is_legacy_fallback);
  const index = movable.findIndex((item) => item.id === rule.id);
  // Eine zurückgeholte Chat-Regel ist aus, bis der Kanal ihren Chat-Platz hat.
  const activation = rule.activation === "pending" ? "Noch nicht aktiv: Chat-Platz wird bestätigt"
    : rule.activation === "failed" ? "Ausgeschaltet: kein Chat-Platz" : null;
  const hint = [activation, warning].filter(Boolean).join(" · ");
  const hasHint = hint !== "" || tableWarnings.length > 0;
  const describedBy = [personal ? "rule-personal-" + String(rule.id) : "", includesGifts ? "rule-gifts-" + String(rule.id) : "",
    hasHint ? "rule-hint-" + String(rule.id) : ""].filter(Boolean).join(" ");
  const topfi = [...(rule.always_actions ?? []), ...(rule.choices ?? []).flatMap((choice) => choice.actions)]
    .some((action) => action.type === "topfi");

  const shares = outs.filter((out) => !out.always);
  const always = outs.find((out) => out.always);

  const info = (
    <button type="button" className="rule-info rule-edit" aria-label={"Regel bearbeiten: " + rule.name} onClick={onSelect}
      aria-describedby={describedBy || undefined}>
      <span className="rule-title">
        <strong>{rule.is_fallback ? "Sonst" : isLegacyFallback ? "Alle Verlängerungen" : rule.name}</strong>
        {personal && <span className="chip" id={"rule-personal-" + String(rule.id)} data-chip="personal">Persönlich</span>}
        {includesGifts && <span className="chip" id={"rule-gifts-" + String(rule.id)} data-chip="gifts">auch Geschenke</span>}
      </span>
      <span className="rule-sentence">
        <span className="rule-conditions">{conditions}</span>
        {/* Mehrere Ausgänge zeigt nur die gewählte Regel einzeln; ein einzelnes Ziel bleibt rechts, ohne Höhensprung. */}
        {selected && outs.length > 1 && <span className="rule-branches">
          {shares.slice(0, 3).map((out, at) => <span key={at}>{branchText(out)}</span>)}
          {shares.length > 3 && <span>+{shares.length - 3} weitere</span>}
          {always && <span>{always.name}</span>}
        </span>}
      </span>
      {(!selected || outs.length === 1) && <span className="rule-dest"><BranchMark kind={outs[0]!.kind} /><span>{outs[0]!.kind === "none" ? branchText(outs[0]!) : outs[0]!.name}</span>
        {shares.length > 1 && <b>+{shares.length - 1}</b>}</span>}
      {hasHint && <span className="rule-hint" id={"rule-hint-" + String(rule.id)} data-rule-warning>
        {hint}<TableWarnings warnings={tableWarnings} /></span>}
    </button>
  );
  const meta = [isLegacyFallback && "Umstellung", rule.priority === 1 && "Vorrang",
    rule.cooldown_s > 0 && "Cooldown " + String(rule.cooldown_s) + " s", topfi && "Topfi"].filter(Boolean) as string[];
  const menu = rule.is_fallback ? <span className="rule-fixed fallback-lock">fest</span>
    : <RuleMenu label={"Aktionen für „" + (isLegacyFallback ? "Alle Verlängerungen" : rule.name) + "“"}>
      <button type="button" className="rule-edit" onClick={onEdit}>Bearbeiten</button>
      {/* „Alle Verlängerungen“ steht fest über „Sonst“, darunter ist kein Platz für eine Kopie. */}
      {!isLegacyFallback && <>
        <button type="button" className="rule-edit" data-rule-duplicate disabled={busy} onClick={onDuplicate}>Duplizieren</button>
        <button type="button" className="rule-edit" aria-label="Nach oben verschieben" disabled={index === 0 || busy}
          onClick={() => onMove(-1)}>↑ Nach oben</button>
        <button type="button" className="rule-edit" aria-label="Nach unten verschieben"
          disabled={index === movable.length - 1 || busy} onClick={() => onMove(1)}>↓ Nach unten</button>
      </>}
      <button type="button" className="rule-edit rule-delete" aria-label="Regel löschen" disabled={busy} onClick={onDelete}>Löschen</button>
    </RuleMenu>;

  const draggable = !isPinned && !busy;
  return <article draggable={draggable} onDragStart={(event) => {
    event.dataTransfer.setData("text/plain", String(rule.id));
    event.dataTransfer.effectAllowed = "move";
    draggedRef.current = rule.id;
  }} onDragEnd={() => { draggedRef.current = null; }}
  onDragOver={(event) => { if (!isPinned && draggedRef.current !== null) event.preventDefault(); }} onDrop={(event) => {
    event.preventDefault();
    const fromId = draggedRef.current;
    draggedRef.current = null;
    if (!busy && fromId !== null) onDrop(fromId);
  }} className={"rule-row" + (selected ? " is-selected" : "") + (rule.enabled ? "" : " is-off") +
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
    <div className="rule-body">{info}{(meta.length > 0 || unsaved) && <div className="rule-tags">
      {unsaved && <DraftMark />}
      {meta.map((text) => <span className="rule-meta" key={text}>{text}</span>)}
    </div>}</div>
    {menu}
  </article>;
}
