import { describe, expect, it } from "vitest";
import { BoundedHistory, clampGeometry, orderLayersForEditor, resizeGeometry, snapGeometry,
  snapResizeGeometry, validateUpload } from "../../src/editor";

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
  });
});
