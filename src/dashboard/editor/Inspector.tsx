import { useRef, useState } from "react";
import type { ChangeEvent, FocusEvent, KeyboardEvent } from "react";
import type { CanvasSize, RenderState } from "../../shared/types";
import { validateComposition } from "../../shared/compose";
import { defaultLayerFx } from "../../shared/effects";
import type { ShapeFx, TextFx } from "../../shared/effects";
import { GOOGLE_TTS_VOICES } from "../../shared/voice";
import { placeholderNames, resolveEditorScene, sampleTextForTemplate } from "./preview";
import { useEditor } from "./hooks";
import type { EditorMedia } from "./preview";
import type { EditorStore } from "./store";
import { toast } from "../shell/toast";

interface InspectorProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  voices?: readonly string[];
  savedSceneSize: CanvasSize;
}

function effectIssueCopy(issue: { path: string; code: string }): string {
  if (issue.code === "unsupported") return "Dieser Effekt ist für diese Ebene nicht verfügbar.";
  const field = issue.path.split(".").at(-1);
  const label = field === "period_ms" ? "Tempo" : field === "duration_ms" ? "Dauer" :
    field === "amplitude_em" ? "Wellenhöhe" : field === "count" ? "Anzahl" :
      field === "direction" ? "Richtung" : field?.startsWith("color") ? "Farbe" : "Einstellung";
  return `Bitte ${label} des Effekts prüfen.`;
}

export function Inspector({ store, media, voices = GOOGLE_TTS_VOICES, savedSceneSize }: InspectorProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedLayerId = useEditor(store, (snapshot) => snapshot.selectedLayerId);
  const previewType = useEditor(store, (snapshot) => snapshot.preview.type);
  const alertId = useEditor(store, (snapshot) => snapshot.alert.id);
  const rootRef = useRef<HTMLElement>(null);
  const selected = doc?.layers.find((layer) => layer.id === selectedLayerId) ?? null;
  const selectedFx = selected && (selected.type === "text" || selected.type === "shape") ? selected.fx : undefined;
  const effectChoices: readonly (readonly [string, string])[] = selected?.type === "text"
    ? [["none", "Kein Effekt"], ["shiny", "Glanz"], ["split", "Buchstaben einblenden"],
      ["decrypt", "Entschlüsseln"], ["wave", "Welle"]]
    : selected?.type === "shape" ? [["none", "Kein Effekt"], ["aurora", "Polarlicht"], ["particles", "Partikel"]]
      : [["none", "Kein Effekt"]];
  const [settingsOverride, setSettingsOverride] = useState<{ alertId: number | null; open: boolean } | null>(null);
  const settingsOpen = settingsOverride !== null && settingsOverride.alertId === alertId ? settingsOverride.open : alertId === null;

  function update(key: string, value: unknown, history: "push" | "debounced" = "push"): void {
    if (!selected && !key.includes(".") && key !== "volume") return;
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === selectedLayerId);
      if (key === "sound_media_id") next.sound_media_id = value === "" || value === null ? null : Number(value);
      else if (key.startsWith("duration.")) assign(next.duration, key.slice(9), value);
      else if (key.startsWith("ai.")) assign(next.ai, key.slice(3), value);
      else if (key === "tts.text") {
        const text = String(value);
        if (text.trim()) next.tts.text = text;
        else delete next.tts.text;
      }
      else if (key.startsWith("tts.")) assign(next.tts, key.slice(4), value);
      else if (key === "volume") next.volume = Number(value);
      else if (key.startsWith("state-") && layer) {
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

  if (!doc) return <section ref={rootRef} className="editor-column editor-properties">
    <h3 className="editor-properties-head" data-property-heading>Eigenschaften</h3>
    <div className="editor-column-scroll" data-properties aria-label="Ebeneneigenschaften" />
  </section>;

  const documentValue = doc;
  const mainText = doc.layers.find((layer) => layer.type === "text" && layer.role === "main");
  const mainTextValue = mainText?.type === "text" ? mainText.text : "";
  const effectValidationIssue = validateComposition(doc).errors.find((issue) => issue.path.includes(".fx"));
  const previewDoc = { ...doc, ai: { ...doc.ai, enabled: false } };
  const resolvedText = resolveEditorScene(previewDoc, media, savedSceneSize, previewType, "normal")
    .layers.find((layer) => layer.id === mainText?.id)?.text ?? sampleTextForTemplate(mainTextValue, previewType);
  const aiExample = sampleTextForTemplate("{ai}", previewType);

  function updateMainText(value: string): void {
    if (!mainText || mainText.type !== "text") return;
    updateTextLayer(mainText.id, value);
  }

  function updateTextLayer(id: string, value: string): void {
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === id);
      if (layer?.type === "text") layer.text = value;
    }, "debounced");
  }

  function insertAtCursor(selector: string, value: string, token: string, onValue: (next: string) => void): void {
    const field = rootRef.current?.querySelector<HTMLTextAreaElement>(selector);
    const start = field?.selectionStart ?? value.length;
    const end = field?.selectionEnd ?? start;
    if (field) field.setRangeText(token, start, end, "end");
    onValue(field?.value ?? `${value}${token}`);
    if (field) requestAnimationFrame(() => {
      if (field.isConnected) field.setSelectionRange(start + token.length, start + token.length);
    });
  }

  function createMainText(): void {
    const candidate = [...documentValue.layers].reverse().find((layer) => layer.type === "text");
    if (candidate?.type === "text") {
      store.actions.mutate((next) => {
        const layer = next.layers.find((item) => item.id === candidate.id);
        if (layer?.type !== "text") return;
        layer.role = "main";
        if (!layer.states.includes("normal")) layer.states.push("normal");
      });
      store.actions.setSelectedLayer(candidate.id);
      return;
    }
    if (documentValue.layers.length >= 24) { toast("Maximal 24 Ebenen sind erlaubt.", "error"); return; }
    let index = documentValue.layers.length + 1;
    let id = `layer_${String(index)}`;
    while (documentValue.layers.some((layer) => layer.id === id)) { index += 1; id = `layer_${String(index)}`; }
    store.actions.mutate((next) => {
      next.layers.push({ id, name: "Haupttext", type: "text", x: 10, y: 10, w: 80, h: 20, z: next.layers.length,
        opacity: 1, enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
        states: ["normal"], text: "{name}", role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 8,
        color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null });
    });
    store.actions.setSelectedLayer(id);
  }

  return <section ref={rootRef} className="editor-column editor-properties">
    <h3 className="editor-properties-head" data-property-heading>Eigenschaften{selected ? ` · ${selected.name}` : ""}</h3>
    <div className="editor-column-scroll" data-properties aria-label="Ebeneneigenschaften">
      {selected && <>
        <PropertyInput label="Ebenenname" name="name" value={selected.name} onCommit={(value) => update("name", value)} />
        <div className="property-value-grid">
          {(["x", "y", "w", "h"] as const).map((field) => <PropertyInput key={field} label={`${field} %`} name={field}
            value={selected[field]} type="number" step="0.1" min={field === "x" || field === "y" ? -50 : 0.1} max={150}
            onCommit={(value) => update(field, value)} />)}
        </div>
        <div className="property-secondary-grid">
          <PropertyInput label="Reihenfolge" name="z" value={selected.z} type="number" step="1" onCommit={(value) => update("z", value)} />
          <PropertyInput label="Deckkraft (%)" name="opacity" value={Math.round(selected.opacity * 100)} type="number" step="1" min={0} max={100}
            onCommit={(value) => update("opacity", Number(value) / 100)} />
          {(selected.type === "image" || selected.type === "video" || selected.type === "avatar") && <PropertyInput label="Einpassen" name="fit"
            value={selected.fit} options={[["cover", "Ausfüllen"], ["contain", "Einpassen"]]} onCommit={(value) => update("fit", value)} />}
        </div>
        <h4 className="property-group-title">Sichtbar im Zustand</h4>
        <div className="property-check-grid">
          <PropertyInput label="Normal" name="state-normal" type="checkbox" value={selected.states.includes("normal")}
            onCommit={(value) => update("state-normal", value)} />
          <PropertyInput label="Neutral" name="state-neutral" type="checkbox" value={selected.states.includes("neutral")}
            onCommit={(value) => update("state-neutral", value)} />
        </div>
        <h4 className="property-group-title">Animation</h4>
        <div className="property-animation-grid">
          {([["Eingang", "enter", selected.enter], ["Ausgang", "exit", selected.exit]] as const).map(([label, path, animation]) => <div className="property-animation-group" key={path}>
            <h4>{label}</h4>
            <PropertyInput label="Bewegung" name={`${path}.type`} value={animation.type}
              options={[["none", "Keine"], ["fade", "Einblenden"], ["slide", "Hochgleiten"], ["scale", "Aufploppen"]]}
              onCommit={(value) => update(`${path}.type`, value)} />
            <PropertyInput label="Verzögerung" name={`${path}.delay_ms`} value={animation.delay_ms} type="number" step="50" unit="ms"
              onCommit={(value) => update(`${path}.delay_ms`, value)} />
            <PropertyInput label="Dauer" name={`${path}.duration_ms`} value={animation.duration_ms} type="number" step="50" unit="ms"
              onCommit={(value) => update(`${path}.duration_ms`, value)} />
            {animation.type === "slide" && <PropertyInput label="Richtung" name={`${path}.from`} value={animation.from ?? "left"}
              options={[["left", "Links"], ["right", "Rechts"], ["top", "Oben"], ["bottom", "Unten"]]}
              onCommit={(value) => update(`${path}.from`, value)} />}
          </div>)}
        </div>
        <h4 className="property-group-title">Ebeneneffekt</h4>
        <div className="layer-effect-controls" data-fx-controls>
          <PropertyInput label="Effekt" name="fx.type" value={selectedFx?.type ?? "none"} options={effectChoices}
            disabled={effectChoices.length === 1} onCommit={(value) => updateFxType(String(value))} />
          <div className="layer-effect-parameters" data-fx-parameters>
            {selectedFx?.type === "shiny" && <>
              <PropertyInput label="Lichtfarbe" name="fx.color" value={selectedFx.color}
                onCommit={(value) => updateFxParameter("color", value)} />
              <PropertyInput label="Tempo" name="fx.period_ms" value={selectedFx.period_ms} type="number" step="100" min={1000} max={10000} unit="ms"
                onCommit={(value) => updateFxParameter("period_ms", value)} />
              <PropertyInput label="Richtung" name="fx.direction" value={selectedFx.direction}
                options={[["forward", "Vorwärts"], ["reverse", "Rückwärts"]]}
                onCommit={(value) => updateFxParameter("direction", value)} />
              <div className="layer-effect-empty" aria-hidden="true" />
            </>}
            {selectedFx?.type === "aurora" && <>
              <PropertyInput label="Farbe A" name="fx.color_a" value={selectedFx.color_a}
                onCommit={(value) => updateFxParameter("color_a", value)} />
              <PropertyInput label="Farbe B" name="fx.color_b" value={selectedFx.color_b}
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
              <PropertyInput label="Partikelfarbe" name="fx.color" value={selectedFx.color}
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
        {(selected.type === "image" || selected.type === "video" || selected.type === "avatar") && <h4 className="property-group-title">Medium</h4>}
        {(selected.type === "image" || selected.type === "video") && <PropertyInput label="Medium" name="media_id" value={String(selected.media_id)}
          options={[["0", "Medium wählen"], ...media.filter((item) => item.kind === selected.type).map((item) => [String(item.id), item.name] as [string, string])]}
          onCommit={(value) => update("media_id", value)} />}
        {selected.type === "video" && <>
          <PropertyInput label="Ton aktivieren" name="audio" type="checkbox" value={selected.audio} onCommit={(value) => update("audio", value)} />
          <PropertyInput label="Video wiederholen" name="loop" type="checkbox" value={selected.loop} onCommit={(value) => update("loop", value)} />
        </>}
        {selected.type === "avatar" && <>
          <PropertyInput label="Form" name="shape" value={selected.shape} options={[["square", "Quadrat"], ["circle", "Kreis"], ["rounded", "Abgerundet"]]}
            onCommit={(value) => update("shape", value)} />
          <PropertyInput label="Ring anzeigen" name="ring.enabled" type="checkbox" value={selected.ring != null} onCommit={(value) => update("ring.enabled", value)} />
          {selected.ring && <>
            <PropertyInput label="Ringfarbe" name="ring.color" value={selected.ring.color} onCommit={(value) => update("ring.color", value)} />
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
          {selected.fill && "color" in selected.fill && <PropertyInput label="Füllfarbe" name="fill.color" value={selected.fill.color} onCommit={(value) => update("fill.color", value)} />}
          {selected.fill && "gradient" in selected.fill && <>
            <PropertyInput label="Verlauf von" name="fill.gradient.from" value={selected.fill.gradient.from} onCommit={(value) => update("fill.gradient.from", value)} />
            <PropertyInput label="Verlauf nach" name="fill.gradient.to" value={selected.fill.gradient.to} onCommit={(value) => update("fill.gradient.to", value)} />
            <PropertyInput label="Verlaufswinkel" name="fill.gradient.angle" value={selected.fill.gradient.angle} type="number" step="1" min={0} max={359}
              onCommit={(value) => update("fill.gradient.angle", value)} />
          </>}
          <h4 className="property-group-title">Rand und Licht</h4>
          <PropertyInput label="Rand anzeigen" name="border.enabled" type="checkbox" value={selected.border !== null} onCommit={(value) => update("border.enabled", value)} />
          {selected.border && <>
            <PropertyInput label="Randfarbe" name="border.color" value={selected.border.color} onCommit={(value) => update("border.color", value)} />
            <PropertyInput label="Randbreite (% Leinwandhöhe)" name="border.width_pct" value={selected.border.width_pct} type="number" step="0.1"
              onCommit={(value) => update("border.width_pct", value)} />
          </>}
          <PropertyInput label="Äußeres Leuchten" name="glow.enabled" type="checkbox" value={selected.glow !== null} onCommit={(value) => update("glow.enabled", value)} />
          {selected.glow && <>
            <PropertyInput label="Leuchtfarbe" name="glow.color" value={selected.glow.color} onCommit={(value) => update("glow.color", value)} />
            <PropertyInput label="Unschärfe (% Leinwandhöhe)" name="glow.blur_pct" value={selected.glow.blur_pct} type="number" step="0.1"
              onCommit={(value) => update("glow.blur_pct", value)} />
            <PropertyInput label="Ausbreitung (% Leinwandhöhe)" name="glow.spread_pct" value={selected.glow.spread_pct} type="number" step="0.1"
              onCommit={(value) => update("glow.spread_pct", value)} />
          </>}
        </>}
        {selected.type === "speaking" && <>
          <PropertyInput label="Stil" name="style" value={selected.style}
            options={[["bars", "Balken"], ["pulse", "Punkt · Puls"], ["ring", "Ring"]]} onCommit={(value) => update("style", value)} />
          <PropertyInput label="Farbe" name="color" value={selected.color} onCommit={(value) => update("color", value)} />
        </>}
        {selected.type === "text" && <>
          <PropertyInput label="Text" name="text" value={selected.text} multiline maxLength={200} immediate
            onCommit={(value) => update("text", value, "debounced")} />
          <PropertyInput label="Haupttext" name="role-main" type="checkbox" value={selected.role === "main"}
            onCommit={(value) => update("role-main", value)} />
          <PropertyInput label="Schrift" name="font" value={selected.font} options={[["Schibsted Grotesk", "Schibsted Grotesk"], ["Commit Mono", "Commit Mono"]]}
            onCommit={(value) => update("font", value)} />
          <PropertyInput label="Schriftstärke" name="weight" value={selected.weight} type="number" step="100" min={100} max={900}
            onCommit={(value) => update("weight", value)} />
          <PropertyInput label="Schriftgröße (% der Höhe)" name="size_pct" value={selected.size_pct} type="number" step="0.1" min={1} max={50}
            onCommit={(value) => update("size_pct", value)} />
          <PropertyInput label="Schriftfarbe" name="color" value={selected.color} onCommit={(value) => update("color", value)} />
          <h4 className="property-group-title">Kontur</h4>
          <PropertyInput label="Kontur aktivieren" name="stroke.enabled" type="checkbox" value={selected.stroke !== null} onCommit={(value) => update("stroke.enabled", value)} />
          {selected.stroke && <>
            <PropertyInput label="Konturfarbe" name="stroke.color" value={selected.stroke.color} onCommit={(value) => update("stroke.color", value)} />
            <PropertyInput label="Konturstärke (% Höhe)" name="stroke.width_pct" value={selected.stroke.width_pct} type="number" step="0.1"
              onCommit={(value) => update("stroke.width_pct", value)} />
          </>}
          <h4 className="property-group-title">Schatten</h4>
          <PropertyInput label="Schatten aktivieren" name="shadow.enabled" type="checkbox" value={selected.shadow !== null} onCommit={(value) => update("shadow.enabled", value)} />
          {selected.shadow && <>
            <PropertyInput label="Schattenfarbe" name="shadow.color" value={selected.shadow.color} onCommit={(value) => update("shadow.color", value)} />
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
            <PropertyInput label="Flächenfarbe" name="bg.color" value={selected.bg.color} onCommit={(value) => update("bg.color", value)} />
            <PropertyInput label="Eckenradius (% Höhe)" name="bg.radius_pct" value={selected.bg.radius_pct} type="number" step="0.1"
              onCommit={(value) => update("bg.radius_pct", value)} />
            <PropertyInput label="Innenabstand (% Höhe)" name="bg.pad_pct" value={selected.bg.pad_pct} type="number" step="0.1"
              onCommit={(value) => update("bg.pad_pct", value)} />
          </>}
          <PlaceholderChips type={previewType} onInsert={(text) => insertAtCursor('[data-property="text"]', selected.text, text,
            (value) => updateTextLayer(selected.id, value))} />
        </>}
      </>}
      <details className="alert-settings-details" data-alert-settings open={settingsOpen}
        onToggle={(event) => setSettingsOverride({ alertId, open: event.currentTarget.open })}>
        <summary>Alert-Einstellungen</summary>
        <section className="alert-text-settings" aria-label="Text">
          <h4 className="property-group-title">Text</h4>
          {mainText?.type === "text" ? <>
            <label className="property-field">{doc.ai.enabled ? "Ersatztext (falls die KI nicht antwortet)" : "Text"}
              <textarea data-alert-text maxLength={200} rows={3} value={mainTextValue}
                onChange={(event) => updateMainText(event.currentTarget.value)} />
            </label>
            <PlaceholderChips type={previewType} dataAttribute="data-alert-text-chips" onInsert={(token) =>
              insertAtCursor("[data-alert-text]", mainTextValue, token, updateMainText)} />
          </> : <div className="alert-text-missing" data-alert-text-missing>
            <span>Dieser Alert hat keinen Haupttext.</span>
            <button type="button" className="btn-small" data-alert-text-create onClick={createMainText}>Haupttext anlegen</button>
          </div>}
          <div className="alert-text-preview" data-alert-text-preview aria-live="off">
            <span>Beispiel: {resolvedText || "—"}</span>
            <span hidden={!doc.ai.enabled}>Mit KI (Beispiel): {aiExample}</span>
          </div>
          <p className="alert-text-help">Angezeigt und vorgelesen. Eine Regel kann den Text überschreiben.</p>
          <PropertyInput label="KI-Text" name="ai.enabled" type="checkbox" value={doc.ai.enabled} onCommit={(value) => update("ai.enabled", value)} />
          {doc.ai.enabled && <PropertyInput label="KI-Prompt" name="ai.prompt" value={doc.ai.prompt} multiline immediate
            onCommit={(value) => update("ai.prompt", value, "debounced")} />}
        </section>
        <div className="property-secondary-grid alert-property-grid">
          <PropertyInput label="Lautstärke" name="volume" value={doc.volume} type="number" step="0.01" min={0} max={1}
            onCommit={(value) => update("volume", value)} />
          <PropertyInput label="Sound" name="sound_media_id" value={doc.sound_media_id === null ? "" : String(doc.sound_media_id)}
            options={[["", "Kein Sound"], ...media.filter((item) => item.kind === "audio").map((item) => [String(item.id), item.name] as [string, string])]}
            onCommit={(value) => update("sound_media_id", value)} />
          <PropertyInput label="Dauer" name="duration.mode" value={doc.duration.mode}
            options={[["media", "Wie Medium"], ["fixed", "Feste Dauer"]]} onCommit={(value) => update("duration.mode", value)} />
          <PropertyInput label="Mindestdauer ms" name="duration.min_ms" value={doc.duration.min_ms} type="number" step="50" min={500} max={60000}
            onCommit={(value) => update("duration.min_ms", value)} />
          <PropertyInput label="Höchstdauer ms" name="duration.max_ms" value={doc.duration.max_ms} type="number" step="50" min={500} max={60000}
            onCommit={(value) => update("duration.max_ms", value)} />
          <PropertyInput label="Text vorlesen (Google)" name="tts.enabled" type="checkbox" value={doc.tts.enabled}
            onCommit={(value) => update("tts.enabled", value)} />
          {doc.tts.enabled && <>
            <PropertyInput label="Stimme" name="tts.voice" value={doc.tts.voice}
              options={voices.map((voice) => [voice, voiceLabels[voice] ?? voice] as [string, string])}
              onCommit={(value) => update("tts.voice", value)} />
            <PropertyInput label="Zuschauertext vorlesen" name="tts.read_user_text" type="checkbox" value={doc.tts.read_user_text}
              onCommit={(value) => update("tts.read_user_text", value)} />
            <PropertyInput label="Gesprochener Text (optional)" name="tts.text" value={doc.tts.text ?? ""} multiline maxLength={200}
              placeholder="Leer = der angezeigte Text wird vorgelesen"
              onCommit={(value) => update("tts.text", value, "debounced")} />
            <PlaceholderChips type={previewType} dataAttribute="data-tts-text-chips" onInsert={(token) => {
              const spoken = doc.tts.text ?? "";
              insertAtCursor('[data-property="tts.text"]', spoken, token, (value) => update("tts.text", value, "debounced"));
            }} />
            <p className="spoken-text-help">KI-Text und Regel-Text haben Vorrang.</p>
          </>}
        </div>
      </details>
    </div>
    <div className="composition-warning" data-composition-warning-inline role="alert">
      {effectValidationIssue ? effectIssueCopy(effectValidationIssue) :
        doc.layers.some((layer) => layer.type === "text" && layer.role === "main") ? "Keine Fehler in der Komposition." :
          doc.tts.enabled && doc.tts.text?.trim() ? "Ohne Haupttext entfällt KI." : "Ohne Haupttext entfallen KI und TTS."}
    </div>
  </section>;
}

const voiceLabels: Record<string, string> = {
  "de-DE-Neural2-B": "Deutsch · Neural2 B", "de-DE-Neural2-A": "Deutsch · Neural2 A",
  "de-DE-Neural2-C": "Deutsch · Neural2 C", "de-DE-Neural2-D": "Deutsch · Neural2 D"
};

function PlaceholderChips({ type, onInsert, dataAttribute }: { type: string; onInsert: (text: string) => void; dataAttribute?: string }) {
  return <div className="placeholder-chips" aria-label="Platzhalter" {...(dataAttribute ? { [dataAttribute]: "true" } : {})}>
    {placeholderNames(type).map((name) => <button type="button" key={name} aria-label={`{${name}}`} onClick={() => onInsert(`{${name}}`)}>{`{${name}}`}</button>)}
  </div>;
}

interface PropertyInputProps {
  label: string;
  name: string;
  value: string | number | boolean;
  type?: "text" | "number" | "checkbox";
  step?: string | number;
  min?: number;
  max?: number;
  unit?: string;
  multiline?: boolean;
  immediate?: boolean;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  options?: readonly (readonly [string, string])[];
  onCommit: (value: string | number | boolean) => void;
}

function PropertyInput({ label, name, value, type = "text", step, min, max, unit, multiline, immediate, maxLength, options,
  placeholder, disabled, onCommit }: PropertyInputProps) {
  const [raw, setRaw] = useState(String(value));
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const skipBlurCommit = useRef(false);
  const fieldClass = `property-field${unit ? " has-unit" : ""}`;
  if (type === "checkbox") return <label className="property-check">
    <input type="checkbox" data-property={name} checked={Boolean(value)} onChange={(event) => onCommit(event.currentTarget.checked)} />{label}
  </label>;
  if (options) return <label className={fieldClass} data-unit={unit}>{label}<select data-property={name} disabled={disabled} value={String(value)}
    onChange={(event) => onCommit(event.currentTarget.value)}>{options.map(([option, text]) => <option value={option} key={option}>{text}</option>)}</select></label>;

  const commit = (input: HTMLInputElement | HTMLTextAreaElement, finish = false): void => {
    const inputValue = input.value;
    if (type === "number") {
      const number = inputValue === "" ? Number.NaN : Number(inputValue);
      const lower = min ?? Number.NEGATIVE_INFINITY;
      const upper = max ?? Number.POSITIVE_INFINITY;
      if (!Number.isFinite(number) || number < lower || number > upper) {
        setInvalid(true);
        const minimum = Number.isFinite(lower) ? String(lower).replace("-", "−") : "−∞";
        const maximum = Number.isFinite(upper) ? String(upper) : "∞";
        const percentage = ["x", "y", "w", "h", "opacity", "size_pct"].includes(name) ? " Prozent" : "";
        toast(`${name.toUpperCase()} muss zwischen ${minimum} und ${maximum}${percentage} liegen.`, "error");
        return;
      }
      setInvalid(false);
      onCommit(number);
    } else onCommit(inputValue);
    if (finish) setEditing(false);
  };

  const props = { "data-property": name, "aria-invalid": invalid || undefined,
    value: editing ? raw : String(value), onFocus: () => { setRaw(String(value)); }, onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (skipBlurCommit.current) { skipBlurCommit.current = false; setEditing(false); return; }
    if (!immediate) commit(event.currentTarget, true);
    setEditing(false);
  }, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setEditing(true);
    setRaw(event.currentTarget.value);
    setInvalid(false);
    if (immediate) onCommit(event.currentTarget.value);
    else if (type === "number") commit(event.currentTarget);
  }, onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !multiline) { event.preventDefault(); commit(event.currentTarget, true); }
    if (event.key === "Escape") { setRaw(String(value)); setEditing(false); skipBlurCommit.current = true; event.currentTarget.blur(); }
  } };

  return <label className={fieldClass} data-unit={unit}>{label}{multiline ? <textarea {...props} maxLength={maxLength} placeholder={placeholder} /> : <input
    {...props} type={type} step={step} min={min} max={max} maxLength={maxLength} />}</label>;
}

function assign(target: object, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = target as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) current = current[part] as Record<string, unknown>;
  current[parts.at(-1)!] = value;
}
