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
