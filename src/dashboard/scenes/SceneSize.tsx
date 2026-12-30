/** Format, Breite und Höhe der gezeigten Szene im Kopf des Editors. */
import { useState } from "react";
import { CUSTOM_PRESET, OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN, presetOf, SIZE_PRESETS } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import { copyText } from "../shell/clipboard";
import { toast } from "../shell/toast";

const isSize = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= OVERLAY_SIZE_MIN && value <= OVERLAY_SIZE_MAX;

export function SceneSize({ size: { w, h }, isDisabled, onChange }: {
  size: CanvasSize;
  isDisabled: boolean;
  onChange: (size: CanvasSize) => void;
}) {
  /** „Eigene“ ist nur eine Wahl der Anzeige: Sie zeigt die Felder, auch solange die Größe noch einem Format gleicht. */
  const [isCustom, setIsCustom] = useState(false);
  const preset = isCustom ? CUSTOM_PRESET : presetOf(w, h);
  const shown = `${String(w)} × ${String(h)}`;
  /** Getipptes gilt, solange es zu diesem Stand gehört. */
  const stand = `${preset} ${shown}`;
  const [typed, setTyped] = useState({ stand, w: String(w), h: String(h) });
  const width = typed.stand === stand ? typed.w : String(w);
  const height = typed.stand === stand ? typed.h : String(h);

  function choose(next: string): void {
    const found = SIZE_PRESETS[next];
    setIsCustom(!found);
    if (found) onChange({ w: found[0], h: found[1] });
  }

  function type(field: "w" | "h", value: string): void {
    setTyped({ stand, w: width, h: height, [field]: value });
    if (isSize(Number(value))) onChange({ w, h, [field]: Number(value) });
  }

  function commit(field: "w" | "h"): void {
    if (isSize(Number(field === "w" ? width : height))) return;
    setTyped({ stand, w: String(w), h: String(h) });
    toast(`Breite und Höhe müssen zwischen ${String(OVERLAY_SIZE_MIN)} und ${String(OVERLAY_SIZE_MAX)} Pixeln liegen.`, "error");
  }

  return <div className="box-settings scene-box-settings" data-box-settings>
    <div className="seg" role="group" aria-label="Format">
      {[...Object.keys(SIZE_PRESETS), CUSTOM_PRESET].map((item) => <button key={item} type="button" data-box-segment={item} disabled={isDisabled}
        aria-pressed={preset === item} onClick={() => choose(item)}>{item === CUSTOM_PRESET ? "Eigene" : item}</button>)}
    </div>
    <label className="seg-fallback">Format<select data-box-preset value={preset} disabled={isDisabled} onChange={(event) => choose(event.currentTarget.value)}>
      {Object.keys(SIZE_PRESETS).map((item) => <option key={item}>{item}</option>)}
      <option value={CUSTOM_PRESET}>Benutzerdefiniert</option>
    </select></label>
    <div data-custom-size hidden={preset !== CUSTOM_PRESET}>
      {([["w", "Breite", width], ["h", "Höhe", height]] as const).map(([field, label, value]) => <label key={field}>{label}
        <input type="number" min={OVERLAY_SIZE_MIN} max={OVERLAY_SIZE_MAX} value={value} disabled={isDisabled}
          {...{ [field === "w" ? "data-box-width" : "data-box-height"]: true }}
          onChange={(event) => type(field, event.currentTarget.value)} onBlur={() => commit(field)} /></label>)}
    </div>
    <label className="box-obs-size"><span className="sr-only">OBS-Quellgröße</span><span data-obs-size>{shown}</span></label>
    <button type="button" className="btn-small" data-copy-size title="Browserquelle in OBS auf genau diese Größe stellen."
      aria-label="OBS-Quellgröße kopieren" onClick={() => {
        void copyText(shown, { success: "OBS-Quellgröße kopiert.", failure: "Kopieren ist in diesem Browser nicht verfügbar." });
      }}>Größe kopieren</button>
  </div>;
}
