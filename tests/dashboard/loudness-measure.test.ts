import { describe, expect, it } from "vitest";
import { measureLoudness, SAMPLE_RATE } from "../../src/dashboard/loudness/measure";

/** Stretches of a sine: seconds and level in dBFS, `null` for silence. */
function tone(parts: ReadonlyArray<readonly [number, number | null]>, frequency = 1_000): Float32Array {
  const samples = new Float32Array(parts.reduce((sum, [seconds]) => sum + Math.round(seconds * SAMPLE_RATE), 0));
  let at = 0;
  for (const [seconds, level] of parts) {
    const amplitude = level === null ? 0 : 10 ** (level / 20);
    for (let i = 0; i < Math.round(seconds * SAMPLE_RATE); i++, at++) {
      samples[at] = amplitude * Math.sin(2 * Math.PI * frequency * at / SAMPLE_RATE);
    }
  }
  return samples;
}

const measure = (channels: Float32Array[]) => measureLoudness(channels, 0, channels[0]!.length);
const stereo = (parts: ReadonlyArray<readonly [number, number | null]>) => {
  const samples = tone(parts);
  return measure([samples, samples]);
};

/** The norm allows ±0.1. */
function expectLufs(actual: number | null, expected: number): void {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual! - expected)).toBeLessThanOrEqual(0.1);
}

describe("measureLoudness", () => {
  it("997 Hz der ITU mit 0 dBFS in einem von zwei Kanälen ergibt -3,01 LUFS", async () => {
    const samples = tone([[20, 0]], 997);
    expectLufs(await measure([samples, new Float32Array(samples.length)]), -3.01);
  });

  it.each([
    ["1", [[20, -23]], -23],
    ["2", [[20, -33]], -33],
    ["3", [[10, -36], [60, -23], [10, -36]], -23],
    ["4", [[10, -72], [10, -36], [60, -23], [10, -36], [10, -72]], -23],
    ["5", [[20, -26], [20.1, -20], [20, -26]], -23]
  ] as const)("Prüfton %s aus EBU Tech 3341", async (_name, parts, expected) => {
    expectLufs(await stereo(parts), expected);
  });

  it("Prüfton 6 aus EBU Tech 3341: fünf Kanäle, die hinteren stärker gewichtet", async () => {
    expectLufs(await measure([-28, -28, -24, -30, -30].map((level) => tone([[20, level]]))), -23);
  });

  it("zählt bei sechs Kanälen den Basskanal nicht", async () => {
    const five = [-28, -28, -24, -30, -30].map((level) => tone([[5, level]]));
    const six = [five[0]!, five[1]!, five[2]!, tone([[5, 0]]), five[3]!, five[4]!];
    expect(await measure(six)).toBeCloseTo((await measure(five))!, 6);
  });

  it("zählt Mono doppelt, weil der Browser es auf beiden Lautsprechern spielt", async () => {
    expectLufs(await measure([tone([[20, -23]])]), -23);
  });

  it.each([0.1, 0.4, 1])("misst %s s", async (seconds) => {
    expectLufs(await stereo([[seconds, -23]]), -23);
  });

  it("gibt für Stille, zu Leises und einen leeren Ausschnitt nichts", async () => {
    expect(await stereo([[2, null]])).toBeNull();
    expect(await stereo([[2, -75]])).toBeNull();
    expect(await stereo([[0.1, null]])).toBeNull();
    expect(await measureLoudness([new Float32Array(10)], 10, 10)).toBeNull();
  });

  it("misst nur den Ausschnitt", async () => {
    const samples = tone([[5, -10], [5, -30]]);
    const half = 5 * SAMPLE_RATE;
    expectLufs(await measureLoudness([samples, samples], 0, half), -10);
    expectLufs(await measureLoudness([samples, samples], half, samples.length), -30);
  });

  it("gibt beim Abbrechen auf", async () => {
    const controller = new AbortController();
    const samples = tone([[10, -23]]);
    const running = measureLoudness([samples], 0, samples.length, controller.signal);
    controller.abort();
    await expect(running).rejects.toThrow();
  });
});
