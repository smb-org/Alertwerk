import { LUFS_MAX, type LoudnessState } from "../../shared/loudness";
import { surelyWithoutAudio } from "./audio-track";
import { measureLoudness, SAMPLE_RATE } from "./measure";

/** `decodeAudioData` puts the whole track into memory, whatever the trim; longer files are not measured. */
export const MEASURE_MAX_MS = 180_000;
const METADATA_WAIT_MS = 30_000;

export type Measurement = { state: "ok"; lufs: number } | { state: Exclude<LoudnessState, "ok"> };

export interface MeasureSource {
  url: string;
  /** The file itself after an upload, so it is not loaded again. */
  file?: Blob;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
}

/**
 * Loads, decodes and measures one video. Throws if there is nothing to store: the file cannot be loaded, the browser never
 * answers or the measurement is given up with `signal`.
 */
export async function measureVideo(source: MeasureSource, signal: AbortSignal): Promise<Measurement> {
  const blob = source.file ?? await load(source.url, signal);
  const lengthMs = await readLength(blob, signal);
  signal.throwIfAborted();
  if (lengthMs === null || lengthMs > MEASURE_MAX_MS) return { state: "unreadable" };
  const bytes = await blob.arrayBuffer();
  signal.throwIfAborted();
  // Before decoding: that takes the buffer away.
  const noAudio = surelyWithoutAudio(new Uint8Array(bytes));
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  let buffer: AudioBuffer;
  try {
    buffer = await context.decodeAudioData(bytes);
  } catch {
    signal.throwIfAborted();
    return { state: noAudio ? "silent" : "unreadable" };
  }
  signal.throwIfAborted();
  const sample = (ms: number): number => Math.min(buffer.length, Math.round(ms * SAMPLE_RATE / 1_000));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const lufs = await measureLoudness(channels, sample(source.trim_start_ms ?? 0),
    source.trim_end_ms === null ? buffer.length : sample(source.trim_end_ms), signal);
  return lufs === null ? { state: "silent" } : { state: "ok", lufs: Math.min(LUFS_MAX, Math.round(lufs * 10) / 10) };
}

async function load(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal, credentials: "same-origin" });
  if (!response.ok) throw new Error("media_not_loaded");
  return await response.blob();
}

/** Length from the metadata of the video, `null` if the file does not tell it or the browser cannot read it. */
function readLength(blob: Blob, signal: AbortSignal): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(blob);
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
    const abort = (): void => { done(); reject(new Error("aborted")); };
    // Silence of the browser says nothing about the file.
    const timer = setTimeout(() => { done(); reject(new Error("media_not_loaded")); }, METADATA_WAIT_MS);
    signal.addEventListener("abort", abort);
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const seconds = video.duration;
      done();
      resolve(Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1_000) : null);
    };
    video.onerror = () => { done(); resolve(null); };
    video.src = url;
  });
}
