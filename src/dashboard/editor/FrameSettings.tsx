import { useMemo, useState } from "react";
import { cropFrameToContent } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { useEditor } from "./hooks";
import { SceneBackgroundControl, type SceneBackground } from "./SceneBackground";
import type { EditorMedia } from "./preview";
import type { EditorStore } from "./store";
import { toast } from "../shell/toast";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";

const framePresets: Record<string, { w: number; h: number }> = {
  banner: { w: 800, h: 200 }, card: { w: 600, h: 400 }
};

export function FrameSettings({ store, media, savedSceneSize, background, backgroundPending, onBackgroundChange, cropNotice }: {
  store: EditorStore;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  background?: SceneBackground;
  backgroundPending: boolean;
  onBackgroundChange: (background: SceneBackground) => void;
  cropNotice?: string;
}) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const frame = doc?.frame;
  const [cropStatus, setCropStatus] = useState("Der Rahmen folgt dem sichtbaren Inhalt.");
  const preset = useMemo(() => {
    if (!frame) return "fullscreen";
    if (frame.w === framePresets.banner?.w && frame.h === framePresets.banner?.h) return "banner";
    if (frame.w === framePresets.card?.w && frame.h === framePresets.card?.h) return "card";
    return "custom";
  }, [frame]);

  function setPreset(value: string): void {
    if (value === "fullscreen") {
      store.actions.mutate((next) => { delete next.frame; });
      return;
    }
    const dimensions = framePresets[value] ?? (value === "custom"
      ? { w: frame?.w ?? savedSceneSize.w, h: frame?.h ?? savedSceneSize.h } : null);
    if (!dimensions) return;
    store.actions.mutate((next) => { next.frame = resizedFrame(next.frame, dimensions, savedSceneSize); });
  }

  function setDimension(field: "w" | "h", value: string): void {
    const dimension = Number(value);
    if (!Number.isSafeInteger(dimension) || dimension < 50 || dimension > 4096) return;
    store.actions.mutate((next) => {
      const current = next.frame ?? resizedFrame(undefined, { w: savedSceneSize.w, h: savedSceneSize.h }, savedSceneSize);
      next.frame = { ...current, [field]: dimension };
    });
  }

  function crop(): void {
    if (!doc) return;
    const result = cropFrameToContent(doc, savedSceneSize);
    if (result.doc !== doc) store.actions.mutate((next) => Object.assign(next, structuredClone(result.doc)));
    if (result.clamped) {
      setCropStatus("Einige Werte wurden auf den zulässigen Bereich begrenzt.");
      toast("Einige Werte wurden auf den zulässigen Bereich begrenzt.", "hint");
    } else setCropStatus(result.doc === doc ? "Keine Änderung möglich: Prüfe die Ebenen." : "Rahmen an den Inhalt angepasst.");
    if (cropNotice && result.doc !== doc) toast(cropNotice);
  }

  return <details className="frame-settings" data-frame-settings onKeyDown={closeDetailsOnEscape}>
    <summary className="float-trigger">Rahmen</summary>
    <div className="frame-settings-popover float">
      <CloseButton />
      <h3 className="float-title">Alert-Rahmen</h3>
      <label>Format<select data-frame-preset value={preset} onChange={(event) => setPreset(event.currentTarget.value)}>
        <option value="fullscreen">Größe der ersten Szene</option><option value="banner">Banner 800 × 200</option>
        <option value="card">Karte 600 × 400</option><option value="custom">Benutzerdefiniert</option>
      </select></label>
      <div className="frame-size-fields">
        <label>Breite<input type="number" data-frame-width min={50} max={4096} value={frame?.w ?? savedSceneSize.w}
          disabled={preset !== "custom"} onChange={(event) => setDimension("w", event.currentTarget.value)} /></label>
        <label>Höhe<input type="number" data-frame-height min={50} max={4096} value={frame?.h ?? savedSceneSize.h}
          disabled={preset !== "custom"} onChange={(event) => setDimension("h", event.currentTarget.value)} /></label>
      </div>
      <button type="button" className="btn-small" data-frame-crop onClick={crop}>An Inhalt anpassen</button>
      <span className="frame-crop-status" data-frame-crop-status role="status" aria-live="polite">
        {cropStatus}
      </span>
      <SceneBackgroundControl value={background ?? { kind: "checker" }} media={media} disabled={backgroundPending}
        onChange={onBackgroundChange} />
    </div>
  </details>;
}

function resizedFrame(current: AlertFrame | undefined, dimensions: { w: number; h: number },
  savedSceneSize: CanvasSize): AlertFrame {
  if (current) return { ...current, ...dimensions };
  const sw = Math.min(100, dimensions.w / savedSceneSize.w * 100);
  const heightPct = sw * (savedSceneSize.w / savedSceneSize.h) * dimensions.h / dimensions.w;
  return { ...dimensions, sw, x: (100 - sw) / 2, y: (100 - heightPct) / 2 };
}
