import { env, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetMediaDue, type ChangeContext, type MediaDueCache } from "../../src/channel/changes/context";
import { EVENT_VERSIONS } from "../../src/channel/constants";
import { cleanUpUploads, nextUploadCleanupAt } from "../../src/channel/media-upload";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { fixtureFor } from "../../src/fixtures";
import { MEDIA_RESERVATION_TTL_MS } from "../../src/media";
import { actorHeaders } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Row = Record<string, SqlStorageValue>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface ChannelRpc extends ChannelAlarmStub {
  activate(id: string): Promise<boolean>;
  getAlarmForTest(): Promise<number | null>;
  drainBackgroundWorkForTest(): Promise<void>;
  ingest(...args: unknown[]): Promise<string>;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RETRY_KEY = "upload_cleanup_retry_at";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const stubs = new Set<ChannelAlarmStub>();

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

interface Channel { id: string; rpc: ChannelRpc; stub: DurableObjectStub }

function connect(id: string): Channel {
  const stub = env.CHANNEL.getByName(id);
  return { id, rpc: stub as unknown as ChannelRpc, stub };
}

async function addChannel(suspended = false): Promise<Channel> {
  const channel = connect(uniqueTwitchId());
  const { id, rpc } = channel;
  stubs.add(rpc);
  await rpc.activate(id);
  if (suspended) {
    // Without entries in the history a suspended channel has nothing else to wake up for.
    await within(channel, (ctx) => {
      ctx.sql.exec("DELETE FROM change_entry");
      ctx.sql.exec("DELETE FROM change_element");
      ctx.writeKv("admin", JSON.stringify({ suspended: true }));
    });
    await wake(channel);
    expect(await rpc.getAlarmForTest()).toBeNull();
  }
  return channel;
}

function within<T>(channel: Channel, run: (ctx: ChangeContext, instance: Json) => T | Promise<T>): Promise<T> {
  return runInDurableObject(channel.stub, (instance: unknown) =>
    run((instance as { changeContext(): ChangeContext }).changeContext(), instance as Json));
}

const sql = (channel: Channel, query: string, ...values: SqlStorageValue[]): Promise<Row[]> =>
  within(channel, (ctx) => ctx.sql.exec(query, ...values).toArray());
const wake = (channel: Channel): Promise<void> =>
  within(channel, (_ctx, instance) => (instance.nextWake as () => Promise<void>).call(instance));
const alarm = async (channel: Channel): Promise<void> => {
  await runDurableObjectAlarm(channel.stub);
  await channel.rpc.drainBackgroundWorkForTest();
};
const keyOf = (channel: Channel, id: string): string => `c/${channel.id}/media/${id}`;
const files = async (channel: Channel): Promise<string[]> =>
  (await env.MEDIA.list({ prefix: `c/${channel.id}/` })).objects.map((object) => object.key.split("/").at(-1)!).sort();
const reservations = async (channel: Channel): Promise<unknown[]> =>
  (await sql(channel, "SELECT reservation_id FROM media_upload_reservation ORDER BY created_at, reservation_id"))
    .map((row) => row.reservation_id);

/** What an upload that was given up leaves behind. */
async function addLeftover(channel: Channel, id: string, createdAt: number): Promise<void> {
  await env.MEDIA.put(keyOf(channel, id), PNG);
  await sql(channel, "INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, 0, ?)", id, createdAt);
}

async function addMedium(channel: Channel, id: string, trashedAt: number | null = null): Promise<void> {
  await env.MEDIA.put(keyOf(channel, id), PNG);
  await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, pending_deletion, trashed_at)
    VALUES (?, 'image', 'image/png', 9, ?, 1, ?, ?)`, keyOf(channel, id), id, trashedAt === null ? 0 : 1, trashedAt);
  await within(channel, (_ctx, instance) => { forgetMediaDue({ mediaDue: instance.mediaDue as MediaDueCache }); });
}

/** Records what R2 is asked to delete. Requests that `holds` picks wait for `release`. */
function watchDeletes(holds: (keys: string[]) => boolean = () => false): { calls: string[][]; release: () => void } {
  const remove = env.MEDIA.delete.bind(env.MEDIA);
  const calls: string[][] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(env.MEDIA, "delete").mockImplementation(async (keys) => {
    const list = [keys].flat();
    calls.push(list);
    if (holds(list)) await held;
    await remove(keys);
  });
  return { calls, release };
}

const uploadRequest = (): Request => new Request("https://channel.internal/media", { method: "POST", body: PNG.slice(),
  headers: { ...actorHeaders(), "content-type": "image/png", "content-length": String(PNG.byteLength), "x-aw-name": "bild.png" } });
const upload = (channel: Channel): Promise<Json> => within(channel, async (_ctx, instance) => {
  const response = await (instance.fetch as (request: Request) => Promise<Response>).call(instance, uploadRequest());
  return { status: response.status, body: await response.json() };
});
/** Moves every reservation an hour into the past, as if that time had gone by. */
const letHourPass = async (channel: Channel): Promise<void> => {
  await sql(channel, "UPDATE media_upload_reservation SET created_at = created_at - ?", MEDIA_RESERVATION_TTL_MS);
  await wake(channel);
};

describe("Reste abgebrochener Uploads", () => {
  for (const suspended of [false, true]) {
    it(`${suspended ? "gesperrter" : "aktiver"} Kanal: nach 60 min weg, nach 59 min noch da`, async () => {
      const channel = await addChannel(suspended);
      const young = Date.now() - 59 * MINUTE;
      await addLeftover(channel, "alt", Date.now() - HOUR);
      await addLeftover(channel, "jung", young);
      await wake(channel);
      expect(await channel.rpc.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
      await alarm(channel);
      expect(await files(channel)).toEqual(["jung"]);
      expect(await reservations(channel)).toEqual(["jung"]);
      expect(await channel.rpc.getAlarmForTest()).toBe(young + HOUR);
      expect(await sql(channel, "SELECT seq FROM change_entry WHERE action = 'purge'")).toEqual([]);
    });
  }

  it("eine Datei mit Medienzeile bleibt, auch im Papierkorb; nur die Reservierung geht", async () => {
    const channel = await addChannel();
    const { calls } = watchDeletes();
    await addMedium(channel, "genutzt");
    await addMedium(channel, "papierkorb", Date.now() - DAY);
    for (const id of ["genutzt", "papierkorb", "rest"]) await addLeftover(channel, id, Date.now() - 2 * HOUR);
    await wake(channel);
    await alarm(channel);
    expect(calls).toEqual([[keyOf(channel, "rest")]]);
    expect(await files(channel)).toEqual(["genutzt", "papierkorb"]);
    expect(await reservations(channel)).toEqual([]);
    expect(await sql(channel, "SELECT id FROM media WHERE r2_key LIKE 'c/%'")).toHaveLength(2);
    // Gibt es nichts zu löschen, wird R2 nicht gefragt, und es bleibt keine Sperrzeit.
    await addLeftover(channel, "genutzt", Date.now() - 2 * HOUR);
    await wake(channel);
    await alarm(channel);
    expect(calls).toHaveLength(1);
    expect(await reservations(channel)).toEqual([]);
    await within(channel, (ctx) => { expect(Number(ctx.readKv(RETRY_KEY))).toBe(0); });
  });

  it("scheitert R2 zweimal, folgt je Stunde ein Versuch, ohne Schlüssel im Log", async () => {
    const channel = await addChannel();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const now = Date.now();
    await addLeftover(channel, "rest", now - HOUR);
    await within(channel, async (ctx) => {
      const remove = vi.fn(async (keys: string[]) => { throw new Error(`r2_down ${keys.join()}`); });
      for (const hour of [0, 1]) {
        const at = now + hour * HOUR;
        expect(nextUploadCleanupAt(ctx, at)).toBeLessThanOrEqual(at);
        await cleanUpUploads(ctx, { delete: remove }, at);
        expect(nextUploadCleanupAt(ctx, at)).toBe(at + HOUR);
        // Vor der Zeit passiert nichts.
        await cleanUpUploads(ctx, { delete: remove }, at + HOUR - 1);
        expect(remove).toHaveBeenCalledTimes(hour + 1);
      }
      expect(logged).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(channel.id);
      await cleanUpUploads(ctx, env.MEDIA, now + 2 * HOUR);
      expect(nextUploadCleanupAt(ctx, now + 2 * HOUR)).toBeNull();
    });
    expect(await files(channel)).toEqual([]);
    expect(await reservations(channel)).toEqual([]);
  });

  it("bis zum Ende der Sperrzeit wird die Tabelle nicht gelesen", async () => {
    const channel = await addChannel();
    const now = Date.now();
    await addLeftover(channel, "rest", now - HOUR);
    await within(channel, (ctx) => {
      let reads = 0;
      const counting = { ...ctx, sql: { exec: (query: string, ...values: SqlStorageValue[]) => {
        if (query.includes("media_upload_reservation")) reads += 1;
        return ctx.sql.exec(query, ...values);
      } } as unknown as SqlStorage };
      ctx.writeKv(RETRY_KEY, String(now + MINUTE));
      expect(nextUploadCleanupAt(counting, now)).toBe(now + MINUTE);
      expect(nextUploadCleanupAt(counting, now, true)).toBe(now + HOUR);
      expect(reads).toBe(0);
      expect(nextUploadCleanupAt(counting, now + MINUTE)).toBe(now + MINUTE);
      expect(reads).toBe(1);
    });
  });

  for (const suspended of [false, true]) {
    it(`gestörtes R2 oder gestörte Ablage weckt den ${suspended ? "gesperrten" : "aktiven"} Kanal nicht in Dauerschleife`, async () => {
      const channel = await addChannel(suspended);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const remove = vi.spyOn(env.MEDIA, "delete").mockRejectedValue(new Error("r2_down"));
      await addLeftover(channel, "rest", Date.now() - HOUR);
      await wake(channel);
      await alarm(channel);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(await channel.rpc.getAlarmForTest()).toBeGreaterThan(Date.now() + MINUTE);
      expect(await reservations(channel)).toEqual(["rest"]);

      remove.mockRestore();
      await sql(channel, "DELETE FROM kv WHERE key = ?", RETRY_KEY);
      await sql(channel, `CREATE TRIGGER broken BEFORE DELETE ON media_upload_reservation
        BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
      await wake(channel);
      await alarm(channel);
      expect(await channel.rpc.getAlarmForTest()).toBeGreaterThan(Date.now() + MINUTE);
      expect(await reservations(channel)).toEqual(["rest"]);
    });
  }

  it("ein hängendes R2 endet an der Frist und gilt als Fehler", async () => {
    const channel = await addChannel();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const now = Date.now();
    await addLeftover(channel, "rest", now - HOUR);
    await within(channel, async (ctx) => {
      await cleanUpUploads(ctx, { delete: () => new Promise(() => undefined) }, now, Date.now() + 50);
      expect(nextUploadCleanupAt(ctx, now)).toBe(now + HOUR);
    });
    expect(await reservations(channel)).toEqual(["rest"]);
  });

  it("ein hängendes R2 hält weder Tick noch Alert noch Papierkorb auf", async () => {
    const channel = await addChannel();
    await addLeftover(channel, "rest", Date.now() - HOUR);
    await addMedium(channel, "papierkorb", Date.now() - 31 * DAY);
    const { calls, release } = watchDeletes((keys) => keys.includes(keyOf(channel, "rest")));
    await wake(channel);
    await runDurableObjectAlarm(channel.stub);
    await vi.waitFor(async () => { expect(await files(channel)).toEqual(["rest"]); });
    const follow = "channel.follow";
    expect(await channel.rpc.ingest(follow, EVENT_VERSIONS[follow], "waehrenddessen", Date.now(),
      fixtureFor(follow, { broadcasterId: channel.id, actorId: uniqueTwitchId() }))).toBe("accepted");
    await runDurableObjectAlarm(channel.stub);
    expect((await sql(channel, "SELECT status FROM event WHERE message_id = 'waehrenddessen'"))[0]!.status).not.toBe("pending_eval");
    expect(calls).toHaveLength(2);
    release();
    await channel.rpc.drainBackgroundWorkForTest();
    expect(await files(channel)).toEqual([]);
    expect(await reservations(channel)).toEqual([]);
  });

  it("101 Reste brauchen zwei Läufe, die ältesten zuerst", async () => {
    const channel = await addChannel();
    const now = Date.now();
    await within(channel, (ctx) => {
      for (let index = 0; index < 101; index += 1) {
        ctx.sql.exec("INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, 0, ?)",
          `rest-${String(index)}`, now - HOUR - index);
      }
    });
    const { calls } = watchDeletes();
    await wake(channel);
    await alarm(channel);
    expect(calls.map((keys) => keys.length)).toEqual([100]);
    expect(await reservations(channel)).toEqual(["rest-0"]);
    expect(await channel.rpc.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
    await alarm(channel);
    expect(calls.map((keys) => keys.length)).toEqual([100, 1]);
    expect(await reservations(channel)).toEqual([]);
  });

  it("eine Zeile aus einer älteren Version verschwindet folgenlos", async () => {
    const channel = await addChannel();
    await addMedium(channel, "genutzt");
    await sql(channel, "INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES ('ohne-datei', 500, ?)",
      Date.now() - DAY);
    await wake(channel);
    await alarm(channel);
    expect(await reservations(channel)).toEqual([]);
    expect(await files(channel)).toEqual(["genutzt"]);
  });

  for (const suspended of [false, true]) {
    it(`höhere Schemaversion, ${suspended ? "gesperrt" : "aktiv"}: nichts gelöscht, nichts geplant`, async () => {
      const channel = await addChannel(suspended);
      await addLeftover(channel, "rest", Date.now() - HOUR);
      const { calls } = watchDeletes();
      await wake(channel);
      await within(channel, async (ctx, instance) => {
        ctx.writeKv("schema_version", String(SCHEMA_VERSION + 1));
        expect(nextUploadCleanupAt(ctx, Date.now())).toBeNull();
        await cleanUpUploads(ctx, env.MEDIA, Date.now());
        await (instance.alarm as () => Promise<void>).call(instance);
      });
      await channel.rpc.drainBackgroundWorkForTest();
      const next = await channel.rpc.getAlarmForTest();
      if (suspended) expect(next).toBeNull(); else expect(next).toBeGreaterThan(Date.now() + MINUTE);
      expect(calls).toEqual([]);
      expect(await files(channel)).toEqual(["rest"]);
      expect(await reservations(channel)).toEqual(["rest"]);
      await sql(channel, "UPDATE kv SET value = ? WHERE key = 'schema_version'", String(SCHEMA_VERSION));
    });
  }
});

describe("Abbruch bis Aufräumen", () => {
  it("L1: Neustart nach dem Put. Der Alarm steht schon beim Put, auch im gesperrten Kanal, und löscht nach 60 min", async () => {
    let channel = await addChannel(true);
    let planned: number | null = null;
    let key = "";
    await within(channel, async (_ctx, instance) => {
      vi.spyOn(env.MEDIA, "put").mockImplementationOnce(async (name) => {
        planned = await (instance.getAlarmForTest as () => Promise<number | null>).call(instance);
        key = name;
        return new Promise(() => undefined);
      });
      // Not awaited: the object goes before the upload is saved.
      void (instance.fetch as (request: Request) => Promise<Response>).call(instance, uploadRequest());
      await vi.waitFor(() => { expect(key).not.toBe(""); });
    });
    // R2 finishes the put on its own.
    await env.MEDIA.put(key, PNG);
    const [row] = await sql(channel, "SELECT * FROM media_upload_reservation");
    expect(planned).toBe(Number(row!.created_at) + HOUR);
    // An eviction would wait for the upload, so the object is killed.
    await runInDurableObject(channel.stub, (_instance, state) => { state.abort("neustart"); }).catch(() => undefined);
    stubs.delete(channel.rpc);
    channel = connect(channel.id);
    stubs.add(channel.rpc);
    expect(await sql(channel, "SELECT * FROM media_upload_reservation")).toEqual([row]);
    expect(await channel.rpc.getAlarmForTest()).toBe(planned);
    expect(await files(channel)).toEqual([row!.reservation_id]);
    await letHourPass(channel);
    await alarm(channel);
    expect(await files(channel)).toEqual([]);
    expect(await reservations(channel)).toEqual([]);
    expect(await sql(channel, "SELECT id FROM media WHERE r2_key LIKE 'c/%'")).toEqual([]);
  });

  it("ein Ersatz im gesperrten Kanal plant den Alarm genauso", async () => {
    const channel = await addChannel(true);
    await addMedium(channel, "fehlt");
    await env.MEDIA.delete(keyOf(channel, "fehlt"));
    const [medium] = await sql(channel, "SELECT id FROM media WHERE r2_key LIKE 'c/%'");
    vi.spyOn(env.MEDIA, "put").mockRejectedValueOnce(new Error("r2_down"));
    await within(channel, async (_ctx, instance) => {
      const request = new Request(`https://channel.internal/media/${String(medium!.id)}/file`, uploadRequest());
      const response = await (instance.fetch as (request: Request) => Promise<Response>).call(instance, request);
      expect(response.status).toBe(502);
    });
    const [row] = await sql(channel, "SELECT created_at FROM media_upload_reservation");
    expect(await channel.rpc.getAlarmForTest()).toBe(Number(row!.created_at) + HOUR);
  });

  it("L2: Ein Put, der erst nach dem gemeldeten Fehler fertig wird, ist nach 60 min weg", async () => {
    const channel = await addChannel();
    const put = env.MEDIA.put.bind(env.MEDIA);
    let finish!: () => Promise<unknown>;
    vi.spyOn(env.MEDIA, "put").mockImplementationOnce(async (key) => {
      finish = () => put(key, PNG);
      throw new Error("r2_timeout");
    });
    expect((await upload(channel)).status).toBe(502);
    await finish();
    expect(await files(channel)).toEqual(await reservations(channel));
    expect(await files(channel)).toHaveLength(1);
    await letHourPass(channel);
    await alarm(channel);
    expect(await files(channel)).toEqual([]);
    expect(await reservations(channel)).toEqual([]);
  });
});

describe("Commit gegen Aufräumen", () => {
  it("wird der Put fertig, während der Alarm dieselbe Datei löscht, entsteht kein Medium", async () => {
    const channel = await addChannel();
    const put = env.MEDIA.put.bind(env.MEDIA);
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    let key = "";
    vi.spyOn(env.MEDIA, "put").mockImplementationOnce(async (...args) => {
      key = args[0];
      await gate;
      return put(...args);
    });
    // Ohne Konto, denn eine Person bräuchte hier eine Session im Verzeichnis.
    const pending = within(channel, async (_ctx, instance) => {
      const response = await (instance.fetch as (request: Request) => Promise<Response>).call(instance,
        new Request("https://channel.internal/media", { method: "POST", body: PNG.slice(), headers: {
          "x-alertwerk-actor-kind": "admin_token", "content-type": "image/png",
          "content-length": String(PNG.byteLength), "x-aw-name": "bild.png" } }));
      return { status: response.status, body: await response.json() };
    });
    await vi.waitFor(() => { expect(key).not.toBe(""); });
    const { calls, release } = watchDeletes(() => true);
    await letHourPass(channel);
    await runDurableObjectAlarm(channel.stub);
    expect(calls).toEqual([[key]]);
    finish();
    expect(await pending).toEqual({ status: 408, body: { error: "upload_timeout" } });
    expect(await files(channel)).toHaveLength(1);
    expect(await reservations(channel)).toHaveLength(1);
    release();
    await channel.rpc.drainBackgroundWorkForTest();
    expect(await files(channel)).toEqual([]);
    expect(await reservations(channel)).toEqual([]);
    expect(await sql(channel, "SELECT id FROM media WHERE r2_key LIKE 'c/%'")).toEqual([]);
  });
});

describe("Kein Daueralarm, solange Dateien gelöscht werden", () => {
  for (const suspended of [true, false]) {
    for (const hanging of ["papierkorb", "rest"] as const) {
      it(`${suspended ? "gesperrt" : "aktiv"}, es hängt: ${hanging}`, async () => {
        const channel = await addChannel(suspended);
        const add = { papierkorb: () => addMedium(channel, "papierkorb", Date.now() - 31 * DAY),
          rest: () => addLeftover(channel, "rest", Date.now() - HOUR) };
        const other = hanging === "rest" ? "papierkorb" : "rest";
        const { calls, release } = watchDeletes((keys) => keys.includes(keyOf(channel, hanging)));
        await add[hanging]();
        await wake(channel);
        await runDurableObjectAlarm(channel.stub);
        expect(calls).toHaveLength(1);
        await add[other]();
        const before = Date.now();
        await wake(channel);
        // Im aktiven Kanal kommt andere Arbeit früher dran, aber nichts sofort.
        expect(await channel.rpc.getAlarmForTest()).toBeGreaterThanOrEqual(before + (suspended ? HOUR : MINUTE));
        await runDurableObjectAlarm(channel.stub);
        expect(calls).toHaveLength(1);
        expect(await channel.rpc.getAlarmForTest()).toBeGreaterThanOrEqual(before + (suspended ? HOUR : MINUTE));
        release();
        await channel.rpc.drainBackgroundWorkForTest();
        expect(await channel.rpc.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
        await alarm(channel);
        expect(await files(channel)).toEqual([]);
        expect(await reservations(channel)).toEqual([]);
      });
    }
  }
});
