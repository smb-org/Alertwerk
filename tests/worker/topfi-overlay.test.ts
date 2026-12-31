import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventsUsingTopfi, isForTopfi, topfiOverlay, topfiSceneSize } from "../../src/channel/overlays/topfi";
import type { OverlayContext } from "../../src/channel/overlays/read";
import { deleteOverlay, type OverlayStoreContext } from "../../src/channel/overlays/store";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import { topfiFrameSource, topfiScenePlacement } from "../../src/stage";
import { testActor } from "./actor";
import { cleanupDeliveryTests, setup } from "./delivery-fixtures";
import { addOverlay, openPage, placeAlert, removeOverlay, type OverlayPage } from "./overlays-fixtures";

// Topfi is in exactly one scene: only its page gets the widget, the state of the stage, and is heard.

const sockets = new Set<WebSocket>();
afterEach(async () => {
  for (const socket of sockets) { try { socket.close(); } catch { /* Closed by the test. */ } }
  sockets.clear();
  await cleanupDeliveryTests();
});

const OVERLAY_URL = "https://topfi.example/widget#key=fixture-widget-key";
const EMBED = { x: 1245, foot: 818, size: 510, subtitles: true };
const MAIN_SIZE = { w: 1920, h: 1080 };
const JOB = "job_abcdefgh";
const READY = { path: "/api/v1/status",
  body: { ready: true, reason: null, busy: false, current_job: null, budget: { available: true } } };
const NO_AVATAR = { path: "/helix/users", body: { data: [] } };
const REFUSED = { path: "/api/v1/events", status: 422, headers: { "content-type": "application/problem+json" },
  body: { reason: "unsupported_type", fallback: "allowed" } };

interface TopfiObject {
  getWebSockets(role: string): WebSocket[];
}
type Sent = Record<string, unknown> & { t: string };

/** A channel with Topfi switched on and the further scenes `irl` and `gaming`; `overlay` names the scene it is in. */
async function channel(overlay: "main" | "irl" | "none" = "irl") {
  const test = await setup();
  await test.instance.setDeliveryOverlaysForTest(null);
  const irl = await addOverlay(test.channelId, { name: "IRL" });
  const gaming = await addOverlay(test.channelId, { name: "Gaming", w: 1000, h: 2000 });
  await test.instance.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `v1:${"A".repeat(43)}=`,
    TOPFI_ALLOWED_ORIGINS: "https://topfi.example" });
  expect(await test.instance.setTopfiSecret({ overlay_url: OVERLAY_URL, api_url: "https://topfi.example",
    api_key: "fixture-api-key" }, testActor)).toMatchObject({ ok: true });
  await test.request("/topfi", "PUT", { enabled: true }, 200);

  const inObject = <T>(run: (object: TopfiObject, state: DurableObjectState) => T | Promise<T>): Promise<T> =>
    runInDurableObject(test.stub, (object, state) => run(object as unknown as TopfiObject, state));
  const readKv = (key: string): Promise<string | null> => inObject((_object, { storage }) =>
    storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null);
  const setOverlay = (key: string): Promise<void> => inObject((_object, { storage }) => {
    storage.sql.exec("UPDATE kv SET value = json_set(value, '$.overlay', ?) WHERE key = 'topfi'", key);
  });
  const move = async (key: string): Promise<void> => {
    await test.request("/topfi/overlay", "PUT", { overlay: key }, 200);
    await test.instance.drainBackgroundWorkForTest();
  };
  /** What a move must leave alone when it is refused. */
  const stored = async (): Promise<unknown> => [await readKv("topfi"), await readKv("topfi_overlay_config_version"),
    await inObject((_object, { storage }) => storage.sql.exec("SELECT COUNT(*) AS entries FROM change_entry").one().entries)];
  const settle = async (...pages: OverlayPage[]): Promise<void> => {
    await test.instance.drainBackgroundWorkForTest();
    for (const page of pages) await page.settle();
  };
  const hello = async (page: OverlayPage): Promise<void> => {
    page.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await settle(page);
    await settle(page);
  };
  const open = async (token: string, sayHello = true): Promise<OverlayPage> => {
    const page = await openPage((request) => test.instance.fetch(request), token, { hello: false });
    sockets.add(page.socket);
    if (sayHello) await hello(page);
    return page;
  };
  /** Closes a page and waits until the object has noticed. */
  const close = async (page: OverlayPage): Promise<void> => {
    const before = await inObject((object) => object.getWebSockets("overlay").length);
    page.socket.close(1000, "gone");
    await vi.waitFor(async () => expect(await inObject((object) => object.getWebSockets("overlay").length)).toBe(before - 1));
    await test.instance.drainBackgroundWorkForTest();
  };
  const helloAts = (): Promise<number[]> => inObject((object) => object.getWebSockets("overlay")
    .map((socket) => (socket.deserializeAttachment() as { helloAt: number }).helloAt).sort((a, b) => a - b));
  const html = async (path: string): Promise<{ body: string; policy: string }> => {
    const response = await handleRequest(new Request(`https://alertwerk.test${path}`), env as unknown as WorkerEnvironment);
    expect(response.status).toBe(200);
    return { body: await response.text(), policy: response.headers.get("content-security-policy")! };
  };
  const relay = (page: OverlayPage, value: Record<string, unknown>): void =>
    page.socket.send(JSON.stringify({ t: "topfi_msg", ...value }));
  /** An event Topfi has accepted. */
  const delegate = async (id: string): Promise<{ eventId: string; deadlineAt: number }> => {
    await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
    await test.instance.setFetchFixturesForTest([READY]);
    await test.enqueue(id, false);
    await test.instance.processTopfiForTest();
    const eventId = String((await test.row(id)).topfi_id);
    await test.instance.setFetchFixturesForTest([{ path: "/api/v1/events", status: 202, body: { id: JOB, event_id: eventId,
      event_type: "channel.cheer", state: "accepted", latest_end_at: new Date(Date.now() + 60_000).toISOString(),
      sent_to_widget: true } }]);
    await test.instance.processTopfiForTest();
    const row = await test.row(id);
    expect(row).toMatchObject({ status: "delegated", deadline_at: expect.any(Number) });
    return { eventId, deadlineAt: Number(row.deadline_at) };
  };
  if (overlay !== "none") await setOverlay(overlay === "irl" ? irl.key : "main");
  return { ...test, irl, gaming, inObject, readKv, setOverlay, move, stored, settle, hello, open, close, helloAts, html, relay, delegate };
}

/** The messages about Topfi since the last call, in their order. */
const topfiOf = (page: OverlayPage): Sent[] => {
  const isTopfi = ({ t }: Sent): boolean => ["topfi_config", "stage_expect", "stage_clear"].includes(t);
  const sent = (page.messages as Sent[]).filter(isTopfi);
  page.messages.splice(0, page.messages.length, ...(page.messages as Sent[]).filter((message) => !isTopfi(message)));
  return sent;
};
const srcFor = (scene: { w: number; h: number }): string => topfiFrameSource({ overlayUrl: OVERLAY_URL, embed: EMBED, scene });
const config = (scene: { w: number; h: number }, src: string | null): unknown =>
  ({ t: "topfi_config", version: expect.any(Number), src, scene });
const removal = (scene: { w: number; h: number }): unknown[] => [{ t: "stage_clear" }, config(scene, null)];
const widget = (scene: { w: number; h: number }): unknown[] => [{ t: "stage_clear" }, config(scene, srcFor(scene))];
const IRL_SIZE = { w: 1280, h: 720 };

describe("Die Seite einer Szene", () => {
  it.each(["none", "main"] as const)("hat Topfi in der ersten Szene, solange nichts anderes gespeichert ist (%s)", async (stored) => {
    const test = await channel(stored);
    const main = await test.html(`/o/${test.mainToken}`);
    expect(main.policy).toContain("frame-src https: https://topfi.example;");
    expect(main.body).toContain('<iframe id="topfi"');
    const irl = await test.html(`/s/${test.irl.token}`);
    expect(irl.policy).toContain("frame-src https:;");
    expect(irl.body).not.toMatch(/<iframe|fixture-widget-key/u);
  });

  it("trägt iframe, Adresse und Herkunft in der CSP nur in der Szene von Topfi, in deren Größe", async () => {
    const test = await channel();
    const irl = await test.html(`/s/${test.irl.token}`);
    expect(irl.policy).toContain("frame-src https: https://topfi.example;");
    expect(irl.body).toContain(`src="${srcFor(IRL_SIZE).replaceAll("&", "&amp;")}"`);
    expect(irl.body).toContain("width:1280px;height:720px");
    for (const path of [`/o/${test.mainToken}`, `/s/${test.gaming.token}`]) {
      const { body, policy } = await test.html(path);
      expect(policy, path).toContain("frame-src https:;");
      expect(body, path).not.toMatch(/<iframe|fixture-widget-key/u);
    }
  });

  it("hat Topfi wieder in der ersten Szene, wenn es seine nicht mehr gibt, und nirgends, wenn er aus ist", async () => {
    const test = await channel();
    await removeOverlay(test.channelId, test.irl.key);
    expect((await test.html(`/o/${test.mainToken}`)).policy).toContain("frame-src https: https://topfi.example;");
    await test.setOverlay(test.gaming.key);
    await test.request("/topfi", "PUT", { enabled: false }, 200);
    for (const path of [`/o/${test.mainToken}`, `/s/${test.gaming.token}`]) {
      expect((await test.html(path)).policy, path).toContain("frame-src https:;");
    }
  });
});

describe("Topfi in einer weiteren Szene", () => {
  it("gibt die Adresse nur der Seite dieser Szene", async () => {
    const test = await channel();
    const [main, irl, gaming] = [await test.open(test.mainToken), await test.open(test.irl.token), await test.open(test.gaming.token)];
    await test.settle(main, irl, gaming);
    expect(topfiOf(irl)).toEqual(widget(IRL_SIZE));
    expect(topfiOf(main)).toEqual(removal(IRL_SIZE));
    expect(topfiOf(gaming)).toEqual(removal(IRL_SIZE));
  });

  it("verwirft topfi_msg der ersten Szene, ohne ihre Seite zu trennen", async () => {
    const test = await channel();
    const [irl, main] = [await test.open(test.irl.token), await test.open(test.mainToken)];
    const { eventId } = await test.delegate("job");
    test.relay(main, { type: "ready" });
    test.relay(main, { type: "done", event_id: eventId, job_id: JOB });
    await test.settle(main);
    expect(await test.readKv("topfi_stage")).toBeNull();
    expect((await test.row("job")).deadline_at).toEqual(expect.any(Number));
    expect(main.closed).toEqual([]);

    test.relay(irl, { type: "ready" });
    test.relay(irl, { type: "done", event_id: eventId, job_id: JOB });
    await vi.waitFor(async () => expect(await test.row("job")).toMatchObject({ status: "delegated", deadline_at: null }));
    expect(JSON.parse((await test.readKv("topfi_stage"))!)).toMatchObject({ state: "ready" });
  });

  it("kündigt einen Auftrag nur der Seite von Topfi an, auch bei einem hello währenddessen", async () => {
    const test = await channel();
    const [irl, main] = [await test.open(test.irl.token), await test.open(test.mainToken)];
    topfiOf(irl); topfiOf(main);
    const { eventId, deadlineAt } = await test.delegate("job");
    await test.settle(irl, main);
    expect(topfiOf(irl).at(-1)).toEqual({ t: "stage_expect", event_id: eventId, job_id: JOB, deadline_at: deadlineAt });
    expect(topfiOf(main).map(({ t }) => t)).not.toContain("stage_expect");
    await test.hello(main);
    expect(topfiOf(main)).toEqual(removal(IRL_SIZE));
    expect(topfiOf(irl)).toEqual([]);
    await test.hello(irl);
    expect(topfiOf(irl)).toEqual([{ t: "stage_expect", event_id: eventId, job_id: JOB, deadline_at: deadlineAt },
      config(IRL_SIZE, srcFor(IRL_SIZE))]);
  });

  it("gleicht beim Wechsel der Seite in seiner Szene ab, beim Schließen und beim Verstummen", async () => {
    const test = await channel();
    const older = await test.open(test.irl.token);
    const newer = await test.open(test.irl.token);
    topfiOf(older); topfiOf(newer);
    await test.close(newer);
    await test.settle(older);
    expect(topfiOf(older)).toEqual(widget(IRL_SIZE));

    const silent = await test.open(test.irl.token);
    const silentAt = (await test.helloAts()).at(-1)!;
    const main = await test.open(test.mainToken);
    topfiOf(older);
    await test.instance.setAutoResponseFreshnessForTest(silentAt, false);
    // The next thing the channel hears is another scene.
    await test.hello(main);
    await test.settle(older, silent);
    expect(topfiOf(older)).toEqual(widget(IRL_SIZE));
  });

  it.each(["processQueuedAlertForTest", "nextWakeForTest"] as const)("bemerkt den Wechsel auch ohne Nachricht (%s)", async (how) => {
    const test = await channel();
    const older = await test.open(test.irl.token);
    await test.open(test.irl.token);
    const silentAt = (await test.helloAts()).at(-1)!;
    // An alert that waits, but only in the first scene: planning has nothing to do with the scene of Topfi.
    if (how === "nextWakeForTest") await test.enqueue("waiting");
    topfiOf(older);
    await test.instance.setAutoResponseFreshnessForTest(silentAt, false);
    if (how === "nextWakeForTest") await test.instance.setAlarmSuppressionForTest(false);
    await (test.instance as unknown as Record<typeof how, (now: number) => Promise<void>>)[how](Date.now());
    await test.settle(older);
    expect(topfiOf(older)).toEqual(widget(IRL_SIZE));
  });

  it("bleibt von den Seiten der ersten Szene unberührt", async () => {
    const test = await channel();
    const irl = await test.open(test.irl.token);
    const older = await test.open(test.mainToken);
    const newer = await test.open(test.mainToken);
    topfiOf(irl); topfiOf(older);
    await test.close(newer);
    await test.hello(older);
    await test.close(older);
    await test.settle(irl);
    expect(topfiOf(irl)).toEqual([]);
  });

  it("gleicht nach dem Schlaf des Objekts seine Seite ab, nicht die der ersten Szene", async () => {
    const test = await channel();
    const [irl, main] = [await test.open(test.irl.token), await test.open(test.mainToken)];
    topfiOf(irl); topfiOf(main);
    await evictDurableObject(test.stub);
    await test.instance.processQueuedAlertForTest();
    await test.settle(irl, main);
    expect(topfiOf(irl)).toHaveLength(2);
    expect(topfiOf(main)).toEqual([]);
  });

  it("fragt für den OBS-Szenenwechsel weiter die Seite der ersten Szene", async () => {
    const test = await channel();
    const [main, irl] = [await test.open(test.mainToken), await test.open(test.irl.token)];
    await test.instance.setLegacyRuleActionsForTest(test.ruleId, [{ type: "obs_scene", scene: "Pause" }],
      [{ weight_pct: 100, actions: [{ type: "alert", alert_id: test.alertId }] }]);
    await test.enqueue("obs", false);
    await test.instance.runFxForTest();
    await test.settle(main, irl);
    const asked = main.messages.filter(({ t }) => t === "obs");
    expect(asked).toHaveLength(1);
    expect(irl.messages.filter(({ t }) => t === "obs")).toEqual([]);
    main.socket.send(JSON.stringify({ t: "fx_result", id: asked[0]!.id, ok: true }));
    await vi.waitFor(async () => expect(JSON.parse(String((await test.row("obs")).plan)).actions)
      .toContainEqual(expect.objectContaining({ type: "obs_scene", state: "done" })));
    expect([main.closed, irl.closed]).toEqual([[], []]);
  });

  it("rechnet den Platz mit der Größe seiner Szene, beim Lesen und beim Speichern", async () => {
    const test = await channel();
    const read = async (): Promise<unknown> =>
      (await test.instance.fetch(new Request("https://channel.internal/topfi"))).json();
    expect(await read()).toMatchObject({ scene_place: topfiScenePlacement(EMBED, IRL_SIZE) });
    await test.setOverlay(test.gaming.key);
    const { x, y, sw } = topfiScenePlacement(EMBED, MAIN_SIZE);
    await test.request(`/overlays/${test.gaming.key}/content`, "PUT", { topfi: { x: { from: x, to: 50 } } }, 204);
    expect(await read()).toMatchObject({ scene_place: { scene: { w: 1000, h: 2000 }, x: 50, y, sw } });
    expect(JSON.parse((await test.readKv("topfi"))!)).toMatchObject({ overlay: test.gaming.key });
  });
});

describe("Platz von Topfi mit der gemeinten Szene", () => {
  it("wird abgelehnt, wenn Topfi inzwischen in einer anderen Szene liegt, auch bei gleichen Koordinaten", async () => {
    const test = await channel("main");
    const { x, y, sw } = topfiScenePlacement(EMBED, MAIN_SIZE);
    const gesture = { topfi: { x: { from: x, to: 50 } } };
    await test.move(test.irl.key);
    // The other scene has the same format, so the coordinates alone do not tell.
    expect(topfiScenePlacement(EMBED, IRL_SIZE)).toMatchObject({ x, y, sw });
    const before = await test.stored();
    expect(await test.request("/overlays/main/content", "PUT", gesture, 409)).toEqual({ error: "revision_conflict", kind: "topfi" });
    expect(await test.stored()).toEqual(before);
    await test.request(`/overlays/${test.irl.key}/content`, "PUT", gesture, 204);
    expect(await test.request("/topfi", "GET", undefined, 200)).toMatchObject({ scene_place: { x: 50, y, sw } });
  });

  it("nimmt die Route für die Einstellungen keinen Platz und keine Szene mehr an", async () => {
    const test = await channel("main");
    const before = await test.stored();
    const place = { x: 50, y: 10, sw: 20 };
    for (const body of [{ scene_place: { x: 50 } }, { expected_scene_place: place }, { expected_overlay: "main" },
      { enabled: true, expected_overlay: "main" }]) {
      expect(await test.request("/topfi", "PUT", body, 400))
        .toEqual({ error: "validation_failed", fields: [{ field: "topfi", code: "shape" }] });
    }
    expect(await test.stored()).toEqual(before);
  });
});

describe("Ersatz-Alert, während Topfi in einer weiteren Szene liegt", () => {
  it.each([["ist nicht bereit", [{ path: "/api/v1/status", status: 503, body: {} }]], ["lehnt ab", [READY, REFUSED]]] as const)(
    "spielt in den Szenen des Alerts, wenn Topfi %s", async (_name, answers) => {
      const test = await channel();
      await placeAlert(test.channelId, test.gaming.key, test.alertId, { x: 5, y: 60, sw: 30 });
      const [main, irl, gaming] = [await test.open(test.mainToken), await test.open(test.irl.token), await test.open(test.gaming.token)];
      await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
      await test.instance.setFetchFixturesForTest([...answers, NO_AVATAR]);
      await test.enqueue("fallback", false);
      for (let step = 0; step < 3; step += 1) await test.instance.processTopfiForTest();
      await test.instance.processQueuedAlertForTest();
      await test.settle(main, irl, gaming);
      expect([main, irl, gaming].map((page) => page.messages.filter(({ t }) => t === "alert").length)).toEqual([1, 0, 1]);
      expect(await test.render("fallback")).toMatchObject({ topfi: { fallback: true },
        overlays: { main: "sent", [test.gaming.key]: "sent" } });
    });

  it("spielt nach einem Abbruch, den das Widget seiner Szene meldet", async () => {
    const test = await channel();
    const [main, irl] = [await test.open(test.mainToken), await test.open(test.irl.token)];
    const { eventId } = await test.delegate("discarded");
    const discard = { type: "discarded", event_id: eventId, job_id: JOB, reason: "start_timeout", sent_to_widget: false };
    test.relay(main, discard);
    await test.settle(main);
    expect(await test.row("discarded")).toMatchObject({ status: "delegated" });
    test.relay(irl, discard);
    await vi.waitFor(async () => expect(await test.row("discarded")).toMatchObject({ status: "queued" }));
    await test.instance.setFetchFixturesForTest([NO_AVATAR]);
    await test.instance.processQueuedAlertForTest();
    await test.settle(main, irl);
    expect([main, irl].map((page) => page.messages.filter(({ t }) => t === "alert").length)).toEqual([1, 0]);
  });
});

describe("Umzug", () => {
  it("nimmt allen Seiten der alten Szene das Widget und gibt es der neuen", async () => {
    const test = await channel("main");
    const [first, second] = [await test.open(test.mainToken), await test.open(test.mainToken)];
    const [irl, gaming] = [await test.open(test.irl.token), await test.open(test.gaming.token)];
    for (const page of [first, second, irl, gaming]) topfiOf(page);
    await test.move(test.irl.key);
    await test.settle(first, second, irl, gaming);
    expect(topfiOf(first)).toEqual(removal(IRL_SIZE));
    expect(topfiOf(second)).toEqual(removal(IRL_SIZE));
    expect(topfiOf(irl)).toEqual(widget(IRL_SIZE));
    expect(gaming.messages.filter(({ t }) => t === "reload")).toEqual([]);
    expect(topfiOf(gaming)).toEqual(removal(IRL_SIZE));

    test.relay(second, { type: "ready" });
    await test.settle(second);
    expect(await test.readKv("topfi_stage")).toBeNull();
    expect([first, second, irl, gaming].flatMap(({ closed }) => closed)).toEqual([]);

    await test.move("main");
    await test.settle(first, second, irl);
    expect(topfiOf(irl)).toEqual(removal(MAIN_SIZE));
    // As before: of several pages of its scene only the current one gets the address.
    expect(topfiOf(second)).toEqual(widget(MAIN_SIZE));
    expect(topfiOf(first)).toEqual([]);
  });

  it("holt es bei einer Seite nach, die beim Umzug getrennt oder noch ohne hello war", async () => {
    const test = await channel("main");
    await test.close(await test.open(test.mainToken));
    const early = await test.open(test.mainToken, false);
    await test.move(test.irl.key);
    await test.settle(early);
    expect(topfiOf(early)).toEqual([]);
    await test.hello(early);
    expect(topfiOf(early)).toEqual(removal(IRL_SIZE));
    const back = await test.open(test.mainToken);
    expect(topfiOf(back)).toEqual(removal(IRL_SIZE));
    // The scene had no page during the move.
    const irl = await test.open(test.irl.token);
    expect(topfiOf(irl)).toEqual(widget(IRL_SIZE));
  });

  it("nimmt mit der neuen Fassung jede Adresse zurück, die eine alte Seite kennt", async () => {
    const test = await channel("main");
    const main = await test.open(test.mainToken);
    const before = topfiOf(main).at(-1)!;
    expect(before.src).toBe(srcFor(MAIN_SIZE));
    await test.move(test.irl.key);
    await test.settle(main);
    // The page ignores a config that is older than what it has.
    expect(topfiOf(main).at(-1)!.version).toBeGreaterThan(before.version as number);
  });

  it("nimmt beim Abschalten jeder Seite die Adresse, der von Topfi erst nach dem Auftrag", async () => {
    const test = await channel();
    const [older, irl, main] = [await test.open(test.irl.token), await test.open(test.irl.token), await test.open(test.mainToken)];
    const { eventId } = await test.delegate("speaking");
    await test.settle(older, irl, main);
    for (const page of [older, irl, main]) topfiOf(page);
    await test.request("/topfi", "PUT", { enabled: false }, 200);
    await test.settle(older, irl, main);
    for (const page of [older, irl]) {
      expect(topfiOf(page)).toEqual([expect.objectContaining({ t: "stage_expect", event_id: eventId }), config(IRL_SIZE, null)]);
    }
    expect(topfiOf(main)).toEqual(removal(IRL_SIZE));
  });
});

describe("Verlegen über PUT /topfi/overlay", () => {
  const entries = (test: Awaited<ReturnType<typeof channel>>): Promise<Array<{ kind: string; key: string }>> =>
    test.inObject((_object, { storage }) => storage.sql.exec<{ kind: string; key: string }>(
      `SELECT element_kind AS kind, element_key AS key FROM change_element
       WHERE seq = (SELECT MAX(seq) FROM change_entry)`).toArray());

  it("schreibt Szene, Platz und Fassung mit einem Eintrag, zurück in der ersten Szene ohne Angabe", async () => {
    const test = await channel("main");
    const version = Number(await test.readKv("topfi_overlay_config_version"));
    await test.move(test.gaming.key);
    expect(JSON.parse((await test.readKv("topfi"))!)).toMatchObject({ enabled: true, overlay: test.gaming.key,
      scene_place: topfiScenePlacement(EMBED, { w: 1000, h: 2000 }) });
    expect(Number(await test.readKv("topfi_overlay_config_version"))).toBe(version + 1);
    expect(await entries(test)).toEqual([{ kind: "settings", key: "topfi" }]);

    await test.move("main");
    const back = JSON.parse((await test.readKv("topfi"))!) as Record<string, unknown>;
    expect(back).not.toHaveProperty("overlay");
    expect(back).toMatchObject({ enabled: true, scene_place: topfiScenePlacement(EMBED, MAIN_SIZE) });
    expect(Number(await test.readKv("topfi_overlay_config_version"))).toBe(version + 2);
  });

  it.each(["main", "irl"] as const)("ändert nichts, wenn Topfi schon dort liegt (%s), auch während er spricht", async (where) => {
    const test = await channel(where);
    const key = where === "irl" ? test.irl.key : "main";
    await test.delegate("job");
    const page = await test.open(where === "irl" ? test.irl.token : test.mainToken);
    topfiOf(page);
    const before = await test.stored();
    await test.move(key);
    await test.settle(page);
    expect(await test.stored()).toEqual(before);
    expect(topfiOf(page)).toEqual([]);
  });

  it("lehnt ab, solange ein Auftrag läuft, und lässt alles, wie es ist", async () => {
    const test = await channel();
    const [irl, main] = [await test.open(test.irl.token), await test.open(test.mainToken)];
    const { eventId } = await test.delegate("job");
    await test.settle(irl, main);
    topfiOf(irl); topfiOf(main);
    const before = await test.stored();
    expect(await test.request("/topfi/overlay", "PUT", { overlay: "main" }, 409)).toEqual({ error: "topfi_busy" });
    await test.settle(irl, main);
    expect(await test.stored()).toEqual(before);
    expect([topfiOf(irl), topfiOf(main)]).toEqual([[], []]);

    test.relay(irl, { type: "done", event_id: eventId, job_id: JOB });
    await vi.waitFor(async () => expect(await test.row("job")).toMatchObject({ deadline_at: null }));
    await test.move("main");
  });

  it("lehnt ab, solange ein Auftrag wartet", async () => {
    const test = await channel();
    await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
    await test.enqueue("waiting", false);
    expect(await test.row("waiting")).toMatchObject({ status: "queued" });
    const before = await test.stored();
    expect(await test.request("/topfi/overlay", "PUT", { overlay: "main" }, 409)).toEqual({ error: "topfi_busy" });
    expect(await test.stored()).toEqual(before);
  });

  it("gibt iframe, CSP und topfi_msg danach nur der neuen Szene und hält diese fest", async () => {
    const test = await channel("main");
    await test.move(test.irl.key);
    expect((await test.html(`/s/${test.irl.token}`)).policy).toContain("frame-src https: https://topfi.example;");
    expect((await test.html(`/o/${test.mainToken}`)).policy).toContain("frame-src https:;");

    const [irl, main] = [await test.open(test.irl.token), await test.open(test.mainToken)];
    const { eventId } = await test.delegate("job");
    test.relay(main, { type: "done", event_id: eventId, job_id: JOB });
    await test.settle(main);
    expect((await test.row("job")).deadline_at).toEqual(expect.any(Number));
    test.relay(irl, { type: "done", event_id: eventId, job_id: JOB });
    await vi.waitFor(async () => expect(await test.row("job")).toMatchObject({ deadline_at: null }));

    // Only the page of an owner may delete a scene; what it calls refuses the one of Topfi.
    expect(await test.inObject((object) => {
      const ctx = (object as unknown as { widgetContext(): OverlayStoreContext }).widgetContext();
      const { revision } = ctx.sql.exec<{ revision: number }>("SELECT revision FROM overlay WHERE record_id = ?", test.irl.key).one();
      return deleteOverlay(ctx, test.irl.key, { expected_revision: revision, expected_record_id: test.irl.key }, testActor, Date.now());
    })).toMatchObject({ ok: false, error: "topfi_inside", status: 409 });
  });

  it("lehnt unbekannte Szenen und Angaben ab", async () => {
    const test = await channel();
    const before = await test.stored();
    for (const body of [{ overlay: "weg" }, { overlay: 7 }, {}]) {
      expect(await test.request("/topfi/overlay", "PUT", body, 404)).toEqual({ error: "overlay_not_found" });
    }
    expect(await test.request("/topfi/overlay", "PUT", { overlay: "main", enabled: false }, 400))
      .toMatchObject({ error: "validation_failed", fields: [{ field: "enabled", code: "unknown_key" }] });
    expect(await test.stored()).toEqual(before);
  });
});

describe("Verlegen mit der gesehenen Szene", () => {
  it("zieht aus ihr um, ist am Ziel schon fertig und lehnt jede andere ab", async () => {
    const test = await channel("main");
    const put = (body: unknown, status: number): Promise<unknown> => test.request("/topfi/overlay", "PUT", body, status);
    const before = await test.stored();
    expect(await put({ overlay: test.irl.key, expected: test.gaming.key }, 409)).toEqual({ error: "revision_conflict", kind: "topfi" });
    expect(await test.stored()).toEqual(before);
    expect(await put({ overlay: test.irl.key, expected: "main" }, 200)).toEqual({ overlay: test.irl.key });
    const moved = await test.stored();
    expect(moved).not.toEqual(before);
    expect(await put({ overlay: test.irl.key, expected: "main" }, 200)).toEqual({ overlay: test.irl.key });
    expect(await test.stored()).toEqual(moved);
    for (const expected of [7, "", null]) {
      expect(await put({ overlay: "main", expected }, 400))
        .toEqual({ error: "validation_failed", fields: [{ field: "expected", code: "text" }] });
    }
    expect(await test.stored()).toEqual(moved);
  });

  it("speichert nichts, solange er beschäftigt ist, auch nicht das Widget daneben", async () => {
    const test = await channel("main");
    const widget = await test.request("/widgets", "POST", { kind: "text_image", name: "Banner" }, 201) as { id: number; record_id: string };
    const [main, irl] = [await test.open(test.mainToken), await test.open(test.irl.token)];
    await test.delegate("job");
    await test.settle(main, irl);
    const all = (): Promise<unknown> => test.inObject((_object, { storage }) => ["kv WHERE key LIKE 'topfi%'", "widget", "widget_place",
      "change_entry"].map((table) => storage.sql.exec(`SELECT * FROM ${table}`).toArray()));
    const before = await all();
    main.messages.length = 0;
    irl.messages.length = 0;
    const body = { widgets: [{ id: widget.id, record_id: widget.record_id, placed: true }], topfi: { placed: true, from: "main" } };
    expect(await test.request(`/overlays/${test.irl.key}/content`, "PUT", body, 409)).toEqual({ error: "topfi_busy" });
    await test.settle(main, irl);
    expect(await all()).toEqual(before);
    expect([main.messages, irl.messages]).toEqual([[], []]);
    expect(await test.request("/topfi/overlay", "PUT", { overlay: test.irl.key, expected: "main" }, 409)).toEqual({ error: "topfi_busy" });
    expect(await all()).toEqual(before);
  });

  it("gibt beim Speichern der Szene beiden Seiten ihre Nachricht", async () => {
    const test = await channel("main");
    const [main, irl] = [await test.open(test.mainToken), await test.open(test.irl.token)];
    topfiOf(main); topfiOf(irl);
    await test.request(`/overlays/${test.irl.key}/content`, "PUT", { topfi: { placed: true, from: "main" } }, 204);
    await test.settle(main, irl);
    expect(topfiOf(main)).toEqual(removal(IRL_SIZE));
    expect(topfiOf(irl)).toEqual(widget(IRL_SIZE));
  });
});

describe("Lesen", () => {
  it.each<[string, unknown, boolean]>([
    ["offene Aktion", { actions: [{ type: "counter" }, { type: "topfi" }] }, true],
    ["schon beim Ersatz-Alert", { actions: [{ type: "topfi" }], topfi: { local: "disabled" } }, false],
    ["nur ein Alert", { actions: [{ type: "alert" }] }, false],
    ["kein Plan", null, false],
    ["kaputter Plan", { actions: "topfi" }, false]
  ])("isForTopfi: %s", (_name, plan, expected) => expect(isForTopfi(plan)).toBe(expected));

  it("hält eine unbekannte oder unlesbare Szene für die erste", async () => {
    const test = await channel();
    await test.inObject((_object, { storage }) => {
      const read = (topfi: string | null): [string, unknown] => {
        const ctx: OverlayContext = { sql: storage.sql, readKv: () => topfi, sceneSize: () => MAIN_SIZE };
        return [topfiOverlay(ctx), topfiSceneSize(ctx)];
      };
      expect(read(JSON.stringify({ overlay: test.irl.key }))).toEqual([test.irl.key, IRL_SIZE]);
      for (const stored of [null, "null", "kaputt", "{}", '{"overlay":"main"}', '{"overlay":""}', '{"overlay":7}', '{"overlay":"weg"}']) {
        expect(read(stored), String(stored)).toEqual(["main", MAIN_SIZE]);
      }
    });
  });

  it("nennt genau die Ereignisse, die Topfi beschäftigen", async () => {
    const test = await channel();
    await test.instance.setFetchFixturesForTest([NO_AVATAR]);
    await test.enqueue("event");
    const busy = (status: string, plan: unknown, deadlineAt: number | null): Promise<string[]> =>
      test.inObject((_object, { storage }) => {
        storage.sql.exec("UPDATE event SET status = ?, plan = ?, deadline_at = ? WHERE message_id = 'event'",
          status, JSON.stringify(plan), deadlineAt);
        const { seq } = storage.sql.exec<{ seq: number }>("SELECT seq FROM event WHERE message_id = 'event'").one();
        const found = eventsUsingTopfi({ sql: storage.sql });
        expect(found.every((use) => use.kind === "event" && use.id === seq)).toBe(true);
        return found.map(({ name }) => name);
      });
    const open = { actions: [{ type: "topfi", fallback_alert_id: 1 }] };
    const local = { ...open, topfi: { local: "disabled" } };
    const later = Date.now() + 60_000;
    expect(await busy("queued", open, null)).toEqual(["queued"]);
    expect(await busy("pending_eval", open, null)).toEqual(["pending_eval"]);
    expect(await busy("delegating", open, later)).toEqual(["delegating"]);
    expect(await busy("delegated", open, later)).toEqual(["delegated"]);
    expect(await busy("failed", open, later)).toEqual(["failed"]);
    for (const [status, plan, deadlineAt] of [["queued", local, null], ["queued", { actions: [{ type: "alert" }] }, null],
      ["delegated", open, null], ["failed", open, null], ["playing", local, later], ["done", local, later],
      ["done", open, null], ["expired", open, null]] as const) {
      expect(await busy(status, plan, deadlineAt), status).toEqual([]);
    }
  });
});
