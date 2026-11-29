import { describe, expect, it } from "vitest";
import { obsAuthentication, obsSceneMessage } from "../../../src/actions/obs_scene";

describe("OBS scene action", () => {
  it("creates the overlay message without moving local OBS credentials to the server", () => {
    expect(obsSceneMessage("fx-a", { type: "obs_scene", scene: "Starting", return_scene: "Chat",
      return_after_ms: 5_000 })).toEqual({ t: "obs", id: "fx-a", scene: "Starting", return_scene: "Chat", after_ms: 5_000 });
  });

  it("computes the OBS websocket v5 challenge response", async () => {
    const password = "fixture-password";
    const salt = "fixture-salt";
    const challenge = "fixture-challenge";
    const digest = async (value: string) => {
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
      return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
    };
    const secret = await digest(password + salt);
    await expect(obsAuthentication(password, salt, challenge)).resolves.toBe(await digest(secret + challenge));
  });
});
