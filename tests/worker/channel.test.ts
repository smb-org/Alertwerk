import { env } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_TYPES } from "../../src/shared/types";
import {
  computeNextAlarm, retryEpochInvalidation, runVersionedMigrations, socketAutoResponseIsFresh, type AlarmWork
} from "../../src/channel";
import { OAUTH_REQUIRED_SCOPES } from "../../src/twitch";
import { signLink } from "../../src/crypto";
import type { WorkerEnvironment } from "../../src/index";

const workerEnv = env as unknown as WorkerEnvironment;

afterEach(() => vi.unstubAllGlobals());

interface ChannelTestStub {
  activate(channelId: string): Promise<boolean>;
  checkLink(channelId: string, role: "o" | "g" | "s", generation: number): Promise<boolean>;
  overlayMediaTokenWritesForTest(): number;
  storeUserToken(channelId: string, token: {
    accessToken: string; refreshToken: string; expiresAt: number; scopes: string[]
  }): Promise<{ ok: boolean; error?: string }>;
  getUserAccessToken(): Promise<string>;
  validateStoredUserTokenForTest(accessToken: string, generation: number): Promise<void>;
  validateCurrentUserTokenForTest(): Promise<string | null>;
  getAppAccessToken(): Promise<string>;
  getUserByLogin(login: string): Promise<unknown | null>;
  setEventSubState(state: { ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> }): Promise<void>;
  getEventSubState(): Promise<{ ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> }>;
  getEventSubSyncStatus(): Promise<Record<string, unknown>>;
  beginEventSubReconcile(): Promise<{ generation: number; state: { ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> } } | null>;
  persistEventSubState(generation: number, state: { ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> }): Promise<boolean>;
  setSuspended(suspended: boolean): Promise<void>;
  hasEventSub(subscriptionId: string, type: string, version: string, condition: Record<string, unknown>): Promise<boolean>;
  onRevocation(type: string, version: string, condition: Record<string, unknown>, status: string,
    subscriptionId: string): Promise<"ignored" | "handled" | "retry">;
  ensureSeeded(): Promise<void>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown, opts?: unknown): Promise<string>;
  inspectSchema(): Promise<{
    tables: string[];
    indexes: string[];
    indexDefinitions: Record<string, string>;
    fallbackCounts: Record<string, number>;
    alertNames: string[];
    schemaVersion: string | null;
    seededAlerts: Array<{ name: string; doc: string }>;
    soundMetadata: { mime: string; duration_ms: number | null } | null;
    eventColumns: string[];
    ruleColumns: string[];
  }>;
  runMigrationsForTest(): Promise<void>;
  scheduleAlarmForTest(at: number): Promise<void>;
  deleteAlarmForTest(): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  ownerHelloAtForTest(role: "overlay" | "stage" | "goal"): number | null;
  insertFixtureEvents(input: {
    count: number;
    status: string;
    deadlineAt?: number | null;
    nextTryAt?: number | null;
    fxPending?: boolean;
    fxDueAt?: number | null;
    receivedAt?: number;
    phase?: string | null;
    startedSeen?: boolean;
  }): Promise<{ seqs: number[]; rejected: boolean }>;
  getStageHolder(): Promise<{ seq: number; deadline_at: number } | null>;
  eventStatuses(seqs: number[]): Promise<string[]>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  followWaveForTest(): Promise<{ active: boolean; ignored: number; started_at: number; below_since: number | null }>;
  streamSnapshotForTest(): Promise<{
    live: boolean | null; session_id: number | null; fetched_at: number | null;
    transition_at: number | null;
    sessions: Array<{ id: number; started_at: number; ended_at: number | null }>;
  }>;
  setUserValidatedAtForTest(at: number): Promise<void>;
  statsForTest(): Promise<Array<{ session_id: number; event_type: string; n: number; amount: number }>>;
  setFollowWaveFixtureForTest(input: {
    threshold: number; windowS: number; recentAt: number[];
    wave: { active: boolean; ignored: number; started_at: number; below_since: number | null };
  }): Promise<void>;
  setBlockTermsForTest(terms: string[]): Promise<void>;
  trim(now: number): Promise<number>;
}

function channel(name: string): ChannelTestStub {
  return env.CHANNEL.getByName(name) as unknown as ChannelTestStub;
}

describe("ChannelObject schema and seed", () => {
  it("keeps the application token cache from seeding a channel or scheduling channel cleanup", async () => {
    const appCache = channel("application");
    const schema = await appCache.inspectSchema();

    expect(schema.seededAlerts).toHaveLength(0);
    expect(await appCache.getAlarmForTest()).toBeNull();
  });

  it("ingests a raid once, evaluates the seeded rule, and preserves the first delivery timestamp", async () => {
    const instance = channel("6001");
    await instance.activate("6001");
    const first = await instance.ingest("channel.raid", "1", "raid-message", 123_456,
      { from_broadcaster_user_id: "test-raider", from_broadcaster_user_login: "raider",
        from_broadcaster_user_name: "Raider", to_broadcaster_user_id: "6001", viewers: 5 }, { isTest: true });
    const duplicate = await instance.ingest("channel.raid", "1", "raid-message", 123_456,
      { from_broadcaster_user_id: "test-raider", to_broadcaster_user_id: "6001", viewers: 5 }, { isTest: true });
    const row = await instance.eventByMessageIdForTest("raid-message");

    expect(first).toBe("accepted");
    expect(duplicate).toBe("duplicate");
    expect(row).toMatchObject({ event_type: "channel.raid", occurred_at: 123_456, status: "queued", is_test: 1 });
    expect(JSON.parse(String(row?.plan))).toMatchObject({ actions: [{ type: "alert" }] });
  });

  it("applies the seeded follow cooldown per user but skips it for test events", async () => {
    const instance = channel("6002");
    await instance.activate("6002");
    const event = {
      broadcaster_user_id: "6002", user_id: "viewer-a", user_login: "viewer_a",
      user_name: "Viewer A", followed_at: new Date().toISOString()
    };

    await instance.ingest("channel.follow", "2", "follow-one", 100_000, event);
    await instance.ingest("channel.follow", "2", "follow-two", 101_000, event);
    await instance.ingest("channel.follow", "2", "follow-test", 102_000, event, { isTest: true });

    await expect(instance.eventByMessageIdForTest("follow-one")).resolves.toMatchObject({ status: "queued" });
    await expect(instance.eventByMessageIdForTest("follow-two")).resolves.toMatchObject({ status: "cooldown" });
    await expect(instance.eventByMessageIdForTest("follow-test")).resolves.toMatchObject({ status: "queued", is_test: 1 });
  });

  it("starts a follow wave after the seeded threshold and never includes test follows", async () => {
    const instance = channel("6003");
    await instance.activate("6003");
    for (let index = 0; index < 11; index += 1) {
      await instance.ingest("channel.follow", "2", `wave-${index}`, 200_000 + index, {
        broadcaster_user_id: "6003", user_id: `viewer-${index}`, user_login: `viewer_${index}`,
        user_name: `Viewer ${index}`, followed_at: new Date().toISOString()
      });
    }
    await instance.ingest("channel.follow", "2", "wave-test", 300_000, {
      broadcaster_user_id: "6003", user_id: "test-user", user_login: "test_user", user_name: "Test",
      followed_at: new Date().toISOString()
    }, { isTest: true });

    await expect(instance.eventByMessageIdForTest("wave-9")).resolves.toMatchObject({ status: "queued" });
    await expect(instance.eventByMessageIdForTest("wave-10")).resolves.toMatchObject({ status: "ignored" });
    await expect(instance.eventByMessageIdForTest("wave-test")).resolves.toMatchObject({ status: "queued", is_test: 1 });
    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: true, ignored: 1 });
  });

  it("rejects invalid ingest input", async () => {
    const instance = channel("ingest-invalid");
    expect(await instance.ingest("not-an-event", "1", "test-2", Date.now(), {})).toBe("invalid_input");
  });

  it("accepts only owned, current subscriptions and clears an owned authorization revocation", async () => {
    const instance = channel("6008");
    await (env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>
    }).touchUser("6008", "revoked_channel");
    await instance.activate("6008");
    await instance.setEventSubState({ ids: ["owned-follow"], observedIds: ["observed-follow"] });
    const condition = { broadcaster_user_id: "6008", moderator_user_id: "6008" };

    await expect(instance.hasEventSub("owned-follow", "channel.follow", "2", condition)).resolves.toBe(true);
    await expect(instance.hasEventSub("foreign-follow", "channel.follow", "2", condition)).resolves.toBe(false);
    await expect(instance.hasEventSub("owned-follow", "channel.follow", "2", {
      broadcaster_user_id: "6008", moderator_user_id: "9999"
    })).resolves.toBe(false);
    await expect(instance.hasEventSub("observed-follow", "channel.follow", "2", condition)).resolves.toBe(true);
    await expect(instance.onRevocation("channel.follow", "2", condition, "authorization_revoked", "owned-follow"))
      .resolves.toBe("handled");
    await expect(instance.getEventSubState()).resolves.toEqual({ ids: [], observedIds: ["observed-follow"] });
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "reauthorize" });
    await expect(instance.hasEventSub("owned-follow", "channel.follow", "2", condition)).resolves.toBe(false);
    await instance.onRevocation("channel.follow", "2", condition, "webhook_callback_verification_failed", "observed-follow");
    await expect(instance.getEventSubState()).resolves.toEqual({ ids: [] });
  });

  it("does not let an in-flight subscription reconcile restore an ID removed by revocation", async () => {
    const instance = channel("6014");
    await instance.activate("6014");
    const condition = { broadcaster_user_id: "6014", moderator_user_id: "6014" };
    await instance.setEventSubState({ ids: ["owned-follow"] });
    const reconcile = await instance.beginEventSubReconcile();
    if (!reconcile) throw new Error("expected_active_channel_reconcile");

    await instance.onRevocation("channel.follow", "2", condition, "webhook_callback_verification_failed", "owned-follow");
    await expect(instance.persistEventSubState(reconcile.generation, reconcile.state)).resolves.toBe(false);
    await expect(instance.getEventSubState()).resolves.toEqual({ ids: [] });
  });

  it("keeps the invalidation marker pending after a Directory failure and clears it on retry", async () => {
    let pending = true;
    const bump = vi.fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error("temporary_directory_failure"))
      .mockResolvedValueOnce(1);
    const clear = () => { pending = false; };

    await expect(retryEpochInvalidation(bump, clear)).resolves.toBe(false);
    expect(pending).toBe(true);
    await expect(retryEpochInvalidation(bump, clear)).resolves.toBe(true);
    expect(pending).toBe(false);
    expect(bump).toHaveBeenCalledTimes(2);
  });

  it("filters WebSocket owners after ninety seconds without an automatic pong", () => {
    const now = Date.now();
    expect(socketAutoResponseIsFresh(null, now)).toBe(true);
    expect(socketAutoResponseIsFresh(null, now, now - 90_001)).toBe(false);
    expect(socketAutoResponseIsFresh(new Date(now - 90_000), now)).toBe(true);
    expect(socketAutoResponseIsFresh(new Date(now - 90_001), now)).toBe(false);
  });

  it("schedules a bounded channel alarm after a recoverable EventSub revocation", async () => {
    const channelId = "6015";
    const stub = env.CHANNEL.getByName(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate(channelId);
    const condition = { broadcaster_user_id: channelId, moderator_user_id: channelId };
    await instance.setEventSubState({ ids: ["recoverable-follow"] });
    await expect(instance.onRevocation("channel.follow", "2", condition,
      "notification_failures_exceeded", "recoverable-follow")).resolves.toBe("handled");
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "retrying" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/oauth2/token")
      ? Response.json({ access_token: "fixture-app-token", expires_in: 3600 })
      : new Response(null, { status: 503 })));
    await instance.scheduleAlarmForTest(Date.now() + 5_001);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await expect(instance.getEventSubSyncStatus()).resolves.toMatchObject({ status: "retrying" });
  });

  it("caches app tokens and round-trips an encrypted OAuth token", async () => {
    const channelId = "6010";
    const instance = channel(channelId);
    await instance.activate(channelId);
    const appFetch = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/validate")
      ? Response.json({ client_id: "test-twitch-client-id", user_id: channelId, login: "channel",
        scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600 })
      : Response.json({ access_token: "cached-app", expires_in: 3600 }));
    vi.stubGlobal("fetch", appFetch);

    await expect(instance.getAppAccessToken()).resolves.toBe("cached-app");
    await expect(instance.getAppAccessToken()).resolves.toBe("cached-app");
    expect(appFetch).toHaveBeenCalledTimes(1);
    const applicationCache = channel("application-cache-test");
    await expect(applicationCache.getAppAccessToken()).resolves.toBe("cached-app");
    await expect(applicationCache.getAppAccessToken()).resolves.toBe("cached-app");
    expect(appFetch).toHaveBeenCalledTimes(2);

    await instance.storeUserToken(channelId, {
      accessToken: "encrypted-user-token", refreshToken: "encrypted-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: ["channel:read:redemptions"]
    });
    await expect(instance.getUserAccessToken()).resolves.toBe("encrypted-user-token");

    await instance.storeUserToken(channelId, {
      accessToken: "expired-user-token", refreshToken: "refresh-user-token",
      expiresAt: Date.now() - 1, scopes: ["channel:read:redemptions"]
    });
    const refreshFetch = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/validate")
      ? Response.json({ client_id: "test-twitch-client-id", user_id: channelId, login: "channel",
        scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600 })
      : Response.json({ access_token: "refreshed-user-token", refresh_token: "rotated-refresh-token", expires_in: 3600,
        scope: ["channel:read:redemptions"] }));
    vi.stubGlobal("fetch", refreshFetch);
    await expect(Promise.all([instance.getUserAccessToken(), instance.getUserAccessToken()]))
      .resolves.toEqual(["refreshed-user-token", "refreshed-user-token"]);
    expect(refreshFetch).toHaveBeenCalledTimes(2);
  });

  it("retries a Helix lookup once after Twitch rejects the cached app token", async () => {
    const instance = channel("application");
    const mutableEnv = workerEnv as unknown as { TWITCH_CLIENT_ID: string };
    const originalClientId = mutableEnv.TWITCH_CLIENT_ID;
    let issued = 0;
    const issuedClientIds: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/oauth2/token")) {
        issued += 1;
        issuedClientIds.push(new URLSearchParams(String(init.body)).get("client_id") ?? "");
        return Response.json({ access_token: `app-token-${issued}`, expires_in: 3600 });
      }
      if (new Headers(init.headers).get("Authorization") === "Bearer app-token-2") {
        return Response.json({ status: 401, message: "Unauthorized" }, { status: 401 });
      }
      return Response.json({ data: [{ id: "1234", login: "caster", display_name: "Caster" }] });
    });
    vi.stubGlobal("fetch", fetcher);

    try {
      mutableEnv.TWITCH_CLIENT_ID = "client-id-one";
      await expect(instance.getAppAccessToken()).resolves.toBe("app-token-1");
      mutableEnv.TWITCH_CLIENT_ID = "client-id-two";
      await expect(instance.getAppAccessToken()).resolves.toBe("app-token-2");
      await expect(instance.getUserByLogin("caster")).resolves.toMatchObject({ id: "1234" });
    } finally {
      mutableEnv.TWITCH_CLIENT_ID = originalClientId;
    }

    expect(issued).toBe(3);
    expect(issuedClientIds).toEqual(["client-id-one", "client-id-two", "client-id-two"]);
    expect(fetcher.mock.calls.filter(([input]) => String(input).includes("/helix/users?login=")).length).toBe(2);
  });

  it("does not rewrite the overlay media token when activation keeps the same link", async () => {
    const channelId = "6017";
    const instance = channel(channelId);
    await instance.activate(channelId);
    const writes = await instance.overlayMediaTokenWritesForTest();

    await instance.activate(channelId);

    await expect(instance.overlayMediaTokenWritesForTest()).resolves.toBe(writes);
  });

  it("keeps an active channel active while replacement-token validation is temporarily unavailable", async () => {
    const channelId = "6019";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "replacement-access-token", refreshToken: "replacement-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));

    await expect(instance.activate(channelId)).resolves.toBe(false);
    await expect(instance.checkLink(channelId, "o", 0)).resolves.toBe(true);
  });

  it("does not invalidate a replacement token when an older token validation returns revoked", async () => {
    const channelId = "6020";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "old-access-token", refreshToken: "old-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    let validations = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).endsWith("/validate")) throw new Error("unexpected_token_refresh");
      validations += 1;
      if (validations === 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        return new Response(null, { status: 401 });
      }
      return Response.json({ client_id: workerEnv.TWITCH_CLIENT_ID, user_id: channelId, login: "channel",
        scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600 });
    });
    vi.stubGlobal("fetch", fetcher);

    const oldValidation = instance.getUserAccessToken();
    await vi.waitFor(() => expect(validations).toBe(1));
    await instance.storeUserToken(channelId, {
      accessToken: "new-access-token", refreshToken: "new-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    await expect(oldValidation).resolves.toBe("new-access-token");

    await expect(instance.getUserAccessToken()).resolves.toBe("new-access-token");
    expect(validations).toBe(2);
  });

  it("does not pair an old bearer token with a newer stored token generation", async () => {
    const channelId = "6025";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "old-access-token", refreshToken: "old-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    await instance.storeUserToken(channelId, {
      accessToken: "replacement-access-token", refreshToken: "replacement-refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    const fetcher = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetcher);

    await expect(instance.validateStoredUserTokenForTest("old-access-token", 1)).resolves.toBeUndefined();

    expect(fetcher).not.toHaveBeenCalled();
    await expect(instance.checkLink(channelId, "o", 0)).resolves.toBe(true);
  });

  it("does not reconcile EventSub subscriptions for an inactive or suspended channel", async () => {
    const instance = channel("eventsub-inactive");

    await expect(instance.beginEventSubReconcile()).resolves.toBeNull();
    await instance.activate("6021");
    const reconciliation = await instance.beginEventSubReconcile();
    if (!reconciliation) throw new Error("expected_active_channel_reconcile");
    await instance.setSuspended(true);
    await expect(instance.beginEventSubReconcile()).resolves.toBeNull();
    await expect(instance.persistEventSubState(reconciliation.generation, reconciliation.state)).resolves.toBe(false);
  });

  it("retains signing-secret fingerprints for subscriptions that were not revoked", async () => {
    const channelId = "6026";
    const instance = channel(channelId);
    await instance.activate(channelId);
    await instance.setEventSubState({
      ids: ["owned-follow", "owned-raid"],
      secretVersions: { "owned-follow": "a".repeat(64), "owned-raid": "b".repeat(64) }
    });

    await instance.onRevocation("channel.follow", "2", {
      broadcaster_user_id: channelId, moderator_user_id: channelId
    }, "webhook_callback_verification_failed", "owned-follow");

    await expect(instance.getEventSubState()).resolves.toEqual({
      ids: ["owned-raid"], secretVersions: { "owned-raid": "b".repeat(64) }
    });
  });

  it("clears an overdue subscription retry when the broadcaster token is revoked", async () => {
    const channelId = "6027";
    const stub = env.CHANNEL.getByName(channelId);
    const instance = stub as unknown as ChannelTestStub;
    await (env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>
    }).touchUser(channelId, "retry_revoked_token");
    await instance.activate(channelId);
    await instance.setEventSubState({ ids: ["recoverable-retry"] });
    await instance.onRevocation("channel.follow", "2", {
      broadcaster_user_id: channelId, moderator_user_id: channelId
    }, "notification_failures_exceeded", "recoverable-retry");
    await instance.storeUserToken(channelId, {
      accessToken: "revoked-retry-token", refreshToken: "revoked-retry-refresh",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));

    await expect(instance.validateCurrentUserTokenForTest()).resolves.toBe("twitch_token_revoked");

    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeGreaterThan(Date.now() + 60_000);
  });

  it("schedules token validation from the last successful validation time", async () => {
    const channelId = "6022";
    const stub = env.CHANNEL.getByName(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const now = Date.now();
    await instance.activate(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "hourly-check-token", refreshToken: "hourly-check-refresh",
      expiresAt: now + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    await instance.setUserValidatedAtForTest(now - 60 * 60_000 + 10_000);
    await instance.scheduleAlarmForTest(now + 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeLessThan(now + 20_000);
  });

  it("rejects EventSub ingest and links when broadcaster token validation fails at activation", async () => {
    const channelId = "6018";
    await (env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(userId: string, login: string): Promise<unknown>
    }).touchUser(channelId, "invalid_channel_token");
    const instance = channel(channelId);
    await instance.storeUserToken(channelId, {
      accessToken: "revoked-access-token", refreshToken: "refresh-token",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES]
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));

    await expect(instance.activate(channelId)).resolves.toBe(false);
    await expect(instance.checkLink(channelId, "o", 0)).resolves.toBe(false);
    await expect(instance.ingest("channel.follow", "2", "inactive-channel-event", Date.now(), {
      broadcaster_user_id: channelId, user_id: "fixture-viewer"
    }, { eventSub: { subscriptionId: "stored-follow", condition: {
      broadcaster_user_id: channelId, moderator_user_id: channelId
    } } })).resolves.toBe("unsubscribed");
  });

  it("tracks stream sessions without seeding stream events as alerts", async () => {
    const instance = channel("6011");
    await instance.activate("6011");
    const onlineAt = Date.parse("2026-11-28T10:00:00.000Z");
    await expect(instance.ingest("stream.online", "1", "stream-online", onlineAt, {
      broadcaster_user_id: "6011", id: "stream-session", started_at: new Date(onlineAt).toISOString()
    })).resolves.toBe("accepted");
    const live = await instance.streamSnapshotForTest();
    await instance.ingest("stream.offline", "1", "stale-stream-offline", onlineAt - 1, {
      broadcaster_user_id: "6011", broadcaster_user_login: "channel", broadcaster_user_name: "Channel"
    });
    await expect(instance.streamSnapshotForTest()).resolves.toMatchObject({ live: true, session_id: live.session_id });
    await instance.ingest("channel.follow", "2", "session-test-follow", 123_457, {
      broadcaster_user_id: "6011", user_id: "test-viewer", user_login: "test_viewer", user_name: "Test"
    }, { isTest: true });
    await instance.ingest("channel.follow", "2", "session-live-follow", 123_458, {
      broadcaster_user_id: "6011", user_id: "live-viewer", user_login: "live_viewer", user_name: "Live"
    });
    expect(live.session_id).not.toBeNull();
    await expect(instance.statsForTest()).resolves.toEqual([
      { session_id: live.session_id, event_type: "channel.follow", n: 1, amount: 1 }
    ]);
    const online = await instance.eventByMessageIdForTest("stream-online");
    await instance.ingest("stream.offline", "1", "stream-offline", onlineAt + 1_000, {
      broadcaster_user_id: "6011", broadcaster_user_login: "channel", broadcaster_user_name: "Channel"
    });
    const offline = await instance.eventByMessageIdForTest("stream-offline");
    const snapshot = await instance.streamSnapshotForTest();
    const schema = await instance.inspectSchema();

    expect(online).toMatchObject({ status: "done", occurred_at: onlineAt, rule_id: null, plan: null });
    expect(offline).toMatchObject({ status: "done", occurred_at: onlineAt + 1_000, rule_id: null, plan: null });
    expect(await instance.eventByMessageIdForTest("stale-stream-offline")).toMatchObject({ status: "done" });
    expect(snapshot.live).toBe(false);
    expect(snapshot.session_id).toBe(null);
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.sessions[0]).toMatchObject({ started_at: onlineAt });
    expect(snapshot.sessions[0]?.ended_at).not.toBeNull();
    expect(schema.fallbackCounts).not.toHaveProperty("stream.online");
    expect(schema.fallbackCounts).not.toHaveProperty("stream.offline");
  });

  it("rejects a delayed online transition after a newer offline transition", async () => {
    const instance = channel("stream-ordering");
    await instance.activate("6023");
    const base = Date.parse("2026-11-28T10:00:00.000Z");

    await instance.ingest("stream.online", "1", "ordered-online", base, {
      broadcaster_user_id: "6023", id: "stream-session", started_at: new Date(base).toISOString()
    });
    await instance.ingest("stream.offline", "1", "ordered-offline", base + 2_000, {
      broadcaster_user_id: "6023"
    });
    await instance.ingest("stream.online", "1", "delayed-online", base + 1_000, {
      broadcaster_user_id: "6023", id: "old-session", started_at: new Date(base + 1_000).toISOString()
    });

    const snapshot = await instance.streamSnapshotForTest();
    expect(snapshot.live).toBe(false);
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.transition_at).toBe(base + 2_000);
  });

  it("starts a newer broadcast before rejecting its delayed prior offline transition", async () => {
    const instance = channel("stream-new-online");
    await instance.activate("6028");
    const base = Date.parse("2026-11-28T10:00:00.000Z");
    await instance.ingest("stream.online", "1", "first-broadcast-online", base + 1_000, {
      broadcaster_user_id: "6028", id: "first-broadcast", started_at: new Date(base).toISOString()
    });
    await instance.ingest("stream.online", "1", "second-broadcast-online", base + 3_000, {
      broadcaster_user_id: "6028", id: "second-broadcast", started_at: new Date(base + 2_000).toISOString()
    });
    await instance.ingest("stream.offline", "1", "delayed-first-broadcast-offline", base + 2_000, {
      broadcaster_user_id: "6028"
    });

    const snapshot = await instance.streamSnapshotForTest();
    expect(snapshot.live).toBe(true);
    expect(snapshot.sessions).toHaveLength(2);
    expect(snapshot.session_id).toBe(snapshot.sessions[1]?.id);
    expect(snapshot.sessions[0]).toMatchObject({ started_at: base, ended_at: base + 2_000 });
    expect(snapshot.sessions[1]).toMatchObject({ started_at: base + 2_000, ended_at: null });
    expect(snapshot.transition_at).toBe(base + 3_000);
  });

  it("keeps follow-wave below time stable across more follows and emits one summary at its alarm", async () => {
    const instance = channel("6012");
    await instance.activate("6012");
    const now = Date.now();
    const belowSince = now - 6_000;
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [now - 7_000, now - 8_000, now - 15_000, now - 16_000],
      wave: { active: true, ignored: 2, started_at: now - 20_000, below_since: belowSince }
    });
    await instance.ingest("channel.follow", "2", "below-wave-follow", 123_459, {
      broadcaster_user_id: "6012", user_id: "wave-viewer", user_login: "wave_viewer", user_name: "Wave"
    });
    await expect(instance.followWaveForTest()).resolves.toMatchObject({ below_since: belowSince, ignored: 3 });

    const endedAt = Date.now() - 20_000;
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [],
      wave: { active: true, ignored: 2, started_at: 77, below_since: endedAt }
    });
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(env.CHANNEL.getByName("6012"))).toBe(true);
    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: false, ignored: 0 });
    await expect(instance.eventByMessageIdForTest("wave-77")).resolves.toMatchObject({ status: "queued" });
  });

  it("sets below_since from the previous threshold-th follow when it is null", async () => {
    const instance = channel("6013");
    await instance.activate("6013");
    const now = Date.now();
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [now - 2_000, now - 5_000, now - 12_000, now - 19_000],
      wave: { active: true, ignored: 1, started_at: now - 25_000, below_since: null }
    });

    await instance.ingest("channel.follow", "2", "below-wave-first-follow", now, {
      broadcaster_user_id: "6013", user_id: "wave-new", user_login: "wave_new", user_name: "Wave"
    });

    await expect(instance.followWaveForTest()).resolves.toMatchObject({
      active: true, ignored: 2, below_since: now - 9_000
    });
  });

  it("finishes an overdue follow wave before processing a later follow", async () => {
    const instance = channel("6016");
    await instance.activate("6016");
    const now = Date.now();
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [],
      wave: { active: true, ignored: 3, started_at: 888, below_since: now - 20_000 }
    });

    await instance.ingest("channel.follow", "2", "after-wave-deadline", now, {
      broadcaster_user_id: "6016", user_id: "new-viewer", user_login: "new_viewer", user_name: "New Viewer"
    });

    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: false, ignored: 0 });
    await expect(instance.eventByMessageIdForTest("wave-888")).resolves.toMatchObject({ status: "queued" });
    await expect(instance.eventByMessageIdForTest("after-wave-deadline")).resolves.toMatchObject({ status: "queued" });
  });

  it("returns duplicate follows before finalizing an overdue wave", async () => {
    const instance = channel("6017");
    await instance.activate("6017");
    const now = Date.now();
    const event = {
      broadcaster_user_id: "6017", user_id: "duplicate-viewer", user_login: "duplicate_viewer", user_name: "Duplicate"
    };
    await instance.ingest("channel.follow", "2", "duplicate-wave-follow", now, event, { isTest: true });
    await instance.setFollowWaveFixtureForTest({
      threshold: 4,
      windowS: 10,
      recentAt: [],
      wave: { active: true, ignored: 2, started_at: 999, below_since: now - 20_000 }
    });

    await expect(instance.ingest("channel.follow", "2", "duplicate-wave-follow", now, event)).resolves.toBe("duplicate");

    await expect(instance.followWaveForTest()).resolves.toMatchObject({ active: true, ignored: 2 });
    await expect(instance.eventByMessageIdForTest("wave-999")).resolves.toBeNull();
  });

  it("applies read-only blocklist filtering to test fixtures and preserves neutral metadata", async () => {
    const instance = channel("6015");
    await instance.activate("6015");
    await instance.setBlockTermsForTest(["blocked viewer"]);

    await instance.ingest("channel.raid", "1", "blocked-test-raid", Date.now(), {
      to_broadcaster_user_id: "6015", from_broadcaster_user_id: "blocked-viewer-id", from_broadcaster_user_login: "blocked",
      from_broadcaster_user_name: "Blocked Viewer", viewers: 12
    }, { isTest: true });

    const row = await instance.eventByMessageIdForTest("blocked-test-raid");
    expect(row).toMatchObject({ blocked: 1, is_test: 1, status: "queued" });
    expect(JSON.parse(String(row?.plan))).toMatchObject({ ctx: { blocked: true } });
  });

  it("creates every final table and index", async () => {
    const snapshot = await channel("schema").inspectSchema();

    expect(snapshot.tables).toEqual([
      "alert", "cooldown", "counter", "event", "kv", "list_member", "media", "raider", "recent", "rule",
      "seen_id", "session", "stat", "sub_merge", "sub_seen", "user_cache", "user_list"
    ]);
    expect(snapshot.indexes).toEqual([
      "event_fx", "event_one_holder", "event_queue", "event_recent", "list_member_list", "recent_type_at",
      "rule_one_fallback", "rule_type_pos"
    ]);
    expect(snapshot.indexDefinitions.event_one_holder).toContain("WHERE deadline_at IS NOT NULL");
  });

  it("matches the spec columns for event and rule", async () => {
    const snapshot = await channel("schema-columns").inspectSchema();

    expect(snapshot.eventColumns).toEqual([
      "seq", "message_id", "event_type", "event_version", "topfi_id", "user_id", "user_login", "user_name",
      "received_at", "occurred_at", "status", "phase", "rule_id", "choice_index", "blocked", "is_test", "opts",
      "priority", "delivery_id", "owner_gen", "started_seen", "deadline_at", "attempts", "next_try_at", "fx_pending",
      "fx_due_at", "payload", "plan", "render"
    ]);
    expect(snapshot.ruleColumns).toEqual([
      "id", "event_type", "position", "enabled", "name", "conditions", "text_override", "cooldown_s", "cooldown_scope",
      "priority", "is_fallback", "always_actions", "choices", "needs_remote", "tts_user_text", "updated_at"
    ]);
  });

  it("runs numbered migrations twice and applies a simulated v4 column once", async () => {
    const instance = channel("migration-twice");
    await instance.runMigrationsForTest();
    await instance.runMigrationsForTest();
    expect((await instance.inspectSchema()).schemaVersion).toBe("3");

    let version = 3;
    let columnAdds = 0;
    const columns = new Set(["seq"]);
    const futureStep = {
      version: 4,
      statements: ["ALTER TABLE event ADD COLUMN retry_metadata TEXT"]
    };
    const applyStep = (): void => {
      if (columns.has("retry_metadata")) throw new Error("duplicate_column");
      columnAdds += 1;
      columns.add("retry_metadata");
    };
    version = runVersionedMigrations(version, [futureStep], applyStep);
    version = runVersionedMigrations(version, [futureStep], applyStep);

    expect(version).toBe(4);
    expect(columnAdds).toBe(1);
    expect([...columns]).toEqual(["seq", "retry_metadata"]);
  });

  it("seeds once with one Sonst rule per event type and starter alerts", async () => {
    const instance = channel("seed");
    await instance.ensureSeeded();
    await instance.ensureSeeded();
    const snapshot = await instance.inspectSchema();

    expect(snapshot.schemaVersion).toBe("3");
    expect(snapshot.fallbackCounts).toEqual(Object.fromEntries(EVENT_TYPES
      .filter((type) => type !== "stream.online" && type !== "stream.offline")
      .map((type) => [type, 1])));
    expect(snapshot.alertNames).toEqual(expect.arrayContaining(["Standard", "Raid", "Follow-Welle"]));
  });

  it("seeds non-overlapping text rectangles and an audible sound duration", async () => {
    const seeded = await channel("seed-geometry").inspectSchema();

    for (const alert of seeded.seededAlerts) {
      const layers = JSON.parse(alert.doc) as { layers: Array<{ type: string; id: string; x: number; y: number; w: number; h: number }> };
      const text = layers.layers.filter((layer) => layer.type === "text");
      for (let left = 0; left < text.length; left += 1) {
        for (let right = left + 1; right < text.length; right += 1) {
          const a = text[left]!;
          const b = text[right]!;
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlap, `${alert.name}: ${a.id} overlaps ${b.id}`).toBe(false);
        }
      }
    }
    expect(seeded.soundMetadata).toEqual({ mime: "audio/mpeg", duration_ms: 600 });
  });

  it("rejects a second stage holder through the unique index", async () => {
    const instance = channel("holder");
    const first = await instance.insertFixtureEvents({ count: 1, status: "playing", deadlineAt: 50_000 });
    expect(first.rejected).toBe(false);

    const second = await instance.insertFixtureEvents({ count: 1, status: "delegating", deadlineAt: 60_000 });
    expect(second.rejected).toBe(true);
    expect(await instance.getStageHolder()).toMatchObject({ deadline_at: 50_000 });
  });

  it("trims old completed rows while preserving queued and held rows", async () => {
    const instance = channel("trim");
    const queuedSeq = (await instance.insertFixtureEvents({ count: 1, status: "queued" })).seqs[0]!;
    const pendingEvalSeq = (await instance.insertFixtureEvents({ count: 1, status: "pending_eval" })).seqs[0]!;
    const delegatingSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegating" })).seqs[0]!;
    const retrySeq = (await instance.insertFixtureEvents({ count: 1, status: "done", nextTryAt: 90_000 })).seqs[0]!;
    const fxSeq = (await instance.insertFixtureEvents({ count: 1, status: "done", fxPending: true, fxDueAt: 90_000 })).seqs[0]!;
    const holderSeq = (await instance.insertFixtureEvents({ count: 1, status: "delegating", deadlineAt: 80_000 })).seqs[0]!;
    await instance.insertFixtureEvents({ count: 505, status: "done" });

    const removed = await instance.trim(100_000);
    const snapshot = await instance.inspectSchema();
    const holder = await instance.getStageHolder();

    expect(removed).toBe(5);
    expect(snapshot.tables).toContain("event");
    expect(holder).toMatchObject({ seq: holderSeq, deadline_at: 80_000 });
    expect(await instance.eventStatuses([queuedSeq, pendingEvalSeq, delegatingSeq, retrySeq, fxSeq, holderSeq])).toEqual([
      `${queuedSeq}:queued`, `${pendingEvalSeq}:pending_eval`, `${delegatingSeq}:delegating`, `${retrySeq}:done`,
      `${fxSeq}:done`, `${holderSeq}:delegating`
    ]);
    expect((await instance.insertFixtureEvents({ count: 0, status: "done" })).seqs).toEqual([]);
    expect(queuedSeq).toBeGreaterThan(0);
  });
});

describe("computeNextAlarm", () => {
  const noWork: AlarmWork = { cleanupAt: 10_000 };

  it("schedules cleanup when the queue is empty", () => {
    expect(computeNextAlarm(1_000, noWork)).toBe(10_000);
  });

  it("keeps the stage holder deadline as the next wake", () => {
    expect(computeNextAlarm(1_000, { ...noWork, holderDeadline: 5_000 })).toBe(5_000);
  });

  it("waits for expiry when queued work has no owner socket", () => {
    expect(computeNextAlarm(1_000, {
      cleanupAt: 500_000,
      queued: { oldestReceivedAt: 500, deliverable: false }
    })).toBe(120_500);
  });

  it("runs due retries now without creating a future polling loop", () => {
    expect(computeNextAlarm(2_000, { ...noWork, retryAt: 1_500 })).toBe(2_000);
  });
});

describe("ChannelObject alarm", () => {
  it("does not hot-loop an undeliverable queued alert", async () => {
    const stub = env.CHANNEL.getByName("6004");
    const instance = stub as unknown as ChannelTestStub;
    await instance.activate("6004");
    await instance.ingest("channel.raid", "1", "queued-without-overlay", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: "6004", viewers: 5
    });
    await instance.scheduleAlarmForTest(Date.now() + 1_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm).not.toBeNull();
    expect(nextAlarm!).toBeGreaterThan(Date.now() + 60_000);
  });

  it("advances expired queue and holder rows without leaving a due alarm loop", async () => {
    const stub = env.CHANNEL.getByName("alarm-expiry");
    const instance = stub as unknown as ChannelTestStub;
    const now = Date.now();
    const expiredQueue = await instance.insertFixtureEvents({
      count: 1, status: "queued", receivedAt: now - 120_001
    });
    const expiredHolder = await instance.insertFixtureEvents({
      count: 1, status: "playing", phase: "sent", deadlineAt: now - 1, startedSeen: false
    });
    const pendingRetry = await instance.insertFixtureEvents({
      count: 1, status: "delegating", phase: "retry", nextTryAt: now - 1
    });
    const seqs = [...expiredQueue.seqs, ...expiredHolder.seqs, ...pendingRetry.seqs];
    await instance.scheduleAlarmForTest(now + 60_000);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await instance.eventStatuses(seqs)).toEqual([
      `${seqs[0]}:expired`, `${seqs[1]}:expired`, `${seqs[2]}:delegating`
    ]);
    const nextAlarm = await instance.getAlarmForTest();
    expect(nextAlarm === null || nextAlarm > now).toBe(true);
  });

  it("uses the holder deadline state transitions", async () => {
    const cases = [
      { name: "started", status: "playing", phase: "sent", startedSeen: true, expected: "failed" },
      { name: "retry", status: "delegating", phase: "retry", startedSeen: false, expected: "failed" },
      { name: "delegated", status: "delegated", phase: "delegated", startedSeen: false, expected: "delegated" }
    ];
    for (const fixture of cases) {
      const stub = env.CHANNEL.getByName(`alarm-${fixture.name}`);
      const instance = stub as unknown as ChannelTestStub;
      const now = Date.now();
      const result = await instance.insertFixtureEvents({
        count: 1, status: fixture.status, phase: fixture.phase, startedSeen: fixture.startedSeen, deadlineAt: now - 1
      });
      await instance.scheduleAlarmForTest(now + 60_000);

      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await instance.eventStatuses(result.seqs)).toEqual([`${result.seqs[0]}:${fixture.expected}`]);
      expect(await instance.getStageHolder()).toBe(null);
    }
  });
});

describe("ChannelObject WebSocket roles", () => {
  it("persists owner and delivery before playback, then accepts matching started and done acknowledgements", async () => {
    const channelId = "6005";
    const stub = env.CHANNEL.getByName(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const socket = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const messages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.ingest("channel.raid", "1", "playback-raid", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true });
    await vi.waitFor(async () => expect(messages.some((message) => message.t === "alert"),
      JSON.stringify(await instance.eventByMessageIdForTest("playback-raid"))).toBe(true), { timeout: 10_000 });
    const alert = messages.find((message) => message.t === "alert")!;
    expect(await instance.eventByMessageIdForTest("playback-raid")).toMatchObject({
      status: "playing", phase: "sent", delivery_id: alert.delivery_id
    });
    expect(alert.scene).toMatchObject({ canvas: { w: 1920, h: 1080 }, state: "normal" });
    socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest("playback-raid"))?.started_seen).toBe(1));
    const originalOwnerAt = await instance.ownerHelloAtForTest("overlay");
    const originalOwnerGen = Number((await instance.eventByMessageIdForTest("playback-raid"))?.owner_gen);
    const replacement = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    replacement.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(originalOwnerAt ?? 0));
    replacement.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    await vi.waitFor(async () => expect(Number((await instance.eventByMessageIdForTest("playback-raid"))?.owner_gen))
      .toBeGreaterThan(originalOwnerGen));
    socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest("playback-raid"))?.status).toBe("done"));
    replacement.close();
  });

  it("stops the previous owner before requeueing an unacknowledged delivery", async () => {
    const channelId = "6006";
    const stub = env.CHANNEL.getByName(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const first = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const firstMessages: Array<Record<string, unknown>> = [];
    first.addEventListener("message", (message) => { firstMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    first.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.ingest("channel.raid", "1", "reload-raid", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true });
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(async () => expect(firstMessages.some((message) => message.t === "alert"),
      JSON.stringify(await instance.eventByMessageIdForTest("reload-raid"))).toBe(true));
    const firstHelloAt = await instance.ownerHelloAtForTest("overlay");
    const second = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const secondMessages: Array<Record<string, unknown>> = [];
    second.addEventListener("message", (message) => { secondMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    second.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(firstHelloAt ?? 0));
    await vi.waitFor(() => expect(firstMessages.some((message) => message.t === "stop" &&
      message.delivery_id === firstMessages.find((item) => item.t === "alert")?.delivery_id)).toBe(true));
    expect((await instance.eventByMessageIdForTest("reload-raid"))?.attempts).toBe(0);
    first.send(JSON.stringify({ t: "done", id: firstMessages.find((item) => item.t === "alert")?.id,
      delivery_id: firstMessages.find((item) => item.t === "alert")?.delivery_id, reason: "stopped" }));
    await vi.waitFor(async () => expect((await instance.eventByMessageIdForTest("reload-raid"))?.attempts).toBe(1));
    await vi.waitFor(async () => expect(secondMessages.some((message) => message.t === "alert"),
      JSON.stringify(await instance.eventByMessageIdForTest("reload-raid"))).toBe(true), { timeout: 10_000 });
    const secondAlert = secondMessages.find((message) => message.t === "alert")!;

    expect((await instance.eventByMessageIdForTest("reload-raid"))?.attempts).toBe(1);
    expect(secondAlert.delivery_id).not.toBe(firstMessages.find((message) => message.t === "alert")?.delivery_id);
  });

  it("requeues an unacknowledged delivery when its owner disconnects and applies the single retry limit", async () => {
    const channelId = "6024";
    const stub = env.CHANNEL.getByName(channelId);
    const instance = stub as unknown as ChannelTestStub;
    const first = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const firstMessages: Array<Record<string, unknown>> = [];
    first.addEventListener("message", (message) => { firstMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    first.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));
    await instance.ingest("channel.raid", "1", "disconnect-raid", Date.now(), {
      from_broadcaster_user_id: "raider", from_broadcaster_user_login: "raider",
      from_broadcaster_user_name: "Raider", to_broadcaster_user_id: channelId, viewers: 5
    }, { isTest: true });
    await instance.scheduleAlarmForTest(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await vi.waitFor(() => expect(firstMessages.some((message) => message.t === "alert")).toBe(true));
    const firstAlert = firstMessages.find((message) => message.t === "alert")!;
    first.close();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("disconnect-raid"))
      .toMatchObject({ status: "queued", attempts: 1, phase: null }));

    const second = await openSocket(stub as unknown as Parameters<typeof openSocket>[0], channelId, "overlay");
    const secondMessages: Array<Record<string, unknown>> = [];
    second.addEventListener("message", (message) => { secondMessages.push(JSON.parse(String(message.data)) as Record<string, unknown>); });
    second.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(() => expect(secondMessages.some((message) => message.t === "alert")).toBe(true), { timeout: 10_000 });
    const secondAlert = secondMessages.find((message) => message.t === "alert")!;
    expect(secondAlert.delivery_id).not.toBe(firstAlert.delivery_id);

    second.close();
    await vi.waitFor(async () => expect(await instance.eventByMessageIdForTest("disconnect-raid"))
      .toMatchObject({ status: "failed", attempts: 1, phase: null }));
  });

  it("requires a valid role-specific hello before overlay or stage ownership", async () => {
    const stub = env.CHANNEL.getByName("40001") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      ownerHelloAtForTest(role: "overlay" | "stage" | "goal"): Promise<number | null>;
    };
    const overlay = await openSocket(stub, "40001", "overlay");
    const stage = await openSocket(stub, "40001", "stage");

    expect(await stub.ownerHelloAtForTest("overlay")).toBe(null);
    expect(await stub.ownerHelloAtForTest("stage")).toBe(null);
    stage.send(JSON.stringify({ t: "hello", v: 1, w: 1920 }));
    await vi.waitFor(() => expect(stage.readyState).toBe(WebSocket.CLOSED));
    expect(await stub.ownerHelloAtForTest("stage")).toBe(null);

    const validStage = await openSocket(stub, "40001", "stage");
    validStage.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => {
      expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(0);
      expect(await stub.ownerHelloAtForTest("stage")).toBeGreaterThan(0);
    });
  });

  it("closes an overlay socket when it sends a stage-only message", async () => {
    const stub = env.CHANNEL.getByName("40002") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      ownerHelloAtForTest(role: "overlay" | "stage" | "goal"): Promise<number | null>;
    };
    const overlay = await openSocket(stub, "40002", "overlay");
    overlay.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await stub.ownerHelloAtForTest("overlay")).toBeGreaterThan(0));

    overlay.send(JSON.stringify({ t: "topfi_msg", type: "ready" }));
    await vi.waitFor(() => expect(overlay.readyState).toBe(WebSocket.CLOSED));
  });

  it("recomputes the alarm when a non-owner socket closes", async () => {
    const stub = env.CHANNEL.getByName("40003") as unknown as {
      fetch(request: Request): Promise<Response>;
      activate(channelId: string): Promise<void>;
      deleteAlarmForTest(): Promise<void>;
      getAlarmForTest(): Promise<number | null>;
      insertFixtureEvents(input: { count: number; status: string; receivedAt: number }): Promise<unknown>;
    };
    const now = Date.now();
    await stub.insertFixtureEvents({ count: 1, status: "queued", receivedAt: now });
    await stub.deleteAlarmForTest();
    const socket = await openSocket(stub, "40003", "overlay");
    socket.close();

    await vi.waitFor(async () => {
      const nextAlarm = await stub.getAlarmForTest();
      expect(nextAlarm).not.toBe(null);
      expect(nextAlarm!).toBeGreaterThan(now);
    });
  });
});

async function openSocket(
  stub: { fetch(request: Request): Promise<Response>; activate(channelId: string): Promise<void> },
  channelId: string,
  role: "overlay" | "stage",
): Promise<WebSocket> {
  await stub.activate(channelId);
  const code = role === "overlay" ? "o" : "s";
  const token = await signLink(workerEnv.LINK_KEY!, channelId, code, 0);
  const response = await stub.fetch(new Request(`https://alertwerk.test/ws?r=${role}`, {
    headers: {
      upgrade: "websocket",
      "sec-websocket-protocol": `alertwerk.v1, tok.${token}`
    }
  }));
  expect(response.status).toBe(101);
  const socket = (response as Response & { webSocket: WebSocket }).webSocket;
  socket.accept();
  return socket;
}
