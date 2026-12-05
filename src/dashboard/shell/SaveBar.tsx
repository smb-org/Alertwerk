import { useDraftRegistry } from "./drafts";

const readonlySections = new Set(["connection", "event-log"]);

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

  let label = "Alle Änderungen gespeichert";
  if (pending) label = "Speichert …";
  else if (activeDirty) label = "Ungespeicherte Änderungen";
  else if (!sceneSection && activeSection !== "alerts" && editorDirty) label = "Ungespeicherte Änderungen in Alerts";
  else if (!sceneSection && hasOtherDraft) label = "Ungespeicherte Änderungen in einem anderen Bereich";
  const hideSceneActions = sceneSection && !activeDirty;

  return <footer className="savebar" data-readonly={String(readonly)}>
    <span data-page-save-state data-dirty={String(sceneSection ? activeDirty || pending : activeDirty || editorDirty || rulesDirty || pending)}>{label}</span>
    <button type="button" data-page-discard hidden={hideSceneActions} disabled={!activeDirty || readonly}
      onClick={() => active?.discard()}>Verwerfen</button>
    <button type="button" className="btn-primary" data-page-save hidden={hideSceneActions} disabled={!activeDirty || !active?.valid || readonly}
      data-settings-dirty={String(activeDirty)} data-rules-dirty={String(rulesDirty)}
      data-editor-dirty={String(editorDirty)} data-active-section={activeSection} data-save-ready={String(active !== undefined)}
      onClick={() => { void active?.save().catch(() => undefined); }}>Speichern</button>
  </footer>;
}
