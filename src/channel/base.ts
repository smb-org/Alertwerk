import { DurableObject } from "cloudflare:workers";
import type {
  EventStatus, EventType, Rule, RuleAction, RuleChoice, RuleConditions, RuleEventType
} from "../shared/types";
import { matchesBlockTerms } from "../text-policy";
import { decryptAesGcm, encryptAesGcm, isLinkId, type AesGcmEnvelope, type LinkRole } from "../crypto";
import {
  createAppAccessToken, getUserByLogin, getUsers, getUsersByLogins, refreshUserToken, validateUserToken,
  OAUTH_REQUIRED_SCOPES, type UserToken
} from "../twitch";
import type {
  RuleSqlRow, TopfiSecret, SocketAttachment, LinkGenerations, TickFetchBudget, ActionFetcher, EventActor
} from "./types";
import {
  isRecord, parseJson, isTwitchId, parseAllowedHttpsOrigin, numberInRange, readGeneration,
  parseTokenEncryptionKeys, topfiApiEndpoint
} from "./helpers";
import { MAIN_OVERLAY, TOKEN_REVALIDATION_INTERVAL_MS, REMOTE_FETCH_CONCURRENCY } from "./constants";
import type { DeliveryOverlay } from "./delivery";
import { enabledOverlayKeys, planOverlays, type AlertPlaceContext, type PlacedAlert } from "./overlays/alert-places";
import { overlayByLink, readOverlayLinks } from "./overlays/read";
import { overlayTokenOf, refreshOverlayTokens, type OverlayTokens } from "./overlays/tokens";
import { ACTOR_MISSING, isChangeActor, systemActor } from "./changes/actor";
import type { ChangeContext, MediaDueCache, UnplannedEntries } from "./changes/context";
import { recordNamed } from "./changes/element";
import { tryChange, type ChangeRefusal } from "./changes/record";
import type { ChangeActor } from "../shared/changes";
import { rulesForEvaluation } from "../shared/gift-rules";
import { isServableMedia } from "./changes/trash";

export interface StageHolderRow {
  [key: string]: string | number | null;
  seq: number;
  status: EventStatus;
  phase: string | null;
  deadline_at: number;
}

interface EncryptedToken extends AesGcmEnvelope {
  kid: string;
}

interface StoredAppToken {
  accessToken: string;
  expiresAt: number;
  clientId: string;
}

interface TestFetchRequestGate {
  path: string;
  entered: Promise<void>;
  resolveEntered(): void;
  enteredState: boolean;
  release: Promise<void>;
  resolveRelease(): void;
}

export async function retryEpochInvalidation(bump: () => Promise<number>, clear: () => void): Promise<boolean> {
  try {
    const epoch = await bump();
    if (!Number.isSafeInteger(epoch) || epoch < 1) return false;
    clear();
    return true;
  } catch { return false; }
}

export abstract class ChannelBase extends DurableObject<Env> {
  private readonly appTokenPromises = new Map<typeof fetch, Promise<string>>();
  private userTokenPromise: Promise<string> | null = null;
  private userTokenPromiseFetcher: typeof fetch | null = null;
  private userRefreshPromise: Promise<UserToken> | null = null;
  private userRefreshPromiseFetcher: typeof fetch | null = null;
  protected overlayMediaTokenWrites = 0;
  private readonly overlayTokens: OverlayTokens = new Map();
  private chatRulesCache: Rule[] | null = null;
  /** Whether a widget needs the chat; null to read it again. Only `widgetsWantChat` fills it. */
  protected widgetChatWanted: boolean | null = null;
  private readonly mediaDue: MediaDueCache = {};
  protected readonly unplannedEntries: UnplannedEntries = {};
  protected fetchFixtures: Array<{ path?: string; bodyIncludes?: string; status?: number; body?: unknown; headers?: Record<string, string>;
    text?: string; error?: string; delayMs?: number }> = [];
  protected readonly testFetchRequestGates: TestFetchRequestGate[] = [];
  protected testFetchRequestGateAborted = false;
  protected readonly fetchCalls: Array<{ url: string; method: string; headers: Record<string, string>; body: string;
    redirect?: RequestRedirect; topfiApiKeyMatchesSecret?: boolean }> = [];
  protected testTokenRequestCount = 0;
  protected actionEnvOverrides: Record<string, string | null> = {};
  protected topfiStatusPauseEnabledForTest = false;
  protected topfiStatusPauseEnteredForTest = false;
  protected readonly topfiStatusPauseResolversForTest: Array<() => void> = [];
  protected topfiPostResponsePauseEnabledForTest = false;
  protected topfiPostResponsePauseEnteredForTest = false;
  protected readonly topfiPostResponsePauseResolversForTest: Array<() => void> = [];
  protected pendingEvalGapPauseEnabledForTest = false;
  protected pendingEvalGapPauseEnteredForTest = false;
  protected readonly pendingEvalGapPauseResolversForTest: Array<() => void> = [];
  protected userAccessTokenOverrideForTest: string | null = null;
  protected deliveryOverlaysOverrideForTest: DeliveryOverlay[] | null = null;
  protected readonly pendingBackgroundWork = new Set<Promise<unknown>>();
  protected fetcher: ActionFetcher = (input, init, beforeDispatch) =>
    this.fetchActionNetwork(input, init, undefined, beforeDispatch);

  abstract setEventSubSyncStatus(value: Record<string, unknown>): void;
  protected abstract nextWake(now?: number, syncOwner?: boolean): Promise<void>;
  protected abstract wakeForNewEvent(now: number): Promise<void>;
  protected abstract readTopfiSecret(deferConfigurationSecretReadForTest?: boolean): Promise<TopfiSecret | null>;

  protected readRules(type: EventType | RuleEventType | null): Rule[] {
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

  /** Rules in checking order. Gifts also check flagged sub rules; the merged positions never go back to the database. */
  protected evaluationRules(type: EventType | RuleEventType | null): Rule[] {
    return rulesForEvaluation(type, (ruleType) => this.readRules(ruleType as EventType | RuleEventType | null));
  }

  protected ruleFromRow(row: RuleSqlRow): Rule {
    return {
      id: row.id, record_id: row.record_id, event_type: row.event_type as RuleEventType, position: row.position,
      enabled: row.enabled === 1,
      name: row.name,
      conditions: parseJson(row.conditions) as RuleConditions,
      text_override: row.text_override,
      cooldown_s: row.cooldown_s, cooldown_scope: row.cooldown_scope, priority: row.priority as 0 | 1,
      is_fallback: row.is_fallback === 1, is_legacy_fallback: row.is_legacy_fallback === 1,
      include_gifts: row.include_gifts === 1,
      always_actions: parseJson(row.always_actions) as RuleAction[],
      choices: parseJson(row.choices) as RuleChoice[], needs_remote: row.needs_remote === 1,
      tts_user_text: row.tts_user_text === null ? null : row.tts_user_text === 1,
      updated_at: row.updated_at, revision: row.revision,
      activation: row.activation_revision === row.revision && (row.activation_state === "pending" || row.activation_state === "failed")
        ? row.activation_state : null
    };
  }

  /** Call it after every change of rules, and after everything that adds or removes a widget. */
  protected invalidateRuleCache(): void {
    this.chatRulesCache = null;
    this.widgetChatWanted = null;
    this.readRules("channel.chat.message");
  }

  protected bumpChatRuleRevision(): void {
    this.writeKv("chat_rule_revision", String(readGeneration(this.readKv("chat_rule_revision")) + 1));
  }

  protected trackBackgroundWork(work: Promise<unknown>): void {
    this.pendingBackgroundWork.add(work);
    void work.then(() => this.pendingBackgroundWork.delete(work), () => this.pendingBackgroundWork.delete(work));
    this.ctx.waitUntil(work);
  }

  async getStageHolder(): Promise<StageHolderRow | null> {
    return this.readStageHolder();
  }

  /** With a media key the link must also be allowed to read that file, so that one call answers a media request. */
  checkLink(channelId: string, role: LinkRole, generation: number, mediaKey?: string): boolean {
    if (!isTwitchId(channelId) || channelId !== this.readKv("channel_id") || !this.isLinkable()) return false;
    if (!Number.isSafeInteger(generation) || generation < 0) return false;
    const name = linkRoleName(role);
    return name !== null && this.readLinkGenerations()[name] === generation &&
      (mediaKey === undefined || this.mediaIsServable(mediaKey));
  }

  /** `checkLink` for the link of a further scene: the key of the scene, or null if the link opens nothing. */
  checkSceneLink(channelId: string, linkId: string, mediaKey?: string): string | null {
    if (!isTwitchId(channelId) || channelId !== this.readKv("channel_id") || !this.isLinkable()) return null;
    if (!isLinkId(linkId) || mediaKey !== undefined && !this.mediaIsServable(mediaKey)) return null;
    return overlayByLink({ sql: this.ctx.storage.sql }, linkId);
  }

  /** Apart from `checkLink`, which refuses a channel without usable links: its dashboard still shows its media. */
  mediaIsServable(key: string): boolean {
    return isServableMedia({ sql: this.ctx.storage.sql }, key);
  }

  getLinkGenerations(): LinkGenerations {
    return this.readLinkGenerations();
  }

  /** Secret: for the Worker, which signs the addresses of the further scenes with these ids. Never put them into an answer. */
  getOverlayLinks(): Array<{ key: string; linkId: string }> {
    return readOverlayLinks({ sql: this.ctx.storage.sql });
  }

  /** Call it after every change of scenes: until then a new scene, or one with a new link, has no media token. */
  protected refreshOverlayTokens(): Promise<void> {
    const linkKey = this.env.LINK_KEY && this.env.LINK_KEY.length >= 32 ? this.env.LINK_KEY : null;
    return refreshOverlayTokens({ sql: this.ctx.storage.sql }, this.overlayTokens, linkKey, this.readKv("channel_id"));
  }

  /** The token for the media addresses of a scene. Only for its own pages, never for those of another scene. */
  protected overlayMediaToken(overlay: string): string | null {
    return overlay === MAIN_OVERLAY ? this.readKv("overlay_media_token") || null
      : overlayTokenOf({ sql: this.ctx.storage.sql }, this.overlayTokens, overlay);
  }

  protected directoryChannelId(): string | null {
    return this.readKv("channel_id") ?? this.readKv("suspension_channel_id");
  }

  protected alertPlaceContext(): AlertPlaceContext {
    return { sql: this.ctx.storage.sql, readKv: (key) => this.readKv(key), sceneSize: () => this.sceneSize(),
      overlayMediaToken: (overlay) => this.overlayMediaToken(overlay) };
  }

  /** The scenes an event goes to, open or not. Nothing else may decide this. `prepared`: see `planOverlays`. */
  protected deliveryOverlays(plan: unknown, prepared: PlacedAlert | null = null): DeliveryOverlay[] {
    return this.deliveryOverlaysOverrideForTest ?? planOverlays(this.alertPlaceContext(), plan, prepared);
  }

  /** The scenes an event is switched on in. Unlike `deliveryOverlays` also one without a token, which cannot get it. */
  protected enabledOverlayKeys(plan: unknown): string[] {
    return this.deliveryOverlaysOverrideForTest?.map(({ key }) => key) ?? enabledOverlayKeys(this.alertPlaceContext(), plan);
  }

  protected sceneSize(): { w: number; h: number } {
    const config = parseJson(this.readKv("config"));
    const alertBox = isRecord(config) && isRecord(config.alert_box) ? config.alert_box : {};
    return {
      w: numberInRange(alertBox.w, 200, 4_096) ? alertBox.w : 1920,
      h: numberInRange(alertBox.h, 200, 4_096) ? alertBox.h : 1080
    };
  }

  async storeUserToken(channelId: string, token: Omit<UserToken, "generation">, actor: ChangeActor):
      Promise<{ ok: boolean; error?: string }> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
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
    const changes = this.changeContext();
    return this.tryRecordedChange(changes, () => {
      this.writeKv("user_token", JSON.stringify({ kid: key.kid, ...envelope } satisfies EncryptedToken));
      this.writeKv("user_token_generation", String(stored.generation));
      this.writeKv("user_token_validated_at", "0");
      this.writeKv("oauth_status", "authorized");
      recordNamed(changes, { kind: "oauth", key: "twitch", action: "authorize", actor, now: Date.now() });
    }) ?? { ok: true };
  }

  /** Notes inside the transaction that drops the token why Twitch does not accept it any more. */
  protected recordLostAuthorization(reason: string): void {
    recordNamed(this.changeContext(), { kind: "oauth", key: "twitch", action: "delete", actor: systemActor, reason,
      now: Date.now() });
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

  async getUsersByIds(ids: string[]): Promise<unknown[]> {
    if (!this.env.TWITCH_CLIENT_ID) throw new Error("twitch_credentials_missing");
    return this.withAppAccessToken((token) => getUsers(token, this.env.TWITCH_CLIENT_ID!, ids, this.fetcher));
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

  protected waitForTestPause(resolvers: Array<() => void>, signal?: AbortSignal | null): Promise<void> {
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

  protected async retryPendingEpochInvalidation(): Promise<boolean> {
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

  protected hasPendingEpochInvalidation(): boolean {
    const pending = parseJson(this.readKv("pending_epoch_invalidation"));
    return isRecord(pending) && typeof pending.operationId === "string";
  }

  protected isActivated(): boolean {
    const state = this.readKv("channel_active");
    return this.readKv("channel_id") !== null && (state === null || state === "true");
  }

  /**
   * Whether overlay and goal links work: activated, or invited and waiting for its owner (`prepare`). A channel that
   * lost its authorization has neither, so its links stay closed. Everything that touches Twitch asks `isActivated`.
   */
  private isLinkable(): boolean {
    return !this.isSuspended() && (this.isActivated() || this.readKv("awaiting_authorization") === "true");
  }

  protected isSuspensionCleanupPending(): boolean {
    return this.readKv("suspension_cleanup_pending") === "true";
  }

  protected readStageHolder(): StageHolderRow | null {
    return this.ctx.storage.sql.exec<StageHolderRow>(
      "SELECT seq, status, phase, deadline_at FROM event WHERE deadline_at IS NOT NULL LIMIT 1"
    ).toArray()[0] ?? null;
  }

  protected readKv(key: string): string | null {
    return this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null;
  }

  protected changeContext(): ChangeContext {
    return {
      sql: this.ctx.storage.sql,
      transaction: (run) => this.ctx.storage.transactionSync(run),
      readKv: (key) => this.readKv(key),
      writeKv: (key, value) => this.writeKv(key, value),
      mediaDue: this.mediaDue,
      unplanned: this.unplannedEntries
    };
  }

  /**
   * Plans the alarm for new entries of a suspended channel. Call it after every recorded change that does not end with
   * `nextWake()` anyway, outside its transaction.
   */
  protected planNewEntries(): Promise<void> {
    const mustPlan = this.unplannedEntries.exist === true && this.isSuspended();
    this.unplannedEntries.exist = false;
    return mustPlan ? this.nextWake() : Promise.resolve();
  }

  /** `tryChange` for the methods the Worker calls, with the alarm for the entry. */
  protected tryRecordedChange(changes: Pick<ChangeContext, "transaction">, change: () => void): ChangeRefusal | null {
    try { return tryChange(changes, change); } finally { this.trackBackgroundWork(this.planNewEntries()); }
  }

  protected nextArrivalSequence(): number {
    const currentValue = Number(this.readKv("sub_arrival_seq"));
    const current = Number.isSafeInteger(currentValue) && currentValue >= 0 ? currentValue : 0;
    const next = current + 1;
    if (!Number.isSafeInteger(next)) throw new RangeError("sub_arrival_sequence_exhausted");
    this.writeKv("sub_arrival_seq", String(next));
    return next;
  }

  protected readAdminConfig(): Record<string, unknown> & { suspended: boolean } {
    const parsed = parseJson(this.readKv("admin"));
    const admin = isRecord(parsed) ? parsed : {};
    return { ...admin, suspended: admin.suspended === true };
  }

  protected isSuspended(): boolean {
    return this.readAdminConfig().suspended || this.isSuspensionCleanupPending();
  }

  protected readLinkGenerations(): LinkGenerations {
    const parsed = parseJson(this.readKv("link_gen"));
    const value = isRecord(parsed) ? parsed : {};
    return {
      overlay: validGeneration(value.overlay),
      goal: validGeneration(value.goal)
    };
  }

  protected blockTerms(): string[] {
    const value = parseJson(this.readKv("block_terms"));
    return Array.isArray(value) ? value.filter((term): term is string => typeof term === "string") : [];
  }

  protected async readUserToken(channelId: string): Promise<UserToken | null> {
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

  protected async refreshUserAccessToken(force = false, fetcher: typeof fetch = this.fetcher,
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
        const cleared = await this.invalidateStoredUserToken(channelId, before.generation, "token_rejected");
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

  protected async validateStoredUserToken(accessToken: string, generation: number,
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
        if (!await this.invalidateStoredUserToken(channelId, generation, "token_rejected")) return;
      }
      throw error;
    }
    if (validation.clientId !== this.env.TWITCH_CLIENT_ID || validation.userId !== channelId ||
        OAUTH_REQUIRED_SCOPES.some((scope) => !validation.scopes.includes(scope))) {
      if (!await this.invalidateStoredUserToken(channelId, generation, "token_mismatch")) return;
      throw new Error("user_token_reauthorize");
    }
    if (readGeneration(this.readKv("user_token_generation")) !== generation) return;
    this.writeKv("user_token_validated_at", String(Date.now()));
  }

  private async invalidateStoredUserToken(channelId: string, generation: number,
    reason: "token_rejected" | "token_mismatch"): Promise<boolean> {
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
      this.recordLostAuthorization(reason);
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

  protected async withAppAccessToken<T>(operation: (token: string) => Promise<T>,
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

  protected async withUserAccessToken<T>(operation: (token: string) => Promise<T>,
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

  protected async refreshUserAccessTokenForRejection(rejectedAccessToken: string,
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

  protected actionEnvironment(): Env {
    return { ...this.env, ...this.actionEnvOverrides } as Env;
  }

  protected async fetchActionNetwork(input: RequestInfo | URL, init?: RequestInit,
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
    const findFixture = (path: string | undefined): number => this.fetchFixtures.findIndex((item) =>
      item.path === path && (item.bodyIncludes === undefined || body.includes(item.bodyIncludes)));
    const fixtureIndex = findFixture(requestPath);
    const fixture = fixtureIndex >= 0
      ? this.fetchFixtures.splice(fixtureIndex, 1)[0]
      : isTokenRequest || isTopfiRequest
        ? undefined
        : findFixture(undefined) >= 0
          ? this.fetchFixtures.splice(findFixture(undefined), 1)[0]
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

  protected writeKv(key: string, value: string): void {
    this.ctx.storage.sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
    if (key === "overlay_media_token") this.overlayMediaTokenWrites += 1;
  }

  protected isBlocklistedId(userId: string | null): boolean {
    if (!userId) return false;
    return this.ctx.storage.sql.exec<{ user_id: string }>(
      `SELECT lm.user_id FROM list_member lm JOIN user_list ul ON ul.id = lm.list_id
       WHERE ul.name = 'blocklist' AND lm.user_id = ? LIMIT 1`, userId
    ).toArray().length > 0;
  }

  protected nameHitsBlockTerms(actor: EventActor): boolean {
    const terms = parseJson(this.readKv("block_terms"));
    if (!Array.isArray(terms)) return false;
    const names = [actor.login, actor.name].filter((value): value is string => typeof value === "string");
    const blockTerms = terms.filter((term): term is string => typeof term === "string");
    return names.some((name) => matchesBlockTerms(name, blockTerms));
  }

  protected getWebSockets(role: SocketAttachment["role"]): WebSocket[] {
    return this.ctx.getWebSockets(role);
  }

  protected requireTestMode(): void {
    if (this.env.TEST_MODE !== "1") throw new Error("Unavailable");
  }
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

function validGeneration(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
}

/** The generation a link depends on; null for a further scene, which `checkSceneLink` checks. */
function linkRoleName(role: LinkRole): keyof LinkGenerations | null {
  switch (role) {
    case "o": return "overlay";
    case "g": return "goal";
    case "s": return null;
  }
}
