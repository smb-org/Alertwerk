import type { ChangeActor, ChangeActorKind, ChangeActorRole } from "../../shared/changes";
import { isLogin, isRecord, isTwitchId } from "../helpers";

const KIND_HEADER = "x-alertwerk-actor-kind";
const ID_HEADER = "x-alertwerk-actor-id";
const LOGIN_HEADER = "x-alertwerk-actor-login";
const ROLE_HEADER = "x-alertwerk-actor-role";

const KINDS: readonly unknown[] = ["user", "admin_token", "system", "unknown"] satisfies ChangeActorKind[];
const ROLES: readonly unknown[] = ["owner", "manager", "admin"] satisfies ChangeActorRole[];

/** POST requests that change no configuration: replaying an event, testing a rule, listening to a voice. */
const HARMLESS_POST = /^(?:\/events\/[1-9][0-9]*\/replay|\/rules\/(?:[1-9][0-9]*\/)?preview|\/voices\/preview)$/u;

/** Alertwerk itself: alarm, migration, revocation by Twitch. */
export const systemActor: ChangeActor = { kind: "system", id: null, login: null, role: null };

/** What an RPC method answers if the Worker did not say who acts; nothing is written then. */
export const ACTOR_MISSING = { ok: false, error: "actor_missing" } as const;

/** A `user` needs id, login and role, every other kind has none of them. */
export function isChangeActor(value: unknown): value is ChangeActor {
  if (!isRecord(value) || !KINDS.includes(value.kind)) return false;
  if (value.kind !== "user") return value.id === null && value.login === null && value.role === null;
  return isTwitchId(value.id) && typeof value.login === "string" && isLogin(value.login) && ROLES.includes(value.role);
}

/** The person the Worker put on a request, or null if it is missing or invalid. */
export function actorFromHeaders(headers: Headers): ChangeActor | null {
  const actor = { kind: headers.get(KIND_HEADER), id: headers.get(ID_HEADER), login: headers.get(LOGIN_HEADER),
    role: headers.get(ROLE_HEADER) };
  return isChangeActor(actor) ? actor : null;
}

/** Only `channelRequest` may call this, after it dropped what the client sent. */
export function writeActorHeaders(headers: Headers, actor: ChangeActor): void {
  headers.set(KIND_HEADER, actor.kind);
  if (actor.id !== null) headers.set(ID_HEADER, actor.id);
  if (actor.login !== null) headers.set(LOGIN_HEADER, actor.login);
  if (actor.role !== null) headers.set(ROLE_HEADER, actor.role);
}

/** Whether a request to the `ChannelObject` needs a person. Unknown routes do, so a new one cannot be forgotten. */
export function requestNeedsActor(method: string, path: string): boolean {
  return method !== "GET" && method !== "HEAD" && !(method === "POST" && HARMLESS_POST.test(path));
}
