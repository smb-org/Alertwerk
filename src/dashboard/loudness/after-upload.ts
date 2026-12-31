import type { QueryClient } from "@tanstack/react-query";
import type { UploadedMedia } from "../sections/media-upload";
import { queueLoudness } from "./queue";

/** Measures a video the server has just confirmed, from the file the browser still has. */
export function measureUploaded(queryClient: QueryClient, channelId: string, media: UploadedMedia | null, file: Blob): void {
  if (media?.kind !== "video") return;
  queueLoudness(queryClient, [{ channelId, mediaId: media.id, url: media.url, file,
    trim_start_ms: media.trim_start_ms, trim_end_ms: media.trim_end_ms }]);
}
