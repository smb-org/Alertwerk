/** Über der Bühne: was nebenan anders gespeichert wurde als hier geändert, und die zwei Wege für alles zusammen. */
import type { Conflict } from "./scene-conflicts";
import { onceClicked } from "./once-clicked";
import { conflictLineText } from "./scene-texts";

export function SceneConflicts({ conflicts, nameOf, onKeep, onTake }: {
  conflicts: readonly Conflict[];
  nameOf: (key: string) => string | undefined;
  onKeep: () => void;
  onTake: () => void;
}) {
  return <section className="scene-conflicts" data-scene-conflicts aria-label="Nebenan geändert">
    <div className="scene-conflicts-text" role="status" tabIndex={0}>
      <strong>Nebenan geändert. Speichern geht erst, wenn du entschieden hast:</strong>
      <ul>{conflicts.map((conflict) => <li key={"record_id" in conflict ? `${conflict.kind} ${conflict.record_id}` : conflict.kind}>
        {conflictLineText(conflict, nameOf)}</li>)}</ul>
    </div>
    <div className="scene-conflicts-actions">
      <button type="button" {...onceClicked(onKeep)}>Meine Werte behalten</button>
      <button type="button" {...onceClicked(onTake)}>Stand von nebenan übernehmen</button>
    </div>
  </section>;
}
