import type { AlertDocument, CompositionLayer, LayerAnimation, LayerBase, RenderState, TextLayer } from "./shared/types";
import type { EffectTarget, LayerFx } from "./shared/effects";
import { DEFAULT_GOOGLE_TTS_VOICE } from "./shared/voice";

export type EditorPresetGroup = "Textstile" | "Formrahmen" | "Avatar-Ringe" | "Sprechanzeigen" | "Animationen" |
  "Texteffekte" | "Flächeneffekte";

export type EditorPreset =
  | { id: string; label: string; group: EditorPresetGroup; kind: "layer"; layer: CompositionLayer }
  | { id: string; label: string; group: "Animationen"; kind: "animation"; enter: LayerAnimation; exit: LayerAnimation }
  | { id: string; label: string; group: "Texteffekte" | "Flächeneffekte"; kind: "fx"; target: EffectTarget; fx: LayerFx };

export interface StarterComposition {
  id: "raid" | "sub";
  label: string;
  previewType: "channel.raid" | "channel.subscribe";
  doc: AlertDocument;
}

export type SceneAlertPreset = "banner" | "card";

const still: LayerAnimation = { type: "none", delay_ms: 0, duration_ms: 0 };
const fade: LayerAnimation = { type: "fade", delay_ms: 0, duration_ms: 300 };
const exitFade: LayerAnimation = { type: "fade", delay_ms: 0, duration_ms: 250 };

function base(id: string, name: string, x: number, y: number, w: number, h: number, z: number,
  states: RenderState[] = ["normal", "neutral"]): Omit<LayerBase, "type" | "start" | "end"> {
  return { id, name, x, y, w, h, z, opacity: 1, enter: still, exit: still, states };
}

function textLayer(id: string, name: string, text: string, x: number, y: number, w: number, h: number, z: number,
  style: Pick<TextLayer, "role" | "font" | "weight" | "size_pct" | "color" | "stroke" | "shadow" | "align" | "valign" | "max_lines" | "bg">,
  states: RenderState[] = ["normal", "neutral"]): TextLayer {
  return { ...base(id, name, x, y, w, h, z, states), type: "text", text, ...style };
}

function shapeLayer(id: string, name: string, shape: "rect" | "rounded" | "pill" | "circle", x: number, y: number,
  w: number, h: number, z: number, fill: Extract<CompositionLayer, { type: "shape" }>["fill"],
  border: Extract<CompositionLayer, { type: "shape" }>["border"],
  glow: Extract<CompositionLayer, { type: "shape" }>["glow"], radius_pct?: number,
  states: RenderState[] = ["normal", "neutral"]): Extract<CompositionLayer, { type: "shape" }> {
  return { ...base(id, name, x, y, w, h, z, states), type: "shape", shape,
    ...(shape === "rounded" ? { radius_pct: radius_pct ?? 8 } : {}), fill, border, glow };
}

function avatarLayer(id: string, name: string, shape: "square" | "circle" | "rounded",
  ring: NonNullable<Extract<CompositionLayer, { type: "avatar" }>["ring"]>, x = 38, y = 32, z = 1): Extract<CompositionLayer, { type: "avatar" }> {
  return { ...base(id, name, x, y, 12, 22, z, ["normal"]), type: "avatar", shape, fit: "cover", ring };
}

function speakingLayer(id: string, name: string, style: "bars" | "pulse" | "ring", x = 84, y = 82, z = 6): Extract<CompositionLayer, { type: "speaking" }> {
  return { ...base(id, name, x, y, 4, 7, z, ["normal"]), type: "speaking", style, color: "#e9a23b" };
}

const shadow = { color: "#17181bcc", blur_pct: 1.2, dx_pct: 0, dy_pct: 0.2 };
const noStroke = null;

export const COMPOSITION_PRESETS: EditorPreset[] = [
  { id: "text_title", group: "Textstile", label: "Titel · Schatten", kind: "layer",
    layer: textLayer("title", "Titel", "RAID!", 28, 66, 48, 8, 3, { role: null, font: "Schibsted Grotesk", weight: 800,
      size_pct: 4.1, color: "#ece9e2", stroke: noStroke, shadow, align: "left", valign: "middle", max_lines: 1, bg: null }) },
  { id: "text_name", group: "Textstile", label: "Name · Akzent", kind: "layer",
    layer: textLayer("name", "Name", "{name}", 28, 74, 48, 10, 4, { role: "main", font: "Schibsted Grotesk", weight: 700,
      size_pct: 5.2, color: "#e9a23b", stroke: { color: "#17181b", width_pct: 0.1 }, shadow: null,
      align: "left", valign: "middle", max_lines: 1, bg: null }, ["normal"]) },
  { id: "text_amount", group: "Textstile", label: "Betrag · Mono", kind: "layer",
    layer: textLayer("amount", "Betrag", "×{amount}", 70, 70, 24, 12, 5, { role: null, font: "Commit Mono", weight: 500,
      size_pct: 5.2, color: "#e9a23b", stroke: noStroke, shadow: null, align: "center", valign: "middle", max_lines: 1, bg: null }, ["normal"]) },
  { id: "text_message", group: "Textstile", label: "Nachricht · Fläche", kind: "layer",
    layer: textLayer("message", "Nachricht", "„{message}“", 28, 84, 52, 10, 6, { role: null, font: "Schibsted Grotesk", weight: 500,
      size_pct: 2.4, color: "#c7c4bc", stroke: noStroke, shadow: null, align: "left", valign: "middle", max_lines: 2,
      bg: { color: "#17181bdc", radius_pct: 1.2, pad_pct: 1 } }, ["normal"]) },
  { id: "shape_panel", group: "Formrahmen", label: "Panel dunkel", kind: "layer",
    layer: shapeLayer("panel", "Panel dunkel", "rounded", 12, 64, 76, 28, 0, { color: "#17181bf0" },
      { color: "#ece9e233", width_pct: 0.15 }, null, 8) },
  { id: "shape_accent", group: "Formrahmen", label: "Rahmen Akzent · doppelt", kind: "layer",
    layer: shapeLayer("frame", "Rahmen Akzent", "rounded", 14, 66, 72, 24, 1, null,
      { color: "#e9a23b", width_pct: 0.4 }, { color: "#e9a23b33", blur_pct: 0, spread_pct: 0.7 }, 4) },
  { id: "shape_edge", group: "Formrahmen", label: "Rahmen Kante", kind: "layer",
    layer: shapeLayer("edge", "Rahmen Kante", "rect", 10, 64, 80, 28, 0, { color: "#17181bec" },
      { color: "#e9a23b", width_pct: 0.25 }, null) },
  { id: "shape_fade", group: "Formrahmen", label: "Unterkante · Verlauf", kind: "layer",
    layer: shapeLayer("fade", "Unterkante Verlauf", "rect", 0, 62, 100, 38, 0,
      { gradient: { from: "#17181bf2", to: "#17181b00", angle: 270 } }, null, null) },
  { id: "avatar_amber", group: "Avatar-Ringe", label: "Kreis · Akzent", kind: "layer",
    layer: avatarLayer("avatar", "Avatar · Akzentring", "circle", { color: "#e9a23b", width_pct: 0.4 }) },
  { id: "avatar_light", group: "Avatar-Ringe", label: "Quadrat · Hell", kind: "layer",
    layer: avatarLayer("avatar", "Avatar · heller Ring", "rounded", { color: "#ece9e2", width_pct: 0.55 }) },
  { id: "avatar_dark", group: "Avatar-Ringe", label: "Kreis · Dunkel", kind: "layer",
    layer: avatarLayer("avatar", "Avatar · dunkler Ring", "circle", { color: "#17181b", width_pct: 0.7 }) },
  { id: "speech_bars", group: "Sprechanzeigen", label: "Balken", kind: "layer",
    layer: speakingLayer("speech", "Sprechanzeige · Balken", "bars") },
  { id: "speech_pulse", group: "Sprechanzeigen", label: "Punkt · Puls", kind: "layer",
    layer: speakingLayer("speech", "Sprechanzeige · Puls", "pulse") },
  { id: "speech_ring", group: "Sprechanzeigen", label: "Ring", kind: "layer",
    layer: speakingLayer("speech", "Sprechanzeige · Ring", "ring") },
  { id: "fade_in", group: "Animationen", label: "Einblenden · 300 ms", kind: "animation", enter: fade, exit: exitFade },
  { id: "slide_up", group: "Animationen", label: "Hochgleiten · 400 ms", kind: "animation",
    enter: { type: "slide", from: "bottom", delay_ms: 0, duration_ms: 400 }, exit: exitFade },
  { id: "pop_in", group: "Animationen", label: "Aufploppen · 400 ms", kind: "animation",
    enter: { type: "scale", delay_ms: 0, duration_ms: 400 }, exit: { type: "scale", delay_ms: 0, duration_ms: 250 } },
  { id: "titelglanz", group: "Texteffekte", label: "Titelglanz", kind: "fx", target: "text",
    fx: { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" } },
  { id: "polarlicht", group: "Flächeneffekte", label: "Polarlicht", kind: "fx", target: "shape",
    fx: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "forward" } },
  { id: "buchstabenfolge", group: "Texteffekte", label: "Buchstabenfolge", kind: "fx", target: "text",
    fx: { type: "split", duration_ms: 800, direction: "forward" } },
  { id: "terminal", group: "Texteffekte", label: "Terminal", kind: "fx", target: "text",
    fx: { type: "decrypt", duration_ms: 1200, direction: "forward" } },
  { id: "welle", group: "Texteffekte", label: "Welle", kind: "fx", target: "text",
    fx: { type: "wave", amplitude_em: 0.12, period_ms: 1600, direction: "forward" } },
  { id: "sternenstaub", group: "Flächeneffekte", label: "Sternenstaub", kind: "fx", target: "shape",
    fx: { type: "particles", color: "#ffffffaa", count: 12, period_ms: 4000, direction: "up" } }
];

function starterDocument(layers: CompositionLayer[]): AlertDocument {
  return { v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: DEFAULT_GOOGLE_TTS_VOICE, read_user_text: false },
    duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 }, layers };
}

const raidLayers: CompositionLayer[] = ([
  shapeLayer("fade", "Unterkante Verlauf", "rect", 0, 64, 100, 36, 0,
    { gradient: { from: "#17181bf2", to: "#17181b00", angle: 0 } }, null, null, undefined, ["normal", "neutral"]),
  shapeLayer("panel", "Panel", "rounded", 12, 66, 76, 26, 1, { color: "#17181bf0" },
    { color: "#e9a23b", width_pct: 0.28 }, null, 1.4),
  { ...avatarLayer("avatar", "Profilbild", "circle", { color: "#e9a23b", width_pct: 0.55 }, 15, 69.5, 2), w: 10.4, h: 10.4 },
  textLayer("title", "Titel", "RAID!", 27.5, 68.5, 40, 4.5, 3, { role: null, font: "Schibsted Grotesk", weight: 800,
    size_pct: 3.7, color: "#ece9e2", stroke: noStroke, shadow, align: "left", valign: "middle", max_lines: 1, bg: null }),
  textLayer("name", "Name", "{name}", 27.5, 73.5, 40, 7.5, 4, { role: null, font: "Schibsted Grotesk", weight: 700,
    size_pct: 5.9, color: "#e9a23b", stroke: { color: "#17181b", width_pct: 0.14 }, shadow: null,
    align: "left", valign: "middle", max_lines: 1, bg: null }, ["normal"]),
  textLayer("viewers", "Zuschauerzahl", "×{viewers}", 70, 71, 24, 8, 5, { role: null, font: "Commit Mono", weight: 500,
    size_pct: 6.7, color: "#ece9e2", stroke: noStroke, shadow: null, align: "left", valign: "middle", max_lines: 1, bg: null }, ["normal"]),
  textLayer("message", "Nachricht", "{message}", 27.5, 81.5, 52, 10, 6, { role: "main", font: "Schibsted Grotesk", weight: 500,
    size_pct: 2.4, color: "#c7c4bc", stroke: noStroke, shadow: null, align: "left", valign: "middle", max_lines: 2,
    bg: { color: "#17181bdc", radius_pct: 1.2, pad_pct: 1 } }, ["normal", "neutral"]),
  speakingLayer("speech", "Sprechanzeige", "bars", 82.5, 83, 7)
] satisfies CompositionLayer[]).map((layer, index) => ({
  ...layer,
  enter: { type: "slide", from: "bottom", delay_ms: index * 80, duration_ms: 400 },
  exit: exitFade
}));

const subLayers: CompositionLayer[] = [
  shapeLayer("frame", "Akzentrahmen", "rounded", 30, 28, 40, 48, 0, null,
    { color: "#e9a23b", width_pct: 0.35 }, { color: "#e9a23b33", blur_pct: 1, spread_pct: 0.5 }, 4),
  shapeLayer("panel", "Panel", "rounded", 31, 30, 38, 44, 1, { color: "#17181bf0" },
    { color: "#ece9e233", width_pct: 0.15 }, null, 8),
  avatarLayer("avatar", "Profilbild", "rounded", { color: "#ece9e2", width_pct: 0.45 }, 45, 36, 2),
  textLayer("title", "Titel", "NEUER SUB", 32, 55, 36, 5, 3, { role: null, font: "Schibsted Grotesk", weight: 800,
    size_pct: 2.8, color: "#ece9e2", stroke: noStroke, shadow, align: "center", valign: "middle", max_lines: 1, bg: null }),
  textLayer("name", "Name", "{name}", 32, 60, 36, 8, 4, { role: "main", font: "Schibsted Grotesk", weight: 700,
    size_pct: 5.2, color: "#e9a23b", stroke: { color: "#17181b", width_pct: 0.12 }, shadow: null,
    align: "center", valign: "middle", max_lines: 1, bg: null }, ["normal"]),
  textLayer("event", "Ereignis", "{event}", 32, 69, 36, 6, 5, { role: null, font: "Schibsted Grotesk", weight: 500,
    size_pct: 2.4, color: "#c7c4bc", stroke: noStroke, shadow: null, align: "center", valign: "middle", max_lines: 1, bg: null }),
  textLayer("months", "Monate", "Stufe {tier} · ×{months}", 32, 75, 36, 5, 6, { role: null, font: "Commit Mono", weight: 500,
    size_pct: 2.1, color: "#c7c4bc", stroke: noStroke, shadow: null, align: "center", valign: "middle", max_lines: 1, bg: null }, ["normal"]),
  speakingLayer("speech", "Sprechanzeige", "pulse", 64, 34, 7)
];

export const STARTER_COMPOSITIONS: StarterComposition[] = [
  { id: "raid", label: "Beispiel · Raid", previewType: "channel.raid", doc: starterDocument(raidLayers) },
  { id: "sub", label: "Beispiel · Sub", previewType: "channel.subscribe", doc: starterDocument(subLayers) }
];

export function createStandardAlertDocument(): AlertDocument {
  const doc = structuredClone(STARTER_COMPOSITIONS[0]!.doc);
  doc.layers = doc.layers.filter((layer) => layer.id !== "viewers");
  const message = doc.layers.find((layer) => layer.id === "message");
  if (message?.type === "text") message.text = "{event}";
  const title = doc.layers.find((layer) => layer.id === "title");
  if (title?.type === "text") { title.text = "ALERT"; title.size_pct = 3.7; }
  return doc;
}

/** Liefert eines der Alert-Dokumente, die der Szenen-Editor zum Start anbietet. */
export function createSceneAlertPreset(preset: SceneAlertPreset): AlertDocument {
  const document = preset === "banner" ? createStandardAlertDocument()
    : structuredClone(STARTER_COMPOSITIONS.find(({ id }) => id === "sub")!.doc);
  if (preset === "card") document.layers = document.layers.filter((layer) => layer.id !== "months");
  const setLayer = (id: string, values: Record<string, unknown>): void => {
    const layer = document.layers.find((candidate) => candidate.id === id);
    if (layer) Object.assign(layer, values);
  };
  if (preset === "card") {
    document.frame = { w: 1920, h: 1296, x: 27.5, y: 4.5, sw: 45 };
    setLayer("frame", { x: 5.56, y: 4.63, w: 88.89, h: 88.89,
      border: { color: "#e9a23b", width_pct: 0.65 }, glow: { color: "#e9a23b33", blur_pct: 1.85, spread_pct: 0.93 } });
    setLayer("panel", { x: 7.78, y: 8.33, w: 84.44, h: 81.48,
      border: { color: "#ece9e233", width_pct: 0.28 } });
    setLayer("avatar", { x: 40, y: 11, w: 20, h: 30, ring: { color: "#ece9e2", width_pct: 0.83 } });
    setLayer("title", { x: 8, y: 43, w: 84, h: 14, size_pct: 5.19, max_lines: 2,
      shadow: { color: "#17181bcc", blur_pct: 2.22, dx_pct: 0, dy_pct: 0.37 } });
    setLayer("name", { x: 8, y: 61, w: 84, h: 12, size_pct: 9.63,
      stroke: { color: "#17181b", width_pct: 0.22 } });
    setLayer("event", { x: 8, y: 77, w: 84, h: 9, size_pct: 4.44 });
    setLayer("speech", { x: 81.11, y: 15.74, w: 8.89, h: 12.96 });
  } else {
    document.frame = { w: 1216, h: 234, x: 12, y: 66, sw: 76 };
    setLayer("fade", { x: -15.79, y: -7.69, w: 131.58, h: 138.46 });
    setLayer("panel", { x: 0, y: 0, w: 100, h: 100,
      border: { color: "#e9a23b", width_pct: 1.08 } });
    setLayer("avatar", { x: 3.95, y: 13.46, w: 13.68, h: 40,
      ring: { color: "#e9a23b", width_pct: 2.12 } });
    setLayer("title", { x: 20.39, y: 9.62, w: 52.63, h: 17.31, size_pct: 14.23,
      shadow: { color: "#17181bcc", blur_pct: 4.62, dx_pct: 0, dy_pct: 0.77 } });
    setLayer("name", { x: 20.39, y: 28.85, w: 52.63, h: 28.85, size_pct: 22.69,
      stroke: { color: "#17181b", width_pct: 0.54 } });
    setLayer("message", { x: 20.39, y: 59.62, w: 68.42, h: 38.46, size_pct: 9.23,
      bg: { color: "#17181bdc", radius_pct: 4.62, pad_pct: 3.85 } });
    setLayer("speech", { x: 92.76, y: 65.38, w: 5.26, h: 26.92 });
  }
  return document;
}

export function createRaidAlertDocument(): AlertDocument {
  const doc = structuredClone(STARTER_COMPOSITIONS[0]!.doc);
  const message = doc.layers.find((layer) => layer.id === "message");
  if (message?.type === "text") message.text = "{event}";
  doc.ai = { enabled: true, prompt: "Begrüße den Raider freundlich." };
  doc.tts = { enabled: true, provider: "google", voice: DEFAULT_GOOGLE_TTS_VOICE, read_user_text: false };
  return doc;
}
