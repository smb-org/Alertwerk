import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { COMPOSITION_PRESETS } from "../../src/composition-presets";
import { overlayAnimationStyle, overlayCanvasFit, renderScene, RENDER_SCENE_EFFECTS } from "../../src/stage";
import type { ResolvedLayer, ResolvedScene } from "../../src/shared/types";

const renderSceneWithEffects = renderScene as unknown as (canvas: HTMLElement, scene: ResolvedScene,
  clock?: Parameters<typeof renderScene>[2], effects?: Parameters<typeof renderScene>[3]) => ReturnType<typeof renderScene>;

const noMotion = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

function effectsScene(): ResolvedScene {
  return {
    canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 4000, visible_ms: 7000,
    volume: 0.5, sound: null, tts: { url: "/tts", start_ms: 0, ms: 5000 },
    layers: [
      {
        id: "title", type: "text", x: 10, y: 10, w: 60, h: 20, z: 1, opacity: 1,
        enter: noMotion, exit: noMotion, text: "<b>safe</b> ✨ e\u0301",
        style: { font: "Schibsted Grotesk", weight: 700, size_pct: 10, color: "#ffffff", stroke: null,
          shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null },
        fx: { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" }
      },
      {
        id: "panel", type: "shape", x: 5, y: 35, w: 40, h: 30, z: 0, opacity: 1,
        enter: noMotion, exit: noMotion, shape: "rounded", radius_pct: 8,
        fill: { color: "#17181bf0" }, border: { color: "#e9a23b", width_pct: 0.4 },
        glow: { color: "#e9a23b66", blur_pct: 2, spread_pct: 0.5 },
        fx: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "forward" }
      }
    ]
  };
}

function enableFxCapabilities(window: Window, supports = true): void {
  Object.defineProperty(window, "CSS", { configurable: true, value: { supports: () => supports } });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false }) });
}

describe("shared composition renderer", () => {
  it("returns seek and disposal methods while leaving legacy scenes as their original layers", async () => {
    const window = new Window();
    const canvas = window.document.createElement("div");
    const scene = effectsScene();
    for (const layer of scene.layers) delete layer.fx;

    const result = renderSceneWithEffects(canvas as unknown as HTMLElement, scene);
    expect(typeof result.seekEffects).toBe("function");
    expect(typeof result.disposeEffects).toBe("function");
    expect(result.layers).toHaveLength(2);
    expect(result.seekEffects(400)).toBe(true);
    result.disposeEffects();
    expect(canvas.querySelector("[data-fx-type]")).toBeNull();
    await window.happyDOM.abort();
  });

  it("seeks Shiny and Aurora to fixed frames and holds the exact B frame through the TTS tail", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const canvas = window.document.createElement("div");
    const scene = effectsScene();
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const title = canvas.querySelector('[data-layer-id="title"]') as unknown as HTMLElement;
    const panel = canvas.querySelector('[data-layer-id="panel"]') as unknown as HTMLElement;
    const nativeText = title.querySelector(":scope > span") as unknown as HTMLElement;
    const shinyText = title.querySelector('[data-fx-type="shiny"] span') as unknown as HTMLElement;
    const auroraSheet = panel.querySelector("[data-fx-sheet]") as unknown as HTMLElement;

    expect(nativeText.textContent).toBe("<b>safe</b> ✨ e\u0301");
    expect(title.querySelector("b")).toBeNull();
    expect(rendered.seekEffects(900)).toBe(false);
    expect(shinyText.style.backgroundPosition).toBe("75% 50%");
    expect(shinyText.parentElement?.getAttribute("aria-hidden")).toBe("true");
    expect(auroraSheet.dataset.fxPhase).toBe("0.15");
    const auroraAtB = (rendered.seekEffects(4000), auroraSheet.style.transform);
    expect(rendered.seekEffects(6500)).toBe(true);
    expect(shinyText.style.backgroundPosition).toBe("88.89% 50%");
    expect(auroraSheet.style.transform).toBe(auroraAtB);

    rendered.disposeEffects();
    expect(canvas.querySelector("[data-fx-type]")).toBeNull();
    expect(title.style.color).toBe("#ffffff");
    await window.happyDOM.abort();
  });

  it("reverses the travel direction for Shiny and Aurora", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const scene = effectsScene();
    scene.layers[0]!.fx = { ...scene.layers[0]!.fx!, direction: "reverse" };
    scene.layers[1]!.fx = { ...scene.layers[1]!.fx!, direction: "reverse" };
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    rendered.seekEffects(450);

    const title = canvas.querySelector('[data-layer-id="title"] [data-fx-type="shiny"] span') as unknown as HTMLElement;
    const sheet = canvas.querySelector("[data-fx-sheet]") as unknown as HTMLElement;
    expect(title.style.backgroundPosition).toBe("62.5% 50%");
    expect(sheet.style.transform).toBe("translateX(-3.75%)");
    rendered.disposeEffects();
    await window.happyDOM.abort();
  });

  it("keeps the native text fill visible beneath an alpha-transparent Shiny highlight", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const scene = effectsScene();
    scene.layers[0]!.fx = { type: "shiny", color: "#e9a23b00", period_ms: 1800, direction: "forward" };
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const title = canvas.querySelector('[data-layer-id="title"]') as unknown as HTMLElement;
    const nativeText = title.querySelector(":scope > span") as unknown as HTMLElement;
    const highlight = title.querySelector('[data-fx-type="shiny"] span') as unknown as HTMLElement;

    // Shiny moves onto a separate transparent copy, leaving the native fill untouched underneath.
    expect(nativeText.style.backgroundImage).toBe("");
    expect(nativeText.style.getPropertyValue("-webkit-text-fill-color")).toBe("");
    expect(highlight.style.backgroundImage.match(/linear-gradient\(/g)).toHaveLength(1);
    expect(highlight.style.backgroundImage).toContain("#e9a23b00");

    rendered.disposeEffects();
    await window.happyDOM.abort();
  });

  it("keeps authored shadows and strokes beneath a shadowless Shiny copy, including the built-in shadowed title preset", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const scene = effectsScene();
    const zeroBlurLayer = scene.layers[0]!;
    zeroBlurLayer.style = {
      ...zeroBlurLayer.style!,
      color: "#ffffff",
      stroke: { color: "#17181b", width_pct: 0.2 },
      shadow: { color: "#17181b", blur_pct: 0, dx_pct: 0, dy_pct: 0 }
    };

    const titlePreset = COMPOSITION_PRESETS.find((preset) => preset.id === "text_title");
    if (!titlePreset || titlePreset.kind !== "layer" || titlePreset.layer.type !== "text") {
      throw new Error("Built-in shadowed title preset is missing.");
    }
    const presetLayer: ResolvedLayer = {
      ...zeroBlurLayer,
      id: "preset-title",
      text: titlePreset.layer.text,
      style: {
        font: titlePreset.layer.font,
        weight: titlePreset.layer.weight,
        size_pct: titlePreset.layer.size_pct,
        color: titlePreset.layer.color,
        stroke: titlePreset.layer.stroke,
        shadow: titlePreset.layer.shadow,
        align: titlePreset.layer.align,
        valign: titlePreset.layer.valign,
        max_lines: titlePreset.layer.max_lines,
        bg: titlePreset.layer.bg
      }
    };
    scene.layers.push(presetLayer);

    const baselineCanvas = window.document.createElement("div");
    const baselineScene = {
      ...scene,
      layers: scene.layers.map((layer) => {
        const baselineLayer = { ...layer };
        delete baselineLayer.fx;
        return baselineLayer;
      })
    };
    renderSceneWithEffects(baselineCanvas as unknown as HTMLElement, baselineScene, { reducedMotion: false });
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    for (const [id, layer] of [["title", zeroBlurLayer], ["preset-title", presetLayer]] as const) {
      const element = canvas.querySelector(`[data-layer-id="${id}"]`) as unknown as HTMLElement;
      const nativeText = element.querySelector(":scope > span") as unknown as HTMLElement;
      const highlight = element.querySelector('[data-fx-type="shiny"] span') as unknown as HTMLElement;
      const baselineText = baselineCanvas.querySelector(`[data-layer-id="${id}"] > span`) as unknown as HTMLElement;

      expect(element.style.textShadow).toContain(layer.style?.shadow?.color);
      expect(element.style.color).toBe(layer.style?.color);
      expect(nativeText.style.cssText).toBe(baselineText.style.cssText);
      expect(nativeText.style.getPropertyValue("-webkit-text-fill-color")).toBe("");
      expect(highlight.textContent).toBe(nativeText.textContent);
      expect(highlight.parentElement?.getAttribute("aria-hidden")).toBe("true");
      expect(highlight.style.textShadow).toBe("none");
      expect(highlight.style.backgroundImage).not.toContain(layer.style?.color ?? "");
    }

    rendered.disposeEffects();
    await window.happyDOM.abort();
  });

  it("aligns Shiny with the padded content box of a wrapping text_message preset", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const messagePreset = COMPOSITION_PRESETS.find((preset) => preset.id === "text_message");
    if (!messagePreset || messagePreset.kind !== "layer" || messagePreset.layer.type !== "text") {
      throw new Error("Built-in padded text_message preset is missing.");
    }
    const message = "A viewer sent this long message that wraps across multiple lines in the padded alert text box.";
    const messageLayer: ResolvedLayer = {
      ...effectsScene().layers[0]!,
      id: "message",
      x: messagePreset.layer.x,
      y: messagePreset.layer.y,
      w: messagePreset.layer.w,
      h: messagePreset.layer.h,
      z: messagePreset.layer.z,
      text: message,
      style: {
        font: messagePreset.layer.font,
        weight: messagePreset.layer.weight,
        size_pct: messagePreset.layer.size_pct,
        color: messagePreset.layer.color,
        stroke: messagePreset.layer.stroke,
        shadow: messagePreset.layer.shadow,
        align: messagePreset.layer.align,
        valign: messagePreset.layer.valign,
        max_lines: messagePreset.layer.max_lines,
        bg: messagePreset.layer.bg
      }
    };
    const scene = effectsScene();
    scene.layers = [messageLayer];
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const element = canvas.querySelector('[data-layer-id="message"]') as unknown as HTMLElement;
    const nativeText = element.querySelector(":scope > span") as unknown as HTMLElement;
    const viewport = element.querySelector('[data-fx-type="shiny"]') as unknown as HTMLElement;
    const highlight = viewport.querySelector("span") as unknown as HTMLElement;

    expect(messagePreset.layer.bg?.pad_pct).toBeGreaterThan(0);
    expect(messageLayer.text).toContain("wraps across multiple lines");
    expect(nativeText.style.width).toBe("100%");
    expect(highlight.style.width).toBe(nativeText.style.width);
    expect(viewport.style.inset).toBe("5px 5px 5px 5px");
    expect(viewport.style.alignItems).toBe(element.style.alignItems);
    expect(viewport.style.justifyContent).toBe(element.style.justifyContent);
    expect(viewport.style.textAlign).toBe(element.style.textAlign);

    rendered.disposeEffects();
    await window.happyDOM.abort();
  });

  it("clips Aurora to the shape padding box and reduces its rounded corner radius", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const scene = effectsScene();
    scene.layers[1]!.h = 20;
    scene.layers[1]!.radius_pct = 30;
    scene.layers[1]!.border = { color: "#e9a23b", width_pct: 5 };
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const viewport = canvas.querySelector('[data-layer-id="panel"] [data-fx-type="aurora"]') as unknown as HTMLElement;

    expect(viewport.style.inset).toBe("0px");
    expect(viewport.style.borderRadius).toBe("5px");

    rendered.disposeEffects();
    await window.happyDOM.abort();
  });

  it("reproduces a direct backward seek and caps an effect at the layer exit window", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const directCanvas = window.document.createElement("div");
    const direct = renderSceneWithEffects(directCanvas as unknown as HTMLElement, effectsScene(), { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    direct.seekEffects(400);
    const directPosition = (directCanvas.querySelector("[data-layer-id=title] [data-fx-type=shiny] span") as unknown as HTMLElement).style.backgroundPosition;

    const seekCanvas = window.document.createElement("div");
    const sequenced = renderSceneWithEffects(seekCanvas as unknown as HTMLElement, effectsScene(), { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    expect(sequenced.seekEffects(0)).toBe(false);
    expect(sequenced.seekEffects(900)).toBe(false);
    const title = seekCanvas.querySelector("[data-layer-id=title] [data-fx-type=shiny] span") as unknown as HTMLElement;
    expect(sequenced.seekEffects(400)).toBe(false);
    expect(title.style.backgroundPosition).toBe(directPosition);

    const exitScene = effectsScene();
    exitScene.layers[0]!.enter = { type: "fade", delay_ms: 300, duration_ms: 250 };
    exitScene.layers[0]!.exit = { type: "fade", delay_ms: 100, duration_ms: 200 };
    exitScene.layers[1]!.exit = { type: "fade", delay_ms: 200, duration_ms: 300 };
    exitScene.visible_ms = 2000;
    exitScene.visual_ms = 3000;
    const exitCanvas = window.document.createElement("div");
    const exiting = renderSceneWithEffects(exitCanvas as unknown as HTMLElement, exitScene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const exitingTitle = exitCanvas.querySelector("[data-layer-id=title] [data-fx-type=shiny] span") as unknown as HTMLElement;
    expect(exiting.seekEffects(0)).toBe(false);
    expect(exiting.seekEffects(1200)).toBe(false);
    expect(exiting.seekEffects(1600)).toBe(false);
    expect(exiting.seekEffects(1700)).toBe(true);
    const atB = exitingTitle.style.backgroundPosition;
    expect(exiting.seekEffects(5000)).toBe(true);
    expect(exitingTitle.style.backgroundPosition).toBe(atB);
    await window.happyDOM.abort();
  });

  it("falls back to base text and shape for reduced motion, unsupported clipping, bad replay data, and oversized surfaces", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const reducedCanvas = window.document.createElement("div");
    renderSceneWithEffects(reducedCanvas as unknown as HTMLElement, effectsScene(), { reducedMotion: true }, RENDER_SCENE_EFFECTS);
    expect(reducedCanvas.querySelectorAll("[data-fx-type]")).toHaveLength(0);
    expect(reducedCanvas.querySelector('[data-layer-id="title"] > span')?.textContent).toBe("<b>safe</b> ✨ e\u0301");
    expect(reducedCanvas.querySelector('[data-layer-id="panel"]')?.getAttribute("data-fx-fallback")).toBe("reduced_motion");

    enableFxCapabilities(window, false);
    const unsupportedCanvas = window.document.createElement("div");
    renderSceneWithEffects(unsupportedCanvas as unknown as HTMLElement, effectsScene(), { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    expect(unsupportedCanvas.querySelector('[data-layer-id="title"]')?.getAttribute("data-fx-fallback")).toBe("unsupported");

    enableFxCapabilities(window);
    const malformedScene = effectsScene();
    malformedScene.layers[0]!.fx = { type: "shiny", color: "red", period_ms: 999, direction: "forward" } as never;
    const malformedCanvas = window.document.createElement("div");
    renderSceneWithEffects(malformedCanvas as unknown as HTMLElement, malformedScene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    expect(malformedCanvas.querySelector('[data-layer-id="title"]')?.getAttribute("data-fx-fallback")).toBe("invalid_fx");
    expect(malformedCanvas.querySelector('[data-layer-id="panel"] [data-fx-type="aurora"]')).not.toBeNull();

    const largeScene = effectsScene();
    largeScene.canvas = { w: 2000, h: 2000 };
    largeScene.layers[0]!.w = 100;
    largeScene.layers[0]!.h = 100;
    const largeCanvas = window.document.createElement("div");
    renderSceneWithEffects(largeCanvas as unknown as HTMLElement, largeScene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    expect(largeCanvas.querySelector('[data-layer-id="title"]')?.getAttribute("data-fx-fallback")).toBe("surface_limit");

    const emptyScene = effectsScene();
    emptyScene.layers[0]!.enter = { type: "fade", delay_ms: 500, duration_ms: 200 };
    emptyScene.visual_ms = 400;
    emptyScene.visible_ms = 700;
    const emptyCanvas = window.document.createElement("div");
    renderSceneWithEffects(emptyCanvas as unknown as HTMLElement, emptyScene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    expect(emptyCanvas.querySelector('[data-layer-id="title"]')?.getAttribute("data-fx-fallback")).toBe("empty_window");
    await window.happyDOM.abort();
  });

  it("uses the editor display mask without changing the effects timing scene", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const canvas = window.document.createElement("div");
    const scene = effectsScene();
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false, hiddenLayerIds: new Set(["panel"]) }, RENDER_SCENE_EFFECTS);

    expect(canvas.querySelector('[data-layer-id="panel"]')).toBeNull();
    expect(rendered.layers).toHaveLength(1);
    rendered.seekEffects(900);
    expect((canvas.querySelector('[data-layer-id="title"] [data-fx-type="shiny"] span') as unknown as HTMLElement)?.style.backgroundPosition).toBe("75% 50%");
    await window.happyDOM.abort();
  });

  it("fits portrait previews inside both available canvas dimensions", () => {
    const fit = overlayCanvasFit({ width: 800, height: 450 }, { w: 1080, h: 1920 });
    expect(fit.scale).toBe(450 / 1920);
    expect(1080 * fit.scale).toBeLessThanOrEqual(800);
    expect(1920 * fit.scale).toBeLessThanOrEqual(450);
  });

  it("uses the animation's opposite endpoint for an exit transition", () => {
    const animation = { type: "slide" as const, from: "left" as const, delay_ms: 0, duration_ms: 500 };
    const geometry = { x: 20, y: 25, w: 30, h: 20 };
    const visible = overlayAnimationStyle(animation, false, 0.8, geometry);
    const leaving = overlayAnimationStyle(animation, true, 0.8, geometry);
    expect(visible.transform).toBe("none");
    expect(leaving.transform).not.toBe("none");
    expect(visible.opacity).toBe("0.8");
  });

  it("renders shape fill, radius, border, and glow with CSS", async () => {
    const window = new Window();
    const canvas = window.document.createElement("div");
    const scene = {
      canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 1_000, visible_ms: 1_000,
      volume: 0.5, sound: null, tts: null,
      layers: [{
        id: "surface", type: "shape", x: 10, y: 10, w: 40, h: 20, z: 1, opacity: 1,
        enter: { type: "none", delay_ms: 0, duration_ms: 0 },
        exit: { type: "none", delay_ms: 0, duration_ms: 0 },
        shape: "rounded", radius_pct: 12, fill: { gradient: { from: "#17181bcc", to: "#292c31cc", angle: 150 } },
        border: { color: "#e9a23b", width_pct: 0.4 }, glow: { color: "#e9a23b66", blur_pct: 2, spread_pct: 0.5 }
      }]
    } as const;

    renderScene(canvas as unknown as HTMLElement, scene as never, { canvasHeight: 100 });
    const layer = canvas.querySelector(".aw-layer") as unknown as HTMLElement;
    expect(layer.style.borderRadius).toBe("2.4px");
    expect(layer.style.borderWidth).toBe("0.4px");
    expect(layer.style.borderColor).toBe("#e9a23b");
    expect(layer.style.background).toContain("linear-gradient(150deg");
    expect(layer.style.boxShadow).toContain("2px 0.5px");
    expect(canvas.querySelector("img, video, svg")).toBeNull();
    await window.happyDOM.abort();
  });

  it("renders an avatar ring on the clipped avatar frame", async () => {
    const window = new Window();
    const canvas = window.document.createElement("div");
    const scene = {
      canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 1_000, visible_ms: 1_000,
      volume: 0.5, sound: null, tts: null,
      layers: [{
        id: "avatar", type: "avatar", x: 10, y: 10, w: 20, h: 20, z: 1, opacity: 1,
        enter: { type: "none", delay_ms: 0, duration_ms: 0 },
        exit: { type: "none", delay_ms: 0, duration_ms: 0 },
        fit: "cover", shape: "circle", avatar_url: "data:image/png;base64,AA==", ring: { color: "#e9a23b", width_pct: 0.6 }
      }]
    } as const;

    renderScene(canvas as unknown as HTMLElement, scene as never, { canvasHeight: 100 });
    const layer = canvas.querySelector(".aw-layer") as unknown as HTMLElement;
    expect(layer.style.borderRadius).toBe("50%");
    expect(layer.style.overflow).toBe("hidden");
    expect(layer.style.borderWidth).toBe("0.6px");
    expect(layer.style.borderColor).toBe("#e9a23b");
    await window.happyDOM.abort();
  });

  it("skips malformed and unknown runtime layers without aborting later valid layers", async () => {
    const window = new Window();
    const canvas = window.document.createElement("div");
    const scene = {
      canvas: { w: 100, h: 50 }, state: "normal", visual_ms: 1_000, visible_ms: 1_000,
      volume: 0.5, sound: null, tts: null,
      layers: [null, { id: "future", type: "future", z: 1 }, {
        id: "surface", type: "shape", x: 10, y: 10, w: 20, h: 20, z: 2, opacity: 1,
        enter: { type: "none", delay_ms: 0, duration_ms: 0 },
        exit: { type: "none", delay_ms: 0, duration_ms: 0 }, shape: "rect", fill: null, border: null, glow: null
      }]
    } as const;

    const rendered = renderScene(canvas as unknown as HTMLElement, scene as never);
    expect(rendered.layers.map((layer) => layer.geometry.id)).toEqual(["surface"]);
    expect(canvas.querySelectorAll(".aw-layer")).toHaveLength(1);
    await window.happyDOM.abort();
  });

  it("renders text as text content with the overlay geometry and style", async () => {
    const window = new Window();
    const canvas = window.document.createElement("div");
    const scene = {
      canvas: { w: 100, h: 50 }, state: "normal", visual_ms: 1_000, visible_ms: 1_000,
      volume: 0.5, sound: null, tts: null,
      layers: [{
        id: "title", type: "text", x: 12, y: 20, w: 45, h: 30, z: 2, opacity: 0.8,
        text: "<b>safe text</b>", enter: { type: "none", delay_ms: 0, duration_ms: 0 },
        exit: { type: "none", delay_ms: 0, duration_ms: 0 },
        style: { font: "Schibsted Grotesk", weight: 700, size_pct: 10, color: "#ffffff", align: "left",
          valign: "middle", max_lines: 2, stroke: null, shadow: null, bg: null }
      }]
    } as const;

    const rendered = renderScene(canvas as unknown as HTMLElement, scene as never, { canvasHeight: 50 });
    const layer = canvas.querySelector(".aw-layer") as unknown as HTMLElement;
    const text = layer.querySelector("span") as HTMLSpanElement;
    expect(rendered.layers).toHaveLength(1);
    expect(layer.style.left).toBe("12%");
    expect(layer.style.width).toBe("45%");
    expect(text.textContent).toBe("<b>safe text</b>");
    expect(layer.querySelector("b")).toBeNull();
    await window.happyDOM.abort();
  });

});
