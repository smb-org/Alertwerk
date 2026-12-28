/** Farbton 0 bis 360, alles andere 0 bis 1. Ungerundet, damit jeder Hexwert verlustfrei hin und zurück geht. */
export interface Hsva { h: number; s: number; v: number; a: number }

/** Die Farbe als `#rrggbb` oder `#rrggbbaa`; kurze Formen werden ergänzt. `null`, wenn der Text keine Farbe ist. */
export function fullHexColor(text: string): string | null {
  const color = text.trim();
  if (/^#(?:[\da-f]{6}|[\da-f]{8})$/iu.test(color)) return color;
  return /^#[\da-f]{3,4}$/iu.test(color) ? color.replace(/[\da-f]/giu, "$&$&") : null;
}

/** Eine Schreibweise je Farbe: klein und ohne `ff` für volle Deckkraft. */
function plainHex(color: string): string {
  return color.toLowerCase().replace(/^(#.{6})ff$/u, "$1");
}

export function sameColor(a: string, b: string): boolean {
  return plainHex(a) === plainHex(b);
}

/** Jede Farbe einmal, an der Stelle ihres ersten Vorkommens. */
export function uniqueColors(colors: readonly string[]): string[] {
  return [...new Set(colors.map(plainHex))];
}

/** Was keine Farbe ist, gilt als Schwarz. */
export function toHsva(color: string): Hsva {
  const pairs = fullHexColor(color)?.slice(1).match(/../gu) ?? [];
  const [r = 0, g = 0, b = 0, a = 1] = pairs.map((pair) => Number.parseInt(pair, 16) / 255);
  const v = Math.max(r, g, b);
  const range = v - Math.min(r, g, b);
  if (range === 0) return { h: 0, s: 0, v, a };
  const sector = v === r ? (g - b) / range + (g < b ? 6 : 0) : v === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return { h: sector * 60, s: range / v, v, a };
}

export function toHex({ h, s, v, a }: Hsva): string {
  const channel = (offset: number): number => {
    const k = (offset + h / 60) % 6;
    return v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return plainHex(`#${[channel(5), channel(3), channel(1), a].map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("")}`);
}

/** Grau, Weiß und Schwarz haben keinen Farbton, Schwarz auch keine Sättigung: Dort gilt weiter, was vorher galt. */
export function keepHue(next: Hsva, before: Hsva): Hsva {
  if (next.v === 0) return { ...next, h: before.h, s: before.s };
  return next.s === 0 ? { ...next, h: before.h } : next;
}

const HUES = [[15, "Rot"], [45, "Orange"], [70, "Gelb"], [165, "Grün"], [195, "Türkis"], [255, "Blau"], [290, "Violett"], [345, "Pink"]] as const;

export function hueName(hue: number): string {
  return HUES.find(([end]) => hue < end)?.[1] ?? "Rot";
}
