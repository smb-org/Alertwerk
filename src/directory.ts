import { DurableObject } from "cloudflare:workers";
import { decryptAesGcm, encryptAesGcm, type AesGcmEnvelope } from "./crypto";
import { isConfiguredSuperAdmin } from "./shared/auth";
import { safeAvatarUrl } from "./channel/helpers";
import type { ChatSlotState } from "./shared/changes";
import { LIVE_STATE_REFRESH_MS } from "./channel/constants";

export type DirectoryChannelStatus = "invited" | "active" | "suspended";
export type DirectoryMemberRole = "owner" | "manager";
export type DirectoryRole = DirectoryMemberRole | "admin";

export interface DirectoryChannelInput {
  broadcasterId: string;
  login: string;
  displayName: string;
  createdBy: string;
  createdAt?: number;
  /** Undefined: not looked up yet. Null: looked up, no usable image. */
  profileImageUrl?: string | null;
}

export interface DirectoryChannelRow {
  channelId: string;
  login: string;
  displayName: string;
  status: DirectoryChannelStatus;
  role: DirectoryRole;
  /** Twitch CDN address of the profile picture, null while unknown or missing. */
  profileImageUrl?: string | null;
  /** Start of the running stream in ms; null while offline, unknown or not confirmed lately. */
  liveSince?: number | null;
}

interface ChannelSqlRow extends Record<string, string | number | null> {
  broadcaster_id: string;
  login: string;
  display_name: string;
  status: DirectoryChannelStatus;
  role: string | null;
  /** NULL: not looked up yet. Empty string: looked up, no usable image. */
  profile_image_url: string | null;
}

interface UserSqlRow extends Record<string, string | number | null> {
  epoch: number;
  identity_token: string | null;
  identity_validated_at: number | null;
  identity_token_generation: number;
}

interface EncryptedIdentityToken extends AesGcmEnvelope {
  kid: string;
}

interface IdentityTokenForValidation {
  accessToken: string;
  validatedAt: number;
  generation: number;
}

export const MAX_ACTIVE_CHANNELS = 3;
export const MAX_CHAT_RULE_CHANNELS = 2;
/** A live report older than two missed refreshes no longer counts. */
export const LIVE_STATE_STALE_MS = 2 * LIVE_STATE_REFRESH_MS + 5 * 60_000;
/** Version the migrations of this state lead to. */
const DIRECTORY_SCHEMA_VERSION = 7;
/**
 * Highest stored version this state starts on without migrating or writing the version back. Never lower this below
 * the current version: a revert of a later migration must still start on the state that migration left behind. The one
 * version above the current one was reserved for a table `change_outbox` that is not built; it stays tolerated because a
 * state may only ever accept more. It is not a general rule that one version more is always fine.
 */
const DIRECTORY_SCHEMA_TOLERATED_VERSION = 8;
/** Back-off after a lookup of profile pictures; a successful one ends it. */
const PROFILE_IMAGE_RETRY_MS = 5 * 60_000;
const CHAT_SLOT_RESERVATION_TTL_MS = 60_000;

export class DirectoryObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.runMigrations();
    });
  }

  touchUser(userId: string, login: string, now = Date.now()): { epoch: number } {
    if (!isChannelId(userId) || !isLogin(login) || !Number.isSafeInteger(now) || now < 0) {
      throw new TypeError("invalid_user");
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO "user" (user_id, login, epoch, last_login_at) VALUES (?, ?, 0, ?)
       ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, last_login_at = excluded.last_login_at`,
      userId, login, now
    );
    return { epoch: this.readUserEpoch(userId)! };
  }

  authorize(userId: string, epoch: number, channelId: string): DirectoryRole | null {
    if (!this.isCurrentSession(userId, epoch) || !isChannelId(channelId)) return null;
    const channel = this.ctx.storage.sql.exec<ChannelSqlRow>(
      "SELECT broadcaster_id, login, display_name, status FROM channel WHERE broadcaster_id = ?", channelId
    ).toArray()[0];
    if (!channel) return null;
    if (isConfiguredSuperAdmin(userId, this.env.SUPER_ADMIN_IDS)) return "admin";
    if (channel.status === "suspended") return null;
    const member = this.ctx.storage.sql.exec<{ role: DirectoryMemberRole }>(
      "SELECT role FROM member WHERE channel_id = ? AND user_id = ?", channelId, userId
    ).toArray()[0];
    if (!member) return null;
    return member.role;
  }

  channelStatus(channelId: string): DirectoryChannelStatus | null {
    if (!isChannelId(channelId)) return null;
    return this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus }>(
      "SELECT status FROM channel WHERE broadcaster_id = ?", channelId
    ).toArray()[0]?.status ?? null;
  }

  channelsFor(userId: string, epoch: number): DirectoryChannelRow[] {
    if (!this.isCurrentSession(userId, epoch)) return [];
    if (isConfiguredSuperAdmin(userId, this.env.SUPER_ADMIN_IDS)) {
      return this.ctx.storage.sql.exec<ChannelSqlRow>(
        "SELECT broadcaster_id, login, display_name, status, profile_image_url FROM channel ORDER BY login COLLATE NOCASE"
      ).toArray().map((row) => ({
        channelId: row.broadcaster_id,
        login: row.login,
        displayName: row.display_name,
        status: row.status,
        role: "admin",
        profileImageUrl: storedImage(row.profile_image_url),
        liveSince: this.liveSince(row.broadcaster_id, row.status)
      }));
    }
    return this.ctx.storage.sql.exec<ChannelSqlRow>(
      `SELECT c.broadcaster_id, c.login, c.display_name, c.status, c.profile_image_url, m.role
       FROM channel c JOIN member m ON m.channel_id = c.broadcaster_id
       WHERE m.user_id = ? AND c.status != 'suspended'
       ORDER BY c.login COLLATE NOCASE`, userId
    ).toArray().map((row) => ({
      channelId: row.broadcaster_id,
      login: row.login,
      displayName: row.display_name,
      status: row.status,
      role: row.role as DirectoryMemberRole,
      profileImageUrl: storedImage(row.profile_image_url),
      liveSince: this.liveSince(row.broadcaster_id, row.status)
    }));
  }

  /**
   * Reported by the ChannelObject. Kept in `directory_meta`, so no migration is needed and older code ignores it.
   */
  setLiveState(channelId: string, liveSince: number | null, checkedAt: number): void {
    if (!isChannelId(channelId) || !Number.isSafeInteger(checkedAt) || checkedAt < 0 ||
        liveSince !== null && (!Number.isSafeInteger(liveSince) || liveSince < 0)) return;
    if (liveSince === null) {
      this.ctx.storage.sql.exec("DELETE FROM directory_meta WHERE key = ?", `live:${channelId}`);
      return;
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO directory_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      `live:${channelId}`, JSON.stringify({ liveSince, checkedAt })
    );
  }

  private liveSince(channelId: string, status: DirectoryChannelStatus): number | null {
    if (status !== "active") return null;
    const value = this.ctx.storage.sql.exec<{ value: string }>(
      "SELECT value FROM directory_meta WHERE key = ?", `live:${channelId}`
    ).toArray()[0]?.value;
    if (!value) return null;
    const report = JSON.parse(value) as { liveSince: number; checkedAt: number };
    return report.checkedAt > Date.now() - LIVE_STATE_STALE_MS ? report.liveSince : null;
  }

  sessionIsCurrent(userId: string, epoch: number): boolean {
    return this.isCurrentSession(userId, epoch);
  }

  async storeIdentityToken(userId: string, accessToken: string, validatedAt = Date.now()): Promise<boolean> {
    if (!isChannelId(userId) || typeof accessToken !== "string" || accessToken.length < 1 ||
        accessToken.length > 4_096 || !Number.isSafeInteger(validatedAt) || validatedAt < 0) return false;
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS)[0];
    if (!key) return false;
    const envelope = await encryptAesGcm(key.bytes, accessToken, `${userId}|identity_token`);
    return this.ctx.storage.transactionSync(() => this.ctx.storage.sql.exec(
      `UPDATE "user" SET identity_token = ?, identity_validated_at = ?,
         identity_token_generation = identity_token_generation + 1 WHERE user_id = ?`,
      JSON.stringify({ kid: key.kid, ...envelope } satisfies EncryptedIdentityToken), validatedAt, userId
    ).rowsWritten === 1);
  }

  async identityTokenForValidation(userId: string): Promise<IdentityTokenForValidation | null> {
    if (!isChannelId(userId)) return null;
    const row = this.ctx.storage.sql.exec<UserSqlRow>(
      `SELECT epoch, identity_token, identity_validated_at, identity_token_generation
       FROM "user" WHERE user_id = ?`, userId
    ).toArray()[0];
    if (!row || !row.identity_token || row.identity_validated_at === null) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(row.identity_token) as unknown; } catch { return null; }
    if (!isRecord(parsed) || typeof parsed.kid !== "string" || typeof parsed.iv !== "string" ||
        typeof parsed.ct !== "string") return null;
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS).find((candidate) => candidate.kid === parsed.kid);
    if (!key) return null;
    try {
      const accessToken = await decryptAesGcm(key.bytes, { iv: parsed.iv, ct: parsed.ct }, `${userId}|identity_token`);
      return { accessToken, validatedAt: row.identity_validated_at, generation: row.identity_token_generation };
    } catch { return null; }
  }

  markIdentityTokenValidated(userId: string, generation: number, validatedAt = Date.now()): boolean {
    if (!isChannelId(userId) || !Number.isSafeInteger(generation) || generation < 1 ||
        !Number.isSafeInteger(validatedAt) || validatedAt < 0) return false;
    return this.ctx.storage.sql.exec(
      `UPDATE "user" SET identity_validated_at = ?
       WHERE user_id = ? AND identity_token_generation = ? AND identity_token IS NOT NULL`,
      validatedAt, userId, generation
    ).rowsWritten === 1;
  }

  invalidateIdentityToken(userId: string, generation: number): number {
    if (!isChannelId(userId) || !Number.isSafeInteger(generation) || generation < 1) return 0;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `UPDATE "user" SET epoch = epoch + 1, identity_token = NULL, identity_validated_at = NULL,
           identity_token_generation = identity_token_generation + 1
         WHERE user_id = ? AND identity_token_generation = ? AND identity_token IS NOT NULL`,
        userId, generation
      );
    });
    return this.readUserEpoch(userId) ?? 0;
  }

  bumpEpochOnce(userId: string, operationId: string): number {
    if (!isChannelId(userId) || typeof operationId !== "string" || operationId.length < 1 ||
        operationId.length > 128) return 0;
    this.ctx.storage.transactionSync(() => {
      const inserted = this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO epoch_invalidation (operation_id, user_id) VALUES (?, ?)", operationId, userId
      ).rowsWritten;
      if (inserted === 1) this.ctx.storage.sql.exec(
        "UPDATE \"user\" SET epoch = epoch + 1 WHERE user_id = ?", userId
      );
    });
    return this.readUserEpoch(userId) ?? 0;
  }

  isOwner(userId: string, epoch: number, channelId: string): boolean {
    if (userId !== channelId || !this.isCurrentSession(userId, epoch) || !isChannelId(channelId)) return false;
    const row = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus }>(
      `SELECT c.status FROM channel c
       JOIN member m ON m.channel_id = c.broadcaster_id
       WHERE c.broadcaster_id = ? AND m.user_id = ? AND m.role = 'owner'`, channelId, userId
    ).toArray()[0];
    return row !== undefined && row.status !== "suspended";
  }

  allChannels(): DirectoryChannelRow[] {
    return this.ctx.storage.sql.exec<ChannelSqlRow>(
      "SELECT broadcaster_id, login, display_name, status, profile_image_url FROM channel ORDER BY login COLLATE NOCASE"
    ).toArray().map((row) => ({
      channelId: row.broadcaster_id,
      login: row.login,
      displayName: row.display_name,
      status: row.status,
      role: "admin",
      profileImageUrl: storedImage(row.profile_image_url)
    }));
  }

  addChannel(input: DirectoryChannelInput): { ok: boolean; error?: string } {
    const createdAt = input.createdAt ?? Date.now();
    if (!isChannelId(input.broadcasterId) || !isLogin(input.login) || !isDisplayName(input.displayName) ||
        !isIdentifier(input.createdBy) || !Number.isSafeInteger(createdAt) || createdAt < 0) {
      return { ok: false, error: "invalid_channel" };
    }
    return this.ctx.storage.transactionSync(() => {
      const duplicate = this.ctx.storage.sql.exec<{ broadcaster_id: string }>(
        "SELECT broadcaster_id FROM channel WHERE broadcaster_id = ? LIMIT 1",
        input.broadcasterId
      ).toArray()[0];
      if (duplicate) return { ok: false, error: "channel_exists" };
      this.ctx.storage.sql.exec(
        `INSERT INTO channel (broadcaster_id, login, display_name, status, created_by, created_at, profile_image_url)
         VALUES (?, ?, ?, 'invited', ?, ?, ?)`,
        input.broadcasterId, input.login, input.displayName, input.createdBy, createdAt,
        input.profileImageUrl === undefined ? null : safeAvatarUrl(input.profileImageUrl) ?? ""
      );
      this.ctx.storage.sql.exec(
        `INSERT INTO member (channel_id, user_id, login, role, added_by, added_at)
         VALUES (?, ?, ?, 'owner', ?, ?)`,
        input.broadcasterId, input.broadcasterId, input.login, input.createdBy, createdAt
      );
      return { ok: true };
    });
  }

  /**
   * Hands out the channels whose picture has not been looked up yet, at most once per back-off window: the claim is
   * written before the caller asks Helix, so a failing lookup is not repeated on every request.
   */
  claimProfileImageLookup(now = Date.now()): string[] {
    const until = Number(this.ctx.storage.sql.exec<{ value: string }>(
      "SELECT value FROM directory_meta WHERE key = 'profile_image_retry_at'"
    ).toArray()[0]?.value ?? 0);
    if (until > now) return [];
    const ids = this.ctx.storage.sql.exec<{ broadcaster_id: string }>(
      "SELECT broadcaster_id FROM channel WHERE profile_image_url IS NULL LIMIT 100"
    ).toArray().map((row) => row.broadcaster_id);
    if (ids.length > 0) {
      this.ctx.storage.sql.exec(
        `INSERT INTO directory_meta (key, value) VALUES ('profile_image_retry_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(now + PROFILE_IMAGE_RETRY_MS)
      );
    }
    return ids;
  }

  /** Stores looked-up pictures; an address that is not a Twitch CDN address counts as looked up without image. */
  setProfileImages(entries: Array<{ channelId: string; url: string | null }>): void {
    this.ctx.storage.transactionSync(() => {
      for (const entry of entries) {
        if (!isChannelId(entry.channelId)) continue;
        this.ctx.storage.sql.exec(
          "UPDATE channel SET profile_image_url = ? WHERE broadcaster_id = ?",
          safeAvatarUrl(entry.url) ?? "", entry.channelId
        );
      }
      this.ctx.storage.sql.exec("DELETE FROM directory_meta WHERE key = 'profile_image_retry_at'");
    });
  }

  setStatus(channelId: string, status: DirectoryChannelStatus, resuming = false):
    { ok: boolean; error?: string } {
    if (!isChannelId(channelId) || !isChannelStatus(status)) return { ok: false, error: "invalid_channel_status" };
    // Only ChannelObject passes `resuming`: under its EventSub lease and while it still blocks everything itself.
    // It opens as the last step, so an interrupted resume leaves an active row in front of a blocked channel.
    return this.ctx.storage.transactionSync(() => {
      const channel = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus }>(
        "SELECT status FROM channel WHERE broadcaster_id = ?", channelId
      ).toArray()[0];
      if (!channel) return { ok: false, error: "channel_not_found" };
      if (status === "active" && channel.status !== "active") {
        if (channel.status === "suspended" && !resuming) {
          return { ok: false, error: "channel_suspended" };
        }
        const count = this.ctx.storage.sql.exec<{ count: number }>(
          "SELECT COUNT(*) AS count FROM channel WHERE status = 'active'"
        ).one().count;
        if (count >= MAX_ACTIVE_CHANNELS) return { ok: false, error: "active_channel_limit" };
      }
      this.ctx.storage.sql.exec(
        `UPDATE channel SET status = ?,
           chat_enabled = CASE WHEN ? = 'active' THEN chat_enabled ELSE 0 END
         WHERE broadcaster_id = ?`, status, status, channelId
      );
      return { ok: true };
    });
  }

  addMember(channelId: string, userId: string, login: string, role: DirectoryMemberRole, addedBy: string,
    addedAt = Date.now()): boolean {
    if (!isChannelId(channelId) || !isChannelId(userId) || !isLogin(login) || !isMemberRole(role) ||
        (role === "owner" && userId !== channelId) || !isIdentifier(addedBy) ||
        !Number.isSafeInteger(addedAt) || addedAt < 0) return false;
    const channel = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus }>(
      "SELECT status FROM channel WHERE broadcaster_id = ?", channelId
    ).toArray()[0];
    if (!channel || channel.status === "suspended") return false;
    return this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO member (channel_id, user_id, login, role, added_by, added_at)
       VALUES (?, ?, ?, ?, ?, ?)`, channelId, userId, login, role, addedBy, addedAt
    ).rowsWritten > 0;
  }

  /** The login of the removed manager; null if there was none to remove. */
  removeMember(channelId: string, userId: string): string | null {
    if (!isChannelId(channelId) || !isChannelId(userId)) return null;
    return this.ctx.storage.sql.exec<{ login: string }>(
      "DELETE FROM member WHERE channel_id = ? AND user_id = ? AND role = 'manager' RETURNING login", channelId, userId
    ).toArray()[0]?.login ?? null;
  }

  membersFor(channelId: string): Array<{ userId: string; login: string; role: DirectoryMemberRole; addedAt: number }> {
    if (!isChannelId(channelId)) return [];
    return this.ctx.storage.sql.exec<{ user_id: string; login: string; role: DirectoryMemberRole; added_at: number }>(
      "SELECT user_id, login, role, added_at FROM member WHERE channel_id = ? ORDER BY role, login COLLATE NOCASE",
      channelId
    ).toArray().map((row) => ({ userId: row.user_id, login: row.login, role: row.role, addedAt: row.added_at }));
  }

  bumpEpoch(userId: string, expectedEpoch?: number): number {
    if (!isChannelId(userId)) return 0;
    if (expectedEpoch === undefined) {
      this.ctx.storage.sql.exec("UPDATE \"user\" SET epoch = epoch + 1 WHERE user_id = ?", userId);
    } else if (Number.isSafeInteger(expectedEpoch) && expectedEpoch >= 0) {
      this.ctx.storage.sql.exec(
        "UPDATE \"user\" SET epoch = epoch + 1 WHERE user_id = ? AND epoch = ?", userId, expectedEpoch
      );
    }
    return this.readUserEpoch(userId) ?? 0;
  }

  consumeOAuthState(state: string, expiresAt: number, now = Math.floor(Date.now() / 1000)): boolean {
    if (typeof state !== "string" || !/^[A-Za-z0-9_-]{32,128}$/u.test(state) ||
        !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 600 ||
        !Number.isSafeInteger(now) || now < 0) return false;
    return this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM used_oauth_state WHERE expires_at <= ?", now);
      return this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO used_oauth_state (state, expires_at) VALUES (?, ?)", state, expiresAt
      ).rowsWritten === 1;
    });
  }

  claimChatSlot(channelId: string): boolean {
    if (!isChannelId(channelId)) return false;
    return this.ctx.storage.transactionSync(() => {
      const channel = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus; chat_enabled: number }>(
        "SELECT status, chat_enabled FROM channel WHERE broadcaster_id = ?", channelId
      ).toArray()[0];
      if (!channel || channel.status !== "active") return false;
      if (channel.chat_enabled === 1) return true;
      const hasReservation = this.ctx.storage.sql.exec<{ reservation_id: string }>(
        "SELECT reservation_id FROM chat_slot_reservation WHERE channel_id = ? AND expires_at > ? LIMIT 1",
        channelId, Date.now()
      ).toArray().length > 0;
      if (hasReservation) return true;
      const count = this.ctx.storage.sql.exec<{ count: number }>(
        `SELECT COUNT(*) AS count FROM channel c WHERE c.status = 'active' AND
         (c.chat_enabled = 1 OR EXISTS (SELECT 1 FROM chat_slot_reservation r
           WHERE r.channel_id = c.broadcaster_id AND r.expires_at > ?))`, Date.now()
      ).one().count;
      if (count >= MAX_CHAT_RULE_CHANNELS) return false;
      this.ctx.storage.sql.exec("UPDATE channel SET chat_enabled = 1 WHERE broadcaster_id = ?", channelId);
      return true;
    });
  }

  releaseChatSlot(channelId: string): boolean {
    if (!isChannelId(channelId)) return false;
    return this.ctx.storage.transactionSync(() => {
      const channel = this.ctx.storage.sql.exec<{ broadcaster_id: string }>(
        "SELECT broadcaster_id FROM channel WHERE broadcaster_id = ?", channelId
      ).toArray()[0];
      if (!channel) return false;
      this.ctx.storage.sql.exec("UPDATE channel SET chat_enabled = 0 WHERE broadcaster_id = ?", channelId);
      this.ctx.storage.sql.exec("DELETE FROM chat_slot_reservation WHERE channel_id = ?", channelId);
      return true;
    });
  }

  reserveChatSlot(channelId: string, reservationId: string, now = Date.now()): boolean {
    if (!isChannelId(channelId) || !isChatReservationId(reservationId) || !Number.isSafeInteger(now) || now < 0) {
      return false;
    }
    return this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM chat_slot_reservation WHERE expires_at <= ?", now);
      const channel = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus; chat_enabled: number }>(
        "SELECT status, chat_enabled FROM channel WHERE broadcaster_id = ?", channelId
      ).toArray()[0];
      if (!channel || channel.status !== "active") return false;
      const existingReservation = this.ctx.storage.sql.exec<{ reservation_id: string }>(
        "SELECT reservation_id FROM chat_slot_reservation WHERE channel_id = ? AND reservation_id = ?",
        channelId, reservationId
      ).toArray()[0];
      if (existingReservation) return true;
      const channelHasReservation = this.ctx.storage.sql.exec<{ reservation_id: string }>(
        "SELECT reservation_id FROM chat_slot_reservation WHERE channel_id = ? AND expires_at > ? LIMIT 1",
        channelId, now
      ).toArray().length > 0;
      if (channel.chat_enabled !== 1 && !channelHasReservation) {
        const count = this.ctx.storage.sql.exec<{ count: number }>(
          `SELECT COUNT(*) AS count FROM channel c WHERE c.status = 'active' AND
           (c.chat_enabled = 1 OR EXISTS (SELECT 1 FROM chat_slot_reservation r
             WHERE r.channel_id = c.broadcaster_id AND r.expires_at > ?))`, now
        ).one().count;
        if (count >= MAX_CHAT_RULE_CHANNELS) return false;
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO chat_slot_reservation (channel_id, reservation_id, expires_at)
         VALUES (?, ?, ?)`, channelId, reservationId, now + CHAT_SLOT_RESERVATION_TTL_MS
      );
      return true;
    });
  }

  commitChatSlotReservation(channelId: string, reservationId: string, revision: number): boolean {
    if (!isChannelId(channelId) || !isChatReservationId(reservationId) || !Number.isSafeInteger(revision) ||
        revision < 0) return false;
    return this.ctx.storage.transactionSync(() => {
      const channel = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus; chat_rule_revision: number }>(
        "SELECT status, chat_rule_revision FROM channel WHERE broadcaster_id = ?", channelId
      ).toArray()[0];
      if (!channel || channel.status !== "active" || revision < channel.chat_rule_revision) return false;
      const reservation = this.ctx.storage.sql.exec<{ reservation_id: string }>(
        "SELECT reservation_id FROM chat_slot_reservation WHERE channel_id = ? AND reservation_id = ? AND expires_at > ?",
        channelId, reservationId, Date.now()
      ).toArray()[0];
      if (!reservation) return false;
      this.ctx.storage.sql.exec(
        "UPDATE channel SET chat_enabled = 1, chat_rule_revision = ? WHERE broadcaster_id = ?",
        revision, channelId
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM chat_slot_reservation WHERE channel_id = ? AND reservation_id = ?", channelId, reservationId
      );
      return true;
    });
  }

  cancelChatSlotReservation(channelId: string, reservationId: string): boolean {
    if (!isChannelId(channelId) || !isChatReservationId(reservationId)) return false;
    return this.ctx.storage.transactionSync(() => this.ctx.storage.sql.exec(
      "DELETE FROM chat_slot_reservation WHERE channel_id = ? AND reservation_id = ?", channelId, reservationId
    ).rowsWritten === 1);
  }

  syncChatSlot(channelId: string, enabled: boolean, revision: number): boolean {
    if (!isChannelId(channelId) || typeof enabled !== "boolean" || !Number.isSafeInteger(revision) || revision < 0) {
      return false;
    }
    return this.ctx.storage.transactionSync(() => {
      const channel = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus; chat_enabled: number;
        chat_rule_revision: number }>(
        "SELECT status, chat_enabled, chat_rule_revision FROM channel WHERE broadcaster_id = ?", channelId
      ).toArray()[0];
      if (!channel) return false;
      if (revision < channel.chat_rule_revision) return true;
      if ((channel.chat_enabled === 1) === enabled && revision === channel.chat_rule_revision) return true;
      if (enabled && channel.chat_enabled !== 1) {
        if (channel.status !== "active") return false;
        const hasReservation = this.ctx.storage.sql.exec<{ reservation_id: string }>(
          "SELECT reservation_id FROM chat_slot_reservation WHERE channel_id = ? AND expires_at > ? LIMIT 1",
          channelId, Date.now()
        ).toArray().length > 0;
        if (!hasReservation) {
          const count = this.ctx.storage.sql.exec<{ count: number }>(
            `SELECT COUNT(*) AS count FROM channel c WHERE c.status = 'active' AND
             (c.chat_enabled = 1 OR EXISTS (SELECT 1 FROM chat_slot_reservation r
               WHERE r.channel_id = c.broadcaster_id AND r.expires_at > ?))`, Date.now()
          ).one().count;
          if (count >= MAX_CHAT_RULE_CHANNELS) return false;
        }
      }
      this.ctx.storage.sql.exec(
        "UPDATE channel SET chat_enabled = ?, chat_rule_revision = ? WHERE broadcaster_id = ?",
        enabled ? 1 : 0, revision, channelId
      );
      return true;
    });
  }


  chatSlotEnabled(channelId: string): boolean {
    if (!isChannelId(channelId)) return false;
    this.ctx.storage.sql.exec("DELETE FROM chat_slot_reservation WHERE expires_at <= ?", Date.now());
    const channel = this.ctx.storage.sql.exec<{ chat_enabled: number }>(
      "SELECT chat_enabled FROM channel WHERE broadcaster_id = ?", channelId
    ).toArray()[0];
    return channel?.chat_enabled === 1 || this.ctx.storage.sql.exec<{ reservation_id: string }>(
      "SELECT reservation_id FROM chat_slot_reservation WHERE channel_id = ? AND expires_at > ? LIMIT 1",
      channelId, Date.now()
    ).toArray().length > 0;
  }

  chatSlotCommitted(channelId: string): boolean {
    if (!isChannelId(channelId)) return false;
    return this.ctx.storage.sql.exec<{ chat_enabled: number }>(
      "SELECT chat_enabled FROM channel WHERE broadcaster_id = ?", channelId
    ).toArray()[0]?.chat_enabled === 1;
  }

  /** What reserving a slot would find right now. Only reads, unlike `chatSlotEnabled` and `chatSlotReserved`. */
  chatSlotState(channelId: string): ChatSlotState {
    if (!isChannelId(channelId)) return "inactive";
    const channel = this.ctx.storage.sql.exec<{ status: DirectoryChannelStatus; chat_enabled: number }>(
      "SELECT status, chat_enabled FROM channel WHERE broadcaster_id = ?", channelId
    ).toArray()[0];
    if (channel?.status !== "active") return "inactive";
    if (channel.chat_enabled === 1) return "committed";
    // A slot this channel has reserved is its own.
    const taken = this.ctx.storage.sql.exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM channel c WHERE c.status = 'active' AND c.broadcaster_id <> ? AND
       (c.chat_enabled = 1 OR EXISTS (SELECT 1 FROM chat_slot_reservation r
         WHERE r.channel_id = c.broadcaster_id AND r.expires_at > ?))`, channelId, Date.now()
    ).one().count;
    return taken < MAX_CHAT_RULE_CHANNELS ? "available" : "full";
  }

  chatSlotReserved(channelId: string): boolean {
    if (!isChannelId(channelId)) return false;
    this.ctx.storage.sql.exec("DELETE FROM chat_slot_reservation WHERE expires_at <= ?", Date.now());
    return this.ctx.storage.sql.exec<{ reservation_id: string }>(
      "SELECT reservation_id FROM chat_slot_reservation WHERE channel_id = ? AND expires_at > ? LIMIT 1",
      channelId, Date.now()
    ).toArray().length > 0;
  }

  schemaVersionForTest(): number {
    if (this.env.TEST_MODE !== "1") throw new Error("Unavailable");
    return Number(this.ctx.storage.sql.exec<{ value: string }>(
      "SELECT value FROM directory_meta WHERE key = 'schema_version'"
    ).toArray()[0]?.value ?? 0);
  }

  /** The state a later version leaves behind: a nullable profile image column on channel and version 7. */
  prepareSchema7ForTest(): void {
    if (this.env.TEST_MODE !== "1") throw new Error("Unavailable");
    this.ctx.storage.transactionSync(() => {
      const columns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(channel)").toArray()
        .map((column) => column.name);
      if (!columns.includes("profile_image_url")) {
        this.ctx.storage.sql.exec("ALTER TABLE channel ADD COLUMN profile_image_url TEXT");
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO directory_meta (key, value) VALUES ('schema_version', '7')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      );
    });
  }

  private isCurrentSession(userId: string, epoch: number): boolean {
    if (!isChannelId(userId) || !Number.isSafeInteger(epoch) || epoch < 0) return false;
    return this.readUserEpoch(userId) === epoch;
  }

  private runMigrations(): void {
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS directory_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
    );
    let version = Number(this.ctx.storage.sql.exec<{ value: string }>(
      "SELECT value FROM directory_meta WHERE key = 'schema_version'"
    ).toArray()[0]?.value ?? 0);
    if (!Number.isSafeInteger(version) || version < 0 || version > DIRECTORY_SCHEMA_TOLERATED_VERSION) {
      throw new Error("invalid_directory_schema_version");
    }
    const migrations: ReadonlyArray<() => void> = [
      () => {
        this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS channel (
          broadcaster_id TEXT PRIMARY KEY,
          login TEXT NOT NULL,
          display_name TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('invited','active','suspended')),
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )`);
        this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS member (
          channel_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          login TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('owner','manager')),
          added_by TEXT NOT NULL,
          added_at INTEGER NOT NULL,
          PRIMARY KEY (channel_id, user_id)
        )`);
        this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS "user" (
          user_id TEXT PRIMARY KEY,
          login TEXT NOT NULL,
          epoch INTEGER NOT NULL DEFAULT 0,
          last_login_at INTEGER NOT NULL
        )`);
        this.ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS member_user ON member(user_id)");
      },
      () => this.ctx.storage.sql.exec(
        "ALTER TABLE channel ADD COLUMN chat_enabled INTEGER NOT NULL DEFAULT 0 CHECK (chat_enabled IN (0,1))"
      ),
      () => this.ctx.storage.sql.exec(
        "CREATE TABLE used_oauth_state (state TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) WITHOUT ROWID"
      ),
      () => {
        this.ctx.storage.sql.exec("ALTER TABLE \"user\" ADD COLUMN identity_token TEXT");
        this.ctx.storage.sql.exec("ALTER TABLE \"user\" ADD COLUMN identity_validated_at INTEGER");
        this.ctx.storage.sql.exec(
          "ALTER TABLE \"user\" ADD COLUMN identity_token_generation INTEGER NOT NULL DEFAULT 0"
        );
        this.ctx.storage.sql.exec(
          "CREATE TABLE epoch_invalidation (operation_id TEXT PRIMARY KEY, user_id TEXT NOT NULL) WITHOUT ROWID"
        );
      },
      () => this.ctx.storage.sql.exec(
        "ALTER TABLE channel ADD COLUMN chat_rule_revision INTEGER NOT NULL DEFAULT 0"
      ),
      () => this.ctx.storage.sql.exec(`CREATE TABLE chat_slot_reservation (
        channel_id TEXT NOT NULL,
        reservation_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (channel_id, reservation_id)
      ) WITHOUT ROWID`),
      () => this.ctx.storage.sql.exec("ALTER TABLE channel ADD COLUMN profile_image_url TEXT")
    ];
    while (version < DIRECTORY_SCHEMA_VERSION) {
      const next = version + 1;
      this.ctx.storage.transactionSync(() => {
        migrations[next - 1]!();
        this.ctx.storage.sql.exec(
          `INSERT INTO directory_meta (key, value) VALUES ('schema_version', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(next)
        );
      });
      version = next;
    }
  }

  private readUserEpoch(userId: string): number | null {
    return this.ctx.storage.sql.exec<UserSqlRow>("SELECT epoch FROM \"user\" WHERE user_id = ?", userId)
      .toArray()[0]?.epoch ?? null;
  }

}

function parseTokenEncryptionKeys(value: string | undefined): Array<{ kid: string; bytes: Uint8Array }> {
  if (!value) return [];
  const keys: Array<{ kid: string; bytes: Uint8Array }> = [];
  for (const item of value.split(",")) {
    const separator = item.indexOf(":");
    if (separator < 1) continue;
    const kid = item.slice(0, separator).trim();
    const encoded = item.slice(separator + 1).trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/u.test(kid) || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) continue;
    try {
      const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
      if (bytes.byteLength === 32) keys.push({ kid, bytes });
    } catch { /* A usable earlier key may still decrypt older rows. */ }
  }
  return keys;
}

function storedImage(value: string | null): string | null {
  return safeAvatarUrl(value || null);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isChannelId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value);
}

function isChatReservationId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

function isLogin(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_]{1,25}$/u.test(value);
}

function isDisplayName(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 100;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

function isMemberRole(value: unknown): value is DirectoryMemberRole {
  return value === "owner" || value === "manager";
}

function isChannelStatus(value: unknown): value is DirectoryChannelStatus {
  return value === "invited" || value === "active" || value === "suspended";
}
