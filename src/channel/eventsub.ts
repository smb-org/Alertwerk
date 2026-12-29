import type { DirectoryChannelStatus } from "../directory";
import {
  CHAT_SLOT_TYPES, eventSubConditionMatches, EVENTSUB_DEFINITIONS, deleteEventSubSubscription, listEventSubSubscriptions,
  reconcileEventSubSubscriptions, isValidEventSubSecret, subscriptionMatches, OAUTH_REQUIRED_SCOPES,
  type EventSubCreateIntent, type SubscriptionState
} from "../twitch";
import { isRecord, parseJson, isTwitchId, readGeneration, closeSocket } from "./helpers";
import { EVENTSUB_RECONCILE_DELAYS } from "./constants";
import { ACTOR_MISSING, isChangeActor } from "./changes/actor";
import { CHAT_EVENT_TYPE, ruleNeeds, type ChatActivationContext } from "./changes/chat-activation";
import { storedSchemaVersion } from "./changes/context";
import { changeRefusal, tryChange } from "./changes/record";
import { recordRelease, recordSuspension, rememberSuspension } from "./changes/suspension";
import type { ChangeActor } from "../shared/changes";
import type { Rule } from "../shared/types";
import { ruleUsesPlaceholder } from "./placeholder-usage";
import { MIGRATION10_AUX_RECONCILE_KEY } from "./schema";
import { ChannelStage } from "./stage";
import { clearWidgetLive, WIDGET_SCHEMA_VERSION } from "./widgets/live";
import { hasChatWidget } from "./widgets/store";

const SUBSCRIPTION_COVERAGE_TYPES = new Set([
  "channel.subscribe", "channel.subscription.end", "channel.subscription.message", "channel.chat.notification"
]);
/** Set once a reconciliation was planned that knows `CHAT_MODERATION_TYPES`, in a channel with a widget that reads the chat. */
const WIDGET_MODERATION_KEY = "eventsub_widget_moderation_planned";
export const EVENTSUB_RECONCILE_LEASE_TTL_MS = 120_000;
const EVENTSUB_LEASE_DRAIN_MS = 10_000;
interface Signal { messageId: string; firstDeliveryTs: number; event: Record<string, unknown> }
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

export abstract class ChannelEventSub extends ChannelStage {
  protected eventSubReconcileOwner: EventSubLeaseRecord & { persistent: boolean; released: Promise<void>;
    resolve: () => void } | null = null;
  protected testAfterChatSlotSync = false;

  protected abstract readonly appTokenOnly: boolean;
  protected abstract invalidateSubSnapshotBaselineInTransaction(now: number): void;

  eventSubTypes(): string[] {
    const useful = new Set<string>(["stream.online", "stream.offline"]);
    // SELECT *: migration 12 runs this before the include_gifts column exists; a missing value counts as off.
    for (const row of this.ctx.storage.sql.exec<{ event_type: string; is_fallback: number; always_actions: string;
      choices: string; include_gifts?: number }>("SELECT * FROM rule WHERE enabled = 1").toArray()) {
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
          if (row.include_gifts === 1) useful.add("channel.subscription.gift");
        }
        if (row.event_type === "alertwerk.follow_wave") useful.add("channel.follow");
      }
    }
    if (useful.has("channel.subscribe") || useful.has("channel.subscription.message")) {
      useful.add("channel.subscription.end");
      useful.add("channel.chat.notification");
    }
    if (this.giftsNeedRecipient()) useful.add("channel.chat.notification");
    if (this.widgetsWantChat()) for (const type of CHAT_SLOT_TYPES) useful.add(type);
    return EVENTSUB_DEFINITIONS.filter((definition) => useful.has(definition.type))
      .sort((left, right) => Number(!left.type.startsWith("stream.")) - Number(!right.type.startsWith("stream.")))
      .map((definition) => definition.type);
  }

  /** Who got a gifted sub is only in the chat notice. */
  protected giftsNeedRecipient(): boolean {
    return this.evaluationRules("channel.subscription.gift")
      .some((rule) => ruleNeedsRecipient({ sql: this.ctx.storage.sql }, rule));
  }

  /** The migrations ask before there is a table for widgets, and that answer must not outlive them. */
  protected widgetsWantChat(): boolean {
    if (storedSchemaVersion(this.changeContext()) < WIDGET_SCHEMA_VERSION) return false;
    this.widgetChatWanted ??= hasChatWidget({ sql: this.ctx.storage.sql });
    return this.widgetChatWanted;
  }

  /** Only for subs: a rule that names the recipient of a gift needs the chat notices, too, but no snapshot. */
  private requiredSubscriptionCoverageTypes(types = this.eventSubTypes()): string[] {
    if (!types.includes("channel.subscribe") && !types.includes("channel.subscription.message")) return [];
    return types.filter((type) => SUBSCRIPTION_COVERAGE_TYPES.has(type));
  }

  private subscriptionCoverageIsComplete(requiredTypes: readonly string[],
    state = this.getEventSubState()): boolean {
    const enabledTypes = new Set(Object.values(state.enabledTypesById ?? {}));
    return requiredTypes.length > 0 && requiredTypes.every((type) => enabledTypes.has(type));
  }

  protected applySubscriptionCoverageChange<T>(now: number, update: () => T,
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

  /** `enabled` also if rules only wait for the slot, although `eventSubTypes` has nothing to subscribe to for them yet. */
  chatRuleState(): { enabled: boolean; revision: number } {
    return { enabled: ruleNeeds({ sql: this.ctx.storage.sql, eventSubTypes: () => this.eventSubTypes() }).chat,
      revision: readGeneration(this.readKv("chat_rule_revision")) };
  }

  protected chatActivationContext(): ChatActivationContext {
    return { ...this.changeContext(), eventSubTypes: () => this.eventSubTypes(),
      reconcileEventSub: () => this.trackBackgroundWork(this.queueEventSubReconcile()),
      bumpChatRuleRevision: () => this.bumpChatRuleRevision(), invalidateRuleCache: () => this.invalidateRuleCache(),
      chatRuleState: () => this.chatRuleState(),
      chatSlotBlock: () => this.isSuspended() ? "channel_suspended" : this.isActivated() ? null : "channel_inactive" };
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

  /** `channelId` is required for channels that were never activated: they have no stored `channel_id` yet. */
  async setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<SuspensionResult> {
    if (!isChangeActor(actor)) return ACTOR_MISSING;
    if (typeof suspended !== "boolean") throw new TypeError("invalid_suspended_state");
    if (channelId !== null) {
      const current = this.readKv("channel_id");
      if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
      if (current !== null && current !== channelId) throw new Error("channel_id_mismatch");
      if (current === null) this.writeKv("suspension_channel_id", channelId);
    }
    try {
      if (!suspended) return await this.resume(actor);
      await this.completeSuspensionCleanup(true, this.fetcher, actor);
    } catch (error) {
      // The state is not switched, but still pending: the alarm suspends both sides, now or again.
      const refused = changeRefusal(error);
      if (refused) return refused;
      throw error;
    }
    return { ok: true, status: "suspended" };
  }

  /**
   * Writes the Directory first and opens the channel last, so a failed or interrupted resume never opens it.
   * Until then the suspension counts as pending: whatever stops this call, the alarm suspends both sides again.
   */
  private async resume(actor: ChangeActor): Promise<SuspensionResult> {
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
        recordRelease(this.changeContext(), actor, Date.now());
      }, { forceStale: true });
      this.writeKv("eventsub_reconcile_retry", "null");
      this.scheduleEventSubReconcile("resume");
      await this.nextWake();
      return { ok: true, status };
    } finally { await lease.release(); }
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

  /** `actor` is who asks for the suspension; the alarm finishes one that somebody has already asked for. */
  protected async completeSuspensionCleanup(waitForLease: boolean, fetcher: typeof fetch = this.fetcher,
    actor: ChangeActor | null = null): Promise<void> {
    await runSuspensionUnderEventSubLease(() => this.acquireEventSubReconcileLease(waitForLease),
      () => this.readAdminConfig().suspended, async () => {
        const ownsLease = this.eventSubLeaseGuard();
        await this.ctx.storage.setAlarm(Date.now() + EVENTSUB_RECONCILE_LEASE_TTL_MS);
        if (actor) rememberSuspension(this.changeContext(), actor, this.isSuspensionCleanupPending());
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
        this.ctx.storage.transactionSync(() => {
          this.writeKv("admin", JSON.stringify(admin));
          this.writeKv("suspension_cleanup_pending", "null");
          clearWidgetLive(this.changeContext());
          recordSuspension(this.changeContext(), Date.now());
        });
        for (const socket of this.ctx.getWebSockets()) closeSocket(socket, "channel_suspended");
        await this.nextWake();
      }, async () => {
        // Already suspended here: only the Directory may differ. Releasing the lease plans the alarm.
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

  protected async expireEventSubReconcileLease(leaseId: string): Promise<void> {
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

  protected readEventSubLeaseRecord(key: string): EventSubLeaseRecord | null {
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
    const revoked = status === "authorization_revoked" || status === "user_removed";
    const update = (): void => {
      this.setEventSubState({
        ids: current.ids.filter((id) => id !== subscriptionId),
        observedIds: (current.observedIds ?? []).filter((id) => id !== subscriptionId),
        secretVersions: Object.fromEntries(Object.entries(current.secretVersions ?? {}).filter(([id]) =>
          id !== subscriptionId)),
        enabledTypesById: Object.fromEntries(Object.entries(current.enabledTypesById ?? {})
          .filter(([id]) => id !== subscriptionId))
      });
      this.writeKv("eventsub_revocation", JSON.stringify({ type, version, condition, status, at: Date.now() }));
      if (!revoked) return;
      // Twitch reports every subscription on its own, but the authorization is lost only once.
      if (this.readKv("oauth_status") !== "reauthorize") this.recordLostAuthorization(status);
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
    };
    // Everything or nothing: without the subscription in the state, a repeated message would be ignored.
    if (tryChange({ transaction: (run) => this.applySubscriptionCoverageChange(Date.now(), run, { interruptedTypes: [type] }) },
      update)) return "retry";
    if (revoked) {
      if (await this.retryPendingEpochInvalidation()) {
        await this.planNewEntries();
        return "handled";
      }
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

  /** A notification that is no event for the rules, checked, or why it is not taken. */
  protected readSignal(type: string, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    opts: unknown): Signal | "invalid_input" | "suspended" | "unsubscribed" {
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
    return { messageId, firstDeliveryTs: firstDeliveryTs as number, event };
  }

  protected async schedulePendingAuxEventSubReconcile(syncOwner = true): Promise<void> {
    if (this.readKv(MIGRATION10_AUX_RECONCILE_KEY) !== "true" || !this.isActivated() || this.isSuspended()) return;
    if (!this.scheduleEventSubReconcile("aux_types")) return;
    await this.nextWake(Date.now(), syncOwner);
    this.ctx.storage.sql.exec("DELETE FROM kv WHERE key = ? AND value = 'true'", MIGRATION10_AUX_RECONCILE_KEY);
  }

  /**
   * For a widget from before there were `CHAT_MODERATION_TYPES`: otherwise only a change of the need reconciles. Only at the
   * start, which plans the alarm afterwards.
   */
  protected scheduleWidgetModerationReconcile(): void {
    if (this.readKv(WIDGET_MODERATION_KEY) === "true" || !this.isActivated() || this.isSuspended() || !this.widgetsWantChat()) return;
    // An attempt that is planned already subscribes to them as well.
    if (!isRecord(parseJson(this.readKv("eventsub_reconcile_retry")))) this.scheduleEventSubReconcile("widget_moderation");
    this.writeKv(WIDGET_MODERATION_KEY, "true");
  }

  private scheduleEventSubReconcile(reason: string): boolean {
    const missing = reason === "chat_capacity" ? { chatSlotMissing: true } : {};
    const current = parseJson(this.readKv("eventsub_reconcile_retry"));
    const attempt = isRecord(current) && Number.isSafeInteger(current.attempt)
      ? Math.max(0, Math.min(EVENTSUB_RECONCILE_DELAYS.length, current.attempt as number)) : 0;
    if (attempt >= EVENTSUB_RECONCILE_DELAYS.length) {
      this.writeKv("eventsub_reconcile_retry", "null");
      this.setEventSubSyncStatus({ status: "failed", updatedAt: Date.now(), ...missing });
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
    this.setEventSubSyncStatus({ status: "retrying", updatedAt: Date.now(), ...missing });
    return true;
  }

  protected async retryEventSubReconcile(now: number, fetcher: typeof fetch = this.fetcher): Promise<void> {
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
        const isWaitingOnly = chatState.enabled && !this.eventSubTypes().includes(CHAT_EVENT_TYPE);
        const localResult = await reconcileLocalEventSubChatSlot({
          enabled: chatState.enabled,
          removeOwnedChat: () => this.removeOwnedChatEventSubSubscriptions(fetcher),
          // Rules that only wait for the slot have their own retries.
          syncSlot: async () => await this.syncReconciledChatSlot(chatState) || isWaitingOnly,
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
      // In this order: a reservation that is committed in between shows up in one of the two answers.
      const chatSlotReserved = await directory.chatSlotReserved(channelId);
      const chatSlotCommitted = await directory.chatSlotCommitted(channelId);
      let chatHasSlot = chatSlotCommitted;
      const chatReservationPending = !chatHasSlot && chatSlotReserved;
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
            (chatHasSlot || !CHAT_SLOT_TYPES.has(definition.type))),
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
      // A slot that is only reserved is not missing: whoever saves right now is about to confirm it.
      let chatSlotMissing = chatCapacityMissing && !chatReservationPending;
      // Rules that only wait for the slot have their own retries; here they just keep one that is there. If nobody needs the
      // slot any more, the directory has to learn the revision before a reservation is committed late with an older one.
      if (!chatCapacityMissing && (desiredTypes.includes("channel.chat.message") || chatSlotCommitted ||
          chatReservationPending && !chatState.enabled)) {
        const slotSynced = await this.syncReconciledChatSlot(chatState);
        if (!eventSubGenerationsMatch(retryGeneration, activeReconciliation.generation,
          readGeneration(this.readKv("eventsub_retry_generation")),
          readGeneration(this.readKv("eventsub_reconcile_generation"))) ||
            !this.isEventSubReconcileCurrent(activeReconciliation.generation)) return;
        if (!slotSynced) {
          failedTypes.push("channel.chat.message");
          chatSlotMissing = true;
        }
      }
      this.applySubscriptionCoverageChange(Date.now(), () => undefined, { interruptedTypes: failedTypes });
      if (failedTypes.length > 0) {
        this.scheduleEventSubReconcile("partial_create");
        const exhausted = this.readKv("eventsub_reconcile_retry") === "null";
        this.setEventSubSyncStatus({ status: exhausted ? "failed" : "partial", updatedAt: Date.now(),
          created: result.created, removed: result.removed, failedTypes,
          subscriptionCount: result.state.ids.length, ...(chatSlotMissing ? { chatSlotMissing } : {}) });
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

  protected async queueEventSubReconcile(): Promise<void> {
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
    if (this.widgetsWantChat()) this.writeKv(WIDGET_MODERATION_KEY, "true");
    await this.nextWake();
  }

  private eventSubConditionIsCurrent(type: string, version: string, condition: Record<string, unknown>): boolean {
    const channelId = this.readKv("channel_id");
    return Boolean(channelId && EVENTSUB_DEFINITIONS.some((definition) =>
      definition.type === type && definition.version === version) && eventSubConditionMatches(type, channelId, condition));
  }

  protected hasEnabledChatRule(): boolean {
    return this.readRules("channel.chat.message").some((rule) => {
      const actions = [...rule.always_actions, ...selectableChoiceActions(rule.choices)];
      const silentFallback = rule.is_fallback && actions.length > 0 &&
        actions.every((action) => isRecord(action) && action.type === "ignore");
      return rule.enabled && !silentFallback &&
        (hasRuleAction(rule.always_actions) || hasRuleChoice(rule.choices));
    });
  }
}

/** Whether a gift that matches this rule may show who got it. A variant with 0 % never plays. */
export function ruleNeedsRecipient(ctx: { sql: SqlStorage }, rule: Rule): boolean {
  return rule.enabled && (hasRuleAction(rule.always_actions) || hasRuleChoice(rule.choices)) &&
    ruleUsesPlaceholder(ctx, { ...rule, choices: Array.isArray(rule.choices)
      ? rule.choices.filter((choice) => isRecord(choice) && (choice.weight_pct as number) > 0) : [] }, ["recipient"]);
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
