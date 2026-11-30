import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { OAUTH_REQUIRED_SCOPES } from "../../src/twitch";
import { handleRequest, type WorkerEnvironment } from "../../src/index";
import type { DirectoryChannelRow } from "../../src/directory";

const sessionKey = "oauth-session-key-which-is-long-enough";
const clientId = "client-id-for-oauth-test";
const clientSecret = "client-secret-for-oauth-test";
let syntheticChannelSequence = 0;

function syntheticChannelId(): string {
  syntheticChannelSequence += 1;
  return String(syntheticChannelSequence);
}

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`https://alertwerk.test${path}`, init);
}

async function session(userId: string, login: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return (await createSessionCookie(sessionKey, {
    uid: userId, login, epoch: 0, exp: now + 86_400
  }, now)).split(";")[0]!;
}

function authEnv(overrides: Record<string, unknown> = {},
  directoryOverrides: Record<string, unknown> = {}): WorkerEnvironment {
  return {
    SESSION_KEY: sessionKey,
    TOKEN_ENC_KEYS: "v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    PUBLIC_BASE_URL: "https://alertwerk.test",
    TWITCH_CLIENT_ID: clientId,
    TWITCH_CLIENT_SECRET: clientSecret,
    EVENTSUB_SECRET: "eventsub-test-secret-which-is-long-enough",
    DIRECTORY: { getByName: () => ({
      sessionIsCurrent: async () => true,
      identityTokenForValidation: async () => ({ accessToken: "identity-token", validatedAt: Date.now(), generation: 1 }),
      channelsFor: async () => [],
      markIdentityTokenValidated: async () => true,
      invalidateIdentityToken: async () => 1,
      isOwner: async () => true,
      authorize: async () => "owner",
      consumeOAuthState: async () => true,
      touchUser: async () => ({ epoch: 0 }),
      storeIdentityToken: async () => true,
      setStatus: async () => ({ ok: true }),
      syncChatSlot: async () => true,
      allChannels: async () => [],
      ...directoryOverrides
    }) },
    CHANNEL: { getByName: () => ({
      storeUserToken: vi.fn(async () => ({ ok: true })),
      activate: async () => true,
      getAppAccessToken: async () => "app-token",
      getEventSubState: async () => ({ ids: [] }),
      eventSubTypes: async () => [],
      chatRuleState: async () => ({ enabled: false, revision: 0 }),
      isEventSubReconcileCurrent: async () => true,
      resolvePendingChatCreateIntent: async () => true,
      persistPendingChatCreateIntent: async () => true,
      clearPendingChatCreateIntent: async () => true,
      getEventSubSyncStatus: async () => ({ status: "ok" }),
      beginEventSubReconcile: async () => ({ generation: 1, state: { ids: [] }, leaseId: "fixture-lease" }),
      endEventSubReconcile: async () => undefined,
      persistEventSubState: async () => true,
      setEventSubState: async () => undefined,
      setEventSubSyncStatus: async () => undefined
    }) },
    ...overrides
  } as unknown as WorkerEnvironment;
}

function cookieValue(setCookie: string): string {
  return setCookie.split(";")[0]!.split("=").slice(1).join("=");
}

function cookieState(cookie: string): { state: string } {
  const payload = cookieValue(cookie).split(".")[0]!;
  return JSON.parse(atob(payload.replace(/-/gu, "+").replace(/_/gu, "/"))) as { state: string };
}

afterEach(() => vi.unstubAllGlobals());

describe("Twitch OAuth routes", () => {
  it("shows the existing login page on /channels without a session", async () => {
    const response = await handleRequest(request("/channels"), authEnv());

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("Mit Twitch anmelden");
    expect(response.headers.get("content-security-policy")).toContain("nonce-");
  });

  it("renders active and invited channels with owner actions and escaped names", async () => {
    const ownerId = syntheticChannelId();
    const activeId = syntheticChannelId();
    const invitedId = syntheticChannelId();
    const rows: DirectoryChannelRow[] = [
      { channelId: activeId, login: "alert_owner", displayName: "<img src=x onerror=alert(1)>", status: "active", role: "manager" },
      { channelId: ownerId, login: "owner_login", displayName: "Eigener Kanal", status: "invited", role: "owner" },
      { channelId: invitedId, login: "other_owner", displayName: "Eingeladener Kanal", status: "invited", role: "owner" }
    ];
    const response = await handleRequest(request("/channels", { headers: { cookie: await session(ownerId, "owner_login") } }),
      authEnv({}, { channelsFor: async () => rows }));
    const markup = await response.text();

    expect(response.status).toBe(200);
    expect(markup).toContain(`href="/settings/${activeId}"`);
    expect(markup).toContain(`href="/auth/authorize?c=${ownerId}"`);
    expect(markup).toContain("Der Besitzer muss diesen Kanal bei Twitch autorisieren.");
    expect(markup).toContain("Noch nicht autorisiert");
    expect(markup).toContain("Manager");
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup).not.toContain("<img src=x onerror=alert(1)>");
    expect(markup).toContain("data-logout");
    expect(markup).toContain("/auth/logout");
    expect(markup).toContain("font-display:optional");
    expect(markup).not.toContain("font-display:swap");
    const nonce = response.headers.get("content-security-policy")?.match(/nonce-([^';]+)/u)?.[1];
    expect(nonce).toBeTruthy();
    expect(markup).toContain(`<style nonce="${nonce}">`);
    expect(markup).toContain(`<script nonce="${nonce}">`);
  });

  it("renders a friendly empty state when the session has no channels", async () => {
    const userId = syntheticChannelId();
    const response = await handleRequest(request("/channels", { headers: { cookie: await session(userId, "new_user") } }),
      authEnv());

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Noch keine Kanäle");
  });

  it("keeps /api/channels as a session-protected JSON route", async () => {
    const userId = syntheticChannelId();
    const channels: DirectoryChannelRow[] = [
      { channelId: syntheticChannelId(), login: "api_owner", displayName: "API Kanal", status: "active", role: "owner" }
    ];
    const response = await handleRequest(request("/api/channels", { headers: { cookie: await session(userId, "api_owner") } }),
      authEnv({}, { channelsFor: async () => channels }));

    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ channels });
  });

  it("starts identity login with a signed short-lived state cookie and an empty scope parameter", async () => {
    const response = await handleRequest(request("/auth/login"), authEnv());
    const location = new URL(response.headers.get("location")!);
    const cookie = response.headers.get("set-cookie")!;

    expect(response.status).toBe(302);
    expect(location.origin).toBe("https://id.twitch.tv");
    expect(location.searchParams.get("scope")).toBe("");
    expect(location.searchParams.get("state")).toBe(cookieState(cookie).state);
    expect(cookie).toContain("__Host-aw_oauth=");
    expect(cookie).toContain("Max-Age=600");
    expect(cookie).toContain("HttpOnly; Secure; SameSite=Lax");
  });

  it("requires the same owner session and requests the full scope list with forced consent", async () => {
    const response = await handleRequest(request("/auth/authorize?c=456", {
      headers: { cookie: await session("456", "owner") }
    }), authEnv());
    const location = new URL(response.headers.get("location")!);

    expect(response.status).toBe(302);
    expect(location.searchParams.get("force_verify")).toBe("true");
    expect(location.searchParams.get("scope")?.split(" ")).toEqual([...OAUTH_REQUIRED_SCOPES]);
  });

  it("rejects channel authorization before redirect when EventSub secret is invalid", async () => {
    const response = await handleRequest(request("/auth/authorize?c=456", {
      headers: { cookie: await session("456", "owner") }
    }), authEnv({ EVENTSUB_SECRET: "short" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "eventsub_unavailable" });
  });

  it("redirects login to the only active channel when there are no invitations", async () => {
    const userId = syntheticChannelId();
    const channelId = syntheticChannelId();
    const callback = await completeLoginCallback(authEnv({}, {
      channelsFor: async () => [{ channelId, login: "single_channel", displayName: "Single Channel", status: "active", role: "owner" }]
    }), userId);

    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe(`https://alertwerk.test/settings/${channelId}`);
  });

  it("redirects login to the channel picker when channels need selection or authorization", async () => {
    const userId = syntheticChannelId();
    const activeId = syntheticChannelId();
    const invitedId = syntheticChannelId();
    const callback = await completeLoginCallback(authEnv({}, {
      channelsFor: async () => [
        { channelId: activeId, login: "active_channel", displayName: "Active Channel", status: "active", role: "owner" },
        { channelId: invitedId, login: "invited_channel", displayName: "Invited Channel", status: "invited", role: "owner" }
      ]
    }), userId);

    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("https://alertwerk.test/channels");
  });

  it("completes OAuth on a local HTTP base and records skipped live webhook registration", async () => {
    const setStatus = vi.fn(async () => undefined);
    const env = authEnv({
      PUBLIC_BASE_URL: "http://localhost:22173",
      TEST_MODE: "1",
      CHANNEL: { getByName: () => ({
        storeUserToken: async () => ({ ok: true }),
        activate: async () => true,
        setEventSubSyncStatus: setStatus
      }) }
    });
    const sessionCookie = await session("456", "owner");
    const start = await handleRequest(request("/auth/authorize?c=456", { headers: { cookie: sessionCookie } }), env);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const oauthCookie = cookieValue(start.headers.get("set-cookie")!).replace(/^__Host-aw_oauth=/u, "");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/token")) return Response.json({
        access_token: "authorization-token", refresh_token: "refresh-token", expires_in: 3600
      });
      if (url.includes("/helix/")) return new Response(null, { status: 503 });
      return Response.json({
        client_id: clientId, user_id: "456", login: "owner", scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600
      });
    }));

    const callback = await handleRequest(request(`/auth/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `__Host-aw_oauth=${oauthCookie}; ${sessionCookie}` }
    }), env);

    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("http://localhost:22173/settings/456?eventsub=skipped_local");
    expect(setStatus).toHaveBeenCalledWith({ status: "skipped_local", updatedAt: expect.any(Number) });
  });

  it("redirects after partial Helix failure and stores the reconciliation status", async () => {
    const setStatus = vi.fn(async () => undefined);
    const env = authEnv({
      CHANNEL: { getByName: () => ({
        storeUserToken: async () => ({ ok: true }),
        activate: async () => true,
        getAppAccessToken: async () => "app-token",
        eventSubTypes: async () => ["channel.follow"],
        chatRuleState: async () => ({ enabled: false, revision: 0 }),
        beginEventSubReconcile: async () => ({ generation: 1, state: { ids: [] }, leaseId: "fixture-lease" }),
        endEventSubReconcile: async () => undefined,
        isEventSubReconcileCurrent: async () => true,
        resolvePendingChatCreateIntent: async () => true,
        persistPendingChatCreateIntent: async () => true,
        clearPendingChatCreateIntent: async () => true,
        getEventSubState: async () => ({ ids: [] }),
        persistEventSubState: async () => true,
        setEventSubSyncStatus: setStatus
      }) }
    });
    const sessionCookie = await session("456", "owner");
    const start = await handleRequest(request("/auth/authorize?c=456", { headers: { cookie: sessionCookie } }), env);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const oauthCookie = cookieValue(start.headers.get("set-cookie")!).replace(/^__Host-aw_oauth=/u, "");
    const helix = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/token")) return Response.json({
        access_token: "authorization-token", refresh_token: "refresh-token", expires_in: 3600
      });
      if (url.includes("/helix/")) return new Response(null, { status: 503 });
      return Response.json({
        client_id: clientId, user_id: "456", login: "owner", scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600
      });
    });
    vi.stubGlobal("fetch", helix);

    const callback = await handleRequest(request(`/auth/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `__Host-aw_oauth=${oauthCookie}; ${sessionCookie}` }
    }), env);

    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("https://alertwerk.test/settings/456?eventsub=reconcile_failed");
    expect(setStatus).toHaveBeenCalledWith({ status: "failed", updatedAt: expect.any(Number) });
    expect(helix.mock.calls.some(([input]) => String(input).includes("/helix/eventsub/subscriptions"))).toBe(true);
  });

  it("redirects to settings with eventsub=ok after successful authorization", async () => {
    const setStatus = vi.fn(async () => undefined);
    const env = authEnv({
      CHANNEL: { getByName: () => ({
        storeUserToken: async () => ({ ok: true }),
        activate: async () => true,
        setEventSubSyncStatus: setStatus,
        beginEventSubReconcile: async () => ({ generation: 1, state: { ids: [] }, leaseId: "fixture-lease" }),
        eventSubTypes: async () => [],
        chatRuleState: async () => ({ enabled: false, revision: 0 }),
        getAppAccessToken: async () => "app-token",
        resolvePendingChatCreateIntent: async () => true,
        getEventSubState: async () => ({ ids: [] }),
        isEventSubReconcileCurrent: async () => true,
        persistEventSubState: async () => true,
        endEventSubReconcile: async () => undefined
      }) }
    });
    const sessionCookie = await session("456", "owner");
    const start = await handleRequest(request("/auth/authorize?c=456", { headers: { cookie: sessionCookie } }), env);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const oauthCookie = cookieValue(start.headers.get("set-cookie")!).replace(/^__Host-aw_oauth=/u, "");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/token")) return Response.json({
        access_token: "authorization-token", refresh_token: "refresh-token", expires_in: 3600
      });
      if (url.includes("/helix/eventsub/subscriptions")) return Response.json({ data: [] });
      return Response.json({
        client_id: clientId, user_id: "456", login: "owner", scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600
      });
    }));

    const callback = await handleRequest(request(`/auth/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `__Host-aw_oauth=${oauthCookie}; ${sessionCookie}` }
    }), env);

    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("https://alertwerk.test/settings/456?eventsub=ok");
    expect(setStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "ok", updatedAt: expect.any(Number) }));
  });

  it("rejects the callback when the Twitch identity does not match the authorized channel", async () => {
    const storeToken = vi.fn(async () => ({ ok: true }));
    const env = authEnv({
      CHANNEL: { getByName: () => ({ storeUserToken: storeToken }) }
    });
    const start = await handleRequest(request("/auth/authorize?c=456", {
      headers: { cookie: await session("456", "owner") }
    }), env);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const oauthCookie = start.headers.get("set-cookie")!;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/token")) return Response.json({ access_token: "user-token", refresh_token: "refresh", expires_in: 3600 });
      if (url.endsWith("/validate")) return Response.json({
        client_id: clientId, user_id: "789", login: "wrong_user", scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600
      });
      throw new Error("unexpected Twitch request");
    }));

    const callback = await handleRequest(request(`/auth/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `${cookieValue(oauthCookie).startsWith("__Host-aw_oauth") ? "" : "__Host-aw_oauth="}${cookieValue(oauthCookie)}` }
    }), env);

    expect(callback.status).toBe(403);
    expect(callback.headers.get("set-cookie")).toContain("__Host-aw_oauth=");
    expect(storeToken).not.toHaveBeenCalled();
  });

  it("rejects callback tokens that do not grant every required scope", async () => {
    const storeToken = vi.fn(async () => ({ ok: true }));
    const env = authEnv({ CHANNEL: { getByName: () => ({ storeUserToken: storeToken }) } });
    const start = await handleRequest(request("/auth/authorize?c=456", {
      headers: { cookie: await session("456", "owner") }
    }), env);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const setCookie = start.headers.get("set-cookie")!;
    const oauthToken = cookieValue(setCookie).replace(/^__Host-aw_oauth=/u, "");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/token")
      ? Response.json({ access_token: "user-token", refresh_token: "refresh", expires_in: 3600 })
      : Response.json({
        client_id: clientId, user_id: "456", login: "owner", scopes: ["moderator:read:followers"], expires_in: 3600
      })));

    const callback = await handleRequest(request(`/auth/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `__Host-aw_oauth=${oauthToken}; __Host-aw_session=${(await session("456", "owner")).split("=")[1]}` }
    }), env);

    expect(callback.status).toBe(403);
    expect(await callback.json()).toMatchObject({ error: "missing_oauth_scopes" });
    expect(storeToken).not.toHaveBeenCalled();
  });
});

async function completeLoginCallback(env: WorkerEnvironment, userId: string): Promise<Response> {
  const start = await handleRequest(request("/auth/login"), env);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const oauthCookie = cookieValue(start.headers.get("set-cookie")!).replace(/^__Host-aw_oauth=/u, "");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/token")
    ? Response.json({ access_token: "identity-token", refresh_token: "refresh-token", expires_in: 3600 })
    : Response.json({ client_id: clientId, user_id: userId, login: "login_user", scopes: [], expires_in: 3600 })));
  return handleRequest(request(`/auth/callback?code=auth-code&state=${encodeURIComponent(state)}`, {
    headers: { cookie: `__Host-aw_oauth=${oauthCookie}` }
  }), env);
}
