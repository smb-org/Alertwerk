import { describe, expect, it } from "vitest";
import { resolveScene, validateComposition, type ResolveSceneOptions } from "../../src/shared/compose";
import { applyMediaChoice, exactVisual, findMediaListLayer, sceneDeadlineMs } from "../../src/shared/media-list";
import { clipLength, mediaTrim, type ClipLength, type MediaTrim, type TrimSource } from "../../src/shared/media-trim";
import { applySceneTrim, parseSceneTrim, sceneTrimFromScene } from "../../src/shared/scene-trim";
import type { AlertDocument, ResolvedScene, VideoLayer } from "../../src/shared/types";

const animation = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

const doc: AlertDocument = {
  v: 2,
  volume: 0.8,
  sound_media_id: null,
  ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 },
  layers: [
    {
      id: "avatar", type: "avatar", name: "Avatar", shape: "circle", x: 0, y: 0, w: 20, h: 20, z: 1,
      fit: "cover", opacity: 1, enter: animation, exit: animation, states: ["normal"]
    },
    {
      id: "personal", type: "text", name: "Name", text: "{name}", role: null, font: "Schibsted Grotesk",
      weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle",
      max_lines: 1, bg: null, x: 20, y: 20, w: 50, h: 15, z: 2, opacity: 1, enter: animation, exit: animation,
      states: ["normal"]
    },
    {
      id: "event", type: "text", name: "Ereignis", text: "{name} {event} {message} {viewers} {tier} {count}", role: "main",
      font: "Schibsted Grotesk", weight: 500, size_pct: 6, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "top", max_lines: 2, bg: null, x: 20, y: 45, w: 65, h: 25, z: 3,
      opacity: 1, enter: animation, exit: animation, states: ["normal"]
    },
    {
      id: "neutral", type: "text", name: "Neutraler Ereignistext", text: "{event}", role: null,
      font: "Schibsted Grotesk", weight: 500, size_pct: 6, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "top", max_lines: 2, bg: null, x: 20, y: 45, w: 65, h: 25, z: 3,
      opacity: 1, enter: animation, exit: animation, states: ["neutral"]
    },
    {
      id: "viewer", type: "text", name: "Nachricht", text: "{message}", role: null,
      font: "Schibsted Grotesk", weight: 500, size_pct: 6, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "top", max_lines: 2, bg: null, x: 20, y: 70, w: 65, h: 15, z: 4,
      opacity: 1, enter: animation, exit: animation, states: ["normal"]
    },
    {
      id: "speaker", type: "speaking", name: "Sprechanzeige", style: "bars", color: "#e9a23b", x: 85,
      y: 45, w: 10, h: 15, z: 4, opacity: 1, enter: animation, exit: animation, states: ["normal"]
    }
  ]
};

describe("alert composition", () => {
  it("validates the v2 composition shape", () => {
    expect(validateComposition(doc).valid).toBe(true);
    expect(validateComposition({ ...doc, v: 1 }).valid).toBe(false);
  });

  it("catalogues only shipped effects and validates optional effect objects without a count quota", () => {
    const shiny = { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" };
    const aurora = { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "forward" };
    const split = { type: "split", duration_ms: 800, direction: "forward" };
    const decrypt = { type: "decrypt", duration_ms: 1200, direction: "reverse" };
    const wave = { type: "wave", amplitude_em: 0.12, period_ms: 1600, direction: "forward" };
    const particles = { type: "particles", color: "#ffffffaa", count: 12, period_ms: 4000, direction: "up" };
    const text = doc.layers.find((layer) => layer.type === "text")!;
    const shape = {
      id: "surface", type: "shape", name: "Fläche", shape: "rounded", radius_pct: 8,
      fill: { color: "#17181bf0" }, border: null, glow: null,
      x: 10, y: 20, w: 70, h: 40, z: 2, opacity: 1, enter: animation, exit: animation,
      states: ["normal", "neutral"]
    };
    const withFourEffects = {
      ...doc,
      layers: [
        { ...text, id: "title", fx: shiny },
        { ...text, id: "name", fx: shiny },
        { ...shape, id: "aurora_one", fx: aurora },
        { ...shape, id: "aurora_two", fx: aurora }
      ]
    };

    expect(validateComposition(withFourEffects).valid).toBe(true);
    for (const fx of [split, decrypt, wave]) {
      expect(validateComposition({ ...doc, layers: [{ ...text, fx }] }).valid).toBe(true);
    }
    expect(validateComposition({ ...doc, layers: [{ ...shape, fx: particles }] }).valid).toBe(true);
    expect(validateComposition({ ...doc, layers: [{ ...text, fx: {
      type: "shiny", color: "#AABBCCFF", period_ms: 1000, direction: "reverse"
    } }] }).valid).toBe(true);
    expect(validateComposition({ ...doc, layers: [{ ...text, fx: {
      type: "shiny", color: "#AABBCC", period_ms: 10000, direction: "forward"
    } }] }).valid).toBe(true);
  });

  it("rejects malformed effect schemas at their field paths", () => {
    const text = doc.layers.find((layer) => layer.type === "text")!;
    const withFx = (fx: unknown, type: string = "text") => validateComposition({
      ...doc, layers: [{ ...text, type, fx }]
    });

    expect(withFx(null).errors).toContainEqual({ path: "layers[0].fx", code: "object_required" });
    expect(withFx({ color: "#e9a23b", period_ms: 1800, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.type", code: "required" });
    expect(withFx({ type: "split", direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.duration_ms", code: "required" });
    expect(withFx({ type: "shiny", color: "#e9a23b", direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.period_ms", code: "required" });
    expect(withFx({ type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward", extra: true }).errors)
      .toContainEqual({ path: "layers[0].fx.extra", code: "unexpected" });
    expect(withFx({ type: "shiny", color: "red", period_ms: 1800, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.color", code: "color" });
    expect(withFx({ type: "shiny", color: "#e9a23b", period_ms: 999, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.period_ms", code: "range" });
    expect(withFx({ type: "shiny", color: "#e9a23b", period_ms: 10001, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.period_ms", code: "range" });
    expect(withFx({ type: "shiny", color: "#e9a23b", period_ms: 1800.5, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.period_ms", code: "integer" });
    expect(withFx({ type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "up" }).errors)
      .toContainEqual({ path: "layers[0].fx.direction", code: "direction" });
    expect(withFx({ type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000,
      direction: "forward" }).errors).toContainEqual({ path: "layers[0].fx.type", code: "type" });
    expect(withFx({ type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" }, "avatar").errors)
      .toContainEqual({ path: "layers[0].fx", code: "unsupported" });
  });

  it("validates inclusive per-letter and particle effect bounds", () => {
    const text = doc.layers.find((layer) => layer.type === "text")!;
    const shape = {
      id: "particles", type: "shape", name: "Partikel", shape: "rounded", radius_pct: 8,
      fill: { color: "#17181bf0" }, border: null, glow: null,
      x: 10, y: 20, w: 70, h: 40, z: 2, opacity: 1, enter: animation, exit: animation,
      states: ["normal", "neutral"]
    };
    const checkText = (fx: unknown) => validateComposition({ ...doc, layers: [{ ...text, fx }] });
    const checkShape = (fx: unknown) => validateComposition({ ...doc, layers: [{ ...shape, fx }] });

    expect(checkText({ type: "split", duration_ms: 200, direction: "reverse" }).valid).toBe(true);
    expect(checkText({ type: "split", duration_ms: 4000, direction: "forward" }).valid).toBe(true);
    expect(checkText({ type: "split", duration_ms: 199, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.duration_ms", code: "range" });
    expect(checkText({ type: "decrypt", duration_ms: 4001, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.duration_ms", code: "range" });
    expect(checkText({ type: "wave", amplitude_em: 0.05, period_ms: 1000, direction: "reverse" }).valid).toBe(true);
    expect(checkText({ type: "wave", amplitude_em: 0.25, period_ms: 10000, direction: "forward" }).valid).toBe(true);
    expect(checkText({ type: "wave", amplitude_em: 0.049, period_ms: 1600, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.amplitude_em", code: "range" });
    expect(checkText({ type: "wave", amplitude_em: 0.3, period_ms: 1600, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.amplitude_em", code: "range" });
    expect(checkText({ type: "wave", amplitude_em: Number.NaN, period_ms: 1600, direction: "forward" }).errors)
      .toContainEqual({ path: "layers[0].fx.amplitude_em", code: "number" });
    expect(checkShape({ type: "particles", color: "#ffffffaa", count: 4, period_ms: 1000, direction: "down" }).valid).toBe(true);
    expect(checkShape({ type: "particles", color: "#ffffffaa", count: 24, period_ms: 10000, direction: "up" }).valid).toBe(true);
    expect(checkShape({ type: "particles", color: "#ffffffaa", count: 3, period_ms: 4000, direction: "up" }).errors)
      .toContainEqual({ path: "layers[0].fx.count", code: "range" });
    expect(checkShape({ type: "particles", color: "#ffffffaa", count: 12, period_ms: 10001, direction: "up" }).errors)
      .toContainEqual({ path: "layers[0].fx.period_ms", code: "range" });
  });

  it("resolves legacy text without effects and preserves Aurora on a neutral shape", () => {
    const text = doc.layers.find((layer) => layer.type === "text")!;
    const shape = {
      id: "surface", type: "shape", name: "Fläche", shape: "rounded", radius_pct: 8,
      fill: { color: "#17181bf0" }, border: null, glow: null,
      x: 10, y: 20, w: 70, h: 40, z: 2, opacity: 1, enter: animation, exit: animation,
      states: ["normal", "neutral"], fx: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "forward" }
    };
    const mixed = { ...doc, layers: [text, shape] as unknown as AlertDocument["layers"] };
    const legacy = resolveScene({ ...doc, layers: [text] }, "normal", { type: "channel.follow" });
    const neutral = resolveScene(mixed, "neutral", {
      type: "channel.cheer", isAnonymous: true,
      placeholders: { name: "Private Viewer", message: "Private Message" }
    });

    expect(legacy.layers[0]).not.toHaveProperty("fx");
    expect(neutral.layers.map((layer) => layer.id)).toEqual(["surface"]);
    expect(neutral.layers[0]?.fx).toEqual(shape.fx);
    expect(JSON.stringify(neutral)).not.toContain("Private Viewer");
    expect(JSON.stringify(neutral)).not.toContain("Private Message");
  });

  it("keeps absent placeholders empty when resolving a live event", () => {
    const liveDoc: AlertDocument = {
      ...doc,
      layers: doc.layers.map((layer) => layer.type === "text" && layer.id === "event"
        ? { ...layer, text: "{count}|{viewers}|{name}|{unknown}" }
        : layer)
    };
    const scene = resolveScene(liveDoc, "normal", {
      type: "channel.subscription.message", placeholders: {}
    });

    expect(scene.layers.find((layer) => layer.id === "event")?.text).toBe("|||");
  });

  it("rejects non-positive and oversized layer dimensions at their geometry paths", () => {
    const layer = doc.layers[1]!;
    const zeroWidth = { ...doc, layers: [{ ...layer, w: 0 }] };
    const oversizedHeight = { ...doc, layers: [{ ...layer, h: 151 }] };
    expect(validateComposition(zeroWidth).errors).toContainEqual({ path: "layers[0].w", code: "geometry" });
    expect(validateComposition(oversizedHeight).errors).toContainEqual({ path: "layers[0].h", code: "geometry" });
  });

  it("validates and resolves CSS shape layers in normal and neutral states", () => {
    const shape = {
      id: "surface", type: "shape", name: "Fläche", shape: "rounded", radius_pct: 12,
      fill: { gradient: { from: "#17181bcc", to: "#292c31cc", angle: 150 } },
      border: { color: "#e9a23b", width_pct: 0.4 },
      glow: { color: "#e9a23b66", blur_pct: 2, spread_pct: 0.5 },
      x: 10, y: 20, w: 70, h: 40, z: 2, opacity: 1, enter: animation, exit: animation,
      states: ["normal", "neutral"]
    };
    const shapeDoc = { ...doc, layers: [shape] } as unknown as AlertDocument;

    expect(validateComposition(shapeDoc).valid).toBe(true);
    expect(resolveScene(shapeDoc, "normal", { type: "channel.follow" }).layers[0]).toMatchObject({
      id: "surface", type: "shape", shape: "rounded", radius_pct: 12,
      fill: shape.fill, border: shape.border, glow: shape.glow
    });
    expect(resolveScene(shapeDoc, "neutral", { type: "channel.cheer" }).layers.map((layer) => layer.id)).toEqual(["surface"]);
    expect(resolveScene(shapeDoc, "normal", { type: "channel.follow" }).layers[0]).not.toHaveProperty("fit");
  });

  it("keeps avatar and circle render bounds square and centered on a 16:9 canvas", () => {
    const avatar = doc.layers[0];
    if (avatar?.type !== "avatar") throw new Error("avatar fixture required");
    const circle = {
      id: "circle", type: "shape", name: "Kreis", shape: "circle", fill: { color: "#ffffff" },
      border: null, glow: null, x: 25, y: 35, w: 30, h: 30, z: 2, opacity: 1,
      enter: animation, exit: animation, states: ["normal"]
    } as const;
    const scene = resolveScene({ ...doc, layers: [avatar, circle] as unknown as AlertDocument["layers"] },
      "normal", { type: "channel.follow", avatarUrl: "https://cdn.example/avatar.png" },
    { canvas: { w: 1920, h: 1080 } });
    const resolvedAvatar = scene.layers.find((layer) => layer.id === "avatar")!;
    const resolvedCircle = scene.layers.find((layer) => layer.id === "circle")!;

    for (const [resolved, original] of [[resolvedAvatar, avatar], [resolvedCircle, circle]] as const) {
      expect(resolved.w * scene.canvas.w).toBeCloseTo(resolved.h * scene.canvas.h);
      expect(resolved.x + resolved.w / 2).toBeCloseTo(original.x + original.w / 2);
      expect(resolved.y + resolved.h / 2).toBeCloseTo(original.y + original.h / 2);
    }
  });

  it("keeps legacy frame-less documents on the supplied scene canvas", () => {
    const scene = resolveScene(doc, "normal", { type: "channel.follow" }, { canvas: { w: 1280, h: 720 } });

    expect(scene.canvas).toEqual({ w: 1280, h: 720 });
    expect(scene).not.toHaveProperty("place");
  });

  it("resolves a frame as the canvas and carries its placement in scene coordinates", () => {
    const framed = { ...doc, frame: { w: 800, h: 200, x: 10, y: 80, sw: 50 } } as unknown as AlertDocument;
    const scene = resolveScene(framed, "normal", { type: "channel.follow", avatarUrl: "https://cdn.example/avatar.png" },
      { canvas: { w: 1920, h: 1080 } });

    expect(scene.canvas).toEqual({ w: 800, h: 200 });
    expect(scene.place).toEqual({ scene: { w: 1920, h: 1080 }, x: 10, y: 80, sw: 50 });
    const avatar = scene.layers.find((layer) => layer.id === "avatar")!;
    expect(avatar.w * scene.canvas.w).toBeCloseTo(avatar.h * scene.canvas.h);
  });

  it("validates the optional frame and spoken-text fields", () => {
    const frame = { w: 800, h: 200, x: 10, y: 80, sw: 50 };
    expect(validateComposition({ ...doc, frame }).valid).toBe(true);
    expect(validateComposition({ ...doc, frame: { w: 800, h: 200, x: 10, y: 80 } }).errors)
      .toContainEqual({ path: "frame", code: "frame" });
    expect(validateComposition({ ...doc, frame: { ...frame, extra: true } }).errors)
      .toContainEqual({ path: "frame", code: "frame" });
    expect(validateComposition({ ...doc, frame: { ...frame, w: 800.5 } }).errors)
      .toContainEqual({ path: "frame", code: "frame" });
    expect(validateComposition({ ...doc, frame: null }).errors)
      .toContainEqual({ path: "frame", code: "frame" });
    expect(validateComposition({ ...doc, tts: { ...doc.tts, text: null } }).valid).toBe(true);
    expect(validateComposition({ ...doc, tts: { ...doc.tts, text: "x".repeat(200) } }).valid).toBe(true);
    expect(validateComposition({ ...doc, tts: { ...doc.tts, text: "x".repeat(201) } }).errors)
      .toContainEqual({ path: "tts.text", code: "text_length" });
    expect(validateComposition({ ...doc, tts: { ...doc.tts, text: 42 } }).errors)
      .toContainEqual({ path: "tts.text", code: "text_length" });
  });

  it("validates layer timing", () => {
    const place = { x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: animation, exit: animation, states: ["normal"] };
    const text = doc.layers.find((layer) => layer.id === "personal")!;
    const speaker = doc.layers.find((layer) => layer.type === "speaking")!;
    const layers = [
      { id: "video", type: "video", name: "Video", media_id: 1, audio: false, loop: false, fit: "cover", ...place },
      { id: "image", type: "image", name: "Bild", media_id: 2, fit: "cover", ...place },
      text,
      doc.layers.find((layer) => layer.type === "avatar")!,
      { id: "shape", type: "shape", name: "Fläche", shape: "rect", fill: null, border: null, glow: null, ...place }
    ];
    const check = (layer: object, fields: object) => validateComposition({ ...doc, layers: [{ ...layer, ...fields }] });
    const valid = { valid: true, errors: [] };

    expect(doc.tts.enabled).toBe(false);
    for (const layer of layers) {
      expect(check(layer, { start: "after_voice" })).toEqual(valid);
      expect(check(layer, { end: "with_voice" })).toEqual(valid);
      expect(check(layer, { start: "after_voice", end: "with_voice" }).errors)
        .toEqual([{ path: "layers[0]", code: "layer_timing_conflict" }]);
    }
    for (const value of ["immediate", "with_voice", "", null, 0, true, undefined]) {
      expect(check(text, { start: value }).errors).toEqual([{ path: "layers[0].start", code: "layer_timing" }]);
    }
    for (const value of ["immediate", "after_voice", "", null, 0, true, undefined]) {
      expect(check(text, { end: value }).errors).toEqual([{ path: "layers[0].end", code: "layer_timing" }]);
    }
    expect(check(text, { start: "after_voice", end: "immediate" }).errors)
      .toEqual([{ path: "layers[0].end", code: "layer_timing" }]);

    for (const value of ["after_voice", "immediate", null, undefined]) {
      expect(check(speaker, { start: value }).errors).toEqual([{ path: "layers[0].start", code: "unsupported" }]);
      expect(check(speaker, { end: value }).errors).toEqual([{ path: "layers[0].end", code: "unsupported" }]);
    }
    expect(check(speaker, { start: "after_voice", end: "with_voice" }).errors).toEqual([
      { path: "layers[0].start", code: "unsupported" },
      { path: "layers[0].end", code: "unsupported" }
    ]);
  });

  it("reports shape validation errors at the field paths", () => {
    const base = {
      id: "surface", type: "shape", name: "Fläche", shape: "rounded", radius_pct: 12,
      fill: null, border: null, glow: null,
      x: 10, y: 20, w: 70, h: 40, z: 2, opacity: 1, enter: animation, exit: animation,
      states: ["normal"]
    };
    const validateLayer = (layer: Record<string, unknown>) => validateComposition({ ...doc, layers: [layer] });

    expect(validateLayer({ ...base, radius_pct: 50.1 }).errors).toContainEqual({ path: "layers[0].radius_pct", code: "range" });
    expect(validateLayer({ ...base, fill: { gradient: { from: "#ffffff", to: "#00000a", angle: 360 } } }).errors)
      .toContainEqual({ path: "layers[0].fill", code: "fill" });
    expect(validateLayer({ ...base, border: { color: "#ffffff", width_pct: 0 } }).errors)
      .toContainEqual({ path: "layers[0].border", code: "border" });
    expect(validateLayer({ ...base, glow: { color: "#ffffff", blur_pct: 11, spread_pct: 0 } }).errors)
      .toContainEqual({ path: "layers[0].glow", code: "glow" });
    expect(validateLayer({ ...base, shape: "rect", radius_pct: 2 }).errors)
      .toContainEqual({ path: "layers[0].radius_pct", code: "unexpected" });
    expect(validateLayer({ ...base, fit: "cover" }).errors).toContainEqual({ path: "layers[0].fit", code: "unexpected" });
    expect(validateLayer({ ...base, media_id: 4 }).errors).toContainEqual({ path: "layers[0].media_id", code: "unexpected" });
    const manyShapes = Array.from({ length: 25 }, (_unused, index) => ({ ...base, id: `shape_${String(index)}` }));
    expect(validateComposition({ ...doc, layers: manyShapes }).errors).toContainEqual({ path: "layers", code: "too_many_layers" });
  });

  it("keeps avatar rings optional for existing documents and resolves configured rings", () => {
    expect(validateComposition(doc).valid).toBe(true);
    const avatar = doc.layers[0];
    if (avatar?.type !== "avatar") throw new Error("avatar fixture required");
    const ringDoc = { ...doc, layers: [{ ...avatar, ring: { color: "#e9a23b", width_pct: 0.6 } }] } as unknown as AlertDocument;

    expect(validateComposition(ringDoc).valid).toBe(true);
    expect(resolveScene(ringDoc, "normal", { type: "channel.follow", avatarUrl: "https://cdn.example/avatar.png" })
      .layers[0]).toMatchObject({ ring: { color: "#e9a23b", width_pct: 0.6 } });
    const invalidRingDoc = { ...ringDoc, layers: [{ ...(ringDoc.layers[0] as unknown as Record<string, unknown>), ring: { color: "#fff", width_pct: 0 } }] };
    expect(validateComposition(invalidRingDoc).errors).toContainEqual({ path: "layers[0].ring", code: "ring" });
  });

  it("resolves placeholders and sorts layers by z then source position", () => {
    const scene = resolveScene(doc, "normal", {
      type: "channel.raid",
      avatarUrl: "https://cdn.example/avatar.png",
      placeholders: { name: "Mira", message: "Hallo", viewers: 42, tier: "Stufe 1", count: 10 }
    });

    expect(scene.layers.map((layer) => layer.id)).toEqual(["avatar", "personal", "event", "viewer", "speaker"]);
    expect(scene.layers.find((layer) => layer.id === "event")?.text)
      .toBe("Mira raidet mit 42 Zuschauern Hallo 42 Stufe 1 10");
    expect(scene.layers.find((layer) => layer.id === "avatar")?.fit).toBe("cover");
    expect(scene.canvas).toEqual({ w: 1920, h: 1080 });
  });

  it("uses the event-specific phrase in preview scenes", () => {
    const normal = resolveScene(doc, "normal", {
      type: "channel.raid", placeholders: { name: "Mira", viewers: 24 }
    });
    expect(normal.layers.find((layer) => layer.id === "event")?.text).toContain("raidet mit 24 Zuschauern");
  });

  it("reports a second main text layer with its path", () => {
    const main = doc.layers.find((layer) => layer.type === "text" && layer.role === "main")!;
    const duplicate = { ...main, id: "second_main" };
    expect(validateComposition({ ...doc, layers: [...doc.layers, duplicate] }).errors)
      .toContainEqual({ path: "layers", code: "multiple_main_layers" });
  });

  it("renders accepted Claude text literally without expanding placeholder syntax", () => {
    const aiDoc = { ...doc, ai: { enabled: true, prompt: "Begrüße" } };
    const scene = resolveScene(aiDoc, "normal", {
      type: "channel.chat.message",
      placeholders: { name: "Mira", message: "viewer message" }
    }, { aiText: "Claude says {message} to {user}" });

    expect(scene.layers.find((layer) => layer.id === "event")?.text).toBe("Claude says {message} to {user}");
  });

  it("removes personal and viewer text from neutral scenes", () => {
    const scene = resolveScene(doc, "neutral", {
      type: "channel.cheer",
      placeholders: { name: "Viewer Secret", event: "schenkt Bits", message: "private message" }
    });
    const serialized = JSON.stringify(scene);

    expect(scene.layers.map((layer) => layer.id)).toEqual(["neutral"]);
    expect(serialized).not.toContain("Viewer Secret");
    expect(serialized).not.toContain("private message");
  });

  it("drops the command from the event phrase of a blocked viewer", () => {
    const scene = resolveScene({ ...doc, layers: doc.layers.map((layer) => layer.id === "neutral" && layer.type === "text"
      ? { ...layer, text: "{name} {event}" } : layer) }, "normal", {
      type: "channel.chat.message",
      blocked: true,
      placeholders: { name: "Blocked Name", command: "!geheim", event: "schreibt !geheim" }
    });

    expect(scene.layers.find((layer) => layer.id === "neutral")?.text).toBe("schreibt im Chat");
    expect(JSON.stringify(scene)).not.toContain("geheim");
    expect(JSON.stringify(scene)).not.toContain("Blocked Name");
  });

  it("rejects array values for enum fields", () => {
    const invalid = {
      ...doc,
      duration: { ...doc.duration, mode: ["fixed"] }
    };

    expect(validateComposition(invalid).valid).toBe(false);
  });

  it("uses the tier label once in subscribe phrases and omits an empty tier", () => {
    const subscribeDoc: AlertDocument = {
      ...doc,
      layers: doc.layers.map((layer) => layer.type === "text" && layer.id === "event"
        ? { ...layer, text: "{name} {event}" }
        : layer)
    };
    const withTier = resolveScene(subscribeDoc, "normal", {
      type: "channel.subscribe",
      placeholders: { name: "Mira", tier: "Stufe 1" }
    });
    const withoutTier = resolveScene(subscribeDoc, "normal", { type: "channel.subscribe", placeholders: { name: "Mira" } });

    expect(withTier.layers.find((layer) => layer.id === "event")?.text).toBe("Mira hat abonniert (Stufe 1)");
    expect(withoutTier.layers.find((layer) => layer.id === "event")?.text).toBe("Mira hat abonniert");
  });

  it("resolves the §7.6 scene fields and media URLs", () => {
    const mediaDoc: AlertDocument = {
      ...doc,
      sound_media_id: 9,
      tts: { ...doc.tts, enabled: true },
      layers: [
        {
          id: "image", type: "image", name: "Image", media_id: 4, fit: "contain", x: 0, y: 0, w: 100, h: 100,
          z: 0, opacity: 1, enter: animation, exit: animation, states: ["normal"]
        }
      ]
    };
    const scene = resolveScene(mediaDoc, "normal", { type: "channel.follow" }, {
      mediaUrls: new Map([[4, { url: "/media/image.png", kind: "image" }]]),
      soundUrl: "/media/chime.mp3",
      ttsUrl: "/media/voice.mp3",
      mediaDurations: new Map([[9, 250]]),
      ttsMs: 4_000
    });
    const wireScene = scene as unknown as Record<string, unknown>;
    const layers = scene.layers as unknown as Array<Record<string, unknown>>;

    expect(wireScene).toMatchObject({
      visual_ms: 4_000,
      visible_ms: 6_250,
      volume: 0.8,
      sound: { url: "/media/chime.mp3" },
      tts: { url: "/media/voice.mp3", start_ms: 250, ms: 4_000 }
    });
    expect(layers[0]?.media).toEqual({ url: "/media/image.png", kind: "image" });
    expect(layers[0]).not.toHaveProperty("media_id");
  });

  it("keeps the scene shape without exact: no sound.ms, no start_wait_ms, 60 s limit", () => {
    const plain = { ...doc, sound_media_id: 9, tts: { ...doc.tts, enabled: true } };
    const scene = resolveScene(plain, "normal", { type: "channel.follow" }, {
      soundUrl: "/media/chime.mp3", ttsUrl: "/media/voice.mp3", ttsMs: 70_000
    });
    expect(scene.visible_ms).toBe(60_000);
    expect(scene.sound).toEqual({ url: "/media/chime.mp3" });
    expect(scene).not.toHaveProperty("start_wait_ms");
  });

  describe("media list and exact duration", () => {
    const kinds = new Map<number, string>([[1, "video"], [2, "image"], [3, "audio"], [4, "video"], [5, "image"]]);
    const base = { x: 0, y: 0, w: 50, h: 50, z: 1, fit: "cover" as const, opacity: 1, enter: animation, exit: animation, states: ["normal" as const] };
    const withLayers = (...layers: AlertDocument["layers"]): AlertDocument => ({ ...doc, layers: [...doc.layers, ...layers] });
    const video = (ids: number[], extra: object = {}): AlertDocument["layers"][number] => ({
      id: "clip", type: "video", name: "Clip", media_id: ids[0] ?? 1, audio: false, loop: false, ...base, media_list: { ids }, ...extra
    } as AlertDocument["layers"][number]);
    const codes = (document: unknown): string[] => validateComposition(document, kinds).errors.map((issue) => `${issue.path}:${issue.code}`);

    it("nimmt gemischte Liste mit Video und GIF an", () => {
      expect(validateComposition(withLayers(video([1, 2, 4])), kinds)).toEqual({ valid: true, errors: [] });
      const images = { ...video([2, 5]), type: "image" as const, media_id: 2 };
      delete (images as { audio?: boolean }).audio;
      delete (images as { loop?: boolean }).loop;
      expect(codes(withLayers(images as AlertDocument["layers"][number]))).toEqual([]);
    });

    it("Sound in der Liste meldet media_kind", () => {
      expect(codes(withLayers(video([1, 3])))).toContain(`layers[${doc.layers.length}].media_list:media_kind`);
      expect(codes(withLayers(video([1, 99])))).toContain(`layers[${doc.layers.length}].media_list:media_kind`);
    });

    it("lehnt leere Liste, Duplikate und 101 Einträge ab", () => {
      const path = `layers[${doc.layers.length}].media_list:media_list`;
      expect(codes(withLayers(video([1], { media_list: { ids: [] } })))).toContain(path);
      expect(codes(withLayers(video([1, 1])))).toContain(path);
      expect(codes(withLayers(video([1], { media_list: { ids: [1, 0] } })))).toContain(path);
      expect(codes(withLayers(video([1], { media_list: [1] })))).toContain(path);
      const many = Array.from({ length: 101 }, (_, index) => index + 1);
      expect(validateComposition(withLayers(video(many))).errors.map((issue) => issue.code)).toContain("media_list");
      const hundred = many.slice(0, 100);
      expect(validateComposition(withLayers(video(hundred))).valid).toBe(true);
    });

    it("zweite Liste meldet multiple_media_lists", () => {
      const second = { ...video([4]), id: "clip2" };
      const index = doc.layers.length + 1;
      expect(codes(withLayers(video([1]), second))).toContain(`layers[${index}].media_list:multiple_media_lists`);
    });

    it("Typ und media_id müssen zur Liste passen", () => {
      const at = doc.layers.length;
      expect(codes(withLayers(video([1, 2], { type: "image" })))).toContain(`layers[${at}].type:media_list_type`);
      expect(codes(withLayers(video([2, 5])))).toContain(`layers[${at}].type:media_list_type`);
      expect(codes(withLayers(video([2, 1], { media_id: 2 })))).toContain(`layers[${at}].media_id:media_list_primary`);
      expect(codes(withLayers(video([2, 1], { media_id: 1 })))).toEqual([]);
    });

    it("media_list an Text-, Form- und Avatar-Ebenen meldet media_list_type", () => {
      const at = doc.layers.length;
      const extras = { id: "x", name: "X", ...base, media_list: { ids: [1] } };
      const text = { ...doc.layers.find((layer) => layer.type === "text")!, ...extras };
      const shape = { type: "shape", shape: "rect", ...extras };
      const avatar = { ...doc.layers.find((layer) => layer.type === "avatar")!, ...extras };
      for (const layer of [text, shape, avatar]) {
        expect(codes(withLayers(layer as AlertDocument["layers"][number])), layer.type)
          .toContain(`layers[${at}].media_list:media_list_type`);
      }
    });

    it("ohne mediaKinds wird der Inhalt der Liste nicht geprüft", () => {
      const unknownIds = video([77, 3, 99], { type: "image", media_id: 5 });
      expect(validateComposition(withLayers(unknownIds)).errors).toEqual([]);
      expect(codes(withLayers(unknownIds))).not.toEqual([]);
    });

    it("vorgemerktes Medium in der Liste wird abgelehnt", () => {
      const live = new Map<number, string>([[1, "video"]]);
      const result = validateComposition(withLayers(video([1, 2])), live);
      expect(result.errors).toContainEqual({ path: `layers[${doc.layers.length}].media_list`, code: "media_kind" });
    });

    it("exact-Grenzen 999/1000/30000/30001 und max_ms ≠ 30000", () => {
      const exact = (min: number, max: number, extra: object = {}): AlertDocument => ({
        ...doc, duration: { mode: "media", min_ms: min, max_ms: max, exact: true, ...extra } as AlertDocument["duration"]
      });
      expect(validateComposition(exact(999, 30_000)).errors).toContainEqual({ path: "duration", code: "exact_duration" });
      expect(validateComposition(exact(1_000, 30_000)).valid).toBe(true);
      expect(validateComposition(exact(30_000, 30_000)).valid).toBe(true);
      expect(validateComposition(exact(30_001, 30_000)).valid).toBe(false);
      expect(validateComposition(exact(30_001, 30_001)).errors).toContainEqual({ path: "duration", code: "exact_duration" });
      expect(validateComposition(exact(2_000, 20_000)).errors).toContainEqual({ path: "duration", code: "exact_duration" });
      expect(validateComposition(exact(2_000, 30_000, { exact: false })).errors).toContainEqual({ path: "duration.exact", code: "exact_duration" });
      const fixed = { ...doc, duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000, exact: true } } as AlertDocument;
      expect(validateComposition(fixed).valid).toBe(true);
    });

    it("Dokument ohne neue Felder bleibt gültig und unverändert", () => {
      const copy = structuredClone(doc);
      expect(validateComposition(copy, kinds).valid).toBe(true);
      expect(copy).toEqual(doc);
      const plain = withLayers({ ...video([1]), media_list: undefined } as unknown as AlertDocument["layers"][number]);
      delete (plain.layers[plain.layers.length - 1] as { media_list?: unknown }).media_list;
      expect(validateComposition(plain, kinds).valid).toBe(true);
    });
  });
});

describe("trimmed videos in the scene", () => {
  const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  const place = { x: 0, y: 0, w: 50, h: 50, z: 1, fit: "cover" as const, opacity: 1, enter: still, exit: still,
    states: ["normal" as const] };
  const clipLayer = (mediaId: number, patch: Partial<VideoLayer> = {}): VideoLayer => ({
    id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: false, loop: false, ...place, ...patch });
  const imageLayer = { id: "still", type: "image", name: "Still", media_id: 2, ...place, z: 2 } as AlertDocument["layers"][number];
  const urls = new Map([[1, { url: "/media/clip.mp4", kind: "video" as const }], [2, { url: "/media/still.png", kind: "image" as const }],
    [3, { url: "/media/other.mp4", kind: "video" as const }]]);
  const sceneDoc = (layers: AlertDocument["layers"], duration: AlertDocument["duration"], patch: Partial<AlertDocument> = {}): AlertDocument =>
    ({ ...doc, layers, duration, ...patch });
  const exact: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
  const fixed = (ms: number): AlertDocument["duration"] => ({ mode: "fixed", min_ms: ms, max_ms: ms });

  it("carries the trim of a video layer through resolveScene and never onto an image", () => {
    const scene = resolveScene(sceneDoc([clipLayer(1), imageLayer], fixed(6_000)), "normal", { type: "channel.follow" }, {
      mediaUrls: urls, mediaTrims: new Map([[1, { start_ms: 2_000, end_ms: 8_000 }], [2, { start_ms: 1_000, end_ms: null }]])
    });
    expect(scene.layers.find((layer) => layer.id === "clip")?.media).toEqual({ url: "/media/clip.mp4", kind: "video",
      trim: { start_ms: 2_000, end_ms: 8_000 } });
    expect(scene.layers.find((layer) => layer.id === "still")?.media).toEqual({ url: "/media/still.png", kind: "image" });
    const untrimmed = resolveScene(sceneDoc([clipLayer(1)], fixed(6_000)), "normal", { type: "channel.follow" }, { mediaUrls: urls });
    expect(untrimmed.layers[0]?.media).toEqual({ url: "/media/clip.mp4", kind: "video" });
  });

  it("reserves time for the jump to a trimmed start inside the 60 s limit", () => {
    const withStart = resolveScene(sceneDoc([clipLayer(1)], fixed(60_000)), "normal", { type: "channel.follow" }, {
      mediaUrls: urls, mediaTrims: new Map([[1, { start_ms: 2_000, end_ms: null }]]) });
    expect(withStart).toMatchObject({ visual_ms: 60_000, visible_ms: 56_000, start_wait_ms: 2_000, audio_end_ms: 56_000 });
    const endOnly = resolveScene(sceneDoc([clipLayer(1)], fixed(60_000)), "normal", { type: "channel.follow" }, {
      mediaUrls: urls, mediaTrims: new Map([[1, { start_ms: 0, end_ms: 4_000 }]]) });
    expect(endOnly.visible_ms).toBe(60_000);
    expect(endOnly).not.toHaveProperty("start_wait_ms");
    expect(endOnly).not.toHaveProperty("audio_end_ms");
  });

  it("marks an uncertain end only for an exact duration", () => {
    const options = { mediaUrls: urls, endUncertain: true };
    expect(resolveScene(sceneDoc([clipLayer(1)], exact), "normal", { type: "channel.follow" }, { ...options, visualMs: 10_000 }))
      .toMatchObject({ end_uncertain: true, start_wait_ms: 2_000 });
    expect(resolveScene(sceneDoc([clipLayer(1)], fixed(6_000)), "normal", { type: "channel.follow" }, options))
      .not.toHaveProperty("end_uncertain");
    expect(resolveScene(sceneDoc([clipLayer(1)], exact), "normal", { type: "channel.follow" }, { mediaUrls: urls, visualMs: 10_000 }))
      .not.toHaveProperty("end_uncertain");
  });

  it("names the layers that may end the visible phase early", () => {
    const earlyEnd = { layers: ["clip"], min_ms: 4_000 };
    const scene = resolveScene(sceneDoc([clipLayer(1)], exact), "normal", { type: "channel.follow" },
      { mediaUrls: urls, visualMs: 10_000, endUncertain: true, earlyEnd });
    expect(scene).toMatchObject({ end_uncertain: true, early_end: earlyEnd });
    // Only together with an uncertain end of an exact duration.
    expect(resolveScene(sceneDoc([clipLayer(1)], exact), "normal", { type: "channel.follow" },
      { mediaUrls: urls, visualMs: 10_000, earlyEnd })).not.toHaveProperty("early_end");
    expect(resolveScene(sceneDoc([clipLayer(1)], fixed(6_000)), "normal", { type: "channel.follow" },
      { mediaUrls: urls, endUncertain: true, earlyEnd })).not.toHaveProperty("early_end");
  });

  describe("applySceneTrim", () => {
    interface Case {
      doc: AlertDocument;
      media: Record<number, TrimSource>;
      tts?: number;
    }
    const video = (duration_ms: number | null, trim_start_ms: number | null = null, trim_end_ms: number | null = null): TrimSource =>
      ({ kind: "video", duration_ms, trim_start_ms, trim_end_ms });
    const untrimmedOf = (source: TrimSource): TrimSource => ({ kind: source.kind, duration_ms: source.duration_ms ?? null });

    /** The scene as the server builds it with the given media; `trimmed` decides whether the trims count. */
    function build(test: Case, trimmed: boolean): { scene: ResolvedScene; deadlineMs: number } {
      const durations = new Map<number, number>();
      const clips = new Map<number, ClipLength>();
      const trims = new Map<number, MediaTrim>();
      for (const [id, source] of Object.entries(test.media)) {
        const media = trimmed ? source : untrimmedOf(source);
        const clip = clipLength(media);
        clips.set(Number(id), clip);
        if (clip.state !== "unknown") durations.set(Number(id), clip.ms);
        const trim = mediaTrim(media);
        if (trim) trims.set(Number(id), trim);
      }
      const list = findMediaListLayer(test.doc);
      const choice = list ? { layer_id: list.id, media_id: list.media_id, kind: "video" as const } : null;
      const visual = exactVisual(test.doc, choice, "normal", clips);
      const options: ResolveSceneOptions = { mediaUrls: urls, mediaDurations: durations, mediaTrims: trims,
        soundUrl: "/media/sound.mp3",
        ...(visual ? { visualMs: visual.ms, endUncertain: visual.uncertain, ...(visual.earlyEnd ? { earlyEnd: visual.earlyEnd } : {}) } : {}),
        ...(test.tts ? { ttsUrl: "/media/tts.mp3", ttsMs: test.tts } : {}) };
      const scene = resolveScene(applyMediaChoice(test.doc, choice), "normal", { type: "channel.follow" }, options);
      const files = Math.max(0, ...Object.values(test.media).map((media) => media.duration_ms ?? 0));
      return { scene, deadlineMs: sceneDeadlineMs(scene, visual !== undefined, files) };
    }

    const tts = { ...doc.tts, enabled: true };
    const cases: Array<[string, Case]> = [
      ["exact duration", { doc: sceneDoc([clipLayer(1)], exact), media: { 1: video(20_000, 2_000, 8_000) } }],
      ["exact duration with an uncertain end", { doc: sceneDoc([clipLayer(1)], exact), media: { 1: video(null, 0, 10_000) } }],
      ["uncertain end next to a certain video", { doc: sceneDoc([clipLayer(1), { ...clipLayer(3), id: "other" }], exact),
        media: { 1: video(null, 0, 10_000), 3: video(4_000) } }],
      ["fixed duration", { doc: sceneDoc([clipLayer(1)], fixed(60_000)), media: { 1: video(20_000, 2_000, null) } }],
      ["media list entry", { doc: sceneDoc([clipLayer(1, { media_list: { ids: [1, 3] } })], exact),
        media: { 1: video(20_000, 4_000, 9_000), 3: video(12_000) } }],
      ["repeated short clip", { doc: sceneDoc([clipLayer(1, { loop: true })], exact), media: { 1: video(20_000, 1_000, 3_000) } }],
      ["sound of fixed length", { doc: sceneDoc([clipLayer(1)], exact, { sound_media_id: 9 }), media: { 1: video(20_000, 2_000, 8_000) } }],
      ["speech longer than the clip", { doc: sceneDoc([clipLayer(1), { ...imageLayer }], exact, { tts }),
        media: { 1: video(20_000, 2_000, 4_000) }, tts: 12_000 }],
      ["speech and sound without exact", { doc: sceneDoc([clipLayer(1)], fixed(60_000), { tts, sound_media_id: 9 }),
        media: { 1: video(20_000, 2_000, null) }, tts: 58_000 }]
    ];

    it.each(cases)("builds the trimmed scene from the untrimmed one (%s)", (_name, test) => {
      const untrimmed = build(test, false);
      const trimmed = build(test, true);
      const trim = sceneTrimFromScene(trimmed.scene, trimmed.deadlineMs, (id) => id === "clip" ? 6_000 : null)!;
      expect(trim).not.toBeNull();
      const stored = JSON.parse(JSON.stringify({ scene: untrimmed.scene, trim })) as { scene: ResolvedScene; trim: unknown };
      const parsed = parseSceneTrim(stored.trim)!;
      expect(parsed).toEqual(trim);
      expect(JSON.parse(JSON.stringify(applySceneTrim(stored.scene, parsed)))).toEqual(JSON.parse(JSON.stringify(trimmed.scene)));
      expect(applySceneTrim(untrimmed.scene, trim)).toEqual(trimmed.scene);
      // The stored scene itself stays untrimmed.
      expect(stored.scene.layers.every((layer) => layer.media?.trim === undefined)).toBe(true);
    });

    it("keeps the layers that may end early in the stored record", () => {
      const test = cases.find(([name]) => name === "uncertain end next to a certain video")![1];
      const trimmed = build(test, true);
      expect(trimmed.scene).toMatchObject({ end_uncertain: true, early_end: { layers: ["clip"], min_ms: 4_000 } });
      const trim = sceneTrimFromScene(trimmed.scene, trimmed.deadlineMs, () => null)!;
      expect(trim.early_end).toEqual({ layers: ["clip"], min_ms: 4_000 });
      expect(build(test, false).scene).not.toHaveProperty("early_end");
      // A record stored before the field existed keeps the uncertain end but names no layer: no early end.
      const older: Partial<typeof trim> = { ...trim };
      delete older.early_end;
      const applied = applySceneTrim(build(test, false).scene, parseSceneTrim(JSON.parse(JSON.stringify(older)))!);
      expect(applied.end_uncertain).toBe(true);
      expect(applied).not.toHaveProperty("early_end");
    });

    it("keeps speech, sound and every field it does not own", () => {
      const test = cases.find(([name]) => name === "speech and sound without exact")![1];
      const untrimmed = build(test, false).scene;
      const trimmed = build(test, true);
      const trim = sceneTrimFromScene(trimmed.scene, trimmed.deadlineMs, () => 18_000)!;
      expect(trim).toEqual({ layers: [{ id: "clip", start_ms: 2_000, end_ms: null, ms: 18_000 }], visual_ms: 60_000,
        visible_ms: 56_000, start_wait_ms: 2_000, audio_end_ms: 56_000, end_uncertain: null, early_end: null,
        deadline_ms: 60_000 });
      const applied = applySceneTrim(untrimmed, trim);
      expect(applied.tts).toEqual(untrimmed.tts);
      expect(applied.sound).toEqual({ url: "/media/sound.mp3" });
      expect(untrimmed.layers[0]?.media).not.toHaveProperty("trim");
    });

    it("finds nothing to store for a scene without a trimmed video", () => {
      const { scene, deadlineMs } = build({ doc: sceneDoc([clipLayer(1)], exact), media: { 1: video(20_000) } }, true);
      expect(sceneTrimFromScene(scene, deadlineMs, () => null)).toBeNull();
    });

    it("rejects a malformed stored trim", () => {
      const valid = { layers: [{ id: "clip", start_ms: 0, end_ms: 4_000, ms: 4_000 }], visual_ms: 4_000, visible_ms: 4_000,
        start_wait_ms: null, audio_end_ms: null, end_uncertain: null, deadline_ms: 6_000 };
      // A record without `early_end` (stored before the field existed) never ends early.
      expect(parseSceneTrim(valid)).toEqual({ ...valid, early_end: null });
      const uncertain = { ...valid, end_uncertain: true, early_end: { layers: ["clip"], min_ms: 2_000 } };
      expect(parseSceneTrim(uncertain)).toEqual(uncertain);
      expect(parseSceneTrim({ ...valid, early_end: null })).toEqual({ ...valid, early_end: null });
      for (const broken of [null, "x", [], { ...valid, layers: "x" }, { ...valid, layers: [] }, { ...valid, visible_ms: -1 },
        { ...uncertain, early_end: { layers: [], min_ms: 0 } }, { ...uncertain, early_end: { layers: [3], min_ms: 0 } },
        { ...uncertain, early_end: { layers: ["clip"], min_ms: -1 } }, { ...uncertain, early_end: { layers: ["clip"] } },
        { ...uncertain, early_end: "clip" },
        { ...valid, visible_ms: 61_000 }, { ...valid, deadline_ms: 0 }, { ...valid, start_wait_ms: "2" },
        { ...valid, end_uncertain: false }, { ...valid, layers: [{ id: 3, start_ms: 0, end_ms: null, ms: null }] },
        { ...valid, layers: [{ id: "clip", start_ms: -1, end_ms: null, ms: null }] },
        { ...valid, layers: [{ id: "clip", start_ms: 0, end_ms: 1.5, ms: null }] }]) {
        expect(parseSceneTrim(broken)).toBeNull();
      }
    });
  });
});
