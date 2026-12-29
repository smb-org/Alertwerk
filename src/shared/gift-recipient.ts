/**
 * Der Beschenkte eines verschenkten Subs: der Stempel im Payload und was `{recipient}` daraus zeigt.
 */
export interface GiftStamp {
  v: 1;
  state: "matched" | "blocked" | "timeout";
  recipient?: { id: string; login: string; name: string };
}

/** Steht bei genau einem Sub, wenn kein Name feststeht. */
export const GIFT_RECIPIENT_FALLBACK = "jemanden";
/** So lang ist ein Twitch-Anzeigename höchstens. */
export const GIFT_RECIPIENT_NAME_MAX = 25;
/** Unter diesem Pfad steht ein eigener Testwert; der Stempel entsteht daraus immer neu. */
export const GIFT_RECIPIENT_PATH = "alertwerk_gift.recipient.name";

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Name, sonst Login des zugeordneten Beschenkten; `null`, wenn keiner feststeht. */
function matchedRecipient(event: Record<string, unknown>): string | null {
  const stamp = record(event.alertwerk_gift);
  if (stamp?.v !== 1 || stamp.state !== "matched") return null;
  const recipient = record(stamp.recipient);
  const name = [recipient?.name, recipient?.login].find((value) => typeof value === "string" && value !== "");
  return (name as string | undefined) ?? null;
}

/** Der Wert von `{recipient}` für ein Geschenk: Bei mehreren Subs bleibt er leer. */
export function giftRecipientText(event: Record<string, unknown>): string {
  return event.total === 1 ? matchedRecipient(event) ?? GIFT_RECIPIENT_FALLBACK : "";
}

/** Die Platzhalter als Daten für die KI: Den Ausweichtext bekommt sie nie, nur einen zugeordneten Namen. */
export function withoutUnmatchedRecipient<T extends Record<string, unknown>>(data: T, event: Record<string, unknown>): T {
  if (matchedRecipient(event) !== null) return data;
  const rest = { ...data };
  delete rest.recipient;
  return rest;
}
