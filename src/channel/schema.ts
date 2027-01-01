/** Version the migrations of this state lead to. */
export const SCHEMA_VERSION = 22;
/**
 * Highest stored version this state starts on without migrating. Tolerated is exactly what 23 adds: two tables that this
 * state does not read (`subathon_run`, `subathon_entry`), so a revert from 23 keeps channels working. This is not a
 * general rule that one version more is always fine.
 */
export const SCHEMA_TOLERATED_VERSION = 23;
export const MIGRATION10_AUX_RECONCILE_KEY = "migration10_aux_eventsub_reconcile_pending";
export const MIGRATION10_SEEN_ID_BACKFILL_SQL = `WITH assigned AS (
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

export const SCHEMA_STATEMENTS = [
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

export interface SchemaMigration {
  version: number;
  statements: readonly string[];
}

export const TABLE_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) => statement.startsWith("CREATE TABLE"));
export const INDEX_STATEMENTS = SCHEMA_STATEMENTS.filter((statement) => statement.startsWith("CREATE INDEX") ||
  statement.startsWith("CREATE UNIQUE INDEX"));
/**
 * From version 18 on, a migration that changes rules or settings records one collective entry (`migrate`) in
 * `change_entry` within its own transaction. Version 17 only creates the tables and records nothing.
 */
export const MIGRATIONS: readonly SchemaMigration[] = [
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
  { version: 13, statements: [] },
  { version: 14, statements: [
    "ALTER TABLE alert ADD COLUMN media_last_id INTEGER",
    "ALTER TABLE alert ADD COLUMN media_next_id INTEGER"
  ] },
  { version: 15, statements: [
    "ALTER TABLE rule ADD COLUMN include_gifts INTEGER NOT NULL DEFAULT 0"
  ] },
  { version: 16, statements: [
    "ALTER TABLE media ADD COLUMN trim_start_ms INTEGER",
    "ALTER TABLE media ADD COLUMN trim_end_ms INTEGER"
  ] },
  // Fixed contract: the fallback state before this version already runs on exactly this schema.
  { version: 17, statements: [
    `CREATE TABLE change_entry (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      actor_kind TEXT NOT NULL,
      actor_id TEXT,
      actor_login TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      origin TEXT,
      reason TEXT,
      operation_id TEXT UNIQUE
    )`,
    "CREATE INDEX change_entry_expires ON change_entry(expires_at)",
    "CREATE INDEX change_entry_at ON change_entry(at, seq)",
    `CREATE TABLE change_element (
      id INTEGER PRIMARY KEY,
      seq INTEGER NOT NULL,
      element_kind TEXT NOT NULL,
      element_key TEXT NOT NULL,
      element_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      refs TEXT,
      removed TEXT,
      state_version INTEGER,
      state_bytes INTEGER NOT NULL DEFAULT 0,
      before TEXT,
      after_print TEXT,
      guarded INTEGER NOT NULL DEFAULT 0,
      source_seq INTEGER
    )`,
    "CREATE INDEX change_element_seq ON change_element(seq)",
    "CREATE INDEX change_element_key ON change_element(element_kind, element_key, seq)",
    "CREATE INDEX change_element_evictable ON change_element(seq) WHERE guarded = 0 AND before IS NOT NULL",
    "ALTER TABLE media ADD COLUMN trashed_at INTEGER",
    "ALTER TABLE rule ADD COLUMN activation_state TEXT",
    "ALTER TABLE rule ADD COLUMN activation_revision INTEGER",
    "ALTER TABLE rule ADD COLUMN activation_operation TEXT"
  ] },
  { version: 18, statements: [
    `CREATE TABLE widget (
      id INTEGER PRIMARY KEY,
      record_id TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      name TEXT NOT NULL UNIQUE,
      settings TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE widget_place (
      widget_id INTEGER NOT NULL,
      overlay TEXT NOT NULL DEFAULT 'main',
      x REAL NOT NULL,
      y REAL NOT NULL,
      sw REAL NOT NULL,
      PRIMARY KEY (widget_id, overlay)
    )`,
    `CREATE TABLE widget_live (
      widget_id INTEGER PRIMARY KEY,
      shown_at INTEGER NOT NULL,
      hide_at INTEGER NOT NULL,
      saved_at INTEGER NOT NULL,
      data TEXT
    )`
  ] },
  // Fixed contract: the fallback state before this version tolerates exactly this schema.
  { version: 19, statements: [
    `CREATE TABLE overlay (
      id INTEGER PRIMARY KEY,
      record_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      w INTEGER NOT NULL,
      h INTEGER NOT NULL,
      link_id TEXT NOT NULL UNIQUE,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE overlay_alert (
      overlay TEXT NOT NULL,
      alert_record_id TEXT NOT NULL,
      x REAL,
      y REAL,
      sw REAL,
      "on" INTEGER NOT NULL,
      PRIMARY KEY (overlay, alert_record_id)
    )`,
    "CREATE INDEX overlay_alert_alert ON overlay_alert (alert_record_id)",
    `CREATE TABLE widget_live_overlay (
      widget_id INTEGER NOT NULL,
      overlay TEXT NOT NULL,
      shown_at INTEGER NOT NULL,
      run_at INTEGER NOT NULL,
      PRIMARY KEY (widget_id, overlay)
    )`,
    // What is shown already is shown in the first scene.
    `INSERT INTO widget_live_overlay (widget_id, overlay, shown_at, run_at)
      SELECT widget_id, 'main', shown_at, shown_at FROM widget_live`
  ] },
  { version: 20, statements: [
    "ALTER TABLE media ADD COLUMN volume REAL"
  ] },
  { version: 21, statements: [
    // Measured loudness of a video, see `media-loudness.ts`; released only together with version 20.
    "ALTER TABLE media ADD COLUMN loudness TEXT"
  ] },
  { version: 22, statements: [
    // An alert is in the first scene only with a row, as in any other one. Before, it was there and on without one. Places in
    // deleted scenes and of deleted alerts stay as they are.
    `INSERT INTO overlay_alert (overlay, alert_record_id, "on")
      SELECT 'main', record_id, 1 FROM alert WHERE NOT EXISTS (
        SELECT 1 FROM overlay_alert AS place WHERE place.overlay = 'main' AND place.alert_record_id = alert.record_id)`
  ] }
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
