import { env, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { channelRequest } from "../../src/channel-request";
import { alertCountIn, alertsIn } from "../../src/channel/overlays/alert-places";
import type { OverlayContext } from "../../src/channel/overlays/read";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import { OVERLAY_LIMIT, type OverlayInfo } from "../../src/shared/overlays";
import { defaultTextImageItem, defaultTextImageSettings } from "../../src/shared/text-image";
import { testActor } from "./actor";
import { cleanupDeliveryTests, setup } from "./delivery-fixtures";
import { alertInFirstScene, widgetInFirstScene } from "./first-scene";
import { openPage, placeAlert, socketRequest, type OverlayPage } from "./overlays-fixtures";
import {
  addChannel, addManager, call, check, directory, identity, lastSeq, manageChannels, person, snapshot, sockets, sql, testEnv,
  type Channel, type Json, type Person
} from "./restore-fixtures";
import { uniqueTwitchId } from "./test-ids";

// The routes for scenes: who may do what, what they answer, and what is done for the open pages after a change.

manageChannels();
afterEach(cleanupDeliveryTests);

const IRL = { name: "IRL", w: 1_080, h: 1_920 };
const CAPS = ["trim", "after_voice", "voice_parts", "widgets", "text_image"];
const ROTATED = [{ code: 1008, reason: "link_rotated" }];
/** Every link id a test has seen, also those that are no longer stored. */
const linkIds = new Set<string>();

const worker = (request: Request): Promise<Response> => handleRequest(request, testEnv);
const inObject = <T>(channel: Channel, run: (object: Json, state: DurableObjectState) => T | Promise<T>): Promise<T> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (object, state) => run(object as unknown as Json, state));

interface Options { by?: Person | null; headers?: Record<string, string>; environment?: WorkerEnvironment }

async function noteLinkIds(channel: Channel): Promise<void> {
  for (const { link_id: linkId } of await sql(channel, "SELECT link_id FROM overlay")) linkIds.add(linkId as string);
}

/** One request through the Worker. No answer, whatever its status, may hold a link id but within an `url`. */
async function ask(channel: Channel, method: string, path: string, body?: unknown,
  { by = channel, headers = {}, environment = testEnv }: Options = {}): Promise<{ status: number; body: Json | null }> {
  await noteLinkIds(channel);
  const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { origin: "https://alertwerk.test", "content-type": "application/json", ...(by ? { cookie: by.cookie } : {}), ...headers },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }), environment);
  await noteLinkIds(channel);
  const text = await response.text();
  const rest = JSON.stringify([...response.headers]) + text.replace(/"url":"[^"]*"/gu, "");
  for (const linkId of linkIds) expect(rest, `${method} ${path}`).not.toContain(linkId);
  expect(rest).not.toMatch(/link_?id/iu);
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
}

const list = async (channel: Channel): Promise<OverlayInfo[]> => {
  const { status, body } = await ask(channel, "GET", "/overlays");
  expect(status).toBe(200);
  return body!.overlays as OverlayInfo[];
};
const scene = async (channel: Channel, key: string): Promise<OverlayInfo> =>
  (await list(channel)).find((overlay) => overlay.key === key)!;
const create = async (channel: Channel, input: Json = {}): Promise<OverlayInfo> => {
  const { status, body } = await ask(channel, "POST", "/overlays", { ...IRL, ...input });
  expect(status, JSON.stringify(body)).toBe(201);
  return body as unknown as OverlayInfo;
};
const resize = (channel: Channel, { key, w, h }: Pick<OverlayInfo, "key" | "w" | "h">, to: { w: number; h: number }) =>
  ask(channel, "PUT", `/overlays/${key}/content`, { size: { from: { w, h }, to } });
const tokenOf = ({ url }: Pick<OverlayInfo, "url">): string => url!.split("/").at(-1)!;
const invalid = (field: string, code: string): unknown =>
  ({ status: 400, body: { error: "validation_failed", fields: [{ field, code }] } });
const refused = (status: number, error: string, more: Json = {}): unknown => ({ status, body: { error, ...more } });
const entries = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM change_entry ORDER BY seq");

async function open(channel: Channel, overlay: Pick<OverlayInfo, "url">, caps = CAPS): Promise<OverlayPage> {
  const page = await openPage(worker, tokenOf(overlay), { caps });
  sockets.add(page.socket);
  await vi.waitFor(() => expect(page.messages.some(({ t }) => t === "widgets")).toBe(true));
  await inObject(channel, (object) => object.drainBackgroundWorkForTest());
  await page.settle();
  page.messages.length = 0;
  return page;
}
async function news(channel: Channel, page: OverlayPage): Promise<Json[]> {
  await inObject(channel, (object) => object.drainBackgroundWorkForTest());
  await page.settle();
  return page.messages.splice(0) as Json[];
}
/** Whether an address opens its page, a socket and a file of the channel. */
async function opens(channel: Channel, { url }: Pick<OverlayInfo, "url">): Promise<[page: number, socket: number, media: number]> {
  const token = tokenOf({ url });
  const key = `c/${channel.id}/media/offen`;
  await testEnv.MEDIA.put(key, "abcdef");
  await sql(channel, `INSERT OR IGNORE INTO media (r2_key, kind, mime, bytes, name, created_at) VALUES (?, 'image', 'image/png', 6, 'offen', 1)`, key);
  const statuses: number[] = [];
  for (const request of [new Request(url!), socketRequest(token),
    new Request(`https://alertwerk.test/media/${encodeURIComponent(key)}?t=${token}`)]) {
    const response = await worker(request);
    const { webSocket } = response as Response & { webSocket: WebSocket | null };
    if (webSocket) { webSocket.accept(); webSocket.close(); } else await response.arrayBuffer();
    statuses.push(response.status);
  }
  await testEnv.MEDIA.delete(key);
  return statuses as [number, number, number];
}
const OPEN = [200, 101, 200];
const DEAD = [404, 404, 404];

const banner = async (channel: Channel): Promise<Json> => widgetInFirstScene(channel.id,
  await call(channel, "POST", "/widgets", { kind: "text_image", name: "Banner",
    settings: { ...defaultTextImageSettings(), items: [{ ...defaultTextImageItem(), text: "Hallo" }] } }));

describe("Rollen", () => {
  it.each(["owner", "manager", "admin"] as const)("%s darf lesen, anlegen und ändern", async (role) => {
    const channel = await addChannel();
    const by = role === "owner" ? channel : role === "manager" ? await addManager(channel) : await person("9001", "super_admin");
    const made = await ask(channel, "POST", "/overlays", IRL, { by });
    expect(made).toEqual({ status: 201, body: { ...IRL, key: expect.any(String), record_id: made.body!.key, revision: expect.any(Number),
      url: expect.stringMatching(/^https:\/\/[^/]+\/s\/[0-9]+\.s[0-9a-f]{32}\.[0-9a-f]{64}$/u),
      alerts: 0, widgets: 0, topfi: false, connected: 0 } });
    const changed = await ask(channel, "PUT", `/overlays/${String(made.body!.key)}`, { name: "Neu", ...identity(made.body!) }, { by });
    expect(changed).toEqual({ status: 200, body: { ...made.body, name: "Neu", revision: made.body!.revision + 1 } });
    expect(await ask(channel, "PUT", "/overlays/main", { name: "Stream" }, { by })).toMatchObject({ status: 200, body: { name: "Stream" } });
    const { body } = await ask(channel, "GET", "/overlays", undefined, { by });
    expect((body!.overlays as OverlayInfo[]).map(({ name }) => name)).toEqual(["Stream", "Neu"]);
    expect((await entries(channel)).map(({ actor_id, actor_role }) => [actor_id, actor_role])).toEqual(Array(3).fill([by.id, role]));
  });

  it("eine neue Adresse geben nur Besitzer und Admin, auch für die erste Szene", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const irl = await create(channel);
    const before = await sql(channel, "SELECT * FROM overlay");
    for (const key of ["main", irl.key]) {
      expect(await ask(channel, "POST", `/overlays/${key}/rotate`, {}, { by: manager })).toEqual(refused(403, "forbidden"));
    }
    expect(await sql(channel, "SELECT * FROM overlay")).toEqual(before);
    expect(await entries(channel)).toHaveLength(1);
    const by = await person("9001", "super_admin");
    expect((await ask(channel, "POST", `/overlays/${irl.key}/rotate`, {}, { by })).status).toBe(200);
  });

  it.each(["owner", "manager", "admin"] as const)("%s darf eine weitere Szene löschen, die erste nicht", async (role) => {
    const channel = await addChannel();
    const by = role === "owner" ? channel : role === "manager" ? await addManager(channel) : await person("9001", "super_admin");
    const irl = await create(channel);
    expect(await ask(channel, "DELETE", "/overlays/main", identity(irl), { by })).toEqual(refused(409, "overlay_required"));
    expect(await ask(channel, "DELETE", `/overlays/${irl.key}`, identity(irl), { by })).toEqual({ status: 204, body: null });
    expect((await entries(channel)).at(-1)).toMatchObject({ action: "delete", actor_id: by.id, actor_role: role });
  });

  it("ein Manager holt seine gelöschte Szene zurück und bekommt ihre neue Adresse", async () => {
    const channel = await addChannel();
    const by = await addManager(channel);
    const irl = await create(channel);
    expect((await ask(channel, "DELETE", `/overlays/${irl.key}`, identity(irl), { by })).status).toBe(204);
    const seqs = [await lastSeq(channel)];
    const { plan_id } = await call(channel, "POST", "/changes/restore/plan", { seqs }, by);
    expect((await ask(channel, "POST", "/changes/restore", { seqs, plan_id }, { by })).status).toBe(200);
    const { body } = await ask(channel, "GET", "/overlays", undefined, { by });
    const restored = (body!.overlays as OverlayInfo[]).find(({ key }) => key === irl.key)!;
    expect(restored.url).not.toBe(irl.url);
    expect(await opens(channel, restored)).toEqual(OPEN);
  });

  it("das Objekt fragt beim Drehen und Löschen das Verzeichnis noch einmal, was auch in der Anfrage steht", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const irl = await create(channel);
    const before = await snapshot(channel);
    const { epoch } = await directory().touchUser(manager.id, manager.login);
    const pretended = { kind: "user", id: manager.id, login: manager.login, role: "owner" } as const;
    const askObject = async (method: string, path: string, sessionEpoch?: number) => {
      const response = await env.CHANNEL.getByName(channel.id).fetch(channelRequest(path, null, { method, json: identity(irl),
        actor: pretended, ...(sessionEpoch === undefined ? {} : { sessionEpoch }) }));
      return [response.status, await response.json()];
    };
    const forbidden = [403, { error: "forbidden" }];
    for (const sessionEpoch of [epoch, undefined]) {
      expect(await askObject("POST", `/overlays/${irl.key}/rotate`, sessionEpoch)).toEqual(forbidden);
    }
    // Wer nicht mehr zum Kanal gehört, löscht auch mit alter Anfrage nichts.
    expect(await askObject("DELETE", `/overlays/${irl.key}`)).toEqual(forbidden);
    const members = directory() as unknown as { removeMember(channelId: string, userId: string): Promise<string | null> };
    await members.removeMember(channel.id, manager.id);
    expect(await askObject("DELETE", `/overlays/${irl.key}`, epoch)).toEqual(forbidden);
    expect(await snapshot(channel)).toEqual(before);
    expect(await scene(channel, irl.key)).toEqual(irl);
  });

  it("antwortet ohne Rolle, Session, erlaubte Herkunft oder JSON wie die anderen Routen", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    const nobody = await person(uniqueTwitchId(), "fremd");
    for (const [method, path, body] of [["GET", ""], ["POST", "", { ...IRL, name: "Neu" }], ["PUT", `/${irl.key}`, { name: "Neu", ...identity(irl) }],
      ["POST", `/${irl.key}/rotate`], ["DELETE", `/${irl.key}`, identity(irl)]] as const) {
      expect(await ask(channel, method, `/overlays${path}`, body, { by: nobody }), method).toEqual({ status: 404, body: null });
      expect(await ask(channel, method, `/overlays${path}`, body, { by: null }), method).toEqual(refused(401, "unauthorized"));
      if (method === "GET") continue;
      for (const headers of [{ origin: "https://fremd.example" }, { "content-type": "text/plain" }] as Array<Record<string, string>>) {
        expect(await ask(channel, method, `/overlays${path}`, body, { headers }), method).toEqual(refused(403, "invalid_request"));
      }
    }
    expect((await list(channel)).slice(1)).toEqual([irl]);
  });
});

describe("Lesen", () => {
  it("nennt die erste Szene ohne Revision, mit der Adresse aus /links", async () => {
    const channel = await addChannel();
    const { links } = await call(channel, "GET", "/links");
    const alerts = (await call(channel, "GET", "/alerts")).alerts as Json[];
    expect(await list(channel)).toEqual([{ key: "main", record_id: null, revision: null, name: "Hauptszene", w: 1920, h: 1080,
      url: links.overlay, alerts: alerts.length, widgets: 0, topfi: true, connected: 0 }]);
  });

  it("zählt je Szene eingeschaltete Alerts, Widgets und Seiten und sagt, wo Topfi liegt", async () => {
    const channel = await addChannel();
    const [irl, gaming] = [await create(channel), await create(channel, { name: "Gaming" })];
    const alerts = (await call(channel, "GET", "/alerts")).alerts as Json[];
    const [first, second] = alerts.map(({ id }) => id as number);
    await placeAlert(channel.id, "main", first!, { on: false });
    await placeAlert(channel.id, irl.key, first!);
    await placeAlert(channel.id, irl.key, second!);
    await placeAlert(channel.id, gaming.key, first!, { on: false, x: 1, y: 2, sw: 3 });
    // Neither an alert nor a widget that is gone counts.
    await sql(channel, `INSERT INTO overlay_alert (overlay, alert_record_id, "on") VALUES (?, 'weg', 1)`, irl.key);
    const widget = await banner(channel);
    for (const id of [widget.id as number, 99]) {
      await sql(channel, "INSERT INTO widget_place (widget_id, overlay, x, y, sw) VALUES (?, ?, 1, 2, 3)", id, irl.key);
    }
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.overlay', ?) WHERE key = 'topfi'", gaming.key);
    for (const overlay of [irl, irl, gaming]) await open(channel, overlay);

    expect((await list(channel)).map(({ name, alerts: count, widgets, topfi, connected }) => [name, count, widgets, topfi, connected]))
      .toEqual([["Hauptszene", alerts.length - 1, 1, false, 0], ["IRL", 2, 1, false, 2], ["Gaming", 0, 0, true, 1]]);
    await inObject(channel, (_object, { storage }) => {
      const ctx = { sql: storage.sql } as unknown as OverlayContext;
      for (const key of ["main", irl.key, gaming.key, "unbekannt"]) {
        expect(alertCountIn(ctx, key), key).toBe(alertsIn(ctx, key).filter(({ on }) => on === 1).length);
      }
    });
  });

  it("gibt schon aus dem Objekt keine Kennung heraus", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    await noteLinkIds(channel);
    const ask = (method: string, path: string, json?: unknown): Promise<Response> => env.CHANNEL.getByName(channel.id).fetch(
      channelRequest(path, null, { method, actor: testActor, ...(json === undefined ? {} : { json }) }));
    for (const response of [await ask("GET", "/overlays"), await ask("POST", "/overlays", { ...IRL, name: "Neu" }),
      await ask("PUT", `/overlays/${irl.key}`, { name: "Anders", ...identity(irl) }), await ask("PUT", `/overlays/${irl.key}`, identity(irl))]) {
      await noteLinkIds(channel);
      const text = await response.text();
      for (const linkId of linkIds) expect(text).not.toContain(linkId);
      expect(text).not.toContain("url");
    }
  });
});

describe("Anlegen", () => {
  it("kopiert Alerts und Widgets, zeigt dort aber nichts, und die neue Adresse gilt sofort", async () => {
    const channel = await addChannel();
    const widget = await banner(channel);
    await call(channel, "POST", `/widgets/${String(widget.id)}/show`);
    const [main] = await list(channel);
    const copy = await create(channel, { copy_of: "main" });
    expect(copy).toMatchObject({ alerts: main!.alerts, widgets: 1, topfi: false, connected: 0 });
    expect(await opens(channel, copy)).toEqual(OPEN);
    const page = await openPage(worker, tokenOf(copy), { caps: CAPS });
    sockets.add(page.socket);
    await vi.waitFor(() => expect(page.messages).toMatchObject([{ t: "widgets", scene: { w: IRL.w, h: IRL.h }, items: [] }]));
    expect(await create(channel, { name: "Leer" })).toMatchObject({ alerts: 0, widgets: 0 });
  });

  it("lehnt die 21. Szene ab, erst nach allen anderen Fehlern", async () => {
    const channel = await addChannel();
    for (let index = 1; index < OVERLAY_LIMIT; index += 1) await create(channel, { name: `Szene ${String(index)}` });
    expect(await list(channel)).toHaveLength(OVERLAY_LIMIT);
    expect(await ask(channel, "POST", "/overlays", { ...IRL, name: "Szene 3" })).toEqual(invalid("name", "duplicate"));
    expect(await ask(channel, "POST", "/overlays", IRL)).toEqual(refused(409, "overlay_limit"));
    expect(await list(channel)).toHaveLength(OVERLAY_LIMIT);
  });

  it("sagt, was an der Anfrage nicht stimmt", async () => {
    const channel = await addChannel();
    const post = (body: unknown): Promise<unknown> => ask(channel, "POST", "/overlays", body);
    expect(await post({ ...IRL, name: "Hauptszene" })).toEqual(invalid("name", "duplicate"));
    await ask(channel, "PUT", "/overlays/main", { name: "Stream" });
    expect(await post({ ...IRL, name: " Stream " })).toEqual(invalid("name", "duplicate"));
    expect(await post({ ...IRL, name: "x".repeat(41) })).toEqual(invalid("name", "text"));
    expect(await post({ w: 1_920, h: 1_080 })).toEqual(invalid("name", "text"));
    expect(await post({ ...IRL, w: 199 })).toEqual(invalid("w", "range"));
    expect(await post({ ...IRL, h: "1080" })).toEqual(invalid("h", "range"));
    expect(await post({ ...IRL, key: "main" })).toEqual(invalid("key", "unknown_key"));
    expect(await post({ ...IRL, copy_of: "unbekannt" })).toEqual(refused(404, "overlay_not_found"));
    expect(await post([])).toEqual(refused(400, "object_required"));
    expect(await post({ ...IRL, name: "x".repeat(4_096) })).toEqual(refused(413, "body_too_large"));
    expect(await list(channel)).toHaveLength(1);
  });
});

describe("Ändern", () => {
  it("nur mit der heutigen Revision und Identität", async () => {
    const channel = await addChannel();
    const [irl, gaming] = [await create(channel), await create(channel, { name: "Gaming" })];
    const put = (body: Json, key = irl.key): Promise<unknown> => ask(channel, "PUT", `/overlays/${key}`, body);
    const { revision } = irl;
    expect(await put({ name: "Neu" })).toEqual(refused(400, "invalid_expected_revision"));
    expect(await put({ name: "Neu", ...identity(irl), expected_revision: revision! + 1 })).toEqual(refused(409, "revision_conflict", { revision }));
    expect(await put({ name: "Neu", ...identity(gaming), expected_revision: revision }))
      .toEqual(refused(409, "record_identity_conflict", { revision, record_id: irl.key }));
    expect(await put({ name: "Gaming", ...identity(irl) })).toEqual(invalid("name", "duplicate"));
    expect(await put({ name: "Neu", url: "x", ...identity(irl) })).toEqual(invalid("url", "unknown_key"));
    for (const key of ["unbekannt", "x".repeat(40)]) expect(await put({ name: "Neu", ...identity(irl) }, key)).toEqual(refused(404, "overlay_not_found"));
    expect((await list(channel)).slice(1)).toEqual([irl, gaming]);
  });

  it("eine Größe nimmt die Route nicht mehr an, sie ist ein unbekannter Schlüssel", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    const before = await snapshot(channel);
    for (const field of ["w", "h"]) {
      expect(await ask(channel, "PUT", `/overlays/${irl.key}`, { [field]: 500, ...identity(irl) })).toEqual(invalid(field, "unknown_key"));
    }
    expect(await snapshot(channel)).toEqual(before);
  });

  it("an der ersten Szene nur den Namen, ohne Revision", async () => {
    const channel = await addChannel();
    const [main] = await list(channel);
    expect(await ask(channel, "PUT", "/overlays/main", { name: "Stream" })).toEqual({ status: 200, body: { ...main, name: "Stream" } });
    expect(await ask(channel, "PUT", "/overlays/main", { name: "Neu", w: 1_000 })).toEqual(invalid("w", "unknown_key"));
    expect(await list(channel)).toEqual([{ ...main, name: "Stream" }]);
  });

  it("gibt offenen Seiten die neue Größe, bei einem neuen Namen nichts", async () => {
    const channel = await addChannel();
    const irl = await create(channel, { copy_of: "main" });
    const page = await open(channel, irl);
    await ask(channel, "PUT", `/overlays/${irl.key}`, { name: "Neu", ...identity(irl) });
    expect(await news(channel, page)).toEqual([]);
    const version = "SELECT value FROM kv WHERE key = 'topfi_overlay_config_version'";
    const before = await sql(channel, version);
    expect(await resize(channel, irl, { w: 1_280, h: 720 })).toEqual({ status: 204, body: null });
    expect(await scene(channel, irl.key)).toMatchObject({ name: "Neu", w: 1_280, h: 720, connected: 1 });
    expect(await news(channel, page)).toEqual([{ t: "widgets", now: expect.any(Number), scene: { w: 1_280, h: 720 }, items: [] }]);
    expect(await sql(channel, version), "Topfi is in another scene").toEqual(before);
  });

  it("gibt der Seite von Topfi die Einstellung in neuer Größe und Fassung", async () => {
    const channel = await addChannel();
    await inObject(channel, (object) => object.setActionEnvironmentForTest({ TOKEN_ENC_KEYS: `v1:${"A".repeat(43)}=`,
      TOPFI_ALLOWED_ORIGINS: "https://topfi.example" }));
    await call(channel, "PUT", "/topfi/secrets", { overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: "fixture-api-key" });
    await call(channel, "PUT", "/topfi", { enabled: true });
    const irl = await create(channel);
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.overlay', ?) WHERE key = 'topfi'", irl.key);
    const [main] = await list(channel);
    const [first, page] = [await open(channel, main!), await open(channel, irl)];
    const version = async (): Promise<number> =>
      Number((await sql(channel, "SELECT value FROM kv WHERE key = 'topfi_overlay_config_version'"))[0]!.value);
    const before = await version();
    await ask(channel, "PUT", `/overlays/${irl.key}`, { name: "Neu", ...identity(irl) });
    expect(await version(), "a new name is no new version").toBe(before);
    await resize(channel, irl, { w: 1_280, h: 720 });
    expect(await version()).toBe(before + 1);
    await vi.waitFor(() => expect(page.messages.filter(({ t }) => t === "topfi_config")).toEqual([
      { t: "topfi_config", version: before + 1, src: expect.stringContaining("https://topfi.example/"), scene: { w: 1_280, h: 720 } }]));
    for (const message of await news(channel, first)) expect(message.src ?? null, "only the page of Topfi gets its address").toBeNull();
  });
});

describe("Neue Adresse", () => {
  it("schließt nur die Seiten dieser Szene, und die alte ist für Seite, Socket und Medien tot", async () => {
    const channel = await addChannel();
    const [irl, gaming] = [await create(channel), await create(channel, { name: "Gaming" })];
    const [main] = await list(channel);
    const pages = [await open(channel, irl), await open(channel, irl)];
    const others = [await open(channel, main!), await open(channel, gaming)];
    expect(await opens(channel, irl)).toEqual(OPEN);

    const rotated = await ask(channel, "POST", `/overlays/${irl.key}/rotate`);
    expect(rotated).toEqual({ status: 200, body: { url: expect.stringContaining("/s/") } });
    const url = rotated.body!.url as string;
    expect(url).not.toBe(irl.url);
    await vi.waitFor(() => expect(pages.map(({ closed }) => closed)).toEqual([ROTATED, ROTATED]));
    for (const other of others) { await other.settle(); expect(other.closed).toEqual([]); }
    expect(await opens(channel, irl)).toEqual(DEAD);
    expect(await opens(channel, { url })).toEqual(OPEN);
    expect(await list(channel)).toEqual([{ ...main, connected: 1 }, { ...irl, url }, { ...gaming, connected: 1 }]);
    expect((await entries(channel)).at(-1)).toMatchObject({ action: "rotate" });
    expect(await ask(channel, "POST", "/overlays/unbekannt/rotate")).toEqual(refused(404, "overlay_not_found"));
  });

  it("dreht die erste Szene wie /links/overlay/rotate", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    const [main] = await list(channel);
    const [first, further] = [await open(channel, main!), await open(channel, irl)];
    const { body } = await ask(channel, "POST", "/overlays/main/rotate");
    expect(body).toEqual({ url: (await call(channel, "GET", "/links")).links.overlay });
    await vi.waitFor(() => expect(first.closed).toEqual(ROTATED));
    await further.settle();
    expect(further.closed).toEqual([]);
    expect([await opens(channel, main!), await opens(channel, body as OverlayInfo)]).toEqual([DEAD, OPEN]);
    await call(channel, "POST", "/links/overlay/rotate");
    const [byScene, byLink] = await sql(channel, `SELECT entry.action, element.element_kind, element.element_key FROM change_entry AS entry
      JOIN change_element AS element ON element.seq = entry.seq WHERE entry.action = 'rotate' ORDER BY entry.seq`);
    expect(byScene).toEqual(byLink);
  });
});

describe("Löschen", () => {
  it("leert die Seiten der Szene, blendet Widgets dort aus und lässt die Adresse sterben, auch nach dem Zurückholen", async () => {
    const channel = await addChannel();
    const widget = await banner(channel);
    const irl = await create(channel, { copy_of: "main" });
    await call(channel, "POST", `/widgets/${String(widget.id)}/show`);
    const [main] = await list(channel);
    const [first, page] = [await open(channel, main!), await open(channel, irl)];
    expect(await sql(channel, "SELECT overlay FROM widget_live_overlay")).toHaveLength(2);

    expect(await ask(channel, "DELETE", `/overlays/${irl.key}`, identity(irl))).toEqual({ status: 204, body: null });
    await vi.waitFor(() => expect(page.closed).toEqual(ROTATED));
    expect(await sql(channel, "SELECT overlay FROM widget_live_overlay")).toEqual([{ overlay: "main" }]);
    expect((await news(channel, first)).at(-1)).toMatchObject({ t: "widgets", items: [{ id: widget.id }] });
    expect(first.closed).toEqual([]);
    expect(await opens(channel, irl)).toEqual(DEAD);
    expect(await list(channel)).toEqual([{ ...main, connected: 1 }]);
    expect(await ask(channel, "DELETE", `/overlays/${irl.key}`, identity(irl))).toEqual(refused(404, "overlay_not_found"));

    const seqs = [await lastSeq(channel)];
    const { plan_id } = await check(channel, seqs);
    expect((await ask(channel, "POST", "/changes/restore", { seqs, plan_id })).status).toBe(200);
    const restored = await scene(channel, irl.key);
    expect(restored).toMatchObject({ name: irl.name, alerts: irl.alerts, widgets: 1 });
    expect(await opens(channel, irl)).toEqual(DEAD);
    expect(await opens(channel, restored)).toEqual(OPEN);
  });

  it("geht nicht für die erste Szene, die von Topfi und mit einem alten Stand", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    const page = await open(channel, irl);
    const remove = (key: string, body: Json = identity(irl)): Promise<unknown> => ask(channel, "DELETE", `/overlays/${key}`, body);
    const { revision } = irl;
    expect(await remove("main")).toEqual(refused(409, "overlay_required"));
    expect(await remove(irl.key, {})).toEqual(refused(400, "invalid_expected_revision"));
    expect(await remove(irl.key, { ...identity(irl), expected_revision: 99 })).toEqual(refused(409, "revision_conflict", { revision }));
    expect(await remove(irl.key, { ...identity(irl), name: "IRL" })).toEqual(invalid("name", "unknown_key"));
    await sql(channel, "UPDATE kv SET value = json_set(value, '$.overlay', ?) WHERE key = 'topfi'", irl.key);
    expect(await remove(irl.key)).toEqual(refused(409, "topfi_inside"));
    expect(await news(channel, page)).toEqual([]);
    expect(page.closed).toEqual([]);
    expect(await scene(channel, irl.key)).toMatchObject({ url: irl.url, topfi: true, connected: 1 });
  });
});

describe("Nichts geht halb", () => {
  it("ohne LINK_KEY ändert keine Route etwas, die eine Adresse nennt; Löschen geht", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    const before = await snapshot(channel);
    const environment = { ...testEnv, LINK_KEY: "" } as WorkerEnvironment;
    for (const [method, path, body] of [["GET", ""], ["POST", "", { ...IRL, name: "Neu" }], ["PUT", `/${irl.key}`, { name: "Neu", ...identity(irl) }],
      ["POST", `/${irl.key}/rotate`], ["POST", "/main/rotate"]] as const) {
      expect(await ask(channel, method, `/overlays${path}`, body, { environment }), `${method} ${path}`)
        .toEqual(refused(503, "link_signing_unavailable"));
    }
    expect(await snapshot(channel)).toEqual(before);
    expect((await ask(channel, "DELETE", `/overlays/${irl.key}`, identity(irl), { environment })).status).toBe(204);
  });

  it("lässt sich die Änderung nicht festhalten, bleibt alles, auch die Seiten", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    const page = await open(channel, irl);
    await sql(channel, "CREATE TRIGGER no_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'no'); END");
    for (const [method, path, body] of [["POST", "", { ...IRL, name: "Neu" }], ["PUT", `/${irl.key}`, { name: "Neu", ...identity(irl) }],
      ["PUT", "/main", { name: "Neu" }], ["POST", `/${irl.key}/rotate`], ["DELETE", `/${irl.key}`, identity(irl)]] as const) {
      expect(await ask(channel, method, `/overlays${path}`, body), `${method} ${path}`).toEqual(refused(500, "change_log_failed"));
    }
    expect(await resize(channel, irl, { w: 500, h: irl.h })).toEqual(refused(500, "change_log_failed"));
    expect(await news(channel, page)).toEqual([]);
    expect(page.closed).toEqual([]);
    expect((await list(channel)).slice(1)).toEqual([{ ...irl, connected: 1 }]);
  });

  it("im gesperrten Kanal geht Lesen und Speichern, aber keine neue Adresse", async () => {
    const channel = await addChannel();
    const irl = await create(channel);
    await sql(channel, `INSERT OR REPLACE INTO kv (key, value) VALUES ('admin', '{"suspended":true}')`);
    const [main, stored] = await list(channel);
    expect(stored).toEqual(irl);
    for (const key of ["main", irl.key]) expect(await ask(channel, "POST", `/overlays/${key}/rotate`)).toEqual(refused(409, "channel_not_active"));
    expect(await list(channel)).toEqual([main, irl]);
    const changed = await ask(channel, "PUT", `/overlays/${irl.key}`, { name: "Neu", ...identity(irl) });
    expect(changed.status).toBe(200);
    expect((await ask(channel, "DELETE", `/overlays/${irl.key}`, identity(changed.body!))).status).toBe(204);
  });
});

describe("Wiedergabe", () => {
  /** A channel whose alerts really play, and an alert that is only on in „IRL“ next to one that is only in the first scene. */
  async function playing() {
    const test = await setup();
    await test.instance.setDeliveryOverlaysForTest(null);
    const owner = await person(test.channelId, `buehne_${test.channelId}`.slice(0, 25));
    await directory().addChannel({ broadcasterId: owner.id, login: owner.login, displayName: owner.login, createdBy: owner.id });
    const channel: Channel = { ...owner, rpc: test.stub as unknown as Channel["rpc"] };
    const [{ doc }] = await sql(channel, "SELECT doc FROM alert WHERE id = ?", test.alertId) as [Json];
    const other = (await alertInFirstScene(channel.id, await call(channel, "POST", "/alerts",
      { name: "Anderer", doc: JSON.parse(doc as string), expected_revision: 0 }))).id as number;
    const irl = await create(channel, { w: 1_280, h: 720 });
    await placeAlert(channel.id, "main", test.alertId, { on: false });
    await placeAlert(channel.id, irl.key, test.alertId, { x: 10, y: 20, sw: 50 });
    const [main] = await list(channel);
    const enqueue = async (id: string, alertId: number): Promise<void> => {
      await test.setAction({ type: "alert", alert_id: alertId });
      await test.enqueue(id);
    };
    const deliver = async (...pages: OverlayPage[]): Promise<void> => {
      await test.instance.processQueuedAlertForTest();
      await test.instance.drainBackgroundWorkForTest();
      for (const page of pages) await page.settle();
    };
    const report = async (page: OverlayPage, t: "started" | "done", alert: Json): Promise<void> => {
      page.socket.send(JSON.stringify({ t, id: alert.id, delivery_id: alert.delivery_id, ...(t === "done" ? { reason: "ok" } : {}) }));
      await page.settle();
      await test.instance.drainBackgroundWorkForTest();
    };
    return { ...test, channel, other, irl, main: main!, enqueue, deliver, report };
  }
  const alertsOf = (page: OverlayPage): Json[] => (page.messages as Json[]).filter(({ t }) => t === "alert");

  it("nach einer neuen Größe läuft der Alert weiter, wie er gesendet ist; der wartende nimmt die neue", async () => {
    const test = await playing();
    const page = await open(test.channel, test.irl);
    await test.enqueue("first", test.alertId);
    await test.enqueue("second", test.alertId);
    await test.deliver(page);
    const [first] = alertsOf(page);
    expect(first!.scene.place.scene).toEqual({ w: 1_280, h: 720 });
    await test.report(page, "started", first!);
    const before = await test.row("first");

    await resize(test.channel, test.irl, { w: 1_000, h: 2_000 });
    await test.deliver(page);
    expect(await test.row("first")).toEqual(before);
    expect(page.messages.filter(({ t }) => t === "alert" || t === "stop")).toEqual([first]);

    await test.report(page, "done", first!);
    await test.deliver(page);
    expect(alertsOf(page)).toHaveLength(2);
    expect(alertsOf(page)[1]!.scene.place).toMatchObject({ scene: { w: 1_000, h: 2_000 }, x: 10, y: 20, sw: 50 });
  });

  it("nach einer neuen Adresse spielt die neue Seite, mit ihrem Token und ohne das einer anderen Szene", async () => {
    const test = await playing();
    const { body } = await ask(test.channel, "POST", `/overlays/${test.irl.key}/rotate`);
    const [first, page] = [await open(test.channel, test.main), await open(test.channel, body as OverlayInfo)];
    await placeAlert(test.channelId, "main", test.alertId);
    await test.enqueue("both", test.alertId);
    await test.deliver(first, page);
    const [mainToken, oldToken, newToken] = [tokenOf(test.main), tokenOf(test.irl), tokenOf(body as OverlayInfo)];
    const texts = [first, page].map((item) => JSON.stringify(alertsOf(item)));
    expect(texts.map((text) => [mainToken, oldToken, newToken].map((token) => text.includes(token))))
      .toEqual([[true, false, false], [false, false, true]]);
  });

  it("eine Szene wird gelöscht, während ihr Alert läuft: die Bühne ist spätestens an der Frist frei", async () => {
    const test = await playing();
    const [first, page] = [await open(test.channel, test.main), await open(test.channel, test.irl)];
    await test.enqueue("current", test.alertId);
    await test.enqueue("next", test.other);
    await test.deliver(first, page);
    await test.report(page, "started", alertsOf(page)[0]!);
    expect((await ask(test.channel, "DELETE", `/overlays/${test.irl.key}`, identity(test.irl))).status).toBe(204);
    await vi.waitFor(() => expect(page.closed).toEqual(ROTATED));
    const { deadline_at: deadlineAt } = await test.row("current");
    if (deadlineAt !== null) await test.instance.advanceDueTransitionsForTest(Number(deadlineAt));
    await test.deliver(first);
    expect(alertsOf(first).map(({ id }) => id)).toEqual([String((await test.row("next")).seq)]);
  });

  it("die schon geschlossene Szene wird gelöscht, während ihr Alert wartet: er verfällt sofort, das Folgeereignis spielt", async () => {
    const test = await playing();
    const first = await open(test.channel, test.main);
    await (test.instance as unknown as { setUserAccessTokenForTest(token: string): Promise<void> }).setUserAccessTokenForTest("fixture-user-token");
    await test.instance.suppressAlarmsForTest(false);
    await test.enqueue("first", test.alertId);
    await test.enqueue("second", test.other);
    // What an active channel does on its first alarm has nothing to do with the queue.
    expect(await runDurableObjectAlarm(test.stub)).toBe(true);
    await test.instance.drainBackgroundWorkForTest();
    expect([(await test.row("first")).status, (await test.row("second")).status]).toEqual(["queued", "queued"]);
    expect(await test.instance.getAlarmForTest()).toBeGreaterThan(Date.now() + 5_000);

    expect((await ask(test.channel, "DELETE", `/overlays/${test.irl.key}`, identity(test.irl))).status).toBe(204);
    // Nobody but the route has planned this alarm.
    expect(await test.instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
    expect(await runDurableObjectAlarm(test.stub)).toBe(true);
    await test.instance.drainBackgroundWorkForTest();
    expect((await test.row("first")).status).toBe("expired");
    expect((await test.render("first")).reason).toBe("no_scene");
    expect((await test.row("second")).status).toBe("playing");
    await first.settle();
    expect(alertsOf(first)).toHaveLength(1);
    await test.instance.suppressAlarmsForTest(true);
    // The alert itself stays and is on nowhere.
    expect((await list(test.channel))[0]!.alerts).toBe(((await call(test.channel, "GET", "/alerts")).alerts as Json[]).length - 1);
  });
});
