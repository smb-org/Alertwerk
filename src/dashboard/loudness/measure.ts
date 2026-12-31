/**
 * Integrated loudness after ITU-R BS.1770-5 for samples at 48 kHz (the decoder resamples to that rate, so the filter
 * coefficients the norm names are enough). Pure but for the pauses that keep the page usable.
 */
export const SAMPLE_RATE = 48_000;

/** 100 ms; a block is four of them, so blocks of 400 ms overlap by 75 %. */
const HOP = 4_800;
const HOPS_PER_BLOCK = 4;
const ABSOLUTE_GATE = -70;
const RELATIVE_GATE = 10;
/** Two seconds of one channel between two pauses, a few milliseconds of work. */
const CHUNK = 96_000;

// K weighting, the two biquads of the norm: the high shelf, then the high pass. The separators keep every digit.
const SHELF = { b0: 1.53512_48595_8697, b1: -2.69169_61894_0638, b2: 1.19839_28108_5285,
  a1: -1.69065_92931_8241, a2: 0.73248_07742_1585 } as const;
const PASS = { b0: 1, b1: -2, b2: 1, a1: -1.99004_74548_3398, a2: 0.99007_22503_6621 } as const;

/** Surround of the rear channels. */
const REAR = 1.41;

/**
 * Weight of each channel. Mono counts twice: the browser plays it on both speakers. With six channels the bass channel
 * does not count.
 */
function weights(channels: number): number[] {
  if (channels === 1) return [2];
  if (channels === 4) return [1, 1, REAR, REAR];
  if (channels === 5) return [1, 1, 1, REAR, REAR];
  if (channels === 6) return [1, 1, 1, 0, REAR, REAR];
  return Array.from({ length: channels }, () => 1);
}

const loudnessOf = (power: number): number => power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity;
const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Gives the page a turn. A message, not a timer: timers of a hidden tab fire only once a second. */
function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(null);
  });
}

/**
 * Loudness in LUFS of the samples `from` up to `to`, or `null` if that stretch is silent (at or below -70 LUFS). A stretch
 * shorter than a block is one block over its whole length; unfinished blocks at the end do not count.
 */
export async function measureLoudness(channels: readonly Float32Array[], from: number, to: number,
  signal?: AbortSignal): Promise<number | null> {
  const length = to - from;
  if (length <= 0) return null;
  const gains = weights(channels.length);
  const hops = Math.floor(length / HOP);
  const energy = new Float64Array(hops);
  let whole = 0;
  for (const [index, samples] of channels.entries()) {
    const gain = gains[index]!;
    if (gain === 0) continue;
    let s1 = 0, s2 = 0, p1 = 0, p2 = 0;
    for (let start = 0; start < length; start += CHUNK) {
      const end = Math.min(length, start + CHUNK);
      for (let i = start; i < end; i++) {
        const x = samples[from + i]!;
        const u = SHELF.b0 * x + s1;
        s1 = SHELF.b1 * x - SHELF.a1 * u + s2;
        s2 = SHELF.b2 * x - SHELF.a2 * u;
        const y = PASS.b0 * u + p1;
        p1 = PASS.b1 * u - PASS.a1 * y + p2;
        p2 = PASS.b2 * u - PASS.a2 * y;
        const power = gain * y * y;
        whole += power;
        const hop = (i / HOP) | 0;
        if (hop < hops) energy[hop]! += power;
      }
      await yieldToPage();
      signal?.throwIfAborted();
    }
  }
  if (hops < HOPS_PER_BLOCK) {
    const value = loudnessOf(whole / length);
    return value > ABSOLUTE_GATE ? value : null;
  }
  const blocks: number[] = [];
  for (let first = 0; first + HOPS_PER_BLOCK <= hops; first++) {
    blocks.push((energy[first]! + energy[first + 1]! + energy[first + 2]! + energy[first + 3]!) / (HOPS_PER_BLOCK * HOP));
  }
  const audible = blocks.filter((power) => loudnessOf(power) > ABSOLUTE_GATE);
  if (audible.length === 0) return null;
  const gate = loudnessOf(mean(audible)) - RELATIVE_GATE;
  return loudnessOf(mean(audible.filter((power) => loudnessOf(power) > gate)));
}
