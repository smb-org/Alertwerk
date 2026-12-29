import { RULE_EVENT_TYPES, type AlertDocument, type RuleEventType } from "./shared/types";
import type { ChangeActor } from "./shared/changes";
import { isCounterName } from "./actions/counter";
import { DEFAULT_GOOGLE_TTS_VOICE } from "./shared/voice";
import { STARTER_COMPOSITIONS, createRaidAlertDocument } from "./composition-presets";
import { linkSocketRole, verifyLink } from "./crypto";
import { isValidTopfiJobId } from "./topfi";
import type {
  EventSqlRow, RuleSqlRow, AlarmWork, SocketAttachment,
  LinkGenerations, TickFetchBudget, ActionFetcher
} from "./channel/types";
import {
  isRecord, parseJson, isTwitchId, isSocketRole,
  eventSubTypesChanged, standardDocument,
  closeSocket, readAttachment, parseTokenEncryptionKeys,
  reboundStoredDecisionTrace
} from "./channel/helpers";
import {
  MAIN_OVERLAY, QUEUE_TTL_MS,
  EVENTSUB_RECONCILE_DELAYS, CLEANUP_INTERVAL_MS, TOKEN_REVALIDATION_INTERVAL_MS,
  SUB_NOTICE_TTL_MS,
  PENDING_EVAL_WAKE_SQL, ACCOUNT_AGE_CACHE_TTL_MS,
  PENDING_EVAL_TTL_MS, LIVE_STATE_REFRESH_MS, SEEN_ID_TTL_MS, USER_CACHE_TTL_MS, ROLE_CACHE_TTL_MS
} from "./channel/constants";
import {
  MIGRATION10_AUX_RECONCILE_KEY, SCHEMA_TOLERATED_VERSION,
  runVersionedMigrations, MIGRATIONS
} from "./channel/schema";
import { dropExpiredGiftHints } from "./channel/gift-recipient";
import { dropExpiredResubHints } from "./channel/prior-sub";
import { ACTOR_MISSING, isChangeActor } from "./channel/changes/actor";
import { nextChatSlotAt, retryChatRules } from "./channel/changes/chat-activation";
import { isMediaPurgeDue, nextChangeDueAt, purgeDueMedia, trimDueChanges } from "./channel/changes/cleanup";
import { cleanUpUploads, isUploadCleanupDue, nextUploadCleanupAt } from "./channel/media-upload";
import { recordNamed } from "./channel/changes/element";
import { changeErrorResponse, tryChange, type ChangeRefusal } from "./channel/changes/record";
import { recordFallbackTrash } from "./channel/changes/trash";
import { isValidCaps, knownCaps, overlayOrderOutdated, overlayTrimOutdated } from "./channel/overlay-caps";
import { findLatestAlert } from "./channel/latest-alert";
import { liveReportAt, reportLiveState, type LiveReportContext } from "./channel/live-report";
import { hideDueWidgets, nextWidgetDueAt, sendWidgets } from "./channel/widgets/live";
import { dropUnusedSevenTv, nextSevenTvAt, refreshSevenTv } from "./channel/widgets/seventv";
import { socketOverlay } from "./channel/delivery";
import { ChannelTestHooks } from "./channel/test-hooks";
export { SUB_NOTICE_HOLD_MS, SUB_NOTICE_TTL_MS, EVENT_VERSIONS } from "./channel/constants";
export { runVersionedMigrations } from "./channel/schema";
export type { AlarmWork } from "./channel/types";
export { parseAllowedHttpsOrigin } from "./channel/helpers";
export { retryEpochInvalidation } from "./channel/base";
export type { StageHolderRow } from "./channel/base";
export { socketAutoResponseIsFresh } from "./channel/overlay-owner";
export { decryptTopfiSecret } from "./channel/topfi";
export {
  EVENTSUB_RECONCILE_LEASE_TTL_MS, eventSubGenerationsMatch, removeEventSubIds,
  runSuspensionUnderEventSubLease, reconcileLocalEventSubChatSlot
} from "./channel/eventsub";
export type { SuspensionResult } from "./channel/eventsub";
export {
  SUB_SWITCH_GRACE_MS, SUB_SNAPSHOT_INTERVAL_MS, SUB_SNAPSHOT_RETRY_MS, SUB_SNAPSHOT_PAGES_PER_TICK
} from "./channel/subscriptions";

const SUB_MERGE_TTL_MS = 5 * 60_000;
const RECENT_TTL_MS = 24 * 60 * 60_000;
export const SUB_STATE_ENDED_TTL_MS = 60 * 60_000;
const EVENT_TYPES_TO_SEED: RuleEventType[] = [...RULE_EVENT_TYPES];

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

export function computeNextAlarm(now: number, work: AlarmWork): number | null {
  const candidates: number[] = [];
  addCandidate(candidates, work.holderDeadline);
  addCandidate(candidates, work.followWaveEnd);
  addCandidate(candidates, work.retryAt);
  addCandidate(candidates, work.fxAt);
  addCandidate(candidates, work.cleanupAt);
  addCandidate(candidates, work.prefetchAt);
  addCandidate(candidates, work.widgetHideAt);
  if (work.hasPendingEval) candidates.push(now);
  if (work.queued?.oldestReceivedAt != null) {
    if (work.queued.deliverable) candidates.push(now);
    addCandidate(candidates, work.queued.expiresAt);
    candidates.push(work.queued.oldestReceivedAt + QUEUE_TTL_MS);
  }
  return candidates.length === 0 ? null : Math.max(now, Math.min(...candidates));
}

export class ChannelObject extends ChannelTestHooks {
  protected readonly appTokenOnly: boolean;
  private readonly handledWebSocketCloses = new WeakSet<WebSocket>();
  /** Deletes files from R2, of media and of uploads. Only one runs at a time. */
  private mediaPurgeTask: Promise<void> | null = null;
  /** Fetches the emotes of 7TV. While it runs no other one is due, not even for a new widget; its end plans the alarm again. */
  private sevenTvTask: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.appTokenOnly = ctx.id.name === "application";
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.runMigrations();
      // At every start, not only after a migration: a rollback keeps the schema and deletes media without an entry.
      recordFallbackTrash(this.changeContext(), Date.now());
      if (this.appTokenOnly) return;
      await this.refreshOverlayTokens();
      // Before anything can be sent: the alarm for these may have been missed. Pages can still be connected from before.
      if (hideDueWidgets(this.changeContext(), Date.now()) > 0) this.notifyWidgets();
      await this.ensureSeeded();
      this.invalidateRuleCache();
      const channelId = this.readKv("channel_id");
      if (channelId) await this.refreshOverlayMediaToken(channelId);
      if (channelId && this.isActivated() && !this.isSuspended()) await this.schedulePendingAuxEventSubReconcile(false);
      this.scheduleWidgetModerationReconcile();
      // Any request may wake the object, even a status poll, so the start only plans. The overlay owner is synced by
      // the first call that works with it.
      await this.nextWake(Date.now(), false);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      try { return await this.handleRulesCrud(request); } catch (error) {
        const refused = changeErrorResponse(error);
        if (refused) return refused;
        throw error;
      } finally { await this.planNewEntries(); }
    }
    const url = new URL(request.url);
    const role = url.searchParams.get("r");
    const overlay = isSocketRole(role) ? await this.requestOverlay(request, role) : null;
    if (!isSocketRole(role) || overlay === null) return new Response(null, { status: 404 });
    const counter = role === "goal" ? url.searchParams.get("c") : null;
    if (counter !== null && !isCounterName(counter)) return new Response(null, { status: 404 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, helloAt: 0, ownerGen: 0, counter,
      ...(overlay === MAIN_OVERLAY ? {} : { overlay }) } satisfies SocketAttachment);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "alertwerk.v1" }
    });
  }

  override async alarm(): Promise<void> {
    await this.runAlarmWithDeadline(8_000);
  }

  protected runAlarmWithDeadline(deadlineMs: number): Promise<void> {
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

  private async alarmTick(fetcher: ActionFetcher, budget: TickFetchBudget): Promise<void> {
    if (this.env.TEST_MODE === "1" && this.readKv("test_alarm_suppressed") === "true") {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    // Before any network work, and also while a suspension is unfinished.
    if (hideDueWidgets(this.changeContext(), now) > 0) this.notifyWidgets();
    await this.retryPendingEpochInvalidation();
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
      try { await this.retryChatRules(now); this.cleanUpChanges(now); } finally { await this.nextWake(); }
      return;
    }
    const actionDeadlineAt = budget.deadlineAt;
    try {
      // Before any network work, and before the tick can dispatch the alert the overlay should have loaded.
      this.prefetchIfDue();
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
        await reportLiveState(this.liveReportContext(), Date.now());
        const validatedAt = Number(this.readKv("user_token_validated_at")) || 0;
        const cleanupAt = tokenCheckCompleted && validatedAt > 0
          ? Math.max(Date.now(), validatedAt + TOKEN_REVALIDATION_INTERVAL_MS)
          : Date.now() + CLEANUP_INTERVAL_MS;
        this.writeKv("cleanup_next_at", String(cleanupAt));
      };
      await Promise.allSettled([
        Promise.resolve().then(() => this.processPendingEvaluations(Date.now(), fetcher, budget))
          .finally(() => this.prefetchIfDue()),
        Promise.resolve().then(() => this.processFx(Date.now(), actionDeadlineAt, fetcher, budget)),
        Promise.resolve().then(() => this.processQueuedAlert(Date.now(), actionDeadlineAt, fetcher)),
        Promise.resolve().then(() => this.processTopfi(Date.now(), fetcher)),
        Promise.resolve().then(() => this.retryChatRules(Date.now())),
        Promise.resolve().then(maintenance)
      ]);
      this.scheduleSubSnapshotRefresh(Date.now(), fetcher, budget);
    } finally {
      // After the alerts of this tick, and also if something above failed: what stays due would wake the channel at once.
      try {
        this.cleanUpChanges(Date.now());
        this.refreshSevenTvEmotes(Date.now());
      } finally { await this.nextWake(Date.now()); }
    }
  }

  /** Restored rules for chat that wait for their slot. */
  private retryChatRules(now: number): Promise<void> {
    return retryChatRules(this.chatActivationContext(), this.env.DIRECTORY.getByName("directory"), this.readKv("channel_id"), now);
  }

  /**
   * Removes what has expired from the history and the trash, and what uploads left behind. Files are deleted in a task of
   * their own, because the next alarm, which may have an alert to send, waits for the end of this one, and R2 cannot be
   * cancelled.
   */
  private cleanUpChanges(now: number): void {
    const changes = this.changeContext();
    trimDueChanges(changes, now);
    if (this.mediaPurgeTask) return;
    const isPurgeDue = isMediaPurgeDue(changes, now);
    const areUploadsDue = isUploadCleanupDue(changes, now);
    if (!isPurgeDue && !areUploadsDue) return;
    // Side by side, each with its own deadline, so neither waits for the other.
    const task = Promise.allSettled([
      isPurgeDue ? purgeDueMedia(changes, this.env.MEDIA, now) : undefined,
      areUploadsDue ? cleanUpUploads(changes, this.env.MEDIA, now) : undefined
    ]).then(async () => {
      this.mediaPurgeTask = null;
      await this.nextWake();
    });
    this.mediaPurgeTask = task;
    this.trackBackgroundWork(task);
  }

  /** In a task of its own for the same reason as above, and with its own deadline instead of that of the tick. */
  private refreshSevenTvEmotes(now: number): void {
    const widgets = this.widgetContext();
    dropUnusedSevenTv(widgets);
    const dueAt = nextSevenTvAt(widgets, now);
    if (this.sevenTvTask || dueAt === null || dueAt > now) return;
    const task = refreshSevenTv({ ...widgets, fetcher: this.fetcher }, now).catch((error: unknown) => {
      console.error(`seventv_refresh_failed: ${error instanceof Error ? error.name : "unknown"}`);
    }).then(async () => {
      this.sevenTvTask = null;
      await this.nextWake();
    });
    this.sevenTvTask = task;
    this.trackBackgroundWork(task);
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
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
        if (!this.isPageOfItsScene(socket)) {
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
    // `getOwner` for a page of any scene and before its `helloAt` moves: it keeps Topfi in sync.
    const owner = this.getOwner(attachment.role);
    const overlay = socketOverlay(socket);
    const wasOwner = (overlay === MAIN_OVERLAY ? owner : this.findOwner(attachment.role, overlay)) === socket;
    attachment.helloAt = Math.max(Date.now(), latestHello + 1);
    const caps = attachment.role === "overlay" ? knownCaps(value.caps) : [];
    if (caps.length > 0) attachment.caps = caps; else delete attachment.caps;
    const persistedGeneration = Number(this.readKv(`${attachment.role}_owner_gen`)) || 0;
    if (!wasOwner) {
      attachment.ownerGen = Math.max(latestGeneration, persistedGeneration) + 1;
      delete attachment.prefetchKey;
      this.prefetchAttempted.delete(socket);
    }
    // Never back: the page of one scene may say hello again while another scene already has a higher generation.
    this.writeKv(`${attachment.role}_owner_gen`, String(Math.max(attachment.ownerGen, persistedGeneration)));
    socket.serializeAttachment(attachment);
    if (attachment.role === "overlay" && this.isOwner(socket, "overlay", false)) {
      this.sendTopfiState(socket);
      this.trackBackgroundWork(this.sendTopfiConfig(socket));
    }
    // Widgets are only in the first scene yet, and their images carry its token.
    if (attachment.role === "overlay" && overlay === MAIN_OVERLAY) sendWidgets(this.widgetContext(), socket);
    if (attachment.role === "goal" && attachment.counter) this.sendCounterToSocket(socket, attachment.counter);
    this.trackBackgroundWork(this.nextWake());
  }

  override webSocketClose(socket: WebSocket): void {
    if (this.handledWebSocketCloses.has(socket)) return;
    this.handledWebSocketCloses.add(socket);
    const attachment = readAttachment(socket);
    this.autoResponseTimestampsForTest.delete(attachment.helloAt);
    if (attachment.role === "overlay") this.getOwner("overlay");
    this.trackBackgroundWork(this.nextWake());
  }

  override webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "socket_error"); } catch { /* The socket may already be closed. */ }
    this.trackBackgroundWork(this.nextWake());
  }

  /**
   * Lets an invited channel be configured before its owner authorizes it: stores the channel id (needed for
   * media keys and the overlay media token) and keeps the channel inactive. No EventSub, no token use.
   * Overlay and goal links work from here on, for test alerts.
   * `activate` later keeps all prepared data.
   */
  async prepare(channelId: string): Promise<boolean> {
    if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
    if (this.isSuspended()) return false;
    const current = this.readKv("channel_id");
    if (current && current !== channelId) throw new Error("channel_id_mismatch");
    // Also for channels prepared before this marker existed. Only the Directory's "invited" channels come here.
    if (!this.isActivated() && this.readKv("awaiting_authorization") !== "true") {
      this.writeKv("awaiting_authorization", "true");
    }
    if (current) return true;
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
    this.applySubscriptionCoverageChange(Date.now(), () => {
      this.writeKv("channel_active", "true");
      this.writeKv("awaiting_authorization", "false");
    }, { forceStale: wasReactivated });
    if (this.readKv("link_gen") === null) {
      this.writeKv("link_gen", JSON.stringify({ overlay: 0, goal: 0 } satisfies LinkGenerations));
    }
    await this.refreshOverlayMediaToken(channelId);
    if (storedToken) await this.refreshLiveState(Date.now());
    await this.nextWake();
    return true;
  }

  /** The new generation, null for a channel without links, or the code of an error. */
  async rotateLink(role: SocketAttachment["role"], actor: ChangeActor):
      Promise<number | "actor_missing" | ChangeRefusal["error"] | null> {
    if (!isChangeActor(actor)) return ACTOR_MISSING.error;
    const channelId = this.readKv("channel_id");
    if (!channelId || !isSocketRole(role) || this.isSuspended()) return null;
    const generations = this.readLinkGenerations();
    generations[role] += 1;
    const changes = this.changeContext();
    const refused = tryChange(changes, () => {
      this.writeKv("link_gen", JSON.stringify(generations));
      recordNamed(changes, { kind: "link", key: role, action: "rotate", actor, now: Date.now() });
    });
    if (refused) return refused.error;
    // Pages of further scenes have the same role, but a link of their own.
    for (const socket of this.ctx.getWebSockets(role)) {
      if (socketOverlay(socket) === MAIN_OVERLAY) closeSocket(socket, "link_rotated");
    }
    if (role === "overlay") await this.refreshOverlayMediaToken(channelId);
    return generations[role];
  }

  async actionStatus(): Promise<{ configured: Record<string, boolean>; unconfigured: string[];
    last_greet: { at: number; kind: string; reason: string | null } | null; greet_failure_reason: string | null;
    live_since: number | null; overlay_socket: { connected: boolean; count: number; ready: boolean; trim_outdated: boolean; order_outdated: boolean };
    queue_size: number; last_alert: { at: number; type: string } | null }> {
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
    const overlayOwner = this.findOwner("overlay");
    return {
      configured,
      unconfigured: Object.entries(configured).filter(([, ready]) => !ready).map(([key]) => key),
      last_greet: lastGreet,
      greet_failure_reason: lastGreet?.reason ?? null,
      live_since: liveSince,
      overlay_socket: { connected: overlaySocketCount > 0, count: overlaySocketCount,
        ready: overlayOwner !== null,
        trim_outdated: overlayTrimOutdated(this.ctx.storage.sql, overlayOwner),
        order_outdated: overlayOrderOutdated(this.ctx.storage.sql, overlayOwner) },
      queue_size: queueSize,
      last_alert: findLatestAlert(this.ctx.storage.sql)
    };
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

  protected runMigrations(): boolean {
    const kvExists = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'"
    ).toArray().length > 0;
    const storedVersion = Number(kvExists ? this.readKv("schema_version") ?? 0 : 0);
    if (!Number.isSafeInteger(storedVersion) || storedVersion < 0 || storedVersion > SCHEMA_TOLERATED_VERSION) {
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

  private liveReportContext(): LiveReportContext {
    return {
      readKv: (key) => this.readKv(key),
      writeKv: (key, value) => this.writeKv(key, value),
      openSessionStartedAt: () => this.ctx.storage.sql.exec<{ started_at: number }>(
        "SELECT started_at FROM session WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
      ).toArray()[0]?.started_at ?? null,
      active: () => this.isActivated(),
      directory: () => this.env.DIRECTORY.getByName("directory")
    };
  }

  /** Wakes the scheduler for a new event. A running tick may hang on the network, so it does not wait for its end. */
  protected async wakeForNewEvent(now: number): Promise<void> {
    await this.nextWake(now);
    if (!this.activeAlarmWork || !this.prefetchTarget(now)) return;
    // Own task: the webhook is answered first.
    this.trackBackgroundWork(new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => this.prefetchIfDue()));
  }

  /** Plans the next alarm. With `syncOwner = false`, only for the constructor, it sends nothing to the overlay owner. */
  protected async nextWake(now = Date.now(), syncOwner = true): Promise<void> {
    this.unplannedEntries.exist = false;
    if (this.env.TEST_MODE === "1" && this.readKv("test_alarm_suppressed") === "true") {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const isPurging = this.mediaPurgeTask !== null;
    const changeDueAt = Math.min(nextChangeDueAt(this.changeContext(), now, isPurging) ?? Number.POSITIVE_INFINITY,
      nextUploadCleanupAt(this.changeContext(), now, isPurging) ?? Number.POSITIVE_INFINITY);
    const chatSlotAt = nextChatSlotAt(this.changeContext()) ?? Number.POSITIVE_INFINITY;
    const widgetHideAt = nextWidgetDueAt(this.changeContext());
    if (this.isSuspended()) {
      // Nothing but unfinished work of the suspension, widgets that are shown until it is done, what expires in the history
      // and the trash, leftovers of uploads, and rules that wait for a slot they cannot get any more.
      const next = Math.min(changeDueAt, chatSlotAt, widgetHideAt ?? Number.POSITIVE_INFINITY,
        this.isSuspensionCleanupPending() ? now + EVENTSUB_RECONCILE_DELAYS[0]!
        : this.hasPendingEpochInvalidation() ? now + CLEANUP_INTERVAL_MS : Number.POSITIVE_INFINITY);
      if (Number.isFinite(next)) await this.ctx.storage.setAlarm(Math.max(now, next));
      else await this.ctx.storage.deleteAlarm();
      return;
    }
    const holder = this.readStageHolder();
    const queue = this.queuedWork(syncOwner);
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
    // Without activation `refreshLiveState` does nothing, so an old state must not wake the channel again and again.
    const stateRefreshAt = !this.isActivated() ? Number.POSITIVE_INFINITY : Math.max(fetchedAt === null ? now + CLEANUP_INTERVAL_MS : fetchedAt + LIVE_STATE_REFRESH_MS,
      Number(this.readKv("channel_state_refresh_retry_at")) || 0);
    const snapshotAt = this.subSnapshotTask ? null : this.subSnapshotNextAt(now);
    const cleanupAt = Math.min(Number(this.readKv("cleanup_next_at")) || now + CLEANUP_INTERVAL_MS,
      typeof pendingExpiry === "number" ? pendingExpiry : Number.POSITIVE_INFINITY,
      typeof pendingDue === "number" && pendingDue > now ? pendingDue : Number.POSITIVE_INFINITY,
      snapshotAt ?? Number.POSITIVE_INFINITY, stateRefreshAt, changeDueAt);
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
      topfiCheckAt ?? Number.POSITIVE_INFINITY,
      chatSlotAt,
      (this.sevenTvTask ? null : nextSevenTvAt(this.widgetContext(), now)) ?? Number.POSITIVE_INFINITY,
      liveReportAt(this.liveReportContext(), now) ?? Number.POSITIVE_INFINITY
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
      cleanupAt,
      prefetchAt: this.prefetchTarget(now, syncOwner) ? now : null,
      widgetHideAt
    });
    if (next == null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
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
      dropExpiredResubHints(this.ctx.storage.sql, now);
      dropExpiredGiftHints(this.ctx.storage.sql, now);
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

  /** The scene of a page that opens a socket, only ever from its checked link; for a goal page `main`. Null: no access. */
  private async requestOverlay(request: Request, role: SocketAttachment["role"]): Promise<string | null> {
    const requested = request.headers.get("Sec-WebSocket-Protocol")?.split(",").map((part) => part.trim()) ?? [];
    if (!requested.includes("alertwerk.v1")) return null;
    const token = requested.find((part) => part.startsWith("tok."))?.slice(4);
    if (!this.env.LINK_KEY || this.env.LINK_KEY.length < 32 || !token) return null;
    const verified = await verifyLink(this.env.LINK_KEY, token);
    if (!verified || linkSocketRole(verified.role) !== role) return null;
    if (verified.role === "s") return this.checkSceneLink(verified.channelId, verified.linkId);
    return this.checkLink(verified.channelId, verified.role, verified.generation) ? MAIN_OVERLAY : null;
  }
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
  if (value.caps !== undefined && !isValidCaps(value.caps)) return false;
  if (!Number.isSafeInteger(value.w) || !Number.isSafeInteger(value.h) ||
      (value.w as number) < 1 || (value.w as number) > 4_096 ||
      (value.h as number) < 1 || (value.h as number) > 4_096) return false;
  return true;
}

function addCandidate(values: number[], value: number | null | undefined): void {
  if (typeof value === "number" && Number.isFinite(value)) values.push(value);
}

function isRulePlaybackAction(value: unknown): boolean {
  return isRecord(value) && (value.type === "alert" || value.type === "topfi");
}
