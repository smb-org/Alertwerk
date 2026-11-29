import { DurableObject } from "cloudflare:workers";
import type { AlertDocument, EventStatus, EventType, LayerAnimation, RenderState, ResolvedScene } from "./shared/types";
import { resolveScene } from "./shared/compose";
import { decryptAesGcm, encryptAesGcm, signLink, verifyLink, type AesGcmEnvelope, type LinkRole } from "./crypto";
import {
  createAppAccessToken, eventSubConditionMatches, EVENTSUB_DEFINITIONS, getUserByLogin, getUsers, refreshUserToken,
  reconcileEventSubSubscriptions, isValidEventSubSecret, validateUserToken,
  OAUTH_REQUIRED_SCOPES, type SubscriptionState, type UserToken
} from "./twitch";

const SCHEMA_VERSION = 3;
const QUEUE_TTL_MS = 120_000;
const SEEN_ID_TTL_MS = 60 * 60_000;
const SUB_MERGE_TTL_MS = 5 * 60_000;
const RECENT_TTL_MS = 24 * 60 * 60_000;
const USER_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;
const CLEANUP_INTERVAL_MS = 60 * 60_000;
const TOKEN_REVALIDATION_INTERVAL_MS = 60 * 60_000;
const EVENTSUB_RECONCILE_DELAYS = [5_000, 30_000, 120_000, 600_000, 3_600_000] as const;
const SOCKET_ROLES = ["overlay", "stage", "goal"] as const;
const EVENT_TYPES_TO_SEED: EventType[] = [
  "channel.raid", "channel.follow", "channel.subscribe", "channel.subscription.gift",
  "channel.subscription.message", "channel.cheer", "channel.bits.use",
  "channel.channel_points_custom_reward_redemption.add", "channel.shoutout.create",
  "channel.shoutout.receive", "channel.hype_train.begin", "channel.hype_train.progress",
  "channel.hype_train.end", "channel.chat.message", "alertwerk.test", "alertwerk.follow_wave"
];
const ACCEPTED_EVENT_TYPES: EventType[] = [...EVENT_TYPES_TO_SEED, "stream.online", "stream.offline"];
export const EVENT_VERSIONS: Record<EventType, string> = {
  "channel.raid": "1",
  "channel.follow": "2",
  "stream.online": "1",
  "stream.offline": "1",
  "channel.subscribe": "1",
  "channel.subscription.gift": "1",
  "channel.subscription.message": "1",
  "channel.cheer": "1",
  "channel.bits.use": "1",
  "channel.channel_points_custom_reward_redemption.add": "1",
  "channel.shoutout.create": "1",
  "channel.shoutout.receive": "1",
  "channel.hype_train.begin": "2",
  "channel.hype_train.progress": "2",
  "channel.hype_train.end": "2",
  "channel.chat.message": "1",
  "alertwerk.test": "1",
  "alertwerk.follow_wave": "1"
};

const SCHEMA_STATEMENTS = [
  `CREATE TABLE media (
    id INTEGER PRIMARY KEY,
    r2_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('image','video','audio')),
    mime TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    duration_ms INTEGER,
    width INTEGER,
    height INTEGER,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE alert (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    doc TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE user_list (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    system INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE list_member (
    user_id TEXT NOT NULL,
    list_id INTEGER NOT NULL REFERENCES user_list(id) ON DELETE CASCADE,
    login TEXT NOT NULL,
    display_name TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, list_id)
  )`,
  `CREATE INDEX list_member_list ON list_member(list_id)`,
  `CREATE TABLE rule (
    id INTEGER PRIMARY KEY,
    event_type TEXT NOT NULL,
    position INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_fallback = 0 OR enabled = 1),
    name TEXT NOT NULL,
    conditions TEXT NOT NULL,
    text_override TEXT,
    cooldown_s INTEGER NOT NULL DEFAULT 0,
    cooldown_scope TEXT NOT NULL DEFAULT 'rule' CHECK (cooldown_scope IN ('rule','user')),
    priority INTEGER NOT NULL DEFAULT 0 CHECK (priority IN (0,1)),
    is_fallback INTEGER NOT NULL DEFAULT 0,
    always_actions TEXT NOT NULL DEFAULT '[]',
    choices TEXT NOT NULL DEFAULT '[]',
    needs_remote INTEGER NOT NULL DEFAULT 0,
    tts_user_text INTEGER,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX rule_type_pos ON rule(event_type, position)`,
  `CREATE UNIQUE INDEX rule_one_fallback ON rule(event_type) WHERE is_fallback = 1`,
  `CREATE TABLE cooldown (
    rule_id INTEGER NOT NULL REFERENCES rule(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL,
    until_ms INTEGER NOT NULL,
    PRIMARY KEY (rule_id, scope_key)
  )`,
  `CREATE TABLE seen_id (
    message_id TEXT PRIMARY KEY,
    seen_at INTEGER NOT NULL
  ) WITHOUT ROWID`,
  `CREATE TABLE event (
    seq INTEGER PRIMARY KEY,
    message_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    event_version TEXT NOT NULL,
    topfi_id TEXT,
    user_id TEXT,
    user_login TEXT,
    user_name TEXT,
    received_at INTEGER NOT NULL,
    occurred_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN
      ('pending_eval','queued','playing','done','failed','expired','ignored','cooldown','delegating','delegated')),
    phase TEXT,
    rule_id INTEGER,
    choice_index INTEGER,
    blocked INTEGER NOT NULL DEFAULT 0,
    is_test INTEGER NOT NULL DEFAULT 0,
    opts TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    delivery_id TEXT,
    owner_gen INTEGER,
    started_seen INTEGER NOT NULL DEFAULT 0,
    deadline_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_try_at INTEGER,
    fx_pending INTEGER NOT NULL DEFAULT 0,
    fx_due_at INTEGER,
    payload TEXT NOT NULL,
    plan TEXT,
    render TEXT
  )`,
  `CREATE INDEX event_queue ON event(status, priority DESC, seq)`,
  `CREATE INDEX event_fx ON event(fx_due_at) WHERE fx_pending = 1`,
  `CREATE INDEX event_recent ON event(received_at)`,
  `CREATE UNIQUE INDEX event_one_holder ON event((CASE WHEN deadline_at IS NOT NULL THEN 1 END)) WHERE deadline_at IS NOT NULL`,
  `CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE counter (
    name TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    value INTEGER NOT NULL DEFAULT 0,
    goal INTEGER,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE session (
    id INTEGER PRIMARY KEY,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  )`,
  `CREATE TABLE stat (
    session_id INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    n INTEGER NOT NULL DEFAULT 0,
    amount INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, event_type)
  )`,
  `CREATE TABLE raider (
    user_id TEXT PRIMARY KEY,
    raids INTEGER NOT NULL,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    last_viewers INTEGER NOT NULL
  )`,
  `CREATE TABLE sub_seen (user_id TEXT PRIMARY KEY, first_at INTEGER NOT NULL)`,
  `CREATE TABLE sub_merge (
    user_id TEXT PRIMARY KEY,
    first_received_at INTEGER NOT NULL,
    message_id TEXT NOT NULL
  )`,
  `CREATE TABLE recent (event_type TEXT NOT NULL, user_id TEXT, at_ms INTEGER NOT NULL)`,
  `CREATE INDEX recent_type_at ON recent(event_type, at_ms)`,
  `CREATE TABLE user_cache (
    user_id TEXT PRIMARY KEY,
    login TEXT,
    display_name TEXT,
    profile_image_url TEXT,
    created_at_twitch TEXT,
    roles TEXT,
    fetched_at INTEGER NOT NULL
  )`
] as const;

interface SchemaMigration {
  version: number;
  statements: readonly string[];
}

const TABLE_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) => statement.startsWith("CREATE TABLE"));
const INDEX_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) => statement.startsWith("CREATE INDEX") ||
  statement.startsWith("CREATE UNIQUE INDEX"));
const MIGRATIONS: readonly SchemaMigration[] = [
  { version: 1, statements: TABLE_STATEMENTS },
  { version: 2, statements: INDEX_STATEMENTS.slice(0, 4) },
  { version: 3, statements: INDEX_STATEMENTS.slice(4) }
  // Future schema changes start at version 4.
];

export function runVersionedMigrations(
  currentVersion: number,
  migrations: readonly SchemaMigration[],
  applyStep: (migration: SchemaMigration) => void
): number {
  let version = currentVersion;
  for (const migration of migrations) {
    if (version < migration.version) {
      applyStep(migration);
      version = migration.version;
    }
  }
  return version;
}

export interface AlarmWork {
  holderDeadline?: number | null;
  followWaveEnd?: number | null;
  retryAt?: number | null;
  fxAt?: number | null;
  hasPendingEval?: boolean;
  queued?: { oldestReceivedAt: number | null; deliverable: boolean } | null;
  cleanupAt?: number | null;
}

export interface StageHolderRow {
  [key: string]: string | number | null;
  seq: number;
  status: EventStatus;
  phase: string | null;
  deadline_at: number;
}

interface SocketAttachment {
  role: "overlay" | "stage" | "goal";
  helloAt: number;
  ownerGen: number;
}

interface FixtureEventOptions {
  count: number;
  status: string;
  deadlineAt?: number | null;
  nextTryAt?: number | null;
  fxPending?: boolean;
  fxDueAt?: number | null;
  receivedAt?: number;
  phase?: string | null;
  startedSeen?: boolean;
}

interface EncryptedTopfiSecret extends AesGcmEnvelope {
  kid: string;
}

interface EncryptedToken extends AesGcmEnvelope {
  kid: string;
}

interface StoredAppToken {
  accessToken: string;
  expiresAt: number;
  clientId: string;
}

interface EventSqlRow extends Record<string, string | number | null> {
  seq: number;
  message_id: string;
  event_type: EventType;
  event_version: string;
  user_id: string | null;
  user_login: string | null;
  user_name: string | null;
  received_at: number;
  occurred_at: number;
  status: EventStatus;
  phase: string | null;
  rule_id: number | null;
  choice_index: number | null;
  blocked: number;
  is_test: number;
  opts: string | null;
  priority: number;
  delivery_id: string | null;
  owner_gen: number | null;
  started_seen: number;
  attempts: number;
  deadline_at: number | null;
  payload: string;
  plan: string | null;
  render: string | null;
}

interface RuleSqlRow extends Record<string, string | number | null> {
  id: number;
  position: number;
  enabled: number;
  conditions: string;
  cooldown_s: number;
  cooldown_scope: "rule" | "user";
  priority: number;
  is_fallback: number;
  always_actions: string;
  choices: string;
  text_override: string | null;
}

interface EventActor {
  id: string | null;
  login: string | null;
  name: string | null;
}

type RuleMatch =
  | { kind: "none" }
  | { kind: "silent" }
  | { kind: "cooldown"; rule: RuleSqlRow }
  | { kind: "match"; rule: RuleSqlRow; actions: Array<Record<string, unknown>>; choiceIndex: number | null;
      cooldown: { ruleId: number; scopeKey: string; untilMs: number } | null };

interface TopfiSecret {
  origin: string;
  apiKey: string;
  widgetKey: string;
}

interface TopfiStatusBody {
  ready?: boolean;
  reason?: TopfiStatusReason | null;
  busy?: boolean;
  budget?: { available: boolean };
  error?: string;
  latency_ms?: number;
}

type TopfiStatusReason = "busy" | "no_widget" | "budget_exhausted";

interface ValidTopfiStatusPayload {
  ready: boolean;
  reason?: unknown;
  busy: boolean;
  budget: { available: boolean };
}

interface LinkGenerations {
  overlay: number;
  goal: number;
  stage: number;
}

export function computeNextAlarm(now: number, work: AlarmWork): number | null {
  const candidates: number[] = [];
  addCandidate(candidates, work.holderDeadline);
  addCandidate(candidates, work.followWaveEnd);
  addCandidate(candidates, work.retryAt);
  addCandidate(candidates, work.fxAt);
  addCandidate(candidates, work.cleanupAt);
  if (work.hasPendingEval) candidates.push(now);
  if (work.queued?.oldestReceivedAt != null) {
    if (work.queued.deliverable) candidates.push(now);
    candidates.push(work.queued.oldestReceivedAt + QUEUE_TTL_MS);
  }
  return candidates.length === 0 ? null : Math.max(now, Math.min(...candidates));
}

export async function retryEpochInvalidation(bump: () => Promise<number>, clear: () => void): Promise<boolean> {
  try {
    const epoch = await bump();
    if (!Number.isSafeInteger(epoch) || epoch < 1) return false;
    clear();
    return true;
  } catch { return false; }
}

export function socketAutoResponseIsFresh(timestamp: Date | null, now = Date.now(), fallbackAt = now): boolean {
  if (timestamp === null) return now - fallbackAt <= 90_000;
  const timestampMs = timestamp.getTime();
  return Number.isFinite(timestampMs) && now - timestampMs <= 90_000;
}

export class ChannelObject extends DurableObject<Env> {
  private appTokenPromise: Promise<string> | null = null;
  private userTokenPromise: Promise<string> | null = null;
  private overlayMediaTokenWrites = 0;
  private readonly appTokenOnly: boolean;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.appTokenOnly = ctx.id.name === "application";
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.runMigrations();
      if (this.appTokenOnly) return;
      await this.ensureSeeded();
      const channelId = this.readKv("channel_id");
      if (channelId) await this.refreshOverlayMediaToken(channelId);
      await this.nextWake();
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ error: "not_implemented" }, { status: 501, headers: { "Cache-Control": "no-store" } });
    }
    const role = new URL(request.url).searchParams.get("r");
    if (!isSocketRole(role) || !await this.requestHasRoleCredential(request, role)) return new Response(null, { status: 404 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, helloAt: 0, ownerGen: 0 } satisfies SocketAttachment);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "alertwerk.v1" }
    });
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const invalidationComplete = await this.retryPendingEpochInvalidation();
    if (this.isSuspended()) {
      if (invalidationComplete) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(now + CLEANUP_INTERVAL_MS);
      return;
    }
    let tokenCheckCompleted = false;
    try {
      await this.getUserAccessToken();
      tokenCheckCompleted = true;
    } catch { /* Other scheduled work stays independent of Twitch auth. */ }
    await this.retryEventSubReconcile(now);
    this.advanceDueTransitions(now);
    await this.completeFollowWave(now);
    this.trimRows(now);
    const validatedAt = Number(this.readKv("user_token_validated_at")) || 0;
    const cleanupAt = tokenCheckCompleted && validatedAt > 0
      ? Math.max(now, validatedAt + TOKEN_REVALIDATION_INTERVAL_MS)
      : now + CLEANUP_INTERVAL_MS;
    this.writeKv("cleanup_next_at", String(cleanupAt));
    await this.processQueuedAlert(now);
    await this.nextWake(now);
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== "string" || message.length > 4_096) {
      closeSocket(socket, "invalid_message");
      return;
    }
    let value: unknown;
    try { value = JSON.parse(message) as unknown; } catch {
      closeSocket(socket, "invalid_message");
      return;
    }
    const attachment = readAttachment(socket);
    if (!isAllowedSocketMessage(attachment.role, value)) {
      closeSocket(socket, "foreign_message");
      return;
    }
    if (!isRecord(value) || value.t !== "hello") {
      if (attachment.role === "overlay") {
        if (this.handleOverlayAck(socket, value as Record<string, unknown>)) {
          this.ctx.waitUntil(this.nextWake());
          return;
        }
        if (!this.isOwner(socket, attachment.role)) {
          closeSocket(socket, "not_owner");
          return;
        }
        this.ctx.waitUntil(this.nextWake());
        return;
      }
      if (attachment.role !== "stage" || !this.isOwner(socket, attachment.role)) {
        closeSocket(socket, "not_owner");
        return;
      }
      // L0 validates the stage role and message envelope; job transitions arrive in the later Topfi slice.
      return;
    }
    const latestHello = this.getWebSockets(attachment.role)
      .map((candidate) => readAttachment(candidate))
      .reduce((max, item) => Math.max(max, item.helloAt), 0);
    const latestGeneration = this.getWebSockets(attachment.role)
      .map((candidate) => readAttachment(candidate).ownerGen)
      .reduce((max, item) => Math.max(max, item), 0);
    const wasOwner = this.isOwner(socket, attachment.role);
    const previousOverlayOwner = attachment.role === "overlay" && !wasOwner ? this.getOwner("overlay") : null;
    attachment.helloAt = Math.max(Date.now(), latestHello + 1);
    const persistedGeneration = Number(this.readKv(`${attachment.role}_owner_gen`)) || 0;
    if (!wasOwner) attachment.ownerGen = Math.max(latestGeneration, persistedGeneration) + 1;
    this.writeKv(`${attachment.role}_owner_gen`, String(attachment.ownerGen));
    socket.serializeAttachment(attachment);
    if (attachment.role === "stage") send(socket, { t: "stage_clear" });
    if (attachment.role === "overlay" && !wasOwner) this.stopPreviousPlayback(previousOverlayOwner);
    this.ctx.waitUntil(this.nextWake());
  }

  webSocketClose(socket: WebSocket): void {
    const attachment = readAttachment(socket);
    if (attachment.role === "overlay") this.requeueStoppedPlayback(attachment.ownerGen);
    this.ctx.waitUntil(this.nextWake());
  }

  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "socket_error"); } catch { /* The socket may already be closed. */ }
    this.ctx.waitUntil(this.nextWake());
  }

  async getStageHolder(): Promise<StageHolderRow | null> {
    return this.readStageHolder();
  }

  overlayMediaTokenWritesForTest(): number {
    this.requireTestMode();
    return this.overlayMediaTokenWrites;
  }

  async activate(channelId: string): Promise<boolean> {
    if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
    if (this.isSuspended()) return false;
    const current = this.readKv("channel_id");
    if (current && current !== channelId) throw new Error("channel_id_mismatch");
    const wasActive = this.isActivated();
    this.writeKv("channel_id", channelId);
    if (!wasActive) this.writeKv("channel_active", "false");
    const storedToken = await this.readUserToken(channelId);
    if (storedToken) {
      try {
        await this.getUserAccessToken();
      } catch { return false; }
    }
    this.writeKv("channel_active", "true");
    if (this.readKv("link_gen") === null) {
      this.writeKv("link_gen", JSON.stringify({ overlay: 0, goal: 0, stage: 0 } satisfies LinkGenerations));
    }
    await this.refreshOverlayMediaToken(channelId);
    await this.nextWake();
    return true;
  }

  checkLink(channelId: string, role: LinkRole, generation: number): boolean {
    if (!isTwitchId(channelId) || channelId !== this.readKv("channel_id") || !this.isActivated() || this.isSuspended()) return false;
    if (!Number.isSafeInteger(generation) || generation < 0) return false;
    const generations = this.readLinkGenerations();
    return generations[linkRoleName(role)] === generation;
  }

  getLinkGenerations(): LinkGenerations {
    return this.readLinkGenerations();
  }

  async rotateLink(role: SocketAttachment["role"]): Promise<number | null> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !isSocketRole(role) || this.isSuspended()) return null;
    const generations = this.readLinkGenerations();
    generations[role] += 1;
    this.writeKv("link_gen", JSON.stringify(generations));
    for (const socket of this.ctx.getWebSockets(role)) closeSocket(socket, "link_rotated");
    if (role === "overlay") await this.refreshOverlayMediaToken(channelId);
    return generations[role];
  }

  async setSuspended(suspended: boolean): Promise<void> {
    if (typeof suspended !== "boolean") throw new TypeError("invalid_suspended_state");
    const admin = this.readAdminConfig();
    admin.suspended = suspended;
    this.writeKv("admin", JSON.stringify(admin));
    if (suspended) {
      this.writeKv("eventsub_reconcile_generation",
        String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
      for (const socket of this.ctx.getWebSockets()) closeSocket(socket, "channel_suspended");
      if (this.hasPendingEpochInvalidation()) await this.ctx.storage.setAlarm(Date.now() + CLEANUP_INTERVAL_MS);
      else await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.nextWake();
  }

  async setTopfiSecret(secret: TopfiSecret): Promise<{ ok: boolean; error?: string }> {
    const origin = isRecord(secret) ? parseAllowedHttpsOrigin(secret.origin, this.env.TOPFI_ALLOWED_ORIGINS) : null;
    if (!origin) return { ok: false, error: "topfi_origin_not_allowed" };
    if (typeof secret.apiKey !== "string" || secret.apiKey.length < 1 || secret.apiKey.length > 2_048 ||
        typeof secret.widgetKey !== "string" || secret.widgetKey.length < 1 || secret.widgetKey.length > 2_048) {
      return { ok: false, error: "invalid_topfi_secret" };
    }
    const channelId = this.readKv("channel_id");
    if (!channelId) return { ok: false, error: "channel_not_active" };
    const activeKey = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS)[0];
    if (!activeKey) return { ok: false, error: "token_encryption_not_configured" };
    const encrypted = await encryptAesGcm(activeKey.bytes,
      JSON.stringify({ ...secret, origin } satisfies TopfiSecret), `${channelId}|topfi_secret`);
    this.writeKv("topfi_secret", JSON.stringify({ kid: activeKey.kid, ...encrypted } satisfies EncryptedTopfiSecret));
    return { ok: true };
  }

  async stageConfig(generation: number): Promise<{
    origin: string;
    widgetKey: string;
    embed: { x: number; foot: number; size: number; subtitles: boolean };
  } | null> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.checkLink(channelId, "s", generation)) return null;
    const secret = await this.readTopfiSecret();
    if (!secret || !this.checkLink(channelId, "s", generation)) return null;
    const topfi = parseJson(this.readKv("topfi")) as Record<string, unknown> | null;
    const embed = isRecord(topfi?.embed) ? topfi.embed : {};
    const x = numberInRange(embed.x, -4_000, 6_000) ? embed.x : 1_245;
    const foot = numberInRange(embed.foot, -4_000, 6_000) ? embed.foot : 818;
    const size = numberInRange(embed.size, 20, 6_000) ? embed.size : 510;
    const subtitles = typeof embed.subtitles === "boolean" ? embed.subtitles : true;
    return { origin: secret.origin, widgetKey: secret.widgetKey, embed: { x, foot, size, subtitles } };
  }

  async storeUserToken(channelId: string, token: Omit<UserToken, "generation">): Promise<{ ok: boolean; error?: string }> {
    if (!isTwitchId(channelId) || typeof token.accessToken !== "string" || !token.accessToken ||
        typeof token.refreshToken !== "string" || !token.refreshToken || !Number.isSafeInteger(token.expiresAt) ||
        !Array.isArray(token.scopes) || !token.scopes.every((scope) => typeof scope === "string")) {
      return { ok: false, error: "invalid_user_token" };
    }
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS)[0];
    if (!key) return { ok: false, error: "token_encryption_not_configured" };
    const observedGeneration = readGeneration(this.readKv("user_token_generation"));
    const current = await this.readUserToken(channelId);
    if (readGeneration(this.readKv("user_token_generation")) !== observedGeneration) {
      return { ok: false, error: "token_generation_changed" };
    }
    const generation = Math.max(current?.generation ?? 0, observedGeneration) + 1;
    const stored: UserToken = { ...token, generation };
    const envelope = await encryptAesGcm(key.bytes, JSON.stringify(stored), `${channelId}|user_token`);
    if (readGeneration(this.readKv("user_token_generation")) !== observedGeneration) {
      return { ok: false, error: "token_generation_changed" };
    }
    this.writeKv("user_token", JSON.stringify({ kid: key.kid, ...envelope } satisfies EncryptedToken));
    this.writeKv("user_token_generation", String(stored.generation));
    this.writeKv("user_token_validated_at", "0");
    this.writeKv("oauth_status", "authorized");
    return { ok: true };
  }

  async getUserAccessToken(): Promise<string> {
    if (this.userTokenPromise) return this.userTokenPromise;
    this.userTokenPromise = this.getValidatedUserAccessToken();
    try { return await this.userTokenPromise; } finally { this.userTokenPromise = null; }
  }

  async getAppAccessToken(): Promise<string> {
    if (this.appTokenPromise) return this.appTokenPromise;
    this.appTokenPromise = this.refreshAppAccessToken();
    try { return await this.appTokenPromise; } finally { this.appTokenPromise = null; }
  }

  async getUserByLogin(login: string): Promise<unknown | null> {
    if (!this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    return this.withAppAccessToken((token) => getUserByLogin(token, this.env.TWITCH_CLIENT_ID!, login));
  }

  async invalidateAppAccessToken(accessToken: string): Promise<boolean> {
    if (typeof accessToken !== "string" || !accessToken) return false;
    const storedValue = this.readKv("app_token");
    const cached = await this.readAppToken(storedValue);
    if (!cached || cached.clientId !== this.env.TWITCH_CLIENT_ID || cached.accessToken !== accessToken) return false;
    return this.ctx.storage.transactionSync(() => {
      if (this.readKv("app_token") !== storedValue) return false;
      this.writeKv("app_token", "null");
      return true;
    });
  }

  getEventSubState(): SubscriptionState {
    const value = parseJson(this.readKv("eventsub_state"));
    const ids = isRecord(value) && Array.isArray(value.ids)
      ? value.ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 128)
      : [];
    const observedIds = isRecord(value) && Array.isArray(value.observedIds)
      ? value.observedIds.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 128)
      : [];
    const secretVersions = isRecord(value) && isRecord(value.secretVersions)
      ? Object.fromEntries(Object.entries(value.secretVersions).filter(([id, version]) => ids.includes(id) &&
        typeof version === "string" && /^[0-9a-f]{64}$/u.test(version))) as Record<string, string>
      : {};
    return {
      ids,
      ...(observedIds.length > 0 ? { observedIds } : {}),
      ...(Object.keys(secretVersions).length > 0 ? { secretVersions } : {})
    };
  }

  getEventSubSyncStatus(): Record<string, unknown> {
    const value = parseJson(this.readKv("eventsub_sync_status"));
    return isRecord(value) ? value : { status: "unknown" };
  }

  setEventSubSyncStatus(value: Record<string, unknown>): void {
    if (!isRecord(value) || typeof value.status !== "string" || value.status.length > 64 ||
        (value.updatedAt !== undefined && (!Number.isSafeInteger(value.updatedAt) || (value.updatedAt as number) < 0))) {
      throw new TypeError("invalid_eventsub_sync_status");
    }
    this.writeKv("eventsub_sync_status", JSON.stringify(value));
  }

  async oauthStatus(): Promise<{ status: "authorized" | "reauthorize" | "not_authorized"; scopes: string[];
    missingScopes: string[] }> {
    const token = await this.readUserToken(this.readKv("channel_id") ?? "");
    const scopes = token?.scopes ?? [];
    const status = token ? "authorized" : this.readKv("oauth_status") === "reauthorize" ? "reauthorize" : "not_authorized";
    return { status, scopes, missingScopes: OAUTH_REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope)) };
  }

  setEventSubState(state: SubscriptionState): void {
    this.writeKv("eventsub_reconcile_generation",
      String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
    this.writeEventSubState(state);
  }

  beginEventSubReconcile(): { generation: number; state: SubscriptionState } | null {
    if (!this.isActivated() || this.isSuspended()) return null;
    const generation = readGeneration(this.readKv("eventsub_reconcile_generation")) + 1;
    this.writeKv("eventsub_reconcile_generation", String(generation));
    return { generation, state: this.getEventSubState() };
  }

  isEventSubReconcileCurrent(generation: number): boolean {
    return Number.isSafeInteger(generation) && generation > 0 && this.isActivated() && !this.isSuspended() &&
      readGeneration(this.readKv("eventsub_reconcile_generation")) === generation;
  }

  persistEventSubState(generation: number, state: SubscriptionState): boolean {
    if (!Number.isSafeInteger(generation) || generation < 1 ||
        !this.isActivated() || this.isSuspended() ||
        readGeneration(this.readKv("eventsub_reconcile_generation")) !== generation) return false;
    this.writeEventSubState(state);
    return true;
  }

  private writeEventSubState(state: SubscriptionState): void {
    if (!isRecord(state) || !Array.isArray(state.ids) ||
        !state.ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 128) ||
        (state.observedIds !== undefined && (!Array.isArray(state.observedIds) ||
          !state.observedIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 128)))) {
      throw new TypeError("invalid_eventsub_state");
    }
    const ids = [...new Set(state.ids)];
    const observedIds = [...new Set(state.observedIds ?? [])].filter((id) => !ids.includes(id));
    const secretVersions = isRecord(state.secretVersions)
      ? Object.fromEntries(Object.entries(state.secretVersions).filter(([id, version]) => ids.includes(id) &&
        typeof version === "string" && /^[0-9a-f]{64}$/u.test(version))) as Record<string, string>
      : {};
    this.writeKv("eventsub_state", JSON.stringify({
      ids,
      ...(observedIds.length > 0 ? { observedIds } : {}),
      ...(Object.keys(secretVersions).length > 0 ? { secretVersions } : {})
    }));
  }

  async onRevocation(type: string, version: string, condition: Record<string, unknown>, status: string,
    subscriptionId: string): Promise<"ignored" | "handled" | "retry"> {
    const pending = parseJson(this.readKv("pending_epoch_invalidation"));
    const operationId = `eventsub-${subscriptionId}`;
    if (isRecord(pending) && typeof pending.operationId === "string") {
      if (!await this.retryPendingEpochInvalidation()) {
        await this.nextWake();
        return "retry";
      }
      if (pending.operationId === operationId) return "handled";
    }
    if (!type || !version || !isRecord(condition) || typeof status !== "string" || !subscriptionId) return "ignored";
    const current = this.getEventSubState();
    if (!(current.ids.includes(subscriptionId) || current.observedIds?.includes(subscriptionId)) ||
        !this.eventSubConditionIsCurrent(type, version, condition)) return "ignored";
    this.setEventSubState({
      ids: current.ids.filter((id) => id !== subscriptionId),
      observedIds: (current.observedIds ?? []).filter((id) => id !== subscriptionId),
      secretVersions: Object.fromEntries(Object.entries(current.secretVersions ?? {}).filter(([id]) =>
        id !== subscriptionId))
    });
    this.writeKv("eventsub_revocation", JSON.stringify({ type, version, condition, status, at: Date.now() }));
    if (status === "authorization_revoked" || status === "user_removed") {
      this.writeKv("pending_epoch_invalidation", JSON.stringify({ operationId }));
      this.writeKv("user_token_generation", String(readGeneration(this.readKv("user_token_generation")) + 1));
      this.writeKv("user_token", "null");
      this.writeKv("user_token_validated_at", "0");
      this.writeKv("channel_active", "false");
      this.writeKv("oauth_status", "reauthorize");
      this.writeKv("eventsub_reconcile_retry", "null");
      this.writeKv("eventsub_reconcile_generation",
        String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
      this.setEventSubSyncStatus({ status: "reauthorize", updatedAt: Date.now() });
      if (await this.retryPendingEpochInvalidation()) return "handled";
      await this.nextWake();
      return "retry";
    }
    this.scheduleEventSubReconcile(status);
    await this.nextWake();
    return "handled";
  }

  hasEventSub(subscriptionId: string, type: string, version: string, condition: Record<string, unknown>): boolean {
    const state = this.getEventSubState();
    return this.isActivated() && typeof subscriptionId === "string" &&
      (state.ids.includes(subscriptionId) || state.observedIds?.includes(subscriptionId) === true) &&
      this.eventSubConditionIsCurrent(type, version, condition);
  }

  async topfiStatus(): Promise<{ status: number; body: TopfiStatusBody }> {
    if (!this.claimTopfiStatusSlot(Date.now())) return { status: 429, body: { error: "rate_limited" } };
    const secret = await this.readTopfiSecret();
    if (!secret) return { status: 503, body: { error: "topfi_not_configured" } };
    const startedAt = performance.now();
    try {
      const response = await fetch(`${secret.origin}/api/v1/status`, {
        method: "GET",
        headers: { "X-API-Key": secret.apiKey },
        redirect: "manual",
        signal: AbortSignal.timeout(3_000)
      });
      if (response.status !== 200 || response.type === "opaqueredirect") {
        return { status: 502, body: invalidTopfiStatusBody(performance.now() - startedAt) };
      }
      let data: unknown;
      try { data = await response.json() as unknown; } catch {
        return { status: 502, body: invalidTopfiStatusBody(performance.now() - startedAt) };
      }
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      if (!isTopfiStatusPayload(data)) return { status: 502, body: invalidTopfiStatusBody(latencyMs) };
      return {
        status: 200,
        body: {
          ready: data.ready,
          reason: normalizeTopfiStatusReason(data.reason),
          busy: data.busy,
          budget: { available: data.budget.available },
          latency_ms: latencyMs
        }
      };
    } catch {
      return {
        status: 502,
        body: { error: "topfi_status_failed", latency_ms: Math.max(0, Math.round(performance.now() - startedAt)) }
      };
    }
  }

  async ingest(
    type: unknown,
    version: unknown,
    messageId: unknown,
    firstDeliveryTs: unknown,
    event: unknown,
    opts: unknown = {}
  ): Promise<"invalid_input" | "suspended" | "duplicate" | "accepted" | "silent" | "unsubscribed"> {
    if (!isEventType(type) || version !== EVENT_VERSIONS[type] || typeof messageId !== "string" ||
        messageId.length === 0 || messageId.length > 256 || !Number.isSafeInteger(firstDeliveryTs) ||
        (firstDeliveryTs as number) <= 0 || !isRecord(event) || !isRecord(opts)) return "invalid_input";
    if ((opts.isTest !== undefined && typeof opts.isTest !== "boolean") ||
        (opts.runFx !== undefined && typeof opts.runFx !== "boolean") ||
        (opts.forceChoice !== undefined && (!Number.isInteger(opts.forceChoice) || (opts.forceChoice as number) < 0)) ||
        (opts.forceRuleId !== undefined && (!Number.isInteger(opts.forceRuleId) || (opts.forceRuleId as number) <= 0)) ||
      (opts.eventSub !== undefined && (!isRecord(opts.eventSub) || typeof opts.eventSub.subscriptionId !== "string" ||
        !isRecord(opts.eventSub.condition))) ||
      Object.keys(opts).some((key) => !["isTest", "forceChoice", "forceRuleId", "runFx", "eventSub"].includes(key))) {
      return "invalid_input";
    }
    if (this.isSuspended()) return "suspended";
    const channelId = this.readKv("channel_id");
    const targetId = type === "channel.raid" ? event.to_broadcaster_user_id : event.broadcaster_user_id;
    if (opts.eventSub !== undefined) {
      const metadata = opts.eventSub as { subscriptionId: string; condition: Record<string, unknown> };
      if (!this.isActivated() || !channelId || targetId !== channelId ||
          !eventSubConditionMatches(type, channelId, metadata.condition) ||
          !this.hasEventSub(metadata.subscriptionId, type, version, metadata.condition)) return "unsubscribed";
    }
    if (channelId && isEventSubType(type) && targetId !== channelId) return "invalid_input";
    const now = Date.now();
    const isTest = opts.isTest === true;
    const isStreamStatus = type === "stream.online" || type === "stream.offline";
    if (!isTest && type === "channel.follow" && this.ctx.storage.sql.exec<{ message_id: string }>(
      "SELECT message_id FROM seen_id WHERE message_id = ?", messageId
    ).toArray().length === 0) await this.completeFollowWave(now);
    const inputOptions = {
      isTest,
      runFx: opts.runFx === true,
      ...(typeof opts.forceChoice === "number" ? { forceChoice: opts.forceChoice } : {}),
      ...(typeof opts.forceRuleId === "number" ? { forceRuleId: opts.forceRuleId } : {})
    };
    const actor = getEventActor(event, type);
    const blocked = !isStreamStatus && this.isBlockedActor(actor);
    let outcome: string = "accepted";
    this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.sql.exec<{ message_id: string }>(
        "SELECT message_id FROM seen_id WHERE message_id = ?", messageId
      ).toArray().length > 0) {
        outcome = "duplicate";
        return;
      }
      if (type === "channel.chat.message" && this.hasEnabledChatRule() === false) {
        outcome = "silent";
        return;
      }
      if (!isTest && isStreamStatus) this.recordStreamStatus(type, event, now, firstDeliveryTs as number);
      const followReason = !isTest && type === "channel.follow" ? this.recordFollowWave(now, actor.id) : null;
      const systemReason = isTest || isStreamStatus ? null : this.systemFilter(type, event, actor, now) ?? followReason;
      const matched = isStreamStatus ? null : systemReason ? null : this.matchRule(type, event, blocked, opts);
      if (matched?.kind === "silent") {
        outcome = "silent";
        return;
      }
      const seq = this.ctx.storage.sql.exec<{ seq: number }>(
        "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM event"
      ).one().seq;
      const nowRow = now;
      let status: EventStatus = "ignored";
      let ruleId: number | null = null;
      let choiceIndex: number | null = null;
      let priority = 0;
      let plan: Record<string, unknown> | null = null;
      let render: Record<string, unknown> | null = null;
      if (isStreamStatus) {
        status = "done";
      } else if (systemReason) {
        render = { fx: [{ type: "system", reason: systemReason }] };
      } else if (!matched || matched.kind === "none") {
        render = { fx: [{ type: "system", reason: "no_fallback" }] };
      } else if (matched.kind === "cooldown") {
        status = "cooldown";
        ruleId = matched.rule.id;
        render = { fx: [{ type: "system", reason: "cooldown" }] };
      } else {
        ruleId = matched.rule.id;
        choiceIndex = matched.choiceIndex;
        priority = matched.rule.priority;
        plan = {
          rule_id: matched.rule.id,
          choice_index: matched.choiceIndex,
          ctx: { blocked },
          actions: matched.actions,
          text_override: matched.rule.text_override,
          ...(inputOptions.isTest ? { opts: inputOptions } : {})
        };
        const actions = matched.actions;
        const hasAlert = actions.some((action) => action.type === "alert" || action.type === "topfi");
        const onlyIgnore = actions.length > 0 && actions.every((action) => action.type === "ignore");
        if (onlyIgnore) status = "ignored";
        else if (hasAlert) status = "queued";
        else status = "done";
        if (actions.some((action) => action.type !== "ignore")) this.writeCooldown(matched.cooldown);
      }
      if (!isTest && !isStreamStatus) this.bumpBasicHistory(type, actor, event, now);
      const payload = JSON.stringify(event);
      this.ctx.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, user_id, user_login, user_name,
          received_at, occurred_at, status, phase, rule_id, choice_index, blocked, is_test, opts, priority,
          fx_pending, payload, plan, render)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        seq, messageId, type, version, actor.id, actor.login, actor.name, nowRow, firstDeliveryTs as number,
        status, null, ruleId, choiceIndex, blocked ? 1 : 0, isTest ? 1 : 0,
        isTest ? JSON.stringify(inputOptions) : null, priority, payload,
        plan ? JSON.stringify(plan) : null, render ? JSON.stringify(render) : null
      );
      this.ctx.storage.sql.exec("INSERT INTO seen_id (message_id, seen_at) VALUES (?, ?)", messageId, now);
      if (status === "queued") this.enforceQueueLimit(seq, priority, now);
    });
    if (outcome !== "duplicate" && outcome !== "silent") await this.nextWake(now);
    return outcome as "duplicate" | "accepted" | "silent";
  }

  async eventStatuses(seqs: number[]): Promise<string[]> {
    this.requireTestMode();
    if (seqs.length === 0) return [];
    const placeholders = seqs.map(() => "?").join(",");
    return this.ctx.storage.sql.exec<{ seq: number; status: string }>(
      `SELECT seq, status FROM event WHERE seq IN (${placeholders}) ORDER BY seq`, ...seqs
    ).toArray().map((row) => `${row.seq}:${row.status}`);
  }

  async eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE message_id = ?", messageId)
      .toArray()[0] ?? null;
  }

  async validateStoredUserTokenForTest(accessToken: string, generation: number): Promise<void> {
    this.requireTestMode();
    await this.validateStoredUserToken(accessToken, generation);
  }

  async validateCurrentUserTokenForTest(): Promise<string | null> {
    this.requireTestMode();
    try { await this.getUserAccessToken(); return null; } catch (error) {
      return error instanceof Error ? error.message : "user_token_validation_failed";
    }
  }

  async streamSnapshotForTest(): Promise<{
    live: boolean | null; session_id: number | null; fetched_at: number | null;
    transition_at: number | null;
    sessions: Array<{ id: number; started_at: number; ended_at: number | null }>;
  }> {
    this.requireTestMode();
    const state = parseJson(this.readKv("channel_state"));
    return {
      live: isRecord(state) && typeof state.live === "boolean" ? state.live : null,
      session_id: isRecord(state) && Number.isSafeInteger(state.session_id) ? state.session_id as number : null,
      fetched_at: isRecord(state) && Number.isSafeInteger(state.fetched_at) ? state.fetched_at as number : null,
      transition_at: Number(this.readKv("stream_transition_at")) || null,
      sessions: this.ctx.storage.sql.exec<{ id: number; started_at: number; ended_at: number | null }>(
        "SELECT id, started_at, ended_at FROM session ORDER BY id"
      ).toArray()
    };
  }

  async setUserValidatedAtForTest(at: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(at) || at < 0) throw new TypeError("invalid_validation_timestamp");
    this.writeKv("user_token_validated_at", String(at));
  }

  async statsForTest(): Promise<Array<{ session_id: number; event_type: string; n: number; amount: number }>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ session_id: number; event_type: string; n: number; amount: number }>(
      "SELECT session_id, event_type, n, amount FROM stat ORDER BY session_id, event_type"
    ).toArray();
  }

  async setFollowWaveFixtureForTest(input: {
    threshold: number; windowS: number; recentAt: number[];
    wave: { active: boolean; ignored: number; started_at: number; below_since: number | null };
  }): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(input.threshold) || input.threshold < 1 || input.threshold > 1_000 ||
        !Number.isSafeInteger(input.windowS) || input.windowS < 1 || input.windowS > 3_600 ||
        !Array.isArray(input.recentAt) || !input.recentAt.every((at) => Number.isSafeInteger(at) && at > 0)) {
      throw new TypeError("invalid_follow_wave_fixture");
    }
    const config = parseJson(this.readKv("config"));
    const current = isRecord(config) ? config : {};
    this.writeKv("config", JSON.stringify({ ...current, follow_wave: { threshold: input.threshold, window_s: input.windowS } }));
    this.ctx.storage.sql.exec("DELETE FROM recent WHERE event_type = 'channel.follow'");
    for (const at of input.recentAt) {
      this.ctx.storage.sql.exec("INSERT INTO recent (event_type, user_id, at_ms) VALUES ('channel.follow', NULL, ?)", at);
    }
    this.writeKv("follow_wave", JSON.stringify(input.wave));
  }

  async setBlockTermsForTest(terms: string[]): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(terms) || !terms.every((term) => typeof term === "string" && term.length <= 100)) {
      throw new TypeError("invalid_block_terms_fixture");
    }
    this.writeKv("block_terms", JSON.stringify(terms));
  }

  async followWaveForTest(): Promise<{ active: boolean; ignored: number; started_at: number; below_since: number | null }> {
    this.requireTestMode();
    return this.readFollowWave();
  }

  async scheduleAlarmForTest(at: number): Promise<void> {
    this.requireTestMode();
    await this.ctx.storage.setAlarm(at);
  }

  async getAlarmForTest(): Promise<number | null> {
    this.requireTestMode();
    return this.ctx.storage.getAlarm();
  }

  async deleteAlarmForTest(): Promise<void> {
    this.requireTestMode();
    await this.ctx.storage.deleteAlarm();
  }

  ownerHelloAtForTest(role: SocketAttachment["role"]): number | null {
    this.requireTestMode();
    const owner = this.getOwner(role);
    return owner ? readAttachment(owner).helloAt : null;
  }

  async trim(now: number): Promise<number> {
    return this.trimRows(now);
  }

  async ensureSeeded(): Promise<void> {
    const seeded = this.readKv("seeded");
    if (seeded === "true") return;
    const imageBytes = await this.copyDefaultAsset("default/standard.png", "image/png");
    const soundBytes = await this.copyDefaultAsset("default/standard.mp3", "audio/mpeg");
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      if (this.readKv("seeded") === "true") return;
      this.seedMedia(now, imageBytes, soundBytes);
      const standardId = this.insertAlert("Standard", standardDocument(), now);
      const raidId = this.insertAlert("Raid", raidDocument(), now);
      const waveId = this.insertAlert("Follow-Welle", followWaveDocument(), now);
      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO user_list (name, system) VALUES ('blocklist', 1)");
      this.seedFallbackRules(now, standardId, raidId, waveId);
      this.writeKv("config", JSON.stringify({
        install_at: now,
        timezone: "Europe/Berlin",
        queue_max: 20,
        chat_global_cap_per_min: 10,
        alert_box: { preset: "16:9", w: 1920, h: 1080 },
        platform_gift_user_id: null,
        suppress_anonymous_gifts: false,
        follow_wave: { threshold: 10, window_s: 60 }
      }));
      this.writeKv("voice_default", JSON.stringify({ provider: "google", voice: "de-DE-Neural2-B" }));
      this.writeKv("block_terms", "[]");
      this.writeKv("topfi", JSON.stringify({ enabled: true, embed: { x: 1245, foot: 818, size: 510, subtitles: true } }));
      this.writeKv("topfi_posts", "[]");
      this.writeKv("webhook_targets", "[]");
      this.writeKv("follow_wave", JSON.stringify({ active: false, ignored: 0, started_at: now, below_since: null }));
      this.writeKv("cleanup_next_at", String(now + CLEANUP_INTERVAL_MS));
      this.writeKv("seeded", "true");
    });
  }

  async inspectSchema(): Promise<{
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
  }> {
    this.requireTestMode();
    const tables = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
    ).toArray().map((row) => row.name);
    const indexes = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).toArray().map((row) => row.name);
    const indexDefinitions = Object.fromEntries(this.ctx.storage.sql.exec<{ name: string; sql: string }>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).toArray().map((row) => [row.name, row.sql]));
    const fallbackRows = this.ctx.storage.sql.exec<{ event_type: string; count: number }>(
      "SELECT event_type, COUNT(*) AS count FROM rule WHERE is_fallback = 1 GROUP BY event_type ORDER BY event_type"
    ).toArray();
    return {
      tables,
      indexes,
      indexDefinitions,
      fallbackCounts: Object.fromEntries(fallbackRows.map((row) => [row.event_type, row.count])),
      alertNames: this.ctx.storage.sql.exec<{ name: string }>("SELECT name FROM alert ORDER BY id")
        .toArray().map((row) => row.name),
      schemaVersion: this.readKv("schema_version"),
      seededAlerts: this.ctx.storage.sql.exec<{ name: string; doc: string }>(
        "SELECT name, doc FROM alert ORDER BY id"
      ).toArray(),
      soundMetadata: this.ctx.storage.sql.exec<{ mime: string; duration_ms: number | null }>(
        "SELECT mime, duration_ms FROM media WHERE r2_key = 'default/standard.mp3'"
      ).toArray()[0] ?? null,
      eventColumns: this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(event)")
        .toArray().map((row) => row.name),
      ruleColumns: this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(rule)")
        .toArray().map((row) => row.name)
    };
  }

  async runMigrationsForTest(): Promise<void> {
    this.requireTestMode();
    this.runMigrations();
  }

  async insertFixtureEvents(options: FixtureEventOptions): Promise<{ seqs: number[]; rejected: boolean }> {
    this.requireTestMode();
    if (!Number.isInteger(options.count) || options.count < 0 || options.count > 1_000) throw new RangeError("fixture_count");
    const seqs: number[] = [];
    try {
      this.ctx.storage.transactionSync(() => {
        for (let index = 0; index < options.count; index += 1) {
          const nextSeq = this.ctx.storage.sql.exec<{ next_seq: number }>(
            "SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM event"
          ).toArray()[0]?.next_seq ?? 1;
          const messageId = `fixture-${nextSeq}`;
          this.ctx.storage.sql.exec(
          `INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, phase,
              started_seen, deadline_at, next_try_at, fx_pending, fx_due_at, payload)
             VALUES (?, ?, 'alertwerk.test', '1', ?, 0, ?, ?, ?, ?, ?, ?, ?, '{}')`,
            nextSeq, messageId, options.receivedAt ?? 0, options.status, options.phase ?? null,
            options.startedSeen ? 1 : 0, options.deadlineAt ?? null, options.nextTryAt ?? null,
            options.fxPending ? 1 : 0, options.fxDueAt ?? null
          );
          seqs.push(nextSeq);
        }
      });
      return { seqs, rejected: false };
    } catch {
      return { seqs: [], rejected: true };
    }
  }

  private runMigrations(): void {
    const kvExists = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'"
    ).toArray().length > 0;
    const storedVersion = Number(kvExists ? this.readKv("schema_version") ?? 0 : 0);
    if (!Number.isSafeInteger(storedVersion) || storedVersion < 0 || storedVersion > SCHEMA_VERSION) {
      throw new Error("invalid_schema_version");
    }
    runVersionedMigrations(storedVersion, MIGRATIONS, (migration) => {
      this.ctx.storage.transactionSync(() => {
        for (const statement of migration.statements) this.ctx.storage.sql.exec(statement);
        this.writeKv("schema_version", String(migration.version));
      });
    });
  }

  private seedMedia(now: number, imageBytes: number, soundBytes: number): void {
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO media (id, r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
       VALUES (1, 'default/standard.png', 'image', 'image/png', ?, NULL, 256, 256, 'Standard', ?)`, imageBytes, now
    );
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO media (id, r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
       VALUES (2, 'default/standard.mp3', 'audio', 'audio/mpeg', ?, 600, NULL, NULL, 'Standard-Sound', ?)`, soundBytes, now
    );
  }

  private seedFallbackRules(now: number, standardId: number, raidId: number, waveId: number): void {
    const actionsByType = new Map<EventType, { actions: unknown[]; cooldown: number; scope: "rule" | "user" }>();
    actionsByType.set("channel.raid", { actions: [{ type: "alert", alert_id: raidId }], cooldown: 600, scope: "user" });
    actionsByType.set("channel.follow", { actions: [{ type: "alert", alert_id: standardId }], cooldown: 86_400, scope: "user" });
    actionsByType.set("alertwerk.follow_wave", { actions: [{ type: "alert", alert_id: waveId }], cooldown: 0, scope: "rule" });
    for (const type of EVENT_TYPES_TO_SEED) {
      if (!actionsByType.has(type)) {
        const shouldIgnore = type === "channel.shoutout.create" || type === "channel.hype_train.progress" ||
          type === "channel.chat.message";
        actionsByType.set(type, {
          actions: shouldIgnore ? [{ type: "ignore", count_as: null }] : [{ type: "alert", alert_id: standardId }],
          cooldown: 0,
          scope: "rule"
        });
      }
    }
    for (const [eventType, seed] of actionsByType) {
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO rule
          (event_type, position, enabled, name, conditions, cooldown_s, cooldown_scope, is_fallback,
           always_actions, choices, updated_at)
         VALUES (?, ?, 1, 'Sonst', '{"v":1,"all":[]}', ?, ?, 1, ?, '[]', ?)`,
        eventType, eventType === "channel.bits.use" ? 1 : 0, seed.cooldown, seed.scope, JSON.stringify(seed.actions), now
      );
    }
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO rule
        (event_type, position, enabled, name, conditions, cooldown_s, cooldown_scope, is_fallback,
         always_actions, choices, updated_at)
       VALUES ('channel.bits.use', 0, 1, 'Cheer-Duplikat ignorieren',
         '{"v":1,"all":[{"field":"twitch.type","op":"eq","value":"cheer"}]}', 0, 'rule', 0,
         '[{"type":"ignore","count_as":null}]', '[]', ?)`, now
    );
  }

  private insertAlert(name: string, doc: AlertDocument, now: number): number {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO alert (name, doc, updated_at) VALUES (?, ?, ?)", name, JSON.stringify(doc), now
    );
    return this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM alert WHERE name = ?", name).toArray()[0]!.id;
  }

  private async copyDefaultAsset(key: string, mime: string): Promise<number> {
    const existing = await this.env.MEDIA.get(key);
    if (existing) return existing.size;
    const asset = await this.env.ASSETS.fetch(`https://alertwerk-assets.invalid/${key}`);
    if (!asset.ok) throw new Error(`Missing starter asset: ${key}`);
    const bytes = await asset.arrayBuffer();
    await this.env.MEDIA.put(key, bytes, { httpMetadata: { contentType: mime } });
    return bytes.byteLength;
  }

  private async nextWake(now = Date.now()): Promise<void> {
    if (this.isSuspended()) {
      if (this.hasPendingEpochInvalidation()) await this.ctx.storage.setAlarm(now + CLEANUP_INTERVAL_MS);
      else await this.ctx.storage.deleteAlarm();
      return;
    }
    const holder = this.readStageHolder();
    const queue = this.queuedWork();
    const cleanupAt = Number(this.readKv("cleanup_next_at")) || now + CLEANUP_INTERVAL_MS;
    const reconcile = parseJson(this.readKv("eventsub_reconcile_retry"));
    const next = computeNextAlarm(now, {
      holderDeadline: holder?.deadline_at,
      followWaveEnd: this.followWaveEndAt(),
      queued: queue,
      retryAt: this.isActivated() && isRecord(reconcile) && Number.isSafeInteger(reconcile.nextAt)
        ? reconcile.nextAt as number : null,
      cleanupAt
    });
    if (next == null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }

  private async retryPendingEpochInvalidation(): Promise<boolean> {
    const pending = parseJson(this.readKv("pending_epoch_invalidation"));
    const channelId = this.readKv("channel_id");
    if (!isRecord(pending) || typeof pending.operationId !== "string" || !channelId) return true;
    return retryEpochInvalidation(
      () => this.env.DIRECTORY.getByName("directory").bumpEpochOnce(channelId, pending.operationId as string),
      () => {
        const current = parseJson(this.readKv("pending_epoch_invalidation"));
        if (isRecord(current) && current.operationId === pending.operationId) {
          this.writeKv("pending_epoch_invalidation", "null");
        }
      }
    );
  }

  private hasPendingEpochInvalidation(): boolean {
    const pending = parseJson(this.readKv("pending_epoch_invalidation"));
    return isRecord(pending) && typeof pending.operationId === "string";
  }

  private isActivated(): boolean {
    const state = this.readKv("channel_active");
    return this.readKv("channel_id") !== null && (state === null || state === "true");
  }

  private scheduleEventSubReconcile(reason: string): void {
    const current = parseJson(this.readKv("eventsub_reconcile_retry"));
    const attempt = isRecord(current) && Number.isSafeInteger(current.attempt)
      ? Math.max(0, Math.min(EVENTSUB_RECONCILE_DELAYS.length, current.attempt as number)) : 0;
    if (attempt >= EVENTSUB_RECONCILE_DELAYS.length) return;
    this.writeKv("eventsub_reconcile_retry", JSON.stringify({
      attempt,
      nextAt: Date.now() + EVENTSUB_RECONCILE_DELAYS[attempt]!,
      reason: reason.slice(0, 64)
    }));
    this.setEventSubSyncStatus({ status: "retrying", updatedAt: Date.now() });
  }

  private async retryEventSubReconcile(now: number): Promise<void> {
    const retry = parseJson(this.readKv("eventsub_reconcile_retry"));
    if (!isRecord(retry) || !Number.isSafeInteger(retry.attempt) || !Number.isSafeInteger(retry.nextAt) ||
        (retry.nextAt as number) > now || this.appTokenOnly || !this.isActivated() || this.isSuspended()) return;
    const attempt = retry.attempt as number;
    const base = this.env.PUBLIC_BASE_URL;
    let callback: string | null = null;
    try {
      const url = new URL(base ?? "");
      if (url.protocol === "https:" && (url.port === "" || url.port === "443") &&
          url.pathname === "/" && !url.search && !url.hash) callback = `${url.origin}/eventsub`;
    } catch { /* Local HTTP development does not register live subscriptions. */ }
    if (!callback || !isValidEventSubSecret(this.env.EVENTSUB_SECRET) || !this.env.TWITCH_CLIENT_ID) {
      this.writeKv("eventsub_reconcile_retry", "null");
      this.setEventSubSyncStatus({ status: "skipped_local", updatedAt: now });
      return;
    }
    this.writeKv("eventsub_reconcile_retry", JSON.stringify({
      attempt: attempt + 1,
      nextAt: now + EVENTSUB_RECONCILE_DELAYS[Math.min(attempt, EVENTSUB_RECONCILE_DELAYS.length - 1)]!,
      reason: typeof retry.reason === "string" ? retry.reason : "revocation"
    }));
    const channelId = this.readKv("channel_id");
    if (!channelId) return;
    try {
      const reconciliation = this.beginEventSubReconcile();
      if (!reconciliation) return;
      const result = await this.withAppAccessToken((appToken) => reconcileEventSubSubscriptions({
        channelId,
        appToken,
        clientId: this.env.TWITCH_CLIENT_ID!,
        callback: callback!,
        secret: this.env.EVENTSUB_SECRET!,
        state: this.getEventSubState(),
        isCurrent: () => this.isEventSubReconcileCurrent(reconciliation.generation),
        persistState: (state) => this.persistEventSubState(reconciliation.generation, state)
      }));
      this.writeKv("eventsub_reconcile_retry", "null");
      this.setEventSubSyncStatus({
        status: "ok", updatedAt: Date.now(), created: result.created, removed: result.removed,
        subscriptionCount: result.state.ids.length
      });
    } catch {
      if (!this.isActivated() || this.isSuspended()) {
        this.writeKv("eventsub_reconcile_retry", "null");
        return;
      }
      const nextAttempt = attempt + 1;
      if (nextAttempt >= EVENTSUB_RECONCILE_DELAYS.length) {
        this.writeKv("eventsub_reconcile_retry", "null");
        this.setEventSubSyncStatus({ status: "failed", updatedAt: Date.now() });
      } else {
        this.writeKv("eventsub_reconcile_retry", JSON.stringify({
          attempt: nextAttempt,
          nextAt: Date.now() + EVENTSUB_RECONCILE_DELAYS[nextAttempt]!,
          reason: typeof retry.reason === "string" ? retry.reason : "revocation"
        }));
      }
    }
  }

  private queuedWork(): AlarmWork["queued"] {
    const oldest = this.ctx.storage.sql.exec<{ received_at: number }>(
      "SELECT received_at FROM event WHERE status = 'queued' ORDER BY received_at ASC LIMIT 1"
    ).toArray();
    if (oldest.length === 0) return null;
    return {
      oldestReceivedAt: oldest[0]!.received_at,
      deliverable: this.readStageHolder() === null && this.getOwner("overlay") !== null
    };
  }

  private advanceDueTransitions(now: number): void {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "UPDATE event SET status = 'expired' WHERE status = 'queued' AND received_at <= ?",
        now - QUEUE_TTL_MS
      );
      this.ctx.storage.sql.exec(
        `UPDATE event
         SET status = CASE
           WHEN status = 'playing' AND started_seen = 1 THEN 'failed'
           WHEN status = 'playing' THEN 'expired'
           WHEN status = 'delegating' THEN 'failed'
           ELSE status
         END,
         phase = NULL,
         deadline_at = NULL,
         next_try_at = NULL
         WHERE deadline_at IS NOT NULL AND deadline_at <= ?`,
        now
      );
    });
  }

  private trimRows(now: number): number {
    let removed = 0;
    this.ctx.storage.transactionSync(() => {
      removed = this.ctx.storage.sql.exec(
        `DELETE FROM event
         WHERE seq NOT IN (SELECT seq FROM event ORDER BY seq DESC LIMIT 500)
           AND status NOT IN ('queued','playing','pending_eval','delegating')
           AND deadline_at IS NULL AND next_try_at IS NULL AND fx_pending = 0`
      ).rowsWritten;
      this.ctx.storage.sql.exec("DELETE FROM seen_id WHERE seen_at < ?", now - SEEN_ID_TTL_MS);
      this.ctx.storage.sql.exec("DELETE FROM sub_merge WHERE first_received_at < ?", now - SUB_MERGE_TTL_MS);
      this.ctx.storage.sql.exec("DELETE FROM recent WHERE at_ms < ?", now - RECENT_TTL_MS);
      this.ctx.storage.sql.exec(
        "DELETE FROM recent WHERE rowid IN (SELECT rowid FROM recent ORDER BY at_ms DESC LIMIT -1 OFFSET 5000)"
      );
      this.ctx.storage.sql.exec("DELETE FROM user_cache WHERE fetched_at < ?", now - USER_CACHE_TTL_MS);
      this.ctx.storage.sql.exec("DELETE FROM cooldown WHERE until_ms < ?", now);
    });
    return removed;
  }

  private readStageHolder(): StageHolderRow | null {
    return this.ctx.storage.sql.exec<StageHolderRow>(
      "SELECT seq, status, phase, deadline_at FROM event WHERE deadline_at IS NOT NULL LIMIT 1"
    ).toArray()[0] ?? null;
  }

  private readKv(key: string): string | null {
    return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null;
  }

  private eventSubConditionIsCurrent(type: string, version: string, condition: Record<string, unknown>): boolean {
    const channelId = this.readKv("channel_id");
    return Boolean(channelId && EVENTSUB_DEFINITIONS.some((definition) =>
      definition.type === type && definition.version === version) && eventSubConditionMatches(type, channelId, condition));
  }

  private readAdminConfig(): Record<string, unknown> & { suspended: boolean } {
    const parsed = parseJson(this.readKv("admin"));
    const admin = isRecord(parsed) ? parsed : {};
    return { ...admin, suspended: admin.suspended === true };
  }

  private isSuspended(): boolean {
    return this.readAdminConfig().suspended;
  }

  private readLinkGenerations(): LinkGenerations {
    const parsed = parseJson(this.readKv("link_gen"));
    const value = isRecord(parsed) ? parsed : {};
    return {
      overlay: validGeneration(value.overlay),
      goal: validGeneration(value.goal),
      stage: validGeneration(value.stage)
    };
  }

  private async readTopfiSecret(): Promise<TopfiSecret | null> {
    const parsed = parseJson(this.readKv("topfi_secret"));
    if (!isRecord(parsed) || typeof parsed.kid !== "string" || typeof parsed.iv !== "string" ||
        typeof parsed.ct !== "string") return null;
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS).find((candidate) => candidate.kid === parsed.kid);
    if (!key) return null;
    const channelId = this.readKv("channel_id");
    if (!channelId) return null;
    return decryptTopfiSecret(key.bytes, { iv: parsed.iv, ct: parsed.ct }, channelId,
      this.env.TOPFI_ALLOWED_ORIGINS);
  }

  private async readUserToken(channelId: string): Promise<UserToken | null> {
    const parsed = parseJson(this.readKv("user_token"));
    if (!isRecord(parsed) || typeof parsed.kid !== "string" || typeof parsed.iv !== "string" ||
        typeof parsed.ct !== "string") return null;
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS).find((candidate) => candidate.kid === parsed.kid);
    if (!key) return null;
    try {
      const value: unknown = JSON.parse(await decryptAesGcm(key.bytes, { iv: parsed.iv, ct: parsed.ct },
        `${channelId}|user_token`));
      if (!isRecord(value) || typeof value.accessToken !== "string" || typeof value.refreshToken !== "string" ||
          !Number.isSafeInteger(value.expiresAt) || !Array.isArray(value.scopes) ||
          !value.scopes.every((scope) => typeof scope === "string") || !Number.isSafeInteger(value.generation)) return null;
      return value as unknown as UserToken;
    } catch { return null; }
  }

  private async refreshUserAccessToken(): Promise<UserToken> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.env.TWITCH_CLIENT_ID || !this.env.TWITCH_CLIENT_SECRET) {
      throw new Error("user_token_unavailable");
    }
    const before = await this.readUserToken(channelId);
    if (!before) throw new Error("user_token_unavailable");
    if (readGeneration(this.readKv("user_token_generation")) !== before.generation) {
      const latest = await this.readUserToken(channelId);
      if (!latest || readGeneration(this.readKv("user_token_generation")) !== latest.generation) {
        throw new Error("user_token_unavailable");
      }
      return latest;
    }
    if (before.expiresAt > Date.now() + 60_000) return before;
    let refreshed: UserToken;
    try {
      refreshed = await refreshUserToken({
        clientId: this.env.TWITCH_CLIENT_ID,
        clientSecret: this.env.TWITCH_CLIENT_SECRET,
        refreshToken: before.refreshToken,
        generation: before.generation
      });
    } catch (error) {
      if (error instanceof Error && error.message === "twitch_token_revoked") {
        const cleared = await this.invalidateStoredUserToken(channelId, before.generation);
        if (!cleared) {
          const latest = await this.readUserToken(channelId);
          if (latest && readGeneration(this.readKv("user_token_generation")) === latest.generation) {
            return latest;
          }
        }
      }
      throw error;
    }
    if (readGeneration(this.readKv("user_token_generation")) !== before.generation) {
      const current = await this.readUserToken(channelId);
      if (!current || readGeneration(this.readKv("user_token_generation")) !== current.generation) {
        throw new Error("user_token_unavailable");
      }
      return current;
    }
    const token: UserToken = {
      ...refreshed,
      scopes: refreshed.scopes.length > 0 ? refreshed.scopes : before.scopes,
      generation: before.generation + 1
    };
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS)[0];
    if (!key) throw new Error("token_encryption_not_configured");
    const envelope = await encryptAesGcm(key.bytes, JSON.stringify(token), `${channelId}|user_token`);
    if (readGeneration(this.readKv("user_token_generation")) === before.generation) {
      this.writeKv("user_token", JSON.stringify({ kid: key.kid, ...envelope } satisfies EncryptedToken));
      this.writeKv("user_token_generation", String(token.generation));
      this.writeKv("user_token_validated_at", "0");
      return token;
    }
    const latest = await this.readUserToken(channelId);
    if (!latest || readGeneration(this.readKv("user_token_generation")) !== latest.generation) {
      throw new Error("user_token_unavailable");
    }
    return latest;
  }

  private async getValidatedUserAccessToken(): Promise<string> {
    const channelId = this.readKv("channel_id");
    if (!channelId) throw new Error("user_token_unavailable");
    const token = await this.refreshUserAccessToken();
    const validatedAt = Number(this.readKv("user_token_validated_at")) || 0;
    if (Date.now() - validatedAt >= TOKEN_REVALIDATION_INTERVAL_MS) {
      await this.validateStoredUserToken(token.accessToken, token.generation);
    }
    const latest = await this.readUserToken(channelId);
    if (latest && readGeneration(this.readKv("user_token_generation")) === latest.generation) {
      return latest.accessToken;
    }
    return token.accessToken;
  }

  private async validateStoredUserToken(accessToken: string, generation: number): Promise<void> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    const token = await this.readUserToken(channelId);
    if (!token) throw new Error("user_token_unavailable");
    if (token.generation !== generation || token.accessToken !== accessToken ||
        readGeneration(this.readKv("user_token_generation")) !== generation) return;
    let validation: Awaited<ReturnType<typeof validateUserToken>>;
    try { validation = await validateUserToken(accessToken); } catch (error) {
      if (error instanceof Error && error.message === "twitch_token_revoked") {
        if (!await this.invalidateStoredUserToken(channelId, generation)) return;
      }
      throw error;
    }
    if (validation.clientId !== this.env.TWITCH_CLIENT_ID || validation.userId !== channelId ||
        OAUTH_REQUIRED_SCOPES.some((scope) => !validation.scopes.includes(scope))) {
      if (!await this.invalidateStoredUserToken(channelId, generation)) return;
      throw new Error("user_token_reauthorize");
    }
    if (readGeneration(this.readKv("user_token_generation")) !== generation) return;
    this.writeKv("user_token_validated_at", String(Date.now()));
  }

  private async invalidateStoredUserToken(channelId: string, generation: number): Promise<boolean> {
    const cleared = this.ctx.storage.transactionSync(() => {
      if (readGeneration(this.readKv("user_token_generation")) !== generation) return false;
      this.writeKv("pending_epoch_invalidation", JSON.stringify({ operationId: `user-token-${channelId}-${generation}` }));
      this.writeKv("user_token_generation", String(generation + 1));
      this.writeKv("user_token", "null");
      this.writeKv("user_token_validated_at", "0");
      this.writeKv("channel_active", "false");
      this.writeKv("oauth_status", "reauthorize");
      this.writeKv("eventsub_reconcile_retry", "null");
      this.writeKv("eventsub_reconcile_generation",
        String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
      this.setEventSubSyncStatus({ status: "reauthorize", updatedAt: Date.now() });
      return true;
    });
    if (!cleared) return false;
    const invalidationComplete = await this.retryPendingEpochInvalidation();
    await this.nextWake();
    if (!invalidationComplete) throw new Error("epoch_invalidation_pending");
    return true;
  }

  private async refreshAppAccessToken(): Promise<string> {
    if (!this.env.TWITCH_CLIENT_ID || !this.env.TWITCH_CLIENT_SECRET) throw new Error("twitch_credentials_missing");
    const cached = await this.readAppToken();
    if (cached && cached.clientId === this.env.TWITCH_CLIENT_ID && cached.expiresAt > Date.now() + 60_000) {
      return cached.accessToken;
    }
    const token = await createAppAccessToken(this.env.TWITCH_CLIENT_ID, this.env.TWITCH_CLIENT_SECRET);
    const channelId = this.readKv("channel_id") ?? "application";
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS)[0];
    if (!key) throw new Error("token_encryption_not_configured");
    const stored: StoredAppToken = { ...token, clientId: this.env.TWITCH_CLIENT_ID };
    const envelope = await encryptAesGcm(key.bytes, JSON.stringify(stored), `${channelId}|app_token`);
    this.writeKv("app_token", JSON.stringify({ kid: key.kid, ...envelope } satisfies EncryptedToken));
    return token.accessToken;
  }

  private async withAppAccessToken<T>(operation: (token: string) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.getAppAccessToken();
      try { return await operation(token); } catch (error) {
        if (attempt !== 0 || !(error instanceof Error) || error.message !== "twitch_app_token_rejected") throw error;
        await this.invalidateAppAccessToken(token);
      }
    }
    throw new Error("twitch_app_token_rejected");
  }

  private async readAppToken(storedValue = this.readKv("app_token")): Promise<StoredAppToken | null> {
    const channelId = this.readKv("channel_id") ?? "application";
    const parsed = parseJson(storedValue);
    if (!isRecord(parsed) || typeof parsed.kid !== "string" || typeof parsed.iv !== "string" ||
        typeof parsed.ct !== "string") return null;
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS).find((candidate) => candidate.kid === parsed.kid);
    if (!key) return null;
    try {
      const value: unknown = JSON.parse(await decryptAesGcm(key.bytes, { iv: parsed.iv, ct: parsed.ct },
        `${channelId}|app_token`));
      return isRecord(value) && typeof value.accessToken === "string" && Number.isSafeInteger(value.expiresAt) &&
        typeof value.clientId === "string"
        ? value as unknown as StoredAppToken
        : null;
    } catch { return null; }
  }

  private writeKv(key: string, value: string): void {
    this.ctx.storage.sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
    if (key === "overlay_media_token") this.overlayMediaTokenWrites += 1;
  }

  private claimTopfiStatusSlot(now: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const stored = parseJson(this.readKv("topfi_status_rate"));
      const window = isRecord(stored) && Number.isSafeInteger(stored.startedAt) &&
        Number.isSafeInteger(stored.count) && (stored.count as number) >= 0
        ? { startedAt: stored.startedAt as number, count: stored.count as number }
        : { startedAt: now, count: 0 };
      const current = now - window.startedAt >= 60_000 ? { startedAt: now, count: 0 } : window;
      if (current.count >= 6) return false;
      this.writeKv("topfi_status_rate", JSON.stringify({ startedAt: current.startedAt, count: current.count + 1 }));
      return true;
    });
  }

  private handleOverlayAck(socket: WebSocket, value: Record<string, unknown>): boolean {
    if (value.t !== "started" && value.t !== "done") return false;
    const attachment = readAttachment(socket);
    const holder = this.readStageHolder();
    if (!holder || holder.status !== "playing" || holder.seq.toString() !== value.id ||
        typeof value.delivery_id !== "string" || holder.deadline_at <= Date.now()) return false;
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", holder.seq).toArray()[0];
    const currentOwner = this.isOwner(socket, "overlay");
    if (!row || !["sent", "stopping"].includes(row.phase ?? "") || row.delivery_id !== value.delivery_id) return false;
    if (value.t === "started") {
      if (row.phase === "stopping" && !currentOwner) return false;
      this.ctx.storage.sql.exec(
        "UPDATE event SET started_seen = 1, owner_gen = ?, phase = 'sent' WHERE seq = ? AND status = 'playing'",
        currentOwner ? attachment.ownerGen : row.owner_gen, row.seq
      );
      return true;
    }
    if (row.phase === "stopping" && value.reason === "stopped" &&
        (attachment.ownerGen === row.owner_gen || currentOwner)) {
      this.requeuePlayback(row);
      return true;
    }
    const status = value.reason === "ok" ? "done" : "failed";
    this.ctx.storage.sql.exec(
      "UPDATE event SET status = ?, phase = NULL, deadline_at = NULL WHERE seq = ? AND delivery_id = ?",
      status, row.seq, value.delivery_id
    );
    return true;
  }

  private stopPreviousPlayback(previousOwner: WebSocket | null): void {
    this.ctx.storage.transactionSync(() => {
      const holder = this.readStageHolder();
      if (!holder || holder.status !== "playing" || holder.deadline_at <= Date.now()) return;
      const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", holder.seq).toArray()[0];
      if (!row || row.phase !== "sent" || row.started_seen === 1) return;
      if (!previousOwner || previousOwner.readyState !== WebSocket.OPEN ||
          readAttachment(previousOwner).ownerGen !== row.owner_gen) return;
      this.ctx.storage.sql.exec("UPDATE event SET phase = 'stopping' WHERE seq = ? AND delivery_id = ?",
        row.seq, row.delivery_id);
      send(previousOwner, { t: "stop", delivery_id: row.delivery_id });
    });
  }

  private requeueStoppedPlayback(ownerGeneration: number): void {
    const holder = this.readStageHolder();
    if (!holder || holder.status !== "playing") return;
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", holder.seq).toArray()[0];
    if (!row || !["sent", "stopping"].includes(row.phase ?? "") || row.owner_gen !== ownerGeneration ||
        row.started_seen === 1) return;
    this.requeuePlayback(row);
  }

  private requeuePlayback(row: EventSqlRow): void {
    if (row.attempts < 1) {
      this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'queued', phase = NULL, deadline_at = NULL, delivery_id = NULL,
           owner_gen = NULL, attempts = attempts + 1 WHERE seq = ?`, row.seq
      );
    } else {
      this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'failed', phase = NULL, deadline_at = NULL, delivery_id = NULL,
           owner_gen = NULL WHERE seq = ?`, row.seq
      );
    }
  }

  private async processQueuedAlert(now: number): Promise<void> {
    if (this.readStageHolder()) return;
    const owner = this.getOwner("overlay");
    if (!owner) return;
    const row = this.ctx.storage.sql.exec<EventSqlRow>(
      "SELECT * FROM event WHERE status = 'queued' ORDER BY priority DESC, seq ASC LIMIT 1"
    ).toArray()[0];
    if (!row) return;
    if (row.received_at <= now - QUEUE_TTL_MS) {
      this.ctx.storage.sql.exec("UPDATE event SET status = 'expired' WHERE seq = ? AND status = 'queued'", row.seq);
      return;
    }
    const attachment = readAttachment(owner);
    const reserved = this.ctx.storage.transactionSync(() => {
      if (this.readStageHolder() || this.getOwner("overlay") !== owner) return false;
      const updated = this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'playing', phase = 'prep', deadline_at = ?, owner_gen = ?
         WHERE seq = ? AND status = 'queued'`, now + 10_000, attachment.ownerGen, row.seq
      );
      return updated.rowsWritten === 1 || this.ctx.storage.sql.exec<{ seq: number }>(
        "SELECT seq FROM event WHERE seq = ? AND status = 'playing' AND phase = 'prep' AND owner_gen = ?",
        row.seq, attachment.ownerGen
      ).toArray().length === 1;
    });
    if (!reserved) return;
    let built: { scene: ResolvedScene; deadlineMs: number };
    try { built = await this.buildAlertScene(row); } catch {
      this.ctx.storage.sql.exec(
        "UPDATE event SET status = 'failed', phase = NULL, deadline_at = NULL, owner_gen = NULL WHERE seq = ? AND phase = 'prep'",
        row.seq
      );
      return;
    }
    const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
    const liveAttachment = readAttachment(owner);
    if (!current || current.status !== "playing" || current.phase !== "prep" ||
        current.owner_gen !== attachment.ownerGen || liveAttachment.ownerGen !== attachment.ownerGen ||
        !this.isOwner(owner, "overlay")) {
      if (current?.status === "playing" && current.phase === "prep" && current.started_seen === 0) {
        this.ctx.storage.sql.exec(
          `UPDATE event SET status = 'queued', phase = NULL, deadline_at = NULL, delivery_id = NULL,
             owner_gen = NULL WHERE seq = ? AND phase = 'prep' AND owner_gen = ?`, row.seq, current.owner_gen
        );
      }
      return;
    }
    const deliveryId = crypto.randomUUID();
    const deadlineAt = Date.now() + built.deadlineMs + 3_000;
    const render = { scene: built.scene, deadline_ms: built.deadlineMs };
    this.ctx.storage.sql.exec(
      `UPDATE event SET phase = 'sent', delivery_id = ?, owner_gen = ?, started_seen = 0,
         deadline_at = ?, render = ? WHERE seq = ? AND status = 'playing' AND phase = 'prep'`,
      deliveryId, attachment.ownerGen, deadlineAt, JSON.stringify(render), row.seq
    );
    send(owner, { t: "alert", id: String(row.seq), delivery_id: deliveryId, deadline_ms: built.deadlineMs, scene: built.scene });
    await this.sendNextAlertPrefetch(owner);
  }

  private async buildAlertScene(row: EventSqlRow): Promise<{ scene: ResolvedScene; deadlineMs: number }> {
    const planValue = parseJson(row.plan);
    const actions = isRecord(planValue) && Array.isArray(planValue.actions) ? planValue.actions.filter(isRecord) : [];
    const alertAction = actions.find((action) => action.type === "alert" || action.type === "topfi");
    const alertId = alertAction?.type === "topfi" ? alertAction.fallback_alert_id : alertAction?.alert_id;
    if (!Number.isSafeInteger(alertId) || (alertId as number) < 1) throw new Error("alert_not_selected");
    const alertRow = this.ctx.storage.sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", alertId).toArray()[0];
    if (!alertRow) throw new Error("alert_not_found");
    const doc = JSON.parse(alertRow.doc) as AlertDocument;
    const event = parseJson(row.payload);
    if (!isRecord(event)) throw new Error("event_payload_invalid");
    const mediaIds = new Set<number>();
    for (const layer of doc.layers) {
      if ((layer.type === "image" || layer.type === "video") && Number.isSafeInteger(layer.media_id)) mediaIds.add(layer.media_id);
    }
    if (doc.sound_media_id !== null) mediaIds.add(doc.sound_media_id);
    const mediaUrls = new Map<number, { url: string; kind: "image" | "video" }>();
    const mediaDurations = new Map<number, number>();
    const available = new Set<number>();
    let soundUrl: string | null = null;
    const linkToken = this.readKv("overlay_media_token");
    if (linkToken) {
      for (const mediaId of mediaIds) {
        const media = this.ctx.storage.sql.exec<{
          r2_key: string; kind: "image" | "video" | "audio"; duration_ms: number | null
        }>("SELECT r2_key, kind, duration_ms FROM media WHERE id = ?", mediaId).toArray()[0];
        if (!media) continue;
        const url = `/media/${encodeURIComponent(media.r2_key)}?t=${encodeURIComponent(linkToken)}`;
        if (media.kind === "audio" && mediaId === doc.sound_media_id) soundUrl = url;
        if (media.kind === "image" || media.kind === "video") {
          available.add(mediaId);
          mediaUrls.set(mediaId, { url, kind: media.kind });
        }
        if (media.duration_ms !== null) mediaDurations.set(mediaId, media.duration_ms);
      }
    }
    const actor = getEventActor(event, row.event_type);
    const avatarUrl = await this.resolveAvatar(actor.id);
    const config = parseJson(this.readKv("config"));
    const alertBox = isRecord(config) && isRecord(config.alert_box) ? config.alert_box : {};
    const canvas = {
      w: numberInRange(alertBox.w, 200, 4_096) ? alertBox.w : 1920,
      h: numberInRange(alertBox.h, 200, 4_096) ? alertBox.h : 1080
    };
    const scene = resolveScene(doc, "normal", {
      type: row.event_type,
      placeholders: eventPlaceholders(row.event_type, event),
      avatarUrl,
      blocked: row.blocked === 1,
      isAnonymous: event.is_anonymous === true
    }, {
      canvas,
      mediaUrls,
      mediaDurations,
      availableMediaIds: available,
      soundUrl,
      ttsAt: Math.min(doc.sound_media_id === null ? 0 : mediaDurations.get(doc.sound_media_id) ?? 0, 4_000),
      textOverride: isRecord(planValue) && typeof planValue.text_override === "string" ? planValue.text_override : null
    });
    const mediaMs = Math.max(scene.visual_ms, ...mediaDurations.values(), 0);
    return { scene, deadlineMs: Math.min(60_000, mediaMs + (scene.tts?.ms ?? 0) + 2_000) };
  }

  private async resolveAvatar(userId: string | null): Promise<string | null> {
    if (!userId || !isTwitchId(userId) || !this.env.TWITCH_CLIENT_ID) return null;
    const cached = this.ctx.storage.sql.exec<{ profile_image_url: string | null; fetched_at: number }>(
      "SELECT profile_image_url, fetched_at FROM user_cache WHERE user_id = ?", userId
    ).toArray()[0];
    if (cached && cached.fetched_at > Date.now() - USER_CACHE_TTL_MS) return safeAvatarUrl(cached.profile_image_url);
    try {
      const users = await this.withAppAccessToken((token) => getUsers(token, this.env.TWITCH_CLIENT_ID!, [userId]));
      const user = users[0];
      if (!isRecord(user)) return null;
      const image = safeAvatarUrl(typeof user.profile_image_url === "string" ? user.profile_image_url : null);
      this.ctx.storage.sql.exec(
        `INSERT INTO user_cache (user_id, login, display_name, profile_image_url, created_at_twitch, roles, fetched_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?) ON CONFLICT(user_id) DO UPDATE SET login = excluded.login,
         display_name = excluded.display_name, profile_image_url = excluded.profile_image_url,
         created_at_twitch = excluded.created_at_twitch, fetched_at = excluded.fetched_at`,
        userId,
        typeof user.login === "string" ? user.login : null,
        typeof user.display_name === "string" ? user.display_name : null,
        image,
        typeof user.created_at === "string" ? user.created_at : null,
        Date.now()
      );
      return image;
    } catch { return null; }
  }

  private async sendNextAlertPrefetch(owner: WebSocket): Promise<void> {
    const next = this.ctx.storage.sql.exec<EventSqlRow>(
      "SELECT * FROM event WHERE status = 'queued' ORDER BY priority DESC, seq ASC LIMIT 1"
    ).toArray()[0];
    if (!next) return;
    try {
      const plan = parseJson(next.plan);
      const actions = isRecord(plan) && Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
      const action = actions.find((item) => item.type === "alert" || item.type === "topfi");
      const alertId = action?.type === "topfi" ? action.fallback_alert_id : action?.alert_id;
      if (!Number.isSafeInteger(alertId)) return;
      const alert = this.ctx.storage.sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", alertId).toArray()[0];
      if (!alert) return;
      const doc = JSON.parse(alert.doc) as AlertDocument;
      const ids = new Map<number, "image" | "video" | "audio">();
      for (const layer of doc.layers) {
        if (layer.type === "image" || layer.type === "video") ids.set(layer.media_id, layer.type);
      }
      if (doc.sound_media_id !== null) ids.set(doc.sound_media_id, "audio");
      const token = this.getOverlayToken();
      if (!token) return;
      const mediaItems: Array<{ url: string; kind: "image" | "video" | "audio" }> = [];
      for (const [id, kind] of [...ids].slice(0, 10)) {
        const media = this.ctx.storage.sql.exec<{ r2_key: string; kind: "image" | "video" | "audio" }>(
          "SELECT r2_key, kind FROM media WHERE id = ?", id).toArray()[0];
        if (media) {
          mediaItems.push({ url: `/media/${encodeURIComponent(media.r2_key)}?t=${encodeURIComponent(token)}`,
            kind: media.kind ?? kind });
        }
      }
      if (mediaItems.length > 0) send(owner, { t: "prefetch", media: mediaItems });
    } catch { /* Prefetch must never delay the current alert. */ }
  }

  private getOverlayToken(): string | null {
    return this.readKv("overlay_media_token");
  }

  private async refreshOverlayMediaToken(channelId: string): Promise<void> {
    if (!this.env.LINK_KEY || !isTwitchId(channelId)) {
      if (this.readKv("overlay_media_token") !== "") this.writeKv("overlay_media_token", "");
      return;
    }
    const token = await signLink(this.env.LINK_KEY, channelId, "o", this.readLinkGenerations().overlay);
    if (this.readKv("overlay_media_token") !== token) this.writeKv("overlay_media_token", token);
  }

  private hasEnabledChatRule(): boolean {
    return this.ctx.storage.sql.exec<{ id: number }>(
      "SELECT id FROM rule WHERE event_type = 'channel.chat.message' AND enabled = 1 AND is_fallback = 0 LIMIT 1"
    ).toArray().length > 0;
  }

  private isBlockedActor(actor: EventActor): boolean {
    if (actor.id && this.ctx.storage.sql.exec<{ user_id: string }>(
      `SELECT lm.user_id FROM list_member lm JOIN user_list ul ON ul.id = lm.list_id
       WHERE ul.name = 'blocklist' AND lm.user_id = ? LIMIT 1`, actor.id
    ).toArray().length > 0) return true;
    const terms = parseJson(this.readKv("block_terms"));
    if (!Array.isArray(terms)) return false;
    const names = [actor.login, actor.name].filter((value): value is string => typeof value === "string")
      .map(normalizeForMatch);
    return terms.some((term) => typeof term === "string" && names.some((name) => name.includes(normalizeForMatch(term))));
  }

  private systemFilter(type: EventType, event: Record<string, unknown>, actor: EventActor, now: number): string | null {
    if (type === "channel.subscribe" && event.is_gift === true) return "gift_recipient";
    if (type === "channel.subscription.gift") {
      const config = parseJson(this.readKv("config"));
      if (isRecord(config) && typeof config.platform_gift_user_id === "string" &&
          actor.id === config.platform_gift_user_id) return "platform_gift";
    }
    if ((type === "channel.subscribe" || type === "channel.subscription.message") && actor.id) {
      const prior = this.ctx.storage.sql.exec<{ first_received_at: number; message_id: string }>(
        "SELECT first_received_at, message_id FROM sub_merge WHERE user_id = ?", actor.id
      ).toArray()[0];
      if (prior && now - prior.first_received_at < 60_000) return "merged_user";
    }
    return null;
  }

  private recordStreamStatus(type: EventType, event: Record<string, unknown>, now: number,
    notificationAt: number): void {
    const latestTransitionAt = Number(this.readKv("stream_transition_at")) || 0;
    if (latestTransitionAt > 0 && notificationAt < latestTransitionAt) return;
    const current = this.ctx.storage.sql.exec<{ id: number; started_at: number }>(
      "SELECT id, started_at FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
    ).toArray()[0];
    const latest = this.ctx.storage.sql.exec<{ started_at: number }>(
      "SELECT started_at FROM session ORDER BY id DESC LIMIT 1"
    ).toArray()[0];
    const activeStart = current?.started_at ?? latest?.started_at;
    if (latestTransitionAt === 0 && activeStart !== undefined && notificationAt < activeStart) return;
    if (type === "stream.online") {
      const eventStartedAt = typeof event.started_at === "string" ? Date.parse(event.started_at) : Number.NaN;
      const startedAt = Number.isFinite(eventStartedAt) ? eventStartedAt : current?.started_at ?? now;
      if (!current) {
        this.ctx.storage.sql.exec("INSERT INTO session (started_at, ended_at) VALUES (?, NULL)", startedAt);
      } else if (startedAt > current.started_at) {
        this.ctx.storage.sql.exec("UPDATE session SET ended_at = ? WHERE id = ?", startedAt, current.id);
        this.ctx.storage.sql.exec("INSERT INTO session (started_at, ended_at) VALUES (?, NULL)", startedAt);
      }
      const sessionId = this.ctx.storage.sql.exec<{ id: number }>(
        "SELECT id FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
      ).toArray()[0]?.id ?? null;
      this.writeKv("stream_transition_at", String(notificationAt));
      this.writeKv("channel_state", JSON.stringify({ live: true, session_id: sessionId, fetched_at: now }));
      return;
    }
    if (current) this.ctx.storage.sql.exec("UPDATE session SET ended_at = ? WHERE id = ?", now, current.id);
    this.writeKv("stream_transition_at", String(notificationAt));
    this.writeKv("channel_state", JSON.stringify({ live: false, session_id: null, fetched_at: now }));
  }

  private recordFollowWave(now: number, userId: string | null): string | null {
    const config = parseJson(this.readKv("config"));
    const followConfig = isRecord(config) && isRecord(config.follow_wave) ? config.follow_wave : {};
    const threshold = numberInRange(followConfig.threshold, 1, 1_000) ? Math.floor(followConfig.threshold) : 10;
    const windowMs = (numberInRange(followConfig.window_s, 1, 3_600) ? Math.floor(followConfig.window_s) : 60) * 1000;
    const priorBelowAt = this.followWaveBelowAt(threshold, windowMs);
    this.ctx.storage.sql.exec(
      "INSERT INTO recent (event_type, user_id, at_ms) VALUES ('channel.follow', ?, ?)", userId, now
    );
    const count = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM recent WHERE event_type = 'channel.follow' AND at_ms >= ?", now - windowMs
    ).one().n;
    const wave = this.readFollowWave();
    if (wave.active) {
      const belowSince = count < threshold
        ? wave.below_since ?? priorBelowAt
        : null;
      this.writeKv("follow_wave", JSON.stringify({
        active: true, ignored: wave.ignored + 1, started_at: wave.started_at, below_since: belowSince
      }));
      return "follow_wave";
    }
    if (count > threshold) {
      this.writeKv("follow_wave", JSON.stringify({ active: true, ignored: 1, started_at: now, below_since: null }));
      return "follow_wave";
    }
    return null;
  }

  private readFollowWave(): { active: boolean; ignored: number; started_at: number; below_since: number | null } {
    const value = parseJson(this.readKv("follow_wave"));
    if (!isRecord(value)) return { active: false, ignored: 0, started_at: 0, below_since: null };
    return {
      active: value.active === true,
      ignored: Number.isSafeInteger(value.ignored) && (value.ignored as number) >= 0 ? value.ignored as number : 0,
      started_at: Number.isSafeInteger(value.started_at) ? value.started_at as number : 0,
      below_since: Number.isSafeInteger(value.below_since) ? value.below_since as number : null
    };
  }

  private followWaveBelowAt(threshold: number, windowMs: number): number | null {
    const row = this.ctx.storage.sql.exec<{ at_ms: number }>(
      `SELECT at_ms FROM recent WHERE event_type = 'channel.follow' ORDER BY at_ms DESC LIMIT 1 OFFSET ?`,
      threshold - 1
    ).toArray()[0];
    return row ? row.at_ms + windowMs : null;
  }

  private followWaveEndAt(): number | null {
    const wave = this.readFollowWave();
    if (!wave.active) return null;
    const config = parseJson(this.readKv("config"));
    const followConfig = isRecord(config) && isRecord(config.follow_wave) ? config.follow_wave : {};
    const threshold = numberInRange(followConfig.threshold, 1, 1_000) ? Math.floor(followConfig.threshold) : 10;
    const windowMs = (numberInRange(followConfig.window_s, 1, 3_600) ? Math.floor(followConfig.window_s) : 60) * 1000;
    const belowAt = wave.below_since ?? this.followWaveBelowAt(threshold, windowMs);
    return belowAt === null ? null : belowAt + windowMs;
  }

  private async completeFollowWave(now: number): Promise<void> {
    const wave = this.readFollowWave();
    const endAt = this.followWaveEndAt();
    if (!wave.active || wave.ignored === 0 || endAt === null || endAt > now) return;
    this.writeKv("follow_wave", JSON.stringify({ active: false, ignored: 0, started_at: wave.started_at, below_since: null }));
    await this.ingest("alertwerk.follow_wave", "1", `wave-${wave.started_at}`, now, {
      count: wave.ignored, started_at: wave.started_at, ended_at: now
    });
  }

  private bumpBasicHistory(type: EventType, actor: EventActor, event: Record<string, unknown>, now: number): void {
    const amount = type === "channel.raid" && Number.isSafeInteger(event.viewers) ? event.viewers as number : 1;
    const sessionId = this.ctx.storage.sql.exec<{ id: number }>(
      "SELECT id FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
    ).toArray()[0]?.id ?? 0;
    this.ctx.storage.sql.exec(
      `INSERT INTO stat (session_id, event_type, n, amount) VALUES (?, ?, 1, ?)
       ON CONFLICT(session_id, event_type) DO UPDATE SET n = n + 1, amount = amount + excluded.amount`,
      sessionId, type, amount
    );
    if (type === "channel.raid" && actor.id) {
      this.ctx.storage.sql.exec(
        `INSERT INTO raider (user_id, raids, first_at, last_at, last_viewers) VALUES (?, 1, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET raids = raids + 1, last_at = excluded.last_at,
           last_viewers = excluded.last_viewers`,
        actor.id, now, now, amount
      );
    }
    if (type === "channel.subscribe" && actor.id) {
      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO sub_seen (user_id, first_at) VALUES (?, ?)", actor.id, now);
    }
  }

  private writeCooldown(cooldown: { ruleId: number; scopeKey: string; untilMs: number } | null): void {
    if (!cooldown) return;
    this.ctx.storage.sql.exec(
      `INSERT INTO cooldown (rule_id, scope_key, until_ms) VALUES (?, ?, ?)
       ON CONFLICT(rule_id, scope_key) DO UPDATE SET until_ms = excluded.until_ms`,
      cooldown.ruleId, cooldown.scopeKey, cooldown.untilMs
    );
  }

  private matchRule(type: EventType, event: Record<string, unknown>, blocked: boolean,
    options: Record<string, unknown>): RuleMatch {
    const rules = this.ctx.storage.sql.exec<RuleSqlRow>(
      "SELECT id, position, enabled, conditions, cooldown_s, cooldown_scope, priority, is_fallback, always_actions, choices, text_override FROM rule WHERE event_type = ? AND enabled = 1 ORDER BY position ASC",
      type
    ).toArray();
    for (const rule of rules) {
      if (typeof options.forceRuleId === "number" && options.forceRuleId !== rule.id) continue;
      const conditions = parseJson(rule.conditions);
      const all = isRecord(conditions) && Array.isArray(conditions.all) ? conditions.all : [];
      if (typeof options.forceRuleId !== "number" && !all.every((condition) =>
        isRecord(condition) && matchesCondition(condition, event, blocked))) continue;
      const actor = getEventActor(event, type);
      const scopeKey = rule.cooldown_scope === "user" ? actor.id ?? "anon" : "rule";
      if (rule.cooldown_s > 0 && options.isTest !== true) {
        const active = this.ctx.storage.sql.exec<{ until_ms: number }>(
          "SELECT until_ms FROM cooldown WHERE rule_id = ? AND scope_key = ?", rule.id, scopeKey
        ).toArray()[0];
        if (active && active.until_ms > Date.now()) return { kind: "cooldown", rule };
      }
      const always = parseJson(rule.always_actions);
      const choicesValue = parseJson(rule.choices);
      const choices = Array.isArray(choicesValue) ? choicesValue.filter(isRecord) : [];
      let choiceIndex: number | null = null;
      if (choices.length > 0) {
        const forced = typeof options.forceChoice === "number" ? options.forceChoice : null;
        if (forced !== null && forced >= choices.length) return { kind: "none" };
        choiceIndex = forced ?? weightedChoice(choices, Math.random() * 100);
      }
      const selectedChoice = choiceIndex === null ? null : choices[choiceIndex];
      const rawActions = [
        ...(Array.isArray(always) ? always : []),
        ...(isRecord(selectedChoice) && Array.isArray(selectedChoice.actions) ? selectedChoice.actions : [])
      ];
      const actions: Array<Record<string, unknown>> = rawActions.filter(isRecord).map((action, index) => ({
        ...action,
        i: index,
        source: index < (Array.isArray(always) ? always.length : 0) ? "always" : "choice",
        state: "pending"
      }));
      if (actions.length === 0) return { kind: "none" };
      if (actions.every((action) => action.type === "ignore")) return { kind: "match", rule, actions, choiceIndex, cooldown: null };
      const cooldown = rule.cooldown_s > 0 && options.isTest !== true
        ? { ruleId: rule.id, scopeKey, untilMs: Date.now() + rule.cooldown_s * 1000 }
        : null;
      return { kind: "match", rule, actions, choiceIndex, cooldown };
    }
    return { kind: "none" };
  }

  private enforceQueueLimit(incomingSeq: number, priority: number, now: number): void {
    const config = parseJson(this.readKv("config"));
    const queueMax = isRecord(config) && numberInRange(config.queue_max, 1, 100) ? Math.floor(config.queue_max) : 20;
    const count = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM event WHERE status = 'queued'"
    ).one().n;
    if (count <= queueMax) return;
    const candidate = this.ctx.storage.sql.exec<{ seq: number }>(
      `SELECT seq FROM event WHERE status = 'queued' AND priority = 0 ORDER BY seq ASC LIMIT 1`
    ).toArray()[0];
    const victim = priority === 1 && candidate?.seq !== incomingSeq ? candidate?.seq : candidate?.seq;
    if (victim === undefined) {
      this.ctx.storage.sql.exec(
        "UPDATE event SET status = 'expired', render = ? WHERE seq = ?",
        JSON.stringify({ fx: [{ type: "system", reason: "queue_full" }], at: now }), incomingSeq
      );
      return;
    }
    this.ctx.storage.sql.exec(
      "UPDATE event SET status = 'expired', render = ? WHERE seq = ?",
      JSON.stringify({ fx: [{ type: "system", reason: "queue_full" }], at: now }), victim
    );
  }

  private getWebSockets(role: SocketAttachment["role"]): WebSocket[] {
    return this.ctx.getWebSockets(role);
  }

  private getOwner(role: SocketAttachment["role"]): WebSocket | null {
    const sockets = this.getWebSockets(role).filter((socket) => {
      const attachment = readAttachment(socket);
      if (socket.readyState !== WebSocket.OPEN || attachment.role !== role || attachment.helloAt <= 0) return false;
      try {
        return socketAutoResponseIsFresh(this.ctx.getWebSocketAutoResponseTimestamp(socket), Date.now(), attachment.helloAt);
      } catch { return true; }
    });
    sockets.sort((a, b) => readAttachment(b).helloAt - readAttachment(a).helloAt);
    return sockets[0] ?? null;
  }

  private isOwner(socket: WebSocket, role: SocketAttachment["role"]): boolean {
    return this.getOwner(role) === socket;
  }

  private async requestHasRoleCredential(request: Request, role: SocketAttachment["role"]): Promise<boolean> {
    const requested = request.headers.get("Sec-WebSocket-Protocol")?.split(",").map((part) => part.trim()) ?? [];
    if (!requested.includes("alertwerk.v1")) return false;
    const token = requested.find((part) => part.startsWith("tok."))?.slice(4);
    if (!this.env.LINK_KEY || this.env.LINK_KEY.length < 32 || !token) return false;
    const roleCode = linkRoleCode(role);
    const verified = await verifyLink(this.env.LINK_KEY, token, roleCode);
    return verified !== null && this.checkLink(verified.channelId, verified.role, verified.generation);
  }

  private requireTestMode(): void {
    if (this.env.TEST_MODE !== "1") throw new Error("Unavailable");
  }
}

function standardDocument(): AlertDocument {
  return {
    v: 2,
    volume: 0.8,
    sound_media_id: 2,
    ai: { enabled: false, prompt: "" },
    tts: { enabled: false, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false },
    duration: { mode: "media", min_ms: 4_000, max_ms: 15_000 },
    layers: [
      imageLayer(),
      avatarLayer(),
      textLayer("name", "Name", "{name}", null, ["normal"], 2),
      textLayer("event", "Ereignis", "{event}", "main", ["normal", "neutral"], 3)
    ]
  };
}

function raidDocument(): AlertDocument {
  const doc = standardDocument();
  doc.ai = { enabled: true, prompt: "Begrüße den Raider freundlich." };
  doc.tts = { enabled: true, provider: "google", voice: "de-DE-Neural2-B", read_user_text: false };
  const viewers = textLayer("viewers", "Zuschauer", "{viewers} Zuschauer", null, ["normal"], 4);
  viewers.y = 68;
  doc.layers.push(viewers);
  doc.layers.push({
    id: "speaking", type: "speaking", name: "Sprechanzeige", style: "bars", color: "#e9a23b",
    x: 88, y: 40, w: 6, h: 16, z: 5, opacity: 1, enter: noAnimation(), exit: noAnimation(), states: ["normal"]
  });
  return doc;
}

function followWaveDocument(): AlertDocument {
  const doc = standardDocument();
  doc.layers = [imageLayer(), textLayer("count", "Anzahl", "{count} neue Follower", "main", ["normal", "neutral"], 2)];
  return doc;
}

function imageLayer(): AlertDocument["layers"][number] {
  return {
    id: "bg", type: "image", name: "Standardbild", media_id: 1, fit: "contain",
    x: 0, y: 0, w: 100, h: 100, z: 0, opacity: 1, enter: noAnimation(), exit: noAnimation(),
    states: ["normal", "neutral"]
  };
}

function avatarLayer(): AlertDocument["layers"][number] {
  return {
    id: "avatar", type: "avatar", name: "Profilbild", shape: "circle", fit: "cover",
    x: 6, y: 30, w: 14, h: 25, z: 1, opacity: 1, enter: noAnimation(), exit: noAnimation(), states: ["normal"]
  };
}

function textLayer(
  id: string,
  name: string,
  text: string,
  role: "main" | null,
  states: RenderState[],
  z: number
): AlertDocument["layers"][number] {
  return {
    id, type: "text", name, text, role, font: "Schibsted Grotesk", weight: role === "main" ? 500 : 700,
    size_pct: role === "main" ? 6 : 9, color: "#ffffff", stroke: null, shadow: null, align: "left",
    valign: "middle", max_lines: 2, bg: null, x: id === "bg" ? 0 : 24, y: id === "event" ? 48 : 28,
    w: 60, h: 18, z, opacity: 1, enter: noAnimation(), exit: noAnimation(), states
  };
}

function noAnimation(): LayerAnimation {
  return { type: "none", delay_ms: 0, duration_ms: 0 };
}

function readAttachment(socket: WebSocket): SocketAttachment {
  const value = socket.deserializeAttachment() as Partial<SocketAttachment> | null;
  return {
    role: isSocketRole(value?.role) ? value.role : "overlay",
    helloAt: Number.isSafeInteger(value?.helloAt) ? value!.helloAt! : 0,
    ownerGen: Number.isSafeInteger(value?.ownerGen) ? value!.ownerGen! : 0
  };
}

function isSocketRole(value: unknown): value is SocketAttachment["role"] {
  return typeof value === "string" && (SOCKET_ROLES as readonly string[]).includes(value);
}

function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && ACCEPTED_EVENT_TYPES.includes(value as EventType);
}

function isEventSubType(value: EventType): boolean {
  return value.startsWith("channel.") || value.startsWith("stream.");
}

function getEventActor(event: Record<string, unknown>, type: EventType): EventActor {
  const raid = type === "channel.raid";
  const id = raid ? event.from_broadcaster_user_id : event.user_id;
  const login = raid ? event.from_broadcaster_user_login : event.user_login;
  const name = raid ? event.from_broadcaster_user_name : event.user_name;
  return {
    id: typeof id === "string" ? id : null,
    login: typeof login === "string" ? login : null,
    name: typeof name === "string" ? name : null
  };
}

function eventPlaceholders(type: EventType, event: Record<string, unknown>): Record<string, string | number | null> {
  const actor = getEventActor(event, type);
  const reward = isRecord(event.reward) ? event.reward : {};
  const message = isRecord(event.message) ? event.message : {};
  return {
    name: actor.name ?? actor.login ?? "",
    viewers: typeof event.viewers === "number" ? event.viewers : "",
    amount: typeof event.total === "number" ? event.total : typeof event.bits === "number" ? event.bits : "",
    reward: typeof reward.title === "string" ? reward.title : "",
    cost: typeof reward.cost === "number" ? reward.cost : "",
    message: typeof event.user_input === "string" ? event.user_input : typeof message.text === "string" ? message.text : "",
    tier: typeof event.tier === "string" ? `Stufe ${Number.parseInt(event.tier, 10) / 1000}` : "",
    months: typeof event.cumulative_months === "number" ? event.cumulative_months : "",
    count: typeof event.count === "number" ? event.count : "",
    category: typeof event.category_name === "string" ? event.category_name : "",
    type: typeof event.type === "string" ? event.type : ""
  };
}

function matchesCondition(condition: Record<string, unknown>, event: Record<string, unknown>, blocked: boolean): boolean {
  if (typeof condition.field !== "string" || typeof condition.op !== "string") return false;
  let actual: unknown;
  if (condition.field === "ctx.blocked") actual = blocked;
  else if (condition.field.startsWith("ctx.")) {
    if (condition.field === "ctx.message") actual = isRecord(event.message) ? event.message.text : event.user_input;
    else actual = undefined;
  } else if (condition.field.startsWith("twitch.")) {
    actual = readDotted(event, condition.field.slice("twitch.".length));
  } else return false;
  if (actual === null || actual === undefined) return false;
  const expected = condition.value;
  const values = Array.isArray(actual) ? actual : [actual];
  const equals = (left: unknown, right: unknown): boolean => left === right ||
    (typeof left === "number" && typeof right === "number" && left === right);
  switch (condition.op) {
    case "eq": return values.some((value) => equals(value, expected));
    case "neq": return values.every((value) => !equals(value, expected));
    case "gte": return values.some((value) => typeof value === "number" && typeof expected === "number" && value >= expected);
    case "lte": return values.some((value) => typeof value === "number" && typeof expected === "number" && value <= expected);
    case "contains": return values.some((value) => typeof value === "string" && typeof expected === "string" && value.includes(expected));
    case "in": return Array.isArray(expected) && values.some((value) => expected.some((item) => equals(value, item)));
    case "nin": return Array.isArray(expected) && values.every((value) => expected.every((item) => !equals(value, item)));
    case "between": return Array.isArray(expected) && expected.length === 2 &&
      values.some((value) => typeof value === "number" && typeof expected[0] === "number" &&
        typeof expected[1] === "number" && value >= expected[0] && value <= expected[1]);
    default: return false;
  }
}

function readDotted(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function weightedChoice(choices: Record<string, unknown>[], draw: number): number {
  let cumulative = 0;
  for (const [index, choice] of choices.entries()) {
    const weight = typeof choice.weight_pct === "number" && choice.weight_pct > 0 ? choice.weight_pct : 0;
    cumulative += weight;
    if (draw < cumulative) return index;
  }
  return Math.max(0, choices.length - 1);
}

function normalizeForMatch(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("de-DE").replace(/[\u200B-\u200D\uFEFF]/gu, "").trim();
}

function safeAvatarUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "static-cdn.jtvnw.net" ? url.toString() : null;
  } catch { return null; }
}

function isValidTopfiRelay(value: unknown): boolean {
  if (!isRecord(value) || value.t !== "topfi_msg" || typeof value.type !== "string" ||
      !["ready", "offline", "accepted", "speaking", "done", "discarded"].includes(value.type)) {
    return false;
  }
  if (value.event_id !== undefined && (typeof value.event_id !== "string" || value.event_id.length > 128)) return false;
  if (value.job_id !== undefined && (typeof value.job_id !== "string" || value.job_id.length > 128)) return false;
  if (value.duration_ms !== undefined && (!Number.isSafeInteger(value.duration_ms) || (value.duration_ms as number) < 0)) return false;
  if (value.latest_end_at !== undefined && (typeof value.latest_end_at !== "string" || !Number.isFinite(Date.parse(value.latest_end_at)))) return false;
  if (value.reason !== undefined && typeof value.reason !== "string") return false;
  return value.type !== "discarded" || typeof value.sent_to_widget === "boolean";
}

function isAllowedSocketMessage(role: SocketAttachment["role"], value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.t === "hello") return isValidHello(role, value);
  if (role === "stage") return isValidTopfiRelay(value);
  if (role === "overlay") {
    if (value.t === "started" || value.t === "done") {
      return typeof value.id === "string" && value.id.length > 0 && value.id.length <= 128 &&
        typeof value.delivery_id === "string" && value.delivery_id.length > 0 && value.delivery_id.length <= 128;
    }
    return value.t === "fx_result" && typeof value.id === "string" && value.id.length > 0 &&
      value.id.length <= 128 && typeof value.ok === "boolean" &&
      (value.error === undefined || typeof value.error === "string");
  }
  return false;
}

function isValidHello(role: SocketAttachment["role"], value: Record<string, unknown>): boolean {
  if (value.v !== 1) return false;
  if (role === "goal") return value.w === undefined && value.h === undefined;
  if (!Number.isSafeInteger(value.w) || !Number.isSafeInteger(value.h) ||
      (value.w as number) < 1 || (value.w as number) > 4_096 ||
      (value.h as number) < 1 || (value.h as number) > 4_096) return false;
  return role !== "stage" || (value.w === 1920 && value.h === 1080);
}

function closeSocket(socket: WebSocket, reason: string): void {
  try { socket.close(1008, reason); } catch { /* The socket may already be closed. */ }
}

function send(socket: WebSocket, value: unknown): void {
  try { socket.send(JSON.stringify(value)); } catch { /* Hibernated sockets can close during a send. */ }
}

function addCandidate(values: number[], value: number | null | undefined): void {
  if (typeof value === "number" && Number.isFinite(value)) values.push(value);
}

function parseJson(value: string | null): unknown | null {
  if (value === null) return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

function validGeneration(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
}

function readGeneration(value: string | null): number {
  const generation = Number(value);
  return Number.isSafeInteger(generation) && generation >= 0 ? generation : 0;
}

function linkRoleName(role: LinkRole): keyof LinkGenerations {
  return role === "o" ? "overlay" : role === "g" ? "goal" : "stage";
}

function linkRoleCode(role: SocketAttachment["role"]): LinkRole {
  return role === "overlay" ? "o" : role === "goal" ? "g" : "s";
}

function isTwitchId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value);
}

function numberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function parseAllowedHttpsOrigin(candidate: unknown, allowedOrigins: string | undefined): string | null {
  if (typeof candidate !== "string" || !allowedOrigins) return null;
  const origin = normalizeHttpsOrigin(candidate);
  if (!origin) return null;
  const allowed = allowedOrigins.split(",").map((value) => normalizeHttpsOrigin(value.trim())).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

export async function decryptTopfiSecret(keyBytes: Uint8Array, envelope: AesGcmEnvelope, channelId: string,
  allowedOrigins: string | undefined): Promise<TopfiSecret | null> {
  try {
    const value: unknown = JSON.parse(await decryptAesGcm(keyBytes, envelope, `${channelId}|topfi_secret`));
    if (!isRecord(value) || typeof value.apiKey !== "string" || typeof value.widgetKey !== "string") return null;
    const origin = parseAllowedHttpsOrigin(value.origin, allowedOrigins);
    return origin ? { origin, apiKey: value.apiKey, widgetKey: value.widgetKey } : null;
  } catch {
    return null;
  }
}

function normalizeHttpsOrigin(candidate: string): string | null {
  let url: URL;
  try { url = new URL(candidate); } catch { return null; }
  const withoutDefaultPort = candidate.endsWith(":443") ? candidate.slice(0, -4) : candidate;
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password || url.pathname !== "/" ||
      url.search || url.hash || url.origin !== withoutDefaultPort) return null;
  return url.origin;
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
    } catch { /* Malformed stale keys are ignored; a valid older key may still decrypt values. */ }
  }
  return keys;
}

function invalidTopfiStatusBody(elapsedMs: number): TopfiStatusBody {
  return {
    error: "invalid_status_payload",
    latency_ms: Math.max(0, Math.round(elapsedMs))
  };
}

function normalizeTopfiStatusReason(reason: unknown): TopfiStatusReason | null {
  return reason === "busy" || reason === "no_widget" || reason === "budget_exhausted" ? reason : null;
}

function isTopfiStatusPayload(value: unknown): value is ValidTopfiStatusPayload {
  return isRecord(value) && typeof value.ready === "boolean" && typeof value.busy === "boolean" &&
    isRecord(value.budget) && typeof value.budget.available === "boolean";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
