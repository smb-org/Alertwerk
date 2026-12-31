import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "../shell/toast";

/* What the cards of the media library and of the trash show of a medium. */

export const mediaKindLabels: Record<string, string> = { audio: "Audio", image: "Bild", video: "Video" };

export function mediaSize(bytes: number): string {
  const bytesPerMb = 1024 * 1024;
  return bytes < bytesPerMb ? `${String(Math.max(1, Math.round(bytes / 1024)))} kB` : `${decimal(bytes / bytesPerMb)} MB`;
}

export function mediaSeconds(durationMs: number): string {
  return `${decimal(durationMs / 1000)} s`;
}

function decimal(value: number): string {
  return new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
}

/**
 * Gets its source only when the card comes near the view: up to 100 videos would otherwise load at once. It starts muted;
 * unmuted it plays with the volume of the video.
 */
export function VideoPreview({ url, controls = true, volume }: { url: string; controls?: boolean; volume?: number | null }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");

  useLayoutEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume ?? 1;
  }, [volume]);

  useEffect(() => {
    const video = videoRef.current;
    if (near || !video) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: "300px" });
    observer.observe(video);
    return () => observer.disconnect();
  }, [near]);

  return <video ref={videoRef} src={near ? url : undefined} className="media-preview" muted playsInline controls={controls} tabIndex={controls ? undefined : -1} preload="metadata" />;
}

export function AudioPreview({ url }: { url: string }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  return <div className="media-preview media-audio-preview" aria-label="Audio-Vorschau">
    <span className="media-audio-wave" aria-hidden="true">
      <svg viewBox="0 0 48 48"><path d="M8 19h8l10-8v26l-10-8H8zM32 18a9 9 0 0 1 0 12m4-17a16 16 0 0 1 0 22" /></svg>
    </span>
    <button type="button" className="media-audio-play" aria-label={playing ? "Anhalten" : "Abspielen"}
      title={playing ? "Anhalten" : "Abspielen"} aria-pressed={playing} onClick={async () => {
        const audio = audioRef.current;
        if (!audio) return;
        if (audio.paused) {
          try { await audio.play(); setPlaying(true); }
          catch { toast("Audio konnte nicht abgespielt werden.", "error"); }
        } else {
          audio.pause();
          setPlaying(false);
        }
      }}>
      <svg viewBox="0 0 24 24">{playing
        ? <path d="M8 6h3v12H8zM14 6h3v12h-3z" />
        : <path d="m8 5 12 7-12 7z" />}</svg>
    </button>
    <audio ref={audioRef} src={url} preload="none" onEnded={() => setPlaying(false)} />
  </div>;
}
