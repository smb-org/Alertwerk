import {
  type CtxSnapshot, type EventStatus, type EventType, type Rule, ruleEventTypeFor
} from "../shared/types";
import { fieldsForEvent } from "../shared/catalog";
import {
  applySubNotice, detectSubUpgrade, parseEvent, parsePersistedEvent, type ParsedEvent, subscriptionUpgradeTestStamp
} from "../events";
import {
  boundDecisionTrace, remoteFieldsForEvaluation, type Decision, type DecisionTrace, type EvalEnv
} from "../rules";
import { topfiEventId } from "../topfi";
import { rulesForEvaluation } from "../shared/gift-rules";
import {
  eventSubConditionMatches, getUsers, getChannels, getModerators, getVips, getSubscriptions,
  getChannelFollowers, isChatModerationType, type ChatModerationType
} from "../twitch";
import type {
  EventSqlRow, SubscriptionTier, SubscriptionNotice, TickFetchBudget, CachedSubscriptionNoticeEvidence,
  EventActor, RoleSource
} from "./types";
import {
  isRecord, parseJson, isTwitchId, isEventType, getEventActor,
  subscriptionNoticeMatchesTier, requiresFx, isSubscriptionTier, subscriptionNoticeDeadline, asRecords,
  reboundStoredDecisionTrace, categoryFromHelix
} from "./helpers";
import {
  EVENT_VERSIONS, REMOTE_FETCH_CONCURRENCY, SUB_NOTICE_TTL_MS, PENDING_CHAT_EVAL_LIMIT, SUB_NOTICE_HOLD_MS,
  PENDING_EVAL_WAKE_SQL, PENDING_EVAL_LIMIT, PENDING_EVAL_TTL_MS, SUB_MERGE_WINDOW_MS
} from "./constants";
import { resolveAlertTest, type AlertTestError } from "./alert-test";
import { checkShownRule, readShownRule, type RuleTestError } from "./rule-test";
import { readPersonalMedia } from "../shared/personal-media";
import { topfiInRuleTest } from "../shared/rule-test";
import { ruleNeedsRecipient } from "./eventsub";
import { endGiftWait, pendingRule, singleGift, takeGiftHint, testGiftStamp } from "./gift-recipient";
import { payloadWithPriorSub, rememberResubHint, withoutSubStamp, withPriorSub } from "./prior-sub";
import { ChannelSubscriptions } from "./subscriptions";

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

export abstract class ChannelIngest extends ChannelSubscriptions {
  protected shouldFailNextIngestAfterEventForTest = false;

  protected abstract counterReferencesFromRules(rules: Rule[], forceRuleId?: number): string[];
  /** For the widgets. Never throws, and leaves the event and everything the rules remember as it is. */
  protected abstract tapChat(event: Record<string, unknown>, messageId: string, sentAt: number | null, now: number): void;
  /** For the widgets. Never throws, and stores nothing. */
  protected abstract moderateChat(type: ChatModerationType, event: Record<string, unknown>, sentAt: number, now: number): void;

  async ingest(
    type: unknown,
    version: unknown,
    messageId: unknown,
    firstDeliveryTs: unknown,
    event: unknown,
    opts: unknown = {}
  ): Promise<"invalid_input" | "force_choice_range" | "force_rule_mismatch" | "force_person_mismatch" | RuleTestError | AlertTestError | "suspended" | "duplicate" | "accepted" | "silent" | "unsubscribed"> {
    if (type === "channel.subscription.end" || type === "channel.chat.notification") {
      return this.ingestSubSignal(type, version, messageId, firstDeliveryTs, event, opts);
    }
    if (isChatModerationType(type)) {
      const signal = this.readSignal(type, version, messageId, firstDeliveryTs, event, opts);
      if (typeof signal === "string") return signal;
      this.moderateChat(type, signal.event, signal.firstDeliveryTs, Date.now());
      return "silent";
    }
    if (!isEventType(type) || version !== EVENT_VERSIONS[type] || typeof messageId !== "string" ||
        messageId.length === 0 || messageId.length > 256 || !Number.isSafeInteger(firstDeliveryTs) ||
        (firstDeliveryTs as number) <= 0 || !isRecord(event) || !isRecord(opts)) return "invalid_input";
    if ((opts.isTest !== undefined && typeof opts.isTest !== "boolean") ||
        (opts.runFx !== undefined && typeof opts.runFx !== "boolean") ||
        (opts.forceChoice !== undefined && (!Number.isInteger(opts.forceChoice) || (opts.forceChoice as number) < 0)) ||
        (opts.forceRuleId !== undefined && (!Number.isInteger(opts.forceRuleId) || (opts.forceRuleId as number) <= 0)) ||
        (opts.forcePersonId !== undefined && (opts.isTest !== true || opts.forceRuleId === undefined ||
          !isTwitchId(opts.forcePersonId))) ||
        (opts.forceAlertId !== undefined && (!Number.isInteger(opts.forceAlertId) || (opts.forceAlertId as number) <= 0)) ||
        (opts.forceMediaId !== undefined && (!Number.isInteger(opts.forceMediaId) || (opts.forceMediaId as number) <= 0)) ||
        (opts.forceMediaId !== undefined && opts.forceAlertId === undefined) ||
        (opts.forceAlertRecordId !== undefined && (opts.forceAlertId === undefined ||
          typeof opts.forceAlertRecordId !== "string" || opts.forceAlertRecordId.length === 0 ||
          opts.forceAlertRecordId.length > 64)) ||
        (opts.forceAlertId !== undefined && (opts.isTest !== true || opts.forceRuleId !== undefined ||
          opts.forceChoice !== undefined)) ||
      (opts.fields !== undefined && !isRecord(opts.fields)) ||
      (opts.eventSub !== undefined && (!isRecord(opts.eventSub) || typeof opts.eventSub.subscriptionId !== "string" ||
        !isRecord(opts.eventSub.condition))) ||
      Object.keys(opts).some((key) => !["isTest", "forceChoice", "forceRuleId", "forceRuleRecordId", "forceRuleRevision", "forcePersonId", "forceAlertId", "forceAlertRecordId", "forceMediaId", "runFx", "eventSub", "fields"].includes(key))) {
      return "invalid_input";
    }
    const shownRule = readShownRule(opts);
    if (shownRule === undefined) return "invalid_input";
    if (this.isSuspended()) return "suspended";
    const ruleChanged = checkShownRule(this.ctx.storage.sql, shownRule);
    if (ruleChanged) return ruleChanged;
    if (typeof opts.forceRuleId === "number") {
      const forced = this.ctx.storage.sql.exec<{ event_type: string; include_gifts: number; conditions: string }>(
        "SELECT event_type, include_gifts, conditions FROM rule WHERE id = ?", opts.forceRuleId
      ).toArray()[0];
      const takesGifts = type === "channel.subscription.gift" && forced?.event_type === "alertwerk.sub" &&
        forced.include_gifts === 1;
      if (!forced || forced.event_type !== ruleEventTypeFor(type) && !takesGifts) return "force_rule_mismatch";
      if (typeof opts.forcePersonId === "string" &&
          !readPersonalMedia(parseJson(forced.conditions)).some((row) => row.user_id === opts.forcePersonId)) {
        return "force_person_mismatch";
      }
    }
    const resolveForcedAlert = () => typeof opts.forceAlertId === "number"
      ? resolveAlertTest({ sql: this.ctx.storage.sql, enabledOverlayKeys: (plan) => this.enabledOverlayKeys(plan) }, opts.forceAlertId,
        typeof opts.forceMediaId === "number" ? opts.forceMediaId : undefined,
        typeof opts.forceAlertRecordId === "string" ? opts.forceAlertRecordId : undefined) : null;
    let alertTest = resolveForcedAlert();
    if (typeof alertTest === "string") return alertTest;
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
      ...(shownRule ? { forceRuleRecordId: shownRule.recordId, forceRuleRevision: shownRule.revision } : {}),
      ...(typeof opts.forcePersonId === "string" ? { forcePersonId: opts.forcePersonId } : {}),
      ...(typeof opts.forceAlertId === "number" ? { forceAlertId: opts.forceAlertId } : {}),
      ...(typeof opts.forceAlertRecordId === "string" ? { forceAlertRecordId: opts.forceAlertRecordId } : {}),
      ...(typeof opts.forceMediaId === "number" ? { forceMediaId: opts.forceMediaId } : {}),
      ...(isRecord(opts.fields) ? { fields: opts.fields } : {})
    };
    const actor = getEventActor(event, type);
    let eventForParse = event;
    let consumedSubNotice: { userId: string; tierKey: string; receivedAt: number;
      exactTierReceivedAt?: number } | null = null;
    let subscribeNotice: SubscriptionNotice | null = null;
    if (type === "channel.subscription.gift") {
      // Den Stempel setzt nur Alertwerk; Geliefertes unter diesem Schlüssel fällt weg.
      eventForParse = { ...event };
      delete eventForParse.alertwerk_gift;
      if (isTest) eventForParse.alertwerk_gift = testGiftStamp(inputOptions.fields, actor, (who) => this.isBlockedActor(who));
    }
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
        let subStamp = withPriorSub(this.ctx.storage.sql,
          detectSubUpgrade(prev, String(event.tier), Number.isSafeInteger(snapshot.done_at)), null,
          { userId: actor.id, eventAt: firstDeliveryTs as number, now, own: null });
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
    if (!isTest && type === "channel.chat.message") this.tapChat(event, messageId, firstDeliveryTs as number, now);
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
      // The checks above ran before the awaits; repeat them in the step that queues the event.
      const ruleChanged = checkShownRule(this.ctx.storage.sql, shownRule);
      if (ruleChanged) {
        outcome = ruleChanged;
        return;
      }
      alertTest = resolveForcedAlert();
      if (typeof alertTest === "string") {
        outcome = alertTest;
        return;
      }
      if (type !== "channel.chat.message") arrivalSeq = this.nextArrivalSequence();
      const gift = !isTest && !blocked && type === "channel.subscription.gift"
        ? singleGift(eventForParse, firstDeliveryTs as number) : null;
      const giftStamp = gift && takeGiftHint(this.ctx.storage.sql, gift, now, (who) => this.isBlockedActor(who));
      if (giftStamp) eventForParse = { ...eventForParse, alertwerk_gift: giftStamp };
      if (!isTest && type === "channel.subscription.message" && actor.id && (event.cumulative_months as number) > 1) {
        rememberResubHint(this.ctx.storage.sql, actor.id, now);
      }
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
      let decision = isStreamStatus || systemReason || alertTest ? null : this.evaluateEvent(parsedEvent, actor, blocked, now, opts);
      if (!isTest && type === "channel.subscribe" && decision &&
          ["needs", "match", "cooldown"].includes(decision.kind)) {
        const stamp = isRecord(eventForParse.alertwerk_sub) ? eventForParse.alertwerk_sub : null;
        if (stamp && stamp.duration_known !== true) {
          const snapshot = decision.kind === "needs" ? decision.snapshot
            : decision.kind === "match" ? decision.plan.ctx : decision.kind === "cooldown" ? decision.snapshot
              : this.captureContext(parsedEvent, actor, blocked, now, false, this.evaluationRules(type));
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
      // Nur ein Treffer oder eine noch offene Prüfung wartet, und nur wenn der Name dort vorkommen kann.
      const waitsForRecipient = gift !== null && !giftStamp && (decision?.kind === "match"
        ? ruleNeedsRecipient(this.ctx.storage, decision.rule) : decision?.kind === "needs" && this.giftsNeedRecipient());
      if (waitsForRecipient && decision?.kind === "match") {
        const { rule, plan: { ctx: snapshot } } = decision;
        const pendingTrace = structuredClone(decision.trace);
        const selectedTrace = pendingTrace.rules.find((entry) => entry.id === rule.id);
        if (selectedTrace) selectedTrace.outcome = "pending";
        pendingTrace.reason = "pending_eval";
        decision = { kind: "needs", fields: [], snapshot, trace: pendingTrace };
      }
      if (deferredBySubscribe && decision && decision.kind !== "needs") {
        const snapshot = decision.kind === "match" ? decision.plan.ctx
          : decision.kind === "cooldown" ? decision.snapshot
            : this.captureContext(parsedEvent, actor, blocked, now, false, this.evaluationRules(type));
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
      const cooldowns = decision?.kind === "match"
        ? decision.cooldownWrite?.key ? [{ ruleId: decision.rule.id, scopeKey: decision.cooldownWrite.key }] : []
        : decision?.kind === "cooldown" ? [{ ruleId: decision.rule.id, scopeKey: decision.scopeKey }]
          : decision?.kind === "needs" ? this.pendingDecisionCooldowns(decision, parsedEvent, actor, now) : [];
      for (const { scopeKey: cooldownScope } of cooldowns) {
        const predecessor = this.earlierPendingCooldownEvent(type, cooldownScope);
        if (predecessor && (!cooldownPredecessor || predecessor.seq < cooldownPredecessor.seq)) {
          cooldownPredecessor = predecessor;
        }
        const heldPredecessor = this.latestPendingCooldownHoldEvent(type, cooldownScope);
        if (heldPredecessor && (!heldCooldownPredecessor || heldPredecessor.seq > heldCooldownPredecessor.seq)) {
          heldCooldownPredecessor = heldPredecessor;
        }
      }
      const waitingGift = isTest ? null : this.waitingGiftBefore(type, cooldowns);
      if (waitingGift && (!cooldownPredecessor || waitingGift.seq < cooldownPredecessor.seq)) cooldownPredecessor = waitingGift;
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
      if (alertTest) {
        // An alert test plays one alert and skips the rules.
        status = "queued";
        trace = { ...trace, rules: [], reason: alertTest.reason };
        plan = { ...alertTest.plan, ctx: this.captureContext(parsedEvent, actor, blocked, now, true, []),
          opts: inputOptions };
      } else if (isStreamStatus) {
        status = "done";
      } else if (systemReason) {
        render = { fx: [{ type: "system", reason: systemReason }] };
      } else if (!decision || decision.kind === "silent") {
        render = { fx: [{ type: "system", reason: "no_fallback" }] };
      } else if (decision.kind === "needs") {
        trace = decision.trace;
        status = "pending_eval";
        plan = { ctx: decision.snapshot, pending_fields: decision.fields };
        if (waitsForRecipient) {
          plan.hold_until = now + SUB_NOTICE_HOLD_MS;
          plan.hold_rules = pendingRule(this.evaluationRules(type), trace)?.state;
        }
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
          // Only for the state the dashboard shows: a variant that became Topfi meanwhile must not speak unasked.
          // Stored with the event, because the rule may change before the event is sent.
          const certain = shownRule !== null &&
            topfiInRuleTest(decision.rule, inputOptions.forceChoice ?? null) === "certain";
          plan.topfi = { job_id: null, latest_end_at: null, last_reason: null, ...(certain ? { test_certain: true } : {}) };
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
        persistedEvent = withoutSubStamp(eventForParse);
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
    if (outcome === "force_rule_changed" || outcome === "force_alert_missing" || outcome === "force_media_mismatch" ||
      outcome === "alert_not_in_scene") return outcome;
    if (shouldTrackChat && !isTest) this.trackChatMessage(now, actor.id, outcome === "silent");
    if (outcome !== "duplicate" && outcome !== "silent") await this.wakeForNewEvent(now);
    return outcome as "duplicate" | "accepted" | "silent";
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

  protected async processPendingEvaluations(now: number, fetcher: typeof fetch = this.fetcher,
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
        if (row.event_type === "channel.subscription.gift") row.payload = endGiftWait(this.ctx.storage.sql, row, now);
        const parsed = parsePersistedEvent(row.event_type, row.event_version, parseJson(row.payload));
        const plan = parseJson(row.plan);
        if (!parsed.ok || !isRecord(plan)) {
          this.failPendingEvaluation(row.seq, row.plan, "remote_eval_invalid", Date.now());
          continue;
        }
        const snapshot = isRecord(plan.ctx) ? plan.ctx as CtxSnapshot : { blocked: row.blocked === 1 };
        const storedOptions = parseJson(row.opts);
        const options = isRecord(storedOptions) ? storedOptions : {};
        const rules = this.evaluationRules(row.event_type);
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
          rawEvent.alertwerk_sub = withPriorSub(this.ctx.storage.sql, refreshedStamp, rawEvent,
            { userId: current.user_id, eventAt: current.occurred_at, now, own: current });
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
    if (this.pendingEvalGapPauseEnabledForTest) {
      this.pendingEvalGapPauseEnteredForTest = true;
      await this.waitForTestPause(this.pendingEvalGapPauseResolversForTest);
    }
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
      // The topfi id lookup above opens a gap: a sub and a gift can share one rule and cooldown. If the
      // other one wrote the cooldown meanwhile, keep this event pending; the next tick evaluates it as cooldown.
      // The key is the one the decision would write. Test events never carry a cooldownWrite.
      if (decision.kind === "match" && decision.cooldownWrite && this.ctx.storage.sql.exec<{ until_ms: number }>(
        "SELECT until_ms FROM cooldown WHERE rule_id = ? AND scope_key = ?",
        decision.cooldownWrite.ruleId, decision.cooldownWrite.key
      ).toArray().some((entry) => entry.until_ms > now)) return;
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
      const cooldownPredecessor = cooldownScope && (decision.kind === "match" || decision.kind === "cooldown")
        ? this.earlierPendingCooldownEventBefore(current.event_type as EventType, cooldownScope, current.seq) ??
          this.waitingGiftBefore(current.event_type as EventType, [{ ruleId: decision.rule.id, scopeKey: cooldownScope }], current.seq)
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
      const payload = payloadWithPriorSub(this.ctx.storage.sql, current, now);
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

  private ruleSnapshotIsCurrent(eventType: string, rules: Rule[]): boolean {
    const ruleEventType = isEventType(eventType) ? ruleEventTypeFor(eventType) ?? eventType : eventType;
    type SnapshotRow = { id: number; record_id: string; revision: number; enabled: number; position: number;
      is_fallback: number; include_gifts: number };
    const read = (type: string): SnapshotRow[] => this.ctx.storage.sql.exec<SnapshotRow>(
      `SELECT id, record_id, revision, enabled, position, is_fallback, include_gifts FROM rule
       WHERE event_type = ? ORDER BY position, id`, type
    ).toArray();
    const rows = (type: string) => read(type).map((row) => ({ ...row, is_fallback: row.is_fallback === 1,
      include_gifts: row.include_gifts === 1 }));
    const current = rulesForEvaluation(ruleEventType, (type) => rows(type!));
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
}

function isEventSubType(value: EventType): boolean {
  return value.startsWith("channel.") || value.startsWith("stream.");
}
