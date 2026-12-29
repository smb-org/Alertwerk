import { useMemo, useRef } from "react";
import type { Rule, RuleEventType } from "../../shared/types";
import { mergeGiftRules } from "../../shared/gift-rules";
import { InheritedRuleRow } from "./InheritedRuleRow";
import { draftKey } from "./kept-drafts";
import { RULE_TEMPLATES, ruleTemplateAllowed } from "./rule-draft";
import { RuleRow } from "./RuleRow";
import {
  hiddenRuleWarning, isPersonalRule, personalRuleHints, subOnlyConditionLabels, subOnlyWarning, unreachableBecause
} from "./gift-rules-ui";
import { personalRuleWarnings, type PersonalMediaLibrary } from "./personal-media-notes";
import { branches, conditionsText, outcomes } from "./rule-line";
import { ruleError } from "./rule-write";
import type { AlertChoice, CounterItem, RuleListItem } from "./rule-types";

// Der Fehler-Toast kommt schon aus useWrite.onError; hier bleibt nichts zu tun.
function ignoreRejectedWrite(): void { /* bereits gemeldet */ }

export function RuleListPanel({ query, onQuery, eventType, eventLabel, rules, subRules, allRules, alerts, lists, counters, selectedId, busy, loading, subLoading,
  loadingAnnounced, alertsLoading, templateOpen, onToggleTemplates, onTemplate, onNewRule, onOpenSubRule, onSelect, onEdit, onDuplicate, onToggle, onDelete,
  onMove, newDraft, openDrafts, mediaLibrary }: {
  query: string; onQuery: (query: string) => void;
  eventType: RuleEventType; eventLabel: string; rules: Rule[]; subRules: Rule[]; allRules: Rule[] | undefined;
  alerts: AlertChoice[]; lists: RuleListItem[]; counters: CounterItem[]; selectedId: number | undefined; busy: boolean;
  loading: { data: unknown; isPending: boolean; isFetching: boolean; isError: boolean; error: unknown };
  subLoading: { data: unknown; isPending: boolean; isError: boolean };
  loadingAnnounced: boolean; templateOpen: boolean;
  /** Die Alerts laden zum ersten Mal: Eine neue Regel bekäme noch keinen vorbelegt. */
  alertsLoading: boolean;
  onToggleTemplates: () => void; onTemplate: (kind: string) => void; onNewRule: () => void;
  onOpenSubRule: (rule: Rule) => void; onSelect: (rule: Rule) => void; onEdit: (rule: Rule) => void;
  onDuplicate: (rule: Rule) => void;
  onToggle: (rule: Rule) => Promise<void>; onDelete: (rule: Rule) => Promise<void>;
  onMove: (rule: Rule, offset: number) => Promise<void>;
  /** Die noch nie gespeicherte Regel im Editor. */
  newDraft?: { name: string; selected: boolean; onOpen: () => void };
  /** Regeln mit ungespeichertem Entwurf (`draftKey`). */
  openDrafts: ReadonlySet<string>;
  /** Stand der Mediathek für die Warnungen der Tabellen; `null` oder weggelassen: keine Warnung zu Medien. */
  mediaLibrary?: PersonalMediaLibrary | null;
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
    return [neverReached(rule, ordered), subOnlyWarning(subOnlyConditionLabels(rule)),
      ...personalRuleHints(rule, ordered, onGiftTab)].filter((warning): warning is string => warning !== null);
  }
  function rowWarning(rule: Rule, ordered: readonly Rule[]): string | null {
    if (!rule.enabled) return null;
    if (onGiftTab && rule.is_fallback) {
      const hiding = ordered.find((item) => item.event_type === "alertwerk.sub" && item.is_fallback && item.enabled);
      return hiding ? "Wird nie erreicht, weil das „Sonst“ der Subs darüber auch für verschenkte Subs gilt." : null;
    }
    if (rule.is_fallback || rule.is_legacy_fallback === true) return null;
    return hiddenRuleWarning(rule, ordered, eventType === "alertwerk.sub" ? giftRules : null) ??
      (personalRuleHints(rule, ordered, onGiftTab).join(" ") || null);
  }
  const tableWarnings = (rule: Rule): string[] => rule.enabled ? personalRuleWarnings(rule, alerts, mediaLibrary) : [];
  const movable = rules.filter((rule) => !rule.is_fallback && !rule.is_legacy_fallback);
  // Nur was in dieser Liste angefasst wurde, lässt sich hier ablegen, kein Inhalt von außen.
  const dragged = useRef<number | null>(null);
  /** Gezogene Regel auf eine andere derselben Linie fallen lassen; die Pfeile bleiben der Weg ohne Maus. */
  function dropOn(target: Rule, fromId: number): void {
    const from = movable.find((rule) => rule.id === fromId);
    const to = movable.findIndex((rule) => rule.id === target.id);
    if (from && to >= 0 && from.id !== target.id) onMove(from, to - movable.indexOf(from)).catch(ignoreRejectedWrite);
  }
  const showList = loading.data !== undefined;
  // Die Suche blendet nur aus, die Reihenfolge und das Verschieben rechnen weiter mit allen Regeln.
  const needle = query.trim().toLowerCase();
  const matches = (rule: Rule) => needle === "" || [rule.name, conditionsText(rule, lists),
    ...outcomes(rule, alerts, counters)].join(" ").toLowerCase().includes(needle);
  const count = rules.filter((rule) => !rule.is_fallback).length;
  return <section className="rules-list">
    <div className="card-head">
      <h2 data-rule-event-label className="sr-only">{eventLabel}</h2>
      <span className="rules-count">{loading.data === undefined ? "" : String(count) + (count === 1 ? " Regel" : " Regeln") + ", von oben geprüft"}</span>
      <input type="search" className="rules-search" aria-label="Regeln dieser Linie suchen" placeholder="Suchen" value={query}
        onChange={(event) => onQuery(event.currentTarget.value)} />
      <div className="action-row">
        <div className="rule-template-control">
          <button type="button" className="btn-small float-trigger" data-rule-template aria-expanded={templateOpen}
            disabled={alertsLoading} onClick={onToggleTemplates}>Aus Vorlage</button>
          <div className="rule-template-menu float float-menu" data-rule-template-menu hidden={!templateOpen}>
            {RULE_TEMPLATES.map(({ kind }) => <button
              key={kind}
              type="button"
              data-template-kind={kind}
              disabled={!ruleTemplateAllowed(kind, eventType)}
              onClick={() => onTemplate(kind)}
            >{kind}</button>)}
          </div>
        </div>
        <button type="button" className="btn-small" data-new-rule disabled={alertsLoading} onClick={onNewRule}>+ Regel hinzufügen</button>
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
      {newDraft && <article className={"rule-row draft-row" + (newDraft.selected ? " is-selected" : "")} data-draft>
        <span className="rule-gutter" aria-hidden="true" />
        <div className="rule-body"><button type="button" className="rule-info" onClick={newDraft.onOpen}>
          <span className="rule-title"><strong>{newDraft.name.trim() || "Neue Regel"}</strong></span>
          <span className="rule-sentence"><span className="rule-conditions">nicht gespeichert</span></span>
        </button></div>
      </article>}
      {showList && listedRules.filter(matches).map((rule) => {
        const own = ownRulesById.get(rule.id);
        if (!own || own.event_type !== eventType) {
          return <InheritedRuleRow key={"inherited:" + rule.id} rule={rule}
            sentence={conditionsText(rule, lists) + " · " + outcomes(rule, alerts, counters).join(", ")} personal={isPersonalRule(rule)}
            warnings={rule.enabled ? inheritedWarnings(rule, listedRules) : []} tableWarnings={tableWarnings(rule)}
            onOpen={() => onOpenSubRule(rule)} />;
        }
        return <RuleRow
          unsaved={openDrafts.has(draftKey(own))}
          key={eventType + ":" + rule.id}
          rule={own}
          selected={selectedId === rule.id}
          rules={rules}
          busy={busy}
          conditions={conditionsText(own, lists)}
          outs={branches(own, alerts, counters)}
          draggedRef={dragged}
          onDrop={(fromId) => dropOn(own, fromId)}
          personal={tabMarksRules && !own.is_fallback && isPersonalRule(own)}
          includesGifts={eventType === "alertwerk.sub" && own.include_gifts === true}
          warning={rowWarning(own, listedRules)}
          tableWarnings={tableWarnings(own)}
          onSelect={() => { onSelect(own); }}
          onEdit={() => { onEdit(own); }}
          onDuplicate={() => { onDuplicate(own); }}
          onToggle={() => { onToggle(own).catch(ignoreRejectedWrite); }}
          onDelete={() => { onDelete(own).catch(ignoreRejectedWrite); }}
          onMove={(offset) => { onMove(own, offset).catch(ignoreRejectedWrite); }}
        />;
      })}
      {showList && rules.length === 0 && !loading.isError &&
        <p className="muted rules-message rules-empty-message">Noch keine Regeln für diesen Ereignistyp.</p>}
      {showList && needle !== "" && !listedRules.some(matches) && <p className="muted rules-message" role="status">Nichts gefunden.</p>}
    </div>
  </section>;
}
