import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DEFAULT_GOOGLE_TTS_VOICE, GOOGLE_TTS_VOICES } from "../../shared/voice";
import { ApiError, displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";

interface VoiceResponse {
  voice: string;
}

interface VoicePreviewResponse {
  url: string;
}

export function VoiceSection({ channelId, active = true }: { channelId: string; active?: boolean }) {
  const voiceQuery = useQuery({
    queryKey: keys.voices(channelId),
    queryFn: ({ signal }) => request<VoiceResponse>(`/api/c/${encodeURIComponent(channelId)}/voices`, { signal })
  });
  const voiceWrite = useWrite<{ voice: string }, VoiceResponse>({
    channelId,
    resource: "voices",
    fn: ({ voice }) => request<VoiceResponse>(`/api/c/${encodeURIComponent(channelId)}/voices`, {
      method: "PUT", body: { voice }
    }),
    onSaved: () => toast("Änderungen gespeichert.")
  });
  const voice = useDraft("voice", voiceQuery.data?.voice ?? DEFAULT_GOOGLE_TTS_VOICE, {
    save: async (value, confirmed) => (await voiceWrite.run({ voice: value }, confirmed))?.voice
  });
  // Der Testsatz gehört nicht zum Entwurf: Er macht die Speichern-Leiste nicht unruhig und überdauert Verwerfen und Wechsel.
  const [text, setText] = useState("Hallo, das ist eine Stimmprobe.");
  /** Die Stimme, die gerade zu hören ist. */
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [previewPending, setPreviewPending] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  // Laufende Nummer der Probe: Was nicht mehr die aktuelle ist, spielt nicht, meldet nichts und setzt keinen Zustand.
  const sample = useRef(0);

  const stopSample = useCallback(() => {
    sample.current += 1;
    audioRef.current?.pause();
    setPreviewing(null);
    setPreviewPending(null);
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const ended = () => setPreviewing(null);
    audio.addEventListener("ended", ended);
    return () => {
      audio.removeEventListener("ended", ended);
      sample.current += 1;
      audio.pause();
    };
  }, []);

  // Eine andere Stimme, Verwerfen (setzt den Entwurf zurück) und das Verlassen des Bereichs beenden die Probe.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    stopSample();
  }, [active, voice.draft, stopSample]);

  async function previewVoice(name: string): Promise<void> {
    const audio = audioRef.current;
    if (!audio || previewPending === name) return;
    const wasPlaying = previewing;
    if (wasPlaying !== null || previewPending !== null) stopSample();
    if (wasPlaying === name) return;
    const id = ++sample.current;
    setPreviewPending(name);
    try {
      const result = await request<VoicePreviewResponse>(`/api/c/${encodeURIComponent(channelId)}/voices/preview`, {
        method: "POST", body: { text, voice: name }
      });
      if (id !== sample.current) return;
      audio.src = result.url;
      await audio.play();
      if (id !== sample.current) return;
      setPreviewing(name);
      announce("Vorhörprobe bereit.");
    } catch (error) {
      // Der Abbruchfehler eines `play()`, das `pause()` beendet hat, gehört zur veralteten Probe.
      if (id === sample.current) announce(voiceError(error), true);
    } finally {
      if (id === sample.current) setPreviewPending(null);
    }
  }

  function announce(message: string, error = false): void {
    setFeedback({ text: message, error });
    toast(message, error ? "error" : "status");
  }

  // Ein leerer Satz sperrt nur den Start: Eine laufende oder ladende Probe bleibt bedienbar.
  const emptySentence = text.trim() === "";
  const playButton = (name: string, main: boolean) => {
    const playing = previewing === name;
    const pending = previewPending === name;
    const label = playing ? "Anhalten" : "Vorhören";
    return <button type="button" className={main ? "btn-primary mt-play" : "mt-icon mt-play"}
      {...(main ? { "data-voice-preview": true } : { "data-voice-sample": name, "aria-label": `${label}: ${voiceLabel(name)}` })}
      aria-pressed={playing} aria-busy={pending} aria-disabled={pending || undefined}
      disabled={emptySentence && !playing && !pending} onClick={() => { void previewVoice(name); }}>
      <svg viewBox="0 0 24 24" aria-hidden="true">{playing ? <path d="M8 6h3v12H8zM14 6h3v12h-3z" /> : <path d="m8 5 12 7-12 7z" />}</svg>
      {main && label}
    </button>;
  };

  return <div className="mt-page mt-voice" data-voice-test>
    <h1 className="panel-title" data-panel-heading="voice">Stimme</h1>
    <div className="mt-title">
      <h2 data-default-voice={voice.draft}>{voiceLabel(voice.draft)}</h2>
      <span className="mt-muted">spricht deine Alerts</span>
      {voice.draft === DEFAULT_GOOGLE_TTS_VOICE && <span className="mt-muted">Voreinstellung</span>}
      {voice.dirty && <span className="mt-warn" data-voice-unsaved>Ungespeicherte Stimme</span>}
    </div>
    <div className="mt-try">
      {playButton(voice.draft, true)}
      <label>Testsatz<input data-voice-text maxLength={200} value={text}
        onChange={(event) => setText(event.currentTarget.value)} /></label>
      <small className="mt-muted">{text.length} von 200 Zeichen</small>
    </div>
    <div className="mt-feedback" data-voice-status role="status" aria-live="polite"
      data-kind={feedback?.error ? "error" : "ok"}>{feedback?.text}</div>
    <ul className="mt-voices" aria-label="Andere Stimmen">
      {GOOGLE_TTS_VOICES.filter((name) => name !== voice.draft).map((name) => <li key={name}>
        <span>{voiceLabel(name)}<small>{name.replace("de-DE-", "").replace("-", " ")}</small></span>
        {playButton(name, false)}
        <button type="button" className="mt-link" aria-label={`Als Standard: ${voiceLabel(name)}`}
          onClick={() => voice.setDraft(name)}>Als Standard</button>
      </li>)}
    </ul>
    <p className="mt-muted">Die Ausgabe folgt der Text- und Sperrbegriff-Richtlinie. Anbieter: Google Cloud TTS</p>
    <audio data-voice-audio hidden ref={audioRef} />
  </div>;
}

function voiceLabel(name: string): string {
  return name.replace("de-DE-Neural2-", "Deutsch, Stimme ");
}

function voiceError(error: unknown): string {
  if (error instanceof ApiError && error.code === "voice_policy_rejected") {
    return "Der Testsatz wurde von der Text-Richtlinie abgelehnt.";
  }
  return displayError(error);
}
