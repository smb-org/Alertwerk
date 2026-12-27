import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { RENDER_SCENE_EFFECTS, renderScene } from "../../src/stage";
import type { ResolvedLayer, ResolvedScene } from "../../src/shared/types";

const noMotion = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

function box(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height,
    toJSON: () => ({}) } as DOMRect;
}

function textScene(text: string, fx: NonNullable<ResolvedLayer["fx"]>): ResolvedScene {
  return {
    canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 1000, visible_ms: 1000,
    volume: 1, sound: null, tts: null,
    layers: [{
      id: "title", type: "text", x: 0, y: 0, w: 40, h: 20, z: 0, opacity: 1,
      enter: noMotion, exit: noMotion, text, fx,
      style: { font: "Arial", weight: 700, size_pct: 2, color: "#fff", stroke: null, shadow: null,
        align: "left", valign: "top", max_lines: 1, bg: null }
    }]
  };
}

function enableTextMeasurements(window: Window, measureRange: (range: Range) => DOMRect = (range) =>
  box(120, 65, Math.max(1, range.toString().length) * 5, 10),
  textBounds = box(110, 60, 50, 25), layerBounds = box(100, 50, 100, 50),
  computedTextStyle?: Pick<CSSStyleDeclaration, "fontSize" | "lineHeight">) {
  Object.defineProperty(window, "Intl", { configurable: true, value: Intl });
  if (computedTextStyle) {
    Object.defineProperty(window, "getComputedStyle", {
      configurable: true,
      value: () => computedTextStyle as CSSStyleDeclaration
    });
  }
  Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: HTMLElement) {
      return this.classList.contains("aw-layer") ? layerBounds : textBounds;
    }
  });
  Object.defineProperty(window.Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: Range) { return measureRange(this); }
  });
}

function browserDocument(window: Window): Document {
  return window.document as unknown as Document;
}

describe("stage text effects", () => {
  it("keeps effects eligible when scroll metrics exceed the visible box without clipped glyphs", async () => {
    const window = new Window();
    enableTextMeasurements(window, () => box(10, -7, 5, 124), box(0, 0, 100, 110), box(0, 0, 100, 110),
      { fontSize: "100px", lineHeight: "110px" });
    const previousScrollHeight = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "scrollHeight");
    const previousClientHeight = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "clientHeight");
    Object.defineProperty(window.HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) { return this.parentElement?.dataset.layerId === "title" ? 117 : 0; }
    });
    Object.defineProperty(window.HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) { return this.parentElement?.dataset.layerId === "title" ? 110 : 0; }
    });
    const canvas = browserDocument(window).createElement("div");
    const scene = textScene("A", { type: "split", duration_ms: 400, direction: "forward" });
    scene.layers[0]!.style!.size_pct = 20;
    const rendered = renderScene(canvas as unknown as HTMLElement,
      scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      expect(layer?.dataset.fxFallback).toBeUndefined();
      expect(layer?.querySelector('[data-fx-type="split"]')).not.toBeNull();
    } finally {
      rendered.disposeEffects();
      if (previousScrollHeight) Object.defineProperty(window.HTMLElement.prototype, "scrollHeight", previousScrollHeight);
      else Reflect.deleteProperty(window.HTMLElement.prototype, "scrollHeight");
      if (previousClientHeight) Object.defineProperty(window.HTMLElement.prototype, "clientHeight", previousClientHeight);
      else Reflect.deleteProperty(window.HTMLElement.prototype, "clientHeight");
      await window.happyDOM.abort();
    }
  });

  it("falls back when measured glyphs extend beyond the visible text box", async () => {
    const window = new Window();
    enableTextMeasurements(window, () => box(158, 65, 8, 10));
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("A", { type: "split", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      expect(layer?.dataset.fxFallback).toBe("unsupported");
      expect(layer?.querySelector('[data-fx-type="split"]')).toBeNull();
      expect(layer?.querySelector(":scope > span")?.textContent).toBe("A");
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("falls back when a full line box is clipped vertically", async () => {
    const window = new Window();
    enableTextMeasurements(window, () => box(10, -20, 5, 124), box(0, 0, 100, 110), box(0, 0, 100, 110),
      { fontSize: "100px", lineHeight: "110px" });
    const canvas = browserDocument(window).createElement("div");
    const scene = textScene("A", { type: "split", duration_ms: 400, direction: "forward" });
    scene.layers[0]!.style!.size_pct = 20;
    const rendered = renderScene(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      expect(layer?.dataset.fxFallback).toBe("unsupported");
      expect(layer?.querySelector('[data-fx-type="split"]')).toBeNull();
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("keeps effects eligible when fractional layer bounds round the line box", async () => {
    const window = new Window();
    const previousOffsetHeight = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("aw-layer") ? 180 : previousOffsetHeight?.get?.call(this) ?? 0;
      }
    });
    enableTextMeasurements(window, () => box(10, -7, 5, 124), box(0, 0, 100, 110), box(0, 0, 100, 180.4),
      { fontSize: "100px", lineHeight: "110px" });
    const canvas = browserDocument(window).createElement("div");
    const scene = textScene("A", { type: "split", duration_ms: 400, direction: "forward" });
    scene.layers[0]!.style!.size_pct = 20;
    const rendered = renderScene(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      expect(layer?.dataset.fxFallback).toBeUndefined();
      expect(layer?.querySelector('[data-fx-type="split"]')).not.toBeNull();
    } finally {
      rendered.disposeEffects();
      if (previousOffsetHeight) Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", previousOffsetHeight);
      else Reflect.deleteProperty(window.HTMLElement.prototype, "offsetHeight");
      await window.happyDOM.abort();
    }
  });

  it("preserves native shaping when isolated grapheme advances match", async () => {
    const window = new Window();
    enableTextMeasurements(window, (range) => box(120, 65, Math.max(1, range.toString().length) * 5, 10));
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("office AV", { type: "split", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      const text = layer?.querySelector<HTMLElement>(":scope > span");
      const prefix = text?.firstElementChild as HTMLElement | null;
      const glyphs = [...(layer?.querySelectorAll<HTMLElement>("[data-fx-glyph]") ?? [])];
      expect(layer?.dataset.fxFallback).toBeUndefined();
      expect(prefix?.style.fontVariantLigatures).toBe("");
      expect(prefix?.style.fontKerning).toBe("");
      expect(glyphs.length).toBeGreaterThan(0);
      expect(glyphs.every((glyph) => {
        const content = glyph.firstElementChild as HTMLElement | null;
        return glyph.style.fontVariantLigatures === "" && glyph.style.fontKerning === "" &&
          content?.style.fontVariantLigatures === "" && content.style.fontKerning === "";
      })).toBe(true);
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("keeps effects on kerned text and left-aligns glyphs at their native origins", async () => {
    const window = new Window();
    enableTextMeasurements(window, (range) => {
      const value = range.toString();
      const measure = range.startContainer.parentElement?.closest<HTMLElement>("[data-fx-shape-measure]");
      if (measure) {
        const kerned = value === "AV" && measure.style.fontKerning !== "none";
        return box(120, 65, kerned ? 16 : value.length * 10, 10);
      }
      return value === "A" ? box(120, 65, 6, 10) : box(126, 65, 10, 10);
    });
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("AV", { type: "split", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      expect(layer?.dataset.fxFallback).toBeUndefined();
      const glyphs = [...(layer?.querySelectorAll<HTMLElement>("[data-fx-glyph]") ?? [])];
      expect(glyphs.map((glyph) => [glyph.textContent, glyph.style.left, glyph.style.justifyContent]))
        .toEqual([["A", "20px", "flex-start"], ["V", "26px", "flex-start"]]);
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("falls back to native text when shaping changes isolated grapheme advances", async () => {
    const window = new Window();
    enableTextMeasurements(window, (range) => {
      const value = range.toString();
      const measure = range.startContainer.parentElement?.closest<HTMLElement>("[data-fx-shape-measure]");
      const width = measure?.dataset.fxShapeMeasure === "grapheme" ? 10 : value.length * 8;
      return box(120, 65, width, 10);
    });
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("fi", { type: "split", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      expect(layer?.dataset.fxFallback).toBe("shaping");
      expect(layer?.style.fontVariantLigatures).toBe("");
      expect(layer?.querySelector('[data-fx-type="split"]')).toBeNull();
      expect(layer?.querySelector(":scope > span")?.textContent).toBe("fi");
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("decides on shaping in scene pixels regardless of the preview font size", async () => {
    const fallbackAt = async (canvasHeight: number, deviation: number): Promise<string | undefined> => {
      const window = new Window();
      const scale = canvasHeight / 500;
      enableTextMeasurements(window, (range) => {
        const measure = range.startContainer.parentElement?.closest<HTMLElement>("[data-fx-shape-measure]");
        const isolated = measure?.dataset.fxShapeMeasure === "grapheme";
        return box(10 * scale, 5 * scale, (isolated ? 10 + deviation : 10) * scale, 10 * scale);
      }, box(0, 0, 400 * scale, 100 * scale), box(0, 0, 400 * scale, 100 * scale));
      const canvas = browserDocument(window).createElement("div");
      const rendered = renderScene(canvas as unknown as HTMLElement,
        textScene("AV", { type: "split", duration_ms: 400, direction: "forward" }),
        { reducedMotion: false, canvasHeight }, RENDER_SCENE_EFFECTS);
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      const fallback = layer?.dataset.fxFallback;
      rendered.disposeEffects();
      await window.happyDOM.abort();
      return fallback;
    };

    for (const canvasHeight of [500, 200, 1000]) {
      expect(await fallbackAt(canvasHeight, 0.8)).toBe("shaping");
      expect(await fallbackAt(canvasHeight, 0.4)).toBeUndefined();
    }
  });

  it("falls back to native text for right-to-left scripts", async () => {
    const samples = ["ש", "ﻻ", "ܐ", "ހ", "ߊ", "𞤀"];
    for (const source of samples) {
      const window = new Window();
      enableTextMeasurements(window);
      const canvas = browserDocument(window).createElement("div");
      const rendered = renderScene(canvas as unknown as HTMLElement,
        textScene(source, { type: "split", duration_ms: 400, direction: "forward" }),
        { reducedMotion: false }, RENDER_SCENE_EFFECTS);

      try {
        const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
        expect(layer?.dataset.fxFallback).toBe("unsupported");
        expect(layer?.querySelector('[data-fx-type="split"]')).toBeNull();
        expect(layer?.querySelector(":scope > span")?.textContent).toBe(source);
      } finally {
        rendered.disposeEffects();
        await window.happyDOM.abort();
      }
    }
  });

  it("restores native text when a resize makes glyphs exceed the text clip", async () => {
    const window = new Window();
    let glyphLeft = 120;
    enableTextMeasurements(window, () => box(glyphLeft, 65, 5, 10));
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("A", { type: "split", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      expect(layer?.querySelector('[data-fx-type="split"]')).not.toBeNull();
      glyphLeft = 158;
      window.dispatchEvent(new window.Event("resize"));
      expect(layer?.dataset.fxFallback).toBe("unsupported");
      expect(layer?.querySelector('[data-fx-type="split"]')).toBeNull();
      expect(layer?.querySelector(":scope > span")?.textContent).toBe("A");
      expect(layer?.querySelector(":scope > span")?.childNodes).toHaveLength(1);
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("restores native text on completion and reactivates for a backward seek", async () => {
    const window = new Window();
    enableTextMeasurements(window);
    const canvas = browserDocument(window).createElement("div");
    const source = "office AV";
    const scene = textScene(source, { type: "split", duration_ms: 400, direction: "forward" });
    scene.visual_ms = 800;
    scene.visible_ms = 1200;
    scene.tts = { url: "/tts", start_ms: 0, ms: 1200 };
    const rendered = renderScene(canvas as unknown as HTMLElement,
      scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');

    try {
      expect(layer?.style.fontVariantLigatures).toBe("none");
      expect(rendered.seekEffects(400)).toBe(true);
      expect(layer?.style.fontVariantLigatures).toBe("none");
      const nativeText = layer?.querySelector<HTMLElement>(":scope > span");
      expect(nativeText?.textContent).toBe(source);
      expect(nativeText?.childNodes).toHaveLength(1);
      expect(nativeText?.firstChild?.nodeType).toBe(window.Node.TEXT_NODE);
      expect(layer?.querySelector("[data-fx-type='split']")).toBeNull();
      expect(rendered.seekEffects(800)).toBe(true);
      expect(nativeText?.textContent).toBe(source);

      expect(rendered.seekEffects(100)).toBe(false);
      expect(layer?.querySelector("[data-fx-type='split']")).not.toBeNull();
      expect(layer?.querySelectorAll("[data-fx-glyph]")).toHaveLength(8);
      expect(rendered.seekEffects(400)).toBe(true);
      expect(layer?.querySelector("[data-fx-type='split']")).toBeNull();
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  /** „Anna 12 b“ mit eigener Farbe für Name und Zahl. */
  function coloredScene(fx?: NonNullable<ResolvedLayer["fx"]>): ResolvedScene {
    const scene = textScene("Anna 12 b", fx ?? { type: "split", duration_ms: 400, direction: "forward" });
    if (!fx) delete scene.layers[0]!.fx;
    scene.layers[0]!.inserted = { color: "#e9a23b", ranges: [[0, 4], [5, 7]] };
    return scene;
  }
  const coloredText = (root: Element | null | undefined): string[] =>
    [...root?.querySelectorAll<HTMLElement>("span") ?? []].filter((span) => span.style.color === "#e9a23b")
      .map((span) => span.textContent ?? "");

  it("colors inserted values and keeps viewer text as text", async () => {
    const window = new Window();
    const canvas = browserDocument(window).createElement("div");
    const scene = coloredScene();
    scene.layers[0]!.text = "<b>x</b> ist da";
    scene.layers[0]!.inserted!.ranges = [[0, 8]];
    renderScene(canvas as unknown as HTMLElement, scene);
    const text = canvas.querySelector('[data-layer-id="title"] > span');
    expect(text?.textContent).toBe("<b>x</b> ist da");
    expect(text?.querySelector("b")).toBeNull();
    expect(coloredText(text)).toEqual(["<b>x</b>"]);
    await window.happyDOM.abort();
  });

  it.each(["split", "decrypt", "wave"] as const)("keeps both colors during and after %s", async (type) => {
    const window = new Window();
    enableTextMeasurements(window);
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement, coloredScene(type === "wave"
      ? { type, amplitude_em: 0.1, period_ms: 1000, direction: "forward" } : { type, duration_ms: 400, direction: "forward" }),
    { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    try {
      rendered.seekEffects(100);
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]')!;
      expect(layer.dataset.fxFallback).toBeUndefined();
      expect([...layer.querySelectorAll<HTMLElement>("[data-fx-glyph]")].map((glyph) => glyph.style.color))
        .toEqual([...Array<string>(6).fill("#e9a23b"), "inherit"]);
      if (type === "wave") return;
      rendered.seekEffects(400);
      const text = layer.querySelector(":scope > span");
      expect(layer.querySelector("[data-fx-type]")).toBeNull();
      expect(text?.textContent).toBe("Anna 12 b");
      expect(coloredText(text)).toEqual(["Anna", "12"]);
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("keeps the color of values behind the animated part of a long text", async () => {
    const window = new Window();
    enableTextMeasurements(window);
    const canvas = browserDocument(window).createElement("div");
    const scene = coloredScene({ type: "split", duration_ms: 400, direction: "forward" });
    scene.layers[0]!.text = `${"a".repeat(45)}Annalena im 12. Monat`;
    scene.layers[0]!.inserted!.ranges = [[45, 53], [57, 59]];
    const rendered = renderScene(canvas as unknown as HTMLElement, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]')!;
      expect(layer.dataset.fxFallback).toBeUndefined();
      const rest = layer.querySelector(":scope > span")?.lastElementChild;
      expect(rest?.textContent).toBe("alena im 12. Monat");
      expect(coloredText(rest)).toEqual(["alena", "12"]);
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("restores native text when Decrypt completes", async () => {
    const window = new Window();
    enableTextMeasurements(window);
    const canvas = browserDocument(window).createElement("div");
    const source = "office AV";
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene(source, { type: "decrypt", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      expect(rendered.seekEffects(400)).toBe(true);
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      const nativeText = layer?.querySelector<HTMLElement>(":scope > span");
      expect(nativeText?.textContent).toBe(source);
      expect(nativeText?.childNodes).toHaveLength(1);
      expect(layer?.querySelector("[data-fx-type='decrypt']")).toBeNull();
      expect(rendered.seekEffects(100)).toBe(false);
      expect(layer?.querySelector("[data-fx-type='decrypt']")).not.toBeNull();
      expect(rendered.seekEffects(400)).toBe(true);
      expect(layer?.querySelector("[data-fx-type='decrypt']")).toBeNull();
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("scales wide Decrypt replacements to their original glyph slots", async () => {
    const window = new Window();
    enableTextMeasurements(window, (range) => {
      const value = range.toString();
      const measure = range.startContainer.parentElement?.closest("[data-fx-measure]");
      const width = measure && value !== "i" ? 30 : value === "i" ? 10 : 5;
      return box(120, 65, width, 10);
    });
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("i", { type: "decrypt", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      rendered.seekEffects(0);
      const glyph = canvas.querySelector<HTMLElement>("[data-fx-glyph]");
      const replacement = glyph?.querySelector<HTMLElement>(":scope > span");
      expect(glyph?.style.width).toBe("10px");
      expect(glyph?.style.overflow).toBe("hidden");
      expect(replacement?.textContent).not.toBe("i");
      expect(replacement?.style.transform).toBe("scaleX(0.3333)");
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("measures Decrypt replacement widths at the current layer scale", async () => {
    const window = new Window();
    let layerScale = 2;
    enableTextMeasurements(window, (range) => {
      const value = range.toString();
      const measure = range.startContainer.parentElement?.closest("[data-fx-measure]");
      const width = measure && value !== "i" ? 30 * layerScale : value === "i" ? 10 * layerScale : 5;
      return box(120, 65, width, 10);
    });
    const prototype = window.HTMLElement.prototype;
    const previousBounds = Object.getOwnPropertyDescriptor(prototype, "getBoundingClientRect");
    const getBounds = prototype.getBoundingClientRect;
    const previousOffsetWidth = Object.getOwnPropertyDescriptor(prototype, "offsetWidth");
    Object.defineProperty(prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("aw-layer") ? 100 : previousOffsetWidth?.get?.call(this) ?? 0;
      }
    });
    Object.defineProperty(prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: HTMLElement) {
        const bounds = getBounds.call(this);
        if (!this.classList.contains("aw-layer")) return bounds;
        return box(bounds.left, bounds.top, 100 * layerScale, bounds.height);
      }
    });
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("i", { type: "decrypt", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      layerScale = 3;
      rendered.seekEffects(0);
      expect(canvas.querySelector<HTMLElement>("[data-fx-glyph] > span")?.style.transform).toBe("scaleX(0.3333)");
    } finally {
      rendered.disposeEffects();
      if (previousBounds) Object.defineProperty(prototype, "getBoundingClientRect", previousBounds);
      else Reflect.deleteProperty(prototype, "getBoundingClientRect");
      if (previousOffsetWidth) Object.defineProperty(prototype, "offsetWidth", previousOffsetWidth);
      else Reflect.deleteProperty(prototype, "offsetWidth");
      await window.happyDOM.abort();
    }
  });

  it("measures a failed text effect again only after the layout has changed", async () => {
    const window = new Window();
    let glyphLeft = 120;
    let measurements = 0;
    enableTextMeasurements(window, () => {
      measurements += 1;
      return box(glyphLeft, 65, 5, 10);
    });
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("A", { type: "split", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      const layer = canvas.querySelector<HTMLElement>('[data-layer-id="title"]');
      glyphLeft = 158;
      window.dispatchEvent(new window.Event("resize"));
      expect(layer?.dataset.fxFallback).toBe("unsupported");
      measurements = 0;
      for (const elapsedMs of [10, 50, 90]) rendered.seekEffects(elapsedMs);
      expect(measurements).toBe(0);
      expect(layer?.querySelector('[data-fx-type="split"]')).toBeNull();

      glyphLeft = 120;
      window.dispatchEvent(new window.Event("resize"));
      rendered.seekEffects(130);
      expect(layer?.dataset.fxFallback).toBeUndefined();
      expect(layer?.querySelector('[data-fx-type="split"]')).not.toBeNull();
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("does not remeasure an unchanged Decrypt symbol on every seek", async () => {
    const window = new Window();
    let replacementMeasurements = 0;
    enableTextMeasurements(window, (range) => {
      if (range.startContainer.parentElement?.closest("[data-fx-measure]")) replacementMeasurements += 1;
      return box(120, 65, 10, 10);
    });
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("i", { type: "decrypt", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      rendered.seekEffects(0);
      expect(replacementMeasurements).toBe(1);
      rendered.seekEffects(50);
      expect(replacementMeasurements).toBe(1);
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("keeps Split and Wave glyph painting unconstrained by their advance slots", async () => {
    const window = new Window();
    enableTextMeasurements(window);
    try {
      for (const fx of [
        { type: "split", duration_ms: 400, direction: "forward" },
        { type: "wave", amplitude_em: 0.12, period_ms: 1000, direction: "forward" }
      ] as const) {
        const canvas = browserDocument(window).createElement("div");
        const rendered = renderScene(canvas as unknown as HTMLElement, textScene("A", fx as never),
          { reducedMotion: false }, RENDER_SCENE_EFFECTS);
        rendered.seekEffects(100);
        const glyph = canvas.querySelector<HTMLElement>("[data-fx-glyph]");
        expect(glyph?.style.overflow).not.toBe("hidden");
        rendered.disposeEffects();
        canvas.remove();
      }
    } finally {
      await window.happyDOM.abort();
    }
  });

  it("holds Wave at its last sampled frame through the TTS tail", async () => {
    const window = new Window();
    enableTextMeasurements(window);
    const canvas = browserDocument(window).createElement("div");
    const scene = textScene("AB", { type: "wave", amplitude_em: 0.12, period_ms: 1000, direction: "forward" });
    scene.visible_ms = 1400;
    scene.tts = { url: "/tts", start_ms: 0, ms: 1400 };
    const rendered = renderScene(canvas as unknown as HTMLElement, scene,
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      rendered.seekEffects(900);
      const effect = canvas.querySelector<HTMLElement>("[data-fx-type='wave']");
      const glyphs = [...canvas.querySelectorAll<HTMLElement>("[data-fx-glyph]")];
      expect(rendered.seekEffects(1000)).toBe(true);
      expect(canvas.querySelector("[data-fx-type='wave']")).toBe(effect);
      const finalPositions = glyphs.map((glyph) => glyph.style.transform);
      expect(rendered.seekEffects(1200)).toBe(true);
      expect(canvas.querySelector("[data-fx-type='wave']")).toBe(effect);
      expect(glyphs.map((glyph) => glyph.style.transform)).toEqual(finalPositions);
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("runs glyph effects in the window of their layer and stays unsettled while its end is open", async () => {
    const effects: Array<NonNullable<ResolvedLayer["fx"]>> = [
      { type: "split", duration_ms: 400, direction: "forward" }, { type: "decrypt", duration_ms: 400, direction: "forward" },
      { type: "wave", amplitude_em: 0.25, period_ms: 1000, direction: "forward" }
    ];
    for (const fx of effects) {
      const window = new Window();
      enableTextMeasurements(window);
      const canvas = browserDocument(window).createElement("div");
      const scene = textScene("AB", fx);
      scene.after_voice = { voice_end_ms: 5000, wait_ms: 2000, min_visible_ms: 0, rest_ms: 1000 };
      scene.layers[0]!.start = "after_voice";
      const rendered = renderScene(canvas as unknown as HTMLElement, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
      const glyphs = () => [...canvas.querySelectorAll<HTMLElement>("[data-fx-glyph]")]
        .map((glyph) => [glyph.textContent, glyph.style.opacity, glyph.style.transform]);

      try {
        rendered.seekEffects(0);
        const first = glyphs();
        rendered.seekEffects(100);
        const running = glyphs();
        expect(first).toHaveLength(2);
        expect(running).not.toEqual(first);

        expect(rendered.seekEffects(4000, () => null)).toBe(false);
        expect(glyphs()).toEqual(first);
        const open = () => ({ startMs: 5000, exitStartMs: null, endMs: null });
        expect(rendered.seekEffects(5100, open)).toBe(false);
        expect(glyphs()).toEqual(running);
        // Split and Decrypt are done after their duration and show the native text, but the loop goes on.
        expect(rendered.seekEffects(8000, open)).toBe(false);
        expect(glyphs()).toHaveLength(fx.type === "wave" ? 2 : 0);
        expect(rendered.seekEffects(8000, () => ({ startMs: 5000, exitStartMs: 7000, endMs: 7000 }))).toBe(true);
      } finally {
        rendered.disposeEffects();
        await window.happyDOM.abort();
      }
    }
  });

  it("moves Wave crests forward and reverse across successive graphemes", async () => {
    const window = new Window();
    enableTextMeasurements(window);
    try {
      for (const direction of ["forward", "reverse"] as const) {
        const canvas = browserDocument(window).createElement("div");
        const rendered = renderScene(canvas as unknown as HTMLElement,
          textScene("AB", { type: "wave", amplitude_em: 0.25, period_ms: 1000, direction }),
          { reducedMotion: false }, RENDER_SCENE_EFFECTS);
        const glyphs = [...canvas.querySelectorAll<HTMLElement>("[data-fx-glyph]")];
        const wave = (elapsedMs: number): number[] => {
          rendered.seekEffects(elapsedMs);
          return glyphs.map((glyph) => Number(glyph.style.transform.match(/translateY\(([-\d.]+)px\)/u)?.[1] ?? 0));
        };

        const crestAtA = wave(250);
        const crestAtB = wave(375);
        if (direction === "forward") {
          expect(crestAtA[0]).toBeGreaterThan(crestAtA[1]!);
          expect(crestAtB[1]).toBeGreaterThan(crestAtB[0]!);
        } else {
          expect(crestAtA[1]).toBeGreaterThan(crestAtA[0]!);
          expect(crestAtB[0]).toBeGreaterThan(crestAtB[1]!);
        }
        rendered.disposeEffects();
        canvas.remove();
      }
    } finally {
      await window.happyDOM.abort();
    }
  });

  it("reveals Split glyphs at their final positions", async () => {
    const window = new Window();
    enableTextMeasurements(window);
    const canvas = browserDocument(window).createElement("div");
    const rendered = renderScene(canvas as unknown as HTMLElement,
      textScene("AB", { type: "split", duration_ms: 400, direction: "forward" }),
      { reducedMotion: false }, RENDER_SCENE_EFFECTS);

    try {
      rendered.seekEffects(100);
      const firstGlyph = canvas.querySelector<HTMLElement>("[data-fx-glyph]");
      expect(firstGlyph?.style.opacity).toBe("0.5");
      expect(firstGlyph?.style.transform).toBe("none");
    } finally {
      rendered.disposeEffects();
      await window.happyDOM.abort();
    }
  });

  it("measures attached glyphs in layer-local pixels and refreshes after resize", () => {
    const doc = document;
    const view = doc.defaultView!;
    const canvas = doc.createElement("div");
    canvas.style.width = "1000px";
    canvas.style.height = "500px";
    doc.body.appendChild(canvas);

    const previousBounds = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
    const getBounds = HTMLElement.prototype.getBoundingClientRect;
    const previousOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    const previousOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    const rangePrototype = view.Range.prototype;
    const previousRangeBounds = Object.getOwnPropertyDescriptor(rangePrototype, "getBoundingClientRect");
    let glyphInsetX = 10;
    Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value(this: HTMLElement) {
        if (this.dataset.layerId === "glyphs") {
          return { left: 100, top: 50, right: 200, bottom: 100, width: 100, height: 50, x: 100, y: 50,
            toJSON: () => ({}) } as DOMRect;
        }
        if (this.tagName === "SPAN") return box(110, 60, 90, 35);
        return getBounds.call(this);
      }
    });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.layerId === "glyphs") return 200;
        return previousOffsetWidth?.get?.call(this) ?? previousOffsetWidth?.value ?? 0;
      }
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.layerId === "glyphs") return 100;
        return previousOffsetHeight?.get?.call(this) ?? previousOffsetHeight?.value ?? 0;
      }
    });
    Object.defineProperty(rangePrototype, "getBoundingClientRect", {
      configurable: true,
      value(this: Range) {
        const shapeMeasure = this.startContainer.parentElement?.closest("[data-fx-shape-measure]");
        if (shapeMeasure) {
          const width = Math.max(1, this.toString().length) * 5;
          return { left: 100, top: 60, right: 100 + width, bottom: 70, width, height: 10, x: 100, y: 60,
            toJSON: () => ({}) } as DOMRect;
        }
        const layer = this.startContainer.parentElement?.closest<HTMLElement>("[data-layer-id]");
        if (!layer?.isConnected) {
          return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0,
            toJSON: () => ({}) } as DOMRect;
        }
        const left = 100 + glyphInsetX + this.startOffset * 10;
        return { left, top: 60, right: left + 5, bottom: 70, width: 5, height: 10, x: left, y: 60,
          toJSON: () => ({}) } as DOMRect;
      }
    });

    const scene: ResolvedScene = {
      canvas: { w: 1000, h: 500 }, state: "normal", visual_ms: 1000, visible_ms: 1000, volume: 1,
      sound: null, tts: null,
      layers: [{
        id: "glyphs", type: "text", x: 0, y: 0, w: 20, h: 20, z: 0, opacity: 1,
        enter: { type: "none", delay_ms: 0, duration_ms: 0 },
        exit: { type: "none", delay_ms: 0, duration_ms: 0 },
        fx: { type: "split", duration_ms: 400, direction: "forward" },
        text: "Hi",
        style: {
          font: "Arial", weight: 700, size_pct: 2, color: "#fff", stroke: null, shadow: null,
          align: "left", valign: "top", max_lines: 1, bg: null
        }
      }]
    };

    let rendered: ReturnType<typeof renderScene> | undefined;
    try {
      rendered = renderScene(canvas, scene, { reducedMotion: false }, RENDER_SCENE_EFFECTS);
      const effect = canvas.querySelector<HTMLElement>('[data-layer-id="glyphs"] [data-fx-type="split"]');
      expect(effect).not.toBeNull();
      const secondGlyph = effect!.querySelectorAll<HTMLElement>("[data-fx-glyph]")[1]!;
      expect(secondGlyph.style.left).toBe("40px");
      expect(secondGlyph.style.top).toBe("20px");
      expect(secondGlyph.style.width).toBe("10px");
      expect(secondGlyph.style.height).toBe("20px");

      glyphInsetX = 20;
      view.dispatchEvent(new Event("resize"));
      expect(secondGlyph.style.left).toBe("60px");
    } finally {
      rendered?.disposeEffects();
      canvas.remove();
      if (previousBounds) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", previousBounds);
      else Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
      if (previousOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", previousOffsetWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
      if (previousOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", previousOffsetHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
      if (previousRangeBounds) Object.defineProperty(rangePrototype, "getBoundingClientRect", previousRangeBounds);
      else Reflect.deleteProperty(rangePrototype, "getBoundingClientRect");
    }
  });
});
