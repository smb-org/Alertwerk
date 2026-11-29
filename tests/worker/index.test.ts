import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie, signLink, signSession, verifyLink } from "../../src/crypto";
import { activateChannel, handleRequest, type HelixLoginResolver, type WorkerEnvironment } from "../../src/index";
import { getUserByLogin as lookupTwitchUser } from "../../src/twitch";

interface DirectoryFixtureRpc {
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  identityTokenForValidation(userId: string): Promise<{
    accessToken: string; validatedAt: number; generation: number
  } | null>;
  markIdentityTokenValidated(userId: string, generation: number, validatedAt?: number): Promise<boolean>;
  invalidateIdentityToken(userId: string, generation: number): Promise<number>;
  addChannel(input: {
    broadcasterId: string; login: string; displayName: string; createdBy: string; createdAt?: number
  }): Promise<{ ok: boolean; error?: string }>;
  setStatus(channelId: string, status: "active" | "suspended" | "invited"): Promise<{ ok: boolean; error?: string }>;
  addMember(channelId: string, userId: string, login: string, role: "owner" | "manager", addedBy: string,
    addedAt?: number): Promise<boolean>;
  bumpEpoch(userId: string, expectedEpoch?: number): Promise<number>;
  sessionIsCurrent(userId: string, epoch: number): Promise<boolean>;
  authorize(userId: string, epoch: number, channelId: string): Promise<string | null>;
  allChannels(): Promise<Array<{ channelId: string; status: string; login: string }>>;
}

interface ChannelFixtureRpc {
  activate(channelId: string): Promise<boolean>;
  setSuspended(suspended: boolean): Promise<void>;
  setTopfiSecret(secret: { origin: string; apiKey: string; widgetKey: string }):
    Promise<{ ok: boolean; error?: string }>;
}

let fixtureSequence = 0;
const testEnv = env as unknown as WorkerEnvironment;

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`https://alertwerk.test${path}`, init);
}

function directory(): DirectoryFixtureRpc {
  return env.DIRECTORY.getByName("directory") as unknown as DirectoryFixtureRpc;
}

function nextNumericId(): string {
  fixtureSequence += 1;
  return `${Date.now()}${fixtureSequence}`;
}

async function sessionCookie(userId: string, login: string, epoch = 0): Promise<string> {
  const store = directory();
  if (!(await store.identityTokenForValidation(userId))) {
    await store.storeIdentityToken(userId, "fixture-identity-token", Date.now());
  }
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, {
    uid: userId, login, epoch, exp: now + 86_400
  }, now)).split(";")[0]!;
}

function sessionRequest(path: string, cookie: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  return request(path, { ...init, headers });
}

async function addActiveChannel(ownerId = nextNumericId()): Promise<{ channelId: string; login: string }> {
  const store = directory();
  const login = `owner_${fixtureSequence}`;
  await store.touchUser(ownerId, login);
  await store.addChannel({
    broadcasterId: ownerId,
    login,
    displayName: login,
    createdBy: ownerId
  });
  const activated = await activateChannel(testEnv, ownerId);
  if (!activated.ok) throw new Error(`test_channel_activation_failed:${activated.error}`);
  return { channelId: ownerId, login };
}

afterEach(async () => {
  const store = directory();
  for (const channel of await store.allChannels()) {
    if (channel.status === "active") await store.setStatus(channel.channelId, "suspended");
  }
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  const store = directory();
  for (const channel of await store.allChannels()) {
    if (channel.status === "active") await store.setStatus(channel.channelId, "suspended");
  }
});

describe("multichannel Worker routes", () => {
  it("serves health, clears a session cookie, and requires Twitch configuration for OAuth", async () => {
    const health = await handleRequest(request("/health"), env);
    const logout = await handleRequest(request("/auth/logout", {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);
    const login = await handleRequest(request("/auth/login"), env);
    const callback = await handleRequest(request("/auth/callback?code=stub"), env);

    expect(health.status).toBe(200);
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("__Host-aw_session=");
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(login.status).toBe(302);
    expect(callback.status).toBe(400);
  });

  it("checks owner identity and channel membership before allowing Twitch authorization", async () => {
    const { channelId, login } = await addActiveChannel();
    const ownerCookie = await sessionCookie(channelId, login);
    const outsiderId = nextNumericId();
    await directory().touchUser(outsiderId, "outsider");
    const outsiderCookie = await sessionCookie(outsiderId, "outsider");
    const owner = await handleRequest(sessionRequest(`/auth/authorize?c=${channelId}`, ownerCookie), env);
    const me = await handleRequest(sessionRequest("/auth/me", ownerCookie), env);
    const outsider = await handleRequest(sessionRequest(`/auth/authorize?c=${channelId}`, outsiderCookie), env);
    const wrongAccount = await handleRequest(sessionRequest(`/auth/authorize?c=${nextNumericId()}`, ownerCookie), env);

    expect(owner.status).toBe(302);
    expect(await me.json()).toMatchObject({
      channels: [{ channelId, oauth: { status: "not_authorized", missingScopes: expect.arrayContaining(["channel:read:redemptions"]) } }]
    });
    expect(outsider.status).toBe(403);
    expect(wrongAccount.status).toBe(403);
  });

  it("lets a super-admin authorize a channel when the same user owns it", async () => {
    const channelId = "9001";
    const login = "admin";
    await directory().touchUser(channelId, login);
    expect(await directory().addChannel({
      broadcasterId: channelId, login, displayName: "Admin Channel", createdBy: channelId
    })).toEqual({ ok: true });
    expect(await directory().setStatus(channelId, "active")).toEqual({ ok: true });
    const activated = await activateChannel(testEnv, channelId);

    const response = await handleRequest(sessionRequest(`/auth/authorize?c=${channelId}`,
      await sessionCookie(channelId, login)), env);

    expect(activated.ok).toBe(true);
    expect(response.status).toBe(302);
  });

  it("bumps the user epoch on logout and clears the cookie", async () => {
    const userId = nextNumericId();
    await directory().touchUser(userId, "logout_user");
    const firstSession = await sessionCookie(userId, "logout_user");
    const secondSession = await sessionCookie(userId, "logout_user");

    const logout = await handleRequest(sessionRequest("/auth/logout", firstSession, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);
    const stillSignedCookie = await handleRequest(sessionRequest("/api/channels", secondSession), env);
    const replayedLogout = await handleRequest(sessionRequest("/auth/logout", firstSession, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);
    const currentCookie = await sessionCookie(userId, "logout_user", 1);
    const currentSession = await handleRequest(sessionRequest("/api/channels", currentCookie), env);

    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await directory().sessionIsCurrent(userId, 0)).toBe(false);
    expect(stillSignedCookie.status).toBe(401);
    expect(replayedLogout.status).toBe(204);
    expect(await directory().sessionIsCurrent(userId, 1)).toBe(true);
    expect(currentSession.status).toBe(200);
  });

  it("rejects expired and MAC-tampered session cookies at the Worker boundary", async () => {
    const now = Math.floor(Date.now() / 1_000);
    await directory().touchUser("9876", "expired");
    await directory().touchUser("9877", "tampered");
    const expiredToken = await signSession(testEnv.SESSION_KEY!, {
      uid: "9876", login: "expired", epoch: 0, exp: now - 1
    });
    const goodCookie = await sessionCookie("9877", "tampered");
    const [name, token] = goodCookie.split("=");
    const last = token!.at(-1)!;
    const tamperedCookie = `${name}=${token!.slice(0, -1)}${last === "a" ? "b" : "a"}`;

    const validExpiredUser = await handleRequest(request("/api/channels", {
      headers: { cookie: await sessionCookie("9876", "expired") }
    }), env);
    const validTamperedUser = await handleRequest(request("/api/channels", {
      headers: { cookie: goodCookie }
    }), env);
    const expired = await handleRequest(request("/api/channels", {
      headers: { cookie: `__Host-aw_session=${expiredToken}` }
    }), env);
    const tampered = await handleRequest(request("/api/channels", {
      headers: { cookie: tamperedCookie }
    }), env);

    expect(validExpiredUser.status).toBe(200);
    expect(validTamperedUser.status).toBe(200);
    expect(expired.status).toBe(401);
    expect(tampered.status).toBe(401);
  });

  it("revalidates an old identity token lazily and bumps the session epoch after a Twitch 401", async () => {
    const userId = nextNumericId();
    await directory().touchUser(userId, "expired_identity");
    await directory().storeIdentityToken(userId, "expired-identity-token", Date.now() - 60 * 60_000 - 1);
    const cookie = await sessionCookie(userId, "expired_identity");
    const fetcher = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetcher);

    const response = await handleRequest(sessionRequest("/api/channels", cookie), env);

    expect(response.status).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await directory().sessionIsCurrent(userId, 0)).toBe(false);
    expect(await directory().identityTokenForValidation(userId)).toBeNull();
  });

  it("refreshes the identity validation timestamp after a successful lazy check", async () => {
    const userId = nextNumericId();
    await directory().touchUser(userId, "valid_identity");
    const oldValidation = Date.now() - 60 * 60_000 - 1;
    await directory().storeIdentityToken(userId, "old-identity-token", oldValidation);
    const cookie = await sessionCookie(userId, "valid_identity");
    const fetcher = vi.fn(async () => Response.json({
      client_id: testEnv.TWITCH_CLIENT_ID, user_id: userId, login: "valid_identity", scopes: null, expires_in: 3600
    }));
    vi.stubGlobal("fetch", fetcher);

    const response = await handleRequest(sessionRequest("/api/channels", cookie), env);

    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await directory().identityTokenForValidation(userId))?.validatedAt).toBeGreaterThan(oldValidation);
  });

  it("claims Directory capacity before activating the channel object", async () => {
    const calls: string[] = [];
    const fakeEnv = {
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [],
        setStatus: async (_id: string, status: string) => {
          calls.push(`directory:${status}`);
          return { ok: true };
        }
      }) },
      CHANNEL: { getByName: () => ({ activate: async () => { calls.push("channel:activate"); return true; } }) }
    } as unknown as WorkerEnvironment;

    const result = await activateChannel(fakeEnv, "6789");

    expect(result).toEqual({ ok: true });
    expect(calls).toEqual(["directory:active", "channel:activate"]);

    const blockedActivate = vi.fn(async () => true);
    const blocked = await activateChannel({
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [],
        setStatus: async () => ({ ok: false, error: "channel_suspended" })
      }) },
      CHANNEL: { getByName: () => ({ activate: blockedActivate }) }
    } as unknown as WorkerEnvironment, "6789");

    expect(blocked).toEqual({ ok: false, error: "channel_suspended" });
    expect(blockedActivate).not.toHaveBeenCalled();

    const failedCalls: string[] = [];
    const failed = await activateChannel({
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [],
        setStatus: async (_id: string, status: string) => {
          failedCalls.push(`directory:${status}`);
          return { ok: true };
        }
      }) },
      CHANNEL: { getByName: () => ({
        activate: async () => { failedCalls.push("channel:activate"); return false; }
      }) }
    } as unknown as WorkerEnvironment, "6789");

    expect(failed).toEqual({ ok: false, error: "channel_suspended" });
    expect(failedCalls).toEqual(["directory:active", "channel:activate", "directory:invited"]);
  });

  it("preserves an already active Directory status when replacement credentials fail validation", async () => {
    const statuses: string[] = [];
    const result = await activateChannel({
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [{ channelId: "6789", status: "active" }],
        setStatus: async (_id: string, status: string) => {
          statuses.push(status);
          return { ok: true };
        }
      }) },
      CHANNEL: { getByName: () => ({ activate: async () => false }) }
    } as unknown as WorkerEnvironment, "6789");

    expect(result).toEqual({ ok: false, error: "channel_suspended" });
    expect(statuses).toEqual(["active"]);
  });

  it("rejects forged links before calling getByName on every token route", async () => {
    const getByName = vi.fn(() => {
      throw new Error("a forged token must not touch a channel object");
    });
    const fakeEnv = {
      LINK_KEY: testEnv.LINK_KEY,
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment;
    const forged = `12345.o0.${"0".repeat(64)}`;

    const requests = [
      request(`/o/${forged}`),
      request(`/goal/${forged}?counter=goal-counter`),
      request(`/stage/${forged}`),
      request("/ws?r=overlay", {
        headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${forged}` }
      }),
      request(`/media/c/54321/media/image?t=${forged}`)
    ];
    const responses = await Promise.all(requests.map((item) => handleRequest(item, fakeEnv)));

    expect(responses.every((response) => response.status === 404)).toBe(true);
    expect(getByName).not.toHaveBeenCalled();
  });

  it("returns 503 when a signing or bearer key is shorter than 32 characters", async () => {
    const channelLookup = vi.fn(() => ({ checkLink: vi.fn(async () => true) }));
    const currentEnv = {
      LINK_KEY: "short-link",
      SESSION_KEY: "short-session",
      ADMIN_TOKEN: "short-admin",
      CHANNEL: { getByName: channelLookup },
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        allChannels: async () => []
      }) }
    } as unknown as WorkerEnvironment;
    const longToken = await signLink(testEnv.LINK_KEY!, "6789", "o", 0);

    const link = await handleRequest(request(`/o/${longToken}`), currentEnv);
    const session = await handleRequest(request("/api/channels", {
      headers: { cookie: "__Host-aw_session=invalid" }
    }), currentEnv);
    const admin = await handleRequest(request("/admin/channels", {
      headers: { authorization: "Bearer short-admin" }
    }), currentEnv);

    expect(link.status).toBe(503);
    expect(session.status).toBe(503);
    expect(admin.status).toBe(503);
    expect(channelLookup).not.toHaveBeenCalled();
  });

  it("keeps signed link routing isolated by channel and serves the matching websocket", async () => {
    const { channelId } = await addActiveChannel();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);

    const foreignMedia = await handleRequest(request(`/media/c/${nextNumericId()}/media/file?t=${token}`), env);
    const goalToken = await signLink(testEnv.LINK_KEY!, channelId, "g", 0);
    const goalWithCounter = await handleRequest(request(`/goal/${goalToken}?counter=raids`), env);
    const overlay = await handleRequest(request(`/o/${token}`), env);
    const websocket = await handleRequest(request("/ws?r=overlay", {
      headers: {
        upgrade: "websocket",
        "sec-websocket-protocol": `alertwerk.v1, tok.${token}`
      }
    }), env);

    expect(foreignMedia.status).toBe(404);
    expect(goalWithCounter.status).toBe(200);
    expect(await goalWithCounter.text()).toContain("createSocketClient(token,'goal&c='+encodeURIComponent(counter)");
    expect(overlay.status).toBe(200);
    expect(overlay.headers.get("cache-control")).toBe("no-store");
    expect(await overlay.text()).toContain(`const token=${JSON.stringify(token)}`);
    expect(websocket.status).toBe(101);
  });

  it("rechecks media authorization before every protected read", async () => {
    const channelId = nextNumericId();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const checkLink = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const mediaGet = vi.fn(async () => ({
      body: new Response("fixture media").body!, size: 13, httpMetadata: { contentType: "text/plain" },
      httpEtag: "fixture-etag", uploaded: new Date()
    }));
    const fakeEnv = {
      LINK_KEY: testEnv.LINK_KEY,
      CHANNEL: { getByName: () => ({ checkLink }) },
      MEDIA: { get: mediaGet }
    } as unknown as WorkerEnvironment;
    const path = `/media/c/${channelId}/media/file.txt?t=${encodeURIComponent(token)}`;

    const first = await handleRequest(request(path), fakeEnv);
    const second = await handleRequest(request(path), fakeEnv);

    expect(first.status).toBe(200);
    expect(second.status).toBe(404);
    expect(checkLink).toHaveBeenCalledTimes(2);
    expect(mediaGet).toHaveBeenCalledTimes(1);
    expect(first.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("lists and owner-reconciles EventSub subscriptions through the channel API", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const managerId = nextNumericId();
    const managerLogin = `reconcile_manager_${fixtureSequence}`;
    await directory().touchUser(managerId, managerLogin);
    await directory().addMember(channelId, managerId, managerLogin, "manager", channelId);
    const managerCookie = await sessionCookie(managerId, managerLogin);
    let sequence = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (new URL(url).pathname.endsWith("/eventsub/subscriptions") && (init.method ?? "GET") === "GET") {
        return Response.json({ data: [] });
      }
      sequence += 1;
      return Response.json({ data: [{ id: `fixture-sub-${sequence}` }] }, { status: 202 });
    }));

    const reconciled = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions/reconcile`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    const listed = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions`, cookie), env);
    const managerAttempt = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions/reconcile`, managerCookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);

    expect(reconciled.status).toBe(200);
    expect(await reconciled.json()).toMatchObject({ ok: true, created: 5, subscriptionCount: 5 });
    expect(await listed.json()).toMatchObject({
      subscriptions: { ids: ["fixture-sub-1", "fixture-sub-2", "fixture-sub-3", "fixture-sub-4", "fixture-sub-5"] },
      sync: { status: "ok" }
    });
    expect(managerAttempt.status).toBe(403);
  });

  it("does not make Twitch subscription changes for an invited channel", async () => {
    const channelId = nextNumericId();
    const login = `invited_${fixtureSequence}`;
    await directory().touchUser(channelId, login);
    await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    const cookie = await sessionCookie(channelId, login);
    const fetcher = vi.fn(async () => { throw new Error("inactive_channel_must_not_call_twitch"); });
    vi.stubGlobal("fetch", fetcher);

    const response = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions/reconcile`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "channel_not_active" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects goal tokens on the overlay route", async () => {
    const { channelId } = await addActiveChannel();
    const goalToken = await signLink(testEnv.LINK_KEY!, channelId, "g", 0);

    const response = await handleRequest(request(`/o/${goalToken}`), env);

    expect(response.status).toBe(404);
  });

  it("rejects pre-rotation links on both the overlay page and websocket route", async () => {
    const { channelId } = await addActiveChannel();
    const oldToken = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const beforeRotate = await handleRequest(request(`/o/${oldToken}`), env);
    const oldSocketBeforeRotate = await handleRequest(request("/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${oldToken}` }
    }), env);

    await (env.CHANNEL.getByName(channelId) as unknown as ChannelFixtureRpc).activate(channelId);
    await (env.CHANNEL.getByName(channelId) as unknown as {
      rotateLink(role: "overlay"): Promise<number | null>
    }).rotateLink("overlay");
    const overlay = await handleRequest(request(`/o/${oldToken}`), env);
    const socket = await handleRequest(request("/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${oldToken}` }
    }), env);

    expect(beforeRotate.status).toBe(200);
    expect(oldSocketBeforeRotate.status).toBe(101);
    expect(overlay.status).toBe(404);
    expect(socket.status).toBe(404);
  });

  it("authorizes channel APIs by session role, applies CSRF checks, and revokes stale sessions", async () => {
    const { channelId, login } = await addActiveChannel();
    const managerId = nextNumericId();
    const managerLogin = `manager_${fixtureSequence}`;
    await directory().touchUser(managerId, managerLogin);
    await directory().addMember(channelId, managerId, managerLogin, "manager", channelId);
    const managerCookie = await sessionCookie(managerId, managerLogin);
    const ownerCookie = await sessionCookie(channelId, login);

    const channels = await handleRequest(sessionRequest("/api/channels", managerCookie), env);
    const api = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, managerCookie), env);
    const csrfRejected = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, managerCookie, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: "{}"
    }), env);
    const managerRotate = await handleRequest(sessionRequest(`/api/c/${channelId}/links/overlay/rotate`, managerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), env);
    const ownerRotate = await handleRequest(sessionRequest(`/api/c/${channelId}/links/overlay/rotate`, ownerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), env);
    const rotated = await ownerRotate.json() as { url: string; generation: number };
    const token = rotated.url.split("/").pop()!;
    const verified = await verifyLink(testEnv.LINK_KEY!, token, "o");
    expect(channels.status).toBe(200);
    expect(await channels.json()).toMatchObject({ channels: [{ channelId, role: "manager" }] });
    expect(api.status).toBe(501);
    expect(csrfRejected.status).toBe(403);
    expect(managerRotate.status).toBe(403);
    expect(ownerRotate.status).toBe(200);
    expect(rotated.generation).toBe(1);
    expect(verified).toMatchObject({ channelId, role: "o", generation: 1 });
    expect(await directory().bumpEpoch(managerId)).toBe(1);
    const staleChannelList = await handleRequest(sessionRequest("/api/channels", managerCookie), env);
    expect(staleChannelList.status).toBe(401);
  });

  it("does not instantiate a channel object for a valid session on an unknown API channel", async () => {
    const channelLookup = vi.fn(() => {
      throw new Error("unknown API channel must not instantiate a ChannelObject");
    });
    const fakeEnv = {
      SESSION_KEY: testEnv.SESSION_KEY,
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
        markIdentityTokenValidated: async () => true,
        invalidateIdentityToken: async () => 1,
        bumpEpoch: async () => 1,
        authorize: async () => null
      }) },
      CHANNEL: { getByName: channelLookup }
    } as unknown as WorkerEnvironment;
    const response = await handleRequest(sessionRequest(`/api/c/${nextNumericId()}`, await sessionCookie("7788", "reader")), fakeEnv);

    expect(response.status).toBe(404);
    expect(channelLookup).not.toHaveBeenCalled();
  });

  it("hides suspended channels from members and rejects their signed links", async () => {
    const { channelId } = await addActiveChannel();
    const memberId = nextNumericId();
    await directory().touchUser(memberId, "suspended_member");
    await directory().addMember(channelId, memberId, "suspended_member", "manager", channelId);
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    await (env.CHANNEL.getByName(channelId) as unknown as ChannelFixtureRpc).setSuspended(true);
    await directory().setStatus(channelId, "suspended");

    const api = await handleRequest(sessionRequest(`/api/c/${channelId}`, await sessionCookie(memberId, "suspended_member")), env);
    const link = await handleRequest(request(`/o/${token}`), env);

    expect(api.status).toBe(404);
    expect(link.status).toBe(404);
  });

  it("allows Topfi status secrets only for super-admins, not owners or managers", async () => {
    const { channelId, login } = await addActiveChannel();
    const managerId = nextNumericId();
    await directory().touchUser(managerId, "topfi_manager");
    await directory().addMember(channelId, managerId, "topfi_manager", "manager", channelId);
    const body = JSON.stringify({ origin: "https://topfi.example", apiKey: "secret", widgetKey: "widget" });
    const headers = { origin: "https://alertwerk.test", "content-type": "application/json" };

    const owner = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/secrets`,
      await sessionCookie(channelId, login), { method: "PUT", headers, body }), env);
    const manager = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/secrets`,
      await sessionCookie(managerId, "topfi_manager"), { method: "PUT", headers, body }), env);

    expect(owner.status).toBe(403);
    expect(manager.status).toBe(403);
  });

  it("rejects non-admin sessions from channel administration with or without a wrong bearer", async () => {
    const { channelId } = await addActiveChannel();
    const userId = nextNumericId();
    await directory().touchUser(userId, "regular_user");
    const cookie = await sessionCookie(userId, "regular_user");
    const suspendUrl = `/admin/channels/${channelId}/suspend`;
    const noBearerChannels = await handleRequest(sessionRequest("/admin/channels", cookie), env);
    const wrongBearerChannels = await handleRequest(sessionRequest("/admin/channels", cookie, {
      headers: { authorization: "Bearer wrong-token" }
    }), env);
    const noBearerSuspend = await handleRequest(sessionRequest(suspendUrl, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    const wrongBearerSuspend = await handleRequest(sessionRequest(suspendUrl, cookie, {
      method: "POST", headers: {
        origin: "https://alertwerk.test", "content-type": "application/json", authorization: "Bearer wrong-token"
      }, body: "{}"
    }), env);

    expect(noBearerChannels.status).toBe(401);
    expect(wrongBearerChannels.status).toBe(401);
    expect(noBearerSuspend.status).toBe(401);
    expect(wrongBearerSuspend.status).toBe(401);
  });

  it("requires JSON and a matching Origin for all state-changing requests", async () => {
    const { channelId, login } = await addActiveChannel();
    const ownerCookie = await sessionCookie(channelId, login);
    const missingOrigin = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, ownerCookie, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}"
    }), env);
    const plainText = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, ownerCookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "text/plain" }, body: "{}"
    }), env);

    expect(missingOrigin.status).toBe(403);
    expect(plainText.status).toBe(403);
  });

  it("rejects non-object suspension bodies before touching channel state", async () => {
    const { channelId } = await addActiveChannel();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const response = await handleRequest(request(`/admin/channels/${channelId}/suspend`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${testEnv.ADMIN_TOKEN}`,
        origin: "https://alertwerk.test",
        "content-type": "application/json"
      },
      body: "[]"
    }), env);

    expect(response.status).toBe(400);
    expect((await directory().allChannels()).find((row) => row.channelId === channelId)?.status).toBe("active");
    expect((await handleRequest(request(`/o/${token}`), env)).status).toBe(200);
  });

  it("streams JSON size checks and cancels an oversized request body", async () => {
    let cancelled = false;
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(new Uint8Array(3_000).fill(65));
        else controller.close();
      },
      cancel() { cancelled = true; }
    });
    const resolve = vi.fn<HelixLoginResolver>(async () => null);
    const oversized = new Request("https://alertwerk.test/admin/channels", {
      method: "POST",
      headers: {
        authorization: `Bearer ${testEnv.ADMIN_TOKEN}`,
        origin: "https://alertwerk.test",
        "content-type": "application/json"
      },
      body,
      duplex: "half"
    } as RequestInit & { duplex: "half" });

    const response = await handleRequest(oversized, env, resolve);

    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("limits Topfi status checks to six per channel per minute", async () => {
    const { channelId, login } = await addActiveChannel();
    await (env.CHANNEL.getByName(channelId) as unknown as ChannelFixtureRpc).setTopfiSecret({
      origin: "https://topfi.example", apiKey: "api-secret", widgetKey: "widget-secret"
    });
    const ownerCookie = await sessionCookie(channelId, login);
    const fetchMock = vi.fn(async () => Response.json({
      ready: true, reason: null, busy: false, budget: { available: true }
    }));
    vi.stubGlobal("fetch", fetchMock);

    const responses = await Promise.all(Array.from({ length: 7 }, () => handleRequest(sessionRequest(
      `/api/c/${channelId}/topfi/status`, ownerCookie
    ), env)));
    const statuses = responses.map((response) => response.status);

    expect(statuses.filter((status) => status === 200)).toHaveLength(6);
    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
    expect(statuses.every((status) => status === 200 || status === 429)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("serves nonced Goal and overlay styles allowed by their Content Security Policies", async () => {
    const { channelId } = await addActiveChannel();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "g", 0);
    const overlayToken = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);

    const response = await handleRequest(request(`/goal/${token}`), env);
    const html = await response.text();
    const nonce = html.match(/<style nonce="([^"]+)"/u)?.[1];
    const overlay = await handleRequest(request(`/o/${overlayToken}`), env);
    const overlayHtml = await overlay.text();
    const overlayNonce = overlayHtml.match(/<style nonce="([^"]+)"/u)?.[1];

    expect(response.status).toBe(200);
    expect(nonce).toBeTruthy();
    expect(response.headers.get("content-security-policy")).toContain(`style-src 'nonce-${nonce}'`);
    expect(overlay.status).toBe(200);
    expect(overlayNonce).toBeTruthy();
    expect(overlay.headers.get("content-security-policy")).toContain(`style-src 'nonce-${overlayNonce}'`);
  });

  it("lets only channel owners add and remove managers through the injected Helix resolver", async () => {
    const { channelId, login } = await addActiveChannel();
    expect((await directory().allChannels()).find((channel) => channel.channelId === channelId)?.status).toBe("active");
    const managerId = nextNumericId();
    const ownerCookie = await sessionCookie(channelId, login);
    const managerResolver = vi.fn<HelixLoginResolver>(async (resolvedLogin) => ({
      id: managerId,
      login: resolvedLogin,
      displayName: "Helper"
    }));
    const added = await handleRequest(sessionRequest(`/api/c/${channelId}/members`, ownerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ login: "helper" })
    }), env, managerResolver);
    await directory().touchUser(managerId, "helper");
    const managerCookie = await sessionCookie(managerId, "helper");
    const managerAdd = await handleRequest(sessionRequest(`/api/c/${channelId}/members`, managerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ login: "another" })
    }), env, managerResolver);
    const removed = await handleRequest(sessionRequest(`/api/c/${channelId}/members/${managerId}`, ownerCookie, {
      method: "DELETE",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);

    expect(managerResolver).toHaveBeenCalledTimes(1);
    expect(added.status, await added.clone().text()).toBe(201);
    expect(await added.json()).toMatchObject({ user_id: managerId, login: "helper", role: "manager" });
    expect(managerAdd.status).toBe(403);
    expect(removed.status).toBe(204);
    expect(await directory().authorize(managerId, 0, channelId)).toBeNull();
  });

  it("uses manual redirects for Helix requests and reports a 302 as unavailable", async () => {
    const requests: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const addChannel = vi.fn(async () => ({ ok: true }));
    const getAppAccessToken = vi.fn(async () => "access-token");
    const fakeEnv = {
      ADMIN_TOKEN: testEnv.ADMIN_TOKEN,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      TWITCH_CLIENT_ID: "twitch-client-id",
      TWITCH_CLIENT_SECRET: "twitch-client-secret",
      DIRECTORY: { getByName: () => ({ addChannel }) },
      CHANNEL: { getByName: (name: string) => {
        expect(name).toBe("application");
        return { getAppAccessToken, getUserByLogin: async (login: string) =>
          lookupTwitchUser(await getAppAccessToken(), "twitch-client-id", login) };
      } }
    } as unknown as WorkerEnvironment;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), redirect: init?.redirect });
      return new Response(null, { status: 302, headers: { location: "https://api.twitch.tv/helix/redirected" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(request("/admin/channels", {
      method: "POST",
      headers: {
        authorization: `Bearer ${testEnv.ADMIN_TOKEN}`,
        origin: "https://alertwerk.test",
        "content-type": "application/json"
      },
      body: JSON.stringify({ login: "redirected" })
    }), fakeEnv);

    expect(requests).toEqual([
      { url: "https://api.twitch.tv/helix/users?login=redirected", redirect: "manual" }
    ]);
    expect(getAppAccessToken).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "helix_unavailable" });
    expect(addChannel).not.toHaveBeenCalled();
  });

  it("does not rotate a valid link when its signing key or public base is missing", async () => {
    const getByName = vi.fn(() => ({ rotateLink: vi.fn() }));
    const fakeEnv = {
      SESSION_KEY: testEnv.SESSION_KEY,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
        markIdentityTokenValidated: async () => true,
        invalidateIdentityToken: async () => 1,
        bumpEpoch: async () => 1,
        authorize: async () => "owner"
      }) },
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment;
    const cookie = await sessionCookie("456", "caster");
    const response = await handleRequest(sessionRequest("/api/c/456/links/overlay/rotate", cookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), fakeEnv);

    expect(response.status).toBe(503);
    expect(getByName).not.toHaveBeenCalled();
  });

  it("requires an HTTPS public base except for localhost in dev and test", async () => {
    const sessionKey = testEnv.SESSION_KEY!;
    const cookie = await sessionCookie("456", "caster");
    const getByName = vi.fn(() => ({
      getLinkGenerations: async () => ({ overlay: 0, goal: 0, stage: 0 }),
      checkLink: async () => true
    }));
    const envForBase = (base: string, testMode?: string): WorkerEnvironment => ({
      LINK_KEY: testEnv.LINK_KEY,
      SESSION_KEY: sessionKey,
      PUBLIC_BASE_URL: base,
      TEST_MODE: testMode,
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
        markIdentityTokenValidated: async () => true,
        invalidateIdentityToken: async () => 1,
        bumpEpoch: async () => 1,
        authorize: async () => "owner"
      }) },
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment);

    const remoteHttp = await handleRequest(sessionRequest("/api/c/456/links", cookie),
      envForBase("http://alertwerk.example", "1"));
    expect(getByName).not.toHaveBeenCalled();
    const localHttp = await handleRequest(sessionRequest("/api/c/456/links", cookie),
      envForBase("http://localhost:22173", "1"));

    expect(remoteHttp.status).toBe(503);
    expect(localHttp.status).toBe(200);
    expect((await localHttp.json() as { links: Record<string, string> }).links.overlay)
      .toMatch(/^http:\/\/localhost:22173\//u);
  });

  it("creates invited channels through an injected Helix resolver and suspends them", async () => {
    const adminId = "9001";
    await directory().touchUser(adminId, "admin");
    const adminCookie = await sessionCookie(adminId, "admin");
    const createdId = nextNumericId();
    const resolver = vi.fn<HelixLoginResolver>(async (login) => ({
      id: createdId,
      login,
      displayName: "New Channel"
    }));
    const created = await handleRequest(sessionRequest("/admin/channels", adminCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ login: "new_channel" })
    }), env, resolver);
    const createdBody = await created.json() as { channel_id: string; status: string; settings_url: string };
    await directory().touchUser(createdId, "new_channel");
    const invitedOwnerCookie = await sessionCookie(createdId, "new_channel");
    const invitedRotate = await handleRequest(sessionRequest(`/api/c/${createdId}/links/overlay/rotate`,
      invitedOwnerCookie, {
        method: "POST",
        headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
        body: "{}"
      }), env);
    const list = await handleRequest(sessionRequest("/admin/channels", adminCookie), env);
    const suspended = await handleRequest(sessionRequest(`/admin/channels/${createdId}/suspend`, adminCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), env);
    const rows = await directory().allChannels();

    expect(resolver).toHaveBeenCalledWith("new_channel");
    expect(created.status).toBe(201);
    expect(createdBody).toMatchObject({ channel_id: createdId, status: "invited", settings_url: `/settings/${createdId}` });
    expect(invitedRotate.status).toBe(409);
    expect(list.status).toBe(200);
    const listBody = await list.json() as { channels: Array<Record<string, unknown>> };
    expect(listBody.channels).toEqual(expect.arrayContaining([
      expect.objectContaining({ channelId: createdId, status: "invited" })
    ]));
    expect(suspended.status).toBe(200);
    expect(rows.find((row) => row.channelId === createdId)?.status).toBe("suspended");
  });

  it("runs the Topfi status probe from the channel object and never returns its key", async () => {
    const { channelId } = await addActiveChannel();
    const topfi = env.CHANNEL.getByName(channelId) as unknown as ChannelFixtureRpc;
    await topfi.setTopfiSecret({ origin: "https://topfi.example", apiKey: "api-secret", widgetKey: "widget-secret" });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://topfi.example/api/v1/status");
      expect(new Headers(init?.headers).get("X-API-Key")).toBe("api-secret");
      expect(init?.redirect).toBe("manual");
      return Response.json({
        ready: true, reason: null, busy: false, budget: { available: true, diagnostic: "nested-secret" },
        diagnostic: "root-secret", api_key: "reflected-api-secret"
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await handleRequest(request(`/admin/c/${channelId}/topfi/status`, {
      headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` }
    }), env);
    const body = await response.json() as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ready: true, reason: null, busy: false, budget: { available: true } });
    expect(body).not.toHaveProperty("apiKey");
    expect(body).not.toHaveProperty("api_key");
    expect(body).not.toHaveProperty("diagnostic");
    expect(body.budget).not.toHaveProperty("diagnostic");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not instantiate an unknown channel for the administrative Topfi status route", async () => {
    const getByName = vi.fn(() => {
      throw new Error("unknown channel should not instantiate a ChannelObject");
    });
    const fakeEnv = {
      ADMIN_TOKEN: "a-long-admin-secret-for-unknown-channel-tests-32",
      DIRECTORY: { getByName: () => ({ allChannels: async () => [] }) },
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment;
    const response = await handleRequest(request("/admin/c/54321/topfi/status", {
      headers: { authorization: "Bearer a-long-admin-secret-for-unknown-channel-tests-32" }
    }), fakeEnv);

    expect(response.status).toBe(404);
    expect(getByName).not.toHaveBeenCalled();
  });
});
