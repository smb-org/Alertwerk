import { describe, expect, it } from "vitest";
import {
  advanceDelivery, allTargetsSupport, deliveryStates, hasOpenTargets, isReserved, selectTargets, settleDelivery,
  socketOverlay, type AlertTarget, type DeliveryOverlay, type DeliveryState
} from "../../src/channel/delivery";
import { readAttachment } from "../../src/channel/helpers";
import { WIDGET_OVERLAY_MAX } from "../../src/shared/widgets";

function fakeSocket(attachment: Record<string, unknown> = {}): WebSocket {
  return {
    readyState: WebSocket.OPEN,
    deserializeAttachment: () => ({ role: "overlay", helloAt: 1_000, ownerGen: 0, counter: null, ...attachment })
  } as unknown as WebSocket;
}

const main: DeliveryOverlay = { key: "main", view: null };
const irl: DeliveryOverlay = { key: "irl", view: { place: null, mediaToken: null } };

function target(socket: WebSocket, ownerGen: number, overlay = main): AlertTarget {
  return { overlay, socket, ownerGen };
}

describe("socketOverlay", () => {
  it("reads the scene of the socket", () => {
    expect(socketOverlay(fakeSocket({ overlay: "irl" }))).toBe("irl");
    const longest = "x".repeat(WIDGET_OVERLAY_MAX);
    expect(socketOverlay(fakeSocket({ overlay: longest }))).toBe(longest);
  });

  it.each([undefined, "", 7, "x".repeat(WIDGET_OVERLAY_MAX + 1)])("counts %j as the first scene", (overlay) => {
    const socket = fakeSocket(overlay === undefined ? {} : { overlay });
    expect(socketOverlay(socket)).toBe("main");
    expect(readAttachment(socket)).not.toHaveProperty("overlay");
  });
});

describe("selectTargets", () => {
  it("takes the page of each scene with its owner generation", () => {
    const first = fakeSocket({ ownerGen: 3 });
    const second = fakeSocket({ ownerGen: 4, overlay: "irl" });
    const targets = selectTargets([main, irl], (key) => key === "main" ? first : second);
    expect(targets).toEqual([{ overlay: main, socket: first, ownerGen: 3 }, { overlay: irl, socket: second, ownerGen: 4 }]);
    expect(targets[0]!.socket).toBe(first);
    expect(targets[1]!.socket).toBe(second);
  });

  it("gives no target for a scene without a page", () => {
    const socket = fakeSocket();
    expect(selectTargets([main, irl], (key) => key === "irl" ? socket : null).map(({ overlay }) => overlay.key))
      .toEqual(["irl"]);
  });

  it("is empty without scenes", () => {
    expect(selectTargets([], () => fakeSocket())).toEqual([]);
  });
});

describe("allTargetsSupport", () => {
  const able = fakeSocket({ caps: ["trim"] });
  const unable = fakeSocket();
  const supports = (socket: WebSocket): boolean => socket === able;

  it("needs every target", () => {
    expect(allTargetsSupport([target(able, 1), target(able, 2, irl)], supports)).toBe(true);
    expect(allTargetsSupport([target(able, 1), target(unable, 2, irl)], supports)).toBe(false);
  });

  it("is false without targets, like a missing owner", () => {
    expect(allTargetsSupport([], () => true)).toBe(false);
  });
});

describe("isReserved", () => {
  const first = fakeSocket();
  const second = fakeSocket();

  it("holds while one reserved page is still a target", () => {
    expect(isReserved([target(first, 1), target(second, 2, irl)], [target(second, 2, irl)])).toBe(true);
  });

  it.each([
    ["another page", [target(second, 1)]],
    ["the same page in another owner generation", [target(first, 2)]],
    ["no target at all", []]
  ])("does not hold with %s", (_name, current) => {
    expect(isReserved([target(first, 1)], current)).toBe(false);
  });

  it("does not hold without a reservation", () => {
    expect(isReserved([], [target(first, 1)])).toBe(false);
  });
});

describe("deliveryStates", () => {
  it("reads the state of each scene", () => {
    expect(deliveryStates({ reason: "ok", overlays: { main: "done", irl: "started" } }))
      .toEqual({ main: "done", irl: "started" });
  });

  it.each([
    null, undefined, "text", [], {}, { overlays: null }, { overlays: [] }, { overlays: ["done"] }, { overlays: {} },
    { overlays: { main: "gone" } }, { overlays: { main: "done", irl: 1 } }
  ])("counts %j as sent to the first scene", (render) => {
    expect(deliveryStates(render)).toEqual({ main: "sent" });
  });
});

describe("advanceDelivery", () => {
  const order: DeliveryState[] = ["sent", "started", "done"];
  const pairs = order.flatMap((from, fromIndex) => order.map((to, toIndex) => ({ from, to, forward: toIndex > fromIndex })));

  it.each(pairs)("from $from to $to (forward: $forward)", ({ from, to, forward }) => {
    const states = { main: from, irl: "sent" as const };
    const next = advanceDelivery(states, "main", to);
    if (forward) {
      expect(next).toEqual({ main: to, irl: "sent" });
      expect(states.main).toBe(from);
    } else {
      expect(next).toBe(states);
    }
  });

  it.each(["irl", "toString"])("ignores %s, which is no target", (overlay) => {
    const states = { main: "sent" as const };
    expect(advanceDelivery(states, overlay, "done")).toBe(states);
  });
});

describe("hasOpenTargets", () => {
  it.each(["sent", "started"] as const)("is open while a scene is %s", (state) => {
    expect(hasOpenTargets({ main: "done", irl: state })).toBe(true);
  });

  it("is closed once every scene is done", () => {
    expect(hasOpenTargets({ main: "done", irl: "done" })).toBe(false);
  });
});

describe("settleDelivery", () => {
  const sent = { status: "playing", reason: null, startedSeen: false } as const;
  const started = { ...sent, startedSeen: true } as const;
  const faulty = { ...started, reason: "stage_error" } as const;
  const played = { status: "done", reason: "ok", startedSeen: true } as const;

  it.each([
    ["done with ok, others open", started, "ok", true, { status: "done", reason: "ok", held: true }],
    ["done with ok, the last one", started, "ok", false, { status: "done", reason: "ok", held: false }],
    ["done with ok without started", sent, "ok", false, { status: "done", reason: "ok", held: false }],
    ["done with ok after an error, others open", faulty, "ok", true, { status: "done", reason: "ok", held: true }],
    ["done with ok after an error, the last one", faulty, "ok", false, { status: "done", reason: "ok", held: false }],
    ["an error, others open", started, "error", true, { status: "playing", reason: "stage_error", held: true }],
    ["an error, the last one", started, "error", false, { status: "failed", reason: "stage_error", held: false }],
    ["a second error, others open", faulty, "error", true, { status: "playing", reason: "stage_error", held: true }],
    ["a second error, the last one", faulty, "error", false, { status: "failed", reason: "stage_error", held: false }],
    ["an error after ok, others open", played, "error", true, { status: "done", reason: "ok", held: true }],
    ["an error after ok, the last one", played, "error", false, { status: "done", reason: "ok", held: false }],
    ["a second ok, others open", played, "ok", true, { status: "done", reason: "ok", held: true }],
    ["a second ok, the last one", played, "ok", false, { status: "done", reason: "ok", held: false }]
  ] as const)("%s", (_name, state, input, open, result) => {
    expect(settleDelivery(state, open, input)).toEqual(result);
  });

  describe.each([true, false])("at the deadline, open: %s", (open) => {
    it.each([
      ["keeps done", played, { status: "done", reason: "ok", held: false }],
      ["fails after an error", faulty, { status: "failed", reason: "stage_error", held: false }],
      ["fails after an error without started", { ...faulty, startedSeen: false },
        { status: "failed", reason: "stage_error", held: false }],
      ["fails after started", started, { status: "failed", reason: "playback_deadline", held: false }],
      ["expires without any report", sent, { status: "expired", reason: "stage_ack_timeout", held: false }]
    ] as const)("%s", (_name, state, result) => {
      expect(settleDelivery(state, open, "deadline")).toEqual(result);
    });
  });
});
