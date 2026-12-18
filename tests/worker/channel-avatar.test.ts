import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import { uniqueTwitchId } from "./test-ids";

interface DirectoryRpc {
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  setProfileImages(entries: Array<{ channelId: string; url: string | null }>): Promise<void>;
  addChannel(input: {
    broadcasterId: string; login: string; displayName: string; createdBy: string; profileImageUrl?: string | null
  }): Promise<{ ok: boolean; error?: string }>;
  allChannels(): Promise<Array<{ channelId: string; profileImageUrl?: string | null }>>;
}

interface ChannelRow { channelId: string; profileImageUrl: string | null }

const testEnv = env as unknown as WorkerEnvironment;
const cdn = (name: string) => `https://static-cdn.jtvnw.net/jtv_user_pictures/${name}-300x300.png`;

const directory = () => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;

async function cookieFor(userId: string, login: string): Promise<string> {
  await directory().touchUser(userId, login);
  await directory().storeIdentityToken(userId, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, { uid: userId, login, epoch: 0, exp: now + 86_400 }, now))
    .split(";")[0]!;
}

/** The application channel is replaced; everything else, the directory included, stays real. */
function envWithHelix(getUsersByIds: (ids: string[]) => Promise<unknown[]>,
  getUserByLogin?: (login: string) => Promise<unknown>): WorkerEnvironment {
  return { ...testEnv, CHANNEL: { getByName: (name: string) => name === "application"
    ? { getUsersByIds, getUserByLogin } : testEnv.CHANNEL.getByName(name) } } as unknown as WorkerEnvironment;
}

async function listChannels(cookie: string, worker: WorkerEnvironment): Promise<ChannelRow[]> {
  const response = await handleRequest(new Request("https://alertwerk.test/api/channels", { headers: { cookie } }), worker);
  expect(response.status).toBe(200);
  return (await response.json() as { channels: ChannelRow[] }).channels;
}

// The directory is shared between the tests; a back-off left by one must not silence the next.
beforeEach(async () => { await directory().setProfileImages([]); });
afterEach(() => vi.unstubAllGlobals());

describe("profile pictures of channels", () => {
  it("backfills missing pictures with one batched lookup and does not ask Helix again", async () => {
    const [a, b, c] = [uniqueTwitchId(), uniqueTwitchId(), uniqueTwitchId()];
    for (const [id, login] of [[a, "avatar_a"], [b, "avatar_b"], [c, "avatar_c"]] as const) {
      await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: a });
    }
    const cookie = await cookieFor(a, "avatar_a");
    const lookup = vi.fn(async (ids: string[]) => [
      { id: a, profile_image_url: cdn("a") },
      { id: b, profile_image_url: "https://example.com/not-twitch.png" }
    ].filter((user) => ids.includes(user.id)));
    const worker = envWithHelix(lookup);
    const owned = (rows: ChannelRow[]) => rows.filter((row) => row.channelId === a);

    expect(owned(await listChannels(cookie, worker))).toMatchObject([{ profileImageUrl: cdn("a") }]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0]![0]).toEqual(expect.arrayContaining([a, b, c]));
    expect(owned(await listChannels(cookie, worker))).toMatchObject([{ profileImageUrl: cdn("a") }]);
    expect(lookup).toHaveBeenCalledTimes(1);
    const stored = Object.fromEntries((await directory().allChannels()).map((row) => [row.channelId, row.profileImageUrl]));
    expect(stored[a]).toBe(cdn("a"));
    expect(stored[b]).toBeNull();
    expect(stored[c]).toBeNull();
  });

  it("answers without a picture when Helix fails or hangs, and retries only after the back-off", async () => {
    const id = uniqueTwitchId();
    await directory().addChannel({ broadcasterId: id, login: "avatar_fail", displayName: "Fail", createdBy: id });
    const cookie = await cookieFor(id, "avatar_fail");
    const failing = vi.fn(async (): Promise<unknown[]> => { throw new Error("helix_unavailable"); });
    expect(await listChannels(cookie, envWithHelix(failing))).toMatchObject([{ channelId: id, profileImageUrl: null }]);
    expect(await listChannels(cookie, envWithHelix(failing))).toMatchObject([{ channelId: id, profileImageUrl: null }]);
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("answers after the time limit when Helix hangs", async () => {
    const id = uniqueTwitchId();
    await directory().addChannel({ broadcasterId: id, login: "avatar_hang", displayName: "Hang", createdBy: id });
    const cookie = await cookieFor(id, "avatar_hang");
    const hanging = vi.fn(() => new Promise<unknown[]>(() => undefined));
    const started = Date.now();

    expect(await listChannels(cookie, envWithHelix(hanging))).toMatchObject([{ channelId: id, profileImageUrl: null }]);
    expect(hanging).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(6_000);
  }, 10_000);

  it("remembers a channel without picture and keeps the lookup silent afterwards", async () => {
    const id = uniqueTwitchId();
    await directory().addChannel({ broadcasterId: id, login: "avatar_none", displayName: "None", createdBy: id });
    const cookie = await cookieFor(id, "avatar_none");
    const lookup = vi.fn(async () => [{ id, profile_image_url: "" }]);
    const worker = envWithHelix(lookup);

    expect(await listChannels(cookie, worker)).toMatchObject([{ channelId: id, profileImageUrl: null }]);
    expect(await listChannels(cookie, worker)).toMatchObject([{ channelId: id, profileImageUrl: null }]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("stores the picture Helix delivers when an admin creates a channel", async () => {
    const adminId = "9001";
    const createdId = uniqueTwitchId();
    const cookie = await cookieFor(adminId, "admin");
    const worker = envWithHelix(async () => [], async (login: string) => ({
      id: createdId, login, display_name: "Created", profile_image_url: cdn("created")
    }));

    const created = await handleRequest(new Request("https://alertwerk.test/admin/channels", {
      method: "POST",
      headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ login: "created_channel" })
    }), { ...worker, TWITCH_CLIENT_ID: "client-id", TWITCH_CLIENT_SECRET: "client-secret" } as WorkerEnvironment);

    expect(created.status, await created.clone().text()).toBe(201);
    const stored = (await directory().allChannels()).find((row) => row.channelId === createdId);
    expect(stored?.profileImageUrl).toBe(cdn("created"));
    // Looked up at creation: the list needs no backfill call.
    const lookup = vi.fn(async () => []);
    await listChannels(cookie, envWithHelix(lookup));
    expect(lookup).not.toHaveBeenCalled();
  });

  it("allows the Twitch CDN for images in the dashboard and nowhere else", async () => {
    const shellEnv = { ASSETS: { fetch: async () => new Response("<!doctype html><html></html>", {
      headers: { "content-type": "text/html" } }) } } as unknown as WorkerEnvironment;
    const shell = await handleRequest(new Request("https://alertwerk.test/settings/4567"), shellEnv);
    const csp = shell.headers.get("content-security-policy") ?? "";

    expect(csp).toContain("img-src 'self' data: https://static-cdn.jtvnw.net;");
    expect(csp.match(/jtvnw/gu)).toHaveLength(1);
  });
});
