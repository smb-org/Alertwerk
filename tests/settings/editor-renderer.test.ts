import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { resolveScene, resolveSceneClientSource } from "../../src/shared/compose";
import { STARTER_COMPOSITIONS } from "../../src/composition-presets";
import { compositionEditorClientScript } from "../../src/composition-editor";
import { overlayAnimationStyle, overlayCanvasFit, renderScene } from "../../src/stage";

describe("shared composition renderer", () => {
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

  it("executes the exact browser-embedded resolver and renderer for a shape and avatar ring", async () => {
    const window = new Window();
    const clientScript = compositionEditorClientScript();
    expect(clientScript).toContain(`const render=${renderScene.toString()}`);
    expect(clientScript).toContain(resolveSceneClientSource());
    const browserResolve = window.eval(`${resolveSceneClientSource()};resolveScene`) as typeof resolveScene;
    const browserRender = window.eval(`(${renderScene.toString()})`) as typeof renderScene;
    const starter = STARTER_COMPOSITIONS.find((item) => item.id === "raid")!;
    const event = { type: "channel.raid", avatarUrl: "data:image/png;base64,AA==",
      placeholders: { name: "Mira", viewers: 24 } };
    const options = { canvas: { w: 1920, h: 1080 }, visualMs: 4_000 };
    const expected = resolveScene(starter.doc, "normal", event, options);
    const actual = browserResolve(starter.doc, "normal", event, options);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));

    const hostCanvas = window.document.createElement("div");
    const embeddedCanvas = window.document.createElement("div");
    renderScene(hostCanvas as unknown as HTMLElement, expected, { canvasHeight: 500 });
    browserRender(embeddedCanvas as unknown as HTMLElement, actual, { canvasHeight: 500 });
    const styles = (canvas: HTMLElement) => [...canvas.querySelectorAll<HTMLElement>(".aw-layer")]
      .map((layer) => ({ id: layer.dataset.layerId, style: layer.style.cssText,
        children: [...layer.children].map((child) => (child as HTMLElement).style.cssText) }));
    expect(styles(embeddedCanvas as unknown as HTMLElement)).toEqual(styles(hostCanvas as unknown as HTMLElement));
    expect(embeddedCanvas.querySelector('[data-layer-id="avatar"]')?.getAttribute("style")).toContain("border");
    await window.happyDOM.abort();
  });
});
