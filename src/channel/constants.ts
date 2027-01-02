import { type EventType, EVENT_TYPES } from "../shared/types";

export const QUEUE_TTL_MS = 120_000;
/** How long an alert waits for one of its scenes while only other scenes are open, from its arrival. */
export const SCENE_CLOSED_TTL_MS = 15_000;
/** How many waiting events are looked at for the one to load ahead; that happens on every wake while an alert plays. */
export const PREFETCH_LOOKAHEAD = 10;
export const SEEN_ID_TTL_MS = 60 * 60_000;
export const SUB_MERGE_WINDOW_MS = 60_000;
export const PENDING_EVAL_TTL_MS = 5 * 60_000;
export const USER_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;
export const ACCOUNT_AGE_CACHE_TTL_MS = 24 * 60 * 60_000;
export const ROLE_CACHE_TTL_MS = 60 * 60_000;
export const CATEGORY_CACHE_TTL_MS = 60_000;
export const PENDING_EVAL_LIMIT = 10;
export const PENDING_CHAT_EVAL_LIMIT = 10;
export const REMOTE_FETCH_CONCURRENCY = 6;
export { ALERT_LIMIT } from "../shared/limits";
/** For creating or changing one widget; for its `content` and `address` together in `PUT /overlays/:key/content`. */
export const WIDGET_REQUEST_BYTES = 16 * 1024;
/** The first scene, the one without a row in `overlay`. */
export const MAIN_OVERLAY = "main";
export const USER_LIST_LIMIT = 100;
export const LIST_MEMBER_LIMIT = 5_000;
export const CLEANUP_INTERVAL_MS = 60 * 60_000;
/** How long one run of a cleanup may wait for R2, over all its files. */
export const R2_CLEANUP_DURATION_MS = 8_000;
export const TOKEN_REVALIDATION_INTERVAL_MS = 60 * 60_000;
export const LIVE_STATE_REFRESH_MS = 10 * 60_000;
export const EVENTSUB_RECONCILE_DELAYS = [5_000, 30_000, 120_000, 600_000, 3_600_000] as const;
export const SUB_NOTICE_HOLD_MS = 3_000;
export const SUB_NOTICE_TTL_MS = 60_000;
export const SUB_SNAPSHOT_RETRY_MS = 15 * 60_000;
export const PENDING_EVAL_WAKE_SQL = `MAX(
  COALESCE(json_extract(event.plan, '$.notice_received_at'), json_extract(event.plan, '$.hold_until'), 0),
  COALESCE((WITH RECURSIVE predecessors(seq, wake_at) AS (
    SELECT predecessor.seq,
      COALESCE(json_extract(predecessor.plan, '$.notice_received_at'),
        json_extract(predecessor.plan, '$.hold_until'), 0)
    FROM event AS predecessor
    WHERE predecessor.seq IN (json_extract(event.plan, '$.cooldown_blocked_seq'),
        json_extract(event.plan, '$.merge_blocked_seq'), json_extract(event.plan, '$.defer_until_seq'))
      AND predecessor.seq < event.seq AND predecessor.status = 'pending_eval'
    UNION
    SELECT parent.seq,
      COALESCE(json_extract(parent.plan, '$.notice_received_at'), json_extract(parent.plan, '$.hold_until'), 0)
    FROM predecessors
    JOIN event AS child ON child.seq = predecessors.seq
    JOIN event AS parent ON parent.seq IN (json_extract(child.plan, '$.cooldown_blocked_seq'),
      json_extract(child.plan, '$.merge_blocked_seq'), json_extract(child.plan, '$.defer_until_seq'))
    WHERE parent.seq < child.seq AND parent.status = 'pending_eval'
  ) SELECT MAX(wake_at) FROM predecessors), 0),
  COALESCE((SELECT MAX(blocking.next_at) FROM sub_end_reconcile AS target
    JOIN sub_end_reconcile AS blocking ON blocking.user_id = target.user_id AND blocking.seq <= target.seq
    WHERE target.seq = json_extract(event.plan, '$.defer_until_end_seq')
      AND target.defer_until_seq IS NOT NULL), 0)
)`;
export const SOCKET_ROLES = ["overlay", "goal"] as const;
export const ACCEPTED_EVENT_TYPES: EventType[] = [...EVENT_TYPES];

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

/** Limits of the block terms; the size limit of the settings route follows from them. */
export const BLOCK_TERM_LIMIT = 100;
export const BLOCK_TERM_LENGTH = 100;
/** A full block list on top of the other settings: at most three bytes per character, plus quotes and comma. */
export const CONFIG_MAX_BYTES = 16 * 1024 + BLOCK_TERM_LIMIT * (BLOCK_TERM_LENGTH * 3 + 3);
