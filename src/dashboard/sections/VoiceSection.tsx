import { useEffect, useRef, useState } from "react";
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

export function VoiceSection({ channelId }: { channelId: string }) {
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
  const [text, setText] = useState("Hallo, das ist eine Stimmprobe.");
  const [previewing, setPreviewing] = useState(false);
  const [previewPending, setPreviewPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const ended = () => setPreviewing(false);
    audio.addEventListener("ended", ended);
    return () => audio.removeEventListener("ended", ended);
  }, []);

  async function previewVoice(): Promise<void> {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      setPreviewing(false);
      return;
    }
    setPreviewPending(true);
    try {
      const result = await request<VoicePreviewResponse>(`/api/c/${encodeURIComponent(channelId)}/voices/preview`, {
        method: "POST", body: { text, voice: voice.draft }
      });
      audio.src = result.url;
      await audio.play();
      setPreviewing(true);
      announce("Vorhörprobe bereit.");
    } catch (error) {
      announce(voiceError(error), true);
    } finally {
      setPreviewPending(false);
    }
  }

  function announce(message: string, error = false): void {
    setFeedback({ text: message, error });
    toast(message, error ? "error" : "status");
  }

  return <>
    <div>
      <h1 className="panel-title" data-panel-heading="voice">Stimme</h1>
      <p className="panel-intro">Die Standardstimme für deine Alerts festlegen und anhören.</p>
    </div>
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
      <div className="toolbar voice-test-row">
        <label>Testsatz<input data-voice-text maxLength={200} value={text}
          onChange={(event) => setText(event.currentTarget.value)} /></label>
        <button type="button" className="btn-small" data-voice-preview aria-pressed={previewing}
          aria-busy={previewPending} disabled={previewPending} onClick={() => { void previewVoice(); }}>
          {previewing ? "Anhalten" : "Vorhören"}
        </button>
      </div>
      <audio data-voice-audio hidden ref={audioRef} />
      <div className="section-state" data-voice-status role="status" aria-live="polite" hidden
        data-kind={feedback?.error ? "error" : "ok"}>{feedback?.text}</div>
      <p className="muted">Die Ausgabe folgt der Text- und Sperrbegriff-Richtlinie.</p>
    </div>
  </>;
}

function voiceError(error: unknown): string {
  if (error instanceof ApiError && error.code === "voice_policy_rejected") {
    return "Der Testsatz wurde von der Text-Richtlinie abgelehnt.";
  }
  return displayError(error);
}
