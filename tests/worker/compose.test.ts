import { describe, expect, it } from "vitest";
import { resolveScene, validateComposition } from "../../src/compose";
import type { AlertDocument } from "../../src/types";

const animation = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

const doc: AlertDocument = {
  v: 2,
  volume: 0.8,
  sound_media_id: null,
  ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "fixed", min_ms: 4_000, max_ms: 4_000 },
  layers: [
    {
      id: "avatar", type: "avatar", name: "Avatar", shape: "circle", x: 0, y: 0, w: 20, h: 20, z: 1,
      fit: "cover", opacity: 1, enter: animation, exit: animation, states: ["normal"]
    },
    {
      id: "personal", type: "text", name: "Name", text: "{name}", role: null, font: "Schibsted Grotesk",
      weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle",
      max_lines: 1, bg: null, x: 20, y: 20, w: 50, h: 15, z: 2, opacity: 1, enter: animation, exit: animation,
      states: ["normal"]
    },
    {
      id: "event", type: "text", name: "Ereignis", text: "{name} {event} {message} {viewers} {tier} {count}", role: "main",
      font: "Schibsted Grotesk", weight: 500, size_pct: 6, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "top", max_lines: 2, bg: null, x: 20, y: 45, w: 65, h: 25, z: 3,
      opacity: 1, enter: animation, exit: animation, states: ["normal"]
    },
    {
      id: "neutral", type: "text", name: "Neutraler Ereignistext", text: "{event}", role: null,
      font: "Schibsted Grotesk", weight: 500, size_pct: 6, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "top", max_lines: 2, bg: null, x: 20, y: 45, w: 65, h: 25, z: 3,
      opacity: 1, enter: animation, exit: animation, states: ["neutral"]
    },
    {
      id: "viewer", type: "text", name: "Nachricht", text: "{message}", role: null,
      font: "Schibsted Grotesk", weight: 500, size_pct: 6, color: "#ffffff", stroke: null, shadow: null,
      align: "left", valign: "top", max_lines: 2, bg: null, x: 20, y: 70, w: 65, h: 15, z: 4,
      opacity: 1, enter: animation, exit: animation, states: ["normal"]
    },
    {
      id: "speaker", type: "speaking", name: "Sprechanzeige", style: "bars", color: "#e9a23b", x: 85,
      y: 45, w: 10, h: 15, z: 4, opacity: 1, enter: animation, exit: animation, states: ["normal"]
    }
  ]
};

describe("alert composition", () => {
  it("validates the v2 composition shape", () => {
    expect(validateComposition(doc).valid).toBe(true);
    expect(validateComposition({ ...doc, v: 1 }).valid).toBe(false);
  });

  it("resolves placeholders and sorts layers by z then source position", () => {
    const scene = resolveScene(doc, "normal", {
      type: "channel.raid",
      avatarUrl: "https://cdn.example/avatar.png",
      placeholders: { name: "Mira", message: "Hallo", viewers: 42, tier: "Stufe 1", count: 10 }
    });

    expect(scene.layers.map((layer) => layer.id)).toEqual(["avatar", "personal", "event", "viewer", "speaker"]);
    expect(scene.layers.find((layer) => layer.id === "event")?.text)
      .toBe("Mira raidet mit 42 Zuschauern Hallo 42 Stufe 1 10");
    expect(scene.canvas).toEqual({ w: 1920, h: 1080 });
  });

  it("removes personal and viewer text from neutral scenes", () => {
    const scene = resolveScene(doc, "neutral", {
      type: "channel.cheer",
      placeholders: { name: "Viewer Secret", event: "schenkt Bits", message: "private message" }
    });
    const serialized = JSON.stringify(scene);

    expect(scene.layers.map((layer) => layer.id)).toEqual(["neutral"]);
    expect(serialized).not.toContain("Viewer Secret");
    expect(serialized).not.toContain("private message");
  });
});
