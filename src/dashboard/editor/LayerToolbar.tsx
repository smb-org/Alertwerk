import { useState } from "react";
import type { CompositionLayer } from "../../shared/types";
import { openColorField } from "../color/ColorField";
import { ColorSwatch } from "../color/ColorPicker";
import { Icon } from "./AlertOverview";
import { EditorIcon, type EditorIconName } from "./EditorIcon";
import { useEditor } from "./hooks";
import type { LayerColorPath } from "./layer-colors";
import { selectionTitle } from "./layer-groups";
import { selectedMediaIds } from "./media-selection";
import type { EditorMedia } from "./preview";
import type { EditorStore } from "./store";
import { closeDetailsOnEscape } from "../shell/close-details";

const ALIGN = [["left", "Links"], ["center-x", "Horizontal mittig"], ["right", "Rechts"],
  ["top", "Oben"], ["center-y", "Vertikal mittig"], ["bottom", "Unten"]] as const;

/** The field that holds the layer's main colour, if it has one. */
function colorOf(layer: CompositionLayer): { property: LayerColorPath; color: string } | null {
  if (layer.type === "text" || layer.type === "speaking") return { property: "color", color: layer.color };
  if (layer.type === "avatar") return layer.ring ? { property: "ring.color", color: layer.ring.color } : null;
  if (layer.type !== "shape" || !layer.fill) return null;
  return "color" in layer.fill ? { property: "fill.color", color: layer.fill.color }
    : { property: "fill.gradient.from", color: layer.fill.gradient.from };
}

function alignedPosition(layer: CompositionLayer, how: (typeof ALIGN)[number][0]): { x?: number; y?: number } {
  const round = (value: number): number => Math.round(value * 10) / 10;
  if (how === "left") return { x: 0 };
  if (how === "center-x") return { x: round(50 - layer.w / 2) };
  if (how === "right") return { x: round(100 - layer.w) };
  if (how === "top") return { y: 0 };
  if (how === "center-y") return { y: round(50 - layer.h / 2) };
  return { y: round(100 - layer.h) };
}

/** Scrolls to a control of the layer tab, which must be shown, and focuses it unless `then` does something else with it. */
function reveal(from: HTMLElement, selector: string, then = (target: HTMLElement): void => target.focus({ preventScroll: true })): void {
  const root = from.closest(".editor-workspace");
  requestAnimationFrame(() => {
    const target = root?.querySelector<HTMLElement>(`[data-editor-panel="layer"] ${selector}`);
    if (!target) return;
    target.scrollIntoView?.({ block: "center" });
    then(target);
  });
}

/** The actions of the selected layer, in a fixed row above the canvas so they never cover the alert. */
export function LayerToolbar({ store, media }: { store: EditorStore; media: readonly EditorMedia[] }) {
  /** Der Farbwähler, den der Knopf hier geöffnet hat. */
  const [openPicker, setOpenPicker] = useState<{ close: () => void } | null>(null);
  const layer = useEditor(store, (snapshot) => snapshot.doc?.layers.find((item) => item.id === snapshot.selectedLayerId) ?? null);
  const hidden = useEditor(store, (snapshot) => layer !== null && snapshot.hiddenLayers.has(layer.id));
  const locked = useEditor(store, (snapshot) => layer !== null && snapshot.lockedLayers.has(layer.id));
  const previewMedia = useEditor(store, (snapshot) => snapshot.preview.media);
  const several = useEditor(store, (snapshot) => snapshot.doc && snapshot.selectedLayerIds.length > 1
    ? selectionTitle(snapshot.doc, snapshot.selectedLayerIds) : null);
  if (several) return <div className="layer-toolbar"><span className="layer-toolbar-empty" data-toolbar-selection>{several}</span></div>;
  if (!layer) return <div className="layer-toolbar"><span className="layer-toolbar-empty">Ebene wählen, um sie zu bearbeiten.</span></div>;

  const layerId = layer.id;
  const color = colorOf(layer);
  const mediaIds = layer.type === "image" || layer.type === "video" ? selectedMediaIds(layer) : [];
  // Without a choice the preview plays the main entry, which need not be the first one.
  const shownId = previewMedia?.layerId === layerId ? previewMedia.mediaId : mediaIds.length > 0 ?
    (layer as { media_id: number }).media_id : 0;
  const shown = Math.max(0, mediaIds.indexOf(shownId));
  const size = `${layer.w.toFixed(1).replace(".", ",")} × ${layer.h.toFixed(1).replace(".", ",")} %`;

  function show(step: number): void {
    const mediaId = mediaIds[(shown + step + mediaIds.length) % mediaIds.length]!;
    store.actions.setPreview({ media: { layerId, mediaId } });
  }
  function resize(step: number): void {
    store.actions.mutate((next) => {
      const target = next.layers.find((item) => item.id === layerId);
      if (target?.type === "text") target.size_pct = Math.min(50, Math.max(1, Math.round((target.size_pct + step) * 10) / 10));
    });
  }
  const button = (action: string, icon: EditorIconName, label: string, onClick: () => void) =>
    <button type="button" data-toolbar-action={action} aria-label={label} title={label} onClick={onClick}><EditorIcon name={icon} /></button>;

  return <div className="layer-toolbar" role="toolbar" aria-label="Gewählte Ebene">
    <details className="toolbar-align" onKeyDown={closeDetailsOnEscape}>
      <summary className="float-trigger" aria-label="Am Rahmen ausrichten" title="Am Rahmen ausrichten"><EditorIcon name="align" /></summary>
      <div className="float float-menu">{ALIGN.map(([how, label]) => <button type="button" key={how} data-toolbar-align={how} disabled={locked}
        onClick={(event) => {
          event.currentTarget.closest("details")?.removeAttribute("open");
          store.actions.mutate((next) => {
            const target = next.layers.find((item) => item.id === layerId);
            if (target) Object.assign(target, alignedPosition(target, how));
          });
        }}>{label}</button>)}</div>
    </details>
    {color && <button type="button" className="float-trigger" data-toolbar-action="color" aria-label="Farbe wählen" title="Farbe wählen"
      aria-haspopup="dialog" aria-expanded={openPicker !== null} onClick={(event) => {
      if (openPicker) { openPicker.close(); return; }
      const button = event.currentTarget;
      store.actions.setPanelTab("layer");
      reveal(button, `[data-property="${color.property}"]`, (input) => openColorField(input, button, setOpenPicker));
    }}><ColorSwatch color={color.color} /></button>}
    {layer.type === "text" && <span className="toolbar-group">
      {button("smaller", "minus", "Schrift kleiner", () => resize(-0.5))}
      <span className="toolbar-value" title="Schriftgröße in % der Höhe">{String(layer.size_pct).replace(".", ",")}</span>
      {button("bigger", "plus", "Schrift größer", () => resize(0.5))}
    </span>}
    {mediaIds.length > 1 && <span className="toolbar-group" title={media.find((item) => item.id === mediaIds[shown])?.name}>
      {button("previous-medium", "previous", "Vorheriges Medium zeigen", () => show(-1))}
      <span className="toolbar-value" data-toolbar-medium>{shown + 1}/{mediaIds.length}</span>
      {button("next-medium", "next", "Nächstes Medium zeigen", () => show(1))}
    </span>}
    <button type="button" data-toolbar-action="visibility" aria-pressed={hidden} title={hidden ? "Einblenden" : "Ausblenden"}
      aria-label={`Gewählte Ebene ${hidden ? "einblenden" : "ausblenden"}`}
      onClick={() => store.actions.toggleHiddenLayer(layerId)}><Icon name={hidden ? "eyeOff" : "eye"} /></button>
    <button type="button" data-toolbar-action="lock" aria-pressed={locked} title={locked ? "Entsperren" : "Sperren"}
      aria-label={`Gewählte Ebene ${locked ? "entsperren" : "sperren"}`}
      onClick={() => store.actions.toggleLockedLayer(layerId)}><Icon name={locked ? "lock" : "unlock"} /></button>
    <button type="button" data-toolbar-action="motion" title="Bewegung einstellen" onClick={(event) => {
      store.actions.setPanelTab("layer");
      reveal(event.currentTarget, '[data-motion="enter"] input:checked');
    }}><EditorIcon name="motion" /><span>Bewegung</span></button>
    <span className="toolbar-tag" title={layer.name}><span>{layer.name}</span><span>{size}</span></span>
  </div>;
}
