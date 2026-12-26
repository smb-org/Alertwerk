import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Schwebende Fenster (.float in styles/float.css): Fläche, Rand und Schrift aus dem @theme-Block.
const css = readFileSync("src/dashboard/styles/app.css", "utf8");
const color = (name: string): string => new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(css)![1]!;
const light = (hex: string): number => [1, 3, 5].reduce((sum, at, index) => {
  const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return sum + [0.2126, 0.7152, 0.0722][index]! * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
}, 0);
const ratio = (a: string, b: string): number => {
  const [low, high] = [light(color(a)), light(color(b))].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

describe("Kontraste schwebender Fenster", () => {
  it.each(["ink", "float-muted", "float-danger", "signal", "ev-points"])("liest %s auf Fläche und Zeiger-Fläche", (name) => {
    expect(ratio(name, "float")).toBeGreaterThanOrEqual(4.5);
    expect(ratio(name, "float-hover")).toBeGreaterThanOrEqual(4.5);
  });

  it("grenzt Fenster, Felder und Auswahl ab", () => {
    for (const behind of ["ground", "deck", "raised", "float"]) expect(ratio("float-line", behind)).toBeGreaterThanOrEqual(3);
    // Gewählt im Fenster: dunkle Fläche `ground` mit heller Schrift.
    expect(ratio("ink", "ground")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("ground", "float")).toBeGreaterThan(1.5);
    expect(ratio("float", "raised")).toBeGreaterThan(1.3);
  });
});
