import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MediaLoudness } from "../../shared/loudness";
import { cancelLoudness, queueLoudness, useLoudnessProgress } from "./queue";
import { progressText, unmeasuredText } from "./texts";
import { useKeptFocus } from "./use-kept-focus";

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
  const videos = media.filter((item) => item.kind === "video" && !item.file_missing);
  const unmeasured = videos.filter((item) => !item.loudness && !progress?.ids.has(item.id));
  const action = progress ? "cancel" : unmeasured.length > 0 ? "measure" : null;

  // The button had the focus: it keeps it, or the line gets it when the button goes.
  const keep = useKeptFocus(action !== null, () => barRef.current);

  if (videos.length === 0) return null;

  function start(): void {
    queueLoudness(queryClient, unmeasured.map((item) => ({ channelId, mediaId: item.id, url: item.url,
      trim_start_ms: item.trim_start_ms ?? null, trim_end_ms: item.trim_end_ms ?? null })), true);
  }

  return <div ref={barRef} className="mt-loudness-bar" tabIndex={-1} data-loudness-bar>
    <span>{progress ? progressText(progress.current, progress.total)
      : unmeasured.length > 0 ? unmeasuredText(unmeasured.length) : ""}</span>
    {action && <button type="button" className="mt-link" {...keep}
      onClick={(event) => {
        // The second click of a double click would cancel what the first one started.
        if (event.detail > 1) return;
        if (action === "cancel") cancelLoudness(channelId); else start();
      }}>{action === "cancel" ? "Abbrechen" : "Lautstärke messen"}</button>}
    {/* Only start and end are read out, the end by the message. */}
    <span className="sr-only" role="status">{progress?.byButton ? "Lautstärke wird gemessen." : ""}</span>
  </div>;
}
