import { describe, expect, it } from "vitest";
import { isCounterName, resolveCounterDelta } from "../../../src/actions/counter";

describe("counter action", () => {
  it("resolves event amounts only for numeric amount placeholders", () => {
    expect(resolveCounterDelta("{amount}", 12)).toBe(12);
    expect(resolveCounterDelta("{amount}", null)).toBeNull();
    expect(resolveCounterDelta(-3, 99)).toBe(-3);
  });

  it("supports signed deltas, bounds overflow inputs, and validates counter names", () => {
    expect(resolveCounterDelta(-3, 99)).toBe(-3);
    expect(resolveCounterDelta(1_000_001, 0)).toBeNull();
    expect(resolveCounterDelta("{amount}", 1_000_001)).toBeNull();
    expect(isCounterName("weekly_subs")).toBe(true);
    expect(isCounterName("invalid name")).toBe(false);
  });
});
