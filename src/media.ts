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
    if (!key.startsWith("default/")) return new Response(null, { status: 404, headers: mediaSecurityHeaders() });
    const assetUrl = new URL(key.split("/").map(encodeURIComponent).join("/"), "https://alertwerk-assets.invalid/");
    const asset = await env.ASSETS.fetch(new Request(assetUrl, { redirect: "manual" }));
    if (asset.status === 404 || asset.type === "opaqueredirect") {
      return new Response(null, { status: 404, headers: mediaSecurityHeaders() });
    }
    const responseHeaders = mediaHeaders(asset.headers.get("content-type") ?? mimeFromKey(key), asset.headers.get("content-length"));
    for (const header of ["etag", "last-modified"]) {
      const value = asset.headers.get(header);
      if (value) responseHeaders.set(header, value);
    }
    if (rangeHeader) {
      const bytes = new Uint8Array(await asset.arrayBuffer());
      const range = parseByteRange(rangeHeader, bytes.byteLength);
      if (!range) return new Response(null, {
        status: 416,
        headers: {
          ...Object.fromEntries(mediaSecurityHeaders()), "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${bytes.byteLength}`, "Cache-Control": privateMediaCache()
        }
      });
      const part = bytes.slice(range.start, range.end + 1);
      responseHeaders.set("Content-Length", String(part.byteLength));
      responseHeaders.set("Content-Range", `bytes ${range.start}-${range.end}/${bytes.byteLength}`);
      return new Response(part, { status: 206, headers: responseHeaders });
    }
    return new Response(asset.body, { status: asset.status, headers: responseHeaders });
  }
  return new Response(null, { status: 404, headers: mediaSecurityHeaders() });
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
  return new Response(null, {
    status: 416,
    headers: {
      ...Object.fromEntries(mediaSecurityHeaders()),
      "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}`, "Cache-Control": privateMediaCache()
    }
  });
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
    "Cache-Control": privateMediaCache(),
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
