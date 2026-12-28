import { deleteKeys } from "../platform";
import { Icon } from "./AlertOverview";
import { EditorIcon } from "./EditorIcon";
import { useEditor } from "./hooks";
import { duplicateLayers, groupSelection, removeLayers, ungroupSelection } from "./layer-actions";
import { hasGroup, isWholeGroup, lockReason, selectionTitle } from "./layer-groups";
import type { EditorStore } from "./store";

/** Stands in for the settings of a layer while several are chosen. */
export function SelectionPanel({ store }: { store: EditorStore }) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const ids = useEditor(store, (snapshot) => snapshot.selectedLayerIds);
  const lockedLayers = useEditor(store, (snapshot) => snapshot.lockedLayers);
  if (!doc) return null;
  const locked = lockReason(doc, ids, lockedLayers);
  return <div className="selection-panel" data-selection-panel>
    <h4 className="property-group-title">{selectionTitle(doc, ids)}</h4>
    {!isWholeGroup(doc, ids) && <button type="button" data-selection-action="group" title="Gruppieren (Strg+G)"
      aria-keyshortcuts="Control+G Meta+G" onClick={() => groupSelection(store)}><EditorIcon name="group" />Gruppieren</button>}
    {hasGroup(doc, ids) && <button type="button" data-selection-action="ungroup" title="Gruppe auflösen (Strg+Umschalt+G)"
      aria-keyshortcuts="Control+Shift+G Meta+Shift+G" onClick={() => ungroupSelection(store)}><EditorIcon name="ungroup" />Gruppe auflösen</button>}
    <button type="button" data-selection-action="duplicate" onClick={() => duplicateLayers(store, ids)}><Icon name="duplicate" />Duplizieren</button>
    <button type="button" data-selection-action="remove" title="Löschen (Entf)" aria-keyshortcuts={deleteKeys().join(" ")} disabled={locked !== null}
      onClick={() => removeLayers(store, ids)}><Icon name="remove" />Löschen</button>
    {locked && <p className="spoken-text-help" data-selection-locked>{locked}</p>}
    {isWholeGroup(doc, ids) && <p className="spoken-text-help">Doppelklick wählt eine einzelne Ebene.</p>}
  </div>;
}
