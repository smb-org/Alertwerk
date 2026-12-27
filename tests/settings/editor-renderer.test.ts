import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { COMPOSITION_PRESETS } from "../../src/composition-presets";
import { overlayAnimationStyle, overlayCanvasFit, overlayTiming, readVideoTrim, renderScene, RENDER_SCENE_EFFECTS, videoStartReady } from "../../src/stage";
import type { ResolvedLayer, ResolvedScene } from "../../src/shared/types";
import { sceneSpans, type LayerWindow } from "../../src/shared/voice-order";
import { sceneWindows } from "../../src/shared/voice-parts-plan";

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

function enableTextRangeLayout(window: Window): void {
  Object.defineProperty(window, "Intl", { configurable: true, value: Intl });
  Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: HTMLElement) {
      const isLayer = this.classList.contains("aw-layer");
      const left = isLayer ? 100 : 130;
      const top = isLayer ? 50 : 60;
      const width = 600;
      const height = isLayer ? 100 : 70;
      return { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height,
        toJSON: () => ({}) };
    }
  });
  Object.defineProperty(window.Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: Range) {
      const source = this.startContainer.textContent ?? "";
      const before = source.slice(0, this.startOffset);
      const selected = this.toString();
      const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      const graphemeIndex = [...segmenter.segment(before)].length;
      const graphemeWidth = [...segmenter.segment(selected)].length * 10;
      const left = 140 + graphemeIndex * 10;
      const width = Math.max(8, graphemeWidth);
      return { x: left, y: 80, left, top: 80, right: left + width, bottom: 100, width, height: 20,
        toJSON: () => ({}) };
    }
  });
}

function textScene(text: string, fx: NonNullable<ResolvedLayer["fx"]>): ResolvedScene {
  const scene = effectsScene();
  scene.layers = [{ ...scene.layers[0]!, text, fx }];
  return scene;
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
    scene.layers[0]!.fx = { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "reverse" };
    scene.layers[1]!.fx = { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "reverse" };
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

  it("renders Split, Decrypt, and Wave with grapheme-safe deterministic backward seeks", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    enableTextRangeLayout(window);
    const text = "A👨‍👩‍👧‍👦e\u0301Z";
    const effects = [
      { type: "split", duration_ms: 800, direction: "forward" },
      { type: "decrypt", duration_ms: 1200, direction: "forward" },
      { type: "wave", amplitude_em: 0.12, period_ms: 1600, direction: "forward" }
    ] as const;

    for (const fx of effects) {
      const directCanvas = window.document.createElement("div");
      const direct = renderSceneWithEffects(directCanvas as unknown as HTMLElement, textScene(text, fx as never),
        { reducedMotion: false }, RENDER_SCENE_EFFECTS);
      direct.seekEffects(400);
      const directGlyphs = [...directCanvas.querySelectorAll("[data-fx-glyph]")].map((element) => {
        const glyph = element as unknown as HTMLElement;
        return [glyph.textContent, glyph.style.opacity, glyph.style.transform];
      });
      const directFirstGlyph = directCanvas.querySelector("[data-fx-glyph]") as unknown as HTMLElement | null;
      expect(directFirstGlyph?.style.left).toBe("40px");
      expect(directFirstGlyph?.style.top).toBe("30px");

      const sequencedCanvas = window.document.createElement("div");
      const sequenced = renderSceneWithEffects(sequencedCanvas as unknown as HTMLElement, textScene(text, fx as never),
        { reducedMotion: false }, RENDER_SCENE_EFFECTS);
      expect(sequenced.seekEffects(0)).toBe(false);
      sequenced.seekEffects(900);
      sequenced.seekEffects(400);
      const sequencedGlyphs = [...sequencedCanvas.querySelectorAll("[data-fx-glyph]")].map((element) => {
        const glyph = element as unknown as HTMLElement;
        return [glyph.textContent, glyph.style.opacity, glyph.style.transform];
      });

      expect(sequencedGlyphs).toEqual(directGlyphs);
      if (fx.type === "decrypt") {
        expect(directGlyphs[0]?.[0]).toBe("A");
      } else expect(directGlyphs.map(([glyph]) => glyph)).toEqual(["A", "👨‍👩‍👧‍👦", "e\u0301", "Z"]);
      if (fx.type === "split") {
        expect(directGlyphs[0]?.[1]).toBe("1");
        expect(directGlyphs[3]?.[1]).toBe("0");
      }
      if (fx.type === "decrypt") expect(directGlyphs[1]?.[0]).not.toBe("👨‍👩‍👧‍👦");
      if (fx.type === "wave") expect(new Set(directGlyphs.map((glyph) => glyph[2])).size).toBeGreaterThan(1);
      direct.disposeEffects();
      sequenced.disposeEffects();
    }
    await window.happyDOM.abort();
  });

  it("animates only the first 48 graphemes and keeps the remaining text static", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    enableTextRangeLayout(window);
    const text = `${"a".repeat(47)}e\u0301👨‍👩‍👧‍👦Z`;
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement,
      textScene(text, { type: "split", duration_ms: 800, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const effect = canvas.querySelector('[data-fx-type="split"]') as unknown as HTMLElement | null;
    const glyphs = [...canvas.querySelectorAll("[data-fx-glyph]")].map((element) => element as unknown as HTMLElement);

    expect(effect?.dataset.fxGraphemeCount).toBe("50");
    expect(effect?.dataset.fxAnimatedGraphemes).toBe("48");
    expect(glyphs).toHaveLength(48);
    expect(glyphs.every((glyph) => glyph.dataset.fxAnimated === "true")).toBe(true);
    const nativeText = canvas.querySelector('[data-layer-id="title"] > span') as unknown as HTMLElement | null;
    expect(nativeText?.textContent).toBe(text);
    expect(nativeText?.lastChild?.textContent).toBe("👨‍👩‍👧‍👦Z");
    const baselineScene = textScene(text, { type: "split", duration_ms: 800, direction: "forward" });
    delete baselineScene.layers[0]!.fx;
    const baselineCanvas = window.document.createElement("div");
    renderSceneWithEffects(baselineCanvas as unknown as HTMLElement, baselineScene);
    const baselineText = baselineCanvas.querySelector('[data-layer-id="title"] > span') as unknown as HTMLElement | null;
    expect(nativeText?.style.cssText).toBe(baselineText?.style.cssText);
    expect(nativeText?.style.width).toBe("100%");
    rendered.disposeEffects();
    await window.happyDOM.abort();
  });

  it("falls back to the full native text when grapheme segmentation is unavailable", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    enableTextRangeLayout(window);
    Object.defineProperty(window, "Intl", { configurable: true, value: {} });
    const canvas = window.document.createElement("div");
    const text = "Hi 👋";
    renderSceneWithEffects(canvas as unknown as HTMLElement,
      textScene(text, { type: "split", duration_ms: 800, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    expect(canvas.querySelector('[data-layer-id="title"]')?.getAttribute("data-fx-fallback")).toBe("unsupported");
    expect(canvas.querySelector('[data-layer-id="title"] > span')?.textContent).toBe(text);
    expect(canvas.querySelectorAll("[data-fx-glyph]")).toHaveLength(0);
    await window.happyDOM.abort();
  });

  it("keeps per-letter and particle effects static when reduced motion is requested", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const scene = effectsScene();
    scene.layers[0]!.fx = { type: "split", duration_ms: 800, direction: "forward" };
    scene.layers[1]!.fx = { type: "particles", color: "#ffffffaa", count: 12, period_ms: 4000, direction: "up" };
    const canvas = window.document.createElement("div");
    renderSceneWithEffects(canvas as unknown as HTMLElement, scene, { reducedMotion: true }, RENDER_SCENE_EFFECTS);

    expect(canvas.querySelector('[data-layer-id="title"] > span')?.textContent).toBe("<b>safe</b> ✨ e\u0301");
    expect(canvas.querySelector('[data-layer-id="title"]')?.getAttribute("data-fx-fallback")).toBe("reduced_motion");
    expect((canvas.querySelector('[data-layer-id="title"]') as unknown as HTMLElement).style.fontVariantLigatures).toBe("");
    expect(canvas.querySelector('[data-layer-id="panel"]')?.getAttribute("data-fx-fallback")).toBe("reduced_motion");
    expect(canvas.querySelectorAll("[data-fx-type]")).toHaveLength(0);
    await window.happyDOM.abort();
  });

  it("draws seeded particles to a bounded Canvas2D surface and holds the visual frame through the audio tail", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const commands: unknown[][] = [];
    let fillStyle = "";
    const context = {
      clearRect: (...args: number[]) => commands.push(["clearRect", ...args]),
      beginPath: () => commands.push(["beginPath"]),
      arc: (...args: number[]) => commands.push(["arc", ...args]),
      fill: () => commands.push(["fill", fillStyle]),
      set fillStyle(value: string) { fillStyle = value; }
    } as unknown as CanvasRenderingContext2D;
    Object.defineProperty(window.HTMLCanvasElement.prototype, "getContext", {
      configurable: true, value: () => context
    });
    const scene = effectsScene();
    scene.tts = { url: "/tts", start_ms: 0, ms: 9000 };
    scene.layers = [{ ...scene.layers[1]!, id: "particle", fx: {
      type: "particles", color: "#ffffffaa", count: 4, period_ms: 4000, direction: "up"
    } }];
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const effect = canvas.querySelector("[data-fx-type='particles'] canvas") as unknown as HTMLCanvasElement | null;

    expect(effect).not.toBeNull();
    expect(effect?.width).toBeLessThanOrEqual(400);
    expect((effect?.width ?? 0) * (effect?.height ?? 0)).toBeLessThanOrEqual(230 * 1000 + 400);
    rendered.seekEffects(1000);
    const frame = commands.filter((command) => command[0] === "clearRect" || command[0] === "arc");
    expect(frame).toHaveLength(5);
    expect(frame[0]).toEqual(["clearRect", 0, 0, 400, 150]);
    expect(frame.slice(1).every((command) => command[0] === "arc")).toBe(true);
    const horizontalPositions = frame.slice(1).map((command) => command[1] as number);
    expect(Math.max(...horizontalPositions) - Math.min(...horizontalPositions)).toBeGreaterThan(200);
    const snapshotValues = (commandsToRead: unknown[][]) => commandsToRead.map((command) =>
      command.slice(1, 4).map((value) => Number((value as number).toFixed(2))));
    expect(snapshotValues(frame.slice(1))).toEqual([
      [194.42, 35.68, 0.72],
      [78.4, 142.18, 1.59],
      [294.57, 72.95, 0.81],
      [198.02, 36.41, 0.93]
    ]);
    expect(canvas.querySelector('[data-layer-id="particle"]')?.getAttribute("data-fx-fallback")).toBeNull();
    const snapshot = snapshotValues(frame.slice(1));
    commands.length = 0;
    rendered.seekEffects(2500);
    const backwardFrameStart = commands.length;
    rendered.seekEffects(1000);
    expect(snapshotValues(commands.slice(backwardFrameStart).filter((command) => command[0] === "arc")))
      .toEqual(snapshot);

    // visual_ms is shorter than the active TTS clip; disposal at the visual boundary releases the canvas.
    expect(scene.tts!.ms).toBeGreaterThan(scene.visible_ms);
    rendered.seekEffects(scene.visual_ms);
    rendered.disposeEffects();
    expect(canvas.querySelector("[data-fx-type='particles']")).toBeNull();
    expect(effect?.width).toBe(0);
    await window.happyDOM.abort();
  });

  it("uses the base shape when Canvas2D is unavailable", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    Object.defineProperty(window.HTMLCanvasElement.prototype, "getContext", {
      configurable: true, value: () => null
    });
    const scene = effectsScene();
    scene.layers = [{ ...scene.layers[1]!, fx: {
      type: "particles", color: "#ffffffaa", count: 12, period_ms: 4000, direction: "up"
    } }];
    const canvas = window.document.createElement("div");
    renderSceneWithEffects(canvas as unknown as HTMLElement, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    expect(canvas.querySelector('[data-layer-id="panel"]')?.getAttribute("data-fx-fallback")).toBe("missing_canvas_context");
    expect((canvas.querySelector('[data-layer-id="panel"]') as unknown as HTMLElement | null)?.style.background).toBe("#17181bf0");
    expect(canvas.querySelector("[data-fx-type='particles']")).toBeNull();
    await window.happyDOM.abort();
  });

  it("scales the particle backing store to its pixel budget on large canvases", async () => {
    const window = new Window();
    enableFxCapabilities(window);
    const context = { clearRect() {}, beginPath() {}, arc() {}, fill() {} } as unknown as CanvasRenderingContext2D;
    Object.defineProperty(window.HTMLCanvasElement.prototype, "getContext", {
      configurable: true, value: () => context
    });
    const scene = effectsScene();
    scene.canvas = { w: 4000, h: 2000 };
    scene.layers = [{ ...scene.layers[1]!, w: 100, h: 100, fx: {
      type: "particles", color: "#ffffffaa", count: 24, period_ms: 4000, direction: "up"
    } }];
    const canvas = window.document.createElement("div");
    const rendered = renderSceneWithEffects(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const particleCanvas = canvas.querySelector("[data-fx-type='particles'] canvas") as unknown as HTMLCanvasElement | null;

    expect(particleCanvas).not.toBeNull();
    expect((particleCanvas?.width ?? 0) * (particleCanvas?.height ?? 0)).toBeLessThanOrEqual(230 * 1000 + 400);
    expect(canvas.querySelector('[data-layer-id="panel"]')?.getAttribute("data-fx-fallback")).toBeNull();
    rendered.disposeEffects();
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

describe("effects of a scene with an order after the voice", () => {
  /** Two equal panels, 5 s of voice: `now` runs from the start, `late` starts after the voice; planned end 21 s. */
  function orderedScene(patch: Partial<ResolvedLayer> = {}): ResolvedScene {
    const scene = effectsScene();
    const panel = { ...scene.layers[1]!, ...patch };
    return { ...scene, visual_ms: 16_000, visible_ms: 21_000,
      after_voice: { voice_end_ms: 5_000, wait_ms: 2_000, min_visible_ms: 0, rest_ms: 16_000 },
      layers: [{ ...panel, id: "now" }, { ...panel, id: "late", start: "after_voice" }] };
  }

  function mountEffects(scene: ResolvedScene) {
    const window = new Window();
    enableFxCapabilities(window);
    const canvas = window.document.createElement("div") as unknown as HTMLElement;
    const rendered = renderScene(canvas, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const phase = (id: string) => Number(canvas.querySelector<HTMLElement>(`[data-layer-id="${id}"] [data-fx-sheet]`)?.dataset.fxPhase);
    return { window, canvas, rendered, phase };
  }

  it("counts the effect of a late layer from its start", async () => {
    for (const delay of [0, 400]) {
      const scene = orderedScene({ enter: { type: "fade", delay_ms: delay, duration_ms: 200 } });
      const { window, rendered, phase } = mountEffects(scene);
      const spans = sceneSpans(scene, overlayTiming);
      const windowOf = (id: string): LayerWindow | null => spans.get(id) ?? null;
      rendered.seekEffects(1_000, windowOf);
      const expected = phase("now");
      expect(expected).toBeCloseTo((1_000 - delay) / 6_000, 3);
      expect(phase("late")).toBe(0);
      rendered.seekEffects(6_000, windowOf);
      expect(phase("late")).toBe(expected);
      await window.happyDOM.abort();
    }
  });

  it("keeps the window of the plan without windowOf", async () => {
    const { window, rendered, phase } = mountEffects(orderedScene());
    expect(rendered.seekEffects(1_000)).toBe(false);
    expect(phase("late")).toBe(phase("now"));
    expect(phase("late")).toBeCloseTo(1 / 6, 3);
    // The planned window ends at `visual_ms`; the tail holds the last frame.
    expect(rendered.seekEffects(16_000)).toBe(true);
    const last = phase("now");
    rendered.seekEffects(18_000);
    expect(phase("now")).toBe(last);
    await window.happyDOM.abort();
  });

  it("keeps the effect loop alive before the start and while the end is open", async () => {
    const { window, rendered, phase } = mountEffects(orderedScene());
    const ended: LayerWindow = { startMs: 0, exitStartMs: 3_000, endMs: 3_000 };
    let late: LayerWindow | null = null;
    const windowOf = (id: string) => id === "now" ? ended : late;
    expect(rendered.seekEffects(4_000, windowOf)).toBe(false);
    expect(phase("late")).toBe(0);
    late = { startMs: 5_000, exitStartMs: null, endMs: null };
    // Far behind the planned end: an open end is never reached.
    expect(rendered.seekEffects(51_500, windowOf)).toBe(false);
    expect(phase("late")).toBe(0.75);
    late = { startMs: 5_000, exitStartMs: 52_000, endMs: 52_000 };
    expect(rendered.seekEffects(51_500, windowOf)).toBe(false);
    expect(rendered.seekEffects(52_000, windowOf)).toBe(true);
    await window.happyDOM.abort();
  });

  it("freezes the effect at the real exit start", async () => {
    const { window, rendered, phase } = mountEffects(orderedScene({ exit: { type: "fade", delay_ms: 200, duration_ms: 300 } }));
    const at = (elapsedMs: number, exitStartMs: number) => {
      const settled = rendered.seekEffects(elapsedMs, () => ({ startMs: 0, exitStartMs, endMs: exitStartMs + 500 }));
      return { settled, phase: phase("now") };
    };
    // The plan ends the effect with `visual_ms` at 16 s; the exit really starts at 22.3 s, 0.2 s of delay included 22.5 s.
    expect(at(22_000, 22_300)).toEqual({ settled: false, phase: 0.6667 });
    expect(at(22_500, 22_300)).toEqual({ settled: true, phase: 0.75 });
    expect(at(22_700, 22_300)).toEqual({ settled: true, phase: 0.75 });
    // Moved forward to 15 s.
    expect(at(14_900, 14_800)).toEqual({ settled: false, phase: 0.4833 });
    expect(at(15_000, 14_800)).toEqual({ settled: true, phase: 0.5 });
    expect(at(15_200, 14_800)).toEqual({ settled: true, phase: 0.5 });
    await window.happyDOM.abort();
  });

  it("ends an effect without an exit animation at the end of the layer", async () => {
    const { window, rendered, phase } = mountEffects(orderedScene());
    const windowOf = () => ({ startMs: 0, exitStartMs: 9_000, endMs: 21_000 });
    expect(rendered.seekEffects(19_500, windowOf)).toBe(false);
    expect(phase("now")).toBe(0.25);
    expect(rendered.seekEffects(21_000, windowOf)).toBe(true);
    await window.happyDOM.abort();
  });

  it("builds the effect although the planned window is empty", async () => {
    const scene = orderedScene({ enter: { type: "fade", delay_ms: 3_000, duration_ms: 200 } });
    scene.visual_ms = 2_000;
    const { window, canvas, rendered, phase } = mountEffects(scene);
    expect(canvas.querySelector("[data-fx-fallback]")).toBeNull();
    expect(rendered.seekEffects(3_500)).toBe(true);
    expect(phase("late")).toBe(0);
    rendered.seekEffects(9_500, () => ({ startMs: 5_000, exitStartMs: null, endMs: null }));
    expect(phase("late")).toBe(0.25);
    await window.happyDOM.abort();
  });
});

describe("trimmed videos in the shared renderer", () => {
  type Trim = { start_ms: number; end_ms: number | null };
  type MediaState = { readyState: number; seeking: boolean; duration: number; error: MediaError | null };

  function videoScene(trim?: Trim, loop = false, url = "/m/clip.webm"): ResolvedScene {
    return {
      canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 4_000, visible_ms: 4_000,
      volume: 0.5, sound: null, tts: null,
      layers: [{
        id: "clip", type: "video", x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1, enter: noMotion, exit: noMotion,
        media: { url, kind: "video", ...(trim ? { trim } : {}) }, fit: "contain", audio: false, loop
      }]
    };
  }

  /** happy-dom has no media pipeline: the test sets what the browser would report. */
  function stubMedia(video: HTMLVideoElement, initial: Partial<MediaState> = {}): MediaState {
    const state: MediaState = { readyState: 0, seeking: false, duration: Number.NaN, error: null, ...initial };
    for (const key of ["readyState", "seeking", "duration", "error"] as const) {
      Object.defineProperty(video, key, { configurable: true, get: () => state[key] });
    }
    return state;
  }

  function mount(scene: ResolvedScene, clock: Parameters<typeof renderScene>[2] = { autoplay: false }) {
    const window = new Window();
    const canvas = window.document.createElement("div") as unknown as HTMLElement;
    renderScene(canvas, scene, clock);
    const video = () => canvas.querySelector("video")!;
    const fire = (type: string) => video().dispatchEvent(new window.Event(type) as unknown as Event);
    return { window, canvas, video, fire };
  }

  it("starts a trimmed video at its start and marks the range", async () => {
    const { window, video, fire } = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }, true));
    const element = video();
    expect(element.getAttribute("data-trim-start-ms")).toBe("2000");
    expect(element.getAttribute("data-trim-end-ms")).toBe("8000");
    expect(element.getAttribute("data-trim-loop")).toBe("true");
    expect(element.hasAttribute("data-trim-error")).toBe(false);
    // Das native Wiederholen springt auf 0 statt an den Start; der Wächter übernimmt.
    expect(element.loop).toBe(false);
    expect(element.currentTime).toBe(2);
    // Hat der Browser den frühen Sprung vergessen, setzt der Renderer nach den Metadaten einmal nach.
    stubMedia(element, { readyState: 1, duration: 10 });
    element.currentTime = 0;
    fire("loadedmetadata");
    expect(element.currentTime).toBe(2);

    const open = mount(videoScene({ start_ms: 2_000, end_ms: null }));
    expect(open.video().getAttribute("data-trim-start-ms")).toBe("2000");
    expect(open.video().hasAttribute("data-trim-end-ms")).toBe(false);
    expect(open.video().getAttribute("data-trim-loop")).toBe("false");

    const plain = mount(videoScene(undefined, true));
    for (const name of ["data-trim-start-ms", "data-trim-end-ms", "data-trim-loop", "data-trim-error"]) {
      expect(plain.video().hasAttribute(name)).toBe(false);
    }
    expect(plain.video().loop).toBe(true);
    expect(plain.video().currentTime).toBe(0);
    expect(plain.video().style.visibility).toBe("");
    await Promise.all([window, open.window, plain.window].map((item) => item.happyDOM.abort()));
  });

  /** An immediate and a late video with sound, and a late text. */
  function orderedVideos(trim?: Trim): ResolvedScene {
    const scene = videoScene(trim);
    const clip = { ...scene.layers[0]!, audio: true };
    return { ...scene, after_voice: { voice_end_ms: 5_000, wait_ms: 2_000, min_visible_ms: 0, rest_ms: 6_000 },
      layers: [{ ...clip, id: "now", media: { url: "/m/now.webm", kind: "video" } }, { ...clip, start: "after_voice" },
        { ...effectsScene().layers[0]!, id: "title", fx: undefined, start: "after_voice" }] };
  }

  it("hides and mutes a late video until it is released", async () => {
    for (const trim of [undefined, { start_ms: 2_000, end_ms: 8_000 }]) {
      const { window, canvas } = mount(orderedVideos(trim), { holdLate: true });
      const layer = (id: string) => canvas.querySelector<HTMLElement>(`[data-layer-id="${id}"]`)!;
      const late = layer("clip").querySelector("video")!;
      const now = layer("now").querySelector("video")!;
      expect(layer("clip").style.visibility).toBe("hidden");
      expect(layer("title").style.visibility).toBe("hidden");
      expect([late.muted, late.autoplay]).toEqual([true, false]);
      // It loads all the same and stands at its start.
      expect(late.getAttribute("src")).toBe("/m/clip.webm");
      expect(late.preload).toBe("auto");
      expect(late.currentTime).toBe(trim ? 2 : 0);
      expect(layer("now").style.visibility).toBe("");
      expect([now.muted, now.autoplay]).toEqual([false, true]);
      // The trim guard clears only the visibility of the video, so the layer stays hidden until it is released.
      stubMedia(late, { readyState: 4, duration: 10 });
      late.dispatchEvent(new window.Event("canplay") as unknown as Event);
      expect(late.style.visibility).toBe("");
      expect(layer("clip").style.visibility).toBe("hidden");
      await window.happyDOM.abort();
    }
  });

  it("holds back a video behind a part before it and lets its window release it", async () => {
    const clip = { ...videoScene().layers[0]!, audio: true };
    const scene: ResolvedScene = { ...videoScene(), visual_ms: 6_000, visible_ms: 9_000, tts: { url: "", start_ms: 0, ms: 2_000 },
      layers: [{ ...clip, id: "clip" }, { ...effectsScene().layers[0]!, id: "title", fx: undefined }],
      voice_order: { parts: [{ url: "", ms: 2_000, at: "before" }], plan: { first_ms: 0, sound_wait_ms: 0, wait_ms: 2_000, last_at: "after",
        min_visible_ms: 6_000, late_ms: 0, video: { layers: ["clip"], ends: [{ id: "clip", ms: 6_000, by: "clip" }], ms: 6_000, cap_ms: 30_000 } } } };
    const { window, canvas } = mount(scene, { holdLate: true });
    const layer = canvas.querySelector<HTMLElement>('[data-layer-id="clip"]')!;
    // Einen Anker hat das Video in der Szene nicht, sein Start steht nur im Fenster.
    expect([layer.style.visibility, layer.querySelector("video")!.muted]).toEqual(["hidden", true]);
    expect(canvas.querySelector<HTMLElement>('[data-layer-id="title"]')!.style.visibility).toBe("");
    const windows = sceneWindows(scene, overlayTiming);
    expect([windows.get("clip")!.startMs, windows.get("title")!.startMs]).toEqual([2_000, 0]);
    await window.happyDOM.abort();
  });

  it("shows every layer without holdLate", async () => {
    const { window, canvas } = mount(orderedVideos(), {});
    for (const element of canvas.querySelectorAll<HTMLElement>(".aw-layer")) expect(element.style.visibility).toBe("");
    for (const video of canvas.querySelectorAll("video")) expect([video.muted, video.autoplay]).toEqual([false, true]);
    // Without the block there is no order, so nothing would ever release the layer.
    const unordered = orderedVideos();
    delete unordered.after_voice;
    const plain = mount(unordered, { holdLate: true });
    for (const element of plain.canvas.querySelectorAll<HTMLElement>(".aw-layer")) expect(element.style.visibility).toBe("");
    await Promise.all([window, plain.window].map((item) => item.happyDOM.abort()));
  });

  it("stops at the end and repeats only the clip", async () => {
    const looping = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }, true));
    stubMedia(looping.video(), { readyState: 4, duration: 10 });
    await looping.video().play();
    looping.video().currentTime = 8.02;
    looping.fire("timeupdate");
    expect(looping.video().currentTime).toBe(2);
    expect(looping.video().paused).toBe(false);

    const once = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }));
    stubMedia(once.video(), { readyState: 4, duration: 10 });
    await once.video().play();
    once.video().currentTime = 7.9;
    once.fire("timeupdate");
    once.video().currentTime = 7.99;
    once.fire("timeupdate");
    // The next frame would lie behind the end: it holds the frame it shows, which is inside the clip.
    expect(once.video().paused).toBe(true);
    expect(once.video().currentTime).toBe(7.99);
    expect(once.video().style.visibility).toBe("");
    await Promise.all([looping.window.happyDOM.abort(), once.window.happyDOM.abort()]);

    // Offenes Ende und ein Ende hinter dem Dateiende: das Ende der Datei ist das Ende des Ausschnitts.
    for (const end of [null, 20_000]) {
      const repeat = mount(videoScene({ start_ms: 2_000, end_ms: end }, true));
      stubMedia(repeat.video(), { readyState: 4, duration: 10 });
      repeat.video().currentTime = 10;
      repeat.fire("ended");
      expect(repeat.video().currentTime).toBe(2);
      expect(repeat.video().paused).toBe(false);

      const hold = mount(videoScene({ start_ms: 2_000, end_ms: end }));
      stubMedia(hold.video(), { readyState: 4, duration: 10 });
      hold.video().currentTime = 10;
      hold.fire("ended");
      expect(hold.video().currentTime).toBe(10);
      expect(hold.video().paused).toBe(true);
      await Promise.all([repeat.window.happyDOM.abort(), hold.window.happyDOM.abort()]);
    }
  });

  it("holds a still frame from inside the clip after a late callback", async () => {
    // A late `timeupdate` or frame callback: the video already shows a frame behind the end of its clip.
    const once = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }));
    const state = stubMedia(once.video(), { readyState: 4, duration: 10 });
    await once.video().play();
    once.video().currentTime = 8.2;
    once.fire("timeupdate");
    expect(once.video().paused).toBe(true);
    expect(once.video().currentTime).toBe(7.999);
    // Hidden until the seek back has shown a frame from inside the clip.
    expect(once.video().style.visibility).toBe("hidden");
    state.seeking = true;
    once.fire("timeupdate");
    expect(once.video().style.visibility).toBe("hidden");
    state.seeking = false;
    once.fire("seeked");
    expect(once.video().style.visibility).toBe("");
    expect(once.video().currentTime).toBe(7.999);
    expect(once.video().paused).toBe(true);

    // The same for a repeated clip: the frame behind the end is not shown while it jumps back to the start.
    const looping = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }, true));
    const loopState = stubMedia(looping.video(), { readyState: 4, duration: 10 });
    await looping.video().play();
    looping.video().currentTime = 8.2;
    looping.fire("timeupdate");
    expect(looping.video().currentTime).toBe(2);
    expect(looping.video().paused).toBe(false);
    expect(looping.video().style.visibility).toBe("hidden");
    loopState.seeking = false;
    looping.fire("seeked");
    expect(looping.video().style.visibility).toBe("");

    // Frame callbacks: a reported frame behind the end is never held either.
    const framed = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }));
    const element = framed.video();
    stubMedia(element, { readyState: 4, duration: 10 });
    const callbacks: VideoFrameRequestCallback[] = [];
    Object.defineProperty(element, "requestVideoFrameCallback", { configurable: true,
      value: (callback: VideoFrameRequestCallback) => callbacks.push(callback) });
    Object.defineProperty(element, "cancelVideoFrameCallback", { configurable: true, value: () => undefined });
    await element.play();
    element.currentTime = 8.1;
    callbacks.shift()!(0, { mediaTime: 8.1 } as VideoFrameCallbackMetadata);
    expect(element.paused).toBe(true);
    expect(element.currentTime).toBe(7.999);
    expect(element.style.visibility).toBe("hidden");
    framed.fire("seeked");
    expect(element.style.visibility).toBe("");
    await Promise.all([once.window.happyDOM.abort(), looping.window.happyDOM.abort(), framed.window.happyDOM.abort()]);
  });

  it("acts on the frame before the end where the browser reports frames", async () => {
    const { window, video } = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }, true));
    const element = video();
    stubMedia(element, { readyState: 4, duration: 10 });
    const callbacks: VideoFrameRequestCallback[] = [];
    Object.defineProperty(element, "requestVideoFrameCallback", { configurable: true,
      value: (callback: VideoFrameRequestCallback) => callbacks.push(callback) });
    Object.defineProperty(element, "cancelVideoFrameCallback", { configurable: true, value: () => undefined });
    await element.play();
    const frame = (mediaTime: number) => callbacks.shift()!(0, { mediaTime } as VideoFrameCallbackMetadata);
    element.currentTime = 7.9;
    frame(7.9);
    frame(7.94);
    expect(element.currentTime).toBe(7.9);
    // Das nächste Bild läge hinter dem Ende: zurück an den Start, bevor es erscheint.
    frame(7.98);
    expect(element.currentTime).toBe(2);
    await window.happyDOM.abort();
  });

  it("predicts the end only from samples during playback, not from scrubbing", async () => {
    // Scrubbing a paused clip from 2 to 4 s: a jump from 3.8 to 3.9 s is no frame step, the target lies in the clip.
    const { window, video, fire } = mount(videoScene({ start_ms: 2_000, end_ms: 4_000 }, true));
    const element = video();
    stubMedia(element, { readyState: 4, duration: 10 });
    for (const seconds of [3.8, 3.9, 3.95]) {
      element.currentTime = seconds;
      fire("seeking");
      fire("seeked");
      expect(element.currentTime).toBe(seconds);
    }
    // A scrubbed target behind the end is checked against the end.
    element.currentTime = 4;
    fire("seeked");
    expect(element.currentTime).toBe(2);

    // A seek while playing starts a new chain of samples as well.
    await element.play();
    element.currentTime = 3.8;
    fire("timeupdate");
    element.currentTime = 3.9;
    fire("seeking");
    fire("seeked");
    expect(element.currentTime).toBe(3.9);
    await window.happyDOM.abort();
  });

  it("keeps the start as lower bound when the browser restarts an ended video", async () => {
    const { window, video, fire } = mount(videoScene({ start_ms: 2_000, end_ms: null }));
    const element = video();
    const state = stubMedia(element, { readyState: 4, duration: 10 });
    fire("seeked");
    expect(element.style.visibility).toBe("");
    await element.play();
    // At the end of the file the browser pauses and reports `ended`.
    element.currentTime = 10;
    element.pause();
    fire("ended");
    // `play()` on an ended video seeks to 0, before the clip. The guard jumps back to the start at once and keeps the
    // video hidden until that seek has finished.
    element.currentTime = 0;
    state.seeking = true;
    await element.play();
    fire("timeupdate");
    expect(element.style.visibility).toBe("hidden");
    expect(element.currentTime).toBe(2);
    state.seeking = false;
    fire("seeked");
    expect(element.style.visibility).toBe("");
    await window.happyDOM.abort();
  });

  it("reports the end of a clip that does not repeat", async () => {
    // At the end of the trim and at the end of the file: the overlay counts both as the end of the clip.
    const edge = mount(videoScene({ start_ms: 0, end_ms: 5_000 }));
    stubMedia(edge.video(), { readyState: 4, duration: 10 });
    let edgeEnds = 0;
    edge.video().addEventListener("aw-clip-end", () => { edgeEnds += 1; });
    await edge.video().play();
    edge.video().currentTime = 5;
    edge.fire("timeupdate");
    edge.fire("timeupdate");
    expect(edge.video().paused).toBe(true);
    expect(edgeEnds).toBe(1);

    const file = mount(videoScene({ start_ms: 0, end_ms: 25_000 }));
    stubMedia(file.video(), { readyState: 4, duration: 8 });
    let fileEnds = 0;
    file.video().addEventListener("aw-clip-end", () => { fileEnds += 1; });
    file.video().currentTime = 8;
    file.fire("ended");
    expect(fileEnds).toBe(1);

    // A repeated clip never ends.
    const looping = mount(videoScene({ start_ms: 0, end_ms: 5_000 }, true));
    stubMedia(looping.video(), { readyState: 4, duration: 10 });
    let loopEnds = 0;
    looping.video().addEventListener("aw-clip-end", () => { loopEnds += 1; });
    await looping.video().play();
    looping.video().currentTime = 5;
    looping.fire("timeupdate");
    looping.fire("ended");
    expect(loopEnds).toBe(0);
    await Promise.all([edge, file, looping].map((item) => item.window.happyDOM.abort()));
  });

  it("hides a trimmed video until it reached its start", async () => {
    const { window, video, fire } = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }));
    const element = video();
    expect(element.style.visibility).toBe("hidden");
    const state = stubMedia(element, { readyState: 1, seeking: true, duration: 10 });
    fire("timeupdate");
    expect(element.style.visibility).toBe("hidden");
    state.readyState = 4;
    fire("canplay");
    expect(element.style.visibility).toBe("hidden");
    state.seeking = false;
    fire("seeked");
    expect(element.style.visibility).toBe("");

    // Ohne Start im Zuschnitt erscheint das Video, sobald ein Bild da ist.
    const endOnly = mount(videoScene({ start_ms: 0, end_ms: 8_000 }));
    const endState = stubMedia(endOnly.video(), { readyState: 1, duration: 10 });
    endOnly.fire("loadedmetadata");
    expect(endOnly.video().style.visibility).toBe("hidden");
    endState.readyState = 2;
    endOnly.fire("loadeddata");
    expect(endOnly.video().style.visibility).toBe("");
    await Promise.all([window.happyDOM.abort(), endOnly.window.happyDOM.abort()]);
  });

  it("marks an empty clip and keeps it hidden", async () => {
    const { window, video, fire } = mount(videoScene({ start_ms: 12_000, end_ms: null }));
    const element = video();
    stubMedia(element, { readyState: 1, duration: 10 });
    fire("loadedmetadata");
    expect(element.getAttribute("data-trim-error")).toBe("empty");
    expect(element.style.visibility).toBe("hidden");
    await element.play();
    expect(element.paused).toBe(true);
    expect(element.style.visibility).toBe("hidden");

    // Ohne bekannte Länge verrät erst der Sprung das Dateiende: er landet vor dem Start.
    const unknown = mount(videoScene({ start_ms: 5_000, end_ms: 9_000 }));
    stubMedia(unknown.video(), { readyState: 2, duration: Number.POSITIVE_INFINITY });
    unknown.video().currentTime = 1.5;
    unknown.fire("seeked");
    expect(unknown.video().getAttribute("data-trim-error")).toBe("empty");
    expect(unknown.video().style.visibility).toBe("hidden");
    await Promise.all([window.happyDOM.abort(), unknown.window.happyDOM.abort()]);
  });

  it("follows a changed trim on a reused video", async () => {
    const window = new Window();
    const canvas = window.document.createElement("div") as unknown as HTMLElement;
    renderScene(canvas, videoScene({ start_ms: 2_000, end_ms: 8_000 }, true), { autoplay: false });
    const first = canvas.querySelector("video")!;
    const state = stubMedia(first, { readyState: 4, duration: 10 });
    first.dispatchEvent(new window.Event("seeked") as unknown as Event);
    expect(first.style.visibility).toBe("");

    renderScene(canvas, videoScene({ start_ms: 3_000, end_ms: 8_000 }, true), { autoplay: false });
    expect(canvas.querySelector("video")).toBe(first);
    expect(first.getAttribute("data-trim-start-ms")).toBe("3000");
    expect(first.currentTime).toBe(3);

    // Ein laufendes Video springt nicht, nur weil sich die Vorschau neu zeichnet.
    await first.play();
    first.currentTime = 4;
    renderScene(canvas, videoScene({ start_ms: 3_500, end_ms: 8_000 }, true), { autoplay: false });
    expect(first.currentTime).toBe(4);
    first.pause();
    renderScene(canvas, videoScene({ start_ms: 3_500, end_ms: 6_000 }, true), { autoplay: false });
    expect(first.currentTime).toBe(4);
    expect(first.getAttribute("data-trim-end-ms")).toBe("6000");

    // Ein Ausschnitt, der leer war, wird mit dem neuen Start wieder geprüft.
    state.duration = 3;
    first.dispatchEvent(new window.Event("durationchange") as unknown as Event);
    expect(first.getAttribute("data-trim-error")).toBe("empty");
    renderScene(canvas, videoScene({ start_ms: 1_000, end_ms: 2_500 }, true), { autoplay: false });
    expect(first.hasAttribute("data-trim-error")).toBe(false);
    expect(first.currentTime).toBe(1);

    renderScene(canvas, videoScene(undefined, true), { autoplay: false });
    expect(canvas.querySelector("video")).toBe(first);
    for (const name of ["data-trim-start-ms", "data-trim-end-ms", "data-trim-loop", "data-trim-error"]) {
      expect(first.hasAttribute(name)).toBe(false);
    }
    expect(first.loop).toBe(true);
    expect(first.style.visibility).toBe("");
    // Ohne Zuschnitt greift der Wächter nicht mehr ein.
    first.currentTime = 9;
    first.dispatchEvent(new window.Event("timeupdate") as unknown as Event);
    expect(first.currentTime).toBe(9);
    await window.happyDOM.abort();
  });

  it("moves a reused, paused video back to the start of the file when its trim is removed", async () => {
    const window = new Window();
    const canvas = window.document.createElement("div") as unknown as HTMLElement;
    renderScene(canvas, videoScene({ start_ms: 2_000, end_ms: 8_000 }), { autoplay: false });
    const video = canvas.querySelector("video")!;
    stubMedia(video, { readyState: 4, duration: 10 });
    expect(video.currentTime).toBe(2);
    renderScene(canvas, videoScene(), { autoplay: false });
    expect(canvas.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(0);
    // Without a trim before, a redraw leaves the position alone.
    video.currentTime = 3;
    renderScene(canvas, videoScene(), { autoplay: false });
    expect(video.currentTime).toBe(3);
    await window.happyDOM.abort();
  });

  it("reads the trim back for previews", async () => {
    const looping = mount(videoScene({ start_ms: 2_000, end_ms: 8_000 }, true));
    expect(readVideoTrim(looping.video())).toEqual({ start_ms: 2_000, end_ms: 8_000, loop: true });
    const open = mount(videoScene({ start_ms: 2_500, end_ms: null }));
    expect(readVideoTrim(open.video())).toEqual({ start_ms: 2_500, end_ms: null, loop: false });
    const endOnly = mount(videoScene({ start_ms: 0, end_ms: 4_000 }));
    expect(readVideoTrim(endOnly.video())).toEqual({ start_ms: 0, end_ms: 4_000, loop: false });
    const plain = mount(videoScene());
    expect(readVideoTrim(plain.video())).toBeNull();
    // Eine kaputte Szene spielt ungeschnitten statt mit Unsinn.
    const broken = mount(videoScene({ start_ms: -1, end_ms: 4_000 }));
    expect(readVideoTrim(broken.video())).toBeNull();
    const reversed = mount(videoScene({ start_ms: 5_000, end_ms: 4_000 }));
    expect(readVideoTrim(reversed.video())).toBeNull();
    await Promise.all([looping, open, endOnly, plain, broken, reversed].map((item) => item.window.happyDOM.abort()));
  });

  it.each([
    // [Fall, Zuschnitt-Start, readyState, seeking, currentTime, error, leer, bereit]
    ["ohne Zuschnitt, abspielbar", null, 3, false, 0, false, false, true],
    ["ohne Zuschnitt, lädt noch", null, 2, false, 0, false, false, false],
    ["ohne Zuschnitt, Ladefehler", null, 0, false, 0, true, false, true],
    ["Start erreicht", 2_000, 4, false, 2, false, false, true],
    ["Start erreicht, schon weiter", 2_000, 4, false, 2.4, false, false, true],
    ["Sprung läuft noch", 2_000, 4, true, 2, false, false, false],
    ["abspielbar, aber vor dem Start", 2_000, 4, false, 0, false, false, false],
    ["am Start, aber nicht abspielbar", 2_000, 2, false, 2, false, false, false],
    ["Ladefehler", 2_000, 0, false, 0, true, false, true],
    ["leerer Ausschnitt", 12_000, 1, false, 0, false, true, true]
  ] as const)("videoStartReady: %s", async (_name, start, readyState, seeking, currentTime, failed, empty, ready) => {
    const { window, video } = mount(videoScene(start === null ? undefined : { start_ms: start, end_ms: null }));
    const element = video();
    stubMedia(element, { readyState, seeking, error: failed ? ({ code: 4 } as MediaError) : null });
    element.currentTime = currentTime;
    if (empty) element.setAttribute("data-trim-error", "empty");
    expect(videoStartReady(element)).toBe(ready);
    await window.happyDOM.abort();
  });
});
