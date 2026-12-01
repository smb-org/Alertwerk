import { useEffect, useRef, useState } from "react";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { toast } from "../shell/toast";

interface BoxSettingsProps {
  store: EditorStore;
  overlayUrl: string;
  onReload: () => void;
  reloading?: boolean;
}

const presets: Record<string, [number, number]> = {
  "16:9": [1920, 1080], "4:1": [1600, 400], "3:1": [1500, 500], "1:1": [1080, 1080], "9:16": [1080, 1920]
};

export function BoxSettings({ store, overlayUrl, onReload, reloading = false }: BoxSettingsProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const box = useEditor(store, (snapshot) => snapshot.box);
  const conflict = useEditor(store, (snapshot) => snapshot.configConflict);
  const [sizeDrafts, setSizeDrafts] = useState(() => ({ box, w: String(box.w), h: String(box.h) }));
  const widthDraft = sizeDrafts.box === box ? sizeDrafts.w : String(box.w);
  const heightDraft = sizeDrafts.box === box ? sizeDrafts.h : String(box.h);

  useEffect(() => {
    if (!conflict) return;
    const details = rootRef.current?.closest<HTMLDetailsElement>("details");
    if (details) details.open = true;
  }, [conflict]);

  function setPreset(preset: string): void {
    const size = presets[preset];
    if (size) store.actions.setBox({ preset, w: size[0], h: size[1] });
    else store.actions.setBox({ preset: "custom" });
  }

  function setSize(field: "w" | "h", value: string): void {
    setSizeDrafts({ box, w: field === "w" ? value : widthDraft, h: field === "h" ? value : heightDraft });
    const size = Number(value);
    if (!Number.isSafeInteger(size) || size < 200 || size > 4096) return;
    store.actions.setBox({ preset: "custom", [field]: size });
  }

  function commitSize(field: "w" | "h"): void {
    const value = field === "w" ? widthDraft : heightDraft;
    const size = Number(value);
    if (!Number.isSafeInteger(size) || size < 200 || size > 4096) {
      setSizeDrafts({ box, w: String(box.w), h: String(box.h) });
      toast("Breite und Höhe der Alert-Box müssen zwischen 200 und 4096 Pixeln liegen.", "error");
      return;
    }
    store.actions.setBox({ preset: "custom", [field]: size });
  }

  async function copy(text: string, message: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      toast(message);
    } catch { toast("Kopieren ist in diesem Browser nicht verfügbar.", "error"); }
  }

  return <div ref={rootRef} className="box-settings" data-box-settings>
    <label>Format<select data-box-preset value={box.preset} onChange={(event) => setPreset(event.currentTarget.value)}>
      <option>16:9</option><option>4:1</option><option>3:1</option><option>1:1</option><option>9:16</option>
      <option value="custom">Benutzerdefiniert</option>
    </select></label>
    <div data-custom-size hidden={box.preset !== "custom"}>
      <label>Breite<input type="number" min="200" max="4096" data-box-width value={widthDraft}
        onChange={(event) => setSize("w", event.currentTarget.value)} onBlur={() => commitSize("w")} /></label>
      <label>Höhe<input type="number" min="200" max="4096" data-box-height value={heightDraft}
        onChange={(event) => setSize("h", event.currentTarget.value)} onBlur={() => commitSize("h")} /></label>
    </div>
    <label className="box-obs-size"><span>OBS-Quellgröße</span><span data-obs-size>{box.w} × {box.h} px</span></label>
    <button type="button" className="btn-small" data-copy-size title="Browserquelle in OBS auf genau diese Größe stellen."
      aria-label="OBS-Quellgröße kopieren" onClick={() => { void copy(`${box.w} × ${box.h}`, "OBS-Quellgröße kopiert."); }}>
      Größe kopieren
    </button>
    <label className="box-url"><span>Overlay-URL</span><div className="box-copy-field">
      <input type="text" data-overlay-url readOnly placeholder="Wird geladen …" aria-label="Browserquellen-URL" value={overlayUrl} />
      <button type="button" className="btn-small" data-copy-overlay-url
        onClick={() => { if (overlayUrl) void copy(overlayUrl, "Overlay-URL kopiert."); }}>URL kopieren</button>
    </div></label>
    <p className="box-instruction">Browserquelle in OBS auf genau diese Größe stellen.</p>
    <div className="box-conflict-slot">
      <div className="box-config-conflict" data-box-conflict-overview role="status" aria-live="polite" hidden={!conflict}>
        <span>Die Alert-Box-Einstellungen wurden zwischenzeitlich geändert. Lade die aktuelle Version neu.</span>
        <button type="button" disabled={reloading} onClick={onReload}>Neu laden und vergleichen</button>
      </div>
    </div>
  </div>;
}
