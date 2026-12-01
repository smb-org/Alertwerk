import { useDraftRegistry } from "./drafts";

const readonlySections = new Set(["connection", "event-log"]);

export function SaveBar({ activeSection }: { activeSection: string }) {
  const drafts = useDraftRegistry();
  const active = drafts.get(activeSection);
  const activeDirty = active?.dirty ?? false;
  const pending = [...drafts.values()].some((draft) => draft.pending);
  const rulesDirty = drafts.get("rules")?.dirty ?? false;
  const editorDirty = drafts.get("alerts")?.dirty ?? false;
  const hasOtherDraft = [...drafts.entries()].some(([section, draft]) => draft.dirty && section !== activeSection);
  const readonly = readonlySections.has(activeSection);

  let label = "Alle Änderungen gespeichert";
  if (pending) label = "Speichert …";
  else if (activeDirty) label = "Ungespeicherte Änderungen";
  else if (activeSection !== "alerts" && editorDirty) label = "Ungespeicherte Änderungen in Alerts";
  else if (hasOtherDraft) label = "Ungespeicherte Änderungen in einem anderen Bereich";

  return <footer className="savebar" data-readonly={String(readonly)}>
    <span data-page-save-state data-dirty={String(activeDirty || editorDirty || rulesDirty || pending)}>{label}</span>
    <button type="button" data-page-discard disabled={!activeDirty || readonly}
      onClick={() => active?.discard()}>Verwerfen</button>
    <button type="button" className="btn-primary" data-page-save disabled={!activeDirty || !active?.valid || readonly}
      data-settings-dirty={String(activeDirty)} data-rules-dirty={String(rulesDirty)}
      data-editor-dirty={String(editorDirty)} data-active-section={activeSection}
      onClick={() => { void active?.save().catch(() => undefined); }}>Speichern</button>
  </footer>;
}
