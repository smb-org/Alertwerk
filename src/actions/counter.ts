export function resolveCounterDelta(delta: number | "{amount}", amount: number | null): number | null {
  if (typeof delta === "number") return Number.isSafeInteger(delta) && Math.abs(delta) <= 1_000_000 ? delta : null;
  return Number.isSafeInteger(amount) && amount !== null && Math.abs(amount) <= 1_000_000 ? amount : null;
}

export function isCounterName(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_-]{1,32}$/u.test(value);
}
