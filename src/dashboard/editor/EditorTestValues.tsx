import { useState } from "react";
import { createPortal } from "react-dom";
import { PLACEHOLDERS_BY_EVENT } from "../../shared/catalog";
import type { EventType } from "../../shared/types";
import { testFields } from "../live/test-values";
import { TestValuesButton } from "../live/TestValuesButton";
import { TestValuesDialog } from "../live/TestValuesDialog";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";

/** Ein Alert zeigt nur Platzhalter: Füllt das Ereignis keine, wie „Test“, bliebe jeder Wert ohne Wirkung. */
const hasEffect = (type: string): boolean => Boolean(testFields[type]) && PLACEHOLDERS_BY_EVENT[type as EventType].length > 0;

/**
 * Regler neben dem Testknopf: Testwerte zur Ereignisart unter „Vorschau mit“. Der Editor übernimmt sie erst beim
 * Schließen, sonst holte eine laufende Schleife für jeden halben Namen eine neue Stimme.
 */
export function EditorTestValues({ store, onPreviewTypeChange }: { store: EditorStore; onPreviewTypeChange: () => void }) {
  const offered = useEditor(store, (snapshot) => hasEffect(snapshot.preview.type));
  const [editing, setEditing] = useState<{ type: string; values: Record<string, string> } | null>(null);

  function open(): void {
    // Wer hier Werte einträgt, hat sich für die gezeigte Art entschieden: Spät geladene Regeln stellen sie nicht mehr um.
    onPreviewTypeChange();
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
    {offered && <TestValuesButton label="Testwerte einstellen" onClick={open} />}
    {/* Am Seitenende, damit die Stile der Kopfzeile das Fenster nicht treffen. */}
    {editing && createPortal(<TestValuesDialog type={editing.type} values={editing.values}
      onChange={(values) => setEditing({ ...editing, values })} onClose={close} />, document.body)}
  </>;
}
