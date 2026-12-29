import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLinkId, hmacHex, linkSocketRole, signLink, signSceneLink, verifyLink } from "../../src/crypto";
import { overlayByLink, overlayExists, readOverlay, readOverlays, type OverlayContext } from "../../src/channel/overlays/read";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import { testActor } from "./actor";
import { addOverlay, openPage, removeOverlay, socketRequest, type OverlayPage } from "./overlays-fixtures";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

// The link of a further scene (`/s/`): signature, page, socket, media gate, and the token the object keeps for it.

const testEnv = env as unknown as WorkerEnvironment;
const KEY = testEnv.LINK_KEY!;
const LINK_ID = "abcdefgh".repeat(4);
const stubs = new Set<ChannelAlarmStub>();
const sockets = new Set<WebSocket>();

interface ChannelRpc {
  fetch(request: Request): Promise<Response>;
  activate(channelId: string): Promise<boolean>;
  prepare(channelId: string): Promise<boolean>;
  setSuspended(suspended: boolean, channelId: string, actor: ChangeActor): Promise<{ ok: boolean }>;
  rotateLink(role: "overlay" | "goal", actor: ChangeActor): Promise<number | string | null>;
  checkLink(channelId: string, role: string, generation: number, mediaKey?: string): Promise<boolean>;
  checkSceneLink(channelId: string, linkId: string, mediaKey?: string): Promise<string | null>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  setTopfiSecret(secret: { overlay_url: string; api_url: string; api_key: string }, actor: ChangeActor): Promise<{ ok: boolean }>;
}
interface TokenObject {
  overlayMediaToken(key: string): string | null;
  refreshOverlayTokens(): Promise<void>;
  notifyWidgets(): void;
  env: { LINK_KEY?: string };
}

afterEach(() => cleanupWorkerTestEnvironment(stubs, new Set(), sockets));

const channelOf = (id: string): ChannelRpc => env.CHANNEL.getByName(id) as unknown as ChannelRpc;
const worker = (request: Request): Promise<Response> => handleRequest(request, testEnv);
const get = (path: string): Promise<Response> => worker(new Request(`https://alertwerk.test${path}`));
const statusOf = async (path: string): Promise<number> => {
  const response = await get(path);
  await response.arrayBuffer();
  return response.status;
};

async function addChannel(id = uniqueTwitchId()): Promise<{ id: string; rpc: ChannelRpc; o: string; g: string }> {
  const rpc = channelOf(id);
  stubs.add(rpc as unknown as ChannelAlarmStub);
  await rpc.suppressAlarmsForTest(true);
  expect(await rpc.activate(id)).toBe(true);
  return { id, rpc, o: await signLink(KEY, id, "o", 0), g: await signLink(KEY, id, "g", 0) };
}
async function open(token: string, fetch = worker): Promise<OverlayPage> {
  const page = await openPage(fetch, token);
  sockets.add(page.socket);
  return page;
}
const attachments = (id: string): Promise<Array<{ role: string; overlay?: string; helloAt: number }>> =>
  runInDurableObject(env.CHANNEL.getByName(id), (_object, state) =>
    state.getWebSockets().map((socket) => socket.deserializeAttachment() as { role: string; overlay?: string; helloAt: number }));
const inObject = <T>(id: string, run: (object: TokenObject, state: DurableObjectState) => T | Promise<T>): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(id), (object, state) => run(object as unknown as TokenObject, state));
const mediaTokenOf = (id: string, key: string): Promise<string | null> => inObject(id, (object) => object.overlayMediaToken(key));

describe("Unterschrift", () => {
  it("gibt je Rolle ein eigenes Ergebnis", async () => {
    expect(await verifyLink(KEY, await signLink(KEY, "12345", "o", 2))).toEqual({ channelId: "12345", role: "o", generation: 2 });
    expect(await verifyLink(KEY, await signLink(KEY, "12345", "g", 0))).toEqual({ channelId: "12345", role: "g", generation: 0 });
    expect(await verifyLink(KEY, await signSceneLink(KEY, "12345", LINK_ID))).toEqual({ channelId: "12345", role: "s", linkId: LINK_ID });
    expect([linkSocketRole("o"), linkSocketRole("s"), linkSocketRole("g")]).toEqual(["overlay", "overlay", "goal"]);
  });

  it("lässt nichts vertauschen: Kanal, Rolle, Kennung und Schlüssel sind unterschrieben", async () => {
    const token = await signSceneLink(KEY, "12345", LINK_ID);
    const mac = token.split(".")[2]!;
    const overlayMac = (await signLink(KEY, "12345", "o", 2)).split(".")[2]!;
    for (const forged of [`54321.s${LINK_ID}.${mac}`, `12345.s${LINK_ID.replace("a", "b")}.${mac}`, `12345.o0.${mac}`, `12345.g0.${mac}`,
      `12345.s${LINK_ID}.${overlayMac}`, `12345.s2.${overlayMac}`, `12345.s${LINK_ID.toUpperCase()}.${mac}`,
      `12345.${LINK_ID}.${mac}`, `${token}x`, ` ${token}`]) {
      expect(await verifyLink(KEY, forged), forged).toBeNull();
    }
    expect(await verifyLink("another-key-that-is-long-enough-32", token)).toBeNull();
    for (const role of ["o", "g"] as const) expect(await verifyLink(KEY, token, role)).toBeNull();
    expect(await verifyLink(KEY, await signLink(KEY, "12345", "o", 0), "s")).toBeNull();
  });

  it("unterschreibt nur brauchbare Kennungen und würfelt sie mit 128 Bit", async () => {
    const ids = Array.from({ length: 50 }, createLinkId);
    expect(new Set(ids).size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/u);
    for (const id of ["", "kurz", "A".repeat(32), `${"a".repeat(31)}|`, "a".repeat(65)]) {
      await expect(signSceneLink(KEY, "12345", id), id).rejects.toThrow("invalid_link_claims");
      // Not even with the right signature.
      expect(await verifyLink(KEY, `12345.s${id}.${await hmacHex(KEY, `link1|12345|s|${id}`)}`), id).toBeNull();
    }
  });

  it("nimmt Links von vor den Szenen weiter an", async () => {
    const [o, g] = ["31027.o0.cfac7f525afc1ed550b8edc41ae7d839ccaeec867c01a81d5460ffad4dd56e95",
      "31027.g0.92e91b6187d5085d13a9438e28150dfe086ec9c0f8ff191bc2142f10ad3bd664"];
    expect(await addChannel("31027")).toMatchObject({ o, g });
    expect([await statusOf(`/o/${o}`), await statusOf(`/goal/${g}`)]).toEqual([200, 200]);
    expect((await open(o)).closed).toEqual([]);
  });
});

describe("Seite", () => {
  it("öffnet unter /s/ dieselbe Seite wie /o/, aber ohne Topfi", async () => {
    const channel = await addChannel();
    const scene = await addOverlay(channel.id);
    await channel.rpc.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" }, testActor);
    await inObject(channel.id, (_object, state) => {
      state.storage.sql.exec("UPDATE kv SET value = json_set(value, '$.enabled', json('true')) WHERE key = 'topfi'");
    });
    const [main, further] = [await get(`/o/${channel.o}`), await get(`/s/${scene.token}`)];
    expect([main.status, further.status]).toEqual([200, 200]);
    const policy = (response: Response): string => response.headers.get("content-security-policy")!;
    expect(policy(main)).toContain("frame-src https://topfi.example");
    expect(policy(further)).toContain("frame-src 'none'");
    expect(further.headers.get("cache-control")).toBe("no-store");
    expect(await main.text()).toContain("fixture-widget-key");
    const body = await further.text();
    expect(body).not.toContain("topfi.example");
    expect(body).toContain(`const token=${JSON.stringify(scene.token)}`);
    expect(body).not.toContain(channel.o);
  });

  it("nimmt je Adresse nur ihre Rolle an", async () => {
    const { id, o, g } = await addChannel();
    const { token: s } = await addOverlay(id);
    const answers = { o: [o, s, g], s: [s, o, g], goal: [g, s, o] };
    for (const [path, tokens] of Object.entries(answers)) {
      for (const [index, token] of tokens.entries()) {
        expect(await statusOf(`/${path}/${token}`), `${path} ${String(index)}`).toBe(index === 0 ? 200 : 404);
      }
    }
  });

  it("antwortet auf jeden ungültigen Link gleich und fragt ohne Unterschrift kein Objekt", async () => {
    const { id, o } = await addChannel();
    const scene = await addOverlay(id);
    const foreign = await addChannel();
    await removeOverlay(id, scene.key);
    const answer = async (path: string): Promise<unknown> => {
      const response = await get(path);
      return [response.status, [...response.headers], await response.text()];
    };
    const invalid = await answer(`/o/${o}x`);
    expect(invalid).toMatchObject([404, expect.anything(), ""]);
    expect(await answer(`/s/${scene.token}`), "deleted").toEqual(invalid);
    expect(await answer(`/s/${await signSceneLink(KEY, id, createLinkId())}`), "unknown").toEqual(invalid);
    expect(await answer(`/s/${await signSceneLink(KEY, foreign.id, scene.linkId)}`), "of another channel").toEqual(invalid);
    const getByName = vi.fn();
    const forged = `12345.s${LINK_ID}.${"0".repeat(64)}`;
    for (const request of [new Request(`https://alertwerk.test/s/${forged}`), socketRequest(forged),
      new Request(`https://alertwerk.test/media/default/standard.png?t=${forged}`)]) {
      expect((await handleRequest(request, { LINK_KEY: KEY, CHANNEL: { getByName } } as unknown as WorkerEnvironment)).status).toBe(404);
    }
    expect(getByName).not.toHaveBeenCalled();
  });
});

describe("WebSocket", () => {
  it.each(["Worker", "Objekt"])("nimmt am %s nur die passenden Paare aus r und Rolle an", async (where) => {
    const { id, rpc, o, g } = await addChannel();
    const { token: s } = await addOverlay(id);
    const fetch = where === "Worker" ? worker : (request: Request) => rpc.fetch(request);
    for (const [role, token, status] of [["overlay", o, 101], ["overlay", s, 101], ["overlay", g, 404], ["goal", g, 101],
      ["goal", o, 404], ["goal", s, 404], ["s", s, 404], ["scene", s, 404], ["", s, 404]] as const) {
      const response = await fetch(socketRequest(token, role));
      expect(response.status, `${role} ${token.split(".")[1]!.slice(0, 1)}`).toBe(status);
      const { webSocket } = response as Response & { webSocket: WebSocket | null };
      if (webSocket) { webSocket.accept(); sockets.add(webSocket); }
    }
  });

  it("prüft im Objekt selbst: fremde Kennung, gelöschte Szene, fremder Kanal", async () => {
    const { id, rpc } = await addChannel();
    const scene = await addOverlay(id);
    const other = await addChannel();
    const foreign = await addOverlay(other.id);
    await removeOverlay(id, scene.key);
    for (const token of [scene.token, foreign.token, await signSceneLink(KEY, id, foreign.linkId)]) {
      expect((await rpc.fetch(socketRequest(token))).status).toBe(404);
    }
  });

  it("nimmt die Szene nur aus dem geprüften Token, nie aus Parameter oder Header", async () => {
    const { id, rpc, o } = await addChannel();
    const [irl, gaming] = [await addOverlay(id), await addOverlay(id, { name: "Gaming" })];
    const connect = async (token: string, claimed: string, fetch: (request: Request) => Promise<Response>): Promise<void> => {
      const request = socketRequest(token, `overlay&overlay=${claimed}&s=${claimed}`,
        { "x-alertwerk-overlay": claimed, "x-alertwerk-scene": claimed });
      const { webSocket } = await fetch(request) as Response & { webSocket: WebSocket };
      webSocket.accept();
      sockets.add(webSocket);
    };
    for (const fetch of [worker, (request: Request) => rpc.fetch(request)]) {
      await connect(irl.token, gaming.key, fetch);
      await connect(gaming.token, "main", fetch);
      await connect(o, irl.key, fetch);
    }
    const found = await attachments(id);
    expect(found.every(({ role }) => role === "overlay")).toBe(true);
    expect(found.map(({ overlay }) => overlay ?? "main").sort())
      .toEqual([irl.key, irl.key, gaming.key, gaming.key, "main", "main"].sort());
  });

  it("gibt einer Szenen-Seite nichts aus der ersten Szene und lässt sie dort nichts übernehmen", async () => {
    const { id, o } = await addChannel();
    const scene = await addOverlay(id);
    const caps = ["trim", "after_voice", "voice_parts", "widgets", "text_image"];
    const main = await openPage(worker, o, { caps });
    const page = await openPage(worker, scene.token, { caps });
    for (const { socket } of [main, page]) sockets.add(socket);
    await vi.waitFor(async () => expect((await attachments(id)).every(({ helloAt }) => helloAt > 0)).toBe(true));
    await vi.waitFor(() => expect(main.messages.map(({ t }) => t)).toEqual(expect.arrayContaining(["topfi_config", "widgets"])));
    page.socket.send(JSON.stringify({ t: "topfi_msg", type: "ready" }));
    await inObject(id, (object) => object.notifyWidgets());
    await page.settle();
    // Only its own list: after its `hello` and with the notice.
    expect(page.messages).toEqual([1, 2].map(() => ({ t: "widgets", now: expect.any(Number), scene: { w: scene.w, h: scene.h }, items: [] })));
    expect([main.closed, page.closed]).toEqual([[], []]);
  });

  it("schließt beim Drehen des ersten Links nur Seiten der ersten Szene", async () => {
    const { id, rpc, o } = await addChannel();
    const scene = await addOverlay(id);
    const [first, second, further] = [await open(o), await open(o), await open(scene.token)];
    expect(await rpc.rotateLink("overlay", testActor)).toBe(1);
    await vi.waitFor(() => expect([first.closed, second.closed]).toEqual([1, 2].map(() => [{ code: 1008, reason: "link_rotated" }])));
    expect(further.closed).toEqual([]);
    expect(await attachments(id)).toMatchObject([{ overlay: scene.key }]);
    expect([await statusOf(`/o/${o}`), await statusOf(`/s/${scene.token}`)]).toEqual([404, 200]);
    expect(await rpc.rotateLink("goal", testActor)).toBe(1);
    expect(await attachments(id)).toHaveLength(1);
  });

  it("schließt bei einer Sperre alle Seiten; nach der Freigabe gelten die Adressen weiter", async () => {
    const { id, rpc, o } = await addChannel();
    const scene = await addOverlay(id);
    const pages = [await open(o), await open(scene.token)];
    await rpc.setSuspended(true, id, testActor);
    await vi.waitFor(() => expect(pages.map(({ closed }) => closed[0]?.reason)).toEqual(["channel_suspended", "channel_suspended"]));
    expect([await statusOf(`/o/${o}`), await statusOf(`/s/${scene.token}`)]).toEqual([404, 404]);
    expect((await rpc.fetch(socketRequest(scene.token))).status).toBe(404);
    await rpc.setSuspended(false, id, testActor);
    expect([await statusOf(`/o/${o}`), await statusOf(`/s/${scene.token}`)]).toEqual([200, 200]);
  });
});

describe("Medien-Tor", () => {
  it("öffnet mit dem Link einer Szene dasselbe wie mit dem Overlay-Link, mit dem Goal-Link nichts", async () => {
    const { id, o, g } = await addChannel();
    const scene = await addOverlay(id);
    const other = await addChannel();
    const foreign = await addOverlay(other.id);
    const [own, trashed, speech] = [`c/${id}/media/own`, `c/${id}/media/trashed`, `tts/${id}/voice.mp3`];
    for (const key of [own, trashed, speech]) await testEnv.MEDIA.put(key, "abcdef");
    await inObject(id, (_object, state) => {
      for (const key of [own, trashed]) {
        state.storage.sql.exec(`INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, pending_deletion)
          VALUES (?, 'image', 'image/png', 6, ?, 1, ?)`, key, key, key === trashed ? 1 : 0);
      }
    });
    const status = (key: string, token: string): Promise<number> => statusOf(`/media/${encodeURIComponent(key)}?t=${token}`);
    for (const key of [own, speech, "default/standard.png"]) {
      expect([await status(key, o), await status(key, scene.token), await status(key, g)], key).toEqual([200, 200, 404]);
    }
    expect([await status(trashed, o), await status(trashed, scene.token)]).toEqual([404, 404]);
    for (const key of [own, speech]) expect(await status(key, foreign.token), key).toBe(404);
    await removeOverlay(id, scene.key);
    expect(await status(own, scene.token)).toBe(404);
    for (const key of [own, trashed, speech]) await testEnv.MEDIA.delete(key);
  });
});

describe("checkSceneLink", () => {
  it("gibt den Schlüssel der Szene unter denselben Bedingungen wie checkLink", async () => {
    const { id, rpc } = await addChannel();
    const scene = await addOverlay(id);
    expect(await rpc.checkSceneLink(id, scene.linkId)).toBe(scene.key);
    expect(await rpc.checkSceneLink(id, scene.linkId, "default/standard.png")).toBe(scene.key);
    expect(await rpc.checkSceneLink(id, scene.linkId, `c/${id}/media/missing`)).toBeNull();
    for (const [channel, linkId] of [["12345", scene.linkId], ["x", scene.linkId], [id, createLinkId()], [id, scene.key], [id, ""]]) {
      expect(await rpc.checkSceneLink(channel!, linkId!)).toBeNull();
    }
    // A scene link never passes the check for generations, whatever number comes with it.
    expect([await rpc.checkLink(id, "g", 0), await rpc.checkLink(id, "s", 0)]).toEqual([true, false]);
  });

  it("gilt auch in einem eingeladenen Kanal", async () => {
    const id = uniqueTwitchId();
    const rpc = channelOf(id);
    stubs.add(rpc as unknown as ChannelAlarmStub);
    await rpc.suppressAlarmsForTest(true);
    await rpc.prepare(id);
    const scene = await addOverlay(id);
    expect(await statusOf(`/s/${scene.token}`)).toBe(200);
  });
});

describe("Szenen lesen", () => {
  it("nennt die erste Szene zuerst, mit ihrer Größe aus den Einstellungen", async () => {
    const { id } = await addChannel();
    const [irl, gaming] = [await addOverlay(id), await addOverlay(id, { name: "Gaming", w: 2560, h: 1440 })];
    await inObject(id, (_object, state) => {
      const { sql } = state.storage;
      const ctx: OverlayContext = { sql, sceneSize: () => ({ w: 1920, h: 1080 }),
        readKv: (key) => sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null };
      const main = { key: "main", name: "Hauptszene", w: 1920, h: 1080, linkId: null };
      const further = [irl, gaming].map(({ key, name, w, h, linkId }) => ({ key, name, w, h, linkId }));
      expect(readOverlays(ctx)).toEqual([main, ...further]);
      expect([readOverlay(ctx, "main"), readOverlay(ctx, irl.key), readOverlay(ctx, "unbekannt")]).toEqual([main, further[0], null]);
      expect([overlayExists(ctx, "main"), overlayExists(ctx, gaming.key), overlayExists(ctx, "unbekannt")]).toEqual([true, true, false]);
      expect([overlayByLink(ctx, irl.linkId), overlayByLink(ctx, "main")]).toEqual([irl.key, null]);
      sql.exec("INSERT INTO kv (key, value) VALUES ('overlay_main_name', 'Stream')");
      expect(readOverlay(ctx, "main")).toEqual({ ...main, name: "Stream" });
      // A socket could not keep these keys: its page would count to the first scene.
      sql.exec("UPDATE overlay SET record_id = 'main' WHERE record_id = ?", irl.key);
      sql.exec("UPDATE overlay SET record_id = ? WHERE record_id = ?", "x".repeat(41), gaming.key);
      expect(readOverlays(ctx)).toHaveLength(1);
      expect([overlayByLink(ctx, irl.linkId), overlayByLink(ctx, gaming.linkId)]).toEqual([null, null]);
    });
  });
});

describe("Token je Szene", () => {
  it("ist nach einem Neustart des Objekts da und öffnet den Link der Szene", async () => {
    const { id, o } = await addChannel();
    const scenes = [await addOverlay(id), await addOverlay(id, { name: "Gaming" })];
    await evictDurableObject(env.CHANNEL.getByName(id));
    for (const { key, token } of scenes) expect(await mediaTokenOf(id, key)).toBe(token);
    expect(await mediaTokenOf(id, "main")).toBe(o);
    expect(await mediaTokenOf(id, "unbekannt")).toBeNull();
    const stored = await inObject(id, (_object, state) => JSON.stringify(state.storage.sql.exec("SELECT * FROM kv").toArray()));
    for (const { token, linkId } of scenes) expect([stored.includes(token), stored.includes(linkId)]).toEqual([false, false]);
  });

  it("gilt nur, solange die Kennung noch zur Zeile passt", async () => {
    const { id } = await addChannel();
    const scene = await addOverlay(id);
    const linkId = createLinkId();
    await inObject(id, (_object, state) => {
      state.storage.sql.exec("UPDATE overlay SET link_id = ? WHERE record_id = ?", linkId, scene.key);
    });
    expect(await mediaTokenOf(id, scene.key)).toBeNull();
    await inObject(id, (object) => object.refreshOverlayTokens());
    expect(await mediaTokenOf(id, scene.key)).toBe(await signSceneLink(KEY, id, linkId));
    await inObject(id, (_object, state) => { state.storage.sql.exec("DELETE FROM overlay"); });
    expect(await mediaTokenOf(id, scene.key)).toBeNull();
  });

  it("überholt auch bei zwei Läufen zugleich keine neuere Kennung", async () => {
    const { id } = await addChannel();
    const scene = await addOverlay(id);
    const [older, newer] = [createLinkId(), createLinkId()];
    await inObject(id, async (object, state) => {
      const refreshWith = (linkId: string): Promise<void> => {
        state.storage.sql.exec("UPDATE overlay SET link_id = ? WHERE record_id = ?", linkId, scene.key);
        return object.refreshOverlayTokens();
      };
      // The signature of the first run comes last.
      const sign = crypto.subtle.sign.bind(crypto.subtle);
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      const signing = vi.spyOn(crypto.subtle, "sign").mockImplementationOnce(async (...args) => {
        await held;
        return sign(...args);
      });
      try {
        const first = refreshWith(older);
        await vi.waitFor(() => expect(signing).toHaveBeenCalledOnce());
        await refreshWith(newer);
        release();
        await first;
      } finally { signing.mockRestore(); }
    });
    expect(await mediaTokenOf(id, scene.key)).toBe(await signSceneLink(KEY, id, newer));
  });

  it("fehlt ohne LINK_KEY und bei einer unbrauchbaren Kennung, ohne den Start zu stören", async () => {
    const { id } = await addChannel();
    const [scene, broken] = [await addOverlay(id), await addOverlay(id, { name: "Gaming" })];
    await inObject(id, (_object, state) => {
      state.storage.sql.exec("UPDATE overlay SET link_id = 'kurz' WHERE record_id = ?", broken.key);
    });
    await evictDurableObject(env.CHANNEL.getByName(id));
    expect([await mediaTokenOf(id, scene.key), await mediaTokenOf(id, broken.key)]).toEqual([scene.token, null]);
    await inObject(id, async (object) => {
      const real = object.env;
      try {
        for (const LINK_KEY of [undefined, "", "short"]) {
          object.env = { ...real, LINK_KEY };
          await object.refreshOverlayTokens();
          expect(object.overlayMediaToken(scene.key)).toBeNull();
        }
      } finally { object.env = real; }
    });
  });
});

describe("Test-Route", () => {
  const local = { ...testEnv, PUBLIC_BASE_URL: "http://localhost:22175" } as unknown as WorkerEnvironment;
  const post = (body: unknown): Promise<Response> => handleRequest(new Request("http://localhost:22175/__test/overlay", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), local);

  it("legt im E2E-Kanal eine Szene an, auf Wunsch mit einem Alert, und nennt ihren Link", async () => {
    const { id } = await addChannel("4567");
    const alertId = await inObject(id, (_object, state) =>
      state.storage.sql.exec<{ id: number }>("SELECT id FROM alert ORDER BY id LIMIT 1").one().id);
    const response = await post({ name: "IRL", w: 1280, h: 720, alert_id: alertId });
    expect(response.status).toBe(201);
    const { key, url } = await response.json() as { key: string; url: string };
    expect(url).toMatch(/^http:\/\/localhost:22175\/s\/4567\.s[0-9a-f]{32}\.[0-9a-f]{64}$/u);
    expect(await statusOf(new URL(url).pathname)).toBe(200);
    expect(await mediaTokenOf(id, key)).toBe(url.split("/s/")[1]);
    await inObject(id, (_object, state) => {
      expect(state.storage.sql.exec("SELECT overlay, x, \"on\" FROM overlay_alert").toArray()).toEqual([{ overlay: key, x: null, on: 1 }]);
      state.storage.sql.exec("DELETE FROM overlay_alert");
      state.storage.sql.exec("DELETE FROM overlay");
    });
  });

  it("lehnt anderes ab", async () => {
    for (const body of [[], {}, { name: "" }, { name: "IRL", w: "x" }, { name: "IRL", h: 0 }, { name: "IRL", alert_id: "1" }]) {
      const response = await post(body);
      expect([response.status, await response.json()], JSON.stringify(body)).toEqual([400, { error: "invalid_overlay_fixture" }]);
    }
  });
});
