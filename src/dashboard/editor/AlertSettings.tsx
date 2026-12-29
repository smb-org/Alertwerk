import { useId, useMemo, useRef } from "react";
import type { AlertDocument, CanvasSize, VoicePosition } from "../../shared/types";
import { EXACT_MAX_MS, EXACT_MIN_MS } from "../../shared/media-list";
import { GOOGLE_TTS_VOICES } from "../../shared/voice";
import { isVideoLayer, playableVoiceOrder } from "../../shared/voice-parts";
import { previewTestFields, resolveEditorScene, resolveTimedScene, sampleTextForTemplate } from "./preview";
import type { EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { toast } from "../shell/toast";
import { setDurationChoice, speaksOverVideo, type DurationChoice } from "./media-selection";
import { isAnchored } from "./layer-order";
import { insertAtCursor, PlaceholderChips } from "./placeholder-chips";
import { PropertyInput } from "./PropertyInput";
import {
  FALLBACK_TEXT_LABEL, hidesMainText, isVoiceCut, readVoiceSetting, removesMessageFromText, setVoicePosition, voiceMayBeCut, voiceSummary
} from "./voice-setting";

interface AlertSettingsProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  voices?: readonly string[];
  savedSceneSize: CanvasSize;
  usedBy?: readonly { name: string }[];
}

/** Everything that belongs to the alert as a whole, not to one layer: the content of the "Alert" tab. */
export function AlertSettings({ store, media, voices = GOOGLE_TTS_VOICES, savedSceneSize, usedBy }: AlertSettingsProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const previewType = useEditor(store, (snapshot) => snapshot.preview.type);
  const testValues = useEditor(store, (snapshot) => snapshot.preview.testValues);
  const rootRef = useRef<HTMLDivElement>(null);
  const lateHintId = useId();
  const spokenHintId = useId();
  const alertId = useEditor(store, (snapshot) => snapshot.alert.id);
  if (!doc) return null;

  const documentValue = doc;
  // A fixed duration counts anew for the layers that start after the voice. With `tts.order` a video is none of them.
  const ordered = playableVoiceOrder(doc) !== null;
  const countsFromVoiceEnd = doc.duration.mode === "fixed" &&
    doc.layers.some((layer) => isAnchored(layer, "start") && !(ordered && isVideoLayer(layer)));
  const exactMedia = doc.duration.exact === true && doc.duration.mode === "media";
  const mainText = doc.layers.find((layer) => layer.type === "text" && layer.role === "main");
  const mainTextValue = mainText?.type === "text" ? mainText.text : "";
  const previewDoc = { ...doc, ai: { ...doc.ai, enabled: false } };
  const testFields = previewTestFields(previewType, testValues);
  const resolvedText = resolveEditorScene(previewDoc, media, savedSceneSize, previewType, "normal", undefined, undefined, null, false,
    0, false, undefined, testFields)
    .layers.find((layer) => layer.id === mainText?.id)?.text ?? sampleTextForTemplate(mainTextValue, previewType, testFields);
  const aiExample = sampleTextForTemplate("{ai}", previewType);

  function update(key: string, value: unknown, history: "push" | "debounced" = "push"): void {
    store.actions.mutate((next) => {
      if (key === "sound_media_id") next.sound_media_id = value === "" || value === null ? null : Number(value);
      else if (key === "duration.mode") setDurationChoice(next, value as DurationChoice);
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
        <div className="alert-main-text">
          <span>{doc.ai.enabled ? FALLBACK_TEXT_LABEL : "Haupttext"}</span>
          <button type="button" className="btn-small" data-alert-text-edit aria-label="Haupttext bearbeiten" onClick={(event) => {
            // Like the tabs: the focus moving away commits an open field.
            event.currentTarget.focus();
            store.actions.reveal("main-text");
          }}>Bearbeiten</button>
          <p data-alert-text>{mainTextValue || "Noch leer"}</p>
        </div>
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
    <h4 className="property-group-title">Ton und Dauer</h4>
    <div className="property-secondary-grid alert-property-grid">
      <PropertyInput label="Lautstärke" name="volume" value={doc.volume} type="number" step="0.01" min={0} max={1}
        onCommit={(value) => update("volume", value)} />
      <PropertyInput label="Sound" name="sound_media_id" value={doc.sound_media_id === null ? "" : String(doc.sound_media_id)}
        options={[["", "Kein Sound"], ...media.filter((item) => item.kind === "audio").map((item) => [String(item.id), item.name] as [string, string])]}
        onCommit={(value) => update("sound_media_id", value)} />
      {/* The wrapper stays, so the select keeps its focus when the hint comes and goes. */}
      <div className="alert-duration">
        <PropertyInput label="Dauer" name="duration.mode" value={doc.duration.mode === "fixed" ? "fixed" : exactMedia ? "media" : "bounds"} describedBy={countsFromVoiceEnd ? lateHintId : undefined}
          options={[["media", "Genau so lang wie das Medium"], ["bounds", "Wie das Medium, mit Grenzen"], ["fixed", "Feste Dauer"]]} onCommit={(value) => update("duration.mode", value)} />
        {countsFromVoiceEnd && <p className="spoken-text-help" id={lateHintId}>Zählt ab dem Ende der Sprachausgabe.</p>}
      </div>
      {exactMedia ? <StillSecondsField store={store} /> : <>
        <PropertyInput label="Mindestdauer ms" name="duration.min_ms" value={doc.duration.min_ms} type="number" step="50" min={500} max={60000}
          onCommit={(value) => update("duration.min_ms", value)} />
        <PropertyInput label="Höchstdauer ms" name="duration.max_ms" value={doc.duration.max_ms} type="number" step="50" min={500} max={60000}
          onCommit={(value) => update("duration.max_ms", value)} />
      </>}
    </div>
    <h4 className="property-group-title" data-voice-title>Sprachausgabe</h4>
    <div className="alert-voice-settings">
      <PropertyInput label="Text vorlesen (Google)" name="tts.enabled" type="checkbox" value={doc.tts.enabled}
        onCommit={(value) => update("tts.enabled", value)} />
      {doc.tts.enabled && <>
        <PropertyInput label="Stimme" name="tts.voice" value={doc.tts.voice}
          options={voices.map((voice) => [voice, voiceLabels[voice] ?? voice] as [string, string])}
          onCommit={(value) => update("tts.voice", value)} />
        <PropertyInput label="Nachricht des Zuschauers vorlesen" name="tts.read_user_text" type="checkbox" value={doc.tts.read_user_text}
          onCommit={(value) => update("tts.read_user_text", value)} />
        <VoiceOrderFields store={store} doc={doc} media={media} savedSceneSize={savedSceneSize} />
        <PropertyInput label="Gesprochener Text (optional)" name="tts.text" value={doc.tts.text ?? ""} multiline maxLength={200}
          placeholder="Leer = der angezeigte Text wird vorgelesen" describedBy={spokenHintId}
          onCommit={(value) => update("tts.text", value, "debounced")} />
        <PlaceholderChips type={previewType} dataAttribute="data-tts-text-chips" onInsert={(token) => {
          const spoken = doc.tts.text ?? "";
          insertAtCursor(rootRef.current, '[data-property="tts.text"]', spoken, token, (value) => update("tts.text", value, "debounced"));
        }} />
        <p className="spoken-text-help" id={spokenHintId}>Wird nur vorgelesen, nicht eingeblendet. KI-Text und Regel-Text haben Vorrang.</p>
      </>}
    </div>
    <h4 className="property-group-title">Verwendet in</h4>
    <div className="alert-used-in" data-alert-used-in>
      {usedBy === undefined ? <p>—</p> : usedBy.length === 0 ? (alertId === null
        ? <p>Erst speichern, dann unter „Regeln“ festlegen, wann der Alert kommt.</p>
        : <p>In keiner Regel. So kommt der Alert im Stream nie. <a href="#regeln">Zu den Regeln</a></p>)
        : <ul>{usedBy.map((entry, index) => <li key={index}>{entry.name}</li>)}</ul>}
    </div>
  </div>;
}

const VOICE_POSITIONS: ReadonlyArray<readonly [VoicePosition, string]> =
  [["before", "Vor dem Video"], ["with", "Zum Video"], ["after", "Nach dem Video"]];

/** Wann Ansage und Nachricht sprechen. Satz und Hinweise stehen darunter, damit die Felder an ihrem Platz bleiben. */
function VoiceOrderFields({ store, doc, media, savedSceneSize }: Pick<AlertSettingsProps, "store" | "media" | "savedSceneSize"> & {
  doc: AlertDocument;
}) {
  const preview = useEditor(store, (snapshot) => snapshot.preview);
  const blockTerms = useEditor(store, (snapshot) => snapshot.box.blockTerms);
  const voiceAudios = useEditor(store, (snapshot) => snapshot.voiceAudios);
  const { type, state, media: previewMedia, extreme, testValues } = preview;
  const tooLong = useMemo(() => voiceMayBeCut(doc, media, savedSceneSize) || (playableVoiceOrder(doc) !== null &&
    isVoiceCut(resolveTimedScene(doc, media, savedSceneSize, { type, state, media: previewMedia, extreme, testValues }, blockTerms, voiceAudios))),
  [blockTerms, doc, extreme, media, previewMedia, savedSceneSize, state, testValues, type, voiceAudios]);
  const summaryId = useId();
  const readHintId = useId();
  const { order, hasVideo } = readVoiceSetting(doc);
  const messageUnread = hasVideo && !doc.tts.read_user_text;
  const options = order ? VOICE_POSITIONS : [["mixed", "Gemischt"] as const, ...VOICE_POSITIONS];
  const field = (part: "announcement" | "message", label: string, describedBy: string) =>
    <PropertyInput label={label} name={`tts.order.${part}`} value={order?.[part] ?? "mixed"} options={options}
      disabledOptions={["mixed"]} disabled={!hasVideo} describedBy={describedBy}
      onCommit={(value) => store.actions.mutate((next) => setVoicePosition(next, part, value as VoicePosition))} />;
  return <>
    <div className="alert-voice-row">
      {field("announcement", "Ansage", summaryId)}
      {field("message", "Nachricht des Zuschauers", messageUnread ? `${summaryId} ${readHintId}` : summaryId)}
    </div>
    <p className="spoken-text-help alert-voice-summary" id={summaryId} data-voice-summary>{voiceSummary(doc)}</p>
    {messageUnread && <p className="spoken-text-help" id={readHintId}>Nachricht: Wirkt nur, wenn die Nachricht vorgelesen wird.</p>}
    {tooLong && <p className="spoken-text-help" data-voice-length-hint>
      Dieser Alert kann zu lang werden. Dann wird die Sprachausgabe am Ende abgeschnitten.</p>}
    {removesMessageFromText(doc) && <p className="spoken-text-help">
      Die Nachricht wird aus dem gesprochenen Text herausgenommen und einzeln vorgelesen.</p>}
    {hidesMainText(doc) && <p className="spoken-text-help">
      Der Haupttext ist nicht die ganze Zeit zu sehen, weil seine Ebene an der Sprachausgabe hängt.</p>}
    {speaksOverVideo(doc) && <p className="spoken-text-help" data-tts-video-hint>
      Die Stimme spricht über den Ton des Videos.</p>}
  </>;
}

/** The "Bilder und GIFs zeigen" field; shown while the alert lasts „Genau wie das Medium“. */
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
