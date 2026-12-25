import { useEffect, useId, useRef, useState } from "react";
import { liveSinceLabel, useLiveSince } from "./LiveBlock";
import "../styles/live-ask.css";

/**
 * Rückfrage, wenn eine Änderung sofort im Stream wirken kann (Stream läuft oder Live-Status unbekannt): genau eine je
 * Aktion, gesperrt wird nichts. Ausnehmen: `useWrite({ ask: false })` oder `ask: (variables) => false`.
 */
export type LiveKind = "save" | "test" | "delete" | "restore" | "reset" | "rotate";

const wording: Record<LiveKind, readonly [effect: string, ifLive: string, verb: string, suffix?: string]> = {
  save: ["Die Änderung gilt", "gilt die Änderung", "speichern"],
  test: ["Der Test erscheint", "erscheint der Test", "testen"],
  delete: ["Das Löschen wirkt", "wirkt das Löschen", "löschen"],
  restore: ["Das Zurückholen wirkt", "wirkt das Zurückholen", "zurückholen"],
  reset: ["Das Zurücksetzen wirkt", "wirkt das Zurücksetzen", "zurücksetzen"],
  rotate: ["Die alte Browserquelle fällt", "fällt die alte Browserquelle", "neu erzeugen", " aus"]
};

/** `loading`: der allererste Abruf läuft noch, die Frage wartet darauf. */
type LiveState = "live" | "off" | "unknown" | "loading";
type Plain = (message: string) => boolean;
/** `running` fehlt, wenn der Live-Status unbekannt ist. */
interface Question { kind: LiveKind; message: string | undefined; running: string | null; answer: (ok: boolean) => void }

/** Von <LiveAsk> gesetzt; ohne Kanalseite oder ohne Stream wird nicht gefragt. */
let host: { state: () => LiveState; name: () => string; ask: (kind: LiveKind, message: string | undefined, plain: Plain) => Promise<boolean> } | null = null;
/** Ein bestätigtes `confirmLive` deckt den direkt folgenden Schreibaufruf, damit er nicht noch einmal fragt. */
let granted = false;
let saving = 0;

/** Der eine Satz zur Wirkung; `since` null heißt: Live-Status unbekannt. */
function effectSentence(kind: LiveKind, channelName: string, since: number | null): string {
  const [effect, ifLive, , suffix = ""] = wording[kind];
  return since === null
    ? `Ob ${channelName} gerade live ist, ist unbekannt. Läuft der Stream, ${ifLive} dort sofort${suffix}.`
    : `${effect} sofort im Stream von ${channelName}${suffix}.`;
}

/** Hinweis für einen Dialog, den es ohnehin gibt; dann fragt <LiveAsk> nicht noch einmal. */
export function liveHint(kind: LiveKind, channelName: string, since: number): string {
  return `Der Stream läuft ${liveSinceLabel(since, Date.now())} ${effectSentence(kind, channelName, since)}`;
}

/** Wie `liveHint` auf der Kanalseite, auch für den unbekannten Status. Ohne Stream null. */
export function useLiveHint(channelId: string, kind: LiveKind): string | null {
  // Liest nur mit: abgefragt wird der Status vom Kopf.
  const { failed, since } = useLiveSince(channelId, false);
  const name = host?.name() ?? "diesem Kanal";
  if (since !== null) return liveHint(kind, name, since);
  return failed ? effectSentence(kind, name, null) : null;
}

/** Ob `confirmLive` gerade den Stream-Dialog zeigen (oder erst den Status abwarten) würde. */
export function mayBeLive(): boolean {
  return host !== null && host.state() !== "off";
}

/**
 * Ohne Stream kommt die Antwort sofort als `true`/`false`, damit sich der Ablauf nicht um einen Takt verschiebt:
 * `const ok = confirmLive(…); if (ok !== true && !(await ok)) return;`
 *
 * Vor dem Ladezustand und vor jeder Änderung am Entwurf aufrufen. `message` ist eine Bestätigung, die es auch ohne
 * Stream gibt (Löschen); mit Stream steht sie im selben Dialog.
 */
export function confirmLive(kind: LiveKind, message?: string,
  plain: Plain = (text) => window.confirm(text)): boolean | Promise<boolean> {
  if (granted) {
    granted = false;
    return true;
  }
  if (!host || host.state() === "off") return message === undefined || plain(message);
  return host.ask(kind, message, plain).then((ok) => {
    if (ok) {
      granted = true;
      window.setTimeout(() => { granted = false; }, 0);
    }
    return ok;
  });
}

/** Wie `confirmLive`, für Schreibwege: was ein schon bestätigtes „Speichern“ schreibt, fragt nicht noch einmal. */
export function confirmWrite(kind: LiveKind): boolean | Promise<boolean> {
  return (saving > 0 && kind === "save") || confirmLive(kind);
}

/** Ein „Speichern“: eine Frage, egal wie viele Schreibvorgänge `save` nacheinander auslöst. */
export async function saveWithLiveAsk(save: () => Promise<void>): Promise<void> {
  const ok = confirmLive("save");
  if (ok !== true && !(await ok)) return;
  granted = false;
  saving += 1;
  try { await save(); }
  finally { saving -= 1; }
}

export function LiveAsk({ channelId, channelName }: { channelId: string; channelName: string }) {
  const { status, failed, since } = useLiveSince(channelId);
  const state: LiveState = since !== null ? "live" : failed ? "unknown" : status.isPending ? "loading" : "off";
  const current = useRef({ state, since, channelName });
  const waiting = useRef<Array<() => void>>([]);
  useEffect(() => {
    current.current = { state, since, channelName };
    if (state !== "loading") for (const resume of waiting.current.splice(0)) resume();
  }, [state, since, channelName]);
  const [question, setQuestion] = useState<Question | null>(null);
  const open = useRef<Question | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    let busy = false;
    let gone = false;
    const waiters = waiting.current;
    const own = {
      state: () => current.current.state,
      name: () => current.current.channelName,
      ask: async (kind: LiveKind, message: string | undefined, plain: Plain): Promise<boolean> => {
        // Steht die Frage schon oder wartet sie (Doppelklick), zählt der zweite Aufruf nicht.
        if (busy) return false;
        busy = true;
        try {
          if (current.current.state === "loading") await new Promise<void>((resume) => { waiters.push(resume); });
          if (gone) return false;
          if (current.current.state === "off") return message === undefined || plain(message);
          const started = current.current.since;
          const running = started === null ? null : liveSinceLabel(started, Date.now());
          return await new Promise<boolean>((resolve) => {
            const next: Question = { kind, message, running, answer: (ok) => {
              open.current = null;
              busy = false;
              dialog.current?.close();
              setQuestion(null);
              resolve(ok);
            } };
            open.current = next;
            setQuestion(next);
          });
        } finally { busy = false; }
      }
    };
    host = own;
    return () => {
      gone = true;
      granted = false;
      for (const resume of waiters.splice(0)) resume();
      open.current?.answer(false);
      if (host === own) host = null;
    };
  }, []);

  useEffect(() => {
    const element = dialog.current;
    if (!question || !element || element.open) return;
    element.showModal();
    // Nie auf der auslösenden Aktion beginnen: ein zweites Enter bricht ab.
    element.querySelector<HTMLButtonElement>("[data-live-cancel]")?.focus();
  }, [question]);

  const [, , verb] = wording[question?.kind ?? "save"];
  const cancel = () => open.current?.answer(false);

  return <dialog ref={dialog} className="live-ask" aria-labelledby={titleId} data-live-ask
    onCancel={(event) => { event.preventDefault(); cancel(); }} onClose={() => { if (!dialog.current?.open) cancel(); }}
    onKeyDown={(event) => event.stopPropagation()}>
    {question && <>
      <header>
        <h2 id={titleId}>{question.running === null ? "Live-Status unbekannt" : "Stream läuft gerade"}</h2>
        <button type="button" className="live-ask-close" aria-label="Schließen" onClick={cancel}>×</button>
      </header>
      <div className="live-ask-body">
        {question.message !== undefined && <p>{question.message}</p>}
        <p>{effectSentence(question.kind, channelName, question.running === null ? null : 0)}</p>
        {question.running !== null && <p className="live-ask-since">Er läuft {question.running}</p>}
      </div>
      <footer>
        <button type="button" data-live-cancel onClick={cancel}>Abbrechen</button>
        <button type="button" className="btn-primary" data-live-confirm
          onClick={() => open.current?.answer(true)}>Trotzdem {verb}</button>
      </footer>
    </>}
  </dialog>;
}
