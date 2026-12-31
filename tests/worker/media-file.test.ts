import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { runUpload } from "../../src/channel/media-upload";
import type { ChangeContext } from "../../src/channel/changes/context";
import { MEDIA_RESERVATION_TTL_MS, MEDIA_UPLOAD_MAX_MS } from "../../src/media";
import { MAX_CHANNEL_MEDIA_BYTES } from "../../src/shared/media-limits";
import { actorHeaders } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  removeMember(channelId: string, userId: string): Promise<string | null>;
  bumpEpoch(userId: string): Promise<unknown>;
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

async function person(id = uniqueTwitchId()): Promise<Person> {
  sequence += 1;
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

/** The keys of the uploads that were given up, sorted. */
const abandoned = async (channel: Person): Promise<string[]> =>
  (await sql(channel, "SELECT reservation_id FROM media_upload_reservation WHERE bytes = 0"))
    .map((row) => `c/${channel.id}/media/${String(row.reservation_id)}`).sort();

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

  it("prüft Art, Typ, Inhalt, Zuschnitt und Kontingent; was schon in R2 liegt, ist vorgemerkt", async () => {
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
    // Nur die beiden mit unpassendem Zuschnitt kamen bis zum Put.
    expect(await objects(channel)).toHaveLength(2);
    expect(await abandoned(channel)).toEqual((await objects(channel)).sort());
    expect((await replace(channel, image)).status).toBe(200);
  });

  it("von zwei gleichzeitigen gewinnt eines; nach Löschen während des Uploads ist die Datei vorgemerkt", async () => {
    const channel = await addChannel();
    const id = (await medium(channel)).id as number;
    const statuses = (await Promise.all([replace(channel, id), replace(channel, id)])).map((response) => response.status);
    expect(statuses.sort()).toEqual([200, 409]);
    const kept = keyOf(await listed(channel, id));
    // Der Verlierer merkt nur seine eigene Datei vor.
    expect((await objects(channel)).filter((key) => key !== kept)).toEqual(await abandoned(channel));
    expect(await abandoned(channel)).toHaveLength(1);

    const other = (await medium(channel)).id as number;
    const put = env.MEDIA.put.bind(env.MEDIA);
    vi.spyOn(env.MEDIA, "put").mockImplementationOnce(async (...args) => {
      const stored = await put(...args);
      await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ?", Date.now(), other);
      return stored;
    });
    const response = await replace(channel, other);
    expect([response.status, await errorOf(response)]).toEqual([409, "media_changed"]);
    expect((await objects(channel)).filter((key) => key !== kept).sort()).toEqual(await abandoned(channel));
    expect(await abandoned(channel)).toHaveLength(2);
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

  it("behält die Lautstärke beim Ersetzen, auch ohne den Zuschnitt", async () => {
    const channel = await addChannel();
    const clip = await medium(channel, video(5_000), false);
    const id = clip.id as number;
    expect((await api(channel, "PATCH", `/media/${String(id)}`, { trim_start_ms: 500, trim_end_ms: 4_000, volume: 0.4 }))
      .status).toBe(200);
    await env.MEDIA.delete(keyOf(clip));
    const response = await replace(channel, id, { ...video(3_000), dropTrim: true });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({ trim_start_ms: null, trim_end_ms: null, volume: 0.4 });
    expect(await listed(channel, id)).toMatchObject({ volume: 0.4 });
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

const ownMedia = (channel: Person): Promise<Json[]> => sql(channel, "SELECT * FROM media WHERE r2_key NOT LIKE 'default/%' ORDER BY id");
const reservations = (channel: Person): Promise<Json[]> => sql(channel, "SELECT * FROM media_upload_reservation ORDER BY created_at");
const entryCount = async (channel: Person): Promise<number> => (await sql(channel, "SELECT seq FROM change_entry")).length;

/** Runs `then` with the key, right after the next file is stored and before the upload goes on. */
function afterPut(then: (key: string) => Promise<unknown>): void {
  const put = env.MEDIA.put.bind(env.MEDIA);
  vi.spyOn(env.MEDIA, "put").mockImplementationOnce(async (...args) => {
    const stored = await put(...args);
    await then(args[0]);
    return stored;
  });
}

/** Whoever waits for the longest duration of an upload waits only a moment. */
function shortenUploads(): void {
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay?: number, ...args: unknown[]) =>
    real(run, delay !== undefined && delay > MEDIA_UPLOAD_MAX_MS - 60_000 ? 50 : delay, ...args as [])) as typeof setTimeout);
}

describe.each(["Upload", "Ersatz"] as const)("Reservierung nennt die Datei: %s", (way) => {
  type Send = (values?: Omit<Upload, "path">, by?: Person) => Promise<Response>;
  /** A channel and one way to store a file in it. */
  async function setup(): Promise<{ channel: Person; send: Send }> {
    const channel = await addChannel();
    if (way === "Upload") return { channel, send: (values, by) => upload(channel, { path: "/media", ...values }, by ?? channel) };
    const { id } = await medium(channel);
    return { channel, send: (values, by) => replace(channel, id as number, values, by ?? channel) };
  }

  it("steht vor dem Put da und ist nach Erfolg weg", async () => {
    const { channel, send } = await setup();
    let seen: Json[] = [];
    let key = "";
    const put = env.MEDIA.put.bind(env.MEDIA);
    vi.spyOn(env.MEDIA, "put").mockImplementationOnce(async (...args) => {
      key = args[0];
      seen = await reservations(channel);
      return put(...args);
    });
    expect((await send()).ok).toBe(true);
    // Ein Ersatz ohne Zuwachs trägt 1 Byte ein, denn 0 heißt abgebrochen.
    expect(seen).toMatchObject([{ reservation_id: key.split("/").at(-1), bytes: way === "Upload" ? PNG.byteLength : 1 }]);
    expect(key).toBe(`c/${channel.id}/media/${String(seen[0]!.reservation_id)}`);
    expect(await reservations(channel)).toEqual([]);
    expect(await ownMedia(channel)).toMatchObject([{ r2_key: key }]);
  });

  it("vor dem Put gescheitert: Reservierung weg", async () => {
    const { channel, send } = await setup();
    expect((await send({ bytes: new Uint8Array(9).fill(1) })).status).toBe(400);
    expect(await reservations(channel)).toEqual([]);
  });

  it("gescheiterter Put: vorgemerkt, nichts gelöscht, Kontingent auch bei gestörtem R2 sofort frei", async () => {
    const { channel, send } = await setup();
    for (let index = (await ownMedia(channel)).length; index < 99; index += 1) {
      await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at)
        VALUES (?, 'image', 'image/png', 1, 'voll', 0)`, `c/fixture/media/${String(index)}`);
    }
    const remove = vi.spyOn(env.MEDIA, "delete").mockRejectedValue(new Error("r2_down"));
    vi.spyOn(env.MEDIA, "put").mockRejectedValueOnce(new Error("r2_down"));
    const failed = await send();
    expect([failed.status, await errorOf(failed)]).toEqual([502, "media_storage_failed"]);
    expect(await reservations(channel)).toMatchObject([{ bytes: 0 }]);
    expect(remove).not.toHaveBeenCalled();
    expect((await upload(channel, { path: "/media" })).status).toBe(201);
  });

  for (const [table, error] of [["media", "media_metadata_failed"], ["change_element", "change_log_failed"]] as const) {
    it(`gescheiterte Transaktion (${table}): vorgemerkt, nichts gelöscht`, async () => {
      const { channel, send } = await setup();
      const before = [await ownMedia(channel), await entryCount(channel)];
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      await sql(channel, `CREATE TRIGGER broken BEFORE ${way === "Ersatz" && table === "media" ? "UPDATE" : "INSERT"} ON ${table}
        BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
      const remove = vi.spyOn(env.MEDIA, "delete");
      const response = await send();
      expect([response.status, await errorOf(response)]).toEqual([500, error]);
      await sql(channel, "DROP TRIGGER broken");
      expect([await ownMedia(channel), await entryCount(channel)]).toEqual(before);
      expect(await abandoned(channel)).toEqual(await objects(channel));
      expect(await objects(channel)).toHaveLength(1);
      expect(remove).not.toHaveBeenCalled();
    });
  }

  for (const [state, query, left] of [
    ["zu alte", `UPDATE media_upload_reservation SET created_at = created_at - ${String(MEDIA_UPLOAD_MAX_MS)}`, 1],
    ["vorgemerkte", "UPDATE media_upload_reservation SET bytes = 0", 1],
    ["fehlende", "DELETE FROM media_upload_reservation", 0]
  ] as const) {
    it(`eine ${state} Reservierung lässt weder Medienzeile noch Eintrag zu`, async () => {
      const { channel, send } = await setup();
      const before = [await ownMedia(channel), await entryCount(channel)];
      const remove = vi.spyOn(env.MEDIA, "delete");
      afterPut(() => sql(channel, query));
      const response = await send();
      expect([response.status, await errorOf(response)]).toEqual([408, "upload_timeout"]);
      expect([await ownMedia(channel), await entryCount(channel)]).toEqual(before);
      expect(await abandoned(channel)).toHaveLength(left);
      expect(await reservations(channel)).toHaveLength(left);
      expect(remove).not.toHaveBeenCalled();
    });
  }

  for (const [loss, status, error, lose] of [
    ["Rolle entzogen", 403, "forbidden", (channel, by) => directory().removeMember(channel.id, by.id)],
    ["Session widerrufen", 403, "forbidden", (_channel, by) => directory().bumpEpoch(by.id)],
    ["Kanal gesperrt", 403, "forbidden", (channel) => directory().setStatus(channel.id, "suspended")],
    ["Verzeichnis nicht erreichbar", 503, "authorization_unavailable", async () => {
      vi.spyOn(env.DIRECTORY, "getByName").mockImplementationOnce(() => { throw new Error("directory_down"); });
    }]
  ] as Array<[string, number, string, (channel: Person, by: Person) => Promise<unknown>]>) {
    it(`während der Übertragung ${loss}: weder Medienzeile noch Eintrag, Datei vorgemerkt`, async () => {
      const { channel, send } = await setup();
      const manager = await person();
      await directory().addMember(channel.id, manager.id, "mod", "manager", channel.id);
      const before = [await ownMedia(channel), await entryCount(channel)];
      const remove = vi.spyOn(env.MEDIA, "delete");
      afterPut(() => lose(channel, manager));
      const response = await send({}, manager);
      expect([response.status, await errorOf(response)]).toEqual([status, error]);
      expect([await ownMedia(channel), await entryCount(channel)]).toEqual(before);
      expect(await abandoned(channel)).toHaveLength(1);
      expect(await abandoned(channel)).toEqual(await objects(channel));
      expect(remove).not.toHaveBeenCalled();
    });
  }

  it("ein angehaltener Put endet mit 408 und ist vorgemerkt, auch wenn er danach noch fertig wird", async () => {
    const { channel, send } = await setup();
    const before = await ownMedia(channel);
    shortenUploads();
    const put = env.MEDIA.put.bind(env.MEDIA);
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    let late: Promise<unknown> | undefined;
    vi.spyOn(env.MEDIA, "put").mockImplementationOnce((...args) => {
      const work = put(...args).then(async (stored) => { await gate; return stored; });
      late = work;
      return work;
    });
    const response = await send();
    expect([response.status, await errorOf(response)]).toEqual([408, "upload_timeout"]);
    expect(await reservations(channel)).toMatchObject([{ bytes: 0 }]);
    finish();
    await late;
    expect(await ownMedia(channel)).toEqual(before);
    expect(await abandoned(channel)).toEqual(await objects(channel));
  });
});

describe("Reservierungen und Kontingent", () => {
  it("Reste ab 60 min zählen nicht und bleiben für den Alarm stehen, jüngere zählen", async () => {
    const channel = await addChannel();
    const reserve = (id: string, age: number): Promise<unknown> => sql(channel,
      "INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, ?, ?)", id,
      MAX_CHANNEL_MEDIA_BYTES, Date.now() - age);
    await reserve("alt", MEDIA_RESERVATION_TTL_MS);
    expect((await upload(channel, { path: "/media" })).status).toBe(201);
    expect(await reservations(channel)).toMatchObject([{ reservation_id: "alt" }]);
    await reserve("jung", MEDIA_RESERVATION_TTL_MS - 60_000);
    expect((await upload(channel, { path: "/media" })).status).toBe(413);
  });

  it("nach 10 Abbrüchen binnen einer Stunde ist Schluss, für Upload und Ersatz; danach geht es wieder", async () => {
    const channel = await addChannel();
    const id = (await medium(channel)).id as number;
    const put = vi.spyOn(env.MEDIA, "put").mockRejectedValue(new Error("r2_down"));
    for (let index = 0; index < 10; index += 1) {
      const failed = index % 2 === 0 ? await upload(channel, { path: "/media" }) : await replace(channel, id);
      expect([failed.status, await errorOf(failed)]).toEqual([502, "media_storage_failed"]);
    }
    put.mockRestore();
    const next = vi.spyOn(env.MEDIA, "put");
    for (const refused of [await upload(channel, { path: "/media" }), await replace(channel, id)]) {
      expect([refused.status, await errorOf(refused)]).toEqual([413, "media_limit"]);
    }
    expect(next).not.toHaveBeenCalled();
    expect(await reservations(channel)).toHaveLength(10);
    // Die Reste liegen noch da, etwa weil R2 weiter nicht löscht, zählen aber nicht mehr.
    await sql(channel, "UPDATE media_upload_reservation SET created_at = created_at - ?", MEDIA_RESERVATION_TTL_MS);
    expect((await upload(channel, { path: "/media" })).status).toBe(201);
    expect((await replace(channel, id)).status).toBe(200);
    expect(await reservations(channel)).toHaveLength(10);
  });

  it("ein Super-Admin lädt auch in einen gesperrten Kanal hoch", async () => {
    const channel = await addChannel();
    const admin = await person("9001");
    await directory().setStatus(channel.id, "suspended");
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('admin', ?)", JSON.stringify({ suspended: true }));
    const response = await upload(channel, { path: "/media" }, admin);
    expect(response.status, await response.clone().text()).toBe(201);
    expect(await ownMedia(channel)).toHaveLength(1);
    expect(await reservations(channel)).toEqual([]);
    expect(await sql(channel, "SELECT actor_id, actor_role FROM change_entry ORDER BY seq DESC LIMIT 1"))
      .toEqual([{ actor_id: "9001", actor_role: "admin" }]);
  });

  it("eine Person ohne Session-Epoche bekommt 403, die Datei ist vorgemerkt", async () => {
    const channel = await addChannel();
    const id = (await medium(channel)).id as number;
    const before = [await ownMedia(channel), await entryCount(channel)];
    for (const [index, path] of ["/media", `/media/${String(id)}/file`].entries()) {
      const response = await env.CHANNEL.getByName(channel.id).fetch(new Request(`https://channel.internal${path}`, {
        method: "POST", body: PNG.slice(), headers: { ...actorHeaders(), "content-type": "image/png",
          "content-length": String(PNG.byteLength), "x-aw-name": "neu" } }));
      expect([response.status, await errorOf(response)], path).toEqual([403, "forbidden"]);
      expect(await abandoned(channel)).toHaveLength(index + 1);
      expect(await abandoned(channel)).toEqual((await objects(channel)).sort());
    }
    expect([await ownMedia(channel), await entryCount(channel)]).toEqual(before);
  });

  it("Ersatz: eine unerwartete Ausnahme merkt vor", async () => {
    const channel = await addChannel();
    const id = (await medium(channel)).id as number;
    const remove = vi.spyOn(env.MEDIA, "delete");
    // Das Lesen der Zeile nach dem Put wirft.
    afterPut(() => sql(channel, "ALTER TABLE media RENAME TO media_weg"));
    const failed = await replace(channel, id).catch(() => null);
    expect(failed?.ok ?? false).toBe(false);
    await sql(channel, "ALTER TABLE media_weg RENAME TO media");
    expect(await abandoned(channel)).toHaveLength(1);
    expect(await abandoned(channel)).toEqual(await objects(channel));
    expect(remove).not.toHaveBeenCalled();
  });

  it("eine Ausnahme nach dem Put geht durch und merkt vor, nach dem Speichern ändert sie nichts", async () => {
    const channel = await addChannel();
    const run = (isSaved: boolean): Promise<string> => runInDurableObject(env.CHANNEL.getByName(channel.id),
      async (instance: unknown) => {
        const changes = (instance as { changeContext(): ChangeContext }).changeContext();
        const request = new Request("https://channel.internal/media", { method: "POST", body: PNG.slice(), headers: {
          "content-type": "image/png", "content-length": String(PNG.byteLength), "x-aw-name": "bild.png" } });
        return runUpload({ env: testEnv, changes, channelId: channel.id, request, wake: () => undefined }, async (_media, save) => {
          if (isSaved) expect(save(() => undefined)).toBeNull();
          throw new Error("unerwartet");
        }).then(() => "ok", (error: Error) => error.message);
      });
    expect(await run(true)).toBe("unerwartet");
    expect(await reservations(channel)).toEqual([]);
    expect(await run(false)).toBe("unerwartet");
    expect(await reservations(channel)).toMatchObject([{ bytes: 0 }]);
  });
});
