/** JSON with sorted keys, so two equal contents give the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const entries = Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a < b ? -1 : 1);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

/** Tells whether a content changed. Compared with stored prints, so its result must never change. */
export function contentPrint(value: unknown): string {
  return sha1(canonicalJson(value));
}

/**
 * SHA-1 as hex. It only detects changes and protects nothing. Web Crypto is asynchronous and therefore not usable
 * inside a storage transaction.
 */
function sha1(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x2000_0000));
  view.setUint32(padded.length - 4, bytes.length << 3);
  const rotate = (word: number, by: number): number => word << by | word >>> (32 - by);
  const hash = [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476, 0xc3d2_e1f0] as [number, number, number, number, number];
  const words = new Int32Array(80);
  for (let offset = 0; offset < padded.length; offset += 64) {
    let [a, b, c, d, e] = hash;
    for (let index = 0; index < 80; index += 1) {
      words[index] = index < 16 ? view.getInt32(offset + index * 4)
        : rotate(words[index - 3]! ^ words[index - 8]! ^ words[index - 14]! ^ words[index - 16]!, 1);
      // Plain assignments: arrays here would make a list with 5,000 members take several times as long.
      const mixed = index < 20 ? (b & c | ~b & d) + 0x5a82_7999
        : index < 40 ? (b ^ c ^ d) + 0x6ed9_eba1
          : index < 60 ? (b & c | b & d | c & d) + 0x8f1b_bcdc : (b ^ c ^ d) + 0xca62_c1d6;
      const next = rotate(a, 5) + mixed + e + words[index]! | 0;
      e = d;
      d = c;
      c = rotate(b, 30);
      b = a;
      a = next;
    }
    hash[0] = hash[0] + a | 0;
    hash[1] = hash[1] + b | 0;
    hash[2] = hash[2] + c | 0;
    hash[3] = hash[3] + d | 0;
    hash[4] = hash[4] + e | 0;
  }
  return hash.map((word) => (word >>> 0).toString(16).padStart(8, "0")).join("");
}
