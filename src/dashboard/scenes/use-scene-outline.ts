import { useState, type FocusEvent, type PointerEvent } from "react";
import { NARROW_BELOW } from "./scene-add-place";
import { parseTarget, type SceneTarget } from "./scene-geometry";

/** Die Zeile der Liste oder das Platzfeld, in dem etwas liegt. */
function targetAt(element: Element | null, withFields: boolean): SceneTarget | null {
  const row = element?.closest<HTMLElement>("[data-target-id]")?.dataset.targetId;
  const field = withFields ? element?.closest<HTMLElement>("[data-scene-field]")?.dataset.sceneId : undefined;
  const id = row ?? field;
  return id === undefined ? null : parseTarget(id);
}

/**
 * Wovon die Bühne einen Umriss zeigt, wenn es ausgeschaltet ist: die Zeile unter dem Zeiger und das, dessen Zeile oder Platzfeld
 * den Fokus hat. `watch` gehört an das Element, das Liste und Einstellungen umschließt.
 */
export function useSceneOutline() {
  const [pointed, setPointed] = useState<SceneTarget | null>(null);
  const [focused, setFocused] = useState<SceneTarget | null>(null);
  return {
    outlined: [pointed, focused].filter((target) => target !== null),
    watch: {
      // Auf schmalen Schirmen liegt die Bühne über der Liste; dort zählt nur der Fokus.
      onPointerOver: (event: PointerEvent) => setPointed(window.innerWidth < NARROW_BELOW ? null : targetAt(event.target as Element, false)),
      onPointerLeave: () => setPointed(null),
      onFocus: (event: FocusEvent) => setFocused(targetAt(event.target, true)),
      // Erst wenn feststeht, wohin er geht: Ein Zug holt ihn gleich zurück, und der Umriss darf dabei nicht verschwinden.
      onBlur: () => queueMicrotask(() => setFocused(targetAt(document.activeElement, true)))
    }
  };
}
