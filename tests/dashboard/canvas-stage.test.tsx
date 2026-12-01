import { act } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CanvasStage } from "../../src/dashboard/editor/CanvasStage";
import { createEditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

const animatedDoc: AlertDocument = {
  v: 2,
  volume: 0.8,
  sound_media_id: null,
  ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "fixed", min_ms: 1_000, max_ms: 1_000 },
  layers: [{
    id: "motion", name: "Motion", type: "text", x: 10, y: 10, w: 40, h: 20, z: 0, opacity: 1,
    states: ["normal", "neutral"], enter: { type: "slide", from: "left", delay_ms: 100, duration_ms: 200 },
    exit: { type: "fade", delay_ms: 50, duration_ms: 100 }, text: "Hello", role: "main",
    font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null,
    shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null
  }]
};

describe("CanvasStage preview animation", () => {
  it("previews delayed entry and exit animations while time moves", () => {
    const store = createEditorStore({ doc: animatedDoc });
    renderDashboard(<CanvasStage store={store} media={[]} />);
    const layer = (): HTMLElement => document.querySelector<HTMLElement>('[data-layer-id="motion"]')!;

    act(() => store.actions.setPreview({ playing: true }));
    act(() => store.actions.setPreviewTime(0));
    expect(layer().style.transform).toContain("translateX(");
    act(() => store.actions.setPreviewTime(500));
    expect(layer().style.transform).toBe("none");
    act(() => store.actions.setPreviewTime(5_000));
    expect(layer().style.opacity).toBe("0");
  });
});
