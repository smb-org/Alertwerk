import { removeLayer } from "./layer-actions";
import type { EditorStore } from "./store";

const FIELDS = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
const WORKSPACE = "[data-editor-workspace]";
/** Inputs without text: the browser has nothing to undo in them. */
const WITHOUT_TEXT = new Set(["checkbox", "radio", "range", "color", "button", "submit", "reset", "file"]);

function writesText(target: Element | null): boolean {
  const field = target?.closest(FIELDS);
  return Boolean(field) && !field!.matches("select") && !(field!.matches("input") && WITHOUT_TEXT.has(field!.getAttribute("type") ?? "text"));
}

/**
 * Call when a layer is chosen by a pointer whose default is prevented, which keeps the focus where it was. Leaves a
 * field, which commits it, and whatever has the focus outside the editor, so that the keys count for the layer.
 */
export function releaseFocus(inside: Element): void {
  const active = inside.ownerDocument.activeElement as HTMLElement | null;
  if (active && (active.matches(FIELDS) || !inside.closest(WORKSPACE)?.contains(active))) active.blur();
}

/**
 * Undo, redo and delete of the open editor. At the document, because after a click on the canvas or with a removed
 * button the focus lies on `body`, outside the editor. Delete counts only from there and from inside the editor:
 * elsewhere the focus belongs to a menu or window of the page.
 */
export function attachEditorKeys(workspace: Element, store: EditorStore): () => void {
  const document = workspace.ownerDocument;
  const onKeyDown = (event: KeyboardEvent): void => {
    const { doc, editorOpen, selectedLayerId, lockedLayers } = store.getSnapshot();
    if (event.defaultPrevented || !editorOpen || event.altKey || document.querySelector("dialog[open]")) return;
    // The drag writes its own step when it ends.
    if (store.isDragging()) return;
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
    if ((target !== document.body && !workspace.contains(target)) || workspace.querySelector("details[open]")) return;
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
