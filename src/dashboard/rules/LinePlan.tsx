import { useState, type CSSProperties } from "react";
import type { Rule, RuleEventType } from "../../shared/types";
import { Glyph } from "../event-log/icons";
import { BranchMark } from "./BranchMark";
import { branches, conditionsText, destination, families, familyIcon, lineColor, lineName, lineRules } from "./rule-line";
import type { AlertChoice, CounterItem, RuleListItem } from "./rule-types";

/** Übersicht aller Ereignisse: jede Linie mit ihren Regeln als Weichen und „Sonst“ als Endstation. */
import { draftKey } from "./kept-drafts";
import { DraftMark } from "./RuleRow";

export function LinePlan({ rules, visibleEventTypes, alerts, lists, counters, failed, openDrafts, onRetry, onOpen }: {
  rules: Rule[] | undefined; visibleEventTypes: readonly RuleEventType[]; alerts: AlertChoice[]; lists: RuleListItem[];
  counters: CounterItem[]; failed: boolean; openDrafts: ReadonlySet<string>; onRetry: () => void; onOpen: (type: RuleEventType, rule?: Rule) => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = (rule: Rule) => needle === "" || [rule.name, conditionsText(rule, lists),
    ...branches(rule, alerts, counters).map((out) => out.name)].join(" ").toLowerCase().includes(needle);
  // ponytail: feste Zahl Weichen je Breite, eine Messung der Spaltenbreite wäre genauer.
  // Beim Suchen am Handy stehen alle Treffer untereinander, ohne Sammelweiche.
  const room = needle !== "" && window.matchMedia?.("(max-width: 899px)").matches ? Infinity
    : window.matchMedia?.("(min-width: 1440px)").matches ? 5 : 4;
  const found = needle === "" ? 0 : (rules ?? []).filter(matches).length;

  const stop = (rule: Rule, type: RuleEventType) => {
    const out = branches(rule, alerts, counters)[0]!;
    return <button type="button" data-rule-stop={rule.id} className={matches(rule) ? "" : "is-unfound"} onClick={() => onOpen(rule.event_type, rule)}>
      <span className="plan-title"><strong>{rule.name}</strong>
        {openDrafts.has(draftKey(rule)) && <DraftMark />}
        <span>{rule.event_type !== type ? "aus Subs · " : ""}{conditionsText(rule, lists)}</span></span>
      <span className="plan-spur" aria-hidden="true" />
      <span className="plan-dest"><BranchMark kind={out.kind} />
        <span>{rule.enabled ? destination(rule, alerts, counters) : "aus, sonst " + out.name}</span></span>
    </button>;
  };

  return <div className={"plan" + (needle === "" ? "" : " is-searching")} data-rules-map>
    <div className="plan-head">
      <h1 className="panel-title" data-panel-heading="rules">Linienplan</h1>
      <p className="panel-intro" role="status">{failed ? "Die Regeln konnten nicht geladen werden."
        : "Die Regeln werden von oben nach unten geprüft. Die erste passende Regel spielt, sonst greift „Sonst“."}</p>
      <div className="plan-search">
        <span role="status" className={needle !== "" && found === 0 ? "is-zero" : undefined}>{needle === "" ? "" : found === 0 ? "Nichts gefunden" : String(found) + " Treffer"}</span>
        <input type="search" aria-label="Regel, Bedingung oder Alert suchen" placeholder="Regel, Bedingung oder Alert"
          value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      </div>
    </div>
    {failed ? <div className="plan-lines plan-failed"><p>Ohne die Regeln lässt sich der Plan nicht zeichnen.</p>
      <button type="button" className="btn-small" onClick={onRetry}>Erneut laden</button></div>
      : <ul className={"plan-lines" + (needle !== "" && found === 0 ? " is-empty" : "")} aria-label="Linienplan aller Ereignisse" aria-busy={rules === undefined}>
        {families.flatMap((family) => {
          const kinds = family.kinds.filter((kind) => visibleEventTypes.includes(kind));
          // Treffer auf einem Nebengleis klappen die Familie von selbst auf.
          const hit = needle !== "" && rules !== undefined && kinds.slice(1).some((kind) => lineRules(rules, kind).some(matches));
          // Ebenso ein offener Entwurf: Er soll im Plan zu sehen sein.
          const drafted = kinds.slice(1).some((kind) => openDrafts.has("new:" + kind) ||
            (rules !== undefined && lineRules(rules, kind).some((rule) => openDrafts.has(draftKey(rule)))));
          const forced = hit || drafted;
          const expanded = forced || open.has(family.label);
          return (expanded ? kinds : kinds.slice(0, 1)).map((type, index) => {
            const line = rules ? lineRules(rules, type) : [];
            const stops = line.filter((rule) => !rule.is_fallback);
            const rest = line.find((rule) => rule.is_fallback);
            // Am Handy zeigt die Suche jedes passende „Sonst“; bei verschenkten Subs kann es zwei geben.
            const rests = needle === "" ? [] : line.filter((rule) => rule.is_fallback && matches(rule));
            const ordered = needle === "" ? stops : [...stops.filter(matches), ...stops.filter((rule) => !matches(rule))];
            const shown = ordered.length > room ? ordered.slice(0, room - 1) : ordered;
            const name = index === 0 && !expanded ? family.label : lineName(type);
            return <li className={"plan-line" + (rules ? "" : " is-loading") + (line.some(matches) ? " has-hit" : "")} key={type} data-line={type}
              style={{ "--line": lineColor(type) } as CSSProperties}>
              <div className="plan-name">
                <button type="button" className="plan-depart" data-open-line={type} onClick={() => onOpen(type)}
                  aria-label={name + ": Linie öffnen, " + String(stops.length) + (stops.length === 1 ? " Regel" : " Regeln")}>
                  <span className="plan-disc"><Glyph name={familyIcon(family)} size={20} /></span><span className="plan-label">{name}</span>
                  {openDrafts.has("new:" + type) ? <DraftMark />
                    // Am Handy zeigt die Linie keine Halte: Dort steht die Marke am Namen.
                    : line.some((rule) => openDrafts.has(draftKey(rule))) && <span className="plan-phone-mark"><DraftMark /></span>}
                </button>
                {index === 0 && kinds.length > 1 && <button type="button" className="plan-toggle" aria-expanded={expanded} disabled={forced}
                  aria-label={family.label + ": weitere Arten " + (expanded ? "einklappen" : "zeigen")}
                  onClick={() => setOpen((current) => {
                    const next = new Set(current);
                    if (!next.delete(family.label)) next.add(family.label);
                    return next;
                  })}>{expanded ? "Zu" : family.more}</button>}
              </div>
              <ol className="plan-stops">
                {shown.map((rule) => <li key={rule.id} className={rule.enabled ? "" : "is-off"}>{stop(rule, type)}</li>)}
                {stops.length > shown.length && <li><button type="button" data-more-stops onClick={() => onOpen(type)}>
                  <span className="plan-title"><strong>+{stops.length - shown.length} Regeln</strong>
                    {ordered.slice(shown.length).some((rule) => openDrafts.has(draftKey(rule))) && <DraftMark />}</span>
                </button></li>}
                {rests.map((rule) => <li key={rule.id} className="plan-rest">
                  <button type="button" data-rule-stop={rule.id} onClick={() => onOpen(rule.event_type, rule)}>
                    <span className="plan-title"><strong>Sonst</strong>
                      {openDrafts.has(draftKey(rule)) && <DraftMark />}
                      <span>{rule.event_type !== type ? "aus Subs · " : ""}{destination(rule, alerts, counters)}</span></span>
                  </button></li>)}
              </ol>
              {rest ? <button type="button" className={"plan-end" + (matches(rest) ? "" : " is-unfound")}
                onClick={() => onOpen(rest.event_type, rest)}>
                <span className="plan-title"><strong>Sonst</strong>{openDrafts.has(draftKey(rest)) && <DraftMark />}</span>
                <span className="plan-spur" aria-hidden="true" />
                <span className="plan-dest"><BranchMark kind={branches(rest, alerts, counters)[0]!.kind} />
                  <span>{destination(rest, alerts, counters)}</span></span>
              </button> : <span className="plan-end" />}
              <span className="plan-count">{rules ? String(stops.length) + (stops.length === 1 ? " Regel" : " Regeln") +
                (rest ? ", Sonst: " + destination(rest, alerts, counters) : "") : ""}</span>
            </li>;
          });
        })}
        {needle !== "" && found === 0 && <li className="plan-none">Keine Regel gefunden.</li>}
      </ul>}
  </div>;
}
