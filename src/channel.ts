import { DurableObject } from "cloudflare:workers";
import {
  EVENT_TYPES,
  RULE_EVENT_TYPES,
  type AlertDocument,
  type CtxSnapshot,
  type EventStatus,
  type EventType,
  type ResolvedScene,
  type Rule,
  type RuleAction,
  type RuleChoice,
  type RuleConditions,
  type RuleEventType,
  ruleEventTypeFor
} from "./shared/types";
import { resolveScene, validateComposition } from "./shared/compose";
import { CONTEXT_FIELDS, EVENT_FIELDS, fieldsForEvent, fieldsForRuleEvent, SUB_UPGRADE_CONTEXT_FIELDS,
  uncoveredLeaves } from "./shared/catalog";
import { applySubNotice, detectSubUpgrade, parseEvent, parsePersistedEvent, getChatBadgeRoles,
  getEventActor as parseEventActor, type ParsedEvent, type SubUpgradeInfo } from "./events";
import {
  boundDecisionTrace, evaluate, matchesCondition, remoteFieldsForEvaluation, ruleNeedsRemote, validateRule, type Decision,
  matchesLocal, type DecisionTrace, type EvalEnv
} from "./rules";
import type { DirectoryChannelStatus } from "./directory";
import { fixtureFor } from "./fixtures";
import { concreteSubType } from "./shared/subscription";
import { capChatReply, renderSafeChatReply } from "./actions/chat_reply";
import { isCounterName, resolveCounterDelta } from "./actions/counter";
import { obsSceneMessage } from "./actions/obs_scene";
import { renderDiscordWebhookTemplate, sendDiscordWebhook, validateDiscordWebhookUrl } from "./actions/webhook";
import { greet } from "./greet";
import { speak, speakPolicy } from "./voice";
import { DEFAULT_GOOGLE_TTS_VOICE, GOOGLE_TTS_VOICES, isGoogleTtsVoice } from "./shared/voice";
import { deleteMediaObject, exceedsChannelMediaQuota, MEDIA_RESERVATION_TTL_MS, mediaKindsForValidation,
  persistMediaMetadata, storeMediaUpload } from "./media";
import { matchesBlockTerms } from "./text-policy";
import { topfiFrameSource, topfiScenePlacement, type TopfiEmbed, type TopfiOverlayConfig } from "./stage";
import { STARTER_COMPOSITIONS, createRaidAlertDocument, createStandardAlertDocument } from "./composition-presets";
import { decryptAesGcm, encryptAesGcm, signLink, verifyLink, type AesGcmEnvelope, type LinkRole } from "./crypto";
import {
  MAX_ENVELOPE_BYTES, TOPFI_JOB_HOLD_GRACE_MS, TOPFI_MAX_AGE_MS, TOPFI_MAX_JOB_MS, TOPFI_POST_LIMIT,
  MAX_TOPFI_RESPONSE_BYTES, TOPFI_POST_TIMEOUT_MS, TOPFI_POST_WINDOW_MS,
  TOPFI_STATUS_TIMEOUT_MS, TOPFI_TYPES, buildEnvelope, classifyPost, nextBackoff, parseStatus,
  isValidTopfiJobId, normalizeTopfiReason, topfiEventId, topfiStageHoldDeadline, type TopfiPostResult, type TopfiStatus
} from "./topfi";
import {
  createAppAccessToken, eventSubConditionMatches, EVENTSUB_DEFINITIONS, getUserByLogin, getUsersByLogins, getUsers,
  getChannelInfo, getChannels, getStreams, getModerators, getVips, getSubscriptions, getChannelFollowers, refreshUserToken, sendChatMessage,
  getSubscriptionsPage,
  deleteEventSubSubscription, listEventSubSubscriptions, reconcileEventSubSubscriptions, isValidEventSubSecret,
  subscriptionMatches, validateUserToken, OAUTH_REQUIRED_SCOPES, type EventSubCreateIntent, type SubscriptionState,
  type UserToken
} from "./twitch";

const SCHEMA_VERSION = 13;
const QUEUE_TTL_MS = 120_000;
const SEEN_ID_TTL_MS = 60 * 60_000;
const SUB_MERGE_TTL_MS = 5 * 60_000;
const SUB_MERGE_WINDOW_MS = 60_000;
const RECENT_TTL_MS = 24 * 60 * 60_000;
const PENDING_EVAL_TTL_MS = 5 * 60_000;
const USER_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;
const ACCOUNT_AGE_CACHE_TTL_MS = 24 * 60 * 60_000;
const ROLE_CACHE_TTL_MS = 60 * 60_000;
const CATEGORY_CACHE_TTL_MS = 60_000;
const PENDING_EVAL_LIMIT = 10;
const PENDING_CHAT_EVAL_LIMIT = 10;
const PENDING_CHAT_WORK_WINDOW_MS = 60_000;
const REMOTE_FETCH_CONCURRENCY = 6;
const ALERT_LIMIT = 100;
const USER_LIST_LIMIT = 100;
const LIST_MEMBER_LIMIT = 5_000;
const CLEANUP_INTERVAL_MS = 60 * 60_000;
const TOKEN_REVALIDATION_INTERVAL_MS = 60 * 60_000;
const LIVE_STATE_REFRESH_MS = 10 * 60_000;
const EVENTSUB_RECONCILE_DELAYS = [5_000, 30_000, 120_000, 600_000, 3_600_000] as const;
const LIST_MEMBER_LOOKUP_CHUNK_SIZE = 99;
export const SUB_NOTICE_HOLD_MS = 3_000;
export const SUB_NOTICE_TTL_MS = 60_000;
export const SUB_SWITCH_GRACE_MS = 10 * 60_000;
export const SUB_STATE_ENDED_TTL_MS = 60 * 60_000;
export const SUB_SNAPSHOT_INTERVAL_MS = 7 * 24 * 60 * 60_000;
export const SUB_SNAPSHOT_RETRY_MS = 15 * 60_000;
export const SUB_SNAPSHOT_PAGES_PER_TICK = 3;
const SUBSCRIPTION_COVERAGE_TYPES = new Set([
  "channel.subscribe", "channel.subscription.end", "channel.subscription.message", "channel.chat.notification"
]);
const MIGRATION10_AUX_RECONCILE_KEY = "migration10_aux_eventsub_reconcile_pending";
const MIGRATION10_SEEN_ID_BACKFILL_SQL = `WITH assigned AS (
  SELECT seen_id.message_id, event.seq AS event_seq,
    SUM(CASE WHEN event.seq IS NULL THEN 1 ELSE 0 END) OVER (
      ORDER BY seen_id.seen_at, seen_id.message_id
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS orphan_rank
  FROM seen_id
  LEFT JOIN event ON event.message_id = seen_id.message_id
), max_event_seq AS (
  SELECT COALESCE(MAX(seq), 0) AS max_seq FROM event
)
UPDATE seen_id
SET arrival_seq = COALESCE(assigned.event_seq, max_event_seq.max_seq + assigned.orphan_rank)
FROM assigned CROSS JOIN max_event_seq
WHERE seen_id.message_id = assigned.message_id`;
const PENDING_EVAL_WAKE_SQL = `MAX(
  COALESCE(json_extract(event.plan, '$.notice_received_at'), json_extract(event.plan, '$.hold_until'), 0),
  COALESCE((SELECT CASE WHEN predecessor.status = 'pending_eval'
    THEN COALESCE(json_extract(predecessor.plan, '$.notice_received_at'),
      json_extract(predecessor.plan, '$.hold_until'), 0) ELSE 0 END
    FROM event AS predecessor
    WHERE predecessor.seq = json_extract(event.plan, '$.cooldown_blocked_seq')), 0),
  COALESCE((SELECT CASE WHEN predecessor.status = 'pending_eval'
    THEN COALESCE(json_extract(predecessor.plan, '$.notice_received_at'),
      json_extract(predecessor.plan, '$.hold_until'), 0) ELSE 0 END
    FROM event AS predecessor
    WHERE predecessor.seq = json_extract(event.plan, '$.merge_blocked_seq')), 0),
  COALESCE((WITH RECURSIVE deferred_predecessors(seq, wake_at) AS (
    SELECT predecessor.seq,
      COALESCE(json_extract(predecessor.plan, '$.notice_received_at'),
        json_extract(predecessor.plan, '$.hold_until'), 0)
    FROM event AS predecessor
    WHERE predecessor.seq = json_extract(event.plan, '$.defer_until_seq')
      AND predecessor.seq < event.seq AND predecessor.status = 'pending_eval'
    UNION ALL
    SELECT parent.seq,
      COALESCE(json_extract(parent.plan, '$.notice_received_at'), json_extract(parent.plan, '$.hold_until'), 0)
    FROM deferred_predecessors
    JOIN event AS child ON child.seq = deferred_predecessors.seq
    JOIN event AS parent ON parent.seq = json_extract(child.plan, '$.defer_until_seq')
    WHERE parent.seq < child.seq AND parent.status = 'pending_eval'
  ) SELECT MAX(wake_at) FROM deferred_predecessors), 0),
  COALESCE((SELECT MAX(blocking.next_at) FROM sub_end_reconcile AS target
    JOIN sub_end_reconcile AS blocking ON blocking.user_id = target.user_id AND blocking.seq <= target.seq
    WHERE target.seq = json_extract(event.plan, '$.defer_until_end_seq')
      AND target.defer_until_seq IS NOT NULL), 0)
)`;
export const EVENTSUB_RECONCILE_LEASE_TTL_MS = 120_000;
const EVENTSUB_LEASE_DRAIN_MS = 10_000;
const SOCKET_ROLES = ["overlay", "goal"] as const;
interface EventSubLeaseRecord { leaseId: string; generation: number | null; expiresAt: number }
interface PendingChatCreateIntent {
  type: "channel.chat.message";
  version: string;
  condition: Record<string, string>;
  callback: string;
  baselineIds: string[];
  secretVersion: string;
  generation: number;
}
const EVENT_TYPES_TO_SEED: RuleEventType[] = [...RULE_EVENT_TYPES];
const ACCEPTED_EVENT_TYPES: EventType[] = [...EVENT_TYPES];

function slugCounterLabel(label: string): string {
  const slug = label.toLocaleLowerCase("de-DE").replace(/ß/gu, "ss").normalize("NFKD")
    .replace(/\p{M}/gu, "").replace(/[^a-z0-9_-]+/gu, "-").replace(/-+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "");
  return slug || "zaehler";
}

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
    id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  { version: 3, statements: INDEX_STATEMENTS.slice(4) },
  { version: 4, statements: [
    "ALTER TABLE rule ADD COLUMN revision INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE alert ADD COLUMN revision INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE user_list ADD COLUMN revision INTEGER NOT NULL DEFAULT 1"
  ] },
  { version: 5, statements: [
    "ALTER TABLE rule ADD COLUMN record_id TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE alert ADD COLUMN record_id TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE user_list ADD COLUMN record_id TEXT NOT NULL DEFAULT ''",
    "UPDATE rule SET record_id = lower(hex(randomblob(16))) WHERE record_id = ''",
    "UPDATE alert SET record_id = lower(hex(randomblob(16))) WHERE record_id = ''",
    "UPDATE user_list SET record_id = lower(hex(randomblob(16))) WHERE record_id = ''",
    "CREATE UNIQUE INDEX rule_record_identity ON rule(record_id)",
    "CREATE UNIQUE INDEX alert_record_identity ON alert(record_id)",
    "CREATE UNIQUE INDEX list_record_identity ON user_list(record_id)"
  ] },
  { version: 6, statements: ["ALTER TABLE user_cache ADD COLUMN account_age_fetched_at INTEGER"] },
  { version: 7, statements: [
    "ALTER TABLE user_cache ADD COLUMN roles_fetched_at INTEGER",
    `UPDATE user_cache SET roles_fetched_at = CASE WHEN json_valid(roles) THEN MAX(
       COALESCE(CAST(json_extract(roles, '$.at') AS INTEGER), 0),
       COALESCE(CAST(json_extract(roles, '$.follower_at') AS INTEGER), 0)) ELSE fetched_at END WHERE roles IS NOT NULL`
  ] },
  { version: 8, statements: [
    "ALTER TABLE media ADD COLUMN pending_deletion INTEGER NOT NULL DEFAULT 0 CHECK (pending_deletion IN (0,1))",
    `CREATE TABLE media_upload_reservation (
      reservation_id TEXT PRIMARY KEY,
      bytes INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`
  ] },
  { version: 9, statements: [
    "ALTER TABLE event ADD COLUMN trace TEXT",
    "ALTER TABLE event ADD COLUMN history TEXT",
    `UPDATE event SET history = json_array(json_object('status', status, 'phase', phase, 'at', NULL,
      'reason', 'legacy_snapshot'))
      WHERE history IS NULL`,
    `CREATE TRIGGER event_log_history AFTER UPDATE OF status, phase ON event
      WHEN NEW.status <> OLD.status OR NEW.phase IS NOT OLD.phase
      BEGIN
        UPDATE event SET history = json_insert(COALESCE(NEW.history, '[]'), '$[#]', json_patch(
          json_object('status', NEW.status, 'phase', NEW.phase,
            'at', CAST((julianday('now') - (2440 * 1000 + 587.5)) * 864 * 1000 * 100 AS INTEGER)),
          CASE WHEN json_type(NEW.render, '$.reason') = 'text'
            AND json_extract(NEW.render, '$.reason') IS NOT json_extract(OLD.render, '$.reason')
            THEN json_object('reason', json_extract(NEW.render, '$.reason')) ELSE '{}' END
        )) WHERE seq = NEW.seq;
      END`
  ] },
  { version: 10, statements: [
    "ALTER TABLE seen_id ADD COLUMN arrival_seq INTEGER NOT NULL DEFAULT 0",
    MIGRATION10_SEEN_ID_BACKFILL_SQL,
    `CREATE TABLE sub_state (
      user_id TEXT PRIMARY KEY,
      login TEXT,
      tier TEXT NOT NULL CHECK (tier IN ('1000','2000','3000')),
      source TEXT NOT NULL CHECK (source IN ('paid','gift','prime')),
      ended_at INTEGER,
      ended_event_at INTEGER,
      updated_at INTEGER NOT NULL,
      source_event_at INTEGER NOT NULL,
      baseline_generation INTEGER NOT NULL DEFAULT 0 CHECK (baseline_generation >= 0)
    ) WITHOUT ROWID`,
    "CREATE INDEX sub_state_ended ON sub_state(ended_at) WHERE ended_at IS NOT NULL",
    `CREATE TABLE sub_notice (
      user_id TEXT NOT NULL,
      tier_key TEXT NOT NULL CHECK (tier_key IN ('1000','2000','3000','gift','unknown')),
      kind TEXT NOT NULL CHECK (kind IN ('sub','prime','gift')),
      is_prime INTEGER NOT NULL DEFAULT 0,
      duration_months INTEGER,
      received_at INTEGER NOT NULL,
      arrival_seq INTEGER NOT NULL,
      tier TEXT CHECK (tier IS NULL OR tier IN ('1000','2000','3000')),
      PRIMARY KEY (user_id, tier_key)
    ) WITHOUT ROWID`,
    `CREATE TABLE sub_end_reconcile (
      seq INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      message_id TEXT NOT NULL UNIQUE,
      tier TEXT NOT NULL CHECK (tier IN ('1000','2000','3000')),
      is_gift INTEGER NOT NULL CHECK (is_gift IN (0,1)),
      received_at INTEGER NOT NULL,
      next_at INTEGER NOT NULL,
      source_event_at INTEGER NOT NULL,
      defer_until_seq INTEGER,
      baseline_generation INTEGER NOT NULL DEFAULT 0 CHECK (baseline_generation >= 0)
    )`,
    "CREATE INDEX sub_end_reconcile_due ON sub_end_reconcile(next_at, received_at, seq)",
    `CREATE TABLE sub_message_reconcile (
      user_id TEXT PRIMARY KEY,
      login TEXT,
      tier TEXT NOT NULL CHECK (tier IN ('1000','2000','3000')),
      is_gift INTEGER CHECK (is_gift IS NULL OR is_gift IN (0,1)),
      is_prime INTEGER NOT NULL DEFAULT 0 CHECK (is_prime IN (0,1)),
      received_at INTEGER NOT NULL,
      next_at INTEGER NOT NULL,
      source_event_at INTEGER NOT NULL,
      arrival_seq INTEGER NOT NULL,
      defer_until_seq INTEGER,
      baseline_generation INTEGER NOT NULL DEFAULT 0 CHECK (baseline_generation >= 0)
    ) WITHOUT ROWID`,
    "CREATE INDEX sub_message_reconcile_due ON sub_message_reconcile(next_at, received_at)",
    `CREATE TABLE sub_transition (
      user_id TEXT PRIMARY KEY,
      previous_tier TEXT NOT NULL CHECK (previous_tier IN ('1000','2000','3000')),
      previous_source TEXT NOT NULL CHECK (previous_source IN ('paid','gift','prime')),
      transition_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      baseline_generation INTEGER NOT NULL DEFAULT 0 CHECK (baseline_generation >= 0)
    ) WITHOUT ROWID`,
    `INSERT OR IGNORE INTO kv (key, value)
      SELECT 'sub_arrival_seq', CAST(MAX(COALESCE((SELECT MAX(seq) FROM event), 0),
        COALESCE((SELECT MAX(arrival_seq) FROM seen_id), 0)) AS TEXT)`,
    `INSERT OR IGNORE INTO kv (key, value) VALUES ('${MIGRATION10_AUX_RECONCILE_KEY}', 'true')`
  ] },
  { version: 11, statements: [
    "ALTER TABLE event ADD COLUMN delivery_attempts INTEGER NOT NULL DEFAULT 0",
    `UPDATE event SET delivery_attempts = attempts, attempts = 0 WHERE NOT EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(event.plan)
        THEN COALESCE(json_extract(event.plan, '$.actions'), '[]') ELSE '[]' END) AS action
      WHERE json_extract(action.value, '$.type') = 'topfi')`,
    `UPDATE event SET
       delivery_attempts = MAX(0, attempts - CASE
         WHEN json_valid(render) AND json_type(render, '$.topfi.attempts') = 'integer'
           THEN MIN(attempts, MAX(0, CAST(json_extract(render, '$.topfi.attempts') AS INTEGER)))
         ELSE 0 END),
       attempts = CASE
         WHEN json_valid(render) AND json_type(render, '$.topfi.attempts') = 'integer'
           THEN MIN(attempts, MAX(0, CAST(json_extract(render, '$.topfi.attempts') AS INTEGER)))
         ELSE 0 END
     WHERE EXISTS (
       SELECT 1 FROM json_each(CASE WHEN json_valid(event.plan)
         THEN COALESCE(json_extract(event.plan, '$.actions'), '[]') ELSE '[]' END) AS action
       WHERE json_extract(action.value, '$.type') = 'topfi')`,
    `UPDATE kv SET value = json_set(value, '$.enabled', json('false'))
       WHERE key = 'topfi' AND json_valid(value)`
  ] },
  { version: 12, statements: [] },
  { version: 13, statements: [] }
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
  role: "overlay" | "goal";
  helloAt: number;
  ownerGen: number;
  counter?: string | null;
}

interface FixtureEventOptions {
  count: number;
  status: string;
  priority?: number;
  deadlineAt?: number | null;
  nextTryAt?: number | null;
  fxPending?: boolean;
  fxDueAt?: number | null;
  receivedAt?: number;
  phase?: string | null;
  startedSeen?: boolean;
  seen?: boolean;
  seenAt?: number;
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
  topfi_id: string | null;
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
  delivery_attempts: number;
  next_try_at: number | null;
  fx_pending: number;
  fx_due_at: number | null;
  deadline_at: number | null;
  payload: string;
  plan: string | null;
  render: string | null;
  trace: string | null;
  history: string | null;
}

interface PendingEvalWork {
  row: EventSqlRow;
  planJson: string | null;
  event: ParsedEvent;
  snapshot: CtxSnapshot;
  options: Record<string, unknown>;
  rules: Rule[];
  counterReferences: string[];
  fields: string[];
}

interface RemoteFetchTask {
  kind: "users" | "own_channel" | "actor_channel" | "channels" | "moderators" | "vips" | "subscriptions" | "followers";
  userIds: string[];
  actorId?: string;
  seqs: number[];
  run(): Promise<unknown>;
  ok?: boolean;
  deferred?: boolean;
  error?: string;
  value?: unknown;
}

interface TickFetchBudget {
  requestCount: number;
  deadlineAt: number;
  activeConnections: number;
  connectionWaiters: Array<() => void>;
  cancelSignal?: AbortSignal;
}

interface TestFetchRequestGate {
  path: string;
  entered: Promise<void>;
  resolveEntered(): void;
  enteredState: boolean;
  release: Promise<void>;
  resolveRelease(): void;
}

type ActionFetcher = (input: RequestInfo | URL, init?: RequestInit,
  prepareDispatch?: () => Promise<(() => void) | void>) => Promise<Response>;

type TopfiDispatchGuardReason = "disabled" | "origin_changed" | "unclear_deadline" | "event_changed" | "suspended";

class TopfiDispatchGuardError extends Error {
  constructor(readonly reason: TopfiDispatchGuardReason) {
    super(`topfi_dispatch_guard_${reason}`);
  }
}

interface SubSnapshotState {
  generation?: number;
  baseline_stale?: boolean;
  run_at?: number;
  cursor?: string | null;
  next_at?: number;
  done_at?: number;
  deferrals?: number;
  held_users?: string[];
}

type SubscriptionTier = "1000" | "2000" | "3000";

interface SubscriptionNotice {
  kind: "sub" | "prime" | "gift";
  is_prime: boolean;
  duration_months: number | null;
  tier: SubscriptionTier | null;
}

interface CachedSubscriptionNoticeEvidence {
  notice: SubscriptionNotice;
  consumed: Array<{ tier_key: string; received_at: number }>;
}

type RoleSource = "vip" | "mod" | "sub" | "follower";

interface RuleSqlRow extends Record<string, string | number | null> {
  id: number;
  record_id: string;
  event_type: string;
  position: number;
  enabled: number;
  name: string;
  conditions: string;
  cooldown_s: number;
  cooldown_scope: "rule" | "user";
  priority: number;
  is_fallback: number;
  is_legacy_fallback: number;
  always_actions: string;
  choices: string;
  text_override: string | null;
  needs_remote: number;
  tts_user_text: number | null;
  updated_at: number;
  revision: number;
}

function sameRuleEffect(left: RuleSqlRow, right: RuleSqlRow): boolean {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (!isRecord(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])]));
  };
  const effect = (row: RuleSqlRow): string => JSON.stringify(normalize({
    enabled: row.enabled, priority: row.priority, text_override: row.text_override,
    cooldown_s: row.cooldown_s, cooldown_scope: row.cooldown_scope,
    always_actions: parseJson(row.always_actions), choices: parseJson(row.choices), tts_user_text: row.tts_user_text
  }));
  return effect(left) === effect(right);
}

function eventSubTypesChanged(before: readonly string[], after: readonly string[]): boolean {
  const afterTypes = new Set(after);
  return before.length !== afterTypes.size || before.some((type) => !afterTypes.has(type));
}

function cooldownOrderingEventTypes(eventType: EventType): readonly [EventType, EventType] {
  if (ruleEventTypeFor(eventType) === "alertwerk.sub") {
    return ["channel.subscribe", "channel.subscription.message"];
  }
  return [eventType, eventType];
}

interface EventActor {
  id: string | null;
  login: string | null;
  name: string | null;
}

interface TopfiSecret {
  overlayUrl: string;
  apiUrl: string;
  apiKey: string;
}

type TopfiSecretInput =
  | { overlay_url: string; api_url: string; api_key: string }
  | { origin: string; apiKey: string; widgetKey: string };

interface TopfiConfiguration {
  secret: TopfiSecret;
  version: number;
}

interface TopfiRequestRevalidation {
  configurationCurrent: boolean;
  eventCurrent: boolean;
  row: EventSqlRow | null;
}

interface StoredWebhookTarget {
  id: string;
  name: string;
  host: string;
  kid: string;
  iv: string;
  ct: string;
}

interface WebhookTargetInput { id: string; name: string; host: string; url: string }

interface TopfiStatusBody {
  ready?: boolean;
  reason?: TopfiStatusReason | null;
  busy?: boolean;
  budget?: { available: boolean };
  configured?: boolean;
  enabled?: boolean;
  checking?: boolean;
  last?: { at: number; ready: boolean; reason: TopfiStatusReason | null; busy: boolean;
    budget: { available: boolean } } | null;
  warning?: { at: number; reason: string } | null;
  error?: string;
  latency_ms?: number;
}

type TopfiStatusReason = "busy" | "no_widget" | "budget_exhausted" | "unavailable";

interface LinkGenerations {
  overlay: number;
  goal: number;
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

export function eventSubGenerationsMatch(expectedRetry: number, expectedReconcile: number,
  retry: number, reconcile: number): boolean {
  return expectedRetry === retry && expectedReconcile === reconcile;
}

export function removeEventSubIds(state: SubscriptionState, removed: ReadonlySet<string>): SubscriptionState {
  const enabledTypesById = Object.fromEntries(Object.entries(state.enabledTypesById ?? {})
    .filter(([id]) => !removed.has(id)));
  return {
    ids: state.ids.filter((id) => !removed.has(id)),
    observedIds: (state.observedIds ?? []).filter((id) => !removed.has(id)),
    secretVersions: Object.fromEntries(Object.entries(state.secretVersions ?? {}).filter(([id]) => !removed.has(id))),
    ...(Object.keys(enabledTypesById).length > 0 ? { enabledTypesById } : {})
  };
}

export type SuspensionResult = { ok: true; status: DirectoryChannelStatus } | { ok: false; error: string };

export async function runSuspensionUnderEventSubLease(acquire: () => Promise<{ release: () => void | Promise<void> } | null>,
  isSuspended: () => boolean, suspend: () => Promise<void>, confirm?: () => Promise<void>): Promise<void> {
  const lease = await acquire();
  if (!lease) throw new Error("eventsub_reconcile_busy");
  try {
    if (isSuspended()) await confirm?.();
    else await suspend();
  } finally {
    await lease.release();
  }
}

export async function reconcileLocalEventSubChatSlot(input: {
  enabled: boolean;
  removeOwnedChat: () => Promise<void>;
  syncSlot: () => Promise<boolean>;
  isCurrent: () => boolean;
}): Promise<"skipped_local" | "retry" | "stale"> {
  if (!input.enabled) {
    await input.removeOwnedChat();
    if (!input.isCurrent()) return "stale";
  }
  const slotSynced = await input.syncSlot();
  if (!input.isCurrent()) return "stale";
  return slotSynced ? "skipped_local" : "retry";
}

export function socketAutoResponseIsFresh(timestamp: Date | null, now = Date.now(), fallbackAt = now): boolean {
  if (timestamp === null) return now - fallbackAt <= 90_000;
  const timestampMs = timestamp.getTime();
  return Number.isFinite(timestampMs) && now - timestampMs <= 90_000;
}

export class ChannelObject extends DurableObject<Env> {
  private readonly appTokenPromises = new Map<typeof fetch, Promise<string>>();
  private userTokenPromise: Promise<string> | null = null;
  private userTokenPromiseFetcher: typeof fetch | null = null;
  private userRefreshPromise: Promise<UserToken> | null = null;
  private userRefreshPromiseFetcher: typeof fetch | null = null;
  private subSnapshotTask: Promise<void> | null = null;
  private eventSubReconcileOwner: EventSubLeaseRecord & { persistent: boolean; released: Promise<void>;
    resolve: () => void } | null = null;
  private overlayMediaTokenWrites = 0;
  private chatRulesCache: Rule[] | null = null;
  private shouldFailNextIngestAfterEventForTest = false;
  private readonly chatChatterAt = new Map<string, number>();
  private readonly chatSeenIds = new Map<string, number>();
  private readonly chatActionAt: number[] = [];
  private readonly chatRecent: Array<{ at: number; userId: string | null }> = [];
  private comboWindowReadCount = 0;
  private chatSilentSessionId: number | null = null;
  private chatSilentCount = 0;
  private lastChatReplyAt = 0;
  private testAfterChatSlotSync = false;
  private readonly appTokenOnly: boolean;
  private fetchFixtures: Array<{ path?: string; status?: number; body?: unknown; headers?: Record<string, string>;
    text?: string; error?: string; delayMs?: number }> = [];
  private readonly testFetchRequestGates: TestFetchRequestGate[] = [];
  private testFetchRequestGateAborted = false;
  private readonly handledWebSocketCloses = new WeakSet<WebSocket>();
  private observedOverlayOwner: WebSocket | null = null;
  private readonly autoResponseTimestampsForTest = new Map<number, Date | null>();
  private readonly fetchCalls: Array<{ url: string; method: string; headers: Record<string, string>; body: string;
    redirect?: RequestRedirect; topfiApiKeyMatchesSecret?: boolean }> = [];
  private userCacheCleanupRowsExamined = 0;
  private lastTickRequestCount = 0;
  private activeAlarmController: AbortController | null = null;
  private activeAlarmWork: Promise<void> | null = null;
  private testTokenRequestCount = 0;
  private actionEnvOverrides: Record<string, string | null> = {};
  private throwNextFxActionForTest = false;
  private throwCounterActionAfterValueForTest = false;
  private topfiPostSecretLookup = false;
  private topfiPostSecretPauseEnabledForTest = false;
  private topfiPostSecretPauseEnteredForTest = false;
  private readonly topfiPostSecretPauseResolversForTest: Array<() => void> = [];
  private topfiConfigurationSecretPauseEnabledForTest = false;
  private topfiConfigurationSecretPauseEnteredForTest = false;
  private readonly topfiConfigurationSecretPauseResolversForTest: Array<() => void> = [];
  private topfiPostSendPauseEnabledForTest = false;
  private topfiPostSendPauseEnteredForTest = false;
  private readonly topfiPostSendPauseResolversForTest: Array<() => void> = [];
  private topfiConnectionSaturatedForTest = false;
  private readonly topfiConnectionBudgetsForTest = new Set<TickFetchBudget>();
  private topfiStatusPauseEnabledForTest = false;
  private topfiStatusPauseEnteredForTest = false;
  private readonly topfiStatusPauseResolversForTest: Array<() => void> = [];
  private topfiPostResponsePauseEnabledForTest = false;
  private topfiPostResponsePauseEnteredForTest = false;
  private readonly topfiPostResponsePauseResolversForTest: Array<() => void> = [];
  private userAccessTokenOverrideForTest: string | null = null;
  private readonly earlyTopfiMessages = new Map<string, { at: number; value: Record<string, unknown> }>();
  private readonly pendingBackgroundWork = new Set<Promise<unknown>>();
  private readonly pendingManualTestWork = new Set<Promise<unknown>>();
  private readonly manualTestAbortControllers = new Map<Promise<unknown>, AbortController>();
  private testAlarmSuppressionCount = 0;
  private testAlarmSuppressionSetForTest = false;
  private fetcher: ActionFetcher = (input, init, beforeDispatch) =>
    this.fetchActionNetwork(input, init, undefined, beforeDispatch);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.appTokenOnly = ctx.id.name === "application";
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.runMigrations();
      if (this.appTokenOnly) return;
      await this.ensureSeeded();
      this.invalidateRuleCache();
      const channelId = this.readKv("channel_id");
      if (channelId) await this.refreshOverlayMediaToken(channelId);
      if (channelId && this.isActivated() && !this.isSuspended()) await this.schedulePendingAuxEventSubReconcile();
      await this.nextWake();
    });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return this.handleRulesCrud(request);
    }
    const url = new URL(request.url);
    const role = url.searchParams.get("r");
    if (!isSocketRole(role) || !await this.requestHasRoleCredential(request, role)) return new Response(null, { status: 404 });
    const counter = role === "goal" ? url.searchParams.get("c") : null;
    if (counter !== null && !isCounterName(counter)) return new Response(null, { status: 404 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, helloAt: 0, ownerGen: 0, counter } satisfies SocketAttachment);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "alertwerk.v1" }
    });
  }

  private async handleRulesCrud(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/events" && request.method === "GET") return this.listEventLog(url);
    const eventDetailMatch = path.match(/^\/events\/([1-9][0-9]*)$/u);
    if (eventDetailMatch && request.method === "GET") return this.readEventDetail(Number(eventDetailMatch[1]));
    const replayMatch = path.match(/^\/events\/([1-9][0-9]*)\/replay$/u);
    if (replayMatch && request.method === "POST") {
      if (request.body) {
        const parsed = await readApiJson(request, 1_024);
        if (!parsed.ok) return apiError(parsed.error, parsed.status);
        if (Object.keys(parsed.value).length > 0) return apiError("invalid_replay_request", 400);
      }
      return this.replayEvent(Number(replayMatch[1]), request.headers.get("x-alertwerk-actor-id"));
    }
    if (path === "/catalog" && request.method === "GET") {
      const fields_by_event = Object.fromEntries(EVENT_TYPES.map((type) => [type, fieldsForEvent(type)]));
      const rule_fields_by_event = Object.fromEntries(RULE_EVENT_TYPES.map((type) => [type, fieldsForRuleEvent(type)]));
      return apiJson({ event_types: EVENT_TYPES, rule_event_types: RULE_EVENT_TYPES, fields: EVENT_FIELDS,
        context_fields: CONTEXT_FIELDS, fields_by_event, rule_fields_by_event, uncovered_leaves: uncoveredLeaves });
    }
    if (path === "/config" && request.method === "GET") {
      return apiJson({ config: parseJson(this.readKv("config")), block_terms: parseJson(this.readKv("block_terms")) ?? [],
        revision: Number(this.readKv("settings_revision") ?? 1) });
    }
    if (path === "/config" && request.method === "PUT") return this.updateSettingsConfig(await readApiJson(request, 16 * 1024));
    if (path === "/voices" && request.method === "GET") {
      const voice = parseJson(this.readKv("voice_default"));
      return apiJson({ provider: "google", voice: isRecord(voice) && isGoogleTtsVoice(voice.voice)
        ? voice.voice : DEFAULT_GOOGLE_TTS_VOICE, voices: GOOGLE_TTS_VOICES });
    }
    if (path === "/voices" && request.method === "PUT") {
      const parsed = await readApiJson(request, 2_048);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      if (Object.keys(parsed.value).some((key) => key !== "voice") || typeof parsed.value.voice !== "string" ||
          !isGoogleTtsVoice(parsed.value.voice)) return apiValidation([{ field: "voice", code: "voice" }]);
      this.writeKv("voice_default", JSON.stringify({ provider: "google", voice: parsed.value.voice }));
      return apiJson({ provider: "google", voice: parsed.value.voice });
    }
    if (path === "/voices/preview" && request.method === "POST") return this.previewVoice(await readApiJson(request, 2_048));
    if (path === "/topfi" && request.method === "GET") {
      const value = parseJson(this.readKv("topfi"));
      const embed = isRecord(value) && isRecord(value.embed) ? value.embed as unknown as TopfiEmbed
        : { x: 1245, foot: 818, size: 510, subtitles: true };
      const previewMediaId = isRecord(value) && typeof value.preview_media_id === "number" &&
        Number.isSafeInteger(value.preview_media_id) && value.preview_media_id > 0
        ? value.preview_media_id as number : null;
      const previewKind = previewMediaId === null ? null : this.ctx.storage.sql.exec<{ kind: string }>(
        "SELECT kind FROM media WHERE id = ? AND pending_deletion = 0", previewMediaId
      ).toArray()[0]?.kind;
      return apiJson({ enabled: isRecord(value) && value.enabled === true, embed,
        preview_media_id: previewKind === "image" ? previewMediaId : null,
        scene_place: topfiScenePlacement(embed, this.sceneSize()) });
    }
    if (path === "/topfi" && request.method === "PUT") return await this.updateTopfiSettings(await readApiJson(request, 2_048));
    if (path === "/rules" && request.method === "GET") {
      const eventType = url.searchParams.get("event_type");
      if (eventType && !(RULE_EVENT_TYPES as readonly string[]).includes(eventType)) return apiError("invalid_event_type", 400);
      const rules = this.readRules(eventType as RuleEventType | null);
      return apiJson({ rules });
    }
    if (path === "/rules/counts" && request.method === "GET") {
      return apiJson({ counts: this.enabledRuleCounts() });
    }
    if (path === "/rules" && request.method === "POST") {
      const parsed = await readApiJson(request, 64 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.createRule(parsed.value);
    }
    if (path === "/rules/reorder" && request.method === "POST") {
      const parsed = await readApiJson(request, 16 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.reorderRules(parsed.value);
    }
    const ruleMatch = path.match(/^\/rules\/([1-9][0-9]*)$/u);
    const previewMatch = path.match(/^\/rules\/([1-9][0-9]*)\/preview$/u);
    if (previewMatch && request.method === "POST") {
      const parsed = await readApiJson(request, 16 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.previewRule(Number(previewMatch[1]), parsed.value);
    }
    if (ruleMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 64 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateRule(Number(ruleMatch[1]), parsed.value);
    }
    if (ruleMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteRule(Number(ruleMatch[1]), parsed.value);
    }
    if (path === "/alerts" && request.method === "GET") {
      return apiJson({ alerts: this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
        "SELECT id, record_id, name, doc, revision FROM alert ORDER BY id"
      ).toArray().map((row) => ({ id: row.id, record_id: row.record_id, name: row.name,
        doc: parseJson(row.doc), revision: row.revision })) });
    }
    if (path === "/alerts" && request.method === "POST") {
      const parsed = await readApiJson(request, 72 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.createAlert(parsed.value);
    }
    const alertMatch = path.match(/^\/alerts\/([1-9][0-9]*)$/u);
    if (alertMatch && request.method === "GET") {
      const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
        "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", Number(alertMatch[1])
      ).toArray()[0];
      return row ? apiJson({ ...row, doc: parseJson(row.doc) }) : apiError("alert_not_found", 404);
    }
    if (alertMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 72 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateAlert(Number(alertMatch[1]), parsed.value);
    }
    if (alertMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteAlert(Number(alertMatch[1]), parsed.value);
    }
    if (path === "/media" && request.method === "GET") return this.readMedia();
    if (path === "/media" && request.method === "POST") return this.createMedia(request);
    const mediaMatch = path.match(/^\/media\/([1-9][0-9]*)$/u);
    if (mediaMatch && request.method === "PATCH") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateMedia(Number(mediaMatch[1]), parsed.value);
    }
    if (mediaMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteMedia(Number(mediaMatch[1]), parsed.value);
    }
    if (path === "/lists" && request.method === "GET") {
      return apiJson({ lists: this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
        "SELECT id, record_id, name, system, revision FROM user_list ORDER BY system DESC, name COLLATE NOCASE"
      ).toArray().map((row) => ({ id: row.id, record_id: row.record_id, name: row.name,
        system: row.system === 1, revision: row.revision })) });
    }
    if (path === "/lists" && request.method === "POST") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.createList(parsed.value);
    }
    const listMembersMatch = path.match(/^\/lists\/([1-9][0-9]*)\/members$/u);
    if (listMembersMatch && request.method === "GET") return this.readListMembers(Number(listMembersMatch[1]), url);
    if (listMembersMatch && request.method === "POST") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      const unknown = Object.keys(parsed.value).find((key) => ![
        "logins", "user_ids", "user_id", "login", "display_name", "expected_revision", "expected_record_id"
      ].includes(key));
      if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
      if ((parsed.value.logins !== undefined ? 1 : 0) + (parsed.value.user_ids !== undefined ? 1 : 0) +
          (parsed.value.user_id !== undefined ? 1 : 0) > 1) {
        return apiValidation([{ field: "logins", code: "ambiguous_shape" }]);
      }
      if (Array.isArray(parsed.value.logins)) {
        const logins = parsed.value.logins;
        if (logins.length < 1 || logins.length > 100 ||
            !logins.every((login) => typeof login === "string" && isLogin(login)) ||
            new Set((logins as string[]).map((login) => login.toLowerCase())).size !== logins.length) {
          return apiValidation([{ field: "logins", code: "members" }]);
        }
        try {
          const resolved = await this.getUsersByLogins(logins as string[]);
          const byLogin = new Map(resolved.filter(isHelixUserRecord).map((user) => [user.login.toLowerCase(), user]));
          const members = (logins as string[]).map((login) => byLogin.get(login.toLowerCase())).filter(
            (user): user is HelixUserRecord => user !== undefined
          ).map((user) => ({ user_id: user.id, login: user.login, display_name: user.display_name }));
          const missing = (logins as string[]).filter((login) => !byLogin.has(login.toLowerCase()));
          if (members.length === 0) return apiJson({ error: "validation_failed",
            fields: [{ field: "logins", code: "user_not_found", values: missing }] }, 400);
          return this.addResolvedListMembers(Number(listMembersMatch[1]), parsed.value, members, missing);
        } catch {
          return apiError("helix_unavailable", 502);
        }
      }
      if (Array.isArray(parsed.value.user_ids)) {
        const userIds = parsed.value.user_ids;
        if (userIds.length < 1 || userIds.length > 100 ||
            !userIds.every((userId) => typeof userId === "string" && isTwitchId(userId)) ||
            new Set(userIds as string[]).size !== userIds.length) {
          return apiValidation([{ field: "user_ids", code: "members" }]);
        }
        try {
          const resolved = await this.withAppAccessToken((token) => getUsers(token, this.env.TWITCH_CLIENT_ID!,
            userIds as string[]));
          const byId = new Map(resolved.filter(isHelixUserRecord).map((user) => [user.id, user]));
          const members = (userIds as string[]).map((userId) => byId.get(userId)).filter(
            (user): user is HelixUserRecord => user !== undefined
          ).map((user) => ({ user_id: user.id, login: user.login, display_name: user.display_name }));
          const missing = (userIds as string[]).filter((userId) => !byId.has(userId));
          if (members.length === 0) return apiJson({ error: "validation_failed",
            fields: [{ field: "user_ids", code: "user_not_found", values: missing }] }, 400);
          return this.addResolvedListMembers(Number(listMembersMatch[1]), parsed.value, members, missing, "user_ids");
        } catch {
          return apiError("helix_unavailable", 502);
        }
      }
      return this.addListMember(Number(listMembersMatch[1]), parsed.value);
    }
    const listMemberMatch = path.match(/^\/lists\/([1-9][0-9]*)\/members\/([0-9]{1,25})$/u);
    if (listMemberMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteListMember(Number(listMemberMatch[1]), listMemberMatch[2]!, parsed.value);
    }
    const listMatch = path.match(/^\/lists\/([1-9][0-9]*)$/u);
    if (listMatch && request.method === "GET") {
      const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
        "SELECT id, record_id, name, system, revision FROM user_list WHERE id = ?", Number(listMatch[1])
      ).toArray()[0];
      return row ? apiJson({ ...row, system: row.system === 1 }) : apiError("list_not_found", 404);
    }
    if (listMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateList(Number(listMatch[1]), parsed.value);
    }
    if (listMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteList(Number(listMatch[1]), parsed.value);
    }
    return apiError("not_found", 404);
  }

  private listEventLog(url: URL): Response {
    const allowed = new Set(["type", "status", "test", "from", "to", "user", "before", "limit"]);
    if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) return apiError("invalid_event_filter", 400);
    const type = url.searchParams.get("type");
    const status = url.searchParams.get("status");
    const origin = url.searchParams.get("test") ?? "all";
    const from = parseEventFilterNumber(url.searchParams.get("from"));
    const to = parseEventFilterNumber(url.searchParams.get("to"));
    const before = parseEventFilterNumber(url.searchParams.get("before"));
    const limitValue = parseEventFilterNumber(url.searchParams.get("limit"));
    const limit = limitValue ?? 50;
    const user = url.searchParams.get("user")?.trim() ?? "";
    if ((type !== null && !isEventType(type)) || (status !== null && !isEventStatus(status)) ||
        !["all", "test", "real"].includes(origin) || from === null && url.searchParams.has("from") ||
        to === null && url.searchParams.has("to") || before === null && url.searchParams.has("before") ||
        limitValue === null && url.searchParams.has("limit") || limit < 1 || limit > 100 ||
        from !== null && to !== null && from > to || user.length > 80) return apiError("invalid_event_filter", 400);
    const completed = "status NOT IN ('queued','playing','pending_eval','delegating') " +
      "AND deadline_at IS NULL AND next_try_at IS NULL AND fx_pending = 0";
    const where = [`(seq IN (SELECT seq FROM event WHERE ${completed} AND json_extract(plan, '$.replay_of') IS NULL
      ORDER BY seq DESC LIMIT 500) OR seq IN (SELECT seq FROM event WHERE ${completed} AND
      json_extract(plan, '$.replay_of') IS NOT NULL ORDER BY seq DESC LIMIT 50) OR
      status IN ('queued','playing','pending_eval','delegating') OR deadline_at IS NOT NULL OR next_try_at IS NOT NULL OR fx_pending = 1)`];
    const values: Array<string | number> = [];
    if (type) { where.push("event_type = ?"); values.push(type); }
    if (status) { where.push("status = ?"); values.push(status); }
    if (origin === "test") where.push("is_test = 1");
    if (origin === "real") where.push("is_test = 0");
    if (from !== null) { where.push("received_at >= ?"); values.push(from); }
    if (to !== null) { where.push("received_at <= ?"); values.push(to); }
    if (before !== null) { where.push("seq < ?"); values.push(before); }
    if (user) {
      const like = `%${user.replace(/[\\%_]/gu, "\\$&")}%`;
      where.push(`(user_id = ? OR lower(COALESCE(user_login, '')) LIKE lower(?) ESCAPE '\\' ` +
        `OR lower(COALESCE(user_name, '')) LIKE lower(?) ESCAPE '\\')`);
      values.push(user, like, like);
    }
    const rows = this.ctx.storage.sql.exec<EventSqlRow>(
      `SELECT * FROM event WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`, ...values, limit + 1
    ).toArray();
    const hasMore = rows.length > limit;
    const visible = rows.slice(0, limit);
    return apiJson({ events: visible.map((row) => this.eventListItem(row)),
      next_before: hasMore ? visible.at(-1)?.seq ?? null : null, limit });
  }

  private eventListItem(row: EventSqlRow): Record<string, unknown> {
    const plan = parseJson(row.plan);
    const trace = parseJson(row.trace);
    const matched = isRecord(trace) && Array.isArray(trace.rules)
      ? trace.rules.filter(isRecord).find((rule) => rule.id === row.rule_id) : null;
    return {
      seq: row.seq, message_id: row.message_id, type: row.event_type, version: row.event_version,
      user_id: row.user_id, user_login: row.user_login, user_name: row.user_name,
      summary: eventLogSummary(row.event_type, row.event_version, row.payload), received_at: row.received_at, occurred_at: row.occurred_at,
      status: row.status, phase: row.phase, rule_id: row.rule_id,
      rule_name: isRecord(matched) && typeof matched.name === "string" ? matched.name : null,
      choice_index: row.choice_index, blocked: row.blocked === 1, is_test: row.is_test === 1,
      delivery_id: row.delivery_id, replay_of: isRecord(plan) && Number.isSafeInteger(plan.replay_of) ? plan.replay_of : null
    };
  }

  private readEventDetail(seq: number): Response {
    if (!Number.isSafeInteger(seq)) return apiError("event_not_found", 404);
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", seq).toArray()[0];
    if (!row) return apiError("event_not_found", 404);
    const blocked = row.blocked === 1;
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const renderValue = parseJson(row.render);
    const render = isRecord(renderValue) ? renderValue : {};
    const topfiDiagnostic = isRecord(render.topfi) ? render.topfi : {};
    const traceValue = parseJson(row.trace);
    const trace = isRecord(traceValue) ? structuredClone(traceValue) : null;
    if (trace && blocked) maskDecisionTrace(trace);
    const payload = parseJson(row.payload);
    const historyValue = parseJson(row.history);
    const storedHistory = Array.isArray(historyValue) ? historyValue.filter(isRecord) : [];
    const terminalPlayback = ["done", "delegated", "failed", "expired"].includes(row.status)
      ? [...storedHistory].reverse().find((entry) => entry.status === row.status && entry.phase === null)
      : undefined;
    const playbackAt = typeof terminalPlayback?.at === "number" ? terminalPlayback.at : null;
    const actions: Array<Record<string, unknown>> = Array.isArray(plan.actions) ? plan.actions.filter(isRecord).map((action, index) => {
      const fx = Array.isArray(render.fx) ? render.fx.filter(isRecord).find((item) => item.i === index) : null;
      const isPlaybackAction = action.type === "alert" || action.type === "topfi";
      const playbackState = row.status === "done" || row.status === "delegated" ? "done" :
        row.status === "failed" || row.status === "expired" ? "failed" :
          row.status === "playing" || row.status === "delegating" ? "running" : "pending";
      const actionState = fx?.state ?? (isPlaybackAction ? playbackState : action.state ?? "unknown");
      return {
        index, type: action.type, state: actionState === "pending" || actionState === "running" ? "unknown" : actionState,
        source: action.source ?? null,
        reason: fx?.drop_reason ?? fx?.error ?? fx?.reason ?? action.drop_reason ?? action.error ??
          (action.type === "topfi" ? topfiDiagnostic.reason : null) ?? null,
        http_status: fx?.http_status ?? fx?.status ?? action.http_status ?? action.status ??
          (action.type === "topfi" ? topfiDiagnostic.status : null) ?? null,
        ...(action.type === "topfi" ? { fallback: topfiDiagnostic.fallback === true } : {}),
        at: isPlaybackAction ? playbackAt : fx?.at ?? action.updated_at ?? null
      };
    }) : [];
    const ttsDiagnostics = Array.isArray(render.fx) ? render.fx.filter(isRecord)
      .filter((entry) => entry.type === "tts" && !Number.isSafeInteger(entry.i))
      .map((entry) => ({ index: null, type: "tts", state: "failed",
        reason: typeof entry.reason === "string" ? entry.reason : null,
        http_status: null, at: typeof entry.at === "number" ? entry.at : null })) : [];
    actions.push(...ttsDiagnostics);
    const history = storedHistory.map((entry) => ({
      status: entry.status, phase: entry.phase, state: eventHistoryState(entry.status, entry.phase), at: entry.at,
      ...(typeof entry.reason === "string" ? { reason: entry.reason } : {})
    }));
    const playback = {
      scene: sanitizeSceneUrls(render.scene), ai_origin: render.ai_origin ?? "template",
      tts_text: blocked && typeof render.tts_text === "string" ? "[maskiert]" : render.tts_text ?? null,
      tts_voice: render.tts_voice ?? null, cache_hit: render.cache_hit ?? null,
      deadline_ms: render.deadline_ms ?? null, delivery_id: row.delivery_id
    };
    return apiJson({ event: {
      seq: row.seq, message_id: row.message_id, type: row.event_type, version: row.event_version,
      received_at: row.received_at, occurred_at: row.occurred_at,
      user_id: row.user_id, user_login: row.user_login, user_name: row.user_name,
      status: row.status, phase: row.phase, blocked, is_test: row.is_test === 1,
      rule_id: row.rule_id, choice_index: row.choice_index, delivery_id: row.delivery_id,
      replay_of: Number.isSafeInteger(plan.replay_of) ? plan.replay_of : null,
      replayed_by: isTwitchId(plan.replayed_by) ? plan.replayed_by : null,
      payload: maskEventPayload(payload, row.event_type, blocked)
    }, trace, history, playback, actions });
  }

  private async replayEvent(sourceSeq: number, replayedBy: string | null): Promise<Response> {
    if (!Number.isSafeInteger(sourceSeq)) return apiError("event_not_found", 404);
    const source = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", sourceSeq).toArray()[0];
    if (!source) return apiError("event_not_found", 404);
    const sourceRenderValue = parseJson(source.render);
    const savedSpeech = isRecord(sourceRenderValue) && typeof sourceRenderValue.tts_text === "string"
      ? sourceRenderValue.tts_text : null;
    if (this.isBlockedActor({ id: source.user_id, login: source.user_login, name: source.user_name }) ||
        savedSpeech !== null && matchesBlockTerms(savedSpeech, this.blockTerms())) {
      return apiError("replay_blocked", 409);
    }
    if (!isRecord(sourceRenderValue) || !isRecord(sourceRenderValue.scene)) {
      return apiError("replay_scene_unavailable", 409);
    }
    const now = Date.now();
    const rate = parseJson(this.readKv("event_replay_rate"));
    const rateTimestamps = Array.isArray(rate) ? rate.filter((at): at is number => Number.isSafeInteger(at) &&
      at > now - 60_000 && at <= now) : [];
    const messageId = `replay-${crypto.randomUUID()}`;
    const render: Record<string, unknown> = { ...sourceRenderValue, replay_of: source.seq, fx: [] };
    delete render.reason;
    delete render.at;
    const plan = { replay_of: source.seq, rule_id: source.rule_id, choice_index: source.choice_index,
      replayed_by: replayedBy && isTwitchId(replayedBy) ? replayedBy : null,
      ctx: {}, actions: [], text_override: null };
    const trace: DecisionTrace = { v: 1, checked_at: now, blocked: source.blocked === 1, rules: [], reason: "replay" };
    const result = this.ctx.storage.transactionSync(() => {
      const currentRate = rateTimestamps.filter((at) => at > now - 60_000);
      if (currentRate.length >= 5) return { error: "replay_rate_limited" as const };
      const config = parseJson(this.readKv("config"));
      const queueMax = isRecord(config) && numberInRange(config.queue_max, 1, 100)
        ? Math.floor(config.queue_max) : 20;
      const queued = this.ctx.storage.sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM event WHERE status = 'queued'").one().n;
      if (queued >= queueMax) return { error: "replay_queue_full" as const };
      currentRate.push(now);
      this.writeKv("event_replay_rate", JSON.stringify(currentRate));
      const next = this.nextArrivalSequence();
      this.ctx.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, user_id, user_login, user_name,
          received_at, occurred_at, status, phase, rule_id, choice_index, blocked, is_test, opts, priority,
          delivery_id, owner_gen, started_seen, deadline_at, attempts, next_try_at, fx_pending, fx_due_at,
          payload, plan, render, trace, history)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, ?, ?, ?, ?, NULL, ?, NULL, NULL, 0, NULL, 0, NULL,
          0, NULL, ?, ?, ?, ?, ?)` ,
        next, messageId, source.event_type, source.event_version, source.user_id, source.user_login, source.user_name,
        now, now, source.rule_id, source.choice_index, source.blocked, source.is_test, 0,
        source.payload, JSON.stringify(plan), JSON.stringify(render), JSON.stringify(trace),
        JSON.stringify([{ status: "queued", phase: null, at: now }])
      );
      return { seq: next };
    });
    if ("error" in result && result.error !== undefined) {
      return apiError(result.error, result.error === "replay_rate_limited" ? 429 : 409);
    }
    await this.nextWake(now);
    return apiJson({ seq: result.seq, message_id: messageId, replay_of: source.seq }, 202);
  }

  private readRules(type: EventType | RuleEventType | null): Rule[] {
    const ruleType = type === "channel.subscribe" || type === "channel.subscription.message"
      ? "alertwerk.sub" : type;
    if (ruleType === "channel.chat.message" && this.chatRulesCache) return this.chatRulesCache;
    const rows = ruleType
      ? this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE event_type = ? ORDER BY position, id", ruleType).toArray()
      : this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule ORDER BY event_type, position, id").toArray();
    const rules = rows.map((row) => this.ruleFromRow(row));
    if (ruleType === "channel.chat.message") this.chatRulesCache = rules;
    return rules;
  }

  private enabledRuleCounts(): Record<RuleEventType, number> {
    const counts = Object.fromEntries(RULE_EVENT_TYPES.map((type) => [type, 0])) as Record<RuleEventType, number>;
    const rows = this.ctx.storage.sql.exec<{ event_type: string; count: number }>(
      "SELECT event_type, COUNT(*) AS count FROM rule WHERE enabled = 1 GROUP BY event_type"
    ).toArray();
    for (const row of rows) {
      if ((RULE_EVENT_TYPES as readonly string[]).includes(row.event_type)) counts[row.event_type as RuleEventType] = row.count;
    }
    return counts;
  }

  eventSubTypes(): string[] {
    const useful = new Set<string>(["stream.online", "stream.offline"]);
    for (const row of this.ctx.storage.sql.exec<{ event_type: string; is_fallback: number; always_actions: string; choices: string }>(
      "SELECT event_type, is_fallback, always_actions, choices FROM rule WHERE enabled = 1"
    ).toArray()) {
      const alwaysActions = parseJson(row.always_actions);
      const choices = parseJson(row.choices);
      const choiceActions = selectableChoiceActions(choices);
      const allActions = [...(Array.isArray(alwaysActions) ? alwaysActions : []), ...choiceActions];
      const silentChatFallback = row.is_fallback === 1 && row.event_type === "channel.chat.message" &&
        allActions.length > 0 && allActions.every((action) => isRecord(action) && action.type === "ignore");
      const canFire = !silentChatFallback && (hasRuleAction(alwaysActions) || hasRuleChoice(choices));
      if (canFire) {
        useful.add(row.event_type);
        if (row.event_type === "alertwerk.sub") {
          useful.add("channel.subscribe");
          useful.add("channel.subscription.message");
        }
        if (row.event_type === "alertwerk.follow_wave") useful.add("channel.follow");
      }
    }
    if (useful.has("channel.subscribe") || useful.has("channel.subscription.message")) {
      useful.add("channel.subscription.end");
      useful.add("channel.chat.notification");
    }
    return EVENTSUB_DEFINITIONS.filter((definition) => useful.has(definition.type))
      .sort((left, right) => Number(!left.type.startsWith("stream.")) - Number(!right.type.startsWith("stream.")))
      .map((definition) => definition.type);
  }

  private requiredSubscriptionCoverageTypes(types = this.eventSubTypes()): string[] {
    return types.filter((type) => SUBSCRIPTION_COVERAGE_TYPES.has(type));
  }

  private subscriptionCoverageIsComplete(requiredTypes: readonly string[],
    state = this.getEventSubState()): boolean {
    const enabledTypes = new Set(Object.values(state.enabledTypesById ?? {}));
    return requiredTypes.length > 0 && requiredTypes.every((type) => enabledTypes.has(type));
  }

  private applySubscriptionCoverageChange<T>(now: number, update: () => T,
    options: { forceStale?: boolean; interruptedTypes?: readonly string[] } = {}): T {
    let invalidate = false;
    const result = this.ctx.storage.transactionSync(() => {
      const requiredBefore = this.requiredSubscriptionCoverageTypes();
      const coveredBefore = this.subscriptionCoverageIsComplete(requiredBefore);
      const value = update();
      const requiredAfter = this.requiredSubscriptionCoverageTypes();
      const coveredAfter = this.subscriptionCoverageIsComplete(requiredAfter);
      const requirementsAdded = requiredBefore.length === 0 && requiredAfter.length > 0;
      const requirementsExpanded = requiredAfter.some((type) => !requiredBefore.includes(type));
      const expandedWithoutCoverage = requirementsExpanded && requiredAfter.length > 0 && !coveredAfter;
      const coverageInterrupted = coveredBefore && requiredAfter.length > 0 && !coveredAfter;
      const coverageResumed = !coveredBefore && coveredAfter;
      const requiredFailure = (options.interruptedTypes ?? []).some((type) => requiredAfter.includes(type));
      invalidate = requirementsAdded || expandedWithoutCoverage || coverageInterrupted || coverageResumed ||
        requiredFailure || options.forceStale === true && requiredAfter.length > 0;
      if (invalidate) {
        this.invalidateSubSnapshotBaselineInTransaction(now);
      }
      return value;
    });
    if (invalidate) this.trackBackgroundWork(this.nextWake());
    return result;
  }

  chatRuleState(): { enabled: boolean; revision: number } {
    return { enabled: this.eventSubTypes().includes("channel.chat.message"),
      revision: readGeneration(this.readKv("chat_rule_revision")) };
  }

  private ruleFromRow(row: RuleSqlRow): Rule {
    return {
      id: row.id, record_id: row.record_id, event_type: row.event_type as RuleEventType, position: row.position,
      enabled: row.enabled === 1,
      name: row.name,
      conditions: parseJson(row.conditions) as RuleConditions,
      text_override: row.text_override,
      cooldown_s: row.cooldown_s, cooldown_scope: row.cooldown_scope, priority: row.priority as 0 | 1,
      is_fallback: row.is_fallback === 1, is_legacy_fallback: row.is_legacy_fallback === 1,
      always_actions: parseJson(row.always_actions) as RuleAction[],
      choices: parseJson(row.choices) as RuleChoice[], needs_remote: row.needs_remote === 1,
      tts_user_text: row.tts_user_text === null ? null : row.tts_user_text === 1,
      updated_at: row.updated_at, revision: row.revision
    };
  }

  private createRule(value: Record<string, unknown>): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    if (!(RULE_EVENT_TYPES as readonly unknown[]).includes(value.event_type)) {
      return apiValidation([{ field: "event_type", code: "event_type" }]);
    }
    const eventType = value.event_type as RuleEventType;
    const draft: Record<string, unknown> = { ...value, is_fallback: false };
    const errors = validateRule(draft, eventType);
    if (errors.length > 0) return apiValidation(errors);
    const conditions = draft.conditions as RuleConditions;
    const referenceError = this.validateRuleReferences(eventType, conditions, value.always_actions, value.choices);
    if (referenceError) return apiValidation([referenceError]);
    const count = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM rule WHERE event_type = ?", eventType).one().n;
    if (count >= 100) return apiError("rule_limit", 409);
    const now = Date.now();
    const beforeTypes = this.eventSubTypes();
    const fallbackPosition = this.ctx.storage.sql.exec<{ position: number | null }>(
      `SELECT MIN(position) AS position FROM rule WHERE event_type = ?
       AND (is_fallback = 1 OR is_legacy_fallback = 1)`, eventType
    ).toArray()[0]?.position ?? count;
    const id = this.applySubscriptionCoverageChange(now, () => {
      this.ctx.storage.sql.exec(
        "UPDATE rule SET position = position + 1 WHERE event_type = ? AND position >= ?",
        eventType, fallbackPosition);
      this.ctx.storage.sql.exec(
        `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
           cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, updated_at, record_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        eventType, fallbackPosition, value.enabled === false ? 0 : 1, String(value.name).trim(),
        JSON.stringify(conditions), typeof value.text_override === "string" ? value.text_override : null,
        value.cooldown_s, value.cooldown_scope, value.priority,
        JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(eventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, crypto.randomUUID()
      );
      return this.ctx.storage.sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id;
    });
    this.invalidateRuleCache();
    const afterTypes = this.eventSubTypes();
    if (eventSubTypesChanged(beforeTypes, afterTypes)) this.trackBackgroundWork(this.queueEventSubReconcile());
    if (beforeTypes.includes("channel.chat.message") !== afterTypes.includes("channel.chat.message")) {
      this.bumpChatRuleRevision();
    }
    return apiJson({ ...this.readRule(id), revision: 1 }, 201);
  }

  private updateRule(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    if (row.is_fallback === 1 && value.enabled === false) return apiError("fallback_always_on", 400);
    if (row.is_fallback === 1 && (!isRecord(value.conditions) || !Array.isArray(value.conditions.all) ||
        value.conditions.all.length !== 0)) return apiError("fallback_conditions_empty", 400);
    if (value.event_type !== row.event_type) return apiValidation([{ field: "event_type", code: "immutable" }]);
    const draft: Record<string, unknown> = { ...value, is_fallback: row.is_fallback === 1 };
    const errors = validateRule(draft, row.event_type as RuleEventType);
    if (errors.length > 0) return apiValidation(errors);
    const conditions = draft.conditions as RuleConditions;
    const referenceError = this.validateRuleReferences(row.event_type as RuleEventType, conditions, value.always_actions, value.choices);
    if (referenceError) return apiValidation([referenceError]);
    const beforeTypes = this.eventSubTypes();
    const nextRevision = row.revision + 1;
    const now = Date.now();
    this.applySubscriptionCoverageChange(now, () => this.ctx.storage.sql.exec(
        `UPDATE rule SET enabled = ?, name = ?, conditions = ?, text_override = ?, cooldown_s = ?, cooldown_scope = ?,
           priority = ?, always_actions = ?, choices = ?, needs_remote = ?, tts_user_text = ?, updated_at = ?,
           revision = ?
         WHERE id = ? AND revision = ? AND record_id = ?`,
        row.is_fallback === 1 ? 1 : value.enabled === false ? 0 : 1, String(value.name).trim(), JSON.stringify(conditions),
        typeof value.text_override === "string" ? value.text_override : null, value.cooldown_s, value.cooldown_scope,
        value.priority, JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(row.event_type as RuleEventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, nextRevision,
        id, row.revision, row.record_id
      ));
    this.invalidateRuleCache();
    const afterTypes = this.eventSubTypes();
    if (eventSubTypesChanged(beforeTypes, afterTypes)) this.trackBackgroundWork(this.queueEventSubReconcile());
    if (beforeTypes.includes("channel.chat.message") !== afterTypes.includes("channel.chat.message")) {
      this.bumpChatRuleRevision();
    }
    return apiJson(this.readRule(id));
  }

  private deleteRule(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; event_type: string; position: number; is_fallback: number; revision: number }>(
      "SELECT id, record_id, event_type, position, is_fallback, revision FROM rule WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    if (row.is_fallback === 1) return apiError("fallback_protected", 403);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const beforeTypes = this.eventSubTypes();
    this.applySubscriptionCoverageChange(Date.now(), () => {
      this.ctx.storage.sql.exec("DELETE FROM rule WHERE id = ? AND revision = ? AND record_id = ?",
        id, row.revision, row.record_id);
      this.ctx.storage.sql.exec(
        "UPDATE rule SET position = position - 1 WHERE event_type = ? AND position > ?",
        row.event_type, row.position);
    });
    this.invalidateRuleCache();
    const afterTypes = this.eventSubTypes();
    if (eventSubTypesChanged(beforeTypes, afterTypes)) this.trackBackgroundWork(this.queueEventSubReconcile());
    if (beforeTypes.includes("channel.chat.message") !== afterTypes.includes("channel.chat.message")) {
      this.bumpChatRuleRevision();
    }
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private reorderRules(value: Record<string, unknown>): Response {
    const unknown = Object.keys(value).find((key) =>
      !["event_type", "ids", "expected_revisions", "expected_record_ids"].includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    if (!(RULE_EVENT_TYPES as readonly unknown[]).includes(value.event_type) || !Array.isArray(value.ids) ||
        !isRecord(value.expected_revisions) ||
        !isRecord(value.expected_record_ids)) {
      return apiValidation([{ field: "ids", code: "shape" }]);
    }
    const rows = this.ctx.storage.sql.exec<{ id: number; record_id: string; is_fallback: number;
      is_legacy_fallback: number; revision: number }>(
      "SELECT id, record_id, is_fallback, is_legacy_fallback, revision FROM rule WHERE event_type = ? ORDER BY position, id",
      value.event_type
    ).toArray();
    const movable = rows.filter((row) => row.is_fallback === 0 && row.is_legacy_fallback === 0);
    const ids = value.ids.filter((item): item is number => Number.isSafeInteger(item));
    if (ids.length !== movable.length || new Set(ids).size !== ids.length || movable.some((row) => !ids.includes(row.id))) {
      return apiValidation([{ field: "ids", code: "order_mismatch" }]);
    }
    for (const row of rows) {
      if (value.expected_revisions[String(row.id)] !== row.revision) return apiError("revision_conflict", 409, { revision: row.revision });
      if (value.expected_record_ids[String(row.id)] !== row.record_id) return apiError("record_identity_conflict", 409,
        { revision: row.revision, record_id: row.record_id });
    }
    this.ctx.storage.transactionSync(() => {
      ids.forEach((id, position) => {
        const row = rows.find((candidate) => candidate.id === id);
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?", id)
          .toArray()[0]?.position;
        if (row && current !== position) this.ctx.storage.sql.exec(
          "UPDATE rule SET position = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
          position, Date.now(), id
        );
      });
      const legacyFallback = rows.find((row) => row.is_legacy_fallback === 1);
      if (legacyFallback) {
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?",
          legacyFallback.id).toArray()[0]?.position;
        if (current !== ids.length) this.ctx.storage.sql.exec(
          "UPDATE rule SET position = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
          ids.length, Date.now(), legacyFallback.id);
      }
      const fallback = rows.find((row) => row.is_fallback === 1);
      if (fallback) {
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?", fallback.id)
          .toArray()[0]?.position;
        const fallbackPosition = ids.length + (legacyFallback ? 1 : 0);
        if (current !== fallbackPosition) this.ctx.storage.sql.exec(
          "UPDATE rule SET position = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
          fallbackPosition, Date.now(), fallback.id);
      }
    });
    this.invalidateRuleCache();
    return apiJson({ rules: this.readRules(value.event_type as RuleEventType) });
  }

  private readRule(id: number): Record<string, unknown> {
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) throw new Error("rule_not_found");
    return this.ruleFromRow(row) as unknown as Record<string, unknown>;
  }

  private previewRule(id: number, value: Record<string, unknown>): Response {
    const unknown = Object.keys(value).find((key) => !["event", "fields", "force_choice"].includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    const type = row.event_type as RuleEventType;
    if (value.event !== undefined && value.fields !== undefined) {
      return apiValidation([{ field: "event", code: "mutually_exclusive" }]);
    }
    if (value.event !== undefined && !isRecord(value.event)) return apiValidation([{ field: "event", code: "object_required" }]);
    if (value.fields !== undefined && !isRecord(value.fields)) return apiValidation([{ field: "fields", code: "object_required" }]);
    const channelId = this.readKv("channel_id") ?? "1";
    const storedConditions = parseJson(row.conditions);
    const incomingType: EventType = type === "alertwerk.sub"
      ? concreteSubType(value.event !== undefined
        ? { payload: value.event as Record<string, unknown> }
        : { fields: isRecord(value.fields) ? value.fields : {},
          conditions: isRecord(storedConditions) && Array.isArray(storedConditions.all)
            ? storedConditions as unknown as RuleConditions : { v: 1, all: [] } })
      : type as EventType;
    const previewFields = isRecord(value.fields) ? { ...value.fields } : {};
    if (type === "alertwerk.sub") {
      delete previewFields["ctx.sub_kind"];
      if (incomingType === "channel.subscription.message") {
        const hasExplicitCumulativeMonths = Object.hasOwn(previewFields, "cumulative_months") ||
          Object.hasOwn(previewFields, "twitch.cumulative_months");
        const hasExplicitStreakMonths = Object.hasOwn(previewFields, "streak_months") ||
          Object.hasOwn(previewFields, "twitch.streak_months");
        if (typeof previewFields["ctx.sub_months"] === "number" &&
            !hasExplicitCumulativeMonths) {
          previewFields.cumulative_months = previewFields["ctx.sub_months"];
        }
        if (typeof previewFields["ctx.sub_streak_months"] === "number" &&
            !hasExplicitStreakMonths) {
          previewFields.streak_months = previewFields["ctx.sub_streak_months"];
        }
      }
      delete previewFields["ctx.sub_months"];
      delete previewFields["ctx.sub_streak_months"];
    }
    let rawEvent = isRecord(value.event) ? value.event : mergeFixtureFields(fixtureFor(incomingType, {
      broadcasterId: channelId, actorId: "preview-user", message: "Preview"
    }), previewFields);
    if (incomingType === "channel.subscribe") {
      rawEvent = { ...rawEvent, alertwerk_sub: subscriptionUpgradeTestStamp(
        isRecord(value.fields) ? value.fields : {}) };
    }
    const parsed = parseEvent(incomingType, EVENT_VERSIONS[incomingType], rawEvent);
    if (!parsed.ok) return apiValidation([{ field: parsed.field, code: "event_shape" }]);
    const forceChoice = value.force_choice;
    try {
      const rule = this.ruleFromRow(row);
      if (forceChoice !== undefined && (!Number.isInteger(forceChoice) || (forceChoice as number) < 0 ||
          (forceChoice as number) >= rule.choices.length)) {
        return apiValidation([{ field: "force_choice", code: "range" }]);
      }
      const actor = getEventActor(rawEvent, incomingType);
      const now = Date.now();
      const blocked = actor !== null && (this.isBlockedActor(actor));
      const snapshot = this.captureContext(parsed.event, actor, blocked, now, true, [rule], true);
      const env: EvalEnv = {
        now,
        rulesFor: () => [rule],
        random: () => 0,
        snapshot: () => snapshot,
        inBlocklist: (userId) => this.isBlocklistedId(userId),
        nameHitsTerms: (candidate) => this.nameHitsBlockTerms(candidate),
        listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
          "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
        ).toArray().length > 0,
        cooldownUntil: () => 0,
        comboWindow: (minutes) => {
          if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1_440) return undefined;
          const key = String(minutes);
          const existing = snapshot.combo?.by_minutes?.[key];
          if (existing) return existing;
          const cutoff = now - minutes * 60_000;
          const active = incomingType === "channel.chat.message" ? this.chatRecent.filter((entry) => entry.at >= cutoff) : null;
          const rowCount = active ? null : this.ctx.storage.sql.exec<{ n: number; same_user: number }>(
            `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END), 0) AS same_user
             FROM recent WHERE event_type = ? AND at_ms >= ?`, actor.id, incomingType, cutoff
          ).toArray()[0];
          const count = active ? { any: active.length + 1, same_user: (actor.id
            ? active.filter((entry) => entry.userId === actor.id).length : 0) + (actor.id ? 1 : 0) } :
            { any: (rowCount?.n ?? 0) + 1, same_user: (rowCount?.same_user ?? 0) + (actor.id ? 1 : 0) };
          snapshot.combo ??= { any: count.any, same_user: count.same_user, by_minutes: {} };
          snapshot.combo.by_minutes ??= {};
          snapshot.combo.by_minutes[key] = count;
          return count;
        },
        remote: (target) => this.remoteConditionValues(target, parsed.event, now, true, new Set(), {}, undefined,
          isRecord(value.fields) ? value.fields : {})
      };
      const remoteValues = env.remote(rule, parsed.event);
      const conditionResults = rule.conditions.all.map((condition) => ({ field: condition.field,
        op: condition.op, matched: matchesCondition(condition, parsed.event, snapshot, env,
          remoteValues.state === "ok" ? remoteValues.values : {}) }));
      const decision = evaluate(parsed.event, env, { allowRemote: false, snapshot, isTest: true, forceRuleId: id,
        skipConditions: false, ...(typeof forceChoice === "number" ? { forceChoice } : {}) });
      const previewAction = decision.kind === "match"
        ? decision.plan.actions.find((action) => action.type === "alert" || action.type === "topfi")
        : undefined;
      const delegatedToTopfi = previewAction?.type === "topfi";
      const alertId = previewAction?.type === "alert" ? previewAction.alert_id :
        previewAction?.type === "topfi" ? previewAction.fallback_alert_id : undefined;
      const alertRow = Number.isSafeInteger(alertId) ? this.ctx.storage.sql.exec<{ doc: string }>(
        "SELECT doc FROM alert WHERE id = ?", alertId as number
      ).toArray()[0] : undefined;
      let text: string | null = null;
      if (alertRow) {
        const doc = parseJson(alertRow.doc) as AlertDocument;
        const scene = resolveScene(doc, "normal", {
          type: parsed.event.type, phrase: parsed.event.phrase, placeholders: parsed.event.placeholders,
          blocked, isAnonymous: rawEvent.is_anonymous === true
        }, { textOverride: rule.text_override });
        const mainTextIds = new Set(doc.layers.filter((layer) => layer.type === "text" && layer.role === "main")
          .map((layer) => layer.id));
        const visibleText = scene.layers.filter((layer) => layer.type === "text");
        const main = visibleText.find((layer) => mainTextIds.has(layer.id)) ?? visibleText[0];
        text = main?.text ?? null;
      }
      return apiJson({ matched: decision.kind === "match", conditions: conditionResults, decision,
        ...(decision.kind === "match" ? { plan: decision.plan, delegated_to_topfi: delegatedToTopfi } : {}), text });
    } catch (error) {
      if (error instanceof RangeError && error.message === "force_choice_range") {
        return apiValidation([{ field: "force_choice", code: "range" }]);
      }
      throw error;
    }
  }

  private validateRuleReferences(type: RuleEventType, conditions: RuleConditions, always: unknown, choices: unknown):
    { field: string; code: string } | null {
    for (const [index, condition] of conditions.all.entries()) {
      if (condition.op === "in_list" || condition.op === "not_in_list") {
        const listId = isRecord(condition.value) ? condition.value.list_id : null;
        if (!Number.isSafeInteger(listId) || !this.ctx.storage.sql.exec<{ id: number }>(
          "SELECT id FROM user_list WHERE id = ?", listId as number
        ).toArray()[0]) return { field: `conditions.all[${index}].value.list_id`, code: "reference" };
      }
    }
    const groups = [Array.isArray(always) ? always : [], ...(Array.isArray(choices) ? choices.map((item) =>
      isRecord(item) && Array.isArray(item.actions) ? item.actions : []) : [])];
    for (const [groupIndex, actions] of groups.entries()) for (const [actionIndex, action] of actions.entries()) {
      if (!isRecord(action)) continue;
      const actionPath = groupIndex === 0 ? `always_actions[${actionIndex}]`
        : `choices[${groupIndex - 1}].actions[${actionIndex}]`;
      const counterName = action.type === "counter" ? action.counter
        : action.type === "ignore" ? action.count_as : null;
      if (typeof counterName === "string" && this.counterNameIsReserved(counterName)) {
        return { field: `${actionPath}.${action.type === "counter" ? "counter" : "count_as"}`,
          code: "counter_deleted" };
      }
      const alertId = action.type === "alert" ? action.alert_id : action.type === "topfi" ? action.fallback_alert_id : null;
      if (alertId !== null && !this.ctx.storage.sql.exec<{ id: number }>(
        "SELECT id FROM alert WHERE id = ?", alertId as number
      ).toArray()[0]) return { field: actionPath, code: "alert_reference" };
      if (action.type === "webhook" && (typeof action.target_id !== "string" ||
          !this.readWebhookTargetRows().some((target) => target.id === action.target_id))) {
        return { field: `${actionPath}.target_id`, code: "webhook_target_reference" };
      }
    }
    return null;
  }

  private createAlert(value: Record<string, unknown>): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    const nameIssue = validateAlertName(value.name);
    if (nameIssue) return apiValidation([nameIssue]);
    const count = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM alert").one().n;
    if (count >= ALERT_LIMIT) return apiError("alert_limit", 409);
    const validation = this.validateAlertDocument(value.doc);
    if (!validation.valid) return apiValidation(validation.errors.map((issue) => ({ field: issue.path, code: issue.code })));
    try {
      this.ctx.storage.sql.exec("INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)",
        String(value.name).trim(), JSON.stringify(value.doc), Date.now(), crypto.randomUUID());
    } catch { return apiError("alert_name_exists", 409); }
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE name = ?", String(value.name).trim()
    ).one();
    return apiJson({ ...row, doc: parseJson(row.doc) }, 201);
  }

  private updateAlert(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("alert_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const nameIssue = validateAlertName(value.name);
    if (nameIssue) return apiValidation([nameIssue]);
    const validation = this.validateAlertDocument(value.doc);
    if (!validation.valid) return apiValidation(validation.errors.map((issue) => ({ field: issue.path, code: issue.code })));
    try {
      this.ctx.storage.sql.exec(
        "UPDATE alert SET name = ?, doc = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
        String(value.name).trim(), JSON.stringify(value.doc), Date.now(), id, row.revision, row.record_id
      );
    } catch { return apiError("alert_name_exists", 409); }
    const updated = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", id
    ).one();
    return apiJson({ ...updated, doc: parseJson(updated.doc) });
  }

  private deleteAlert(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ revision: number; record_id: string }>(
      "SELECT revision, record_id FROM alert WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("alert_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const usedBy: Array<Record<string, unknown>> = [];
    for (const rule of this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule").toArray()) {
      const actions = parseJson(rule.always_actions);
      const choices = parseJson(rule.choices);
      const mentions = (items: unknown): boolean => Array.isArray(items) && items.some((item) => isRecord(item) &&
        (item.type === "alert" && item.alert_id === id || item.type === "topfi" && item.fallback_alert_id === id));
      if (mentions(actions) || (Array.isArray(choices) && choices.some((choice) => isRecord(choice) && mentions(choice.actions)))) {
        usedBy.push({ kind: "rule", id: rule.id, name: rule.name });
      }
    }
    for (const event of this.ctx.storage.sql.exec<{ seq: number; plan: string | null; status: string }>(
      `SELECT seq, plan, status FROM event
       WHERE status IN ('queued','playing','pending_eval','delegating') OR deadline_at IS NOT NULL`
    ).toArray()) {
      const plan = parseJson(event.plan);
      if (isRecord(plan) && Array.isArray(plan.actions) && plan.actions.some((action) => isRecord(action) &&
          (action.type === "alert" && action.alert_id === id || action.type === "topfi" && action.fallback_alert_id === id))) {
        usedBy.push({ kind: "event", id: event.seq, name: event.status });
      }
    }
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    this.ctx.storage.sql.exec("DELETE FROM alert WHERE id = ? AND revision = ? AND record_id = ?",
      id, row.revision, row.record_id);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private validateAlertDocument(doc: unknown): ReturnType<typeof validateComposition> {
    const mediaKinds = mediaKindsForValidation(this.ctx.storage.sql.exec<{
      id: number; kind: string; pending_deletion: number;
    }>("SELECT id, kind, pending_deletion FROM media").toArray());
    return validateComposition(doc, mediaKinds);
  }

  private updateSettingsConfig(parsed: Awaited<ReturnType<typeof readApiJson>>): Response {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    const value = parsed.value;
    const allowed = ["expected_revision", "alert_box", "timezone", "follow_wave", "block_terms", "scene_bg",
      "platform_gift_user_id", "suppress_anonymous_gifts"];
    const unknown = Object.keys(value).find((key) => !allowed.includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const currentRevision = Number(this.readKv("settings_revision") ?? 1);
    const conflict = checkRevision(value.expected_revision, currentRevision);
    if (conflict) return conflict;
    const current = parseJson(this.readKv("config"));
    const next = isRecord(current) ? { ...current } : {};
    const previousScene = this.sceneSize();
    if (value.alert_box !== undefined) {
      if (!isRecord(value.alert_box) || typeof value.alert_box.preset !== "string" ||
          !["16:9", "4:1", "3:1", "1:1", "9:16", "custom"].includes(value.alert_box.preset) ||
          !Number.isInteger(value.alert_box.w) || (value.alert_box.w as number) < 200 ||
          (value.alert_box.w as number) > 4096 || !Number.isInteger(value.alert_box.h) ||
          (value.alert_box.h as number) < 200 || (value.alert_box.h as number) > 4096) {
        return apiValidation([{ field: "alert_box", code: "shape" }]);
      }
      next.alert_box = { preset: value.alert_box.preset, w: value.alert_box.w, h: value.alert_box.h };
    }
    const nextAlertBox = isRecord(value.alert_box) ? value.alert_box : null;
    const sceneSizeChanged = nextAlertBox !== null &&
      (previousScene.w !== nextAlertBox.w || previousScene.h !== nextAlertBox.h);
    if (value.scene_bg !== undefined) {
      const background = value.scene_bg;
      const validSolid = isRecord(background) && typeof background.kind === "string" &&
        ["checker", "black", "white"].includes(background.kind) &&
        Object.keys(background).length === 1;
      const validImageShape = isRecord(background) && background.kind === "image" &&
        Object.keys(background).length === 2 && Number.isSafeInteger(background.media_id) &&
        (background.media_id as number) > 0;
      const imageKind = validImageShape ? this.ctx.storage.sql.exec<{ kind: string }>(
        "SELECT kind FROM media WHERE id = ? AND pending_deletion = 0", background.media_id as number
      ).toArray()[0]?.kind : null;
      if (!validSolid && (!validImageShape || imageKind !== "image")) {
        return apiValidation([{ field: "scene_bg", code: "shape" }]);
      }
      next.scene_bg = validImageShape ? { kind: "image", media_id: background.media_id } :
        { kind: background.kind };
    }
    if (value.timezone !== undefined) {
      if (typeof value.timezone !== "string" || value.timezone.length > 80) {
        return apiValidation([{ field: "timezone", code: "timezone" }]);
      }
      try { new Intl.DateTimeFormat("de-DE", { timeZone: value.timezone }); }
      catch { return apiValidation([{ field: "timezone", code: "timezone" }]); }
      next.timezone = value.timezone;
    }
    if (value.follow_wave !== undefined) {
      if (!isRecord(value.follow_wave) || !Number.isSafeInteger(value.follow_wave.threshold) ||
          (value.follow_wave.threshold as number) < 1 || (value.follow_wave.threshold as number) > 1_000 ||
          !Number.isSafeInteger(value.follow_wave.window_s) || (value.follow_wave.window_s as number) < 1 ||
          (value.follow_wave.window_s as number) > 3_600) {
        return apiValidation([{ field: "follow_wave", code: "shape" }]);
      }
      next.follow_wave = { threshold: value.follow_wave.threshold, window_s: value.follow_wave.window_s };
    }
    if (value.platform_gift_user_id !== undefined) {
      if (value.platform_gift_user_id !== null && !isTwitchId(value.platform_gift_user_id)) {
        return apiValidation([{ field: "platform_gift_user_id", code: "twitch_id" }]);
      }
      next.platform_gift_user_id = value.platform_gift_user_id;
    }
    if (value.suppress_anonymous_gifts !== undefined) {
      if (typeof value.suppress_anonymous_gifts !== "boolean") {
        return apiValidation([{ field: "suppress_anonymous_gifts", code: "boolean" }]);
      }
      next.suppress_anonymous_gifts = value.suppress_anonymous_gifts;
    }
    let terms: string[] | null = null;
    if (value.block_terms !== undefined) {
      if (!Array.isArray(value.block_terms) || value.block_terms.length > 100 ||
          !value.block_terms.every((term) => typeof term === "string" && term.trim().length > 0 &&
            term.trim().length <= 100 && !hasControlCharacters(term))) {
        return apiValidation([{ field: "block_terms", code: "terms" }]);
      }
      terms = [...new Set(value.block_terms.map((term) => term.trim()))];
    }
    this.ctx.storage.transactionSync(() => {
      this.writeKv("config", JSON.stringify(next));
      if (terms) this.writeKv("block_terms", JSON.stringify(terms));
      this.writeKv("settings_revision", String(currentRevision + 1));
      if (sceneSizeChanged) this.bumpTopfiOverlayConfigVersion();
    });
    if (sceneSizeChanged) this.notifyTopfiOverlayConfigChanged();
    return apiJson({ config: next, block_terms: terms ?? this.blockTerms(), revision: currentRevision + 1 });
  }

  private async previewVoice(parsed: Awaited<ReturnType<typeof readApiJson>>): Promise<Response> {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    if (Object.keys(parsed.value).some((key) => !["text", "voice"].includes(key)) ||
        typeof parsed.value.text !== "string" || parsed.value.text.trim().length < 1 ||
        parsed.value.text.length > 200 || !isGoogleTtsVoice(parsed.value.voice)) {
      return apiValidation([{ field: "text", code: "preview" }]);
    }
    const text = speakPolicy({ template: parsed.value.text, placeholders: {}, literal: true, readUserText: false,
      blockTerms: this.blockTerms() });
    if (!text.ok) return apiError("voice_policy_rejected", 400);
    const channelId = this.readKv("channel_id");
    const mediaToken = this.readKv("overlay_media_token");
    if (!channelId || !mediaToken) return apiError("channel_unavailable", 503);
    if (!this.claimVoicePreviewSlot(Date.now())) return apiError("rate_limited", 429);
    const result = await speak({ text: text.text, channelId, voice: parsed.value.voice, mediaToken,
      env: this.actionEnvironment(), bucket: this.env.MEDIA, fetcher: this.fetchActionNetwork.bind(this) });
    return result ? apiJson(result) : apiError("voice_preview_failed", 502);
  }

  private async updateTopfiSettings(parsed: Awaited<ReturnType<typeof readApiJson>>): Promise<Response> {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    const value = parsed.value;
    const validPlace = (place: unknown): place is Record<string, number> => isRecord(place) && Object.keys(place).length === 3 &&
      numberInRange(place.x, 0, 100) && numberInRange(place.y, (0 - 1920) / 1080 * 100, (1080 - 100) / 1080 * 100) &&
      numberInRange(place.sw, 100 / 1920 * 100, 100);
    const validPlacePatch = (place: unknown): place is Partial<Record<"x" | "y" | "sw", number>> =>
      isRecord(place) && Object.keys(place).length > 0 && Object.keys(place).every((key) => key === "x" || key === "y" || key === "sw") &&
      (!Object.hasOwn(place, "x") || numberInRange(place.x, 0, 100)) &&
      (!Object.hasOwn(place, "y") || numberInRange(place.y, (0 - 1920) / 1080 * 100, (1080 - 100) / 1080 * 100)) &&
      (!Object.hasOwn(place, "sw") || numberInRange(place.sw, 100 / 1920 * 100, 100));
    if (Object.keys(value).some((key) => !["enabled", "embed", "scene_place", "expected_scene_place", "preview_media_id"].includes(key)) ||
        (Object.hasOwn(value, "enabled") && typeof value.enabled !== "boolean") ||
        (Object.hasOwn(value, "expected_scene_place") &&
          (!Object.hasOwn(value, "scene_place") || !validPlace(value.expected_scene_place))) ||
        (Object.hasOwn(value, "preview_media_id") && value.preview_media_id !== null &&
          (!Number.isSafeInteger(value.preview_media_id) || (value.preview_media_id as number) < 1)) ||
        (Object.hasOwn(value, "embed") && (!isRecord(value.embed) || Object.keys(value.embed).some((key) =>
          !["x", "foot", "size", "subtitles"].includes(key)))) ||
        (isRecord(value.embed) && ((Object.hasOwn(value.embed, "x") && (!Number.isSafeInteger(value.embed.x) ||
          (value.embed.x as number) < 0 || (value.embed.x as number) > 1920)) ||
          (Object.hasOwn(value.embed, "foot") && (!Number.isSafeInteger(value.embed.foot) ||
            (value.embed.foot as number) < 0 || (value.embed.foot as number) > 1080)) ||
          (Object.hasOwn(value.embed, "size") && (!Number.isSafeInteger(value.embed.size) ||
            (value.embed.size as number) < 100 || (value.embed.size as number) > 1920)) ||
          (Object.hasOwn(value.embed, "subtitles") && typeof value.embed.subtitles !== "boolean")))) {
      return apiValidation([{ field: "topfi", code: "shape" }]);
    }
    const explicitlyEnabled = Object.hasOwn(value, "enabled") && value.enabled === true;
    const secret = explicitlyEnabled ? await this.readTopfiSecret(true) : null;
    if (explicitlyEnabled && !secret) return apiError("topfi_not_configured", 409);
    const stored = parseJson(this.readKv("topfi"));
    const storedEmbed = isRecord(stored) && isRecord(stored.embed) ? stored.embed : {};
    const currentEmbed = {
      x: Number.isSafeInteger(storedEmbed.x) && (storedEmbed.x as number) >= 0 && (storedEmbed.x as number) <= 1920
        ? storedEmbed.x as number : 1245,
      foot: Number.isSafeInteger(storedEmbed.foot) && (storedEmbed.foot as number) >= 0 && (storedEmbed.foot as number) <= 1080
        ? storedEmbed.foot as number : 818,
      size: Number.isSafeInteger(storedEmbed.size) && (storedEmbed.size as number) >= 100 && (storedEmbed.size as number) <= 1920
        ? storedEmbed.size as number : 510,
      subtitles: typeof storedEmbed.subtitles === "boolean" ? storedEmbed.subtitles : true
    };
    let x = isRecord(value.embed) && Object.hasOwn(value.embed, "x") ? value.embed.x as number : currentEmbed.x;
    let foot = isRecord(value.embed) && Object.hasOwn(value.embed, "foot") ? value.embed.foot as number : currentEmbed.foot;
    let size = isRecord(value.embed) && Object.hasOwn(value.embed, "size") ? value.embed.size as number : currentEmbed.size;
    const subtitles = isRecord(value.embed) && Object.hasOwn(value.embed, "subtitles")
      ? value.embed.subtitles as boolean : currentEmbed.subtitles;
    if (Object.hasOwn(value, "scene_place")) {
      const patch = value.scene_place;
      if (!validPlacePatch(patch)) {
        return apiValidation([{ field: "topfi", code: "shape" }]);
      }
      const currentPlace = topfiScenePlacement(currentEmbed, this.sceneSize());
      const expectedPlace = value.expected_scene_place as Record<string, number> | undefined;
      if (expectedPlace && (expectedPlace.x !== currentPlace.x || expectedPlace.y !== currentPlace.y ||
          expectedPlace.sw !== currentPlace.sw)) return apiError("revision_conflict", 409);
      const place = { x: patch.x ?? currentPlace.x, y: patch.y ?? currentPlace.y, sw: patch.sw ?? currentPlace.sw };
      if (!validPlace(place)) return apiValidation([{ field: "topfi", code: "shape" }]);
      x = Math.round(place.x / 100 * 1920);
      size = Math.round(place.sw / 100 * 1920);
      foot = Math.round(place.y / 100 * 1080) + size;
      if (x < 0 || x > 1920 || foot < 0 || foot > 1080 || size < 100 || size > 1920) {
        return apiValidation([{ field: "topfi", code: "shape" }]);
      }
    }
    const enabled = Object.hasOwn(value, "enabled") ? value.enabled as boolean
      : isRecord(stored) && stored.enabled === true;
    const storedPreviewMediaId = isRecord(stored) && typeof stored.preview_media_id === "number" &&
      Number.isSafeInteger(stored.preview_media_id) && stored.preview_media_id > 0
      ? stored.preview_media_id as number : null;
    const previewMediaId = Object.hasOwn(value, "preview_media_id")
      ? value.preview_media_id as number | null : storedPreviewMediaId;
    const previewKind = previewMediaId === null ? null : this.ctx.storage.sql.exec<{ kind: string }>(
      "SELECT kind FROM media WHERE id = ? AND pending_deletion = 0", previewMediaId
    ).toArray()[0]?.kind;
    if (previewMediaId !== null && previewKind !== "image") return apiValidation([{ field: "preview_media_id", code: "media" }]);
    const embed = { x, foot, size, subtitles };
    const config = { enabled, embed, preview_media_id: previewMediaId,
      scene_place: topfiScenePlacement(embed, this.sceneSize()) };
    const embedChanged = currentEmbed.x !== x || currentEmbed.foot !== foot || currentEmbed.size !== size ||
      currentEmbed.subtitles !== subtitles;
    this.ctx.storage.transactionSync(() => {
      this.writeKv("topfi", JSON.stringify(config));
      if (embedChanged) this.bumpTopfiOverlayConfigVersion();
    });
    if (embedChanged) this.notifyTopfiOverlayConfigChanged();
    await this.nextWake();
    return apiJson(config);
  }

  private readMedia(): Response {
    const rows = this.ctx.storage.sql.exec<{
      id: number; r2_key: string; kind: "image" | "video" | "audio"; mime: string; bytes: number;
      duration_ms: number | null; width: number | null; height: number | null; name: string; created_at: number;
    }>("SELECT id, r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at FROM media WHERE pending_deletion = 0 ORDER BY created_at DESC, id DESC")
      .toArray();
    const references = this.mediaReferences();
    return apiJson({ media: rows.map((row) => ({
      id: row.id, kind: row.kind, mime: row.mime, bytes: row.bytes, duration_ms: row.duration_ms,
      width: row.width, height: row.height, name: row.name, created_at: row.created_at,
      url: `/media/${encodeURIComponent(row.r2_key)}`, used_by: references.get(row.id) ?? []
    })) });
  }

  private async createMedia(request: Request): Promise<Response> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !isTwitchId(channelId)) return apiError("channel_unavailable", 503);
    let reservationId: string | null = null;
    try {
      const result = await storeMediaUpload(request, this.env, channelId, (bytes) => {
        const id = crypto.randomUUID();
        if (!this.reserveMediaQuota(id, bytes)) return false;
        reservationId = id;
        return true;
      });
      if (!result.ok) return apiError(result.error, result.status);
      const persisted = await persistMediaMetadata(result.media, this.env.MEDIA, () => {
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec(
            `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
             VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
            result.media.key, result.media.kind, result.media.mime, result.media.bytes, result.media.durationMs,
            result.media.name, Date.now()
          );
          if (reservationId) this.ctx.storage.sql.exec(
            "DELETE FROM media_upload_reservation WHERE reservation_id = ?", reservationId);
        });
        reservationId = null;
      });
      if (!persisted) return apiError("media_metadata_failed", 500);
      const row = this.ctx.storage.sql.exec<{
        id: number; kind: string; mime: string; bytes: number; duration_ms: number | null; name: string; created_at: number;
      }>("SELECT id, kind, mime, bytes, duration_ms, name, created_at FROM media WHERE r2_key = ?", result.media.key).one();
      return apiJson({ ...row, url: `/media/${encodeURIComponent(result.media.key)}`, used_by: [] }, 201);
    } finally {
      if (reservationId) this.ctx.storage.sql.exec(
        "DELETE FROM media_upload_reservation WHERE reservation_id = ?", reservationId);
    }
  }

  private reserveMediaQuota(reservationId: string, bytes: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.ctx.storage.sql.exec("DELETE FROM media_upload_reservation WHERE created_at < ?", now - MEDIA_RESERVATION_TTL_MS);
      const usage = this.ctx.storage.sql.exec<{ count: number; bytes: number }>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media WHERE r2_key NOT LIKE 'default/%'").one();
      const reservations = this.ctx.storage.sql.exec<{ count: number; bytes: number }>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media_upload_reservation").one();
      if (exceedsChannelMediaQuota(usage.count + reservations.count, usage.bytes + reservations.bytes, bytes)) return false;
      this.ctx.storage.sql.exec(
        "INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, ?, ?)",
        reservationId, bytes, now);
      return true;
    });
  }

  private updateMedia(id: number, value: Record<string, unknown>): Response {
    const unknown = Object.keys(value).find((key) => key !== "name");
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const name = typeof value.name === "string" ? value.name.trim() : "";
    if (!name || name.length > 120 || hasControlCharacters(name)) {
      return apiValidation([{ field: "name", code: "name" }]);
    }
    const result = this.ctx.storage.sql.exec("UPDATE media SET name = ? WHERE id = ?", name, id);
    if (result.rowsWritten === 0) return apiError("media_not_found", 404);
    const row = this.ctx.storage.sql.exec<{ id: number; name: string; kind: string; bytes: number }>(
      "SELECT id, name, kind, bytes FROM media WHERE id = ?", id).one();
    return apiJson(row);
  }

  private async deleteMedia(id: number, value: Record<string, unknown>): Promise<Response> {
    if (Object.keys(value).length > 0) return apiValidation([{ field: Object.keys(value)[0]!, code: "unknown_key" }]);
    const row = this.ctx.storage.sql.exec<{ r2_key: string; pending_deletion: number }>(
      "SELECT r2_key, pending_deletion FROM media WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("media_not_found", 404);
    if (row.r2_key.startsWith("default/")) return apiError("system_media_protected", 403);
    if (row.pending_deletion === 1) return apiError("media_delete_pending", 409);
    const usedBy = this.mediaReferences().get(id) ?? [];
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    try {
      await deleteMediaObject(row.r2_key, this.env.MEDIA, () => {
        this.ctx.storage.sql.exec("DELETE FROM media WHERE id = ? AND pending_deletion = 1", id);
      }, () => {
        this.ctx.storage.sql.exec("UPDATE media SET pending_deletion = 1 WHERE id = ? AND pending_deletion = 0", id);
      }, () => {
        this.ctx.storage.sql.exec("UPDATE media SET pending_deletion = 0 WHERE id = ?", id);
      });
    } catch { return apiError("media_delete_failed", 503); }
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private mediaReferences(): Map<number, Array<{ kind: "alert" | "topfi" | "scene"; id: number; name: string; layer?: string }>> {
    type MediaReference = { kind: "alert" | "topfi" | "scene"; id: number; name: string; layer?: string };
    const references = new Map<number, MediaReference[]>();
    const add = (id: unknown, reference: MediaReference): void => {
      if (!Number.isSafeInteger(id)) return;
      const entries = references.get(id as number) ?? [];
      entries.push(reference);
      references.set(id as number, entries);
    };
    for (const alert of this.ctx.storage.sql.exec<{ id: number; name: string; doc: string }>(
      "SELECT id, name, doc FROM alert").toArray()) {
      const doc = parseJson(alert.doc);
      if (!isRecord(doc)) continue;
      const base = { kind: "alert" as const, id: alert.id, name: alert.name };
      add(doc.sound_media_id, { ...base, layer: "sound" });
      if (Array.isArray(doc.layers)) for (const layer of doc.layers) {
        if (isRecord(layer)) add(layer.media_id, { ...base, ...(typeof layer.name === "string" ? { layer: layer.name } : {}) });
      }
    }
    const config = parseJson(this.readKv("config"));
    if (isRecord(config) && isRecord(config.scene_bg) && config.scene_bg.kind === "image") {
      add(config.scene_bg.media_id, { kind: "scene", id: 0, name: "Szene", layer: "Hintergrund" });
    }
    const topfi = parseJson(this.readKv("topfi"));
    if (isRecord(topfi) && typeof topfi.preview_media_id === "number" && Number.isSafeInteger(topfi.preview_media_id) &&
        topfi.preview_media_id > 0) {
      add(topfi.preview_media_id, { kind: "topfi", id: 0, name: "Topfi", layer: "Vorschaubild" });
    }
    return references;
  }

  private createList(value: Record<string, unknown>): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    const name = typeof value.name === "string" ? value.name.trim() : "";
    if (!isListName(name)) return apiValidation([{ field: "name", code: "name" }]);
    if (name.toLowerCase() === "blocklist") return apiError("system_list_protected", 403);
    const count = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM user_list WHERE system = 0").one().n;
    if (count >= USER_LIST_LIMIT) return apiError("list_limit", 409);
    try { this.ctx.storage.sql.exec("INSERT INTO user_list (name, system, record_id) VALUES (?, 0, ?)",
      name, crypto.randomUUID()); }
    catch { return apiError("list_name_exists", 409); }
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; revision: number }>(
      "SELECT id, record_id, name, revision FROM user_list WHERE name = ?", name
    ).one();
    return apiJson({ ...row, system: false }, 201);
  }

  private updateList(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
      "SELECT id, record_id, name, system, revision FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("list_not_found", 404);
    if (row.system === 1) return apiError("system_list_protected", 403);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const name = typeof value.name === "string" ? value.name.trim() : "";
    if (!isListName(name)) return apiValidation([{ field: "name", code: "name" }]);
    if (name.toLowerCase() === "blocklist") return apiError("system_list_protected", 403);
    try { this.ctx.storage.sql.exec("UPDATE user_list SET name = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
      name, id, row.revision, row.record_id); }
    catch { return apiError("list_name_exists", 409); }
    return apiJson({ id, record_id: row.record_id, name, system: false, revision: row.revision + 1 });
  }

  private deleteList(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ system: number; revision: number; record_id: string }>(
      "SELECT system, revision, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("list_not_found", 404);
    if (row.system === 1) return apiError("system_list_protected", 403);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const usedBy: Array<Record<string, unknown>> = [];
    for (const rule of this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule").toArray()) {
      const conditions = parseJson(rule.conditions);
      if (isRecord(conditions) && Array.isArray(conditions.all) && conditions.all.some((condition) => isRecord(condition) &&
          (condition.op === "in_list" || condition.op === "not_in_list") && isRecord(condition.value) &&
          condition.value.list_id === id)) usedBy.push({ kind: "rule", id: rule.id, name: String(rule.name) });
    }
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    this.ctx.storage.sql.exec("DELETE FROM user_list WHERE id = ? AND revision = ? AND record_id = ?",
      id, row.revision, row.record_id);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private readListMembers(id: number, url: URL): Response {
    const list = this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM user_list WHERE id = ?", id).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
    const offset = Number(url.searchParams.get("after") ?? 0);
    const search = (url.searchParams.get("search") ?? "").trim();
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100 ||
        !Number.isSafeInteger(offset) || offset < 0 || search.length > 64) return apiValidation([{ field: "pagination", code: "range" }]);
    const pattern = `%${search.replace(/[\\%_]/gu, "\\$&")}%`;
    const filter = search ? " AND (LOWER(login) LIKE LOWER(?) ESCAPE '\\' OR LOWER(display_name) LIKE LOWER(?) ESCAPE '\\')" : "";
    const parameters = search ? [id, pattern, pattern] : [id];
    const total = this.ctx.storage.sql.exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?${filter}`, ...parameters).one().n;
    const rows = this.ctx.storage.sql.exec<{ user_id: string; login: string; display_name: string; added_at: number }>(
      `SELECT user_id, login, display_name, added_at FROM list_member WHERE list_id = ?${filter}
       ORDER BY display_name COLLATE NOCASE, user_id LIMIT ? OFFSET ?`,
      ...parameters, requestedLimit + 1, offset
    ).toArray();
    const hasMore = rows.length > requestedLimit;
    return apiJson({ members: rows.slice(0, requestedLimit), next_cursor: hasMore ? String(offset + requestedLimit) : null, total });
  }

  private addListMember(id: number, value: Record<string, unknown>): Response {
    const list = this.ctx.storage.sql.exec<{ revision: number; system: number; record_id: string }>(
      "SELECT revision, system, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const conflict = checkRevision(value.expected_revision, list.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
      { revision: list.revision, record_id: list.record_id });
    if (!isTwitchId(value.user_id) || typeof value.login !== "string" || !isLogin(value.login) ||
        typeof value.display_name !== "string" || !isDisplayName(value.display_name)) {
      return apiValidation([{ field: "user_id", code: "member" }]);
    }
    const existing = this.ctx.storage.sql.exec<{ user_id: string }>(
      "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", id, value.user_id).toArray().length > 0;
    const count = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", id).one().n;
    if (!existing && count >= LIST_MEMBER_LIMIT) return apiError("list_member_limit", 409);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, list_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name,
           added_at = excluded.added_at`, value.user_id, id, String(value.login).toLowerCase(), value.display_name, Date.now()
      );
      this.ctx.storage.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
        id, list.revision, list.record_id);
    });
    return apiJson({ ok: true, revision: list.revision + 1 }, 201);
  }

  private addResolvedListMembers(id: number, value: Record<string, unknown>, members: Array<{
    user_id: string; login: string; display_name: string
  }>, missing: string[] = [], source: "logins" | "user_ids" = "logins"): Response {
    const list = this.ctx.storage.sql.exec<{ revision: number; system: number; record_id: string }>(
      "SELECT revision, system, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const conflict = checkRevision(value.expected_revision, list.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
      { revision: list.revision, record_id: list.record_id });
    if (members.length < 1 || members.length > 100 || members.some((member) =>
      !isTwitchId(member.user_id) || !isLogin(member.login) || !isDisplayName(member.display_name))) {
      return apiValidation([{ field: "logins", code: "members" }]);
    }
    const uniqueIds = [...new Set(members.map((member) => member.user_id))];
    const existingIds = new Set<string>();
    for (let offset = 0; offset < uniqueIds.length; offset += LIST_MEMBER_LOOKUP_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + LIST_MEMBER_LOOKUP_CHUNK_SIZE);
      for (const row of this.ctx.storage.sql.exec<{ user_id: string }>(
        `SELECT user_id FROM list_member WHERE list_id = ? AND user_id IN (${chunk.map(() => "?").join(",")})`,
        id, ...chunk).toArray()) existingIds.add(row.user_id);
    }
    const total = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", id).one().n;
    if (total + uniqueIds.filter((userId) => !existingIds.has(userId)).length > LIST_MEMBER_LIMIT) {
      return apiError("list_member_limit", 409);
    }
    this.ctx.storage.transactionSync(() => {
      for (const member of members) this.ctx.storage.sql.exec(
        `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, list_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name,
           added_at = excluded.added_at`, member.user_id, id, member.login.toLowerCase(), member.display_name, Date.now()
      );
      this.ctx.storage.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
        id, list.revision, list.record_id);
    });
    return apiJson({ ok: true, added: members.length, revision: list.revision + 1,
      ...(missing.length > 0 ? { not_found: { field: source, values: missing } } : {}) }, 201);
  }

  private deleteListMember(id: number, userId: string, value: Record<string, unknown>): Response {
    const list = this.ctx.storage.sql.exec<{ revision: number; record_id: string }>(
      "SELECT revision, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const conflict = checkRevision(value.expected_revision, list.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
      { revision: list.revision, record_id: list.record_id });
    const removed = this.ctx.storage.transactionSync(() => {
      const count = this.ctx.storage.sql.exec("DELETE FROM list_member WHERE list_id = ? AND user_id = ?", id, userId).rowsWritten;
      if (count > 0) this.ctx.storage.sql.exec(
        "UPDATE user_list SET revision = revision + 1 WHERE id = ? AND record_id = ?", id, list.record_id);
      return count;
    });
    if (removed === 0) return apiError("member_not_found", 404);
    return apiJson({ ok: true, revision: list.revision + 1 });
  }

  private invalidateRuleCache(): void {
    this.chatRulesCache = null;
    this.readRules("channel.chat.message");
  }

  private bumpChatRuleRevision(): void {
    this.writeKv("chat_rule_revision", String(readGeneration(this.readKv("chat_rule_revision")) + 1));
  }

  private async syncReconciledChatSlot(state: { enabled: boolean; revision: number }): Promise<boolean> {
    const channelId = this.readKv("channel_id");
    if (!channelId) return false;
    const synced = await this.env.DIRECTORY.getByName("directory").syncChatSlot(channelId, state.enabled, state.revision);
    if (this.testAfterChatSlotSync) {
      this.testAfterChatSlotSync = false;
      await this.queueEventSubReconcile();
    }
    return synced;
  }

  async setAfterChatSlotSyncForTest(enabled: boolean): Promise<void> {
    this.requireTestMode();
    this.testAfterChatSlotSync = enabled;
  }

  setLastChatReplyAtForTest(at: number): void {
    this.requireTestMode();
    this.lastChatReplyAt = at;
  }

  async fillEntityLimitsForTest(listId: number): Promise<void> {
    this.requireTestMode();
    if (!this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM user_list WHERE id = ?", listId).toArray()[0]) {
      throw new Error("test_list_not_found");
    }
    this.ctx.storage.transactionSync(() => {
      const alertCount = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM alert").one().n;
      for (let index = alertCount; index < ALERT_LIMIT; index += 1) {
        this.ctx.storage.sql.exec("INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)",
          `limit-fixture-alert-${index}`, JSON.stringify(standardDocument()), Date.now(), crypto.randomUUID());
      }
      const listCount = this.ctx.storage.sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM user_list WHERE system = 0").one().n;
      for (let index = listCount; index < USER_LIST_LIMIT; index += 1) {
        this.ctx.storage.sql.exec("INSERT INTO user_list (name, system, record_id) VALUES (?, 0, ?)",
          `limit-fixture-list-${index}`, crypto.randomUUID());
      }
      const memberCount = this.ctx.storage.sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", listId).one().n;
      for (let index = memberCount; index < LIST_MEMBER_LIMIT; index += 1) {
        const userId = String(20_000 + index);
        this.ctx.storage.sql.exec(
          "INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)",
          userId, listId, `limit_member_${index}`, `Limit Member ${index}`, Date.now());
      }
    });
  }

  async alarm(): Promise<void> {
    await this.runAlarmWithDeadline(8_000);
  }

  private runAlarmWithDeadline(deadlineMs: number): Promise<void> {
    if (this.activeAlarmWork) return this.activeAlarmWork;
    const controller = new AbortController();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt: Date.now() + deadlineMs,
      activeConnections: 0, connectionWaiters: [], cancelSignal: controller.signal };
    const fetcher: ActionFetcher = (input, init, beforeDispatch) =>
      this.fetchActionNetwork(input, init, budget, beforeDispatch);
    const work = this.alarmTick(fetcher, budget).finally(() => {
      this.lastTickRequestCount = budget.requestCount;
      if (this.activeAlarmController === controller) this.activeAlarmController = null;
      if (this.activeAlarmWork === work) this.activeAlarmWork = null;
    });
    this.activeAlarmController = controller;
    this.activeAlarmWork = work;
    return work;
  }

  private trackBackgroundWork(work: Promise<unknown>): void {
    this.pendingBackgroundWork.add(work);
    void work.then(() => this.pendingBackgroundWork.delete(work), () => this.pendingBackgroundWork.delete(work));
    this.ctx.waitUntil(work);
  }

  private async alarmTick(fetcher: ActionFetcher, budget: TickFetchBudget): Promise<void> {
    if (this.env.TEST_MODE === "1" && this.readKv("test_alarm_suppressed") === "true") {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    const invalidationComplete = await this.retryPendingEpochInvalidation();
    const leaseRecord = this.readEventSubLeaseRecord("eventsub_reconcile_lease");
    const recoveryRecord = this.readEventSubLeaseRecord("eventsub_reconcile_recovery");
    const expiredLease = this.eventSubReconcileOwner && this.eventSubReconcileOwner.expiresAt <= Date.now()
      ? this.eventSubReconcileOwner.leaseId
      : leaseRecord && leaseRecord.expiresAt <= Date.now() ? leaseRecord.leaseId
        : recoveryRecord && recoveryRecord.expiresAt <= Date.now() ? recoveryRecord.leaseId : null;
    if (expiredLease) await this.expireEventSubReconcileLease(expiredLease);
    if (this.isSuspensionCleanupPending()) {
      try { await this.completeSuspensionCleanup(false, fetcher); }
      catch { await this.ctx.storage.setAlarm(Date.now() + EVENTSUB_RECONCILE_DELAYS[0]!); }
    }
    if (this.isSuspended()) {
      if (this.isSuspensionCleanupPending()) await this.ctx.storage.setAlarm(Date.now() + EVENTSUB_RECONCILE_DELAYS[0]!);
      else if (invalidationComplete) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(now + CLEANUP_INTERVAL_MS);
      return;
    }
    const actionDeadlineAt = budget.deadlineAt;
    try {
      await this.advanceDueTransitions(now, fetcher);
      await this.completeFollowWave(now);
      this.trimRows(Date.now());
      const maintenance = async (): Promise<void> => {
        let tokenCheckCompleted = false;
        try { await this.getUserAccessToken(fetcher, budget); tokenCheckCompleted = true; }
        catch { /* Scheduled work stays independent of Twitch auth. */ }
        await Promise.allSettled([this.retryEventSubReconcile(Date.now(), fetcher),
          this.refreshLiveState(Date.now(), fetcher),
          this.processSubscriptionEndReconciliations(Date.now(), fetcher, budget),
          this.processSubscriptionMessageReconciliations(Date.now(), fetcher, budget)]);
        const validatedAt = Number(this.readKv("user_token_validated_at")) || 0;
        const cleanupAt = tokenCheckCompleted && validatedAt > 0
          ? Math.max(Date.now(), validatedAt + TOKEN_REVALIDATION_INTERVAL_MS)
          : Date.now() + CLEANUP_INTERVAL_MS;
        this.writeKv("cleanup_next_at", String(cleanupAt));
      };
      await Promise.allSettled([
        Promise.resolve().then(() => this.processPendingEvaluations(Date.now(), fetcher, budget)),
        Promise.resolve().then(() => this.processFx(Date.now(), actionDeadlineAt, fetcher, budget)),
        Promise.resolve().then(() => this.processQueuedAlert(Date.now(), actionDeadlineAt, fetcher)),
        Promise.resolve().then(() => this.processTopfi(Date.now(), fetcher)),
        Promise.resolve().then(maintenance)
      ]);
      this.scheduleSubSnapshotRefresh(Date.now(), fetcher, budget);
    } finally {
      await this.nextWake(Date.now());
    }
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
        if (isRecord(value) && value.t === "topfi_msg") {
          if (!this.isOwner(socket, attachment.role)) return;
          this.handleTopfiRelay(value);
          this.trackBackgroundWork(this.nextWake());
          return;
        }
        if (this.handleOverlayAck(socket, value as Record<string, unknown>)) {
          this.trackBackgroundWork(this.nextWake());
          return;
        }
        if (!this.isOwner(socket, attachment.role)) {
          closeSocket(socket, "not_owner");
          return;
        }
        this.trackBackgroundWork(this.nextWake());
        return;
      }
      closeSocket(socket, "not_owner");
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
    if (attachment.role === "overlay" && this.isOwner(socket, "overlay", false)) {
      this.sendTopfiState(socket);
      this.trackBackgroundWork(this.sendTopfiConfig(socket));
    }
    if (attachment.role === "goal" && attachment.counter) this.sendCounterToSocket(socket, attachment.counter);
    if (attachment.role === "overlay" && !wasOwner) this.stopPreviousPlayback(previousOverlayOwner);
    this.trackBackgroundWork(this.nextWake());
  }

  webSocketClose(socket: WebSocket): void {
    if (this.handledWebSocketCloses.has(socket)) return;
    this.handledWebSocketCloses.add(socket);
    const attachment = readAttachment(socket);
    this.autoResponseTimestampsForTest.delete(attachment.helloAt);
    if (attachment.role === "overlay") this.requeueStoppedPlayback(attachment.ownerGen);
    if (attachment.role === "overlay") this.getOwner("overlay");
    this.trackBackgroundWork(this.nextWake());
  }

  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "socket_error"); } catch { /* The socket may already be closed. */ }
    this.trackBackgroundWork(this.nextWake());
  }

  async getStageHolder(): Promise<StageHolderRow | null> {
    return this.readStageHolder();
  }

  overlayMediaTokenWritesForTest(): number {
    this.requireTestMode();
    return this.overlayMediaTokenWrites;
  }

  overlayMediaTokenForTest(): string | null {
    this.requireTestMode();
    return this.readKv("overlay_media_token");
  }

  async setStoredSceneForTest(messageId: string, scene: unknown): Promise<void> {
    this.requireTestMode();
    if (!isRecord(scene)) throw new TypeError("invalid_scene_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const current = parseJson(row.render);
    const render = isRecord(current) ? { ...current } : {};
    render.scene = structuredClone(scene);
    render.deadline_ms = 5_000;
    this.ctx.storage.sql.exec("UPDATE event SET render = ? WHERE seq = ?", JSON.stringify(render), row.seq);
  }

  async setStoredTtsTextForTest(messageId: string, text: string): Promise<void> {
    this.requireTestMode();
    if (typeof text !== "string" || text.length > 500) throw new TypeError("invalid_tts_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const current = parseJson(row.render);
    const render = isRecord(current) ? { ...current } : {};
    render.tts_text = text;
    this.ctx.storage.sql.exec("UPDATE event SET render = ? WHERE seq = ?", JSON.stringify(render), row.seq);
  }

  async setEventPayloadForTest(messageId: string, payload: unknown): Promise<void> {
    this.requireTestMode();
    if (!isRecord(payload) || JSON.stringify(payload).length > 64 * 1024) throw new TypeError("invalid_payload_fixture");
    const result = this.ctx.storage.sql.exec("UPDATE event SET payload = ? WHERE message_id = ?",
      JSON.stringify(payload), messageId);
    if (result.rowsWritten === 0) throw new TypeError("event_fixture_missing");
  }

  async setStoredTraceForTest(messageId: string, trace: unknown): Promise<void> {
    this.requireTestMode();
    if (JSON.stringify(trace).length > 16 * 1024) throw new TypeError("invalid_trace_fixture");
    const result = this.ctx.storage.sql.exec("UPDATE event SET trace = ? WHERE message_id = ?",
      JSON.stringify(trace), messageId);
    if (result.rowsWritten === 0) throw new TypeError("event_fixture_missing");
  }

  async rewritePendingEvaluationPlanForTest(messageId: string, patch: Record<string, unknown>): Promise<void> {
    this.requireTestMode();
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ? AND status = 'pending_eval'", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan) || !isRecord(patch)) throw new TypeError("pending_eval_fixture_missing");
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ? AND status = 'pending_eval'",
      JSON.stringify({ ...plan, ...patch }), row.seq);
  }

  async setStoredRenderFxForTest(messageId: string, fx: unknown[]): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(fx) || !fx.every(isRecord)) throw new TypeError("invalid_render_fx_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const stored = parseJson(row.render);
    const render = isRecord(stored) ? { ...stored } : {};
    render.fx = structuredClone(fx);
    this.ctx.storage.sql.exec("UPDATE event SET render = ? WHERE seq = ?", JSON.stringify(render), row.seq);
  }

  async setAlertDocRawForTest(alertId: number, doc: string): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(alertId) || alertId < 1 || typeof doc !== "string" || doc.length > 64 * 1024) {
      throw new TypeError("invalid_alert_fixture");
    }
    this.ctx.storage.sql.exec("UPDATE alert SET doc = ? WHERE id = ?", doc, alertId);
  }

  async setReplayOfForTest(messageId: string, replayOf: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(replayOf) || replayOf < 1) throw new TypeError("invalid_replay_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const plan = parseJson(row.plan);
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ?",
      JSON.stringify({ ...(isRecord(plan) ? plan : {}), replay_of: replayOf }), row.seq);
  }

  async setBlocklistedUserForTest(userId: string, blocked: boolean): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId) || typeof blocked !== "boolean") throw new TypeError("invalid_blocklist_fixture");
    const listId = this.ctx.storage.sql.exec<{ id: number }>(
      "SELECT id FROM user_list WHERE name = 'blocklist'").toArray()[0]?.id;
    if (!listId) throw new TypeError("blocklist_fixture_missing");
    if (blocked) this.ctx.storage.sql.exec(
      `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, 'blocked', 'Blocked', ?)
       ON CONFLICT(list_id, user_id) DO NOTHING`, userId, listId, Date.now());
    else this.ctx.storage.sql.exec("DELETE FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId);
  }

  async advanceDueTransitionsForTest(now: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(now)) throw new TypeError("invalid_transition_time_fixture");
    await this.advanceDueTransitions(now, this.fetcher);
  }

  processTopfiForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    return this.startManualTestWork((signal) => this.processTopfiForTestWork(now, signal));
  }

  private async processTopfiForTestWork(now: number, signal: AbortSignal): Promise<void> {
    this.testAlarmSuppressionCount += 1;
    this.writeKv("test_alarm_suppressed", "true");
    try {
      const activeAlarm = this.activeAlarmWork;
      if (activeAlarm) {
        this.activeAlarmController?.abort(new Error("manual_topfi_step"));
        this.resumeTestPauses();
        await activeAlarm.catch(() => undefined);
      }
      await this.ctx.storage.deleteAlarm();
      const saturated = this.topfiConnectionSaturatedForTest;
      this.topfiConnectionSaturatedForTest = false;
      const manualFetcher = this.createManualTestFetcher(signal);
      if (!saturated) {
        await this.processTopfi(now, manualFetcher);
        return;
      }
      const budget: TickFetchBudget = { requestCount: 0, deadlineAt: Date.now() + 8_000,
        activeConnections: REMOTE_FETCH_CONCURRENCY, connectionWaiters: [] };
      this.topfiConnectionBudgetsForTest.add(budget);
      const fetcher: ActionFetcher = (input, init, beforeDispatch) =>
        this.fetchActionNetwork(input, this.withManualTestSignal(input, init, signal), budget, beforeDispatch);
      try { await this.processTopfi(now, fetcher); }
      finally { this.topfiConnectionBudgetsForTest.delete(budget); }
    } finally {
      try { await this.ctx.storage.deleteAlarm(); }
      finally {
        this.testAlarmSuppressionCount = Math.max(0, this.testAlarmSuppressionCount - 1);
        this.writeKv("test_alarm_suppressed", this.testAlarmSuppressionCount > 0 ? "true" : "false");
      }
    }
  }

  processTopfiStepForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    return this.startManualTestWork((signal) => this.processTopfiStep(now, this.createManualTestFetcher(signal)));
  }

  async requestTopfiCheckForTest(): Promise<void> {
    this.requireTestMode();
    this.writeKv("topfi_check_requested", JSON.stringify({ requestedAt: Date.now() }));
  }

  async deferTopfiConnectionForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiConnectionSaturatedForTest = true;
  }

  async topfiConnectionWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return [...this.topfiConnectionBudgetsForTest].some((budget) => budget.connectionWaiters.length > 0);
  }

  async resumeTopfiConnectionForTest(): Promise<void> {
    this.requireTestMode();
    [...this.topfiConnectionBudgetsForTest].find((budget) => budget.connectionWaiters.length > 0)
      ?.connectionWaiters.shift()?.();
  }

  async deferTopfiPostSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiPostSecretPauseEnabledForTest = true;
    this.topfiPostSecretPauseEnteredForTest = false;
  }

  async topfiPostSecretReadWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiPostSecretPauseEnteredForTest;
  }

  async resumeTopfiPostSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiPostSecretPauseResolversForTest);
    this.topfiPostSecretPauseEnabledForTest = false;
  }

  async deferTopfiConfigurationSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiConfigurationSecretPauseEnabledForTest = true;
    this.topfiConfigurationSecretPauseEnteredForTest = false;
  }

  async topfiConfigurationSecretReadWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiConfigurationSecretPauseEnteredForTest;
  }

  async resumeTopfiConfigurationSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiConfigurationSecretPauseResolversForTest);
    this.topfiConfigurationSecretPauseEnabledForTest = false;
  }

  async deferTopfiPostSendForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiPostSendPauseEnabledForTest = true;
    this.topfiPostSendPauseEnteredForTest = false;
  }

  async topfiPostSendWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiPostSendPauseEnteredForTest;
  }

  async resumeTopfiPostSendForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiPostSendPauseResolversForTest);
    this.topfiPostSendPauseEnabledForTest = false;
  }

  async deferTopfiStatusResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiStatusPauseEnabledForTest = true;
    this.topfiStatusPauseEnteredForTest = false;
  }

  async topfiStatusResponseWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiStatusPauseEnteredForTest;
  }

  async resumeTopfiStatusResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiStatusPauseResolversForTest);
    this.topfiStatusPauseEnabledForTest = false;
  }

  async deferTopfiPostResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiPostResponsePauseEnabledForTest = true;
    this.topfiPostResponsePauseEnteredForTest = false;
  }

  async topfiPostResponseWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiPostResponsePauseEnteredForTest;
  }

  async resumeTopfiPostResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiPostResponsePauseResolversForTest);
    this.topfiPostResponsePauseEnabledForTest = false;
  }

  async processQueuedAlertForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    await this.processQueuedAlert(now, now + 8_000);
  }

  async deleteAlertForTest(alertId: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(alertId) || alertId < 1) throw new TypeError("invalid_alert_fixture");
    this.ctx.storage.sql.exec("DELETE FROM alert WHERE id = ?", alertId);
  }

  async prepareSchema8ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DROP TRIGGER IF EXISTS event_log_history");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN history");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN trace");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_notice");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_state");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_end_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_message_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_transition");
      this.ctx.storage.sql.exec("ALTER TABLE seen_id DROP COLUMN arrival_seq");
      this.ctx.storage.sql.exec("DELETE FROM kv WHERE key = 'sub_arrival_seq'");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN delivery_attempts");
      this.writeKv("schema_version", "8");
    });
  }

  async prepareSchema9ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_notice");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_state");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_end_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_message_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_transition");
      this.ctx.storage.sql.exec("ALTER TABLE seen_id DROP COLUMN arrival_seq");
      this.ctx.storage.sql.exec("DELETE FROM kv WHERE key = 'sub_arrival_seq'");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN delivery_attempts");
      this.writeKv("schema_version", "9");
    });
  }

  async prepareSchema10ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN delivery_attempts");
      this.writeKv("schema_version", "10");
    });
  }

  /**
   * Lets an invited channel be configured before its owner authorizes it: stores the channel id (needed for
   * media keys and the overlay media token) and keeps the channel inactive. No EventSub, no token use.
   * `activate` later keeps all prepared data.
   */
  async prepare(channelId: string): Promise<boolean> {
    if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
    if (this.isSuspended()) return false;
    const current = this.readKv("channel_id");
    if (current) {
      if (current !== channelId) throw new Error("channel_id_mismatch");
      return true;
    }
    this.writeKv("channel_id", channelId);
    this.writeKv("channel_active", "false");
    await this.refreshOverlayMediaToken(channelId);
    return true;
  }

  async activate(channelId: string): Promise<boolean> {
    if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
    if (this.isSuspended()) return false;
    const current = this.readKv("channel_id");
    if (current && current !== channelId) throw new Error("channel_id_mismatch");
    const wasReactivated = current !== null && !this.isActivated();
    const wasActive = this.isActivated();
    this.writeKv("channel_id", channelId);
    if (!wasActive) this.writeKv("channel_active", "false");
    const storedToken = await this.readUserToken(channelId);
    if (storedToken) {
      try {
        await this.getUserAccessToken();
      } catch { return false; }
    }
    this.applySubscriptionCoverageChange(Date.now(), () => this.writeKv("channel_active", "true"),
      { forceStale: wasReactivated });
    if (this.readKv("link_gen") === null) {
      this.writeKv("link_gen", JSON.stringify({ overlay: 0, goal: 0 } satisfies LinkGenerations));
    }
    await this.refreshOverlayMediaToken(channelId);
    if (storedToken) await this.refreshLiveState(Date.now());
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

  /** `channelId` is required for channels that were never activated: they have no stored `channel_id` yet. */
  async setSuspended(suspended: boolean, channelId: string | null = null): Promise<SuspensionResult> {
    if (typeof suspended !== "boolean") throw new TypeError("invalid_suspended_state");
    if (channelId !== null) {
      const current = this.readKv("channel_id");
      if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
      if (current !== null && current !== channelId) throw new Error("channel_id_mismatch");
      if (current === null) this.writeKv("suspension_channel_id", channelId);
    }
    if (!suspended) return this.resume();
    await this.completeSuspensionCleanup(true);
    return { ok: true, status: "suspended" };
  }

  /**
   * Writes the Directory first and opens the channel last, so a failed or interrupted resume never opens it.
   * Until then the suspension counts as pending: whatever stops this call, the alarm suspends both sides again.
   */
  private async resume(): Promise<SuspensionResult> {
    const lease = await this.acquireEventSubReconcileLease();
    if (!lease) throw new Error("eventsub_reconcile_busy");
    const ownsLease = this.eventSubLeaseGuard();
    const target = () => this.isActivated() ? "active" as const : "invited" as const;
    const channelId = this.directoryChannelId();
    let before: DirectoryChannelStatus | undefined;
    let status: DirectoryChannelStatus = target();
    let error: string | null = null;
    try {
      try {
        before = (await this.env.DIRECTORY.getByName("directory").allChannels())
          .find((channel) => channel.channelId === channelId)?.status;
        if (!ownsLease()) throw new Error("eventsub_reconcile_busy");
        if (before !== "suspended" && !this.isSuspended()) return { ok: true, status: before ?? status };
        this.writeKv("suspension_cleanup_pending", "true");
        await this.nextWake();
        do {
          status = target();
          const result: { ok: boolean; error?: string } = channelId
            ? await this.writeDirectoryStatus(channelId, status, ownsLease) : { ok: true };
          if (!result.ok && result.error !== "channel_not_found") error = result.error ?? "directory_unavailable";
          // The authorization may have been revoked, or an activation finished, during the write.
        } while (error === null && status !== target());
      } catch { error = "directory_unavailable"; }
      if (!ownsLease()) throw new Error("eventsub_reconcile_busy");
      if (error !== null) {
        // An unfinished suspension may still own its chat subscription; the alarm deletes it before the slot is freed.
        if (before === "suspended" || this.readAdminConfig().suspended) {
          try {
            await this.suspendInDirectory(ownsLease);
            if (this.readAdminConfig().suspended) this.writeKv("suspension_cleanup_pending", "null");
          } catch { /* Stays pending for the alarm. */ }
        }
        return { ok: false, error };
      }
      // No await between the checks above and this block.
      const admin = this.readAdminConfig();
      admin.suspended = false;
      this.applySubscriptionCoverageChange(Date.now(), () => {
        this.writeKv("admin", JSON.stringify(admin));
        this.writeKv("suspension_cleanup_pending", "null");
      }, { forceStale: true });
      this.writeKv("eventsub_reconcile_retry", "null");
      this.scheduleEventSubReconcile("resume");
      await this.nextWake();
      return { ok: true, status };
    } finally { await lease.release(); }
  }

  private directoryChannelId(): string | null {
    return this.readKv("channel_id") ?? this.readKv("suspension_channel_id");
  }

  /** Call right after acquiring: the lease can expire and pass to a newer call during any await. */
  private eventSubLeaseGuard(): () => boolean {
    const leaseId = this.eventSubReconcileOwner?.leaseId;
    return () => leaseId !== undefined && this.eventSubReconcileOwner?.leaseId === leaseId;
  }

  private async writeDirectoryStatus(channelId: string, status: DirectoryChannelStatus, ownsLease: () => boolean):
    Promise<{ ok: boolean; error?: string }> {
    if (!ownsLease()) throw new Error("eventsub_reconcile_busy");
    try {
      return await this.env.DIRECTORY.getByName("directory").setStatus(channelId, status, status !== "suspended");
    } finally {
      // A write that outlived its lease may have replaced a newer status; the alarm then suspends both sides.
      if (!ownsLease() && (status === "suspended" || this.isSuspended())) {
        this.writeKv("suspension_cleanup_pending", "true");
        await this.nextWake();
      }
    }
  }

  private async suspendInDirectory(ownsLease: () => boolean): Promise<void> {
    const channelId = this.directoryChannelId();
    const result: { ok: boolean; error?: string } = channelId
      ? await this.writeDirectoryStatus(channelId, "suspended", ownsLease) : { ok: true };
    if (!ownsLease()) throw new Error("eventsub_reconcile_busy");
    if (!result.ok && result.error !== "channel_not_found") {
      throw new Error(result.error ?? "directory_suspension_failed");
    }
  }

  private async completeSuspensionCleanup(waitForLease: boolean, fetcher: typeof fetch = this.fetcher): Promise<void> {
    await runSuspensionUnderEventSubLease(() => this.acquireEventSubReconcileLease(waitForLease),
      () => this.readAdminConfig().suspended, async () => {
        const ownsLease = this.eventSubLeaseGuard();
        await this.ctx.storage.setAlarm(Date.now() + EVENTSUB_RECONCILE_LEASE_TTL_MS);
        this.writeKv("suspension_cleanup_pending", "true");
        this.writeKv("eventsub_reconcile_generation",
          String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
        try {
          await this.removeOwnedChatEventSubSubscriptions(fetcher);
          await this.suspendInDirectory(ownsLease);
        } catch (error) {
          if (ownsLease()) this.writeKv("eventsub_reconcile_generation",
            String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
          throw error;
        }
        const admin = this.readAdminConfig();
        admin.suspended = true;
        this.writeKv("admin", JSON.stringify(admin));
        this.writeKv("suspension_cleanup_pending", "null");
        for (const socket of this.ctx.getWebSockets()) closeSocket(socket, "channel_suspended");
        if (this.hasPendingEpochInvalidation()) await this.ctx.storage.setAlarm(Date.now() + CLEANUP_INTERVAL_MS);
        else await this.ctx.storage.deleteAlarm();
      }, async () => {
        // Already suspended here: only the Directory may differ. Releasing the lease sets or clears the alarm.
        const ownsLease = this.eventSubLeaseGuard();
        this.writeKv("suspension_cleanup_pending", "true");
        await this.suspendInDirectory(ownsLease);
        this.writeKv("suspension_cleanup_pending", "null");
      });
  }

  private async removeOwnedChatEventSubSubscriptions(fetcher: typeof fetch = this.fetcher): Promise<void> {
    const channelId = this.readKv("channel_id");
    if (!channelId) return;
    const state = this.getEventSubState();
    const hasPendingIntent = this.readKv("eventsub_pending_chat_create") !== null &&
      this.readKv("eventsub_pending_chat_create") !== "null";
    if (state.ids.length === 0 && !hasPendingIntent) return;
    if (!this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    await this.withAppAccessToken(async (appToken) => {
      await this.resolvePendingChatCreateIntentWith(() => true, appToken, fetcher);
      const ownedIds = new Set(this.getEventSubState().ids);
      if (ownedIds.size === 0) return;
      const subscriptions = await listEventSubSubscriptions(appToken, this.env.TWITCH_CLIENT_ID!, fetcher);
      const ownedChat = subscriptions.filter((subscription) => ownedIds.has(subscription.id) &&
        subscription.type === "channel.chat.message");
      for (const subscription of ownedChat) {
        if (subscription.status === "enabled" ||
            subscription.status === "webhook_callback_verification_pending") {
          await deleteEventSubSubscription(subscription.id, appToken, this.env.TWITCH_CLIENT_ID!, fetcher);
        }
        const current = this.getEventSubState();
        this.writeEventSubState(removeEventSubIds(current, new Set([subscription.id])));
      }
    }, fetcher);
  }

  async setTopfiSecret(secret: TopfiSecretInput): Promise<{ ok: boolean; error?: string }> {
    const actionEnv = this.actionEnvironment();
    const normalized = normalizeTopfiSecretInput(secret, actionEnv.TOPFI_ALLOWED_ORIGINS);
    if (!normalized.ok) return { ok: false, error: normalized.error };
    const value = normalized.secret;
    const channelId = this.readKv("channel_id");
    if (!channelId) return { ok: false, error: "channel_not_active" };
    const activeKey = parseTokenEncryptionKeys(actionEnv.TOKEN_ENC_KEYS)[0];
    if (!activeKey) return { ok: false, error: "token_encryption_not_configured" };
    const encrypted = await encryptAesGcm(activeKey.bytes,
      JSON.stringify({ overlay_url: value.overlayUrl, api_url: value.apiUrl, api_key: value.apiKey }),
      `${channelId}|topfi_secret`);
    const latestChannelId = this.readKv("channel_id");
    const latestKey = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)[0];
    const latest = normalizeTopfiSecretInput(secret, this.actionEnvironment().TOPFI_ALLOWED_ORIGINS);
    if (latestChannelId !== channelId || !latestKey || latestKey.kid !== activeKey.kid ||
        latestKey.bytes.some((byte, index) => byte !== activeKey.bytes[index]) || !latest.ok ||
        latest.secret.overlayUrl !== value.overlayUrl || latest.secret.apiUrl !== value.apiUrl ||
        latest.secret.apiKey !== value.apiKey) {
      return { ok: false, error: "topfi_configuration_changed" };
    }
    this.ctx.storage.transactionSync(() => {
      this.writeKv("topfi_secret", JSON.stringify({ kid: activeKey.kid, ...encrypted } satisfies EncryptedTopfiSecret));
      this.writeKv("topfi_secret_version", String(readGeneration(this.readKv("topfi_secret_version")) + 1));
      this.bumpTopfiOverlayConfigVersion();
      this.writeKv("topfi_last", "null");
    });
    this.notifyTopfiOverlayConfigChanged();
    await this.nextWake();
    return { ok: true };
  }

  private topfiOverlayConfigVersion(): number {
    return readGeneration(this.readKv("topfi_overlay_config_version"));
  }

  private bumpTopfiOverlayConfigVersion(): number {
    const version = this.topfiOverlayConfigVersion() + 1;
    this.writeKv("topfi_overlay_config_version", String(version));
    return version;
  }

  private notifyTopfiOverlayConfigChanged(): void {
    const previousOwner = this.observedOverlayOwner;
    const owner = this.getOwner("overlay");
    if (owner && owner === previousOwner) this.trackBackgroundWork(this.sendTopfiConfig(owner));
  }

  private async sendTopfiConfig(socket: WebSocket): Promise<void> {
    if (!this.isOwner(socket, "overlay")) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const version = this.topfiOverlayConfigVersion();
      const generation = this.readLinkGenerations().overlay;
      const config = await this.overlayConfig(generation);
      if (!this.isOwner(socket, "overlay")) return;
      if (version !== this.topfiOverlayConfigVersion()) continue;
      send(socket, { t: "topfi_config", version, src: config ? topfiFrameSource(config) : null, scene: this.sceneSize() });
      return;
    }
  }

  private sceneSize(): { w: number; h: number } {
    const config = parseJson(this.readKv("config"));
    const alertBox = isRecord(config) && isRecord(config.alert_box) ? config.alert_box : {};
    return {
      w: numberInRange(alertBox.w, 200, 4_096) ? alertBox.w : 1920,
      h: numberInRange(alertBox.h, 200, 4_096) ? alertBox.h : 1080
    };
  }

  async overlayConfig(generation: number): Promise<TopfiOverlayConfig | null> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.checkLink(channelId, "o", generation)) return null;
    const configVersion = this.topfiOverlayConfigVersion();
    const secret = await this.readTopfiSecret();
    if (!secret || !this.checkLink(channelId, "o", generation) ||
        configVersion !== this.topfiOverlayConfigVersion()) return null;
    const topfi = parseJson(this.readKv("topfi")) as Record<string, unknown> | null;
    const embed = isRecord(topfi?.embed) ? topfi.embed : {};
    const x = numberInRange(embed.x, -4_000, 6_000) ? embed.x : 1_245;
    const foot = numberInRange(embed.foot, -4_000, 6_000) ? embed.foot : 818;
    const size = numberInRange(embed.size, 20, 6_000) ? embed.size : 510;
    const subtitles = typeof embed.subtitles === "boolean" ? embed.subtitles : true;
    return { overlayUrl: secret.overlayUrl, embed: { x, foot, size, subtitles }, scene: this.sceneSize(), configVersion };
  }

  async storeUserToken(channelId: string, token: Omit<UserToken, "generation">): Promise<{ ok: boolean; error?: string }> {
    if (!isTwitchId(channelId) || typeof token.accessToken !== "string" || !token.accessToken ||
        typeof token.refreshToken !== "string" || !token.refreshToken || !Number.isSafeInteger(token.expiresAt) ||
        !Array.isArray(token.scopes) || !token.scopes.every((scope) => typeof scope === "string")) {
      return { ok: false, error: "invalid_user_token" };
    }
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)[0];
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

  async getUserAccessToken(fetcher: typeof fetch = this.fetcher, budget?: TickFetchBudget): Promise<string> {
    if (this.env.TEST_MODE === "1" && this.userAccessTokenOverrideForTest) return this.userAccessTokenOverrideForTest;
    if (this.userTokenPromise) {
      const pending = this.userTokenPromise;
      if (this.userTokenPromiseFetcher === fetcher) return pending;
      try { return await this.awaitTickScoped(pending, budget); } catch {
        if (budget && Date.now() >= budget.deadlineAt) throw new Error("tick_deadline_exceeded");
        /* Retry with the caller's own fetch scope. */
      }
    }
    const pending = this.getValidatedUserAccessToken(fetcher, budget);
    this.userTokenPromise = pending;
    this.userTokenPromiseFetcher = fetcher;
    try { return await pending; } finally {
      if (this.userTokenPromise === pending) {
        this.userTokenPromise = null;
        this.userTokenPromiseFetcher = null;
      }
    }
  }

  async getAppAccessToken(fetcher: typeof fetch = this.fetcher): Promise<string> {
    const existing = this.appTokenPromises.get(fetcher);
    if (existing) return existing;
    const pending = this.refreshAppAccessToken(fetcher);
    this.appTokenPromises.set(fetcher, pending);
    try { return await pending; } finally {
      if (this.appTokenPromises.get(fetcher) === pending) this.appTokenPromises.delete(fetcher);
    }
  }

  private async awaitTickScoped<T>(pending: Promise<T>, budget?: TickFetchBudget): Promise<T> {
    if (!budget) return pending;
    const remaining = budget.deadlineAt - Date.now();
    if (remaining <= 0) throw new Error("tick_deadline_exceeded");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([pending, new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("tick_deadline_exceeded")), remaining);
      })]);
      if (Date.now() >= budget.deadlineAt) throw new Error("tick_deadline_exceeded");
      return result;
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }

  async getUserByLogin(login: string): Promise<unknown | null> {
    if (!this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    return this.withAppAccessToken((token) => getUserByLogin(token, this.env.TWITCH_CLIENT_ID!, login, this.fetcher));
  }

  async getUsersByLogins(logins: string[]): Promise<unknown[]> {
    if (!this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    return this.withAppAccessToken((token) => getUsersByLogins(token, this.env.TWITCH_CLIENT_ID!, logins, this.fetcher));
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
    const knownIds = new Set([...ids, ...observedIds]);
    const knownTypes = new Set(EVENTSUB_DEFINITIONS.map((definition) => definition.type));
    const enabledTypesById = isRecord(value) && isRecord(value.enabledTypesById)
      ? Object.fromEntries(Object.entries(value.enabledTypesById).filter(([id, type]) =>
        knownIds.has(id) && typeof type === "string" && knownTypes.has(type))) as Record<string, string>
      : {};
    return {
      ids,
      ...(observedIds.length > 0 ? { observedIds } : {}),
      ...(Object.keys(secretVersions).length > 0 ? { secretVersions } : {}),
      ...(Object.keys(enabledTypesById).length > 0 ? { enabledTypesById } : {})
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

  async scheduleEventSubPartialRetry(): Promise<void> {
    if (!this.isActivated() || this.isSuspended()) return;
    this.scheduleEventSubReconcile("partial_create");
    await this.nextWake();
  }

  noteSubscriptionCoverageFailures(generation: number, types: string[]): boolean {
    if (!this.isEventSubReconcileCurrent(generation)) return false;
    if (Array.isArray(types) && types.length > 0) {
      this.applySubscriptionCoverageChange(Date.now(), () => undefined, { interruptedTypes: types });
    }
    return true;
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

  private async acquireEventSubReconcileLease(waitForOwner = true, persistent = false):
    Promise<{ leaseId: string; release: () => Promise<void> } | null> {
    while (true) {
      const owner = this.eventSubReconcileOwner;
      const persisted = this.readEventSubLeaseRecord("eventsub_reconcile_lease");
      if (owner) {
        if (owner.expiresAt <= Date.now()) {
          await this.expireEventSubReconcileLease(owner.leaseId);
          continue;
        }
        if (!waitForOwner) return null;
        await owner.released;
        continue;
      }
      if (persisted) {
        if (persisted.expiresAt <= Date.now()) {
          await this.expireEventSubReconcileLease(persisted.leaseId);
          continue;
        }
        if (!waitForOwner) return null;
        await new Promise<void>((resolve) => setTimeout(resolve, persisted.expiresAt - Date.now()));
        continue;
      }
      break;
    }
    const leaseId = crypto.randomUUID();
    const expiresAt = Date.now() + EVENTSUB_RECONCILE_LEASE_TTL_MS;
    let resolve!: () => void;
    const released = new Promise<void>((done) => { resolve = done; });
    this.eventSubReconcileOwner = { leaseId, generation: null, expiresAt, persistent, released, resolve };
    if (persistent) this.writeKv("eventsub_reconcile_lease", JSON.stringify({ leaseId, generation: null, expiresAt }));
    return { leaseId, release: () => this.endEventSubReconcile(leaseId, true) };
  }

  async beginEventSubReconcile(waitForLease = true): Promise<{ generation: number; state: SubscriptionState; leaseId: string } | null> {
    const lease = await this.acquireEventSubReconcileLease(waitForLease, true);
    if (!lease || !this.isActivated() || this.isSuspended()) {
      await lease?.release();
      return null;
    }
    const generation = readGeneration(this.readKv("eventsub_reconcile_generation")) + 1;
    this.writeKv("eventsub_reconcile_generation", String(generation));
    if (this.eventSubReconcileOwner?.leaseId === lease.leaseId) this.eventSubReconcileOwner.generation = generation;
    this.writeKv("eventsub_reconcile_lease", JSON.stringify({ leaseId: lease.leaseId, generation,
      expiresAt: this.eventSubReconcileOwner?.expiresAt ?? Date.now() }));
    this.writeKv("eventsub_reconcile_recovery", JSON.stringify({ leaseId: lease.leaseId, generation,
      expiresAt: this.eventSubReconcileOwner?.expiresAt ?? Date.now() }));
    await this.nextWake();
    return { generation, state: this.getEventSubState(), leaseId: lease.leaseId };
  }

  private async expireEventSubReconcileLease(leaseId: string): Promise<void> {
    const lease = this.readEventSubLeaseRecord("eventsub_reconcile_lease");
    const recovery = this.readEventSubLeaseRecord("eventsub_reconcile_recovery");
    const owner = this.eventSubReconcileOwner;
    const ownerMatches = owner?.leaseId === leaseId && owner.expiresAt <= Date.now();
    const leaseMatches = lease?.leaseId === leaseId && lease.expiresAt <= Date.now();
    const recoveryMatches = recovery?.leaseId === leaseId && recovery.expiresAt <= Date.now();
    if (!ownerMatches && !leaseMatches && !recoveryMatches) return;
    const currentRetryGeneration = readGeneration(this.readKv("eventsub_retry_generation"));
    const retryGeneration = currentRetryGeneration + 1;
    const reconcileGeneration = readGeneration(this.readKv("eventsub_reconcile_generation")) + 1;
    this.writeKv("eventsub_retry_generation", String(retryGeneration));
    this.writeKv("eventsub_reconcile_generation", String(reconcileGeneration));
    if (lease?.leaseId === leaseId) this.writeKv("eventsub_reconcile_lease", "null");
    if (recovery?.leaseId === leaseId) this.writeKv("eventsub_reconcile_recovery", "null");
    const exhaustedGenerationValue = this.readKv("eventsub_retry_exhausted_generation");
    const exhaustedGeneration = readGeneration(exhaustedGenerationValue);
    const retryExhausted = exhaustedGenerationValue !== null && exhaustedGenerationValue !== "null" &&
      exhaustedGeneration > 0 && exhaustedGeneration === currentRetryGeneration;
    if (this.isActivated() && !this.isSuspended() && !retryExhausted) {
      const previousRetry = parseJson(this.readKv("eventsub_reconcile_retry"));
      const attempt = isRecord(previousRetry) && Number.isSafeInteger(previousRetry.attempt)
        ? Math.max(0, Math.min(EVENTSUB_RECONCILE_DELAYS.length, previousRetry.attempt as number)) : 0;
      const previousNextAt = isRecord(previousRetry) && Number.isSafeInteger(previousRetry.nextAt)
        ? previousRetry.nextAt as number : Date.now();
      const nextAt = Math.max(Date.now(), previousNextAt);
      const reason = isRecord(previousRetry) && typeof previousRetry.reason === "string" && nextAt > Date.now()
        ? previousRetry.reason : "lease_expired";
      this.writeKv("eventsub_reconcile_retry", JSON.stringify({ attempt, nextAt, reason,
        generation: retryGeneration }));
      this.setEventSubSyncStatus({ status: "retrying", updatedAt: Date.now() });
    }
    if (owner?.leaseId === leaseId) {
      this.eventSubReconcileOwner = null;
      owner.resolve();
    }
    await this.nextWake();
  }

  async endEventSubReconcile(leaseId: string, completed = false): Promise<void> {
    const owner = this.eventSubReconcileOwner;
    const lease = this.readEventSubLeaseRecord("eventsub_reconcile_lease");
    const recovery = this.readEventSubLeaseRecord("eventsub_reconcile_recovery");
    if (completed) {
      if (lease?.leaseId === leaseId) this.writeKv("eventsub_reconcile_lease", "null");
      if (recovery?.leaseId === leaseId) this.writeKv("eventsub_reconcile_recovery", "null");
      const retry = parseJson(this.readKv("eventsub_reconcile_retry"));
      const previousExpiry = lease?.leaseId === leaseId ? lease.expiresAt : owner?.expiresAt;
      if (isRecord(retry) && retry.nextAt === previousExpiry &&
          retry.generation === readGeneration(this.readKv("eventsub_retry_generation"))) {
        retry.nextAt = Date.now();
        this.writeKv("eventsub_reconcile_retry", JSON.stringify(retry));
      }
    } else if (lease?.leaseId === leaseId && recovery?.leaseId === leaseId) {
      const expiresAt = Date.now() + EVENTSUB_RECONCILE_LEASE_TTL_MS;
      const generation = owner?.leaseId === leaseId ? owner.generation : lease.generation;
      this.writeKv("eventsub_reconcile_lease", JSON.stringify({ leaseId, generation, expiresAt }));
      this.writeKv("eventsub_reconcile_recovery", JSON.stringify({ leaseId, generation, expiresAt }));
    }
    if (owner?.leaseId === leaseId) {
      this.eventSubReconcileOwner = null;
      owner.resolve();
    }
    await this.nextWake();
  }

  isEventSubReconcileCurrent(generation: number): boolean {
    const owner = this.eventSubReconcileOwner;
    const lease = this.readEventSubLeaseRecord("eventsub_reconcile_lease");
    const recovery = this.readEventSubLeaseRecord("eventsub_reconcile_recovery");
    return Number.isSafeInteger(generation) && generation > 0 && this.isActivated() && !this.isSuspended() &&
      owner?.persistent === true && owner.generation === generation && owner.expiresAt - Date.now() > EVENTSUB_LEASE_DRAIN_MS &&
      lease?.leaseId === owner.leaseId && lease.generation === generation &&
      recovery?.leaseId === owner.leaseId && recovery.generation === generation &&
      readGeneration(this.readKv("eventsub_reconcile_generation")) === generation;
  }

  private readEventSubLeaseRecord(key: string): EventSubLeaseRecord | null {
    const parsed = parseJson(this.readKv(key));
    if (!isRecord(parsed) || typeof parsed.leaseId !== "string" || !parsed.leaseId ||
        (parsed.generation !== null && !Number.isSafeInteger(parsed.generation)) ||
        !Number.isSafeInteger(parsed.expiresAt)) return null;
    return { leaseId: parsed.leaseId, generation: parsed.generation as number | null,
      expiresAt: parsed.expiresAt as number };
  }

  persistEventSubState(generation: number, state: SubscriptionState): boolean {
    if (!this.isEventSubReconcileCurrent(generation)) return false;
    this.applySubscriptionCoverageChange(Date.now(), () => this.writeEventSubState(state));
    return true;
  }

  async resolvePendingChatCreateIntent(generation: number): Promise<boolean> {
    const isCurrent = () => this.isEventSubReconcileCurrent(generation);
    if (!isCurrent()) return false;
    const resolved = await this.resolvePendingChatCreateIntentWith(isCurrent);
    return resolved && isCurrent();
  }

  persistPendingChatCreateIntent(generation: number, value: EventSubCreateIntent): boolean {
    if (value.type !== "channel.chat.message" || !this.isEventSubReconcileCurrent(generation) ||
        !isRecord(value.condition) || Object.values(value.condition).some((field) => typeof field !== "string") ||
        typeof value.version !== "string" || !value.version || typeof value.callback !== "string" ||
        !Array.isArray(value.baselineIds) || !value.baselineIds.every((id) => typeof id === "string") ||
        !/^[0-9a-f]{64}$/u.test(value.secretVersion)) return false;
    this.writeKv("eventsub_pending_chat_create", JSON.stringify({ ...value, generation }));
    return true;
  }

  clearPendingChatCreateIntent(generation: number, expected: EventSubCreateIntent,
    definitiveRejection = false): boolean {
    if (expected.type !== "channel.chat.message") return false;
    const current = parseJson(this.readKv("eventsub_pending_chat_create"));
    if (!isPendingChatCreateIntent(current) || current.generation !== generation ||
        !pendingChatCreateIntentMatches(current, expected)) return false;
    if (!definitiveRejection && !this.isEventSubReconcileCurrent(generation)) return false;
    this.writeKv("eventsub_pending_chat_create", "null");
    return true;
  }

  private async resolvePendingChatCreateIntentWith(isCurrent: () => Promise<boolean> | boolean,
    suppliedToken?: string, fetcher: typeof fetch = this.fetcher): Promise<boolean> {
    const value = this.readKv("eventsub_pending_chat_create");
    if (!value || value === "null") return true;
    const intent = parseJson(value);
    if (!isPendingChatCreateIntent(intent)) throw new Error("invalid_pending_chat_create_intent");
    if (!this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    const token = suppliedToken ?? await this.getAppAccessToken(fetcher);
    const subscriptions = await listEventSubSubscriptions(token, this.env.TWITCH_CLIENT_ID, fetcher);
    if (!await isCurrent()) return false;
    const baselineIds = new Set(intent.baselineIds);
    const discovered = subscriptions.filter((subscription) => !baselineIds.has(subscription.id) &&
      subscriptionMatches(subscription, intent.type, intent.version, intent.condition, intent.callback));
    if (discovered.length > 0) {
      const current = this.getEventSubState();
      const observed = new Set(current.observedIds ?? []);
      for (const subscription of discovered) {
        if (!current.ids.includes(subscription.id)) observed.add(subscription.id);
      }
      this.writeEventSubState({ ids: current.ids, observedIds: [...observed],
        secretVersions: current.secretVersions });
    }
    this.writeKv("eventsub_pending_chat_create", "null");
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
    const knownIds = new Set([...ids, ...observedIds]);
    const knownTypes = new Set(EVENTSUB_DEFINITIONS.map((definition) => definition.type));
    const enabledTypesById = isRecord(state.enabledTypesById)
      ? Object.fromEntries(Object.entries(state.enabledTypesById).filter(([id, type]) =>
        knownIds.has(id) && typeof type === "string" && knownTypes.has(type)))
      : {};
    this.writeKv("eventsub_state", JSON.stringify({
      ids,
      ...(observedIds.length > 0 ? { observedIds } : {}),
      ...(Object.keys(secretVersions).length > 0 ? { secretVersions } : {}),
      ...(Object.keys(enabledTypesById).length > 0 ? { enabledTypesById } : {})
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
    this.applySubscriptionCoverageChange(Date.now(), () => {
      this.setEventSubState({
        ids: current.ids.filter((id) => id !== subscriptionId),
        observedIds: (current.observedIds ?? []).filter((id) => id !== subscriptionId),
        secretVersions: Object.fromEntries(Object.entries(current.secretVersions ?? {}).filter(([id]) =>
          id !== subscriptionId)),
        enabledTypesById: Object.fromEntries(Object.entries(current.enabledTypesById ?? {})
          .filter(([id]) => id !== subscriptionId))
      });
      this.writeKv("eventsub_revocation", JSON.stringify({ type, version, condition, status, at: Date.now() }));
    }, { interruptedTypes: [type] });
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
    const topfiConfiguration = await this.readTopfiConfiguration();
    const secret = topfiConfiguration?.secret ?? null;
    const config = parseJson(this.readKv("topfi"));
    const storedLast = parseJson(this.readKv("topfi_last"));
    const storedWarning = parseJson(this.readKv("topfi_warning"));
    const storedCheck = parseJson(this.readKv("topfi_check_requested"));
    const checking = isRecord(storedCheck) && Number.isSafeInteger(storedCheck.requestedAt);
    const last = topfiConfiguration && isRecord(storedLast) &&
      storedLast.config_version === topfiConfiguration.version && Number.isSafeInteger(storedLast.at) &&
      typeof storedLast.ready === "boolean" && typeof storedLast.busy === "boolean" &&
      isRecord(storedLast.budget) && typeof storedLast.budget.available === "boolean"
      ? { at: storedLast.at as number, ready: storedLast.ready,
        reason: normalizeTopfiStatusReason(storedLast.reason), busy: storedLast.busy,
        budget: { available: storedLast.budget.available } } : null;
    const warning = isRecord(storedWarning) && Number.isSafeInteger(storedWarning.at) &&
      typeof storedWarning.reason === "string"
      ? { at: storedWarning.at as number, reason: storedWarning.reason } : null;
    const enabled = isRecord(config) && config.enabled === true && secret !== null;
    if (!secret) return { status: 503, body: { configured: false, enabled, checking, error: "topfi_not_configured", last, warning } };
    return { status: 200, body: { configured: true, enabled, checking, ready: last?.ready ?? false,
      reason: last?.reason ?? null, busy: last?.busy ?? false,
      budget: last?.budget ?? { available: false }, last, warning } };
  }

  async requestTopfiCheck(): Promise<{ ok: boolean; requestedAt?: number; error?: string }> {
    if (!await this.readTopfiSecret()) return { ok: false, error: "topfi_not_configured" };
    const now = Date.now();
    if (this.isSuspended()) return { ok: false, error: "channel_suspended" };
    if (!this.claimTopfiStatusSlot(now)) return { ok: false, error: "rate_limited" };
    this.writeKv("topfi_check_requested", JSON.stringify({ requestedAt: now }));
    await this.nextWake(now);
    return { ok: true, requestedAt: now };
  }

  async topfiJob(eventId: string): Promise<{ ok: boolean; event?: Record<string, unknown>; error?: string }> {
    if (typeof eventId !== "string" || eventId.length > 128) return { ok: false, error: "event_not_found" };
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE topfi_id = ?", eventId).toArray()[0];
    if (!row) return { ok: false, error: "event_not_found" };
    const plan = parseJson(row.plan);
    const topfi = isRecord(plan) && isRecord(plan.topfi) ? plan.topfi : {};
    const render = parseJson(row.render);
    return { ok: true, event: { event_id: eventId, status: row.status, phase: row.phase,
      job_id: typeof topfi.job_id === "string" ? topfi.job_id : null,
      latest_end_at: Number.isSafeInteger(topfi.latest_end_at) ? topfi.latest_end_at : null,
      topfi: isRecord(render) && isRecord(render.topfi) ? render.topfi : null } };
  }

  async queueTopfiTest(runFx: boolean): Promise<{ ok: boolean; eventId?: string; error?: string }> {
    if (typeof runFx !== "boolean") return { ok: false, error: "invalid_topfi_test" };
    const secret = await this.readTopfiSecret();
    if (!secret) return { ok: false, error: "topfi_not_configured" };
    const config = parseJson(this.readKv("topfi"));
    if (!isRecord(config) || config.enabled !== true) return { ok: false, error: "topfi_disabled" };
    const alert = this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM alert ORDER BY id LIMIT 1").toArray()[0];
    if (!alert) return { ok: false, error: "alert_not_found" };
    const channelId = this.readKv("channel_id");
    if (!channelId) return { ok: false, error: "channel_not_active" };
    const now = Date.now();
    const messageId = `topfi-test-${crypto.randomUUID()}`;
    const eventId = await topfiEventId(messageId);
    const actorId = BigInt(`0x${crypto.randomUUID().replaceAll("-", "")}`).toString().slice(0, 20);
    const latestSecret = await this.readTopfiSecret();
    const latestConfig = parseJson(this.readKv("topfi"));
    if (!latestSecret || latestSecret.apiUrl !== secret.apiUrl) return { ok: false, error: "topfi_not_configured" };
    if (!isRecord(latestConfig) || latestConfig.enabled !== true) return { ok: false, error: "topfi_disabled" };
    const latestAlert = this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM alert ORDER BY id LIMIT 1").toArray()[0];
    const latestChannelId = this.readKv("channel_id");
    if (!latestAlert) return { ok: false, error: "alert_not_found" };
    if (!latestChannelId || latestChannelId !== channelId) return { ok: false, error: "channel_not_active" };
    if (this.isSuspended()) return { ok: false, error: "channel_suspended" };
    const event = fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId });
    const action = { type: "topfi", fallback_alert_id: latestAlert.id, after_busy: "fallback", source: "always",
      state: "pending", i: 0 };
    const plan = { rule_id: null, choice_index: null, ctx: {}, actions: [action], text_override: null,
      topfi: { job_id: null, latest_end_at: null, last_reason: null },
      opts: { isTest: true, runFx } };
    const trace = { v: 1, checked_at: now, blocked: false, rules: [], reason: "topfi_test" };
    this.ctx.storage.transactionSync(() => {
      const seq = this.nextArrivalSequence();
      this.ctx.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, topfi_id, user_id, user_login, user_name,
          received_at, occurred_at, status, phase, rule_id, choice_index, blocked, is_test, opts, priority,
          fx_pending, payload, plan, render, trace, history)
         VALUES (?, ?, 'channel.subscribe', '1', ?, ?, 'fixture_viewer', 'Fixture Viewer', ?, ?, 'queued', NULL,
          NULL, NULL, 0, 1, ?, 0, 0, ?, ?, NULL, ?, ?)` ,
        seq, messageId, eventId, actorId, now, now, JSON.stringify({ isTest: true, runFx }), JSON.stringify(event),
        JSON.stringify(plan), JSON.stringify(trace), JSON.stringify([{ status: "queued", phase: null, at: now }])
      );
      this.enforceQueueLimit(seq, 0, now);
    });
    await this.nextWake(now);
    return { ok: true, eventId };
  }

  async actionStatus(): Promise<{ configured: Record<string, boolean>; unconfigured: string[];
    last_greet: { at: number; kind: string; reason: string | null } | null; greet_failure_reason: string | null;
    live_since: number | null; overlay_socket: { connected: boolean; count: number }; queue_size: number;
    last_alert: { at: number; type: string } | null }> {
    const channelId = this.readKv("channel_id");
    const user = channelId ? await this.readUserToken(channelId) : null;
    const chatScopes = user?.scopes ?? [];
    const configured = {
      claude: Boolean(this.env.CF_ACCOUNT_ID && this.env.AI_GATEWAY_ID && this.env.AI_GATEWAY_TOKEN &&
        this.env.ANTHROPIC_API_KEY),
      google_tts: Boolean(this.env.GOOGLE_TTS_API_KEY || this.env.GOOGLE_SA_KEY_B64),
      chat_reply: Boolean(this.env.TWITCH_CLIENT_ID && user && chatScopes.includes("user:write:chat") &&
        chatScopes.includes("user:bot")),
      webhook_encryption: Boolean(parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS).length > 0)
    };
    const storedGreet = parseJson(this.readKv("last_greet"));
    const lastGreet = isRecord(storedGreet) && Number.isSafeInteger(storedGreet.at) &&
      typeof storedGreet.kind === "string" &&
      (storedGreet.reason === null || typeof storedGreet.reason === "string")
      ? { at: storedGreet.at as number, kind: storedGreet.kind, reason: storedGreet.reason as string | null }
      : null;
    const channelState = parseJson(this.readKv("channel_state"));
    const liveSince = isRecord(channelState) && channelState.live === true
      ? this.ctx.storage.sql.exec<{ started_at: number }>(
        "SELECT started_at FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
      ).toArray()[0]?.started_at ?? null
      : null;
    const overlaySocketCount = this.getWebSockets("overlay").length;
    const queueSize = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM event WHERE status = 'queued'"
    ).one().n;
    const recentEvents = this.ctx.storage.sql.exec<{ event_type: string; received_at: number; plan: string | null; render: string | null }>(
      `SELECT event_type, received_at, plan, render FROM event
       WHERE is_test = 0 AND event_type NOT IN ('stream.online', 'stream.offline')
         AND status IN ('queued', 'playing', 'done', 'failed', 'delegating', 'delegated')
       ORDER BY received_at DESC, seq DESC`
    ).toArray();
    const latestAlert = recentEvents.find((candidate) => {
      const plan = parseJson(candidate.plan);
      const actions = isRecord(plan) && Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
      const hasAlertAction = actions.some((action) =>
        action.type === "alert" && Number.isSafeInteger(action.alert_id) && (action.alert_id as number) > 0 ||
        action.type === "topfi" && Number.isSafeInteger(action.fallback_alert_id) &&
          (action.fallback_alert_id as number) > 0);
      const render = parseJson(candidate.render);
      return hasAlertAction || isRecord(render) && isRecord(render.scene);
    }) ?? null;
    return {
      configured,
      unconfigured: Object.entries(configured).filter(([, ready]) => !ready).map(([key]) => key),
      last_greet: lastGreet,
      greet_failure_reason: lastGreet?.reason ?? null,
      live_since: liveSince,
      overlay_socket: { connected: overlaySocketCount > 0, count: overlaySocketCount },
      queue_size: queueSize,
      last_alert: latestAlert ? { at: latestAlert.received_at, type: latestAlert.event_type } : null
    };
  }

  async listWebhookTargets(): Promise<Array<{ target_id: string; name: string; host: string }>> {
    return this.readWebhookTargetRows().map(({ id, name, host }) => ({ target_id: id, name, host }));
  }

  async addWebhookTarget(name: string, rawUrl: string): Promise<{ ok: boolean; targetId?: string; error?: string }> {
    if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 80 ||
        !validateDiscordWebhookUrl(rawUrl)) return { ok: false, error: "invalid_webhook_target" };
    const channelId = this.readKv("channel_id");
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)[0];
    if (!channelId || !key) return { ok: false, error: "token_encryption_not_configured" };
    const id = crypto.randomUUID().replace(/-/gu, "");
    const host = new URL(rawUrl).hostname;
    let result: { ok: boolean; targetId?: string; error?: string } = { ok: false, error: "webhook_target_limit" };
    try {
      const envelope = await encryptAesGcm(key.bytes, rawUrl, `${channelId}|webhook|${id}`);
      this.ctx.storage.transactionSync(() => {
        const current = this.readWebhookTargetRows();
        if (current.length >= 20) return;
        current.push({ id, name: name.trim(), host, kid: key.kid, ...envelope });
        this.writeKv("webhook_targets", JSON.stringify(current));
        result = { ok: true, targetId: id };
      });
    } catch { return { ok: false, error: "webhook_target_unavailable" }; }
    return result;
  }

  deleteWebhookTarget(id: string): { ok: boolean; error?: string } {
    const targets = this.readWebhookTargetRows();
    if (!targets.some((target) => target.id === id)) return { ok: false, error: "webhook_target_not_found" };
    if (this.webhookTargetIsReferenced(id)) return { ok: false, error: "webhook_target_in_use" };
    this.writeKv("webhook_targets", JSON.stringify(targets.filter((target) => target.id !== id)));
    return { ok: true };
  }

  async listCounters(): Promise<Array<{ name: string; label: string; value: number; goal: number | null }>> {
    return this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter ORDER BY name"
    ).toArray();
  }

  async createCounter(label: string): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    const cleanedLabel = typeof label === "string" ? label.trim() : "";
    if (cleanedLabel.length < 1 || cleanedLabel.length > 50) return { ok: false, error: "invalid_counter" };
    const base = slugCounterLabel(cleanedLabel);
    let name = "";
    let labelTaken = false;
    this.ctx.storage.transactionSync(() => {
      if (this.counterLabelIsTaken(cleanedLabel)) {
        labelTaken = true;
        return;
      }
      for (let suffix = 1; name.length === 0; suffix += 1) {
        const tail = suffix === 1 ? "" : `-${String(suffix)}`;
        if (tail.length >= 32) return;
        const candidate = `${base.slice(0, 32 - tail.length)}${tail}`;
        const exists = this.ctx.storage.sql.exec<{ name: string }>(
          "SELECT name FROM counter WHERE name = ?", candidate
        ).toArray()[0];
        if (exists || this.counterNameIsReserved(candidate)) continue;
        name = candidate;
        this.ctx.storage.sql.exec(
          "INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, NULL, ?)",
          name, cleanedLabel, Date.now()
        );
        break;
      }
    });
    if (labelTaken) return { ok: false, error: "counter_label_taken" };
    if (!name) return { ok: false, error: "counter_limit" };
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  async updateCounter(name: string, input: { label?: string; goal?: number | null }): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    if (!isCounterName(name) || (input.label !== undefined &&
        (typeof input.label !== "string" || input.label.trim().length < 1 || input.label.length > 50)) ||
        (input.goal !== undefined && input.goal !== null &&
          (!Number.isSafeInteger(input.goal) || input.goal < 1 || input.goal > 1_000_000_000))) {
      return { ok: false, error: "invalid_counter" };
    }
    const label = input.label?.trim();
    let labelTaken = false;
    let nameReserved = false;
    this.ctx.storage.transactionSync(() => {
      const current = this.readCounter(name);
      if (!current && this.counterNameIsReserved(name)) {
        nameReserved = true;
        return;
      }
      const nextLabel = label ?? current?.label ?? name;
      if ((!current || label !== undefined) && this.counterLabelIsTaken(nextLabel, name)) {
        labelTaken = true;
        return;
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, ?, ?)
         ON CONFLICT(name) DO UPDATE SET label = COALESCE(?, counter.label),
           goal = CASE WHEN ? = 1 THEN ? ELSE counter.goal END, updated_at = excluded.updated_at`,
        name, nextLabel, input.goal ?? null, Date.now(),
        label ?? null, input.goal !== undefined ? 1 : 0, input.goal ?? null
      );
    });
    if (labelTaken) return { ok: false, error: "counter_label_taken" };
    if (nameReserved) return { ok: false, error: "counter_not_found" };
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  async patchCounter(name: string, input: { label?: string; goal?: number | null }): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    if (!this.readCounter(name)) return { ok: false, error: "counter_not_found" };
    return this.updateCounter(name, input);
  }

  resetCounter(name: string): { ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null };
    error?: string } {
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    if (!this.readCounter(name)) return { ok: false, error: "counter_not_found" };
    this.ctx.storage.sql.exec("UPDATE counter SET value = 0, updated_at = ? WHERE name = ?", Date.now(), name);
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  deleteCounter(name: string): { ok: boolean; error?: string; rules?: string[] } {
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    let error: string | undefined;
    let rules: string[] = [];
    this.ctx.storage.transactionSync(() => {
      if (!this.readCounter(name)) {
        error = "counter_not_found";
        return;
      }
      rules = this.counterRules(name);
      if (rules.length > 0 || this.pendingEventReferencesCounter(name)) {
        error = "counter_in_use";
        return;
      }
      this.reserveCounterName(name);
      this.ctx.storage.sql.exec("DELETE FROM counter WHERE name = ?", name);
    });
    if (error) return { ok: false, error, ...(error === "counter_in_use" ? { rules } : {}) };
    this.broadcastCounterRemoved(name);
    return { ok: true };
  }

  async ingest(
    type: unknown,
    version: unknown,
    messageId: unknown,
    firstDeliveryTs: unknown,
    event: unknown,
    opts: unknown = {}
  ): Promise<"invalid_input" | "force_choice_range" | "force_rule_mismatch" | "suspended" | "duplicate" | "accepted" | "silent" | "unsubscribed"> {
    if (type === "channel.subscription.end" || type === "channel.chat.notification") {
      return this.ingestSubSignal(type, version, messageId, firstDeliveryTs, event, opts);
    }
    if (!isEventType(type) || version !== EVENT_VERSIONS[type] || typeof messageId !== "string" ||
        messageId.length === 0 || messageId.length > 256 || !Number.isSafeInteger(firstDeliveryTs) ||
        (firstDeliveryTs as number) <= 0 || !isRecord(event) || !isRecord(opts)) return "invalid_input";
    if ((opts.isTest !== undefined && typeof opts.isTest !== "boolean") ||
        (opts.runFx !== undefined && typeof opts.runFx !== "boolean") ||
        (opts.forceChoice !== undefined && (!Number.isInteger(opts.forceChoice) || (opts.forceChoice as number) < 0)) ||
        (opts.forceRuleId !== undefined && (!Number.isInteger(opts.forceRuleId) || (opts.forceRuleId as number) <= 0)) ||
      (opts.fields !== undefined && !isRecord(opts.fields)) ||
      (opts.eventSub !== undefined && (!isRecord(opts.eventSub) || typeof opts.eventSub.subscriptionId !== "string" ||
        !isRecord(opts.eventSub.condition))) ||
      Object.keys(opts).some((key) => !["isTest", "forceChoice", "forceRuleId", "runFx", "eventSub", "fields"].includes(key))) {
      return "invalid_input";
    }
    if (this.isSuspended()) return "suspended";
    if (typeof opts.forceRuleId === "number") {
      const forced = this.ctx.storage.sql.exec<{ event_type: string }>(
        "SELECT event_type FROM rule WHERE id = ?", opts.forceRuleId
      ).toArray()[0];
      if (!forced || forced.event_type !== ruleEventTypeFor(type)) return "force_rule_mismatch";
    }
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
    const subscriptionBaselineGeneration = !isTest &&
      (type === "channel.subscribe" || type === "channel.subscription.message")
      ? this.subSnapshotGeneration() : undefined;
    const isStreamStatus = type === "stream.online" || type === "stream.offline";
    if (!isTest && this.ctx.storage.sql.exec<{ message_id: string }>(
      "SELECT message_id FROM seen_id WHERE message_id = ?", messageId
    ).toArray().length > 0) return "duplicate";
    const inputOptions = {
      isTest,
      runFx: opts.runFx === true,
      ...(typeof opts.forceChoice === "number" ? { forceChoice: opts.forceChoice } : {}),
      ...(typeof opts.forceRuleId === "number" ? { forceRuleId: opts.forceRuleId } : {}),
      ...(isRecord(opts.fields) ? { fields: opts.fields } : {})
    };
    const actor = getEventActor(event, type);
    let eventForParse = event;
    let consumedSubNotice: { userId: string; tierKey: string; receivedAt: number;
      exactTierReceivedAt?: number } | null = null;
    let subscribeNotice: SubscriptionNotice | null = null;
    if (type === "channel.subscribe") {
      eventForParse = { ...event };
      delete eventForParse.alertwerk_sub;
      if (isTest) {
        const testStamp = subscriptionUpgradeTestStamp(isRecord(inputOptions.fields) ? inputOptions.fields : {});
        eventForParse = { ...eventForParse, alertwerk_sub: testStamp };
      } else if (!isTest && event.is_gift === false && actor.id && isTwitchId(actor.id)) {
        const snapshot = this.readSubSnapshot();
        const prev = this.subscriptionComparisonBaseline(actor.id, firstDeliveryTs as number, now,
          subscriptionBaselineGeneration!);
        let subStamp = detectSubUpgrade(prev, String(event.tier), Number.isSafeInteger(snapshot.done_at));
      const storedNotice = this.ctx.storage.sql.exec<{ kind: "sub" | "prime" | "gift"; is_prime: number;
          duration_months: number | null; tier: SubscriptionTier | null; tier_key: string; received_at: number }>(
          `SELECT kind, is_prime, duration_months, tier, tier_key, received_at FROM sub_notice
           WHERE user_id = ? AND tier_key IN (?, 'gift') AND received_at > ? AND received_at <= ?
           ORDER BY CASE WHEN kind IN ('prime','gift') THEN 0 ELSE 1 END,
             CASE WHEN tier_key = ? THEN 0 ELSE 1 END, received_at DESC LIMIT 1`,
          actor.id, String(event.tier), now - SUB_NOTICE_TTL_MS, now, String(event.tier)
        ).toArray()[0];
        let mergedExactTierNotice: { received_at: number; duration_months: number } | null = null;
        if (storedNotice?.tier_key === "gift" && storedNotice.kind === "gift") {
          const exactTierNotice = this.ctx.storage.sql.exec<{ received_at: number; duration_months: number | null }>(
            `SELECT received_at, duration_months FROM sub_notice
             WHERE user_id = ? AND tier_key = ? AND kind = 'sub' AND received_at > ? AND received_at <= ?
             ORDER BY received_at DESC LIMIT 1`,
            actor.id, String(event.tier), now - SUB_NOTICE_TTL_MS, now
          ).toArray()[0];
          if (exactTierNotice && Number.isSafeInteger(exactTierNotice.duration_months) &&
              (exactTierNotice.duration_months as number) > 0) {
            mergedExactTierNotice = { received_at: exactTierNotice.received_at,
              duration_months: exactTierNotice.duration_months as number };
          }
        }
        if (storedNotice && storedNotice.received_at > now - SUB_NOTICE_TTL_MS &&
            subscriptionNoticeMatchesTier(storedNotice, event.tier)) {
          subscribeNotice = { kind: storedNotice.kind, is_prime: storedNotice.is_prime === 1,
            duration_months: mergedExactTierNotice?.duration_months ?? storedNotice.duration_months,
            tier: storedNotice.tier };
          consumedSubNotice = { userId: actor.id, tierKey: storedNotice.tier_key,
            receivedAt: storedNotice.received_at,
            ...(mergedExactTierNotice ? { exactTierReceivedAt: mergedExactTierNotice.received_at } : {}) };
          subStamp = applySubNotice(subStamp, subscribeNotice);
        }
        eventForParse = { ...eventForParse, alertwerk_sub: subStamp };
      }
    }
    if (!isTest && type === "channel.chat.message" && !this.hasEnabledChatRule()) return "silent";
    if (!isTest && type === "channel.chat.message" && this.rememberChatDelivery(messageId, now)) return "duplicate";
    const parsedResult = parseEvent(type, version, eventForParse);
    if (!parsedResult.ok) {
      if (!isTest && type === "channel.chat.message" && !this.consumeChatActionCapacity(now)) return "silent";
      this.recordMalformedEvent(type, version, messageId, firstDeliveryTs as number, eventForParse, parsedResult.field,
        isTest, inputOptions, actor);
      await this.nextWake(now);
      return "invalid_input";
    }
    const parsedEvent = parsedResult.event;
    const candidateTopfiId = await topfiEventId(messageId);
    const blocked = !isStreamStatus && this.isBlockedActor(actor);
    if (!isTest && type === "channel.chat.message" &&
        (blocked || this.chatSpamGuard(event, actor, now))) return "silent";
    if (!isTest && type === "channel.follow") await this.completeFollowWave(now);
    let outcome: string = "accepted";
    let shouldTrackChat = false;
    let arrivalSeq = 0;
    let mergeSubscription: { actorId: string; messageId: string } | null = null;
    try { this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.sql.exec<{ message_id: string }>(
        "SELECT message_id FROM seen_id WHERE message_id = ?", messageId
      ).toArray().length > 0) {
        outcome = "duplicate";
        return;
      }
      if (type !== "channel.chat.message") arrivalSeq = this.nextArrivalSequence();
      if (!isTest && isStreamStatus) this.recordStreamStatus(type, event, now, firstDeliveryTs as number);
      const followReason = !isTest && type === "channel.follow" ? this.recordFollowWave(now, actor.id) : null;
      const mergeBlocker = !isTest && (type === "channel.subscribe" || type === "channel.subscription.message")
        ? this.pendingSubscriptionMerge(actor.id, now, arrivalSeq) : null;
      const deferredEndSeq = !isTest && (type === "channel.subscribe" || type === "channel.subscription.message")
        ? this.pendingSubscriptionEndSeq(actor.id, arrivalSeq) : null;
      let deferUntilSeq = mergeBlocker?.seq ?? null;
      let deferredBySubscribe = mergeBlocker !== null || deferredEndSeq !== null;
      const systemReason = isTest || isStreamStatus || deferredBySubscribe ? null : this.systemFilter(
        type, eventForParse, actor, now, mergeBlocker?.messageId) ?? followReason;
      let recentRowId: number | null = null;
      if (!isTest && !isStreamStatus && type !== "channel.follow" && type !== "channel.chat.message" &&
          !systemReason && !deferredBySubscribe) {
        this.ctx.storage.sql.exec("INSERT INTO recent (event_type, user_id, at_ms) VALUES (?, ?, ?)",
          type, actor.id, now);
        recentRowId = this.ctx.storage.sql.exec<{ id: number }>(
          "SELECT last_insert_rowid() AS id"
        ).one().id;
      }
      let decision = isStreamStatus || systemReason ? null : this.evaluateEvent(parsedEvent, actor, blocked, now, opts);
      if (!isTest && type === "channel.subscribe" && decision &&
          ["needs", "match", "cooldown"].includes(decision.kind)) {
        const stamp = isRecord(eventForParse.alertwerk_sub) ? eventForParse.alertwerk_sub : null;
        if (stamp && stamp.duration_known !== true) {
          const snapshot = decision.kind === "needs" ? decision.snapshot
            : decision.kind === "match" ? decision.plan.ctx : decision.kind === "cooldown" ? decision.snapshot
              : this.captureContext(parsedEvent, actor, blocked, now, false, this.readRules(type));
          const beforeRuleId = decision.kind === "match" || decision.kind === "cooldown"
            ? decision.rule.id : undefined;
          if (this.subscriptionDurationRuleAppliesLocally(parsedEvent, snapshot, now, beforeRuleId)) {
            const pendingTrace = structuredClone(decision.trace);
            if (beforeRuleId !== undefined) {
              const selectedTrace = pendingTrace.rules.find((rule) => rule.id === beforeRuleId);
              if (selectedTrace) selectedTrace.outcome = "pending";
            }
            pendingTrace.reason = "pending_eval";
            decision = { kind: "needs", fields: [...new Set([...(decision.kind === "needs" ? decision.fields : []),
              "ctx.duration_months"])], snapshot, trace: pendingTrace };
          }
        }
      }
      if (deferredBySubscribe && decision && decision.kind !== "needs") {
        const snapshot = decision.kind === "match" ? decision.plan.ctx
          : decision.kind === "cooldown" ? decision.snapshot
            : this.captureContext(parsedEvent, actor, blocked, now, false, this.readRules(type));
        const pendingTrace = structuredClone(decision.trace);
        if (decision.kind === "match" || decision.kind === "cooldown") {
          const selectedRuleId = decision.rule.id;
          const selectedTrace = pendingTrace.rules.find((rule) => rule.id === selectedRuleId);
          if (selectedTrace) selectedTrace.outcome = "pending";
        }
        pendingTrace.reason = "pending_eval";
        decision = { kind: "needs", fields: [], snapshot, trace: pendingTrace };
      }
      let trace = decision?.trace ?? { v: 1 as const, checked_at: now, blocked, rules: [],
        reason: systemReason ?? (isStreamStatus ? type : blocked ? "blocked" : "no_rule") };
      if (systemReason) trace.reason = systemReason;
      let cooldownPredecessor: { seq: number; received_at: number; plan: string | null } | null = null;
      let heldCooldownPredecessor: { seq: number; received_at: number; plan: string | null } | null = null;
      const cooldownScopes = decision?.kind === "match" ? decision.cooldownWrite?.key ? [decision.cooldownWrite.key] : []
        : decision?.kind === "cooldown" ? [decision.scopeKey]
          : decision?.kind === "needs" ? this.pendingDecisionCooldownScopes(decision, parsedEvent, actor, now) : [];
      for (const cooldownScope of cooldownScopes) {
        const predecessor = this.earlierPendingCooldownEvent(type, cooldownScope);
        if (predecessor && (!cooldownPredecessor || predecessor.seq < cooldownPredecessor.seq)) {
          cooldownPredecessor = predecessor;
        }
        const heldPredecessor = this.latestPendingCooldownHoldEvent(type, cooldownScope);
        if (heldPredecessor && (!heldCooldownPredecessor || heldPredecessor.seq > heldCooldownPredecessor.seq)) {
          heldCooldownPredecessor = heldPredecessor;
        }
      }
      if (decision && (decision.kind === "match" || decision.kind === "cooldown") && cooldownPredecessor) {
        const selectedRule = decision.rule;
        const pendingTrace = structuredClone(decision.trace);
        const selectedTrace = pendingTrace.rules.find((rule) => rule.id === selectedRule.id);
        if (selectedTrace) selectedTrace.outcome = "pending";
        pendingTrace.reason = "pending_eval";
        trace = pendingTrace;
        decision = { kind: "needs", fields: selectedRule.conditions.all
          .filter((condition) => fieldsForEvent(type).some((field) => field.field === condition.field &&
            field.source === "remote"))
          .map((condition) => condition.field), snapshot: decision.kind === "match"
            ? decision.plan.ctx : decision.snapshot, trace: pendingTrace };
      }
      if (!deferredBySubscribe && heldCooldownPredecessor) {
        deferUntilSeq = heldCooldownPredecessor.seq;
        deferredBySubscribe = true;
      }
      const deferredNoticeBarrier = !isTest && deferredBySubscribe && type === "channel.subscribe" && actor.id
        ? this.pendingSubFamilyBarrier(actor.id, true, arrivalSeq) : null;
      const subscribeNoticeHoldRequired = !isTest && type === "channel.subscribe" && decision?.kind === "needs" &&
        this.subscriptionNoticeHoldRequired(parsedEvent, eventForParse.alertwerk_sub, decision.snapshot, now);
      const subscribeNoticeHold = !deferredBySubscribe && subscribeNoticeHoldRequired;
      if ((deferredBySubscribe || subscribeNoticeHold) && recentRowId !== null) {
        this.ctx.storage.sql.exec("DELETE FROM recent WHERE rowid = ?", recentRowId);
      }
      if (decision?.kind === "silent" && type === "channel.chat.message") {
        shouldTrackChat = true;
        outcome = "silent";
        return;
      }
      if (!isTest && type === "channel.chat.message" &&
          (decision?.kind === "match" || decision?.kind === "cooldown") &&
          !this.consumeChatActionCapacity(now)) {
        shouldTrackChat = true;
        outcome = "silent";
        return;
      }
      if (!isTest && type === "channel.chat.message" && decision?.kind === "needs" &&
          (this.ctx.storage.sql.exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM event WHERE status = 'pending_eval' AND event_type = 'channel.chat.message'").one().n >=
            PENDING_CHAT_EVAL_LIMIT || !this.consumePendingChatWorkCapacity(now))) {
        shouldTrackChat = true;
        outcome = "silent";
        return;
      }
      if (!isTest && type === "channel.chat.message" && !decision && !systemReason) {
        shouldTrackChat = true;
        outcome = "silent";
        return;
      }
      if (arrivalSeq === 0) arrivalSeq = this.nextArrivalSequence();
      if (!isTest && type === "channel.chat.message" && decision) shouldTrackChat = true;
      if (!isTest && !deferredBySubscribe && !subscribeNoticeHold && type === "channel.subscribe" &&
          actor.id && isTwitchId(actor.id)) {
      this.writeSubscribeState(actor.id, eventForParse, subscribeNotice, now, firstDeliveryTs as number,
        subscriptionBaselineGeneration);
        if (consumedSubNotice) this.ctx.storage.sql.exec(
          "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
          consumedSubNotice.userId, consumedSubNotice.tierKey, consumedSubNotice.receivedAt);
        if (consumedSubNotice?.exactTierReceivedAt !== undefined) this.ctx.storage.sql.exec(
          "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
          consumedSubNotice.userId, String(event.tier), consumedSubNotice.exactTierReceivedAt);
      } else if (!isTest && subscribeNoticeHold && consumedSubNotice) {
        this.ctx.storage.sql.exec("DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
          consumedSubNotice.userId, consumedSubNotice.tierKey, consumedSubNotice.receivedAt);
        if (consumedSubNotice.exactTierReceivedAt !== undefined) this.ctx.storage.sql.exec(
          "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
          consumedSubNotice.userId, String(event.tier), consumedSubNotice.exactTierReceivedAt);
      } else if (!isTest && deferredBySubscribe && type === "channel.subscribe" &&
          mergeBlocker === null && deferredEndSeq === null && consumedSubNotice) {
        this.ctx.storage.sql.exec("DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
          consumedSubNotice.userId, consumedSubNotice.tierKey, consumedSubNotice.receivedAt);
        if (consumedSubNotice.exactTierReceivedAt !== undefined) this.ctx.storage.sql.exec(
          "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
          consumedSubNotice.userId, String(event.tier), consumedSubNotice.exactTierReceivedAt);
      } else if (!isTest && !deferredBySubscribe && type === "channel.subscription.message" &&
          actor.id && isTwitchId(actor.id)) {
        this.writeSubscriptionMessageState(actor.id, event, now, firstDeliveryTs as number,
          arrivalSeq, subscriptionBaselineGeneration);
      }
      const seq = arrivalSeq;
      const nowRow = now;
      let status: EventStatus = "ignored";
      let ruleId: number | null = null;
      let choiceIndex: number | null = null;
      let priority = 0;
      let fxPending = 0;
      let plan: Record<string, unknown> | null = null;
      let render: Record<string, unknown> | null = null;
      if (isStreamStatus) {
        status = "done";
      } else if (systemReason) {
        render = { fx: [{ type: "system", reason: systemReason }] };
      } else if (!decision || decision.kind === "silent") {
        render = { fx: [{ type: "system", reason: "no_fallback" }] };
      } else if (decision.kind === "needs") {
        trace = decision.trace;
        status = "pending_eval";
        plan = { ctx: decision.snapshot, pending_fields: decision.fields };
        if (subscribeNoticeHoldRequired) plan.notice_hold_required = true;
        if (subscriptionBaselineGeneration !== undefined) {
          plan.sub_baseline_generation = subscriptionBaselineGeneration;
        }
        if (deferUntilSeq !== null) {
          this.addEventBarrier(plan, "defer_until_seq", seq, deferUntilSeq);
        }
        if (deferredEndSeq !== null) this.addEventBarrier(plan, "defer_until_end_seq", seq, deferredEndSeq);
        if (deferredBySubscribe) plan.deferred_by_subscribe = true;
        if (deferredBySubscribe && (type === "channel.subscribe" || type === "channel.subscription.message")) {
          plan.sub_family_barrier = true;
        }
        if (mergeBlocker) this.addEventBarrier(plan, "merge_blocked_seq", seq, mergeBlocker.seq);
        if (deferredNoticeBarrier && subscribeNoticeHoldRequired) {
          const noticeDeadline = deferredNoticeBarrier.wake_at > now
            ? deferredNoticeBarrier.wake_at : now + SUB_NOTICE_HOLD_MS;
          plan.notice_deadline_at = noticeDeadline;
          plan.hold_until = noticeDeadline;
        }
        if (subscribeNoticeHold) {
          const noticeDeadline = now + SUB_NOTICE_HOLD_MS;
          plan.notice_deadline_at = noticeDeadline;
          plan.hold_until = noticeDeadline;
          plan.sub_family_barrier = true;
          plan.deferred_by_subscribe = true;
          plan.self_subscribe_hold = true;
        }
        if (cooldownPredecessor) {
          const predecessorPlan = parseJson(cooldownPredecessor.plan);
          const predecessorNoticeAt = isRecord(predecessorPlan) && Number.isSafeInteger(predecessorPlan.notice_received_at)
            ? predecessorPlan.notice_received_at as number : null;
          const predecessorHoldAt = isRecord(predecessorPlan) && Number.isSafeInteger(predecessorPlan.hold_until)
            ? predecessorPlan.hold_until as number : null;
          const predecessorWake = Math.max(now, predecessorNoticeAt ?? predecessorHoldAt ?? now);
          this.addEventBarrier(plan, "cooldown_blocked_seq", seq, cooldownPredecessor.seq);
          plan.cooldown_blocked_until = predecessorWake;
        }
        if (!isTest && !deferredBySubscribe && !subscribeNoticeHold &&
            (type === "channel.subscribe" || type === "channel.subscription.message") && actor.id) {
          mergeSubscription = { actorId: actor.id, messageId };
        }
      } else if (decision.kind === "cooldown") {
        trace = decision.trace;
        status = "cooldown";
        ruleId = decision.rule.id;
        render = { fx: [{ type: "system", reason: "cooldown" }] };
      } else {
        trace = decision.trace;
        ruleId = decision.rule.id;
        choiceIndex = decision.plan.choice_index;
        priority = decision.priority;
        const actions = decision.plan.actions.map((action) => isTest && !inputOptions.runFx &&
          action.type !== "alert" && action.type !== "topfi"
          ? { ...action, state: "skipped" as const, simulated: true } : action);
        plan = { ...decision.plan, actions, tts_user_text: decision.rule.tts_user_text,
          ...(inputOptions.isTest ? { opts: inputOptions } : {}) };
        const hasAlert = actions.some((action) => action.type === "alert" || action.type === "topfi");
        if (actions.some((action) => action.type === "topfi")) {
          plan.topfi = { job_id: null, latest_end_at: null, last_reason: null };
        }
        const onlyIgnore = actions.length > 0 && actions.every((action) => action.type === "ignore");
        if (onlyIgnore) status = "ignored";
        else if (hasAlert) status = "queued";
        else status = "done";
        const hasPendingFx = actions.some((action) => action.state === "pending" && requiresFx(action));
        if (hasPendingFx) fxPending = 1;
        const skippedActions = actions.map((action, index) => ({ action, index }))
          .filter(({ action }) => action.state === "skipped")
          .map(({ action, index }) => ({ i: index, type: action.type, state: "skipped", simulated: true }));
        if (skippedActions.length > 0) render = { fx: skippedActions };
        if (decision.cooldownWrite) this.writeCooldown({
          ruleId: decision.cooldownWrite.ruleId, scopeKey: decision.cooldownWrite.key,
          untilMs: decision.cooldownWrite.untilMs
        });
        if (!isTest && !deferredBySubscribe &&
            (type === "channel.subscribe" || type === "channel.subscription.message") && actor.id &&
            actions.some((action) => action.type !== "ignore")) mergeSubscription = { actorId: actor.id, messageId };
      }
      if (!isTest && !isStreamStatus && !deferredBySubscribe && !subscribeNoticeHold &&
          (!systemReason || systemReason === "gift_recipient" || systemReason === "follow_wave")) {
        this.bumpBasicHistory(type, actor, eventForParse, now);
      }
      let persistedEvent = eventForParse;
      if (!isTest && deferredBySubscribe && type === "channel.subscribe" &&
          (mergeBlocker !== null || deferredEndSeq !== null)) {
        persistedEvent = { ...eventForParse };
        delete persistedEvent.alertwerk_sub;
        delete persistedEvent.alertwerk_sub_notice;
      } else if (deferredBySubscribe && type === "channel.subscribe" && subscribeNotice) {
        persistedEvent = { ...eventForParse, alertwerk_sub_notice: subscribeNotice };
      } else if (subscribeNoticeHold && subscribeNotice) {
        persistedEvent = { ...eventForParse, alertwerk_sub_notice: subscribeNotice };
      }
      const payload = JSON.stringify(persistedEvent);
      const savedTrace = boundDecisionTrace(trace);
      this.ctx.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, user_id, user_login, user_name,
          received_at, occurred_at, status, phase, rule_id, choice_index, blocked, is_test, opts, priority,
          fx_pending, payload, plan, render, trace, history)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        seq, messageId, type, version, actor.id, actor.login, actor.name, nowRow, firstDeliveryTs as number,
        status, null, ruleId, choiceIndex, blocked ? 1 : 0, isTest ? 1 : 0,
        isTest ? JSON.stringify(inputOptions) : null, priority, fxPending, payload,
        plan ? JSON.stringify(plan) : null, render ? JSON.stringify(render) : null, JSON.stringify(savedTrace),
        JSON.stringify([{ status, phase: null, at: now, ...(systemReason ? { reason: systemReason } : {}) }])
      );
      this.persistTopfiIdForSelectedActions(seq, plan?.actions, candidateTopfiId);
      if (this.shouldFailNextIngestAfterEventForTest) {
        this.shouldFailNextIngestAfterEventForTest = false;
        throw new Error("fixture_ingest_rollback");
      }
      this.ctx.storage.sql.exec("INSERT INTO seen_id (message_id, seen_at, arrival_seq) VALUES (?, ?, ?)",
        messageId, now, seq);
      if (status === "queued") this.enforceQueueLimit(seq, priority, now);
      const acceptedStatus = this.ctx.storage.sql.exec<{ status: string }>(
        "SELECT status FROM event WHERE seq = ?", seq
      ).toArray()[0]?.status;
      if (status === "pending_eval" && mergeSubscription) {
        this.ctx.storage.sql.exec(
          `INSERT INTO sub_merge (user_id, first_received_at, message_id) VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET first_received_at = excluded.first_received_at, message_id = excluded.message_id`,
          mergeSubscription.actorId, now, mergeSubscription.messageId
        );
      } else if (mergeSubscription && acceptedStatus && ["queued", "done"].includes(acceptedStatus)) {
        this.ctx.storage.sql.exec(
          `INSERT INTO sub_merge (user_id, first_received_at, message_id) VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET first_received_at = excluded.first_received_at, message_id = excluded.message_id`,
          mergeSubscription.actorId, now, mergeSubscription.messageId
        );
      }
    }); } catch (error) {
      if (error instanceof RangeError && error.message === "force_choice_range") return "force_choice_range";
      if (error instanceof Error && error.message === "fixture_ingest_rollback") return "invalid_input";
      throw error;
    }
    if (shouldTrackChat && !isTest) this.trackChatMessage(now, actor.id, outcome === "silent");
    if (outcome !== "duplicate" && outcome !== "silent") await this.nextWake(now);
    return outcome as "duplicate" | "accepted" | "silent";
  }

  private async ingestSubSignal(type: "channel.subscription.end" | "channel.chat.notification", version: unknown,
    messageId: unknown, firstDeliveryTs: unknown, event: unknown, opts: unknown):
    Promise<"invalid_input" | "suspended" | "duplicate" | "silent" | "unsubscribed"> {
    if (version !== "1" || typeof messageId !== "string" || messageId.length === 0 || messageId.length > 256 ||
        !Number.isSafeInteger(firstDeliveryTs) || (firstDeliveryTs as number) <= 0 || !isRecord(event) ||
        !isRecord(opts) || Object.keys(opts).some((key) => key !== "eventSub") || !isRecord(opts.eventSub) ||
        typeof opts.eventSub.subscriptionId !== "string" || !isRecord(opts.eventSub.condition)) return "invalid_input";
    if (this.isSuspended()) return "suspended";
    const channelId = this.readKv("channel_id");
    const metadata = opts.eventSub as { subscriptionId: string; condition: Record<string, unknown> };
    if (!this.isActivated() || !channelId || event.broadcaster_user_id !== channelId ||
        !eventSubConditionMatches(type, channelId, metadata.condition) ||
        !this.hasEventSub(metadata.subscriptionId, type, version, metadata.condition)) return "unsubscribed";

    let userId: string;
    let noticeKind: "sub" | "prime" | "gift" | null = null;
    let isPrime = false;
    let isGiftedResub = false;
    let durationMonths: number | null = null;
    let noticeTier: SubscriptionTier | null = null;
    if (type === "channel.subscription.end") {
      if (!isTwitchId(event.user_id) || !["1000", "2000", "3000"].includes(String(event.tier)) ||
          typeof event.is_gift !== "boolean") return "invalid_input";
      userId = event.user_id;
    } else {
      const noticeType = event.notice_type;
      if (![
        "sub", "resub", "prime_paid_upgrade", "gift_paid_upgrade"
      ].includes(String(noticeType)) || event.chatter_is_anonymous === true || !isTwitchId(event.chatter_user_id)) {
        return "silent";
      }
      userId = event.chatter_user_id;
      noticeKind = noticeType === "prime_paid_upgrade" ? "prime"
        : noticeType === "gift_paid_upgrade" ? "gift" : "sub";
      const noticeKey = String(noticeType);
      const details = isRecord(event[noticeKey]) ? event[noticeKey] as Record<string, unknown> : null;
      isPrime = details?.is_prime === true;
      isGiftedResub = noticeType === "resub" && details?.is_gift === true;
      durationMonths = (noticeType === "sub" || noticeType === "resub") &&
        Number.isSafeInteger(details?.duration_months) && (details?.duration_months as number) > 0
        ? details?.duration_months as number : null;
      noticeTier = isSubscriptionTier(details?.sub_tier) ? details.sub_tier : null;
    }

    const now = Date.now();
    const outcome = this.ctx.storage.transactionSync((): "duplicate" | "silent" => {
      if (this.ctx.storage.sql.exec<{ message_id: string }>(
        "SELECT message_id FROM seen_id WHERE message_id = ?", messageId
      ).toArray().length > 0) {
        return "duplicate";
      }
      const arrivalSeq = this.nextArrivalSequence();
      if (type === "channel.subscription.end") {
        const heldBarrier = this.pendingSubscriptionMerge(userId, now, arrivalSeq);
        if (heldBarrier) {
          this.queueSubscriptionEndReconciliation(userId, String(event.tier) as SubscriptionTier,
            event.is_gift === true, now, firstDeliveryTs as number, messageId, arrivalSeq, heldBarrier.seq);
        } else {
          const current = this.ctx.storage.sql.exec<{ tier: string; source: string; ended_at: number | null;
            updated_at: number; source_event_at: number; baseline_generation: number }>(
            "SELECT tier, source, ended_at, updated_at, source_event_at, baseline_generation " +
              "FROM sub_state WHERE user_id = ?", userId
          ).toArray()[0];
          const baselineGeneration = this.subSnapshotGeneration();
          const matchesEnd = current && current.baseline_generation === baselineGeneration &&
            current.source_event_at <= (firstDeliveryTs as number) &&
            current.ended_at === null && current.tier === event.tier &&
            (current.source === "gift") === event.is_gift;
          const recentPurchase = matchesEnd ? this.ctx.storage.sql.exec<{ found: number }>(
            `SELECT 1 AS found FROM event WHERE event_type = 'channel.subscribe' AND is_test = 0 AND user_id = ?
             AND occurred_at > ? AND occurred_at <= ? LIMIT 1`, userId,
            firstDeliveryTs as number, (firstDeliveryTs as number) + SUB_SWITCH_GRACE_MS
          ).toArray().length > 0 : false;
          const snapshot = this.readSubSnapshot();
          const recentSnapshot = matchesEnd && Number.isSafeInteger(snapshot.done_at) &&
            snapshot.done_at! > (firstDeliveryTs as number) - SUB_SWITCH_GRACE_MS &&
            snapshot.done_at! <= (firstDeliveryTs as number) + SUB_SWITCH_GRACE_MS &&
            snapshot.done_at! > current.source_event_at;
          if (matchesEnd && current) this.recordSubTransition(userId, current.tier, current.source,
            firstDeliveryTs as number,
            current.baseline_generation);
          if (!current || current.baseline_generation !== baselineGeneration ||
              matchesEnd && (current.updated_at <= now - SUB_SWITCH_GRACE_MS || recentPurchase || recentSnapshot)) {
            this.queueSubscriptionEndReconciliation(userId, String(event.tier) as SubscriptionTier,
              event.is_gift === true, now, firstDeliveryTs as number, messageId, arrivalSeq);
          } else if (matchesEnd) {
            this.ctx.storage.sql.exec(
              `UPDATE sub_state SET ended_at = ?, ended_event_at = ?, updated_at = ?, source_event_at = ?
               WHERE user_id = ? AND ended_at IS NULL AND tier = ? AND (source = 'gift') = ?
                 AND baseline_generation = ?`,
              now, firstDeliveryTs, now, firstDeliveryTs, userId, event.tier, event.is_gift ? 1 : 0,
              baselineGeneration
            );
          }
        }
      } else if (!isGiftedResub) {
        this.ctx.storage.sql.exec("DELETE FROM sub_notice WHERE user_id = ? AND received_at < ?",
          userId, now - SUB_NOTICE_TTL_MS);
        const tierKey = subscriptionNoticeTierKey(noticeTier, noticeKind!);
        this.ctx.storage.sql.exec(
          `INSERT INTO sub_notice (user_id, tier_key, kind, is_prime, duration_months, received_at, arrival_seq, tier)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, tier_key) DO UPDATE SET
             kind = CASE WHEN sub_notice.tier IS NOT excluded.tier THEN excluded.kind
               WHEN excluded.kind IN ('prime','gift') THEN excluded.kind ELSE sub_notice.kind END,
             is_prime = CASE WHEN sub_notice.tier IS NOT excluded.tier THEN excluded.is_prime
               WHEN sub_notice.is_prime = 1 OR excluded.is_prime = 1 THEN 1 ELSE 0 END,
             duration_months = CASE WHEN sub_notice.tier IS NOT excluded.tier THEN excluded.duration_months
               ELSE COALESCE(excluded.duration_months, sub_notice.duration_months) END,
             received_at = excluded.received_at, arrival_seq = excluded.arrival_seq,
             tier = COALESCE(excluded.tier, sub_notice.tier)`,
          userId, tierKey, noticeKind, isPrime ? 1 : 0, durationMonths, now, arrivalSeq, noticeTier
        );
        if (noticeKind === "sub" && isPrime && noticeTier === "1000") {
          this.ctx.storage.sql.exec(
            `UPDATE sub_state SET source = 'prime', updated_at = MAX(updated_at, ?),
               source_event_at = MAX(source_event_at, ?)
             WHERE user_id = ? AND tier = '1000' AND source = 'paid' AND ended_at IS NULL
               AND baseline_generation = ?
               AND NOT EXISTS (SELECT 1 FROM sub_end_reconcile WHERE user_id = ? AND defer_until_seq IS NULL
                 AND baseline_generation = ? AND tier = '1000' AND is_gift = 0 AND source_event_at > ?)
               AND (? >= source_event_at OR EXISTS (
                 SELECT 1 FROM event WHERE event_type = 'channel.subscribe' AND user_id = ?
                   AND occurred_at = sub_state.source_event_at AND received_at >= ? AND received_at <= ?
                   AND json_extract(payload, '$.tier') = '1000'))
               AND NOT EXISTS (SELECT 1 FROM event AS held WHERE held.status = 'pending_eval'
                 AND held.is_test = 0 AND held.user_id = ?
                 AND held.event_type IN ('channel.subscribe','channel.subscription.message')
                 AND json_extract(held.plan, '$.sub_family_barrier') = 1)`,
            now, firstDeliveryTs as number, userId, this.subSnapshotGeneration(), userId,
            this.subSnapshotGeneration(), firstDeliveryTs as number,
            firstDeliveryTs as number, userId, now - SUB_NOTICE_HOLD_MS, now, userId
          );
          this.ctx.storage.sql.exec(
            `UPDATE sub_message_reconcile SET is_prime = 1
             WHERE user_id = ? AND baseline_generation = ? AND tier = '1000'
               AND received_at > ? AND received_at <= ?`,
            userId, this.subSnapshotGeneration(), now - SUB_NOTICE_TTL_MS, now
          );
        }
        const notice: SubscriptionNotice = { kind: noticeKind!, is_prime: isPrime,
          duration_months: durationMonths, tier: noticeTier };
        const pending = this.ctx.storage.sql.exec<{ seq: number; event_type: string; event_version: string;
          payload: string; plan: string | null }>(
          `SELECT seq, event_type, event_version, payload, plan FROM event
           WHERE status = 'pending_eval' AND event_type = 'channel.subscribe' AND user_id = ? ORDER BY seq`, userId
        ).toArray();
        for (const row of pending) {
          const payload = parseJson(row.payload);
          const stamp = isRecord(payload) && isRecord(payload.alertwerk_sub) ? payload.alertwerk_sub : null;
          const planValue = parseJson(row.plan);
          const plan = isRecord(planValue) ? planValue : {};
          const deadlineAt = subscriptionNoticeDeadline(plan);
          if (!isRecord(payload) || payload.is_gift === true || !stamp ||
              !["none", "matched"].includes(String(stamp.notice)) ||
              !subscriptionNoticeMatchesTier(notice, payload.tier) ||
              deadlineAt === null || now > deadlineAt) continue;
          let matchedNotice = notice;
          let consumedExactTierReceivedAt: number | null = null;
          if (notice.kind === "gift" && notice.tier === null && isSubscriptionTier(payload.tier)) {
            const exactTierNotice = this.ctx.storage.sql.exec<{ received_at: number; duration_months: number | null }>(
              `SELECT received_at, duration_months FROM sub_notice
               WHERE user_id = ? AND tier_key = ? AND kind = 'sub' AND received_at > ? AND received_at <= ?
                 AND (? IS NULL OR received_at <= ?)
               ORDER BY received_at DESC LIMIT 1`,
              userId, payload.tier, now - SUB_NOTICE_TTL_MS, now, deadlineAt, deadlineAt
            ).toArray()[0];
            consumedExactTierReceivedAt = exactTierNotice?.received_at ?? null;
            if (exactTierNotice && Number.isSafeInteger(exactTierNotice.duration_months) &&
                (exactTierNotice.duration_months as number) > 0) {
              matchedNotice = { ...notice, duration_months: exactTierNotice.duration_months };
            }
          }
          const priorStamp = stamp as unknown as SubUpgradeInfo;
          if (matchedNotice.kind === "sub" && !matchedNotice.is_prime && priorStamp.notice === "matched" &&
              (priorStamp.kind === "prime" || priorStamp.kind === "gift")) {
            matchedNotice = { ...matchedNotice, kind: priorStamp.kind, is_prime: false,
              duration_months: matchedNotice.duration_months ??
                (priorStamp.duration_known === true ? priorStamp.duration_months : null) };
          } else if (matchedNotice.kind === "gift" && matchedNotice.duration_months === null &&
              priorStamp.notice === "matched") {
            matchedNotice = { ...matchedNotice, duration_months: priorStamp.duration_known === true
              ? priorStamp.duration_months : null };
          } else if (matchedNotice.kind === "prime" && matchedNotice.duration_months === null &&
              priorStamp.notice === "matched") {
            matchedNotice = { ...matchedNotice, duration_months: priorStamp.duration_known === true
              ? priorStamp.duration_months : null };
          }
          const updatedStamp = applySubNotice(priorStamp, matchedNotice);
          const partialConversionNotice = updatedStamp.partial_conversion === true;
          const parsedPending = parsePersistedEvent(row.event_type as EventType, row.event_version, payload);
          const pendingSnapshot = isRecord(plan.ctx) ? plan.ctx as CtxSnapshot : { blocked: false };
          const waitsForConversionKind = updatedStamp.conversion_kind_pending === true && parsedPending.ok &&
            this.subscriptionUpgradeRuleAppliesLocally(parsedPending.event, pendingSnapshot, now, ["ctx.upgrade_kind"]);
          const waitsForDurationEvidence = updatedStamp.duration_known !== true &&
            (Array.isArray(plan.pending_fields) && plan.pending_fields.includes("ctx.duration_months") ||
              parsedPending.ok && this.subscriptionDurationRuleAppliesLocally(parsedPending.event,
                pendingSnapshot, now));
          const nextPendingFields = waitsForDurationEvidence
            ? [...new Set([...(Array.isArray(plan.pending_fields) ? plan.pending_fields : []), "ctx.duration_months"])]
            : plan.pending_fields;
          const updatedPayload = { ...payload, alertwerk_sub: updatedStamp,
            alertwerk_sub_notice: { kind: matchedNotice.kind, is_prime: matchedNotice.is_prime,
              duration_months: updatedStamp.duration_known === true ? updatedStamp.duration_months : null,
              tier: matchedNotice.tier } };
          const nextPlan = partialConversionNotice || waitsForConversionKind || waitsForDurationEvidence
            ? { ...plan, pending_fields: nextPendingFields }
            : { ...plan, notice_received_at: Number.isSafeInteger(plan.notice_received_at)
              ? plan.notice_received_at as number : now };
          this.ctx.storage.sql.exec(
            "UPDATE event SET payload = ?, plan = ? WHERE seq = ? AND status = 'pending_eval'",
            JSON.stringify(updatedPayload), JSON.stringify(nextPlan), row.seq
          );
          this.ctx.storage.sql.exec("DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
            userId, subscriptionNoticeTierKey(noticeTier, noticeKind!), now);
          if (consumedExactTierReceivedAt !== null) this.ctx.storage.sql.exec(
            "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
            userId, payload.tier, consumedExactTierReceivedAt
          );
          break;
        }
      }
      this.ctx.storage.sql.exec("INSERT INTO seen_id (message_id, seen_at, arrival_seq) VALUES (?, ?, ?)",
        messageId, now, arrivalSeq);
      return "silent";
    });
    if (outcome !== "duplicate") await this.nextWake(now);
    return outcome;
  }

  private writeSubscribeState(userId: string, event: Record<string, unknown>,
    notice: SubscriptionNotice | null,
    now: number, eventAt: number, baselineGeneration = this.subSnapshotGeneration()): void {
    const tier = String(event.tier);
    if (!["1000", "2000", "3000"].includes(tier)) return;
    const isGift = event.is_gift === true ? 1 : 0;
    const newerEnd = this.ctx.storage.sql.exec<{ source_event_at: number }>(
      `SELECT source_event_at FROM sub_end_reconcile
       WHERE user_id = ? AND defer_until_seq IS NULL AND baseline_generation = ?
         AND source_event_at > ? AND tier = ? AND is_gift = ?`,
      userId, baselineGeneration, eventAt, tier, isGift
    ).toArray()[0];
    if (newerEnd) return;
    const newerMessage = this.ctx.storage.sql.exec<{ tier: string; source_event_at: number }>(
      "SELECT tier, source_event_at FROM sub_message_reconcile WHERE user_id = ? AND baseline_generation = ?",
      userId, baselineGeneration
    ).toArray()[0];
    if (newerMessage && newerMessage.tier !== tier && newerMessage.source_event_at > eventAt) return;
    const source = event.is_gift === true ? "gift" : notice?.kind === "sub" && notice.is_prime ? "prime" : "paid";
    const result = this.ctx.storage.sql.exec(
      `INSERT INTO sub_state
       (user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, tier = excluded.tier, source = excluded.source,
         ended_at = NULL, ended_event_at = NULL, updated_at = excluded.updated_at,
         source_event_at = excluded.source_event_at, baseline_generation = excluded.baseline_generation
       WHERE sub_state.updated_at <= ? AND sub_state.source_event_at <= excluded.source_event_at
         AND sub_state.baseline_generation <= excluded.baseline_generation`,
      userId, typeof event.user_login === "string" ? event.user_login : null, tier, source, now, eventAt,
      baselineGeneration, now
    );
    if (result.rowsWritten > 0) this.ctx.storage.sql.exec(
      "DELETE FROM sub_end_reconcile WHERE user_id = ? AND baseline_generation <= ? " +
        "AND source_event_at <= ? AND defer_until_seq IS NULL",
      userId, baselineGeneration, eventAt
    );
    if (result.rowsWritten > 0) this.ctx.storage.sql.exec(
      "DELETE FROM sub_message_reconcile WHERE user_id = ? AND baseline_generation <= ? " +
        "AND (source_event_at <= ? OR tier = ?)",
      userId, baselineGeneration, eventAt, tier
    );
    if (result.rowsWritten > 0) this.consumeSubTransition(userId, baselineGeneration);
  }

  private consumeSubTransition(userId: string, baselineGeneration: number, transitionAt?: number): void {
    if (transitionAt === undefined) {
      this.ctx.storage.sql.exec(
        "DELETE FROM sub_transition WHERE user_id = ? AND baseline_generation = ?",
        userId, baselineGeneration
      );
    } else {
      this.ctx.storage.sql.exec(
        "DELETE FROM sub_transition WHERE user_id = ? AND baseline_generation = ? AND transition_at = ?",
        userId, baselineGeneration, transitionAt
      );
    }
  }

  private detectSubscribeStampAtRelease(userId: string, event: Record<string, unknown>, eventAt: number,
    now: number, notice: SubscriptionNotice | null, baselineGeneration: number,
    preserveFifoBaseline: boolean): SubUpgradeInfo {
    const snapshot = this.readSubSnapshot();
    const storedStamp = isRecord(event.alertwerk_sub) ? event.alertwerk_sub as unknown as SubUpgradeInfo : null;
    if (baselineGeneration !== this.subSnapshotGeneration() && !preserveFifoBaseline) {
      const staleBaselineStamp = storedStamp ?? detectSubUpgrade(null, String(event.tier), false);
      return notice ? applySubNotice(staleBaselineStamp, notice) : staleBaselineStamp;
    }
    const prev = preserveFifoBaseline && storedStamp
      ? null : this.subscriptionComparisonBaseline(userId, eventAt, now, baselineGeneration);
    const stamp = preserveFifoBaseline && storedStamp
      ? { ...storedStamp }
      : detectSubUpgrade(prev, String(event.tier), Number.isSafeInteger(snapshot.done_at));
    if (notice) return applySubNotice(stamp, notice);
    const priorStamp = isRecord(event.alertwerk_sub) ? event.alertwerk_sub : null;
    if (priorStamp?.notice === "timeout") {
      const timedOut = applySubNotice(stamp, null);
      if (priorStamp.duration_known === true && Number.isSafeInteger(priorStamp.duration_months)) {
        timedOut.duration_months = priorStamp.duration_months as number;
      }
      return timedOut;
    }
    return stamp;
  }

  private queueSubscriptionEndReconciliation(userId: string, tier: SubscriptionTier, isGift: boolean,
    receivedAt: number, sourceEventAt: number, messageId: string, arrivalSeq: number,
    deferUntilSeq: number | null = null): void {
    let validBarrierSeq: number | null = null;
    if (deferUntilSeq !== null) {
      this.attachArrivalBarrier(arrivalSeq, deferUntilSeq, () => { validBarrierSeq = deferUntilSeq; });
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO sub_end_reconcile
       (seq, user_id, message_id, tier, is_gift, received_at, next_at, source_event_at, defer_until_seq,
        baseline_generation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      arrivalSeq, userId, messageId, tier, isGift ? 1 : 0, receivedAt, receivedAt, sourceEventAt, validBarrierSeq,
      this.subSnapshotGeneration()
    );
  }

  private releaseDeferredSubscriptionEnds(seq: number, now: number): void {
    this.ctx.storage.sql.exec(
      "UPDATE sub_end_reconcile SET defer_until_seq = NULL, next_at = ? WHERE defer_until_seq = ?",
      now, seq
    );
    const userId = this.ctx.storage.sql.exec<{ user_id: string | null }>(
      "SELECT user_id FROM event WHERE seq = ?", seq
    ).toArray()[0]?.user_id;
    if (userId) this.ctx.storage.sql.exec(
      "UPDATE sub_message_reconcile SET defer_until_seq = NULL, next_at = ? WHERE user_id = ? AND defer_until_seq = ?",
      now, userId, seq
    );
  }

  private pendingSubFamilyBarrier(userId: string, newest = false, beforeSeq?: number):
    { seq: number; received_at: number; wake_at: number } | null {
    return this.ctx.storage.sql.exec<{ seq: number; received_at: number; wake_at: number }>(
      `SELECT seq, received_at, ${PENDING_EVAL_WAKE_SQL} AS wake_at FROM event
       WHERE status = 'pending_eval' AND is_test = 0 AND user_id = ?
         AND event_type IN ('channel.subscribe','channel.subscription.message')
         AND json_extract(plan, '$.sub_family_barrier') = 1 AND (? IS NULL OR seq < ?)
       ORDER BY seq ${newest ? "DESC" : "ASC"} LIMIT 1`, userId, beforeSeq ?? null, beforeSeq ?? null
    ).toArray()[0] ?? null;
  }

  private clearResolvedSubscriptionNotices(userId: string, tier: unknown, seq: number, deadlineAt: number): void {
    const pending = this.ctx.storage.sql.exec<{ payload: string }>(
      `SELECT payload FROM event WHERE status = 'pending_eval' AND event_type = 'channel.subscribe'
       AND user_id = ? AND seq <> ?`, userId, seq
    ).toArray();
    const sameTierPending = pending.some((row) => {
      const payload = parseJson(row.payload);
      return isRecord(payload) && payload.tier === tier;
    });
    const anyTierPending = pending.some((row) => {
      const payload = parseJson(row.payload);
      return isRecord(payload) && isSubscriptionTier(payload.tier);
    });
    if (!sameTierPending && isSubscriptionTier(tier)) {
      this.ctx.storage.sql.exec("DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at <= ?",
        userId, tier, deadlineAt);
    }
    if (!anyTierPending) this.ctx.storage.sql.exec(
      "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = 'gift' AND received_at <= ?", userId, deadlineAt
    );
  }

  private cachedSubscriptionNotice(userId: string, tier: unknown, now: number,
    deadlineAt: number | null): CachedSubscriptionNoticeEvidence | null {
    if (!isSubscriptionTier(tier)) return null;
    const storedNotice = this.ctx.storage.sql.exec<{ kind: "sub" | "prime" | "gift"; is_prime: number;
      duration_months: number | null; tier: SubscriptionTier | null; tier_key: string; received_at: number }>(
      `SELECT kind, is_prime, duration_months, tier, tier_key, received_at FROM sub_notice
       WHERE user_id = ? AND tier_key IN (?, 'gift') AND received_at > ? AND received_at <= ?
         AND (? IS NULL OR received_at <= ?)
       ORDER BY CASE WHEN kind IN ('prime','gift') THEN 0 ELSE 1 END,
         CASE WHEN tier_key = ? THEN 0 ELSE 1 END, received_at DESC LIMIT 1`,
      userId, tier, now - SUB_NOTICE_TTL_MS, now, deadlineAt, deadlineAt, tier
    ).toArray()[0];
    if (!storedNotice || !subscriptionNoticeMatchesTier(storedNotice, tier)) return null;
    let notice: SubscriptionNotice = { kind: storedNotice.kind, is_prime: storedNotice.is_prime === 1,
      duration_months: storedNotice.duration_months, tier: storedNotice.tier };
    const consumed = [{ tier_key: storedNotice.tier_key, received_at: storedNotice.received_at }];
    if (notice.kind === "gift" && notice.tier === null) {
      const exactTierNotice = this.ctx.storage.sql.exec<{ duration_months: number | null; received_at: number }>(
        `SELECT duration_months, received_at FROM sub_notice
         WHERE user_id = ? AND tier_key = ? AND kind = 'sub' AND received_at > ? AND received_at <= ?
           AND (? IS NULL OR received_at <= ?)
         ORDER BY received_at DESC LIMIT 1`, userId, tier, now - SUB_NOTICE_TTL_MS, now,
        deadlineAt, deadlineAt
      ).toArray()[0];
      if (exactTierNotice) {
        consumed.push({ tier_key: tier, received_at: exactTierNotice.received_at });
        if (Number.isSafeInteger(exactTierNotice.duration_months) &&
            (exactTierNotice.duration_months as number) > 0) {
          notice = { ...notice, duration_months: exactTierNotice.duration_months };
        }
      }
    }
    return { notice, consumed };
  }

  private writeSubscriptionMessageState(userId: string, event: Record<string, unknown>, now: number,
    eventAt: number, arrivalSeq: number, baselineGeneration = this.subSnapshotGeneration()): void {
    const tier = String(event.tier);
    if (!["1000", "2000", "3000"].includes(tier)) return;
    const previous = this.ctx.storage.sql.exec<{ tier: string; source: string; ended_at: number | null;
      ended_event_at: number | null; login: string | null; source_event_at: number;
      baseline_generation: number }>(
      "SELECT tier, source, ended_at, ended_event_at, login, source_event_at, baseline_generation " +
        "FROM sub_state WHERE user_id = ?", userId
    ).toArray()[0];
    if (previous && previous.baseline_generation === baselineGeneration && eventAt < previous.source_event_at) return;
    const confirmingTransitionAt = this.ctx.storage.sql.exec<{ transition_at: number }>(
      "SELECT transition_at FROM sub_transition WHERE user_id = ? AND baseline_generation = ? AND expires_at > ?",
      userId, baselineGeneration, eventAt
    ).toArray()[0]?.transition_at ?? null;
    const newerEnd = this.ctx.storage.sql.exec<{ source_event_at: number }>(
      `SELECT source_event_at FROM sub_end_reconcile
       WHERE user_id = ? AND defer_until_seq IS NULL AND baseline_generation = ?
         AND tier = ? AND source_event_at > ?`,
      userId, baselineGeneration, tier, eventAt
    ).toArray()[0];
    if (newerEnd) return;
    if (previous && previous.baseline_generation === baselineGeneration && previous.ended_at === null) {
      this.recordSubTransition(userId, previous.tier, previous.source, eventAt, baselineGeneration);
    }
    const primeNotice = this.ctx.storage.sql.exec<{ received_at: number }>(
      `SELECT received_at FROM sub_notice WHERE user_id = ? AND tier_key = ? AND kind = 'sub' AND is_prime = 1
       AND received_at > ? AND received_at <= ? ORDER BY received_at DESC LIMIT 1`,
      userId, tier, now - SUB_NOTICE_TTL_MS, now
    ).toArray()[0];
    if ((previous && (previous.tier === tier || this.hasEnabledSubUpgradeRule() ||
        this.hasEnabledSubUpgradePlaceholder())) ||
        (!previous && typeof event.is_gift !== "boolean" && !primeNotice)) {
      this.ctx.storage.sql.exec(
        `INSERT INTO sub_message_reconcile
         (user_id, login, tier, is_gift, is_prime, received_at, next_at, source_event_at, arrival_seq,
          baseline_generation, confirm_transition_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, tier = excluded.tier,
           is_gift = excluded.is_gift,
           is_prime = CASE WHEN sub_message_reconcile.baseline_generation <> excluded.baseline_generation OR
             sub_message_reconcile.source_event_at < excluded.source_event_at
             THEN excluded.is_prime ELSE MAX(sub_message_reconcile.is_prime, excluded.is_prime) END,
           received_at = excluded.received_at,
           next_at = excluded.next_at, source_event_at = excluded.source_event_at,
           arrival_seq = excluded.arrival_seq, defer_until_seq = NULL,
           baseline_generation = excluded.baseline_generation,
           confirm_transition_at = excluded.confirm_transition_at
         WHERE (sub_message_reconcile.source_event_at < excluded.source_event_at OR
           (sub_message_reconcile.source_event_at = excluded.source_event_at AND
             sub_message_reconcile.received_at <= excluded.received_at))
           AND sub_message_reconcile.baseline_generation <= excluded.baseline_generation`,
        userId, typeof event.user_login === "string" ? event.user_login : previous?.login ?? null, tier,
        typeof event.is_gift === "boolean" ? (event.is_gift ? 1 : 0) : null,
        primeNotice ? 1 : 0, now, eventAt + SUB_SWITCH_GRACE_MS, eventAt, arrivalSeq, baselineGeneration,
        confirmingTransitionAt
      );
      return;
    }
    const login = typeof event.user_login === "string" ? event.user_login : null;
    const source = primeNotice ? "prime"
      : previous && previous.baseline_generation === baselineGeneration &&
        previous.tier === tier && previous.ended_at === null ? previous.source : "paid";
    const result = this.ctx.storage.sql.exec(
      `INSERT INTO sub_state
       (user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET login = COALESCE(excluded.login, sub_state.login),
         tier = excluded.tier, source = excluded.source, ended_at = NULL, ended_event_at = NULL,
         updated_at = excluded.updated_at,
         source_event_at = excluded.source_event_at, baseline_generation = excluded.baseline_generation
       WHERE sub_state.source_event_at <= excluded.source_event_at
         AND sub_state.baseline_generation <= excluded.baseline_generation`,
      userId, login, tier, source, now, eventAt, baselineGeneration
    );
    if (result.rowsWritten > 0) this.ctx.storage.sql.exec(
      "DELETE FROM sub_end_reconcile WHERE user_id = ? AND baseline_generation <= ? " +
        "AND source_event_at <= ? AND defer_until_seq IS NULL",
      userId, baselineGeneration, eventAt
    );
    if (result.rowsWritten > 0) this.ctx.storage.sql.exec(
      "DELETE FROM sub_message_reconcile WHERE user_id = ? AND baseline_generation <= ? AND source_event_at <= ?",
      userId, baselineGeneration, eventAt
    );
    if (result.rowsWritten > 0 && confirmingTransitionAt !== null) {
      this.consumeSubTransition(userId, baselineGeneration, confirmingTransitionAt);
    }
  }

  private async processSubscriptionMessageReconciliations(now: number, fetcher: typeof fetch = this.fetcher,
    budget?: TickFetchBudget): Promise<void> {
    const candidates = this.ctx.storage.sql.exec<{ user_id: string; login: string | null; tier: SubscriptionTier;
      is_gift: number | null; received_at: number; source_event_at: number; arrival_seq: number;
      baseline_generation: number; confirm_transition_at: number | null }>(
      `SELECT user_id, login, tier, is_gift, received_at, source_event_at, arrival_seq, baseline_generation,
          confirm_transition_at
       FROM sub_message_reconcile
       WHERE next_at <= ? ORDER BY next_at, received_at LIMIT ?`, now, PENDING_EVAL_LIMIT
    ).toArray();
    const pending: typeof candidates = [];
    this.ctx.storage.transactionSync(() => {
      for (const row of candidates) {
        const barrier = this.pendingSubFamilyBarrier(row.user_id, false, row.arrival_seq);
        if (barrier) {
          this.attachArrivalBarrier(row.arrival_seq, barrier.seq, () => this.ctx.storage.sql.exec(
            "UPDATE sub_message_reconcile SET defer_until_seq = ?, next_at = ? WHERE user_id = ? AND received_at = ? AND source_event_at = ?",
            barrier.seq, Math.max(now + SUB_NOTICE_HOLD_MS, barrier.wake_at), row.user_id, row.received_at,
            row.source_event_at
          ));
          continue;
        }
        if (row.baseline_generation !== this.subSnapshotGeneration()) {
          this.ctx.storage.sql.exec(
            "DELETE FROM sub_message_reconcile WHERE user_id = ? AND received_at = ? AND source_event_at = ? AND baseline_generation = ?",
            row.user_id, row.received_at, row.source_event_at, row.baseline_generation
          );
          continue;
        }
        pending.push(row);
      }
    });
    if (pending.length === 0) return;
    const retry = (rows = pending): void => {
      this.ctx.storage.transactionSync(() => {
        for (const row of rows) {
          const barrier = this.pendingSubFamilyBarrier(row.user_id, false, row.arrival_seq);
          if (barrier) this.attachArrivalBarrier(row.arrival_seq, barrier.seq, () => this.ctx.storage.sql.exec(
            "UPDATE sub_message_reconcile SET defer_until_seq = ?, next_at = ? WHERE user_id = ? AND received_at = ? AND source_event_at = ?",
            barrier.seq, Math.max(now + SUB_NOTICE_HOLD_MS, barrier.wake_at), row.user_id, row.received_at,
            row.source_event_at
          ));
          else if (row.baseline_generation !== this.subSnapshotGeneration()) this.ctx.storage.sql.exec(
            "DELETE FROM sub_message_reconcile WHERE user_id = ? AND received_at = ? AND source_event_at = ? AND baseline_generation = ?",
            row.user_id, row.received_at, row.source_event_at, row.baseline_generation
          );
          else this.ctx.storage.sql.exec(
            "UPDATE sub_message_reconcile SET next_at = ? WHERE user_id = ? AND received_at = ? AND source_event_at = ? AND baseline_generation = ?",
            now + SUB_SNAPSHOT_RETRY_MS, row.user_id, row.received_at, row.source_event_at,
            row.baseline_generation
          );
        }
      });
    };
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.env.TWITCH_CLIENT_ID) {
      retry();
      return;
    }
    const storedToken = await this.readUserToken(channelId);
    if (!storedToken || !storedToken.scopes.includes("channel:read:subscriptions")) {
      retry();
      return;
    }
    let activeSubscriptions: unknown[];
    try {
      const userIds = pending.map((row) => row.user_id);
      activeSubscriptions = await this.withUserAccessToken((token) => getSubscriptions(
        token, this.env.TWITCH_CLIENT_ID!, channelId, userIds, fetcher), fetcher, budget);
    } catch {
      retry();
      return;
    }
    const subscriptions = asRecords(activeSubscriptions);
    const invalidRows = pending.filter((row) => subscriptions.some((subscription) =>
      subscription.user_id === row.user_id &&
      (!isSubscriptionTier(subscription.tier) || typeof subscription.is_gift !== "boolean")));
    if (invalidRows.length > 0) retry(invalidRows);
    const invalidUserIds = new Set(invalidRows.map((row) => row.user_id));
    this.ctx.storage.transactionSync(() => {
      for (const row of pending) {
        if (invalidUserIds.has(row.user_id)) continue;
        const barrier = this.pendingSubFamilyBarrier(row.user_id, false, row.arrival_seq);
        if (barrier) {
          this.attachArrivalBarrier(row.arrival_seq, barrier.seq, () => this.ctx.storage.sql.exec(
            "UPDATE sub_message_reconcile SET defer_until_seq = ?, next_at = ? WHERE user_id = ? AND received_at = ? AND source_event_at = ?",
            barrier.seq, Math.max(now + SUB_NOTICE_HOLD_MS, barrier.wake_at), row.user_id, row.received_at,
            row.source_event_at
          ));
          continue;
        }
        if (row.baseline_generation !== this.subSnapshotGeneration()) {
          this.ctx.storage.sql.exec(
            "DELETE FROM sub_message_reconcile WHERE user_id = ? AND received_at = ? AND source_event_at = ? AND baseline_generation = ?",
            row.user_id, row.received_at, row.source_event_at, row.baseline_generation
          );
          continue;
        }
        const currentPending = this.ctx.storage.sql.exec<{ received_at: number; source_event_at: number;
          arrival_seq: number; confirm_transition_at: number | null; is_prime: number; baseline_generation: number }>(
          "SELECT received_at, source_event_at, arrival_seq, confirm_transition_at, is_prime, baseline_generation " +
            "FROM sub_message_reconcile " +
            "WHERE user_id = ? AND next_at <= ?",
          row.user_id, now
        ).toArray()[0];
        if (currentPending?.received_at !== row.received_at || currentPending.source_event_at !== row.source_event_at ||
            currentPending.arrival_seq !== row.arrival_seq ||
            currentPending.confirm_transition_at !== row.confirm_transition_at) continue;
        if (currentPending.baseline_generation !== row.baseline_generation) continue;
        const active = subscriptions.find((subscription) => subscription.user_id === row.user_id);
        if (active && isSubscriptionTier(active.tier) && typeof active.is_gift === "boolean") {
          const current = this.ctx.storage.sql.exec<{ source: string; baseline_generation: number }>(
            "SELECT source, baseline_generation FROM sub_state WHERE user_id = ?", row.user_id
          ).toArray()[0];
          const source = active.is_gift ? "gift"
            : (currentPending.is_prime === 1 ||
              current?.baseline_generation === row.baseline_generation && current.source === "prime") &&
              active.tier === "1000"
              ? "prime" : "paid";
          const reconciled = this.ctx.storage.sql.exec(
            `INSERT INTO sub_state
             (user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation)
             VALUES (?, ?, ?, ?, NULL, ?, 0, ?)
             ON CONFLICT(user_id) DO UPDATE SET login = COALESCE(excluded.login, sub_state.login),
               tier = excluded.tier, source = excluded.source, ended_at = NULL, ended_event_at = NULL,
               updated_at = excluded.updated_at, source_event_at = sub_state.source_event_at,
               baseline_generation = excluded.baseline_generation
             WHERE sub_state.updated_at <= ? AND (sub_state.source_event_at <= ? OR
               sub_state.ended_at IS NOT NULL OR sub_state.tier <> excluded.tier)
               AND sub_state.baseline_generation <= excluded.baseline_generation`,
            row.user_id, typeof active.user_login === "string" ? active.user_login : row.login, active.tier,
            source, now, row.baseline_generation, row.received_at, row.source_event_at
          );
          if (reconciled.rowsWritten > 0 && active.tier === row.tier &&
              (row.is_gift === null || (active.is_gift ? 1 : 0) === row.is_gift) &&
              row.confirm_transition_at !== null) {
            this.consumeSubTransition(row.user_id, row.baseline_generation, row.confirm_transition_at);
          }
        } else {
          this.ctx.storage.sql.exec(
            `UPDATE sub_state SET ended_at = ?, ended_event_at = NULL, updated_at = ?
             WHERE user_id = ? AND ended_at IS NULL AND updated_at <= ? AND source_event_at <= ?
               AND baseline_generation = ?`,
            now, now, row.user_id, row.received_at, row.source_event_at, row.baseline_generation
          );
        }
        this.ctx.storage.sql.exec(
          "DELETE FROM sub_message_reconcile WHERE user_id = ? AND received_at = ? AND source_event_at = ? " +
            "AND baseline_generation = ?",
          row.user_id, row.received_at, row.source_event_at, row.baseline_generation
        );
      }
    });
  }

  private recordMalformedEvent(type: EventType, version: string, messageId: string, occurredAt: number,
    event: Record<string, unknown>, field: string, isTest: boolean, options: Record<string, unknown>, actor: EventActor): void {
    this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.sql.exec<{ message_id: string }>(
        "SELECT message_id FROM seen_id WHERE message_id = ?", messageId
      ).toArray().length > 0) return;
      const seq = this.nextArrivalSequence();
      const now = Date.now();
      const blocked = this.isBlockedActor(actor);
      const trace: DecisionTrace = { v: 1, checked_at: now, blocked, rules: [], reason: "malformed_event" };
      this.ctx.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, user_id, user_login, user_name,
          received_at, occurred_at, status, blocked, is_test, opts, payload, render, trace, history)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?, ?, ?, ?, ?, ?, ?)`,
        seq, messageId, type, version, actor.id, actor.login, actor.name, now, occurredAt, blocked ? 1 : 0,
        isTest ? 1 : 0, isTest ? JSON.stringify(options) : null, JSON.stringify(event),
        JSON.stringify({ fx: [{ type: "system", reason: "malformed_event", field }] }), JSON.stringify(trace),
        JSON.stringify([{ status: "failed", phase: null, at: now, reason: "malformed_event" }])
      );
      this.ctx.storage.sql.exec("INSERT INTO seen_id (message_id, seen_at, arrival_seq) VALUES (?, ?, ?)",
        messageId, Date.now(), seq);
    });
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

  async stripSubscriptionNoticeDeadlineForTest(messageId: string): Promise<void> {
    this.requireTestMode();
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ? AND status = 'pending_eval'", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan)) throw new TypeError("invalid_pending_notice_fixture");
    delete plan.notice_deadline_at;
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ?", JSON.stringify(plan), row.seq);
  }

  async prepareReleasedSubNoticeHoldForTest(messageId: string, deadlineAt: number, noticeReceivedAt: number): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(deadlineAt) ||
        !Number.isSafeInteger(noticeReceivedAt)) throw new TypeError("invalid_pending_notice_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ? AND status = 'pending_eval'", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan)) throw new TypeError("invalid_pending_notice_fixture");
    plan.notice_hold_required = true;
    plan.notice_deadline_at = deadlineAt;
    plan.hold_until = deadlineAt;
    plan.sub_family_barrier = true;
    plan.notice_evidence_only = true;
    plan.notice_received_at = noticeReceivedAt;
    delete plan.deferred_by_subscribe;
    delete plan.self_subscribe_hold;
    delete plan.defer_until_seq;
    delete plan.defer_until_end_seq;
    delete plan.merge_blocked_seq;
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ? AND status = 'pending_eval'",
      JSON.stringify(plan), row.seq);
  }

  async setSubNoticeReceivedAtForTest(userId: string, tierKey: string, receivedAt: number): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId) || !["1000", "2000", "3000", "gift", "unknown"].includes(tierKey) ||
        !Number.isSafeInteger(receivedAt)) throw new TypeError("invalid_sub_notice_fixture");
    this.ctx.storage.sql.exec("UPDATE sub_notice SET received_at = ? WHERE user_id = ? AND tier_key = ?",
      receivedAt, userId, tierKey);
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

  async setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
    headers?: Record<string, string>; text?: string; error?: string; delayMs?: number }>): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(responses) || !responses.every((item) => isRecord(item) &&
        (item.path === undefined || typeof item.path === "string" && /^\/[a-z0-9/_-]+$/u.test(item.path)) &&
        (item.status === undefined || Number.isSafeInteger(item.status) && item.status >= 100 && item.status <= 599) &&
        (item.headers === undefined || isRecord(item.headers) && Object.values(item.headers).every((value) => typeof value === "string")) &&
        (item.text === undefined || typeof item.text === "string" && item.text.length <= MAX_TOPFI_RESPONSE_BYTES) &&
        (item.error === undefined || typeof item.error === "string") &&
        (item.delayMs === undefined || Number.isSafeInteger(item.delayMs) && item.delayMs >= 0 && item.delayMs <= 10_000))) {
      throw new TypeError("invalid_fetch_fixture");
    }
    this.fetchFixtures = responses.map((item) => ({ ...item }));
    this.fetchCalls.length = 0;
  }

  async runFxForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    await this.processFx(now, now + 8_000);
  }

  async processPendingEvaluationsForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    await this.processPendingEvaluations(now);
  }

  async expireFxDeadlineForTest(messageId: string): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.sql.exec("UPDATE event SET fx_due_at = ? WHERE message_id = ? AND fx_pending = 1",
      Date.now() - 1, messageId);
  }

  async markFxActionRunningForTest(messageId: string, index: number): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(index) || index < 0) {
      throw new TypeError("invalid_fx_fixture");
    }
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ?", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan) || !Array.isArray(plan.actions) || !isRecord(plan.actions[index])) {
      throw new TypeError("invalid_fx_fixture");
    }
    this.saveFxAction(row.seq, index, { state: "running", attempt_at: Date.now() }, Date.now() - 1);
  }

  async setGeneratedChatTextForTest(messageId: string, index: number, text: string): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(index) || index < 0 ||
        typeof text !== "string" || text.length < 1 || text.length > 300) throw new TypeError("invalid_fx_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ?", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan) || !Array.isArray(plan.actions) || !isRecord(plan.actions[index]) ||
        plan.actions[index].type !== "chat_reply" || plan.actions[index].mode !== "claude") {
      throw new TypeError("invalid_fx_fixture");
    }
    this.saveFxAction(row.seq, index, { generated_text: text });
  }

  async fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string;
    redirect?: RequestRedirect; topfiApiKeyMatchesSecret?: boolean }>> {
    this.requireTestMode();
    return this.fetchCalls.map((call) => ({ ...call, headers: { ...call.headers } }));
  }

  async topfiPostsForTest(): Promise<number[]> {
    this.requireTestMode();
    const stored = parseJson(this.readKv("topfi_posts"));
    return Array.isArray(stored) ? stored.filter((at): at is number => Number.isSafeInteger(at)) : [];
  }

  async lastTickRequestCountForTest(): Promise<number> {
    this.requireTestMode();
    return this.lastTickRequestCount;
  }

  async tokenRequestsForTest(): Promise<number> {
    this.requireTestMode();
    return this.testTokenRequestCount;
  }

  async clearAppTokenForTest(): Promise<void> {
    this.requireTestMode();
    this.writeKv("app_token", "null");
  }

  async setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void> {
    this.requireTestMode();
    if (!isRecord(patch) || Object.values(patch).some((value) => value !== null && typeof value !== "string")) {
      throw new TypeError("invalid_action_environment_fixture");
    }
    this.actionEnvOverrides = { ...this.actionEnvOverrides, ...patch };
  }

  async setUserAccessTokenForTest(token: string): Promise<void> {
    this.requireTestMode();
    if (typeof token !== "string" || !token) throw new TypeError("invalid_user_token_fixture");
    this.userAccessTokenOverrideForTest = token;
  }

  async setThrowNextFxActionForTest(): Promise<void> {
    this.requireTestMode();
    this.throwNextFxActionForTest = true;
  }

  async setThrowCounterActionAfterValueForTest(): Promise<void> {
    this.requireTestMode();
    this.throwCounterActionAfterValueForTest = true;
  }

  async setCounterValueForTest(name: string, value: number): Promise<void> {
    this.requireTestMode();
    if (!isCounterName(name) || !Number.isSafeInteger(value)) throw new TypeError("invalid_counter_fixture");
    this.ctx.storage.sql.exec(
      `INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      name, name, value, Date.now()
    );
  }

  async simulateDeletedCounterWithPendingPlanForTest(name: string): Promise<void> {
    this.requireTestMode();
    if (!isCounterName(name) || !this.readCounter(name)) throw new TypeError("invalid_counter_fixture");
    this.ctx.storage.transactionSync(() => {
      this.reserveCounterName(name);
      this.ctx.storage.sql.exec("DELETE FROM counter WHERE name = ?", name);
    });
  }

  async setEventStatusForTest(messageId: string, status: EventStatus): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !["done", "failed", "expired", "queued", "ignored"].includes(status)) {
      throw new TypeError("invalid_event_status_fixture");
    }
    this.ctx.storage.sql.exec("UPDATE event SET status = ? WHERE message_id = ?", status, messageId);
  }

  async setLegacyAttemptsForTest(messageId: string, attempts: number, topfiAttempts?: number): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(attempts) || attempts < 0 ||
        topfiAttempts !== undefined && (!Number.isSafeInteger(topfiAttempts) || topfiAttempts < 0)) {
      throw new TypeError("invalid_attempts_fixture");
    }
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const parsedRender = parseJson(row.render);
    const render = isRecord(parsedRender) ? { ...parsedRender } : {};
    if (topfiAttempts !== undefined) {
      const currentTopfi = isRecord(render.topfi) ? { ...render.topfi } : {};
      render.topfi = { ...currentTopfi, attempts: topfiAttempts };
    }
    this.ctx.storage.sql.exec("UPDATE event SET attempts = ?, render = ? WHERE seq = ?",
      attempts, JSON.stringify(render), row.seq);
  }

  async setWebhookTargetFixtureForTest(id: string, url: string): Promise<void> {
    this.requireTestMode();
    const channelId = this.readKv("channel_id");
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)[0];
    if (!channelId || !key || !/^[A-Za-z0-9_-]{1,64}$/u.test(id)) throw new TypeError("invalid_webhook_fixture");
    const envelope = await encryptAesGcm(key.bytes, url, `${channelId}|webhook|${id}`);
    this.ctx.storage.transactionSync(() => {
      const current = this.readWebhookTargetRows().filter((target) => target.id !== id);
      current.push({ id, name: "Fixture target", host: "discord.com", kid: key.kid, ...envelope });
      this.writeKv("webhook_targets", JSON.stringify(current));
    });
  }

  async setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices: unknown[] = []): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(ruleId) || ruleId < 1 || !Array.isArray(alwaysActions) || !Array.isArray(choices)) {
      throw new TypeError("invalid_legacy_rule_fixture");
    }
    this.ctx.storage.sql.exec("UPDATE rule SET always_actions = ?, choices = ? WHERE id = ?",
      JSON.stringify(alwaysActions), JSON.stringify(choices), ruleId);
    this.invalidateRuleCache();
  }

  async setLegacyRuleConditionsForTest(ruleId: number, conditions: RuleConditions): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(ruleId) || ruleId < 1 || !isRecord(conditions) || conditions.v !== 1 ||
        !Array.isArray(conditions.all)) throw new TypeError("invalid_legacy_rule_fixture");
    this.ctx.storage.sql.exec("UPDATE rule SET conditions = ?, needs_remote = 1 WHERE id = ?",
      JSON.stringify(conditions), ruleId);
    this.invalidateRuleCache();
  }

  async setCooldownForTest(ruleId: number, scopeKey: string, untilMs: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(ruleId) || ruleId < 1 || typeof scopeKey !== "string" ||
        !Number.isSafeInteger(untilMs)) throw new TypeError("invalid_cooldown_fixture");
    this.writeCooldown({ ruleId, scopeKey, untilMs });
  }

  async installVersion11RuleFixtureForTest(rows: Array<Record<string, unknown>>, counters: string[] = []): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(rows) || !Array.isArray(counters) || rows.some((row) => !isRecord(row) ||
        !["channel.subscribe", "channel.subscription.message"].includes(String(row.event_type)) ||
        !Number.isSafeInteger(row.position) || typeof row.name !== "string" || !isRecord(row.conditions) ||
        !Array.isArray(row.always_actions) || !Array.isArray(row.choices))) throw new TypeError("invalid_rule_migration_fixture");
    this.ctx.storage.transactionSync(() => {
      const ruleColumns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(rule)").toArray();
      if (ruleColumns.some((column) => column.name === "is_legacy_fallback")) {
        this.ctx.storage.sql.exec("ALTER TABLE rule DROP COLUMN is_legacy_fallback");
      }
      this.ctx.storage.sql.exec("DELETE FROM rule WHERE event_type IN ('alertwerk.sub', 'channel.subscribe', 'channel.subscription.message')");
      for (const row of rows) this.ctx.storage.sql.exec(
        `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
           cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, updated_at,
           record_id)
         VALUES (?, ?, 1, ?, ?, NULL, ?, ?, 0, ?, ?, ?, 0, NULL, ?, ?)`,
        row.event_type, row.position, row.name, JSON.stringify(row.conditions),
        Number.isSafeInteger(row.cooldown_s) ? row.cooldown_s : 0,
        row.cooldown_scope === "user" ? "user" : "rule", row.is_fallback === true ? 1 : 0,
        JSON.stringify(row.always_actions), JSON.stringify(row.choices), Date.now(), crypto.randomUUID()
      );
      for (const counter of counters) this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, NULL, ?)",
        counter, counter, Date.now()
      );
      this.writeKv("schema_version", "11");
    });
    this.invalidateRuleCache();
  }

  async rulesForTest(eventType: string): Promise<Array<Record<string, unknown>>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE event_type = ? ORDER BY position, id", eventType)
      .toArray().map((row) => this.ruleFromRow(row) as unknown as Record<string, unknown>);
  }

  async failNextIngestAfterEventForTest(): Promise<void> {
    this.requireTestMode();
    this.shouldFailNextIngestAfterEventForTest = true;
  }

  async followWaveForTest(): Promise<{ active: boolean; ignored: number; started_at: number; below_since: number | null }> {
    this.requireTestMode();
    return this.readFollowWave();
  }

  async scheduleAlarmForTest(at: number): Promise<void> {
    this.requireTestMode();
    await this.ctx.storage.setAlarm(at);
  }

  async runAlarmForTest(deadlineMs = 8_000): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 8_000) {
      throw new TypeError("invalid_alarm_deadline_fixture");
    }
    await this.runAlarmWithDeadline(deadlineMs);
  }

  async deferFetchRequestForTest(path: string): Promise<void> {
    this.requireTestMode();
    if (!path.startsWith("/")) throw new TypeError("invalid_fetch_gate_path");
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => { resolveEntered = resolve; });
    let resolveRelease!: () => void;
    const release = new Promise<void>((resolve) => { resolveRelease = resolve; });
    this.testFetchRequestGates.push({ path, entered, resolveEntered, enteredState: false, release, resolveRelease });
    if (this.testFetchRequestGates.length === 1) this.testFetchRequestGateAborted = false;
  }

  async waitForFetchRequestForTest(): Promise<void> {
    this.requireTestMode();
    const gate = this.testFetchRequestGates.find((candidate) => !candidate.enteredState) ??
      this.testFetchRequestGates.at(-1);
    if (!gate) throw new Error("fetch_gate_not_configured");
    await gate.entered;
  }

  async fetchRequestAbortedForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.testFetchRequestGateAborted;
  }

  async alarmSuppressedForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.readKv("test_alarm_suppressed") === "true";
  }

  async resumeFetchRequestForTest(): Promise<void> {
    this.requireTestMode();
    for (const gate of this.testFetchRequestGates) gate.resolveRelease();
  }

  async getAlarmForTest(): Promise<number | null> {
    this.requireTestMode();
    return this.ctx.storage.getAlarm();
  }

  async nextWakeForTest(now: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(now)) throw new TypeError("invalid_alarm_time_fixture");
    await this.nextWake(now);
  }

  async deleteAlarmForTest(): Promise<void> {
    this.requireTestMode();
    await this.ctx.storage.deleteAlarm();
  }

  async cancelAndDrainAlarmForTest(): Promise<void> {
    this.requireTestMode();
    this.activeAlarmController?.abort(new Error("test_cleanup"));
    this.resumeTestPauses();
    const work = this.activeAlarmWork;
    if (work) await work.catch(() => undefined);
    await this.ctx.storage.deleteAlarm();
  }

  closeSocketsForTest(): void {
    this.requireTestMode();
    for (const socket of this.ctx.getWebSockets()) {
      closeSocket(socket, "test_cleanup");
      this.webSocketClose(socket);
    }
  }

  private resumeTestPauses(): void {
    this.topfiConnectionSaturatedForTest = false;
    for (const budget of this.topfiConnectionBudgetsForTest) {
      this.releaseTestPauseResolvers(budget.connectionWaiters);
    }
    this.topfiPostSecretPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiPostSecretPauseResolversForTest);
    this.topfiConfigurationSecretPauseEnabledForTest = false;
    for (const gate of this.testFetchRequestGates.splice(0)) {
      gate.resolveEntered();
      gate.resolveRelease();
    }
    this.releaseTestPauseResolvers(this.topfiConfigurationSecretPauseResolversForTest);
    this.topfiPostSendPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiPostSendPauseResolversForTest);
    this.topfiStatusPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiStatusPauseResolversForTest);
    this.topfiPostResponsePauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiPostResponsePauseResolversForTest);
  }

  private releaseTestPauseResolvers(resolvers: Array<() => void>): void {
    for (const resolve of resolvers.splice(0)) resolve();
  }

  private waitForTestPause(resolvers: Array<() => void>, signal?: AbortSignal | null): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const cleanup = (): void => signal?.removeEventListener("abort", onAbort);
      const resume = (): void => { cleanup(); resolve(); };
      const onAbort = (): void => {
        const index = resolvers.indexOf(resume);
        if (index >= 0) resolvers.splice(index, 1);
        cleanup();
        reject(signal?.reason instanceof Error ? signal.reason : new Error("request_aborted"));
      };
      if (signal?.aborted) { onAbort(); return; }
      resolvers.push(resume);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private startManualTestWork<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const work = operation(controller.signal);
    this.pendingManualTestWork.add(work);
    this.manualTestAbortControllers.set(work, controller);
    const forget = (): void => {
      this.pendingManualTestWork.delete(work);
      this.manualTestAbortControllers.delete(work);
    };
    void work.then(forget, forget);
    return work;
  }

  private createManualTestFetcher(signal: AbortSignal): ActionFetcher {
    return (input, init, beforeDispatch) => this.fetcher(input,
      this.withManualTestSignal(input, init, signal), beforeDispatch);
  }

  private withManualTestSignal(input: RequestInfo | URL, init: RequestInit | undefined,
    signal: AbortSignal): RequestInit {
    const sourceSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return { ...init, signal: sourceSignal ? AbortSignal.any([sourceSignal, signal]) : signal };
  }

  async drainBackgroundWorkForTest(): Promise<void> {
    this.requireTestMode();
    while (this.pendingBackgroundWork.size > 0) {
      await Promise.allSettled([...this.pendingBackgroundWork]);
    }
  }

  async drainManualOperationsForTest(): Promise<void> {
    this.requireTestMode();
    for (const controller of this.manualTestAbortControllers.values()) {
      controller.abort(new Error("test_cleanup"));
    }
    this.resumeTestPauses();
    while (this.pendingManualTestWork.size > 0) {
      await Promise.allSettled([...this.pendingManualTestWork]);
    }
  }

  async suppressPendingEvalAlarmForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    this.writeKv("test_pending_eval_alarm_suppressed", suppress ? "true" : "false");
  }

  async suppressFxAlarmForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    this.writeKv("test_fx_alarm_suppressed", suppress ? "true" : "false");
  }

  async suppressAlarmsForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    await this.setAlarmSuppressionForTest(suppress);
    if (suppress) await this.cancelAndDrainAlarmForTest();
  }

  async setAlarmSuppressionForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    if (suppress !== this.testAlarmSuppressionSetForTest) {
      this.testAlarmSuppressionSetForTest = suppress;
      this.testAlarmSuppressionCount = Math.max(0, this.testAlarmSuppressionCount + (suppress ? 1 : -1));
    }
    this.writeKv("test_alarm_suppressed", this.testAlarmSuppressionCount > 0 ? "true" : "false");
  }

  async expireCategoryCacheForTest(): Promise<void> {
    this.requireTestMode();
    const state = parseJson(this.readKv("channel_state"));
    if (!isRecord(state) || !isRecord(state.category)) throw new TypeError("category_cache_missing");
    this.writeKv("channel_state", JSON.stringify({ ...state, category_fetched_at: Date.now() - CATEGORY_CACHE_TTL_MS - 1 }));
  }

  async expireAccountAgeCacheForTest(userId: string): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId)) throw new TypeError("invalid_user_id_fixture");
    const result = this.ctx.storage.sql.exec(
      "UPDATE user_cache SET account_age_fetched_at = ? WHERE user_id = ?",
      Date.now() - ACCOUNT_AGE_CACHE_TTL_MS - 1, userId);
    if (result.rowsWritten === 0) throw new TypeError("account_age_cache_missing");
  }

  ownerHelloAtForTest(role: SocketAttachment["role"]): number | null {
    this.requireTestMode();
    const owner = this.getOwner(role);
    return owner ? readAttachment(owner).helloAt : null;
  }

  async setAutoResponseFreshnessForTest(helloAt: number, fresh: boolean): Promise<void> {
    this.requireTestMode();
    this.autoResponseTimestampsForTest.set(helloAt, new Date(Date.now() - (fresh ? 0 : 90_001)));
  }

  async trim(now: number): Promise<number> {
    return this.trimRows(now);
  }

  async userCacheCleanupRowsExaminedForTest(): Promise<number> {
    this.requireTestMode();
    return this.userCacheCleanupRowsExamined;
  }

  async comboWindowReadsForTest(): Promise<number> {
    this.requireTestMode();
    return this.comboWindowReadCount;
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
      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO user_list (name, system, record_id) VALUES ('blocklist', 1, ?)",
        crypto.randomUUID());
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
      this.writeKv("voice_default", JSON.stringify({ provider: "google", voice: DEFAULT_GOOGLE_TTS_VOICE }));
      this.writeKv("block_terms", "[]");
      this.writeKv("topfi", JSON.stringify({ enabled: false, embed: { x: 1245, foot: 818, size: 510, subtitles: true } }));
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

  async runMigrationsForTest(scheduleAuxReconcile = true): Promise<void> {
    this.requireTestMode();
    this.runMigrations();
    const channelId = this.readKv("channel_id");
    if (scheduleAuxReconcile && channelId && this.isActivated() && !this.isSuspended()) {
      await this.schedulePendingAuxEventSubReconcile();
    }
  }

  async setSubStateForTest(rows: Array<{ user_id: string; login?: string | null; tier: "1000" | "2000" | "3000";
    source: "paid" | "gift" | "prime"; ended_at?: number | null; updated_at: number; source_event_at?: number;
    baseline_generation?: number }>): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(rows) || !rows.every((row) => isRecord(row) && isTwitchId(row.user_id) &&
        ["1000", "2000", "3000"].includes(row.tier) && ["paid", "gift", "prime"].includes(row.source) &&
        (row.ended_at === undefined || row.ended_at === null || Number.isSafeInteger(row.ended_at)) &&
        Number.isSafeInteger(row.updated_at) &&
        (row.source_event_at === undefined || Number.isSafeInteger(row.source_event_at)) &&
        (row.baseline_generation === undefined || Number.isSafeInteger(row.baseline_generation) &&
          row.baseline_generation >= 0))) {
      throw new TypeError("invalid_sub_state_fixture");
    }
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM sub_state");
      this.ctx.storage.sql.exec("DELETE FROM sub_transition");
      for (const row of rows) this.ctx.storage.sql.exec(
        `INSERT INTO sub_state
         (user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        row.user_id, typeof row.login === "string" ? row.login : null, row.tier, row.source,
        row.ended_at ?? null, row.updated_at, row.source_event_at ?? row.updated_at, row.baseline_generation ?? 0
      );
    });
  }

  async setSubMergeForTest(userId: string, firstReceivedAt: number, messageId: string): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId) || !Number.isSafeInteger(firstReceivedAt) || typeof messageId !== "string" ||
        messageId.length < 1 || messageId.length > 128) throw new TypeError("invalid_sub_merge_fixture");
    this.ctx.storage.sql.exec(
      `INSERT INTO sub_merge (user_id, first_received_at, message_id) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET first_received_at = excluded.first_received_at,
        message_id = excluded.message_id`, userId, firstReceivedAt, messageId
    );
  }

  async subStateForTest(): Promise<Array<{ user_id: string; login: string | null; tier: string; source: string;
    ended_at: number | null; updated_at: number; source_event_at: number; baseline_generation: number }>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ user_id: string; login: string | null; tier: string; source: string;
      ended_at: number | null; updated_at: number; source_event_at: number; baseline_generation: number }>(
      "SELECT user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation " +
        "FROM sub_state ORDER BY user_id"
    ).toArray();
  }

  async subSnapshotForTest(): Promise<Record<string, unknown> | null> {
    this.requireTestMode();
    const snapshot = parseJson(this.readKv("sub_snapshot"));
    return isRecord(snapshot) ? snapshot : null;
  }

  async refreshSubSnapshotForTest(now = Date.now(), deadlineAt = now + 8_000): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt, activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    await this.refreshSubSnapshot(now, fetcher, budget, true);
    this.lastTickRequestCount = budget.requestCount;
  }

  async processSubscriptionEndReconciliationsForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt: now + 8_000,
      activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    await this.processSubscriptionEndReconciliations(now, fetcher, budget);
    this.lastTickRequestCount = budget.requestCount;
  }

  async processSubscriptionMessageReconciliationsForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt: now + 8_000,
      activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    await this.processSubscriptionMessageReconciliations(now, fetcher, budget);
    this.lastTickRequestCount = budget.requestCount;
  }

  async scheduleSubSnapshotForTest(now = Date.now(), deadlineAt = now + 8_000): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt, activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    this.scheduleSubSnapshotRefresh(now, fetcher, budget, true);
  }

  async waitForSubSnapshotForTest(): Promise<void> {
    this.requireTestMode();
    await this.subSnapshotTask;
  }

  async setConfigForTest(patch: Record<string, unknown>): Promise<void> {
    this.requireTestMode();
    if (!isRecord(patch)) throw new TypeError("invalid_config_fixture");
    const current = parseJson(this.readKv("config"));
    this.writeKv("config", JSON.stringify({ ...(isRecord(current) ? current : {}), ...patch }));
  }

  async setMediaUsageForTest(count: number, bytes: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(count) || count < 0 || count > 100 || !Number.isSafeInteger(bytes) || bytes < 0) {
      throw new TypeError("invalid_media_usage_fixture");
    }
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM media WHERE r2_key NOT LIKE 'default/%'");
      for (let index = 0; index < count; index += 1) {
        const allocated = index === count - 1 ? bytes - Math.floor(bytes / count) * (count - 1) : Math.floor(bytes / count);
        this.ctx.storage.sql.exec(
          `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
           VALUES (?, 'image', 'image/png', ?, NULL, NULL, NULL, ?, ?)`,
          `c/fixture/media/quota-${String(index)}`, allocated, `Quota fixture ${String(index)}`, Date.now()
        );
      }
    });
  }

  async rowCountsForTest(): Promise<Record<string, number>> {
    this.requireTestMode();
    const tables = ["event", "seen_id", "recent", "stat", "cooldown", "sub_seen", "sub_merge",
      "sub_message_reconcile", "sub_state",
      "sub_notice", "sub_transition", "raider", "list_member"];
    return Object.fromEntries(tables.map((table) => [table, this.ctx.storage.sql.exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM ${table}`
    ).one().count]));
  }

  async seenSequencesForTest(): Promise<Array<{ message_id: string; arrival_seq: number }>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ message_id: string; arrival_seq: number }>(
      "SELECT message_id, arrival_seq FROM seen_id ORDER BY seen_at, message_id"
    ).toArray();
  }

  async migration10SeenBackfillPlanForTest(): Promise<string[]> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ detail: string }>(
      `EXPLAIN QUERY PLAN ${MIGRATION10_SEEN_ID_BACKFILL_SQL}`
    ).toArray().map((row) => row.detail);
  }

  async barrierEdgesForTest(): Promise<Array<{ dependentSeq: number; predecessorSeq: number }>> {
    this.requireTestMode();
    const edges: Array<{ dependentSeq: number; predecessorSeq: number }> = [];
    const events = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE plan IS NOT NULL"
    ).toArray();
    for (const event of events) {
      const plan = parseJson(event.plan);
      if (!isRecord(plan)) continue;
      for (const key of ["defer_until_seq", "merge_blocked_seq", "cooldown_blocked_seq",
        "defer_until_end_seq"]) {
        if (Number.isSafeInteger(plan[key])) {
          edges.push({ dependentSeq: event.seq, predecessorSeq: plan[key] as number });
        }
      }
    }
    const endReconciliations = this.ctx.storage.sql.exec<{ seq: number; defer_until_seq: number | null }>(
      "SELECT seq, defer_until_seq FROM sub_end_reconcile WHERE defer_until_seq IS NOT NULL"
    ).toArray();
    for (const reconciliation of endReconciliations) {
      edges.push({ dependentSeq: reconciliation.seq, predecessorSeq: reconciliation.defer_until_seq! });
    }
    const messageReconciliations = this.ctx.storage.sql.exec<{ arrival_seq: number; defer_until_seq: number | null }>(
      "SELECT arrival_seq, defer_until_seq FROM sub_message_reconcile WHERE defer_until_seq IS NOT NULL"
    ).toArray();
    for (const reconciliation of messageReconciliations) {
      edges.push({ dependentSeq: reconciliation.arrival_seq, predecessorSeq: reconciliation.defer_until_seq! });
    }
    return edges;
  }

  async arrivalSequencesForTest(): Promise<{ seen: number[]; events: number[]; reconciliations: number[];
    invalidEventReferences: number }> {
    this.requireTestMode();
    const seenRows = this.ctx.storage.sql.exec<{ arrival_seq: number }>(
      "SELECT arrival_seq FROM seen_id"
    ).toArray();
    const eventRows = this.ctx.storage.sql.exec<{ seq: number }>("SELECT seq FROM event").toArray();
    const reconcileRows = this.ctx.storage.sql.exec<{ seq: number }>(
      `SELECT seq FROM sub_end_reconcile UNION ALL
       SELECT arrival_seq AS seq FROM sub_message_reconcile UNION ALL
       SELECT arrival_seq AS seq FROM sub_notice`
    ).toArray();
    const invalidEventReferences = this.ctx.storage.sql.exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM seen_id
       JOIN event ON event.message_id = seen_id.message_id
       WHERE seen_id.arrival_seq <> event.seq`
    ).one().count;
    return { seen: seenRows.map((row) => row.arrival_seq), events: eventRows.map((row) => row.seq),
      reconciliations: reconcileRows.map((row) => row.seq), invalidEventReferences };
  }

  async totalSqlRowsWrittenForTest(): Promise<number> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ total: number }>("SELECT total_changes() AS total").one().total;
  }

  async eventSubRetryForTest(): Promise<Record<string, unknown> | null> {
    this.requireTestMode();
    const retry = parseJson(this.readKv("eventsub_reconcile_retry"));
    return isRecord(retry) ? retry : null;
  }

  async migrationAuxEventSubReconcilePendingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.readKv(MIGRATION10_AUX_RECONCILE_KEY) === "true";
  }

  async setEventSubRetryForTest(attempt: number, delayMs: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(attempt) || attempt < 0 || attempt > EVENTSUB_RECONCILE_DELAYS.length ||
        !Number.isSafeInteger(delayMs) || delayMs < 0) throw new TypeError("invalid_eventsub_retry_fixture");
    const generation = readGeneration(this.readKv("eventsub_retry_generation")) + 1;
    this.writeKv("eventsub_retry_generation", String(generation));
    this.writeKv("eventsub_reconcile_retry", JSON.stringify({ attempt, nextAt: Date.now() + delayMs,
      reason: "fixture", generation }));
    await this.nextWake();
  }

  async queueEventSubReconcileForTest(): Promise<void> {
    this.requireTestMode();
    await this.queueEventSubReconcile();
  }

  forgetEventSubLeaseOwnerForTest(): void {
    this.requireTestMode();
    this.eventSubReconcileOwner = null;
  }

  async insertFixtureEvents(options: FixtureEventOptions): Promise<{ seqs: number[]; rejected: boolean }> {
    this.requireTestMode();
    if (!Number.isInteger(options.count) || options.count < 0 || options.count > 1_000 ||
        (options.priority !== undefined && options.priority !== 0 && options.priority !== 1)) {
      throw new RangeError("fixture_count");
    }
    const seqs: number[] = [];
    try {
      this.ctx.storage.transactionSync(() => {
        for (let index = 0; index < options.count; index += 1) {
          const nextSeq = this.nextArrivalSequence();
          const messageId = `fixture-${nextSeq}`;
          this.ctx.storage.sql.exec(
          `INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, phase,
              started_seen, deadline_at, next_try_at, fx_pending, fx_due_at, payload, priority)
             VALUES (?, ?, 'alertwerk.test', '1', ?, 0, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
            nextSeq, messageId, options.receivedAt ?? 0, options.status, options.phase ?? null,
            options.startedSeen ? 1 : 0, options.deadlineAt ?? null, options.nextTryAt ?? null,
            options.fxPending ? 1 : 0, options.fxDueAt ?? null, options.priority ?? 0
          );
          if (options.seen) this.ctx.storage.sql.exec(
            "INSERT INTO seen_id (message_id, seen_at, arrival_seq) VALUES (?, ?, ?)",
            messageId, options.seenAt ?? options.receivedAt ?? Date.now(), nextSeq
          );
          seqs.push(nextSeq);
        }
      });
      return { seqs, rejected: false };
    } catch {
      return { seqs: [], rejected: true };
    }
  }

  private runMigrations(): boolean {
    const kvExists = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'"
    ).toArray().length > 0;
    const storedVersion = Number(kvExists ? this.readKv("schema_version") ?? 0 : 0);
    if (!Number.isSafeInteger(storedVersion) || storedVersion < 0 || storedVersion > SCHEMA_VERSION) {
      throw new Error("invalid_schema_version");
    }
    let versionTenApplied = false;
    runVersionedMigrations(storedVersion, MIGRATIONS, (migration) => {
      const applyMigration = (): void => {
        for (const statement of migration.statements) this.ctx.storage.sql.exec(statement);
        if (migration.version === 12) {
          const beforeTypes = this.eventSubTypes();
          this.migrateRuleModelV12();
          if (eventSubTypesChanged(beforeTypes, this.eventSubTypes())) {
            this.writeKv(MIGRATION10_AUX_RECONCILE_KEY, "true");
          }
        }
        if (migration.version === 13 && !this.ctx.storage.sql.exec<{ name: string }>(
          "PRAGMA table_info(sub_message_reconcile)"
        ).toArray().some((column) => column.name === "confirm_transition_at")) {
          this.ctx.storage.sql.exec(
            "ALTER TABLE sub_message_reconcile ADD COLUMN confirm_transition_at INTEGER"
          );
        }
        this.writeKv("schema_version", String(migration.version));
      };
      if (migration.version === 12) this.applySubscriptionCoverageChange(Date.now(), applyMigration);
      else this.ctx.storage.transactionSync(applyMigration);
      if (migration.version === 10) versionTenApplied = true;
    });
    return versionTenApplied;
  }

  private migrateRuleModelV12(): void {
    const ruleColumns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(rule)").toArray();
    if (!ruleColumns.some((column) => column.name === "is_legacy_fallback")) {
      this.ctx.storage.sql.exec("ALTER TABLE rule ADD COLUMN is_legacy_fallback INTEGER NOT NULL DEFAULT 0");
    }
    const storedRules = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule ORDER BY event_type, position, id")
      .toArray();
    for (const row of storedRules) {
      const alwaysValue = parseJson(row.always_actions);
      const always = Array.isArray(alwaysValue) ? alwaysValue : [];
      const playback = always.find((action) => isRecord(action) && (action.type === "alert" || action.type === "topfi"));
      if (!playback) continue;
      const remaining = always.filter((action) => !(isRecord(action) && (action.type === "alert" || action.type === "topfi")));
      const choicesValue = parseJson(row.choices);
      const choices = Array.isArray(choicesValue) ? choicesValue : [];
      const migratedChoices = choices.length === 0 ? [{ weight_pct: 100, actions: [playback] }] : choices.map((choice) => {
        if (!isRecord(choice) || !Array.isArray(choice.actions)) return choice;
        const hasPlayback = choice.actions.some((action) => isRecord(action) &&
          (action.type === "alert" || action.type === "topfi"));
        return hasPlayback ? choice : { ...choice, actions: [...choice.actions, playback] };
      });
      this.ctx.storage.sql.exec("UPDATE rule SET always_actions = ?, choices = ? WHERE id = ?",
        JSON.stringify(remaining), JSON.stringify(migratedChoices), row.id);
    }

    const sourceRows = this.ctx.storage.sql.exec<RuleSqlRow>(
      `SELECT * FROM rule WHERE event_type IN ('channel.subscribe', 'channel.subscription.message')
       ORDER BY event_type, position, id`
    ).toArray();
    const subscribeFallback = sourceRows.find((row) => row.event_type === "channel.subscribe" && row.is_fallback === 1);
    const resubFallback = sourceRows.find((row) => row.event_type === "channel.subscription.message" && row.is_fallback === 1);
    let distinctResubFallback: RuleSqlRow | undefined;
    if (resubFallback) {
      if (subscribeFallback && sameRuleEffect(subscribeFallback, resubFallback)) {
        this.ctx.storage.sql.exec(
          `INSERT INTO cooldown (rule_id, scope_key, until_ms)
           SELECT ?, scope_key, until_ms FROM cooldown WHERE rule_id = ? AND until_ms > ?
           ON CONFLICT(rule_id, scope_key) DO UPDATE SET until_ms = MAX(cooldown.until_ms, excluded.until_ms)`,
          subscribeFallback.id, resubFallback.id, Date.now()
        );
        this.ctx.storage.sql.exec("DELETE FROM rule WHERE id = ?", resubFallback.id);
      } else {
        this.ctx.storage.sql.exec("UPDATE rule SET is_fallback = 0, is_legacy_fallback = 1 WHERE id = ?",
          resubFallback.id);
        distinctResubFallback = resubFallback;
      }
    }

    const currentRows = this.ctx.storage.sql.exec<RuleSqlRow>(
      `SELECT * FROM rule WHERE event_type IN ('channel.subscribe', 'channel.subscription.message')
       ORDER BY event_type, position, id`
    ).toArray();
    const ordered = currentRows.filter((row) => row.is_fallback !== 1 && row.id !== distinctResubFallback?.id)
      .sort((left, right) => left.position - right.position ||
        Number(left.event_type !== "channel.subscribe") - Number(right.event_type !== "channel.subscribe") || left.id - right.id);
    const artCondition = (kind: "new" | "renewal"): { field: string; op: string; value: string } =>
      ({ field: "ctx.sub_kind", op: "eq", value: kind });
    const addArtCondition = (row: RuleSqlRow, kind: "new" | "renewal"): string => {
      const parsed = parseJson(row.conditions);
      const conditions = isRecord(parsed) && parsed.v === 1 && Array.isArray(parsed.all)
        ? { ...parsed, all: [...parsed.all] } : { v: 1, all: [] as unknown[] };
      if (!conditions.all.some((condition) => isRecord(condition) && condition.field === "ctx.sub_kind" &&
          condition.op === "eq" && condition.value === kind)) conditions.all.push(artCondition(kind));
      return JSON.stringify(conditions);
    };
    for (const row of currentRows) {
      const isSubscribe = row.event_type === "channel.subscribe";
      const isFallback = row.is_fallback === 1;
      const isDistinctFallback = row.id === distinctResubFallback?.id;
      const shouldKeepFallback = isSubscribe && isFallback;
      if (isFallback && !shouldKeepFallback && !isDistinctFallback) {
        this.ctx.storage.sql.exec("UPDATE rule SET event_type = ? WHERE id = ?", "alertwerk.sub", row.id);
        continue;
      }
      const shouldBeConditionalResubFallback = isDistinctFallback ||
        !subscribeFallback && !isSubscribe && isFallback;
      const conditions = shouldKeepFallback ? row.conditions : addArtCondition(row, isSubscribe ? "new" : "renewal");
      if (shouldBeConditionalResubFallback) {
        this.ctx.storage.sql.exec("UPDATE rule SET event_type = ?, is_fallback = 0, conditions = ? WHERE id = ?",
          "alertwerk.sub", conditions, row.id);
      } else {
        this.ctx.storage.sql.exec("UPDATE rule SET event_type = ?, conditions = ? WHERE id = ?",
          "alertwerk.sub", conditions, row.id);
      }
    }

    const combinedFallback = subscribeFallback ?? (resubFallback && !distinctResubFallback ? resubFallback : undefined);
    const ordinaryIds = ordered.map((row) => row.id);
    if (distinctResubFallback) ordinaryIds.push(distinctResubFallback.id);
    ordinaryIds.forEach((id, position) => this.ctx.storage.sql.exec(
      "UPDATE rule SET position = ? WHERE id = ?", position, id));
    if (combinedFallback) this.ctx.storage.sql.exec(
      "UPDATE rule SET position = ? WHERE id = ?", ordinaryIds.length, combinedFallback.id);

    const migratedRows = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule ORDER BY id").toArray();
    const referencedCounters = new Set<string>();
    for (const row of migratedRows) {
      const always = parseJson(row.always_actions);
      const choices = parseJson(row.choices);
      const actions = [
        ...(Array.isArray(always) ? always : []),
        ...(Array.isArray(choices) ? choices.flatMap((choice) => isRecord(choice) && Array.isArray(choice.actions)
          ? choice.actions : []) : [])
      ];
      for (const action of actions) {
        if (!isRecord(action)) continue;
        const name = action.type === "counter" ? action.counter
          : action.type === "ignore" ? action.count_as : null;
        if (typeof name === "string" && isCounterName(name)) referencedCounters.add(name);
      }
    }
    for (const name of referencedCounters) {
      if (this.counterNameIsReserved(name)) continue;
      const current = this.readCounter(name);
      const label = current?.label.trim() ? current.label : this.automaticCounterLabel(name);
      if (current) {
        if (!current.label.trim()) {
          this.ctx.storage.sql.exec("UPDATE counter SET label = ? WHERE name = ? AND trim(label) = ''", label, name);
        }
      } else {
        this.ctx.storage.sql.exec(
          `INSERT OR IGNORE INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, NULL, ?)`,
          name, label, Date.now()
        );
      }
    }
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
    const actionsByType = new Map<RuleEventType, { actions: unknown[]; cooldown: number; scope: "rule" | "user" }>();
    actionsByType.set("channel.raid", { actions: [{ type: "alert", alert_id: raidId }], cooldown: 600, scope: "user" });
    actionsByType.set("channel.follow", { actions: [{ type: "alert", alert_id: standardId }], cooldown: 86_400, scope: "user" });
    actionsByType.set("alertwerk.follow_wave", { actions: [{ type: "alert", alert_id: waveId }], cooldown: 0, scope: "rule" });
    for (const type of EVENT_TYPES_TO_SEED) {
      if (!actionsByType.has(type)) {
        const shouldIgnore = type === "channel.shoutout.create" || type === "channel.hype_train.progress" ||
          type === "channel.chat.message";
        actionsByType.set(type, {
          actions: shouldIgnore ? [{ type: "ignore", count_as: null }] : [{ type: "alert", alert_id: standardId }],
          cooldown: type === "channel.chat.message" ? 5 : 0,
          scope: "rule"
        });
      }
    }
    for (const [eventType, seed] of actionsByType) {
      const playbackActions = seed.actions.filter(isRulePlaybackAction);
      const alwaysActions = seed.actions.filter((action) => !isRulePlaybackAction(action));
      const choices = playbackActions.length > 0 ? [{ weight_pct: 100, actions: playbackActions }] : [];
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO rule
         (event_type, position, enabled, name, conditions, cooldown_s, cooldown_scope, is_fallback,
           always_actions, choices, updated_at, record_id)
         VALUES (?, ?, 1, 'Sonst', '{"v":1,"all":[]}', ?, ?, 1, ?, ?, ?, ?)`,
        eventType, eventType === "channel.bits.use" ? 1 : 0, seed.cooldown, seed.scope, JSON.stringify(alwaysActions),
        JSON.stringify(choices), now, crypto.randomUUID()
      );
    }
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO rule
        (event_type, position, enabled, name, conditions, cooldown_s, cooldown_scope, is_fallback,
         always_actions, choices, updated_at, record_id)
       VALUES ('channel.bits.use', 0, 1, 'Cheer-Duplikat ignorieren',
         '{"v":1,"all":[{"field":"twitch.type","op":"eq","value":"cheer"}]}', 0, 'rule', 0,
         '[{"type":"ignore","count_as":null}]', '[]', ?, ?)`, now, crypto.randomUUID()
    );
  }

  private insertAlert(name: string, doc: AlertDocument, now: number): number {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)",
      name, JSON.stringify(doc), now, crypto.randomUUID()
    );
    return this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM alert WHERE name = ?", name).toArray()[0]!.id;
  }

  private async copyDefaultAsset(key: string, mime: string): Promise<number> {
    const existing = await this.env.MEDIA.get(key);
    if (existing) return existing.size;
    const asset = await this.env.ASSETS.fetch(`https://alertwerk-assets.invalid/${key}`);
    if (!asset.ok) throw new Error(`Missing starter asset: ${key} (${asset.status})`);
    const bytes = await asset.arrayBuffer();
    await this.env.MEDIA.put(key, bytes, { httpMetadata: { contentType: mime } });
    return bytes.byteLength;
  }

  private readSubSnapshot(): SubSnapshotState {
    const state = parseJson(this.readKv("sub_snapshot"));
    return isRecord(state) ? state as SubSnapshotState : {};
  }

  private writeSubSnapshot(state: SubSnapshotState): void {
    this.writeKv("sub_snapshot", JSON.stringify(state));
  }

  private invalidateSubSnapshotBaseline(now: number): void {
    this.ctx.storage.transactionSync(() => this.invalidateSubSnapshotBaselineInTransaction(now));
  }

  private invalidateSubSnapshotBaselineInTransaction(now: number): void {
    const state = this.readSubSnapshot();
    const generation = Number.isSafeInteger(state.generation) && state.generation! >= 0
      ? state.generation! + 1 : 1;
    this.ctx.storage.sql.exec(
      `UPDATE sub_state SET ended_at = ?, ended_event_at = NULL, updated_at = ?
       WHERE ended_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM event AS held WHERE held.user_id = sub_state.user_id
           AND held.status = 'pending_eval' AND held.is_test = 0
           AND held.event_type IN ('channel.subscribe','channel.subscription.message')
           AND json_extract(held.plan, '$.sub_family_barrier') = 1)`,
      now - SUB_SWITCH_GRACE_MS - 1, now
    );
    this.writeSubSnapshot({ generation, baseline_stale: true, next_at: now + 2 });
  }

  private subSnapshotGeneration(): number {
    const generation = this.readSubSnapshot().generation;
    return Number.isSafeInteger(generation) && generation! >= 0 ? generation! : 0;
  }

  private subscriptionBaselineGenerationForPlan(plan: unknown): number {
    const storedPlan = typeof plan === "string" ? parseJson(plan) : plan;
    const generation = isRecord(storedPlan) ? storedPlan.sub_baseline_generation : undefined;
    return Number.isSafeInteger(generation) && (generation as number) >= 0
      ? generation as number : 0;
  }

  private recordSubTransition(userId: string, tier: string, source: string, transitionAt: number,
    baselineGeneration: number): void {
    if (!isSubscriptionTier(tier) || !["paid", "gift", "prime"].includes(source)) return;
    this.ctx.storage.sql.exec(
      `INSERT INTO sub_transition
       (user_id, previous_tier, previous_source, transition_at, expires_at, baseline_generation)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET previous_tier = excluded.previous_tier,
         previous_source = excluded.previous_source, transition_at = excluded.transition_at,
         expires_at = excluded.expires_at, baseline_generation = excluded.baseline_generation
       WHERE sub_transition.baseline_generation <> excluded.baseline_generation
         OR sub_transition.expires_at <= excluded.transition_at`,
      userId, tier, source, transitionAt, transitionAt + SUB_SWITCH_GRACE_MS, baselineGeneration
    );
  }

  private subscriptionComparisonBaseline(userId: string, eventAt: number, now: number,
    baselineGeneration: number): { tier: SubscriptionTier; source: string; active: boolean } | null {
    const current = this.ctx.storage.sql.exec<{ tier: string; source: string; ended_at: number | null;
      ended_event_at: number | null; baseline_generation: number }>(
      "SELECT tier, source, ended_at, ended_event_at, baseline_generation FROM sub_state WHERE user_id = ?", userId
    ).toArray()[0];
    if (!current || current.baseline_generation !== baselineGeneration || !isSubscriptionTier(current.tier)) return null;
    const transition = this.ctx.storage.sql.exec<{ previous_tier: SubscriptionTier; previous_source: string;
      expires_at: number }>(
      `SELECT previous_tier, previous_source, expires_at FROM sub_transition
       WHERE user_id = ? AND baseline_generation = ? AND expires_at > ?`,
      userId, baselineGeneration, eventAt
    ).toArray()[0];
    const tier = transition?.previous_tier ?? current.tier as SubscriptionTier;
    const source = transition?.previous_source ?? current.source;
    const endingPrior = this.ctx.storage.sql.exec<{ tier: string; is_gift: number; source_event_at: number }>(
      `SELECT tier, is_gift, source_event_at FROM sub_end_reconcile
       WHERE user_id = ? AND defer_until_seq IS NULL AND baseline_generation = ? AND source_event_at < ?`,
      userId, baselineGeneration, eventAt
    ).toArray()[0];
    const priorEndedBeforePurchase = endingPrior?.tier === tier &&
      (endingPrior.is_gift === 1) === (source === "gift") &&
      eventAt - endingPrior.source_event_at > SUB_SWITCH_GRACE_MS;
    const active = !priorEndedBeforePurchase && (current.ended_event_at !== null
      ? eventAt - current.ended_event_at <= SUB_SWITCH_GRACE_MS
      : transition !== undefined || current.ended_at === null || current.ended_at > now - SUB_SWITCH_GRACE_MS);
    return { tier, source, active };
  }

  private subSnapshotNextAt(now: number): number | null {
    if (this.appTokenOnly || this.env.TEST_MODE === "1" || !this.isActivated() || this.isSuspended()) return null;
    const state = this.readSubSnapshot();
    if (Number.isSafeInteger(state.run_at)) return Number.isSafeInteger(state.next_at) ? state.next_at! : now;
    if (Number.isSafeInteger(state.next_at)) return state.next_at!;
    if (Number.isSafeInteger(state.done_at)) return state.done_at! + SUB_SNAPSHOT_INTERVAL_MS;
    return now;
  }

  private async refreshSubSnapshot(now: number, fetcher: typeof fetch, budget?: TickFetchBudget,
    forceInTest = false): Promise<void> {
    const channelId = this.readKv("channel_id");
    if (!channelId || this.appTokenOnly || this.env.TEST_MODE === "1" && !forceInTest ||
        !this.isActivated() || this.isSuspended()) return;
    const state = this.readSubSnapshot();
    const generation = Number.isSafeInteger(state.generation) && state.generation! >= 0 ? state.generation! : 0;
    const generationField = generation > 0 ? { generation } : {};
    const baselineIsStale = state.baseline_stale === true;
    const baselineStaleField = baselineIsStale ? { baseline_stale: true } : {};
    if (Number.isSafeInteger(state.next_at) && state.next_at! > now) return;
    if (!Number.isSafeInteger(state.run_at) && Number.isSafeInteger(state.done_at) &&
        state.done_at! + SUB_SNAPSHOT_INTERVAL_MS > now && !Number.isSafeInteger(state.next_at)) return;

    const doneAt = Number.isSafeInteger(state.done_at) ? state.done_at : undefined;
    const storedToken = await this.readUserToken(channelId);
    if (this.subSnapshotGeneration() !== generation) return;
    if (!storedToken) {
      this.writeSubSnapshot({ ...generationField, ...baselineStaleField,
        ...(doneAt === undefined ? {} : { done_at: doneAt }),
        next_at: now + SUB_SNAPSHOT_RETRY_MS });
      return;
    }
    if (!storedToken.scopes.includes("channel:read:subscriptions")) {
      this.writeSubSnapshot({ ...generationField, ...baselineStaleField,
        ...(doneAt === undefined ? {} : { done_at: doneAt }),
        next_at: now + 24 * 60 * 60_000 });
      return;
    }
    if (!this.env.TWITCH_CLIENT_ID) {
      this.writeSubSnapshot({ ...generationField, ...baselineStaleField,
        ...(doneAt === undefined ? {} : { done_at: doneAt }),
        next_at: now + SUB_SNAPSHOT_RETRY_MS });
      return;
    }

    const runAt = Number.isSafeInteger(state.run_at) ? state.run_at! : now;
    let cursor = Number.isSafeInteger(state.run_at) && typeof state.cursor === "string" ? state.cursor : null;
    let deferrals = Number.isSafeInteger(state.deferrals) && state.deferrals! > 0 ? state.deferrals! : 0;
    const heldSubscriptionUsers = new Set<string>(Number.isSafeInteger(state.run_at) && Array.isArray(state.held_users)
      ? state.held_users.filter(isTwitchId) : []);
    const runningState = (): SubSnapshotState => ({ ...generationField, ...baselineStaleField,
      ...(doneAt === undefined ? {} : { done_at: doneAt }),
      run_at: runAt, cursor, next_at: now, ...(deferrals > 0 ? { deferrals } : {}),
      ...(heldSubscriptionUsers.size > 0 ? { held_users: [...heldSubscriptionUsers] } : {}) });
    const deferSnapshot = (): void => {
      deferrals += 1;
      const delay = deferrals >= 3 ? SUB_SNAPSHOT_RETRY_MS : 1_000;
      this.writeSubSnapshot({ ...runningState(), next_at: now + delay });
    };
    this.writeSubSnapshot(runningState());
    try {
      for (let pageIndex = 0; pageIndex < SUB_SNAPSHOT_PAGES_PER_TICK; pageIndex += 1) {
        if (budget && budget.deadlineAt - Date.now() < 2_500) {
          deferSnapshot();
          return;
        }
        let deferredByBudget = false;
        const page = await this.withUserAccessToken((token) => {
          if (budget && budget.deadlineAt - Date.now() < 2_500) {
            deferredByBudget = true;
            throw new Error("sub_snapshot_budget_deferred");
          }
          return getSubscriptionsPage(token, this.env.TWITCH_CLIENT_ID!, channelId, cursor, fetcher);
        }, fetcher, budget);
        if (this.subSnapshotGeneration() !== generation) return;
        const protectSubscriptionTransitions = this.hasEnabledSubUpgradeRule() ||
          this.hasEnabledSubUpgradePlaceholder();
        const transitionNow = Date.now();
        if (deferredByBudget) {
          deferSnapshot();
          return;
        }
        this.ctx.storage.transactionSync(() => {
          for (const value of page.data) {
            if (!isRecord(value) || !isTwitchId(value.user_id) || !isSubscriptionTier(value.tier) ||
                typeof value.is_gift !== "boolean") throw new Error("invalid_subscription_snapshot_entry");
            if (value.user_id === channelId) continue;
            if (this.pendingSubFamilyBarrier(value.user_id)) {
              heldSubscriptionUsers.add(value.user_id);
              continue;
            }
            const transition = protectSubscriptionTransitions && this.ctx.storage.sql.exec<{ user_id: string }>(
              `SELECT current.user_id FROM sub_state AS current
               WHERE current.user_id = ? AND current.baseline_generation = ?
                 AND (current.tier <> ? OR (current.source = 'gift') <> ?)
                 AND (
                   (current.ended_event_at IS NOT NULL AND current.ended_event_at + ? > ?)
                   OR EXISTS (SELECT 1 FROM sub_end_reconcile AS pending
                     WHERE pending.user_id = current.user_id AND pending.defer_until_seq IS NULL
                       AND pending.baseline_generation = current.baseline_generation
                       AND pending.source_event_at + ? > ? AND current.tier = pending.tier
                       AND (current.source = 'gift') = pending.is_gift)
                   OR EXISTS (SELECT 1 FROM sub_message_reconcile AS pending
                     WHERE pending.user_id = current.user_id
                       AND pending.baseline_generation = current.baseline_generation
                       AND pending.source_event_at + ? > ?)
                 )
               LIMIT 1`, value.user_id, generation, String(value.tier), value.is_gift ? 1 : 0,
              SUB_SWITCH_GRACE_MS, transitionNow, SUB_SWITCH_GRACE_MS, transitionNow,
              SUB_SWITCH_GRACE_MS, transitionNow
            ).toArray()[0];
            if (transition) {
              heldSubscriptionUsers.add(value.user_id);
              continue;
            }
            const newerEnd = this.ctx.storage.sql.exec<{ source_event_at: number }>(
              `SELECT source_event_at FROM sub_end_reconcile
               WHERE user_id = ? AND baseline_generation = ? AND tier = ? AND is_gift = ?
                 AND source_event_at > ?`,
              value.user_id, generation, value.tier, value.is_gift ? 1 : 0, runAt
            ).toArray()[0];
            if (newerEnd) continue;
            const previous = this.ctx.storage.sql.exec<{ tier: string; source: string; ended_at: number | null;
              updated_at: number; source_event_at: number; baseline_generation: number }>(
              `SELECT tier, source, ended_at, updated_at, source_event_at, baseline_generation
               FROM sub_state WHERE user_id = ?`, value.user_id
            ).toArray()[0];
            const snapshotSource = value.is_gift ? "gift"
              : previous?.source === "prime" && value.tier === "1000" &&
                previous.baseline_generation === generation ? "prime" : "paid";
            if (previous && previous.ended_at === null && previous.baseline_generation === generation &&
                previous.updated_at < runAt && previous.source_event_at < runAt &&
                (previous.tier !== value.tier || previous.source !== snapshotSource)) {
              this.recordSubTransition(value.user_id, previous.tier, previous.source, transitionNow, generation);
            }
            this.ctx.storage.sql.exec(
              `INSERT INTO sub_state
               (user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation)
               VALUES (?, ?, ?, ?, NULL, ?, 0, ?)
               ON CONFLICT(user_id) DO UPDATE SET login = excluded.login, tier = excluded.tier,
                 source = CASE WHEN excluded.source = 'gift' THEN 'gift'
                   WHEN sub_state.source = 'prime' AND excluded.tier = '1000'
                     AND sub_state.baseline_generation = excluded.baseline_generation THEN 'prime' ELSE 'paid' END,
                 ended_at = NULL, ended_event_at = NULL, updated_at = excluded.updated_at,
                 source_event_at = sub_state.source_event_at, baseline_generation = excluded.baseline_generation
               WHERE sub_state.updated_at < excluded.updated_at
                 AND sub_state.source_event_at < excluded.updated_at
                 AND sub_state.baseline_generation <= excluded.baseline_generation`,
              value.user_id, typeof value.user_login === "string" ? value.user_login : null, value.tier,
              value.is_gift ? "gift" : "paid", runAt, generation
            );
          }
        });
        cursor = page.cursor;
        deferrals = 0;
        if (!cursor) {
          this.ctx.storage.transactionSync(() => {
            const heldExisting = this.ctx.storage.sql.exec<{ user_id: string }>(
              `SELECT DISTINCT held.user_id FROM event AS held JOIN sub_state ON sub_state.user_id = held.user_id
               WHERE held.status = 'pending_eval' AND held.is_test = 0
                 AND held.event_type IN ('channel.subscribe','channel.subscription.message')
                 AND json_extract(held.plan, '$.sub_family_barrier') = 1`
            ).toArray();
            for (const row of heldExisting) heldSubscriptionUsers.add(row.user_id);
            if (protectSubscriptionTransitions) {
              const transitionUsers = this.ctx.storage.sql.exec<{ user_id: string }>(
                `SELECT current.user_id FROM sub_state AS current
                 WHERE current.baseline_generation = ?
                   AND ((current.ended_event_at IS NOT NULL AND current.ended_event_at + ? > ?)
                   OR EXISTS (SELECT 1 FROM sub_end_reconcile AS pending
                     WHERE pending.user_id = current.user_id AND pending.defer_until_seq IS NULL
                       AND pending.baseline_generation = current.baseline_generation
                       AND pending.source_event_at + ? > ? AND current.tier = pending.tier
                       AND (current.source = 'gift') = pending.is_gift)
                   OR EXISTS (SELECT 1 FROM sub_message_reconcile AS pending
                     WHERE pending.user_id = current.user_id
                       AND pending.baseline_generation = current.baseline_generation
                       AND pending.source_event_at + ? > ?))`,
                generation, SUB_SWITCH_GRACE_MS, transitionNow, SUB_SWITCH_GRACE_MS, transitionNow,
                SUB_SWITCH_GRACE_MS, transitionNow
              ).toArray();
              for (const row of transitionUsers) heldSubscriptionUsers.add(row.user_id);
            }
            this.ctx.storage.sql.exec(
            `UPDATE sub_state SET ended_at = ?, ended_event_at = NULL, updated_at = ?
               WHERE ended_at IS NULL AND updated_at < ? AND source_event_at < ?
                 AND baseline_generation <= ?
               AND NOT EXISTS (SELECT 1 FROM json_each(?) AS skipped WHERE skipped.value = sub_state.user_id)
                 AND NOT EXISTS (SELECT 1 FROM event AS held WHERE held.user_id = sub_state.user_id
                   AND held.status = 'pending_eval' AND held.is_test = 0
                   AND held.event_type IN ('channel.subscribe','channel.subscription.message')
                   AND json_extract(held.plan, '$.sub_family_barrier') = 1)`,
            runAt, runAt, runAt, runAt, generation, JSON.stringify([...heldSubscriptionUsers])
            );
          });
          this.writeSubSnapshot({ ...generationField,
            ...(baselineIsStale && heldSubscriptionUsers.size > 0 ? baselineStaleField : {}), done_at: now,
            ...(heldSubscriptionUsers.size > 0 ? { next_at: now + SUB_SNAPSHOT_RETRY_MS } : {}) });
          return;
        }
        this.writeSubSnapshot({ ...runningState(), cursor, next_at: now + 1_000 });
      }
      this.writeSubSnapshot({ ...runningState(), cursor, next_at: now + 1_000 });
    } catch (error) {
      if (this.subSnapshotGeneration() !== generation) return;
      if (error instanceof Error && (error.message === "sub_snapshot_budget_deferred" ||
          error.message === "tick_deadline_exceeded")) {
        deferSnapshot();
        return;
      }
      this.writeSubSnapshot({ ...generationField, ...baselineStaleField,
        ...(doneAt === undefined ? {} : { done_at: doneAt }),
        next_at: now + SUB_SNAPSHOT_RETRY_MS });
    }
  }

  private async processSubscriptionEndReconciliations(now: number, fetcher: typeof fetch,
    budget?: TickFetchBudget): Promise<void> {
    const candidates = this.ctx.storage.sql.exec<{ seq: number; user_id: string; tier: SubscriptionTier; is_gift: number;
      received_at: number; next_at: number; source_event_at: number; baseline_generation: number }>(
      `SELECT seq, user_id, tier, is_gift, received_at, next_at, source_event_at, baseline_generation
       FROM sub_end_reconcile
       WHERE defer_until_seq IS NULL AND next_at <= ?
         AND NOT EXISTS (SELECT 1 FROM sub_end_reconcile AS earlier
           WHERE earlier.user_id = sub_end_reconcile.user_id AND earlier.seq < sub_end_reconcile.seq)
       ORDER BY next_at, received_at, seq LIMIT ?`,
      now, PENDING_EVAL_LIMIT
    ).toArray();
    const pending: typeof candidates = [];
    this.ctx.storage.transactionSync(() => {
      for (const row of candidates) {
        const barrier = this.pendingSubFamilyBarrier(row.user_id, false, row.seq);
        if (barrier) {
          this.attachArrivalBarrier(row.seq, barrier.seq, () => this.ctx.storage.sql.exec(
            "UPDATE sub_end_reconcile SET defer_until_seq = ?, next_at = ? WHERE seq = ? AND defer_until_seq IS NULL",
            barrier.seq, Math.max(now, barrier.wake_at), row.seq
          ));
          continue;
        }
        if (row.baseline_generation !== this.subSnapshotGeneration()) {
          this.ctx.storage.sql.exec(
            "DELETE FROM sub_end_reconcile WHERE seq = ? AND baseline_generation = ?",
            row.seq, row.baseline_generation
          );
          continue;
        }
        pending.push(row);
      }
    });
    if (pending.length === 0) return;
    const retry = (rows = pending): void => {
      this.ctx.storage.transactionSync(() => {
        for (const row of rows) {
          const barrier = this.pendingSubFamilyBarrier(row.user_id, false, row.seq);
          if (barrier) this.attachArrivalBarrier(row.seq, barrier.seq, () => this.ctx.storage.sql.exec(
            "UPDATE sub_end_reconcile SET defer_until_seq = ?, next_at = ? WHERE seq = ? AND defer_until_seq IS NULL",
            barrier.seq, Math.max(now, barrier.wake_at), row.seq
          ));
          else if (row.baseline_generation !== this.subSnapshotGeneration()) this.ctx.storage.sql.exec(
            "DELETE FROM sub_end_reconcile WHERE seq = ? AND baseline_generation = ?",
            row.seq, row.baseline_generation
          );
          else this.ctx.storage.sql.exec(
            "UPDATE sub_end_reconcile SET next_at = ? WHERE seq = ? AND baseline_generation = ?",
            now + SUB_SNAPSHOT_RETRY_MS, row.seq, row.baseline_generation
          );
        }
      });
    };
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.env.TWITCH_CLIENT_ID) {
      retry();
      return;
    }
    const storedToken = await this.readUserToken(channelId);
    if (!storedToken || !storedToken.scopes.includes("channel:read:subscriptions")) {
      retry();
      return;
    }
    let activeSubscriptions: unknown[];
    try {
      const userIds = [...new Set(pending.map((row) => row.user_id))];
      activeSubscriptions = await this.withUserAccessToken((token) => getSubscriptions(token,
        this.env.TWITCH_CLIENT_ID!, channelId, userIds, fetcher), fetcher, budget);
    } catch {
      retry();
      return;
    }
    const subscriptions = asRecords(activeSubscriptions);
    const invalidRows = pending.filter((row) => subscriptions.some((subscription) =>
      subscription.user_id === row.user_id &&
      (!isSubscriptionTier(subscription.tier) || typeof subscription.is_gift !== "boolean")));
    if (invalidRows.length > 0) retry(invalidRows);
    const invalidUserIds = new Set(invalidRows.map((row) => row.user_id));
    this.ctx.storage.transactionSync(() => {
      for (const row of pending) {
        if (invalidUserIds.has(row.user_id)) continue;
        const barrier = this.pendingSubFamilyBarrier(row.user_id, false, row.seq);
        if (barrier) {
          this.attachArrivalBarrier(row.seq, barrier.seq, () => this.ctx.storage.sql.exec(
            "UPDATE sub_end_reconcile SET defer_until_seq = ?, next_at = ? WHERE seq = ? AND defer_until_seq IS NULL",
            barrier.seq, Math.max(now, barrier.wake_at), row.seq
          ));
          continue;
        }
        if (row.baseline_generation !== this.subSnapshotGeneration()) {
          this.ctx.storage.sql.exec(
            "DELETE FROM sub_end_reconcile WHERE seq = ? AND baseline_generation = ?",
            row.seq, row.baseline_generation
          );
          continue;
        }
        const currentPending = this.ctx.storage.sql.exec<{ seq: number; received_at: number;
          source_event_at: number; baseline_generation: number }>(
          `SELECT seq, received_at, source_event_at, baseline_generation FROM sub_end_reconcile WHERE user_id = ?
           AND defer_until_seq IS NULL ORDER BY seq LIMIT 1`,
          row.user_id
        ).toArray()[0];
        if (currentPending?.seq !== row.seq || currentPending.baseline_generation !== row.baseline_generation ||
            row.next_at > now) continue;
        const active = subscriptions.find((subscription) => subscription.user_id === row.user_id);
        if (active && isSubscriptionTier(active.tier) && typeof active.is_gift === "boolean") {
          if ((this.hasEnabledSubUpgradeRule() || this.hasEnabledSubUpgradePlaceholder()) &&
              (active.tier !== row.tier || (active.is_gift ? 1 : 0) !== row.is_gift) &&
              now < row.source_event_at + SUB_SWITCH_GRACE_MS) {
            this.ctx.storage.sql.exec(
              "UPDATE sub_end_reconcile SET next_at = ? WHERE seq = ?",
              row.source_event_at + SUB_SWITCH_GRACE_MS, row.seq
            );
            continue;
          }
          const current = this.ctx.storage.sql.exec<{ source: string; baseline_generation: number }>(
            "SELECT source, baseline_generation FROM sub_state WHERE user_id = ?", row.user_id
          ).toArray()[0];
          const source = active.is_gift ? "gift"
            : current?.baseline_generation === row.baseline_generation &&
              current.source === "prime" && active.tier === "1000" ? "prime" : "paid";
          this.ctx.storage.sql.exec(
            `INSERT INTO sub_state
             (user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation)
             VALUES (?, ?, ?, ?, NULL, ?, 0, ?)
             ON CONFLICT(user_id) DO UPDATE SET login = COALESCE(excluded.login, sub_state.login),
             tier = excluded.tier, source = excluded.source, ended_at = NULL, ended_event_at = NULL,
             updated_at = excluded.updated_at,
             source_event_at = sub_state.source_event_at, baseline_generation = excluded.baseline_generation
             WHERE sub_state.updated_at <= ? AND sub_state.source_event_at <= ?
               AND sub_state.baseline_generation <= excluded.baseline_generation`,
            row.user_id, typeof active.user_login === "string" ? active.user_login : null, active.tier, source, now,
            row.baseline_generation, row.received_at, row.source_event_at
          );
        } else {
          this.ctx.storage.sql.exec(
            `INSERT INTO sub_state
             (user_id, login, tier, source, ended_at, ended_event_at, updated_at, source_event_at, baseline_generation)
             VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET
               tier = CASE WHEN sub_state.baseline_generation < excluded.baseline_generation
                 THEN excluded.tier ELSE sub_state.tier END,
               source = CASE WHEN sub_state.baseline_generation < excluded.baseline_generation
                 THEN excluded.source ELSE sub_state.source END,
               ended_at = excluded.ended_at,
               ended_event_at = excluded.ended_event_at, updated_at = excluded.updated_at,
               source_event_at = excluded.source_event_at, baseline_generation = excluded.baseline_generation
             WHERE sub_state.baseline_generation < excluded.baseline_generation OR
               (sub_state.baseline_generation = excluded.baseline_generation AND
                 sub_state.tier = excluded.tier AND (sub_state.source = 'gift') = ?
                 AND sub_state.source_event_at <= excluded.source_event_at)`,
            row.user_id, row.tier, row.is_gift === 1 ? "gift" : "paid", row.received_at,
            row.source_event_at, now, row.source_event_at, row.baseline_generation, row.is_gift
          );
        }
        this.ctx.storage.sql.exec(
          "DELETE FROM sub_end_reconcile WHERE seq = ?", row.seq);
      }
    });
  }

  private scheduleSubSnapshotRefresh(now: number, fetcher: typeof fetch, budget: TickFetchBudget,
    forceInTest = false): void {
    if (this.subSnapshotTask) return;
    const snapshotAt = this.subSnapshotNextAt(now);
    if (!forceInTest && (snapshotAt === null || snapshotAt > now)) return;
    const task = this.refreshSubSnapshot(now, fetcher, budget, forceInTest)
      .catch(() => undefined)
      .finally(async () => {
        if (this.subSnapshotTask === task) this.subSnapshotTask = null;
        await this.nextWake();
      });
    this.subSnapshotTask = task;
    this.trackBackgroundWork(task);
  }

  private async nextWake(now = Date.now()): Promise<void> {
    if (this.env.TEST_MODE === "1" && this.readKv("test_alarm_suppressed") === "true") {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    if (this.isSuspended()) {
      if (this.isSuspensionCleanupPending()) await this.ctx.storage.setAlarm(now + EVENTSUB_RECONCILE_DELAYS[0]!);
      else if (this.hasPendingEpochInvalidation()) await this.ctx.storage.setAlarm(now + CLEANUP_INTERVAL_MS);
      else await this.ctx.storage.deleteAlarm();
      return;
    }
    const holder = this.readStageHolder();
    const queue = this.queuedWork();
    const pendingDue = this.ctx.storage.sql.exec<{ at: number | null }>(
      `SELECT MIN(${PENDING_EVAL_WAKE_SQL}) AS at FROM event WHERE status = 'pending_eval'`
    ).toArray()[0]?.at;
    const pendingExpiry = this.ctx.storage.sql.exec<{ at: number | null }>(
      "SELECT MIN(received_at + ?) AS at FROM event WHERE status = 'pending_eval'", PENDING_EVAL_TTL_MS
    ).toArray()[0]?.at;
    const subscriptionEndAt = this.ctx.storage.sql.exec<{ at: number | null }>(
      `SELECT MIN(next_at) AS at FROM sub_end_reconcile
       WHERE defer_until_seq IS NULL AND NOT EXISTS (SELECT 1 FROM sub_end_reconcile AS earlier
         WHERE earlier.user_id = sub_end_reconcile.user_id AND earlier.seq < sub_end_reconcile.seq)`
    ).toArray()[0]?.at;
    const subscriptionMessageAt = this.ctx.storage.sql.exec<{ at: number | null }>(
      "SELECT MIN(next_at) AS at FROM sub_message_reconcile"
    ).toArray()[0]?.at;
    const channelState = parseJson(this.readKv("channel_state"));
    const fetchedAt = isRecord(channelState) && Number.isSafeInteger(channelState.fetched_at)
      ? channelState.fetched_at as number : null;
    const stateRefreshAt = Math.max(fetchedAt === null ? now + CLEANUP_INTERVAL_MS : fetchedAt + LIVE_STATE_REFRESH_MS,
      Number(this.readKv("channel_state_refresh_retry_at")) || 0);
    const snapshotAt = this.subSnapshotTask ? null : this.subSnapshotNextAt(now);
    const cleanupAt = Math.min(Number(this.readKv("cleanup_next_at")) || now + CLEANUP_INTERVAL_MS,
      typeof pendingExpiry === "number" ? pendingExpiry : Number.POSITIVE_INFINITY,
      typeof pendingDue === "number" && pendingDue > now ? pendingDue : Number.POSITIVE_INFINITY,
      snapshotAt ?? Number.POSITIVE_INFINITY, stateRefreshAt);
    const topfiRetryAt = this.ctx.storage.sql.exec<{ at: number | null }>(
      "SELECT MIN(next_try_at) AS at FROM event WHERE status = 'delegating' AND next_try_at IS NOT NULL"
    ).toArray()[0]?.at ?? null;
    const topfiCheck = parseJson(this.readKv("topfi_check_requested"));
    const topfiCheckAt = isRecord(topfiCheck) && Number.isSafeInteger(topfiCheck.requestedAt)
      ? topfiCheck.requestedAt as number : null;
    const reconcile = parseJson(this.readKv("eventsub_reconcile_retry"));
    const retryAt = [
      typeof subscriptionEndAt === "number" ? subscriptionEndAt : Number.POSITIVE_INFINITY,
      typeof subscriptionMessageAt === "number" ? subscriptionMessageAt : Number.POSITIVE_INFINITY,
      this.isActivated() && isRecord(reconcile) && Number.isSafeInteger(reconcile.nextAt)
        ? reconcile.nextAt as number : Number.POSITIVE_INFINITY,
      this.eventSubReconcileOwner?.expiresAt ?? Number.POSITIVE_INFINITY,
      this.readEventSubLeaseRecord("eventsub_reconcile_lease")?.expiresAt ?? Number.POSITIVE_INFINITY,
      this.readEventSubLeaseRecord("eventsub_reconcile_recovery")?.expiresAt ?? Number.POSITIVE_INFINITY,
      topfiRetryAt ?? Number.POSITIVE_INFINITY,
      topfiCheckAt ?? Number.POSITIVE_INFINITY
    ].reduce((soonest, at) => Math.min(soonest, at), Number.POSITIVE_INFINITY);
    const fxAlarmSuppressed = this.env.TEST_MODE === "1" && this.readKv("test_fx_alarm_suppressed") === "true";
    const fxAt = fxAlarmSuppressed ? null : this.ctx.storage.sql.exec<{ at: number | null }>(
      "SELECT MIN(COALESCE(fx_due_at, ?)) AS at FROM event WHERE fx_pending = 1", now
    ).toArray()[0]?.at ?? null;
    const pendingEvalAlarmSuppressed = this.env.TEST_MODE === "1" &&
      this.readKv("test_pending_eval_alarm_suppressed") === "true";
    const next = computeNextAlarm(now, {
      holderDeadline: holder?.deadline_at,
      followWaveEnd: this.followWaveEndAt(),
      hasPendingEval: typeof pendingDue === "number" && pendingDue <= now && !pendingEvalAlarmSuppressed,
      queued: queue,
      retryAt: Number.isFinite(retryAt) ? retryAt : null,
      fxAt,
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

  private isSuspensionCleanupPending(): boolean {
    return this.readKv("suspension_cleanup_pending") === "true";
  }

  private async schedulePendingAuxEventSubReconcile(): Promise<void> {
    if (this.readKv(MIGRATION10_AUX_RECONCILE_KEY) !== "true" || !this.isActivated() || this.isSuspended()) return;
    if (!this.scheduleEventSubReconcile("aux_types")) return;
    await this.nextWake();
    this.ctx.storage.sql.exec("DELETE FROM kv WHERE key = ? AND value = 'true'", MIGRATION10_AUX_RECONCILE_KEY);
  }

  private scheduleEventSubReconcile(reason: string): boolean {
    const current = parseJson(this.readKv("eventsub_reconcile_retry"));
    const attempt = isRecord(current) && Number.isSafeInteger(current.attempt)
      ? Math.max(0, Math.min(EVENTSUB_RECONCILE_DELAYS.length, current.attempt as number)) : 0;
    if (attempt >= EVENTSUB_RECONCILE_DELAYS.length) {
      this.writeKv("eventsub_reconcile_retry", "null");
      this.setEventSubSyncStatus({ status: "failed", updatedAt: Date.now() });
      return false;
    }
    const generation = readGeneration(this.readKv("eventsub_retry_generation")) + 1;
    this.writeKv("eventsub_retry_generation", String(generation));
    this.writeKv("eventsub_reconcile_generation",
      String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
    this.writeKv("eventsub_reconcile_retry", JSON.stringify({
      attempt,
      nextAt: Date.now() + EVENTSUB_RECONCILE_DELAYS[attempt]!,
      reason: reason.slice(0, 64), generation
    }));
    this.setEventSubSyncStatus({ status: "retrying", updatedAt: Date.now() });
    return true;
  }

  private async retryEventSubReconcile(now: number, fetcher: typeof fetch = this.fetcher): Promise<void> {
    const retry = parseJson(this.readKv("eventsub_reconcile_retry"));
    if (!isRecord(retry) || !Number.isSafeInteger(retry.attempt) || !Number.isSafeInteger(retry.nextAt) ||
        (retry.nextAt as number) > now || this.appTokenOnly || !this.isActivated() || this.isSuspended()) return;
    const attempt = retry.attempt as number;
    const retryGeneration = Number.isSafeInteger(retry.generation) ? retry.generation as number : 0;
    const base = this.env.PUBLIC_BASE_URL;
    let callback: string | null = null;
    try {
      const url = new URL(base ?? "");
      if (url.protocol === "https:" && (url.port === "" || url.port === "443") &&
          url.pathname === "/" && !url.search && !url.hash) callback = `${url.origin}/eventsub`;
    } catch { /* Local HTTP development does not register live subscriptions. */ }
    if (!callback || !isValidEventSubSecret(this.env.EVENTSUB_SECRET) || !this.env.TWITCH_CLIENT_ID) {
      const reconciliation = await this.beginEventSubReconcile(false);
      if (!reconciliation) {
        this.deferEventSubRetryForBusyLease(retryGeneration);
        return;
      }
      let completed = false;
      try {
        if (!eventSubGenerationsMatch(retryGeneration, reconciliation.generation,
          readGeneration(this.readKv("eventsub_retry_generation")),
          readGeneration(this.readKv("eventsub_reconcile_generation"))) ||
            !this.isEventSubReconcileCurrent(reconciliation.generation)) return;
        const chatState = this.chatRuleState();
        const localResult = await reconcileLocalEventSubChatSlot({
          enabled: chatState.enabled,
          removeOwnedChat: () => this.removeOwnedChatEventSubSubscriptions(fetcher),
          syncSlot: () => this.syncReconciledChatSlot(chatState),
          isCurrent: () => readGeneration(this.readKv("eventsub_retry_generation")) === retryGeneration &&
            this.isEventSubReconcileCurrent(reconciliation.generation)
        });
        if (localResult === "stale" || !eventSubGenerationsMatch(retryGeneration, reconciliation.generation,
          readGeneration(this.readKv("eventsub_retry_generation")),
          readGeneration(this.readKv("eventsub_reconcile_generation"))) ||
            !this.isEventSubReconcileCurrent(reconciliation.generation)) return;
        if (localResult === "skipped_local") {
          this.writeKv("eventsub_reconcile_retry", "null");
          this.setEventSubSyncStatus({ status: "skipped_local", updatedAt: now });
        } else {
          this.scheduleEventSubReconcile("chat_capacity");
        }
        completed = true;
      } finally {
        await this.endEventSubReconcile(reconciliation.leaseId, completed);
      }
      return;
    }
    const channelId = this.readKv("channel_id");
    if (!channelId) return;
    let reconciliation: { generation: number; state: SubscriptionState; leaseId: string } | null = null;
    let completed = false;
    try {
      const activeReconciliation = await this.beginEventSubReconcile(false);
      reconciliation = activeReconciliation;
      if (!activeReconciliation) {
        this.deferEventSubRetryForBusyLease(retryGeneration);
        return;
      }
      if (!eventSubGenerationsMatch(retryGeneration, activeReconciliation.generation,
        readGeneration(this.readKv("eventsub_retry_generation")),
        readGeneration(this.readKv("eventsub_reconcile_generation"))) ||
          !this.isEventSubReconcileCurrent(activeReconciliation.generation)) return;
      this.writeKv("eventsub_reconcile_retry", JSON.stringify({
        attempt: attempt + 1,
        nextAt: now + EVENTSUB_RECONCILE_DELAYS[Math.min(attempt, EVENTSUB_RECONCILE_DELAYS.length - 1)]!,
        reason: typeof retry.reason === "string" ? retry.reason : "revocation", generation: retryGeneration
      }));
      const desiredTypes = this.eventSubTypes();
      const directory = this.env.DIRECTORY.getByName("directory");
      const chatState = this.chatRuleState();
      const chatSlotCommitted = await directory.chatSlotCommitted(channelId);
      let chatHasSlot = chatSlotCommitted;
      const chatReservationPending = !chatHasSlot && await directory.chatSlotReserved(channelId);
      if (desiredTypes.includes("channel.chat.message") && !chatHasSlot && !chatReservationPending) {
        chatHasSlot = await directory.syncChatSlot(channelId, true, chatState.revision);
      }
      if (readGeneration(this.readKv("eventsub_retry_generation")) !== retryGeneration ||
          !this.isEventSubReconcileCurrent(activeReconciliation.generation)) return;
      const chatCapacityMissing = desiredTypes.includes("channel.chat.message") && !chatHasSlot;
      const result = await this.withAppAccessToken(async (appToken) => {
        if (!await this.resolvePendingChatCreateIntentWith(
          () => this.isEventSubReconcileCurrent(activeReconciliation.generation), appToken, fetcher)) {
          throw new Error("eventsub_reconcile_superseded");
        }
        return reconcileEventSubSubscriptions({
          channelId,
          appToken,
          clientId: this.env.TWITCH_CLIENT_ID!,
          callback: callback!,
          secret: this.env.EVENTSUB_SECRET!,
          state: this.getEventSubState(),
          definitions: EVENTSUB_DEFINITIONS.filter((definition) => desiredTypes.includes(definition.type) &&
            (definition.type !== "channel.chat.message" || chatHasSlot)),
          isCurrent: () => this.isEventSubReconcileCurrent(activeReconciliation.generation),
          persistState: (state) => this.persistEventSubState(activeReconciliation.generation, state),
          onCreateIntent: (intent) => {
            if (intent.type === "channel.chat.message" && !this.persistPendingChatCreateIntent(
              activeReconciliation.generation, intent)) throw new Error("eventsub_reconcile_superseded");
          },
          onCreateRejected: (intent) => {
            if (intent.type === "channel.chat.message" && !this.clearPendingChatCreateIntent(
              activeReconciliation.generation, intent, true)) throw new Error("eventsub_reconcile_superseded");
          },
          onCreatePersisted: (intent) => {
            if (intent.type === "channel.chat.message" && !this.clearPendingChatCreateIntent(
              activeReconciliation.generation, intent)) throw new Error("eventsub_reconcile_superseded");
          },
          fetcher
        });
      }, fetcher);
      if (readGeneration(this.readKv("eventsub_retry_generation")) !== retryGeneration ||
          !this.isEventSubReconcileCurrent(activeReconciliation.generation)) return;
      if (!this.persistEventSubState(activeReconciliation.generation, result.state)) return;
      const failedTypes = [...result.failedTypes, ...(chatCapacityMissing ? ["channel.chat.message"] : [])];
      if (!chatCapacityMissing && (chatState.enabled || chatSlotCommitted)) {
        const slotSynced = await this.syncReconciledChatSlot(chatState);
        if (!eventSubGenerationsMatch(retryGeneration, activeReconciliation.generation,
          readGeneration(this.readKv("eventsub_retry_generation")),
          readGeneration(this.readKv("eventsub_reconcile_generation"))) ||
            !this.isEventSubReconcileCurrent(activeReconciliation.generation)) return;
        if (!slotSynced) failedTypes.push("channel.chat.message");
      }
      this.applySubscriptionCoverageChange(Date.now(), () => undefined, { interruptedTypes: failedTypes });
      if (failedTypes.length > 0) {
        this.scheduleEventSubReconcile("partial_create");
        const exhausted = this.readKv("eventsub_reconcile_retry") === "null";
        this.setEventSubSyncStatus({ status: exhausted ? "failed" : "partial", updatedAt: Date.now(),
          created: result.created, removed: result.removed, failedTypes,
          subscriptionCount: result.state.ids.length });
        completed = true;
      } else if (result.pendingTypes.length > 0) {
        const exhausted = attempt + 1 >= EVENTSUB_RECONCILE_DELAYS.length;
        if (exhausted) this.writeKv("eventsub_reconcile_retry", "null");
        this.setEventSubSyncStatus({ status: exhausted ? "partial" : "retrying", updatedAt: Date.now(),
          created: result.created, removed: result.removed, pendingTypes: result.pendingTypes,
          subscriptionCount: result.state.ids.length });
        completed = true;
      } else {
        this.writeKv("eventsub_reconcile_retry", "null");
        this.setEventSubSyncStatus({ status: "ok", updatedAt: Date.now(), created: result.created,
          removed: result.removed, subscriptionCount: result.state.ids.length });
        completed = true;
      }
    } catch {
      if (readGeneration(this.readKv("eventsub_retry_generation")) !== retryGeneration) return;
      if (!this.isActivated() || this.isSuspended()) {
        this.writeKv("eventsub_reconcile_retry", "null");
        return;
      }
      const nextAttempt = attempt + 1;
      if (nextAttempt >= EVENTSUB_RECONCILE_DELAYS.length) {
        this.writeKv("eventsub_reconcile_retry", "null");
        this.writeKv("eventsub_retry_exhausted_generation", String(retryGeneration));
        this.setEventSubSyncStatus({ status: "failed", updatedAt: Date.now() });
      } else {
        this.writeKv("eventsub_reconcile_retry", JSON.stringify({
          attempt: nextAttempt,
          nextAt: Date.now() + EVENTSUB_RECONCILE_DELAYS[nextAttempt]!,
          reason: typeof retry.reason === "string" ? retry.reason : "revocation", generation: retryGeneration
        }));
      }
    } finally {
      if (reconciliation) await this.endEventSubReconcile(reconciliation.leaseId, completed);
    }
  }

  private deferEventSubRetryForBusyLease(generation: number): void {
    const marker = parseJson(this.readKv("eventsub_reconcile_retry"));
    const lease = this.eventSubReconcileOwner ?? this.readEventSubLeaseRecord("eventsub_reconcile_lease");
    if (!isRecord(marker) || marker.generation !== generation || !lease) return;
    this.writeKv("eventsub_reconcile_retry", JSON.stringify({
      attempt: marker.attempt, nextAt: lease.expiresAt,
      reason: typeof marker.reason === "string" ? marker.reason : "retry", generation
    }));
  }

  private async queueEventSubReconcile(): Promise<void> {
    if (!this.isActivated() || this.isSuspended()) return;
    const current = parseJson(this.readKv("eventsub_reconcile_retry"));
    const attempt = isRecord(current) && Number.isSafeInteger(current.attempt)
      ? Math.max(0, Math.min(EVENTSUB_RECONCILE_DELAYS.length, current.attempt as number)) : 0;
    const generation = readGeneration(this.readKv("eventsub_retry_generation")) + 1;
    this.writeKv("eventsub_retry_generation", String(generation));
    this.writeKv("eventsub_reconcile_generation",
      String(readGeneration(this.readKv("eventsub_reconcile_generation")) + 1));
    this.writeKv("eventsub_reconcile_retry", JSON.stringify({ attempt,
      nextAt: isRecord(current) && Number.isSafeInteger(current.nextAt) ? current.nextAt as number : Date.now(),
      reason: "rules", generation }));
    await this.nextWake();
  }

  private queuedWork(): AlarmWork["queued"] {
    const oldestReceivedAt = this.ctx.storage.sql.exec<{ at: number | null }>(
      "SELECT MIN(received_at) AS at FROM event WHERE status = 'queued'"
    ).toArray()[0]?.at;
    if (oldestReceivedAt === null || oldestReceivedAt === undefined) return null;
    const next = this.nextQueuedEvent();
    const plan = next ? parseJson(next.plan) : null;
    const actions = isRecord(plan) && Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
    const hasTopfiWork = actions.some((action) => action.type === "topfi") &&
      !(isRecord(plan) && isRecord(plan.topfi) && typeof plan.topfi.local === "string");
    return {
      oldestReceivedAt,
      deliverable: this.readStageHolder() === null && (this.getOwner("overlay") !== null || hasTopfiWork)
    };
  }

  private nextQueuedEvent(): EventSqlRow | null {
    return this.ctx.storage.sql.exec<EventSqlRow>(
      "SELECT * FROM event WHERE status = 'queued' ORDER BY priority DESC, seq ASC LIMIT 1"
    ).toArray()[0] ?? null;
  }

  private async advanceDueTransitions(now: number, fetcher: ActionFetcher = this.fetcher): Promise<void> {
    const waitJobExpired: EventSqlRow[] = [];
    let clearStage = false;
    this.ctx.storage.transactionSync(() => {
      const queueExpired = this.ctx.storage.sql.exec<{ seq: number }>(
        "SELECT seq FROM event WHERE status = 'queued' AND received_at <= ?", now - QUEUE_TTL_MS
      ).toArray();
      for (const row of queueExpired) this.expireQueueEvent(row.seq, now, "queue_ttl");
      const overdue = this.ctx.storage.sql.exec<EventSqlRow>(
        "SELECT * FROM event WHERE deadline_at IS NOT NULL AND deadline_at <= ?", now
      ).toArray();
      for (const row of overdue) {
        if (row.status === "delegating" && row.phase === "wait_job") {
          waitJobExpired.push(row);
          continue;
        }
        if (row.status === "delegating") {
          const render = this.topfiRender(row, { state: "failed", attempts: row.attempts,
            reason: "unclear_deadline", error: "unclear_deadline" });
          render.reason = "unclear_deadline";
          this.ctx.storage.sql.exec(
            `UPDATE event SET status = 'failed', phase = NULL, deadline_at = NULL, next_try_at = NULL,
               render = ? WHERE seq = ? AND status = 'delegating' AND phase = ? AND deadline_at <= ?`,
            JSON.stringify(render), row.seq, row.phase, now);
          clearStage = true;
          continue;
        }
        if (row.status === "delegated") {
          this.ctx.storage.sql.exec(
            "UPDATE event SET deadline_at = NULL WHERE seq = ? AND status = 'delegated' AND deadline_at <= ?",
            row.seq, now);
          clearStage = true;
          continue;
        }
        if (row.status === "failed") {
          this.ctx.storage.sql.exec(
            "UPDATE event SET deadline_at = NULL WHERE seq = ? AND status = 'failed' AND deadline_at <= ?",
            row.seq, now);
          clearStage = true;
          continue;
        }
        const status = row.status === "playing" && row.started_seen === 1 ? "failed" :
          row.status === "playing" ? "expired" : row.status;
        const reason = row.status !== "playing" ? null : row.started_seen === 1 ? "playback_deadline" : "stage_ack_timeout";
        const storedRender = parseJson(row.render);
        const render = isRecord(storedRender) ? storedRender : {};
        if (reason) { render.reason = reason; render.at = now; }
        this.ctx.storage.sql.exec(
          `UPDATE event SET status = ?, phase = NULL, deadline_at = NULL, next_try_at = NULL, render = ?
           WHERE seq = ? AND deadline_at IS NOT NULL AND deadline_at <= ?`,
          status, JSON.stringify(render), row.seq, now
        );
      }
    });
    if (clearStage) this.sendTopfiClear();
    for (const row of waitJobExpired) await this.finishTopfiWait(row, now, fetcher);
  }

  private async finishTopfiWait(row: EventSqlRow, now: number, fetcher: ActionFetcher): Promise<void> {
    const configuration = await this.readTopfiConfiguration();
    const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
    if (!current || current.status !== "delegating" || current.phase !== "wait_job" ||
        current.attempts !== row.attempts || current.deadline_at === null) return;
    const planValue = parseJson(current.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfiPlan = isRecord(plan.topfi) ? plan.topfi : {};
    const occupyingJobId = typeof topfiPlan.current_job_id === "string" ? topfiPlan.current_job_id : null;
    const reportedOccupant = occupyingJobId
      ? { busy: true, currentJob: { id: occupyingJobId, latestEndAt: current.deadline_at } }
      : { busy: true, currentJob: null };
    if (!isTopfiStageFree(reportedOccupant, occupyingJobId, current.deadline_at, now)) return;
    if (!configuration || configuration.version !== topfiPlan.credential_version ||
        configuration.secret.apiUrl !== topfiPlan.origin) {
      this.finishTopfiFailure(current, "origin_changed");
      return;
    }
    if (topfiPlan.after_busy !== "retopfi") {
      const fallbackReason = typeof topfiPlan.after_job_reason === "string"
        ? safeTopfiReason(topfiPlan.after_job_reason) : "after_busy";
      await this.startLocalFallback(current, fallbackReason, now, now + 8_000, fetcher);
      return;
    }
    const stageDeadline = topfiStageHoldDeadline(current.occurred_at, now);
    if (now >= stageDeadline) {
      this.finishTopfiFailure(current, "unclear_deadline");
      return;
    }
    this.ctx.storage.transactionSync(() => {
      const latest = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", current.seq).toArray()[0];
      if (!latest || latest.status !== "delegating" || latest.phase !== "wait_job" ||
          latest.attempts !== current.attempts || latest.deadline_at === null || latest.deadline_at > now) return;
      const latestPlanValue = parseJson(latest.plan);
      const currentPlan = isRecord(latestPlanValue) ? latestPlanValue : {};
      const currentTopfi = isRecord(currentPlan.topfi) ? currentPlan.topfi : {};
      const retryPlan = { ...currentPlan, topfi: { ...currentTopfi, current_job_id: null, last_reason: "after_busy" } };
      this.ctx.storage.sql.exec(
        `UPDATE event SET phase = 'retry', deadline_at = ?, next_try_at = ?, plan = ?, render = ?
         WHERE seq = ? AND status = 'delegating' AND phase = 'wait_job' AND attempts = ?`,
        stageDeadline, now, JSON.stringify(retryPlan), JSON.stringify(this.topfiRender(latest, {
          state: "retry", attempts: latest.attempts, reason: "after_busy"
        })), latest.seq, latest.attempts
      );
    });
  }

  private trimRows(now: number): number {
    let removed = 0;
    this.ctx.storage.transactionSync(() => {
      const pendingExpired = this.ctx.storage.sql.exec<EventSqlRow>(
        "SELECT * FROM event WHERE status = 'pending_eval' AND received_at <= ? ORDER BY seq", now - PENDING_EVAL_TTL_MS
      ).toArray();
      for (const row of pendingExpired) {
        if (!this.applyExpiredSubscriptionEvidence(row, now)) continue;
        const trace = parseJson(row.trace);
        if (isRecord(trace)) trace.reason = "pending_eval_expired";
        const expired = this.ctx.storage.sql.exec(
          "UPDATE event SET status = 'expired', plan = NULL, render = ?, trace = ? WHERE seq = ? AND status = 'pending_eval'",
          JSON.stringify({ fx: [{ type: "system", reason: "remote_eval_expired" }],
            reason: "remote_eval_expired", at: now }), JSON.stringify(reboundStoredDecisionTrace(trace)), row.seq
        );
        if (expired.rowsWritten > 0) {
          this.releaseDeferredSubscriptionEnds(row.seq, now);
          if (row.event_type === "channel.subscribe" || row.event_type === "channel.subscription.message") {
            this.ctx.storage.sql.exec("DELETE FROM sub_merge WHERE message_id = ?", row.message_id);
          }
        }
      }
      removed = this.ctx.storage.sql.exec(
        `DELETE FROM event
         WHERE seq NOT IN (SELECT seq FROM event
                           WHERE status NOT IN ('queued','playing','pending_eval','delegating')
                             AND deadline_at IS NULL AND next_try_at IS NULL AND fx_pending = 0
                             AND json_extract(plan, '$.replay_of') IS NULL
                           ORDER BY seq DESC LIMIT 500)
           AND seq NOT IN (SELECT seq FROM event
                           WHERE status NOT IN ('queued','playing','pending_eval','delegating')
                             AND deadline_at IS NULL AND next_try_at IS NULL AND fx_pending = 0
                             AND json_extract(plan, '$.replay_of') IS NOT NULL
                           ORDER BY seq DESC LIMIT 50)
           AND status NOT IN ('queued','playing','delegating','pending_eval')
           AND deadline_at IS NULL AND next_try_at IS NULL AND fx_pending = 0`
      ).rowsWritten;
      this.ctx.storage.sql.exec("DELETE FROM seen_id WHERE seen_at < ?", now - SEEN_ID_TTL_MS);
      this.ctx.storage.sql.exec("DELETE FROM sub_merge WHERE first_received_at < ?", now - SUB_MERGE_TTL_MS);
      this.ctx.storage.sql.exec("DELETE FROM sub_state WHERE ended_at IS NOT NULL AND ended_at < ?",
        now - SUB_STATE_ENDED_TTL_MS);
      this.ctx.storage.sql.exec(
        `DELETE FROM sub_transition
         WHERE (expires_at <= ? OR baseline_generation <> ?)
           AND NOT EXISTS (SELECT 1 FROM event AS held
             WHERE held.user_id = sub_transition.user_id AND held.status = 'pending_eval'
               AND held.is_test = 0
               AND held.event_type IN ('channel.subscribe','channel.subscription.message')
               AND held.occurred_at < sub_transition.expires_at
               AND CAST(json_extract(held.plan, '$.sub_baseline_generation') AS INTEGER) =
                 sub_transition.baseline_generation)`,
        now, this.subSnapshotGeneration());
      this.ctx.storage.sql.exec("DELETE FROM sub_notice WHERE received_at < ?", now - SUB_NOTICE_TTL_MS);
      this.ctx.storage.sql.exec("DELETE FROM recent WHERE at_ms < ?", now - RECENT_TTL_MS);
      this.ctx.storage.sql.exec(
        "DELETE FROM recent WHERE rowid IN (SELECT rowid FROM recent ORDER BY at_ms DESC LIMIT -1 OFFSET 5000)"
      );
      const cacheRows = this.ctx.storage.sql.exec<{ user_id: string }>(
        `SELECT user_id FROM user_cache WHERE fetched_at < ?
         AND (account_age_fetched_at IS NULL OR account_age_fetched_at <= ?)
         AND (roles_fetched_at IS NULL OR roles_fetched_at <= ?)`, now - USER_CACHE_TTL_MS,
        now - ACCOUNT_AGE_CACHE_TTL_MS, now - ROLE_CACHE_TTL_MS).toArray();
      this.userCacheCleanupRowsExamined = cacheRows.length;
      for (const cache of cacheRows) this.ctx.storage.sql.exec("DELETE FROM user_cache WHERE user_id = ?", cache.user_id);
      this.ctx.storage.sql.exec("DELETE FROM cooldown WHERE until_ms < ?", now);
    });
    return removed;
  }

  private async processPendingEvaluations(now: number, fetcher: typeof fetch = this.fetcher,
    budget?: TickFetchBudget): Promise<void> {
    const rows = this.ctx.storage.sql.exec<EventSqlRow>(
      `SELECT * FROM event WHERE status = 'pending_eval'
       AND ${PENDING_EVAL_WAKE_SQL} <= ?
       ORDER BY seq LIMIT ?`, now, PENDING_EVAL_LIMIT
    ).toArray();
    if (rows.length === 0) return;
    const works: PendingEvalWork[] = [];
    for (const row of rows) {
      try {
        if (row.event_type === "channel.subscribe" && row.is_test !== 1 && row.user_id) {
          const payload = parseJson(row.payload);
          const stamped = isRecord(payload) && isRecord(payload.alertwerk_sub) ? payload.alertwerk_sub : null;
          const planValue = parseJson(row.plan);
          const pendingPlan = isRecord(planValue) ? planValue : {};
          const waitsForDeferredRelease = pendingPlan.deferred_by_subscribe === true;
          const noticeDeadline = subscriptionNoticeDeadline(pendingPlan);
          const waitsForDurationEvidence = Array.isArray(pendingPlan.pending_fields) &&
            pendingPlan.pending_fields.includes("ctx.duration_months");
          const partialNoticeExpired = (stamped?.partial_conversion === true ||
            stamped?.conversion_kind_pending === true) && noticeDeadline !== null &&
            noticeDeadline <= now;
          const durationNoticeExpired = waitsForDurationEvidence && stamped !== null &&
            stamped.duration_known !== true &&
            noticeDeadline !== null &&
            noticeDeadline <= now;
          const noticeEvidenceExpired = partialNoticeExpired || durationNoticeExpired;
          const matchedEvidenceIncomplete = stamped?.notice === "matched" &&
            (stamped.partial_conversion === true || stamped.conversion_kind_pending === true ||
              waitsForDurationEvidence && stamped.duration_known !== true);
          if (!waitsForDeferredRelease && isRecord(payload) && stamped &&
              (stamped.notice === "none" || noticeEvidenceExpired || matchedEvidenceIncomplete) &&
              ["none", "tier", "prime", "gift"].includes(String(stamped.kind)) &&
              ["1000", "2000", "3000", null].includes(stamped.previous_tier as string | null) &&
              typeof stamped.upgrade === "boolean" && typeof stamped.known === "boolean" &&
              Number.isSafeInteger(stamped.duration_months)) {
            const storedNotice = this.ctx.storage.sql.exec<{ kind: "sub" | "prime" | "gift"; is_prime: number;
              duration_months: number | null; tier: SubscriptionTier | null; tier_key: string; received_at: number }>(
              `SELECT kind, is_prime, duration_months, tier, tier_key, received_at FROM sub_notice
               WHERE user_id = ? AND tier_key IN (?, 'gift') AND received_at > ? AND received_at <= ?
                 AND (? IS NULL OR received_at <= ?)
               ORDER BY CASE WHEN kind IN ('prime','gift') THEN 0 ELSE 1 END,
                 CASE WHEN tier_key = ? THEN 0 ELSE 1 END, received_at DESC LIMIT 1`,
              row.user_id, String(payload.tier), now - SUB_NOTICE_TTL_MS, now,
              noticeDeadline, noticeDeadline, String(payload.tier)
            ).toArray()[0];
            let notice: SubscriptionNotice | null = storedNotice &&
                storedNotice.received_at > now - SUB_NOTICE_TTL_MS &&
                storedNotice.received_at <= now &&
                (noticeDeadline === null || storedNotice.received_at <= noticeDeadline) &&
                subscriptionNoticeMatchesTier(storedNotice, payload.tier)
              ? { kind: storedNotice.kind, is_prime: storedNotice.is_prime === 1,
                  duration_months: storedNotice.duration_months, tier: storedNotice.tier }
              : null;
            const consumedNotices = notice && storedNotice
              ? [{ tier_key: storedNotice.tier_key, received_at: storedNotice.received_at }]
              : [];
            if (notice?.kind === "gift" && notice.tier === null && isSubscriptionTier(payload.tier)) {
              const exactTierNotice = this.ctx.storage.sql.exec<{ received_at: number; duration_months: number | null }>(
                `SELECT received_at, duration_months FROM sub_notice
                 WHERE user_id = ? AND tier_key = ? AND kind = 'sub' AND received_at > ? AND received_at <= ?
                   AND (? IS NULL OR received_at <= ?)
                 ORDER BY received_at DESC LIMIT 1`,
                row.user_id, payload.tier, now - SUB_NOTICE_TTL_MS, now, noticeDeadline, noticeDeadline
              ).toArray()[0];
              if (exactTierNotice) {
                consumedNotices.push({ tier_key: payload.tier, received_at: exactTierNotice.received_at });
                if (Number.isSafeInteger(exactTierNotice.duration_months) &&
                    (exactTierNotice.duration_months as number) > 0) {
                  notice = { ...notice, duration_months: exactTierNotice.duration_months };
                }
              }
            }
            const stampedInfo = stamped as unknown as Parameters<typeof applySubNotice>[0];
            let finalized = notice || noticeDeadline !== null && noticeDeadline <= now
              ? applySubNotice(stampedInfo, notice) : stampedInfo;
            const evidenceStillUnresolved = finalized.partial_conversion === true ||
              finalized.conversion_kind_pending === true ||
              waitsForDurationEvidence && finalized.duration_known !== true;
            if (noticeDeadline !== null && noticeDeadline <= now && evidenceStillUnresolved) {
              finalized = applySubNotice(finalized, null);
            }
            const updatedPayload = { ...payload, alertwerk_sub: finalized };
            this.ctx.storage.transactionSync(() => {
              const updated = this.ctx.storage.sql.exec(
                "UPDATE event SET payload = ? WHERE seq = ? AND status = 'pending_eval' AND plan IS ?",
                JSON.stringify(updatedPayload), row.seq, row.plan);
              if (updated.rowsWritten > 0) for (const consumed of consumedNotices) this.ctx.storage.sql.exec(
                "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
                row.user_id!, consumed.tier_key, consumed.received_at);
              if (updated.rowsWritten > 0 && noticeEvidenceExpired && isSubscriptionTier(payload.tier)) {
                this.clearResolvedSubscriptionNotices(row.user_id!, payload.tier, row.seq, noticeDeadline!);
              }
            });
            row.payload = JSON.stringify(updatedPayload);
          }
        }
        const parsed = parsePersistedEvent(row.event_type, row.event_version, parseJson(row.payload));
        const plan = parseJson(row.plan);
        if (!parsed.ok || !isRecord(plan)) {
          this.failPendingEvaluation(row.seq, row.plan, "remote_eval_invalid", Date.now());
          continue;
        }
        const snapshot = isRecord(plan.ctx) ? plan.ctx as CtxSnapshot : { blocked: row.blocked === 1 };
        const storedOptions = parseJson(row.opts);
        const options = isRecord(storedOptions) ? storedOptions : {};
        const rules = this.readRules(row.event_type);
        const heldPlan = this.pendingSubscribeNoticeHoldPlan(row, parsed.event, now);
        if (heldPlan) {
          const updated = this.ctx.storage.sql.exec(
            "UPDATE event SET plan = ? WHERE seq = ? AND status = 'pending_eval' AND plan IS ?",
            JSON.stringify(heldPlan), row.seq, row.plan
          );
          if (updated.rowsWritten > 0) continue;
        }
        const counterReferences = this.counterReferencesFromRules(rules,
          typeof options.forceRuleId === "number" ? options.forceRuleId : undefined);
        const env: EvalEnv = {
          now,
          rulesFor: (type) => type === ruleEventTypeFor(parsed.event.type) ? rules : [],
          random: () => Math.random(),
          snapshot: () => snapshot,
          inBlocklist: (userId) => this.isBlocklistedId(userId),
          nameHitsTerms: (actor) => this.nameHitsBlockTerms(actor),
          listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
            "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
          ).toArray().length > 0,
          cooldownUntil: (ruleId, key) => this.ctx.storage.sql.exec<{ until_ms: number }>(
            "SELECT until_ms FROM cooldown WHERE rule_id = ? AND scope_key = ?", ruleId, key
          ).toArray()[0]?.until_ms ?? 0,
          remote: (rule) => this.remoteConditionValues(rule, parsed.event, now, row.is_test === 1, new Set(), {},
            undefined, isRecord(options.fields) ? options.fields : {})
        };
        const deferredSeq = isRecord(plan) && Number.isSafeInteger(plan.defer_until_seq)
          ? plan.defer_until_seq as number
          : isRecord(plan) && Number.isSafeInteger(plan.merge_blocked_seq) ? plan.merge_blocked_seq as number : null;
        const deferredEndSeq = isRecord(plan) && Number.isSafeInteger(plan.defer_until_end_seq)
          ? plan.defer_until_end_seq as number : null;
        const deferredPredecessor = deferredSeq === null ? null : this.ctx.storage.sql.exec<{ status: string }>(
          "SELECT status FROM event WHERE seq = ?", deferredSeq
        ).toArray()[0];
        const deferredEnd = deferredEndSeq === null ? null : this.ctx.storage.sql.exec<{ seq: number }>(
          "SELECT seq FROM sub_end_reconcile WHERE seq = ? AND defer_until_seq IS NOT NULL", deferredEndSeq
        ).toArray()[0];
        works.push({ row, planJson: row.plan, event: parsed.event, snapshot, options, rules, counterReferences,
          fields: deferredPredecessor?.status === "pending_eval" || deferredEnd
            ? [] : remoteFieldsForEvaluation(parsed.event, rules, snapshot, env) });
      } catch {
        this.failPendingEvaluation(row.seq, row.plan, "remote_eval_failed", Date.now());
      }
    }
    if (works.length === 0) return;

    const failures = new Map<number, Set<string>>();
    const overrides = new Map<number, Record<string, unknown>>();
    const markFailure = (seq: number, field: string): void => {
      const fields = failures.get(seq) ?? new Set<string>();
      fields.add(field);
      failures.set(seq, fields);
    };
    const valuesFor = (seq: number): Record<string, unknown> => {
      const values = overrides.get(seq) ?? {};
      overrides.set(seq, values);
      return values;
    };
    const fieldWorks = (field: string): PendingEvalWork[] => works.filter((work) => work.fields.includes(field));
    const actorId = (work: PendingEvalWork): string | null => work.event.actor?.id ?? null;
    const uniqueIds = (items: PendingEvalWork[]): string[] => [...new Set(items.map(actorId)
      .filter((id): id is string => id !== null && isTwitchId(id)))];
    const tasks: RemoteFetchTask[] = [];
    const ageWorks = fieldWorks("ctx.account_age_days");
    const validAgeIds = uniqueIds(ageWorks);
    for (const work of ageWorks) if (!actorId(work) || !isTwitchId(actorId(work))) markFailure(work.row.seq, "ctx.account_age_days");
    if (ageWorks.length > 0 && validAgeIds.length > 0) {
      if (!this.env.TWITCH_CLIENT_ID) ageWorks.forEach((work) => markFailure(work.row.seq, "ctx.account_age_days"));
      else tasks.push({ kind: "users", userIds: validAgeIds, seqs: ageWorks.map((work) => work.row.seq),
        run: async () => this.withAppAccessToken((token) => getUsers(token, this.env.TWITCH_CLIENT_ID!, validAgeIds,
          fetcher), fetcher) });
    }

    const categoryWorks = fieldWorks("ctx.category_id").concat(fieldWorks("ctx.category_name"));
    const categoryConditionWorks = works.filter((work) => work.rules.some((rule) => rule.enabled &&
      rule.conditions.all.some((condition) => condition.field === "ctx.category_id" ||
        condition.field === "ctx.category_name")));
    const sameGameWorks = fieldWorks("ctx.same_game");
    const cachedCategory = this.readCachedCategory(now);
    const channelId = this.readKv("channel_id");
    const needsOwnCategory = !cachedCategory.fresh && (categoryWorks.length > 0 || sameGameWorks.length > 0);
    const actorChannelWorks = new Map<string, PendingEvalWork[]>();
    for (const work of sameGameWorks) {
      const id = actorId(work);
      if (!id || !isTwitchId(id)) { markFailure(work.row.seq, "ctx.same_game"); continue; }
      const group = actorChannelWorks.get(id) ?? [];
      group.push(work);
      actorChannelWorks.set(id, group);
    }
    const channelIds = [...new Set([...(needsOwnCategory && channelId && isTwitchId(channelId) ? [channelId] : []),
      ...actorChannelWorks.keys()])];
    const channelWorks = [...categoryWorks, ...sameGameWorks];
    if ((needsOwnCategory && (!channelId || !isTwitchId(channelId))) ||
        channelWorks.length > 0 && !this.env.TWITCH_CLIENT_ID) {
      for (const work of channelWorks) {
        for (const field of work.fields.filter((item) => ["ctx.category_id", "ctx.category_name", "ctx.same_game"].includes(item))) {
          markFailure(work.row.seq, field);
        }
      }
    } else if (channelIds.length > 0) {
      const channelSeqs = [...new Set(channelWorks.map((work) => work.row.seq))];
      tasks.push({ kind: "channels", userIds: channelIds, seqs: channelSeqs,
        run: async () => this.withAppAccessToken((token) => getChannels(token, this.env.TWITCH_CLIENT_ID!, channelIds,
          fetcher), fetcher) });
    }

    const roleWorks = fieldWorks("ctx.role");
    const nonChatRoleWorks = roleWorks.filter((work) => work.event.type !== "channel.chat.message");
    const roleIds = uniqueIds(roleWorks);
    const storedUserToken = channelId ? await this.readUserToken(channelId) : null;
    const testTokenAvailable = this.env.TEST_MODE === "1" && this.userAccessTokenOverrideForTest !== null;
    const roleScopes: Record<RoleSource, string> = {
      follower: "moderator:read:followers",
      sub: "channel:read:subscriptions",
      mod: "moderation:read",
      vip: "channel:read:vips"
    };
    const roleSourcesFor = (work: PendingEvalWork): RoleSource[] => [...new Set(work.rules
      .filter((rule) => rule.enabled)
      .flatMap((rule) => rule.conditions.all.filter((condition) => condition.field === "ctx.role" &&
        Array.isArray(condition.value)).flatMap((condition) => condition.value as unknown[])
        .filter((role): role is RoleSource => role === "follower" || role === "sub" || role === "mod" || role === "vip")))];
    const roleSourceAvailable = (source: RoleSource): boolean => testTokenAvailable ||
      storedUserToken?.scopes.includes(roleScopes[source]) === true;
    const markRoleUnavailable = (work: PendingEvalWork, source: RoleSource): void => {
      if (work.event.type !== "channel.chat.message" || source === "follower") {
        markFailure(work.row.seq, `ctx.role:${source}`);
      }
    };
    for (const work of roleWorks) if (!actorId(work) || !isTwitchId(actorId(work))) {
      for (const source of roleSourcesFor(work)) markRoleUnavailable(work, source);
    }
    if (roleWorks.length > 0 && roleIds.length > 0) {
      if (!this.env.TWITCH_CLIENT_ID || !channelId || !isTwitchId(channelId)) {
        for (const work of roleWorks) {
          for (const source of roleSourcesFor(work)) markRoleUnavailable(work, source);
        }
      } else {
        for (const source of ["follower", "mod", "vip", "sub"] as const) {
          const sourceWorks = (source === "follower" ? roleWorks : nonChatRoleWorks)
            .filter((work) => roleSourcesFor(work).includes(source));
          const sourceIds = uniqueIds(sourceWorks);
          if (sourceWorks.length === 0) continue;
          if (!roleSourceAvailable(source)) {
            for (const work of sourceWorks) markRoleUnavailable(work, source);
            continue;
          }
          if (source === "follower") {
            for (const id of sourceIds) {
              const idWorks = sourceWorks.filter((work) => actorId(work) === id);
              tasks.push({ kind: "followers", userIds: [id], seqs: idWorks.map((work) => work.row.seq),
                run: async () => this.withUserAccessToken((token) => getChannelFollowers(token,
                  this.env.TWITCH_CLIENT_ID!, channelId, [id], fetcher), fetcher, budget) });
            }
          } else {
            const kind = source === "mod" ? "moderators" : source === "vip" ? "vips" : "subscriptions";
            const run = (token: string): Promise<unknown> => source === "mod"
              ? getModerators(token, this.env.TWITCH_CLIENT_ID!, channelId, sourceIds, fetcher)
              : source === "vip" ? getVips(token, this.env.TWITCH_CLIENT_ID!, channelId, sourceIds, fetcher)
                : getSubscriptions(token, this.env.TWITCH_CLIENT_ID!, channelId, sourceIds, fetcher);
            tasks.push({ kind, userIds: sourceIds, seqs: sourceWorks.map((work) => work.row.seq),
              run: async () => this.withUserAccessToken(run, fetcher, budget) });
          }
        }
      }
    }

    let taskIndex = 0;
    await Promise.all(Array.from({ length: Math.min(REMOTE_FETCH_CONCURRENCY, tasks.length) }, async () => {
      while (taskIndex < tasks.length) {
        const task = tasks[taskIndex++]!;
        try {
          const value = await task.run();
          task.ok = task.seqs.some((seq) => {
            const work = works.find((candidate) => candidate.row.seq === seq);
            return work !== undefined && this.pendingEvalIsCurrent(work);
          });
          task.value = value;
        } catch (error) {
          task.error = error instanceof Error ? error.message : "unknown_error";
          if (error instanceof Error && (error.message === "tick_subrequest_budget_exceeded" ||
              error.message === "tick_deadline_exceeded" ||
              budget !== undefined && Date.now() >= budget.deadlineAt)) {
            task.deferred = true;
          } else task.ok = false;
        }
      }
    }));

    const resolvedAt = Math.max(now, Date.now());
    const deferredSeqs = new Set(tasks.filter((task) => task.deferred).flatMap((task) => task.seqs));
    for (const task of tasks) {
      if (task.deferred) continue;
      if (!task.ok) {
        for (const seq of task.seqs) {
          const work = works.find((candidate) => candidate.row.seq === seq);
          if (!work || !this.pendingEvalIsCurrent(work)) continue;
          const fields = task.kind === "users" ? ["ctx.account_age_days"] : task.kind === "actor_channel"
            ? ["ctx.same_game"] : task.kind === "own_channel"
              ? work.fields.filter((field) => ["ctx.category_id", "ctx.category_name", "ctx.same_game"].includes(field))
              : task.kind === "channels"
                ? work.fields.filter((field) => ["ctx.category_id", "ctx.category_name", "ctx.same_game"].includes(field))
              : task.kind === "followers" ? ["ctx.role:follower"] : task.kind === "moderators"
                ? ["ctx.role:mod"] : task.kind === "vips" ? ["ctx.role:vip"] : ["ctx.role:sub"];
          fields.forEach((field) => markFailure(seq, field));
        }
        continue;
      }
      const active = task.seqs.some((seq) => {
        const work = works.find((candidate) => candidate.row.seq === seq);
        return work !== undefined && this.pendingEvalIsCurrent(work);
      });
      if (!active) continue;
      if (task.kind === "users") this.cacheAccountAgeUsers(task.userIds, Array.isArray(task.value) ? task.value : [], resolvedAt);
      const roleSource: RoleSource | null = task.kind === "followers" ? "follower" :
        task.kind === "moderators" ? "mod" : task.kind === "vips" ? "vip" :
          task.kind === "subscriptions" ? "sub" : null;
      if (roleSource) {
        const returnedIds = new Set(asRecords(task.value).map((item) => item.user_id));
        for (const id of task.userIds) this.cacheUserRoles(id, { [roleSource]: returnedIds.has(id) }, resolvedAt, roleSource);
      }
      if (task.kind === "own_channel") this.cacheChannelCategory(task.value, now);
      if (task.kind === "channels" && channelId && needsOwnCategory) {
        const records = asRecords(task.value);
        const owner = records.find((item) => item.broadcaster_id === channelId) ??
          (task.userIds.length === 1 ? records[0] : null);
        this.cacheChannelCategory(owner ?? null, resolvedAt);
      }
    }

    const actorCategories = new Map<string, { ok: boolean; category: { id: string | null; name: string | null } | null }>();
    for (const task of tasks.filter((item) => item.kind === "actor_channel")) {
      if (!task.actorId) continue;
      actorCategories.set(task.actorId, { ok: task.ok === true, category: categoryFromHelix(task.value) });
    }
    const batchedChannelTask = tasks.find((task) => task.kind === "channels");
    if (batchedChannelTask) {
      const records = asRecords(batchedChannelTask.value);
      for (const id of actorChannelWorks.keys()) {
        const record = records.find((item) => item.broadcaster_id === id) ??
          (batchedChannelTask.userIds.length === 1 ? records[0] : null);
        actorCategories.set(id, { ok: batchedChannelTask.ok === true, category: categoryFromHelix(record ?? null) });
      }
    }
    const ownCategory = this.readCachedCategory(resolvedAt);
    if (cachedCategory.fresh && !ownCategory.fresh) {
      for (const work of categoryConditionWorks) deferredSeqs.add(work.row.seq);
    }
    for (const work of sameGameWorks) {
      const id = actorId(work);
      const actorCategory = id ? actorCategories.get(id) : undefined;
      if (!actorCategory?.ok) {
        if (!failures.get(work.row.seq)?.has("ctx.same_game")) markFailure(work.row.seq, "ctx.same_game");
        continue;
      }
      if (!ownCategory.fresh) {
        deferredSeqs.add(work.row.seq);
        continue;
      }
      const same = actorCategory.category?.id !== null && actorCategory.category?.id !== undefined &&
        ownCategory.value?.id !== null && ownCategory.value?.id !== undefined &&
        actorCategory.category.id === ownCategory.value.id;
      valuesFor(work.row.seq)["ctx.same_game"] = same;
    }

    for (const work of works) {
      if (deferredSeqs.has(work.row.seq) || !this.pendingEvalIsCurrent(work)) {
        continue;
      }
      try {
        await this.resolvePendingEval(work, resolvedAt, failures.get(work.row.seq) ?? new Set(),
          overrides.get(work.row.seq) ?? {});
      } catch {
        this.failPendingEvaluation(work.row.seq, work.planJson, "remote_eval_failed", resolvedAt);
      }
    }
  }

  private failPendingEvaluation(seq: number, plan: string | null, reason: string, now: number): void {
    const currentTrace = parseJson(this.ctx.storage.sql.exec<{ trace: string | null }>(
      "SELECT trace FROM event WHERE seq = ?", seq
    ).toArray()[0]?.trace ?? null);
    if (isRecord(currentTrace)) currentTrace.reason = reason;
    const result = this.ctx.storage.sql.exec(
      `UPDATE event SET status = 'failed', plan = NULL, fx_pending = 0, render = ?, trace = ?
       WHERE seq = ? AND status = 'pending_eval' AND plan IS ?`,
      JSON.stringify({ fx: [{ type: "system", reason }], reason, at: now }),
      JSON.stringify(reboundStoredDecisionTrace(currentTrace)), seq, plan
    );
    if (result.rowsWritten > 0) this.releaseDeferredSubscriptionEnds(seq, now);
  }

  private pendingEvalIsCurrent(work: PendingEvalWork): boolean {
    const current = this.ctx.storage.sql.exec<{ status: string; plan: string | null }>(
      "SELECT status, plan FROM event WHERE seq = ?", work.row.seq
    ).toArray()[0];
    const currentPayload = this.ctx.storage.sql.exec<{ payload: string }>(
      "SELECT payload FROM event WHERE seq = ?", work.row.seq
    ).toArray()[0]?.payload;
    return current?.status === "pending_eval" && current.plan === work.planJson &&
      currentPayload === work.row.payload;
  }

  private cacheAccountAgeUsers(userIds: string[], users: unknown[], now: number): void {
    const records = asRecords(users);
    for (const userId of userIds) {
      const user = records.find((candidate) => candidate.id === userId);
      const profile = user && typeof user.profile_image_url === "string" ? safeAvatarUrl(user.profile_image_url) : null;
      this.ctx.storage.sql.exec(
        `INSERT INTO user_cache (user_id, login, display_name, profile_image_url, created_at_twitch, roles, fetched_at,
          account_age_fetched_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET login = COALESCE(excluded.login, user_cache.login),
          display_name = COALESCE(excluded.display_name, user_cache.display_name),
          profile_image_url = COALESCE(excluded.profile_image_url, user_cache.profile_image_url),
          created_at_twitch = excluded.created_at_twitch, fetched_at = MAX(user_cache.fetched_at, excluded.fetched_at),
          account_age_fetched_at = excluded.account_age_fetched_at`,
        userId,
        typeof user?.login === "string" ? user.login : null,
        typeof user?.display_name === "string" ? user.display_name : null,
        profile,
        typeof user?.created_at === "string" ? user.created_at : null,
        now, now
      );
    }
  }

  private cacheChannelCategory(value: unknown, now: number): void {
    const current = parseJson(this.readKv("channel_state"));
    const state = isRecord(current) ? current : {};
    const category = categoryFromHelix(value);
    this.writeKv("channel_state", JSON.stringify({ ...state, category, category_fetched_at: now }));
  }

  private cacheUserRoles(userId: string, roles: Partial<Record<RoleSource, boolean>>, now: number,
    source: RoleSource | "all"): void {
    const cached = this.readRemoteUserCache(userId);
    const existing = parseJson(cached?.roles ?? null);
    const prior = isRecord(existing) ? existing : {};
    const updated = source === "all"
      ? { ...prior, ...roles, at: now, vip_at: now, mod_at: now, sub_at: now, follower_at: now }
      : { ...prior, ...roles, [`${source}_at`]: now };
    this.ctx.storage.sql.exec(
      `INSERT INTO user_cache (user_id, profile_image_url, created_at_twitch, roles, fetched_at,
        account_age_fetched_at, roles_fetched_at)
       VALUES (?, NULL, NULL, ?, ?, NULL, ?)
       ON CONFLICT(user_id) DO UPDATE SET roles = excluded.roles, roles_fetched_at = excluded.roles_fetched_at`,
      userId, JSON.stringify(updated), cached?.fetched_at ?? 0, now
    );
  }

  private async resolvePendingEval(work: PendingEvalWork, now: number, failures: Set<string>,
    overrides: Record<string, unknown>): Promise<void> {
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", work.row.seq).toArray()[0];
    if (!row || row.status !== "pending_eval" || row.plan !== work.planJson) return;
    if (row.received_at + PENDING_EVAL_TTL_MS <= now) {
      this.ctx.storage.transactionSync(() => {
        if (!this.applyExpiredSubscriptionEvidence(row, now)) return;
        const trace = parseJson(row.trace);
        if (isRecord(trace)) trace.reason = "pending_eval_expired";
        const expired = this.ctx.storage.sql.exec(
          "UPDATE event SET status = 'expired', plan = NULL, render = ?, trace = ? WHERE seq = ? AND status = 'pending_eval'",
          JSON.stringify({ fx: [{ type: "system", reason: "remote_eval_expired" }], reason: "remote_eval_expired", at: now }),
          JSON.stringify(reboundStoredDecisionTrace(trace)), row.seq);
        if (expired.rowsWritten > 0) this.releaseDeferredSubscriptionEnds(row.seq, now);
        if (expired.rowsWritten > 0 && (row.event_type === "channel.subscribe" ||
            row.event_type === "channel.subscription.message")) {
          this.ctx.storage.sql.exec("DELETE FROM sub_merge WHERE message_id = ?", row.message_id);
        }
      });
      return;
    }
    const actor = work.event.actor ?? { id: row.user_id, login: row.user_login, name: row.user_name };
    const encounteredFailures = new Set<string>();
    let decision: Decision;
    const storedPlan = parseJson(row.plan);
    const deferredSeq = isRecord(storedPlan) && Number.isSafeInteger(storedPlan.defer_until_seq)
      ? storedPlan.defer_until_seq as number
      : isRecord(storedPlan) && Number.isSafeInteger(storedPlan.merge_blocked_seq)
        ? storedPlan.merge_blocked_seq as number : null;
    const deferredEndSeq = isRecord(storedPlan) && Number.isSafeInteger(storedPlan.defer_until_end_seq)
      ? storedPlan.defer_until_end_seq as number : null;
    if (isRecord(storedPlan) && storedPlan.deferred_by_subscribe === true &&
        (deferredSeq !== null || deferredEndSeq !== null || storedPlan.self_subscribe_hold === true)) {
      let releaseState: "waiting" | "ignored" | "ready" | "needs" = "waiting";
      let releasedDecision: Decision | null = null;
      this.ctx.storage.transactionSync(() => {
        const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq)
          .toArray()[0];
        if (!current || current.status !== "pending_eval" || current.plan !== work.planJson ||
            current.payload !== work.row.payload) return;
        if (this.pendingEvaluationRulesAreStale(work)) {
          this.markPendingEvalRuleChanged(current.seq, now);
          return;
        }
        const predecessor = deferredSeq === null ? null : this.ctx.storage.sql.exec<{ status: string }>(
          "SELECT status FROM event WHERE seq = ?", deferredSeq
        ).toArray()[0];
        const pendingEnd = deferredEndSeq === null ? null : this.ctx.storage.sql.exec<{ seq: number }>(
          "SELECT seq FROM sub_end_reconcile WHERE seq = ? AND defer_until_seq IS NOT NULL", deferredEndSeq
        ).toArray()[0];
        if (predecessor?.status === "pending_eval" || pendingEnd) return;

        const eventPayload = parseJson(current.payload);
        const rawEvent = isRecord(eventPayload) ? eventPayload : {};
        const isSubscribe = current.event_type === "channel.subscribe";
        const isSubscriptionMessage = current.event_type === "channel.subscription.message";
        const eventBaselineGeneration = this.subscriptionBaselineGenerationForPlan(storedPlan);
        let releasedNotice: SubscriptionNotice | null = null;
        let releasedNoticeDeadline: number | null = null;
        let consumedCachedNotice: CachedSubscriptionNoticeEvidence["consumed"] = [];
        if (current.is_test !== 1 && current.user_id && isSubscribe && rawEvent.is_gift !== true) {
          const value = rawEvent.alertwerk_sub_notice;
          let notice: SubscriptionNotice | null = isRecord(value) && ["sub", "prime", "gift"].includes(String(value.kind)) &&
              typeof value.is_prime === "boolean" &&
              (value.duration_months === null || Number.isSafeInteger(value.duration_months))
            ? { kind: value.kind as SubscriptionNotice["kind"], is_prime: value.is_prime,
                duration_months: value.duration_months as number | null,
                tier: isSubscriptionTier(value.tier) ? value.tier : null }
            : null;
          const noticeDeadline = subscriptionNoticeDeadline(isRecord(storedPlan) ? storedPlan : {});
          releasedNoticeDeadline = noticeDeadline;
          const cachedEvidence = this.cachedSubscriptionNotice(current.user_id, rawEvent.tier, now, noticeDeadline);
          if (cachedEvidence) {
            const cachedNotice = cachedEvidence.notice;
            consumedCachedNotice = cachedEvidence.consumed;
            notice = notice ? {
              kind: notice.kind === "prime" || notice.kind === "gift" ? notice.kind
                : cachedNotice.kind === "prime" || cachedNotice.kind === "gift" ? cachedNotice.kind : notice.kind,
              is_prime: notice.is_prime || cachedNotice.is_prime,
              duration_months: cachedNotice.duration_months ?? notice.duration_months,
              tier: cachedNotice.tier ?? notice.tier
            } : cachedNotice;
            rawEvent.alertwerk_sub_notice = { kind: notice.kind, is_prime: notice.is_prime,
              duration_months: notice.duration_months, tier: notice.tier };
          }
          releasedNotice = notice;
          let refreshedStamp = this.detectSubscribeStampAtRelease(current.user_id, rawEvent,
            current.occurred_at, now, notice, eventBaselineGeneration,
            isRecord(storedPlan) && storedPlan.sub_family_barrier === true);
          if (noticeDeadline !== null && noticeDeadline <= now &&
              (refreshedStamp.notice === "none" || refreshedStamp.partial_conversion === true ||
                refreshedStamp.conversion_kind_pending === true ||
                refreshedStamp.duration_known !== true && Array.isArray(storedPlan.pending_fields) &&
                  storedPlan.pending_fields.includes("ctx.duration_months"))) {
            const priorStamp = isRecord(rawEvent.alertwerk_sub) ? rawEvent.alertwerk_sub : null;
            refreshedStamp = applySubNotice(refreshedStamp, null);
            if (priorStamp?.duration_known === true && Number.isSafeInteger(priorStamp.duration_months)) {
              refreshedStamp.duration_months = priorStamp.duration_months as number;
            }
          }
          rawEvent.alertwerk_sub = refreshedStamp;
          const updatedPayload = JSON.stringify(rawEvent);
          this.ctx.storage.sql.exec(
            "UPDATE event SET payload = ? WHERE seq = ? AND status = 'pending_eval' AND plan IS ?",
            updatedPayload, current.seq, current.plan
          );
          for (const consumed of consumedCachedNotice) this.ctx.storage.sql.exec(
            "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
            current.user_id, consumed.tier_key, consumed.received_at
          );
          current.payload = updatedPayload;
          const reparsed = parsePersistedEvent(current.event_type, current.event_version, rawEvent);
          if (reparsed.ok) work.event = reparsed.event;
          if (isRecord(storedPlan) && storedPlan.notice_evidence_only === true) {
            this.applyExpiredPrimeSourceEvidence(current, storedPlan);
          } else {
            this.writeSubscribeState(current.user_id, rawEvent, notice, now, current.occurred_at,
              eventBaselineGeneration);
          }
        } else if (current.is_test !== 1 && current.user_id && isSubscribe) {
          this.writeSubscribeState(current.user_id, rawEvent, null, now, current.occurred_at,
            eventBaselineGeneration);
        } else if (current.is_test !== 1 && current.user_id && isSubscriptionMessage) {
          this.writeSubscriptionMessageState(current.user_id, rawEvent, now, current.occurred_at,
            current.seq, eventBaselineGeneration);
        }

        const systemReason = isSubscribe || isSubscriptionMessage
          ? this.systemFilter(current.event_type as EventType, rawEvent, actor, current.received_at) : null;
        if (systemReason) {
          const trace = parseJson(current.trace);
          if (isRecord(trace)) trace.reason = systemReason;
          if (current.is_test !== 1 && systemReason === "gift_recipient") {
            this.bumpBasicHistory(current.event_type as EventType, actor, rawEvent, now);
          }
          const ignored = this.ctx.storage.sql.exec(
            `UPDATE event SET status = 'ignored', rule_id = NULL, choice_index = NULL, priority = 0,
              fx_pending = 0, plan = NULL, render = ?, trace = ?
             WHERE seq = ? AND status = 'pending_eval' AND plan IS ?`,
            JSON.stringify({ fx: [{ type: "system", reason: systemReason }] }),
            JSON.stringify(reboundStoredDecisionTrace(trace)), current.seq, current.plan
          );
          if (ignored.rowsWritten > 0) {
            this.releaseDeferredSubscriptionEnds(current.seq, now);
            if (isSubscribe && current.is_test !== 1 && current.user_id && releasedNotice) {
              this.clearResolvedSubscriptionNotices(current.user_id, rawEvent.tier, current.seq,
                releasedNoticeDeadline ?? now);
            }
          }
          releaseState = "ignored";
          return;
        }

        if (current.is_test !== 1 && current.event_type !== "stream.online" &&
            current.event_type !== "stream.offline" && current.event_type !== "channel.follow" &&
            current.event_type !== "channel.chat.message") {
          this.ctx.storage.sql.exec("INSERT INTO recent (event_type, user_id, at_ms) VALUES (?, ?, ?)",
            current.event_type, actor.id, now);
        }
        const snapshot = this.captureContext(work.event, actor, current.blocked === 1, now,
          current.is_test === 1, work.rules);
        const noticeDeadline = subscriptionNoticeDeadline(isRecord(storedPlan) ? storedPlan : {});
        const requiresNoticeHold = storedPlan.notice_hold_required === true ||
          isSubscribe && this.subscriptionNoticeHoldRequired(work.event, rawEvent.alertwerk_sub, snapshot, now);
        const noticeEvidenceStillPending = isSubscribe &&
          this.subscriptionNoticeHoldRequired(work.event, rawEvent.alertwerk_sub, snapshot, now);
        const mustEstablishNoticeHold = requiresNoticeHold && noticeEvidenceStillPending && noticeDeadline === null;
        const discoveryFailures = new Set<string>();
        const releaseEnv: EvalEnv = {
          now,
          rulesFor: (type) => type === ruleEventTypeFor(work.event.type) ? work.rules : [],
          random: () => Math.random(),
          snapshot: () => snapshot,
          inBlocklist: (userId) => this.isBlocklistedId(userId),
          nameHitsTerms: (value) => this.nameHitsBlockTerms(value),
          listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
            "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
          ).toArray().length > 0,
          cooldownUntil: (ruleId, key) => this.ctx.storage.sql.exec<{ until_ms: number }>(
            "SELECT until_ms FROM cooldown WHERE rule_id = ? AND scope_key = ?", ruleId, key
          ).toArray()[0]?.until_ms ?? 0,
          remote: (rule) => this.remoteConditionValues(rule, work.event, now, current.is_test === 1,
            failures, overrides, discoveryFailures, isRecord(work.options.fields) ? work.options.fields : {})
        };
        const releasedFields = remoteFieldsForEvaluation(work.event, work.rules, snapshot, releaseEnv);
        const allowRemote = work.fields.length > 0 && !mustEstablishNoticeHold &&
          releasedFields.every((field) => work.fields.includes(field));
        releasedDecision = this.evaluateEvent(work.event, actor, current.blocked === 1, now, work.options,
          snapshot, allowRemote, mustEstablishNoticeHold ? new Set() : failures, overrides,
          encounteredFailures, work.rules);
        if (current.is_test !== 1 && isSubscribe &&
            ["needs", "match", "cooldown"].includes(releasedDecision.kind)) {
          const stamp = isRecord(rawEvent.alertwerk_sub) ? rawEvent.alertwerk_sub : null;
          const beforeRuleId = releasedDecision.kind === "match" || releasedDecision.kind === "cooldown"
            ? releasedDecision.rule.id : undefined;
          if (stamp && stamp.duration_known !== true && this.subscriptionDurationRuleAppliesLocally(
              work.event, snapshot, now, beforeRuleId)) {
            const pendingTrace = structuredClone(releasedDecision.trace);
            if (beforeRuleId !== undefined) {
              const selectedTrace = pendingTrace.rules.find((rule) => rule.id === beforeRuleId);
              if (selectedTrace) selectedTrace.outcome = "pending";
            }
            pendingTrace.reason = "pending_eval";
            releasedDecision = { kind: "needs", fields: [...new Set([...(releasedDecision.kind === "needs"
              ? releasedDecision.fields : []), "ctx.duration_months"])], snapshot, trace: pendingTrace };
          }
        }
        if (current.is_test !== 1 && current.event_type !== "stream.online" &&
            current.event_type !== "stream.offline") {
          this.bumpBasicHistory(current.event_type as EventType, actor, rawEvent, now);
        }

        const releasedPlan: Record<string, unknown> = { ...storedPlan, ctx: snapshot,
          pending_fields: releasedDecision.kind === "needs" ? releasedDecision.fields : [] };
        if (isSubscribe && requiresNoticeHold) releasedPlan.notice_hold_required = true;
        delete releasedPlan.defer_until_seq;
        delete releasedPlan.defer_until_end_seq;
        delete releasedPlan.deferred_by_subscribe;
        delete releasedPlan.self_subscribe_hold;
        delete releasedPlan.merge_blocked_seq;
        delete releasedPlan.cooldown_blocked_seq;
        delete releasedPlan.cooldown_blocked_until;
        if (isSubscribe || isSubscriptionMessage) releasedPlan.sub_family_barrier = true;
        else delete releasedPlan.sub_family_barrier;
        if (isSubscribe && releasedDecision.kind === "needs") {
          if (this.subscriptionNoticeHoldRequired(work.event, rawEvent.alertwerk_sub, snapshot, now)) {
            const noticeDeadline = subscriptionNoticeDeadline(releasedPlan) ?? now + SUB_NOTICE_HOLD_MS;
            releasedPlan.notice_deadline_at = noticeDeadline;
            releasedPlan.hold_until = noticeDeadline;
            delete releasedPlan.notice_received_at;
          }
        }
        const releasedPlanJson = JSON.stringify(releasedPlan);
        this.ctx.storage.sql.exec(
          "UPDATE event SET plan = ?, trace = ? WHERE seq = ? AND status = 'pending_eval' AND plan IS ?",
          releasedPlanJson, JSON.stringify(boundDecisionTrace(releasedDecision.trace)), current.seq, current.plan
        );
        row.plan = releasedPlanJson;
        work.planJson = releasedPlanJson;
        work.snapshot = snapshot;
        work.row.payload = current.payload;
        releaseState = releasedDecision.kind === "needs" ? "needs" : "ready";
      });
      if ((releaseState as string) !== "ready" || !releasedDecision) return;
      decision = releasedDecision;
    } else {
      decision = this.evaluateEvent(work.event, actor, row.blocked === 1, now, work.options,
        work.snapshot, true, failures, overrides, encounteredFailures, work.rules);
    }
    const selectedActions = decision.kind === "match" ? decision.plan.actions : [];
    const selectedTopfiId = selectedActions.some((action) => action.type === "topfi")
      ? await topfiEventId(row.message_id) : null;
    this.ctx.storage.transactionSync(() => {
      const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
      if (!current || current.status !== "pending_eval") return;
      if (current.plan !== work.planJson || current.payload !== work.row.payload) {
        return;
      }
      if (this.pendingEvaluationRulesAreStale(work)) {
        this.markPendingEvalRuleChanged(current.seq, now);
        return;
      }
      if (decision.kind === "match" || decision.kind === "cooldown") {
        const selectedRule = this.ctx.storage.sql.exec<{ record_id: string }>(
          "SELECT record_id FROM rule WHERE id = ?", decision.rule.id
        ).toArray()[0];
        if (!selectedRule || selectedRule.record_id !== decision.rule.record_id) {
          this.markPendingEvalRuleChanged(current.seq, now);
          return;
        }
      }
      const cooldownScope = decision.kind === "match" ? decision.cooldownWrite?.key
        : decision.kind === "cooldown" ? decision.scopeKey : undefined;
      const cooldownPredecessor = cooldownScope
        ? this.earlierPendingCooldownEventBefore(current.event_type as EventType, cooldownScope, current.seq)
        : null;
      if (cooldownPredecessor) {
        const storedPlan = parseJson(current.plan);
        const plan = isRecord(storedPlan) ? storedPlan : {};
        if (!this.addEventBarrier(plan, "cooldown_blocked_seq", current.seq, cooldownPredecessor.seq)) {
          return;
        }
        this.ctx.storage.sql.exec(
          "UPDATE event SET plan = ? WHERE seq = ? AND status = 'pending_eval' AND plan IS ?",
          JSON.stringify(plan), current.seq, current.plan
        );
        return;
      }
      if (row.event_type === "channel.chat.message" && decision.kind === "silent") {
        this.ctx.storage.sql.exec("DELETE FROM event WHERE seq = ? AND status = 'pending_eval' AND plan = ?",
          row.seq, work.planJson);
        return;
      }
      if (row.event_type === "channel.chat.message" && row.is_test !== 1 &&
          (decision.kind === "match" || decision.kind === "cooldown") &&
          !this.consumeChatActionCapacity(Date.now())) {
        this.ctx.storage.sql.exec("DELETE FROM event WHERE seq = ? AND status = 'pending_eval' AND plan = ?",
          row.seq, work.planJson);
        return;
      }
      let status: EventStatus = "ignored";
      let ruleId: number | null = null;
      let choiceIndex: number | null = null;
      let priority = 0;
      let fxPending = 0;
      let plan: Record<string, unknown> | null = null;
      const render: Record<string, unknown> = { fx: [], at: now };
      const trace = decision.trace;
      if (decision.kind === "cooldown") {
        status = "cooldown";
        ruleId = decision.rule.id;
        render.fx = [{ type: "system", reason: "cooldown" }];
        render.reason = "cooldown";
      } else if (decision.kind === "match") {
        ruleId = decision.rule.id;
        choiceIndex = decision.plan.choice_index;
        priority = decision.priority;
        const actions = decision.plan.actions;
        plan = { ...decision.plan, actions, tts_user_text: decision.rule.tts_user_text,
          ...(work.options.isTest === true ? { opts: work.options } : {}) };
        const hasAlert = actions.some((action) => action.type === "alert" || action.type === "topfi");
        const onlyIgnore = actions.length > 0 && actions.every((action) => action.type === "ignore");
        status = onlyIgnore ? "ignored" : hasAlert ? "queued" : "done";
        if (actions.some((action) => action.state === "pending" && requiresFx(action))) fxPending = 1;
        if (decision.cooldownWrite) this.writeCooldown({ ruleId: decision.cooldownWrite.ruleId,
          scopeKey: decision.cooldownWrite.key, untilMs: decision.cooldownWrite.untilMs });
      } else {
        render.fx = [{ type: "system", reason: "no_fallback" }];
        render.reason = "no_fallback";
      }
      if (encounteredFailures.size > 0) {
        const fx = Array.isArray(render.fx) ? render.fx : [];
        for (const field of encounteredFailures) fx.push({ type: "system", reason: `enrich_failed:${field}` });
        render.fx = fx;
      }
      this.ctx.storage.sql.exec(
        `UPDATE event SET status = ?, rule_id = ?, choice_index = ?, priority = ?, fx_pending = ?, plan = ?, render = ?, trace = ?
         WHERE seq = ? AND status = 'pending_eval'`,
        status, ruleId, choiceIndex, priority, fxPending, plan ? JSON.stringify(plan) : null,
        Array.isArray(render.fx) && render.fx.length === 0 ? null : JSON.stringify(render),
        JSON.stringify(boundDecisionTrace(trace)), row.seq
      );
      this.persistTopfiIdForSelectedActions(row.seq, selectedActions, selectedTopfiId);
      const payload = parseJson(current.payload);
      const storedPlan = parseJson(current.plan);
      if (row.event_type === "channel.subscribe" && row.is_test !== 1 && row.user_id && isRecord(payload) &&
          isRecord(storedPlan) && storedPlan.notice_evidence_only === true) {
        this.applyExpiredPrimeSourceEvidence(current, storedPlan);
      } else if (row.event_type === "channel.subscribe" && row.is_test !== 1 && row.user_id && isRecord(payload) &&
          isRecord(payload.alertwerk_sub) && payload.alertwerk_sub.notice === "matched" &&
          isRecord(payload.alertwerk_sub_notice) && payload.alertwerk_sub_notice.is_prime === true) {
        const noticeValue = payload.alertwerk_sub_notice;
        const kind = noticeValue.kind === "prime" || noticeValue.kind === "gift" ? noticeValue.kind : "sub";
        const durationMonths = Number.isSafeInteger(noticeValue.duration_months)
          ? noticeValue.duration_months as number : null;
        this.writeSubscribeState(row.user_id, payload, { kind, is_prime: true, duration_months: durationMonths,
          tier: isSubscriptionTier(noticeValue.tier) ? noticeValue.tier : null }, now, row.occurred_at,
          this.subscriptionBaselineGenerationForPlan(current.plan));
      }
      if (row.event_type === "channel.subscribe" && row.is_test !== 1 && row.user_id && isRecord(payload)) {
        const stamp = isRecord(payload.alertwerk_sub) ? payload.alertwerk_sub : null;
        const storedPlan = parseJson(current.plan);
        const deadlineAt = isRecord(storedPlan) ? subscriptionNoticeDeadline(storedPlan) : null;
        const noticeReceivedAt = isRecord(storedPlan) && Number.isSafeInteger(storedPlan.notice_received_at)
          ? storedPlan.notice_received_at as number : null;
        if (stamp?.notice === "matched" && (deadlineAt !== null || noticeReceivedAt !== null)) {
          this.clearResolvedSubscriptionNotices(row.user_id, payload.tier, row.seq,
            deadlineAt ?? noticeReceivedAt!);
        }
      }
      if (status === "queued") this.enforceQueueLimit(row.seq, priority, now);
      const finalStatus = this.ctx.storage.sql.exec<{ status: string }>(
        "SELECT status FROM event WHERE seq = ?", row.seq
      ).toArray()[0]?.status;
      if (finalStatus && finalStatus !== "pending_eval") this.releaseDeferredSubscriptionEnds(row.seq, now);
      if (!current.is_test && (row.event_type === "channel.subscribe" || row.event_type === "channel.subscription.message") &&
          row.user_id) {
        const hasOutput = decision.kind === "match" && decision.plan.actions.some((action) => action.type !== "ignore");
        if (hasOutput && finalStatus && ["queued", "done"].includes(finalStatus)) {
          this.ctx.storage.sql.exec(
            `INSERT INTO sub_merge (user_id, first_received_at, message_id) VALUES (?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET first_received_at = excluded.first_received_at,
              message_id = excluded.message_id WHERE sub_merge.message_id = excluded.message_id
                OR sub_merge.first_received_at <= excluded.first_received_at - ?`,
            row.user_id, row.received_at, row.message_id, SUB_MERGE_WINDOW_MS
          );
        } else this.ctx.storage.sql.exec("DELETE FROM sub_merge WHERE user_id = ? AND message_id = ?",
          row.user_id, row.message_id);
      }
    });
  }

  private applyExpiredSubscriptionEvidence(row: EventSqlRow, now: number): boolean {
    if (row.is_test === 1 || (row.event_type !== "channel.subscribe" &&
        row.event_type !== "channel.subscription.message") || !row.user_id) return true;
    const storedPlanValue = parseJson(row.plan);
    if (!isRecord(storedPlanValue)) return true;
    const storedPlan = storedPlanValue;
    if (storedPlan.notice_evidence_only === true) {
      this.applyExpiredPrimeSourceEvidence(row, storedPlan);
      return true;
    }
    const held = storedPlan.deferred_by_subscribe === true || storedPlan.notice_hold_required === true ||
      Number.isSafeInteger(storedPlan.notice_deadline_at);
    if (!held) return true;

    const deferredSeq = Number.isSafeInteger(storedPlan.defer_until_seq) ? storedPlan.defer_until_seq as number
      : Number.isSafeInteger(storedPlan.merge_blocked_seq) ? storedPlan.merge_blocked_seq as number : null;
    const predecessor = deferredSeq === null ? null : this.ctx.storage.sql.exec<{ status: string }>(
      "SELECT status FROM event WHERE seq = ?", deferredSeq
    ).toArray()[0];
    const deferredEndSeq = Number.isSafeInteger(storedPlan.defer_until_end_seq)
      ? storedPlan.defer_until_end_seq as number : null;
    const pendingEnd = deferredEndSeq === null ? null : this.ctx.storage.sql.exec<{ seq: number }>(
      "SELECT seq FROM sub_end_reconcile WHERE seq = ? AND defer_until_seq IS NOT NULL", deferredEndSeq
    ).toArray()[0];
    if (predecessor?.status === "pending_eval" || pendingEnd) return false;

    const payloadValue = parseJson(row.payload);
    if (!isRecord(payloadValue)) return true;
    const payload = payloadValue;
    const baselineGeneration = this.subscriptionBaselineGenerationForPlan(storedPlan);
    if (row.event_type === "channel.subscribe") {
      let notice: SubscriptionNotice | null = null;
      const embeddedNotice = payload.alertwerk_sub_notice;
      if (payload.is_gift !== true && isRecord(embeddedNotice) &&
          ["sub", "prime", "gift"].includes(String(embeddedNotice.kind)) &&
          typeof embeddedNotice.is_prime === "boolean" &&
          (embeddedNotice.duration_months === null || Number.isSafeInteger(embeddedNotice.duration_months))) {
        notice = { kind: embeddedNotice.kind as SubscriptionNotice["kind"],
          is_prime: embeddedNotice.is_prime, duration_months: embeddedNotice.duration_months as number | null,
          tier: isSubscriptionTier(embeddedNotice.tier) ? embeddedNotice.tier : null };
      }
      const noticeDeadline = subscriptionNoticeDeadline(storedPlan);
      const cached = payload.is_gift === true ? null
        : this.cachedSubscriptionNotice(row.user_id, payload.tier, now, noticeDeadline);
      if (cached) {
        notice = notice ? {
          kind: notice.kind === "prime" || notice.kind === "gift" ? notice.kind
            : cached.notice.kind === "prime" || cached.notice.kind === "gift" ? cached.notice.kind : notice.kind,
          is_prime: notice.is_prime || cached.notice.is_prime,
          duration_months: cached.notice.duration_months ?? notice.duration_months,
          tier: cached.notice.tier ?? notice.tier
        } : cached.notice;
        payload.alertwerk_sub_notice = { kind: notice.kind, is_prime: notice.is_prime,
          duration_months: notice.duration_months, tier: notice.tier };
      }
      if (payload.is_gift !== true) {
        payload.alertwerk_sub = this.detectSubscribeStampAtRelease(row.user_id, payload, row.occurred_at,
          now, notice, baselineGeneration, storedPlan.sub_family_barrier === true);
        this.ctx.storage.sql.exec("UPDATE event SET payload = ? WHERE seq = ? AND status = 'pending_eval'",
          JSON.stringify(payload), row.seq);
      }
      this.writeSubscribeState(row.user_id, payload, notice, now, row.occurred_at, baselineGeneration);
      for (const consumed of cached?.consumed ?? []) this.ctx.storage.sql.exec(
        "DELETE FROM sub_notice WHERE user_id = ? AND tier_key = ? AND received_at = ?",
        row.user_id, consumed.tier_key, consumed.received_at
      );
    } else {
      this.writeSubscriptionMessageState(row.user_id, payload, now, row.occurred_at, row.seq, baselineGeneration);
    }
    return true;
  }

  private applyExpiredPrimeSourceEvidence(row: EventSqlRow, plan: Record<string, unknown>): void {
    if (row.event_type !== "channel.subscribe" || !row.user_id) return;
    const payload = parseJson(row.payload);
    const notice = isRecord(payload) ? payload.alertwerk_sub_notice : null;
    if (!isRecord(payload) || payload.is_gift === true || payload.tier !== "1000" || !isRecord(notice) ||
        notice.kind !== "sub" || notice.is_prime !== true || notice.tier !== "1000") return;
    const baselineGeneration = this.subscriptionBaselineGenerationForPlan(plan);
    // Keep freshness tied to the original subscription so deferred ends can still reconcile.
    this.ctx.storage.sql.exec(
      `UPDATE sub_state SET source = 'prime'
       WHERE user_id = ? AND tier = '1000' AND source = 'paid' AND ended_at IS NULL
         AND baseline_generation = ? AND source_event_at = ?
         AND NOT EXISTS (SELECT 1 FROM sub_end_reconcile WHERE user_id = ? AND defer_until_seq IS NULL
           AND baseline_generation = ? AND tier = '1000' AND is_gift = 0 AND source_event_at > ?)`,
      row.user_id, baselineGeneration, row.occurred_at, row.user_id, baselineGeneration, row.occurred_at,
    );
  }

  private readStageHolder(): StageHolderRow | null {
    return this.ctx.storage.sql.exec<StageHolderRow>(
      "SELECT seq, status, phase, deadline_at FROM event WHERE deadline_at IS NOT NULL LIMIT 1"
    ).toArray()[0] ?? null;
  }

  private readKv(key: string): string | null {
    return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null;
  }

  private nextArrivalSequence(): number {
    const currentValue = Number(this.readKv("sub_arrival_seq"));
    const current = Number.isSafeInteger(currentValue) && currentValue >= 0 ? currentValue : 0;
    const next = current + 1;
    if (!Number.isSafeInteger(next)) throw new RangeError("sub_arrival_sequence_exhausted");
    this.writeKv("sub_arrival_seq", String(next));
    return next;
  }

  private attachArrivalBarrier(dependentSeq: number, predecessorSeq: number,
    attach: () => void): boolean {
    if (!Number.isSafeInteger(dependentSeq) || !Number.isSafeInteger(predecessorSeq) ||
        predecessorSeq >= dependentSeq) return false;
    attach();
    return true;
  }

  private addEventBarrier(plan: Record<string, unknown>, field: string, dependentSeq: number,
    predecessorSeq: number): boolean {
    return this.attachArrivalBarrier(dependentSeq, predecessorSeq, () => { plan[field] = predecessorSeq; });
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
    return this.readAdminConfig().suspended || this.isSuspensionCleanupPending();
  }

  private readLinkGenerations(): LinkGenerations {
    const parsed = parseJson(this.readKv("link_gen"));
    const value = isRecord(parsed) ? parsed : {};
    return {
      overlay: validGeneration(value.overlay),
      goal: validGeneration(value.goal)
    };
  }

  private async readTopfiSecret(deferConfigurationSecretReadForTest = false): Promise<TopfiSecret | null> {
    if (this.topfiPostSecretLookup && this.topfiPostSecretPauseEnabledForTest) {
      this.topfiPostSecretPauseEnteredForTest = true;
      await new Promise<void>((resolve) => { this.topfiPostSecretPauseResolversForTest.push(resolve); });
    }
    const parsed = parseJson(this.readKv("topfi_secret"));
    if (!isRecord(parsed) || typeof parsed.kid !== "string" || typeof parsed.iv !== "string" ||
        typeof parsed.ct !== "string") return null;
    const actionEnv = this.actionEnvironment();
    const key = parseTokenEncryptionKeys(actionEnv.TOKEN_ENC_KEYS).find((candidate) => candidate.kid === parsed.kid);
    if (!key) return null;
    const channelId = this.readKv("channel_id");
    if (!channelId) return null;
    const secret = await decryptTopfiSecret(key.bytes, { iv: parsed.iv, ct: parsed.ct }, channelId,
      actionEnv.TOPFI_ALLOWED_ORIGINS);
    if (deferConfigurationSecretReadForTest && this.topfiConfigurationSecretPauseEnabledForTest) {
      this.topfiConfigurationSecretPauseEnabledForTest = false;
      this.topfiConfigurationSecretPauseEnteredForTest = true;
      await new Promise<void>((resolve) => { this.topfiConfigurationSecretPauseResolversForTest.push(resolve); });
    }
    return secret;
  }

  private async readTopfiConfiguration(deferSecretReadForTest = false): Promise<TopfiConfiguration | null> {
    const versionBeforeRead = readGeneration(this.readKv("topfi_secret_version"));
    const secret = await this.readTopfiSecret(deferSecretReadForTest);
    const version = readGeneration(this.readKv("topfi_secret_version"));
    return secret && version === versionBeforeRead ? { secret, version } : null;
  }

  private async revalidateTopfiRequest(expected: TopfiConfiguration, row?: EventSqlRow):
    Promise<TopfiRequestRevalidation> {
    const configuration = await this.readTopfiConfiguration();
    const configurationCurrent = configuration !== null && configuration.version === expected.version &&
      configuration.secret.apiUrl === expected.secret.apiUrl && configuration.secret.apiKey === expected.secret.apiKey &&
      configuration.secret.overlayUrl === expected.secret.overlayUrl;
    if (!row) return { configurationCurrent, eventCurrent: true, row: null };
    const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0] ?? null;
    const planValue = parseJson(current?.plan ?? null);
    const plan = isRecord(planValue) ? planValue : {};
    const topfi = isRecord(plan.topfi) ? plan.topfi : {};
    const eventCurrent = current !== null && current.status === row.status && current.phase === row.phase &&
      current.attempts === row.attempts && topfi.origin === expected.secret.apiUrl &&
      topfi.credential_version === expected.version;
    return { configurationCurrent, eventCurrent, row: current };
  }

  private persistTopfiIdForSelectedActions(seq: number, actions: unknown, eventId: string | null): void {
    if (!eventId || !Array.isArray(actions) ||
        !actions.some((action) => isRecord(action) && action.type === "topfi")) return;
    this.ctx.storage.sql.exec("UPDATE event SET topfi_id = ? WHERE seq = ?", eventId, seq);
  }

  private topfiRequestFetcher(configuration: TopfiConfiguration, row: EventSqlRow | null,
    fetcher: ActionFetcher, permission: "contact" | "delegate" = "delegate",
    beforeDispatch?: (current: EventSqlRow | null) => void): typeof fetch {
    return (input, init) => fetcher(input, init, async () => {
      const revalidation = await this.revalidateTopfiRequest(configuration, row ?? undefined);
      return () => {
        if (this.isSuspended()) throw new TopfiDispatchGuardError("suspended");
        if (permission === "delegate") {
          const settings = parseJson(this.readKv("topfi"));
          if (!isRecord(settings) || settings.enabled !== true) throw new TopfiDispatchGuardError("disabled");
        }
        if (!revalidation.configurationCurrent ||
            readGeneration(this.readKv("topfi_secret_version")) !== configuration.version) {
          throw new TopfiDispatchGuardError("origin_changed");
        }
        let current: EventSqlRow | null = null;
        if (row) {
          current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq)
            .toArray()[0] ?? null;
          if (!current || !revalidation.eventCurrent || current.status !== row.status || current.phase !== row.phase ||
              current.attempts !== row.attempts) throw new TopfiDispatchGuardError("event_changed");
          const planValue = parseJson(current.plan);
          const plan = isRecord(planValue) ? planValue : {};
          const topfi = isRecord(plan.topfi) ? plan.topfi : {};
          if (topfi.origin !== configuration.secret.apiUrl || topfi.credential_version !== configuration.version) {
            throw new TopfiDispatchGuardError("event_changed");
          }
          if (current.deadline_at === null || current.deadline_at <= Date.now()) {
            throw new TopfiDispatchGuardError("unclear_deadline");
          }
        }
        beforeDispatch?.(current);
      };
    });
  }

  private async handleTopfiDispatchGuardFailure(row: EventSqlRow, reason: TopfiDispatchGuardReason,
    now: number, fetcher: ActionFetcher, reservedPostAt?: number): Promise<void> {
    if (reason === "event_changed") return;
    let current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
    if (!current || current.status !== "delegating") return;
    if (reservedPostAt !== undefined && current.phase === "posting") {
      const rolledBack = this.rollbackUnsentTopfiAttempt(current, reservedPostAt);
      if (!rolledBack) return;
      current = rolledBack;
    }
    const planValue = parseJson(current.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfi = isRecord(plan.topfi) ? plan.topfi : {};
    const priorSendMayPlay = this.topfiHasUncertainDelivery(topfi) && current.deadline_at !== null &&
      current.deadline_at > Date.now();
    const waitingOnTopfi = current.phase === "wait_job" && current.deadline_at !== null &&
      current.deadline_at > Date.now();
    if (reason === "suspended") {
      this.finishTopfiFailure(current, reason);
      return;
    }
    if (reason === "disabled" && !priorSendMayPlay) {
      if (waitingOnTopfi) {
        this.setTopfiWaitRetry(current, now);
      } else if (current.phase === "wait_job") {
        await this.finishTopfiWait(current, now, fetcher);
      } else {
        await this.startLocalFallback(current, "disabled", now, now + 8_000, fetcher);
      }
      return;
    }
    if (reason === "unclear_deadline" && !priorSendMayPlay && !waitingOnTopfi &&
        now - current.occurred_at >= TOPFI_MAX_AGE_MS) {
      await this.startLocalFallback(current, "stale", now, now + 8_000, fetcher);
      return;
    }
    this.finishTopfiFailure(current, reason);
  }

  private rollbackUnsentTopfiAttempt(row: EventSqlRow, reservedAt: number): EventSqlRow | null {
    return this.ctx.storage.transactionSync(() => {
      const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq)
        .toArray()[0];
      if (!current || current.status !== "delegating" || current.phase !== "posting" ||
          current.attempts !== row.attempts || current.attempts < 1) return null;
      const storedPosts = parseJson(this.readKv("topfi_posts"));
      const posts = Array.isArray(storedPosts) ? storedPosts.filter((at): at is number =>
        Number.isSafeInteger(at)) : [];
      const reservedPostIndex = posts.lastIndexOf(reservedAt);
      if (reservedPostIndex >= 0) {
        posts.splice(reservedPostIndex, 1);
        this.writeKv("topfi_posts", JSON.stringify(posts));
      }
      const attempts = current.attempts - 1;
      this.ctx.storage.sql.exec(
        "UPDATE event SET attempts = ?, render = ? WHERE seq = ? AND status = 'delegating' AND phase = 'posting' AND attempts = ?",
        attempts, JSON.stringify(this.topfiRender(current, { state: "ready", attempts })), current.seq, current.attempts);
      return this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", current.seq).toArray()[0] ?? null;
    });
  }

  private readWebhookTargetRows(): StoredWebhookTarget[] {
    const stored = parseJson(this.readKv("webhook_targets"));
    if (!Array.isArray(stored)) return [];
    return stored.filter((value): value is StoredWebhookTarget => isRecord(value) &&
      typeof value.id === "string" && /^[A-Za-z0-9_-]{1,64}$/u.test(value.id) &&
      typeof value.name === "string" && typeof value.host === "string" &&
      typeof value.kid === "string" && typeof value.iv === "string" && typeof value.ct === "string");
  }

  private async readWebhookTarget(id: string): Promise<WebhookTargetInput | null> {
    const stored = this.readWebhookTargetRows().find((target) => target.id === id);
    const channelId = this.readKv("channel_id");
    if (!stored || !channelId) return null;
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)
      .find((candidate) => candidate.kid === stored.kid);
    if (!key) return null;
    try {
      const url = await decryptAesGcm(key.bytes, { iv: stored.iv, ct: stored.ct }, `${channelId}|webhook|${stored.id}`);
      if (!validateDiscordWebhookUrl(url)) return null;
      return { id: stored.id, name: stored.name, host: new URL(url).hostname, url };
    } catch { return null; }
  }

  private webhookTargetIsReferenced(id: string): boolean {
    const mentions = (value: unknown): boolean => Array.isArray(value) && value.some((action) =>
      isRecord(action) && action.type === "webhook" && action.target_id === id);
    const rules = this.ctx.storage.sql.exec<{ always_actions: string; choices: string }>(
      "SELECT always_actions, choices FROM rule"
    ).toArray();
    for (const rule of rules) {
      const choices = parseJson(rule.choices);
      if (mentions(parseJson(rule.always_actions)) || Array.isArray(choices) && choices.some((choice) =>
        isRecord(choice) && mentions(choice.actions))) return true;
    }
    const events = this.ctx.storage.sql.exec<{ plan: string | null }>(
      "SELECT plan FROM event WHERE fx_pending = 1 AND plan IS NOT NULL"
    ).toArray();
    return events.some((event) => {
      const plan = parseJson(event.plan);
      return isRecord(plan) && mentions(plan.actions);
    });
  }

  private counterRules(name: string): string[] {
    const mentions = (value: unknown): boolean => Array.isArray(value) && value.some((action) => isRecord(action) && (
      action.type === "counter" && action.counter === name || action.type === "ignore" && action.count_as === name));
    const rows = this.ctx.storage.sql.exec<{
      id: number; name: string; always_actions: string; choices: string
    }>("SELECT id, name, always_actions, choices FROM rule ORDER BY id").toArray();
    return rows.flatMap((rule) => {
      const choices = parseJson(rule.choices);
      const referenced = mentions(parseJson(rule.always_actions)) || Array.isArray(choices) && choices.some((choice) =>
        isRecord(choice) && mentions(choice.actions));
      return referenced ? [rule.name] : [];
    });
  }

  private counterLabelIsTaken(label: string, exceptName?: string): boolean {
    const normalized = label.trim().toLowerCase();
    return this.ctx.storage.sql.exec<{ name: string; label: string }>(
      "SELECT name, label FROM counter WHERE name <> ?", exceptName ?? ""
    ).toArray().some((counter) => counter.label.trim().toLowerCase() === normalized);
  }

  private pendingEventReferencesCounter(name: string): boolean {
    const mentions = (value: unknown): boolean => Array.isArray(value) && value.some((action) =>
      isRecord(action) && (action.type === "counter" && action.counter === name ||
        action.type === "ignore" && action.count_as === name));
    const events = this.ctx.storage.sql.exec<{ plan: string | null }>(
      "SELECT plan FROM event WHERE (fx_pending = 1 OR status = 'pending_eval') AND plan IS NOT NULL"
    ).toArray();
    return events.some((event) => {
      const plan = parseJson(event.plan);
      return isRecord(plan) && mentions(plan.actions);
    });
  }

  private ruleSnapshotIsCurrent(eventType: string, rules: Rule[]): boolean {
    const ruleEventType = isEventType(eventType) ? ruleEventTypeFor(eventType) ?? eventType : eventType;
    const current = this.ctx.storage.sql.exec<{ id: number; record_id: string; revision: number; enabled: number }>(
      "SELECT id, record_id, revision, enabled FROM rule WHERE event_type = ? ORDER BY position, id",
      ruleEventType
    ).toArray();
    return current.length === rules.length && current.every((row, index) => {
      const rule = rules[index];
      return rule !== undefined && row.id === rule.id && row.record_id === rule.record_id &&
        row.revision === rule.revision && row.enabled === (rule.enabled ? 1 : 0);
    });
  }

  private pendingEvaluationRulesAreStale(work: PendingEvalWork): boolean {
    const mustRecheckRules = work.counterReferences.length > 0 || work.row.event_type === "channel.subscribe";
    return mustRecheckRules && !this.ruleSnapshotIsCurrent(work.row.event_type, work.rules);
  }

  private markPendingEvalRuleChanged(seq: number, now: number): void {
    const row = this.ctx.storage.sql.exec<EventSqlRow>(
      "SELECT * FROM event WHERE seq = ? AND status = 'pending_eval'", seq
    ).toArray()[0];
    if (!row) return;
    const trace = parseJson(row.trace);
    if (!isRecord(trace)) return;
    trace.reason = "rule_changed_during_evaluation";
    const parsed = parsePersistedEvent(row.event_type, row.event_version, parseJson(row.payload));
    const nextPlan = parsed.ok ? this.pendingSubscribeNoticeHoldPlan(row, parsed.event, now) : null;
    this.ctx.storage.sql.exec(
      "UPDATE event SET plan = ?, trace = ? WHERE seq = ? AND status = 'pending_eval' AND plan IS ?",
      nextPlan ? JSON.stringify(nextPlan) : row.plan, JSON.stringify(trace), seq, row.plan
    );
  }

  private pendingSubscribeNoticeHoldPlan(row: EventSqlRow, event: ParsedEvent, now: number):
    Record<string, unknown> | null {
    if (row.event_type !== "channel.subscribe" || row.is_test === 1 || !row.user_id) return null;
    const payload = parseJson(row.payload);
    if (!isRecord(payload) || !isRecord(payload.alertwerk_sub)) return null;
    const value = parseJson(row.plan);
    if (!isRecord(value)) return null;
    if (value.deferred_by_subscribe === true || value.self_subscribe_hold === true ||
        Number.isSafeInteger(value.defer_until_seq) || Number.isSafeInteger(value.defer_until_end_seq) ||
        Number.isSafeInteger(value.merge_blocked_seq)) return null;
    const existingDeadline = subscriptionNoticeDeadline(value);
    const snapshot = isRecord(value.ctx) ? value.ctx as CtxSnapshot : { blocked: row.blocked === 1 };
    if (!this.subscriptionNoticeHoldRequired(event, payload.alertwerk_sub, snapshot, now)) return null;
    const stamp = payload.alertwerk_sub;
    const waitsForDurationEvidence = isRecord(stamp) && stamp.duration_known !== true &&
      this.subscriptionDurationRuleAppliesLocally(event, snapshot, now);
    const pendingFields = Array.isArray(value.pending_fields)
      ? value.pending_fields.filter((field): field is string => typeof field === "string" &&
        field !== "ctx.duration_months") : [];
    if (waitsForDurationEvidence) pendingFields.push("ctx.duration_months");
    const deadline = existingDeadline ?? now + SUB_NOTICE_HOLD_MS;
    const holdUntil = Number.isSafeInteger(value.hold_until) ? value.hold_until as number : 0;
    const previousPendingFields = Array.isArray(value.pending_fields) ? value.pending_fields : [];
    const planNeedsSync = existingDeadline === null || value.notice_hold_required !== true ||
      value.sub_family_barrier !== true || value.notice_evidence_only !== true ||
      JSON.stringify(previousPendingFields) !== JSON.stringify(pendingFields) ||
      Number.isSafeInteger(value.notice_received_at) || holdUntil < deadline;
    if (!planNeedsSync) return null;
    const plan: Record<string, unknown> = { ...value, notice_hold_required: true, notice_deadline_at: deadline,
      hold_until: Math.max(holdUntil, deadline), sub_family_barrier: true, notice_evidence_only: true,
      pending_fields: pendingFields };
    delete plan.notice_received_at;
    return plan;
  }

  private counterReferencesFromRules(rules: Rule[], forceRuleId?: number): string[] {
    const references = new Set<string>();
    for (const rule of rules) {
      if (!rule.enabled && rule.id !== forceRuleId) continue;
      const actions = [...rule.always_actions, ...rule.choices.flatMap((choice) => choice.actions)];
      for (const action of actions) {
        const name = action.type === "counter" ? action.counter
          : action.type === "ignore" ? action.count_as : null;
        if (typeof name === "string" && isCounterName(name)) references.add(name);
      }
    }
    return [...references];
  }

  private counterNameIsReserved(name: string): boolean {
    const stored = parseJson(this.readKv("counter_name_tombstones"));
    return Array.isArray(stored) && stored.includes(name);
  }

  private reserveCounterName(name: string): void {
    const stored = parseJson(this.readKv("counter_name_tombstones"));
    const names = new Set(Array.isArray(stored) ? stored.filter(isCounterName) : []);
    names.add(name);
    this.writeKv("counter_name_tombstones", JSON.stringify([...names].sort()));
  }

  private automaticCounterLabel(name: string): string {
    if (!this.counterLabelIsTaken(name)) return name;
    const base = `${name} (automatisch)`;
    if (!this.counterLabelIsTaken(base)) return base;
    for (let suffix = 2; ; suffix += 1) {
      const tail = ` ${String(suffix)}`;
      const candidate = `${base.slice(0, 50 - tail.length)}${tail}`;
      if (!this.counterLabelIsTaken(candidate)) return candidate;
    }
  }

  private readCounter(name: string): { name: string; label: string; value: number; goal: number | null } | null {
    return this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter WHERE name = ?", name
    ).toArray()[0] ?? null;
  }

  private blockTerms(): string[] {
    const value = parseJson(this.readKv("block_terms"));
    return Array.isArray(value) ? value.filter((term): term is string => typeof term === "string") : [];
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

  private async refreshUserAccessToken(force = false, fetcher: typeof fetch = this.fetcher,
    budget?: TickFetchBudget): Promise<UserToken> {
    if (this.userRefreshPromise) {
      const pending = this.userRefreshPromise;
      if (this.userRefreshPromiseFetcher === fetcher) return pending;
      try { return await this.awaitTickScoped(pending, budget); } catch {
        if (budget && Date.now() >= budget.deadlineAt) throw new Error("tick_deadline_exceeded");
        /* Retry with the caller's own fetch scope. */
      }
    }
    const pending = this.refreshUserAccessTokenOnce(force, undefined, fetcher);
    this.userRefreshPromise = pending;
    this.userRefreshPromiseFetcher = fetcher;
    try { return await pending; } finally {
      if (this.userRefreshPromise === pending) {
        this.userRefreshPromise = null;
        this.userRefreshPromiseFetcher = null;
      }
    }
  }

  private async refreshUserAccessTokenOnce(force = false, rejectedAccessToken?: string,
    fetcher: typeof fetch = this.fetcher): Promise<UserToken> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.env.TWITCH_CLIENT_ID || !this.env.TWITCH_CLIENT_SECRET) {
      throw new Error("user_token_unavailable");
    }
    const before = await this.readUserToken(channelId);
    if (!before) throw new Error("user_token_unavailable");
    if (rejectedAccessToken && before.accessToken !== rejectedAccessToken) return before;
    if (readGeneration(this.readKv("user_token_generation")) !== before.generation) {
      const latest = await this.readUserToken(channelId);
      if (!latest || readGeneration(this.readKv("user_token_generation")) !== latest.generation) {
        throw new Error("user_token_unavailable");
      }
      return latest;
    }
    if (!force && before.expiresAt > Date.now() + 60_000) return before;
    let refreshed: UserToken;
    try {
      refreshed = await refreshUserToken({
        clientId: this.env.TWITCH_CLIENT_ID,
        clientSecret: this.env.TWITCH_CLIENT_SECRET,
        refreshToken: before.refreshToken,
        generation: before.generation,
        fetcher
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
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)[0];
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

  private async getValidatedUserAccessToken(fetcher: typeof fetch = this.fetcher,
    budget?: TickFetchBudget): Promise<string> {
    const channelId = this.readKv("channel_id");
    if (!channelId) throw new Error("user_token_unavailable");
    const token = await this.refreshUserAccessToken(false, fetcher, budget);
    const validatedAt = Number(this.readKv("user_token_validated_at")) || 0;
    if (Date.now() - validatedAt >= TOKEN_REVALIDATION_INTERVAL_MS) {
      await this.validateStoredUserToken(token.accessToken, token.generation, fetcher);
    }
    const latest = await this.readUserToken(channelId);
    if (latest && readGeneration(this.readKv("user_token_generation")) === latest.generation) {
      return latest.accessToken;
    }
    return token.accessToken;
  }

  private async validateStoredUserToken(accessToken: string, generation: number,
    fetcher: typeof fetch = this.fetcher): Promise<void> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    const token = await this.readUserToken(channelId);
    if (!token) throw new Error("user_token_unavailable");
    if (token.generation !== generation || token.accessToken !== accessToken ||
        readGeneration(this.readKv("user_token_generation")) !== generation) return;
    let validation: Awaited<ReturnType<typeof validateUserToken>>;
    try { validation = await validateUserToken(accessToken, fetcher); } catch (error) {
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

  private async refreshAppAccessToken(fetcher: typeof fetch = this.fetcher): Promise<string> {
    if (!this.env.TWITCH_CLIENT_ID || !this.env.TWITCH_CLIENT_SECRET) throw new Error("twitch_credentials_missing");
    const cached = await this.readAppToken();
    if (cached && cached.clientId === this.env.TWITCH_CLIENT_ID && cached.expiresAt > Date.now() + 60_000) {
      return cached.accessToken;
    }
    const token = await createAppAccessToken(this.env.TWITCH_CLIENT_ID, this.env.TWITCH_CLIENT_SECRET, fetcher);
    const channelId = this.readKv("channel_id") ?? "application";
    const key = parseTokenEncryptionKeys(this.env.TOKEN_ENC_KEYS)[0];
    if (!key) throw new Error("token_encryption_not_configured");
    const stored: StoredAppToken = { ...token, clientId: this.env.TWITCH_CLIENT_ID };
    const envelope = await encryptAesGcm(key.bytes, JSON.stringify(stored), `${channelId}|app_token`);
    this.writeKv("app_token", JSON.stringify({ kid: key.kid, ...envelope } satisfies EncryptedToken));
    return token.accessToken;
  }

  private async withAppAccessToken<T>(operation: (token: string) => Promise<T>,
    fetcher: typeof fetch = this.fetcher): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.getAppAccessToken(fetcher);
      try { return await operation(token); } catch (error) {
        if (attempt !== 0 || !(error instanceof Error) || error.message !== "twitch_app_token_rejected") throw error;
        await this.invalidateAppAccessToken(token);
      }
    }
    throw new Error("twitch_app_token_rejected");
  }

  private async withUserAccessToken<T>(operation: (token: string) => Promise<T>,
    fetcher: typeof fetch = this.fetcher, budget?: TickFetchBudget): Promise<T> {
    let token = await this.getUserAccessToken(fetcher, budget);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try { return await operation(token); } catch (error) {
        if (attempt !== 0 || !(error instanceof Error) || error.message !== "twitch_user_token_rejected") throw error;
        token = (await this.refreshUserAccessTokenForRejection(token, fetcher, budget)).accessToken;
      }
    }
    throw new Error("twitch_user_token_rejected");
  }

  private async refreshUserAccessTokenForRejection(rejectedAccessToken: string,
    fetcher: typeof fetch = this.fetcher, budget?: TickFetchBudget): Promise<UserToken> {
    const startForcedRefresh = async (): Promise<UserToken> => {
      const pending = this.refreshUserAccessTokenOnce(true, rejectedAccessToken, fetcher);
      this.userRefreshPromise = pending;
      this.userRefreshPromiseFetcher = fetcher;
      try { return await pending; } finally {
        if (this.userRefreshPromise === pending) {
          this.userRefreshPromise = null;
          this.userRefreshPromiseFetcher = null;
        }
      }
    };
    const existing = this.userRefreshPromise;
    if (!existing) return startForcedRefresh();
    try {
      const result = await this.awaitTickScoped(existing, budget);
      if (result.accessToken !== rejectedAccessToken) return result;
    } catch {
      if (budget && Date.now() >= budget.deadlineAt) throw new Error("tick_deadline_exceeded");
      /* A rejected background refresh still allows a forced refresh. */
    }
    const channelId = this.readKv("channel_id");
    const latest = channelId ? await this.readUserToken(channelId) : null;
    if (latest && latest.accessToken !== rejectedAccessToken) return latest;
    const newerRefresh = this.userRefreshPromise;
    if (newerRefresh && newerRefresh !== existing) {
      const result = await this.awaitTickScoped(newerRefresh, budget);
      if (result.accessToken !== rejectedAccessToken) return result;
    }
    if (this.userRefreshPromise && this.userRefreshPromise !== existing) {
      return this.awaitTickScoped(this.userRefreshPromise, budget);
    }
    return startForcedRefresh();
  }

  async refreshUserAccessTokenForTest(force = false): Promise<UserToken> {
    this.requireTestMode();
    return this.refreshUserAccessToken(force);
  }

  async refreshUserAccessTokenAfterRejectionForTest(accessToken: string): Promise<UserToken> {
    this.requireTestMode();
    return this.refreshUserAccessTokenForRejection(accessToken);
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

  private actionEnvironment(): Env {
    return { ...this.env, ...this.actionEnvOverrides } as Env;
  }

  private recordGreetResult(result: Awaited<ReturnType<typeof greet>>): void {
    this.writeKv("last_greet", JSON.stringify({ at: Date.now(), kind: result.kind, reason: result.reason }));
  }

  private async fetchActionNetwork(input: RequestInfo | URL, init?: RequestInit,
    budget?: TickFetchBudget, prepareDispatch?: () => Promise<(() => void) | void>): Promise<Response> {
    let release: (() => void) | null = null;
    if (budget) {
      if (budget.requestCount >= 40) throw new Error("tick_subrequest_budget_exceeded");
      budget.requestCount += 1;
      release = await this.acquireTickConnection(budget);
      const remaining = budget.deadlineAt - Date.now();
      if (remaining <= 0) {
        release();
        throw new Error("tick_deadline_exceeded");
      }
      const sourceSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const deadlineSignal = AbortSignal.timeout(Math.max(1, remaining));
      const signals = [deadlineSignal, budget.cancelSignal, sourceSignal].filter((signal): signal is AbortSignal =>
        signal !== undefined && signal !== null);
      init = { ...init, signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) };
    }
    try {
      const dispatchGuard = await prepareDispatch?.();
      if (init?.signal?.aborted) throw init.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
      dispatchGuard?.();
      if (init?.signal?.aborted) throw init.signal.reason ?? new DOMException("The operation was aborted", "AbortError");
      return await this.performActionNetwork(input, init);
    }
    finally { release?.(); }
  }

  private async acquireTickConnection(budget: TickFetchBudget): Promise<() => void> {
    if (budget.activeConnections < REMOTE_FETCH_CONCURRENCY) budget.activeConnections += 1;
    else await new Promise<void>((resolve) => budget.connectionWaiters.push(resolve));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = budget.connectionWaiters.shift();
      if (next) next();
      else budget.activeConnections = Math.max(0, budget.activeConnections - 1);
    };
  }

  private async performActionNetwork(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if ((this.actionEnvOverrides.TEST_MODE ?? this.env.TEST_MODE) !== "1") return fetch(input, init);
    const request = input instanceof Request ? input : null;
    const headers = new Headers(request?.headers);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    const body = typeof init?.body === "string" ? init.body : request?.body ? "[request-body]" : "";
    const requestUrl = input instanceof Request ? input.url : String(input);
    const parsedRequestUrl = new URL(requestUrl);
    const requestPath = parsedRequestUrl.pathname;
    const isTokenRequest = requestPath === "/oauth2/token";
    if (isTokenRequest) this.testTokenRequestCount += 1;
    const actionEnv = this.actionEnvironment();
    const candidateTopfiSecret = parseAllowedHttpsOrigin(parsedRequestUrl.origin, actionEnv.TOPFI_ALLOWED_ORIGINS)
      ? await this.readTopfiSecret() : null;
    const isConfiguredTopfiEndpoint = candidateTopfiSecret !== null && (["events", "status"] as const).some((endpoint) => {
      const configuredEndpoint = topfiApiEndpoint(candidateTopfiSecret.apiUrl, endpoint);
      return configuredEndpoint.origin === parsedRequestUrl.origin && configuredEndpoint.pathname === requestPath;
    });
    const isTopfiRequest = requestPath.startsWith("/api/v1/") || isConfiguredTopfiEndpoint;
    if (!isTokenRequest && requestPath !== "/helix/streams") {
      const loggedHeaders = Object.fromEntries(headers.entries());
      if (isTopfiRequest && Object.hasOwn(loggedHeaders, "x-api-key")) loggedHeaders["x-api-key"] = "[redacted]";
      const topfiApiKeyMatchesSecret = isTopfiRequest
        ? candidateTopfiSecret?.apiKey === headers.get("x-api-key")
        : undefined;
      this.fetchCalls.push({
        url: requestUrl,
        method: (init?.method ?? request?.method ?? "GET").toUpperCase(),
        headers: loggedHeaders, body,
        ...(init?.redirect !== undefined ? { redirect: init.redirect } : request ? { redirect: request.redirect } : {}),
        ...(isTopfiRequest ? { topfiApiKeyMatchesSecret } : {})
      });
    }
    if (requestPath === "/helix/streams") return fetch(input, init);
    const fixtureIndex = this.fetchFixtures.findIndex((item) => item.path === requestPath);
    const fixture = fixtureIndex >= 0
      ? this.fetchFixtures.splice(fixtureIndex, 1)[0]
      : isTokenRequest || isTopfiRequest
        ? undefined
        : this.fetchFixtures.findIndex((item) => item.path === undefined) >= 0
          ? this.fetchFixtures.splice(this.fetchFixtures.findIndex((item) => item.path === undefined), 1)[0]
          : undefined;
    const fetchGate = this.testFetchRequestGates.find((gate) => gate.path === requestPath && !gate.enteredState);
    if (fetchGate) {
      fetchGate.enteredState = true;
      fetchGate.resolveEntered();
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      try {
        await new Promise<void>((resolve, reject) => {
          const cleanup = (): void => signal?.removeEventListener("abort", abort);
          const abort = (): void => {
            this.testFetchRequestGateAborted = true;
            cleanup();
            reject(signal?.reason instanceof Error ? signal.reason : new Error("request_aborted"));
          };
          if (signal?.aborted) { abort(); return; }
          signal?.addEventListener("abort", abort, { once: true });
          void fetchGate.release.then(() => { cleanup(); resolve(); }, (error: unknown) => { cleanup(); reject(error); });
        });
      } finally {
        const gateIndex = this.testFetchRequestGates.indexOf(fetchGate);
        if (gateIndex >= 0) this.testFetchRequestGates.splice(gateIndex, 1);
      }
    }
    if (requestPath === "/api/v1/status" && this.topfiStatusPauseEnabledForTest) {
      this.topfiStatusPauseEnteredForTest = true;
      await this.waitForTestPause(this.topfiStatusPauseResolversForTest,
        init?.signal ?? (input instanceof Request ? input.signal : undefined));
    }
    if (requestPath === "/api/v1/events" && this.topfiPostResponsePauseEnabledForTest) {
      this.topfiPostResponsePauseEnteredForTest = true;
      await this.waitForTestPause(this.topfiPostResponsePauseResolversForTest,
        init?.signal ?? (input instanceof Request ? input.signal : undefined));
    }
    if (isTokenRequest && !fixture) {
      const bodyValue = init?.body ?? (request ? request.body : null);
      const form = bodyValue instanceof URLSearchParams ? bodyValue :
        typeof bodyValue === "string" ? new URLSearchParams(bodyValue) : new URLSearchParams();
      const grantType = form.get("grant_type");
      return grantType === "refresh_token"
        ? Response.json({ access_token: "fixture-user-access-token", refresh_token: "fixture-user-refresh-token",
          expires_in: 3600, scope: [...OAUTH_REQUIRED_SCOPES] })
        : Response.json({ access_token: "fixture-app-access-token", expires_in: 3600 });
    }
    if (!fixture) {
      if (isTopfiRequest) throw new Error("topfi_fixture_missing");
      return fetch(input, init);
    }
    if (fixture.delayMs) await waitWithSignal(fixture.delayMs, init?.signal);
    if (fixture.error) throw new Error(fixture.error);
    const responseHeaders = new Headers(fixture.headers);
    if (fixture.text !== undefined) return new Response(fixture.text, { status: fixture.status ?? 200,
      headers: responseHeaders });
    if (fixture.headers) return new Response(JSON.stringify(fixture.body ?? {}), { status: fixture.status ?? 200,
      headers: responseHeaders });
    return Response.json(fixture.body ?? {}, { status: fixture.status ?? 200 });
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

  private claimVoicePreviewSlot(now: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const stored = parseJson(this.readKv("voice_preview_rate"));
      const window = isRecord(stored) && Number.isSafeInteger(stored.startedAt) &&
        Number.isSafeInteger(stored.count) && (stored.count as number) >= 0
        ? { startedAt: stored.startedAt as number, count: stored.count as number }
        : { startedAt: now, count: 0 };
      const current = now - window.startedAt >= 60_000 ? { startedAt: now, count: 0 } : window;
      if (current.count >= 3) return false;
      this.writeKv("voice_preview_rate", JSON.stringify({ startedAt: current.startedAt, count: current.count + 1 }));
      return true;
    });
  }

  private handleOverlayAck(socket: WebSocket, value: Record<string, unknown>): boolean {
    if (value.t === "fx_result") {
      if (!this.isOwner(socket, "overlay") || typeof value.id !== "string") return false;
      const rows = this.ctx.storage.sql.exec<{ seq: number; plan: string | null; fx_due_at: number | null }>(
        "SELECT seq, plan, fx_due_at FROM event WHERE fx_pending = 1 AND plan IS NOT NULL ORDER BY seq"
      ).toArray();
      for (const row of rows) {
        const plan = parseJson(row.plan);
        if (!isRecord(plan) || !Array.isArray(plan.actions)) continue;
        const index = plan.actions.findIndex((action) => isRecord(action) && action.type === "obs_scene" &&
          action.state === "running" && action.fx_id === value.id);
        if (index < 0) continue;
        if (row.fx_due_at === null || row.fx_due_at <= Date.now()) {
          this.saveFxAction(row.seq, index, { state: "unknown", error: "ack_deadline_expired" });
          return true;
        }
        const error = typeof value.error === "string" ? value.error.slice(0, 200) : "obs_failed";
        this.saveFxAction(row.seq, index, value.ok === true ? { state: "done" } : { state: "failed", error });
        return true;
      }
      return false;
    }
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
    const reason = value.reason === "ok" ? "ok" : "stage_error";
    const storedRender = parseJson(row.render);
    const render = isRecord(storedRender) ? storedRender : {};
    render.reason = reason;
    render.at = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE event SET status = ?, phase = NULL, deadline_at = NULL, render = ? WHERE seq = ? AND delivery_id = ?",
      status, JSON.stringify(render), row.seq, value.delivery_id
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
    if (row.delivery_attempts < 1) {
      const renderValue = parseJson(row.render);
      const render = isRecord(renderValue) ? renderValue : {};
      render.reason = "owner_changed";
      render.at = Date.now();
      this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'queued', phase = NULL, deadline_at = NULL, delivery_id = NULL,
           owner_gen = NULL, delivery_attempts = delivery_attempts + 1, render = ? WHERE seq = ?`,
        JSON.stringify(render), row.seq
      );
    } else {
      const renderValue = parseJson(row.render);
      const render = isRecord(renderValue) ? renderValue : {};
      render.reason = "delivery_attempts_exhausted";
      render.at = Date.now();
      this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'failed', phase = NULL, deadline_at = NULL, delivery_id = NULL,
           owner_gen = NULL, render = ? WHERE seq = ?`, JSON.stringify(render), row.seq
      );
    }
  }

  private async processFx(now: number, deadlineAt: number, fetcher: typeof fetch = this.fetcher,
    budget?: TickFetchBudget): Promise<void> {
    let actionBudget = 5;
    const rows = this.ctx.storage.sql.exec<EventSqlRow>(
      `SELECT * FROM event WHERE fx_pending = 1 AND (fx_due_at IS NULL OR fx_due_at <= ?)
       ORDER BY received_at, seq LIMIT 20`, now
    ).toArray();
    for (const row of rows) {
      const plan = parseJson(row.plan);
      if (!isRecord(plan) || !Array.isArray(plan.actions)) {
        this.ctx.storage.sql.exec("UPDATE event SET fx_pending = 0, fx_due_at = NULL WHERE seq = ?", row.seq);
        continue;
      }
      let actions = plan.actions.filter(isRecord);
      const runningIndex = actions.findIndex((action) => requiresFx(action) && action.state === "running");
      if (runningIndex >= 0) {
        if (actionBudget <= 0) return;
        actionBudget -= 1;
        this.saveFxAction(row.seq, runningIndex, { state: "unknown", error: "outcome_unknown" });
        actions = this.readPlanActions(row.seq);
      }
      for (let index = 0; index < actions.length; index += 1) {
        const action = actions[index]!;
            if (!requiresFx(action) || action.state !== "pending") continue;
        if (actionBudget <= 0 || Date.now() >= deadlineAt) return;
        actionBudget -= 1;
        try {
          if (this.throwNextFxActionForTest) {
            this.throwNextFxActionForTest = false;
            throw new Error("fixture_fx_exception");
          }
          if (action.type === "counter" || action.type === "ignore") {
            this.applyCounterAction(row, index, action);
            continue;
          }
          if (action.type === "obs_scene") {
            const owner = this.getOwner("overlay");
            if (!owner) {
              this.saveFxAction(row.seq, index, { state: "failed", error: "overlay_unavailable" });
              continue;
            }
            const fxId = crypto.randomUUID();
            this.saveFxAction(row.seq, index, { state: "running", attempt_at: Date.now(), fx_id: fxId }, Date.now() + 3_000);
            await this.nextWake();
            send(owner, obsSceneMessage(fxId, action as RuleAction & { type: "obs_scene" }));
            break;
          }
          if (action.type === "chat_reply") {
            await this.executeChatReply(row, index, action, deadlineAt, fetcher, budget);
            continue;
          }
          if (action.type === "webhook") await this.executeWebhook(row, index, action, deadlineAt, fetcher);
        } catch {
          this.saveFxAction(row.seq, index, { state: "failed", error: "fx_exception" });
        }
      }
    }
  }

  private async executeChatReply(row: EventSqlRow, index: number, action: Record<string, unknown>,
    deadlineAt: number, fetcher: typeof fetch = this.fetcher, budget?: TickFetchBudget): Promise<void> {
    const channelId = this.readKv("channel_id");
    const actionEnv = this.actionEnvironment();
    if (!channelId || !actionEnv.TWITCH_CLIENT_ID) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "chat_unconfigured" });
      return;
    }
    const parsed = parsePersistedEvent(row.event_type, row.event_version, parseJson(row.payload));
    if (!parsed.ok) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "event_payload_invalid" });
      return;
    }
    const blocked = row.blocked === 1;
    const placeholders = parsed.event.placeholders;
    const maxChars = Number.isSafeInteger(action.max_chars) ? action.max_chars as number : 200;
    let replyText: string | null = null;
    if (action.mode === "fixed" && typeof action.text === "string") {
      replyText = renderSafeChatReply(action.text, placeholders, blocked, this.blockTerms(), maxChars);
    } else if (action.mode === "claude" && typeof action.prompt === "string") {
      const terms = this.blockTerms();
      if (typeof action.generated_text === "string") {
        replyText = renderSafeChatReply(action.generated_text, {}, blocked, terms, maxChars);
      } else if (Date.now() >= deadlineAt) {
        this.saveFxAction(row.seq, index, { state: "failed", error: "deadline_exceeded" });
        return;
      } else {
        const result = await greet({
          prompt: action.prompt,
          fallbackText: typeof action.fallback_text === "string" ? action.fallback_text : "",
          maxChars: Number.isSafeInteger(action.max_chars) ? action.max_chars as number : 200,
          data: { event: parsed.event.placeholders.event ?? parsed.event.phrase,
            ...placeholders, ...(blocked ? { name: "", message: "", args: "", command: "" } : {}) },
          blockTerms: terms,
          blocked,
          timeoutMs: Math.min(3_000, Math.max(1, deadlineAt - Date.now()))
        }, actionEnv, fetcher);
        this.recordGreetResult(result);
        if (result.kind === "claude") replyText = renderSafeChatReply(result.text, {}, blocked, terms, maxChars);
        else if (typeof action.fallback_text === "string") {
          replyText = renderSafeChatReply(action.fallback_text, placeholders, blocked, terms, maxChars);
        }
        if (replyText) {
          this.saveFxAction(row.seq, index, { generated_text: replyText });
          action.generated_text = replyText;
        }
      }
    }
    if (!replyText) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "reply_unavailable" });
      return;
    }
    replyText = capChatReply(replyText, maxChars);
    if (!replyText) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "reply_unavailable" });
      return;
    }
    if (Date.now() >= deadlineAt) {
      if (action.mode === "claude" && typeof action.generated_text === "string") return;
      this.saveFxAction(row.seq, index, { state: "failed", error: "deadline_exceeded" });
      return;
    }
    let token: string;
    try { token = await this.getUserAccessToken(fetcher, budget); } catch {
      this.saveFxAction(row.seq, index, { state: "failed", error: "chat_auth_unavailable" });
      return;
    }
    if (Date.now() >= deadlineAt) {
      if (action.mode === "claude" && typeof action.generated_text === "string") return;
      this.saveFxAction(row.seq, index, { state: "failed", error: "deadline_exceeded" });
      return;
    }
    this.saveFxAction(row.seq, index, { state: "running", attempt_at: Date.now() });
    const event = parseJson(row.payload);
    const replyParentMessageId = action.reply_to_trigger === true && row.event_type === "channel.chat.message" &&
      isRecord(event) && typeof event.message_id === "string" ? event.message_id : undefined;
    this.lastChatReplyAt = Date.now();
    const result = await sendChatMessage({ broadcasterId: channelId, senderId: channelId, token,
      clientId: actionEnv.TWITCH_CLIENT_ID!, message: replyText, fetcher,
      ...(replyParentMessageId ? { replyParentMessageId } : {}), timeoutMs: Math.min(2_000,
        Math.max(1, deadlineAt - Date.now())) });
    if (result.sent) {
      this.saveFxAction(row.seq, index, { state: "done", status: result.status });
    } else {
      this.saveFxAction(row.seq, index, { state: result.unknown ? "unknown" : "failed",
        status: result.status, ...(result.dropReason ? { drop_reason: result.dropReason } : {}) });
    }
  }

  private async executeWebhook(row: EventSqlRow, index: number, action: Record<string, unknown>,
    deadlineAt: number, fetcher: typeof fetch = this.fetcher): Promise<void> {
    if (typeof action.target_id !== "string" || typeof action.template !== "string") {
      this.saveFxAction(row.seq, index, { state: "failed", error: "invalid_action" });
      return;
    }
    const target = await this.readWebhookTarget(action.target_id);
    if (!target || !validateDiscordWebhookUrl(target.url)) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "webhook_target_unavailable" });
      return;
    }
    const parsed = parsePersistedEvent(row.event_type, row.event_version, parseJson(row.payload));
    if (!parsed.ok) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "event_payload_invalid" });
      return;
    }
    const content = renderDiscordWebhookTemplate(action.template, parsed.event.placeholders, row.blocked === 1,
      this.blockTerms());
    if (!content) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "webhook_policy" });
      return;
    }
    if (Date.now() >= deadlineAt) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "deadline_exceeded" });
      return;
    }
    this.saveFxAction(row.seq, index, { state: "running", attempt_at: Date.now() });
    const result = await sendDiscordWebhook(target.url, content, fetcher,
      Math.min(3_000, Math.max(1, deadlineAt - Date.now())));
    this.saveFxAction(row.seq, index, { state: result.state, host: target.host,
      ...(result.status !== undefined ? { status: result.status } : {}) });
  }

  private applyCounterAction(row: EventSqlRow, index: number, action: Record<string, unknown>): void {
    const name = action.type === "ignore" ? action.count_as : action.counter;
    if (name === undefined || name === null) {
      this.saveFxAction(row.seq, index, { state: "done" });
      return;
    }
    if (typeof name !== "string" || !isCounterName(name)) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "counter_name_invalid" });
      return;
    }
    let delta: number | null;
    if (action.type === "ignore") delta = 1;
    else {
      const parsed = parsePersistedEvent(row.event_type, row.event_version, parseJson(row.payload));
      const amount = parsed.ok && typeof parsed.event.placeholders.amount === "number"
        ? parsed.event.placeholders.amount : null;
      delta = resolveCounterDelta(action.delta as number | "{amount}", amount);
    }
    if (delta === null) {
      this.saveFxAction(row.seq, index, { state: "failed", error: "amount_unavailable" });
      return;
    }
    let value: { name: string; label: string; value: number; goal: number | null } | null = null;
    this.ctx.storage.transactionSync(() => {
      if (this.counterNameIsReserved(name)) {
        this.updateFxActionInTransaction(row.seq, index, { state: "skipped", error: "counter_deleted" });
        return;
      }
      const existing = this.ctx.storage.sql.exec<{ value: number; label: string }>(
        "SELECT value, label FROM counter WHERE name = ?", name
      ).toArray()[0];
      const current = existing?.value ?? 0;
      if (!Number.isSafeInteger(current) || !Number.isSafeInteger(current + delta)) {
        this.updateFxActionInTransaction(row.seq, index, { state: "failed", error: "counter_overflow" });
        return;
      }
      const label = existing?.label ?? this.automaticCounterLabel(name);
      this.ctx.storage.sql.exec(
        `INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, ?, NULL, ?)
         ON CONFLICT(name) DO UPDATE SET value = counter.value + excluded.value, updated_at = excluded.updated_at`,
        name, label, delta, Date.now()
      );
      if (this.throwCounterActionAfterValueForTest) {
        this.throwCounterActionAfterValueForTest = false;
        throw new Error("fixture_counter_transaction_failure");
      }
      value = this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
        "SELECT name, label, value, goal FROM counter WHERE name = ?", name
      ).toArray()[0] ?? null;
      this.updateFxActionInTransaction(row.seq, index, { state: "done" });
    });
    if (value) this.broadcastCounter(value);
  }

  private saveFxAction(seq: number, index: number, patch: Record<string, unknown>, fxDueAt: number | null = null): void {
    this.ctx.storage.transactionSync(() => this.updateFxActionInTransaction(seq, index, patch, fxDueAt));
  }

  private updateFxActionInTransaction(seq: number, index: number, patch: Record<string, unknown>,
    fxDueAt: number | null = null): void {
    const row = this.ctx.storage.sql.exec<{ plan: string | null; render: string | null }>(
      "SELECT plan, render FROM event WHERE seq = ?", seq
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!isRecord(plan) || !Array.isArray(plan.actions) || !isRecord(plan.actions[index])) return;
    const actions = plan.actions.filter(isRecord);
    const action = actions[index];
    if (!action) return;
    Object.assign(action, patch);
    const renderValue = parseJson(row?.render ?? null);
    const render = isRecord(renderValue) ? renderValue : {};
    const fx = Array.isArray(render.fx) ? render.fx.filter(isRecord) : [];
    const at = Date.now();
    const result = { i: index, type: action.type, state: action.state,
      ...pickFxFields(patch), at };
    const existingIndex = fx.findIndex((entry) => entry.i === index);
    if (existingIndex >= 0) fx[existingIndex] = result;
    else fx.push(result);
    fx.sort((left, right) => Number(left.i) - Number(right.i));
    render.fx = fx;
    render.at = at;
    const pending = actions.some((candidate) => requiresFx(candidate) &&
      (candidate.state === "pending" || candidate.state === "running"));
    this.ctx.storage.sql.exec(
      "UPDATE event SET plan = ?, render = ?, fx_pending = ?, fx_due_at = ? WHERE seq = ?",
      JSON.stringify(plan), JSON.stringify(render), pending ? 1 : 0, pending ? fxDueAt : null, seq
    );
  }

  private readPlanActions(seq: number): Record<string, unknown>[] {
    const plan = parseJson(this.ctx.storage.sql.exec<{ plan: string | null }>(
      "SELECT plan FROM event WHERE seq = ?", seq
    ).toArray()[0]?.plan ?? null);
    return isRecord(plan) && Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
  }

  private broadcastCounter(counter: { name: string; label: string; value: number; goal: number | null }): void {
    const message = { t: "counter", ...counter };
    for (const socket of this.getWebSockets("goal")) {
      if (readAttachment(socket).counter === counter.name && socket.readyState === WebSocket.OPEN) send(socket, message);
    }
  }

  private sendCounterToSocket(socket: WebSocket, name: string): void {
    const counter = this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter WHERE name = ?", name
    ).toArray()[0];
    if (counter) send(socket, { t: "counter", ...counter });
    else {
      send(socket, { t: "counter", name, label: "", value: 0, goal: null });
      send(socket, { t: "counter_removed", name });
    }
  }

  private broadcastCounterRemoved(name: string): void {
    const compatible = { t: "counter", name, label: "", value: 0, goal: null };
    const message = { t: "counter_removed", name };
    for (const socket of this.getWebSockets("goal")) {
      if (readAttachment(socket).counter === name && socket.readyState === WebSocket.OPEN) {
        send(socket, compatible);
        send(socket, message);
      }
    }
  }

  private async processQueuedAlert(now: number, deadlineAt: number, fetcher: typeof fetch = this.fetcher): Promise<void> {
    if (this.readStageHolder()) return;
    const owner = this.getOwner("overlay");
    if (!owner) return;
    const row = this.nextQueuedEvent();
    if (!row) return;
    if (row.received_at <= now - QUEUE_TTL_MS) {
      this.expireQueueEvent(row.seq, now, "queue_ttl");
      return;
    }
    const queuedPlan = parseJson(row.plan);
    const queuedActions = isRecord(queuedPlan) && Array.isArray(queuedPlan.actions)
      ? queuedPlan.actions.filter(isRecord) : [];
    const topfiAction = queuedActions.find((action) => action.type === "topfi");
    if (topfiAction && !(isRecord(queuedPlan) && isRecord(queuedPlan.topfi) &&
        typeof queuedPlan.topfi.local === "string")) return;
    const attachment = readAttachment(owner);
    const queuedRenderValue = parseJson(row.render);
    const queuedRender: Record<string, unknown> = isRecord(queuedRenderValue) ? { ...queuedRenderValue } : {};
    delete queuedRender.reason;
    delete queuedRender.at;
    const reserved = this.ctx.storage.transactionSync(() => {
      if (this.readStageHolder() || this.getOwner("overlay") !== owner) return false;
      const updated = this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'playing', phase = 'prep', deadline_at = ?, owner_gen = ?, render = ?
         WHERE seq = ? AND status = 'queued'`, now + 10_000, attachment.ownerGen,
        JSON.stringify(queuedRender), row.seq
      );
      return updated.rowsWritten === 1 || this.ctx.storage.sql.exec<{ seq: number }>(
        "SELECT seq FROM event WHERE seq = ? AND status = 'playing' AND phase = 'prep' AND owner_gen = ?",
        row.seq, attachment.ownerGen
      ).toArray().length === 1;
    });
    if (!reserved) return;
    await this.buildAndSendReservedAlert(row, owner, attachment.ownerGen, deadlineAt, fetcher);
  }

  private async buildAndSendReservedAlert(row: EventSqlRow, owner: WebSocket, ownerGen: number,
    deadlineAt: number, fetcher: typeof fetch): Promise<void> {
    let built: { scene: ResolvedScene; deadlineMs: number; ttsIssue: string | null; aiOrigin?: string;
      ttsText?: string | null; ttsVoice?: string | null; cacheHit?: boolean | null };
    const plan = parseJson(row.plan);
    const replay = isRecord(plan) && Number.isSafeInteger(plan.replay_of);
    try {
      if (replay) {
        const storedRender = parseJson(row.render);
        const scene = isRecord(storedRender) ? storedRender.scene : null;
        if (!isRecord(scene)) throw new Error("replay_scene_unavailable");
        const deadlineMs = isRecord(storedRender) && numberInRange(storedRender.deadline_ms, 1, 60_000)
          ? storedRender.deadline_ms : numberInRange(scene.visible_ms, 1, 60_000) ? scene.visible_ms : 5_000;
        built = { scene: refreshSceneMediaCredentials(scene, this.readKv("overlay_media_token")) as ResolvedScene,
          deadlineMs, ttsIssue: null };
      } else built = await this.buildAlertScene(row, deadlineAt, fetcher);
    } catch {
      const reason = replay ? "replay_scene_unavailable" : "scene_build_failed";
      const latestRender = parseJson(this.ctx.storage.sql.exec<{ render: string | null }>(
        "SELECT render FROM event WHERE seq = ?", row.seq).toArray()[0]?.render ?? null);
      const render: Record<string, unknown> = isRecord(latestRender) ? { ...latestRender } : {};
      const fx = Array.isArray(render.fx) ? render.fx.filter(isRecord) : [];
      fx.push({ type: "system", reason });
      render.fx = fx; render.reason = reason; render.at = Date.now();
      this.ctx.storage.sql.exec(`UPDATE event SET status = 'failed', phase = NULL, deadline_at = NULL, owner_gen = NULL,
        render = ? WHERE seq = ? AND phase = 'prep'`, JSON.stringify(render), row.seq);
      return;
    }
    const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
    const liveAttachment = readAttachment(owner);
    if (!current || current.status !== "playing" || current.phase !== "prep" ||
        current.owner_gen !== ownerGen || liveAttachment.ownerGen !== ownerGen ||
        !this.isOwner(owner, "overlay")) {
      if (current?.status === "playing" && current.phase === "prep" && current.started_seen === 0) {
        const currentRender = parseJson(current.render);
        const render: Record<string, unknown> = isRecord(currentRender) ? { ...currentRender } : {};
        render.reason = "owner_changed";
        render.at = Date.now();
        this.ctx.storage.sql.exec(
          `UPDATE event SET status = 'queued', phase = NULL, deadline_at = NULL, delivery_id = NULL,
             owner_gen = NULL, render = ? WHERE seq = ? AND phase = 'prep' AND owner_gen = ?`,
          JSON.stringify(render), row.seq, current.owner_gen
        );
      }
      return;
    }
    const deliveryId = crypto.randomUUID();
    const playbackDeadlineAt = Date.now() + built.deadlineMs + 3_000;
    const existingRender = parseJson(current.render);
    const render: Record<string, unknown> = isRecord(existingRender) ? { ...existingRender } : {};
    render.scene = built.scene;
    render.deadline_ms = built.deadlineMs;
    if (!replay) {
      render.ai_origin = built.aiOrigin ?? "template";
      render.tts_text = built.ttsText ?? null;
      render.tts_voice = built.ttsVoice ?? null;
      render.cache_hit = built.cacheHit ?? null;
    }
    if (built.ttsIssue) {
      const fx = Array.isArray(render.fx) ? render.fx.filter(isRecord) : [];
      fx.push({ type: "tts", reason: built.ttsIssue });
      render.fx = fx;
    }
    this.ctx.storage.sql.exec(
      `UPDATE event SET phase = 'sent', delivery_id = ?, owner_gen = ?, started_seen = 0,
         deadline_at = ?, render = ? WHERE seq = ? AND status = 'playing' AND phase = 'prep'`,
      deliveryId, ownerGen, playbackDeadlineAt, JSON.stringify(render), row.seq
    );
    send(owner, { t: "alert", id: String(row.seq), delivery_id: deliveryId, deadline_ms: built.deadlineMs, scene: built.scene });
    await this.sendNextAlertPrefetch(owner);
  }

  private async processTopfi(now: number, fetcher: ActionFetcher): Promise<void> {
    try { await this.processTopfiStep(now, fetcher); }
    finally { await this.nextWake(now); }
  }

  private async processTopfiStep(now: number, fetcher: ActionFetcher): Promise<void> {
    const check = parseJson(this.readKv("topfi_check_requested"));
    if (isRecord(check) && Number.isSafeInteger(check.requestedAt) && (check.requestedAt as number) <= now) {
      const requestedAt = check.requestedAt as number;
      const versionBeforeRead = readGeneration(this.readKv("topfi_secret_version"));
      const configuration = await this.readTopfiConfiguration(true);
      if (!configuration) {
        if (readGeneration(this.readKv("topfi_secret_version")) !== versionBeforeRead) return;
        this.storeTopfiStatusFailure(Date.now(), 0);
        this.clearTopfiCheckRequest(requestedAt);
        return;
      }
      let result: { status: TopfiStatus; latencyMs: number; receivedAt: number } | null;
      try {
        result = await this.fetchTopfiStatus(configuration.secret,
          this.topfiRequestFetcher(configuration, null, fetcher, "contact"), TOPFI_STATUS_TIMEOUT_MS);
      } catch (error) {
        if (error instanceof TopfiDispatchGuardError) return;
        throw error;
      }
      const revalidation = await this.revalidateTopfiRequest(configuration);
      if (!revalidation.configurationCurrent) return;
      if (result) this.storeTopfiStatus(result.status, result.latencyMs, result.receivedAt, configuration.version);
      else this.storeTopfiStatusFailure(Date.now(), configuration.version);
      this.clearTopfiCheckRequest(requestedAt);
      return;
    }

    if (!this.readStageHolder()) {
      const queued = this.nextQueuedEvent();
      if (queued) {
        const plan = parseJson(queued.plan);
        const topfiPlan = isRecord(plan) && isRecord(plan.topfi) ? plan.topfi : {};
        if (this.topfiAction(isRecord(plan) ? plan : {}) && typeof topfiPlan.local !== "string") {
          const topfiId = queued.topfi_id ?? await topfiEventId(queued.message_id);
          this.persistTopfiIdForSelectedActions(queued.seq, isRecord(plan) ? plan.actions : null, topfiId);
          const configuration = await this.readTopfiConfiguration();
          const secret = configuration?.secret ?? null;
          const currentQueued = this.nextQueuedEvent();
          if (!currentQueued || currentQueued.seq !== queued.seq || currentQueued.status !== "queued") return;
          if (currentQueued.received_at <= now - QUEUE_TTL_MS) {
            this.expireQueueEvent(currentQueued.seq, now, "queue_ttl");
            return;
          }
          const currentPlanValue = parseJson(currentQueued.plan);
          const currentPlanRecord = isRecord(currentPlanValue) ? currentPlanValue : {};
          const currentTopfiPlan = isRecord(currentPlanRecord.topfi) ? currentPlanRecord.topfi : {};
          const action = this.topfiAction(currentPlanRecord);
          if (!action || typeof currentTopfiPlan.local === "string") return;
          const settings = parseJson(this.readKv("topfi"));
          const eventPayload = parseJson(currentQueued.payload);
          const envelope = buildEnvelope({ id: topfiId, type: currentQueued.event_type, occurredAt: currentQueued.occurred_at,
            payload: eventPayload });
          const options = parseJson(currentQueued.opts);
          const isReplay = Number.isSafeInteger(currentTopfiPlan.replay_of);
          const simulated = currentQueued.is_test === 1 && (!isRecord(options) || options.runFx !== true);
          const precheck = !isRecord(settings) || settings.enabled !== true ? "disabled" : !secret ? "not_configured" :
            !TOPFI_TYPES.includes(currentQueued.event_type as typeof TOPFI_TYPES[number]) ? "unsupported_type" :
              !envelope || envelope.bytes > MAX_ENVELOPE_BYTES ? "too_large" : currentQueued.blocked === 1 ? "blocked" :
                isReplay ? "replay" : simulated ? "simulated" :
                  currentQueued.attempts === 0 && now - currentQueued.occurred_at >= TOPFI_MAX_AGE_MS ? "stale" : null;
          if (precheck) {
            await this.startLocalFallback(currentQueued, precheck, now, now + 8_000, fetcher);
            return;
          }
          if (!secret || !configuration) return;
          const deadlineAt = topfiStageHoldDeadline(currentQueued.occurred_at, now);
          const cheerNeedsSinglePost = currentQueued.event_type === "channel.cheer";
          const reserved = this.ctx.storage.transactionSync(() => {
            if (this.readStageHolder()) return false;
            const queueHead = this.nextQueuedEvent();
            if (!queueHead || queueHead.seq !== currentQueued.seq) return false;
            const current = this.ctx.storage.sql.exec<EventSqlRow>(
              "SELECT * FROM event WHERE seq = ?", currentQueued.seq).toArray()[0];
            if (!current || current.status !== "queued" || current.topfi_id !== currentQueued.topfi_id) return false;
            const currentPlanValue = parseJson(current.plan);
            const currentPlan = isRecord(currentPlanValue) ? { ...currentPlanValue } : {};
            const currentAction = this.topfiAction(currentPlan);
            if (!currentAction) return false;
            const currentTopfi = isRecord(currentPlan.topfi) ? { ...currentPlan.topfi } : {};
            currentTopfi.origin = secret.apiUrl;
            currentTopfi.credential_version = configuration.version;
            currentTopfi.after_busy = currentAction.after_busy === "retopfi" ? "retopfi" : "fallback";
            currentPlan.topfi = currentTopfi;
            const renderValue = parseJson(current.render);
            const render = isRecord(renderValue) ? { ...renderValue } : {};
            render.topfi = { state: cheerNeedsSinglePost ? "posting" : "status", attempts: current.attempts,
              ...(cheerNeedsSinglePost ? { reason: "unsupported_type" } : {}) };
            const result = this.ctx.storage.sql.exec(
              `UPDATE event SET status = 'delegating', phase = ?, deadline_at = ?,
                 next_try_at = ?, plan = ?, render = ? WHERE seq = ? AND status = 'queued'`,
              cheerNeedsSinglePost ? "retry" : "status", deadlineAt, now,
              JSON.stringify(currentPlan), JSON.stringify(render), currentQueued.seq);
            return result.rowsWritten > 0;
          });
          if (!reserved) return;
          this.sendTopfiExpect(topfiId, null, deadlineAt);
          const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", currentQueued.seq).toArray()[0];
          if (row && cheerNeedsSinglePost) {
            await this.processTopfiPostRow(row, configuration, now, fetcher);
          } else if (row) await this.processTopfiStatusRow(row, configuration, now, fetcher);
          return;
        }
      }
    }

    const row = this.ctx.storage.sql.exec<EventSqlRow>(
      `SELECT * FROM event WHERE status = 'delegating' AND next_try_at IS NOT NULL AND next_try_at <= ?
       ORDER BY next_try_at ASC, seq ASC LIMIT 1`, now
    ).toArray()[0];
    if (!row) return;
    const configuration = await this.readTopfiConfiguration();
    const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
    if (!current || current.status !== "delegating" || current.phase !== row.phase ||
        current.attempts !== row.attempts || current.next_try_at === null || current.next_try_at > now) return;
    const planValue = parseJson(current.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfiPlan = isRecord(plan.topfi) ? plan.topfi : {};
    if (!configuration || typeof topfiPlan.origin !== "string" ||
        topfiPlan.credential_version !== configuration.version || configuration.secret.apiUrl !== topfiPlan.origin) {
      this.finishTopfiFailure(current, "origin_changed");
      return;
    }
    if (row.phase === "status" || row.phase === "wait_job") {
      await this.processTopfiStatusRow(current, configuration, now, fetcher);
      return;
    }
    if (row.phase === "posting" || row.phase === "retry") {
      await this.processTopfiPostRow(current, configuration, now, fetcher);
    }
  }

  private async processTopfiStatusRow(row: EventSqlRow, configuration: TopfiConfiguration, now: number,
    fetcher: ActionFetcher): Promise<void> {
    const phase = row.phase;
    if (phase !== "status" && phase !== "wait_job") return;
    const before = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
    if (!before || before.status !== "delegating" || before.phase !== phase || before.attempts !== row.attempts ||
        before.next_try_at === null || before.next_try_at > now) return;
    let result: { status: TopfiStatus; latencyMs: number; receivedAt: number } | null;
    try {
      result = await this.fetchTopfiStatus(configuration.secret,
        this.topfiRequestFetcher(configuration, row, fetcher, phase === "status" ? "delegate" : "contact"),
        TOPFI_STATUS_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof TopfiDispatchGuardError) {
        await this.handleTopfiDispatchGuardFailure(row, error.reason, now, fetcher);
        return;
      }
      throw error;
    }
    const revalidation = await this.revalidateTopfiRequest(configuration, row);
    if (!revalidation.eventCurrent) return;
    const current = revalidation.row;
    if (!current) return;
    if (!revalidation.configurationCurrent) {
      this.finishTopfiFailure(current, "origin_changed");
      return;
    }
    if (!result) {
      this.storeTopfiStatusFailure(Date.now(), configuration.version);
      if (phase === "status") {
        await this.startLocalFallback(current, "status_unclear", now, now + 8_000, fetcher);
      } else {
        this.setTopfiWaitRetry(current, now);
      }
      return;
    }
    this.storeTopfiStatus(result.status, result.latencyMs, result.receivedAt, configuration.version);
    const planValue = parseJson(current.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfiPlan = isRecord(plan.topfi) ? plan.topfi : {};
    const action = this.topfiAction(plan);
    if (phase === "status") {
      if (!isTopfiStageFree(result.status, null, null, result.receivedAt)) {
        this.enterTopfiWait(current, topfiPlan, result.status, result.receivedAt,
          action?.after_busy === "retopfi" ? "retopfi" : "fallback");
      } else if (result.status.ready && result.status.budgetAvailable) {
        this.updateTopfiTransition(current, "posting", now, { state: "ready", attempts: current.attempts });
      } else {
        await this.startLocalFallback(current, result.status.reason ?? "not_ready", now, now + 8_000, fetcher);
      }
      return;
    }
    const waitingFor = typeof topfiPlan.current_job_id === "string" ? topfiPlan.current_job_id : null;
    const reportedJob = result.status.currentJob;
    const reportedDeadline = reportedJob
      ? topfiStageHoldDeadline(current.occurred_at, result.receivedAt, reportedJob.latestEndAt) : null;
    if (!isTopfiStageFree(result.status, waitingFor, reportedDeadline, result.receivedAt)) {
      this.enterTopfiWait(current, topfiPlan, result.status, result.receivedAt,
        topfiPlan.after_busy === "retopfi" ? "retopfi" : "fallback");
      return;
    }
    if (topfiPlan.after_busy === "retopfi") {
      const updatedPlan = { ...plan, topfi: { ...topfiPlan, current_job_id: null } };
      this.updateTopfiTransition(current, "retry", result.receivedAt,
        { state: "retry", attempts: current.attempts }, updatedPlan,
        topfiStageHoldDeadline(current.occurred_at, result.receivedAt));
    } else {
      const fallbackReason = typeof topfiPlan.after_job_reason === "string"
        ? safeTopfiReason(topfiPlan.after_job_reason) : "after_busy";
      await this.startLocalFallback(current, fallbackReason, now, now + 8_000, fetcher);
    }
  }

  private async processTopfiPostRow(row: EventSqlRow, configuration: TopfiConfiguration, now: number,
    fetcher: ActionFetcher): Promise<void> {
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfiPlan = isRecord(plan.topfi) ? plan.topfi : {};
    if (topfiPlan.origin !== configuration.secret.apiUrl || topfiPlan.credential_version !== configuration.version ||
        now >= (row.deadline_at ?? 0)) {
      this.finishTopfiFailure(row, topfiPlan.origin !== configuration.secret.apiUrl ||
        topfiPlan.credential_version !== configuration.version ? "origin_changed" : "unclear_deadline");
      return;
    }
    const payload = parseJson(row.payload);
    const id = row.topfi_id ?? await topfiEventId(row.message_id);
    const envelope = buildEnvelope({ id, type: row.event_type, occurredAt: row.occurred_at, payload });
    if (!envelope || envelope.bytes > MAX_ENVELOPE_BYTES) {
      await this.startLocalFallback(row, "too_large", now, now + 8_000, fetcher);
      return;
    }
    const preflight = await this.revalidateTopfiRequest(configuration, row);
    if (!preflight.eventCurrent) return;
    if (!preflight.configurationCurrent) {
      if (preflight.row) this.finishTopfiFailure(preflight.row, "origin_changed");
      return;
    }
    const prepared = this.persistTopfiAttempt(row, now);
    if (prepared.kind !== "send") return;
    let current = prepared.row;
    if (this.topfiPostSendPauseEnabledForTest) {
      this.topfiPostSendPauseEnteredForTest = true;
      await new Promise<void>((resolve) => { this.topfiPostSendPauseResolversForTest.push(resolve); });
    }
    await this.nextWake(now);
    const sendRevalidation = await this.revalidateTopfiRequest(configuration, current);
    if (!sendRevalidation.eventCurrent) return;
    if (!sendRevalidation.configurationCurrent) {
      if (sendRevalidation.row) {
        await this.handleTopfiDispatchGuardFailure(sendRevalidation.row, "origin_changed", now, fetcher, now);
      }
      return;
    }
    const readyToSend = sendRevalidation.row;
    if (!readyToSend) return;
    let response: Response | null = null;
    let responseText: string | null = null;
    let responseReceivedAt: number | null = null;
    const guardedFetcher = this.topfiRequestFetcher(configuration, readyToSend, fetcher, "delegate", (latest) => {
      if (!latest) throw new TopfiDispatchGuardError("event_changed");
      const requestStartedAt = Math.max(Date.now(), now);
      const possiblyPlaying = this.markTopfiPostMayHaveReached(latest, requestStartedAt, now);
      if (!possiblyPlaying) throw new TopfiDispatchGuardError("event_changed");
      current = possiblyPlaying;
    });
    try {
      response = await guardedFetcher(topfiApiEndpoint(configuration.secret.apiUrl, "events"), {
        method: "POST",
        headers: { "content-type": "application/json", "X-API-Key": configuration.secret.apiKey },
        body: envelope.body,
        redirect: "manual",
        signal: AbortSignal.timeout(TOPFI_POST_TIMEOUT_MS)
      });
      responseReceivedAt = Date.now();
      responseText = await readLimitedResponseText(response, MAX_TOPFI_RESPONSE_BYTES);
    } catch (error) {
      if (error instanceof TopfiDispatchGuardError) {
        await this.handleTopfiDispatchGuardFailure(readyToSend, error.reason, now, fetcher, now);
        return;
      }
      /* The persisted attempt makes an unclear outcome safe to retry. */
    }
    this.topfiPostSecretLookup = true;
    let revalidation: TopfiRequestRevalidation;
    try { revalidation = await this.revalidateTopfiRequest(configuration, current); }
    finally { this.topfiPostSecretLookup = false; }
    if (!revalidation.eventCurrent) return;
    const afterPost = revalidation.row;
    if (!afterPost) return;
    const result = response && responseText !== null
      ? classifyPost(response.status, response.headers.get("content-type"), responseText,
        response.headers.get("retry-after"), id)
      : { kind: "unclear" as const };
    const receivedAt = responseReceivedAt ?? Date.now();
    if (!revalidation.configurationCurrent) {
      if (result.kind === "unclear") {
        this.finishTopfiFailure(afterPost, "origin_changed");
      } else if (result.kind === "job" || result.kind === "after_job") {
        await this.applyTopfiPostResult(afterPost, result, response?.status ?? null, receivedAt, fetcher);
        const definitive = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", afterPost.seq)
          .toArray()[0];
        if (result.kind === "job" && definitive?.status === "delegated") {
          this.finishAcceptedTopfiFailure(definitive, "origin_changed");
        } else if (result.kind === "after_job" && definitive?.status === "delegating" &&
            definitive.phase === "wait_job") {
          this.finishTopfiFailure(definitive, "origin_changed");
        }
      } else {
        const definitive = this.clearTopfiUncertainDelivery(afterPost);
        if (definitive) this.finishTopfiFailure(definitive, "origin_changed");
      }
      return;
    }
    try { await this.applyTopfiPostResult(afterPost, result, response?.status ?? null, receivedAt, fetcher); }
    finally { await this.nextWake(receivedAt); }
  }

  private persistTopfiAttempt(row: EventSqlRow, now: number): { kind: "send"; row: EventSqlRow } |
    { kind: "quota" | "stale" | "changed" } {
    return this.ctx.storage.transactionSync(() => {
      const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
      if (!current || current.status !== "delegating" || current.phase !== row.phase ||
          current.attempts !== row.attempts || current.deadline_at === null) return { kind: "changed" as const };
      if (now >= current.deadline_at) {
        this.finishTopfiFailure(current, "unclear_deadline");
        return { kind: "stale" as const };
      }
      const storedPosts = parseJson(this.readKv("topfi_posts"));
      const posts = Array.isArray(storedPosts) ? storedPosts.filter((at): at is number =>
        Number.isSafeInteger(at) && at >= now - TOPFI_POST_WINDOW_MS) : [];
      if (posts.length >= TOPFI_POST_LIMIT) {
        const nextAt = Math.min(current.deadline_at, Math.max(now + 1_000,
          (posts[0] ?? now) + TOPFI_POST_WINDOW_MS));
        this.ctx.storage.sql.exec("UPDATE event SET next_try_at = ? WHERE seq = ? AND status = 'delegating'",
          nextAt, current.seq);
        return { kind: "quota" as const };
      }
      const attempts = current.attempts + 1;
      const retryAt = Math.min(current.deadline_at, now + nextBackoff(attempts) * 1_000);
      this.writeKv("topfi_posts", JSON.stringify([...posts, now]));
      this.ctx.storage.sql.exec(
        `UPDATE event SET attempts = ?, phase = 'posting', next_try_at = ?, render = ?
         WHERE seq = ? AND status = 'delegating' AND attempts = ?`,
        attempts, retryAt, JSON.stringify(this.topfiRender(current, { state: "posting", attempts })), current.seq,
        current.attempts
      );
      const updated = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", current.seq).toArray()[0];
      return updated ? { kind: "send" as const, row: updated } : { kind: "changed" as const };
    });
  }

  private markTopfiPostMayHaveReached(row: EventSqlRow, requestStartedAt: number,
    reservedAt: number): EventSqlRow | null {
    return this.ctx.storage.transactionSync(() => {
      const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
      if (!current || current.status !== "delegating" || current.phase !== "posting" ||
          current.attempts !== row.attempts || current.deadline_at === null) return null;
      const storedPosts = parseJson(this.readKv("topfi_posts"));
      const posts = Array.isArray(storedPosts) ? storedPosts.filter((at): at is number =>
        Number.isSafeInteger(at) && at >= requestStartedAt - TOPFI_POST_WINDOW_MS) : [];
      const reservationIndex = posts.lastIndexOf(reservedAt);
      if (reservationIndex >= 0) posts[reservationIndex] = requestStartedAt;
      else posts.push(requestStartedAt);
      this.writeKv("topfi_posts", JSON.stringify(posts));
      const planValue = parseJson(current.plan);
      const plan = isRecord(planValue) ? { ...planValue } : {};
      const topfi = isRecord(plan.topfi) ? { ...plan.topfi } : {};
      const latestPossibleEnd = requestStartedAt + TOPFI_POST_TIMEOUT_MS + TOPFI_MAX_JOB_MS +
        TOPFI_JOB_HOLD_GRACE_MS;
      const mayPlayUntil = Math.min(current.deadline_at, topfiStageHoldDeadline(current.occurred_at,
        requestStartedAt + TOPFI_POST_TIMEOUT_MS, latestPossibleEnd));
      const previousMayPlayUntil = Number.isSafeInteger(topfi.may_play_until) ? topfi.may_play_until as number : 0;
      const mayPlayUntilAt = Math.min(current.deadline_at, Math.max(previousMayPlayUntil, mayPlayUntil));
      const updatedPlan = { ...plan, topfi: { ...topfi, may_play_until: mayPlayUntilAt } };
      this.ctx.storage.sql.exec(
        "UPDATE event SET plan = ? WHERE seq = ? AND status = 'delegating' AND phase = 'posting' AND attempts = ?",
        JSON.stringify(updatedPlan), current.seq, current.attempts);
      return this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", current.seq).toArray()[0] ?? null;
    });
  }

  private async applyTopfiPostResult(row: EventSqlRow, result: TopfiPostResult, httpStatus: number | null,
    now: number, fetcher: ActionFetcher): Promise<void> {
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfiPlan = isRecord(plan.topfi) ? plan.topfi : {};
    if (result.kind === "job") {
      const latestEndAt = topfiStageHoldDeadline(row.occurred_at, now, result.job.latestEndAt);
      if (result.job.state === "discarded" && !result.job.sentToWidget) {
        this.queueDiscardedTopfiFallback(row, now, result.job.id, result.job.discardReason,
          { status: httpStatus, latestEndAt });
        return;
      }
      const completed = result.job.state === "done";
      const updatedTopfi: Record<string, unknown> = { ...topfiPlan, job_id: result.job.id, latest_end_at: latestEndAt,
        current_job_id: null, last_reason: null };
      delete updatedTopfi.may_play_until;
      const updatedPlan = { ...plan, topfi: updatedTopfi };
      const storedRender = parseJson(row.render);
      const render: Record<string, unknown> = isRecord(storedRender) ? { ...storedRender } : {};
      render.topfi = { state: "delegated", attempts: row.attempts, status: httpStatus,
        ...(result.job.duplicate ? { reason: "duplicate" } : {}) };
      this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'delegated', phase = NULL, deadline_at = ?, next_try_at = NULL,
           plan = ?, render = ? WHERE seq = ? AND status = 'delegating' AND phase = 'posting' AND attempts = ?`,
        completed ? null : latestEndAt, JSON.stringify(updatedPlan), JSON.stringify(render), row.seq, row.attempts);
      if (row.topfi_id) this.sendTopfiExpect(row.topfi_id, result.job.id, latestEndAt);
      if (!completed) this.applyBufferedTopfiMessages(row.topfi_id, result.job.id, row.seq, now);
      else this.sendTopfiClear();
      return;
    }
    if (result.kind === "allowed") {
      if ([400, 401, 413, 415].includes(httpStatus ?? 0)) {
        this.writeKv("topfi_warning", JSON.stringify({ at: now, reason: safeTopfiReason(result.reason) }));
      }
      await this.startLocalFallback(row, safeTopfiReason(result.reason), now, now + 8_000, fetcher, httpStatus);
      return;
    }
    if (result.kind === "forbidden") {
      const updatedTopfi: Record<string, unknown> = { ...topfiPlan, last_reason: safeTopfiReason(result.reason) };
      delete updatedTopfi.may_play_until;
      const updatedPlan = { ...plan, topfi: updatedTopfi };
      this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'ignored', phase = NULL, deadline_at = NULL, next_try_at = NULL,
           plan = ?, render = ? WHERE seq = ? AND status = 'delegating'`,
        JSON.stringify(updatedPlan), JSON.stringify(this.topfiRender(row, { state: "ignored", attempts: row.attempts,
          reason: safeTopfiReason(result.reason), status: httpStatus })), row.seq);
      this.sendTopfiClear();
      return;
    }
    if (result.kind === "after_job") {
      const action = this.topfiAction(plan);
      const deadlineAt = topfiStageHoldDeadline(row.occurred_at, now, result.latestEndAt);
      const retryAt = Math.min(deadlineAt, now + Math.max(2, result.retryAfterS) * 1_000);
      const rejectionReason = safeTopfiReason(result.reason);
      const updatedTopfi: Record<string, unknown> = { ...topfiPlan, current_job_id: result.currentJobId,
        after_busy: action?.after_busy === "retopfi" ? "retopfi" : "fallback",
        after_job_reason: rejectionReason, last_reason: rejectionReason };
      delete updatedTopfi.may_play_until;
      const updatedPlan = { ...plan, topfi: updatedTopfi };
      this.ctx.storage.sql.exec(
        `UPDATE event SET phase = 'wait_job', deadline_at = ?, next_try_at = ?, plan = ?, render = ?
         WHERE seq = ? AND status = 'delegating' AND phase = 'posting' AND attempts = ?`,
        deadlineAt, retryAt, JSON.stringify(updatedPlan), JSON.stringify(this.topfiRender(row, {
          state: "wait_job", attempts: row.attempts, reason: rejectionReason, status: httpStatus
        })), row.seq, row.attempts);
      return;
    }
    const retryAt = Math.min(row.deadline_at ?? now, now + nextBackoff(row.attempts, result.retryAfterS) * 1_000);
    const updatedPlan = { ...plan, topfi: { ...topfiPlan, last_reason: "unclear" } };
    this.ctx.storage.sql.exec(
      `UPDATE event SET phase = 'retry', next_try_at = ?, plan = ?, render = ?
       WHERE seq = ? AND status = 'delegating' AND phase = 'posting' AND attempts = ?`,
      retryAt, JSON.stringify(updatedPlan), JSON.stringify(this.topfiRender(row, { state: "retry", attempts: row.attempts,
        reason: "unclear", status: httpStatus })), row.seq, row.attempts);
  }

  private async fetchTopfiStatus(secret: TopfiSecret, fetcher: ActionFetcher, timeoutMs: number): Promise<{
    status: TopfiStatus; latencyMs: number; receivedAt: number
  } | null> {
    const startedAt = performance.now();
    try {
      const response = await fetcher(topfiApiEndpoint(secret.apiUrl, "status"), {
        method: "GET", headers: { "X-API-Key": secret.apiKey }, redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs)
      });
      const receivedAt = Date.now();
      if (response.status !== 200 || response.type === "opaqueredirect") return null;
      const text = await readLimitedResponseText(response, MAX_TOPFI_RESPONSE_BYTES);
      if (text === null) return null;
      const data = parseStatus(JSON.parse(text) as unknown);
      return data ? { status: data, latencyMs: Math.max(0, Math.round(performance.now() - startedAt)), receivedAt } : null;
    } catch (error) {
      if (error instanceof TopfiDispatchGuardError) throw error;
      return null;
    }
  }

  private storeTopfiStatus(status: TopfiStatus, latencyMs: number, at: number, configVersion: number): void {
    this.writeKv("topfi_last", JSON.stringify({ at, ready: status.ready, reason: status.reason,
      busy: status.busy, budget: { available: status.budgetAvailable }, latency_ms: latencyMs,
      config_version: configVersion }));
  }

  private storeTopfiStatusFailure(at: number, configVersion: number): void {
    this.writeKv("topfi_last", JSON.stringify({ at, ready: false, reason: "unavailable", busy: false,
      budget: { available: false }, error: "status_failed", config_version: configVersion }));
  }

  private topfiAction(plan: Record<string, unknown>): Record<string, unknown> | null {
    return isRecord(plan) && Array.isArray(plan.actions)
      ? plan.actions.find((action) => isRecord(action) && action.type === "topfi") as Record<string, unknown> ?? null
      : null;
  }

  private topfiRender(row: EventSqlRow, patch: Record<string, unknown>): Record<string, unknown> {
    const stored = parseJson(row.render);
    const render = isRecord(stored) ? { ...stored } : {};
    const previous = isRecord(render.topfi) ? render.topfi : {};
    render.topfi = { ...previous, ...patch };
    return render;
  }

  private updateTopfiTransition(row: EventSqlRow, phase: string, now: number,
    topfiPatch: Record<string, unknown>, planOverride?: Record<string, unknown>, deadlineAt?: number): void {
    const planValue = parseJson(row.plan);
    const plan = planOverride ?? (isRecord(planValue) ? planValue : {});
    const topfi = isRecord(plan.topfi) ? plan.topfi : {};
    const render = this.topfiRender(row, topfiPatch);
    if (deadlineAt === undefined) {
      this.ctx.storage.sql.exec(
        `UPDATE event SET phase = ?, next_try_at = ?, plan = ?, render = ?
         WHERE seq = ? AND status = 'delegating' AND phase = ? AND attempts = ?`,
        phase, now, JSON.stringify({ ...plan, topfi }), JSON.stringify(render), row.seq, row.phase, row.attempts);
    } else {
      this.ctx.storage.sql.exec(
        `UPDATE event SET phase = ?, deadline_at = ?, next_try_at = ?, plan = ?, render = ?
         WHERE seq = ? AND status = 'delegating' AND phase = ? AND attempts = ?`,
        phase, deadlineAt, now, JSON.stringify({ ...plan, topfi }), JSON.stringify(render), row.seq, row.phase, row.attempts);
    }
  }

  private enterTopfiWait(row: EventSqlRow, topfiPlan: Record<string, unknown>, status: TopfiStatus, now: number,
    afterBusy: "fallback" | "retopfi"): void {
    const currentJob = status.currentJob;
    if (!currentJob) {
      this.setTopfiStatusRetry(row, now, "busy_unknown");
      return;
    }
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const previousTopfi = isRecord(plan.topfi) ? plan.topfi : {};
    const sameJobDeadline = row.phase === "wait_job" && previousTopfi.current_job_id === currentJob.id
      ? row.deadline_at : null;
    const reportedDeadline = topfiStageHoldDeadline(row.occurred_at, now, currentJob.latestEndAt);
    const deadlineAt = sameJobDeadline === null ? reportedDeadline : Math.min(sameJobDeadline, reportedDeadline);
    const updatedPlan = { ...plan, topfi: { ...topfiPlan, current_job_id: currentJob.id, after_busy: afterBusy,
      last_reason: "busy" } };
    const nextTryAt = Math.min(deadlineAt, now + 2_000);
    this.ctx.storage.sql.exec(
      `UPDATE event SET phase = 'wait_job', deadline_at = ?, next_try_at = ?, plan = ?, render = ?
       WHERE seq = ? AND status = 'delegating' AND phase = ? AND attempts = ?`,
      deadlineAt, nextTryAt, JSON.stringify(updatedPlan), JSON.stringify(this.topfiRender(row, {
        state: "wait_job", attempts: row.attempts, reason: "busy"
      })), row.seq, row.phase, row.attempts);
    if (row.topfi_id) this.sendTopfiExpect(row.topfi_id, null, deadlineAt);
  }

  private setTopfiStatusRetry(row: EventSqlRow, now: number, reason: string): void {
    const nextAt = Math.min(row.deadline_at ?? now, now + 2_000);
    this.ctx.storage.sql.exec(
      "UPDATE event SET next_try_at = ?, render = ? WHERE seq = ? AND status = 'delegating' AND phase = 'status' AND attempts = ?",
      nextAt, JSON.stringify(this.topfiRender(row, { state: "status", attempts: row.attempts, reason })), row.seq,
      row.attempts);
  }

  private setTopfiWaitRetry(row: EventSqlRow, now: number): void {
    const nextAt = Math.min(row.deadline_at ?? now, now + 2_000);
    this.ctx.storage.sql.exec(
      "UPDATE event SET next_try_at = ?, render = ? WHERE seq = ? AND status = 'delegating' AND phase = 'wait_job' AND attempts = ?",
      nextAt, JSON.stringify(this.topfiRender(row, { state: "wait_job", attempts: row.attempts, reason: "busy" })), row.seq,
      row.attempts);
  }

  private finishTopfiFailure(row: EventSqlRow, reason: string): void {
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfi = isRecord(plan.topfi) ? plan.topfi : {};
    const render = this.topfiRender(row, { state: "failed", attempts: row.attempts, reason });
    const now = Date.now();
    const uncertainDelivery = this.topfiHasUncertainDelivery(topfi);
    const retainedDeadline = row.phase === "wait_job" && row.deadline_at !== null && row.deadline_at > now
      ? row.deadline_at
      : (row.phase === "posting" || row.phase === "retry") && uncertainDelivery &&
        row.deadline_at !== null && row.deadline_at > now ? row.deadline_at : null;
    this.ctx.storage.sql.exec(
      `UPDATE event SET status = 'failed', phase = NULL, deadline_at = ?, next_try_at = NULL,
         plan = ?, render = ? WHERE seq = ? AND status = 'delegating'`,
      retainedDeadline, JSON.stringify({ ...plan, topfi: { ...topfi, last_reason: reason } }), JSON.stringify(render), row.seq);
    if (retainedDeadline === null) this.sendTopfiClear();
  }

  private topfiHasUncertainDelivery(topfi: Record<string, unknown>): boolean {
    return Number.isSafeInteger(topfi.may_play_until);
  }

  private clearTopfiUncertainDelivery(row: EventSqlRow): EventSqlRow | null {
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? { ...planValue } : {};
    const topfi = isRecord(plan.topfi) ? { ...plan.topfi } : {};
    delete topfi.may_play_until;
    plan.topfi = topfi;
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ? AND status = 'delegating' AND attempts = ?",
      JSON.stringify(plan), row.seq, row.attempts);
    return this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0] ?? null;
  }

  private finishAcceptedTopfiFailure(row: EventSqlRow, reason: string): void {
    const updated = this.ctx.storage.sql.exec(
      "UPDATE event SET status = 'failed', phase = NULL, next_try_at = NULL, render = ? WHERE seq = ? AND status = 'delegated'",
      JSON.stringify(this.topfiRender(row, { state: "failed", attempts: row.attempts, reason })), row.seq);
    if (updated.rowsWritten > 0 && row.deadline_at === null) this.sendTopfiClear();
  }

  private clearTopfiCheckRequest(requestedAt: number): void {
    const check = parseJson(this.readKv("topfi_check_requested"));
    if (isRecord(check) && check.requestedAt === requestedAt) this.writeKv("topfi_check_requested", "null");
  }

  private async startLocalFallback(row: EventSqlRow, reason: string, now: number, deadlineAt: number,
    fetcher: typeof fetch, httpStatus?: number | null): Promise<void> {
    const owner = this.getOwner("overlay");
    const attachment = owner ? readAttachment(owner) : null;
    const updated = this.ctx.storage.transactionSync(() => {
      const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
      if (!current || !["queued", "delegating"].includes(current.status)) return null;
      const holder = this.readStageHolder();
      if (current.status === "queued" && holder) return null;
      if (current.status === "delegating" && holder?.seq !== current.seq) return null;
      const planValue = parseJson(current.plan);
      const plan = isRecord(planValue) ? { ...planValue } : {};
      const oldTopfi = isRecord(plan.topfi) ? plan.topfi : {};
      const localTopfi: Record<string, unknown> = { ...oldTopfi, local: safeTopfiReason(reason),
        last_reason: safeTopfiReason(reason) };
      delete localTopfi.may_play_until;
      plan.topfi = localTopfi;
      const render = this.topfiRender(current, { state: owner ? "fallback" : "local", attempts: current.attempts,
        reason: safeTopfiReason(reason), fallback: true,
        ...(httpStatus !== undefined ? { status: httpStatus } : {}) });
      const status = owner ? "playing" : "queued";
      const phase = owner ? "prep" : null;
      const nextDeadline = owner ? now + 10_000 : null;
      const result = this.ctx.storage.sql.exec(
        `UPDATE event SET status = ?, phase = ?, deadline_at = ?, next_try_at = NULL, owner_gen = ?,
           delivery_id = NULL, started_seen = 0, plan = ?, render = ?
         WHERE seq = ? AND status = ?`,
        status, phase, nextDeadline, attachment?.ownerGen ?? null, JSON.stringify(plan), JSON.stringify(render),
        current.seq, current.status);
      if (result.rowsWritten !== 1) return null;
      return { row: this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", current.seq).toArray()[0]!,
        ownerGen: attachment?.ownerGen ?? null };
    });
    this.sendTopfiClear();
    if (!updated || !owner || updated.ownerGen === null) return;
    const liveAttachment = readAttachment(owner);
    if (liveAttachment.ownerGen !== updated.ownerGen || !this.isOwner(owner, "overlay")) return;
    await this.buildAndSendReservedAlert(updated.row, owner, updated.ownerGen, deadlineAt, fetcher);
  }

  /**
   * Topfi took the event but dropped it before anything was audible. The row returns to the queue marked as local, so
   * the regular queue path plays the fallback alert and no further POST is sent. Only the stage holder can make this
   * transition, which makes repeated reports no-ops, and only with a report received before its deadline: a later one
   * has no effect, whether or not the alarm already released the stage.
   */
  private queueDiscardedTopfiFallback(row: EventSqlRow, receivedAt: number, jobId: string, discardReason: unknown,
    response?: { status: number | null; latestEndAt: number }): boolean {
    const reason = safeTopfiReason(discardReason);
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfi: Record<string, unknown> = { ...(isRecord(plan.topfi) ? plan.topfi : {}), job_id: jobId,
      local: reason, last_reason: reason, ...(response ? { latest_end_at: response.latestEndAt } : {}) };
    delete topfi.may_play_until;
    const updated = this.ctx.storage.sql.exec(
      `UPDATE event SET status = 'queued', phase = NULL, deadline_at = NULL, next_try_at = NULL, plan = ?, render = ?
       WHERE seq = ? AND status IN ('delegating', 'delegated', 'failed') AND attempts = ? AND deadline_at > ?`,
      JSON.stringify({ ...plan, topfi }), JSON.stringify(this.topfiRender(row, { state: "local",
        attempts: row.attempts, reason, fallback: true, ...(response ? { status: response.status } : {}) })),
      row.seq, row.attempts, receivedAt);
    if (updated.rowsWritten === 0) return false;
    this.sendTopfiClear();
    return true;
  }

  private sendTopfiExpect(eventId: string, jobId: string | null, deadlineAt: number): void {
    const owner = this.getOwner("overlay");
    if (owner) send(owner, { t: "stage_expect", event_id: eventId, job_id: jobId, deadline_at: deadlineAt });
  }

  private sendTopfiClear(): void {
    const owner = this.getOwner("overlay");
    if (owner) send(owner, { t: "stage_clear" });
  }

  private sendTopfiState(socket: WebSocket): void {
    const holder = this.readStageHolder();
    if (!holder || holder.status !== "delegating" && holder.status !== "delegated" && holder.status !== "failed") {
      send(socket, { t: "stage_clear" });
      return;
    }
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", holder.seq).toArray()[0];
    if (!row?.topfi_id || row.deadline_at === null) {
      send(socket, { t: "stage_clear" });
      return;
    }
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfi = isRecord(plan.topfi) ? plan.topfi : {};
    send(socket, { t: "stage_expect", event_id: row.topfi_id,
      job_id: typeof topfi.job_id === "string" ? topfi.job_id : null, deadline_at: row.deadline_at });
  }

  private applyBufferedTopfiMessages(eventId: string | null, jobId: string, seq: number, now: number): void {
    if (!eventId) return;
    const buffered = this.earlyTopfiMessages.get(eventId);
    this.earlyTopfiMessages.delete(eventId);
    if (!buffered || now - buffered.at > 30_000 || buffered.value.job_id !== jobId) return;
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", seq).toArray()[0];
    if (row) this.applyTopfiRelay(row, buffered.value, buffered.at);
  }

  private applyTopfiRelay(row: EventSqlRow, value: Record<string, unknown>, receivedAt: number): void {
    if (value.event_id !== row.topfi_id) return;
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfiPlan = isRecord(plan.topfi) ? plan.topfi : {};
    if (typeof topfiPlan.job_id !== "string" || value.job_id !== topfiPlan.job_id) return;
    if (row.status !== "delegated" && row.status !== "failed") return;
    if (value.type === "discarded" && value.sent_to_widget === false) {
      this.queueDiscardedTopfiFallback(row, receivedAt, value.job_id, value.reason);
      return;
    }
    if (value.type !== "done") return;
    const render = this.topfiRender(row, { state: value.type, attempts: row.attempts,
      ...(typeof value.reason === "string" ? { reason: safeTopfiReason(value.reason) } : {}) });
    this.ctx.storage.sql.exec(
      `UPDATE event SET status = 'delegated', deadline_at = NULL, next_try_at = NULL, render = ?
       WHERE seq = ? AND status IN ('delegated', 'failed') AND deadline_at IS NOT NULL`,
      JSON.stringify(render), row.seq);
    this.sendTopfiClear();
  }

  private completeUncertainTopfiPost(row: EventSqlRow, value: Record<string, unknown>, receivedAt: number): boolean {
    const discarded = value.type === "discarded" && value.sent_to_widget === false;
    if (value.type !== "done" && !discarded) return false;
    if (value.event_id !== row.topfi_id || !isValidTopfiJobId(value.job_id)) return false;
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? { ...planValue } : {};
    const topfiPlan = isRecord(plan.topfi) ? { ...plan.topfi } : {};
    if (!this.topfiHasUncertainDelivery(topfiPlan)) return false;
    if (discarded) return this.queueDiscardedTopfiFallback(row, receivedAt, value.job_id, value.reason);
    topfiPlan.job_id = value.job_id;
    topfiPlan.last_reason = null;
    delete topfiPlan.may_play_until;
    plan.topfi = topfiPlan;
    const updated = this.ctx.storage.sql.exec(
      `UPDATE event SET status = 'delegated', phase = NULL, deadline_at = NULL, next_try_at = NULL,
         plan = ?, render = ? WHERE seq = ? AND status IN ('delegating', 'failed') AND attempts = ?
           AND deadline_at IS NOT NULL`,
      JSON.stringify(plan), JSON.stringify(this.topfiRender(row, { state: value.type, attempts: row.attempts,
        ...(typeof value.reason === "string" ? { reason: safeTopfiReason(value.reason) } : {}) })), row.seq, row.attempts);
    if (updated.rowsWritten === 0) return false;
    this.sendTopfiClear();
    return true;
  }

  private handleTopfiRelay(value: Record<string, unknown>): void {
    const now = Date.now();
    if (value.type === "ready" || value.type === "offline") {
      this.writeKv("topfi_stage", JSON.stringify({ at: now, state: value.type }));
      return;
    }
    const holder = this.readStageHolder();
    if (!holder || !isRecord(holder) || typeof holder.seq !== "number") return;
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", holder.seq).toArray()[0];
    if (!row || value.event_id !== row.topfi_id) return;
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const topfiPlan = isRecord(plan.topfi) ? plan.topfi : {};
    if ((row.status === "delegating" || row.status === "failed") && topfiPlan.job_id == null) {
      if (this.completeUncertainTopfiPost(row, value, now)) return;
    }
    if (row.status === "delegating" && topfiPlan.job_id == null) {
      for (const [eventId, buffered] of this.earlyTopfiMessages) {
        if (now - buffered.at > 30_000) this.earlyTopfiMessages.delete(eventId);
      }
      if (this.earlyTopfiMessages.size >= 20 && !this.earlyTopfiMessages.has(row.topfi_id!)) {
        const oldest = [...this.earlyTopfiMessages.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) this.earlyTopfiMessages.delete(oldest[0]);
      }
      this.earlyTopfiMessages.set(row.topfi_id!, { at: now, value: structuredClone(value) });
      return;
    }
    this.applyTopfiRelay(row, value, now);
  }

  private async buildAlertScene(row: EventSqlRow, deadlineAt: number, fetcher: typeof fetch = this.fetcher): Promise<{
    scene: ResolvedScene; deadlineMs: number; ttsIssue: string | null; aiOrigin: "claude" | "template" | "neutral";
    ttsText: string | null; ttsVoice: string | null; cacheHit: boolean | null
  }> {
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
    const parsedEvent = parsePersistedEvent(row.event_type, row.event_version, event);
    if (!parsedEvent.ok) throw new Error("event_payload_invalid");
    const isAnonymous = row.event_type === "channel.cheer" && event.is_anonymous === true;
    const neutral = row.blocked === 1 || isAnonymous;
    const actor = getEventActor(event, row.event_type);
    const raiderId = typeof event.from_broadcaster_user_id === "string" ? event.from_broadcaster_user_id : null;
    const [avatarUrl, raidCategory] = await Promise.all([
      neutral ? Promise.resolve(null) : this.resolveAvatar(actor.id, fetcher),
      row.event_type === "channel.raid" && !neutral ? this.resolveRaidCategory(raiderId, deadlineAt, fetcher) : Promise.resolve("")
    ]);
    const canvas = this.sceneSize();
    const placeholders = { ...parsedEvent.event.placeholders };
    if (row.event_type === "channel.raid") placeholders.category = raidCategory;
    const planTextOverride = isRecord(planValue) && typeof planValue.text_override === "string"
      ? planValue.text_override : null;
    const mainTemplate = doc.layers.find((layer) => layer.type === "text" && layer.role === "main");
    const fallbackText = planTextOverride ?? (mainTemplate?.type === "text" ? mainTemplate.text : parsedEvent.event.phrase);
    const ttsTemplate = typeof doc.tts.text === "string" && doc.tts.text.trim() ? doc.tts.text : null;
    const spokenFallback = planTextOverride ?? ttsTemplate ??
      (mainTemplate?.type === "text" ? mainTemplate.text : parsedEvent.event.phrase);
    const readUserText = isRecord(planValue) && typeof planValue.tts_user_text === "boolean"
      ? planValue.tts_user_text : doc.tts.read_user_text;
    const actionEnv = this.actionEnvironment();
    let aiText: string | null = null;
    if (doc.ai.enabled && mainTemplate && !neutral && Date.now() < deadlineAt) {
      const aiPlaceholders = { ...placeholders };
      if (!readUserText) {
        delete aiPlaceholders.message;
        delete aiPlaceholders.args;
      }
      const greeting = await greet({
        prompt: doc.ai.prompt, fallbackText, data: { event: parsedEvent.event.phrase, ...aiPlaceholders },
        blockTerms: this.blockTerms(), blocked: false,
        timeoutMs: Math.min(3_000, Math.max(1, deadlineAt - Date.now()))
      }, actionEnv, fetcher);
      this.recordGreetResult(greeting);
      if (greeting.kind === "claude") aiText = greeting.text;
    }
    let ttsUrl: string | null = null;
    let ttsMs = 0;
    let ttsIssue: string | null = null;
    let ttsText: string | null = null;
    let ttsVoice: string | null = null;
    let cacheHit: boolean | null = null;
    if (doc.tts.enabled && (mainTemplate || ttsTemplate) && !neutral && linkToken && Date.now() < deadlineAt) {
      const speech = speakPolicy({
        template: aiText ?? spokenFallback,
        placeholders,
        literal: aiText !== null,
        viewerText: [placeholders.message, placeholders.args].filter((value) => value !== null && value !== undefined)
          .map(String).join(" "),
        readUserText,
        blockTerms: this.blockTerms()
      });
      if (!speech.ok) ttsIssue = "policy";
      else {
        ttsText = speech.text;
        ttsVoice = doc.tts.voice;
        if (actionEnv.GOOGLE_TTS_API_KEY || actionEnv.GOOGLE_SA_KEY_B64) {
          const voice = await speak({ text: speech.text, channelId: this.readKv("channel_id") ?? "",
            voice: doc.tts.voice, mediaToken: linkToken, env: actionEnv, bucket: this.env.MEDIA,
            timeoutMs: Math.min(4_000, Math.max(1, deadlineAt - Date.now())), fetcher });
          if (voice) { ttsUrl = voice.url; ttsMs = voice.ms; cacheHit = voice.cache_hit; }
          else ttsIssue = "unavailable";
        } else ttsIssue = "unconfigured";
      }
    }
    const scene = resolveScene(doc, "normal", {
      type: row.event_type,
      phrase: parsedEvent.event.phrase,
      placeholders,
      avatarUrl,
      blocked: row.blocked === 1,
      isAnonymous
    }, {
      canvas,
      mediaUrls,
      mediaDurations,
      availableMediaIds: available,
      soundUrl,
      ttsAt: Math.min(doc.sound_media_id === null ? 0 : mediaDurations.get(doc.sound_media_id) ?? 0, 4_000),
      ttsUrl,
      ttsMs,
      textOverride: planTextOverride,
      aiText
    });
    const mediaMs = Math.max(scene.visual_ms, ...mediaDurations.values(), 0);
    return { scene, deadlineMs: Math.min(60_000, mediaMs + (scene.tts?.ms ?? 0) + 2_000), ttsIssue,
      aiOrigin: neutral ? "neutral" : aiText !== null ? "claude" : "template", ttsText, ttsVoice, cacheHit };
  }

  private async resolveAvatar(userId: string | null, fetcher: typeof fetch = this.fetcher): Promise<string | null> {
    if (!userId || !isTwitchId(userId) || !this.env.TWITCH_CLIENT_ID) return null;
    const cached = this.ctx.storage.sql.exec<{ profile_image_url: string | null; fetched_at: number }>(
      "SELECT profile_image_url, fetched_at FROM user_cache WHERE user_id = ?", userId
    ).toArray()[0];
    if (cached && cached.fetched_at > Date.now() - USER_CACHE_TTL_MS) return safeAvatarUrl(cached.profile_image_url);
    try {
      const users = await this.withAppAccessToken((token) => getUsers(token, this.env.TWITCH_CLIENT_ID!, [userId],
        fetcher), fetcher);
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

  private async resolveRaidCategory(userId: string | null, deadlineAt: number,
    fetcher: typeof fetch = this.fetcher): Promise<string> {
    if (!userId || !isTwitchId(userId) || !this.env.TWITCH_CLIENT_ID) return "";
    const timeoutMs = Math.min(2_000, deadlineAt - Date.now());
    if (timeoutMs <= 0) return "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const channel = await Promise.race([
        this.withAppAccessToken((token) => getChannelInfo(token, this.env.TWITCH_CLIENT_ID!, userId, fetcher), fetcher),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); })
      ]);
      return isRecord(channel) && typeof channel.game_name === "string" ? channel.game_name.slice(0, 100) : "";
    } catch { return ""; }
    finally { if (timer !== undefined) clearTimeout(timer); }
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
    return this.readRules("channel.chat.message").some((rule) => {
      const actions = [...rule.always_actions, ...selectableChoiceActions(rule.choices)];
      const silentFallback = rule.is_fallback && actions.length > 0 &&
        actions.every((action) => isRecord(action) && action.type === "ignore");
      return rule.enabled && !silentFallback &&
        (hasRuleAction(rule.always_actions) || hasRuleChoice(rule.choices));
    });
  }

  private rememberChatDelivery(messageId: string, now: number): boolean {
    for (const [id, at] of this.chatSeenIds) {
      if (now - at >= SEEN_ID_TTL_MS) this.chatSeenIds.delete(id);
      else break;
    }
    const existing = this.chatSeenIds.get(messageId);
    if (existing !== undefined && now - existing < SEEN_ID_TTL_MS) return true;
    this.chatSeenIds.delete(messageId);
    this.chatSeenIds.set(messageId, now);
    if (this.chatSeenIds.size > 5_000) this.chatSeenIds.delete(this.chatSeenIds.keys().next().value as string);
    return false;
  }

  private trackChatMessage(at: number, userId: string | null, silent: boolean): void {
    while (this.chatRecent.length > 0 && at - this.chatRecent[0]!.at >= 24 * 60 * 60_000) this.chatRecent.shift();
    const sessionId = this.ctx.storage.sql.exec<{ id: number }>(
      "SELECT id FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
    ).toArray()[0]?.id ?? 0;
    if (silent) {
      if (this.chatSilentSessionId !== sessionId) {
        this.chatSilentSessionId = sessionId;
        this.chatSilentCount = 0;
      }
      this.chatSilentCount += 1;
    }
    this.chatRecent.push({ at, userId });
    if (this.chatRecent.length > 5_000) this.chatRecent.splice(0, this.chatRecent.length - 5_000);
  }

  private chatSpamGuard(event: Record<string, unknown>, actor: EventActor, now: number): boolean {
    const message = isRecord(event.message) && typeof event.message.text === "string" ? event.message.text : null;
    if (message === null || Array.from(message).length > 500 || !actor.id) return true;
    const messageType = typeof event.message_type === "string" ? event.message_type : "";
    const commonTypes = new Set(["text", "channel_points_highlighted", "channel_points_sub_only"]);
    if (!commonTypes.has(messageType) && !this.chatRuleNamesType(messageType)) return true;

    const previous = this.chatChatterAt.get(actor.id);
    if (previous !== undefined && now - previous < 1_000) return true;
    for (const [userId, at] of this.chatChatterAt) {
      if (now - at >= 60_000) this.chatChatterAt.delete(userId);
    }
    if (!this.chatChatterAt.has(actor.id) && this.chatChatterAt.size >= 500) {
      const oldest = this.chatChatterAt.keys().next().value as string | undefined;
      if (oldest !== undefined) this.chatChatterAt.delete(oldest);
    }
    this.chatChatterAt.delete(actor.id);
    this.chatChatterAt.set(actor.id, now);
    return false;
  }

  private chatRuleNamesType(messageType: string): boolean {
    return this.readRules("channel.chat.message").some((rule) => rule.enabled && rule.conditions.all.some((condition) =>
      condition.field === "twitch.message_type" &&
      (condition.op === "eq" && condition.value === messageType ||
        condition.op === "in" && Array.isArray(condition.value) && condition.value.includes(messageType))));
  }

  private consumeChatActionCapacity(now: number): boolean {
    while (this.chatActionAt.length > 0 && now - this.chatActionAt[0]! >= 60_000) this.chatActionAt.shift();
    const config = parseJson(this.readKv("config"));
    const limit = isRecord(config) && numberInRange(config.chat_global_cap_per_min, 1, 1_000)
      ? Math.floor(config.chat_global_cap_per_min) : 10;
    if (this.chatActionAt.length >= limit) return false;
    this.chatActionAt.push(now);
    return true;
  }

  private consumePendingChatWorkCapacity(now: number): boolean {
    const stored = parseJson(this.readKv("pending_chat_work_budget"));
    const timestamps = Array.isArray(stored)
      ? stored.filter((at): at is number => Number.isSafeInteger(at) && (at as number) > now - PENDING_CHAT_WORK_WINDOW_MS &&
        (at as number) <= now)
      : [];
    if (timestamps.length >= PENDING_CHAT_EVAL_LIMIT) return false;
    timestamps.push(now);
    this.writeKv("pending_chat_work_budget", JSON.stringify(timestamps));
    return true;
  }

  private isBlockedActor(actor: EventActor): boolean {
    if (actor.id && this.ctx.storage.sql.exec<{ user_id: string }>(
      `SELECT lm.user_id FROM list_member lm JOIN user_list ul ON ul.id = lm.list_id
       WHERE ul.name = 'blocklist' AND lm.user_id = ? LIMIT 1`, actor.id
    ).toArray().length > 0) return true;
    const terms = parseJson(this.readKv("block_terms"));
    if (!Array.isArray(terms)) return false;
    const names = [actor.login, actor.name].filter((value): value is string => typeof value === "string");
    const blockTerms = terms.filter((term): term is string => typeof term === "string");
    return names.some((name) => matchesBlockTerms(name, blockTerms));
  }

  private systemFilter(type: EventType, event: Record<string, unknown>, actor: EventActor, receivedAt: number,
    pendingMergeMessageId?: string): string | null {
    if (type === "channel.subscribe" && event.is_gift === true) return "gift_recipient";
    if (type === "channel.subscription.gift") {
      const config = parseJson(this.readKv("config"));
      if (isRecord(config) && typeof config.platform_gift_user_id === "string" &&
          actor.id === config.platform_gift_user_id) return "platform_gift";
      if (isRecord(config) && config.suppress_anonymous_gifts === true && event.is_anonymous === true) {
        return "anonymous_gift";
      }
    }
    if ((type === "channel.subscribe" || type === "channel.subscription.message") && actor.id) {
      const prior = this.ctx.storage.sql.exec<{ first_received_at: number; message_id: string }>(
        "SELECT first_received_at, message_id FROM sub_merge WHERE user_id = ?", actor.id
      ).toArray()[0];
      if (prior && receivedAt - prior.first_received_at < SUB_MERGE_WINDOW_MS) {
        const blockerStillPending = pendingMergeMessageId !== undefined && this.ctx.storage.sql.exec<{ found: number }>(
          "SELECT 1 AS found FROM event WHERE message_id = ? AND status = 'pending_eval'", pendingMergeMessageId
        ).toArray().length > 0;
        if (blockerStillPending || prior.message_id === pendingMergeMessageId) return null;
        return "merged_user";
      }
    }
    return null;
  }

  private pendingSubscriptionMerge(userId: string | null, now: number, beforeSeq: number):
    { seq: number; messageId: string } | null {
    if (!userId) return null;
    const barrier = this.ctx.storage.sql.exec<{ seq: number; message_id: string }>(
      `SELECT seq, message_id FROM event WHERE status = 'pending_eval' AND user_id = ?
       AND event_type IN ('channel.subscribe','channel.subscription.message')
       AND json_extract(plan, '$.sub_family_barrier') = 1 AND seq < ? ORDER BY seq DESC LIMIT 1`,
      userId, beforeSeq
    ).toArray()[0];
    if (barrier) return { seq: barrier.seq, messageId: barrier.message_id };
    const prior = this.ctx.storage.sql.exec<{ first_received_at: number; message_id: string }>(
      "SELECT first_received_at, message_id FROM sub_merge WHERE user_id = ?", userId
    ).toArray()[0];
    if (!prior || now - prior.first_received_at >= SUB_MERGE_WINDOW_MS) return null;
    const first = this.ctx.storage.sql.exec<{ seq: number; status: string; event_type: string; plan: string | null }>(
      "SELECT seq, status, event_type, plan FROM event WHERE message_id = ? AND seq < ?", prior.message_id, beforeSeq
    ).toArray()[0];
    const plan = parseJson(first?.plan ?? null);
    return first && first.status === "pending_eval" && first.event_type === "channel.subscribe" &&
      isRecord(plan) && Number.isSafeInteger(plan.hold_until)
      ? { seq: first.seq, messageId: prior.message_id } : null;
  }

  private pendingSubscriptionEndSeq(userId: string | null, beforeSeq: number): number | null {
    if (!userId) return null;
    return this.ctx.storage.sql.exec<{ seq: number }>(
      `SELECT seq FROM sub_end_reconcile WHERE user_id = ? AND defer_until_seq IS NOT NULL
       AND seq < ? ORDER BY seq DESC LIMIT 1`, userId, beforeSeq
    ).toArray()[0]?.seq ?? null;
  }

  private writeChannelLiveState(value: { live: boolean; session_id: number | null; fetched_at: number }): void {
    const current = parseJson(this.readKv("channel_state"));
    this.writeKv("channel_state", JSON.stringify({ ...(isRecord(current) ? current : {}), ...value }));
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
      this.writeChannelLiveState({ live: true, session_id: sessionId, fetched_at: now });
      return;
    }
    if (current) this.ctx.storage.sql.exec("UPDATE session SET ended_at = ? WHERE id = ?", now, current.id);
    this.writeKv("stream_transition_at", String(notificationAt));
    this.writeChannelLiveState({ live: false, session_id: null, fetched_at: now });
  }

  private async refreshLiveState(now: number, fetcher: typeof fetch = this.fetcher): Promise<void> {
    const channelId = this.readKv("channel_id");
    if (!channelId) return;
    if (!this.env.TWITCH_CLIENT_ID) {
      this.writeKv("channel_state_refresh_retry_at", String(now + LIVE_STATE_REFRESH_MS));
      return;
    }
    const stateValue = this.readKv("channel_state");
    const state = parseJson(stateValue);
    const fetchedAt = isRecord(state) && Number.isSafeInteger(state.fetched_at) ? state.fetched_at as number : null;
    const retryAt = Number(this.readKv("channel_state_refresh_retry_at")) || 0;
    if (retryAt > now || (fetchedAt !== null && fetchedAt + LIVE_STATE_REFRESH_MS > now)) return;
    const transitionAt = this.readKv("stream_transition_at");
    try {
      const streams = await this.withAppAccessToken((token) => getStreams(token, this.env.TWITCH_CLIENT_ID!, [channelId],
        fetcher), fetcher);
      if (this.readKv("channel_state") !== stateValue || this.readKv("stream_transition_at") !== transitionAt) return;
      const liveStream = streams.find((value) => isRecord(value) && value.user_id === channelId && value.type === "live");
      const fetchedNow = Date.now();
      this.ctx.storage.transactionSync(() => {
        const current = this.ctx.storage.sql.exec<{ id: number; started_at: number }>(
          "SELECT id, started_at FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
        ).toArray()[0];
        if (liveStream) {
          const streamStartedAt = isRecord(liveStream) && typeof liveStream.started_at === "string"
            ? Date.parse(liveStream.started_at) : Number.NaN;
          const startedAt = Number.isFinite(streamStartedAt) ? streamStartedAt : current?.started_at ?? fetchedNow;
          if (!current) {
            this.ctx.storage.sql.exec("INSERT INTO session (started_at, ended_at) VALUES (?, NULL)", startedAt);
          } else if (startedAt > current.started_at) {
            this.ctx.storage.sql.exec("UPDATE session SET ended_at = ? WHERE id = ?", startedAt, current.id);
            this.ctx.storage.sql.exec("INSERT INTO session (started_at, ended_at) VALUES (?, NULL)", startedAt);
          }
          const sessionId = this.ctx.storage.sql.exec<{ id: number }>(
            "SELECT id FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
          ).toArray()[0]?.id ?? null;
          this.writeChannelLiveState({ live: true, session_id: sessionId, fetched_at: fetchedNow });
        } else {
          if (current) this.ctx.storage.sql.exec("UPDATE session SET ended_at = ? WHERE id = ?",
            Math.max(fetchedNow, current.started_at), current.id);
          this.writeChannelLiveState({ live: false, session_id: null, fetched_at: fetchedNow });
        }
        this.writeKv("channel_state_refresh_retry_at", "0");
      });
    } catch {
      this.writeKv("channel_state_refresh_retry_at", String(Date.now() + LIVE_STATE_REFRESH_MS));
    }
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
      count: wave.ignored, started_at: new Date(wave.started_at).toISOString(), ended_at: new Date(now).toISOString()
    });
  }

  private bumpBasicHistory(type: EventType, actor: EventActor, event: Record<string, unknown>, now: number): void {
    const amount = type === "channel.raid" && Number.isSafeInteger(event.viewers) ? event.viewers as number :
      type === "channel.subscription.gift" && Number.isSafeInteger(event.total) ? event.total as number :
        (type === "channel.cheer" || type === "channel.bits.use") && Number.isSafeInteger(event.bits) ? event.bits as number : 1;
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
    if ((type === "channel.subscribe" || type === "channel.subscription.message") && actor.id) {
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

  private earlierPendingCooldownEvent(eventType: EventType, scopeKey: string):
    { seq: number; received_at: number; plan: string | null } | null {
    const [firstType, secondType] = cooldownOrderingEventTypes(eventType);
    const row = scopeKey === "rule"
      ? this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
        "SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?) ORDER BY seq LIMIT 1",
        firstType, secondType
      ).toArray()[0]
      : scopeKey === "anon"
        ? this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
          "SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?) AND user_id IS NULL ORDER BY seq LIMIT 1",
          firstType, secondType
        ).toArray()[0]
        : this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
          "SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?) AND user_id = ? ORDER BY seq LIMIT 1",
          firstType, secondType, scopeKey
        ).toArray()[0];
    return row ?? null;
  }

  private latestPendingCooldownHoldEvent(eventType: EventType, scopeKey: string):
    { seq: number; received_at: number; plan: string | null } | null {
    const [firstType, secondType] = cooldownOrderingEventTypes(eventType);
    const holdFilter = `(json_extract(plan, '$.sub_family_barrier') = 1 OR
      json_extract(plan, '$.deferred_by_subscribe') = 1)`;
    const row = scopeKey === "rule"
      ? this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
        `SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?)
         AND ${holdFilter} ORDER BY seq DESC LIMIT 1`, firstType, secondType
      ).toArray()[0]
      : scopeKey === "anon"
        ? this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
          `SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?)
           AND user_id IS NULL AND ${holdFilter} ORDER BY seq DESC LIMIT 1`, firstType, secondType
        ).toArray()[0]
        : this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
          `SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?)
           AND user_id = ? AND ${holdFilter} ORDER BY seq DESC LIMIT 1`, firstType, secondType, scopeKey
        ).toArray()[0];
    return row ?? null;
  }

  private pendingDecisionCooldownScopes(decision: Decision, event: ParsedEvent, actor: EventActor,
    now: number): string[] {
    if (decision.kind !== "needs") return [];
    const pendingRuleId = decision.trace.rules.find((entry) => entry.outcome === "pending")?.id;
    if (!pendingRuleId) return [];
    const rules = this.readRules(event.type).filter((rule) => rule.enabled)
      .sort((left, right) => left.position - right.position || left.id - right.id);
    const pendingIndex = rules.findIndex((rule) => rule.id === pendingRuleId);
    if (pendingIndex < 0) return [];
    const snapshot = decision.snapshot;
    const env: EvalEnv = {
      now,
      rulesFor: (type) => type === ruleEventTypeFor(event.type) ? rules : [],
      random: () => 0,
      snapshot: () => snapshot,
      inBlocklist: (userId) => this.isBlocklistedId(userId),
      nameHitsTerms: (candidate) => this.nameHitsBlockTerms(candidate),
      listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
        "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
      ).toArray().length > 0,
      cooldownUntil: () => 0,
      comboWindow: (minutes) => snapshot.combo?.by_minutes?.[String(minutes)],
      remote: () => ({ state: "failed", fields: [] })
    };
    return rules.slice(pendingIndex).filter((rule) => rule.cooldown_s > 0 &&
      matchesLocal(rule.conditions.all, event, snapshot, env)).map((rule) =>
      rule.cooldown_scope === "user" ? actor.id ?? "anon" : "rule");
  }

  private earlierPendingCooldownEventBefore(eventType: EventType, scopeKey: string, seq: number):
    { seq: number; received_at: number; plan: string | null } | null {
    const [firstType, secondType] = cooldownOrderingEventTypes(eventType);
    const row = scopeKey === "rule"
      ? this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
        "SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?) AND seq < ? ORDER BY seq LIMIT 1",
        firstType, secondType, seq
      ).toArray()[0]
      : scopeKey === "anon"
        ? this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
          "SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?) AND user_id IS NULL AND seq < ? ORDER BY seq LIMIT 1",
          firstType, secondType, seq
        ).toArray()[0]
        : this.ctx.storage.sql.exec<{ seq: number; received_at: number; plan: string | null }>(
          "SELECT seq, received_at, plan FROM event WHERE status = 'pending_eval' AND event_type IN (?, ?) AND user_id = ? AND seq < ? ORDER BY seq LIMIT 1",
          firstType, secondType, scopeKey, seq
        ).toArray()[0];
    return row ?? null;
  }

  private subscriptionUpgradeRuleAppliesLocally(event: ParsedEvent, snapshot: CtxSnapshot, now: number,
    fields: readonly string[] = SUB_UPGRADE_CONTEXT_FIELDS): boolean {
    const rules = this.readRules("channel.subscribe");
    const env: EvalEnv = {
      now,
      rulesFor: (type) => type === "alertwerk.sub" ? rules : [],
      random: () => 0,
      snapshot: () => snapshot,
      inBlocklist: (userId) => this.isBlocklistedId(userId),
      nameHitsTerms: (actor) => this.nameHitsBlockTerms(actor),
      listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
        "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
      ).toArray().length > 0,
      cooldownUntil: (ruleId, key) => this.ctx.storage.sql.exec<{ until_ms: number }>(
        "SELECT until_ms FROM cooldown WHERE rule_id = ? AND scope_key = ?", ruleId, key
      ).toArray()[0]?.until_ms ?? 0,
      remote: () => ({ state: "failed", fields: [] })
    };
    return rules.some((rule) => rule.enabled &&
      rule.conditions.all.some((condition) => fields.includes(condition.field)) &&
      matchesLocal(rule.conditions.all, event, snapshot, env));
  }

  private subscriptionNoticeHoldRequired(event: ParsedEvent, stampValue: unknown, snapshot: CtxSnapshot, now: number,
    beforeRuleId?: number): boolean {
    const stamp = isRecord(stampValue) ? stampValue : null;
    if (!stamp) return false;
    const waitsForDurationEvidence = stamp.duration_known !== true &&
      this.subscriptionDurationRuleAppliesLocally(event, snapshot, now, beforeRuleId);
    const waitsForConversionKind = stamp.conversion_kind_pending === true &&
      this.subscriptionUpgradeRuleAppliesLocally(event, snapshot, now, ["ctx.upgrade_kind"]);
    const waitsForUpgradeRule = waitsForDurationEvidence ||
      this.subscriptionUpgradeRuleAppliesLocally(event, snapshot, now);
    return (stamp.notice === "none" || stamp.partial_conversion === true || waitsForConversionKind ||
      waitsForDurationEvidence) && waitsForUpgradeRule;
  }

  private subscriptionDurationRuleAppliesLocally(event: ParsedEvent, snapshot: CtxSnapshot, now: number,
    beforeRuleId?: number): boolean {
    const rules = this.readRules("channel.subscribe");
    const beforeIndex = beforeRuleId === undefined ? rules.length : rules.findIndex((rule) => rule.id === beforeRuleId);
    const env: EvalEnv = {
      now,
      rulesFor: (type) => type === "alertwerk.sub" ? rules : [],
      random: () => 0,
      snapshot: () => snapshot,
      inBlocklist: (userId) => this.isBlocklistedId(userId),
      nameHitsTerms: (actor) => this.nameHitsBlockTerms(actor),
      listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
        "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
      ).toArray().length > 0,
      cooldownUntil: (ruleId, key) => this.ctx.storage.sql.exec<{ until_ms: number }>(
        "SELECT until_ms FROM cooldown WHERE rule_id = ? AND scope_key = ?", ruleId, key
      ).toArray()[0]?.until_ms ?? 0,
      remote: () => ({ state: "failed", fields: [] })
    };
    return rules.some((rule, index) => index < beforeIndex && rule.enabled &&
      rule.conditions.all.some((condition) => condition.field === "ctx.duration_months") &&
      matchesLocal(rule.conditions.all.filter((condition) => condition.field !== "ctx.duration_months"), event, snapshot, env));
  }

  private hasEnabledSubUpgradeRule(): boolean {
    return this.readRules("channel.subscribe").some((rule) => rule.enabled &&
      rule.conditions.all.some((condition) => SUB_UPGRADE_CONTEXT_FIELDS.includes(condition.field as
        typeof SUB_UPGRADE_CONTEXT_FIELDS[number])));
  }

  private hasEnabledSubUpgradePlaceholder(): boolean {
    const containsUpgradePlaceholder = (value: unknown): boolean => {
      if (typeof value === "string") return /\{(?:previous_tier|upgrade_kind)\}/.test(value);
      if (Array.isArray(value)) return value.some(containsUpgradePlaceholder);
      return isRecord(value) && Object.values(value).some(containsUpgradePlaceholder);
    };
    return this.readRules("channel.subscribe").some((rule) => {
      if (!rule.enabled) return false;
      const actions = [...rule.always_actions, ...rule.choices.flatMap((choice) => choice.actions)];
      if (containsUpgradePlaceholder(rule.text_override) || actions.some(containsUpgradePlaceholder)) return true;
      const alertIds = new Set(actions.flatMap((action) => action.type === "alert" ? [action.alert_id]
        : action.type === "topfi" ? [action.fallback_alert_id] : []));
      return [...alertIds].some((id) => {
        const row = this.ctx.storage.sql.exec<{ doc: string }>("SELECT doc FROM alert WHERE id = ?", id).toArray()[0];
        return row !== undefined && containsUpgradePlaceholder(parseJson(row.doc));
      });
    });
  }

  private evaluateEvent(event: ParsedEvent, actor: EventActor, blocked: boolean, now: number,
    options: Record<string, unknown>, snapshotOverride?: CtxSnapshot, allowRemote = false,
    remoteFailures: Set<string> = new Set(), remoteOverrides: Record<string, unknown> = {},
    encounteredRemoteFailures: Set<string> = new Set(), rulesOverride?: Rule[]): Decision {
    const rules = rulesOverride ?? this.readRules(event.type);
    const snapshot = snapshotOverride ?? this.captureContext(event, actor, blocked, now, options.isTest === true, rules);
    const env: EvalEnv = {
      now,
      rulesFor: (type) => type === ruleEventTypeFor(event.type) ? rules : [],
      random: () => Math.random(),
      snapshot: () => snapshot,
      inBlocklist: (userId) => this.isBlocklistedId(userId),
      nameHitsTerms: (candidate) => this.nameHitsBlockTerms(candidate),
      listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
        "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
      ).toArray().length > 0,
      comboWindow: snapshotOverride ? undefined : (minutes) => {
        if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1_440) return undefined;
        const key = String(minutes);
        const existing = snapshot.combo?.by_minutes?.[key];
        if (existing) return existing;
        const cutoff = now - minutes * 60_000;
        let count: { any: number; same_user: number };
        if (event.type === "channel.chat.message") {
          const active = this.chatRecent.filter((entry) => entry.at >= cutoff);
          count = { any: active.length + 1,
            same_user: (actor.id ? active.filter((entry) => entry.userId === actor.id).length : 0) + (actor.id ? 1 : 0) };
        } else {
          const row = this.ctx.storage.sql.exec<{ n: number; same_user: number }>(
            `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END), 0) AS same_user
             FROM recent WHERE event_type = ? AND at_ms >= ?`, actor.id, event.type, cutoff
          ).toArray()[0];
          count = { any: (row?.n ?? 0) + (options.isTest === true ? 1 : 0),
            same_user: (row?.same_user ?? 0) + (options.isTest === true && actor.id ? 1 : 0) };
        }
        snapshot.combo ??= { any: snapshot.event_rate ?? 0, same_user: 0, by_minutes: {} };
        snapshot.combo.by_minutes ??= {};
        snapshot.combo.by_minutes[key] = count;
        return count;
      },
      cooldownUntil: (ruleId, key) => this.ctx.storage.sql.exec<{ until_ms: number }>(
        "SELECT until_ms FROM cooldown WHERE rule_id = ? AND scope_key = ?", ruleId, key
      ).toArray()[0]?.until_ms ?? 0,
      remote: (rule) => this.remoteConditionValues(rule, event, now, options.isTest === true,
        remoteFailures, remoteOverrides, encounteredRemoteFailures, isRecord(options.fields) ? options.fields : {}),
      onRemoteFailure: (fields) => fields.forEach((field) => encounteredRemoteFailures.add(field))
    };
    const decision = evaluate(event, env, {
      allowRemote,
      snapshot,
      ...(typeof options.forceChoice === "number" ? { forceChoice: options.forceChoice } : {}),
      ...(typeof options.forceRuleId === "number" ? { forceRuleId: options.forceRuleId } : {}),
      isTest: options.isTest === true,
      boundTrace: false
    });
    if (event.type === "channel.chat.message" && snapshot.chat_echo_guarded === true &&
        decision.kind === "match" &&
        decision.plan.actions.some((action) => action.type === "chat_reply")) return { kind: "silent", trace: decision.trace };
    return decision;
  }

  private remoteConditionValues(rule: Rule, event: ParsedEvent, now: number, isTest: boolean,
    failedFields: Set<string>, overrides: Record<string, unknown>, encounteredFailures: Set<string> = new Set(),
    fixtureValues: Record<string, unknown> = {}):
    ReturnType<EvalEnv["remote"]> {
    const remoteConditions = rule.conditions.all.filter((condition) =>
      fieldsForEvent(event.type).find((field) => field.field === condition.field)?.source === "remote");
    const values: Record<string, unknown> = {};
    const missing: string[] = [];
    for (const condition of remoteConditions) {
      const field = condition.field;
      if (field !== "ctx.role" && failedFields.has(field)) {
        encounteredFailures.add(field);
        return { state: "failed", fields: [field] };
      }
      if (Object.hasOwn(overrides, field)) {
        values[field] = overrides[field];
        continue;
      }
      if (SUB_UPGRADE_CONTEXT_FIELDS.includes(field as typeof SUB_UPGRADE_CONTEXT_FIELDS[number])) {
        if (event.type !== "channel.subscribe") {
          values[field] = null;
          continue;
        }
        const stamp = isRecord(event.raw.alertwerk_sub) ? event.raw.alertwerk_sub : null;
        const partialConversionNotice = stamp?.partial_conversion === true;
        const conversionKindPending = stamp?.conversion_kind_pending === true && field === "ctx.upgrade_kind";
        if (isTest) {
          values[field] = stamp ? subscriptionUpgradeTestValue(stamp, field)
            : Object.hasOwn(fixtureValues, field) ? fixtureValues[field] : remoteFixtureValue(field);
        } else if (stamp && stamp.notice !== "none" &&
            (!partialConversionNotice || field === "ctx.duration_months") &&
            !conversionKindPending &&
            (field !== "ctx.duration_months" || stamp.duration_known === true)) {
          values[field] = field === "ctx.upgrade" ? stamp.upgrade
            : field === "ctx.upgrade_kind" ? stamp.kind
              : field === "ctx.previous_tier" ? stamp.previous_tier : stamp.duration_months;
        } else {
          missing.push(field);
        }
        continue;
      }
      if (isTest) {
        values[field] = Object.hasOwn(fixtureValues, field) ? fixtureValues[field]
          : field === "ctx.role" && event.type === "channel.chat.message"
            ? getChatBadgeRoles(event.raw) : remoteFixtureValue(field);
        continue;
      }
      if (field === "ctx.account_age_days") {
        if (!event.actor?.id) { values[field] = null; continue; }
        const cached = this.readRemoteUserCache(event.actor.id);
        if (!cached || cached.account_age_fetched_at === null || cached.account_age_fetched_at <= now - ACCOUNT_AGE_CACHE_TTL_MS) {
          missing.push(field);
          continue;
        }
        const createdAt = cached.created_at_twitch === null ? Number.NaN : Date.parse(cached.created_at_twitch);
        values[field] = Number.isFinite(createdAt) ? Math.max(0, Math.floor((now - createdAt) / 86_400_000)) : null;
        continue;
      }
      if (field === "ctx.role") {
        const roles = this.cachedRolesForRule(rule, event, now);
        const unavailableRoles = rule.conditions.all.filter((item) => item.field === "ctx.role" &&
          Array.isArray(item.value)).flatMap((item) => item.value as unknown[])
          .filter((role): role is RoleSource => (role === "follower" || role === "sub" || role === "mod" || role === "vip") &&
            failedFields.has(`ctx.role:${role}`));
        if (roles === null && unavailableRoles.length > 0) {
          encounteredFailures.add(field);
          return { state: "failed", fields: [field] };
        }
        if (roles === null) missing.push(field);
        else values[field] = roles;
        continue;
      }
      if (field === "ctx.category_id" || field === "ctx.category_name") {
        const category = this.readCachedCategory(now);
        if (!category.fresh) missing.push(field);
        else values[field] = field === "ctx.category_id" ? category.value?.id ?? null : category.value?.name ?? null;
        continue;
      }
      if (field === "ctx.same_game") {
        missing.push(field);
        continue;
      }
      missing.push(field);
    }
    return missing.length > 0
      ? { state: "missing", fields: [...new Set(missing)], values }
      : { state: "ok", values };
  }

  private readRemoteUserCache(userId: string): {
    created_at_twitch: string | null; account_age_fetched_at: number | null; roles: string | null; fetched_at: number
  } | null {
    return this.ctx.storage.sql.exec<{
      created_at_twitch: string | null; account_age_fetched_at: number | null; roles: string | null; fetched_at: number
    }>("SELECT created_at_twitch, account_age_fetched_at, roles, fetched_at FROM user_cache WHERE user_id = ?", userId)
      .toArray()[0] ?? null;
  }

  private readCachedCategory(now: number): {
    fresh: boolean; value: { id: string | null; name: string | null } | null
  } {
    const state = parseJson(this.readKv("channel_state"));
    if (!isRecord(state) || !Number.isSafeInteger(state.category_fetched_at) ||
        (state.category_fetched_at as number) <= now - CATEGORY_CACHE_TTL_MS) return { fresh: false, value: null };
    const category = isRecord(state.category) ? state.category : null;
    return { fresh: true, value: category ? {
      id: typeof category.id === "string" ? category.id : null,
      name: typeof category.name === "string" ? category.name : null
    } : null };
  }

  private cachedRolesForRule(rule: Rule, event: ParsedEvent, now: number): string[] | null {
    const userId = event.actor?.id;
    const cached = userId ? this.readRemoteUserCache(userId) : null;
    const stored = parseJson(cached?.roles ?? null);
    const rolesRecord = isRecord(stored) ? stored : {};
    const known = new Set<string>();
    const covered = new Set<string>();
    if (event.type === "channel.chat.message") {
      for (const role of getChatBadgeRoles(event.raw)) { known.add(role); covered.add(role); }
      for (const role of ["vip", "mod", "sub"]) covered.add(role);
    }
    if (event.type === "channel.subscribe" || event.type === "channel.subscription.message") {
      known.add("sub");
      covered.add("sub");
    }
    if (!userId && event.type !== "channel.chat.message") return [...known];
    for (const role of ["vip", "mod", "sub", "follower"] as const) {
      if (event.type === "channel.chat.message" && role !== "follower") continue;
      const fetchedAt = Number.isSafeInteger(rolesRecord[`${role}_at`])
        ? rolesRecord[`${role}_at`] as number
        : rolesRecord.at;
      if (Number.isSafeInteger(fetchedAt) && (fetchedAt as number) > now - ROLE_CACHE_TTL_MS) {
        covered.add(role);
        if (rolesRecord[role] === true) known.add(role);
      }
    }
    for (const condition of rule.conditions.all.filter((item) => item.field === "ctx.role")) {
      if (!Array.isArray(condition.value)) return null;
      const expected = condition.value.filter((role): role is string => typeof role === "string");
      const overlap = expected.some((role) => known.has(role));
      const decisive = condition.op === "in" && overlap || condition.op === "nin" && overlap ||
        expected.every((role) => covered.has(role));
      if (!decisive) return null;
    }
    return [...known];
  }

  private captureContext(event: ParsedEvent, actor: EventActor, blocked: boolean, now: number, isTest: boolean,
    rules: Rule[], includeDisabled = false): CtxSnapshot {
    const conditionFields = new Set(rules.filter((rule) => includeDisabled || rule.enabled)
      .flatMap((rule) => rule.conditions.all.map((condition) => condition.field)));
    const needs = (field: string): boolean => conditionFields.has(field);
    const snapshot: CtxSnapshot = { blocked,
      ...(event.type === "channel.chat.message" && actor.id === this.readKv("channel_id") && this.lastChatReplyAt > 0 &&
        now - this.lastChatReplyAt < 3_000 ? { chat_echo_guarded: true } : {}) };

    if (needs("ctx.local_time")) {
      const config = parseJson(this.readKv("config"));
      const timezone = isRecord(config) && typeof config.timezone === "string" ? config.timezone : "Europe/Berlin";
      let parts: Intl.DateTimeFormatPart[];
      try {
        parts = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
        }).formatToParts(new Date(now));
      } catch {
        parts = new Intl.DateTimeFormat("en-GB", {
          timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
        }).formatToParts(new Date(now));
      }
      const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "00";
      const day = ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 } as Record<string, number>)[part("weekday")] ?? 1;
      snapshot.local_time = { time: `${part("hour")}:${part("minute")}`, day };
    }
    if (needs("ctx.is_live")) {
      const state = parseJson(this.readKv("channel_state"));
      snapshot.is_live = isRecord(state) && state.live === true;
    }
    if (needs("ctx.first_sub") && actor.id &&
        (event.type === "channel.subscribe" || event.type === "channel.subscription.message")) {
      snapshot.first_sub = this.ctx.storage.sql.exec<{ user_id: string }>(
        "SELECT user_id FROM sub_seen WHERE user_id = ?", actor.id
      ).toArray().length === 0;
    }
    if (needs("ctx.raid_count") && actor.id) {
      snapshot.raid_count = this.ctx.storage.sql.exec<{ raids: number }>(
        "SELECT raids FROM raider WHERE user_id = ?", actor.id
      ).toArray()[0]?.raids ?? 0;
    }
    if (needs("ctx.session_count") || needs("ctx.session_amount")) {
      const currentSession = this.ctx.storage.sql.exec<{ id: number }>(
        "SELECT id FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
      ).toArray()[0]?.id ?? 0;
      const stat = this.ctx.storage.sql.exec<{ n: number; amount: number }>(
        "SELECT n, amount FROM stat WHERE session_id = ? AND event_type = ?", currentSession, event.type
      ).toArray()[0] ?? { n: 0, amount: 0 };
      const silentChatCount = event.type === "channel.chat.message" && this.chatSilentSessionId === currentSession
        ? this.chatSilentCount : 0;
      if (needs("ctx.session_count")) snapshot.session_count = stat.n + silentChatCount + 1;
      if (needs("ctx.session_amount")) {
        const eventAmount = contextAmount(event.type, event.raw);
        if (eventAmount !== null) snapshot.session_amount = stat.amount + eventAmount;
      }
    }
    if (needs("ctx.event_rate")) {
      if (event.type === "channel.chat.message") {
        snapshot.event_rate = this.chatRecent.filter((entry) => entry.at >= now - 60_000).length + 1;
      } else {
        const recent = this.ctx.storage.sql.exec<{ n: number }>(
          "SELECT COUNT(*) AS n FROM recent WHERE event_type = ? AND at_ms >= ?", event.type, now - 60_000
        ).toArray()[0]?.n ?? 0;
        snapshot.event_rate = recent + (isTest ? 1 : 0);
      }
    }
    if (needs("ctx.combo")) {
      const active = event.type === "channel.chat.message"
        ? this.chatRecent.filter((entry) => entry.at >= now - 60_000)
        : null;
      const recent = active ? { any: active.length, same_user: actor.id
        ? active.filter((entry) => entry.userId === actor.id).length : 0 } : { any: 0, same_user: 0 };
      snapshot.combo = {
        any: recent.any + 1,
        same_user: recent.same_user + (actor.id ? 1 : 0),
        by_minutes: {}
      };
      const comboWindows = [...new Set(rules.flatMap((rule) => rule.enabled || includeDisabled ? rule.conditions.all : [])
        .flatMap((item) => item.field === "ctx.combo" && item.op === "gte" && isRecord(item.value) &&
          Number.isSafeInteger(item.value.minutes) && (item.value.minutes as number) >= 1 &&
          (item.value.minutes as number) <= 1_440 ? [item.value.minutes as number] : []))];
      for (const minutes of comboWindows) {
        this.comboWindowReadCount += 1;
        const cutoff = now - minutes * 60_000;
        if (event.type === "channel.chat.message") {
          const active = this.chatRecent.filter((entry) => entry.at >= cutoff);
          snapshot.combo.by_minutes![String(minutes)] = { any: active.length + 1,
            same_user: (actor.id ? active.filter((entry) => entry.userId === actor.id).length : 0) +
              (actor.id ? 1 : 0) };
        } else {
          const counts = this.ctx.storage.sql.exec<{ n: number; same_user: number }>(
            `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END), 0) AS same_user
             FROM recent WHERE event_type = ? AND at_ms >= ?`, actor.id, event.type, cutoff
          ).toArray()[0] ?? { n: 0, same_user: 0 };
          snapshot.combo.by_minutes![String(minutes)] = { any: counts.n + (isTest ? 1 : 0),
            same_user: counts.same_user + (isTest && actor.id ? 1 : 0) };
        }
      }
    }
    return snapshot;
  }

  private isBlocklistedId(userId: string | null): boolean {
    if (!userId) return false;
    return this.ctx.storage.sql.exec<{ user_id: string }>(
      `SELECT lm.user_id FROM list_member lm JOIN user_list ul ON ul.id = lm.list_id
       WHERE ul.name = 'blocklist' AND lm.user_id = ? LIMIT 1`, userId
    ).toArray().length > 0;
  }

  private nameHitsBlockTerms(actor: EventActor): boolean {
    const terms = parseJson(this.readKv("block_terms"));
    if (!Array.isArray(terms)) return false;
    const names = [actor.login, actor.name].filter((value): value is string => typeof value === "string");
    const blockTerms = terms.filter((term): term is string => typeof term === "string");
    return names.some((name) => matchesBlockTerms(name, blockTerms));
  }

  private enforceQueueLimit(incomingSeq: number, priority: number, now: number): void {
    const config = parseJson(this.readKv("config"));
    const queueMax = isRecord(config) && numberInRange(config.queue_max, 1, 100) ? Math.floor(config.queue_max) : 20;
    const count = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM event WHERE status = 'queued'"
    ).one().n;
    if (count <= queueMax) return;
    const candidate = this.ctx.storage.sql.exec<{ seq: number }>(
      `SELECT seq FROM event WHERE status = 'queued' AND priority = 0
       ORDER BY CASE WHEN json_extract(plan, '$.replay_of') IS NOT NULL THEN 0 ELSE 1 END, seq ASC LIMIT 1`
    ).toArray()[0];
    const victim = candidate?.seq === incomingSeq ? undefined : candidate?.seq;
    if (victim === undefined) {
      this.expireQueueEvent(incomingSeq, now);
      return;
    }
    const victimMessage = this.ctx.storage.sql.exec<{ message_id: string }>(
      "SELECT message_id FROM event WHERE seq = ?", victim
    ).toArray()[0]?.message_id;
    this.expireQueueEvent(victim, now);
    if (victimMessage) this.ctx.storage.sql.exec("DELETE FROM sub_merge WHERE message_id = ?", victimMessage);
  }

  private expireQueueEvent(seq: number, now: number, reason = "queue_full"): void {
    const storedRender = this.ctx.storage.sql.exec<{ render: string | null }>(
      "SELECT render FROM event WHERE seq = ?", seq
    ).toArray()[0]?.render;
    const current = parseJson(storedRender ?? null);
    const render = isRecord(current) ? { ...current } : {};
    const fx = Array.isArray(render.fx) ? render.fx : [];
    render.fx = [...fx, { type: "system", reason }];
    render.reason = reason;
    render.at = now;
    this.ctx.storage.sql.exec("UPDATE event SET status = 'expired', render = ? WHERE seq = ?",
      JSON.stringify(render), seq);
  }

  private getWebSockets(role: SocketAttachment["role"]): WebSocket[] {
    return this.ctx.getWebSockets(role);
  }

  private getOwner(role: SocketAttachment["role"], syncOverlayOwner = true): WebSocket | null {
    const sockets = this.getWebSockets(role).filter((socket) => {
      const attachment = readAttachment(socket);
      if (socket.readyState !== WebSocket.OPEN || attachment.role !== role || attachment.helloAt <= 0) return false;
      try {
        const timestamp = this.autoResponseTimestampsForTest.has(attachment.helloAt)
          ? this.autoResponseTimestampsForTest.get(attachment.helloAt) ?? null
          : this.ctx.getWebSocketAutoResponseTimestamp(socket);
        return socketAutoResponseIsFresh(timestamp, Date.now(), attachment.helloAt);
      } catch { return true; }
    });
    sockets.sort((a, b) => readAttachment(b).helloAt - readAttachment(a).helloAt);
    const owner = sockets[0] ?? null;
    if (role === "overlay" && owner !== this.observedOverlayOwner) {
      this.observedOverlayOwner = owner;
      if (owner && syncOverlayOwner) {
        this.sendTopfiState(owner);
        this.trackBackgroundWork(this.sendTopfiConfig(owner));
      }
    }
    return owner;
  }

  private isOwner(socket: WebSocket, role: SocketAttachment["role"], syncOverlayOwner = true): boolean {
    return this.getOwner(role, syncOverlayOwner) === socket;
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
  return createStandardAlertDocument();
}

function raidDocument(): AlertDocument {
  return createRaidAlertDocument();
}

function followWaveDocument(): AlertDocument {
  const doc = structuredClone(STARTER_COMPOSITIONS[1]!.doc);
  for (const layer of doc.layers) {
    if (layer.type !== "text") continue;
    if (layer.id === "title") layer.text = "FOLLOW-WELLE";
    if (layer.id === "name") { layer.name = "Neue Follower"; layer.text = "{count} neue Follower"; }
    if (layer.id === "event") layer.text = "heißen wir willkommen";
  }
  const avatar = doc.layers.find((layer) => layer.id === "avatar");
  if (avatar?.type === "avatar") {
    avatar.shape = "circle";
    avatar.x = 42; avatar.y = 22; avatar.w = 16; avatar.h = 16 * 1920 / 1080;
  }
  const title = doc.layers.find((layer) => layer.id === "title");
  if (title?.type === "text" && avatar?.type === "avatar") title.y = avatar.y + avatar.h + 4;
  doc.layers = doc.layers.filter((layer) => layer.id !== "months");
  return doc;
}

function readAttachment(socket: WebSocket): SocketAttachment {
  const value = socket.deserializeAttachment() as Partial<SocketAttachment> | null;
  return {
    role: isSocketRole(value?.role) ? value.role : "overlay",
    helloAt: Number.isSafeInteger(value?.helloAt) ? value!.helloAt! : 0,
    ownerGen: Number.isSafeInteger(value?.ownerGen) ? value!.ownerGen! : 0,
    counter: typeof value?.counter === "string" && isCounterName(value.counter) ? value.counter : null
  };
}

function requiresFx(action: Record<string, unknown>): boolean {
  return action.type === "chat_reply" || action.type === "webhook" || action.type === "obs_scene" ||
    action.type === "counter" || action.type === "ignore" && typeof action.count_as === "string";
}

function pickFxFields(value: Record<string, unknown>): Record<string, string | number> {
  const output: Record<string, string | number> = {};
  for (const key of ["error", "drop_reason", "host", "status", "reason"] as const) {
    if (typeof value[key] === "string" || typeof value[key] === "number") output[key] = value[key] as string | number;
  }
  return output;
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
  return parseEventActor(type, event) ?? { id: null, login: null, name: null };
}

function safeAvatarUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "static-cdn.jtvnw.net" ? url.toString() : null;
  } catch { return null; }
}

function categoryFromHelix(value: unknown): { id: string | null; name: string | null } | null {
  if (!isRecord(value)) return null;
  return {
    id: typeof value.game_id === "string" && value.game_id ? value.game_id : null,
    name: typeof value.game_name === "string" && value.game_name ? value.game_name.slice(0, 100) : null
  };
}

function asRecords(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function waitWithSignal(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = (): void => {
      if (timer !== null) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const abort = (): void => {
      cleanup();
      reject(signal?.reason instanceof Error ? signal.reason : new Error("request_aborted"));
    };
    if (signal?.aborted) { abort(); return; }
    timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

async function readLimitedResponseText(response: Response, maxBytes: number): Promise<string | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return null;
  const announced = response.headers.get("content-length");
  if (announced && /^\d+$/u.test(announced) && Number(announced) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

function remoteFixtureValue(field: string): unknown {
  if (field === "ctx.upgrade") return true;
  if (field === "ctx.upgrade_kind") return "tier";
  if (field === "ctx.previous_tier") return "1000";
  if (field === "ctx.duration_months") return 1;
  if (field === "ctx.account_age_days") return 30;
  if (field === "ctx.role") return ["vip", "mod", "sub", "follower"];
  if (field === "ctx.category_id") return "fixture-category";
  if (field === "ctx.category_name") return "Fixture category";
  if (field === "ctx.same_game") return true;
  return null;
}

function subscriptionUpgradeTestStamp(fields: Record<string, unknown>): SubUpgradeInfo {
  const kindValue = fields["ctx.upgrade_kind"];
  let kind: SubUpgradeInfo["kind"] = kindValue === "tier" || kindValue === "prime" || kindValue === "gift" ||
      kindValue === "none" ? kindValue : "tier";
  const explicitUpgrade = typeof fields["ctx.upgrade"] === "boolean" ? fields["ctx.upgrade"] : null;
  const upgrade = explicitUpgrade ?? kind !== "none";
  if (!upgrade) kind = "none";
  else if (kind === "none") kind = "tier";
  const previousTier = upgrade
    ? Object.hasOwn(fields, "ctx.previous_tier")
      ? isSubscriptionTier(fields["ctx.previous_tier"]) ? fields["ctx.previous_tier"] : null
      : "1000"
    : null;
  const durationValue = fields["ctx.duration_months"];
  const durationMonths = Number.isSafeInteger(durationValue) && (durationValue as number) > 0
    ? durationValue as number : 1;
  return { v: 1, upgrade, kind, previous_tier: previousTier, duration_months: durationMonths,
    known: true, notice: "matched" };
}

function subscriptionUpgradeTestValue(stamp: Record<string, unknown>, field: string): unknown {
  if (field === "ctx.upgrade") return stamp.upgrade;
  if (field === "ctx.upgrade_kind") return stamp.kind;
  if (field === "ctx.previous_tier") return stamp.previous_tier;
  if (field === "ctx.duration_months") return stamp.duration_months;
  return null;
}

function isValidTopfiRelay(value: unknown): boolean {
  if (!isRecord(value) || value.t !== "topfi_msg" || typeof value.type !== "string" ||
      !["ready", "offline", "accepted", "speaking", "done", "discarded"].includes(value.type)) {
    return false;
  }
  if (value.event_id !== undefined && (typeof value.event_id !== "string" || value.event_id.length > 128)) return false;
  if (value.job_id !== undefined && !isValidTopfiJobId(value.job_id)) return false;
  if (value.duration_ms !== undefined && (!Number.isSafeInteger(value.duration_ms) || (value.duration_ms as number) < 0)) return false;
  if (value.latest_end_at !== undefined && (typeof value.latest_end_at !== "string" || !Number.isFinite(Date.parse(value.latest_end_at)))) return false;
  if (value.reason !== undefined && typeof value.reason !== "string") return false;
  return value.type !== "discarded" || typeof value.sent_to_widget === "boolean";
}

function isAllowedSocketMessage(role: SocketAttachment["role"], value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.t === "hello") return isValidHello(role, value);
  if (role === "overlay") {
    if (value.t === "topfi_msg") return isValidTopfiRelay(value);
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
  return true;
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

function isSubscriptionTier(value: unknown): value is SubscriptionTier {
  return value === "1000" || value === "2000" || value === "3000";
}

function subscriptionNoticeMatchesTier(notice: Pick<SubscriptionNotice, "kind" | "tier">,
  tier: unknown): boolean {
  return isSubscriptionTier(tier) && (notice.tier === tier || notice.tier === null && notice.kind === "gift");
}

function subscriptionNoticeTierKey(tier: SubscriptionTier | null, kind: SubscriptionNotice["kind"]): string {
  return tier ?? (kind === "gift" ? "gift" : "unknown");
}

function subscriptionNoticeDeadline(plan: Record<string, unknown>): number | null {
  if (Number.isSafeInteger(plan.notice_deadline_at)) return plan.notice_deadline_at as number;
  if (Number.isSafeInteger(plan.cooldown_blocked_seq)) return null;
  return Number.isSafeInteger(plan.hold_until) ? plan.hold_until as number : null;
}

function parseJson(value: string | null): unknown | null {
  if (value === null) return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

function reboundStoredDecisionTrace(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.rules)) return value;
  return boundDecisionTrace(value as unknown as DecisionTrace);
}

function parseEventFilterNumber(value: string | null): number | null {
  if (value === null || !/^(?:0|[1-9][0-9]*)$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function isEventStatus(value: string): value is EventStatus {
  return ["pending_eval", "queued", "playing", "done", "failed", "expired", "ignored", "cooldown",
    "delegating", "delegated"].includes(value);
}

function eventLogSummary(type: EventType, version: string, payload: string): string {
  const raw = parseJson(payload);
  const parsed = parsePersistedEvent(type, version, raw);
  if (!parsed.ok) return "Ungültiges Ereignis";
  const placeholders = parsed.event.placeholders;
  const amount = typeof placeholders.amount === "number" || typeof placeholders.amount === "string"
    ? String(placeholders.amount) : "";
  if (type === "channel.raid") return `${String(placeholders.viewers ?? 0)} Zuschauer`;
  if (type === "channel.cheer" || type === "channel.bits.use") return amount ? `${amount} Bits` : "Bits";
  if (type === "channel.subscription.gift") return amount ? `${amount} Abos` : "Verschenkte Abos";
  if (type === "channel.subscription.message") return `${String(placeholders.months ?? "")} Monate`;
  if (type === "channel.channel_points_custom_reward_redemption.add") return `${String(placeholders.cost ?? "")} Punkte`;
  if (type.startsWith("channel.hype_train.")) return `Level ${String(placeholders.level ?? "")}`;
  if (type === "channel.chat.message") return "Chatnachricht";
  return placeholders.event?.toString() || type;
}

function maskEventPayload(value: unknown, type: EventType, blocked: boolean): unknown {
  if (!blocked || !isRecord(value)) return value;
  const masked = structuredClone(value);
  if (type === "channel.cheer" && typeof masked.message === "string") masked.message = "[maskiert]";
  if (type === "channel.channel_points_custom_reward_redemption.add" && typeof masked.user_input === "string") {
    masked.user_input = "[maskiert]";
  }
  if (["channel.chat.message", "channel.subscription.message", "channel.bits.use"].includes(type)) {
    if (typeof masked.message === "string") masked.message = "[maskiert]";
    else if (isRecord(masked.message)) {
      if (typeof masked.message.text === "string") masked.message.text = "[maskiert]";
      if (Array.isArray(masked.message.fragments)) {
        masked.message.fragments = masked.message.fragments.map((fragment) => isRecord(fragment) &&
          typeof fragment.text === "string" ? { ...fragment, text: "[maskiert]" } : fragment);
      }
    }
  }
  return masked;
}

function maskDecisionTrace(value: Record<string, unknown>): void {
  if (!Array.isArray(value.rules)) return;
  for (const rule of value.rules.filter(isRecord)) {
    if (!Array.isArray(rule.conditions)) continue;
    for (const condition of rule.conditions.filter(isRecord)) {
      const field = typeof condition.field === "string" ? condition.field : "";
      if (field === "ctx.message" || field === "ctx.command" || field === "ctx.command_args" ||
          field === "twitch.message" || field.startsWith("twitch.message.") || field === "twitch.user_input") {
        condition.actual = "[maskiert]";
      }
    }
  }
}

function sanitizeSceneUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeSceneUrls);
  if (!isRecord(value)) {
    if (typeof value !== "string" || !value.startsWith("/media/")) return value;
    const url = new URL(value, "https://alertwerk.invalid");
    url.searchParams.delete("t");
    return `${url.pathname}${url.search}${url.hash}`;
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeSceneUrls(item)]));
}

function refreshMediaUrl(value: unknown, token: string | null): unknown {
  if (typeof value !== "string" || !value.startsWith("/media/")) return value;
  if (!token) throw new Error("replay_media_token_unavailable");
  const url = new URL(value, "https://alertwerk.invalid");
  url.searchParams.set("t", token);
  return `${url.pathname}${url.search}${url.hash}`;
}

function refreshSceneMediaCredentials(value: unknown, token: string | null): unknown {
  if (!isRecord(value)) return value;
  const scene = structuredClone(value);
  if (isRecord(scene.sound)) scene.sound.url = refreshMediaUrl(scene.sound.url, token);
  if (isRecord(scene.tts)) scene.tts.url = refreshMediaUrl(scene.tts.url, token);
  if (Array.isArray(scene.layers)) {
    scene.layers = scene.layers.map((layer) => {
      if (!isRecord(layer) || !isRecord(layer.media)) return layer;
      return { ...layer, media: { ...layer.media, url: refreshMediaUrl(layer.media.url, token) } };
    });
  }
  return scene;
}

function eventHistoryState(status: unknown, phase: unknown): string {
  if (typeof status !== "string") return "unknown";
  if (phase === "sent") return "sent";
  return typeof phase === "string" ? `${status}/${phase}` : status;
}

function mergeFixtureFields(base: Record<string, unknown>, fields: Record<string, unknown>): Record<string, unknown> {
  const merged = structuredClone(base);
  for (const [rawPath, value] of Object.entries(fields)) {
    const path = rawPath.startsWith("twitch.") ? rawPath.slice("twitch.".length) : rawPath;
    const segments = path.split(".");
    if (segments.some((segment) => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(segment) ||
        ["__proto__", "prototype", "constructor"].includes(segment))) continue;
    let target: Record<string, unknown> = merged;
    for (const segment of segments.slice(0, -1)) {
      if (!isRecord(target[segment])) target[segment] = {};
      target = target[segment] as Record<string, unknown>;
    }
    target[segments.at(-1)!] = value;
  }
  return merged;
}

function validGeneration(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
}

function readGeneration(value: string | null): number {
  const generation = Number(value);
  return Number.isSafeInteger(generation) && generation >= 0 ? generation : 0;
}

function linkRoleName(role: LinkRole): keyof LinkGenerations {
  return role === "o" ? "overlay" : "goal";
}

function linkRoleCode(role: SocketAttachment["role"]): LinkRole {
  return role === "overlay" ? "o" : "g";
}

function isTwitchId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{1,25}$/u.test(value);
}

function isLogin(value: string): boolean { return /^[a-z0-9_]{1,25}$/iu.test(value); }
function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 31 || code === 127;
  });
}
function isDisplayName(value: string): boolean { return value.trim().length > 0 && value.length <= 50; }
function isListName(value: string): boolean { return /^[\p{L}\p{N}_ -]{1,40}$/u.test(value); }

function noStoreHeaders(): HeadersInit { return { "Cache-Control": "no-store" }; }

function apiJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: noStoreHeaders() });
}

function apiError(error: string, status: number, extra: Record<string, unknown> = {}): Response {
  return apiJson({ error, ...extra }, status);
}

function apiValidation(fields: Array<{ field: string; code: string }>): Response {
  return apiJson({ error: "validation_failed", fields }, 400);
}

function checkRevision(expected: unknown, current: number): Response | null {
  if (!Number.isSafeInteger(expected) || (expected as number) < 0) return apiError("invalid_expected_revision", 400);
  return expected === current ? null : apiError("revision_conflict", 409, { revision: current });
}

function validateAlertName(value: unknown): { field: string; code: string } | null {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 80
    ? null : { field: "name", code: "text" };
}

async function readApiJson(request: Request, maxBytes: number): Promise<
  { ok: true; value: Record<string, unknown> } | { ok: false; status: number; error: string }
> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && (!/^\d+$/u.test(contentLength) || Number(contentLength) > maxBytes)) {
    return { ok: false, status: 413, error: "body_too_large" };
  }
  if (!request.body) return { ok: false, status: 400, error: "invalid_json" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let value: unknown;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) {
        try { await reader.cancel(); } catch { /* Keep the size rejection. */ }
        return { ok: false, status: 413, error: "body_too_large" };
      }
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    try { await reader.cancel(); } catch { /* Body may already be closed. */ }
    return { ok: false, status: 400, error: "invalid_json" };
  } finally { reader.releaseLock(); }
  return isRecord(value) ? { ok: true, value } : { ok: false, status: 400, error: "object_required" };
}

interface HelixUserRecord { id: string; login: string; display_name: string }

function isHelixUserRecord(value: unknown): value is HelixUserRecord {
  return isRecord(value) && isTwitchId(value.id) && typeof value.login === "string" && isLogin(value.login) &&
    typeof value.display_name === "string" && isDisplayName(value.display_name);
}

function numberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function contextAmount(type: EventType, event: Record<string, unknown>): number | null {
  if (type === "channel.raid" && Number.isSafeInteger(event.viewers)) return event.viewers as number;
  if (type === "channel.subscription.gift" && Number.isSafeInteger(event.total)) return event.total as number;
  if ((type === "channel.cheer" || type === "channel.bits.use") && Number.isSafeInteger(event.bits)) return event.bits as number;
  return null;
}

function hasRuleAction(value: unknown): boolean {
  return Array.isArray(value) && value.some((action) => isRecord(action) && (
    action.type === "alert" || action.type === "topfi" || action.type === "chat_reply" ||
    action.type === "webhook" || action.type === "obs_scene" || action.type === "counter" ||
    action.type === "ignore" && typeof action.count_as === "string"
  ));
}

function hasRuleChoice(value: unknown): boolean {
  return Array.isArray(value) && value.some((choice) => isRecord(choice) &&
    Number.isInteger(choice.weight_pct) && (choice.weight_pct as number) > 0 && hasRuleAction(choice.actions));
}

function selectableChoiceActions(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((choice) => isRecord(choice) && Number.isInteger(choice.weight_pct) &&
    (choice.weight_pct as number) > 0 && Array.isArray(choice.actions) ? choice.actions : []);
}

export function parseAllowedHttpsOrigin(candidate: unknown, allowedOrigins: string | undefined): string | null {
  if (typeof candidate !== "string" || !allowedOrigins) return null;
  const origin = normalizeHttpsOrigin(candidate);
  if (!origin) return null;
  const allowed = allowedOrigins.split(",").map((value) => normalizeHttpsOrigin(value.trim())).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

function parseAllowedHttpsUrl(candidate: unknown, allowedOrigins: string | undefined): { href: string; origin: string } | null {
  if (typeof candidate !== "string" || candidate.length < 1 || candidate.length > 2_048) return null;
  let url: URL;
  try { url = new URL(candidate); } catch { return null; }
  if (url.href.length > 2_048) return null;
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const origin = parseAllowedHttpsOrigin(url.origin, allowedOrigins);
  return origin ? { href: url.href, origin } : null;
}

function parseAllowedHttpsApiUrl(candidate: unknown, allowedOrigins: string | undefined): string | null {
  if (typeof candidate !== "string" || candidate.length < 1 || candidate.length > 2_048) return null;
  let url: URL;
  try { url = new URL(candidate); } catch { return null; }
  if (url.href.length > 2_048) return null;
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !parseAllowedHttpsOrigin(url.origin, allowedOrigins)) return null;
  return url.href;
}

function topfiApiEndpoint(apiUrl: string, endpoint: "events" | "status"): URL {
  const base = new URL(apiUrl);
  const path = base.pathname === "/" ? "/api/v1/" : `${base.pathname.replace(/\/+$/u, "")}/`;
  return new URL(endpoint, `${base.origin}${path}`);
}

function normalizeTopfiSecretInput(value: unknown, allowedOrigins: string | undefined):
{ ok: true; secret: TopfiSecret } | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: "invalid_topfi_secret" };
  if (typeof value.overlay_url === "string" || typeof value.api_url === "string" || typeof value.api_key === "string") {
    const overlay = parseAllowedHttpsUrl(value.overlay_url, allowedOrigins);
    const apiUrl = parseAllowedHttpsApiUrl(value.api_url, allowedOrigins);
    if (!overlay || !apiUrl) return { ok: false, error: "topfi_origin_not_allowed" };
    if (typeof value.api_key !== "string" || value.api_key.length < 1 || value.api_key.length > 2_048) {
      return { ok: false, error: "invalid_topfi_secret" };
    }
    return { ok: true, secret: { overlayUrl: overlay.href, apiUrl, apiKey: value.api_key } };
  }
  const apiUrl = parseAllowedHttpsOrigin(value.origin, allowedOrigins);
  if (!apiUrl) return { ok: false, error: "topfi_origin_not_allowed" };
  if (typeof value.apiKey !== "string" || value.apiKey.length < 1 || value.apiKey.length > 2_048 ||
      typeof value.widgetKey !== "string" || value.widgetKey.length < 1 || value.widgetKey.length > 2_048) {
    return { ok: false, error: "invalid_topfi_secret" };
  }
  const key = new URLSearchParams({ key: value.widgetKey }).toString().replace(/\+/gu, "%20");
  const overlayUrl = `${apiUrl}/widget#${key}`;
  if (overlayUrl.length > 2_048) return { ok: false, error: "invalid_topfi_secret" };
  return { ok: true, secret: { overlayUrl, apiUrl, apiKey: value.apiKey } };
}

export async function decryptTopfiSecret(keyBytes: Uint8Array, envelope: AesGcmEnvelope, channelId: string,
  allowedOrigins: string | undefined): Promise<TopfiSecret | null> {
  try {
    const value: unknown = JSON.parse(await decryptAesGcm(keyBytes, envelope, `${channelId}|topfi_secret`));
    if (!isRecord(value)) return null;
    if (typeof value.overlay_url === "string" && typeof value.api_url === "string" &&
        typeof value.api_key === "string") {
      const overlay = parseAllowedHttpsUrl(value.overlay_url, allowedOrigins);
      const apiUrl = parseAllowedHttpsApiUrl(value.api_url, allowedOrigins);
      return overlay && apiUrl && value.api_key.length > 0 && value.api_key.length <= 2_048
        ? { overlayUrl: overlay.href, apiUrl, apiKey: value.api_key } : null;
    }
    const origin = parseAllowedHttpsOrigin(value.origin, allowedOrigins);
    const apiKey = typeof value.api_key === "string" ? value.api_key : value.apiKey;
    const widgetKey = typeof value.widget_key === "string" ? value.widget_key : value.widgetKey;
    if (!origin || typeof apiKey !== "string" || apiKey.length < 1 || apiKey.length > 2_048 ||
        typeof widgetKey !== "string" || widgetKey.length < 1 || widgetKey.length > 2_048) return null;
    const key = new URLSearchParams({ key: widgetKey }).toString().replace(/\+/gu, "%20");
    return { overlayUrl: `${origin}/widget#${key}`, apiUrl: origin, apiKey };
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

function normalizeTopfiStatusReason(reason: unknown): TopfiStatusReason | null {
  return reason === "busy" || reason === "no_widget" || reason === "budget_exhausted" ||
    reason === "unavailable" ? reason : null;
}

function safeTopfiReason(reason: unknown): string {
  return normalizeTopfiReason(reason);
}

function isTopfiStageFree(status: Pick<TopfiStatus, "busy" | "currentJob">, occupyingJobId: string | null,
  deadlineAt: number | null, now: number): boolean {
  return !status.busy || occupyingJobId !== null && status.currentJob?.id === occupyingJobId &&
    deadlineAt !== null && now >= deadlineAt;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRulePlaybackAction(value: unknown): boolean {
  return isRecord(value) && (value.type === "alert" || value.type === "topfi");
}

function isPendingChatCreateIntent(value: unknown): value is PendingChatCreateIntent {
  return isRecord(value) && value.type === "channel.chat.message" && typeof value.version === "string" &&
    isRecord(value.condition) && Object.values(value.condition).every((field) => typeof field === "string") &&
    typeof value.callback === "string" && Array.isArray(value.baselineIds) &&
    value.baselineIds.every((id) => typeof id === "string") &&
    typeof value.secretVersion === "string" && /^[0-9a-f]{64}$/u.test(value.secretVersion) &&
    Number.isSafeInteger(value.generation);
}

function pendingChatCreateIntentMatches(current: PendingChatCreateIntent, expected: EventSubCreateIntent): boolean {
  const expectedFields = Object.keys(expected.condition);
  return current.type === expected.type && current.version === expected.version &&
    current.callback === expected.callback && current.secretVersion === expected.secretVersion &&
    current.baselineIds.length === expected.baselineIds.length &&
    current.baselineIds.every((id, index) => id === expected.baselineIds[index]) &&
    expectedFields.length === Object.keys(current.condition).length &&
    expectedFields.every((field) => current.condition[field] === expected.condition[field]);
}
