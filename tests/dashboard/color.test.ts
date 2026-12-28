import { describe, expect, it } from "vitest";
import { fullHexColor, hueName, keepHue, sameColor, toHex, toHsva, uniqueColors } from "../../src/dashboard/color/color";
import { placeBeside } from "../../src/dashboard/color/placement";

describe("Farbumrechnung", () => {
  it("führt jeden Farbwert verlustfrei hin und zurück", () => {
    const steps = [0, 1, 23, 51, 127, 128, 200, 254, 255];
    const hex = (value: number): string => value.toString(16).padStart(2, "0");
    for (const r of steps) for (const g of steps) for (const b of steps) {
      const color = `#${hex(r)}${hex(g)}${hex(b)}`;
      expect(toHex(toHsva(color))).toBe(color);
    }
    for (let alpha = 0; alpha < 255; alpha += 1) expect(toHex(toHsva(`#17181b${hex(alpha)}`))).toBe(`#17181b${hex(alpha)}`);
  });

  it("schreibt volle Deckkraft kurz und jede andere lang", () => {
    expect(toHex(toHsva("#17181BFF"))).toBe("#17181b");
    expect(toHex({ h: 0, s: 1, v: 1, a: 0 })).toBe("#ff000000");
    expect(toHex({ h: 360, s: 1, v: 1, a: 1 })).toBe("#ff0000");
    expect(toHex({ h: 120, s: 1, v: 1, a: 0.5 })).toBe("#00ff0080");
  });

  it("liest Farbton, Sättigung und Helligkeit", () => {
    expect(toHsva("#0000ff")).toEqual({ h: 240, s: 1, v: 1, a: 1 });
    expect(toHsva("#808080")).toMatchObject({ h: 0, s: 0 });
    expect(toHsva("kaputt")).toEqual({ h: 0, s: 0, v: 0, a: 1 });
  });

  it("behält den Farbton bei Grau und Weiß, bei Schwarz auch die Sättigung", () => {
    const blue = { h: 240, s: 0.5, v: 0.5, a: 1 };
    expect(keepHue(toHsva("#808080"), blue)).toMatchObject({ h: 240, s: 0 });
    expect(keepHue(toHsva("#ffffff"), blue)).toMatchObject({ h: 240, s: 0, v: 1 });
    expect(keepHue(toHsva("#00000080"), blue)).toEqual({ h: 240, s: 0.5, v: 0, a: 128 / 255 });
    expect(keepHue(toHsva("#00ff00"), blue)).toMatchObject({ h: 120, s: 1 });
  });

  it("ergänzt kurze Formen und weist andere Texte ab", () => {
    expect([" #Fa3 ", "#fa38", "#17181BF0"].map(fullHexColor)).toEqual(["#FFaa33", "#ffaa3388", "#17181BF0"]);
    expect(["rot", "#12345", "", "17181b"].map(fullHexColor)).toEqual([null, null, null, null]);
  });

  it("vergleicht ohne Groß- und Kleinschreibung und nennt jede Farbe einmal, in der ersten Reihenfolge", () => {
    expect(sameColor("#AABBCC", "#aabbccFF")).toBe(true);
    expect(sameColor("#aabbcc", "#aabbcc80")).toBe(false);
    expect(uniqueColors(["#FFFFFF", "#17181bF0", "#ffffff", "#ffffffff", "#17181b"])).toEqual(["#ffffff", "#17181bf0", "#17181b"]);
  });

  it("nennt den Farbton beim Namen", () => {
    expect([0, 36, 55, 120, 180, 220, 270, 320, 350, 360].map(hueName))
      .toEqual(["Rot", "Orange", "Gelb", "Grün", "Türkis", "Blau", "Violett", "Pink", "Rot", "Rot"]);
  });
});

describe("Platz des Farbwählers", () => {
  const view = { left: 0, top: 0, right: 1519, bottom: 739 };
  const size = { width: 280, height: 330 };
  const anchor = (left: number, top: number) => ({ left, top, right: left + 300, bottom: top + 32 });

  it("steht unter dem Feld, sonst darüber, mit derselben linken Kante", () => {
    expect(placeBeside(anchor(1190, 200), size, view)).toEqual({ left: 1190, top: 240, covers: false });
    expect(placeBeside(anchor(1190, 600), size, view)).toEqual({ left: 1190, top: 262, covers: false });
  });

  it("bleibt an jeder Stelle ganz im Bild und verdeckt sein Feld nicht", () => {
    for (const bounds of [view, { left: 0, top: 0, right: 360, bottom: 740 }, { left: 0, top: 0, right: 1280, bottom: 560 }]) {
      for (let top = 0; top <= bounds.bottom - 32; top += 7) for (const left of [12, bounds.right - 150]) {
        const field = { left, top, right: left + 138, bottom: top + 32 };
        const place = placeBeside(field, size, bounds);
        expect(place.left).toBeGreaterThanOrEqual(8);
        expect(place.top).toBeGreaterThanOrEqual(8);
        expect(place.left + size.width).toBeLessThanOrEqual(bounds.right - 8);
        expect(place.top + size.height).toBeLessThanOrEqual(bounds.bottom - 8);
        const covers = place.left < field.right && place.left + size.width > field.left && place.top < field.bottom && place.top + size.height > field.top;
        expect(place.covers, String(top)).toBe(covers);
        // Nur am Handy ist neben dem Feld kein Platz.
        if (bounds.right > 360) expect(covers, String(top)).toBe(false);
      }
    }
  });

  it("richtet sich nach dem sichtbaren Ausschnitt, etwa über der Bildschirmtastatur", () => {
    expect(placeBeside(anchor(12, 380), size, { left: 0, top: 0, right: 360, bottom: 440 })).toEqual({ left: 12, top: 42, covers: false });
  });
});
