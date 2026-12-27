import { env, evictDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runInDurableObject } from "cloudflare:test-internal";
import { describe, expect, it } from "vitest";

interface DirectoryRpc {
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  identityTokenForValidation(userId: string): Promise<{ accessToken: string; validatedAt: number; generation: number } | null>;
  markIdentityTokenValidated(userId: string, generation: number, validatedAt?: number): Promise<boolean>;
  invalidateIdentityToken(userId: string, generation: number): Promise<number>;
  bumpEpochOnce(userId: string, operationId: string): Promise<number>;
  sessionIsCurrent(userId: string, epoch: number): Promise<boolean>;
  authorize(userId: string, epoch: number, channelId: string): Promise<"owner" | "manager" | "admin" | null>;
  channelsFor(userId: string, epoch: number): Promise<Array<{
    channelId: string; login: string; displayName: string; status: string; role: "owner" | "manager" | "admin"
  }>>;
  addChannel(input: {
    broadcasterId: string; login: string; displayName: string; createdBy: string; createdAt?: number;
    profileImageUrl?: string | null
  }): Promise<{ ok: boolean; error?: string }>;
  claimProfileImageLookup(now?: number): Promise<string[]>;
  setProfileImages(entries: Array<{ channelId: string; url: string | null }>): Promise<void>;
  setStatus(channelId: string, status: "invited" | "active" | "suspended", resuming?: boolean):
    Promise<{ ok: boolean; error?: string }>;
  addMember(channelId: string, userId: string, login: string, role: "owner" | "manager", addedBy: string,
    addedAt?: number): Promise<boolean>;
  removeMember(channelId: string, userId: string): Promise<string | null>;
  bumpEpoch(userId: string, expectedEpoch?: number): Promise<number>;
  isOwner(userId: string, epoch: number, channelId: string): Promise<boolean>;
  claimChatSlot(channelId: string): Promise<boolean>;
  releaseChatSlot(channelId: string): Promise<boolean>;
  syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
  chatSlotEnabled(channelId: string): Promise<boolean>;
  reserveChatSlot(channelId: string, reservationId: string, now?: number): Promise<boolean>;
  commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
  cancelChatSlotReservation(channelId: string, reservationId: string): Promise<boolean>;
  consumeOAuthState(state: string, expiresAt: number, now?: number): Promise<boolean>;
  allChannels(): Promise<Array<{ channelId: string; status: string; profileImageUrl?: string | null }>>;
  schemaVersionForTest(): Promise<number>;
  prepareSchema7ForTest(): Promise<void>;
}

let nextDirectoryName = 0;

function directory(): DirectoryRpc {
  return env.DIRECTORY.getByName(`directory-test-${nextDirectoryName++}`) as unknown as DirectoryRpc;
}

describe("DirectoryObject", () => {
  it("starts on schema 7 without migrating or rewriting the version", async () => {
    const name = `directory-test-${nextDirectoryName++}`;
    const stub = env.DIRECTORY.getByName(name);
    const store = stub as unknown as DirectoryRpc;
    await store.addChannel({ broadcasterId: "3301", login: "fallback", displayName: "Fallback", createdBy: "9001", createdAt: 1 });
    await store.prepareSchema7ForTest();
    await evictDurableObject(stub);
    expect(await store.schemaVersionForTest()).toBe(7);
    expect(await store.setStatus("3301", "active")).toEqual({ ok: true });
    expect((await store.allChannels()).find((row) => row.channelId === "3301")?.status).toBe("active");
    expect(await store.schemaVersionForTest()).toBe(7);
  });

  it("migrates a stored schema 6 to 7 and adds the empty profile image column", async () => {
    const stub = env.DIRECTORY.getByName(`directory-test-${nextDirectoryName++}`);
    const store = stub as unknown as DirectoryRpc;
    await store.addChannel({ broadcasterId: "3401", login: "before", displayName: "Before", createdBy: "9001", createdAt: 1 });
    await runInDurableObject(stub, (_object: unknown, state: DurableObjectState) => {
      state.storage.sql.exec("ALTER TABLE channel DROP COLUMN profile_image_url");
      state.storage.sql.exec("UPDATE directory_meta SET value = '6' WHERE key = 'schema_version'");
    });
    await evictDurableObject(stub);

    expect(await store.schemaVersionForTest()).toBe(7);
    expect(await store.claimProfileImageLookup(0)).toEqual(["3401"]);
    expect(await store.allChannels()).toMatchObject([{ channelId: "3401", profileImageUrl: null }]);
  });

  it("stores only Twitch CDN pictures and looks missing ones up once per back-off window", async () => {
    const store = directory();
    const good = "https://static-cdn.jtvnw.net/jtv_user_pictures/fixture-300x300.png";
    await store.addChannel({ broadcasterId: "3411", login: "with_image", displayName: "With", createdBy: "9001",
      profileImageUrl: good });
    await store.addChannel({ broadcasterId: "3412", login: "foreign_image", displayName: "Foreign", createdBy: "9001",
      profileImageUrl: "https://example.com/avatar.png" });
    await store.addChannel({ broadcasterId: "3413", login: "no_image", displayName: "None", createdBy: "9001",
      profileImageUrl: null });
    await store.addChannel({ broadcasterId: "3414", login: "unknown", displayName: "Unknown", createdBy: "9001" });
    const byId = async () => Object.fromEntries((await store.allChannels()).map((row) => [row.channelId, row.profileImageUrl]));

    expect(await byId()).toEqual({ "3411": good, "3412": null, "3413": null, "3414": null });
    expect(await store.claimProfileImageLookup(1_000)).toEqual(["3414"]);
    expect(await store.claimProfileImageLookup(2_000)).toEqual([]);
    expect(await store.claimProfileImageLookup(1_000 + 5 * 60_000)).toEqual(["3414"]);
    await store.setProfileImages([{ channelId: "3414", url: "https://evil.example/x.png" }]);
    expect(await store.claimProfileImageLookup(1_000 + 5 * 60_000)).toEqual([]);
    await store.setProfileImages([{ channelId: "3414", url: good }]);
    expect((await byId())["3414"]).toBe(good);
  });

  it("starts on schema 8 with the unread change_outbox table without rewriting the version", async () => {
    const stub = env.DIRECTORY.getByName(`directory-test-${nextDirectoryName++}`);
    const store = stub as unknown as DirectoryRpc;
    await store.addChannel({ broadcasterId: "3501", login: "outbox", displayName: "Outbox", createdBy: "9001", createdAt: 1 });
    await runInDurableObject(stub, (_object: unknown, state: DurableObjectState) => {
      state.storage.sql.exec("CREATE TABLE change_outbox (operation_id TEXT PRIMARY KEY, payload TEXT NOT NULL)");
      state.storage.sql.exec("INSERT INTO change_outbox (operation_id, payload) VALUES ('pending', '{}')");
      state.storage.sql.exec("UPDATE directory_meta SET value = '8' WHERE key = 'schema_version'");
    });
    await evictDurableObject(stub);

    expect(await store.schemaVersionForTest()).toBe(8);
    expect(await store.setStatus("3501", "active")).toEqual({ ok: true });
    expect((await store.allChannels()).find((row) => row.channelId === "3501")?.status).toBe("active");
    expect(await store.schemaVersionForTest()).toBe(8);
    expect(await runInDurableObject(stub, (_object: unknown, state: DurableObjectState) =>
      state.storage.sql.exec("SELECT operation_id, payload FROM change_outbox").toArray()))
      .toEqual([{ operation_id: "pending", payload: "{}" }]);
  });

  it("still rejects a stored schema above 8", async () => {
    const name = `directory-test-${nextDirectoryName++}`;
    const stub = env.DIRECTORY.getByName(name);
    const store = stub as unknown as DirectoryRpc;
    await store.schemaVersionForTest();
    await runInDurableObject(stub, (_object: unknown, state: DurableObjectState) =>
      state.storage.sql.exec("UPDATE directory_meta SET value = '9' WHERE key = 'schema_version'"));
    // Caught inside the object: a rejected RPC call would also surface as an unhandled error.
    const outcome = await runInDurableObject(stub, (object: { runMigrations(): void }) => {
      try {
        object.runMigrations();
        return "migrated";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }) as string;
    expect(outcome).toBe("invalid_directory_schema_version");
    await runInDurableObject(stub, (_object: unknown, state: DurableObjectState) =>
      state.storage.sql.exec("UPDATE directory_meta SET value = '6' WHERE key = 'schema_version'"));
  });

  it("consumes OAuth state once and rejects expired state", async () => {
    const store = directory();

    expect(await store.consumeOAuthState("one-time-state-which-is-long-enough", 700, 100)).toBe(true);
    expect(await store.consumeOAuthState("one-time-state-which-is-long-enough", 700, 100)).toBe(false);
    expect(await store.consumeOAuthState("expired-state-which-is-long-enough", 100, 100)).toBe(false);
  });

  it("authorizes only current sessions with channel membership and an allowed status", async () => {
    const store = directory();
    await store.touchUser("1001", "owner", 1);
    await store.touchUser("1002", "manager", 1);
    await store.touchUser("2001", "channel", 1);
    expect(await store.addChannel({
      broadcasterId: "2001", login: "channel", displayName: "Channel", createdBy: "1001", createdAt: 1
    })).toEqual({ ok: true });
    expect(await store.authorize("2001", 0, "2001")).toBe("owner");
    expect(await store.authorize("1002", 0, "2001")).toBeNull();
    expect(await store.setStatus("2001", "active")).toEqual({ ok: true });
    expect(await store.addMember("2001", "1003", "not_owner", "owner", "1001", 2)).toBe(false);
    expect(await store.addMember("2001", "1002", "manager", "manager", "1001", 2)).toBe(true);
    expect(await store.authorize("1002", 0, "2001")).toBe("manager");
    expect(await store.authorize("1002", 1, "2001")).toBeNull();
    expect(await store.channelsFor("1002", 0)).toMatchObject([{ channelId: "2001", role: "manager", status: "active" }]);
    expect(await store.bumpEpoch("1002")).toBe(1);
    expect(await store.authorize("1002", 0, "2001")).toBeNull();
    expect(await store.removeMember("2001", "1002")).toBe("manager");
    expect(await store.removeMember("2001", "1002")).toBeNull();
    expect(await store.authorize("1002", 1, "2001")).toBeNull();
    expect(await store.setStatus("2001", "suspended")).toEqual({ ok: true });
    expect(await store.authorize("2001", 0, "2001")).toBeNull();
    expect(await store.setStatus("2001", "active")).toEqual({ ok: false, error: "channel_suspended" });
  });

  it("grants admin on every channel to configured super-admins", async () => {
    const store = directory();
    await store.touchUser("9001", "admin", 1);
    await store.addChannel({ broadcasterId: "2002", login: "another", displayName: "Another", createdBy: "admin", createdAt: 1 });

    expect(await store.authorize("9001", 0, "2002")).toBe("admin");
    expect(await store.channelsFor("9001", 0)).toMatchObject([{ channelId: "2002", role: "admin" }]);
  });

  it("checks broadcaster ownership separately from effective super-admin role", async () => {
    const store = directory();
    await store.touchUser("9001", "admin", 1);
    await store.addChannel({ broadcasterId: "9001", login: "admin", displayName: "Admin", createdBy: "9001", createdAt: 1 });
    await store.addChannel({ broadcasterId: "2012", login: "other", displayName: "Other", createdBy: "9001", createdAt: 1 });

    expect(await store.authorize("9001", 0, "9001")).toBe("admin");
    expect(await store.isOwner("9001", 0, "9001")).toBe(true);
    expect(await store.isOwner("9001", 0, "2012")).toBe(false);
    expect(await store.setStatus("9001", "suspended")).toEqual({ ok: true });
    expect(await store.authorize("9001", 0, "9001")).toBe("admin");
    expect(await store.isOwner("9001", 0, "9001")).toBe(false);
  });

  it("uses stable broadcaster IDs as channel identity instead of cached logins", async () => {
    const store = directory();
    expect(await store.addChannel({ broadcasterId: "2010", login: "renamed", displayName: "Renamed", createdBy: "9001" }))
      .toEqual({ ok: true });
    expect(await store.addChannel({ broadcasterId: "2011", login: "renamed", displayName: "Reused", createdBy: "9001" }))
      .toEqual({ ok: true });
  });

  it("runs the Directory schema migration for atomic two-channel chat claims", async () => {
    const store = directory();
    const ids = ["3001", "3002", "3003", "3004"];
    for (const [index, broadcasterId] of ids.entries()) {
      await store.addChannel({
        broadcasterId,
        login: `channel${index}`,
        displayName: `Channel ${index}`,
        createdBy: "9001",
        createdAt: index
      });
    }
    expect(await Promise.all(ids.slice(0, 3).map((id) => store.setStatus(id, "active")))).toEqual([
      { ok: true }, { ok: true }, { ok: true }
    ]);
    expect(await store.setStatus(ids[3]!, "active")).toEqual({ ok: false, error: "active_channel_limit" });
    expect(await store.schemaVersionForTest()).toBe(7);

    expect(await store.claimChatSlot(ids[0]!)).toBe(true);
    expect(await store.claimChatSlot(ids[1]!)).toBe(true);
    expect(await store.claimChatSlot(ids[0]!)).toBe(true);
    expect(await Promise.all([store.claimChatSlot(ids[2]!), store.claimChatSlot(ids[2]!)]))
      .toEqual([false, false]);
    expect(await store.releaseChatSlot(ids[0]!)).toBe(true);
    expect(await store.claimChatSlot(ids[2]!)).toBe(true);
    expect(await store.setStatus(ids[1]!, "suspended")).toEqual({ ok: true });
    expect(await store.claimChatSlot(ids[0]!)).toBe(true);
    expect(await store.setStatus(ids[1]!, "active"))
      .toEqual({ ok: false, error: "channel_suspended" });
    expect(await store.setStatus(ids[1]!, "active", true)).toEqual({ ok: true });
    expect(await store.claimChatSlot(ids[1]!)).toBe(false);
    expect(await store.releaseChatSlot(ids[0]!)).toBe(true);
    expect(await store.claimChatSlot(ids[1]!)).toBe(true);
    expect(await store.releaseChatSlot(ids[2]!)).toBe(true);

    expect(await store.setStatus(ids[0]!, "suspended")).toEqual({ ok: true });
    expect(await store.setStatus(ids[3]!, "active")).toEqual({ ok: true });
    expect(await store.setStatus(ids[0]!, "active", true)).toEqual({ ok: false, error: "active_channel_limit" });
    expect((await store.allChannels()).find((row) => row.channelId === ids[0])?.status).toBe("suspended");
    expect(await store.setStatus(ids[0]!, "invited", true)).toEqual({ ok: true });
    expect((await store.allChannels()).find((row) => row.channelId === ids[0])?.status).toBe("invited");
  });

  it("ignores stale chat-slot releases after a newer rule revision", async () => {
    const store = directory();
    await store.touchUser("3101", "slot_owner", 1);
    await store.addChannel({ broadcasterId: "3101", login: "slot_owner", displayName: "Slot Owner",
      createdBy: "3101", createdAt: 1 });
    await store.setStatus("3101", "active");
    expect(await store.claimChatSlot("3101")).toBe(true);
    expect(await store.syncChatSlot("3101", true, 2)).toBe(true);
    expect(await store.syncChatSlot("3101", false, 1)).toBe(true);
    expect(await store.chatSlotEnabled("3101")).toBe(true);
    expect(await store.syncChatSlot("3101", false, 2)).toBe(true);
    expect(await store.chatSlotEnabled("3101")).toBe(false);
  });

  it("keeps per-request chat reservations until commit or cancellation", async () => {
    const store = directory();
    for (const id of ["3111", "3112", "3113"]) {
      await store.touchUser(id, `owner_${id}`, 1);
      await store.addChannel({ broadcasterId: id, login: `owner_${id}`, displayName: `Owner ${id}`,
        createdBy: id, createdAt: 1 });
      await store.setStatus(id, "active");
    }
    const tokens = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    expect(await store.reserveChatSlot("3111", tokens[0]!)).toBe(true);
    expect(await store.reserveChatSlot("3111", tokens[1]!)).toBe(true);
    expect(await store.chatSlotEnabled("3111")).toBe(true);
    expect(await store.reserveChatSlot("3112", crypto.randomUUID())).toBe(true);
    expect(await store.reserveChatSlot("3111", tokens[2]!)).toBe(true);
    expect(await store.syncChatSlot("3111", false, 1)).toBe(true);
    expect(await store.chatSlotEnabled("3111")).toBe(true);
    expect(await store.reserveChatSlot("3113", crypto.randomUUID())).toBe(false);
    expect(await store.cancelChatSlotReservation("3111", tokens[0]!)).toBe(true);
    expect(await store.chatSlotEnabled("3111")).toBe(true);
    expect(await store.commitChatSlotReservation("3111", tokens[1]!, 1)).toBe(true);
    expect(await store.cancelChatSlotReservation("3111", tokens[1]!)).toBe(false);
    expect(await store.chatSlotEnabled("3111")).toBe(true);
    expect(await store.cancelChatSlotReservation("3111", tokens[2]!)).toBe(true);
    expect(await store.chatSlotEnabled("3111")).toBe(true);
    expect(await store.releaseChatSlot("3111")).toBe(true);
    expect(await store.releaseChatSlot("3112")).toBe(true);
  });

  it("stores identity access tokens encrypted and invalidates stale generations", async () => {
    const store = directory();
    await store.touchUser("401", "identity_user", 1);
    expect(await store.storeIdentityToken("401", "identity-access-token", 10)).toBe(true);
    const stored = await store.identityTokenForValidation("401");

    expect(stored).toMatchObject({ accessToken: "identity-access-token", validatedAt: 10, generation: 1 });
    expect(await store.markIdentityTokenValidated("401", 1, 20)).toBe(true);
    expect(await store.invalidateIdentityToken("401", 1)).toBe(1);
    expect(await store.identityTokenForValidation("401")).toBeNull();
    expect(await store.sessionIsCurrent("401", 0)).toBe(false);
  });

  it("makes revocation epoch bumps idempotent across retries", async () => {
    const store = directory();
    await store.touchUser("402", "retry_user", 1);

    expect(await store.bumpEpochOnce("402", "subscription-revoked")).toBe(1);
    expect(await store.bumpEpochOnce("402", "subscription-revoked")).toBe(1);
    expect(await store.sessionIsCurrent("402", 0)).toBe(false);
  });
});
