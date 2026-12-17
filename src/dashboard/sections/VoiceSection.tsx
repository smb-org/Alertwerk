import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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

export function VoiceSection({ channelId, active = true, asideMount = null }: {
  channelId: string; active?: boolean; asideMount?: HTMLElement | null;
}) {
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
    save: async (value) => (await voiceWrite.run({ voice: value }))?.voice
  });
  // Der Testsatz gehört nicht zum Entwurf: Er macht die Speichern-Leiste nicht unruhig und überdauert Verwerfen und Wechsel.
  const [text, setText] = useState("Hallo, das ist eine Stimmprobe.");
  const [previewing, setPreviewing] = useState(false);
  const [previewPending, setPreviewPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  // Laufende Nummer der Probe: Was nicht mehr die aktuelle ist, spielt nicht, meldet nichts und setzt keinen Zustand.
  const sample = useRef(0);

  const stopSample = useCallback(() => {
    sample.current += 1;
    audioRef.current?.pause();
    setPreviewing(false);
    setPreviewPending(false);
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const ended = () => setPreviewing(false);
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

  async function previewVoice(): Promise<void> {
    const audio = audioRef.current;
    if (!audio || previewPending) return;
    if (previewing) {
      stopSample();
      return;
    }
    const id = ++sample.current;
    setPreviewPending(true);
    try {
      const result = await request<VoicePreviewResponse>(`/api/c/${encodeURIComponent(channelId)}/voices/preview`, {
        method: "POST", body: { text, voice: voice.draft }
      });
      if (id !== sample.current) return;
      audio.src = result.url;
      await audio.play();
      if (id !== sample.current) return;
      setPreviewing(true);
      announce("Vorhörprobe bereit.");
    } catch (error) {
      // Der Abbruchfehler eines `play()`, das `pause()` beendet hat, gehört zur veralteten Probe.
      if (id === sample.current) announce(voiceError(error), true);
    } finally {
      if (id === sample.current) setPreviewPending(false);
    }
  }

  function announce(message: string, error = false): void {
    setFeedback({ text: message, error });
    toast(message, error ? "error" : "status");
  }

  // Ein leerer Satz sperrt nur den Start: Eine laufende oder ladende Probe bleibt bedienbar.
  const emptySentence = text.trim() === "";
  const column = <section className="card aside-card" data-voice-test>
    <h2>Vorhören</h2>
    <label>Testsatz<input data-voice-text maxLength={200} value={text}
      onChange={(event) => setText(event.currentTarget.value)} /></label>
    <div className="voice-preview-row">
      <button type="button" className="btn-small" data-voice-preview aria-pressed={previewing}
        aria-busy={previewPending} aria-disabled={previewPending || undefined} disabled={emptySentence && !previewing && !previewPending}
        onClick={() => { void previewVoice(); }}>{previewing ? "Anhalten" : "Vorhören"}</button>
      {voice.dirty && <span className="aside-note" data-voice-unsaved>Ungespeicherte Stimme</span>}
    </div>
    <div className="section-state" data-voice-status role="status" aria-live="polite" hidden
      data-kind={feedback?.error ? "error" : "ok"}>{feedback?.text}</div>
    <p className="aside-note">Die Ausgabe folgt der Text- und Sperrbegriff-Richtlinie.</p>
  </section>;

  return <>
    <div className="panel-head">
      <h1 className="panel-title" data-panel-heading="voice">Stimme</h1>
      <p className="panel-intro">Die Standardstimme für deine Alerts festlegen und anhören.</p>
    </div>
    <div className="panel-body">
      <div className="card voice-content">
        <div className="grid">
          <label>Anbieter<span className="provider-value">Google Cloud TTS</span></label>
          <label>Standardstimme<select data-default-voice value={voice.draft}
            onChange={(event) => voice.setDraft(event.currentTarget.value)}>
            {GOOGLE_TTS_VOICES.map((option) => <option value={option} key={option}>
              {option.replace("de-DE-Neural2-", "Deutsch · Neural2 ")}
            </option>)}
          </select></label>
        </div>
      </div>
    </div>
    <audio data-voice-audio hidden ref={audioRef} />
    {active && asideMount && createPortal(column, asideMount)}
  </>;
}

function voiceError(error: unknown): string {
  if (error instanceof ApiError && error.code === "voice_policy_rejected") {
    return "Der Testsatz wurde von der Text-Richtlinie abgelehnt.";
  }
  return displayError(error);
}
