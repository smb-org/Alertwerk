import { useState } from "react";
import { createPortal } from "react-dom";
import { TestValuesButton } from "../live/TestValuesButton";
import { TestValuesDialog } from "../live/TestValuesDialog";
import type { EditorStore } from "./store";

/**
 * Regler neben dem Testknopf: Testwerte zur Ereignisart unter „Vorschau mit“. Der Editor übernimmt sie erst beim
 * Schließen, sonst holte eine laufende Schleife für jeden halben Namen eine neue Stimme.
 */
export function EditorTestValues({ store }: { store: EditorStore }) {
  const [editing, setEditing] = useState<{ type: string; values: Record<string, string> } | null>(null);

  function open(): void {
    const { type, testValues } = store.getSnapshot().preview;
    setEditing({ type, values: testValues?.[type] ?? {} });
  }

  function close(): void {
    if (editing) {
      store.actions.setPreview({ testValues: { ...store.getSnapshot().preview.testValues, [editing.type]: editing.values } });
    }
    setEditing(null);
  }

  return <>
    <TestValuesButton label="Testwerte einstellen" onClick={open} />
    {/* Am Seitenende, damit die Stile der Kopfzeile das Fenster nicht treffen. */}
    {editing && createPortal(<TestValuesDialog type={editing.type} values={editing.values}
      onChange={(values) => setEditing({ ...editing, values })} onClose={close} />, document.body)}
  </>;
}
