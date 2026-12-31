import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MediaLoudness } from "../../shared/loudness";
import { cancelLoudness, queueLoudness, useLoudnessProgress } from "./queue";
import { progressText, unmeasuredText } from "./texts";

interface BarMedia {
  id: number;
  kind: string;
  url: string;
  trim_start_ms?: number | null;
  trim_end_ms?: number | null;
  loudness?: MediaLoudness | null;
  file_missing?: boolean;
}

/**
 * Line above the tiles of the library: videos that were never measured, or the running measurement. It keeps its height as
 * long as the channel has a video, so nothing below moves.
 */
export function LibraryBar({ channelId, media }: { channelId: string; media: readonly BarMedia[] }) {
  const queryClient = useQueryClient();
  const progress = useLoudnessProgress(channelId);
  const barRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** The button had the focus: it keeps it, or the line gets it when the button goes. */
  const focused = useRef(false);
  const videos = media.filter((item) => item.kind === "video" && !item.file_missing);
  const unmeasured = videos.filter((item) => !item.loudness && !progress?.ids.has(item.id));
  const action = progress ? "cancel" : unmeasured.length > 0 ? "measure" : null;

  useEffect(() => {
    if (action === null && focused.current) {
      focused.current = false;
      if (document.activeElement === document.body) barRef.current?.focus();
    }
  }, [action]);

  if (videos.length === 0) return null;

  function start(): void {
    queueLoudness(queryClient, unmeasured.map((item) => ({ channelId, mediaId: item.id, url: item.url,
      trim_start_ms: item.trim_start_ms ?? null, trim_end_ms: item.trim_end_ms ?? null })), true);
  }

  return <div ref={barRef} className="mt-loudness-bar" tabIndex={-1} data-loudness-bar>
    <span>{progress ? progressText(progress.current, progress.total)
      : unmeasured.length > 0 ? unmeasuredText(unmeasured.length) : ""}</span>
    {action && <button ref={buttonRef} type="button" className="mt-link"
      onFocus={() => { focused.current = true; }}
      onBlur={(event) => { if (event.relatedTarget) focused.current = false; }}
      onClick={(event) => {
        // The second click of a double click would cancel what the first one started.
        if (event.detail > 1) return;
        if (action === "cancel") cancelLoudness(channelId); else start();
      }}>{action === "cancel" ? "Abbrechen" : "Lautstärke messen"}</button>}
    {/* Only start and end are read out, the end by the message. */}
    <span className="sr-only" role="status">{progress?.byButton ? "Lautstärke wird gemessen." : ""}</span>
  </div>;
}
