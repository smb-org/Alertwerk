import { readAttachment } from "./helpers";

/** Capabilities of the overlay page this worker knows about; everything else in `hello.caps` is ignored. */
export const KNOWN_OVERLAY_CAPS = ["trim"] as const;

const CAP_NAME = /^[a-z_]{1,16}$/;
const MAX_CAPS = 8;

/** Whether `hello.caps` has the allowed shape: at most 8 entries of lowercase letters and `_`, 16 characters each. */
export function isValidCaps(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_CAPS &&
    value.every((entry) => typeof entry === "string" && CAP_NAME.test(entry));
}

/** The known entries of a (validated) `caps` value, without duplicates. */
export function knownCaps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const known: readonly string[] = KNOWN_OVERLAY_CAPS;
  return [...new Set(value.filter((entry): entry is string => typeof entry === "string" && known.includes(entry)))];
}

export function supportsTrim(socket: WebSocket | null): boolean {
  return socket !== null && (readAttachment(socket).caps ?? []).includes("trim");
}

/** A connected owner without `trim` while at least one video of the channel is trimmed. */
export function overlayTrimOutdated(sql: SqlStorage, owner: WebSocket | null): boolean {
  if (owner === null || supportsTrim(owner)) return false;
  return sql.exec(
    "SELECT 1 FROM media WHERE pending_deletion = 0 AND kind = 'video' AND (trim_start_ms IS NOT NULL OR trim_end_ms IS NOT NULL) LIMIT 1"
  ).toArray().length > 0;
}
