import { describe, expect, it } from "vitest";
import { validateComposition } from "../../src/shared/compose";
import { COMPOSITION_PRESETS, STARTER_COMPOSITIONS } from "../../src/composition-presets";

describe("composition editor presets", () => {
  it("includes text, shape, avatar ring, speech, and animation presets", () => {
    expect(COMPOSITION_PRESETS.map((preset) => preset.id)).toEqual(expect.arrayContaining([
      "text_title", "text_name", "text_amount", "text_message",
      "shape_panel", "shape_accent", "shape_edge", "shape_fade",
      "avatar_amber", "avatar_light", "avatar_dark",
      "speech_bars", "speech_pulse", "speech_ring",
      "fade_in", "slide_up", "pop_in"
    ]));
  });

  it("provides valid, importable raid and sub examples using composition layers", () => {
    expect(STARTER_COMPOSITIONS.map((starter) => starter.id)).toEqual(["raid", "sub"]);
    expect(STARTER_COMPOSITIONS.map((starter) => starter.previewType)).toEqual(["channel.raid", "channel.subscribe"]);
    for (const starter of STARTER_COMPOSITIONS) {
      expect(validateComposition(starter.doc).valid).toBe(true);
      expect(starter.doc.layers.map((layer) => layer.type)).not.toContain("image");
      expect(starter.doc.layers.map((layer) => layer.type)).not.toContain("video");
      expect(starter.doc.layers.every((layer) => ["shape", "avatar", "text", "speaking"].includes(layer.type))).toBe(true);
      expect(starter.doc.layers.some((layer) => layer.states.includes("neutral"))).toBe(true);
    }
  });
});
