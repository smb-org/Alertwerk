import { useState } from "react";
import type { CompositionLayer } from "../../shared/types";
import { ColorField } from "../color/ColorField";
import { layerColor, layerColorEdit, type LayerColorPath } from "./layer-colors";
import type { EditorStore } from "./store";

/** Ein Farbfeld einer Ebene. Braucht je Ebene einen eigenen `key`: Es bleibt immer bei der, mit der es begann. */
export function LayerColorField({ store, layer, label, path, used }: {
  store: EditorStore; layer: CompositionLayer; label: string; path: LayerColorPath; used: readonly string[];
}) {
  const [edit] = useState(() => layerColorEdit(store, layer.id, path));
  const value = layerColor(layer, path);
  return value === null ? null : <ColorField label={label} name={path} value={value} used={used} usedTitle="Im Alert benutzt" {...edit} />;
}
