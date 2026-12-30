import { useEffect, useRef } from "react";
import { useDraftRegistry } from "./drafts";

const readonlySections = new Set(["desk", "event-log", "media"]);

export function SaveBar({ activeSection }: { activeSection: string }) {
  const drafts = useDraftRegistry();
  const active = drafts.get(activeSection);
  const activeDirty = active?.dirty ?? false;
  const sceneSection = activeSection === "scene";
  const pending = sceneSection ? active?.pending ?? false : [...drafts.values()].some((draft) => draft.pending);
  const rulesDirty = drafts.get("rules")?.dirty ?? false;
  const editorDirty = drafts.get("alerts")?.dirty ?? false;
  const hasOtherDraft = [...drafts.entries()].some(([section, draft]) => draft.dirty && section !== activeSection);
  const readonly = readonlySections.has(activeSection);
  const bar = useRef<HTMLDivElement>(null);

  // The floating bar may grow with larger text; on narrow screens the content follows the measured height.
  useEffect(() => {
    const element = bar.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
      if (height > 0) root.style.setProperty("--savebar-height", `${height}px`);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--savebar-height");
    };
  }, []);

  // Regeln: „Speichern“ gilt genau der genannten. Ist keine zu sehen (Linienplan), führt nur der Weg dorthin.
  const kept = activeSection === "rules" ? drafts.get("rules-kept") : undefined;
  const others = kept?.others ?? 0;
  const open = others + (activeDirty ? 1 : 0);
  const unseen = kept?.unseen === true && open > 0;

  let label = "Alle Änderungen gespeichert";
  let shortLabel: string | null = "Gespeichert";
  let jump: string | null = null;
  const subject = activeDirty && !unseen ? active?.subject : undefined;
  if (pending) { label = "Speichert …"; shortLabel = null; }
  else if (unseen || (others > 0 && !activeDirty)) {
    label = String(open) + (open === 1 ? " Regel" : " Regeln") + " ungespeichert";
    shortLabel = String(open) + " ungespeichert";
    jump = "Ansehen";
  } else if (activeDirty) {
    label = subject ? "Ungespeichert: " + subject : "Ungespeicherte Änderungen";
    shortLabel = subject ?? "Ungespeichert";
    if (others > 0) jump = "und " + String(others) + " weitere";
  }
  else if (!sceneSection && activeSection !== "alerts" && editorDirty) { label = "Ungespeicherte Änderungen in Alerts"; shortLabel = "Ungespeichert"; }
  else if (!sceneSection && hasOtherDraft) { label = "Ungespeicherte Änderungen in einem anderen Bereich"; shortLabel = "Ungespeichert"; }
  const dirty = sceneSection ? activeDirty || pending : activeDirty || editorDirty || rulesDirty || pending || hasOtherDraft;

  const hideSceneActions = sceneSection && !activeDirty;

  return <div ref={bar} className="savebar" role="group" aria-label="Speicherstand" data-readonly={String(readonly)}
    data-clean={String(!dirty)}>
    <span className="savebar-state" data-dirty={String(dirty)} title={subject ? label : undefined}>
      {shortLabel !== null && <span data-page-save-short aria-hidden="true">{shortLabel}</span>}
      <span data-page-save-state>{label}</span>
    </span>
    {jump && <button type="button" className="savebar-next" data-draft-next title="Nächste ungespeicherte Regel öffnen"
      onClick={() => kept?.next?.()}>{jump}</button>}
    <button type="button" data-page-discard title={subject && "Entwurf für „" + subject + "“ verwerfen"} hidden={hideSceneActions || unseen} disabled={!activeDirty || unseen || readonly || (sceneSection && pending)}
      onClick={() => active?.discard()}>Verwerfen</button>
    <button type="button" className="btn-primary" data-page-save title={subject && "„" + subject + "“ speichern"} hidden={hideSceneActions || unseen} disabled={!activeDirty || unseen || !active?.valid || readonly}
      data-settings-dirty={String(activeDirty)} data-rules-dirty={String(rulesDirty)}
      data-editor-dirty={String(editorDirty)} data-active-section={activeSection} data-save-ready={String(active !== undefined)}
      onClick={() => { void active?.save().catch(() => undefined); }}>Speichern</button>
  </div>;
}
