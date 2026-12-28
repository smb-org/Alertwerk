import { useEffect, useId, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { CanvasSize, RenderState } from "../../shared/types";
import { validateComposition } from "../../shared/compose";
import { defaultLayerFx } from "../../shared/effects";
import type { ShapeFx, TextFx } from "../../shared/effects";
import { GOOGLE_TTS_VOICES } from "../../shared/voice";
import { isVideoLayer } from "../../shared/voice-parts";
import { useEditor } from "./hooks";
import { Icon } from "./AlertOverview";
import { EditorIcon } from "./EditorIcon";
import { duplicateLayers, removeLayers } from "./layer-actions";
import { MotionTiles } from "./MotionTiles";
import { NAMELESS_HINT, type EditorMedia } from "./preview";
import type { EditorStore, PanelTab, RevealTarget } from "./store";
import { deleteKeys } from "../platform";
import { useTabStrip } from "../shell/tab-strip";
import { AlertSettings } from "./AlertSettings";
import { EDGE_TEXTS, layerEdgeState, setLayerAnchor, VIDEO_EDGE_HINT, VOICE_END_HINT, type LayerEdge } from "./layer-order";
import { insertAtCursor, PlaceholderChips } from "./placeholder-chips";
import { MediaChecklist } from "./MediaChecklist";
import { SelectionPanel } from "./SelectionPanel";
import { PropertyInput } from "./PropertyInput";
import { FALLBACK_TEXT_LABEL, mainTextHint, videoStartPart } from "./voice-setting";

interface InspectorProps {
  usedBy?: readonly { name: string }[];
  store: EditorStore;
  media: readonly EditorMedia[];
  voices?: readonly string[];
  savedSceneSize: CanvasSize;
  channelId?: string;
  onOpenMedia?: () => void;
  mediaStatus?: "ready" | "loading" | "error";
}

const VALUE_COLORS = ["#e9a23b", "#ece9e2"];
const VALUE_COLOR_HINT = "Gilt für alles, was Platzhalter einsetzen. Nachricht und KI-Text behalten die Schriftfarbe.";

function effectIssueCopy(issue: { path: string; code: string }): string {
  if (issue.code === "unsupported") return "Dieser Effekt ist für diese Ebene nicht verfügbar.";
  const field = issue.path.split(".").at(-1);
  const label = field === "period_ms" ? "Tempo" : field === "duration_ms" ? "Dauer" :
    field === "amplitude_em" ? "Wellenhöhe" : field === "count" ? "Anzahl" :
      field === "direction" ? "Richtung" : field?.startsWith("color") ? "Farbe" : "Einstellung";
  return `Bitte ${label} des Effekts prüfen.`;
}

const PANEL_TABS: readonly (readonly [PanelTab, string])[] = [["layer", "Ebene"], ["alert", "Alert"]];

/** Fields a way leads to, the first usable one counts: a setting may be hidden or disabled right now. */
const REVEAL_FIELDS: Record<RevealTarget, readonly string[]> = {
  "main-text": ["text"],
  voice: ["tts.enabled"],
  announcement: ["tts.order.announcement", "tts.enabled"],
  message: ["tts.order.message", "tts.read_user_text", "tts.enabled"]
};

/** Scrolls only `scroller`: the heading to its top, but the field always into view. */
function scrollToField(scroller: HTMLElement, field: HTMLElement, heading: HTMLElement | null): void {
  const top = scroller.getBoundingClientRect().top;
  if (heading) scroller.scrollTop += heading.getBoundingClientRect().top - top - 4;
  const label = (field.closest("label") ?? field).getBoundingClientRect();
  if (label.bottom > top + scroller.clientHeight - 8) scroller.scrollTop += label.bottom - top - scroller.clientHeight + 8;
  else if (label.top < top + 8) scroller.scrollTop += label.top - top - 8;
}

export function Inspector({ store, media, voices = GOOGLE_TTS_VOICES, savedSceneSize, channelId = "", onOpenMedia, mediaStatus, usedBy }: InspectorProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedLayerId = useEditor(store, (snapshot) => snapshot.selectedLayerId);
  const hasSeveral = useEditor(store, (snapshot) => snapshot.selectedLayerIds.length > 1);
  const previewType = useEditor(store, (snapshot) => snapshot.preview.type);
  const panelTab = useEditor(store, (snapshot) => snapshot.panelTab);
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const rootRef = useRef<HTMLElement>(null);
  const ids = useId();
  const openCount = useEditor(store, (snapshot) => snapshot.openCount);
  const tabStrip = useTabStrip(panelTab);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Both panels share one scroll area, so each tab's position is kept here and put back after the change.
  const scrollTops = useRef<Record<PanelTab, number>>({ layer: 0, alert: 0 });
  const shownTab = useRef(panelTab);
  const shownAlert = useRef(openCount);
  useLayoutEffect(() => {
    if (shownAlert.current !== openCount) {
      shownAlert.current = openCount;
      scrollTops.current = { layer: 0, alert: 0 };
    }
    shownTab.current = panelTab;
    if (scrollRef.current) scrollRef.current.scrollTop = scrollTops.current[panelTab];
  }, [panelTab, editorOpen, openCount]);
  // Beim Öffnen rückt AlertsSection ein angeschnittenes Feld ganz ins Bild (Elterneffekt, läuft nach dem obigen).
  // Diese Verschiebung stammt nicht vom Nutzer und gehört nicht in die gemerkte Stelle des Reiters.
  const nudged = useRef<number | null>(null);
  useEffect(() => {
    const top = scrollRef.current?.scrollTop ?? 0;
    nudged.current = top === scrollTops.current[shownTab.current] ? null : top;
  }, [editorOpen, openCount]);
  const reveal = useEditor(store, (snapshot) => snapshot.reveal);
  const followed = useRef(reveal);
  useEffect(() => {
    if (followed.current === reveal) return;
    followed.current = reveal;
    const [root, scroller] = [rootRef.current, scrollRef.current];
    if (!reveal || !root || !scroller) return;
    const field = REVEAL_FIELDS[reveal.target]
      .map((name) => root.querySelector<HTMLElement>(`[data-property="${name}"]`))
      .find((item) => item && !item.matches(":disabled"));
    if (!field) return;
    // On narrow screens the panel lies below the timeline.
    root.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    scrollToField(scroller, field, reveal.target === "main-text" ? null : root.querySelector<HTMLElement>("[data-voice-title]"));
    field.focus({ preventScroll: true });
    if (field instanceof HTMLTextAreaElement) field.setSelectionRange(field.value.length, field.value.length);
  }, [reveal]);
  const selected = doc?.layers.find((layer) => layer.id === selectedLayerId) ?? null;
  const selectedFx = selected && (selected.type === "text" || selected.type === "shape") ? selected.fx : undefined;
  const effectChoices: readonly (readonly [string, string])[] = selected?.type === "text"
    ? [["none", "Kein Effekt"], ["shiny", "Glanz"], ["split", "Buchstaben einblenden"],
      ["decrypt", "Entschlüsseln"], ["wave", "Welle"]]
    : selected?.type === "shape" ? [["none", "Kein Effekt"], ["aurora", "Polarlicht"], ["particles", "Partikel"]]
      : [["none", "Kein Effekt"]];
  function update(key: string, value: unknown, history: "push" | "debounced" = "push"): void {
    if (!selected) return;
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === selectedLayerId);
      if (key.startsWith("state-") && layer) {
        const state = key.slice(6) as RenderState;
        layer.states = layer.states.filter((item) => item !== state);
        if (value === true) layer.states.push(state);
      } else if (key === "role-main" && layer?.type === "text") layer.role = value ? "main" : null;
      else if (layer && key === "shape" && layer.type === "shape") {
        layer.shape = String(value) as typeof layer.shape;
        if (layer.shape === "rounded") layer.radius_pct ??= 8;
        else delete layer.radius_pct;
      } else if (layer && key === "fill.mode" && layer.type === "shape") {
        layer.fill = value === "none" ? null : value === "color" ? { color: "#17181bf0" } :
          { gradient: { from: "#17181bf0", to: "#e9a23b", angle: 150 } };
      } else if (layer && key === "border.enabled" && layer.type === "shape") {
        layer.border = value ? { color: "#e9a23b", width_pct: 0.3 } : null;
      } else if (layer && key.startsWith("border.") && layer.type === "shape") {
        layer.border ??= { color: "#e9a23b", width_pct: 0.3 };
        assign(layer.border, key.slice(7), value);
      } else if (layer && key === "glow.enabled" && layer.type === "shape") {
        layer.glow = value ? { color: "#e9a23b66", blur_pct: 2, spread_pct: 0.5 } : null;
      } else if (layer && key.startsWith("glow.") && layer.type === "shape") {
        layer.glow ??= { color: "#e9a23b66", blur_pct: 2, spread_pct: 0.5 };
        assign(layer.glow, key.slice(5), value);
      } else if (layer && key === "ring.enabled" && layer.type === "avatar") {
        layer.ring = value ? { color: "#e9a23b", width_pct: 0.6 } : null;
      } else if (layer && key.startsWith("ring.") && layer.type === "avatar") {
        layer.ring ??= { color: "#e9a23b", width_pct: 0.6 };
        assign(layer.ring, key.slice(5), value);
      } else if (key === "value_color.enabled" && layer?.type === "text") {
        // Nie gleich die Schriftfarbe, sonst bliebe das Einschalten ohne sichtbare Wirkung.
        if (value) layer.value_color = VALUE_COLORS.find((color) => !layer.color.toLowerCase().startsWith(color))!;
        else delete layer.value_color;
      } else if (layer && key === "stroke.enabled" && layer.type === "text") {
        layer.stroke = value ? { color: "#17181b", width_pct: 0.2 } : null;
      } else if (layer && key.startsWith("stroke.") && layer.type === "text") {
        layer.stroke ??= { color: "#17181b", width_pct: 0.2 };
        assign(layer.stroke, key.slice(7), value);
      } else if (layer && key === "shadow.enabled" && layer.type === "text") {
        layer.shadow = value ? { color: "#17181bcc", blur_pct: 1.2, dx_pct: 0, dy_pct: 0.2 } : null;
      } else if (layer && key.startsWith("shadow.") && layer.type === "text") {
        layer.shadow ??= { color: "#17181bcc", blur_pct: 1.2, dx_pct: 0, dy_pct: 0.2 };
        assign(layer.shadow, key.slice(7), value);
      } else if (layer && key === "bg.enabled" && layer.type === "text") {
        layer.bg = value ? { color: "#17181bdc", radius_pct: 1.2, pad_pct: 1 } : null;
      } else if (layer && key.startsWith("bg.") && layer.type === "text") {
        layer.bg ??= { color: "#17181bdc", radius_pct: 1.2, pad_pct: 1 };
        assign(layer.bg, key.slice(3), value);
      } else if (layer) {
        const numeric = ["x", "y", "w", "h", "z", "opacity", "size_pct", "weight", "max_lines", "media_id", "radius_pct",
          "fill.gradient.angle", "enter.delay_ms", "enter.duration_ms", "exit.delay_ms", "exit.duration_ms"].includes(key);
        const nextValue = numeric ? Number(value) : value;
        if (key.startsWith("enter.") || key.startsWith("exit.")) {
          const [section, field] = key.split(".");
          assign(layer[section as "enter" | "exit"], field!, nextValue);
          if (field === "type" && nextValue === "slide") layer[section as "enter" | "exit"].from ??= "left";
        } else if (key.startsWith("fill.gradient.")) {
          if (layer.type === "shape") {
            const gradient = layer.fill && "gradient" in layer.fill ? { ...layer.fill.gradient } : { from: "#17181bf0", to: "#e9a23b", angle: 150 };
            assign(gradient, key.slice("fill.gradient.".length), nextValue);
            layer.fill = { gradient };
          }
        } else if (key === "fill.color" && layer.type === "shape") layer.fill = { color: String(value) };
        else assign(layer, key, nextValue);
        if (layer.type === "shape") {
          if (layer.shape === "rounded") layer.radius_pct ??= 8;
          else delete layer.radius_pct;
        }
      }
    }, history);
  }

  function updateAnchor(edge: LayerEdge, value: string): void {
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === selectedLayerId);
      if (layer) setLayerAnchor(next, layer, edge, value !== "");
    });
  }

  function updateFxType(value: string): void {
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === selectedLayerId);
      if (!layer || (layer.type !== "text" && layer.type !== "shape")) return;
      if (value === "none") { delete layer.fx; return; }
      if (layer.type === "text" && ["shiny", "split", "decrypt", "wave"].includes(value)) {
        layer.fx = defaultLayerFx("text", value as TextFx["type"]);
      } else if (layer.type === "shape" && ["aurora", "particles"].includes(value)) {
        layer.fx = defaultLayerFx("shape", value as ShapeFx["type"]);
      }
    });
  }

  function updateFxParameter(key: string, value: unknown): void {
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === selectedLayerId);
      if (!layer || (layer.type !== "text" && layer.type !== "shape") || !layer.fx) return;
      const numeric = ["period_ms", "duration_ms", "amplitude_em", "count"].includes(key);
      (layer.fx as unknown as Record<string, unknown>)[key] = numeric ? Number(value) : value;
    });
  }

  const effectValidationIssue = doc ? validateComposition(doc).errors.find((issue) => issue.path.includes(".fx")) : undefined;

  function updateTextLayer(id: string, value: string): void {
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === id);
      if (layer?.type === "text") layer.text = value;
    }, "debounced");
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, tab: PanelTab): void {
    const index = PANEL_TABS.findIndex(([name]) => name === tab);
    const target = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 :
      event.key === "Home" ? 0 : event.key === "End" ? PANEL_TABS.length - 1 : null;
    if (target === null) return;
    event.preventDefault();
    const next = PANEL_TABS[(target + PANEL_TABS.length) % PANEL_TABS.length]![0];
    rootRef.current?.querySelector<HTMLButtonElement>(`[data-editor-tab="${next}"]`)?.focus();
    store.actions.setPanelTab(next);
  }

  const tabId = (tab: PanelTab): string => `${ids}-tab-${tab}`;
  const panelId = (tab: PanelTab): string => `${ids}-panel-${tab}`;
  const orderHintId = `${ids}-order-help`;
  const mainHintId = `${ids}-main-help`;
  const namelessHintId = `${ids}-nameless-help`;
  const valueColorHintId = `${ids}-value-color-help`;
  const openVoice = (target: RevealTarget) => <button type="button" className="btn-small" aria-label="Sprachausgabe öffnen"
    onClick={(event) => { event.currentTarget.focus(); store.actions.reveal(target); }}>Öffnen</button>;

  const mediaLayer = selected?.type === "image" || selected?.type === "video";
  const orderField = (edge: LayerEdge, value: "after_voice" | "with_voice") => {
    if (!doc || !selected) return null;
    const { anchored, label, locked } = layerEdgeState(doc, selected, edge);
    const texts = EDGE_TEXTS[edge];
    return <PropertyInput label={texts.side} name={edge} value={anchored ? value : ""} describedBy={orderHintId}
      options={[["", texts.free], [value, anchored ? label : texts.anchored]]}
      disabled={locked === "video"} disabledOptions={locked === "other" ? [value] : undefined}
      onCommit={(next) => updateAnchor(edge, String(next))} />;
  };
  const orderHint = [selected && isVideoLayer(selected) ? VIDEO_EDGE_HINT : doc?.tts.enabled ? VOICE_END_HINT : "",
    doc?.tts.enabled ? "" : "Die Sprachausgabe ist aus, die Einstellung wirkt erst mit ihr."].filter(Boolean).join(" ");
  const order = selected && selected.type !== "speaking" && <div data-layer-order>
    <h4 className="property-group-title">Ablauf</h4>
    <div className="property-order-grid">
      {orderField("start", "after_voice")}
      {orderField("end", "with_voice")}
    </div>
    <div className="property-hint-row">
      <p className="spoken-text-help property-order-help" id={orderHintId} data-order-hint>{orderHint}</p>
      {doc && isVideoLayer(selected) && openVoice(videoStartPart(doc))}
    </div>
  </div>;

  return <section ref={rootRef} className="editor-column editor-properties"
    {...(selected && (selected.type === "image" || selected.type === "video") ? { "data-has-checklist": "" } : {})}>
    <div className="editor-properties-tabs" role="tablist" aria-label="Eigenschaften" ref={tabStrip}>
      {PANEL_TABS.map(([tab, label]) => <button type="button" role="tab" key={tab} id={tabId(tab)} data-editor-tab={tab}
        aria-selected={panelTab === tab} aria-controls={panelId(tab)} tabIndex={panelTab === tab ? 0 : -1}
        onClick={(event) => {
          // Not every browser focuses a clicked button; the focus moving away is what commits an open field.
          event.currentTarget.focus();
          store.actions.setPanelTab(tab);
        }}
        onKeyDown={(event) => onTabKeyDown(event, tab)}>{label}</button>)}
    </div>
    <div className="editor-column-scroll" data-properties ref={scrollRef}
      onScroll={(event) => {
        const top = event.currentTarget.scrollTop;
        if (top === nudged.current) return;
        nudged.current = null;
        scrollTops.current[shownTab.current] = top;
      }}>
      <div className="editor-properties-panel" data-editor-panel="layer" role="tabpanel" id={panelId("layer")} hidden={panelTab !== "layer"}
        {...(selected ? { "aria-label": selected.name } : { "aria-labelledby": tabId("layer"), tabIndex: 0 })}>
      {hasSeveral && <SelectionPanel store={store} />}
      {doc && !selected && !hasSeveral && <p className="muted">Keine Ebene gewählt. Links eine Ebene auswählen oder hinzufügen.</p>}
      {selected && <>
        <div className="layer-inspector-head">
          <span className="layer-inspector-icon" aria-hidden="true"><EditorIcon name={selected.type} /></span>
        <PropertyInput label="Ebenenname" name="name" value={selected.name} onCommit={(value) => update("name", value)} />
          <button type="button" data-layer-action="duplicate" data-layer-action-id={selected.id} aria-label={`${selected.name} duplizieren`}
            title={`${selected.name} duplizieren`} onClick={() => duplicateLayers(store, [selected.id])}><Icon name="duplicate" /></button>
          <button type="button" data-layer-action="remove" data-layer-action-id={selected.id} aria-label={`${selected.name} löschen`}
            title={`${selected.name} löschen (Entf)`} aria-keyshortcuts={deleteKeys().join(" ")} onClick={() => removeLayers(store, [selected.id])}><Icon name="remove" /></button>
        </div>
        {/* Eine Zeile, damit „Ablauf“ auch mit den Hinweisen ohne Scrollen sichtbar bleibt. */}
        <div className="property-states">
          <h4 className="property-group-title">Sichtbar in</h4>
          <div className="property-check-grid" role="group" aria-label="Sichtbar in" aria-describedby={namelessHintId}>
            <PropertyInput label="Normal" name="state-normal" type="checkbox" value={selected.states.includes("normal")}
              onCommit={(value) => update("state-normal", value)} />
            <PropertyInput label="Ohne Namen" name="state-neutral" type="checkbox" value={selected.states.includes("neutral")}
              onCommit={(value) => update("state-neutral", value)} />
          </div>
        </div>
        <p className="spoken-text-help property-order-help" id={namelessHintId}>{NAMELESS_HINT}</p>
        {selected.type === "text" && <>
          <PropertyInput label={selected.role === "main" && doc?.ai.enabled ? FALLBACK_TEXT_LABEL : "Text"} name="text" value={selected.text} multiline maxLength={200} immediate
            onCommit={(value) => update("text", value, "debounced")} />
          <PlaceholderChips type={previewType} onInsert={(text) => insertAtCursor(rootRef.current, '[data-property="text"]', selected.text, text,
            (value) => updateTextLayer(selected.id, value))} />
          <PropertyInput label="Haupttext" name="role-main" type="checkbox" value={selected.role === "main"}
            describedBy={selected.role === "main" ? mainHintId : undefined} onCommit={(value) => update("role-main", value)} />
          {doc && selected.role === "main" && <div className="property-hint-row">
            <p className="spoken-text-help" id={mainHintId} data-main-text-hint>{mainTextHint(doc)}</p>
            {!doc.tts.enabled && openVoice("voice")}
          </div>}
        </>}
        {/* Bei Bild und Video steht der Ablauf vor der Medienliste, sonst läge er unter dem sichtbaren Bereich. */}
        {mediaLayer && order}
        {selected.type === "avatar" && <h4 className="property-group-title">Medium</h4>}
        {(selected.type === "image" || selected.type === "video") && <MediaChecklist store={store} media={media} layer={selected}
          channelId={channelId} onOpenMedia={onOpenMedia} status={mediaStatus} />}
        {selected.type === "video" && <>
          <PropertyInput label="Ton aktivieren" name="audio" type="checkbox" value={selected.audio} onCommit={(value) => update("audio", value)} />
          <PropertyInput label="Video wiederholen" name="loop" type="checkbox" value={selected.loop} onCommit={(value) => update("loop", value)} />
        </>}
        {selected.type === "avatar" && <>
          <PropertyInput label="Form" name="shape" value={selected.shape} options={[["square", "Quadrat"], ["circle", "Kreis"], ["rounded", "Abgerundet"]]}
            onCommit={(value) => update("shape", value)} />
          <PropertyInput label="Ring anzeigen" name="ring.enabled" type="checkbox" value={selected.ring != null} onCommit={(value) => update("ring.enabled", value)} />
          {selected.ring && <>
            <PropertyInput label="Ringfarbe" name="ring.color" type="color" value={selected.ring.color} onCommit={(value) => update("ring.color", value)} />
            <PropertyInput label="Ringbreite (% Leinwandhöhe)" name="ring.width_pct" value={selected.ring.width_pct} type="number" step="0.1"
              onCommit={(value) => update("ring.width_pct", value)} />
          </>}
        </>}
        {selected.type === "shape" && <>
          <h4 className="property-group-title">Form und Fläche</h4>
          <PropertyInput label="Form" name="shape" value={selected.shape}
            options={[["rect", "Rechteck"], ["rounded", "Abgerundet"], ["pill", "Kapsel"], ["circle", "Kreis"]]}
            onCommit={(value) => update("shape", value)} />
          {selected.shape === "rounded" && <PropertyInput label="Eckenradius (% kleinere Seite)" name="radius_pct" value={selected.radius_pct ?? 8}
            type="number" step="0.1" onCommit={(value) => update("radius_pct", value)} />}
          <PropertyInput label="Füllung" name="fill.mode" value={selected.fill === null ? "none" : "color" in selected.fill ? "color" : "gradient"}
            options={[["none", "Keine"], ["color", "Farbe"], ["gradient", "Verlauf"]]} onCommit={(value) => update("fill.mode", value)} />
          {selected.fill && "color" in selected.fill && <PropertyInput label="Füllfarbe" name="fill.color" type="color" value={selected.fill.color} onCommit={(value) => update("fill.color", value)} />}
          {selected.fill && "gradient" in selected.fill && <>
            <PropertyInput label="Verlauf von" name="fill.gradient.from" type="color" value={selected.fill.gradient.from} onCommit={(value) => update("fill.gradient.from", value)} />
            <PropertyInput label="Verlauf nach" name="fill.gradient.to" type="color" value={selected.fill.gradient.to} onCommit={(value) => update("fill.gradient.to", value)} />
            <PropertyInput label="Verlaufswinkel" name="fill.gradient.angle" value={selected.fill.gradient.angle} type="number" step="1" min={0} max={359}
              onCommit={(value) => update("fill.gradient.angle", value)} />
          </>}
        </>}
        {selected.type === "speaking" && <>
          <PropertyInput label="Stil" name="style" value={selected.style}
            options={[["bars", "Balken"], ["pulse", "Punkt · Puls"], ["ring", "Ring"]]} onCommit={(value) => update("style", value)} />
          <PropertyInput label="Farbe" name="color" type="color" value={selected.color} onCommit={(value) => update("color", value)} />
        </>}
        {!mediaLayer && order}
        <h4 className="property-group-title">Animation</h4>
        <div className="property-animation-grid">
          {([["Eingang", "enter", selected.enter], ["Ausgang", "exit", selected.exit]] as const).map(([label, path, animation]) => <div className="property-animation-group" key={path}>
            <h4>{label}</h4>
            <MotionTiles path={path} label={`${label}: Bewegung`} value={animation.type} onChange={(value) => update(`${path}.type`, value)} />
            <PropertyInput label="Verzögerung" name={`${path}.delay_ms`} value={animation.delay_ms} type="number" step="50" unit="ms"
              onCommit={(value) => update(`${path}.delay_ms`, value)} />
            <PropertyInput label="Dauer" name={`${path}.duration_ms`} value={animation.duration_ms} type="number" step="50" unit="ms"
              onCommit={(value) => update(`${path}.duration_ms`, value)} />
            {animation.type === "slide" && <PropertyInput label="Richtung" name={`${path}.from`} value={animation.from ?? "left"}
              options={[["left", "Links"], ["right", "Rechts"], ["top", "Oben"], ["bottom", "Unten"]]}
              onCommit={(value) => update(`${path}.from`, value)} />}
          </div>)}
        </div>
        {selected.type === "text" && <>
          <h4 className="property-group-title">Schrift</h4>
          <PropertyInput label="Schrift" name="font" value={selected.font} options={[["Schibsted Grotesk", "Schibsted Grotesk"], ["Commit Mono", "Commit Mono"]]}
            onCommit={(value) => update("font", value)} />
          <PropertyInput label="Schriftstärke" name="weight" value={selected.weight} type="number" step="100" min={100} max={900}
            onCommit={(value) => update("weight", value)} />
          <PropertyInput label="Schriftgröße (% der Höhe)" name="size_pct" value={selected.size_pct} type="number" step="0.1" min={1} max={50}
            onCommit={(value) => update("size_pct", value)} />
          <PropertyInput label="Schriftfarbe" name="color" type="color" value={selected.color} onCommit={(value) => update("color", value)} />
          <PropertyInput label="Name, Monate usw. in eigener Farbe" name="value_color.enabled" type="checkbox" value={selected.value_color !== undefined}
            describedBy={valueColorHintId} onCommit={(value) => update("value_color.enabled", value)} />
          <p className="spoken-text-help" id={valueColorHintId}>{VALUE_COLOR_HINT}</p>
          {selected.value_color !== undefined && <PropertyInput label="Farbe für Eingesetztes" name="value_color" type="color" value={selected.value_color}
            onCommit={(value) => update("value_color", value)} />}
          <h4 className="property-group-title">Kontur</h4>
          <PropertyInput label="Kontur aktivieren" name="stroke.enabled" type="checkbox" value={selected.stroke !== null} onCommit={(value) => update("stroke.enabled", value)} />
          {selected.stroke && <>
            <PropertyInput label="Konturfarbe" name="stroke.color" type="color" value={selected.stroke.color} onCommit={(value) => update("stroke.color", value)} />
            <PropertyInput label="Konturstärke (% Höhe)" name="stroke.width_pct" value={selected.stroke.width_pct} type="number" step="0.1"
              onCommit={(value) => update("stroke.width_pct", value)} />
          </>}
          <h4 className="property-group-title">Schatten</h4>
          <PropertyInput label="Schatten aktivieren" name="shadow.enabled" type="checkbox" value={selected.shadow !== null} onCommit={(value) => update("shadow.enabled", value)} />
          {selected.shadow && <>
            <PropertyInput label="Schattenfarbe" name="shadow.color" type="color" value={selected.shadow.color} onCommit={(value) => update("shadow.color", value)} />
            <PropertyInput label="Unschärfe (% Höhe)" name="shadow.blur_pct" value={selected.shadow.blur_pct} type="number" step="0.1"
              onCommit={(value) => update("shadow.blur_pct", value)} />
            <PropertyInput label="Versatz X (% Breite)" name="shadow.dx_pct" value={selected.shadow.dx_pct} type="number" step="0.1"
              onCommit={(value) => update("shadow.dx_pct", value)} />
            <PropertyInput label="Versatz Y (% Höhe)" name="shadow.dy_pct" value={selected.shadow.dy_pct} type="number" step="0.1"
              onCommit={(value) => update("shadow.dy_pct", value)} />
          </>}
          <PropertyInput label="Ausrichtung" name="align" value={selected.align} options={[["left", "Links"], ["center", "Mitte"], ["right", "Rechts"]]}
            onCommit={(value) => update("align", value)} />
          <PropertyInput label="Vertikal" name="valign" value={selected.valign} options={[["top", "Oben"], ["middle", "Mitte"], ["bottom", "Unten"]]}
            onCommit={(value) => update("valign", value)} />
          <PropertyInput label="Maximale Zeilen" name="max_lines" value={selected.max_lines} type="number" step="1" min={1} max={6}
            onCommit={(value) => update("max_lines", value)} />
          <h4 className="property-group-title">Hinterlegung</h4>
          <PropertyInput label="Hinterlegung aktivieren" name="bg.enabled" type="checkbox" value={selected.bg !== null} onCommit={(value) => update("bg.enabled", value)} />
          {selected.bg && <>
            <PropertyInput label="Flächenfarbe" name="bg.color" type="color" value={selected.bg.color} onCommit={(value) => update("bg.color", value)} />
            <PropertyInput label="Eckenradius (% Höhe)" name="bg.radius_pct" value={selected.bg.radius_pct} type="number" step="0.1"
              onCommit={(value) => update("bg.radius_pct", value)} />
            <PropertyInput label="Innenabstand (% Höhe)" name="bg.pad_pct" value={selected.bg.pad_pct} type="number" step="0.1"
              onCommit={(value) => update("bg.pad_pct", value)} />
          </>}
        </>}
        {selected.type === "shape" && <>
          <h4 className="property-group-title">Rand und Licht</h4>
          <PropertyInput label="Rand anzeigen" name="border.enabled" type="checkbox" value={selected.border !== null} onCommit={(value) => update("border.enabled", value)} />
          {selected.border && <>
            <PropertyInput label="Randfarbe" name="border.color" type="color" value={selected.border.color} onCommit={(value) => update("border.color", value)} />
            <PropertyInput label="Randbreite (% Leinwandhöhe)" name="border.width_pct" value={selected.border.width_pct} type="number" step="0.1"
              onCommit={(value) => update("border.width_pct", value)} />
          </>}
          <PropertyInput label="Äußeres Leuchten" name="glow.enabled" type="checkbox" value={selected.glow !== null} onCommit={(value) => update("glow.enabled", value)} />
          {selected.glow && <>
            <PropertyInput label="Leuchtfarbe" name="glow.color" type="color" value={selected.glow.color} onCommit={(value) => update("glow.color", value)} />
            <PropertyInput label="Unschärfe (% Leinwandhöhe)" name="glow.blur_pct" value={selected.glow.blur_pct} type="number" step="0.1"
              onCommit={(value) => update("glow.blur_pct", value)} />
            <PropertyInput label="Ausbreitung (% Leinwandhöhe)" name="glow.spread_pct" value={selected.glow.spread_pct} type="number" step="0.1"
              onCommit={(value) => update("glow.spread_pct", value)} />
          </>}
        </>}
        <h4 className="property-group-title">Ebeneneffekt</h4>
        <div className="layer-effect-controls" data-fx-controls>
          <PropertyInput label="Effekt" name="fx.type" value={selectedFx?.type ?? "none"} options={effectChoices}
            disabled={effectChoices.length === 1} onCommit={(value) => updateFxType(String(value))} />
          <div className="layer-effect-parameters" data-fx-parameters>
            {selectedFx?.type === "shiny" && <>
              <PropertyInput label="Lichtfarbe" name="fx.color" type="color" value={selectedFx.color}
                onCommit={(value) => updateFxParameter("color", value)} />
              <PropertyInput label="Tempo" name="fx.period_ms" value={selectedFx.period_ms} type="number" step="100" min={1000} max={10000} unit="ms"
                onCommit={(value) => updateFxParameter("period_ms", value)} />
              <PropertyInput label="Richtung" name="fx.direction" value={selectedFx.direction}
                options={[["forward", "Vorwärts"], ["reverse", "Rückwärts"]]}
                onCommit={(value) => updateFxParameter("direction", value)} />
              <div className="layer-effect-empty" aria-hidden="true" />
            </>}
            {selectedFx?.type === "aurora" && <>
              <PropertyInput label="Farbe A" name="fx.color_a" type="color" value={selectedFx.color_a}
                onCommit={(value) => updateFxParameter("color_a", value)} />
              <PropertyInput label="Farbe B" name="fx.color_b" type="color" value={selectedFx.color_b}
                onCommit={(value) => updateFxParameter("color_b", value)} />
              <PropertyInput label="Tempo" name="fx.period_ms" value={selectedFx.period_ms} type="number" step="100" min={1000} max={10000} unit="ms"
                onCommit={(value) => updateFxParameter("period_ms", value)} />
              <PropertyInput label="Richtung" name="fx.direction" value={selectedFx.direction}
                options={[["forward", "Vorwärts"], ["reverse", "Rückwärts"]]}
                onCommit={(value) => updateFxParameter("direction", value)} />
            </>}
            {(selectedFx?.type === "split" || selectedFx?.type === "decrypt") && <>
              <PropertyInput label="Dauer" name="fx.duration_ms" value={selectedFx.duration_ms} type="number" step="50" min={200} max={4000} unit="ms"
                onCommit={(value) => updateFxParameter("duration_ms", value)} />
              <PropertyInput label="Reihenfolge" name="fx.direction" value={selectedFx.direction}
                options={[["forward", "Vorwärts"], ["reverse", "Rückwärts"]]}
                onCommit={(value) => updateFxParameter("direction", value)} />
              <div className="layer-effect-empty" aria-hidden="true" /><div className="layer-effect-empty" aria-hidden="true" />
            </>}
            {selectedFx?.type === "wave" && <>
              <PropertyInput label="Wellenhöhe" name="fx.amplitude_em" value={selectedFx.amplitude_em} type="number" step="0.01" min={0.05} max={0.25} unit="em"
                onCommit={(value) => updateFxParameter("amplitude_em", value)} />
              <PropertyInput label="Tempo" name="fx.period_ms" value={selectedFx.period_ms} type="number" step="100" min={1000} max={10000} unit="ms"
                onCommit={(value) => updateFxParameter("period_ms", value)} />
              <PropertyInput label="Reihenfolge" name="fx.direction" value={selectedFx.direction}
                options={[["forward", "Vorwärts"], ["reverse", "Rückwärts"]]}
                onCommit={(value) => updateFxParameter("direction", value)} />
              <div className="layer-effect-empty" aria-hidden="true" />
            </>}
            {selectedFx?.type === "particles" && <>
              <PropertyInput label="Partikelfarbe" name="fx.color" type="color" value={selectedFx.color}
                onCommit={(value) => updateFxParameter("color", value)} />
              <PropertyInput label="Anzahl" name="fx.count" value={selectedFx.count} type="number" step="1" min={4} max={24}
                onCommit={(value) => updateFxParameter("count", value)} />
              <PropertyInput label="Tempo" name="fx.period_ms" value={selectedFx.period_ms} type="number" step="100" min={1000} max={10000} unit="ms"
                onCommit={(value) => updateFxParameter("period_ms", value)} />
              <PropertyInput label="Richtung" name="fx.direction" value={selectedFx.direction}
                options={[["up", "Nach oben"], ["down", "Nach unten"]]}
                onCommit={(value) => updateFxParameter("direction", value)} />
            </>}
            {!selectedFx && <>
              <div className="layer-effect-empty" aria-hidden="true" /><div className="layer-effect-empty" aria-hidden="true" />
              <div className="layer-effect-empty" aria-hidden="true" /><div className="layer-effect-empty" aria-hidden="true" />
            </>}
          </div>
        </div>
        <h4 className="property-group-title">Lage und Größe</h4>
        <div className="property-value-grid">
          {(["x", "y", "w", "h"] as const).map((field) => <PropertyInput key={field} label={`${field} %`} name={field}
            value={selected[field]} type="number" step="0.1" min={field === "x" || field === "y" ? -50 : 0.1} max={150}
            onCommit={(value) => update(field, value)} />)}
        </div>
        <div className="property-secondary-grid">
          <PropertyInput label="Reihenfolge" name="z" value={selected.z} type="number" step="1" onCommit={(value) => update("z", value)} />
          <PropertyInput label="Deckkraft (%)" name="opacity" value={Math.round(selected.opacity * 100)} type="number" step="1" min={0} max={100}
            onCommit={(value) => update("opacity", Number(value) / 100)} />
          {(selected.type === "image" || selected.type === "video" || selected.type === "avatar") && <PropertyInput label="Größe im Rahmen" name="fit"
            value={selected.fit} options={[["contain", "Ganz zeigen"], ["cover", "Rahmen füllen"]]} onCommit={(value) => update("fit", value)} />}
        </div>
      </>}
      </div>
      <div className="editor-properties-panel" data-editor-panel="alert" role="tabpanel" id={panelId("alert")} hidden={panelTab !== "alert"}
        aria-labelledby={tabId("alert")}>
        <AlertSettings store={store} media={media} voices={voices} savedSceneSize={savedSceneSize} usedBy={usedBy} />
      </div>
    </div>
    <div className="editor-status">
      {doc && <div className="composition-warning" data-composition-warning-inline role="alert">
        {effectValidationIssue ? effectIssueCopy(effectValidationIssue) :
          doc.layers.some((layer) => layer.type === "text" && layer.role === "main") ? "Keine Fehler in der Komposition." :
            doc.tts.enabled && doc.tts.text?.trim() ? "Ohne Haupttext entfällt KI." : "Ohne Haupttext entfallen KI und TTS."}
      </div>}
    </div>
  </section>;
}

function assign(target: object, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = target as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) current = current[part] as Record<string, unknown>;
  current[parts.at(-1)!] = value;
}
