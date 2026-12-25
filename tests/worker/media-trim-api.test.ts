import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import type { AlertDocument, VideoLayer } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface TrimChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
}

interface MediaJson {
  id: number; name: string; kind: string; bytes: number; duration_ms: number | null;
  trim_start_ms: number | null; trim_end_ms: number | null;
}
interface Failure { error: string; fields: Array<{ field: string; code: string }> }

const channelStubs = new Set<ChannelAlarmStub>();
afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), new Set()));

async function setup() {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as TrimChannel;
  await instance.suppressAlarmsForTest(true);
  await instance.activate(channelId);
  const sql = <T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]): Promise<T[]> =>
    runInDurableObject(stub, (_object, state) => state.storage.sql.exec<T>(query, ...bindings as SqlStorageValue[]).toArray());
  const request = (path: string, method = "GET", body?: unknown): Promise<Response> => instance.fetch(new Request(
    `https://channel.internal${path}`, { method, headers: { ...actorHeaders(), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const patch = (id: number, body: unknown): Promise<Response> => request(`/media/${String(id)}`, "PATCH", body);
  const video = (name: string, durationMs?: number | null): Promise<number> => instance.insertMediaForTest("video", name, durationMs);
  const stored = async (id: number) => (await sql<{ trim_start_ms: number | null; trim_end_ms: number | null; name: string }>(
    "SELECT trim_start_ms, trim_end_ms, name FROM media WHERE id = ?", id))[0]!;
  return { channelId, instance, sql, request, patch, video, stored };
}

async function failure(response: Response): Promise<Failure> {
  expect(response.status).toBe(400);
  return await response.json() as Failure;
}

describe("media trim API", () => {
  it("stores, normalizes and clears a trim", async () => {
    const { patch, video, stored, request } = await setup();
    const id = await video("clip", 18_000);

    const first = await patch(id, { trim_start_ms: 0, trim_end_ms: 8_000 });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ id, kind: "video", duration_ms: 18_000, trim_start_ms: null, trim_end_ms: 8_000 });
    expect(await stored(id)).toMatchObject({ trim_start_ms: null, trim_end_ms: 8_000 });

    const listed = await (await request("/media")).json() as { media: MediaJson[] };
    expect(listed.media.find((item) => item.id === id)).toMatchObject({ trim_start_ms: null, trim_end_ms: 8_000 });

    const cleared = await patch(id, { trim_start_ms: null, trim_end_ms: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ trim_start_ms: null, trim_end_ms: null });

    const open = await patch(id, { trim_start_ms: 2_000, trim_end_ms: 18_000 });
    expect(open.status).toBe(200);
    expect(await open.json()).toMatchObject({ trim_start_ms: 2_000, trim_end_ms: null });
    expect(await stored(id)).toMatchObject({ trim_start_ms: 2_000, trim_end_ms: null });
  });

  it("accepts an end beyond the upload cap and requires one for an open start", async () => {
    const { patch, video, stored } = await setup();
    const capped = await video("long", 60_000);
    const beyond = await patch(capped, { trim_start_ms: 10_000, trim_end_ms: 75_000 });
    expect(beyond.status).toBe(200);
    expect(await stored(capped)).toMatchObject({ trim_start_ms: 10_000, trim_end_ms: 75_000 });

    const other = await video("long2", 60_000);
    expect((await failure(await patch(other, { trim_start_ms: 45_000, trim_end_ms: null }))).fields)
      .toEqual([{ field: "trim_end_ms", code: "end_required" }]);
    const unknown = await video("unknown", null);
    expect((await failure(await patch(unknown, { trim_start_ms: 1_000, trim_end_ms: null }))).fields)
      .toEqual([{ field: "trim_end_ms", code: "end_required" }]);
    expect(await stored(other)).toMatchObject({ trim_start_ms: null, trim_end_ms: null });
  });

  it("rejects empty and invalid trims field by field", async () => {
    const { patch, video, stored, instance } = await setup();
    const id = await video("clip", 18_000);
    const image = await instance.insertMediaForTest("image", "bild");
    const cases: Array<[unknown, Array<{ field: string; code: string }>]> = [
      [{ trim_start_ms: null, trim_end_ms: 0 }, [{ field: "trim_end_ms", code: "order" }]],
      [{ trim_start_ms: null, trim_end_ms: 500 }, [{ field: "trim_end_ms", code: "too_short" }]],
      [{ trim_start_ms: 2_000, trim_end_ms: 2_900 }, [{ field: "trim_end_ms", code: "too_short" }]],
      [{ trim_start_ms: 5_000, trim_end_ms: 4_000 }, [{ field: "trim_end_ms", code: "order" }]],
      [{ trim_start_ms: 18_000, trim_end_ms: null }, [{ field: "trim_start_ms", code: "range" }]],
      [{ trim_start_ms: null, trim_end_ms: 19_000 }, [{ field: "trim_end_ms", code: "range" }]],
      [{ trim_start_ms: 2_000 }, [{ field: "trim_end_ms", code: "required" }]],
      [{ trim_end_ms: 5_000 }, [{ field: "trim_start_ms", code: "required" }]],
      [{ trim_start_ms: 1.5, trim_end_ms: null }, [{ field: "trim_start_ms", code: "range" }]],
      [{ trim_start_ms: "2", trim_end_ms: null }, [{ field: "trim_start_ms", code: "range" }]],
      [{ trim_start_ms: -1, trim_end_ms: null }, [{ field: "trim_start_ms", code: "range" }]],
      [{ trim_start_ms: null, trim_end_ms: 3_600_001 }, [{ field: "trim_end_ms", code: "range" }]],
      [{ trim_start_ms: null, trim_end_ms: null, speed: 2 }, [{ field: "speed", code: "unknown_key" }]]
    ];
    for (const [body, fields] of cases) {
      expect((await failure(await patch(id, body))).fields, JSON.stringify(body)).toEqual(fields);
      expect(await stored(id)).toMatchObject({ trim_start_ms: null, trim_end_ms: null });
    }
    expect((await failure(await patch(image, { trim_start_ms: 1_000, trim_end_ms: 5_000 }))).fields)
      .toEqual([{ field: "trim_start_ms", code: "not_video" }]);
    expect(await stored(image)).toMatchObject({ trim_start_ms: null, trim_end_ms: null });
    // clearing on an image is no trim and stays allowed
    expect((await patch(image, { trim_start_ms: null, trim_end_ms: null })).status).toBe(200);
  });

  it("renames and trims in one request and validates both first", async () => {
    const { patch, video, stored } = await setup();
    const id = await video("clip", 18_000);
    const both = await patch(id, { name: "  Neu  ", trim_start_ms: 1_000, trim_end_ms: 6_000 });
    expect(both.status).toBe(200);
    expect(await both.json()).toMatchObject({ name: "Neu", trim_start_ms: 1_000, trim_end_ms: 6_000 });

    const bad = await patch(id, { name: "Anders", trim_start_ms: 5_000, trim_end_ms: 4_000 });
    expect((await failure(bad)).fields).toEqual([{ field: "trim_end_ms", code: "order" }]);
    expect(await stored(id)).toEqual({ name: "Neu", trim_start_ms: 1_000, trim_end_ms: 6_000 });
    const badName = await patch(id, { name: "", trim_start_ms: null, trim_end_ms: null });
    expect((await failure(badName)).fields).toEqual([{ field: "name", code: "name" }]);
    expect(await stored(id)).toEqual({ name: "Neu", trim_start_ms: 1_000, trim_end_ms: 6_000 });

    const renamed = await patch(id, { name: "Nur Name" });
    expect(renamed.status).toBe(200);
    expect(await stored(id)).toEqual({ name: "Nur Name", trim_start_ms: 1_000, trim_end_ms: 6_000 });
    expect((await failure(await patch(id, {}))).fields).toEqual([{ field: "name", code: "name" }]);
  });

  it("answers 404 for missing and pending media", async () => {
    const { patch, video, sql } = await setup();
    const id = await video("clip", 18_000);
    const missing = await patch(id + 100, { trim_start_ms: null, trim_end_ms: 5_000 });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "media_not_found" });
    await sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", id);
    expect((await patch(id, { trim_start_ms: null, trim_end_ms: 5_000 })).status).toBe(404);
    expect((await patch(id, { name: "x" })).status).toBe(404);
  });

  it("leaves alerts untouched", async () => {
    const { patch, video, request, sql } = await setup();
    const id = await video("clip", 18_000);
    const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    const clip: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: id, audio: false, loop: false,
      fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal", "neutral"] };
    const standard = createStandardAlertDocument();
    const doc: AlertDocument = { ...standard, layers: [...standard.layers, clip] };
    const created = await request("/alerts", "POST", { name: "Mit Video", doc, expected_revision: 0 });
    expect(created.status, await created.clone().text()).toBe(201);
    const before = await sql("SELECT id, doc, revision, updated_at FROM alert ORDER BY id");
    expect((await patch(id, { trim_start_ms: 2_000, trim_end_ms: 9_000 })).status).toBe(200);
    expect((await patch(id, { name: "Umbenannt" })).status).toBe(200);
    expect(await sql("SELECT id, doc, revision, updated_at FROM alert ORDER BY id")).toEqual(before);
  });
});

describe("media trim API access", () => {
  it("needs a session and passes the trim for the owner", async () => {
    const workerEnv = env as unknown as WorkerEnvironment;
    const channelId = uniqueTwitchId();
    const login = `trim_${channelId}`;
    await env.DIRECTORY.getByName("directory").touchUser(channelId, login);
    await env.DIRECTORY.getByName("directory").addChannel({
      broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    await env.DIRECTORY.getByName("directory").storeIdentityToken(channelId, "fixture-identity-token", Date.now());
    const active = await activateChannel(workerEnv, channelId);
    if (!active.ok) throw new Error("channel_setup_failed");
    const stub = env.CHANNEL.getByName(channelId);
    channelStubs.add(stub as unknown as ChannelAlarmStub);
    const id = await (stub as unknown as TrimChannel).insertMediaForTest("video", "clip", 18_000);
    const now = Math.floor(Date.now() / 1000);
    const cookie = (await createSessionCookie(workerEnv.SESSION_KEY!, { uid: channelId, login, epoch: 0, exp: now + 86_400 }, now))
      .split(";")[0]!;
    const url = `https://alertwerk.test/api/c/${channelId}/media/${String(id)}`;
    const body = JSON.stringify({ trim_start_ms: 1_000, trim_end_ms: 5_000 });
    const headers = { origin: "https://alertwerk.test", "content-type": "application/json" };
    const anonymous = await handleRequest(new Request(url, { method: "PATCH", headers, body }), env);
    expect(anonymous.status).toBe(401);
    const owner = await handleRequest(new Request(url, { method: "PATCH", headers: { ...headers, cookie }, body }), env);
    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({ trim_start_ms: 1_000, trim_end_ms: 5_000 });
    const listed = await handleRequest(new Request(`https://alertwerk.test/api/c/${channelId}/media`, { headers: { cookie } }), env);
    const list = await listed.json() as { media: MediaJson[] };
    expect(list.media.find((item) => item.id === id)).toMatchObject({ trim_start_ms: 1_000, trim_end_ms: 5_000 });
  });
});
