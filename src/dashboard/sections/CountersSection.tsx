import { useJump, type Jump } from "../shell/jump";
import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { linksQueryOptions } from "./connection-data";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";
import { copyText } from "../shell/clipboard";
import { eventLabels } from "../labels";
import { rulesCounting, useRules } from "./rule-usage";
import { revealStacked } from "./stacked";
import { confirmLive, mayBeLive } from "../shell/live-ask";
import { counterApi as channelApi, postCounterValue, useCounterSteps, type Counter } from "./counter-steps";
import { CounterGoalBar, CounterSteps } from "./CounterControls";
import { toastDeleted } from "../changes/restore";

interface CountersResponse {
  /** Steigt, wenn ein Import die Zähler ersetzt. */
  generation?: number;
  counters: Counter[];
}

interface Feedback {
  name: string | null;
  text: string;
  error: boolean;
}

type Draft = { text: string } | null;

/** Räumt `current` nur weg, wenn es noch das abgeschickte ist. */
const unlessChanged = <T,>(sent: T | null) => (current: T | null): T | null => current === sent ? null : current;

const replacedText = "Der Zähler wurde inzwischen ersetzt. Prüfe ihn und versuche es noch einmal.";
const emptyCounters: Counter[] = [];
const numberFormat = new Intl.NumberFormat("de-DE");

export function CountersSection({ channelId, active, jump }: { channelId: string; active: boolean; jump?: Jump }) {
  const queryClient = useQueryClient();
  const [newLabel, setNewLabel] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  // Entwürfe und Rückfrage sind je ein eigenes Objekt: Eine späte Antwort räumt nur weg, was sie abgeschickt hat.
  const [renameDraft, setRenameDraft] = useState<Draft>(null);
  /** `null`: Das Feld zeigt den gespeicherten Stand, der sich darunter ändern darf. */
  const [valueDraft, setValueDraft] = useState<Draft>(null);
  const [goalDraft, setGoalDraft] = useState<Draft>(null);
  const [confirm, setConfirm] = useState<{ kind: "reset" | "delete" } | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const { shownValue, step: sendStep } = useCounterSteps(channelId, (error, name) => reportError(error, name));
  const goalInput = useRef<HTMLInputElement>(null);
  /** Der Zähler und Stand der Zähler, zu dem Entwürfe und Bestätigung gehören. */
  const [draftsFor, setDraftsFor] = useState<{ name: string; generation?: number } | null>(null);
  function dropDrafts(): void {
    setRenameDraft(null); setValueDraft(null); setGoalDraft(null); setConfirm(null);
  }

  /** Jeder Wechsel läuft hier durch: Klick, Suche und der Ersatz für einen verschwundenen Zähler. */
  function select(name: string): void {
    setSelectedName(name);
    dropDrafts(); setFeedback(null);
  }

  function reportError(error: unknown, name: string | null): void {
    if (error instanceof ApiError && error.code === "counter_replaced") {
      setFeedback({ name, text: replacedText, error: true });
      toast("Die Zähleränderung wurde nicht gespeichert.", "error");
      void queryClient.invalidateQueries({ queryKey: keys.counters(channelId) });
      return;
    }
    const apiError = error instanceof ApiError ? error : null;
    const referencedRules = Array.isArray(apiError?.data?.rules)
      ? apiError.data.rules.filter((rule): rule is string => typeof rule === "string") : [];
    const message = apiError?.code === "counter_label_taken"
      ? "Diesen Namen gibt es schon."
      : apiError?.code === "counter_in_use"
      ? referencedRules.length > 0
        ? `Dieser Zähler wird in folgenden Regeln verwendet: ${referencedRules.join(", ")}.`
        : "Dieser Zähler wird noch in Regeln verwendet."
      : `Die Änderung konnte nicht gespeichert werden. ${displayError(error)}`;
    setFeedback({ name, text: message, error: true });
    toast("Die Zähleränderung konnte nicht gespeichert werden.", "error");
  }

  const countersQuery = useQuery({
    queryKey: keys.counters(channelId),
    queryFn: ({ signal }) => request<CountersResponse>(channelApi(channelId, "/counters"), { signal }),
    enabled: active,
    staleTime: 0,
    refetchInterval: active ? 5_000 : false
  });
  const linksQuery = useQuery({
    ...linksQueryOptions(channelId),
    enabled: active,
    staleTime: 0
  });
  const counters = countersQuery.data?.counters ?? emptyCounters;
  /** Steigt, wenn ein Import die Zähler ersetzt: Offene Fragen und Entwürfe galten dann anderen Zählern. */
  const generation = countersQuery.data?.generation;

  function counterPath(name: string, action: "" | "/reset", seen: number | undefined): string {
    const query = seen === undefined ? "" : `?generation=${String(seen)}`;
    return channelApi(channelId, `/counters/${encodeURIComponent(name)}${action}${query}`);
  }

  const createWrite = useWrite<{ label: string }, Counter>({
    channelId,
    resource: "counters",
    fn: ({ label }) => request<Counter>(channelApi(channelId, "/counters"), { method: "POST", body: { label } }),
    onSaved: () => toast("Zähler angelegt."),
    onError: (error) => reportError(error, null)
  });
  const updateWrite = useWrite<{ name: string; generation?: number; label?: string; goal?: number | null }, Counter>({
    channelId,
    resource: "counters",
    fn: ({ name, generation, ...body }) => request<Counter>(counterPath(name, "", generation), { method: "PATCH", body }),
    onSaved: (_counter, variables) => toast(variables.label !== undefined
      ? "Anzeigename gespeichert." : variables.goal === null ? "Ziel entfernt." : "Ziel gespeichert."),
    onError: (error, variables) => reportError(error, variables.name)
  });
  const resetWrite = useWrite<{ name: string; generation?: number }, Counter>({
    ask: "reset",
    channelId,
    resource: "counters",
    fn: ({ name, generation }) => request<Counter>(counterPath(name, "/reset", generation), { method: "POST", body: {} }),
    onSaved: () => toast("Zähler zurückgesetzt."),
    onError: (error, variables) => reportError(error, variables.name)
  });
  const deleteWrite = useWrite<{ name: string; generation?: number }, void>({
    channelId,
    resource: "counters",
    fn: ({ name, generation }) => request<void>(counterPath(name, "", generation), { method: "DELETE", body: {} }),
    onSaved: (_result, { name }) => toastDeleted(channelId, "Zähler gelöscht.", { kind: "counter", key: name }),
    onError: (error, variables) => reportError(error, variables.name)
  });

  // Anders als Plus und Minus überschreibt das den Stand: Bei laufendem Stream wird gefragt.
  const valueWrite = useWrite<{ name: string; value: number; generation: number }, Counter>({
    channelId,
    resource: "counters",
    fn: ({ name, value, generation }) => postCounterValue(channelId, name, { value, generation }),
    onSaved: () => toast("Stand gespeichert."),
    onError: (error, variables) => reportError(error, variables.name)
  });

  // Ohne bekannte `generation` ginge eine Änderung ungeprüft an den Server, dann ist sie wie beim Stand gesperrt.
  const mutationPending = generation === undefined || createWrite.isPending || updateWrite.isPending || resetWrite.isPending || deleteWrite.isPending ||
    valueWrite.isPending;
  const rules = useRules(channelId, active);
  const selected = counters.find((counter) => counter.name === selectedName) ?? counters[0];
  if (selected && (selected.name !== draftsFor?.name || generation !== draftsFor.generation)) {
    // Der gezeigte Zähler wird festgehalten, auch als Ersatz für einen gelöschten. Ein Sprungziel, das noch lädt, bleibt.
    if (selectedName === null || selectedName === draftsFor?.name) setSelectedName(selected.name);
    // Ein Import mitten in der Eingabe: Sie bricht ab und wird genannt.
    if (selected.name === draftsFor?.name && draftsFor.generation !== undefined &&
        (renameDraft || valueDraft || goalDraft || confirm)) {
      setFeedback({ name: selected.name, text: replacedText, error: true });
    }
    setDraftsFor({ name: selected.name, generation });
    dropDrafts();
  }
  useJump(jump, active, (target) => {
    if (target.kind !== "counter") return false;
    select(target.name);
    return true;
  });

  function step(name: string, delta: number): void {
    setValueDraft(null);
    setFeedback(null);
    sendStep(name, delta);
  }

  function invalid(name: string | null, message: string): void {
    setFeedback({ name, text: message, error: true });
    toast(message, "error");
  }

  async function createCounter(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const label = newLabel.trim();
    if (!label) return invalid(null, "Gib einen Anzeigenamen ein.");
    setFeedback(null);
    try {
      const counter = await createWrite.run({ label });
      if (counter) { setNewLabel(""); select(counter.name); }
    } catch { /* The write hook reports the error. */ }
  }

  async function saveLabel(name: string): Promise<void> {
    const label = (renameDraft?.text ?? "").trim();
    if (!label) return invalid(name, "Gib einen Anzeigenamen ein.");
    setFeedback(null);
    try {
      if (await updateWrite.run({ name, generation, label })) setRenameDraft(unlessChanged(renameDraft));
    } catch { /* The write hook reports the error. */ }
  }

  async function saveValue(name: string): Promise<void> {
    if (valueDraft === null || generation === undefined) return;
    const value = Number(valueDraft.text);
    if (!valueDraft.text.trim() || !Number.isSafeInteger(value)) return invalid(name, "Gib den Stand als ganze Zahl ein.");
    setFeedback(null);
    try {
      if (await valueWrite.run({ name, value, generation })) setValueDraft(unlessChanged(valueDraft));
    } catch { /* The write hook reports the error. */ }
  }

  async function saveGoal(counter: Counter): Promise<void> {
    const goal = Number(goalDraft?.text ?? counter.goal);
    if (!Number.isSafeInteger(goal) || goal < 1) return invalid(counter.name, "Gib ein Ziel als positive ganze Zahl ein.");
    setFeedback(null);
    try {
      if (await updateWrite.run({ name: counter.name, generation, goal })) setGoalDraft(unlessChanged(goalDraft));
    } catch { /* The write hook reports the error. */ }
  }

  async function clearGoal(name: string): Promise<void> {
    setFeedback(null);
    try {
      if (await updateWrite.run({ name, generation, goal: null })) setGoalDraft(unlessChanged(goalDraft));
    } catch { /* The write hook reports the error. */ }
  }

  async function resetCounter(name: string, message?: string): Promise<void> {
    const ok = confirmLive("reset", message);
    if (ok !== true && !(await ok)) return;
    setFeedback(null);
    try {
      if (await resetWrite.run({ name, generation }, true)) {
        setConfirm(unlessChanged(confirm));
        setValueDraft(unlessChanged(valueDraft));
      }
    }
    catch { /* The write hook reports the error. */ }
  }

  async function deleteCounter(name: string, message?: string): Promise<void> {
    const ok = confirmLive("delete", message);
    if (ok !== true && !(await ok)) return;
    setFeedback(null);
    try {
      await deleteWrite.run({ name, generation }, true);
      setConfirm(unlessChanged(confirm));
    } catch { /* The write hook reports the error. */ }
  }

  async function copyGoalLink(counter: Counter): Promise<void> {
    const base = linksQuery.data?.links?.goal;
    if (!base) return;
    const url = `${base}${base.includes("?") ? "&" : "?"}counter=${encodeURIComponent(counter.name)}`;
    const copied = await copyText(url, { success: "Zielleisten-Link kopiert.",
      failure: "Der Zielleisten-Link konnte nicht kopiert werden." });
    if (!copied) setFeedback({ name: counter.name, text: "Der Zielleisten-Link konnte nicht kopiert werden.", error: true });
  }

  const rowFeedback = selected && feedback?.name === selected.name ? feedback : null;
  const counting = selected && rules ? rulesCounting(rules, selected.name) : [];

  return <div className="mt-page">
    <h1 className="panel-title" data-panel-heading="counters">Zähler</h1>
    <form className="mt-bar counter-create-form" onSubmit={(event) => { void createCounter(event); }}>
      <input type="text" maxLength={50} autoComplete="off" value={newLabel} placeholder="Name des neuen Zählers"
        aria-label="Anzeigename des neuen Zählers" disabled={createWrite.isPending}
        onChange={(event) => setNewLabel(event.currentTarget.value)} />
      <button type="submit" className="btn-primary" disabled={createWrite.isPending}>
        {createWrite.isPending ? "Wird angelegt …" : "Zähler anlegen"}
      </button>
      <span className="mt-feedback counter-feedback" aria-live="polite" data-kind={feedback?.error ? "error" : "ok"}>
        {feedback?.name === null ? feedback.text : ""}
      </span>
      <span className="mt-hint">Zähler halten Werte fest, die Regeln bei Ereignissen erhöhen können.</span>
    </form>

    {countersQuery.isPending ? <section className="mt-state counter-loading" aria-busy="true">
      <h2 className="sr-only">Zähler werden geladen</h2>
      <span className="mt-skeleton" aria-hidden="true" />
      <span className="mt-skeleton" aria-hidden="true" />
    </section> : countersQuery.error && !countersQuery.data ? <section className="mt-state" role="alert">
      <h2>Zähler konnten nicht geladen werden.</h2>
      <p>Bitte versuche es erneut.</p>
      <button type="button" className="btn-small" onClick={() => { void countersQuery.refetch(); }}>Zähler erneut laden</button>
    </section> : !selected ? <section className="mt-state" data-counter-empty>
      <h2>Erstelle deinen ersten Zähler.</h2>
      <p>Ein Zähler zählt z. B. Subs für eine Zielleiste.</p>
    </section> : <div className="mt-split">
      <ul className="mt-counters" aria-label="Deine Zähler">
        {counters.map((counter) => <li key={counter.name} data-counter-row={counter.name}
          data-selected={counter.name === selected.name || undefined}>
          <button type="button" className="mt-counter-name" aria-pressed={counter.name === selected.name}
            onClick={(event) => {
              select(counter.name);
              const page = event.currentTarget.closest(".mt-page");
              revealStacked(() => page?.querySelector(".mt-detail"));
            }}>{counter.label}</button>
          <strong className="mt-counter-value">{numberFormat.format(shownValue(counter))}</strong>
          <CounterSteps counter={counter} onStep={step} />
          {counter.goal === null
            ? <button type="button" className="mt-link" aria-label={`Ziel setzen: ${counter.label}`} onClick={() => {
              select(counter.name);
              window.requestAnimationFrame(() => goalInput.current?.focus());
            }}>Ziel setzen</button>
            : <span className="mt-goal">
              <CounterGoalBar counter={counter} value={shownValue(counter)} /><span className="mono">{numberFormat.format(counter.goal)}</span>
              <small>{shownValue(counter) >= counter.goal ? "Ziel erreicht" : `noch ${numberFormat.format(counter.goal - shownValue(counter))}`}</small>
            </span>}
        </li>)}
      </ul>

      <article className="mt-detail" key={`${selected.name} ${String(generation)}`} data-counter={selected.name}>
        {renameDraft === null ? <div className="mt-title">
          <h2>{selected.label}</h2>
          <button type="button" className="mt-link" disabled={mutationPending}
            aria-label={`Anzeigename umbenennen: ${selected.label}`}
            onClick={() => { setRenameDraft({ text: selected.label }); setFeedback(null); }}>Umbenennen</button>
        </div> : <form className="mt-title" onSubmit={(event) => { event.preventDefault(); void saveLabel(selected.name); }}
          onKeyDown={(event) => { if (event.key === "Escape") setRenameDraft(null); }}>
          <input type="text" autoFocus maxLength={50} value={renameDraft.text} aria-label={`Neuer Anzeigename für ${selected.label}`}
            disabled={updateWrite.isPending} onChange={(event) => setRenameDraft({ text: event.currentTarget.value })} />
          <button type="submit" className="btn-small" disabled={mutationPending}>Anzeigename speichern</button>
          <button type="button" className="mt-link" onClick={() => setRenameDraft(null)}>Abbrechen</button>
        </form>}

        <div className="mt-summary">
          <strong>{numberFormat.format(shownValue(selected))}</strong>
          <span>{selected.goal === null ? "Kein Ziel" : `Ziel: ${numberFormat.format(selected.goal)}`}</span>
          <CounterGoalBar counter={selected} value={shownValue(selected)} />
        </div>

        <form className="mt-field" noValidate onSubmit={(event) => { event.preventDefault(); void saveValue(selected.name); }}>
          <label>Stand<input type="number" step={1} value={valueDraft?.text ?? String(shownValue(selected))}
            aria-label={`Stand für ${selected.label}`} disabled={generation === undefined}
            onChange={(event) => setValueDraft({ text: event.currentTarget.value })} /></label>
          <button type="submit" className="btn-small" disabled={mutationPending || valueDraft === null}>Stand setzen</button>
        </form>
        <form className="mt-field" noValidate onSubmit={(event) => { event.preventDefault(); void saveGoal(selected); }}>
          <label>Ziel<input ref={goalInput} type="number" min={1} step={1} placeholder="Kein Ziel"
            value={goalDraft?.text ?? String(selected.goal ?? "")} aria-label={`Ziel für ${selected.label}`}
            disabled={updateWrite.isPending || generation === undefined}
            onChange={(event) => setGoalDraft({ text: event.currentTarget.value })} /></label>
          <button type="submit" className="btn-small" disabled={mutationPending}>Ziel speichern</button>
          {selected.goal !== null && <button type="button" className="mt-link" disabled={mutationPending}
            aria-label={`Ziel entfernen: ${selected.label}`} onClick={() => { void clearGoal(selected.name); }}>Ziel entfernen</button>}
        </form>

        <div className="mt-actions">
          {confirm === null ? <>
            <button type="button" className="mt-link" disabled={!linksQuery.data?.links?.goal}
              aria-label={`Zielleisten-Link für ${selected.label} kopieren`}
              onClick={() => { void copyGoalLink(selected); }}>Link kopieren</button>
            <button type="button" className="mt-link" disabled={mutationPending} aria-label={`Zurücksetzen: ${selected.label}`}
              onClick={() => {
                // Mit Stream verschmilzt die Bestätigung in der Zeile mit der Rückfrage.
                if (mayBeLive()) void resetCounter(selected.name, `„${selected.label}“ auf 0 setzen?`);
                else { setConfirm({ kind: "reset" }); setFeedback(null); }
              }}>Zurücksetzen</button>
            <button type="button" className="mt-link mt-danger" disabled={mutationPending}
              aria-label={`Zähler löschen: ${selected.label}`}
              onClick={() => {
                if (mayBeLive()) void deleteCounter(selected.name, `„${selected.label}“ wirklich löschen?`);
                else { setConfirm({ kind: "delete" }); setFeedback(null); }
              }}>Löschen</button>
          </> : <div className="mt-confirm" role="group"
            aria-label={`${confirm.kind === "reset" ? "Zurücksetzen" : "Löschen"} von ${selected.label}`}>
            <span>{confirm.kind === "reset" ? `„${selected.label}“ auf 0 setzen?` : `„${selected.label}“ wirklich löschen?`}</span>
            {confirm.kind === "reset"
              ? <button type="button" className="btn-small" disabled={mutationPending}
                onClick={() => { void resetCounter(selected.name); }}>Auf 0 zurücksetzen</button>
              : <button type="button" className="btn-small mt-danger" disabled={mutationPending}
                onClick={() => { void deleteCounter(selected.name); }}>Löschen bestätigen</button>}
            <button type="button" className="mt-link" onClick={() => setConfirm(null)}>Abbrechen</button>
          </div>}
        </div>
        <div className="mt-feedback counter-row-feedback" aria-live="polite" data-kind={rowFeedback?.error ? "error" : "ok"}>
          {rowFeedback?.text ?? ""}
        </div>

        <h3>Wer zählt</h3>
        {counting.length ? <ul className="mt-uses">
          {counting.map(({ rule, step: what }) => <li key={rule.id}>
            <a href="#regeln">{rule.name || eventLabels[rule.event_type] || "Unbenannte Regel"}</a><span>{what}</span>
          </li>)}
        </ul> : <p className="mt-muted">{rules ? "Keine Regel zählt diesen Zähler." : ""}</p>}
      </article>
    </div>}
  </div>;
}
