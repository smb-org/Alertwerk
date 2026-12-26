import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { MAX_CHANNEL_MEDIA_BYTES } from "../../src/shared/media-limits";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<unknown>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<unknown>;
  setStatus(channelId: string, status: "suspended"): Promise<unknown>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface Person { id: string; cookie: string }

const testEnv = env as unknown as WorkerEnvironment;
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
const stubs = new Set<ChannelAlarmStub>();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
let sequence = 0;

async function person(): Promise<Person> {
  sequence += 1;
  const id = uniqueTwitchId();
  const login = `datei_${String(sequence)}`;
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { id, cookie };
}

async function addChannel(): Promise<Person> {
  const owner = await person();
  await directory().addChannel({ broadcasterId: owner.id, login: "kanal", displayName: "Kanal", createdBy: owner.id });
  const activated = await activateChannel(testEnv, owner.id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const rpc = env.CHANNEL.getByName(owner.id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(rpc);
  await rpc.suppressAlarmsForTest!(true);
  return owner;
}

interface Upload { path: string; bytes?: Uint8Array; type?: string; duration?: number; origin?: string; dropTrim?: boolean }

function upload(channel: Person, { path, bytes = PNG, type = "image/png", duration, origin = "https://alertwerk.test", dropTrim }: Upload,
  by: Person | null = channel): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method: "POST",
    body: bytes.slice(), headers: { ...(by ? { cookie: by.cookie } : {}), origin, "content-type": type,
      "content-length": String(bytes.byteLength), "x-aw-name": "neu",
      ...(duration === undefined ? {} : { "x-aw-duration-ms": String(duration) }),
      ...(dropTrim ? { "x-aw-drop-trim": "1" } : {}) } }), testEnv);
}

async function api(channel: Person, method: string, path: string, body?: Json): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }), testEnv);
}

const sql = (channel: Person, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());

const listed = async (channel: Person, id: number): Promise<Json> =>
  ((await (await api(channel, "GET", "/media")).json() as Json).media as Json[]).find((item) => item.id === id)!;
const keyOf = (item: Json): string => decodeURIComponent((item.url as string).slice("/media/".length));
const objects = async (channel: Person): Promise<string[]> =>
  (await env.MEDIA.list({ prefix: `c/${channel.id}/media/` })).objects.map((object) => object.key);

/** A stored medium; `lost` takes its file away. */
async function medium(channel: Person, values: Omit<Upload, "path"> = {}, lost = true): Promise<Json> {
  const response = await upload(channel, { path: "/media", ...values });
  expect(response.status, await response.clone().text()).toBe(201);
  const created = await response.json() as Json;
  if (lost) await env.MEDIA.delete(keyOf(created));
  return created;
}

const video = (duration: number): Omit<Upload, "path"> => ({ bytes: WEBM, type: "video/webm", duration });
const replace = (channel: Person, id: number, values: Omit<Upload, "path"> = {}, by: Person | null = channel): Promise<Response> =>
  upload(channel, { path: `/media/${String(id)}/file`, ...values }, by);
const errorOf = async (response: Response): Promise<string> => (await response.json() as Json).error as string;

// Nur wenige Kanäle dürfen gleichzeitig aktiv sein.
async function suspendActiveChannels(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}

beforeEach(suspendActiveChannels);
afterEach(async () => {
  vi.restoreAllMocks();
  await suspendActiveChannels();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

describe("POST /media/<id>/file", () => {
  it("meldet fehlende Dateien und ersetzt sie unter neuer Adresse, Id, Name, Zuschnitt und Eintrag bleiben", async () => {
    const channel = await addChannel();
    const before = await medium(channel, video(5_000), false);
    const id = before.id as number;
    expect((await api(channel, "PATCH", `/media/${String(id)}`, { name: "clip", trim_start_ms: 500, trim_end_ms: 4_000 }))
      .status).toBe(200);
    expect(await listed(channel, id)).toMatchObject({ file_missing: false });
    await env.MEDIA.delete(keyOf(before));
    expect(await listed(channel, id)).toMatchObject({ file_missing: true });

    const response = await replace(channel, id, { ...video(6_000), bytes: new Uint8Array([...WEBM, 9]) });
    expect(response.status, await response.clone().text()).toBe(200);
    const after = await listed(channel, id);
    expect(after).toMatchObject({ id, name: "clip", trim_start_ms: 500, trim_end_ms: 4_000, duration_ms: 6_000,
      bytes: WEBM.byteLength + 1, file_missing: false });
    expect(after.url).not.toBe(before.url);
    expect(await objects(channel)).toEqual([keyOf(after)]);
    expect(await sql(channel, "SELECT * FROM media_upload_reservation")).toEqual([]);

    const history = await (await api(channel, "GET", "/changes?limit=1")).json() as Json;
    expect(history.entries[0]).toMatchObject({ action: "update", reason: "media_file", restorable: false,
      elements: [{ kind: "media", key: String(id), name: "clip" }] });
  });

  it("nur wenn die Datei wirklich fehlt, für eigene Medien, die es gibt", async () => {
    const channel = await addChannel();
    const present = await medium(channel, {}, false);
    const refused = await replace(channel, present.id as number);
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("media_file_present");
    expect((await replace(channel, 999_999)).status).toBe(404);
    const [system] = await sql(channel, "SELECT id FROM media WHERE r2_key LIKE 'default/%' LIMIT 1");
    expect((await replace(channel, system!.id as number)).status).toBe(403);
    const gone = await medium(channel);
    expect((await api(channel, "DELETE", `/media/${String(gone.id)}`)).status).toBe(204);
    expect((await replace(channel, gone.id as number)).status).toBe(409);
    expect(await objects(channel)).toEqual([keyOf(present)]);
  });

  it("prüft Art, Typ, Inhalt, Zuschnitt und Kontingent und lässt nichts liegen", async () => {
    const channel = await addChannel();
    const image = (await medium(channel)).id as number;
    const clip = (await medium(channel, video(5_000), false));
    expect((await api(channel, "PATCH", `/media/${String(clip.id)}`, { trim_start_ms: 0, trim_end_ms: 4_000 })).status).toBe(200);
    await env.MEDIA.delete(keyOf(clip));

    for (const [id, values, status, error] of [
      [image, video(1_000), 400, "media_kind_mismatch"],
      [image, { type: "text/html" }, 415, "unsupported_media_type"],
      [image, { bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]) }, 400, "media_signature_mismatch"],
      [clip.id as number, video(3_000), 409, "trim_exceeds_file"],
      [clip.id as number, { bytes: WEBM, type: "video/webm" }, 409, "trim_exceeds_file"]
    ] as const) {
      const response = await replace(channel, id, values);
      expect([response.status, await errorOf(response)], error).toEqual([status, error]);
    }
    // Ein volles Kontingent verhindert nur, dass die neue Datei größer ist als die alte.
    await sql(channel, "UPDATE media SET bytes = ? WHERE id = ?", MAX_CHANNEL_MEDIA_BYTES - PNG.byteLength, clip.id as number);
    const tooBig = await replace(channel, image, { bytes: new Uint8Array([...PNG, 1]) });
    expect([tooBig.status, await errorOf(tooBig)]).toEqual([413, "media_limit"]);
    expect(await objects(channel)).toEqual([]);
    expect(await sql(channel, "SELECT * FROM media_upload_reservation")).toEqual([]);
    expect((await replace(channel, image)).status).toBe(200);
  });

  it("von zwei gleichzeitigen gewinnt eines; Löschen während des Uploads hinterlässt keine Datei", async () => {
    const channel = await addChannel();
    const id = (await medium(channel)).id as number;
    const statuses = (await Promise.all([replace(channel, id), replace(channel, id)])).map((response) => response.status);
    expect(statuses.sort()).toEqual([200, 409]);
    expect(await objects(channel)).toEqual([keyOf(await listed(channel, id))]);

    const other = (await medium(channel)).id as number;
    const put = env.MEDIA.put.bind(env.MEDIA);
    vi.spyOn(env.MEDIA, "put").mockImplementationOnce(async (...args) => {
      const stored = await put(...args);
      await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ?", Date.now(), other);
      return stored;
    });
    const response = await replace(channel, other);
    expect([response.status, await errorOf(response)]).toEqual([409, "media_changed"]);
    expect(await objects(channel)).toHaveLength(1);
  });

  it("Rechte: Besitzer und Verwalter, sonst niemand, und nie über Kanalgrenzen", async () => {
    const channel = await addChannel();
    const manager = await person();
    await directory().addMember(channel.id, manager.id, "mod", "manager", channel.id);
    const other = await addChannel();
    const id = (await medium(channel)).id as number;
    expect((await replace(channel, id, {}, null)).status).toBe(401);
    expect((await replace(channel, id, {}, other)).status).toBe(404);
    expect((await replace(channel, id, {}, await person())).status).toBe(404);
    expect((await replace(channel, id, { origin: "https://fremd.test" })).status).toBe(403);
    // Die Id eines anderen Kanals gibt es im eigenen nicht.
    expect((await replace(other, id + 1_000)).status).toBe(404);
    expect((await replace(channel, id, {}, manager)).status).toBe(200);
  });

  it("ersetzt auf ausdrücklichen Wunsch ohne Zuschnitt; die alte Zuschnitt-Änderung passt dann ehrlich nicht mehr", async () => {
    const channel = await addChannel();
    const clip = await medium(channel, video(5_000), false);
    const id = clip.id as number;
    for (const end of [4_500, 4_000]) {
      expect((await api(channel, "PATCH", `/media/${String(id)}`, { trim_start_ms: 500, trim_end_ms: end })).status).toBe(200);
    }
    const trimChange = ((await (await api(channel, "GET", "/changes?limit=1")).json() as Json).entries as Json[])[0]!;
    await env.MEDIA.delete(keyOf(clip));
    const response = await replace(channel, id, { ...video(3_000), dropTrim: true });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await listed(channel, id)).toMatchObject({ trim_start_ms: null, trim_end_ms: null, duration_ms: 3_000 });
    expect(((await (await api(channel, "GET", "/changes?limit=1")).json() as Json).entries as Json[])[0]).toMatchObject({
      reason: "media_file_untrimmed", restorable: false,
      elements: [{ summary: { fields: expect.arrayContaining(["trim_start_ms", "trim_end_ms", "duration_ms"]) } }] });
    const plan = await (await api(channel, "POST", "/changes/restore/plan", { seqs: [trimChange.seq] })).json() as Json;
    expect(JSON.stringify(plan)).toContain("trim_exceeds_file");
    expect(JSON.stringify(plan)).not.toContain("old_format");
  });

  it("gibt abgespielten Ereignissen die neue Adresse", async () => {
    const channel = await addChannel();
    const lost = await medium(channel);
    const url = `${String(lost.url)}?t=token`;
    await sql(channel, `INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, payload, render)
      VALUES (900, 'm', 'channel.cheer', '1', 0, 0, 'done', '{}', ?)`, JSON.stringify({ scene: { layers: [{ media: { url } }] } }));
    expect((await replace(channel, lost.id as number)).status).toBe(200);
    const [event] = await sql(channel, "SELECT render FROM event WHERE seq = 900");
    const after = await listed(channel, lost.id as number);
    expect(event!.render).toContain(`${String(after.url)}?t=token`);
    expect(event!.render).not.toContain(String(lost.url));
  });

  it("GET /media antwortet auch ohne R2-Auflistung, dann ohne Aussage über fehlende Dateien", async () => {
    const channel = await addChannel();
    const id = (await medium(channel)).id as number;
    const list = vi.spyOn(env.MEDIA, "list").mockRejectedValueOnce(new Error("r2_down"));
    const failed = await listed(channel, id);
    expect(failed).toMatchObject({ id });
    expect(failed).not.toHaveProperty("file_missing");
    list.mockImplementationOnce(() => new Promise(() => {}));
    expect(await listed(channel, id)).not.toHaveProperty("file_missing");
    expect(await listed(channel, id)).toMatchObject({ file_missing: true });
  });
});
