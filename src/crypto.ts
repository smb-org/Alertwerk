const encoder = new TextEncoder();

export async function constantTimeEqual(expected: string, supplied: string): Promise<boolean> {
  const [expectedDigest, suppliedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(supplied))
  ]);
  const expectedBytes = new Uint8Array(expectedDigest);
  const suppliedBytes = new Uint8Array(suppliedDigest);
  let difference = 0;
  for (let index = 0; index < expectedBytes.length; index += 1) {
    difference |= expectedBytes[index]! ^ suppliedBytes[index]!;
  }
  return difference === 0;
}

export async function hmacHex(secret: string, value: string | Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const bytes = typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes.buffer as ArrayBuffer));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
