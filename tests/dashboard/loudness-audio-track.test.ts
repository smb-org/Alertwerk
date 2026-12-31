import { describe, expect, it } from "vitest";
import { surelyWithoutAudio } from "../../src/dashboard/loudness/audio-track";

const bytes = (...parts: Array<readonly number[] | string>): number[] =>
  parts.flatMap((part) => typeof part === "string" ? Array.from(part, (char) => char.charCodeAt(0)) : [...part]);
const u32 = (value: number): number[] => [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255];

const box = (type: string, ...content: number[][]): number[] => {
  const body = content.flat();
  return bytes(u32(body.length + 8), type, body);
};
const track = (handler: string) => box("trak", box("mdia", box("hdlr", bytes(u32(0), u32(0), handler, u32(0)))));
const mp4 = (...tracks: string[]): number[] =>
  [...box("ftyp", bytes("isom", u32(0))), ...box("mdat", [1, 2, 3, 4]), ...box("moov", ...tracks.map(track))];

/** An EBML element with a two byte size; `null` leaves the size open, as browsers do when recording. */
const ebml = (id: number[], content: number[], open = false): number[] =>
  [...id, ...(open ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff] : [0x40 | content.length >> 8, content.length & 255]), ...content];
const entry = (type: number) => ebml([0xae], [...ebml([0xd7], [type]), ...ebml([0x83], [type])]);
const webm = (types: number[], open = false): number[] => [
  ...ebml([0x1a, 0x45, 0xdf, 0xa3], ebml([0x42, 0x82], bytes("webm"))),
  ...ebml([0x18, 0x53, 0x80, 0x67], [
    ...ebml([0x15, 0x49, 0xa9, 0x66], [0, 0]),
    ...ebml([0x16, 0x54, 0xae, 0x6b], types.flatMap(entry)),
    ...ebml([0x1f, 0x43, 0xb6, 0x75], [1, 2, 3, 4])
  ], open)
];

const silent = (content: number[]): boolean => surelyWithoutAudio(new Uint8Array(content));
const VIDEO = 1;
const AUDIO = 2;

describe("surelyWithoutAudio", () => {
  it("MP4: nur ohne Tonspur sicher", () => {
    expect(silent(mp4("vide"))).toBe(true);
    expect(silent(mp4("vide", "text"))).toBe(true);
    expect(silent(mp4("vide", "soun"))).toBe(false);
    expect(silent(mp4("soun"))).toBe(false);
  });

  it("WebM: nur ohne Tonspur sicher, auch mit offener Länge", () => {
    for (const open of [false, true]) {
      expect(silent(webm([VIDEO], open))).toBe(true);
      expect(silent(webm([VIDEO, AUDIO], open))).toBe(false);
    }
  });

  it("ist bei unerwartetem Aufbau nie sicher", () => {
    expect(silent(mp4())).toBe(false);
    expect(silent([...box("ftyp", bytes("isom")), ...box("mdat", [1])])).toBe(false);
    expect(silent([...box("ftyp", bytes("isom")), ...box("moov", box("trak", box("mdia")))])).toBe(false);
    expect(silent(webm([]))).toBe(false);
    expect(silent(bytes("irgendetwas anderes als ein Video"))).toBe(false);
    expect(silent([])).toBe(false);
  });

  it.each([["MP4", mp4("vide")], ["WebM", webm([VIDEO])]])("%s: abgeschnitten nie sicher ohne Ton und nie ein Fehler",
    (_name, file) => {
      for (let length = 0; length < file.length; length++) expect(silent(file.slice(0, length)), String(length)).toBe(false);
    });
});
