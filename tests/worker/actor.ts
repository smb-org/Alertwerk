import type { ChangeActor, ChangeActorRole } from "../../src/shared/changes";

/** The person behind writes that a test sends directly to a `ChannelObject`, past the Worker. */
export const testActor: ChangeActor = { kind: "user", id: "4711", login: "test_person", role: "owner" };

/** The headers with which the Worker hands `testActor` to the `ChannelObject`. */
export function actorHeaders(role: ChangeActorRole = "owner"): Record<string, string> {
  return { "x-alertwerk-actor-kind": "user", "x-alertwerk-actor-id": "4711", "x-alertwerk-actor-login": "test_person",
    "x-alertwerk-actor-role": role };
}
