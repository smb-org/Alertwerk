import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { orderLayersForEditor } from "../../editor";
import { EditorIcon } from "./EditorIcon";
import { addsToSelection, affectedLayers, arrowStep, moveLayers, reorderLayer, selectLayer } from "./layer-actions";
import { groupNumbers } from "./layer-groups";
import { COMPOSITION_PRESETS, STARTER_COMPOSITIONS } from "../../composition-presets";
import type { CanvasSize, CompositionLayer, RenderState } from "../../shared/types";
import { EFFECT_CATALOGUE, validateLayerFx } from "../../shared/effects";
import { toast } from "../shell/toast";
import { Icon } from "./AlertOverview";
import { useEditor } from "./hooks";
import { defaultMediaBox } from "./media-box";
import { hasAudibleVideo } from "./media-selection";
import type { EditorMedia } from "./preview";
import type { EditorStore } from "./store";
import { changeMediaLayers } from "./voice-setting";
import { closeDetailsOnEscape } from "../shell/close-details";

interface LayerListProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  onPreviewTypeChange: () => void;
}

const kindLabels: Record<CompositionLayer["type"], string> = {
  video: "Video", image: "Bild", text: "Text", avatar: "Avatar", speaking: "Sprechanzeige", shape: "Form"
};

const INSERT = [["text", "Text"], ["image", "Bild"], ["video", "Video"], ["avatar", "Avatar"], ["shape", "Form"], ["speaking", "Stimme"]] as const;

export function LayerList({ store, media, savedSceneSize, onPreviewTypeChange }: LayerListProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedLayerId = useEditor(store, (snapshot) => snapshot.selectedLayerId);
  const selectedLayerIds = useEditor(store, (snapshot) => snapshot.selectedLayerIds);
  const openCount = useEditor(store, (snapshot) => snapshot.openCount);
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const hiddenLayers = useEditor(store, (snapshot) => snapshot.hiddenLayers);
  const lockedLayers = useEditor(store, (snapshot) => snapshot.lockedLayers);
  const listRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const [editingLayer, setEditingLayer] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  /** Every click adds a layer or takes it out: the way without a keyboard. On for the alert with this `openCount`. */
  const [severalFor, setSeveralFor] = useState<number | null>(null);
  const picksSeveral = severalFor === openCount;
  const ordered = useMemo(() => orderLayersForEditor(doc?.layers ?? []), [doc?.layers]);
  // Every keystroke clones the document; only another order is a reason to scroll again.
  const orderKey = ordered.map((layer) => layer.id).join(" ");
  const groups = useMemo(() => doc ? groupNumbers(doc) : new Map<string, number>(), [doc]);
  // The layer chosen last is the one to bring into view.
  const shownLayerId = selectedLayerIds.at(-1);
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
    if (!editorOpen || !shownLayerId) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`.layer-row[data-layer-id="${CSS.escape(shownLayerId)}"]`);
    // Only the list scrolls; `scrollIntoView` would take the page with it.
    if (list && row) requestAnimationFrame(() => {
      const outer = list.getBoundingClientRect();
      const inner = row.getBoundingClientRect();
      list.scrollTop += Math.min(0, inner.top - outer.top) + Math.max(0, inner.bottom - outer.bottom);
    });
  }, [editorOpen, orderKey, shownLayerId]);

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
    store.actions.mutate((next) => changeMediaLayers(next, () => { next.layers.push(layer); }));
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
    store.actions.mutate((next) => changeMediaLayers(next, () => { next.layers.push(layer); }));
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

  function order(direction: -1 | 1): void {
    if (!selected) return;
    const index = ordered.findIndex((layer) => layer.id === selected.id);
    const target = ordered[index + direction];
    if (target) reorderLayer(store, selected.id, target.id);
  }

  function choose(event: ReactMouseEvent, layer: CompositionLayer): void {
    // `detail` is 0 for a click by keyboard, which has no double click for the single layer of a group.
    const byKeyboard = event.detail === 0 && layer.group !== undefined;
    selectLayer(store, layer.id, picksSeveral || addsToSelection(event) ? "toggle" : byKeyboard ? "switch" : "pick");
  }

  /** The second click goes into the group; at a layer that is chosen alone it renames. */
  function onDoubleClick(event: ReactMouseEvent, layer: CompositionLayer): void {
    if (picksSeveral || addsToSelection(event)) return;
    if (selectedLayerId !== layer.id) { selectLayer(store, layer.id, "single"); return; }
    setRenameValue(layer.name);
    setEditingLayer(layer.id);
  }

  function onRowKeyDown(event: ReactKeyboardEvent, layer: CompositionLayer): void {
    if ((event.key === "Enter" || event.key === " ") && addsToSelection(event)) {
      event.preventDefault();
      if (!event.repeat) selectLayer(store, layer.id, "toggle");
      return;
    }
    const step = arrowStep(event);
    if (!step) return;
    event.preventDefault();
    moveLayers(store, affectedLayers(store, layer.id), step);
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
      <div className="layer-head">
        <div className="layer-insert" role="group" aria-label="Ebene hinzufügen">
          {INSERT.map(([type, label]) => {
            const missing = (type === "video" || type === "image") && !media.some((item) => item.kind === type);
            return <button type="button" key={type} data-add-layer={type} disabled={missing}
              aria-label={`${kindLabels[type]} hinzufügen`} title={missing ? "Zuerst ein passendes Medium hochladen." : `${kindLabels[type]} hinzufügen`}
              onClick={() => addLayer(type)}><EditorIcon name={type} /><span>{label}</span></button>;
          })}
        </div>
        {/* Steht nach den Einfüge-Knöpfen: Bei offenem Menü führt Tab von hier nur noch hinein. */}
        <div className="layer-add-menu"><details ref={menuRef} onToggle={(event) => {
        // Auf dem Telefon scrollt der Editor in sich: Das geöffnete Menü soll ganz im Bild stehen.
        if (event.currentTarget.open) event.currentTarget.querySelector(".layer-menu-popover")?.scrollIntoView({ block: "nearest" });
      }} onKeyDown={closeDetailsOnEscape}>
        <summary className="float-trigger"><EditorIcon name="blocks" /><span>Bausteine</span></summary><div className="layer-menu-popover float float-menu">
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
      </details></div>
      </div>
      <div className="layer-title"><h3>Ebenen</h3>
        <button type="button" data-pick-several aria-pressed={picksSeveral} aria-label="Mehrere wählen"
          title="Mehrere wählen (oder Umschalt-Klick)" onClick={() => setSeveralFor(picksSeveral ? null : openCount)}><EditorIcon name="several" /></button>
        {(["up", "down"] as const).map((direction) => {
          const label = `${selected?.name ?? "Ebene"} nach ${direction === "up" ? "oben" : "unten"}`;
          return <button type="button" key={direction} data-layer-action={direction} data-layer-action-id={selected?.id}
            disabled={!selected || (direction === "up" ? ordered[0]?.id : ordered.at(-1)?.id) === selected.id}
            aria-label={label} title={label} onClick={() => order(direction === "up" ? -1 : 1)}><Icon name={direction} /></button>;
        })}
      </div>
      <div className="editor-column-scroll" data-layer-list aria-label="Ebenenliste" ref={listRef}>
        {!doc?.layers.length && <p className="muted">Ebene hinzufügen, um zu beginnen.</p>}
        {ordered.map((layer) => {
          const detail = layer.type === "text" ? ` · „${layer.text}“` : layer.type === "speaking" ? ` · ${{ bars: "Balken", pulse: "Punkt · Puls", ring: "Ring" }[layer.style]}` :
            layer.type === "avatar" ? ` · ${{ square: "Quadrat", circle: "Kreis", rounded: "Abgerundet" }[layer.shape]}` :
              layer.type === "shape" ? ` · ${layer.fill && "gradient" in layer.fill ? "Verlauf" : "Fläche"}` : "";
          // Die zweite Zeile steht nur da, wenn sie mehr sagt als der Name.
          const plain = layer.name === kindLabels[layer.type] ? detail.replace(" · ", "") : `${kindLabels[layer.type]}${detail}`;
          const group = layer.group === undefined ? "" : `Gruppe ${String(groups.get(layer.group))}`;
          const second = [group, plain].filter(Boolean).join(" · ");
          const isSelected = selectedLayerIds.includes(layer.id);
          const hidden = hiddenLayers.has(layer.id);
          const locked = lockedLayers.has(layer.id);
          return <div className={`layer-row${isSelected ? " is-selected" : ""}`} data-layer-id={layer.id} data-group={layer.group} key={layer.id}
            onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
              event.preventDefault(); const source = event.dataTransfer?.getData("text/plain"); if (source) reorderLayer(store, source, layer.id);
            }}>
            <span className="layer-drag-handle layer-type-icon" data-layer-drag-handle={layer.id} draggable role="img"
              aria-label={`${layer.name} verschieben`} title={kindLabels[layer.type]}
              onDragStart={(event) => { event.dataTransfer.setData("text/plain", layer.id); event.dataTransfer.effectAllowed = "move"; }}>
              <EditorIcon name={layer.type} />
            </span>
            {editingLayer === layer.id ? <input aria-label={`${layer.name} umbenennen`} value={renameValue} autoFocus
              onChange={(event) => setRenameValue(event.currentTarget.value)} onBlur={() => rename(layer.id)}
              onKeyDown={(event) => { if (event.key === "Enter") rename(layer.id); if (event.key === "Escape") setEditingLayer(null); }} /> :
              <button type="button" className="layer-select" data-layer-action="select" data-layer-action-id={layer.id}
                data-kind={`${kindLabels[layer.type]}${detail}`} data-second={second || undefined} title={`${layer.name} · ${kindLabels[layer.type]}${detail}${group && ` · ${group}, Doppelklick oder zweimal Eingabe wählt nur diese Ebene`}`}
                aria-label={`${layer.name}, ${kindLabels[layer.type]}${detail}${group && `, ${group}`}`} aria-pressed={isSelected}
                data-z={selectedLayerId === layer.id ? String(layer.z).padStart(2, "0") : undefined}
                onClick={(event) => choose(event, layer)} onDoubleClick={(event) => onDoubleClick(event, layer)}
                onKeyDown={(event) => onRowKeyDown(event, layer)}
                onKeyUp={(event) => { if (event.key === " " && addsToSelection(event)) event.preventDefault(); }}>{layer.name}</button>}
            <button type="button" data-layer-action="visibility" data-layer-action-id={layer.id}
              aria-label={`${layer.name} ${hidden ? "anzeigen" : "ausblenden"}`} title={`${layer.name} ${hidden ? "anzeigen" : "ausblenden"}`}
              aria-pressed={!hidden} onClick={() => store.actions.toggleHiddenLayer(layer.id)}><Icon name={hidden ? "eyeOff" : "eye"} /></button>
            <button type="button" data-layer-action="lock" data-layer-action-id={layer.id}
              aria-label={`${layer.name} ${locked ? "entsperren" : "sperren"}`} title={`${layer.name} ${locked ? "entsperren" : "sperren"}`}
              aria-pressed={locked} onClick={() => store.actions.toggleLockedLayer(layer.id)}><Icon name={locked ? "lock" : "unlock"} /></button>
          </div>;
        })}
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
