import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  RelatedRule, RestoreElement, RestorePlan, RestoreRequest, RestoreRuleMode, RestoreStatus, RestoreVersionKey
} from "../../shared/changes";
import { ApiError, displayError } from "../data/api";
import { keys } from "../data/keys";
import { confirmLive } from "../shell/live-ask";
import { Icon } from "../shell/icons";
import { toast } from "../shell/toast";
import { planRestore, reloadChannel, resultText, type CheckEntry } from "./restore";
import {
  elementName, isBringBack, issueText, kindOf, lastChangeText, refNames, statusInfo, timeText, actorName
} from "./texts";
import { branches, branchText } from "../rules/rule-line";
import { useApplyRestore } from "./useRestore";

interface Excluded { kind: string; key: string; name: string; seqs: number[] }
interface Decision { mode?: RestoreRuleMode; versions: ReadonlyMap<number, RestoreVersionKey> }

const elementId = (element: { kind: string; key: string }): string => `${element.kind}:${element.key}`;
const SHOWN = 20;
const PAGE = 100;

export function Check({ channelId, entries, foreign, onClose, onDone }: {
  channelId: string; entries: CheckEntry[]; foreign: string | null; onClose: () => void; onDone: (seqs: number[]) => void;
}) {
  const client = useQueryClient();
  const write = useApplyRestore(channelId);
  const heading = useRef<HTMLHeadingElement>(null);
  const body_ = useRef<HTMLDivElement>(null);
  const [excluded, setExcluded] = useState<ReadonlyMap<string, Excluded>>(new Map());
  const [decisions, setDecisions] = useState<ReadonlyMap<string, Decision>>(new Map());
  const [dropImported, setDropImported] = useState(true);
  const [notice, setNotice] = useState("");
  const [all, setAll] = useState(0);

  const seqs = entries.map((entry) => entry.seq);
  const imports = entries.filter((entry) => entry.action === "import").map((entry) => ({ seq: entry.seq }));
  const body: RestoreRequest = {
    seqs,
    ...(excluded.size ? { exclude: [...excluded.values()].flatMap(({ kind, key, seqs: from }) => from.map((seq) => ({ seq, kind, key }))) } : {}),
    ...(decisions.size ? { rules: [...decisions].flatMap(([recordId, { mode, versions }]) => mode
      ? [{ record_id: recordId, mode, ...(versions.size ? { versions: [...versions.values()] } : {}) }] : []) } : {}),
    ...(imports.length && dropImported ? { remove_imported: imports } : {})
  };
  const query = useQuery({
    queryKey: keys.restorePlan(channelId, body), gcTime: 0, staleTime: 0,
    queryFn: ({ signal }) => planRestore(channelId, body, signal)
  });
  const plan = query.data;
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);

  const resets = entries.every((entry) => !isBringBack(entry.action));
  const number = plan ? plan.counts.full + plan.counts.limited : 0;
  const verb = `${String(number)} ${resets ? "zurücksetzen" : "zurückholen"}`;
  const label = foreign ? `In ${foreign} ${verb}` : verb;

  // Ein Hindernis steht in der festen Zeile über den Knöpfen.
  const full = plan?.elements.flatMap((element) => element.issues).find((issue) => issue.code === "limit_reached");
  function focusChoice(): void {
    const open = plan?.related.findIndex((rule) => (decisions.get(rule.record_id)?.mode ?? rule.mode) === null) ?? -1;
    const radio = body_.current?.querySelectorAll("fieldset.cl-rule[data-rule]")[open]?.querySelector<HTMLInputElement>("input");
    radio?.scrollIntoView({ block: "center" });
    radio?.focus({ preventScroll: true });
  }
  const blocked = query.isError ? displayError(query.error) : !plan ? "" :
    plan.needs_choice ? "Erst bei den zugehörigen Regeln wählen." :
      full ? `Kein Platz: nur noch ${String(full.free ?? 0)} frei. Unter „Alle Elemente“ abwählen.` :
        !plan.applicable ? "Es gibt nichts zu ändern." : "";

  async function apply(current: RestorePlan): Promise<void> {
    const ok = confirmLive(resets ? "reset" : "restore");
    if (ok !== true && !(await ok)) return;
    setNotice("");
    const result = await write.run({ body, planId: current.plan_id }, true);
    if (!result) return;
    if (!result.error) {
      toast(resultText(result.response, entries.map((entry) => entry.action), foreign));
      await reloadChannel(client, channelId);
      onDone(seqs);
      return;
    }
    const data = result.error instanceof ApiError ? result.error.data : null;
    if (result.error instanceof ApiError && result.error.code === "plan_changed") {
      const next = data?.plan as RestorePlan | null | undefined;
      if (next) client.setQueryData(keys.restorePlan(channelId, body), next); else void query.refetch();
      setNotice(next === null ? "Ein Eintrag ist inzwischen abgelaufen." : "Inzwischen geändert, bitte noch einmal prüfen.");
    } else if (result.error instanceof ApiError && result.error.code === "in_use") {
      const events = Array.isArray(data?.used_by) ? data.used_by.length : 1;
      setNotice(`Noch nicht möglich: ${String(events)} wartende oder laufende ${events === 1 ? "Ausgabe braucht" : "Ausgaben brauchen"} noch, was sich ändern würde. Danach erneut versuchen.`);
    } else setNotice(displayError(result.error));
  }

  const elements = plan?.elements ?? [];
  const byKind = new Map<string, number>();
  for (const element of elements) byKind.set(element.kind, (byKind.get(element.kind) ?? 0) + 1);
  const summary = [...byKind].map(([kind, n]) => `${String(n)} ${n === 1 ? kindOf(kind).one : kindOf(kind).many}`);
  if (plan?.elements_omitted) summary.push(`${String(plan.elements_omitted)} weitere`);

  const listed = [
    ...elements.map((element) => ({ id: elementId(element), kind: element.kind, key: element.key, name: elementName(element),
      seqs: element.source_seqs, impossible: element.status === "impossible", out: false })),
    ...[...excluded].map(([id, item]) => ({ id, ...item, impossible: false, out: true }))
  ];

  function include(item: Excluded & { id: string }, checked: boolean): void {
    const next = new Map(excluded);
    if (checked) next.delete(item.id);
    else next.set(item.id, { kind: item.kind, key: item.key, name: item.name, seqs: item.seqs });
    setExcluded(next);
  }

  function count(status: RestoreStatus) {
    const info = statusInfo[status];
    const n = plan!.counts[status];
    const troubled = status === "full" ? [] : elements.filter((element) => element.status === status);
    return <div key={status} className={`cl-count is-${status}${n ? "" : " is-zero"}`}>
      <Icon name={info.icon} size={18} /><span>{info.label}</span><strong>{n}</strong>
      {troubled.length > 0 && <ul>
        {troubled.slice(0, SHOWN).map((element) => <li key={elementId(element)}>
          <b>{kindOf(element.kind).one} „{elementName(element)}“:</b> {element.issues.map((issue) => issueText(issue, element)).join(" ")}
        </li>)}
        {n > Math.min(troubled.length, SHOWN) && <li>und {n - Math.min(troubled.length, SHOWN)} weitere</li>}
      </ul>}
    </div>;
  }

  function note(title: string, pick: (element: RestoreElement) => string | null) {
    const found = elements.flatMap((element) => {
      const text = pick(element);
      return text === null ? [] : [<li key={elementId(element)}><b>{kindOf(element.kind).one} „{elementName(element)}“</b>{text}</li>];
    });
    return found.length > 0 && <section className="cl-note">
      <h3>{title}</h3>
      <ul>{found.slice(0, SHOWN)}{found.length > SHOWN && <li>und {found.length - SHOWN} weitere</li>}</ul>
    </section>;
  }

  return <>
    <header className="cl-phead">
      <button type="button" className="cl-link cl-back" onClick={onClose}>Zurück</button>
      <div>
        <h2 ref={heading} tabIndex={-1}>{resets ? "Zurücksetzen prüfen" : "Zurückholen prüfen"}</h2>
        <p className="cl-muted">{[summary.join(" · ") || "\u00a0", foreign && `in ${foreign}`].filter(Boolean).join(" · ")}</p>
      </div>
    </header>
    <div ref={body_} className="cl-body" aria-busy={query.isFetching}>
      {!plan ? !query.isError && <p className="cl-muted">Wird geprüft …</p> : <>
        <div className="cl-counts">{(["full", "limited", "impossible"] as const).map(count)}</div>
        {note("Wird dabei überschrieben", (element) => element.overwrites
          ? `: seitdem geändert von ${lastChangeText(element.overwrites)}` : null)}
        {note("Kommt mit, weil das Gewählte es braucht", (element) => element.required ? "" : null)}
        {note("Wird entfernt", (element) => element.removed ? ": der alte Stand kommt an seine Stelle" : null)}
        {plan.needs_chat_slot && <p>Regeln für den Chat sind erst aktiv, wenn der Chat-Platz bestätigt ist.</p>}
        {imports.length > 0 && <fieldset className="cl-rule">
          <legend>Import</legend>
          <label className="cl-check"><input type="checkbox" checked={dropImported}
            onChange={(event) => setDropImported(event.target.checked)} />
            <span>Importiertes dabei entfernen<small>Nur was seither niemand geändert hat und nichts mehr braucht.</small></span></label>
          {plan.imported.map((item) => <div key={item.seq}>
            <p>{item.removable} {item.removable === 1 ? "Element wird" : "Elemente werden"} entfernt.</p>
            {item.kept.length > 0 && <><p>Bleibt stehen:</p>
              <ul>{item.kept.slice(0, SHOWN).map((kept, index) => <li key={index}>
                <b>{kindOf(kept.kind).one} „{elementName(kept)}“</b>: {kept.reason === "changed" ? "seitdem geändert" : "wird noch gebraucht"}
              </li>)}
                {(item.kept.length > SHOWN || item.kept_omitted) && <li>und {item.kept.length - Math.min(item.kept.length, SHOWN) + (item.kept_omitted ?? 0)} weitere</li>}
              </ul></>}
          </div>)}
        </fieldset>}
        {plan.related.length > 0 && <h3>Zugehörige Regeln</h3>}
        {plan.related.slice(0, SHOWN).map((rule) => <RuleChoice key={rule.record_id} rule={rule} decision={decisions.get(rule.record_id)}
          onDecide={(next) => setDecisions(new Map(decisions).set(rule.record_id, next))} />)}
        {(plan.related_omitted || plan.related.length > SHOWN) && <p className="cl-muted">
          und {(plan.related_omitted ?? 0) + Math.max(0, plan.related.length - SHOWN)} weitere Regeln mit der Vorauswahl</p>}
        {listed.length > 1 && <details className="cl-elements" onToggle={(event) => { if (event.currentTarget.open && !all) setAll(PAGE); }}>
          <summary>Alle {listed.length + (plan.elements_omitted ?? 0)} Elemente anzeigen</summary>
          <ul>{listed.slice(0, all).map((item) => <li key={item.id}><label className="cl-check">
            <input type="checkbox" checked={!item.out && !item.impossible} disabled={item.impossible}
              onChange={(event) => include(item, event.target.checked)} />
            <Icon name={kindOf(item.kind).icon} size={16} /><span title={item.name}>{item.name}</span>
            {item.impossible && <small>nicht möglich</small>}
          </label></li>)}</ul>
          {all > 0 && listed.length > all && <button type="button" className="cl-link" onClick={() => setAll(all + PAGE)}>Weitere zeigen</button>}
        </details>}
      </>}
    </div>
    <footer className="cl-pfoot cl-checkfoot">
      <p className="cl-error" role="alert" title={notice || blocked}>{(notice || blocked) && <><Icon name="warning" size={16} />
        {!notice && plan?.needs_choice ? <button type="button" className="cl-link" onClick={focusChoice}>{blocked}</button>
          : <span>{notice || blocked}</span>}</>}</p>
      <button type="button" className="cl-link" onClick={onClose}>Abbrechen</button>
      <button type="button" className="btn-primary" title={label}
        disabled={!plan || !plan.applicable || query.isFetching || write.isPending}
        onClick={() => { if (plan) void apply(plan); }}><span className="cl-cut">{plan ? label : resets ? "Zurücksetzen" : "Zurückholen"}</span></button>
    </footer>
  </>;
}

const modeText: Record<RestoreRuleMode, [string, string]> = {
  insert: ["Entfernte Varianten einfügen", "Spätere Änderungen bleiben"],
  replace: ["Ganz auf den alten Stand", "Nimmt spätere Änderungen mit zurück"],
  skip: ["Nicht anfassen", "Die Regel bleibt, wie sie ist"]
};

function RuleChoice({ rule, decision, onDecide }: { rule: RelatedRule; decision: Decision | undefined; onDecide: (next: Decision) => void }) {
  const mode = decision?.mode ?? rule.mode;
  const versions = decision?.versions ?? new Map<number, RestoreVersionKey>();
  const groups = new Map<number, RelatedRule["variants"]>();
  for (const variant of rule.variants) groups.set(variant.variant, [...groups.get(variant.variant) ?? [], variant]);
  const state = rule.last_change
    ? `${rule.state === "deleted" ? "Gelöscht" : "Seitdem geändert"} von ${lastChangeText(rule.last_change)}`
    : rule.state === "deleted" ? "Gelöscht" : "Unverändert";
  const after = afterText(rule);

  return <fieldset className="cl-rule" data-rule="">
    <legend title={rule.name}>Regel „{rule.name}“</legend>
    <p className="cl-muted">{state}{mode === null ? " · bitte wählen" : ""}</p>
    {rule.modes.map((value) => <label key={value} className="cl-check">
      <input type="radio" name={`rule-${rule.record_id}`} checked={mode === value}
        onChange={() => onDecide({ mode: value, versions })} />
      <span>{value === "insert" && groups.size === 1 ? "1 Variante einfügen" : value === "insert" && groups.size > 1
        ? `${String(groups.size)} Varianten einfügen` : modeText[value][0]}<small>{modeText[value][1]}</small></span>
    </label>)}
    {mode === "insert" && [...groups].filter(([, list]) => list.length > 1).map(([variant, list], index) =>
      <fieldset key={variant} className="cl-versions">
        <legend>Fassung der Variante {index + 1}</legend>
        {list.map((version) => <label key={`${String(version.seq)}:${String(version.index)}`} className="cl-check">
          <input type="radio" name={`version-${rule.record_id}-${String(variant)}`}
            checked={versions.get(variant)?.seq === version.seq && versions.get(variant)?.index === version.index ||
              !versions.has(variant) && version.selected}
            onChange={() => onDecide({ mode, versions: new Map(versions).set(variant, { seq: version.seq, index: version.index }) })} />
          <span>{version.alert_name} · {version.weight_pct} %<small>Stand bis {actorName(version.actor)}, {timeText(version.at)}</small></span>
        </label>)}
      </fieldset>)}
    <p className="cl-after">{after ?? "\u00a0"}</p>
  </fieldset>;
}

/** Die Ausgänge danach. Die Ids gelten erst dann, die Namen kommen aus den entfernten Varianten. */
function afterText(rule: RelatedRule): string | null {
  if (!rule.choices) return null;
  const known = refNames(null).alerts;
  for (const variant of rule.variants) {
    for (const action of variant.actions as Array<{ alert_id?: number }>) {
      if (typeof action.alert_id === "number") known.push({ id: action.alert_id, name: variant.alert_name });
    }
  }
  try {
    const outs = branches({ choices: rule.choices, always_actions: [] } as never, known);
    return `Danach: ${outs.map(branchText).join(", ")}`;
  } catch {
    return null;
  }
}
