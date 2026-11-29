import type { RuleAction } from "../shared/types";

export async function obsAuthentication(password: string, salt: string, challenge: string): Promise<string> {
  const firstDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password + salt)));
  let firstBinary = "";
  for (const byte of firstDigest) firstBinary += String.fromCharCode(byte);
  const secret = btoa(firstBinary);
  const secondDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret + challenge)));
  let secondBinary = "";
  for (const byte of secondDigest) secondBinary += String.fromCharCode(byte);
  return btoa(secondBinary);
}

export function obsSceneMessage(id: string, action: Extract<RuleAction, { type: "obs_scene" }>): Record<string, unknown> {
  return {
    t: "obs", id, scene: action.scene,
    ...(action.return_scene !== undefined ? { return_scene: action.return_scene } : {}),
    ...(action.return_after_ms !== undefined ? { after_ms: action.return_after_ms } : {})
  };
}
