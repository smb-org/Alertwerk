import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";

interface Counter {
  name: string;
  label: string;
  value: number;
  goal: number | null;
}

interface CountersResponse {
  counters: Counter[];
}

interface LinksResponse {
  links?: { goal?: string };
}

interface Feedback {
  name: string | null;
  text: string;
  error: boolean;
}

const emptyCounters: Counter[] = [];
const numberFormat = new Intl.NumberFormat("de-DE");

export function CountersSection({ channelId, active }: { channelId: string; active: boolean }) {
  const [newLabel, setNewLabel] = useState("");
  const [renameName, setRenameName] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [goalName, setGoalName] = useState<string | null>(null);
  const [goalDraft, setGoalDraft] = useState("");
  const [resetName, setResetName] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  function reportError(error: unknown, name: string | null): void {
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
    queryKey: keys.links(channelId),
    queryFn: ({ signal }) => request<LinksResponse>(channelApi(channelId, "/links"), { signal }),
    enabled: active,
    staleTime: 0
  });
  const counters = countersQuery.data?.counters ?? emptyCounters;

  const createWrite = useWrite<{ label: string }, Counter>({
    channelId,
    resource: "counters",
    fn: ({ label }) => request<Counter>(channelApi(channelId, "/counters"), { method: "POST", body: { label } }),
    onSaved: () => toast("Zähler angelegt."),
    onError: (error) => reportError(error, null)
  });
  const updateWrite = useWrite<{ name: string; label?: string; goal?: number | null }, Counter>({
    channelId,
    resource: "counters",
    fn: ({ name, ...body }) => request<Counter>(channelApi(channelId, `/counters/${encodeURIComponent(name)}`), {
      method: "PATCH", body
    }),
    onSaved: (_counter, variables) => toast(variables.label !== undefined
      ? "Anzeigename gespeichert." : variables.goal === null ? "Ziel entfernt." : "Ziel gespeichert."),
    onError: (error, variables) => reportError(error, variables.name)
  });
  const resetWrite = useWrite<{ name: string }, Counter>({
    channelId,
    resource: "counters",
    fn: ({ name }) => request<Counter>(channelApi(channelId, `/counters/${encodeURIComponent(name)}/reset`), {
      method: "POST", body: {}
    }),
    onSaved: () => toast("Zähler zurückgesetzt."),
    onError: (error, variables) => reportError(error, variables.name)
  });
  const deleteWrite = useWrite<{ name: string }, void>({
    channelId,
    resource: "counters",
    fn: ({ name }) => request<void>(channelApi(channelId, `/counters/${encodeURIComponent(name)}`), {
      method: "DELETE", body: {}
    }),
    onSaved: () => toast("Zähler gelöscht."),
    onError: (error, variables) => reportError(error, variables.name)
  });

  const mutationPending = createWrite.isPending || updateWrite.isPending || resetWrite.isPending || deleteWrite.isPending;

  async function createCounter(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const label = newLabel.trim();
    if (!label) {
      const message = "Gib einen Anzeigenamen ein.";
      setFeedback({ name: null, text: message, error: true });
      toast(message, "error");
      return;
    }
    setFeedback(null);
    try {
      const counter = await createWrite.run({ label });
      if (counter) setNewLabel("");
    } catch { /* The write hook reports the error. */ }
  }

  async function saveLabel(name: string): Promise<void> {
    const label = renameDraft.trim();
    if (!label) {
      const message = "Gib einen Anzeigenamen ein.";
      setFeedback({ name, text: message, error: true });
      toast(message, "error");
      return;
    }
    setFeedback(null);
    try {
      const updated = await updateWrite.run({ name, label });
      if (updated) setRenameName(null);
    } catch { /* The write hook reports the error. */ }
  }

  async function saveGoal(name: string): Promise<void> {
    const goal = Number(goalDraft);
    if (!Number.isSafeInteger(goal) || goal < 1) {
      const message = "Gib ein Ziel als positive ganze Zahl ein.";
      setFeedback({ name, text: message, error: true });
      toast(message, "error");
      return;
    }
    setFeedback(null);
    try {
      const updated = await updateWrite.run({ name, goal });
      if (updated) setGoalName(null);
    } catch { /* The write hook reports the error. */ }
  }

  async function clearGoal(name: string): Promise<void> {
    setFeedback(null);
    try { await updateWrite.run({ name, goal: null }); }
    catch { /* The write hook reports the error. */ }
  }

  async function resetCounter(name: string): Promise<void> {
    setFeedback(null);
    try {
      const counter = await resetWrite.run({ name });
      if (counter) setResetName(null);
    } catch { /* The write hook reports the error. */ }
  }

  async function deleteCounter(name: string): Promise<void> {
    setFeedback(null);
    try {
      await deleteWrite.run({ name });
      setDeleteName(null);
    } catch { /* The write hook reports the error. */ }
  }

  async function copyGoalLink(counter: Counter): Promise<void> {
    const base = linksQuery.data?.links?.goal;
    if (!base) return;
    const url = `${base}${base.includes("?") ? "&" : "?"}counter=${encodeURIComponent(counter.name)}`;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
      else {
        const input = document.createElement("textarea");
        input.value = url;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        try {
          input.select();
          if (!document.execCommand("copy")) throw new Error("Clipboard fallback rejected the copy command.");
        } finally { input.remove(); }
      }
      toast("Zielleisten-Link kopiert.");
    } catch {
      const message = "Der Zielleisten-Link konnte nicht kopiert werden.";
      setFeedback({ name: counter.name, text: message, error: true });
      toast(message, "error");
    }
  }

  return <>
    <div>
      <h1 className="panel-title" data-panel-heading="counters">Zähler</h1>
      <p className="panel-intro">Zähler halten Werte fest, die Regeln bei Ereignissen erhöhen können.</p>
    </div>
    <section className="card counter-create-card">
      <div className="card-head"><h2>Neuen Zähler anlegen</h2></div>
      <form className="counter-create-form" onSubmit={(event) => { void createCounter(event); }}>
        <label>Anzeigename
          <input type="text" maxLength={50} autoComplete="off" value={newLabel}
            aria-label="Anzeigename des neuen Zählers" disabled={createWrite.isPending}
            onChange={(event) => setNewLabel(event.currentTarget.value)} />
        </label>
        <button type="submit" className="btn-primary" disabled={createWrite.isPending}>
          {createWrite.isPending ? "Wird angelegt …" : "Zähler anlegen"}
        </button>
      </form>
      <div className="counter-feedback" aria-live="polite" data-kind={feedback?.error ? "error" : "ok"}>
        {feedback?.name === null ? feedback.text : ""}
      </div>
    </section>

    {countersQuery.isPending ? <section className="card counter-loading" aria-busy="true">
      <h2 className="sr-only">Zähler werden geladen</h2>
      <span className="counter-loading-line" aria-hidden="true" />
      <span className="counter-loading-line" aria-hidden="true" />
    </section> : countersQuery.error ? <section className="card counter-list-state" role="alert">
      <h2>Zähler konnten nicht geladen werden.</h2>
      <p>Bitte versuche es erneut.</p>
      <button type="button" className="btn-small" onClick={() => { void countersQuery.refetch(); }}>Zähler erneut laden</button>
    </section> : counters.length === 0 ? <section className="card counter-empty-state" data-counter-empty>
      <h2>Erstelle deinen ersten Zähler.</h2>
      <p>Ein Zähler zählt z. B. Subs für eine Zielleiste.</p>
    </section> : <section className="card counter-collection">
      <div className="card-head"><h2>Deine Zähler</h2></div>
      <div className="counter-list">
        {counters.map((counter) => {
          const progress = counter.goal !== null ? Math.max(0, Math.min(100, counter.value / counter.goal * 100)) : 0;
          const rowFeedback = feedback?.name === counter.name ? feedback : null;
          return <article className="counter-row" key={counter.name} data-counter={counter.name}>
            <div className="counter-row-heading">
              <h3>{counter.label}</h3>
              <div className="counter-value"><strong>{numberFormat.format(counter.value)}</strong>
                {counter.goal === null
                  ? <span>Kein Ziel</span>
                  : <span>Ziel: {numberFormat.format(counter.goal)}</span>}
              </div>
            </div>
            {counter.goal !== null && <div className="counter-progress-track" role="progressbar"
              aria-label={`Fortschritt für ${counter.label}`} aria-valuemin={0} aria-valuemax={counter.goal}
              aria-valuenow={Math.max(0, Math.min(counter.goal, counter.value))}>
              <span className="counter-progress-fill" style={{ width: `${String(progress)}%` }} />
            </div>}
            <div className="counter-actions">
              <button type="button" className="btn-small" disabled={mutationPending}
                aria-label={`Anzeigename umbenennen: ${counter.label}`} onClick={() => {
                  setRenameName(counter.name); setRenameDraft(counter.label); setGoalName(null);
                  setResetName(null); setDeleteName(null); setFeedback(null);
                }}>Umbenennen</button>
              <button type="button" className="btn-small" disabled={mutationPending}
                aria-label={`${counter.goal === null ? "Ziel setzen" : "Ziel bearbeiten"}: ${counter.label}`} onClick={() => {
                  setGoalName(counter.name); setGoalDraft(counter.goal === null ? "" : String(counter.goal));
                  setRenameName(null); setResetName(null); setDeleteName(null); setFeedback(null);
                }}>{counter.goal === null ? "Ziel setzen" : "Ziel bearbeiten"}</button>
              {counter.goal !== null && <button type="button" className="btn-small" disabled={mutationPending}
                aria-label={`Ziel entfernen: ${counter.label}`} onClick={() => { void clearGoal(counter.name); }}>Ziel entfernen</button>}
              <button type="button" className="btn-small" disabled={mutationPending || !linksQuery.data?.links?.goal}
                aria-label={`Zielleisten-Link für ${counter.label} kopieren`} onClick={() => { void copyGoalLink(counter); }}>
                Link kopieren
              </button>
              <button type="button" className="btn-small" disabled={mutationPending}
                aria-label={`Zurücksetzen: ${counter.label}`} onClick={() => {
                  setResetName(counter.name); setDeleteName(null); setRenameName(null); setGoalName(null); setFeedback(null);
                }}>Zurücksetzen</button>
              <button type="button" className="btn-small counter-delete-button" disabled={mutationPending}
                aria-label={`Zähler löschen: ${counter.label}`} onClick={() => {
                  setDeleteName(counter.name); setResetName(null); setRenameName(null); setGoalName(null); setFeedback(null);
                }}>Löschen</button>
            </div>

            {renameName === counter.name && <form className="counter-editor" onSubmit={(event) => {
              event.preventDefault(); void saveLabel(counter.name);
            }}>
              <label>Neuer Anzeigename
                <input type="text" maxLength={50} value={renameDraft} aria-label={`Neuer Anzeigename für ${counter.label}`}
                  disabled={updateWrite.isPending}
                  onChange={(event) => setRenameDraft(event.currentTarget.value)} />
              </label>
              <button type="submit" className="btn-small" disabled={mutationPending}>Anzeigename speichern</button>
              <button type="button" className="btn-small" onClick={() => setRenameName(null)}>Abbrechen</button>
            </form>}
            {goalName === counter.name && <form className="counter-editor" onSubmit={(event) => {
              event.preventDefault(); void saveGoal(counter.name);
            }}>
              <label>Ziel
                <input type="number" min={1} step={1} value={goalDraft} aria-label={`Ziel für ${counter.label}`}
                  disabled={updateWrite.isPending}
                  onChange={(event) => setGoalDraft(event.currentTarget.value)} />
              </label>
              <button type="submit" className="btn-small" disabled={mutationPending}>Ziel speichern</button>
              <button type="button" className="btn-small" onClick={() => setGoalName(null)}>Abbrechen</button>
            </form>}
            {resetName === counter.name && <div className="counter-confirm" role="group"
              aria-label={`Zurücksetzen von ${counter.label}`}>
              <p>Soll „{counter.label}“ wirklich auf 0 gesetzt werden?</p>
              <button type="button" className="btn-small" disabled={mutationPending}
                onClick={() => { void resetCounter(counter.name); }}>Auf 0 zurücksetzen</button>
              <button type="button" className="btn-small" onClick={() => setResetName(null)}>Abbrechen</button>
            </div>}
            {deleteName === counter.name && <div className="counter-confirm" role="group"
              aria-label={`Löschen von ${counter.label}`}>
              <p>„{counter.label}“ wirklich löschen?</p>
              <button type="button" className="btn-small counter-delete-button" disabled={mutationPending}
                onClick={() => { void deleteCounter(counter.name); }}>Löschen bestätigen</button>
              <button type="button" className="btn-small" onClick={() => setDeleteName(null)}>Abbrechen</button>
            </div>}
            <div className="counter-row-feedback" aria-live="polite" data-kind={rowFeedback?.error ? "error" : "ok"}>
              {rowFeedback?.text ?? ""}
            </div>
          </article>;
        })}
      </div>
    </section>}
  </>;
}

function channelApi(channelId: string, path: string): string {
  return `/api/c/${encodeURIComponent(channelId)}${path}`;
}
