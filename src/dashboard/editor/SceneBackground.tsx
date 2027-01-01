import type { CSSProperties } from "react";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { EditorMedia } from "./preview";

export type SceneBackground = { kind: "checker" | "black" | "white" } | { kind: "image"; media_id: number };

interface SceneBackgroundControlProps {
  value: SceneBackground;
  media: readonly EditorMedia[];
  disabled?: boolean;
  /** Ein anderer Name als „Hintergrund“ steht auch neben den Segmenten. */
  label?: string;
  onChange: (value: SceneBackground) => void;
}

export function SceneBackgroundControl({ value, media, disabled = false, label = "Hintergrund", onChange }: SceneBackgroundControlProps) {
  const images = media.filter((item) => item.kind === "image");
  const kind = value.kind;
  const choose = (next: string): void => {
    if (next === "image") {
      const first = images[0];
      if (first) onChange({ kind: "image", media_id: first.id });
    } else if (next === "checker" || next === "black" || next === "white") onChange({ kind: next });
  };
  return <div className="scene-bg-control" data-scene-bg-control>
    {label !== "Hintergrund" && <span className="scene-bg-name" aria-hidden="true">{label}</span>}
    <div className="seg" role="group" aria-label={label}>
      {([["checker", "Schachbrett"], ["black", "Schwarz"], ["white", "Weiß"], ["image", "Bild"]] as const).map(([next, label]) =>
        <button key={next} type="button" data-scene-bg-segment={next} aria-pressed={kind === next}
          disabled={disabled || (next === "image" && images.length === 0 && kind !== "image")}
          onClick={() => { if (next !== kind) choose(next); }}>{label}</button>)}
    </div>
    <label className="seg-fallback" title={label}><span>{label}</span><select data-scene-bg value={kind} disabled={disabled}
      onChange={(event) => choose(event.currentTarget.value)}>
      <option value="checker">Schachbrett</option><option value="black">Schwarz</option>
      <option value="white">Weiß</option><option value="image" disabled={images.length === 0 && kind !== "image"}>Bild aus Medien</option>
    </select></label>
    {kind === "image" && <label className="scene-bg-image" title="Bild aus Medien"><span>Bild aus Medien</span><select data-scene-bg-image value={String(value.media_id)}
      disabled={disabled} onChange={(event) => {
        const mediaId = Number(event.currentTarget.value);
        if (Number.isSafeInteger(mediaId) && images.some((item) => item.id === mediaId)) onChange({ kind: "image", media_id: mediaId });
      }}>
      {images.map((image) => <option key={image.id} value={String(image.id)}>{image.name}</option>)}
    </select></label>}
  </div>;
}

export function sceneBackgroundStyle(background: SceneBackground | undefined, media: readonly EditorMedia[],
  frame?: AlertFrame, scene?: CanvasSize): { dataBg: string; style: CSSProperties } {
  const resolved = background ?? { kind: "checker" as const };
  if (resolved.kind === "black") return { dataBg: "black", style: { backgroundColor: "#000", backgroundImage: "none" } };
  if (resolved.kind === "white") return { dataBg: "white", style: { backgroundColor: "#fff", backgroundImage: "none" } };
  if (resolved.kind === "image") {
    const image = media.find((item) => item.id === resolved.media_id && item.kind === "image");
    if (image?.url) {
      const style: CSSProperties = { backgroundImage: `url("${image.url.replaceAll('"', "%22")}")`, backgroundRepeat: "no-repeat" };
      if (frame && scene) {
        const widthPct = frame.sw;
        const heightPct = frame.sw * (scene.w / scene.h) * (frame.h / frame.w);
        const horizontalPosition = widthPct === 100 ? 0 : frame.x / (100 - widthPct) * 100;
        const verticalPosition = heightPct === 100 ? 0 : frame.y / (100 - heightPct) * 100;
        style.backgroundSize = `${String(10_000 / widthPct)}% ${String(10_000 / heightPct)}%`;
        style.backgroundPosition = `${String(horizontalPosition)}% ${String(verticalPosition)}%`;
      } else {
        style.backgroundSize = "100% 100%";
        style.backgroundPosition = "center";
      }
      return { dataBg: "image", style };
    }
  }
  return { dataBg: "checker", style: {} };
}
