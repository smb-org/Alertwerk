/**
 * The only way to build a request for a `ChannelObject`. Headers starting with `x-alertwerk-` are internal: the object
 * trusts them, so whatever a client sent under that prefix is dropped before the Worker adds its own.
 */
const INTERNAL_PREFIX = "x-alertwerk-";
const ACTOR_HEADER = `${INTERNAL_PREFIX}actor-id`;
const ORIGIN_HEADER = `${INTERNAL_PREFIX}origin`;

export interface ChannelRequestOptions {
  /** Overrides the method of `source`. */
  method?: string;
  /** Body sent as JSON. Required if the body of `source` has already been read. */
  json?: unknown;
  /** Who triggered a replay. */
  actorId?: string;
  /** The Worker takes back its own write; see `isRollbackRequest`. */
  origin?: "rollback";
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
  if (options.actorId !== undefined) headers.set(ACTOR_HEADER, options.actorId);
  if (options.origin !== undefined) headers.set(ORIGIN_HEADER, options.origin);
  if (base) return new Request(base, { headers, method: options.method ?? base.method });
  return new Request(url, {
    method: options.method ?? source?.method ?? "GET",
    headers,
    ...(hasJson ? { body: JSON.stringify(options.json) } : {}),
    ...(source ? { signal: source.signal } : {})
  });
}

export function replayActorId(request: Request): string | null {
  return request.headers.get(ACTOR_HEADER);
}

/** Whether the Worker is taking back a write it refuses, which every lock on the configuration must let through. */
export function isRollbackRequest(request: Request): boolean {
  return request.headers.get(ORIGIN_HEADER) === "rollback";
}
