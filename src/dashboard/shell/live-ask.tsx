import { useEffect, useId, useRef, useState } from "react";
import { liveSinceLabel, useLiveSince } from "./LiveBlock";
import { STATUS_POLL_MS } from "../sections/connection-data";
import "../styles/live-ask.css";

/**
 * Rückfrage, wenn eine Änderung sofort im Stream wirken kann (Stream läuft oder Live-Status unbekannt): genau eine je
 * Aktion. Bis zur Entscheidung ist die Seite nicht bedienbar, auch schon während der Status noch geprüft wird: sonst
 * träfe die spätere Antwort einen anderen Entwurf. Ausnehmen: `useWrite({ ask: false })` oder `ask: (variables) => false`.
 */
export type LiveKind = "save" | "test" | "delete" | "restore" | "reset" | "rotate" | "show" | "replayAll";

const wording: Record<LiveKind, readonly [effect: string, ifLive: string, verb: string, suffix?: string]> = {
  save: ["Die Änderung gilt", "gilt die Änderung", "speichern"],
  test: ["Der Test erscheint", "erscheint der Test", "testen"],
  delete: ["Das Löschen wirkt", "wirkt das Löschen", "löschen"],
  restore: ["Das Zurückholen wirkt", "wirkt das Zurückholen", "zurückholen"],
  reset: ["Das Zurücksetzen wirkt", "wirkt das Zurücksetzen", "zurücksetzen"],
  rotate: ["Die alte Browserquelle fällt", "fällt die alte Browserquelle", "neu erzeugen", " aus"],
  show: ["Das Einblenden wirkt", "wirkt das Einblenden", "einblenden"],
  // Ab zwei Szenen: Ein Ereignis erneut abzuspielen trifft nicht nur die gezeigte.
  replayAll: ["Die Wiedergabe spielt in allen Szenen des Alerts und erscheint",
    "erscheint die Wiedergabe in allen Szenen des Alerts", "abspielen"]
};

/** `loading`: noch kein oder nur ein veraltetes Ergebnis, die Frage wartet darauf. */
type LiveState = "live" | "off" | "unknown" | "loading";
type Plain = (message: string) => boolean;
/** `running` ist null bei unbekanntem Live-Status und `undefined`, solange er noch geprüft wird. */
interface Question { kind: LiveKind; message: string | undefined; running: string | null | undefined; answer: (ok: boolean) => void }

/**
 * Älter darf ein „nicht live“ nicht sein: Im Vordergrund kommt alle `STATUS_POLL_MS` ein neues, der Zuschlag ist die
 * Laufzeit des Abrufs. Darüber liegt nur, was nicht regelmäßig abgefragt wurde, etwa nach Rückkehr in den Tab.
 */
export const LIVE_MAX_AGE_MS = STATUS_POLL_MS + 5_000;
/** So lange wird höchstens auf den Status gewartet, danach gilt er als unbekannt. */
export const LIVE_CHECK_TIMEOUT_MS = 8_000;

/** Von <LiveAsk> gesetzt; ohne Kanalseite oder ohne Stream wird nicht gefragt. */
let host: { state: () => LiveState; name: () => string; ask: (kind: LiveKind, message: string | undefined, plain: Plain) => Promise<boolean> } | null = null;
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
  const { status, failed, since } = useLiveSince(channelId, false);
  const [waited] = useState(() => status.isPending);
  const name = host?.name() ?? "diesem Kanal";
  if (since !== null) return liveHint(kind, name, since);
  if (failed || status.isPending) return effectSentence(kind, name, null);
  // Stand der Hinweis schon da, bleibt sein Platz leer stehen: Im Dialog rückt nichts nach.
  return waited ? "\u00a0" : null;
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
 *
 * Gemerkt wird nichts: Wer danach über `useWrite` schreibt, gibt `run(…, true)` mit, sonst fragt der Schreibweg selbst.
 */
export function confirmLive(kind: LiveKind, message?: string,
  plain: Plain = (text) => window.confirm(text)): boolean | Promise<boolean> {
  if (!host || host.state() === "off") return message === undefined || plain(message);
  return host.ask(kind, message, plain);
}

/** Wie ein „Speichern“ ausging. `cancelled`: Die Rückfrage wurde verneint. Was scheiterte, ist schon gemeldet. */
export type SaveResult = "saved" | "cancelled" | "failed";

/**
 * Ein „Speichern“: eine Frage, egal wie viele Schreibvorgänge `save` auslöst; jedem gibt es sein `confirmed` mit. `note` steht
 * mit in der Frage; ohne Stream fragt auch damit niemand.
 */
export async function saveWithLiveAsk(save: (confirmed?: true) => Promise<void>, note?: string): Promise<SaveResult> {
  const ok = note === undefined ? confirmLive("save") : confirmLive("save", note, () => true);
  if (ok !== true && !(await ok)) return "cancelled";
  try { await save(true); } catch { return "failed"; }
  return "saved";
}

export function LiveAsk({ channelId, channelName }: { channelId: string; channelName: string }) {
  const { status, failed, since } = useLiveSince(channelId);
  const state: LiveState = since !== null ? "live" : failed ? "unknown" : status.isPending ? "loading" : "off";
  const { dataUpdatedAt: updatedAt, refetch } = status;
  const current = useRef({ state, since, channelName, updatedAt, refetch });
  /** Setzt die wartende Frage fort, sobald der Status da ist. */
  const waiting = useRef<(() => void) | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const open = useRef<Question | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const stateNow = (): LiveState => {
    const { state: known, updatedAt: at } = current.current;
    return known === "off" && Date.now() - at > LIVE_MAX_AGE_MS ? "loading" : known;
  };

  useEffect(() => {
    current.current = { state, since, channelName, updatedAt, refetch };
    if (stateNow() !== "loading") waiting.current?.();
  }, [state, since, channelName, updatedAt, refetch]);

  useEffect(() => {
    let busy = false;
    let gone = false;
    const show = (next: Question | null) => {
      open.current = next;
      if (!next) dialog.current?.close();
      setQuestion(next);
    };
    /** true: Status da, false: Frist abgelaufen, null: abgebrochen. */
    const check = (kind: LiveKind, message: string | undefined) => new Promise<boolean | null>((resolve) => {
      const done = (result: boolean | null) => {
        window.clearTimeout(timer);
        waiting.current = null;
        resolve(result);
      };
      const timer = window.setTimeout(() => done(false), LIVE_CHECK_TIMEOUT_MS);
      waiting.current = () => done(true);
      show({ kind, message, running: undefined, answer: () => done(null) });
      void current.current.refetch({ cancelRefetch: false });
    });
    const own = {
      state: stateNow,
      name: () => current.current.channelName,
      ask: async (kind: LiveKind, message: string | undefined, plain: Plain): Promise<boolean> => {
        // Steht die Frage schon oder wartet sie (Doppelklick), zählt der zweite Aufruf nicht.
        if (busy) return false;
        busy = true;
        try {
          const arrived = stateNow() === "loading" ? await check(kind, message) : true;
          if (arrived === null || gone) {
            show(null);
            return false;
          }
          if (arrived && stateNow() === "off") {
            show(null);
            return message === undefined || plain(message);
          }
          const started = current.current.since;
          const running = started === null ? null : liveSinceLabel(started, Date.now());
          return await new Promise<boolean>((resolve) => {
            show({ kind, message, running, answer: (ok) => {
              busy = false;
              show(null);
              resolve(ok);
            } });
          });
        } finally { busy = false; }
      }
    };
    host = own;
    // Wer die Ansicht verlässt („Zurück“), bricht ab.
    const leave = () => open.current?.answer(false);
    window.addEventListener("popstate", leave);
    return () => {
      gone = true;
      window.removeEventListener("popstate", leave);
      open.current?.answer(false);
      if (host === own) host = null;
    };
  }, []);

  useEffect(() => {
    const element = dialog.current;
    // Kam die Antwort, bevor dieser Effekt ihn öffnete, ging er erst nach dem `close` auf und stünde leer da.
    if (!question) element?.close();
    if (!question || !element || element.open) return;
    element.showModal();
    // Nie auf der auslösenden Aktion beginnen: ein zweites Enter bricht ab.
    element.querySelector<HTMLButtonElement>("[data-live-cancel]")?.focus();
  }, [question]);

  const [, , verb] = wording[question?.kind ?? "save"];
  const cancel = () => open.current?.answer(false);

  const checking = question?.running === undefined;
  return <dialog ref={dialog} className="live-ask" aria-labelledby={titleId} data-live-ask
    data-checking={question && checking ? true : undefined}
    onCancel={(event) => { event.preventDefault(); cancel(); }} onClose={() => { if (!dialog.current?.open) cancel(); }}
    onKeyDown={(event) => {
      event.stopPropagation();
      // Sonst öffnete Strg/Cmd+S oder +K hinter der Frage die Funktionen des Browsers.
      if ((event.ctrlKey || event.metaKey) && /^[ks]$/iu.test(event.key)) event.preventDefault();
    }}>
    {question && <>
      <header>
        <h2 id={titleId}>{checking ? "Live-Status wird geprüft …" : question.running === null ? "Live-Status unbekannt" : "Stream läuft gerade"}</h2>
        <button type="button" className="live-ask-close" aria-label="Schließen" onClick={cancel}>×</button>
      </header>
      <div className="live-ask-body">
        {question.message !== undefined && <p>{question.message}</p>}
        {/* Beide Fassungen halten unsichtbar den Platz: Beim Wechsel zur Frage ändert sich die Größe nicht. */}
        <div className="live-ask-effect" data-unknown={effectSentence(question.kind, channelName, null)}
          data-live={`${effectSentence(question.kind, channelName, 0)}\nEr läuft seit 00:00, 10 Std. 00 Min.`}>
          {!checking && <p>{effectSentence(question.kind, channelName, question.running === null ? null : 0)}
            {question.running && <span className="live-ask-since">Er läuft {question.running}</span>}</p>}
        </div>
      </div>
      <footer>
        <button type="button" data-live-cancel onClick={cancel}>Abbrechen</button>
        <button type="button" className="btn-primary" data-live-confirm disabled={checking}
          style={checking ? { visibility: "hidden" } : undefined}
          onClick={() => open.current?.answer(true)}>Trotzdem {verb}</button>
      </footer>
    </>}
  </dialog>;
}
