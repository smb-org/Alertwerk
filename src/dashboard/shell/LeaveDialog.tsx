/** „Abbrechen“, „Verwerfen“, „Speichern“ beim Verlassen einer ungespeicherten Szene. Den Wechsel selbst hält `leave-ask.ts`. */
import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { registerBackStop } from "./back-stop";
import { discardDraft, useDraftRegistry } from "./drafts";
import type { LeaveAsk } from "./leave-ask";
import "../styles/live-ask.css";

export function LeaveDialog({ leave }: { leave: LeaveAsk }) {
  const { request, isSaving } = useSyncExternalStore(leave.subscribe, leave.get, leave.get);
  const draft = useDraftRegistry().get("scene");
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** Dieses Schließen ist kein „Abbrechen“. */
  const isClosing = useRef(false);
  const [titleId, reasonId] = [useId(), useId()];
  const isAsking = request !== null;
  const isOpen = isAsking && !isSaving;
  const isClean = !draft?.dirty;

  /** Vor jeder Aktion: Der Browser gibt den Fokus zurück, bevor das Ziel ihn sich nimmt. */
  function close(): void {
    const node = dialog.current;
    if (!node?.open) return;
    isClosing.current = true;
    node.close();
    isClosing.current = false;
    if (document.activeElement === document.body && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const node = dialog.current!;
    if (!isOpen) { close(); return; }
    if (node.open) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    node.showModal();
    // Nie auf einer Aktion mit Folgen beginnen.
    node.querySelector<HTMLButtonElement>("[data-leave-cancel]")?.focus();
  }, [isOpen]);

  // „Zurück“ im Browser ist „Abbrechen“, auch während gespeichert wird.
  useEffect(() => isAsking ? registerBackStop(leave.cancel) : undefined, [isAsking, leave]);

  // Ein Abruf kann den Entwurf leeren: Dann gibt es nichts mehr zu fragen.
  useEffect(() => {
    if (!isOpen || !isClean) return;
    close();
    leave.proceed();
  }, [isClean, isOpen, leave]);

  function discard(): void {
    close();
    discardDraft("scene");
    leave.proceed();
  }

  function save(): void {
    if (!draft?.valid) return;
    close();
    void leave.saveAndProceed(draft.save);
  }

  return <dialog ref={dialog} className="live-ask leave-ask" data-leave-ask aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); leave.cancel(); }}
    // Der Browser meldet es erst später; bis dahin steht fest, dass gewechselt oder gespeichert wird.
    onClose={() => { if (!isClosing.current && !dialog.current?.open && !leave.get().isSaving) leave.cancel(); }}
    onKeyDown={(event) => {
      event.stopPropagation();
      // Sonst öffnete Strg/Cmd+S oder +K hinter der Frage die Funktionen des Browsers.
      if ((event.ctrlKey || event.metaKey) && /^[ks]$/iu.test(event.key)) event.preventDefault();
    }}>
    {isOpen && <>
      <h2 id={titleId}>{draft?.subject ?? "Die Szene"} hat ungespeicherte Änderungen</h2>
      <p>Speichere oder verwirf sie, bevor du {request.destination} öffnest.</p>
      {draft?.leaveNote && <p>{draft.leaveNote}</p>}
      {draft?.invalidReason && <p id={reasonId} className="leave-ask-reason">{draft.invalidReason}</p>}
      <footer>
        <button type="button" data-leave-cancel onClick={leave.cancel}>Abbrechen</button>
        <button type="button" onClick={discard}>Verwerfen</button>
        <button type="button" className="btn-primary" aria-disabled={!draft?.valid}
          aria-describedby={draft?.invalidReason ? reasonId : undefined} onClick={save}>Speichern</button>
      </footer>
    </>}
  </dialog>;
}
