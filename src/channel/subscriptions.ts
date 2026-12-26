import type { CtxSnapshot, EventType } from "../shared/types";
import { SUB_UPGRADE_CONTEXT_FIELDS } from "../shared/catalog";
import {
  applySubNotice, detectSubUpgrade, parsePersistedEvent, type ParsedEvent, type SubUpgradeInfo
} from "../events";
import { matchesLocal, type EvalEnv } from "../rules";
import { eventSubConditionMatches, getSubscriptions, getSubscriptionsPage } from "../twitch";
import type {
  EventSqlRow, SubscriptionTier, SubscriptionNotice, TickFetchBudget, CachedSubscriptionNoticeEvidence
} from "./types";
import {
  isRecord, parseJson, isTwitchId, subscriptionNoticeMatchesTier, isSubscriptionTier,
  subscriptionNoticeDeadline, asRecords
} from "./helpers";
import {
  SUB_NOTICE_TTL_MS, SUB_NOTICE_HOLD_MS, PENDING_EVAL_WAKE_SQL, PENDING_EVAL_LIMIT, SUB_MERGE_WINDOW_MS
} from "./constants";
import { ChannelEvaluation } from "./evaluation";

export const SUB_SWITCH_GRACE_MS = 10 * 60_000;
export const SUB_SNAPSHOT_INTERVAL_MS = 7 * 24 * 60 * 60_000;
export const SUB_SNAPSHOT_RETRY_MS = 15 * 60_000;
export const SUB_SNAPSHOT_PAGES_PER_TICK = 3;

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

export abstract class ChannelSubscriptions extends ChannelEvaluation {
  protected subSnapshotTask: Promise<void> | null = null;

  protected async ingestSubSignal(type: "channel.subscription.end" | "channel.chat.notification", version: unknown,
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
    let isLaterMonth = false;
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
      isLaterMonth = noticeType === "resub" && details?.cumulative_months !== 1;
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
          if (isLaterMonth) updatedStamp.prior_sub = true;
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

  protected writeSubscribeState(userId: string, event: Record<string, unknown>,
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

  /** Whether Alertwerk saw a subscription of this viewer before `eventAt`; the event's own rows do not count. */
  protected hasSubscribedBefore(userId: string, eventAt: number): boolean {
    return this.ctx.storage.sql.exec<{ found: number }>(
      `SELECT 1 AS found FROM sub_seen WHERE user_id = ? AND first_at < ?
       UNION ALL
       SELECT 1 AS found FROM sub_state WHERE user_id = ? AND source_event_at < ?
         AND (source_event_at > 0 OR updated_at < ?)
       LIMIT 1`, userId, eventAt, userId, eventAt, eventAt
    ).toArray().length > 0;
  }

  protected detectSubscribeStampAtRelease(userId: string, event: Record<string, unknown>, eventAt: number,
    now: number, notice: SubscriptionNotice | null, baselineGeneration: number,
    preserveFifoBaseline: boolean): SubUpgradeInfo {
    const stamp = this.subscribeStampAtRelease(userId, event, eventAt, now, notice, baselineGeneration,
      preserveFifoBaseline);
    const known = isRecord(event.alertwerk_sub) && event.alertwerk_sub.prior_sub === true;
    return known || this.hasSubscribedBefore(userId, eventAt) ? { ...stamp, prior_sub: true } : stamp;
  }

  private subscribeStampAtRelease(userId: string, event: Record<string, unknown>, eventAt: number,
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

  protected releaseDeferredSubscriptionEnds(seq: number, now: number): void {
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

  protected pendingSubFamilyBarrier(userId: string, newest = false, beforeSeq?: number):
    { seq: number; received_at: number; wake_at: number } | null {
    return this.ctx.storage.sql.exec<{ seq: number; received_at: number; wake_at: number }>(
      `SELECT seq, received_at, ${PENDING_EVAL_WAKE_SQL} AS wake_at FROM event
       WHERE status = 'pending_eval' AND is_test = 0 AND user_id = ?
         AND event_type IN ('channel.subscribe','channel.subscription.message')
         AND json_extract(plan, '$.sub_family_barrier') = 1 AND (? IS NULL OR seq < ?)
       ORDER BY seq ${newest ? "DESC" : "ASC"} LIMIT 1`, userId, beforeSeq ?? null, beforeSeq ?? null
    ).toArray()[0] ?? null;
  }

  protected clearResolvedSubscriptionNotices(userId: string, tier: unknown, seq: number, deadlineAt: number): void {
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

  protected cachedSubscriptionNotice(userId: string, tier: unknown, now: number,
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

  protected writeSubscriptionMessageState(userId: string, event: Record<string, unknown>, now: number,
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

  protected async processSubscriptionMessageReconciliations(now: number, fetcher: typeof fetch = this.fetcher,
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

  protected readSubSnapshot(): SubSnapshotState {
    const state = parseJson(this.readKv("sub_snapshot"));
    return isRecord(state) ? state as SubSnapshotState : {};
  }

  private writeSubSnapshot(state: SubSnapshotState): void {
    this.writeKv("sub_snapshot", JSON.stringify(state));
  }

  private invalidateSubSnapshotBaseline(now: number): void {
    this.ctx.storage.transactionSync(() => this.invalidateSubSnapshotBaselineInTransaction(now));
  }

  protected invalidateSubSnapshotBaselineInTransaction(now: number): void {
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

  protected subSnapshotGeneration(): number {
    const generation = this.readSubSnapshot().generation;
    return Number.isSafeInteger(generation) && generation! >= 0 ? generation! : 0;
  }

  protected subscriptionBaselineGenerationForPlan(plan: unknown): number {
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

  protected subscriptionComparisonBaseline(userId: string, eventAt: number, now: number,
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

  protected subSnapshotNextAt(now: number): number | null {
    if (this.appTokenOnly || this.env.TEST_MODE === "1" || !this.isActivated() || this.isSuspended()) return null;
    const state = this.readSubSnapshot();
    if (Number.isSafeInteger(state.run_at)) return Number.isSafeInteger(state.next_at) ? state.next_at! : now;
    if (Number.isSafeInteger(state.next_at)) return state.next_at!;
    if (Number.isSafeInteger(state.done_at)) return state.done_at! + SUB_SNAPSHOT_INTERVAL_MS;
    return now;
  }

  protected async refreshSubSnapshot(now: number, fetcher: typeof fetch, budget?: TickFetchBudget,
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

  protected async processSubscriptionEndReconciliations(now: number, fetcher: typeof fetch,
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

  protected scheduleSubSnapshotRefresh(now: number, fetcher: typeof fetch, budget: TickFetchBudget,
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

  protected applyExpiredSubscriptionEvidence(row: EventSqlRow, now: number): boolean {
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

  protected applyExpiredPrimeSourceEvidence(row: EventSqlRow, plan: Record<string, unknown>): void {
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

  protected pendingSubscribeNoticeHoldPlan(row: EventSqlRow, event: ParsedEvent, now: number):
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

  protected pendingSubscriptionMerge(userId: string | null, now: number, beforeSeq: number):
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

  protected pendingSubscriptionEndSeq(userId: string | null, beforeSeq: number): number | null {
    if (!userId) return null;
    return this.ctx.storage.sql.exec<{ seq: number }>(
      `SELECT seq FROM sub_end_reconcile WHERE user_id = ? AND defer_until_seq IS NOT NULL
       AND seq < ? ORDER BY seq DESC LIMIT 1`, userId, beforeSeq
    ).toArray()[0]?.seq ?? null;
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

  protected subscriptionNoticeHoldRequired(event: ParsedEvent, stampValue: unknown, snapshot: CtxSnapshot, now: number,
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

  protected subscriptionDurationRuleAppliesLocally(event: ParsedEvent, snapshot: CtxSnapshot, now: number,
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
}

function subscriptionNoticeTierKey(tier: SubscriptionTier | null, kind: SubscriptionNotice["kind"]): string {
  return tier ?? (kind === "gift" ? "gift" : "unknown");
}
