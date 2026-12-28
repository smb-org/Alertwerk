import type { AlertDocument, CompositionLayer } from "../../shared/types";
import { uniqueColors } from "../color/color";
import type { EditorStore } from "./store";

/** Alle Stellen einer Ebene, an denen eine Farbe stehen kann, in der Reihenfolge der benutzten Farben. */
const LAYER_COLOR_PATHS = ["color", "value_color", "stroke.color", "shadow.color", "bg.color", "fill.color", "fill.gradient.from",
  "fill.gradient.to", "border.color", "glow.color", "ring.color", "fx.color", "fx.color_a", "fx.color_b"] as const;
export type LayerColorPath = (typeof LAYER_COLOR_PATHS)[number];

/** Das Objekt, in dem die Farbe steht, und ihr Feld darin; `null`, wenn die Ebene diese Farbe gerade nicht hat. */
function colorSlot(layer: CompositionLayer | undefined, path: LayerColorPath): { holder: Record<string, unknown>; key: string } | null {
  const parts = path.split(".");
  const key = parts.pop()!;
  let holder: unknown = layer;
  for (const part of parts) holder = (holder as Record<string, unknown> | null | undefined)?.[part];
  const slot = holder as Record<string, unknown> | null | undefined;
  return typeof slot?.[key] === "string" ? { holder: slot, key } : null;
}

export function layerColor(layer: CompositionLayer | undefined, path: LayerColorPath): string | null {
  const slot = colorSlot(layer, path);
  return slot && slot.holder[slot.key] as string;
}

/** Die Farben aller Ebenen, jede einmal. */
export function alertColors(doc: AlertDocument): string[] {
  return uniqueColors(doc.layers.flatMap((layer) => LAYER_COLOR_PATHS.map((path) => layerColor(layer, path)).filter((color) => color !== null)));
}

export interface LayerColorEdit {
  onPreview: (color: string) => void;
  onCommit: (color: string) => void;
  onCancel: () => void;
}

/**
 * Schreibt Farben in genau diese Ebene, egal welche inzwischen gewählt ist. Alles zwischen der ersten Vorschau und dem
 * Ende ist ein Schritt für Rückgängig.
 */
export function layerColorEdit(store: EditorStore, layerId: string, path: LayerColorPath): LayerColorEdit {
  /** Die Farbe von vor dem laufenden Schritt. */
  let before: string | null = null;

  function write(color: string): void {
    store.actions.mutate((doc) => {
      const slot = colorSlot(doc.layers.find((layer) => layer.id === layerId), path);
      if (slot) slot.holder[slot.key] = color;
    }, "none");
  }
  function preview(color: string): void {
    if (before === null) {
      before = layerColor(store.getSnapshot().doc?.layers.find((layer) => layer.id === layerId), path);
      if (before === null) return;
      store.actions.beginHistoryTransaction();
    }
    // Ein neu geladener Alert hat den Schritt beendet; was danach noch kommt, gilt dem alten Stand.
    if (store.isDragging()) write(color);
  }
  function end(): void {
    before = null;
    store.actions.commitHistoryTransaction();
  }
  return {
    onPreview: preview,
    onCommit(color) { preview(color); end(); },
    onCancel() {
      if (before !== null && store.isDragging()) write(before);
      end();
    }
  };
}
