import { describe, expect, it } from "vitest";
import { resolveScene, validateComposition } from "../../src/shared/compose";
import type { AlertDocument } from "../../src/shared/types";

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

  it("clears private placeholders before expanding the neutral event phrase", () => {
    const scene = resolveScene(doc, "normal", {
      type: "channel.cheer",
      blocked: true,
      phrase: "Danke {name}: {message} {args}",
      placeholders: { name: "Blocked Name", message: "Private Message", args: "Private Args" }
    });

    expect(JSON.stringify(scene)).not.toContain("Blocked Name");
    expect(JSON.stringify(scene)).not.toContain("Private Message");
    expect(JSON.stringify(scene)).not.toContain("Private Args");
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
      ttsAt: 250,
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
