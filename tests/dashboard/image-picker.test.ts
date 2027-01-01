import { describe, expect, it } from "vitest";
import { placeImageWindow } from "../../src/dashboard/widgets/image-picker";

const viewport = { width: 1519, height: 739, offsetTop: 0 };
const place = (top: number, height = 300, column = { left: 1243, width: 252 }, view = viewport) =>
  placeImageWindow({ viewport: view, button: { top, bottom: top + 44 }, column, height });

describe("the place of the image window", () => {
  it("is below the button, flush with the column", () => {
    expect(place(100)).toEqual({ left: 1243, top: 152, width: 252, height: 300 });
  });

  it("is above if there is no room below", () => {
    expect(place(600)).toEqual({ left: 1243, top: 292, width: 252, height: 300 });
  });

  it("takes the larger side and shrinks if neither is enough", () => {
    expect(place(300, 420)).toEqual({ left: 1243, top: 352, width: 252, height: 377 });
    expect(place(400, 420)).toEqual({ left: 1243, top: 10, width: 252, height: 382 });
  });

  it("covers the button rather than leaving a slot nobody can use", () => {
    expect(place(200, 420, undefined, { width: 1280, height: 440, offsetTop: 0 }).height).toBeGreaterThanOrEqual(240);
  });

  it("is at most 420 px high, between 252 and 320 px wide, and stays in the window", () => {
    expect(place(100, 900).height).toBe(420);
    expect(place(100, 300, { left: 400, width: 700 })).toMatchObject({ left: 400, width: 320 });
    expect(place(100, 300, { left: 1400, width: 90 })).toMatchObject({ left: 1257, width: 252 });
  });

  it("takes the whole width below 900 px, also above an on-screen keyboard", () => {
    expect(place(700, 900, { left: 20, width: 350 }, { width: 390, height: 844, offsetTop: 0 }))
      .toEqual({ left: 8, top: 8, width: 374, height: 640 });
    expect(place(700, 900, { left: 20, width: 350 }, { width: 390, height: 400, offsetTop: 120 }))
      .toEqual({ left: 8, top: 128, width: 374, height: 384 });
    expect(place(100, 300, { left: 20, width: 350 }, { width: 844, height: 390, offsetTop: 0 }))
      .toEqual({ left: 8, top: 8, width: 828, height: 300 });
  });
});
