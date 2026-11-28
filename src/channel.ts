import { DurableObject } from "cloudflare:workers";
import type { AlertDocument, EventStatus, EventType, LayerAnimation, RenderState } from "./shared/types";
import { decryptAesGcm, encryptAesGcm, verifyLink, type AesGcmEnvelope, type LinkRole } from "./crypto";

const SCHEMA_VERSION = 3;
const QUEUE_TTL_MS = 120_000;
const SEEN_ID_TTL_MS = 60 * 60_000;
const SUB_MERGE_TTL_MS = 5 * 60_000;
const RECENT_TTL_MS = 24 * 60 * 60_000;
const USER_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;
const CLEANUP_INTERVAL_MS = 60 * 60_000;
const SOCKET_ROLES = ["overlay", "stage", "goal"] as const;
const EVENT_TYPES_TO_SEED: EventType[] = [
  "channel.raid", "channel.follow", "channel.subscribe", "channel.subscription.gift",
  "channel.subscription.message", "channel.cheer", "channel.bits.use",
  "channel.channel_points_custom_reward_redemption.add", "channel.shoutout.create",
  "channel.shoutout.receive", "channel.hype_train.begin", "channel.hype_train.progress",
  "channel.hype_train.end", "channel.chat.message", "alertwerk.test", "alertwerk.follow_wave"
];
const EVENT_VERSIONS: Record<EventType, string> = {
  "channel.raid": "1",
  "channel.follow": "2",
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

export class ChannelObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.runMigrations();
      await this.ensureSeeded();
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
    if (this.isSuspended()) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    this.advanceDueTransitions(now);
    this.trimRows(now);
    this.writeKv("cleanup_next_at", String(now + CLEANUP_INTERVAL_MS));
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
      .map((candidate) => readAttachment(candidate))
      .reduce((max, item) => Math.max(max, item.ownerGen), 0);
    attachment.helloAt = Math.max(Date.now(), latestHello + 1);
    attachment.ownerGen = latestGeneration + 1;
    socket.serializeAttachment(attachment);
    if (attachment.role === "stage") send(socket, { t: "stage_clear" });
    this.ctx.waitUntil(this.nextWake());
  }

  webSocketClose(): void {
    this.ctx.waitUntil(this.nextWake());
  }

  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "socket_error"); } catch { /* The socket may already be closed. */ }
    this.ctx.waitUntil(this.nextWake());
  }

  async getStageHolder(): Promise<StageHolderRow | null> {
    return this.readStageHolder();
  }

  async activate(channelId: string): Promise<boolean> {
    if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
    if (this.isSuspended()) return false;
    const current = this.readKv("channel_id");
    if (current && current !== channelId) throw new Error("channel_id_mismatch");
    this.writeKv("channel_id", channelId);
    if (this.readKv("link_gen") === null) {
      this.writeKv("link_gen", JSON.stringify({ overlay: 0, goal: 0, stage: 0 } satisfies LinkGenerations));
    }
    await this.nextWake();
    return true;
  }

  checkLink(channelId: string, role: LinkRole, generation: number): boolean {
    if (!isTwitchId(channelId) || channelId !== this.readKv("channel_id") || this.isSuspended()) return false;
    if (!Number.isSafeInteger(generation) || generation < 0) return false;
    const generations = this.readLinkGenerations();
    return generations[linkRoleName(role)] === generation;
  }

  getLinkGenerations(): LinkGenerations {
    return this.readLinkGenerations();
  }

  rotateLink(role: SocketAttachment["role"]): number | null {
    const channelId = this.readKv("channel_id");
    if (!channelId || !isSocketRole(role) || this.isSuspended()) return null;
    const generations = this.readLinkGenerations();
    generations[role] += 1;
    this.writeKv("link_gen", JSON.stringify(generations));
    for (const socket of this.ctx.getWebSockets(role)) closeSocket(socket, "link_rotated");
    return generations[role];
  }

  async setSuspended(suspended: boolean): Promise<void> {
    if (typeof suspended !== "boolean") throw new TypeError("invalid_suspended_state");
    const admin = this.readAdminConfig();
    admin.suspended = suspended;
    this.writeKv("admin", JSON.stringify(admin));
    if (suspended) {
      for (const socket of this.ctx.getWebSockets()) closeSocket(socket, "channel_suspended");
      await this.ctx.storage.deleteAlarm();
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
  ): Promise<"invalid_input" | "suspended" | "not_implemented"> {
    if (!isEventType(type) || version !== EVENT_VERSIONS[type] || typeof messageId !== "string" ||
        messageId.length === 0 || messageId.length > 256 || !Number.isSafeInteger(firstDeliveryTs) ||
        (firstDeliveryTs as number) <= 0 || !isRecord(event) || !isRecord(opts)) return "invalid_input";
    if ((opts.isTest !== undefined && typeof opts.isTest !== "boolean") ||
        (opts.runFx !== undefined && typeof opts.runFx !== "boolean") ||
        (opts.forceChoice !== undefined && (!Number.isInteger(opts.forceChoice) || (opts.forceChoice as number) < 0)) ||
        (opts.forceRuleId !== undefined && (!Number.isInteger(opts.forceRuleId) || (opts.forceRuleId as number) <= 0)) ||
        Object.keys(opts).some((key) => !["isTest", "forceChoice", "forceRuleId", "runFx"].includes(key))) {
      return "invalid_input";
    }
    if (this.isSuspended()) return "suspended";
    // TODO(#2): The ingest pipeline will use CtxSnapshot; isTest skips system filters, cooldowns, sub_merge, and history.
    // runFx defaults to false for simulations; alert actions still run, while Topfi remains local unless explicitly enabled.
    return "not_implemented";
  }

  async eventStatuses(seqs: number[]): Promise<string[]> {
    this.requireTestMode();
    if (seqs.length === 0) return [];
    const placeholders = seqs.map(() => "?").join(",");
    return this.ctx.storage.sql.exec<{ seq: number; status: string }>(
      `SELECT seq, status FROM event WHERE seq IN (${placeholders}) ORDER BY seq`, ...seqs
    ).toArray().map((row) => `${row.seq}:${row.status}`);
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
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const holder = this.readStageHolder();
    const queue = this.queuedWork();
    const cleanupAt = Number(this.readKv("cleanup_next_at")) || now + CLEANUP_INTERVAL_MS;
    const next = computeNextAlarm(now, {
      holderDeadline: holder?.deadline_at,
      queued: queue ? { oldestReceivedAt: queue.oldestReceivedAt, deliverable: false } : null,
      cleanupAt
    });
    if (next == null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }

  private queuedWork(): AlarmWork["queued"] {
    const oldest = this.ctx.storage.sql.exec<{ received_at: number }>(
      "SELECT received_at FROM event WHERE status = 'queued' ORDER BY received_at ASC LIMIT 1"
    ).toArray();
    if (oldest.length === 0) return null;
    return {
      oldestReceivedAt: oldest[0]!.received_at,
      deliverable: false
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

  private writeKv(key: string, value: string): void {
    this.ctx.storage.sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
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

  private getWebSockets(role: SocketAttachment["role"]): WebSocket[] {
    return this.ctx.getWebSockets(role);
  }

  private getOwner(role: SocketAttachment["role"]): WebSocket | null {
    const sockets = this.getWebSockets(role).filter((socket) => {
      const attachment = readAttachment(socket);
      return socket.readyState === WebSocket.OPEN && attachment.role === role && attachment.helloAt > 0;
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
  return typeof value === "string" && EVENT_TYPES_TO_SEED.includes(value as EventType);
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
