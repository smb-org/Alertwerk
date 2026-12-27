import { MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT } from "./shared/media-limits";

export { MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT };
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
/** From this age on, what an upload left behind may be deleted, and its reservation does not count any more. */
export const MEDIA_RESERVATION_TTL_MS = 60 * 60 * 1_000;
/**
 * How long an upload may take from its reservation to its commit. Far below `MEDIA_RESERVATION_TTL_MS`, so that no file is
 * deleted while its upload can still be saved, not even with a late put or a clock that differs.
 */
export const MEDIA_UPLOAD_MAX_MS = 30 * 60 * 1_000;
export const ALLOWED_MEDIA_TYPES = [
  "image/png", "image/jpeg", "image/webp", "image/gif",
  "video/webm", "video/mp4", "audio/mpeg", "audio/ogg", "audio/wav"
] as const;

export interface StoredUpload {
  key: string;
  kind: "image" | "video" | "audio";
  mime: string;
  bytes: number;
  durationMs: number | null;
  name: string;
}

export type UploadResult = { ok: true; media: StoredUpload } | { ok: false; status: number; error: string };

export function exceedsChannelMediaQuota(count: number, currentBytes: number, incomingBytes: number): boolean {
  return count >= MAX_CHANNEL_MEDIA_COUNT || currentBytes + incomingBytes > MAX_CHANNEL_MEDIA_BYTES;
}

export function mediaKindsForValidation(rows: readonly { id: number; kind: string; pending_deletion?: number }[]): Map<number, string> {
  return new Map(rows.filter((row) => row.pending_deletion !== 1).map((row) => [row.id, row.kind]));
}

export async function deleteMediaObject(key: string,
  bucket: { delete(key: string): Promise<unknown> }, removeMetadata: () => void,
  markPending: () => void = () => undefined, restorePending: () => void = () => undefined): Promise<void> {
  markPending();
  try { await bucket.delete(key); }
  catch (error) { restorePending(); throw error; }
  removeMetadata();
}

/** The key of an uploaded file; `reservationId` is what reserved its quota. */
export function mediaUploadKey(channelId: string, reservationId: string): string {
  return `c/${channelId}/media/${reservationId}`;
}

export interface UploadSteps {
  /** Reserves the quota under the id that ends the key; false if there is not enough. Called at most once. */
  reserve(reservationId: string, bytes: number, now: number): boolean;
  /** Called right before the put. From here on there may be a file, whatever the result says. */
  putStarted(): void;
}

/**
 * Checks an upload and stores its file. It never deletes anything: after `putStarted` the caller has to save the file or
 * to give it up. Reading and storing together end after `MEDIA_UPLOAD_MAX_MS`, R2 may then still finish the put.
 */
export async function storeMediaUpload(request: Request, env: Env, channelId: string, steps: UploadSteps): Promise<UploadResult> {
  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader === null) return { ok: false, status: 411, error: "length_required" };
  if (!/^\d+$/u.test(lengthHeader)) return { ok: false, status: 400, error: "invalid_content_length" };
  const bytes = Number(lengthHeader);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return { ok: false, status: 400, error: "invalid_content_length" };
  if (bytes > MAX_MEDIA_BYTES) return { ok: false, status: 413, error: "upload_too_large" };
  const contentType = (request.headers.get("content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
  const mime = contentType === "audio/x-wav" ? "audio/wav" : contentType;
  if (!(ALLOWED_MEDIA_TYPES as readonly string[]).includes(mime)) {
    return { ok: false, status: 415, error: "unsupported_media_type" };
  }
  const kind = mediaKind(mime);
  if (!request.body) return { ok: false, status: 400, error: "empty_upload" };
  const name = safeUploadName(request.headers.get("x-aw-name"));
  if (!name) return { ok: false, status: 400, error: "invalid_media_name" };
  const durationHeader = request.headers.get("x-aw-duration-ms");
  const parsedDuration = durationHeader === null ? Number.NaN : Number(durationHeader);
  const durationMs = Number.isFinite(parsedDuration) && parsedDuration >= 0
    ? Math.min(60_000, Math.round(parsedDuration))
    : null;
  const reservationId = crypto.randomUUID();
  if (!steps.reserve(reservationId, bytes, Date.now())) return { ok: false, status: 413, error: "media_limit" };
  const upload = { key: mediaUploadKey(channelId, reservationId), kind, mime, bytes, durationMs, name };
  const reader = request.body.getReader();
  const timedOut: UploadResult = { ok: false, status: 408, error: "upload_timeout" };
  let isExpired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<UploadResult>((resolve) => {
    timer = setTimeout(() => {
      isExpired = true;
      resolve(timedOut);
      reader.cancel("upload_timeout").catch(() => undefined);
    }, MEDIA_UPLOAD_MAX_MS);
  });
  const begin = (): boolean => {
    if (isExpired) return false;
    steps.putStarted();
    return true;
  };
  try { return await Promise.race([receiveUpload(reader, env, upload, begin).then((result) => result ?? timedOut), timeout]); }
  finally { clearTimeout(timer); }
}

/** Reads the file and puts it into R2, unless `begin` refuses because the time is over; null then. */
async function receiveUpload(reader: ReadableStreamDefaultReader<Uint8Array>, env: Env, upload: StoredUpload,
  begin: () => boolean): Promise<UploadResult | null> {
  const { key, mime, bytes } = upload;
  const prefix = new Uint8Array(16);
  let prefixLength = 0;
  const initialChunks: Uint8Array[] = [];
  try {
    while (prefixLength < magicPrefixLength(mime)) {
      const next = await reader.read();
      if (next.done) break;
      initialChunks.push(next.value);
      const take = Math.min(prefix.byteLength - prefixLength, next.value.byteLength);
      if (take > 0) {
        prefix.set(next.value.subarray(0, take), prefixLength);
        prefixLength += take;
      }
    }
  } catch {
    return { ok: false, status: 400, error: "upload_stream_failed" };
  }
  if (!hasExpectedMagic(mime, prefix.subarray(0, prefixLength))) {
    await reader.cancel("media_signature_mismatch");
    return { ok: false, status: 400, error: "media_signature_mismatch" };
  }
  let initialIndex = 0;
  const replayedBody = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (initialIndex < initialChunks.length) {
        controller.enqueue(initialChunks[initialIndex++]!);
        return;
      }
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) { return reader.cancel(reason); }
  });
  let count = 0;
  let lengthMismatch = false;
  const checked = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      count += chunk.byteLength;
      if (count > bytes) { lengthMismatch = true; throw new Error("upload_length_mismatch"); }
      controller.enqueue(chunk);
    },
    flush() {
      if (count !== bytes) { lengthMismatch = true; throw new Error("upload_length_mismatch"); }
    }
  });
  if (!begin()) return null;
  try {
    await env.MEDIA.put(key, replayedBody.pipeThrough(checked).pipeThrough(new FixedLengthStream(bytes)), {
      httpMetadata: { contentType: mime }
    });
  } catch {
    return lengthMismatch
      ? { ok: false, status: 400, error: "upload_length_mismatch" }
      : { ok: false, status: 502, error: "media_storage_failed" };
  }
  return { ok: true, media: upload };
}

export function mediaKind(mime: string): StoredUpload["kind"] {
  return mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : "audio";
}

function safeUploadName(value: string | null): string {
  if (!value) return "";
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { return ""; }
  return Array.from(decoded.replace(/[\\/]/gu, "")).filter((character) => {
    const code = character.codePointAt(0)!;
    return code > 31 && code !== 127;
  }).join("").trim().slice(0, 120);
}

function magicPrefixLength(mime: string): number {
  if (mime === "image/png" || mime === "video/mp4") return 8;
  if (mime === "image/webp" || mime === "audio/wav") return 12;
  if (mime === "image/gif") return 6;
  if (mime === "image/jpeg" || mime === "audio/mpeg") return 3;
  return 4;
}

function hasExpectedMagic(mime: string, bytes: Uint8Array): boolean {
  const ascii = (start: number, value: string): boolean => [...value].every((character, index) =>
    bytes[start + index] === character.charCodeAt(0));
  switch (mime) {
    case "image/png": return bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
      .every((byte, index) => bytes[index] === byte);
    case "image/jpeg": return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/webp": return bytes.length >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP");
    case "image/gif": return bytes.length >= 6 && (ascii(0, "GIF87a") || ascii(0, "GIF89a"));
    case "video/webm": return bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 &&
      bytes[2] === 0xdf && bytes[3] === 0xa3;
    case "video/mp4": return bytes.length >= 8 && ascii(4, "ftyp");
    case "audio/mpeg": return bytes.length >= 3 && (ascii(0, "ID3") ||
      (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0));
    case "audio/ogg": return bytes.length >= 4 && ascii(0, "OggS");
    case "audio/wav": return bytes.length >= 12 && ascii(0, "RIFF") && ascii(8, "WAVE");
    default: return false;
  }
}

export async function serveMedia(request: Request, env: Env, key: string): Promise<Response> {
  const rangeHeader = request.headers.get("range");
  const requestedRange = rangeHeader ? parseRequestedRange(rangeHeader) : null;
  if (rangeHeader && !requestedRange) {
    const metadata = await env.MEDIA.head(key);
    if (metadata) return rangeNotSatisfiable(metadata.size);
  }
  let object: Awaited<ReturnType<R2Bucket["get"]>>;
  try {
    object = await env.MEDIA.get(key, requestedRange ? { range: requestedRange } : undefined);
  } catch (error) {
    if (rangeHeader && isUnsatisfiableRangeError(error)) {
      const metadata = await env.MEDIA.head(key);
      if (metadata) return rangeNotSatisfiable(metadata.size);
    }
    throw error;
  }
  if (object && "body" in object) {
    const range = rangeHeader ? parseByteRange(rangeHeader, object.size) : null;
    if (rangeHeader && !range) return rangeNotSatisfiable(object.size);
    const responseHeaders = mediaHeaders(object.httpMetadata?.contentType ?? mimeFromKey(key),
      String(range ? range.end - range.start + 1 : object.size));
    responseHeaders.set("ETag", object.httpEtag);
    responseHeaders.set("Last-Modified", object.uploaded.toUTCString());
    if (range) responseHeaders.set("Content-Range", `bytes ${range.start}-${range.end}/${object.size}`);
    return new Response(object.body, { status: range ? 206 : 200, headers: responseHeaders });
  }
  if (rangeHeader) {
    const metadata = await env.MEDIA.head(key);
    if (metadata) return rangeNotSatisfiable(metadata.size);
  }
  if (!object) {
    if (!key.startsWith("default/")) return mediaError(404);
    const assetUrl = new URL(key.split("/").map(encodeURIComponent).join("/"), "https://alertwerk-assets.invalid/");
    const asset = await env.ASSETS.fetch(new Request(assetUrl, { redirect: "manual" }));
    // A redirect is as good as missing; no failure of ASSETS may become a cached answer or a range of its body.
    if (!asset.ok) return mediaError(asset.status >= 400 ? asset.status : 404);
    const responseHeaders = mediaHeaders(asset.headers.get("content-type") ?? mimeFromKey(key), asset.headers.get("content-length"));
    for (const header of ["etag", "last-modified"]) {
      const value = asset.headers.get(header);
      if (value) responseHeaders.set(header, value);
    }
    if (rangeHeader) {
      const bytes = new Uint8Array(await asset.arrayBuffer());
      const range = parseByteRange(rangeHeader, bytes.byteLength);
      if (!range) return rangeNotSatisfiable(bytes.byteLength);
      const part = bytes.slice(range.start, range.end + 1);
      responseHeaders.set("Content-Length", String(part.byteLength));
      responseHeaders.set("Content-Range", `bytes ${range.start}-${range.end}/${bytes.byteLength}`);
      return new Response(part, { status: 206, headers: responseHeaders });
    }
    return new Response(asset.body, { status: asset.status, headers: responseHeaders });
  }
  return mediaError(404);
}

function isUnsatisfiableRangeError(error: unknown): boolean {
  if (error instanceof Error && /range.{0,32}not satisfiable/iu.test(error.message)) return true;
  if (!error || typeof error !== "object") return false;
  const detail = error as { status?: unknown; code?: unknown; message?: unknown };
  return detail.status === 416 || detail.code === 10039 ||
    (typeof detail.message === "string" && /range.{0,32}not satisfiable/iu.test(detail.message));
}

function parseRequestedRange(value: string): { offset: number; length?: number } | { suffix: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return Number.isSafeInteger(suffix) && suffix > 0 ? { suffix } : null;
  }
  const offset = Number(match[1]);
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  if (!match[2]) return { offset };
  const end = Number(match[2]);
  return Number.isSafeInteger(end) && end >= offset ? { offset, length: end - offset + 1 } : null;
}

function rangeNotSatisfiable(size: number): Response {
  return mediaError(416, { "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}` });
}

/** A failure must not be remembered: the file may be there at the next request for the same URL. */
function mediaError(status: number, extra: Record<string, string> = {}): Response {
  const headers = mediaSecurityHeaders();
  headers.set("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return new Response(null, { status, headers });
}

function parseByteRange(value: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value.trim());
  if (!match || size <= 0 || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start < 0 || requestedEnd < start ||
      start >= size) return null;
  return { start, end: Math.min(requestedEnd, size - 1) };
}

function mediaHeaders(contentType: string, contentLength: string | null): Headers {
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": privateMediaCache(),
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox"
  });
  if (contentLength !== null) headers.set("Content-Length", contentLength);
  return headers;
}

function mediaSecurityHeaders(): Headers {
  return new Headers({
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff"
  });
}

function privateMediaCache(): string {
  const maxAge = 60 * 60 * 24 * 7;
  return `private, max-age=${maxAge}`;
}

function mimeFromKey(key: string): string {
  const extension = key.toLowerCase().split(".").pop();
  switch (extension) {
    case "png": return "image/png";
    case "jpg": case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "gif": return "image/gif";
    case "webm": return "video/webm";
    case "mp4": return "video/mp4";
    case "mp3": return "audio/mpeg";
    case "ogg": return "audio/ogg";
    case "wav": return "audio/wav";
    default: return "application/octet-stream";
  }
}
