/**
 * `decodeAudioData` answers a video without sound and an unreadable track with the same error. This reads the structure of
 * an MP4 or WebM file and says whether it **surely** has no audio track. Cut off or built otherwise than expected: not sure.
 */
export function surelyWithoutAudio(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3 ? silentWebm(bytes) : silentMp4(bytes);
}

interface Part<T> { type: T; from: number; to: number }

const ascii = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));

/** The boxes between `from` and `to`, or `null` if they do not fill it exactly. */
function boxes(bytes: Uint8Array, from: number, to: number): Part<string>[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: Part<string>[] = [];
  let at = from;
  while (at < to) {
    if (at + 8 > to) return null;
    let size = view.getUint32(at);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) return null;
      size = Number(view.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) return null;
    found.push({ type: ascii(bytes, at + 4), from: at + head, to: at + size });
    at += size;
  }
  return found;
}

function silentMp4(bytes: Uint8Array): boolean {
  if (ascii(bytes, 4) !== "ftyp") return false;
  const moov = boxes(bytes, 0, bytes.length)?.find((box) => box.type === "moov");
  const tracks = moov && boxes(bytes, moov.from, moov.to)?.filter((box) => box.type === "trak");
  if (!tracks || tracks.length === 0) return false;
  return tracks.every((track) => {
    const media = boxes(bytes, track.from, track.to)?.find((box) => box.type === "mdia");
    const handler = media && boxes(bytes, media.from, media.to)?.find((box) => box.type === "hdlr");
    // Version and flags, a reserved word, then the kind of the track.
    return !!handler && handler.from + 12 <= handler.to && ascii(bytes, handler.from + 8) !== "soun";
  });
}

const SEGMENT = 0x1853_8067;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const AUDIO = 2;

/** A variable integer of EBML at `at`; `keepMarker` for ids. `value` is `null` for the size „unknown“. */
function vint(bytes: Uint8Array, at: number, keepMarker: boolean): { value: number | null; next: number } | null {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  const width = Math.clz32(first) - 23;
  if (at + width > bytes.length) return null;
  let value = keepMarker ? first : first & (0xff >> width);
  let allOnes = !keepMarker && value === 0xff >> width;
  for (let i = 1; i < width; i++) {
    value = value * 256 + bytes[at + i]!;
    allOnes &&= bytes[at + i] === 0xff;
  }
  return { value: allOnes ? null : value, next: at + width };
}

/** The element at `at`; `to` is `null` if its size is unknown. */
function element(bytes: Uint8Array, at: number): { type: number; from: number; to: number | null } | null {
  const id = vint(bytes, at, true);
  const size = id && vint(bytes, id.next, false);
  if (!id || id.value === null || !size) return null;
  return { type: id.value, from: size.next, to: size.value === null ? null : size.next + size.value };
}

/** The elements between `from` and `to`, or `null` if they do not fill it exactly. */
function elements(bytes: Uint8Array, from: number, to: number): Part<number>[] | null {
  const found: Part<number>[] = [];
  let at = from;
  while (at < to) {
    const next = element(bytes, at);
    if (!next || next.to === null || next.to > to) return null;
    found.push({ type: next.type, from: next.from, to: next.to });
    at = next.to;
  }
  return found;
}

function silentWebm(bytes: Uint8Array): boolean {
  const head = element(bytes, 0);
  const segment = head && head.to !== null ? element(bytes, head.to) : null;
  if (!segment || segment.type !== SEGMENT) return false;
  // A browser recording leaves the size of the segment open; a named one must be there in full.
  const end = segment.to ?? bytes.length;
  if (end > bytes.length) return false;
  let at = segment.from;
  while (at < end) {
    const child = element(bytes, at);
    if (!child || child.to === null || child.to > end) return false;
    if (child.type === TRACKS) {
      const entries = elements(bytes, child.from, child.to)?.filter((entry) => entry.type === TRACK_ENTRY);
      if (!entries || entries.length === 0) return false;
      return entries.every((entry) => {
        const type = elements(bytes, entry.from, entry.to)?.find((field) => field.type === TRACK_TYPE);
        return !!type && type.to - type.from === 1 && bytes[type.from] !== AUDIO;
      });
    }
    at = child.to;
  }
  return false;
}
