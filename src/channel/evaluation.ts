import { type CtxSnapshot, type EventType, type Rule, ruleEventTypeFor } from "../shared/types";
import { fieldsForEvent, SUB_UPGRADE_CONTEXT_FIELDS } from "../shared/catalog";
import { getChatBadgeRoles, type ParsedEvent } from "../events";
import { evaluate, type Decision, matchesLocal, type EvalEnv } from "../rules";
import { SAMPLE } from "../fixtures";
import { matchesBlockTerms } from "../text-policy";
import { getStreams } from "../twitch";
import type { EventActor, RoleSource } from "./types";
import { isRecord, parseJson, numberInRange, asRecords, categoryFromHelix, safeAvatarUrl } from "./helpers";
import {
  PENDING_CHAT_EVAL_LIMIT, CATEGORY_CACHE_TTL_MS, ACCOUNT_AGE_CACHE_TTL_MS, LIVE_STATE_REFRESH_MS,
  SEEN_ID_TTL_MS, ROLE_CACHE_TTL_MS, SUB_MERGE_WINDOW_MS
} from "./constants";
import { ChannelEventSub } from "./eventsub";
import { waitingGiftFor, type CooldownClaim, type CooldownPredecessor } from "./gift-recipient";
import type { AlertTestError } from "./alert-test";
import type { RuleTestError } from "./rule-test";

const PENDING_CHAT_WORK_WINDOW_MS = 60_000;

function cooldownOrderingEventTypes(eventType: EventType): readonly [EventType, EventType] {
  if (ruleEventTypeFor(eventType) === "alertwerk.sub") {
    return ["channel.subscribe", "channel.subscription.message"];
  }
  return [eventType, eventType];
}

export abstract class ChannelEvaluation extends ChannelEventSub {
  private readonly chatChatterAt = new Map<string, number>();
  private readonly chatSeenIds = new Map<string, number>();
  private readonly chatActionAt: number[] = [];
  protected readonly chatRecent: Array<{ at: number; userId: string | null }> = [];
  protected comboWindowReadCount = 0;
  private chatSilentSessionId: number | null = null;
  private chatSilentCount = 0;

  abstract ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown, opts?: unknown): Promise<"invalid_input" | "force_choice_range" | "force_rule_mismatch" | "force_person_mismatch" | RuleTestError | AlertTestError | "suspended" | "duplicate" | "accepted" | "silent" | "unsubscribed">;

  protected cacheAccountAgeUsers(userIds: string[], users: unknown[], now: number): void {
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

  protected cacheChannelCategory(value: unknown, now: number): void {
    const current = parseJson(this.readKv("channel_state"));
    const state = isRecord(current) ? current : {};
    const category = categoryFromHelix(value);
    this.writeKv("channel_state", JSON.stringify({ ...state, category, category_fetched_at: now }));
  }

  protected cacheUserRoles(userId: string, roles: Partial<Record<RoleSource, boolean>>, now: number,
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

  protected attachArrivalBarrier(dependentSeq: number, predecessorSeq: number,
    attach: () => void): boolean {
    if (!Number.isSafeInteger(dependentSeq) || !Number.isSafeInteger(predecessorSeq) ||
        predecessorSeq >= dependentSeq) return false;
    attach();
    return true;
  }

  protected addEventBarrier(plan: Record<string, unknown>, field: string, dependentSeq: number,
    predecessorSeq: number): boolean {
    return this.attachArrivalBarrier(dependentSeq, predecessorSeq, () => { plan[field] = predecessorSeq; });
  }

  protected rememberChatDelivery(messageId: string, now: number): boolean {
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

  protected trackChatMessage(at: number, userId: string | null, silent: boolean): void {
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

  protected chatSpamGuard(event: Record<string, unknown>, actor: EventActor, now: number): boolean {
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

  protected consumeChatActionCapacity(now: number): boolean {
    while (this.chatActionAt.length > 0 && now - this.chatActionAt[0]! >= 60_000) this.chatActionAt.shift();
    const config = parseJson(this.readKv("config"));
    const limit = isRecord(config) && numberInRange(config.chat_global_cap_per_min, 1, 1_000)
      ? Math.floor(config.chat_global_cap_per_min) : 10;
    if (this.chatActionAt.length >= limit) return false;
    this.chatActionAt.push(now);
    return true;
  }

  protected consumePendingChatWorkCapacity(now: number): boolean {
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

  protected isBlockedActor(actor: EventActor): boolean {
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

  protected systemFilter(type: EventType, event: Record<string, unknown>, actor: EventActor, receivedAt: number,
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

  private writeChannelLiveState(value: { live: boolean; session_id: number | null; fetched_at: number }): void {
    const current = parseJson(this.readKv("channel_state"));
    this.writeKv("channel_state", JSON.stringify({ ...(isRecord(current) ? current : {}), ...value }));
  }

  protected recordStreamStatus(type: EventType, event: Record<string, unknown>, now: number,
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

  protected async refreshLiveState(now: number, fetcher: typeof fetch = this.fetcher): Promise<void> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !this.isActivated()) return;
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

  protected recordFollowWave(now: number, userId: string | null): string | null {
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

  protected readFollowWave(): { active: boolean; ignored: number; started_at: number; below_since: number | null } {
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

  protected followWaveEndAt(): number | null {
    const wave = this.readFollowWave();
    if (!wave.active) return null;
    const config = parseJson(this.readKv("config"));
    const followConfig = isRecord(config) && isRecord(config.follow_wave) ? config.follow_wave : {};
    const threshold = numberInRange(followConfig.threshold, 1, 1_000) ? Math.floor(followConfig.threshold) : 10;
    const windowMs = (numberInRange(followConfig.window_s, 1, 3_600) ? Math.floor(followConfig.window_s) : 60) * 1000;
    const belowAt = wave.below_since ?? this.followWaveBelowAt(threshold, windowMs);
    return belowAt === null ? null : belowAt + windowMs;
  }

  protected async completeFollowWave(now: number): Promise<void> {
    const wave = this.readFollowWave();
    const endAt = this.followWaveEndAt();
    if (!wave.active || wave.ignored === 0 || endAt === null || endAt > now) return;
    this.writeKv("follow_wave", JSON.stringify({ active: false, ignored: 0, started_at: wave.started_at, below_since: null }));
    await this.ingest("alertwerk.follow_wave", "1", `wave-${wave.started_at}`, now, {
      count: wave.ignored, started_at: new Date(wave.started_at).toISOString(), ended_at: new Date(now).toISOString()
    });
  }

  protected bumpBasicHistory(type: EventType, actor: EventActor, event: Record<string, unknown>, now: number): void {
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

  protected writeCooldown(cooldown: { ruleId: number; scopeKey: string; untilMs: number } | null): void {
    if (!cooldown) return;
    this.ctx.storage.sql.exec(
      `INSERT INTO cooldown (rule_id, scope_key, until_ms) VALUES (?, ?, ?)
       ON CONFLICT(rule_id, scope_key) DO UPDATE SET until_ms = excluded.until_ms`,
      cooldown.ruleId, cooldown.scopeKey, cooldown.untilMs
    );
  }

  protected earlierPendingCooldownEvent(eventType: EventType, scopeKey: string):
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

  protected latestPendingCooldownHoldEvent(eventType: EventType, scopeKey: string):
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

  protected pendingDecisionCooldowns(decision: Decision, event: ParsedEvent, actor: EventActor,
    now: number): CooldownClaim[] {
    if (decision.kind !== "needs") return [];
    const pendingRuleId = decision.trace.rules.find((entry) => entry.outcome === "pending")?.id;
    if (!pendingRuleId) return [];
    const rules = this.evaluationRules(event.type).filter((rule) => rule.enabled)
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
      ({ ruleId: rule.id, scopeKey: rule.cooldown_scope === "user" ? actor.id ?? "anon" : "rule" }));
  }

  /** Ein Sub überholt kein früheres Geschenk, das noch auf seinen Namen wartet und denselben Cooldown nehmen kann. */
  protected waitingGiftBefore(eventType: EventType, claims: readonly CooldownClaim[], seq?: number): CooldownPredecessor | null {
    return ruleEventTypeFor(eventType) === "alertwerk.sub"
      ? waitingGiftFor(this.ctx.storage.sql, claims, () => this.evaluationRules("channel.subscription.gift"), seq) : null;
  }

  protected earlierPendingCooldownEventBefore(eventType: EventType, scopeKey: string, seq: number):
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

  protected evaluateEvent(event: ParsedEvent, actor: EventActor, blocked: boolean, now: number,
    options: Record<string, unknown>, snapshotOverride?: CtxSnapshot, allowRemote = false,
    remoteFailures: Set<string> = new Set(), remoteOverrides: Record<string, unknown> = {},
    encounteredRemoteFailures: Set<string> = new Set(), rulesOverride?: Rule[]): Decision {
    const rules = rulesOverride ?? this.evaluationRules(event.type);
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
      ...(typeof options.forcePersonId === "string" ? { forcePersonId: options.forcePersonId } : {}),
      isTest: options.isTest === true,
      boundTrace: false
    });
    if (event.type === "channel.chat.message" && snapshot.chat_echo_guarded === true &&
        decision.kind === "match" &&
        decision.plan.actions.some((action) => action.type === "chat_reply")) return { kind: "silent", trace: decision.trace };
    return decision;
  }

  protected remoteConditionValues(rule: Rule, event: ParsedEvent, now: number, isTest: boolean,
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

  protected readCachedCategory(now: number): {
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

  protected captureContext(event: ParsedEvent, actor: EventActor, blocked: boolean, now: number, isTest: boolean,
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
}

function remoteFixtureValue(field: string): unknown {
  if (field === "ctx.upgrade") return true;
  if (field === "ctx.upgrade_kind") return "tier";
  if (field === "ctx.previous_tier") return "1000";
  if (field === "ctx.duration_months") return 1;
  if (field === "ctx.account_age_days") return 30;
  if (field === "ctx.role") return ["vip", "mod", "sub", "follower"];
  if (field === "ctx.category_id") return "fixture-category";
  if (field === "ctx.category_name") return SAMPLE.category;
  if (field === "ctx.same_game") return true;
  return null;
}

function subscriptionUpgradeTestValue(stamp: Record<string, unknown>, field: string): unknown {
  if (field === "ctx.upgrade") return stamp.upgrade;
  if (field === "ctx.upgrade_kind") return stamp.kind;
  if (field === "ctx.previous_tier") return stamp.previous_tier;
  if (field === "ctx.duration_months") return stamp.duration_months;
  return null;
}

function contextAmount(type: EventType, event: Record<string, unknown>): number | null {
  if (type === "channel.raid" && Number.isSafeInteger(event.viewers)) return event.viewers as number;
  if (type === "channel.subscription.gift" && Number.isSafeInteger(event.total)) return event.total as number;
  if ((type === "channel.cheer" || type === "channel.bits.use") && Number.isSafeInteger(event.bits)) return event.bits as number;
  return null;
}
