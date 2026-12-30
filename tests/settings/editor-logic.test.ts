import { describe, expect, it } from "vitest";
import { BoundedHistory, clampGeometry, cropFrameToContent, orderLayersForEditor, resizeGeometry, snapGeometry,
  snapResizeGeometry, validateUpload } from "../../src/editor";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { validateComposition } from "../../src/shared/compose";

describe("composition editor logic", () => {
  it("snaps layer edges and centers to canvas and neighboring layers", () => {
    const layers = [
      { id: "selected", x: 43.8, y: 20, w: 10, h: 10 },
      { id: "other", x: 54.2, y: 20, w: 12, h: 10 }
    ];

    expect(snapGeometry(layers, "selected", { x: 44.3, y: 44.4, w: 10, h: 10 })).toEqual({
      geometry: { x: 44.2, y: 45, w: 10, h: 10 },
      guides: [{ axis: "x", value: 54.2 }, { axis: "y", value: 50 }]
    });
  });

  it("snaps only the dragged resize edge and keeps its opposite edge anchored", () => {
    const layers = [
      { id: "selected", x: 10, y: 20, w: 30, h: 20 },
      { id: "other", x: 50, y: 60, w: 10, h: 10 },
      { id: "anchor", x: 10, y: 60, w: 10, h: 10 }
    ];
    expect(snapGeometry(layers, "selected", { x: 10, y: 20, w: 39.4, h: 20 }, false, 1, "e"))
      .toEqual({ geometry: { x: 10, y: 20, w: 40, h: 20 }, guides: [{ axis: "x", value: 50 }] });
    expect(snapGeometry(layers, "selected", { x: 9.4, y: 20, w: 30.6, h: 20 }, false, 1, "w"))
      .toEqual({ geometry: { x: 10, y: 20, w: 30, h: 20 }, guides: [{ axis: "x", value: 10 }] });
  });

  it("resizes from a handle and keeps the ratio when requested", () => {
    expect(resizeGeometry({ x: 10, y: 20, w: 30, h: 20 }, "se", 6, 4, true)).toEqual({
      x: 10, y: 20, w: 36, h: 24
    });
    expect(resizeGeometry({ x: 10, y: 20, w: 30, h: 20 }, "e", 6, 0, true)).toEqual({
      x: 10, y: 18, w: 36, h: 24
    });
  });

  describe("corner resize with opposite axes", () => {
    const box = { x: 10, y: 10, w: 40, h: 40 };
    const corner = (handle: string, dx: number, dy: number, ratio?: number) => resizeGeometry(box, handle, dx, dy, true, ratio);

    it("stays continuous where the dominant axis flips", () => {
      for (const [dy, size] of [[-19.9, 40.1], [-20.1, 39.9]] as const) {
        const result = corner("se", 20, dy);
        expect(result.w).toBeCloseTo(size, 3);
        expect(result.h).toBeCloseTo(size, 3);
      }
    });

    it("keeps the old result for same-direction and single-axis drags", () => {
      expect(corner("se", 20, 0)).toMatchObject({ w: 60, h: 60 });
      expect(corner("se", -20, -5)).toMatchObject({ w: 20, h: 20 });
      expect(resizeGeometry({ x: 10, y: 20, w: 30, h: 20 }, "se", 6, -4, true)).toMatchObject({ w: 30, h: 20 });
    });

    it("keeps the bottom right corner fixed on nw", () => {
      const result = corner("nw", -20, 19.9);
      expect(result.w).toBeCloseTo(40.1, 3);
      expect(result.h).toBeCloseTo(40.1, 3);
      expect(result.x + result.w).toBeCloseTo(50, 3);
      expect(result.y + result.h).toBeCloseTo(50, 3);
    });

    it("does not jump for a box that is not in the target ratio yet", () => {
      const avatar = { x: 10, y: 10, w: 40, h: 20 };
      const a = resizeGeometry(avatar, "se", 0.2, 10, true, 9 / 16);
      const b = resizeGeometry(avatar, "se", -0.2, 10, true, 9 / 16);
      expect(Math.abs(a.w - b.w)).toBeLessThan(1);
      expect(Math.abs(a.h - b.h)).toBeLessThan(1);
    });

    it("keeps a given aspect ratio", () => {
      const result = corner("se", 20, -10, 1080 / 1920);
      expect(result.w / result.h).toBeCloseTo(1080 / 1920, 3);
    });

    it("stays within 0.1 to 150 and keeps the ratio on extreme drags", () => {
      for (const [dx, dy] of [[500, -500], [-500, 500], [1000, -10], [-10, 1000], [500, -499]]) {
        for (const handle of ["se", "nw", "ne", "sw"]) {
          const result = corner(handle, handle.includes("e") ? dx : -dx, handle.includes("s") ? dy : -dy);
          expect(result.w).toBeGreaterThanOrEqual(0.1 - 1e-9);
          expect(result.h).toBeGreaterThanOrEqual(0.1 - 1e-9);
          expect(result.w).toBeLessThanOrEqual(150 + 1e-9);
          expect(result.h).toBeLessThanOrEqual(150 + 1e-9);
          expect(result.w / result.h).toBeCloseTo(1, 3);
        }
      }
    });
  });

  it("supports a canvas-aware aspect ratio for square avatar resizing", () => {
    const original = { x: 4.375, y: 0, w: 11.25, h: 20 };
    const resized = resizeGeometry(original, "e", 3, 0, true, 1080 / 1920);

    expect(resized.w / resized.h).toBeCloseTo(1080 / 1920, 3);
    expect(resized.y + resized.h / 2).toBeCloseTo(original.y + original.h / 2, 3);
  });

  it("keeps the aspect ratio when a snapped Shift resize moves only one edge", () => {
    const original = { x: 10, y: 20, w: 30, h: 20 };
    const layers = [
      { id: "selected", ...original },
      { id: "neighbor", x: 50, y: 70, w: 10, h: 10 }
    ];
    const result = snapResizeGeometry(layers, "selected", original, "e", { x: 10, y: 20, w: 39.4, h: 26.2667 }, true);
    expect(result.geometry.w).toBe(40);
    expect(result.geometry.w / result.geometry.h).toBeCloseTo(1.5);
    expect(result.geometry.y + result.geometry.h / 2).toBeCloseTo(30);
    expect(result.guides).toEqual([{ axis: "x", value: 50 }]);
  });

  it("orders equal-z layers the same way the renderer paints them", () => {
    const layers = [{ id: "first", z: 1 }, { id: "second", z: 1 }, { id: "top", z: 2 }];
    expect(orderLayersForEditor(layers).map((layer) => layer.id)).toEqual(["top", "second", "first"]);
  });

  it("keeps the opposite edge fixed when a west or north resize crosses it", () => {
    expect(resizeGeometry({ x: 10, y: 20, w: 30, h: 20 }, "w", 40, 0)).toEqual({
      x: 39.9, y: 20, w: 0.1, h: 20
    });
    expect(resizeGeometry({ x: 10, y: 20, w: 30, h: 20 }, "n", 0, 30)).toEqual({
      x: 10, y: 39.9, w: 30, h: 0.1
    });
  });

  it("clamps editor geometry to the supported position and size ranges", () => {
    expect(clampGeometry({ x: -80, y: 190, w: -2, h: 180 })).toEqual({
      x: -50, y: 150, w: 0.1, h: 150
    });
  });

  it("keeps undo history bounded and supports redo after an undo", () => {
    const history = new BoundedHistory({ value: 0 }, 2);
    history.push({ value: 1 });
    history.push({ value: 2 });
    history.push({ value: 3 });

    expect(history.undo()).toEqual({ value: 2 });
    expect(history.undo()).toEqual({ value: 1 });
    expect(history.undo()).toBeNull();
    expect(history.redo()).toEqual({ value: 2 });
  });

  it("retains exactly fifty completed edits and restores the latest state after redo", () => {
    const history = new BoundedHistory({ value: 0 }, 50);
    for (let value = 1; value <= 55; value += 1) history.push({ value });
    const undone = Array.from({ length: 50 }, () => history.undo()?.value);
    expect(undone).toEqual(Array.from({ length: 50 }, (_, index) => 54 - index));
    expect(history.undo()).toBeNull();
    const redone = Array.from({ length: 50 }, () => history.redo()?.value);
    expect(redone).toEqual(Array.from({ length: 50 }, (_, index) => 6 + index));
    expect(history.redo()).toBeNull();
  });

  it("validates media uploads against the supported MIME and size limit", () => {
    expect(validateUpload({ type: "video/mp4", size: 1_000 })).toBeNull();
    expect(validateUpload({ type: "application/pdf", size: 1_000 })).toBe("unsupported_type");
    expect(validateUpload({ type: "image/png", size: 60 * 1024 * 1024 })).toBe("too_large");
    expect(validateUpload({ type: "audio/x-wav", size: 1_000 })).toBeNull();
    expect(validateUpload({ type: "audio/x-wav", size: 0 })).toBe("empty");
  });

  it("crops a full-scene alert to its content and preserves scene-space pixel geometry", () => {
    const base = createStandardAlertDocument();
    const main = base.layers.find((layer) => layer.type === "text")!;
    if (main.type !== "text") throw new Error("text fixture required");
    const doc = { ...base, layers: [{ ...main, x: 12, y: 60, w: 76, h: 26, size_pct: 5 }] };
    const cropped = cropFrameToContent(doc, { w: 1920, h: 1080 });

    expect(cropped.doc.frame).toMatchObject({ w: 1459, h: 281, x: 12, y: 60, sw: 76 });
    expect(cropped.doc.layers[0]).toMatchObject({ x: 0, y: 0, w: 100, h: 100 });
    expect(cropped.doc.layers[0]).toMatchObject({ size_pct: expect.closeTo(5 * 100 / 26) });
    const layer = cropped.doc.layers[0]!;
    const frame = cropped.doc.frame!;
    const before = { x: 1920 * 0.12, y: 1080 * 0.6, w: 1920 * 0.76, h: 1080 * 0.26 };
    const after = {
      x: 1920 * frame.x / 100 + 1920 * frame.sw / 100 * layer.x / 100,
      y: 1080 * frame.y / 100 + 1920 * frame.sw / 100 * frame.h / frame.w * layer.y / 100,
      w: 1920 * frame.sw / 100 * layer.w / 100,
      h: 1920 * frame.sw / 100 * frame.h / frame.w * layer.h / 100
    };
    expect(Math.abs(after.x - before.x)).toBeLessThan(0.5);
    expect(Math.abs(after.y - before.y)).toBeLessThan(0.5);
    expect(Math.abs(after.w - before.w)).toBeLessThan(0.5);
    expect(Math.abs(after.h - before.h)).toBeLessThan(0.5);
  });

  it("crops an existing frame using its current placement and dimensions", () => {
    const base = createStandardAlertDocument();
    const main = base.layers.find((layer) => layer.type === "text")!;
    if (main.type !== "text") throw new Error("text fixture required");
    const doc = { ...base, frame: { w: 800, h: 300, x: 10, y: 20, sw: 50 },
      layers: [{ ...main, x: 20, y: 20, w: 60, h: 60 }] };

    expect(cropFrameToContent(doc, { w: 1920, h: 1080 }).doc.frame)
      .toMatchObject({ w: 480, h: 180, x: 20, y: expect.closeTo(26.6667), sw: 30 });
  });

  it("keeps remapped layer geometry valid when content crosses the scene edge", () => {
    const base = createStandardAlertDocument();
    const panel = base.layers.find((layer) => layer.id === "panel")!;
    const doc = { ...base, layers: [{ ...panel, x: -10, y: 20, w: 20, h: 40 }] };

    const cropped = cropFrameToContent(doc, { w: 1920, h: 1080 });

    expect(cropped.clamped).toBe(true);
    expect(cropped.doc.layers[0]).toMatchObject({ x: -50, w: 150 });
    expect(validateComposition(cropped.doc).valid).toBe(true);
  });

  it("expands a crop to the minimum frame height without stretching its layer", () => {
    const base = createStandardAlertDocument();
    const panel = base.layers.find((layer) => layer.id === "panel")!;
    const doc = { ...base, frame: { w: 800, h: 200, x: 10, y: 20, sw: 50 },
      layers: [{ ...panel, x: 0, y: 0, w: 50, h: 10 }] };

    const cropped = cropFrameToContent(doc, { w: 1920, h: 1080 });

    expect(cropped.clamped).toBe(true);
    expect(cropped.doc.frame).toMatchObject({ w: 400, h: 50 });
    expect(cropped.doc.layers[0]).toMatchObject({ w: 100, h: 40 });
  });

  it("leaves a crop unchanged when all layer content is outside the scene", () => {
    const base = createStandardAlertDocument();
    const panel = base.layers.find((layer) => layer.id === "panel")!;
    const doc = { ...base, layers: [{ ...panel, x: 100, y: 100, w: 10, h: 10 }] };

    expect(cropFrameToContent(doc, { w: 1920, h: 1080 })).toEqual({ doc, clamped: false });
  });

  it("leaves an empty composition unchanged and reports style values clamped by crop", () => {
    const base = createStandardAlertDocument();
    const empty = { ...base, layers: [] };
    expect(cropFrameToContent(empty, { w: 1920, h: 1080 })).toEqual({ doc: empty, clamped: false });

    const main = base.layers.find((layer) => layer.type === "text")!;
    if (main.type !== "text") throw new Error("text fixture required");
    const doc = { ...base, layers: [{ ...main, x: 12, y: 60, w: 76, h: 26, size_pct: 40 }] };
    const cropped = cropFrameToContent(doc, { w: 1920, h: 1080 });
    expect(cropped.clamped).toBe(true);
    expect(cropped.doc.layers[0]).toMatchObject({ size_pct: 50 });
  });

  it("keeps the visible glow of a shape inside the cropped frame", () => {
    const base = createStandardAlertDocument();
    const panel = base.layers.find((layer) => layer.id === "panel")!;
    if (panel.type !== "shape") throw new Error("shape fixture required");
    const doc = { ...base, layers: [{ ...panel, x: 40, y: 40, w: 20, h: 20, border: null,
      glow: { color: "#ffffff", blur_pct: 2, spread_pct: 1 } }] };
    const cropped = cropFrameToContent(doc, { w: 1920, h: 1080 }).doc;
    const frame = cropped.frame!;
    const layer = cropped.layers[0]!;
    if (layer.type !== "shape" || !layer.glow) throw new Error("Expected a glowing shape");
    expect(frame.x).toBeLessThan(40);
    expect(frame.y).toBeLessThan(40);
    expect(frame.sw).toBeGreaterThan(20);
    expect(frame.x + frame.sw * layer.x / 100).toBeCloseTo(40, 4);
    expect(frame.y + frame.sw * (1920 / 1080) * (frame.h / frame.w) * layer.y / 100).toBeCloseTo(40, 2);
    expect(frame.h * (3 * layer.glow.blur_pct + layer.glow.spread_pct) / 100).toBeCloseTo(75.6, 0);
  });

  it("returns the same document when no smaller frame is valid", () => {
    const base = createStandardAlertDocument();
    const main = base.layers.find((layer) => layer.type === "text")!;
    const doc = { ...base, layers: [{ ...main, x: 0, y: 0, w: 10, h: 10 }, { ...main, id: "offstage", x: -50, y: 0, w: 10, h: 10, z: 2 }] };
    const cropped = cropFrameToContent(doc, { w: 1920, h: 1080 });
    expect(cropped.clamped).toBe(true);
    expect(cropped.doc).toBe(doc);
  });
});
