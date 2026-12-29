import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlertTarget, DeliveryOverlay } from "../../src/channel/delivery";
import { sceneForTarget } from "../../src/channel/overlay-caps";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import type { AlertDocument, ResolvedScene, ScenePlace } from "../../src/shared/types";
import { actorHeaders, testActor } from "./actor";
import { EXACT, imageLayer, mediaDocument, videoLayer, type AlertMessage } from "./personal-media-fixtures";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";

interface FetchFixture { path?: string; bodyIncludes?: string; status?: number; body?: unknown;
  headers?: Record<string, string> }

interface StageChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  drainBackgroundWorkForTest(): Promise<void>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  setAutoResponseFreshnessForTest(helloAt: number, fresh: boolean): Promise<void>;
  setDeliveryOverlaysForTest(overlays: DeliveryOverlay[] | null): Promise<void>;
  setSocketOverlayForTest(helloAt: number, overlay: string): Promise<void>;
  ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>,
    options?: Record<string, unknown>): Promise<string>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  advanceDueTransitionsForTest(now: number): Promise<void>;
  setAlarmSuppressionForTest(suppress: boolean): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  processTopfiForTest(now?: number): Promise<void>;
  eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  runFxForTest(now?: number): Promise<void>;
  setFetchFixturesForTest(responses: FetchFixture[]): Promise<void>;
  setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string }, actor: ChangeActor): Promise<{ ok: boolean }>;
}

interface Page {
  socket: WebSocket;
  /** Finds the socket of the page in the object. */
  helloAt: number;
  messages: Array<Record<string, unknown>>;
  /** The alerts as they arrived, as text. */
  packets: string[];
  alerts(): AlertMessage[];
}

interface SocketHandlers {
  webSocketMessage(socket: WebSocket, message: string): void;
  webSocketError(socket: WebSocket): void;
}

interface Attachment { helloAt: number; ownerGen: number; overlay?: string; prefetchKey?: string }

const CAPS = ["trim", "after_voice", "voice_parts"];
const IRL_TOKEN = "irl-token";
const IRL_PLACE: ScenePlace = { scene: { w: 1280, h: 720 }, x: 5, y: 60, sw: 30 };
const MAIN: DeliveryOverlay = { key: "main", view: null };
const IRL: DeliveryOverlay = { key: "irl", view: { place: IRL_PLACE, mediaToken: IRL_TOKEN } };
const FRAME = { w: 800, h: 600, x: 12.5, y: 20, sw: 40 };

const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets));

/** Answer of the speech service for exactly this text, 4 bytes per millisecond. */
const speech = (text: string, ms: number): FetchFixture =>
  ({ bodyIncludes: JSON.stringify({ text }), body: { audioContent: btoa("x".repeat(ms * 4)) } });
/** Announcement and message as two parts, and as one audio for pages without `voice_parts`. */
const speechAnswers = (): FetchFixture[] =>
  [speech("Danke", 3_000), speech("Hallo zusammen!", 5_000), speech("Danke Hallo zusammen!", 8_000)];

/** The tokens of all media addresses in a packet. */
const mediaTokens = (packet: string): string[] =>
  [...packet.matchAll(/"\/(?:media|tts)[^"?]*\?t=([^"&]+)/gu)].map((match) => match[1]!);

/** Channel without an open page. The rule plays an alert with place, image, trimmed video, sound and an order of speech. */
async function setup(options: { ordered?: boolean; overlays?: DeliveryOverlay[] } = {}) {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as StageChannel;
  await instance.suppressAlarmsForTest(true);
  await instance.activate(channelId);
  await instance.setDeliveryOverlaysForTest(options.overlays ?? [MAIN, IRL]);
  const { overlay: generation } = await instance.getLinkGenerations();
  const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", generation);

  const attachments = (): Promise<Attachment[]> => runInDurableObject(stub, (_instance, state) =>
    state.getWebSockets("overlay").map((socket) => socket.deserializeAttachment() as Attachment));
  const sayHello = async (page: Pick<Page, "socket" | "helloAt">, caps: string[] = CAPS): Promise<number> => {
    const before = Math.max(0, ...(await attachments()).map(({ helloAt }) => helloAt));
    page.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
    let helloAt = 0;
    await vi.waitFor(async () => {
      helloAt = Math.max(0, ...(await attachments()).map((attachment) => attachment.helloAt));
      expect(helloAt).toBeGreaterThan(before);
    });
    page.helloAt = helloAt;
    return helloAt;
  };
  /** Opens a page of a scene; it becomes the page of its scene. */
  const connect = async (overlay = "main", caps: string[] = CAPS): Promise<Page> => {
    const upgrade = await instance.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }));
    expect(upgrade.status).toBe(101);
    const socket = (upgrade as Response & { webSocket: WebSocket }).webSocket;
    const messages: Page["messages"] = [];
    const packets: string[] = [];
    socket.accept();
    testSockets.add(socket);
    socket.addEventListener("message", (message) => {
      const text = String(message.data);
      if (text === "pong") { messages.push({ t: "pong" }); return; }
      const value = JSON.parse(text) as { t: string };
      messages.push(value);
      if (value.t === "alert") packets.push(text);
    });
    const page: Page = { socket, helloAt: 0, messages, packets,
      alerts: () => messages.filter((message) => message.t === "alert") as unknown as AlertMessage[] };
    await sayHello(page, caps);
    if (overlay !== "main") await instance.setSocketOverlayForTest(page.helloAt, overlay);
    return page;
  };
  /** Everything sent so far has arrived: the pong travels behind it on the same socket. */
  const settle = async (...pages: Page[]): Promise<void> => {
    await instance.drainBackgroundWorkForTest();
    for (const page of pages) {
      const pongs = () => page.messages.filter((message) => message.t === "pong").length;
      const before = pongs();
      page.socket.send("ping");
      await vi.waitFor(() => expect(pongs()).toBe(before + 1));
    }
  };

  const request = async (path: string, method: string, body: unknown, status: number): Promise<Record<string, unknown>> => {
    const response = await instance.fetch(new Request(`https://channel.internal${path}`, { method,
      headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect(response.status, await response.clone().text()).toBe(status);
    return await response.json() as Record<string, unknown>;
  };
  const video = await instance.insertMediaForTest("video", "clip", 12_000);
  await request(`/media/${String(video)}`, "PATCH", { trim_start_ms: 2_000, trim_end_ms: 8_000 }, 200);
  const image = await instance.insertMediaForTest("image", "bild");
  const sound = await instance.insertMediaForTest("video", "ton", 1_000);
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec("UPDATE media SET kind = 'audio' WHERE id = ?", sound);
  });
  const base = mediaDocument([videoLayer(video, { audio: true }), imageLayer(image)],
    { duration: EXACT, frame: FRAME, sound_media_id: sound });
  const doc: AlertDocument = { ...base, tts: { ...base.tts, enabled: options.ordered === true, text: "Danke",
    read_user_text: true, order: { announcement: "before", message: "after" } } };
  const alertId = (await request("/alerts", "POST", { name: "Ziele", doc, expected_revision: 0 }, 201)).id as number;
  const ruleId = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ id: number }>(
    "SELECT id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1").one().id);
  const setAction = (action: unknown): Promise<void> =>
    instance.setLegacyRuleActionsForTest(ruleId, [], [{ weight_pct: 100, actions: [action] }]);
  await setAction({ type: "alert", alert_id: alertId });
  await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
  await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }, ...speechAnswers()]);

  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  const render = async (id: string) => JSON.parse(String((await row(id)).render)) as Record<string, unknown>;
  const enqueue = async (id: string, isTest = true): Promise<void> => {
    expect(await instance.ingest("channel.cheer", "1", id, Date.now(),
      fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: uniqueTwitchId() }), { isTest })).toBe("accepted");
  };
  const deliver = async (...pages: Page[]): Promise<void> => {
    await instance.processQueuedAlertForTest();
    await settle(...pages);
  };
  /** Starts the preparation and stops it at the network; `finish` lets it go on to the end. */
  const prepare = async (id: string) => {
    await enqueue(id);
    const held = await holdFetchRequest(instance, "/helix/users");
    const processing = instance.processQueuedAlertForTest();
    await held.reached();
    expect(await row(id)).toMatchObject({ status: "playing", phase: "prep" });
    return { finish: async (...pages: Page[]): Promise<void> => {
      await held.release();
      await processing;
      await settle(...pages);
    } };
  };
  const close = async (page: Page): Promise<void> => {
    const open = (await attachments()).length;
    page.socket.close(1000, "gone");
    await vi.waitFor(async () => expect(await attachments()).toHaveLength(open - 1));
  };
  /** Calls a handler of the object with the socket of the page, so its effect is there when this returns. */
  const inObject = async (page: Page, run: (object: SocketHandlers, socket: WebSocket) => void): Promise<void> => {
    await runInDurableObject(stub, (object, state) => {
      const socket = state.getWebSockets("overlay").find((candidate) =>
        (candidate.deserializeAttachment() as Attachment).helloAt === page.helloAt);
      if (!socket) throw new Error("page_socket_missing");
      run(object as unknown as SocketHandlers, socket);
    });
    await instance.drainBackgroundWorkForTest();
  };
  /** A page reports on an alert, not necessarily one it got itself. */
  const report = (page: Page, t: "started" | "done", { id, delivery_id }: AlertMessage, reason = "ok"): Promise<void> =>
    inObject(page, (object, socket) => object.webSocketMessage(socket,
      JSON.stringify({ t, id, delivery_id, ...(t === "done" ? { reason } : {}) })));
  /** The connection of a page breaks. */
  const breakOff = (page: Page, how: "close" | "error"): Promise<void> => how === "close" ? close(page)
    : inObject(page, (object, socket) => object.webSocketError(socket));
  /** Two pages, one alert on both of them and one that waits. */
  const playing = async (isTest = true) => {
    const main = await connect();
    const irl = await connect("irl");
    await enqueue("current", isTest);
    await enqueue("next", isTest);
    await deliver(main, irl);
    expect([main.packets.length, irl.packets.length]).toEqual([1, 1]);
    return { main, irl, alert: main.alerts()[0]! };
  };
  /** The stage is taken: nothing is sent, and the row still holds its deadline. */
  const expectTaken = async (...pages: Page[]): Promise<void> => {
    const before = pages.map((page) => page.packets.length);
    await deliver(...pages);
    expect(pages.map((page) => page.packets.length)).toEqual(before);
    expect((await row("current")).deadline_at).toEqual(expect.any(Number));
    expect(await row("next")).toMatchObject({ status: "queued" });
  };
  /** The stage is free: the row has let go of it, and the waiting alert goes to exactly these pages. */
  const expectFree = async (...pages: Page[]): Promise<void> => {
    expect((await row("current")).deadline_at).toBeNull();
    await deliver(...pages);
    const seq = String((await row("next")).seq);
    const alerts = pages.map((page) => page.alerts().at(-1));
    expect(alerts.map((alert) => alert?.id)).toEqual(pages.map(() => seq));
    expect(new Set(alerts.map((alert) => alert?.delivery_id)).size).toBe(1);
  };
  /** Ends the current alert at its deadline, and not before. */
  const passDeadline = async (): Promise<void> => {
    const deadlineAt = Number((await row("current")).deadline_at);
    await instance.advanceDueTransitionsForTest(deadlineAt - 1);
    expect((await row("current")).deadline_at).toBe(deadlineAt);
    await instance.advanceDueTransitionsForTest(deadlineAt);
  };
  return { stub, instance, alertId, attachments, sayHello, connect, settle, request, setAction, row, render, enqueue,
    deliver, prepare, close, report, breakOff, playing, expectTaken, expectFree, passDeadline, ruleId, mainToken: token };
}

describe("sceneForTarget", () => {
  const scene = { canvas: { w: 800, h: 600 }, place: { scene: { w: 1920, h: 1080 }, x: 1, y: 2, sw: 3 }, state: "normal",
    visual_ms: 1, visible_ms: 1, volume: 1, sound: { url: "/media/ton?t=main" }, tts: null, layers: [] } as ResolvedScene;
  const ordered = { ...scene, voice_order: { parts: [{ url: "/media/teil?t=main" }] } } as unknown as ResolvedScene;
  const target = (view: DeliveryOverlay["view"]): AlertTarget =>
    ({ overlay: { key: "x", view }, socket: {} as WebSocket, ownerGen: 1 });

  it("returns the same object when nothing changes", () => {
    expect(sceneForTarget(scene, target(null), false)).toBe(scene);
    expect(sceneForTarget(ordered, target(null), true)).toBe(ordered);
  });

  it("removes only the order of speech without voice_parts", () => {
    expect(JSON.stringify(sceneForTarget(ordered, target(null), false))).toBe(JSON.stringify(scene));
    expect(ordered).toHaveProperty("voice_order");
  });

  it("replaces place and token for the view of a scene and leaves the built scene alone", () => {
    const before = JSON.stringify(ordered);
    expect(sceneForTarget(ordered, target({ place: IRL_PLACE, mediaToken: IRL_TOKEN }), true)).toEqual({ ...scene,
      place: IRL_PLACE, sound: { url: `/media/ton?t=${IRL_TOKEN}` },
      voice_order: { parts: [{ url: `/media/teil?t=${IRL_TOKEN}` }] } });
    expect(JSON.stringify(ordered)).toBe(before);
  });

  it("keeps the addresses without a token and sends no place where the scene has none", () => {
    const sent = sceneForTarget(scene, target({ place: null, mediaToken: null }), true);
    expect(sent).not.toHaveProperty("place");
    expect({ ...sent, place: scene.place }).toEqual(scene);
  });
});

describe("Zustellung an mehrere Szenen", () => {
  it("gibt jedem Ziel eigenen Platz und eigenes Token", async () => {
    const test = await setup({ ordered: true });
    const main = await test.connect();
    const irl = await test.connect("irl");
    await test.enqueue("both");
    await test.deliver(main, irl);

    expect([main.packets.length, irl.packets.length]).toEqual([1, 1]);
    const [first, second] = [main.alerts()[0]!, irl.alerts()[0]!];
    expect([second.id, second.delivery_id, second.deadline_ms]).toEqual([first.id, first.delivery_id, first.deadline_ms]);
    expect(await test.row("both")).toMatchObject({ status: "playing", phase: "sent", delivery_id: first.delivery_id });

    expect(first.scene.place).toEqual({ scene: { w: 1920, h: 1080 }, x: FRAME.x, y: FRAME.y, sw: FRAME.sw });
    expect(second.scene.place).toEqual(IRL_PLACE);
    expect(second.scene.canvas).toEqual(first.scene.canvas);
    for (const { scene } of [first, second]) {
      expect(scene.layers.filter((layer) => layer.media).map((layer) => layer.id).sort()).toEqual(["clip", "image"]);
      expect(scene.sound).not.toBeNull();
      expect(scene.voice_order?.parts).toHaveLength(2);
    }
    // Image, video, sound and the two parts of the voice, and `scene.tts` if there is one.
    const count = 5 + (first.scene.tts ? 1 : 0);
    expect(mediaTokens(main.packets[0]!)).toEqual(Array(count).fill(encodeURIComponent(test.mainToken)));
    expect(mediaTokens(irl.packets[0]!)).toEqual(Array(count).fill(IRL_TOKEN));
    expect(irl.packets[0]).not.toContain(test.mainToken);
    expect(main.packets[0]).not.toContain(IRL_TOKEN);

    const render = await test.render("both");
    expect(render.overlays).toEqual({ main: "sent", irl: "sent" });
    // The row keeps the scene as it was built, not as a page got it.
    expect(render.scene).toMatchObject({ place: first.scene.place });
    expect(JSON.stringify(render)).not.toContain(IRL_TOKEN);
  });

  it.each([
    ["trim", "main"], ["trim", "irl"], ["voice_parts", "main"], ["voice_parts", "irl"], [null, null]
  ] as const)("baut nur mit Fähigkeiten, die alle Ziele melden: ohne %s in %s", async (missing, scene) => {
    const test = await setup({ ordered: true });
    const caps = (key: string): string[] => key === scene ? CAPS.filter((cap) => cap !== missing) : CAPS;
    const main = await test.connect("main", caps("main"));
    const irl = await test.connect("irl", caps("irl"));
    await test.enqueue("caps");
    await test.deliver(main, irl);

    const alerts = [...main.alerts(), ...irl.alerts()];
    expect(alerts).toHaveLength(2);
    for (const alert of alerts) {
      expect(JSON.stringify(alert.scene.layers.find((layer) => layer.id === "clip")).includes("start_ms\":2000"))
        .toBe(missing !== "trim");
      expect(Boolean(alert.scene.voice_order)).toBe(missing !== "voice_parts");
    }
    expect(alerts[0]!.deadline_ms).toBe(alerts[1]!.deadline_ms);
  });

  it("eine zweite Seite derselben Szene bekommt nichts", async () => {
    const test = await setup();
    const pages = [await test.connect(), await test.connect("irl"), await test.connect("irl"), await test.connect()];
    await test.enqueue("second-page");
    await test.deliver(...pages);
    expect(pages.map((page) => page.packets.length)).toEqual([0, 0, 1, 1]);
  });

  it("spielt nur in Szenen mit offener Seite und wartet nicht auf die erste", async () => {
    const test = await setup();
    const irl = await test.connect("irl");
    await test.enqueue("only-irl");
    // The alarm tick must wake up for it, too.
    expect(await runInDurableObject(test.stub, (object) =>
      (object as unknown as { queuedWork(): { deliverable: boolean } }).queuedWork().deliverable)).toBe(true);
    await test.deliver(irl);
    expect(irl.packets).toHaveLength(1);
    expect((await test.render("only-irl")).overlays).toEqual({ irl: "sent" });
  });

  it("bleibt in der Warteschlange, wenn nur eine Szene ohne den Alert offen ist", async () => {
    const test = await setup({ overlays: [MAIN] });
    const irl = await test.connect("irl");
    await test.enqueue("elsewhere");
    await test.deliver(irl);
    expect(irl.packets).toEqual([]);
    expect(await test.row("elsewhere")).toMatchObject({ status: "queued" });
  });

  it("nimmt beim Replay die Szenen von heute, nicht die des Originals", async () => {
    const test = await setup();
    const main = await test.connect();
    const irl = await test.connect("irl");
    await test.enqueue("original");
    await test.deliver(main, irl);
    const alert = main.alerts()[0]!;
    for (const page of [irl, main]) {
      page.socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    }
    await vi.waitFor(async () => expect(await test.row("original")).toMatchObject({ status: "done", deadline_at: null }));
    await test.close(irl);

    const { message_id: replay } = await test.request(`/events/${alert.id}/replay`, "POST", {}, 202) as { message_id: string };
    expect(await test.render(replay)).not.toHaveProperty("overlays");
    await test.deliver(main);
    expect(main.packets).toHaveLength(2);
    expect((await test.render(replay)).overlays).toEqual({ main: "sent" });
  });
});

describe("Wechsel eines Ziels in der Vorbereitung", () => {
  it.each(["main", "irl"])("sendet an die heutigen Seiten, wenn das Ziel in %s wechselt", async (changing) => {
    const test = await setup();
    const old = await test.connect(changing);
    const staying = await test.connect(changing === "main" ? "irl" : "main");
    const work = await test.prepare("changed");
    const fresh = await test.connect(changing);
    await work.finish(old, staying, fresh);

    expect([old, staying, fresh].map((page) => page.packets.length)).toEqual([0, 1, 1]);
    expect(await test.row("changed")).toMatchObject({ status: "playing", phase: "sent" });
    expect((await test.render("changed")).overlays).toEqual({ main: "sent", irl: "sent" });
    // `owner_gen` belongs to the first of the targets that got the alert.
    const mainGen = (await test.attachments()).filter(({ overlay }) => !overlay)
      .sort((a, b) => b.helloAt - a.helloAt)[0]!.ownerGen;
    expect((await test.row("changed")).owner_gen).toBe(mainGen);
  });

  it("legt zurück, wenn kein reserviertes Ziel mehr da ist", async () => {
    const test = await setup();
    const before = [await test.connect(), await test.connect("irl")];
    const work = await test.prepare("all-changed");
    const after = [await test.connect(), await test.connect("irl")];
    await work.finish(...before, ...after);

    expect([...before, ...after].map((page) => page.packets.length)).toEqual([0, 0, 0, 0]);
    expect(await test.row("all-changed")).toMatchObject({ status: "queued", phase: null, deadline_at: null,
      delivery_id: null, owner_gen: null });
    const render = await test.render("all-changed");
    expect(render).toMatchObject({ reason: "owner_changed" });
    expect(render).not.toHaveProperty("overlays");
  });

  it("legt zurück, wenn ein neues Ziel Sprachteile nicht kann", async () => {
    const test = await setup({ ordered: true });
    const main = await test.connect();
    const old = await test.connect("irl");
    const work = await test.prepare("parts-lost");
    const fresh = await test.connect("irl", ["trim", "after_voice"]);
    await work.finish(main, old, fresh);

    expect([main, old, fresh].map((page) => page.packets.length)).toEqual([0, 0, 0]);
    expect(await test.row("parts-lost")).toMatchObject({ status: "queued" });
    expect(await test.render("parts-lost")).toMatchObject({ reason: "owner_changed" });

    await test.deliver(main, old, fresh);
    expect([main, old, fresh].map((page) => page.packets.length)).toEqual([1, 0, 1]);
    for (const alert of [main.alerts()[0]!, fresh.alerts()[0]!]) expect(alert.scene).not.toHaveProperty("voice_order");
  });
});

describe("Ende einer Zustellung an mehrere Szenen", () => {
  it("wartet auf das zweite Ziel", async () => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    await test.instance.setAlarmSuppressionForTest(false);
    await test.report(main, "started", alert);
    await test.report(irl, "started", alert);
    await test.report(main, "done", alert);
    const deadlineAt = Number((await test.row("current")).deadline_at);
    expect(await test.row("current")).toMatchObject({ status: "done", phase: null, started_seen: 1 });
    expect(await test.render("current")).toMatchObject({ reason: "ok", overlays: { main: "done", irl: "started" } });
    expect(await test.instance.getAlarmForTest()).toBe(deadlineAt);
    await test.expectTaken(main, irl);

    await test.report(irl, "done", alert);
    // The next alert is due at once, not only at the deadline.
    expect(await test.instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
    expect(await test.render("current")).toMatchObject({ reason: "ok", overlays: { main: "done", irl: "done" } });
    await test.expectFree(main, irl);
    // The end is noted once in the history.
    const history = JSON.parse(String((await test.row("current")).history)) as Array<{ status: string }>;
    expect(history.filter(({ status }) => status === "done")).toHaveLength(1);
  });

  it("endet an der Frist, wenn ein Ziel nie meldet", async () => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    await test.report(irl, "started", alert);
    await test.report(irl, "done", alert);
    await test.expectTaken(main, irl);
    const before = await test.render("current");
    await test.passDeadline();
    expect(await test.row("current")).toMatchObject({ status: "done", phase: null, deadline_at: null });
    expect(await test.render("current")).toEqual(before);
    await test.expectFree(main, irl);
  });

  describe.each(["close", "error"] as const)("ein getrenntes Ziel hält die Bühne bis zur Frist, über %s", (how) => {
    it.each(["vor", "nach"])("%s dem done des anderen", async (when) => {
      const test = await setup();
      const { main, irl, alert } = await test.playing();
      if (when === "vor") await test.breakOff(irl, how);
      await test.report(main, "done", alert);
      if (when === "nach") await test.breakOff(irl, how);
      expect((await test.render("current")).overlays).toEqual({ main: "done", irl: "sent" });
      await test.expectTaken(main);
      await test.passDeadline();
      expect(await test.row("current")).toMatchObject({ status: "done", deadline_at: null });
      await test.expectFree(main);
    });

    it("oder bis es mit neuer Verbindung fertig meldet", async () => {
      const test = await setup();
      const { main, irl, alert } = await test.playing();
      await test.breakOff(irl, how);
      await test.report(main, "done", alert);
      const back = await test.connect("irl");
      await test.expectTaken(main, back);
      await test.report(back, "done", alert);
      await test.expectFree(main, back);
      expect(back.packets).toHaveLength(1);
    });
  });

  describe("sendet nach verlorener Quittung nie ein zweites Mal", () => {
    it.each([
      ["das einzige Ziel reißt vor started ab", [MAIN], "expired"],
      ["eines von zweien reißt ab", [MAIN, IRL], "done"],
      ["started kommt erst nach dem Abriss des anderen", [MAIN, IRL], "failed"]
    ] as const)("%s", async (_name, overlays, status) => {
      const test = await setup({ overlays: [...overlays] });
      const main = await test.connect();
      const irl = await test.connect("irl");
      await test.enqueue("current");
      await test.enqueue("next");
      await test.deliver(main, irl);
      const alert = main.alerts()[0]!;
      const gone = overlays.length === 1 ? main : irl;
      await test.close(gone);
      if (status === "failed") await test.report(main, "started", alert);
      if (status === "done") await test.report(main, "done", alert);
      const back = await test.connect(gone === main ? "main" : "irl");
      const open = [gone === main ? irl : main, back];
      await test.expectTaken(...open);
      await test.passDeadline();
      expect(await test.row("current")).toMatchObject({ status, deadline_at: null });
      await test.deliver(...open);

      const received = [main, irl, back].flatMap((page) => page.alerts());
      expect(received.filter(({ id }) => id === alert.id)).toHaveLength(overlays.length);
      expect(received.filter(({ id }) => id !== alert.id)).toHaveLength(overlays.length);
    });
  });

  it.each([["error", "ok"], ["ok", "error"]])("Fehler auf einer Seite, gespielt auf der anderen: %s, dann %s", async (first, second) => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    await test.report(main, "started", alert);
    await test.report(main, "done", alert, first);
    expect(await test.row("current")).toMatchObject(first === "ok" ? { status: "done", phase: null }
      : { status: "playing", phase: "sent" });
    expect(await test.render("current")).toMatchObject({ reason: first === "ok" ? "ok" : "stage_error" });
    await test.expectTaken(main, irl);
    await test.report(irl, "done", alert, second);
    expect(await test.row("current")).toMatchObject({ status: "done", phase: null, deadline_at: null });
    expect(await test.render("current")).toMatchObject({ reason: "ok" });
    await test.expectFree(main, irl);
  });

  it.each(["meldet auch einen Fehler", "schweigt"])("Fehler auf einer Seite, die andere %s", async (other) => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    await test.report(main, "done", alert, "error");
    await test.expectTaken(main, irl);
    if (other === "schweigt") await test.passDeadline();
    else await test.report(irl, "done", alert, "error");
    expect(await test.row("current")).toMatchObject({ status: "failed", phase: null, deadline_at: null });
    expect(await test.render("current")).toMatchObject({ reason: "stage_error" });
    // The event log takes the reason from the history.
    expect((JSON.parse(String((await test.row("current")).history)) as unknown[]).at(-1))
      .toMatchObject({ status: "failed", reason: "stage_error" });
    await test.expectFree(main, irl);
  });

  it.each([
    ["started und done", ["started", "done"]], ["nur done", ["done"]]
  ] as const)("dieselbe Seite nach einer neuen Verbindung: %s", async (_name, reports) => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    await test.report(main, "done", alert);
    const again = await test.connect("irl");
    for (const t of reports) {
      await test.expectTaken(main, irl, again);
      await test.report(again, t, alert);
    }
    await test.expectFree(main, again);
    // The old connection is still open, but no longer the page of its scene.
    expect(irl.packets).toHaveLength(1);
  });

  it("ein verspätetes started öffnet kein fertiges Ziel", async () => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    const again = await test.connect();
    await test.report(again, "done", alert);
    const before = await test.row("current");
    await test.report(main, "started", alert);
    await test.report(main, "done", alert, "error");
    expect(await test.row("current")).toEqual(before);
    expect((await test.render("current")).overlays).toEqual({ main: "done", irl: "sent" });
    // Still open: it answers.
    await test.settle(main);
    await test.report(irl, "done", alert);
    await test.expectFree(again, irl);
  });

  it("vergisst über einen Neustart nicht, wer fertig ist", async () => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    await test.report(main, "done", alert);
    await evictDurableObject(test.stub);
    await test.instance.setDeliveryOverlaysForTest([MAIN, IRL]);
    await test.instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    expect((await test.render("current")).overlays).toEqual({ main: "done", irl: "sent" });
    await test.expectTaken(main, irl);
    await test.report(irl, "done", alert);
    await test.expectFree(main, irl);
  });

  it("ein spätes done ändert den nächsten Alert nicht", async () => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    await test.report(main, "done", alert);
    await test.passDeadline();
    await test.expectFree(main, irl);
    const [ended, running] = [await test.row("current"), await test.row("next")];
    await test.report(irl, "started", alert);
    await test.report(irl, "done", alert);
    // Not even under the number of the running one.
    await test.report(irl, "done", { ...alert, id: String(running.seq) });
    expect(await test.row("current")).toEqual(ended);
    expect(await test.row("next")).toEqual(running);
    expect((await test.render("next")).overlays).toEqual({ main: "sent", irl: "sent" });
    await test.settle(irl);
  });

  it("eine Seite kommt mittendrin dazu", async () => {
    const test = await setup();
    const main = await test.connect();
    await test.enqueue("current");
    await test.enqueue("next");
    await test.deliver(main);
    const alert = main.alerts()[0]!;
    const irl = await test.connect("irl");
    await test.expectTaken(main, irl);
    // Its scene is no target, so its report does not count.
    await test.report(irl, "done", alert);
    expect((await test.render("current")).overlays).toEqual({ main: "sent" });
    await test.expectTaken(main, irl);
    await test.report(main, "done", alert);
    await test.expectFree(main, irl);
    expect(irl.packets).toHaveLength(1);
  });

  it("die Seite einer weiteren Szene wird nicht als fremd geschlossen", async () => {
    const test = await setup();
    const { main, irl, alert } = await test.playing();
    const again = await test.connect("irl");
    const wrong = { ...alert, delivery_id: "unknown" };
    await test.report(again, "done", wrong);
    await test.report(main, "done", wrong);
    await test.settle(main, again);
    // The one that is not the page of its scene any more is closed.
    await test.report(irl, "done", wrong);
    await vi.waitFor(() => expect(irl.socket.readyState).toBe(WebSocket.CLOSED));
    expect((await test.render("current")).overlays).toEqual({ main: "sent", irl: "sent" });
  });

  it("führt Zusatzaktionen nur einmal aus", async () => {
    const test = await setup();
    await test.instance.setLegacyRuleActionsForTest(test.ruleId, [{ type: "counter", counter: "spenden", delta: 1 }],
      [{ weight_pct: 100, actions: [{ type: "alert", alert_id: test.alertId }] }]);
    const { main, irl, alert } = await test.playing(false);
    const count = () => runInDurableObject(test.stub, (_instance, state) => state.storage.sql.exec<{ value: number }>(
      "SELECT value FROM counter WHERE name = 'spenden'").toArray()[0]?.value ?? 0);
    await test.instance.runFxForTest();
    const counted = await count();
    expect(counted).toBe(2);
    await test.report(main, "done", alert);
    await test.instance.runFxForTest();
    await test.report(irl, "done", alert);
    await test.instance.runFxForTest();
    expect(await count()).toBe(counted);
    expect(await test.row("current")).toMatchObject({ status: "done", fx_pending: 0 });
  });
});

describe("hello einer weiteren Szene", () => {
  it("behält ownerGen und Merker des Vorladens über ein zweites hello", async () => {
    const test = await setup();
    const main = await test.connect();
    const irl = await test.connect("irl");
    await runInDurableObject(test.stub, (_instance, state) => {
      const socket = state.getWebSockets("overlay").find((candidate) =>
        (candidate.deserializeAttachment() as Attachment).overlay === "irl")!;
      socket.serializeAttachment({ ...socket.deserializeAttachment() as Attachment, prefetchKey: "loaded" });
    });
    const irlPage = async () => (await test.attachments()).find(({ overlay }) => overlay === "irl")!;
    const { ownerGen } = await irlPage();
    await test.sayHello(irl);
    expect(await irlPage()).toMatchObject({ ownerGen, prefetchKey: "loaded" });

    // An older page of the scene that takes over is new, and so is every page that comes later.
    const other = await test.connect("irl");
    await test.sayHello(irl);
    const gens = (await test.attachments()).map((attachment) => attachment.ownerGen);
    expect(new Set(gens).size).toBe(3);
    await test.settle(main, other);
  });

  it.each([["irl", "main"], ["main", "irl"]] as const)("vergibt nach einem zweiten hello in %s keine ownerGen doppelt", async (first, second) => {
    const test = await setup();
    const staying = await test.connect(first);
    const leaving = await test.connect(second);
    const used = (await test.attachments()).map(({ ownerGen }) => ownerGen);
    await test.sayHello(staying);
    await test.close(leaving);
    await test.connect(second);
    const fresh = (await test.attachments()).sort((a, b) => b.helloAt - a.helloAt)[0]!;
    expect(used).not.toContain(fresh.ownerGen);
  });

  it("hält das Ziel in der Vorbereitung", async () => {
    const test = await setup();
    const old = await test.connect();
    const irl = await test.connect("irl");
    const work = await test.prepare("hello-again");
    await test.sayHello(irl);
    const fresh = await test.connect();
    await work.finish(old, irl, fresh);
    expect([old, irl, fresh].map((page) => page.packets.length)).toEqual([0, 1, 1]);
  });

  it("nimmt der ersten Szene den Topfi-Abgleich nicht weg", async () => {
    const test = await setup();
    const irl = await test.connect("irl");
    const older = await test.connect();
    const newer = await test.connect();
    const ownerAt = (await test.instance.ownerHelloAtForTest("overlay"))!;
    await test.settle(older, newer);
    const configs = () => older.messages.filter((message) => message.t === "topfi_config").length;
    const before = configs();
    // The newer page falls silent; the next thing the channel hears is the other scene.
    await test.instance.setAutoResponseFreshnessForTest(ownerAt, false);
    await test.sayHello(irl);
    await test.settle(older);
    expect(configs()).toBe(before + 1);
  });
});

describe("Ersatz-Alert", () => {
  it("der Ersatz-Alert von Topfi geht an beide Szenen", async () => {
    const test = await setup();
    await test.instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `v1:${"A".repeat(43)}=`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
    expect(await test.instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
    await test.request("/topfi", "PUT", { enabled: true }, 200);
    await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
    await test.instance.setFetchFixturesForTest([
      { path: "/api/v1/status", body: { ready: true, reason: null, busy: false, current_job: null, budget: { available: true } } },
      { path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
        body: { reason: "unsupported_type", fallback: "allowed" } },
      { path: "/helix/users", body: { data: [] } }
    ]);
    const main = await test.connect();
    const irl = await test.connect("irl");
    await test.enqueue("fallback", false);
    // Status, then the refused event: the fallback goes out in the same step, not through the queue.
    await test.instance.processTopfiForTest();
    await test.instance.processTopfiForTest();
    await test.settle(main, irl);

    expect([main.packets.length, irl.packets.length]).toEqual([1, 1]);
    expect(irl.alerts()[0]!.delivery_id).toBe(main.alerts()[0]!.delivery_id);
    expect(irl.alerts()[0]!.scene.place).toEqual(IRL_PLACE);
    expect(await test.render("fallback")).toMatchObject({ overlays: { main: "sent", irl: "sent" } });
  });
});
