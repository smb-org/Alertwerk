export function uniqueTwitchId(): string {
  return BigInt(`0x${crypto.randomUUID().replaceAll("-", "")}`).toString().slice(0, 20);
}
