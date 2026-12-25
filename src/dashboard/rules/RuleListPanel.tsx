import { useMemo } from "react";
import type { Rule, RuleEventType } from "../../shared/types";
import { mergeGiftRules } from "../../shared/gift-rules";
import { InheritedRuleRow } from "./InheritedRuleRow";
import { RuleRow } from "./RuleRow";
import { hiddenRuleWarning, isPersonalRule, subOnlyConditionLabels, subOnlyWarning, unreachableBecause } from "./gift-rules-ui";
import { ruleSentence } from "./rule-summary";
import { ruleError } from "./rule-write";
import type { AlertChoice } from "./rule-types";

// Der Fehler-Toast kommt schon aus useWrite.onError; hier bleibt nichts zu tun.
function ignoreRejectedWrite(): void { /* bereits gemeldet */ }

export function RuleListPanel({ eventType, eventLabel, rules, subRules, allRules, alerts, selectedId, busy, loading, subLoading,
  loadingAnnounced, templateOpen, onToggleTemplates, onTemplate, onNewRule, onOpenSubRule, onSelect, onEdit, onToggle, onDelete,
  onMove }: {
  eventType: RuleEventType; eventLabel: string; rules: Rule[]; subRules: Rule[]; allRules: Rule[] | undefined;
  alerts: AlertChoice[]; selectedId: number | undefined; busy: boolean;
  loading: { data: unknown; isPending: boolean; isFetching: boolean; isError: boolean; error: unknown };
  subLoading: { data: unknown; isPending: boolean; isError: boolean };
  loadingAnnounced: boolean; templateOpen: boolean;
  onToggleTemplates: () => void; onTemplate: (kind: string) => void; onNewRule: () => void;
  onOpenSubRule: (rule: Rule) => void; onSelect: (rule: Rule) => void; onEdit: (rule: Rule) => void;
  onToggle: (rule: Rule) => Promise<void>; onDelete: (rule: Rule) => Promise<void>;
  onMove: (rule: Rule, offset: -1 | 1) => Promise<void>;
}) {
  const onGiftTab = eventType === "channel.subscription.gift";
  const ownRulesById = useMemo(() => new Map(rules.map((rule) => [rule.id, rule])), [rules]);
  /** The list as a gift checks it on the gift tab (own and inherited rules); the plain list elsewhere. For display only. */
  const listedRules = useMemo(() => onGiftTab ? mergeGiftRules(rules, subRules) : rules, [onGiftTab, rules, subRules]);
  /** The gift rules of the channel, for the hint on the sub tab. Empty until the list of all rules is loaded. */
  const giftRules = useMemo(() => (allRules ?? []).filter((rule) => rule.event_type === "channel.subscription.gift")
    .sort((a, b) => a.position - b.position), [allRules]);
  const tabMarksRules = eventType === "alertwerk.sub" || onGiftTab;
  function neverReached(rule: Rule, ordered: readonly Rule[]): string | null {
    const above = unreachableBecause(rule, ordered);
    return above ? "Wird nie erreicht, weil „" + above.name + "“ darüber für alle gilt." : null;
  }
  function inheritedWarnings(rule: Rule, ordered: readonly Rule[]): string[] {
    return [neverReached(rule, ordered), subOnlyWarning(subOnlyConditionLabels(rule))]
      .filter((warning): warning is string => warning !== null);
  }
  function rowWarning(rule: Rule, ordered: readonly Rule[]): string | null {
    if (!rule.enabled) return null;
    if (onGiftTab && rule.is_fallback) {
      const hiding = ordered.find((item) => item.event_type === "alertwerk.sub" && item.is_fallback && item.enabled);
      return hiding ? "Wird nie erreicht, weil das „Sonst“ der Subs darüber auch für verschenkte Subs gilt." : null;
    }
    if (rule.is_fallback || rule.is_legacy_fallback === true) return null;
    return hiddenRuleWarning(rule, ordered, eventType === "alertwerk.sub" ? giftRules : null);
  }
  const showList = loading.data !== undefined;
  return <section className="card rules-list">
    <div className="card-head">
      <h2 data-rule-event-label>{eventLabel}</h2>
      <div className="action-row">
        <div className="rule-template-control">
          <button type="button" className="btn-small" data-rule-template aria-expanded={templateOpen}
            onClick={onToggleTemplates}>Aus Vorlage</button>
          <div className="rule-template-menu" data-rule-template-menu hidden={!templateOpen}>
            {["Bot-Schutz", "Stammraider", "Erster Sub", "Upgrade", "Topfi teilweise"].map((kind) => <button
              key={kind}
              type="button"
              data-template-kind={kind}
              disabled={(kind === "Stammraider" && eventType !== "channel.raid") ||
                ((kind === "Erster Sub" || kind === "Upgrade" || kind === "Topfi teilweise") &&
                  eventType !== "alertwerk.sub")}
              onClick={() => onTemplate(kind)}
            >{kind}</button>)}
          </div>
        </div>
        <button type="button" className="btn-small" data-new-rule onClick={onNewRule}>+ Regel hinzufügen</button>
      </div>
    </div>
    <div id="rules" className="rules rules-reserved" aria-live="polite"
      aria-busy={loading.isFetching && !loading.isPending} data-rule-list-event={eventType}>
      <span className="sr-only" role="status">{loadingAnnounced && loading.isPending ? "Regeln werden geladen …" : ""}</span>
      {loading.isPending && <>
        {[0, 1, 2].map((row) => <div className="rules-skeleton-row" aria-hidden="true" key={row}>
          <span className="rules-skeleton-marker" />
          <span className="rules-skeleton-toggle" />
          <span className="rules-skeleton-copy" />
          <span className="rules-skeleton-actions" />
        </div>)}
      </>}
      {loading.isError && <p className="muted rules-message">{ruleError(loading.error)}</p>}
      {showList && onGiftTab && subLoading.isError && <p className="muted rules-message" data-inherited-status>
        {subLoading.data
          ? "Die Sub-Regeln für verschenkte Subs konnten nicht aktualisiert werden. Die übernommenen Zeilen sind möglicherweise veraltet."
          : "Die Sub-Regeln für verschenkte Subs konnten nicht geladen werden. Die Liste zeigt nur die eigenen Regeln; die wirkliche Prüfreihenfolge kann davon abweichen."}</p>}
      {showList && onGiftTab && subLoading.isPending &&
        <p className="muted rules-message" data-inherited-status>Sub-Regeln für verschenkte Subs werden geladen …</p>}
      {showList && listedRules.map((rule) => {
        const own = ownRulesById.get(rule.id);
        if (!own || own.event_type !== eventType) {
          return <InheritedRuleRow key={"inherited:" + rule.id} rule={rule}
            sentence={ruleSentence(rule, alerts)} personal={isPersonalRule(rule)}
            warnings={rule.enabled ? inheritedWarnings(rule, listedRules) : []}
            onOpen={() => onOpenSubRule(rule)} />;
        }
        return <RuleRow
          key={eventType + ":" + rule.id}
          rule={own}
          selected={selectedId === rule.id}
          rules={rules}
          busy={busy}
          alerts={alerts}
          personal={tabMarksRules && !own.is_fallback && isPersonalRule(own)}
          includesGifts={eventType === "alertwerk.sub" && own.include_gifts === true}
          warning={rowWarning(own, listedRules)}
          onSelect={() => { onSelect(own); }}
          onEdit={() => { onEdit(own); }}
          onToggle={() => { onToggle(own).catch(ignoreRejectedWrite); }}
          onDelete={() => { onDelete(own).catch(ignoreRejectedWrite); }}
          onMove={(offset) => { onMove(own, offset).catch(ignoreRejectedWrite); }}
        />;
      })}
      {showList && rules.length === 0 && !loading.isError &&
        <p className="muted rules-message rules-empty-message">Noch keine Regeln für diesen Ereignistyp.</p>}
    </div>
  </section>;
}
