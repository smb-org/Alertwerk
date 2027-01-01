import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import {
  isValidCaps, KNOWN_OVERLAY_CAPS, knownCaps, overlayWidgetDenied, overlayWidgetOutdated, supportsWebPages, supportsWidgets
} from "../../src/channel/overlay-caps";
import type { WorkerEnvironment } from "../../src/index";
import { actorHeaders } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface CapsChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  setAlertDocRawForTest(alertId: number, doc: string): Promise<void>;
  actionStatus(): Promise<{ overlay_socket: { connected: boolean; count: number; ready: boolean; trim_outdated: boolean; order_outdated: boolean;
    volume_outdated: boolean } }>;
}

const workerEnv = env as unknown as WorkerEnvironment;
const channelStubs = new Set<ChannelAlarmStub>();
const sockets = new Set<WebSocket>();
afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), sockets));

async function setup() {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as CapsChannel;
  await instance.activate(channelId);
  const generations = await instance.getLinkGenerations();
  const open = async (role: "overlay" | "goal"): Promise<{ socket: WebSocket; closed: Promise<{ code: number; reason: string }> }> => {
    const token = await signLink(workerEnv.LINK_KEY!, channelId, role === "overlay" ? "o" : "g", generations[role]);
    const response = await stub.fetch(new Request(`https://alertwerk.test/ws?r=${role}`, {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }));
    expect(response.status).toBe(101);
    const socket = (response as Response & { webSocket: WebSocket }).webSocket;
    socket.accept();
    sockets.add(socket);
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason }));
    });
    return { socket, closed };
  };
  const hello = async (role: "overlay" | "goal", extra: Record<string, unknown> = {}) => {
    const opened = await open(role);
    const before = await instance.ownerHelloAtForTest(role) ?? 0;
    opened.socket.send(JSON.stringify({ t: "hello", v: 1, ...(role === "overlay" ? { w: 1920, h: 1080 } : {}), ...extra }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest(role)).toBeGreaterThan(before));
    return opened;
  };
  const trimVideo = async (trim: Record<string, number | null> = { trim_start_ms: 0, trim_end_ms: 4_000 }) => {
    const id = await instance.insertMediaForTest("video", "clip", 10_000);
    const response = await instance.fetch(new Request(`https://channel.internal/media/${String(id)}`, {
      method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(trim)
    }));
    expect(response.status, await response.clone().text()).toBe(200);
    return id;
  };
  const outdated = async () => (await instance.actionStatus()).overlay_socket.trim_outdated;
  const orderOutdated = async () => (await instance.actionStatus()).overlay_socket.order_outdated;
  /** Saves an alert whose first text layer carries `fields`, through the same route as the editor. */
  const addAlert = async (fields: Record<string, unknown>, tts: Record<string, unknown> = {}, enabled = true): Promise<number> => {
    const doc = createStandardAlertDocument();
    const layer = doc.layers.find((entry) => entry.type === "text")!;
    Object.assign(layer, fields);
    Object.assign(doc.tts, { enabled }, tts);
    const response = await instance.fetch(new Request("https://channel.internal/alerts", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: `Alert ${crypto.randomUUID()}`, doc, expected_revision: 0 })
    }));
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json<{ id: number }>()).id;
  };
  return { stub, instance, open, hello, trimVideo, outdated, addAlert, orderOutdated };
}

describe("overlay capabilities", () => {
  it("reports an outdated overlay only when a video is trimmed", async () => {
    const { hello, trimVideo, instance, outdated } = await setup();
    expect(await outdated()).toBe(false); // no owner, no trim

    await hello("overlay"); // owner without trim, nothing trimmed
    await instance.insertMediaForTest("video", "plain", 5_000);
    expect(await outdated()).toBe(false);

    await trimVideo();
    expect(await outdated()).toBe(true); // owner without trim, trimmed video

    await hello("overlay", { caps: ["trim"] }); // newest owner can trim
    expect(await outdated()).toBe(false);
  });

  it("is false for a capable owner and for no owner, even with a trimmed video", async () => {
    const { hello, trimVideo, outdated } = await setup();
    await trimVideo();
    expect(await outdated()).toBe(false);
    await hello("overlay", { caps: ["trim"] });
    expect(await outdated()).toBe(false);
  });

  it("becomes false again when the trim is removed", async () => {
    const { hello, trimVideo, instance, outdated } = await setup();
    const id = await trimVideo();
    await hello("overlay");
    expect(await outdated()).toBe(true);
    const response = await instance.fetch(new Request(`https://channel.internal/media/${String(id)}`, {
      method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ trim_start_ms: null, trim_end_ms: null })
    }));
    expect(response.status).toBe(200);
    expect(await outdated()).toBe(false);
  });

  it("reports an outdated overlay while a video has a volume of its own", async () => {
    const { stub, hello, instance } = await setup();
    const outdated = async () => (await instance.actionStatus()).overlay_socket.volume_outdated;
    const volume = async (id: number, value: number | null) => {
      const response = await instance.fetch(new Request(`https://channel.internal/media/${String(id)}`, {
        method: "PATCH", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ volume: value })
      }));
      expect(response.status, await response.clone().text()).toBe(200);
    };
    const id = await instance.insertMediaForTest("video", "clip", 10_000);
    await volume(id, 0.5);
    expect(await outdated()).toBe(false); // no owner
    await hello("overlay", { caps: ["trim", "after_voice", "voice_parts", "widgets", "text_image", "web_page", "obs"] });
    expect(await outdated()).toBe(true);
    await volume(id, 0); // muted counts as well
    expect(await outdated()).toBe(true);
    await evictDurableObject(stub);
    expect(await outdated()).toBe(true);
    await volume(id, null);
    expect(await outdated()).toBe(false);
    await volume(id, 0.5);
    await hello("overlay", { caps: ["volume"] });
    expect(await outdated()).toBe(false);
  });

  it("keeps caps across hibernation", async () => {
    const { stub, hello, trimVideo, outdated } = await setup();
    await trimVideo();
    await hello("overlay", { caps: ["trim", "future_thing"] });
    await evictDurableObject(stub);
    expect(await outdated()).toBe(false);
  });

  it("keeps a missing capability across hibernation", async () => {
    const { stub, hello, trimVideo, outdated } = await setup();
    await trimVideo();
    await hello("overlay");
    await evictDurableObject(stub);
    expect(await outdated()).toBe(true);
  });

  it("ignores unknown entries and never closes a hello without caps", async () => {
    const { hello, trimVideo, outdated } = await setup();
    await trimVideo();
    const plain = await hello("overlay");
    const unknownOnly = await hello("overlay", { caps: ["future_thing"] });
    let closed = false;
    void plain.closed.then(() => { closed = true; });
    void unknownOnly.closed.then(() => { closed = true; });
    expect(await outdated()).toBe(true);
    expect(closed).toBe(false);
  });

  it.each([
    ["not an array", "trim"],
    ["too many entries", Array.from({ length: 13 }, () => "trim")],
    ["upper case", ["Trim"]],
    ["too long", ["a".repeat(17)]],
    ["not a string", [1]]
  ])("rejects malformed caps: %s", async (_name, caps) => {
    const { open } = await setup();
    const { socket, closed } = await open("overlay");
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
    expect(await closed).toMatchObject({ reason: "foreign_message" });
  });

  it("leaves the goal socket alone", async () => {
    const { hello, trimVideo, outdated } = await setup();
    await trimVideo();
    await hello("goal");
    expect(await outdated()).toBe(false);
  });
});

describe("overlay capability after_voice", () => {
  it.each([
    ["start", { start: "after_voice" }],
    ["end", { end: "with_voice" }]
  ])("reports a connected owner without it once a layer uses %s", async (_name, fields) => {
    const { hello, addAlert, orderOutdated } = await setup();
    await hello("overlay");
    expect(await orderOutdated()).toBe(false);
    await addAlert(fields);
    expect(await orderOutdated()).toBe(true);
    await hello("overlay", { caps: ["trim", "after_voice"] });
    expect(await orderOutdated()).toBe(false);
  });

  it("is false without an owner", async () => {
    const { addAlert, hello, orderOutdated } = await setup();
    await addAlert({ start: "after_voice" });
    expect(await orderOutdated()).toBe(false);
    await hello("goal");
    expect(await orderOutdated()).toBe(false);
  });

  it("reads the layer fields, not the alert text", async () => {
    const { hello, addAlert, orderOutdated } = await setup();
    await hello("overlay");
    await addAlert({ text: '"start":"after_voice" "end":"with_voice"' });
    expect(await orderOutdated()).toBe(false);
  });

  it("answers the status with an unreadable stored alert", async () => {
    const { hello, instance } = await setup();
    await hello("overlay");
    const created = await instance.fetch(new Request("https://channel.internal/alerts", {
      method: "POST", headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ name: "Kaputt", doc: createStandardAlertDocument(), expected_revision: 0 })
    }));
    expect(created.status, await created.clone().text()).toBe(201);
    await instance.setAlertDocRawForTest((await created.json<{ id: number }>()).id, '{"layers":[{"start":"after_voice"');
    const status = (await instance.actionStatus()).overlay_socket;
    expect(status).toMatchObject({ ready: true, order_outdated: false });
  });

  it("is the only notice for a page that can trim", async () => {
    const { hello, trimVideo, addAlert, outdated, orderOutdated } = await setup();
    await trimVideo();
    await addAlert({ start: "after_voice" });
    await hello("overlay", { caps: ["trim"] });
    expect(await orderOutdated()).toBe(true);
    expect(await outdated()).toBe(false);
  });

  it("keeps the capability across hibernation", async () => {
    const { stub, instance, hello, addAlert, orderOutdated } = await setup();
    await addAlert({ start: "after_voice" });
    await hello("overlay", { caps: ["after_voice"] });
    await evictDurableObject(stub);
    // The owner is still there; without it the notice would be off for the wrong reason.
    expect((await instance.actionStatus()).overlay_socket.ready).toBe(true);
    expect(await orderOutdated()).toBe(false);
  });
});

describe("overlay capability voice_parts", () => {
  const order = { announcement: "after", message: "after" };

  it.each([
    order, { announcement: "before", message: "after" }, { announcement: "with", message: "after" }
  ])("reports a connected owner without it once an alert has an order of speech: $announcement, $message", async (order) => {
    const { hello, addAlert, orderOutdated } = await setup();
    await hello("overlay", { caps: ["trim", "after_voice"] });
    expect(await orderOutdated()).toBe(false);
    await addAlert({}, { order });
    expect(await orderOutdated()).toBe(true);
    await hello("overlay", { caps: ["trim", "after_voice", "voice_parts"] });
    expect(await orderOutdated()).toBe(false);
  });

  it("is false without an owner", async () => {
    const { addAlert, orderOutdated } = await setup();
    await addAlert({}, { order });
    expect(await orderOutdated()).toBe(false);
  });

  it("reads the field, not the texts of the alert", async () => {
    const { hello, addAlert, orderOutdated } = await setup();
    await hello("overlay", { caps: ["trim", "after_voice"] });
    await addAlert({ text: 'order "order":{"announcement":"after"}' }, { text: "tts.order" });
    expect(await orderOutdated()).toBe(false);
  });

  it("counts an alert only while it speaks", async () => {
    const { hello, addAlert, orderOutdated } = await setup();
    await hello("overlay");
    await addAlert({}, { order }, false);
    await addAlert({ start: "after_voice" }, {}, false);
    await addAlert({ end: "with_voice" }, {}, false);
    expect(await orderOutdated()).toBe(false);
    await addAlert({}, { order });
    expect(await orderOutdated()).toBe(true);
  });

  it("skips an unreadable alert and still finds the readable one", async () => {
    const { hello, addAlert, instance, orderOutdated } = await setup();
    await hello("overlay", { caps: ["trim", "after_voice"] });
    await instance.setAlertDocRawForTest(await addAlert({}), '{"tts":{"order":{"announcement":"after"');
    expect(await orderOutdated()).toBe(false);
    await addAlert({}, { order });
    expect(await orderOutdated()).toBe(true);
  });

  it("still reports a layer anchor to a page that knows only voice_parts", async () => {
    const { hello, addAlert, orderOutdated } = await setup();
    await addAlert({ start: "after_voice" });
    await hello("overlay", { caps: ["voice_parts"] });
    expect(await orderOutdated()).toBe(true);
  });
});

describe("overlay capability widgets", () => {
  it("is only missed by a connected owner, and text_image needs one of its own", async () => {
    const { hello, stub } = await setup();
    /** For no owner; for the owner with hot_words and with text_image; and whether it has the capability. */
    const outdated = () => runInDurableObject(stub, (instance: unknown) => {
      const owner = (instance as { findOwner(role: "overlay"): WebSocket | null }).findOwner("overlay");
      return [overlayWidgetOutdated(null, "hot_words") || overlayWidgetOutdated(null, "text_image"),
        overlayWidgetOutdated(owner, "hot_words"), overlayWidgetOutdated(owner, "text_image"), supportsWidgets(owner)];
    });
    await hello("overlay", { caps: ["trim", "after_voice", "voice_parts"] });
    expect(await outdated()).toEqual([false, true, true, false]);
    await hello("overlay", { caps: ["widgets"] });
    expect(await outdated()).toEqual([false, false, true, true]);
    await evictDurableObject(stub);
    expect(await outdated()).toEqual([false, false, true, true]);
    await hello("overlay", { caps: ["text_image"] });
    expect(await outdated()).toEqual([false, true, true, false]);
    // All that a page sends has to fit into the limits for `caps`.
    await hello("overlay", { caps: KNOWN_OVERLAY_CAPS.filter((cap) => cap !== "web_page_denied") });
    expect(await outdated()).toEqual([false, false, false, true]);
    await evictDurableObject(stub);
    expect(await outdated()).toEqual([false, false, false, true]);
  });
});

describe("overlay capabilities for web pages", () => {
  const page = (...caps: string[]): WebSocket => ({ deserializeAttachment: () => ({ role: "overlay", caps }) }) as unknown as WebSocket;
  /** Outdated, denied, gets the address. */
  const verdict = (owner: WebSocket | null): boolean[] =>
    [overlayWidgetOutdated(owner, "web_page"), overlayWidgetDenied(owner, "web_page"), supportsWebPages(owner)];

  it("tells an old page from one that may not show them", () => {
    expect(verdict(null)).toEqual([false, false, false]);
    expect(verdict(page("widgets", "text_image"))).toEqual([true, false, false]);
    expect(verdict(page("widgets", "web_page_denied"))).toEqual([false, true, false]);
    expect(verdict(page("widgets", "web_page"))).toEqual([false, false, true]);
    // Without `widgets` a page shows none at all, and „denied“ wins over a page that says both.
    expect(verdict(page("web_page"))).toEqual([true, false, false]);
    expect(verdict(page("widgets", "web_page", "web_page_denied"))).toEqual([false, true, false]);
    expect(overlayWidgetDenied(page("widgets", "web_page_denied"), "hot_words")).toBe(false);
  });

  it("takes up to twelve entries, more than a page sends today", () => {
    expect(isValidCaps(Array.from({ length: 12 }, () => "trim"))).toBe(true);
  });

  it("takes the eight that a page sends at most", () => {
    const sent = KNOWN_OVERLAY_CAPS.filter((cap) => cap !== "web_page_denied");
    expect(sent).toHaveLength(8);
    for (const caps of [sent, KNOWN_OVERLAY_CAPS.filter((cap) => cap !== "web_page")]) {
      expect(isValidCaps(caps)).toBe(true);
      expect(knownCaps(caps)).toEqual(caps);
    }
  });
});
