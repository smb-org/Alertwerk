import { writeActorHeaders } from "./channel/changes/actor";
import type { ChangeActor } from "./shared/changes";

/**
 * The only way to build a request for a `ChannelObject`. Headers starting with `x-alertwerk-` are internal: the object
 * trusts them, so whatever a client sent under that prefix is dropped before the Worker adds its own.
 */
const INTERNAL_PREFIX = "x-alertwerk-";
const ORIGIN_HEADER = `${INTERNAL_PREFIX}origin`;
const EPOCH_HEADER = `${INTERNAL_PREFIX}session-epoch`;

export interface ChannelRequestOptions {
  /** Overrides the method of `source`. */
  method?: string;
  /** Body sent as JSON. Required if the body of `source` has already been read. */
  json?: unknown;
  /** Who acts; required for every request that changes the configuration. */
  actor?: ChangeActor;
  /** The Worker takes back its own write; see `isRollbackRequest`. */
  origin?: "rollback";
  /** Epoch of the checked session of `actor`, for writes that ask the directory a second time. */
  sessionEpoch?: number;
}

/** `source` is the client request whose method, headers, body and signal are passed on, or null. */
export function channelRequest(path: string, source: Request | null, options: ChannelRequestOptions = {}): Request {
  const url = `https://channel.internal${path}`;
  const hasJson = options.json !== undefined;
  const base = source && !hasJson ? new Request(url, source) : null;
  const headers = new Headers(source?.headers);
  for (const name of [...headers.keys()]) if (name.startsWith(INTERNAL_PREFIX)) headers.delete(name);
  if (hasJson) {
    headers.delete("content-length");
    headers.set("content-type", "application/json");
  }
  if (options.actor !== undefined) writeActorHeaders(headers, options.actor);
  if (options.origin !== undefined) headers.set(ORIGIN_HEADER, options.origin);
  if (options.sessionEpoch !== undefined) headers.set(EPOCH_HEADER, String(options.sessionEpoch));
  if (base) return new Request(base, { headers, method: options.method ?? base.method });
  return new Request(url, {
    method: options.method ?? source?.method ?? "GET",
    headers,
    ...(hasJson ? { body: JSON.stringify(options.json) } : {}),
    ...(source ? { signal: source.signal } : {})
  });
}

/** Whether the Worker is taking back a write it refuses, which every lock on the configuration must let through. */
export function isRollbackRequest(request: Request): boolean {
  return request.headers.get(ORIGIN_HEADER) === "rollback";
}

export function sessionEpochOf(request: Request): number | null {
  const value = request.headers.get(EPOCH_HEADER);
  return value !== null && /^[0-9]+$/u.test(value) ? Number(value) : null;
}
