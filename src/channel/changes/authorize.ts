import type { ChangeActor, ChangeActorRole } from "../../shared/changes";

export class AuthorizationError extends Error {
  constructor(readonly code: "forbidden" | "authorization_unavailable", options?: ErrorOptions) {
    super(code, options);
    this.name = "AuthorizationError";
  }

  get status(): 403 | 503 {
    return this.code === "forbidden" ? 403 : 503;
  }
}

/** A session as the Worker checked it at the start of the request. */
export interface CheckedSession { uid: string; epoch: number }

/**
 * The second check of the permission, for what may not happen with a role that was taken away while the request was
 * read. Asks the directory about the session, the status of the channel and the role, and returns that role. Call it as
 * the last `await` before the transaction.
 */
export async function authorizeSession(env: Pick<Env, "DIRECTORY">, channelId: string, session: CheckedSession,
  roles: readonly ChangeActorRole[]): Promise<ChangeActorRole> {
  let role: ChangeActorRole | null;
  try { role = await env.DIRECTORY.getByName("directory").authorize(session.uid, session.epoch, channelId); }
  catch (error) { throw new AuthorizationError("authorization_unavailable", { cause: error }); }
  if (role === null || !roles.includes(role)) throw new AuthorizationError("forbidden");
  return role;
}

/**
 * Who acts, after that check: a person with the role the directory gave just now, whatever the request says. The admin
 * token has no account and no role, so there is nothing to ask.
 */
export async function confirmActor(env: Pick<Env, "DIRECTORY">, channelId: string, actor: ChangeActor,
  epoch: number | null, roles: readonly ChangeActorRole[]): Promise<ChangeActor> {
  if (actor.kind === "admin_token") return actor;
  if (actor.kind !== "user" || actor.id === null || epoch === null) throw new AuthorizationError("forbidden");
  return { ...actor, role: await authorizeSession(env, channelId, { uid: actor.id, epoch }, roles) };
}
