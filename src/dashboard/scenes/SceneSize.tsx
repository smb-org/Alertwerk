/** Format, Breite und Höhe der gezeigten Szene im Kopf des Editors. */
import { useState } from "react";
import { OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN } from "../../shared/overlays";
import { copyText } from "../shell/clipboard";
import { toast } from "../shell/toast";
import { SIZE_PRESETS } from "./scene-geometry";
import type { SceneSizeControl } from "./use-scene-config";

const isSize = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= OVERLAY_SIZE_MIN && value <= OVERLAY_SIZE_MAX;

export function SceneSize({ size, onReload, reloading }: {
  size: SceneSizeControl;
  onReload: () => void;
  reloading: boolean;
}) {
  const { w, h, preset, conflict, change } = size;
  const shown = `${String(w)} × ${String(h)}`;
  /** Getipptes, solange es zu diesem Stand gehört. */
  const stand = `${preset} ${shown}`;
  const [typed, setTyped] = useState({ stand, w: String(w), h: String(h) });
  const width = typed.stand === stand ? typed.w : String(w);
  const height = typed.stand === stand ? typed.h : String(h);

  function choose(next: string): void {
    const found = SIZE_PRESETS[next];
    change(found ? { preset: next, w: found[0], h: found[1] } : { preset: "custom" });
  }

  function type(field: "w" | "h", value: string): void {
    setTyped({ stand, w: width, h: height, [field]: value });
    if (isSize(Number(value))) change({ preset: "custom", [field]: Number(value) });
  }

  function commit(field: "w" | "h"): void {
    if (isSize(Number(field === "w" ? width : height))) return;
    setTyped({ stand, w: String(w), h: String(h) });
    toast(`Breite und Höhe müssen zwischen ${String(OVERLAY_SIZE_MIN)} und ${String(OVERLAY_SIZE_MAX)} Pixeln liegen.`, "error");
  }

  return <div className="box-settings scene-box-settings" data-box-settings>
    <div className="seg" role="group" aria-label="Format">
      {[...Object.keys(SIZE_PRESETS), "custom"].map((item) => <button key={item} type="button" data-box-segment={item}
        aria-pressed={preset === item} onClick={() => choose(item)}>{item === "custom" ? "Eigene" : item}</button>)}
    </div>
    <label className="seg-fallback">Format<select data-box-preset value={preset} onChange={(event) => choose(event.currentTarget.value)}>
      {Object.keys(SIZE_PRESETS).map((item) => <option key={item}>{item}</option>)}
      <option value="custom">Benutzerdefiniert</option>
    </select></label>
    <div data-custom-size hidden={preset !== "custom"}>
      {([["w", "Breite", width], ["h", "Höhe", height]] as const).map(([field, label, value]) => <label key={field}>{label}
        <input type="number" min={OVERLAY_SIZE_MIN} max={OVERLAY_SIZE_MAX} value={value}
          {...{ [field === "w" ? "data-box-width" : "data-box-height"]: true }}
          onChange={(event) => type(field, event.currentTarget.value)} onBlur={() => commit(field)} /></label>)}
    </div>
    <label className="box-obs-size"><span className="sr-only">OBS-Quellgröße</span><span data-obs-size>{shown}</span></label>
    <button type="button" className="btn-small" data-copy-size title="Browserquelle in OBS auf genau diese Größe stellen."
      aria-label="OBS-Quellgröße kopieren" onClick={() => {
        void copyText(shown, { success: "OBS-Quellgröße kopiert.", failure: "Kopieren ist in diesem Browser nicht verfügbar." });
      }}>Größe kopieren</button>
    <div className="box-conflict-slot">
      <div className="box-config-conflict" data-box-conflict-overview role="status" aria-live="polite" hidden={!conflict}>
        <span>Die Alert-Box-Einstellungen wurden zwischenzeitlich geändert. Lade die aktuelle Version neu.</span>
        <button type="button" disabled={reloading} onClick={onReload}>Neu laden und vergleichen</button>
      </div>
    </div>
  </div>;
}
