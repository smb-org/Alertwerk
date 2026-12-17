import { describe, expect, it } from "vitest";
import { selectSocketOwner } from "../../src/channel/overlay-owner";

function fakeSocket(helloAt: number): WebSocket {
  return {
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => ({ role: "overlay", helloAt, ownerGen: 0, counter: null })
  } as unknown as WebSocket;
}

describe("selectSocketOwner", () => {
  it("treats a socket as fresh when the heartbeat lookup throws", () => {
    const socket = fakeSocket(1_000);
    const owner = selectSocketOwner([socket], "overlay", 10_000_000, () => { throw new Error("lookup failed"); });
    expect(owner).toBe(socket);
  });

  it("drops a socket whose heartbeat is stale", () => {
    const socket = fakeSocket(1_000);
    const now = 10_000_000;
    expect(selectSocketOwner([socket], "overlay", now, () => new Date(now - 91_000))).toBeNull();
  });
});
