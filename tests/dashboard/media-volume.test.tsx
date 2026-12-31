import { describe, expect, it } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { changedRows } from "../../src/dashboard/changes/texts";
import { resolveEditorScene, type EditorMedia } from "../../src/dashboard/editor/preview";
import { mediaVolumeLabel } from "../../src/shared/media-volume";
import type { ChangeDetailElement } from "../../src/shared/changes";
import type { AlertDocument, ResolvedScene, VideoLayer } from "../../src/shared/types";
import { renderScene } from "../../src/stage";

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const layer: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: 3, audio: true, loop: false, fit: "cover",
  x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"] };
const doc: AlertDocument = { ...createStandardAlertDocument(), volume: 0.8, layers: [layer] };
const media = (volume: number | null): EditorMedia[] => [{ id: 3, kind: "video", name: "Clip.webm", mime: "video/webm",
  bytes: 1, duration_ms: 5_000, url: "/clip", volume }];

const scene = (volume: number | null): ResolvedScene =>
  resolveEditorScene(doc, media(volume), { w: 1920, h: 1080 }, "channel.follow", "normal");

function rendered(value: ResolvedScene, muted = false): HTMLVideoElement {
  const canvas = document.createElement("div");
  return renderScene(canvas, value, { canvasHeight: 1080, autoplay: false, muted }).media[0] as HTMLVideoElement;
}

describe("Ton des Videos in Overlay und Vorschau", () => {
  it("multipliziert die Lautstärke des Alerts mit der des Videos", () => {
    expect(rendered(scene(0.5)).volume).toBeCloseTo(0.4);
    expect(rendered(scene(0)).volume).toBe(0);
    expect(rendered(scene(null)).volume).toBe(0.8);
    // Sound und Stimme nehmen weiter `scene.volume`.
    expect(scene(0.5).volume).toBe(0.8);
  });

  it("lässt die Szene ohne Einstellung unverändert und bleibt ohne „Ton aktivieren“ stumm", () => {
    expect(scene(null).layers[0]!.media).toEqual({ url: "/clip", kind: "video" });
    expect(rendered(scene(0.5), true).muted).toBe(true);
    const silent = { ...scene(0.5), layers: [{ ...scene(0.5).layers[0]!, audio: false }] };
    expect(rendered(silent).muted).toBe(true);
  });
});

describe("Kennzeichnung und Verlauf", () => {
  it("nennt leiser gestellte Videos", () => {
    expect([undefined, null, 1, 0.5, 0].map(mediaVolumeLabel)).toEqual([null, null, null, "50 % Lautstärke", "stumm"]);
  });

  it("beschreibt die Änderung im Verlauf, auch gegen einen Stand ohne das Feld", () => {
    const element = (before: Record<string, unknown>, after: Record<string, unknown>) => ({ kind: "media", key: "3",
      name: "Clip", available: true, summary: { fields: ["volume"] }, before, after, refs: null }) as unknown as ChangeDetailElement;
    expect(changedRows(element({ name: "Clip" }, { name: "Clip", volume: 0.5 })))
      .toEqual([{ field: "volume", label: "Lautstärke", before: "100 %", after: "50 %" }]);
    expect(changedRows(element({ volume: 0 }, { volume: null })))
      .toEqual([{ field: "volume", label: "Lautstärke", before: "stumm", after: "100 %" }]);
  });
});
