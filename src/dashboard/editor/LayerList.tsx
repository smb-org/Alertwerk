import { useEffect, useMemo, useRef, useState } from "react";
import { clampGeometry, orderLayersForEditor } from "../../editor";
import { COMPOSITION_PRESETS, STARTER_COMPOSITIONS } from "../../composition-presets";
import type { CanvasSize, CompositionLayer, RenderState } from "../../shared/types";
import { EFFECT_CATALOGUE, validateLayerFx } from "../../shared/effects";
import { toast } from "../shell/toast";
import { Icon } from "./AlertOverview";
import { useEditor } from "./hooks";
import { defaultMediaBox } from "./media-box";
import { hasAudibleVideo, prepareLayerCopy } from "./media-selection";
import type { EditorMedia } from "./preview";
import type { EditorStore } from "./store";

interface LayerListProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  onPreviewTypeChange: () => void;
}

const kindLabels: Record<CompositionLayer["type"], string> = {
  video: "Video", image: "Bild", text: "Text", avatar: "Avatar", speaking: "Sprechanzeige", shape: "Form"
};

export function LayerList({ store, media, savedSceneSize, onPreviewTypeChange }: LayerListProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedLayerId = useEditor(store, (snapshot) => snapshot.selectedLayerId);
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const hiddenLayers = useEditor(store, (snapshot) => snapshot.hiddenLayers);
  const lockedLayers = useEditor(store, (snapshot) => snapshot.lockedLayers);
  const listRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const [editingLayer, setEditingLayer] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const ordered = useMemo(() => orderLayersForEditor(doc?.layers ?? []), [doc?.layers]);
  const selected = doc?.layers.find((layer) => layer.id === selectedLayerId) ?? null;

  useEffect(() => {
    const close = (event: PointerEvent): void => {
      const menu = menuRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => { document.removeEventListener("pointerdown", close); };
  }, []);

  useEffect(() => {
    if (!editorOpen || !selectedLayerId) return;
    const row = listRef.current?.querySelector<HTMLElement>(`.layer-row[data-layer-id="${CSS.escape(selectedLayerId)}"]`);
    if (row) requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
  }, [editorOpen, ordered, selectedLayerId]);

  function addLayer(type: CompositionLayer["type"]): void {
    if (!doc) return;
    if (doc.layers.length >= 24) { toast("Maximal 24 Ebenen sind erlaubt.", "error"); return; }
    if ((type === "image" || type === "video") && !media.some((item) => item.kind === type)) {
      toast(type === "image" ? "Lade zuerst ein Bild hoch." : "Lade zuerst ein Video hoch.", "error"); return;
    }
    const suffix = doc.layers.length + 1;
    let id = `layer_${String(suffix)}`;
    while (doc.layers.some((layer) => layer.id === id)) id = `layer_${String(Number(id.slice(6)) + 1)}`;
    const common = { id, name: type === "text" ? "Text" : type === "avatar" ? "Profilbild" : type === "speaking" ? "Sprechanzeige" :
      type === "shape" ? "Form" : type === "video" ? "Video" : "Bild", x: 10, y: 10, w: 40, h: 20,
      z: doc.layers.length, opacity: 1, enter: { type: "none" as const, delay_ms: 0, duration_ms: 0 },
      exit: { type: "none" as const, delay_ms: 0, duration_ms: 0 }, states: ["normal", "neutral"] as RenderState[] };
    let layer: CompositionLayer;
    if (type === "text") layer = { ...common, type, text: "{name}", role: null, font: "Schibsted Grotesk", weight: 700,
      size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null };
    else if (type === "avatar") layer = { ...common, type, shape: "circle", fit: "cover" };
    else if (type === "speaking") layer = { ...common, type, style: "bars", color: "#e9a23b" };
    else if (type === "shape") layer = { ...common, type, shape: "rounded", radius_pct: 8,
      fill: { color: "#17181bf0" }, border: { color: "#e9a23b", width_pct: 0.3 }, glow: null };
    else {
      const item = media.find((entry) => entry.kind === type);
      const box = defaultMediaBox(doc.frame ? { w: doc.frame.w, h: doc.frame.h } : savedSceneSize);
      Object.assign(common, box);
      layer = type === "video" ? { ...common, type, media_id: item?.id ?? 0, audio: !hasAudibleVideo(doc), loop: false, fit: "contain" }
        : { ...common, type, media_id: item?.id ?? 0, fit: "contain" };
    }
    store.actions.mutate((next) => { next.layers.push(layer); });
    store.actions.setSelectedLayer(id);
  }

  function insertPreset(presetId: string): void {
    const preset = COMPOSITION_PRESETS.find((item) => item.id === presetId);
    if (!preset || !doc) return;
    if (preset.kind === "fx") {
      const layer = doc.layers.find((item) => item.id === selectedLayerId);
      if (!layer) { toast("Wähle zuerst eine Textebene oder Form für den Effekt.", "error"); return; }
      if (layer.type !== preset.target) {
        toast(`„${preset.label}“ gilt nur für ${preset.target === "text" ? "Textebenen" : "Formebenen"}.`, "error");
        return;
      }
      const issues = validateLayerFx(preset.fx, layer.type, EFFECT_CATALOGUE);
      if (issues.length) { toast("Dieser Effekt-Baustein ist ungültig.", "error"); return; }
      store.actions.mutate((next) => {
        const target = next.layers.find((item) => item.id === selectedLayerId);
        if (target?.type === "text" || target?.type === "shape") target.fx = structuredClone(preset.fx);
      });
      toast(`${preset.label} auf „${layer.name}“ angewendet.`);
      return;
    }
    if (preset.kind === "animation") {
      const layer = doc.layers.find((item) => item.id === selectedLayerId);
      if (!layer) { toast("Wähle zuerst eine Ebene für das Animations-Preset.", "error"); return; }
      store.actions.mutate((next) => {
        const target = next.layers.find((item) => item.id === selectedLayerId)!;
        target.enter = structuredClone(preset.enter);
        target.exit = structuredClone(preset.exit);
      });
      toast(`${preset.label} auf „${layer.name}“ angewendet.`);
      return;
    }
    if (doc.layers.length >= 24) { toast("Maximal 24 Ebenen sind erlaubt.", "error"); return; }
    const layer = structuredClone(preset.layer);
    layer.id = uniqueLayerId(layer.id, doc.layers);
    layer.z = Math.max(...doc.layers.map((item) => item.z), -1) + 1;
    if (layer.type === "text" && layer.role === "main" && doc.layers.some((item) => item.type === "text" && item.role === "main")) layer.role = null;
    store.actions.mutate((next) => { next.layers.push(layer); });
    store.actions.setSelectedLayer(layer.id, { keepTab: true });
    toast(`${preset.label} eingefügt.`);
  }

  function importStarter(starterId: string): void {
    const starter = STARTER_COMPOSITIONS.find((item) => item.id === starterId);
    if (!starter || !doc) return;
    if (starter.doc.layers.length > 24) { toast("Dieses Beispiel überschreitet die Grenze von 24 Ebenen.", "error"); return; }
    store.actions.mutate((next) => { next.layers = structuredClone(starter.doc.layers); });
    store.actions.setSelectedLayer(starter.doc.layers[0]?.id ?? null, { keepTab: true });
    onPreviewTypeChange();
    store.actions.setPreview({ type: starter.previewType });
    toast(`${starter.label} importiert. Änderungen speichern.`);
  }

  function reorder(sourceId: string, targetId: string): void {
    if (!doc || sourceId === targetId) return;
    store.actions.mutate((next) => {
      const nextOrdered = orderLayersForEditor(next.layers);
      const sourceIndex = nextOrdered.findIndex((layer) => layer.id === sourceId);
      const targetIndex = nextOrdered.findIndex((layer) => layer.id === targetId);
      if (sourceIndex < 0 || targetIndex < 0) return;
      const [moving] = nextOrdered.splice(sourceIndex, 1);
      nextOrdered.splice(targetIndex, 0, moving!);
      nextOrdered.forEach((layer, index) => { layer.z = nextOrdered.length - index - 1; });
    });
  }

  function order(direction: -1 | 1): void {
    if (!selected) return;
    const index = ordered.findIndex((layer) => layer.id === selected.id);
    const target = ordered[index + direction];
    if (target) reorder(selected.id, target.id);
  }

  function duplicate(): void {
    if (!selected || !doc || doc.layers.length >= 24) return;
    const duplicate = prepareLayerCopy(selected);
    let index = doc.layers.length + 1;
    let id = `layer_${String(index)}`;
    while (doc.layers.some((layer) => layer.id === id)) { index += 1; id = `layer_${String(index)}`; }
    duplicate.id = id;
    duplicate.name = `${selected.name} Kopie`;
    duplicate.x += 2;
    duplicate.y += 2;
    duplicate.z = Math.max(...doc.layers.map((layer) => layer.z), -1) + 1;
    store.actions.mutate((next) => { next.layers.push(duplicate); });
    store.actions.setSelectedLayer(id);
  }

  function remove(): void {
    if (!selected) return;
    const nextId = ordered.find((layer) => layer.id !== selected.id)?.id ?? null;
    store.actions.mutate((next) => {
      next.layers = next.layers.filter((item) => item.id !== selected.id);
      next.layers.sort((a, b) => a.z - b.z).forEach((layer, index) => { layer.z = index; });
    });
    store.actions.setSelectedLayer(nextId);
  }

  function rename(layerId: string): void {
    const value = renameValue.trim();
    if (value) store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === layerId);
      if (layer) layer.name = value;
    });
    setEditingLayer(null);
  }

  return <>
    <section className="editor-column layer-column">
      <div className="layer-head"><h3>Ebenen</h3><div className="layer-add-menu"><details ref={menuRef} onToggle={(event) => {
        // Auf dem Telefon scrollt der Editor in sich: Das geöffnete Menü soll ganz im Bild stehen.
        if (event.currentTarget.open) event.currentTarget.querySelector(".layer-menu-popover")?.scrollIntoView({ block: "nearest" });
      }} onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}>
        <summary>+ Ebene</summary><div className="layer-menu-popover"><h4>Ebenen</h4>
          {(["video", "image", "text", "avatar", "speaking", "shape"] as const).map((type) => <button type="button"
            key={type} data-add-layer={type} disabled={(type === "video" || type === "image") && !media.some((item) => item.kind === type)}
            title={(type === "video" || type === "image") && !media.some((item) => item.kind === type) ? "Zuerst ein passendes Medium hochladen." : ""}
            onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); addLayer(type); }}>
            {type === "video" ? "Video hinzufügen" : type === "image" ? "Bild hinzufügen" : type === "text" ? "Text hinzufügen" :
              type === "avatar" ? "Avatar hinzufügen" : type === "speaking" ? "Sprechanzeige hinzufügen" : "Form hinzufügen"}
          </button>)}
          <h4>Bausteine</h4><select data-editor-preset defaultValue=""><option value="">Baustein wählen</option>
            {[...new Set(COMPOSITION_PRESETS.map((preset) => preset.group))].map((group) => <optgroup label={group} key={group}>
              {COMPOSITION_PRESETS.filter((preset) => preset.group === group).map((preset) => <option value={preset.id} key={preset.id}
                disabled={preset.kind === "fx" && selected?.type !== preset.target}
                title={preset.kind === "fx" && selected?.type !== preset.target
                  ? preset.target === "text" ? "Nur für Textebenen geeignet." : "Nur für Formebenen geeignet." : undefined}>{preset.label}</option>)}
            </optgroup>)}
          </select><div className="menu-row"><button type="button" data-preset-insert onClick={(event) => {
            const root = event.currentTarget.closest(".layer-menu-popover");
            event.currentTarget.closest("details")?.removeAttribute("open");
            insertPreset((root?.querySelector("[data-editor-preset]") as HTMLSelectElement | null)?.value ?? "");
          }}>Einfügen</button></div>
          <p className="layer-menu-help" data-preset-help>Effektbausteine gelten nur für passende Text- oder Formebenen.</p>
          <h4>Beispiele</h4><select data-starter-composition defaultValue=""><option value="">Beispiel wählen</option>
            {STARTER_COMPOSITIONS.map((starter) => <option value={starter.id} key={starter.id}>{starter.label}</option>)}
          </select><div className="menu-row"><button type="button" data-starter-import onClick={(event) => {
            const root = event.currentTarget.closest(".layer-menu-popover");
            event.currentTarget.closest("details")?.removeAttribute("open");
            importStarter((root?.querySelector("[data-starter-composition]") as HTMLSelectElement | null)?.value ?? "");
          }}>Importieren</button></div>
        </div>
      </details></div></div>
      <div className="editor-column-scroll" data-layer-list aria-label="Ebenenliste" ref={listRef}>
        {!doc?.layers.length && <p className="muted">Ebene hinzufügen, um zu beginnen.</p>}
        {ordered.map((layer) => {
          const detail = layer.type === "text" ? ` · „${layer.text}“` : layer.type === "speaking" ? ` · ${{ bars: "Balken", pulse: "Punkt · Puls", ring: "Ring" }[layer.style]}` :
            layer.type === "avatar" ? ` · ${{ square: "Quadrat", circle: "Kreis", rounded: "Abgerundet" }[layer.shape]}` :
              layer.type === "shape" ? ` · ${layer.fill && "gradient" in layer.fill ? "Verlauf" : "Fläche"}` : "";
          const hidden = hiddenLayers.has(layer.id);
          const locked = lockedLayers.has(layer.id);
          return <div className={`layer-row${selectedLayerId === layer.id ? " is-selected" : ""}`} data-layer-id={layer.id} key={layer.id}
            onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
              event.preventDefault(); const source = event.dataTransfer?.getData("text/plain"); if (source) reorder(source, layer.id);
            }}>
            <span className="layer-drag-handle" data-layer-drag-handle={layer.id} draggable role="img" aria-label={`${layer.name} verschieben`}
              onDragStart={(event) => { event.dataTransfer.setData("text/plain", layer.id); event.dataTransfer.effectAllowed = "move"; }}>
              {String(layer.z).padStart(2, "0")}
            </span>
            <span className="layer-type-icon" title={kindLabels[layer.type]} aria-hidden="true">
              {layer.type === "text" ? "T" : layer.type === "shape" ? "◇" : layer.type === "avatar" ? "◉" : layer.type === "speaking" ? "≋" : layer.type === "image" ? "▧" : "▶"}
            </span>
            {editingLayer === layer.id ? <input aria-label={`${layer.name} umbenennen`} value={renameValue} autoFocus
              onChange={(event) => setRenameValue(event.currentTarget.value)} onBlur={() => rename(layer.id)}
              onKeyDown={(event) => { if (event.key === "Enter") rename(layer.id); if (event.key === "Escape") setEditingLayer(null); }} /> :
              <button type="button" className="layer-select" data-layer-action="select" data-layer-action-id={layer.id}
                data-kind={`${kindLabels[layer.type]}${detail}`} title={`${layer.name} · ${kindLabels[layer.type]}${detail}`}
                aria-label={`${layer.name}, ${kindLabels[layer.type]}${detail}`} aria-pressed={selectedLayerId === layer.id}
                onClick={() => store.actions.setSelectedLayer(layer.id)} onDoubleClick={() => { setRenameValue(layer.name); setEditingLayer(layer.id); }}
                onKeyDown={(event) => {
                  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
                  if (locked) return;
                  const step = event.shiftKey ? 5 : 0.5;
                  store.actions.mutate((next) => {
                    const target = next.layers.find((item) => item.id === layer.id);
                    if (!target) return;
                    if (event.key === "ArrowLeft") target.x -= step;
                    else if (event.key === "ArrowRight") target.x += step;
                    else if (event.key === "ArrowUp") target.y -= step;
                    else target.y += step;
                    Object.assign(target, clampGeometry(target));
                  });
                  event.preventDefault();
                }}>{layer.name}</button>}
            <button type="button" data-layer-action="visibility" data-layer-action-id={layer.id}
              aria-label={`${layer.name} ${hidden ? "anzeigen" : "ausblenden"}`} title={`${layer.name} ${hidden ? "anzeigen" : "ausblenden"}`}
              aria-pressed={!hidden} onClick={() => store.actions.toggleHiddenLayer(layer.id)}><Icon name={hidden ? "eyeOff" : "eye"} /></button>
            <button type="button" data-layer-action="lock" data-layer-action-id={layer.id}
              aria-label={`${layer.name} ${locked ? "entsperren" : "sperren"}`} title={`${layer.name} ${locked ? "entsperren" : "sperren"}`}
              aria-pressed={locked} onClick={() => store.actions.toggleLockedLayer(layer.id)}><Icon name={locked ? "lock" : "unlock"} /></button>
          </div>;
        })}
      </div>
      <div className="layer-action-toolbar" data-layer-actions data-layer-id={selected?.id} role={selected ? "toolbar" : undefined}
        aria-label={selected ? `${selected.name} Aktionen` : undefined} hidden={!selected}>
        {selected && <>
          <button type="button" data-layer-action="up" data-layer-action-id={selected.id} disabled={ordered[0]?.id === selected.id}
            aria-label={`${selected.name} nach oben`} title={`${selected.name} nach oben`} onClick={() => order(-1)}><Icon name="up" /></button>
          <button type="button" data-layer-action="down" data-layer-action-id={selected.id} disabled={ordered.at(-1)?.id === selected.id}
            aria-label={`${selected.name} nach unten`} title={`${selected.name} nach unten`} onClick={() => order(1)}><Icon name="down" /></button>
          <button type="button" data-layer-action="duplicate" data-layer-action-id={selected.id} aria-label={`${selected.name} duplizieren`}
            title={`${selected.name} duplizieren`} onClick={duplicate}><Icon name="duplicate" /></button>
          <button type="button" data-layer-action="remove" data-layer-action-id={selected.id} aria-label={`${selected.name} löschen`}
            title={`${selected.name} löschen`} onClick={remove}><Icon name="remove" /></button>
        </>}
      </div>
    </section>
  </>;
}

function uniqueLayerId(name: string, layers: readonly CompositionLayer[]): string {
  const stem = name.replace(/[^a-z0-9_]/giu, "").slice(0, 8) || "layer";
  let suffix = 1;
  let id = `${stem}_${String(suffix)}`;
  while (layers.some((layer) => layer.id === id)) { suffix += 1; id = `${stem.slice(0, Math.max(1, 11 - String(suffix).length))}_${String(suffix)}`; }
  return id;
}
