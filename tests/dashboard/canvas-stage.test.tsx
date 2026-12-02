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
    renderDashboard(<CanvasStage store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} />);
    const layer = (): HTMLElement => document.querySelector<HTMLElement>('[data-layer-id="motion"]')!;

    act(() => store.actions.setPreview({ playing: true }));
    act(() => store.actions.setPreviewTime(0));
    expect(layer().style.transform).toContain("translateX(");
    act(() => store.actions.setPreviewTime(500));
    expect(layer().style.transform).toBe("none");
    act(() => store.actions.setPreviewTime(5_000));
    expect(layer().style.opacity).toBe("0");
  });

  it("scales speaking ring border and glow to the displayed canvas", () => {
    const previousClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const previousClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    const previousOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) {
      if (this.matches(".canvas-stage-area")) return 960;
      return previousClientWidth?.get?.call(this) ?? previousClientWidth?.value ?? 0;
    } });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get(this: HTMLElement) {
      if (this.matches(".canvas-stage-area")) return 540;
      return previousClientHeight?.get?.call(this) ?? previousClientHeight?.value ?? 0;
    } });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) {
      if (this.matches("[data-canvas-stage]")) return Number.parseFloat(this.style.height) || 0;
      return previousOffsetHeight?.get?.call(this) ?? previousOffsetHeight?.value ?? 0;
    } });

    try {
      const doc: AlertDocument = { ...animatedDoc, tts: { ...animatedDoc.tts, enabled: true }, layers: [{
        id: "speaker", name: "Sprechanzeige", type: "speaking", style: "ring", color: "#e9a23b",
        x: 38, y: 28, w: 24, h: 40, z: 7, opacity: 1, states: ["normal"],
        enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 }
      }] };
      const store = createEditorStore({ doc });
      renderDashboard(<div className="canvas-stage-area" style={{ padding: 0 }}>
        <CanvasStage store={store} media={[]} savedSceneSize={{ w: 1920, h: 1080 }} />
      </div>);

      const speaking = document.querySelector<HTMLElement>('[data-layer-id="speaker"]')!;
      expect(speaking.style.border).toMatch(/^2\.5px\s/u);
      expect(speaking.style.boxShadow).toBe("0 0 9px currentColor");
    } finally {
      if (previousClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", previousClientWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      if (previousClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", previousClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
      if (previousOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", previousOffsetHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
    }
  });
});
