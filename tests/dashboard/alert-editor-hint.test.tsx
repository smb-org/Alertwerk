import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AlertEditor } from "../../src/dashboard/editor/AlertEditor";
import { canvasHint } from "../../src/dashboard/editor/drag";
import { createEditorStore } from "../../src/dashboard/editor/store";
import type { AlertDocument, CompositionLayer } from "../../src/shared/types";
import { renderDashboard } from "./test-utils";

afterEach(cleanup);

const none = { type: "none", delay_ms: 0, duration_ms: 0 } as const;
const common = { x: 10, y: 10, w: 40, h: 20, opacity: 1, enter: none, exit: none, states: ["normal", "neutral"] as ("normal" | "neutral")[] };
const layers: CompositionLayer[] = [
  { ...common, id: "t", name: "Text", z: 0, type: "text", text: "x", role: null, font: "Schibsted Grotesk", weight: 700, size_pct: 8,
    color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null },
  { ...common, id: "v", name: "Video", z: 1, type: "video", media_id: 1, audio: true, loop: false, fit: "cover" }
];
const doc: AlertDocument = {
  v: 2, volume: 0.8, sound_media_id: null, ai: { enabled: false, prompt: "" },
  tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
  duration: { mode: "fixed", min_ms: 1_000, max_ms: 1_000 }, layers
};

describe("canvas hint in the editor", () => {
  it("follows the selected layer from text to video", () => {
    const store = createEditorStore({ doc });
    renderDashboard(<AlertEditor store={store} media={[]} voices={[]} onClose={() => undefined} onOpenScene={() => undefined}
      onPreviewTypeChange={() => undefined} onReloadAlert={() => undefined} onReloadConfig={() => undefined}
      alertReloading={false} configReloading={false} testSending={false} onSendTest={() => undefined}
      savedSceneSize={{ w: 1920, h: 1080 }} sceneSizeDraft={false} backgroundPending={false} onBackgroundChange={() => undefined} />);
    const hint = (): string | undefined => document.querySelector(".canvas-hint")?.textContent;
    act(() => store.actions.setSelectedLayer("t"));
    expect(hint()).toBe(canvasHint("text"));
    act(() => store.actions.setSelectedLayer("v"));
    expect(hint()).toBe(canvasHint("video"));
    expect(hint()).toContain("Ecken halten das Verhältnis, Umschalt löst es");
    act(() => store.actions.setSelectedLayer(null));
    expect(hint()).toBe(canvasHint(undefined));
  });
});
