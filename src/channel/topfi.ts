import { fixtureFor } from "../fixtures";
import { topfiFrameSource, type TopfiOverlayConfig } from "../stage";
import { decryptAesGcm, encryptAesGcm, type AesGcmEnvelope } from "../crypto";
import {
  MAX_ENVELOPE_BYTES, TOPFI_JOB_HOLD_GRACE_MS, TOPFI_MAX_AGE_MS, TOPFI_MAX_JOB_MS, TOPFI_POST_LIMIT,
  MAX_TOPFI_RESPONSE_BYTES, TOPFI_POST_TIMEOUT_MS, TOPFI_POST_WINDOW_MS,
  TOPFI_STATUS_TIMEOUT_MS, TOPFI_TYPES, buildEnvelope, classifyPost, nextBackoff, parseStatus,
  isValidTopfiJobId, normalizeTopfiReason, topfiEventId, topfiStageHoldDeadline, type TopfiPostResult, type TopfiStatus
} from "../topfi";
import type { EventSqlRow, TopfiSecret, SocketAttachment, ActionFetcher } from "./types";
import {
  getEventActor, isRecord, parseJson, parseAllowedHttpsOrigin, numberInRange, readGeneration, readAttachment,
  parseTokenEncryptionKeys, readLimitedResponseText, send, topfiApiEndpoint
} from "./helpers";
import { MAIN_OVERLAY, QUEUE_TTL_MS } from "./constants";
import { readOverlay } from "./overlays/read";
import { topfiOverlay, topfiSceneSize } from "./overlays/topfi";
import { ACTOR_MISSING, isChangeActor } from "./changes/actor";
import { changeSettings, recordNamed } from "./changes/element";
import { tryChange } from "./changes/record";
import type { ChangeActor } from "../shared/changes";
import { selectSocketOwner } from "./overlay-owner";
import { isReserved, socketOverlay, type AlertTarget } from "./delivery";
import { findLastDelegation, type LastDelegation } from "./last-delegation";
import {
  hasStoredTopfiSecret, removeTopfiCredentials, topfiDelegationEnabled, topfiSwitchGeneration, topfiWithdrawn,
  type TopfiCredentialContext
} from "./topfi-credentials";
import { ChannelBase } from "./base";

interface EncryptedTopfiSecret extends AesGcmEnvelope {
  kid: string;
}

type TopfiDispatchGuardReason = "disabled" | "origin_changed" | "unclear_deadline" | "event_changed" | "suspended";

class TopfiDispatchGuardError extends Error {
  constructor(readonly reason: TopfiDispatchGuardReason) {
    super(`topfi_dispatch_guard_${reason}`);
  }
}

type TopfiSecretInput =
  | { overlay_url: string; api_url: string; api_key: string }
  | { origin: string; apiKey: string; widgetKey: string };

/** The decrypted credentials, with the text they were read from: only while that is still stored do they count. */
export interface PreparedTopfi { stored: string; secret: TopfiSecret }

interface TopfiConfiguration {
  secret: TopfiSecret;
  version: number;
}

interface TopfiRequestRevalidation {
  configurationCurrent: boolean;
  eventCurrent: boolean;
  row: EventSqlRow | null;
}

interface TopfiStatusBody {
  ready?: boolean;
  reason?: TopfiStatusReason | null;
  busy?: boolean;
  budget?: { available: boolean };
  configured?: boolean;
  /** Also true for credentials that cannot be decrypted or used any more. */
  credentials_stored: boolean;
  enabled?: boolean;
  checking?: boolean;
  last?: { at: number; ready: boolean; reason: TopfiStatusReason | null; busy: boolean;
    budget: { available: boolean } } | null;
  warning?: { at: number; reason: string } | null;
  last_delegation: LastDelegation | null;
  error?: string;
  latency_ms?: number;
}

type TopfiStatusReason = "busy" | "no_widget" | "budget_exhausted" | "unavailable";

export abstract class ChannelTopfi extends ChannelBase {
  private observedTopfiPage: WebSocket | null = null;
  protected readonly autoResponseTimestampsForTest = new Map<number, Date | null>();
  private topfiPostSecretLookup = false;
  protected topfiPostSecretPauseEnabledForTest = false;
  protected topfiPostSecretPauseEnteredForTest = false;
  protected readonly topfiPostSecretPauseResolversForTest: Array<() => void> = [];
  protected topfiConfigurationSecretPauseEnabledForTest = false;
  protected topfiConfigurationSecretPauseEnteredForTest = false;
  protected readonly topfiConfigurationSecretPauseResolversForTest: Array<() => void> = [];
  protected topfiPostSendPauseEnabledForTest = false;
  protected topfiPostSendPauseEnteredForTest = false;
  protected readonly topfiPostSendPauseResolversForTest: Array<() => void> = [];
  private readonly earlyTopfiMessages = new Map<string, { at: number; value: Record<string, unknown> }>();

  protected abstract nextQueuedEvent(): EventSqlRow | null;
  protected abstract alertTargets(row: EventSqlRow): AlertTarget[];
  protected abstract buildAndSendReservedAlert(row: EventSqlRow, targets: AlertTarget[], deadlineAt: number, fetcher: typeof fetch): Promise<void>;
  protected abstract enforceQueueLimit(incomingSeq: number, priority: number, now: number): void;
  protected abstract expireQueueEvent(seq: number, now: number, reason?: string): void;

  async setTopfiSecret(secret: TopfiSecretInput, actor: ChangeActor): Promise<{ ok: boolean; error?: string }> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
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
    const changes = this.changeContext();
    const refused = tryChange(changes, () => {
      this.writeKv("topfi_secret", JSON.stringify({ kid: activeKey.kid, ...encrypted } satisfies EncryptedTopfiSecret));
      this.writeKv("topfi_secret_version", String(readGeneration(this.readKv("topfi_secret_version")) + 1));
      this.bumpTopfiOverlayConfigVersion();
      this.writeKv("topfi_last", "null");
      recordNamed(changes, { kind: "topfi_secret", key: "topfi", action: "update", actor, now: Date.now() });
    });
    if (refused) return refused;
    this.notifyTopfiOverlayConfigChanged();
    await this.nextWake();
    return { ok: true };
  }

  async removeTopfiSecret(actor: ChangeActor): Promise<{ ok: boolean; error?: string }> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    const stored = hasStoredTopfiSecret(this.readKv("topfi_secret"));
    if (stored || this.topfiDelegationEnabled()) {
      const changes = this.changeContext();
      const refused = tryChange(changes, () => changeSettings(changes, { groups: ["topfi"], action: "delete", actor,
        now: Date.now(), also: stored ? [{ kind: "topfi_secret", key: "topfi" }] : [] },
      () => { removeTopfiCredentials(this.topfiCredentialContext()); }));
      if (refused) return refused;
      this.notifyTopfiOverlayConfigChanged();
    }
    await this.nextWake();
    return { ok: true };
  }

  protected topfiCredentialContext(): TopfiCredentialContext {
    return { readKv: (key) => this.readKv(key), writeKv: (key, value) => { this.writeKv(key, value); },
      transaction: (run) => { this.ctx.storage.transactionSync(run); } };
  }

  private topfiOverlayConfigVersion(): number {
    return readGeneration(this.readKv("topfi_overlay_config_version"));
  }

  protected bumpTopfiOverlayConfigVersion(): number {
    const version = this.topfiOverlayConfigVersion() + 1;
    this.writeKv("topfi_overlay_config_version", String(version));
    return version;
  }

  /** The scene Topfi is in. */
  protected topfiOverlay(): string {
    return topfiOverlay(this.alertPlaceContext());
  }

  protected topfiSceneSize(): { w: number; h: number } {
    return topfiSceneSize(this.alertPlaceContext());
  }

  /**
   * Brings all open overlays in line with the settings of Topfi. Call it after every change of them, also of the scene it
   * is in, once the change is stored and the version of the config has been raised.
   *
   * Only one page gets the widget, but every open one may have embedded it when it was loaded. Topfi serves a single
   * widget, so the pages of other scenes have to drop it, and once there is none to show, all of them. The widget that
   * speaks the current job may be in any page of its scene: the stage state comes first, so each keeps its widget until
   * the job is over, at the latest until the deadline of the stage.
   *
   * With `prepared` the page gets its config before this returns. Without, or if the credentials are others by now, they
   * are decrypted first, and it comes a moment later.
   */
  protected notifyTopfiOverlayConfigChanged(prepared: PreparedTopfi | null = null): void {
    const hasWidget = this.topfiDelegationEnabled() && hasStoredTopfiSecret(this.readKv("topfi_secret"));
    const overlay = this.topfiOverlay();
    for (const socket of this.openOverlays()) {
      if (socketOverlay(socket) !== overlay) this.sendTopfiRemoval(socket);
      else if (!hasWidget) {
        this.sendTopfiState(socket);
        this.sendEmptyTopfiConfig(socket);
      }
    }
    if (!hasWidget) return;
    const previousPage = this.observedTopfiPage;
    const isReady = prepared !== null && prepared.stored === this.readKv("topfi_secret");
    const page = this.getOwner("overlay", !isReady);
    if (isReady && page) {
      if (page !== previousPage) this.sendTopfiState(page);
      this.sendComposedTopfiConfig(page, this.composeTopfiConfig(this.linkedOverlay(page), prepared.secret));
    } else if (page && page === previousPage) this.trackBackgroundWork(this.sendTopfiConfig(page));
  }

  /** What `notifyTopfiOverlayConfigChanged` needs to answer at once; null if there are no credentials or none to read. */
  protected async prepareTopfi(): Promise<PreparedTopfi | null> {
    const stored = this.readKv("topfi_secret");
    if (!stored) return null;
    try {
      const secret = await this.readTopfiSecret(true);
      return secret && { stored, secret };
    } catch { return null; }
  }

  private sendEmptyTopfiConfig(socket: WebSocket): void {
    send(socket, { t: "topfi_config", version: this.topfiOverlayConfigVersion(), src: null, scene: this.topfiSceneSize() });
  }

  /**
   * For a page outside the scene of Topfi, which may still show it from before it moved. It does not move during a job,
   * so there is none to wait for. Without any credentials so far no page can have a widget.
   */
  private sendTopfiRemoval(socket: WebSocket): void {
    if (this.topfiOverlayConfigVersion() === 0 && !hasStoredTopfiSecret(this.readKv("topfi_secret"))) return;
    send(socket, { t: "stage_clear" });
    this.sendEmptyTopfiConfig(socket);
  }

  /** What a page has to know of Topfi after its `hello`; it may have missed anything before. */
  protected sendTopfiHello(socket: WebSocket): void {
    if (socketOverlay(socket) !== this.topfiOverlay()) this.sendTopfiRemoval(socket);
    else if (this.isOwner(socket, "overlay", false)) {
      this.sendTopfiState(socket);
      this.trackBackgroundWork(this.sendTopfiConfig(socket));
    }
  }

  private openOverlays(): WebSocket[] {
    return this.getWebSockets("overlay").filter((socket) =>
      socket.readyState === WebSocket.OPEN && readAttachment(socket).helloAt > 0);
  }

  protected topfiDelegationEnabled(): boolean {
    return topfiDelegationEnabled(this.readKv("topfi"));
  }

  protected async sendTopfiConfig(socket: WebSocket): Promise<void> {
    if (!this.isOwner(socket, "overlay")) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const version = this.topfiOverlayConfigVersion();
      const config = await this.readTopfiOverlayConfig(this.linkedOverlay(socket));
      if (!this.isOwner(socket, "overlay")) return;
      if (version !== this.topfiOverlayConfigVersion()) continue;
      this.sendComposedTopfiConfig(socket, config);
      return;
    }
  }

  private sendComposedTopfiConfig(socket: WebSocket, config: TopfiOverlayConfig | null): void {
    send(socket, { t: "topfi_config", version: this.topfiOverlayConfigVersion(), src: config ? topfiFrameSource(config) : null,
      scene: this.topfiSceneSize() });
  }

  /** The link behind an open page, as `readTopfiOverlayConfig` takes it. */
  private linkedOverlay(socket: WebSocket): (channelId: string) => string | null {
    const linkId = readOverlay(this.alertPlaceContext(), socketOverlay(socket))?.linkId;
    if (linkId) return (channelId) => this.checkSceneLink(channelId, linkId);
    const generation = this.readLinkGenerations().overlay;
    return (channelId) => this.checkLink(channelId, "o", generation) ? MAIN_OVERLAY : null;
  }

  /** Topfi for the page behind the overlay link. Its address holds a key: null for every scene but the one it is in. */
  async overlayConfig(generation: number): Promise<TopfiOverlayConfig | null> {
    return this.readTopfiOverlayConfig((channelId) => this.checkLink(channelId, "o", generation) ? MAIN_OVERLAY : null);
  }

  /** `overlayConfig` for the link of a further scene. */
  async sceneOverlayConfig(linkId: string): Promise<TopfiOverlayConfig | null> {
    return this.readTopfiOverlayConfig((channelId) => this.checkSceneLink(channelId, linkId));
  }

  /** `linkedOverlay`: the scene the link opens now, or null. */
  private async readTopfiOverlayConfig(linkedOverlay: (channelId: string) => string | null): Promise<TopfiOverlayConfig | null> {
    if (!this.showsTopfi(linkedOverlay)) return null;
    const configVersion = this.topfiOverlayConfigVersion();
    const secret = await this.readTopfiSecret();
    return secret && configVersion === this.topfiOverlayConfigVersion() ? this.composeTopfiConfig(linkedOverlay, secret) : null;
  }

  private showsTopfi(linkedOverlay: (channelId: string) => string | null): boolean {
    const channelId = this.readKv("channel_id");
    return Boolean(channelId) && linkedOverlay(channelId!) === this.topfiOverlay() && this.topfiDelegationEnabled();
  }

  /** The part of `readTopfiOverlayConfig` that waits for nothing: all settings as they are now. */
  private composeTopfiConfig(linkedOverlay: (channelId: string) => string | null, secret: TopfiSecret): TopfiOverlayConfig | null {
    if (!this.showsTopfi(linkedOverlay)) return null;
    const topfi = parseJson(this.readKv("topfi")) as Record<string, unknown> | null;
    const embed = isRecord(topfi?.embed) ? topfi.embed : {};
    const x = numberInRange(embed.x, -4_000, 6_000) ? embed.x : 1_245;
    const foot = numberInRange(embed.foot, -4_000, 6_000) ? embed.foot : 818;
    const size = numberInRange(embed.size, 20, 6_000) ? embed.size : 510;
    const subtitles = typeof embed.subtitles === "boolean" ? embed.subtitles : true;
    return { overlayUrl: secret.overlayUrl, embed: { x, foot, size, subtitles }, scene: this.topfiSceneSize(),
      configVersion: this.topfiOverlayConfigVersion() };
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
    const lastDelegation = findLastDelegation(this.ctx.storage.sql);
    const credentialsStored = hasStoredTopfiSecret(this.readKv("topfi_secret"));
    if (!secret) return { status: 503, body: { configured: false, credentials_stored: credentialsStored, enabled, checking, error: "topfi_not_configured", last, warning,
      last_delegation: lastDelegation } };
    return { status: 200, body: { configured: true, credentials_stored: credentialsStored, enabled, checking, ready: last?.ready ?? false,
      reason: last?.reason ?? null, busy: last?.busy ?? false,
      budget: last?.budget ?? { available: false }, last, warning, last_delegation: lastDelegation } };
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
    const actor = getEventActor(event, "channel.subscribe");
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
         VALUES (?, ?, 'channel.subscribe', '1', ?, ?, ?, ?, ?, ?, 'queued', NULL,
          NULL, NULL, 0, 1, ?, 0, 0, ?, ?, NULL, ?, ?)` ,
        seq, messageId, eventId, actor.id, actor.login, actor.name, now, now, JSON.stringify({ isTest: true, runFx }), JSON.stringify(event),
        JSON.stringify(plan), JSON.stringify(trace), JSON.stringify([{ status: "queued", phase: null, at: now }])
      );
      this.enforceQueueLimit(seq, 0, now);
    });
    await this.nextWake(now);
    return { ok: true, eventId };
  }

  protected async finishTopfiWait(row: EventSqlRow, now: number, fetcher: ActionFetcher): Promise<void> {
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
      if (topfiWithdrawn(this.topfiCredentialContext(), topfiPlan.credential_version)) {
        await this.startLocalFallback(current, "disabled", now, now + 8_000, fetcher);
      } else this.finishTopfiFailure(current, "origin_changed");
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

  protected async readTopfiSecret(deferConfigurationSecretReadForTest = false): Promise<TopfiSecret | null> {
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

  protected persistTopfiIdForSelectedActions(seq: number, actions: unknown, eventId: string | null): void {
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
          if (!this.topfiDelegationEnabled()) throw new TopfiDispatchGuardError("disabled");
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

  private async handleTopfiDispatchGuardFailure(row: EventSqlRow, guardReason: TopfiDispatchGuardReason,
    now: number, fetcher: ActionFetcher, reservedPostAt?: number): Promise<void> {
    if (guardReason === "event_changed") return;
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
    /* Replaced credentials end the event, removed ones leave it to its fallback alert. */
    const reason = guardReason === "origin_changed" &&
      topfiWithdrawn(this.topfiCredentialContext(), topfi.credential_version) ? "disabled" : guardReason;
    const priorSendMayPlay = this.topfiHasUncertainDelivery(topfi) && current.deadline_at !== null &&
      current.deadline_at > Date.now();
    const waitingOnTopfi = current.phase === "wait_job" && current.deadline_at !== null &&
      current.deadline_at > Date.now();
    if (reason === "suspended") {
      this.finishTopfiFailure(current, reason);
      return;
    }
    /* Only the event on the stage can hand it over to its fallback alert. */
    if (reason === "disabled" && !priorSendMayPlay && current.deadline_at !== null) {
      if (waitingOnTopfi) {
        /* Without the credentials Topfi cannot be asked again, so the known end of the other job has to do. */
        this.setTopfiWaitRetry(current, guardReason === "origin_changed" ? current.deadline_at! : now);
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

  protected async processTopfi(now: number, fetcher: ActionFetcher): Promise<void> {
    try { await this.processTopfiStep(now, fetcher); }
    finally { await this.nextWake(now); }
  }

  protected async processTopfiStep(now: number, fetcher: ActionFetcher): Promise<void> {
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
      const switchGeneration = topfiSwitchGeneration(this.topfiCredentialContext());
      let result: { status: TopfiStatus; latencyMs: number; receivedAt: number } | null;
      try {
        result = await this.fetchTopfiStatus(configuration.secret,
          this.topfiRequestFetcher(configuration, null, fetcher, "contact"), TOPFI_STATUS_TIMEOUT_MS);
      } catch (error) {
        if (error instanceof TopfiDispatchGuardError) return;
        throw error;
      }
      const revalidation = await this.revalidateTopfiRequest(configuration);
      /* The request stays open, so the next tick asks again. */
      if (!revalidation.configurationCurrent ||
          topfiSwitchGeneration(this.topfiCredentialContext()) !== switchGeneration) return;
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
          const eventPayload = parseJson(currentQueued.payload);
          const envelope = buildEnvelope({ id: topfiId, type: currentQueued.event_type, occurredAt: currentQueued.occurred_at,
            payload: eventPayload, isTest: currentQueued.is_test === 1 });
          const options = parseJson(currentQueued.opts);
          const isReplay = Number.isSafeInteger(currentTopfiPlan.replay_of);
          const simulated = currentQueued.is_test === 1 && currentTopfiPlan.test_certain !== true &&
            (!isRecord(options) || options.runFx !== true);
          const precheck = !this.topfiDelegationEnabled() ? "disabled" : !secret ? "not_configured" :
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
            render.topfi = { state: "status", attempts: current.attempts };
            const result = this.ctx.storage.sql.exec(
              `UPDATE event SET status = 'delegating', phase = 'status', deadline_at = ?,
                 next_try_at = ?, plan = ?, render = ? WHERE seq = ? AND status = 'queued'`,
              deadlineAt, now,
              JSON.stringify(currentPlan), JSON.stringify(render), currentQueued.seq);
            return result.rowsWritten > 0;
          });
          if (!reserved) return;
          this.sendTopfiExpect(topfiId, null, deadlineAt);
          const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", currentQueued.seq).toArray()[0];
          if (row) await this.processTopfiStatusRow(row, configuration, now, fetcher);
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
      await this.handleTopfiDispatchGuardFailure(current, "origin_changed", now, fetcher);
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
    const switchGeneration = topfiSwitchGeneration(this.topfiCredentialContext());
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
      if (result?.status.busy && topfiWithdrawn(this.topfiCredentialContext(), configuration.version)) {
        /* The last answer before the removal names a running job: only its end counts, the fallback waits for it. */
        const value = parseJson(current.plan);
        const topfi = isRecord(value) && isRecord(value.topfi) ? value.topfi : {};
        this.enterTopfiWait(current, topfi, result.status, result.receivedAt, "fallback");
      } else await this.handleTopfiDispatchGuardFailure(current, "origin_changed", now, fetcher);
      return;
    }
    const statusCurrent = topfiSwitchGeneration(this.topfiCredentialContext()) === switchGeneration;
    if (!result) {
      if (statusCurrent) this.storeTopfiStatusFailure(Date.now(), configuration.version);
      if (phase === "status") {
        await this.startLocalFallback(current, "status_unclear", now, now + 8_000, fetcher);
      } else {
        this.setTopfiWaitRetry(current, now);
      }
      return;
    }
    if (statusCurrent) this.storeTopfiStatus(result.status, result.latencyMs, result.receivedAt, configuration.version);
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
    const envelope = buildEnvelope({ id, type: row.event_type, occurredAt: row.occurred_at, payload, isTest: row.is_test === 1 });
    if (!envelope || envelope.bytes > MAX_ENVELOPE_BYTES) {
      await this.startLocalFallback(row, "too_large", now, now + 8_000, fetcher);
      return;
    }
    const preflight = await this.revalidateTopfiRequest(configuration, row);
    if (!preflight.eventCurrent) return;
    if (!preflight.configurationCurrent) {
      if (preflight.row) await this.handleTopfiDispatchGuardFailure(preflight.row, "origin_changed", now, fetcher);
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
    /* After a withdrawal the answer still decides: a job that Topfi accepted may speak to its end. */
    if (!revalidation.configurationCurrent &&
        !topfiWithdrawn(this.topfiCredentialContext(), configuration.version)) {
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
      const updatedPlan = { ...plan, topfi: { ...topfi, sent_at: requestStartedAt, may_play_until: mayPlayUntilAt } };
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
      render.topfi = { state: completed ? "done" : "delegated", attempts: row.attempts, status: httpStatus,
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
      if ([400, 401, 413, 415].includes(httpStatus ?? 0) &&
          topfiPlan.credential_version === readGeneration(this.readKv("topfi_secret_version"))) {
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

  protected topfiRender(row: EventSqlRow, patch: Record<string, unknown>): Record<string, unknown> {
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
    const targets = this.alertTargets(row);
    const reserved = targets[0] ?? null;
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
      const render = this.topfiRender(current, { state: reserved ? "fallback" : "local", attempts: current.attempts,
        reason: safeTopfiReason(reason), fallback: true,
        ...(httpStatus !== undefined ? { status: httpStatus } : {}) });
      const status = reserved ? "playing" : "queued";
      const phase = reserved ? "prep" : null;
      const nextDeadline = reserved ? now + 10_000 : null;
      const result = this.ctx.storage.sql.exec(
        `UPDATE event SET status = ?, phase = ?, deadline_at = ?, next_try_at = NULL, owner_gen = ?,
           delivery_id = NULL, started_seen = 0, plan = ?, render = ?
         WHERE seq = ? AND status = ?`,
        status, phase, nextDeadline, reserved?.ownerGen ?? null, JSON.stringify(plan), JSON.stringify(render),
        current.seq, current.status);
      /* rowsWritten also counts index entries, so only zero means the row did not change. */
      if (result.rowsWritten === 0) return null;
      return this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", current.seq).toArray()[0]!;
    });
    this.sendTopfiClear();
    if (!updated || !isReserved(targets, this.alertTargets(updated))) return;
    await this.buildAndSendReservedAlert(updated, targets, deadlineAt, fetcher);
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

  /** Goes to every open overlay: any of them may still hold a withdrawn widget until the stage is free. */
  protected sendTopfiClear(): void {
    this.getOwner("overlay");
    for (const socket of this.openOverlays()) send(socket, { t: "stage_clear" });
  }

  protected sendTopfiState(socket: WebSocket): void {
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

  protected handleTopfiRelay(value: Record<string, unknown>): void {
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

  /**
   * The page of a scene, without any effect: the one its alerts, widgets and actions go to. Only pages of the scene
   * `overlay` count. For Topfi: `getOwner`.
   */
  protected findOwner(role: SocketAttachment["role"], overlay: string = MAIN_OVERLAY): WebSocket | null {
    return this.latestPage(role, this.getWebSockets(role).filter((socket) => socketOverlay(socket) === overlay));
  }

  protected latestPage(role: SocketAttachment["role"], sockets: WebSocket[]): WebSocket | null {
    return selectSocketOwner(sockets, role, Date.now(), (socket, helloAt) =>
      this.autoResponseTimestampsForTest.has(helloAt)
        ? this.autoResponseTimestampsForTest.get(helloAt) ?? null
        : this.ctx.getWebSocketAutoResponseTimestamp(socket));
  }

  /**
   * For the overlay the page that shows Topfi, in whichever scene that is. A page that has just become it gets the state
   * and the config, so call this wherever the channel hears from its pages or works with them: a change may come without any
   * message, when a page falls silent. With `syncOverlayOwner = false` the caller has to send both.
   */
  protected getOwner(role: SocketAttachment["role"], syncOverlayOwner = true): WebSocket | null {
    const owner = this.findOwner(role, role === "overlay" ? this.topfiOverlay() : MAIN_OVERLAY);
    if (role === "overlay" && owner !== this.observedTopfiPage) {
      this.observedTopfiPage = owner;
      if (owner && syncOverlayOwner) {
        this.sendTopfiState(owner);
        this.trackBackgroundWork(this.sendTopfiConfig(owner));
      }
    }
    return owner;
  }

  protected isOwner(socket: WebSocket, role: SocketAttachment["role"], syncOverlayOwner = true): boolean {
    return this.getOwner(role, syncOverlayOwner) === socket;
  }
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
