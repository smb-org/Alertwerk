/** Dienstkonto mit frischem Schlüssel. Das Google-Token liegt je Schlüssel im Speicher, die Anmeldung ist also immer kalt. */
export async function serviceAccount(email: string): Promise<string> {
  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const exported = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey) as ArrayBuffer);
  const privateKey = btoa(Array.from(exported, (byte) => String.fromCharCode(byte)).join(""));
  return btoa(JSON.stringify({ client_email: email,
    private_key: `-----BEGIN PRIVATE KEY-----\n${privateKey}\n-----END PRIVATE KEY-----` }));
}
