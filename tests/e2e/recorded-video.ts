import type { Page, Route } from "@playwright/test";

/**
 * Nimmt im Browser ein kurzes WebM auf (ohne `lengthMs` 1,5 s, 160 × 90, Farbverlauf), damit keine Mediendatei im Repo
 * liegt. Die Seite muss schon geladen sein; `durationMs` ist die echte Länge der Aufnahme.
 */
export async function recordWebm(page: Page, lengthMs = 1_500): Promise<{ body: Buffer; durationMs: number }> {
  const recorded = await page.evaluate(async (length) => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const context = canvas.getContext("2d")!;
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm;codecs=vp8" });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const stopped = new Promise((done) => { recorder.onstop = done; });
    recorder.start();
    const startedAt = performance.now();
    while (performance.now() - startedAt < length) {
      context.fillStyle = `hsl(${String(Math.round(performance.now() / 5) % 360)} 80% 50%)`;
      context.fillRect(0, 0, 160, 90);
      await new Promise((done) => requestAnimationFrame(done));
    }
    recorder.stop();
    await stopped;
    const blob = new Blob(chunks, { type: "video/webm" });
    const video = document.createElement("video");
    video.src = URL.createObjectURL(blob);
    await new Promise((done) => { video.onloadedmetadata = done; });
    // MediaRecorder schreibt keine Länge; erst der Sprung ans Ende verrät sie.
    video.currentTime = 1e5;
    await new Promise((done) => { video.onseeked = done; });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { base64: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")),
      durationMs: Math.round(video.currentTime * 1000) };
  }, lengthMs);
  return { body: Buffer.from(recorded.base64, "base64"), durationMs: recorded.durationMs };
}

/**
 * Beantwortet Medienanfragen wie ein Server mit Range-Unterstützung (206). `firstBytes` kürzt die erste Antwort, damit
 * der Browser für den Sprung an den Start nachladen muss; `later` entscheidet, wann diese späteren Teile kommen.
 */
export function rangeMedia(body: Buffer, options: { firstBytes?: number; later?: () => Promise<void> } = {}) {
  return async (route: Route): Promise<void> => {
    const range = /bytes=(\d+)-(\d*)/u.exec(route.request().headers().range ?? "");
    const from = range ? Number(range[1]) : 0;
    let to = range?.[2] ? Number(range[2]) : body.length - 1;
    if (from === 0 && options.firstBytes) to = Math.min(to, options.firstBytes - 1);
    if (from > 0 && options.later) await options.later();
    await route.fulfill({ status: 206, contentType: "video/webm", body: body.subarray(from, to + 1),
      headers: { "accept-ranges": "bytes", "content-range": `bytes ${String(from)}-${String(to)}/${String(body.length)}` } })
      .catch(() => undefined);
  };
}

/** Leiser Ton (440 Hz) als WAV, damit auch keine Audiodatei im Repo liegt. */
export function toneWav(durationMs: number): Buffer {
  const rate = 8000;
  const samples = Math.round(rate * durationMs / 1000);
  const wav = Buffer.alloc(44 + samples);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  for (let index = 0; index < samples; index++) wav[44 + index] = 128 + Math.round(20 * Math.sin(2 * Math.PI * 440 * index / rate));
  return wav;
}
