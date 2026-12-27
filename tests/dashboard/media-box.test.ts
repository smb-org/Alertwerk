import { describe, expect, it } from "vitest";
import { defaultMediaBox } from "../../src/dashboard/editor/media-box";
import { attachDragResize, canvasHint, keepsAspect, type DragLayer } from "../../src/dashboard/editor/drag";
import type { Geometry } from "../../src/editor";

const pixelRatio = (box: { w: number; h: number }, canvas: { w: number; h: number }): number =>
  (box.w * canvas.w) / (box.h * canvas.h);

describe("defaultMediaBox", () => {
  it("gives 40 by 40 percent on a 16:9 surface", () => {
    expect(defaultMediaBox({ w: 1920, h: 1080 })).toEqual({ w: 40, h: 40 });
  });

  it("stays 16:9 and inside the surface on very wide and very tall surfaces", () => {
    for (const canvas of [{ w: 3000, h: 500 }, { w: 500, h: 3000 }, { w: 1000, h: 1000 }, { w: 1080, h: 1920 }, { w: 800, h: 600 }]) {
      const box = defaultMediaBox(canvas);
      expect(10 + box.w).toBeLessThanOrEqual(100);
      expect(10 + box.h).toBeLessThanOrEqual(100);
      expect(Math.abs(pixelRatio(box, canvas) / (16 / 9) - 1)).toBeLessThan(0.02);
      expect(Math.round(box.w * 10)).toBeCloseTo(box.w * 10, 6);
      expect(Math.round(box.h * 10)).toBeCloseTo(box.h * 10, 6);
    }
  });

  it("shrinks a very wide surface so the height fits", () => {
    expect(defaultMediaBox({ w: 4000, h: 500 }).h).toBeLessThanOrEqual(90);
  });
});

describe("defaultMediaBox on extreme surfaces", () => {
  it("stays within 1 percent of 16:9 and inside the surface", () => {
    for (const canvas of [{ w: 50, h: 3215 }, { w: 63, h: 4054 }, { w: 50, h: 4096 }, { w: 200, h: 800 }, { w: 4096, h: 200 }]) {
      const box = defaultMediaBox(canvas);
      expect(Math.abs(pixelRatio(box, canvas) / (16 / 9) - 1)).toBeLessThan(0.01);
      expect(10 + box.w).toBeLessThanOrEqual(100);
      expect(10 + box.h).toBeLessThanOrEqual(100);
      expect(box.h).toBeGreaterThanOrEqual(0.1);
    }
  });

  it("keeps the known sizes", () => {
    expect(defaultMediaBox({ w: 1920, h: 1080 })).toEqual({ w: 40, h: 40 });
    expect(defaultMediaBox({ w: 800, h: 200 })).toEqual({ w: 40, h: 90 });
  });
});

describe("keepsAspect", () => {
  it("holds corners for video and image unless Shift is pressed", () => {
    for (const type of ["video", "image"] as const) {
      for (const handle of ["nw", "ne", "se", "sw"]) {
        expect(keepsAspect(type, handle, false)).toBe(true);
        expect(keepsAspect(type, handle, true)).toBe(false);
      }
      for (const handle of ["n", "e", "s", "w"]) {
        expect(keepsAspect(type, handle, false)).toBe(false);
        expect(keepsAspect(type, handle, true)).toBe(true);
      }
    }
  });

  it("leaves other layer types with Shift only", () => {
    expect(keepsAspect("text", "se", false)).toBe(false);
    expect(keepsAspect("text", "se", true)).toBe(true);
    expect(keepsAspect("shape", "e", true)).toBe(true);
  });
});

describe("attachDragResize", () => {
  interface Move { dx: number; dy: number; shift?: boolean; alt?: boolean }
  function drag(type: DragLayer["type"], handle: string, moves: Move[], others: DragLayer[] = [],
    own: Geometry = { x: 20, y: 20, w: 32, h: 18 }): Geometry {
    const node = document.createElement("div");
    node.getBoundingClientRect = () => ({ width: 100, height: 100, left: 0, top: 0, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    const element = document.createElement("div");
    element.dataset.layerId = "a";
    const grip = document.createElement("span");
    grip.dataset.resize = handle;
    element.appendChild(grip);
    node.appendChild(element);
    let result: Geometry | null = null;
    const layer: DragLayer = { id: "a", type, ...own };
    const detach = attachDragResize(node, {
      getLayers: () => [layer, ...others], getCanvasSize: () => ({ w: 1920, h: 1080 }),
      getSelection: () => ["a"], onSelect: () => undefined, onLocked: () => undefined,
      onChange: (geometries) => { result = geometries.get("a")!; }, onCommit: () => undefined
    });
    const fire = (name: string, init: PointerEventInit, target: Element): void => {
      const event = new MouseEvent(name, { bubbles: true, cancelable: true, ...init });
      Object.defineProperty(event, "pointerId", { value: 1 });
      target.dispatchEvent(event);
    };
    fire("pointerdown", { clientX: 0, clientY: 0 }, grip);
    for (const move of moves) fire("pointermove", { clientX: move.dx, clientY: move.dy, shiftKey: move.shift ?? false, altKey: move.alt ?? true }, node);
    detach();
    return result!;
  }
  const run = (type: DragLayer["type"], handle: string, shiftKey: boolean, dx = 10, dy = 3): Geometry =>
    drag(type, handle, [{ dx, dy, shift: shiftKey }]);

  it("keeps the ratio and the bottom right corner when a snap really happens on nw", () => {
    const neighbor: DragLayer = { id: "n", type: "text", x: 0, y: 70, w: 10, h: 10 };
    // The proposed left edge ends at 9.6 and snaps to the neighbour's edge at 10.
    const result = drag("video", "nw", [{ dx: -10.4, dy: -5, alt: false }], [neighbor]);
    expect(result.w / result.h).toBeCloseTo(32 / 18, 2);
    expect(result.x + result.w).toBeCloseTo(52, 2);
    expect(result.y + result.h).toBeCloseTo(38, 2);
    expect(result.x).toBeCloseTo(10, 1);
  });

  it("follows Shift per move: free first, ratio kept after releasing it, and back", () => {
    const kept = drag("video", "se", [{ dx: 10, dy: 3, shift: true }, { dx: 10, dy: 3, shift: false }]);
    expect(kept.w / kept.h).toBeCloseTo(32 / 18, 3);
    const free = drag("video", "se", [{ dx: 10, dy: 3, shift: false }, { dx: 10, dy: 3, shift: true }]);
    expect(free.w).toBeCloseTo(42, 3);
    expect(free.h).toBeCloseTo(21, 3);
  });

  for (const type of ["video", "image"] as const) {
    it(`keeps the ratio on a ${type} corner and frees it with Shift`, () => {
      const kept = run(type, "se", false);
      expect(kept.w / kept.h).toBeCloseTo(32 / 18, 3);
      expect(kept.w).toBeGreaterThan(32);
      const free = run(type, "se", true);
      expect(free.w).toBeCloseTo(42, 3);
      expect(free.h).toBeCloseTo(21, 3);
    });

    it(`resizes a ${type} edge freely and holds it with Shift`, () => {
      const free = run(type, "e", false);
      expect(free.w).toBeCloseTo(42, 3);
      expect(free.h).toBeCloseTo(18, 3);
      const kept = run(type, "e", true);
      expect(kept.w / kept.h).toBeCloseTo(32 / 18, 3);
    });
  }

  it("leaves text corners free without Shift and holds them with Shift", () => {
    const free = run("text", "se", false);
    expect(free.w).toBeCloseTo(42, 3);
    expect(free.h).toBeCloseTo(21, 3);
    const kept = run("text", "se", true);
    expect(kept.w / kept.h).toBeCloseTo(32 / 18, 3);
  });
});

describe("canvasHint", () => {
  it("names corners for video and image and the old text otherwise", () => {
    expect(canvasHint("video")).toContain("Ecken halten das Verhältnis, Umschalt löst es");
    expect(canvasHint("image")).toBe(canvasHint("video"));
    for (const type of ["text", "shape", "avatar", undefined] as const) {
      expect(canvasHint(type)).toBe("Umschalt hält das Verhältnis · Alt ohne Einrasten · Pfeile verschieben");
    }
  });
});
