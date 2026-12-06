import { describe, expect, it } from "vitest";
import { validateComposition } from "../../src/shared/compose";
import { COMPOSITION_PRESETS, createRaidAlertDocument, createStandardAlertDocument, STARTER_COMPOSITIONS } from "../../src/composition-presets";

describe("composition editor presets", () => {
  it("includes text, shape, avatar ring, speech, and animation presets", () => {
    expect(COMPOSITION_PRESETS.map((preset) => preset.id)).toEqual(expect.arrayContaining([
      "text_title", "text_name", "text_amount", "text_message",
      "shape_panel", "shape_accent", "shape_edge", "shape_fade",
      "avatar_amber", "avatar_light", "avatar_dark",
      "speech_bars", "speech_pulse", "speech_ring",
      "fade_in", "slide_up", "pop_in", "buchstabenfolge", "terminal", "welle", "sternenstaub"
    ]));
  });

  it("includes effect-only presets for each shipped renderer", () => {
    expect(COMPOSITION_PRESETS).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "titelglanz", group: "Texteffekte", kind: "fx", target: "text",
        fx: { type: "shiny", color: "#e9a23b", period_ms: 1800, direction: "forward" } }),
      expect.objectContaining({ id: "polarlicht", group: "Flächeneffekte", kind: "fx", target: "shape",
        fx: { type: "aurora", color_a: "#55e5b3aa", color_b: "#7869ff99", period_ms: 6000, direction: "forward" } }),
      expect.objectContaining({ id: "buchstabenfolge", group: "Texteffekte", kind: "fx", target: "text",
        fx: { type: "split", duration_ms: 800, direction: "forward" } }),
      expect.objectContaining({ id: "terminal", group: "Texteffekte", kind: "fx", target: "text",
        fx: { type: "decrypt", duration_ms: 1200, direction: "forward" } }),
      expect.objectContaining({ id: "welle", group: "Texteffekte", kind: "fx", target: "text",
        fx: { type: "wave", amplitude_em: 0.12, period_ms: 1600, direction: "forward" } }),
      expect.objectContaining({ id: "sternenstaub", group: "Flächeneffekte", kind: "fx", target: "shape",
        fx: { type: "particles", color: "#ffffffaa", count: 12, period_ms: 4000, direction: "up" } })
    ]));
    const effectPresets = COMPOSITION_PRESETS as unknown as Array<{
      kind: "fx"; target: "text" | "shape"; fx: Record<string, unknown>;
    }>;
    for (const preset of effectPresets.filter((item) => item.kind === "fx")) {
      const layer = preset.target === "text"
        ? { ...STARTER_COMPOSITIONS[0]!.doc.layers.find((item) => item.type === "text")!, fx: preset.fx }
        : { ...STARTER_COMPOSITIONS[0]!.doc.layers.find((item) => item.type === "shape")!, fx: preset.fx };
      expect(validateComposition({ ...STARTER_COMPOSITIONS[0]!.doc, layers: [layer] }).valid).toBe(true);
    }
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

  it("seeds non-raid alerts with event fallback text and no raid-only viewer count", () => {
    const standard = createStandardAlertDocument();
    expect(standard.layers.some((layer) => layer.id === "viewers")).toBe(false);
    expect(standard.layers.find((layer) => layer.id === "message")).toMatchObject({ type: "text", text: "{event}" });
  });

  it("keeps an event fallback on the raid alert when AI is unavailable", () => {
    const raid = createRaidAlertDocument();
    expect(raid.layers.find((layer) => layer.id === "viewers")).toBeDefined();
    expect(raid.layers.find((layer) => layer.id === "message")).toMatchObject({ type: "text", text: "{event}" });
    expect(raid.ai.enabled).toBe(true);
  });

  it("keeps the event fallback visible in neutral raid mode without exposing viewer identity", () => {
    const raid = createRaidAlertDocument();
    const message = raid.layers.find((layer) => layer.id === "message");
    expect(message?.states).toContain("neutral");
    expect(raid.layers.find((layer) => layer.id === "name")?.states).not.toContain("neutral");
    expect(raid.layers.find((layer) => layer.id === "avatar")?.states).not.toContain("neutral");
  });
});
