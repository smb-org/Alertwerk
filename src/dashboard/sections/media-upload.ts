// Eine Datei an den Server schicken: für neue Medien und für das Ersetzen einer fehlenden Datei.

export const acceptedTypes = "image/png,image/jpeg,image/webp,image/gif,video/webm,video/mp4,audio/mpeg,audio/ogg,audio/wav,audio/x-wav";

/** Was der Server zu einer angenommenen Datei nennt, soweit das Dashboard es danach braucht. */
export interface UploadedMedia {
  id: number;
  kind: string;
  url: string;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
}

/**
 * `POST` mit Fortschritt; im Fehlerfall ist die Meldung der Fehlercode des Servers. `null`, wenn der Upload gelang, die
 * Antwort das Medium aber nicht nennt.
 */
export async function sendUpload(url: string, file: File, duration: number, onProgress: (value: number) => void = () => {},
  headers: Record<string, string> = {}): Promise<UploadedMedia | null> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", file.type);
    xhr.setRequestHeader("x-aw-name", encodeURIComponent(file.name));
    if (duration) xhr.setRequestHeader("x-aw-duration-ms", String(Math.min(60_000, duration)));
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total * 100);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(uploadedMedia(xhr.responseText));
        return;
      }
      try { reject(new Error(JSON.parse(xhr.responseText).error ?? "upload_failed")); }
      catch { reject(new Error("upload_failed")); }
    };
    xhr.onerror = () => reject(new Error("upload_failed"));
    xhr.send(file);
  });
}

function uploadedMedia(text: string): UploadedMedia | null {
  try {
    const media = JSON.parse(text) as Partial<UploadedMedia> | null;
    return media && typeof media.id === "number" && typeof media.url === "string" && typeof media.kind === "string"
      ? { id: media.id, kind: media.kind, url: media.url, trim_start_ms: media.trim_start_ms ?? null,
        trim_end_ms: media.trim_end_ms ?? null } : null;
  } catch {
    return null;
  }
}

export function readDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const media = document.createElement(file.type.startsWith("video/") ? "video" : "audio");
    const url = URL.createObjectURL(file);
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(media.duration) ? Math.round(media.duration * 1000) : 0);
    };
    media.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    media.src = url;
  });
}
