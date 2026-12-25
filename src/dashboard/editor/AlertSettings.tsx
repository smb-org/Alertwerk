import { useRef } from "react";
import type { CanvasSize } from "../../shared/types";
import { EXACT_MAX_MS, EXACT_MIN_MS } from "../../shared/media-list";
import { GOOGLE_TTS_VOICES } from "../../shared/voice";
import { placeholderNames, resolveEditorScene, sampleTextForTemplate } from "./preview";
import type { EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { toast } from "../shell/toast";
import { hasAudibleVideo, setDurationMode } from "./media-selection";
import { PropertyInput } from "./PropertyInput";

interface AlertSettingsProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  voices?: readonly string[];
  savedSceneSize: CanvasSize;
}

/** Everything that belongs to the alert as a whole, not to one layer: the content of the "Alert" tab. */
export function AlertSettings({ store, media, voices = GOOGLE_TTS_VOICES, savedSceneSize }: AlertSettingsProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const previewType = useEditor(store, (snapshot) => snapshot.preview.type);
  const rootRef = useRef<HTMLDivElement>(null);
  if (!doc) return null;

  const documentValue = doc;
  const exactMedia = doc.duration.exact === true && doc.duration.mode === "media";
  const mainText = doc.layers.find((layer) => layer.type === "text" && layer.role === "main");
  const mainTextValue = mainText?.type === "text" ? mainText.text : "";
  const previewDoc = { ...doc, ai: { ...doc.ai, enabled: false } };
  const resolvedText = resolveEditorScene(previewDoc, media, savedSceneSize, previewType, "normal")
    .layers.find((layer) => layer.id === mainText?.id)?.text ?? sampleTextForTemplate(mainTextValue, previewType);
  const aiExample = sampleTextForTemplate("{ai}", previewType);

  function update(key: string, value: unknown, history: "push" | "debounced" = "push"): void {
    store.actions.mutate((next) => {
      if (key === "sound_media_id") next.sound_media_id = value === "" || value === null ? null : Number(value);
      else if (key === "duration.mode") setDurationMode(next, value === "fixed" ? "fixed" : "media");
      else if (key === "duration.min_ms") next.duration.min_ms = value as number;
      else if (key === "duration.max_ms") next.duration.max_ms = value as number;
      else if (key === "ai.enabled") next.ai.enabled = Boolean(value);
      else if (key === "ai.prompt") next.ai.prompt = String(value);
      else if (key === "tts.text") {
        const text = String(value);
        if (text.trim()) next.tts.text = text;
        else delete next.tts.text;
      } else if (key === "tts.enabled") next.tts.enabled = Boolean(value);
      else if (key === "tts.voice") next.tts.voice = String(value);
      else if (key === "tts.read_user_text") next.tts.read_user_text = Boolean(value);
      else if (key === "volume") next.volume = Number(value);
    }, history);
  }

  function updateMainText(value: string): void {
    if (!mainText) return;
    store.actions.mutate((next) => {
      const layer = next.layers.find((item) => item.id === mainText.id);
      if (layer?.type === "text") layer.text = value;
    }, "debounced");
  }

  function createMainText(): void {
    const candidate = [...documentValue.layers].reverse().find((layer) => layer.type === "text");
    if (candidate?.type === "text") {
      store.actions.mutate((next) => {
        const layer = next.layers.find((item) => item.id === candidate.id);
        if (layer?.type !== "text") return;
        layer.role = "main";
        if (!layer.states.includes("normal")) layer.states.push("normal");
      });
      store.actions.setSelectedLayer(candidate.id, { keepTab: true });
      return;
    }
    if (documentValue.layers.length >= 24) { toast("Maximal 24 Ebenen sind erlaubt.", "error"); return; }
    let index = documentValue.layers.length + 1;
    let id = `layer_${String(index)}`;
    while (documentValue.layers.some((layer) => layer.id === id)) { index += 1; id = `layer_${String(index)}`; }
    store.actions.mutate((next) => {
      next.layers.push({ id, name: "Haupttext", type: "text", x: 10, y: 10, w: 80, h: 20, z: next.layers.length,
        opacity: 1, enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
        states: ["normal"], text: "{name}", role: "main", font: "Schibsted Grotesk", weight: 700, size_pct: 8,
        color: "#ffffff", stroke: null, shadow: null, align: "left", valign: "middle", max_lines: 2, bg: null });
    });
    store.actions.setSelectedLayer(id, { keepTab: true });
  }

  return <div ref={rootRef} className="editor-alert-settings">
    <section className="alert-text-settings" aria-label="Text">
      <h4 className="property-group-title">Text</h4>
      {mainText?.type === "text" ? <>
        <label className="property-field">{doc.ai.enabled ? "Ersatztext (falls die KI nicht antwortet)" : "Text"}
          <textarea data-alert-text maxLength={200} rows={3} value={mainTextValue}
            onChange={(event) => updateMainText(event.currentTarget.value)} />
        </label>
        <PlaceholderChips type={previewType} dataAttribute="data-alert-text-chips" onInsert={(token) =>
          insertAtCursor(rootRef.current, "[data-alert-text]", mainTextValue, token, updateMainText)} />
      </> : <div className="alert-text-missing" data-alert-text-missing>
        <span>Dieser Alert hat keinen Haupttext.</span>
        <button type="button" className="btn-small" data-alert-text-create onClick={createMainText}>Haupttext anlegen</button>
      </div>}
      <div className="alert-text-preview" data-alert-text-preview aria-live="off">
        <span>Beispiel: {resolvedText || "—"}</span>
        <span hidden={!doc.ai.enabled}>Mit KI (Beispiel): {aiExample}</span>
      </div>
      <p className="alert-text-help">Jede Regel kann einen eigenen Text haben: Regel → „Erweitert“ → „Eigener Text“. Er ersetzt den angezeigten und den gesprochenen Text.</p>
      <PropertyInput label="KI-Text" name="ai.enabled" type="checkbox" value={doc.ai.enabled} onCommit={(value) => update("ai.enabled", value)} />
      {doc.ai.enabled && <PropertyInput label="KI-Prompt" name="ai.prompt" value={doc.ai.prompt} multiline immediate
        onCommit={(value) => update("ai.prompt", value, "debounced")} />}
    </section>
    <div className="property-secondary-grid alert-property-grid">
      <PropertyInput label="Lautstärke" name="volume" value={doc.volume} type="number" step="0.01" min={0} max={1}
        onCommit={(value) => update("volume", value)} />
      <PropertyInput label="Sound" name="sound_media_id" value={doc.sound_media_id === null ? "" : String(doc.sound_media_id)}
        options={[["", "Kein Sound"], ...media.filter((item) => item.kind === "audio").map((item) => [String(item.id), item.name] as [string, string])]}
        onCommit={(value) => update("sound_media_id", value)} />
      <PropertyInput label="Dauer" name="duration.mode" value={doc.duration.mode}
        options={[["media", "Wie Medium"], ["fixed", "Feste Dauer"]]} onCommit={(value) => update("duration.mode", value)} />
      {exactMedia ? <StillSecondsField store={store} /> : <>
        <PropertyInput label="Mindestdauer ms" name="duration.min_ms" value={doc.duration.min_ms} type="number" step="50" min={500} max={60000}
          onCommit={(value) => update("duration.min_ms", value)} />
        <PropertyInput label="Höchstdauer ms" name="duration.max_ms" value={doc.duration.max_ms} type="number" step="50" min={500} max={60000}
          onCommit={(value) => update("duration.max_ms", value)} />
      </>}
      <PropertyInput label="Text vorlesen (Google)" name="tts.enabled" type="checkbox" value={doc.tts.enabled}
        onCommit={(value) => update("tts.enabled", value)} />
      {doc.tts.enabled && hasAudibleVideo(doc) && <p className="spoken-text-help" data-tts-video-hint>
        Die Stimme spricht über den Ton des Videos.</p>}
      {doc.tts.enabled && <>
        <PropertyInput label="Stimme" name="tts.voice" value={doc.tts.voice}
          options={voices.map((voice) => [voice, voiceLabels[voice] ?? voice] as [string, string])}
          onCommit={(value) => update("tts.voice", value)} />
        <PropertyInput label="Nachricht des Zuschauers vorlesen" name="tts.read_user_text" type="checkbox" value={doc.tts.read_user_text}
          onCommit={(value) => update("tts.read_user_text", value)} />
        <PropertyInput label="Gesprochener Text (optional)" name="tts.text" value={doc.tts.text ?? ""} multiline maxLength={200}
          placeholder="Leer = der angezeigte Text wird vorgelesen"
          onCommit={(value) => update("tts.text", value, "debounced")} />
        <PlaceholderChips type={previewType} dataAttribute="data-tts-text-chips" onInsert={(token) => {
          const spoken = doc.tts.text ?? "";
          insertAtCursor(rootRef.current, '[data-property="tts.text"]', spoken, token, (value) => update("tts.text", value, "debounced"));
        }} />
        <p className="spoken-text-help">KI-Text und Regel-Text haben Vorrang.</p>
      </>}
    </div>
  </div>;
}

/** The "Bilder und GIFs zeigen" field; shown while the alert uses exact durations in "Wie Medium" mode. */
function StillSecondsField({ store }: { store: EditorStore }) {
  const minMs = useEditor(store, (snapshot) => snapshot.doc?.duration.min_ms ?? EXACT_MIN_MS);
  return <PropertyInput label="Bilder und GIFs zeigen" name="duration.still_s" value={minMs / 1000} type="number"
    step="0.5" min={EXACT_MIN_MS / 1000} max={EXACT_MAX_MS / 1000} unit="Sekunden"
    onCommit={(value) => store.actions.mutate((doc) => { doc.duration.min_ms = Math.round(Number(value) * 1000); })} />;
}

const voiceLabels: Record<string, string> = {
  "de-DE-Neural2-B": "Deutsch · Neural2 B", "de-DE-Neural2-A": "Deutsch · Neural2 A",
  "de-DE-Neural2-C": "Deutsch · Neural2 C", "de-DE-Neural2-D": "Deutsch · Neural2 D"
};

export function PlaceholderChips({ type, onInsert, dataAttribute }: { type: string; onInsert: (text: string) => void; dataAttribute?: string }) {
  return <div className="placeholder-chips" aria-label="Platzhalter" {...(dataAttribute ? { [dataAttribute]: "true" } : {})}>
    {placeholderNames(type).map((name) => <button type="button" key={name} aria-label={`{${name}}`} onClick={() => onInsert(`{${name}}`)}>{`{${name}}`}</button>)}
  </div>;
}

/** Puts `token` into the field at its cursor, or appends it, and places the cursor behind it. */
export function insertAtCursor(root: HTMLElement | null, selector: string, value: string, token: string,
  onValue: (next: string) => void): void {
  const field = root?.querySelector<HTMLTextAreaElement>(selector);
  const start = field?.selectionStart ?? value.length;
  const end = field?.selectionEnd ?? start;
  if (field) field.setRangeText(token, start, end, "end");
  onValue(field?.value ?? `${value}${token}`);
  if (field) requestAnimationFrame(() => {
    if (field.isConnected) field.setSelectionRange(start + token.length, start + token.length);
  });
}
