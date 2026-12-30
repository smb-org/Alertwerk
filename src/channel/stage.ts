import type { AlertDocument, ResolvedScene, RuleAction } from "../shared/types";
import { applyMediaChoice } from "../shared/media-list";
import { replaceLayerVideo } from "../shared/personal-media";
import { applySceneTrim, parseSceneTrim } from "../shared/scene-trim";
import { playableVoiceOrder, withoutVoiceOrder } from "../shared/voice-parts";
import { parsePersistedEvent } from "../events";
import { guardedEventPhrase } from "../shared/compose";
import { capChatReply, renderSafeChatReply } from "../actions/chat_reply";
import { isCounterName, resolveCounterDelta } from "../actions/counter";
import { obsSceneMessage } from "../actions/obs_scene";
import { renderDiscordWebhookTemplate, sendDiscordWebhook, validateDiscordWebhookUrl } from "../actions/webhook";
import { greet } from "../greet";
import { withoutUnmatchedRecipient } from "../shared/gift-recipient";
import { signLink } from "../crypto";
import { getUsers, getChannelInfo, sendChatMessage } from "../twitch";
import type { EventSqlRow, AlarmWork, TickFetchBudget, ActionFetcher, WebhookTargetInput } from "./types";
import {
  isRecord, parseJson, isTwitchId, numberInRange, getEventActor, readAttachment, send, requiresFx,
  safeAvatarUrl
} from "./helpers";
import { PREFETCH_LOOKAHEAD, QUEUE_TTL_MS, USER_CACHE_TTL_MS } from "./constants";
import { prepareAlertSpeech, type AlertSpeech } from "./alert-speech";
import { alertIdFromPlan, chooseMedia, type MediaChoiceContext } from "./media-choice";
import { markPersonalMediaPlayed } from "./personal-media";
import { nextPrefetchKey, planNextPrefetch } from "./prefetch";
import {
  advanceDelivery, allTargetsSupport, decideQueueTurn, deliveryStates, hasOpenTargets, isReserved, selectTargets,
  settleDelivery, socketOverlay, type AlertTarget, type DeliveryStates, type QueueTurn
} from "./delivery";
import { sceneForTarget, supportsTrim, supportsVoiceParts } from "./overlay-caps";
import { selectObsPage } from "./overlay-owner";
import {
  composeAlertScene, overlayMediaUrl, readSceneMedia, refreshSceneMediaCredentials, type AlertScene, type AlertSceneInput
} from "./scene-media";
import { movedFrame, noteDeliveredAlert, placedAlert, readReplayAlert, sceneOfReplay, type PlacedAlert } from "./overlays/alert-places";
import { readOverlays } from "./overlays/read";
import { isForTopfi } from "./overlays/topfi";
import { systemActor } from "./changes/actor";
import { changeElement } from "./changes/element";
import { ChannelTopfi } from "./topfi";

/** Result of `prepareAlertScene`: the scene input, its alert and what the event log keeps about text and speech. */
interface PreparedAlert {
  alert: PlacedAlert;
  /** Its document as it was stored then. */
  savedDoc: string;
  input: AlertSceneInput;
  speech: AlertSpeech;
  aiOrigin: "claude" | "template" | "neutral";
  /** The media token of the first scene that the addresses of the speech carry. */
  linkToken: string | null;
}

/** What to load ahead while the stage is taken: the event and those of its pages that have yet to do it. */
interface PrefetchTarget { seq: number; trim: boolean; pages: AlertTarget[] }

/** The event whose alert is loaded ahead, with its pages. `waitsUntil`: when it expires if none of them opens. */
interface EventAhead { seq: number; targets: AlertTarget[]; waitsUntil: number | null }

export abstract class ChannelStage extends ChannelTopfi {
  protected lastChatReplyAt = 0;
  protected throwNextFxActionForTest = false;
  protected throwCounterActionAfterValueForTest = false;
  protected mediaRandom: () => number = () => Math.random();
  protected readonly prefetchAttempted = new WeakMap<WebSocket, string>();

  protected abstract readWebhookTarget(id: string): Promise<WebhookTargetInput | null>;
  protected abstract counterNameIsReserved(name: string): boolean;
  protected abstract automaticCounterLabel(name: string): string;

  private mediaChoiceContext(): MediaChoiceContext {
    return { sql: this.ctx.storage.sql, transactionSync: (run) => this.ctx.storage.transactionSync(run),
      random: () => this.mediaRandom() };
  }

  protected queuedWork(syncOwner = true): AlarmWork["queued"] {
    const oldestReceivedAt = this.ctx.storage.sql.exec<{ at: number | null }>(
      "SELECT MIN(received_at) AS at FROM event WHERE status = 'queued'"
    ).toArray()[0]?.at;
    if (oldestReceivedAt === null || oldestReceivedAt === undefined) return null;
    const next = this.readStageHolder() === null ? this.nextQueuedEvent() : null;
    const turn = next && this.queueTurn(next, this.alertTargets(next, syncOwner));
    return {
      oldestReceivedAt,
      deliverable: turn?.state === "play" || turn?.state === "topfi",
      expiresAt: turn && turn.state !== "topfi" ? turn.expiresAt : null
    };
  }

  /**
   * What becomes of this event while the stage is free and it is its turn; `targets` are its pages of now. The alarm is
   * planned by it and the tick acts by it, so what is not due yet cannot wake the channel again at once.
   */
  private queueTurn(row: EventSqlRow, targets: AlertTarget[]): QueueTurn {
    const plan = parseJson(row.plan);
    const enabled = this.enabledOverlayKeys(plan);
    const open = targets.length > 0;
    return decideQueueTurn({
      receivedAt: row.received_at,
      topfi: isForTopfi(plan),
      enabled: enabled.length > 0,
      open,
      othersOpen: !open && readOverlays(this.alertPlaceContext())
        .some(({ key }) => !enabled.includes(key) && this.findOwner("overlay", key) !== null)
    });
  }

  /** The alert to play now and its pages. Whatever is ahead of it and has waited long enough expires on the way. */
  private takeTurn(now: number): { row: EventSqlRow; targets: AlertTarget[] } | null {
    for (;;) {
      const row = this.nextQueuedEvent();
      if (!row) return null;
      const targets = this.alertTargets(row);
      const turn = this.queueTurn(row, targets);
      if (turn.state === "topfi") return null;
      if (turn.expiresAt > now) return turn.state === "play" ? { row, targets } : null;
      this.expireQueueEvent(row.seq, now, turn.reason);
    }
  }

  protected nextQueuedEvent(ahead = 0): EventSqlRow | null {
    return this.ctx.storage.sql.exec<EventSqlRow>(
      "SELECT * FROM event WHERE status = 'queued' ORDER BY priority DESC, seq ASC LIMIT 1 OFFSET ?", ahead
    ).toArray()[0] ?? null;
  }

  protected isPageOfItsScene(socket: WebSocket): boolean {
    return this.findOwner("overlay", socketOverlay(socket)) === socket;
  }

  /** The pages an event would go to now; `prepared` is the alert it was prepared with. */
  protected alertTargets(row: EventSqlRow, syncOwner = true, prepared: PlacedAlert | null = null): AlertTarget[] {
    if (syncOwner) this.getOwner("overlay");
    return selectTargets(this.deliveryOverlays(parseJson(row.plan), prepared), (key) => this.findOwner("overlay", key));
  }

  protected async advanceDueTransitions(now: number, fetcher: ActionFetcher = this.fetcher): Promise<void> {
    const waitJobExpired: EventSqlRow[] = [];
    let clearStage = false;
    this.ctx.storage.transactionSync(() => {
      // Only the version before put a sent alert back. It may have played already, so it is not sent again.
      const sentBefore = this.ctx.storage.sql.exec<{ seq: number }>(
        "SELECT seq FROM event WHERE status = 'queued' AND delivery_attempts > 0"
      ).toArray();
      for (const row of sentBefore) this.expireQueueEvent(row.seq, now, "stage_ack_timeout");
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
        this.settleRow(row, "deadline", now);
      }
    });
    if (clearStage) this.sendTopfiClear();
    for (const row of waitJobExpired) await this.finishTopfiWait(row, now, fetcher);
  }

  /** Writes what the end of a scene or the deadline makes of a delivery. `states`: with the end already counted. */
  private settleRow(row: EventSqlRow, input: "ok" | "error" | "deadline", now: number, states?: DeliveryStates): void {
    const storedRender = parseJson(row.render);
    const render = isRecord(storedRender) ? storedRender : {};
    const before = typeof render.reason === "string" ? render.reason : null;
    const result = settleDelivery({ status: row.status, reason: before, startedSeen: row.started_seen === 1 },
      hasOpenTargets(states ?? deliveryStates(render)), input);
    if (states) render.overlays = states;
    if (result.status !== row.status || result.reason !== before) { render.reason = result.reason; render.at = now; }
    // The history notes a reason only when it changes with the status; this one is stored since an earlier error.
    if (result.status !== row.status && result.reason === before) {
      this.ctx.storage.sql.exec("UPDATE event SET render = json_remove(render, '$.reason') WHERE seq = ?", row.seq);
    }
    this.ctx.storage.sql.exec(
      "UPDATE event SET status = ?, phase = ?, deadline_at = ?, next_try_at = NULL, render = ? WHERE seq = ?",
      result.status, result.held && result.status === "playing" ? row.phase : null,
      result.held ? row.deadline_at : null, JSON.stringify(render), row.seq);
  }

  private recordGreetResult(result: Awaited<ReturnType<typeof greet>>): void {
    this.writeKv("last_greet", JSON.stringify({ at: Date.now(), kind: result.kind, reason: result.reason }));
  }

  protected handleOverlayAck(socket: WebSocket, value: Record<string, unknown>): boolean {
    if (value.t === "fx_result") {
      // Also for one that comes too late or from another page: that is no reason to close the page.
      this.takeFxResult(socket, value);
      return true;
    }
    if (value.t !== "started" && value.t !== "done") return false;
    const now = Date.now();
    if (typeof value.delivery_id !== "string") return false;
    const holder = this.readStageHolder();
    const row = holder && holder.deadline_at > now
      ? this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", holder.seq).toArray()[0] : undefined;
    if (value.t === "started" && row?.delivery_id !== value.delivery_id) {
      // The page got to it too late, the stage may already belong to the next alert.
      send(socket, { t: "stop", delivery_id: value.delivery_id });
      return false;
    }
    if (!row || row.seq.toString() !== value.id) return false;
    const currentOwner = this.findOwner("overlay") === socket;
    // `stopping` is left over from the version before and counts as `sent`. `done` with a deadline waits for other scenes.
    const acceptsReports = row.status === "done" ||
      row.status === "playing" && ["sent", "stopping"].includes(row.phase ?? "");
    if (!acceptsReports || row.delivery_id !== value.delivery_id) return false;
    const storedRender = parseJson(row.render);
    const states = deliveryStates(storedRender);
    const overlay = socketOverlay(socket);
    if (!Object.hasOwn(states, overlay)) return false;
    // The first `done` of a scene counts, whatever else arrives over an older or a newer connection of it.
    if (states[overlay] === "done") return true;
    if (value.t === "started") {
      const render = { ...(isRecord(storedRender) ? storedRender : {}), overlays: advanceDelivery(states, overlay, "started") };
      this.ctx.storage.sql.exec(
        `UPDATE event SET started_seen = 1, owner_gen = ?, phase = CASE status WHEN 'playing' THEN 'sent' ELSE phase END,
           render = ? WHERE seq = ?`,
        currentOwner ? readAttachment(socket).ownerGen : row.owner_gen, JSON.stringify(render), row.seq
      );
      return true;
    }
    this.settleRow(row, value.reason === "ok" ? "ok" : "error", now, advanceDelivery(states, overlay, "done"));
    return true;
  }

  /** The result of a scene change in OBS, only from the page that was asked. */
  private takeFxResult(socket: WebSocket, value: Record<string, unknown>): void {
    const page = readAttachment(socket).ownerGen;
    const rows = this.ctx.storage.sql.exec<{ seq: number; plan: string | null; fx_due_at: number | null }>(
      "SELECT seq, plan, fx_due_at FROM event WHERE fx_pending = 1 AND plan IS NOT NULL ORDER BY seq"
    ).toArray();
    for (const row of rows) {
      const plan = parseJson(row.plan);
      if (!isRecord(plan) || !Array.isArray(plan.actions)) continue;
      const index = plan.actions.findIndex((action) => isRecord(action) && action.type === "obs_scene" &&
        action.state === "running" && action.fx_id === value.id && action.fx_page === page);
      if (index < 0) continue;
      if (row.fx_due_at === null || row.fx_due_at <= Date.now()) {
        this.saveFxAction(row.seq, index, { state: "unknown", error: "ack_deadline_expired" });
        return;
      }
      const error = typeof value.error === "string" ? value.error.slice(0, 200) : "obs_failed";
      this.saveFxAction(row.seq, index, value.ok === true ? { state: "done" } : { state: "failed", error });
      return;
    }
  }

  protected async processFx(now: number, deadlineAt: number, fetcher: typeof fetch = this.fetcher,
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
            const fxId = crypto.randomUUID();
            const dueAt = Date.now() + 3_000;
            this.saveFxAction(row.seq, index, { state: "running", attempt_at: Date.now(), fx_id: fxId }, dueAt);
            await this.nextWake();
            this.getOwner("overlay");
            const page = selectObsPage(this.getWebSockets("overlay"), (sockets) => this.latestPage("overlay", sockets));
            if (typeof page === "string") {
              this.saveFxAction(row.seq, index, { state: "failed", error: page });
              continue;
            }
            // Stored with the action, because the object may sleep until the answer. `ownerGen` belongs to one connection.
            this.saveFxAction(row.seq, index, { fx_page: readAttachment(page).ownerGen }, dueAt);
            send(page, obsSceneMessage(fxId, action as RuleAction & { type: "obs_scene" }));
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
    const placeholders = { ...parsed.event.placeholders, event: guardedEventPhrase(row.event_type,
      parsed.event.placeholders, { blocked, blockTerms: this.blockTerms() }) };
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
          data: withoutUnmatchedRecipient(
            { ...placeholders, ...(blocked ? { name: "", message: "", args: "", command: "" } : {}) }, parsed.event.raw),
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
    const blocked = row.blocked === 1;
    const terms = this.blockTerms();
    const content = renderDiscordWebhookTemplate(action.template, { ...parsed.event.placeholders,
      event: guardedEventPhrase(row.event_type, parsed.event.placeholders, { blocked, blockTerms: terms }) },
    blocked, terms);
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
      const now = Date.now();
      const count = (): void => { this.ctx.storage.sql.exec(
        `INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, ?, NULL, ?)
         ON CONFLICT(name) DO UPDATE SET value = counter.value + excluded.value, updated_at = excluded.updated_at`,
        name, label, delta, now
      ); };
      // Counting is no change of the configuration, a new counter is.
      if (existing) count();
      else changeElement(this.changeContext(),
        { kind: "counter", key: name, actor: systemActor, reason: "counter_action", now }, count);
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

  protected saveFxAction(seq: number, index: number, patch: Record<string, unknown>, fxDueAt: number | null = null): void {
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

  protected broadcastCounter(counter: { name: string; label: string; value: number; goal: number | null }): void {
    const message = { t: "counter", ...counter };
    for (const socket of this.getWebSockets("goal")) {
      if (readAttachment(socket).counter === counter.name && socket.readyState === WebSocket.OPEN) send(socket, message);
    }
  }

  protected sendCounterToSocket(socket: WebSocket, name: string): void {
    const counter = this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter WHERE name = ?", name
    ).toArray()[0];
    if (counter) send(socket, { t: "counter", ...counter });
    else {
      send(socket, { t: "counter", name, label: "", value: 0, goal: null });
      send(socket, { t: "counter_removed", name });
    }
  }

  protected broadcastCounterRemoved(name: string): void {
    const compatible = { t: "counter", name, label: "", value: 0, goal: null };
    const message = { t: "counter_removed", name };
    for (const socket of this.getWebSockets("goal")) {
      if (readAttachment(socket).counter === name && socket.readyState === WebSocket.OPEN) {
        send(socket, compatible);
        send(socket, message);
      }
    }
  }

  protected async processQueuedAlert(now: number, deadlineAt: number, fetcher: typeof fetch = this.fetcher): Promise<void> {
    if (this.readStageHolder()) return;
    // Also without a queued event: a change of the page that shows Topfi is noticed here.
    this.getOwner("overlay");
    const turn = this.takeTurn(now);
    if (!turn) return;
    const { row, targets } = turn;
    const first = targets[0]!;
    const queuedRenderValue = parseJson(row.render);
    const queuedRender: Record<string, unknown> = isRecord(queuedRenderValue) ? { ...queuedRenderValue } : {};
    delete queuedRender.reason;
    delete queuedRender.at;
    const reserved = this.ctx.storage.transactionSync(() => {
      if (this.readStageHolder() || !isReserved(targets, this.alertTargets(row))) return false;
      const updated = this.ctx.storage.sql.exec(
        `UPDATE event SET status = 'playing', phase = 'prep', deadline_at = ?, owner_gen = ?, render = ?
         WHERE seq = ? AND status = 'queued'`, now + 10_000, first.ownerGen,
        JSON.stringify(queuedRender), row.seq
      );
      return updated.rowsWritten === 1 || this.ctx.storage.sql.exec<{ seq: number }>(
        "SELECT seq FROM event WHERE seq = ? AND status = 'playing' AND phase = 'prep' AND owner_gen = ?",
        row.seq, first.ownerGen
      ).toArray().length === 1;
    });
    if (!reserved) return;
    await this.buildAndSendReservedAlert(row, targets, deadlineAt, fetcher);
  }

  /**
   * The one way an alert reaches the overlay: queue, Topfi fallback and replay. Preparation may wait on the network
   * and reads no media lengths and no trim. `targets` are the pages it was reserved for. If none of them is a target
   * any more, or a page of now has no `voice_parts` while speech parts were prepared, the event returns to the queue;
   * otherwise it goes to all targets of now, at the place and in the size of now (`withPlaceOfNow`). After that check one synchronous section reads capabilities and media,
   * builds the scene once, adapts it to each target, stores it and sends it; a trim saved before that section counts
   * here, one saved after it counts for the next delivery.
   */
  protected async buildAndSendReservedAlert(row: EventSqlRow, targets: AlertTarget[],
    deadlineAt: number, fetcher: typeof fetch): Promise<void> {
    let choiceLayerId: string | null = null;
    let prepared: PreparedAlert | null = null;
    let stored: AlertScene | null = null;
    const plan = parseJson(row.plan);
    const replay = isRecord(plan) && Number.isSafeInteger(plan.replay_of);
    const fail = (reason: string): void => {
      const latestRender = parseJson(this.ctx.storage.sql.exec<{ render: string | null }>(
        "SELECT render FROM event WHERE seq = ?", row.seq).toArray()[0]?.render ?? null);
      const render: Record<string, unknown> = isRecord(latestRender) ? { ...latestRender } : {};
      const fx = Array.isArray(render.fx) ? render.fx.filter(isRecord) : [];
      fx.push({ type: "system", reason });
      render.fx = fx; render.reason = reason; render.at = Date.now();
      this.ctx.storage.sql.exec(`UPDATE event SET status = 'failed', phase = NULL, deadline_at = NULL, owner_gen = NULL,
        render = ? WHERE seq = ? AND phase = 'prep'`, JSON.stringify(render), row.seq);
    };
    try {
      if (replay) {
        const storedRender = parseJson(row.render);
        const scene = isRecord(storedRender) ? storedRender.scene : null;
        if (!isRecord(scene)) throw new Error("replay_scene_unavailable");
        const deadlineMs = isRecord(storedRender) && numberInRange(storedRender.deadline_ms, 1, 60_000)
          ? storedRender.deadline_ms : numberInRange(scene.visible_ms, 1, 60_000) ? scene.visible_ms : 5_000;
        stored = { scene: refreshSceneMediaCredentials(scene, this.readKv("overlay_media_token")) as ResolvedScene,
          deadlineMs, trim: isRecord(storedRender) ? parseSceneTrim(storedRender.trim) : null };
      } else {
        // From here on only the plan read by the choice counts, row.plan may be outdated.
        const chosen = chooseMedia(this.mediaChoiceContext(), row.seq);
        choiceLayerId = (chosen.choice ?? chosen.replace)?.layer_id ?? null;
        prepared = await this.prepareAlertScene(row, chosen, allTargetsSupport(targets, supportsVoiceParts),
          deadlineAt, fetcher);
      }
    } catch {
      fail(replay ? "replay_scene_unavailable" : "scene_build_failed");
      return;
    }
    const current = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", row.seq).toArray()[0];
    // One synchronous section from here to the last `send`: no await may come in between.
    if (prepared) prepared = this.withPlaceOfNow(prepared);
    const live = current ? this.alertTargets(current, true, prepared?.alert) : [];
    const voiceParts = allTargetsSupport(live, supportsVoiceParts);
    // Der Text der Teile passt nur zu Seiten mit `voice_parts`; der nächste Versuch liest die Fähigkeit neu.
    const voicePartsLost = Boolean(prepared?.speech.voice) && !voiceParts;
    if (!current || current.status !== "playing" || current.phase !== "prep" ||
        current.owner_gen !== targets[0]?.ownerGen || !isReserved(targets, live) || voicePartsLost) {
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
    const canTrim = allTargetsSupport(live, supportsTrim);
    let built: AlertScene;
    let deadlineMs: number;
    let deliveries: Array<{ target: AlertTarget; scene: ResolvedScene }>;
    try {
      const linkToken = this.readKv("overlay_media_token");
      built = stored ?? composeAlertScene(prepared!.input,
        readSceneMedia(this.ctx.storage.sql, prepared!.input.doc, linkToken));
      if (prepared && prepared.linkToken !== linkToken) {
        // The first scene got a new link meanwhile and another one kept the event: the speech has the old token.
        built = { ...built, scene: refreshSceneMediaCredentials(built.scene, linkToken) as ResolvedScene };
      }
      const trim = canTrim ? built.trim : null;
      const scene = trim ? applySceneTrim(built.scene, trim) : built.scene;
      deadlineMs = trim ? trim.deadline_ms : built.deadlineMs;
      // Adapted for every target before anything is written: a failure here must not leave some of them playing.
      deliveries = live.map((target) => ({ target, scene: sceneForTarget(scene, target, voiceParts) }));
    } catch {
      fail("scene_build_failed");
      return;
    }
    const deliveryId = crypto.randomUUID();
    const playbackDeadlineAt = Date.now() + deadlineMs + 3_000;
    const existingRender = parseJson(current.render);
    const render: Record<string, unknown> = isRecord(existingRender) ? { ...existingRender } : {};
    const overlays = live.map(({ overlay }) => overlay);
    render.scene = replay ? sceneOfReplay(built.scene, overlays) : built.scene;
    render.deadline_ms = built.deadlineMs;
    const states: DeliveryStates = Object.fromEntries(overlays.map(({ key }) => [key, "sent" as const]));
    render.overlays = states;
    noteDeliveredAlert(render, prepared ? prepared.alert.recordId : readReplayAlert(plan)?.record_id ?? null, overlays);
    // The plan keeps the choice; the log names a medium only if the scene shows its layer.
    if (!replay && !built.scene.layers.some((layer) => layer.id === choiceLayerId)) delete render.media_choice;
    if (prepared) {
      // Scene, deadline and trim are replaced together: a trim left by an earlier attempt never meets a new scene.
      if (built.trim) render.trim = built.trim;
      else delete render.trim;
      render.ai_origin = prepared.aiOrigin;
      render.tts_text = prepared.speech.text;
      render.tts_voice = prepared.speech.voiceName;
      render.cache_hit = prepared.speech.cacheHit;
      // Die Sprachdiagnose eines früheren Versuchs gehört zur ersetzten Szene; Einträge von Aktionen tragen `i`.
      const fx = Array.isArray(render.fx)
        ? render.fx.filter(isRecord).filter((entry) => entry.type !== "tts" || Number.isSafeInteger(entry.i)) : [];
      if (prepared.speech.issue) fx.push({ type: "tts", reason: prepared.speech.issue });
      if (Array.isArray(render.fx) || fx.length > 0) render.fx = fx;
    }
    this.ctx.storage.sql.exec(
      `UPDATE event SET phase = 'sent', delivery_id = ?, owner_gen = ?, started_seen = 0,
         deadline_at = ?, render = ? WHERE seq = ? AND status = 'playing' AND phase = 'prep'`,
      deliveryId, live[0]!.ownerGen, playbackDeadlineAt, JSON.stringify(render), row.seq
    );
    markPersonalMediaPlayed(this.ctx.storage.sql, parseJson(current.plan), render);
    for (const { target, scene } of deliveries) {
      send(target.socket, { t: "alert", id: String(row.seq), delivery_id: deliveryId, deadline_ms: deadlineMs, scene });
    }
    this.prefetchIfDue();
  }

  /** Moved or the scene resized during the preparation: plays where it is now. Everything else stays as prepared. */
  private withPlaceOfNow(prepared: PreparedAlert): PreparedAlert {
    const { alert, input, savedDoc } = prepared;
    const canvas = this.sceneSize();
    const moved = movedFrame({ sql: this.ctx.storage.sql }, alert.recordId, savedDoc);
    if (!moved) return { ...prepared, input: { ...input, canvas } };
    const at = (doc: AlertDocument): AlertDocument => {
      const next = { ...doc };
      if (moved.frame) next.frame = moved.frame;
      else delete next.frame;
      return next;
    };
    return { ...prepared, alert: placedAlert(alert.recordId, moved.frame),
      input: { ...input, storedDoc: at(input.storedDoc), doc: at(input.doc), canvas } };
  }

  /**
   * Network part of a new scene: avatar, raid category, AI text and speech. Reads no media lengths and no trim.
   * `voiceParts`: whether all targets can play `tts.order`; read before the synthesis, because it decides on the text.
   */
  private async prepareAlertScene(row: EventSqlRow, { plan: planValue, choice, replace }: ReturnType<typeof chooseMedia>,
    voiceParts: boolean, deadlineAt: number, fetcher: typeof fetch): Promise<PreparedAlert> {
    const alertId = alertIdFromPlan(planValue);
    if (alertId === null) throw new Error("alert_not_selected");
    const alertRow = this.ctx.storage.sql.exec<{ doc: string; record_id: string }>(
      "SELECT doc, record_id FROM alert WHERE id = ?", alertId).toArray()[0];
    if (!alertRow) throw new Error("alert_not_found");
    const alertDoc = JSON.parse(alertRow.doc) as AlertDocument;
    // Ohne Medienliste gilt der Alert, als wäre er mit dem Video der Person gespeichert: Alle Videos zählen für das Ende.
    const savedDoc = replace ? replaceLayerVideo(alertDoc, replace.layer_id, replace.media_id) : alertDoc;
    // Kann die Seite `tts.order` nicht oder ist es ungültig, gilt der Alert wie ohne das Feld.
    const storedDoc = voiceParts && playableVoiceOrder(savedDoc) ? savedDoc : withoutVoiceOrder(savedDoc);
    const doc = applyMediaChoice(storedDoc, choice);
    const event = parseJson(row.payload);
    if (!isRecord(event)) throw new Error("event_payload_invalid");
    const linkToken = this.readKv("overlay_media_token");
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
    placeholders.event = guardedEventPhrase(row.event_type, placeholders,
      { blocked: neutral, blockTerms: this.blockTerms() });
    // Die Stimme nennt in `{event}` nie den Befehl: ohne `read_user_text` bliebe er sonst hörbar, mit ihm doppelt.
    const spokenPlaceholders = { ...placeholders, event: parsedEvent.event.phrase };
    const planTextOverride = typeof planValue?.text_override === "string" ? planValue.text_override : null;
    const mainTemplate = doc.layers.find((layer) => layer.type === "text" && layer.role === "main");
    const fallbackText = planTextOverride ?? (mainTemplate?.type === "text" ? mainTemplate.text : parsedEvent.event.phrase);
    const planUserText = typeof planValue?.tts_user_text === "boolean" ? planValue.tts_user_text : null;
    const actionEnv = this.actionEnvironment();
    let aiText: string | null = null;
    if (doc.ai.enabled && mainTemplate && !neutral && Date.now() < deadlineAt) {
      // Die Ansage wird gesprochen: Der Satz kommt ohne den Befehl zur KI, wie zur Stimme.
      const aiPlaceholders: Record<string, string | number | null> =
        { ...withoutUnmatchedRecipient(spokenPlaceholders, event) };
      if (!(planUserText ?? doc.tts.read_user_text)) {
        delete aiPlaceholders.message;
        delete aiPlaceholders.args;
      }
      const greeting = await greet({
        prompt: doc.ai.prompt, fallbackText, data: aiPlaceholders,
        blockTerms: this.blockTerms(), blocked: false,
        timeoutMs: Math.min(3_000, Math.max(1, deadlineAt - Date.now()))
      }, actionEnv, fetcher);
      this.recordGreetResult(greeting);
      if (greeting.kind === "claude") aiText = greeting.text;
    }
    const speech = await prepareAlertSpeech({
      doc, placeholders: spokenPlaceholders, phrase: parsedEvent.event.phrase, neutral, aiText, textOverride: planTextOverride,
      readUserText: planUserText, blockTerms: this.blockTerms(), linkToken,
      channelId: this.readKv("channel_id") ?? "", env: actionEnv, bucket: this.env.MEDIA, deadlineAt, fetcher
    });
    return {
      input: {
        storedDoc, doc, choice, lengthState: neutral ? "neutral" : "normal",
        event: { type: row.event_type, placeholders, avatarUrl,
          blocked: row.blocked === 1, isAnonymous },
        canvas, ttsUrl: speech.ttsUrl, ttsMs: speech.ttsMs, voice: speech.voice, textOverride: planTextOverride, aiText
      },
      alert: placedAlert(alertRow.record_id, alertDoc.frame), savedDoc: alertRow.doc,
      speech, linkToken, aiOrigin: neutral ? "neutral" : aiText !== null ? "claude" : "template"
    };
  }

  private async resolveAvatar(userId: string | null, fetcher: typeof fetch = this.fetcher): Promise<string | null> {
    if (!userId || !isTwitchId(userId) || !this.env.TWITCH_CLIENT_ID) return null;
    const cached = this.ctx.storage.sql.exec<{ profile_image_url: string | null; fetched_at: number }>(
      "SELECT profile_image_url, fetched_at FROM user_cache WHERE user_id = ?", userId
    ).toArray()[0];
    if (cached && cached.fetched_at > Date.now() - USER_CACHE_TTL_MS) return safeAvatarUrl(cached.profile_image_url);
    if (!this.isActivated()) return null;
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
    if (!userId || !isTwitchId(userId) || !this.env.TWITCH_CLIENT_ID || !this.isActivated()) return "";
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

  /**
   * The event to load ahead for while the stage is taken: the first one that would not expire if it were its turn now,
   * like in `takeTurn`. One that may still wait for its scene holds up the others there, so it is not skipped here either.
   * Behind many that expire nothing is loaded ahead.
   */
  private eventAhead(now: number, syncOwner: boolean): EventAhead | null {
    const holder = this.readStageHolder();
    if (!holder || holder.phase === "prep" || holder.deadline_at <= now) return null;
    for (let ahead = 0; ahead < PREFETCH_LOOKAHEAD; ahead += 1) {
      const row = this.nextQueuedEvent(ahead);
      if (!row) return null;
      const targets = this.alertTargets(row, syncOwner);
      const turn = this.queueTurn(row, targets);
      if (turn.state === "topfi" || turn.expiresAt > now) {
        return { seq: row.seq, targets, waitsUntil: turn.state === "wait" ? turn.expiresAt : null };
      }
    }
    return null;
  }

  /** When there is something to load ahead: now, or once an event that waits in vain lets the one behind it move up. */
  protected prefetchAt(now: number, syncOwner: boolean): number | null {
    const next = this.eventAhead(now, syncOwner);
    return this.prefetchTarget(now, next) ? now : next?.waitsUntil ?? null;
  }

  /** Null unless a page has yet to load the media of the next alert. */
  protected prefetchTarget(now: number, next = this.eventAhead(now, true)): PrefetchTarget | null {
    if (!next) return null;
    const { seq, targets } = next;
    const key = nextPrefetchKey(this.ctx.storage.sql, seq);
    const pages = targets.filter(({ socket }) =>
      readAttachment(socket).prefetchKey !== key && this.prefetchAttempted.get(socket) !== key);
    return pages.length > 0 ? { seq, trim: allTargetsSupport(targets, supportsTrim), pages } : null;
  }

  /** Sends the media of the next alert ahead, to each page at most once per state of the queue. */
  protected prefetchIfDue(): void {
    try {
      this.prefetchOnce();
    } catch { /* Prefetch must never abort the tick or the webhook that wakes it. */ }
  }

  private prefetchOnce(): void {
    const next = this.prefetchTarget(Date.now());
    if (!next) return;
    try {
      // Once for all pages, because it may reserve an entry.
      const media = planNextPrefetch(this.mediaChoiceContext(), next.seq, { trim: next.trim });
      for (const { overlay, socket } of media.length > 0 ? next.pages : []) {
        const token = overlay.view?.mediaToken ?? this.overlayMediaToken(overlay.key);
        if (!token) continue;
        send(socket, { t: "prefetch", media: media.map(({ r2_key: file, kind, full, start_ms: start }) => ({
          url: overlayMediaUrl(file, token), kind,
          ...(full ? { full } : {}), ...(start !== undefined ? { start_ms: start } : {}) })) });
      }
    } catch { /* Prefetch must never delay the current alert. */ }
    finally {
      // Read anew, because the attempt may have reserved an entry. Failed attempts count too: otherwise the attempt
      // stays due and the alarm fires without end. The in-memory note holds even if the attachment cannot be written.
      const key = nextPrefetchKey(this.ctx.storage.sql, next.seq);
      for (const { socket } of next.pages) {
        if (key === null) break;
        this.prefetchAttempted.set(socket, key);
        try { socket.serializeAttachment({ ...readAttachment(socket), prefetchKey: key }); } catch { /* See above. */ }
      }
    }
  }

  protected async refreshOverlayMediaToken(channelId: string): Promise<void> {
    if (!this.env.LINK_KEY || !isTwitchId(channelId)) {
      if (this.readKv("overlay_media_token") !== "") this.writeKv("overlay_media_token", "");
      return;
    }
    const token = await signLink(this.env.LINK_KEY, channelId, "o", this.readLinkGenerations().overlay);
    if (this.readKv("overlay_media_token") !== token) this.writeKv("overlay_media_token", token);
  }

  protected enforceQueueLimit(incomingSeq: number, priority: number, now: number): void {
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

  protected expireQueueEvent(seq: number, now: number, reason = "queue_full"): void {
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
}

function pickFxFields(value: Record<string, unknown>): Record<string, string | number> {
  const output: Record<string, string | number> = {};
  for (const key of ["error", "drop_reason", "host", "status", "reason"] as const) {
    if (typeof value[key] === "string" || typeof value[key] === "number") output[key] = value[key] as string | number;
  }
  return output;
}
