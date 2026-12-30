import { describe, expect, it } from "vitest";
import { alertFrameIn, alertGeometry, boxGeometry, clampAlertFrame, clampSceneTopfi, lowestTopfiY, parseTarget, stackLabels,
  targetsAt } from "../../src/dashboard/scenes/scene-geometry";

const landscape = { w: 1920, h: 1080 };

describe("scene geometry", () => {
  it("derives heights from the scene and the target's own aspect ratio", () => {
    expect(alertGeometry({ w: 1920, h: 1080, x: 0, y: 0, sw: 50 }, landscape).h).toBeCloseTo(50, 10);
    expect(alertGeometry({ w: 1920, h: 1080, x: 0, y: 0, sw: 100 }, { w: 1080, h: 1920 }).h).toBeCloseTo(100 * 9 / 16 * 9 / 16, 10);
    expect(boxGeometry({ x: 3, y: 5, sw: 27 }, 1, landscape)).toEqual({ x: 3, y: 5, w: 27, h: 48 });
    expect(boxGeometry({ x: 3, y: 5, sw: 27 }, 2, landscape).h).toBe(24);
  });

  it("takes the canvas of an alert without a frame from the first scene, its place from the scene shown", () => {
    const places = [{ overlay: "irl", on: true, place: { x: 5, y: 40, sw: 90 } }];
    expect(alertFrameIn({ places }, "irl", landscape)).toEqual({ ...landscape, x: 5, y: 40, sw: 90 });
    expect(alertFrameIn({ places }, "main", landscape)).toEqual({ ...landscape, x: 0, y: 0, sw: 100 });
    const doc = { frame: { w: 800, h: 200, x: 1, y: 2, sw: 3 } } as never;
    expect(alertFrameIn({ doc, places }, "irl", landscape)).toEqual({ w: 800, h: 200, x: 5, y: 40, sw: 90 });
    expect(alertFrameIn({ doc, places }, "main", landscape)).toEqual({ w: 800, h: 200, x: 1, y: 2, sw: 3 });
  });

  it("knows how low Topfi gets where the scene is narrower than 16:9", () => {
    expect(lowestTopfiY(45, { w: 1080, h: 1920 })).toBeCloseTo(20, 10);
    expect(lowestTopfiY(45, landscape)).toBeNull();
    expect(lowestTopfiY(45, { w: 2560, h: 1080 })).toBeNull();
    expect(clampSceneTopfi({ x: 0, y: 99, sw: 45 }).y).toBeCloseTo(20, 10);
  });

  it("holds an alert frame in the limits of the server", () => {
    expect(clampAlertFrame({ w: 10, h: 9_000, x: -51, y: 151, sw: 0 })).toEqual({ w: 50, h: 4096, x: -50, y: 150, sw: 1 });
    expect(clampAlertFrame({ w: 640.4, h: 359.5, x: 150, y: -50, sw: 151 })).toEqual({ w: 640, h: 360, x: 150, y: -50, sw: 150 });
  });

  it("keeps Topfi at 100 pixels or more and in reach at the top and bottom", () => {
    expect(clampSceneTopfi({ x: -1, y: 0, sw: 1 })).toEqual({ x: 0, y: 0, sw: 100 / 1920 * 100 });
    const { x, y } = clampSceneTopfi({ x: 101, y: 99, sw: 27 });
    expect([x, y]).toEqual([100, 52]);
    expect(clampSceneTopfi({ x: 0, y: -99, sw: 27 }).y).toBe(-48);
  });

  it("lists overlapping targets from top to bottom, edges included", () => {
    const area = { x: 10, y: 10, w: 20, h: 20 };
    const positions = ["2", "11", "topfi", "widget:4", "widget:12"].map((id) => ({ id, ...area }));
    const stacked = ["topfi", 11, 2, "widget:12", "widget:4"];
    expect(targetsAt(positions, 10, 10)).toEqual(stacked);
    expect(targetsAt(positions, 30, 30)).toEqual(stacked);
    expect(targetsAt(positions, 30.1, 30)).toEqual([]);
    expect(parseTarget("11")).toBe(11);
    expect(parseTarget("widget:4")).toBe("widget:4");
  });

  it("stacks labels up to 2.5 percent apart below the selected one", () => {
    const labels = [{ id: "1", x: 10, y: 10 }, { id: "2", x: 12.5, y: 10 }, { id: "topfi", x: 15.1, y: 10 }];
    expect([...stackLabels(labels, 2)]).toEqual([
      ["2", { x: 12.5, y: 10, stackIndex: 0 }],
      ["1", { x: 12.5, y: 10, stackIndex: 1 }],
      ["topfi", { x: 15.1, y: 10, stackIndex: 0 }]
    ]);
  });
});
