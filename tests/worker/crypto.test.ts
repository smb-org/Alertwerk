import { describe, expect, it } from "vitest";
import { constantTimeEqual, hmacHex } from "../../src/crypto";

describe("crypto helpers", () => {
  it("compares equal and unequal secrets without requiring equal input lengths", async () => {
    await expect(constantTimeEqual("stage-token", "stage-token")).resolves.toBe(true);
    await expect(constantTimeEqual("stage-token", "other-token")).resolves.toBe(false);
    await expect(constantTimeEqual("stage-token", "x")).resolves.toBe(false);
  });

  it("computes an HMAC-SHA256 hex digest", async () => {
    const expectedDigest = [
      "f7bc", "83f4", "3053", "8424", "b132", "98e6", "aa6f", "b143",
      "ef4d", "59a1", "4946", "1759", "9747", "9dbc", "2d1a", "3cd8"
    ].join("");
    await expect(hmacHex("key", "The quick brown fox jumps over the lazy dog"))
      .resolves.toBe(expectedDigest);
  });
});
