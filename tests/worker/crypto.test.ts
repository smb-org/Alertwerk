import { describe, expect, it } from "vitest";
import { constantTimeEqual, hmacHex } from "../../src/crypto";

describe("crypto helpers", () => {
  it("compares equal and unequal secrets without requiring equal input lengths", async () => {
    await expect(constantTimeEqual("stage-token", "stage-token")).resolves.toBe(true);
    await expect(constantTimeEqual("stage-token", "other-token")).resolves.toBe(false);
    await expect(constantTimeEqual("stage-token", "x")).resolves.toBe(false);
  });

  it("computes an HMAC-SHA256 hex digest", async () => {
    await expect(hmacHex("key", "The quick brown fox jumps over the lazy dog"))
      .resolves.toBe("f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
  });
});
