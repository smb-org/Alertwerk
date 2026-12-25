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

  let label = "Alle Änderungen gespeichert";
  let shortLabel: string | null = "Gespeichert";
  if (pending) { label = "Speichert …"; shortLabel = null; }
  else if (activeDirty) { label = "Ungespeicherte Änderungen"; shortLabel = "Ungespeichert"; }
  else if (!sceneSection && activeSection !== "alerts" && editorDirty) { label = "Ungespeicherte Änderungen in Alerts"; shortLabel = "Ungespeichert"; }
  else if (!sceneSection && hasOtherDraft) { label = "Ungespeicherte Änderungen in einem anderen Bereich"; shortLabel = "Ungespeichert"; }
  const dirty = sceneSection ? activeDirty || pending : activeDirty || editorDirty || rulesDirty || pending || hasOtherDraft;

  const hideSceneActions = sceneSection && !activeDirty;

  return <div ref={bar} className="savebar" role="group" aria-label="Speicherstand" data-readonly={String(readonly)}
    data-clean={String(!dirty)}>
    <span className="savebar-state" data-dirty={String(dirty)}>
      {shortLabel !== null && <span data-page-save-short aria-hidden="true">{shortLabel}</span>}
      <span data-page-save-state>{label}</span>
    </span>
    <button type="button" data-page-discard hidden={hideSceneActions} disabled={!activeDirty || readonly}
      onClick={() => active?.discard()}>Verwerfen</button>
    <button type="button" className="btn-primary" data-page-save hidden={hideSceneActions} disabled={!activeDirty || !active?.valid || readonly}
      data-settings-dirty={String(activeDirty)} data-rules-dirty={String(rulesDirty)}
      data-editor-dirty={String(editorDirty)} data-active-section={activeSection} data-save-ready={String(active !== undefined)}
      onClick={() => { void active?.save().catch(() => undefined); }}>Speichern</button>
  </div>;
}
