import { useEffect, useRef } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { CompositionLayer } from "../../shared/types";
import { anchorLocked, isAnchored, setLayerAnchor, type LayerEdge } from "./layer-order";
import type { EditorStore } from "./store";

/** A press that has moved further than this is a drag, not a click. */
const DRAG_PX = 4;
/** The click of a drag follows its release at once; later ones count again. */
const CLICK_AFTER_DRAG_MS = 100;

const TEXTS: Record<LayerEdge, { side: string; free: string; anchored: string; locked: string }> = {
  start: { side: "Start", free: "Sofort", anchored: "Nach der Sprachausgabe", locked: "weil die Ebene mit der Sprachausgabe endet" },
  end: { side: "Ende", free: "Am Schluss", anchored: "Mit der Sprachausgabe", locked: "weil die Ebene nach der Sprachausgabe startet" }
};

interface TimelineAnchorProps {
  store: EditorStore;
  layer: CompositionLayer;
  edge: LayerEdge;
  /** Place of the bar side the mark sits outside of. */
  style: CSSProperties;
}

/**
 * The mark beside a visibility bar that toggles one side of a layer. It carries neither `data-timeline-layer` nor
 * `data-timeline-field`, so the timeline never takes a press on it for a drag of an animation bar.
 */
export function TimelineAnchor({ store, layer, edge, style }: TimelineAnchorProps) {
  const dragged = useRef(false);
  const forget = useRef<number | undefined>(undefined);
  const unwatch = useRef<() => void>(() => undefined);
  useEffect(() => () => { unwatch.current(); window.clearTimeout(forget.current); }, []);

  const texts = TEXTS[edge];
  const locked = anchorLocked(layer, edge);
  const anchored = isAnchored(layer, edge);
  const label = `${layer.name}, ${texts.side}: ${anchored ? texts.anchored : texts.free}. ` +
    (locked ? `Gesperrt, ${texts.locked}` : `Umschalten auf: ${anchored ? texts.free : texts.anchored}`);

  /** Watches the whole window: the pointer may leave the mark and come back before it is released. */
  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>): void {
    unwatch.current();
    window.clearTimeout(forget.current);
    dragged.current = false;
    const view = event.currentTarget.ownerDocument.defaultView ?? window;
    const { pointerId, clientX, clientY } = event;
    const follow = (next: globalThis.PointerEvent): void => {
      if (next.pointerId === pointerId && Math.hypot(next.clientX - clientX, next.clientY - clientY) > DRAG_PX) dragged.current = true;
    };
    const release = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      follow(next);
      unwatch.current();
      // Released beside the mark, no click follows: a later one, without a press, must not be dropped.
      forget.current = window.setTimeout(() => { dragged.current = false; }, CLICK_AFTER_DRAG_MS);
    };
    view.addEventListener("pointermove", follow, true);
    view.addEventListener("pointerup", release, true);
    view.addEventListener("pointercancel", release, true);
    unwatch.current = () => {
      view.removeEventListener("pointermove", follow, true);
      view.removeEventListener("pointerup", release, true);
      view.removeEventListener("pointercancel", release, true);
    };
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    dragged.current = false;
    // The native button clicks again with every repetition of Enter.
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  }

  function onClick(event: ReactMouseEvent<HTMLButtonElement>): void {
    // The track around the mark would choose the layer and switch the tab.
    event.stopPropagation();
    // During a drag the step would take the half drag with it.
    if (dragged.current || locked || store.isDragging()) return;
    store.actions.mutate((doc) => {
      const target = doc.layers.find((item) => item.id === layer.id);
      if (target) setLayerAnchor(target, edge, !anchored);
    });
  }

  return <button type="button" className="timeline-anchor" data-timeline-anchor={edge} data-timeline-anchor-layer={layer.id}
    aria-label={label} title={label} aria-disabled={locked || undefined} style={style}
    onPointerDown={onPointerDown} onKeyDown={onKeyDown} onClick={onClick} />;
}
