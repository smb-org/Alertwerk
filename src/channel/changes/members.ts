import type { ChangeActor } from "../../shared/changes";
import type { ChangeContext } from "./context";
import { recordNamed } from "./element";

/** A change of the members of a channel. The role itself lives in the `DirectoryObject`, here is only the entry. */
export interface MemberChange {
  action: "create" | "delete";
  userId: string;
  login: string;
  role: "manager";
}

/** Writes the entry. Call it inside a transaction. */
export function recordMember(ctx: ChangeContext, change: MemberChange, actor: ChangeActor, now: number): void {
  recordNamed(ctx, { kind: "member", key: change.userId, name: change.login, summary: { role: change.role },
    action: change.action, actor, now });
}
