import { describe, expect, it } from "vitest";
import { renderTemplate, resolveScene, validateComposition, type ResolveSceneOptions } from "../../src/shared/compose";
import { fillTemplate } from "../../src/shared/inserted-text";
import type { AlertDocument, ResolvedLayer, TextLayer } from "../../src/shared/types";

const parts = (template: string, values: Record<string, string>): { text: string; inserted: string[] } => {
  const { text, inserted } = fillTemplate(template, values);
  return { text, inserted: inserted.map(([start, end]) => text.slice(start, end)) };
};

describe("Stellen eingesetzter Werte", () => {
  it("liegen beim Platzhalter, auch wenn der Wert im festen Text steht", () => {
    expect(fillTemplate("Anna grüßt {name} im {months}. Monat", { name: "Anna", months: "12" })).toEqual({
      text: "Anna grüßt Anna im 12. Monat", inserted: [[11, 15], [19, 21]]
    });
  });

  it("fehlen bei leeren und unbekannten Werten", () => {
    expect(fillTemplate("{name} ist {unbekannt} da {tier}", { name: "" })).toEqual({ text: "ist da", inserted: [] });
    expect(fillTemplate("{name}", { name: " \n " })).toEqual({ text: "", inserted: [] });
    expect(fillTemplate("Ohne Platzhalter", { name: "Anna" })).toEqual({ text: "Ohne Platzhalter", inserted: [] });
  });

  it("lassen Zuschauertext und KI-Text aus", () => {
    expect(parts("{name}: {message} {args} {ai} {event}",
      { name: "Anna", message: "Hallo Anna", args: "Rest", ai: "Moin", event: "folgt jetzt" }))
      .toEqual({ text: "Anna: Hallo Anna Rest Moin folgt jetzt", inserted: ["Anna", "folgt jetzt"] });
  });

  it("stimmen nach dem Zusammenfassen von Leerraum", () => {
    expect(parts("  Hallo   {name}  im\n{months} Monat", { name: "  Anna \t Lena ", months: " 3 " }))
      .toEqual({ text: "Hallo Anna Lena im 3 Monat", inserted: ["Anna Lena", "3"] });
    expect(parts("x{name}y", { name: " Anna " })).toEqual({ text: "x Anna y", inserted: ["Anna"] });
    expect(parts("Hallo {name}", { name: "Anna  " })).toEqual({ text: "Hallo Anna", inserted: ["Anna"] });
  });

  it("fassen direkt aneinander liegende Werte zusammen", () => {
    expect(fillTemplate("{name}{months}!", { name: "Anna", months: "3" })).toEqual({ text: "Anna3!", inserted: [[0, 5]] });
  });

  it("zerschneiden keine zusammengesetzten Zeichen", () => {
    const family = "👩‍👩‍👧";
    expect(parts("🎉{name}🎉", { name: `${family}Zoé🇩🇪` })).toEqual({ text: `🎉${family}Zoé🇩🇪🎉`, inserted: [`${family}Zoé🇩🇪`] });
    // Akzent am Anfang des Werts gehört zum Buchstaben davor, der Hautton hinter dem Wert zum Emoji davor.
    expect(parts("e{name}\u{1f3fd}!", { name: "\u0301x👍" })).toEqual({ text: "e\u0301x👍\u{1f3fd}!", inserted: ["x👍\u{1f3fd}"] });
    expect(parts("e{name}!", { name: "\u0301" })).toEqual({ text: "e\u0301!", inserted: [] });
  });

  it("lassen ein Leerzeichen mit Akzent am Rand ganz", () => {
    expect(fillTemplate("x{name}!", { name: " \u0301a" })).toEqual({ text: "x \u0301a!", inserted: [[1, 4]] });
    expect(fillTemplate("x{name}!", { name: "a \u0301" })).toEqual({ text: "x" + "a \u0301!", inserted: [[1, 4]] });
  });

  it("lesen eingesetzten Text nicht noch einmal als Vorlage", () => {
    expect(parts("{name} da", { name: "{months}", months: "3" })).toEqual({ text: "{months} da", inserted: ["{months}"] });
  });
});

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const VALUE = "#e9a23b";

function doc(text: string, extra: Partial<TextLayer> = {}, ai = false): AlertDocument {
  return { v: 2, volume: 1, sound_media_id: null, ai: { enabled: ai, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 },
    layers: [{ id: "text", type: "text", name: "Text", text, role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 6,
      color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "top", max_lines: 2, bg: null,
      x: 0, y: 0, w: 50, h: 50, z: 0, opacity: 1, enter: still, exit: still, states: ["normal", "neutral"], ...extra }] };
}

const placeholders = { name: "<b>Anna</b>", months: "12", message: "Hallo" };
const layerOf = (value: AlertDocument, options: ResolveSceneOptions = {}, blocked = false): ResolvedLayer =>
  resolveScene(value, "normal", { type: "channel.subscription.message", placeholders, blocked }, options).layers[0]!;

describe("Zweite Textfarbe in der Szene", () => {
  const template = "{name} subt im {months}. Monat";

  it("steht nur mit gesetzter Farbe und eingesetzten Werten da", () => {
    const plain = layerOf(doc(template));
    expect(plain).not.toHaveProperty("inserted");
    const colored = layerOf(doc(template, { value_color: VALUE }));
    expect(colored).toEqual({ ...plain, inserted: { color: VALUE, ranges: [[0, 11], [20, 22]] } });
    expect(layerOf(doc("{message}", { value_color: VALUE }))).toEqual(layerOf(doc("{message}")));
  });

  it("gilt auch im eigenen Text der Regel, nicht im KI-Text", () => {
    expect(layerOf(doc(template, { value_color: VALUE }), { textOverride: "Danke, {name}!" })).toMatchObject({
      text: "Danke, <b>Anna</b>!", inserted: { color: VALUE, ranges: [[7, 18]] } });
    const ai = layerOf(doc(template, { value_color: VALUE }, true), { aiText: "<b>Anna</b> ist da" });
    expect(ai.text).toBe("<b>Anna</b> ist da");
    expect(ai).not.toHaveProperty("inserted");
  });

  it("markiert ohne Namen nur, was noch eingesetzt ist", () => {
    expect(layerOf(doc(template, { value_color: VALUE }), {}, true)).toMatchObject({
      text: "subt im 12. Monat", inserted: { ranges: [[8, 10]] } });
  });

  it("braucht Intl.Segmenter nur für die Stellen und zeigt den Text ohne ihn einfarbig", () => {
    const expected = layerOf(doc(template));
    const original = Object.getOwnPropertyDescriptor(Intl, "Segmenter")!;
    Reflect.deleteProperty(Intl, "Segmenter");
    try {
      expect(renderTemplate(template, placeholders)).toBe("<b>Anna</b> subt im 12. Monat");
      expect(layerOf(doc(template))).toEqual(expected);
      expect(layerOf(doc(template, { value_color: VALUE }))).toEqual(expected);
    } finally {
      Object.defineProperty(Intl, "Segmenter", original);
    }
  });

  it("wird beim Speichern geprüft", () => {
    expect(validateComposition(doc(template)).valid).toBe(true);
    expect(validateComposition(doc(template, { value_color: "#e9a23b80" })).valid).toBe(true);
    for (const value of ["rot", null, "#fff"]) {
      expect(validateComposition(doc(template, { value_color: value as string })).errors)
        .toEqual([{ path: "layers[0].value_color", code: "color" }]);
    }
  });
});
