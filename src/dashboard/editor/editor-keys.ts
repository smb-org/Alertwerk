import { removeLayer } from "./layer-actions";
import type { EditorStore } from "./store";

const FIELDS = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
/** Inputs without text: the browser has nothing to undo in them. */
const WITHOUT_TEXT = new Set(["checkbox", "radio", "range", "color", "button", "submit", "reset", "file"]);

function writesText(target: Element | null): boolean {
  const field = target?.closest(FIELDS);
  return Boolean(field) && !field!.matches("select") && !(field!.matches("input") && WITHOUT_TEXT.has(field!.getAttribute("type") ?? "text"));
}

/** Leaves a field before the canvas keeps the focus where it was: this commits the field, and the keys count for the layer. */
export function leaveField(document: Document): void {
  const active = document.activeElement as HTMLElement | null;
  if (active?.matches(FIELDS)) active.blur();
}

/**
 * Undo, redo and delete of the open editor. At the document, because after a click on the canvas or with a removed
 * button the focus lies on `body`, outside the editor.
 */
export function attachEditorKeys(document: Document, store: EditorStore): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    const { doc, editorOpen, selectedLayerId, lockedLayers } = store.getSnapshot();
    if (event.defaultPrevented || !editorOpen || event.altKey || document.querySelector("dialog[open]")) return;
    const target = event.target as Element | null;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      const redo = key === "z" ? event.shiftKey : key === "y" && event.ctrlKey && !event.shiftKey ? true : null;
      if (redo === null || writesText(target)) return;
      if (redo ? store.actions.redo() : store.actions.undo()) event.preventDefault();
      return;
    }
    if ((event.key !== "Delete" && event.key !== "Backspace") || event.shiftKey || event.repeat || target?.closest(FIELDS)) return;
    // An open menu or window of the editor has the keys, and so has the row of another layer.
    if (document.querySelector("[data-editor-workspace] details[open]")) return;
    const row = target?.closest<HTMLElement>("[data-layer-list] [data-layer-id]");
    if (row && row.dataset.layerId !== selectedLayerId) return;
    if (!selectedLayerId || lockedLayers.has(selectedLayerId) || !doc?.layers.some((layer) => layer.id === selectedLayerId)) return;
    event.preventDefault();
    removeLayer(store, selectedLayerId);
    // In the list the focus goes on with the selection; its row is gone.
    if (row) document.defaultView?.requestAnimationFrame(() =>
      document.querySelector<HTMLElement>("[data-layer-list] .layer-row.is-selected .layer-select")?.focus());
  };
  document.addEventListener("keydown", onKeyDown);
  return () => document.removeEventListener("keydown", onKeyDown);
}
