import { describe, expect, it } from "vitest";
import {
  constantTimeEqual, createOAuthStateCookie, decryptAesGcm, encryptAesGcm, hmacHex, readOAuthStateCookie
} from "../../src/crypto";

const multichannelCrypto = await import("../../src/crypto") as unknown as {
  signLink?: (secret: string, channelId: string, role: "o" | "g" | "s", generation: number) => Promise<string>;
  verifyLink?: (secret: string, token: string, expectedRole?: "o" | "g" | "s") => Promise<{
    channelId: string; role: "o" | "g" | "s"; generation: number
  } | null>;
  signSession?: (secret: string, claims: { uid: string; login: string; epoch: number; exp: number }) => Promise<string>;
  verifySession?: (secret: string, token: string, now?: number) => Promise<{
    uid: string; login: string; epoch: number; exp: number
  } | null>;
  createSessionCookie?: (secret: string, claims: { uid: string; login: string; epoch: number; exp: number },
    now?: number) => Promise<string>;
  readSessionCookie?: (cookieHeader: string | null, secret: string, now?: number) => Promise<{
    uid: string; login: string; epoch: number; exp: number
  } | null>;
};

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

  it("signs a channel and role into a verifiable link token", async () => {
    expect(typeof multichannelCrypto.signLink).toBe("function");
    expect(typeof multichannelCrypto.verifyLink).toBe("function");
    const token = await multichannelCrypto.signLink!("link-secret", "12345", "o", 2);

    await expect(multichannelCrypto.verifyLink!("link-secret", token, "o"))
      .resolves.toEqual({ channelId: "12345", role: "o", generation: 2 });
    await expect(multichannelCrypto.verifyLink!("link-secret", token, "s")).resolves.toBeNull();
    await expect(multichannelCrypto.verifyLink!("other-secret", token)).resolves.toBeNull();
  });

  it("signs expiring sessions and reads them from a secure host cookie", async () => {
    expect(typeof multichannelCrypto.signSession).toBe("function");
    expect(typeof multichannelCrypto.verifySession).toBe("function");
    expect(typeof multichannelCrypto.createSessionCookie).toBe("function");
    expect(typeof multichannelCrypto.readSessionCookie).toBe("function");
    const claims = { uid: "456", login: "caster", epoch: 3, exp: 87_400 };
    const cookie = await multichannelCrypto.createSessionCookie!("session-secret", claims, 1_000);

    expect(cookie).toContain("__Host-aw_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=86400");
    await expect(multichannelCrypto.readSessionCookie!(cookie.split(";")[0]!, "session-secret", 1_000))
      .resolves.toEqual(claims);
    await expect(multichannelCrypto.readSessionCookie!(cookie.split(";")[0]!, "session-secret", 87_400))
      .resolves.toBeNull();
    await expect(multichannelCrypto.createSessionCookie!("session-secret", { ...claims, exp: 2_000 }, 1_000))
      .rejects.toThrow("invalid_session_expiry");
  });

  it("signs and verifies the short-lived OAuth state cookie", async () => {
    const claims = { state: "A".repeat(40), purpose: "login" as const, issuedAt: 1_000, expiresAt: 1_600 };
    const cookie = await createOAuthStateCookie("oauth-state-secret", claims);

    expect(cookie).toContain("__Host-aw_oauth=");
    expect(cookie).toContain("HttpOnly; Secure; SameSite=Lax");
    await expect(readOAuthStateCookie(cookie.split(";")[0]!, "oauth-state-secret", 1_100)).resolves.toEqual(claims);
    await expect(readOAuthStateCookie(cookie.split(";")[0]!, "wrong-secret", 1_100)).resolves.toBeNull();
    await expect(readOAuthStateCookie(cookie.split(";")[0]!, "oauth-state-secret", 1_600)).resolves.toBeNull();
  });

  it("binds encrypted values to their channel and key name with AES-GCM additional data", async () => {
    const key = new Uint8Array(32).fill(7);
    const envelope = await encryptAesGcm(key, "private-value", "12345|topfi_secret");

    await expect(decryptAesGcm(key, envelope, "12345|topfi_secret")).resolves.toBe("private-value");
    await expect(decryptAesGcm(key, envelope, "67890|topfi_secret")).rejects.toThrow();
    await expect(decryptAesGcm(key, envelope, "12345|other_key")).rejects.toThrow();
  });
});
