import { TableWarnings } from "./RuleRow";

/** A sub rule with the gift flag, shown in the tab "Verschenkte Subs" where a gift checks it. Read-only; edited in the tab "Subs". */
export function InheritedRuleRow({ rule, sentence, personal, warnings, tableWarnings = [], onOpen }: {
  rule: { id: number; name: string; enabled: boolean; is_fallback: boolean };
  sentence: string;
  personal: boolean;
  warnings: readonly string[];
  tableWarnings?: readonly string[];
  onOpen: () => void;
}) {
  const title = rule.is_fallback ? "Sonst" : rule.name;
  return <article className={"rule-row inherited-row" + (rule.enabled ? "" : " is-off")} data-rule-id={rule.id} data-inherited
    data-rule-enabled={String(rule.enabled)}>
    <span className="rule-gutter" aria-hidden="true" />
    <div className="rule-body"><div className="rule-info">
      <span className="rule-title">
        <strong>{title}</strong>
        <span className="chip">aus Subs</span>
        {personal && <span className="chip" data-chip="personal">Persönlich</span>}
        {!rule.enabled && <span className="chip" data-chip="off">inaktiv</span>}
      </span>
      <span className="rule-sentence">{sentence}</span>
      {warnings.map((warning) => <span key={warning} className="rule-hint" data-rule-warning>{warning}</span>)}
      {tableWarnings.length > 0 && <span className="rule-hint" data-rule-warning>
        <TableWarnings warnings={tableWarnings} /></span>}
    </div>
    <div className="rule-tags">
      <button type="button" className="rule-edit" data-open-sub-rule aria-label={"Sub-Regel öffnen: " + title}
        onClick={onOpen}>Öffnen →</button>
    </div></div>
  </article>;
}
