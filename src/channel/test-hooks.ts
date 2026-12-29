import { HOT_WORDS_TIMING } from "../shared/hot-words";
import type { EventStatus, RuleConditions } from "../shared/types";
import { isCounterName } from "../actions/counter";
import { createLinkId, encryptAesGcm } from "../crypto";
import { MAX_TOPFI_RESPONSE_BYTES } from "../topfi";
import type { UserToken } from "../twitch";
import type { EventSqlRow, RuleSqlRow, SocketAttachment, TickFetchBudget, ActionFetcher } from "./types";
import {
  isRecord, parseJson, isTwitchId, readGeneration, standardDocument, closeSocket, readAttachment,
  parseTokenEncryptionKeys
} from "./helpers";
import {
  ALERT_LIMIT, USER_LIST_LIMIT, LIST_MEMBER_LIMIT, EVENTSUB_RECONCILE_DELAYS, REMOTE_FETCH_CONCURRENCY,
  CATEGORY_CACHE_TTL_MS, ACCOUNT_AGE_CACHE_TTL_MS, MAIN_OVERLAY
} from "./constants";
import { MIGRATION10_SEEN_ID_BACKFILL_SQL, MIGRATION10_AUX_RECONCILE_KEY } from "./schema";
import { ChannelAdmin } from "./admin";
import type { DeliveryOverlay } from "./delivery";
import type { WidgetTiming } from "./widgets/chat-tap";
import { parseSevenTvEmotes, SEVENTV_CHANNEL_KEY, SEVENTV_TEST_KEY, storeSevenTv } from "./widgets/seventv";

interface FixtureEventOptions {
  count: number;
  status: string;
  priority?: number;
  deadlineAt?: number | null;
  nextTryAt?: number | null;
  fxPending?: boolean;
  fxDueAt?: number | null;
  receivedAt?: number;
  phase?: string | null;
  startedSeen?: boolean;
  seen?: boolean;
  seenAt?: number;
}

export abstract class ChannelTestHooks extends ChannelAdmin {
  protected userCacheCleanupRowsExamined = 0;
  protected lastTickRequestCount = 0;
  protected activeAlarmController: AbortController | null = null;
  protected activeAlarmWork: Promise<void> | null = null;
  private topfiConnectionSaturatedForTest = false;
  private readonly topfiConnectionBudgetsForTest = new Set<TickFetchBudget>();
  private readonly pendingManualTestWork = new Set<Promise<unknown>>();
  private readonly manualTestAbortControllers = new Map<Promise<unknown>, AbortController>();
  private testAlarmSuppressionCount = 0;
  private testAlarmSuppressionSetForTest = false;

  protected abstract runAlarmWithDeadline(deadlineMs: number): Promise<void>;
  abstract override webSocketClose(socket: WebSocket): void;
  protected abstract runMigrations(): boolean;

  async setAfterChatSlotSyncForTest(enabled: boolean): Promise<void> {
    this.requireTestMode();
    this.testAfterChatSlotSync = enabled;
  }

  setLastChatReplyAtForTest(at: number): void {
    this.requireTestMode();
    this.lastChatReplyAt = at;
  }

  async fillEntityLimitsForTest(listId: number): Promise<void> {
    this.requireTestMode();
    if (!this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM user_list WHERE id = ?", listId).toArray()[0]) {
      throw new Error("test_list_not_found");
    }
    this.ctx.storage.transactionSync(() => {
      const alertCount = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM alert").one().n;
      for (let index = alertCount; index < ALERT_LIMIT; index += 1) {
        this.ctx.storage.sql.exec("INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)",
          `limit-fixture-alert-${index}`, JSON.stringify(standardDocument()), Date.now(), crypto.randomUUID());
      }
      const listCount = this.ctx.storage.sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM user_list WHERE system = 0").one().n;
      for (let index = listCount; index < USER_LIST_LIMIT; index += 1) {
        this.ctx.storage.sql.exec("INSERT INTO user_list (name, system, record_id) VALUES (?, 0, ?)",
          `limit-fixture-list-${index}`, crypto.randomUUID());
      }
      const memberCount = this.ctx.storage.sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", listId).one().n;
      for (let index = memberCount; index < LIST_MEMBER_LIMIT; index += 1) {
        const userId = String(20_000 + index);
        this.ctx.storage.sql.exec(
          "INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)",
          userId, listId, `limit_member_${index}`, `Limit Member ${index}`, Date.now());
      }
    });
  }

  overlayMediaTokenWritesForTest(): number {
    this.requireTestMode();
    return this.overlayMediaTokenWrites;
  }

  overlayMediaTokenForTest(): string | null {
    this.requireTestMode();
    return this.readKv("overlay_media_token");
  }

  async setStoredSceneForTest(messageId: string, scene: unknown): Promise<void> {
    this.requireTestMode();
    if (!isRecord(scene)) throw new TypeError("invalid_scene_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const current = parseJson(row.render);
    const render = isRecord(current) ? { ...current } : {};
    render.scene = structuredClone(scene);
    render.deadline_ms = 5_000;
    this.ctx.storage.sql.exec("UPDATE event SET render = ? WHERE seq = ?", JSON.stringify(render), row.seq);
  }

  async setStoredTtsTextForTest(messageId: string, text: string): Promise<void> {
    this.requireTestMode();
    if (typeof text !== "string" || text.length > 500) throw new TypeError("invalid_tts_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const current = parseJson(row.render);
    const render = isRecord(current) ? { ...current } : {};
    render.tts_text = text;
    this.ctx.storage.sql.exec("UPDATE event SET render = ? WHERE seq = ?", JSON.stringify(render), row.seq);
  }

  async setEventPayloadForTest(messageId: string, payload: unknown): Promise<void> {
    this.requireTestMode();
    if (!isRecord(payload) || JSON.stringify(payload).length > 64 * 1024) throw new TypeError("invalid_payload_fixture");
    const result = this.ctx.storage.sql.exec("UPDATE event SET payload = ? WHERE message_id = ?",
      JSON.stringify(payload), messageId);
    if (result.rowsWritten === 0) throw new TypeError("event_fixture_missing");
  }

  async setStoredTraceForTest(messageId: string, trace: unknown): Promise<void> {
    this.requireTestMode();
    if (JSON.stringify(trace).length > 16 * 1024) throw new TypeError("invalid_trace_fixture");
    const result = this.ctx.storage.sql.exec("UPDATE event SET trace = ? WHERE message_id = ?",
      JSON.stringify(trace), messageId);
    if (result.rowsWritten === 0) throw new TypeError("event_fixture_missing");
  }

  async rewritePendingEvaluationPlanForTest(messageId: string, patch: Record<string, unknown>): Promise<void> {
    this.requireTestMode();
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ? AND status = 'pending_eval'", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan) || !isRecord(patch)) throw new TypeError("pending_eval_fixture_missing");
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ? AND status = 'pending_eval'",
      JSON.stringify({ ...plan, ...patch }), row.seq);
  }

  async setStoredRenderFxForTest(messageId: string, fx: unknown[]): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(fx) || !fx.every(isRecord)) throw new TypeError("invalid_render_fx_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const stored = parseJson(row.render);
    const render = isRecord(stored) ? { ...stored } : {};
    render.fx = structuredClone(fx);
    this.ctx.storage.sql.exec("UPDATE event SET render = ? WHERE seq = ?", JSON.stringify(render), row.seq);
  }

  async setAlertDocRawForTest(alertId: number, doc: string): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(alertId) || alertId < 1 || typeof doc !== "string" || doc.length > 64 * 1024) {
      throw new TypeError("invalid_alert_fixture");
    }
    this.ctx.storage.sql.exec("UPDATE alert SET doc = ? WHERE id = ?", doc, alertId);
  }

  async setReplayOfForTest(messageId: string, replayOf: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(replayOf) || replayOf < 1) throw new TypeError("invalid_replay_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const plan = parseJson(row.plan);
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ?",
      JSON.stringify({ ...(isRecord(plan) ? plan : {}), replay_of: replayOf }), row.seq);
  }

  async setBlocklistedUserForTest(userId: string, blocked: boolean): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId) || typeof blocked !== "boolean") throw new TypeError("invalid_blocklist_fixture");
    const listId = this.ctx.storage.sql.exec<{ id: number }>(
      "SELECT id FROM user_list WHERE name = 'blocklist'").toArray()[0]?.id;
    if (!listId) throw new TypeError("blocklist_fixture_missing");
    if (blocked) this.ctx.storage.sql.exec(
      `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, 'blocked', 'Blocked', ?)
       ON CONFLICT(list_id, user_id) DO NOTHING`, userId, listId, Date.now());
    else this.ctx.storage.sql.exec("DELETE FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId);
  }

  async advanceDueTransitionsForTest(now: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(now)) throw new TypeError("invalid_transition_time_fixture");
    await this.advanceDueTransitions(now, this.fetcher);
  }

  processTopfiForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    return this.startManualTestWork((signal) => this.processTopfiForTestWork(now, signal));
  }

  private async processTopfiForTestWork(now: number, signal: AbortSignal): Promise<void> {
    this.testAlarmSuppressionCount += 1;
    this.writeKv("test_alarm_suppressed", "true");
    try {
      const activeAlarm = this.activeAlarmWork;
      if (activeAlarm) {
        this.activeAlarmController?.abort(new Error("manual_topfi_step"));
        this.resumeTestPauses();
        await activeAlarm.catch(() => undefined);
      }
      await this.ctx.storage.deleteAlarm();
      const saturated = this.topfiConnectionSaturatedForTest;
      this.topfiConnectionSaturatedForTest = false;
      const manualFetcher = this.createManualTestFetcher(signal);
      if (!saturated) {
        await this.processTopfi(now, manualFetcher);
        return;
      }
      const budget: TickFetchBudget = { requestCount: 0, deadlineAt: Date.now() + 8_000,
        activeConnections: REMOTE_FETCH_CONCURRENCY, connectionWaiters: [] };
      this.topfiConnectionBudgetsForTest.add(budget);
      const fetcher: ActionFetcher = (input, init, beforeDispatch) =>
        this.fetchActionNetwork(input, this.withManualTestSignal(input, init, signal), budget, beforeDispatch);
      try { await this.processTopfi(now, fetcher); }
      finally { this.topfiConnectionBudgetsForTest.delete(budget); }
    } finally {
      try { await this.ctx.storage.deleteAlarm(); }
      finally {
        this.testAlarmSuppressionCount = Math.max(0, this.testAlarmSuppressionCount - 1);
        this.writeKv("test_alarm_suppressed", this.testAlarmSuppressionCount > 0 ? "true" : "false");
      }
    }
  }

  processTopfiStepForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    return this.startManualTestWork((signal) => this.processTopfiStep(now, this.createManualTestFetcher(signal)));
  }

  async requestTopfiCheckForTest(): Promise<void> {
    this.requireTestMode();
    this.writeKv("topfi_check_requested", JSON.stringify({ requestedAt: Date.now() }));
  }

  async deferTopfiConnectionForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiConnectionSaturatedForTest = true;
  }

  async topfiConnectionWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return [...this.topfiConnectionBudgetsForTest].some((budget) => budget.connectionWaiters.length > 0);
  }

  async resumeTopfiConnectionForTest(): Promise<void> {
    this.requireTestMode();
    [...this.topfiConnectionBudgetsForTest].find((budget) => budget.connectionWaiters.length > 0)
      ?.connectionWaiters.shift()?.();
  }

  async deferTopfiPostSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiPostSecretPauseEnabledForTest = true;
    this.topfiPostSecretPauseEnteredForTest = false;
  }

  async topfiPostSecretReadWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiPostSecretPauseEnteredForTest;
  }

  async resumeTopfiPostSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiPostSecretPauseResolversForTest);
    this.topfiPostSecretPauseEnabledForTest = false;
  }

  async deferTopfiConfigurationSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiConfigurationSecretPauseEnabledForTest = true;
    this.topfiConfigurationSecretPauseEnteredForTest = false;
  }

  async topfiConfigurationSecretReadWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiConfigurationSecretPauseEnteredForTest;
  }

  async resumeTopfiConfigurationSecretReadForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiConfigurationSecretPauseResolversForTest);
    this.topfiConfigurationSecretPauseEnabledForTest = false;
  }

  async deferTopfiPostSendForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiPostSendPauseEnabledForTest = true;
    this.topfiPostSendPauseEnteredForTest = false;
  }

  async topfiPostSendWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiPostSendPauseEnteredForTest;
  }

  async resumeTopfiPostSendForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiPostSendPauseResolversForTest);
    this.topfiPostSendPauseEnabledForTest = false;
  }

  async deferTopfiStatusResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiStatusPauseEnabledForTest = true;
    this.topfiStatusPauseEnteredForTest = false;
  }

  async topfiStatusResponseWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiStatusPauseEnteredForTest;
  }

  async resumeTopfiStatusResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiStatusPauseResolversForTest);
    this.topfiStatusPauseEnabledForTest = false;
  }

  async deferTopfiPostResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.topfiPostResponsePauseEnabledForTest = true;
    this.topfiPostResponsePauseEnteredForTest = false;
  }

  async topfiPostResponseWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.topfiPostResponsePauseEnteredForTest;
  }

  async resumeTopfiPostResponseForTest(): Promise<void> {
    this.requireTestMode();
    this.releaseTestPauseResolvers(this.topfiPostResponsePauseResolversForTest);
    this.topfiPostResponsePauseEnabledForTest = false;
  }

  /** Pauses a resolving pending evaluation after its decision and before the transaction that adopts it. */
  async deferPendingEvalAdoptionForTest(): Promise<void> {
    this.requireTestMode();
    this.pendingEvalGapPauseEnabledForTest = true;
    this.pendingEvalGapPauseEnteredForTest = false;
  }

  async pendingEvalAdoptionWaitingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.pendingEvalGapPauseEnteredForTest;
  }

  async resumePendingEvalAdoptionForTest(): Promise<void> {
    this.requireTestMode();
    this.pendingEvalGapPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.pendingEvalGapPauseResolversForTest);
  }

  async processQueuedAlertForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    await this.processQueuedAlert(now, now + 8_000);
  }

  async deleteAlertForTest(alertId: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(alertId) || alertId < 1) throw new TypeError("invalid_alert_fixture");
    this.ctx.storage.sql.exec("DELETE FROM alert WHERE id = ?", alertId);
  }

  private dropAlertMediaColumnsForTest(): void {
    const columns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(alert)").toArray()
      .map((column) => column.name);
    for (const name of ["media_last_id", "media_next_id"]) {
      if (columns.includes(name)) this.ctx.storage.sql.exec(`ALTER TABLE alert DROP COLUMN ${name}`);
    }
  }

  private dropRuleIncludeGiftsForTest(): void {
    const columns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(rule)").toArray()
      .map((column) => column.name);
    if (columns.includes("include_gifts")) this.ctx.storage.sql.exec("ALTER TABLE rule DROP COLUMN include_gifts");
  }

  private dropMediaTrimColumnsForTest(): void {
    const columns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(media)").toArray()
      .map((column) => column.name);
    for (const name of ["trim_start_ms", "trim_end_ms"]) {
      if (columns.includes(name)) this.ctx.storage.sql.exec(`ALTER TABLE media DROP COLUMN ${name}`);
    }
  }

  private dropSchema17ForTest(): void {
    for (const table of ["change_element", "change_entry"]) this.ctx.storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const [table, names] of [["media", ["trashed_at"]],
      ["rule", ["activation_state", "activation_revision", "activation_operation"]]] as const) {
      const columns = this.ctx.storage.sql.exec<{ name: string }>(`PRAGMA table_info(${table})`).toArray()
        .map((column) => column.name);
      for (const name of names) {
        if (columns.includes(name)) this.ctx.storage.sql.exec(`ALTER TABLE ${table} DROP COLUMN ${name}`);
      }
    }
  }

  private dropSchema18ForTest(): void {
    for (const table of ["widget_live", "widget_place", "widget"]) this.ctx.storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
  }

  private dropSchema19ForTest(): void {
    for (const table of ["widget_live_overlay", "overlay_alert", "overlay"]) {
      this.ctx.storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
    }
  }

  /** The state before migration 19: without the tables for scenes. */
  async prepareSchema18ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropSchema19ForTest();
      this.writeKv("schema_version", "18");
    });
  }

  async prepareSchema15ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropMediaTrimColumnsForTest();
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      this.writeKv("schema_version", "15");
    });
  }

  async prepareSchema14ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropRuleIncludeGiftsForTest();
      this.dropMediaTrimColumnsForTest();
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      this.writeKv("schema_version", "14");
    });
  }

  /** The state before migration 17: no change tables and none of its columns, but both trim columns on media. */
  async prepareSchema16ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      const columns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(media)").toArray()
        .map((column) => column.name);
      for (const name of ["trim_start_ms", "trim_end_ms"]) {
        if (!columns.includes(name)) this.ctx.storage.sql.exec(`ALTER TABLE media ADD COLUMN ${name} INTEGER`);
      }
      this.writeKv("schema_version", "16");
    });
  }

  /**
   * Turns schema 16 into schema 17 without the migration: both change tables with their indexes, `media.trashed_at` and
   * the three activation columns on rule. This is the fixed contract of schema 17 that migration 17 is compared with,
   * not a draft of it. Does nothing on a channel that already is on version 17, 18 or 19.
   */
  async prepareSchema17ForTest(): Promise<void> {
    this.requireTestMode();
    if (["17", "18", "19"].includes(this.readKv("schema_version") ?? "")) return;
    this.ctx.storage.transactionSync(() => {
      for (const statement of [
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
      ]) this.ctx.storage.sql.exec(statement);
      this.writeKv("schema_version", "17");
    });
  }

  /** Writes plan or render of an event unchecked, also as broken JSON. */
  async setEventJsonRawForTest(messageId: string, column: "plan" | "render", value: string | null): Promise<void> {
    this.requireTestMode();
    if (column !== "plan" && column !== "render" || value !== null && typeof value !== "string") {
      throw new TypeError("invalid_event_json_fixture");
    }
    const result = this.ctx.storage.sql.exec(`UPDATE event SET ${column} = ? WHERE message_id = ?`, value, messageId);
    if (result.rowsWritten === 0) throw new TypeError("event_fixture_missing");
  }

  async prepareSchema13ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropAlertMediaColumnsForTest();
      this.dropRuleIncludeGiftsForTest();
      this.dropMediaTrimColumnsForTest();
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      this.writeKv("schema_version", "13");
    });
  }

  async alertMediaStateForTest(alertId: number): Promise<{
    media_last_id: number | null; media_next_id: number | null; revision: number; updated_at: number;
  }> {
    this.requireTestMode();
    const row = this.ctx.storage.sql.exec<{
      media_last_id: number | null; media_next_id: number | null; revision: number; updated_at: number;
    }>("SELECT media_last_id, media_next_id, revision, updated_at FROM alert WHERE id = ?", alertId).toArray()[0];
    if (!row) throw new Error("test_alert_not_found");
    return row;
  }

  async alertColumnsForTest(): Promise<string[]> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(alert)").toArray().map((c) => c.name);
  }

  /** `durationMs` defaults to 1 s for a video and none for an image; `null` stores no length. */
  async insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number> {
    this.requireTestMode();
    const mime = kind === "video" ? "video/mp4" : "image/png";
    return this.ctx.storage.sql.exec<{ id: number }>(
      `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
       VALUES (?, ?, ?, 1, ?, NULL, NULL, ?, ?) RETURNING id`,
      `c/fixture/media/${name}`, kind, mime, durationMs !== undefined ? durationMs : kind === "video" ? 1_000 : null, name, Date.now()
    ).one().id;
  }

  async setAlertMediaStateForTest(alertId: number, lastId: number | null, nextId: number | null): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.sql.exec("UPDATE alert SET media_last_id = ?, media_next_id = ? WHERE id = ?",
      lastId, nextId, alertId);
  }

  /** The given values are drawn in order, then the choice is random again. */
  async setMediaRandomForTest(values: number[]): Promise<void> {
    this.requireTestMode();
    const queued = [...values];
    this.mediaRandom = () => queued.shift() ?? Math.random();
  }

  async prepareSchema8ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropAlertMediaColumnsForTest();
      this.dropRuleIncludeGiftsForTest();
      this.dropMediaTrimColumnsForTest();
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      this.ctx.storage.sql.exec("DROP TRIGGER IF EXISTS event_log_history");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN history");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN trace");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_notice");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_state");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_end_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_message_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_transition");
      this.ctx.storage.sql.exec("ALTER TABLE seen_id DROP COLUMN arrival_seq");
      this.ctx.storage.sql.exec("DELETE FROM kv WHERE key = 'sub_arrival_seq'");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN delivery_attempts");
      this.writeKv("schema_version", "8");
    });
  }

  async prepareSchema9ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropAlertMediaColumnsForTest();
      this.dropRuleIncludeGiftsForTest();
      this.dropMediaTrimColumnsForTest();
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_notice");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_state");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_end_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_message_reconcile");
      this.ctx.storage.sql.exec("DROP TABLE IF EXISTS sub_transition");
      this.ctx.storage.sql.exec("ALTER TABLE seen_id DROP COLUMN arrival_seq");
      this.ctx.storage.sql.exec("DELETE FROM kv WHERE key = 'sub_arrival_seq'");
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN delivery_attempts");
      this.writeKv("schema_version", "9");
    });
  }

  async prepareSchema10ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
      this.dropAlertMediaColumnsForTest();
      this.dropRuleIncludeGiftsForTest();
      this.dropMediaTrimColumnsForTest();
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN delivery_attempts");
      this.writeKv("schema_version", "10");
    });
  }

  async eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE message_id = ?", messageId)
      .toArray()[0] ?? null;
  }

  async stripSubscriptionNoticeDeadlineForTest(messageId: string): Promise<void> {
    this.requireTestMode();
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ? AND status = 'pending_eval'", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan)) throw new TypeError("invalid_pending_notice_fixture");
    delete plan.notice_deadline_at;
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ?", JSON.stringify(plan), row.seq);
  }

  async prepareReleasedSubNoticeHoldForTest(messageId: string, deadlineAt: number, noticeReceivedAt: number): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(deadlineAt) ||
        !Number.isSafeInteger(noticeReceivedAt)) throw new TypeError("invalid_pending_notice_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ? AND status = 'pending_eval'", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan)) throw new TypeError("invalid_pending_notice_fixture");
    plan.notice_hold_required = true;
    plan.notice_deadline_at = deadlineAt;
    plan.hold_until = deadlineAt;
    plan.sub_family_barrier = true;
    plan.notice_evidence_only = true;
    plan.notice_received_at = noticeReceivedAt;
    delete plan.deferred_by_subscribe;
    delete plan.self_subscribe_hold;
    delete plan.defer_until_seq;
    delete plan.defer_until_end_seq;
    delete plan.merge_blocked_seq;
    this.ctx.storage.sql.exec("UPDATE event SET plan = ? WHERE seq = ? AND status = 'pending_eval'",
      JSON.stringify(plan), row.seq);
  }

  async setSubNoticeReceivedAtForTest(userId: string, tierKey: string, receivedAt: number): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId) || !["1000", "2000", "3000", "gift", "unknown"].includes(tierKey) ||
        !Number.isSafeInteger(receivedAt)) throw new TypeError("invalid_sub_notice_fixture");
    this.ctx.storage.sql.exec("UPDATE sub_notice SET received_at = ? WHERE user_id = ? AND tier_key = ?",
      receivedAt, userId, tierKey);
  }

  async validateStoredUserTokenForTest(accessToken: string, generation: number): Promise<void> {
    this.requireTestMode();
    await this.validateStoredUserToken(accessToken, generation);
  }

  async validateCurrentUserTokenForTest(): Promise<string | null> {
    this.requireTestMode();
    try { await this.getUserAccessToken(); return null; } catch (error) {
      return error instanceof Error ? error.message : "user_token_validation_failed";
    }
  }

  async streamSnapshotForTest(): Promise<{
    live: boolean | null; session_id: number | null; fetched_at: number | null;
    transition_at: number | null;
    sessions: Array<{ id: number; started_at: number; ended_at: number | null }>;
  }> {
    this.requireTestMode();
    const state = parseJson(this.readKv("channel_state"));
    return {
      live: isRecord(state) && typeof state.live === "boolean" ? state.live : null,
      session_id: isRecord(state) && Number.isSafeInteger(state.session_id) ? state.session_id as number : null,
      fetched_at: isRecord(state) && Number.isSafeInteger(state.fetched_at) ? state.fetched_at as number : null,
      transition_at: Number(this.readKv("stream_transition_at")) || null,
      sessions: this.ctx.storage.sql.exec<{ id: number; started_at: number; ended_at: number | null }>(
        "SELECT id, started_at, ended_at FROM session ORDER BY id"
      ).toArray()
    };
  }

  async setUserValidatedAtForTest(at: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(at) || at < 0) throw new TypeError("invalid_validation_timestamp");
    this.writeKv("user_token_validated_at", String(at));
  }

  async statsForTest(): Promise<Array<{ session_id: number; event_type: string; n: number; amount: number }>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ session_id: number; event_type: string; n: number; amount: number }>(
      "SELECT session_id, event_type, n, amount FROM stat ORDER BY session_id, event_type"
    ).toArray();
  }

  async setFollowWaveFixtureForTest(input: {
    threshold: number; windowS: number; recentAt: number[];
    wave: { active: boolean; ignored: number; started_at: number; below_since: number | null };
  }): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(input.threshold) || input.threshold < 1 || input.threshold > 1_000 ||
        !Number.isSafeInteger(input.windowS) || input.windowS < 1 || input.windowS > 3_600 ||
        !Array.isArray(input.recentAt) || !input.recentAt.every((at) => Number.isSafeInteger(at) && at > 0)) {
      throw new TypeError("invalid_follow_wave_fixture");
    }
    const config = parseJson(this.readKv("config"));
    const current = isRecord(config) ? config : {};
    this.writeKv("config", JSON.stringify({ ...current, follow_wave: { threshold: input.threshold, window_s: input.windowS } }));
    this.ctx.storage.sql.exec("DELETE FROM recent WHERE event_type = 'channel.follow'");
    for (const at of input.recentAt) {
      this.ctx.storage.sql.exec("INSERT INTO recent (event_type, user_id, at_ms) VALUES ('channel.follow', NULL, ?)", at);
    }
    this.writeKv("follow_wave", JSON.stringify(input.wave));
  }

  async setBlockTermsForTest(terms: string[]): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(terms) || !terms.every((term) => typeof term === "string" && term.length <= 100)) {
      throw new TypeError("invalid_block_terms_fixture");
    }
    this.writeKv("block_terms", JSON.stringify(terms));
  }

  /** A chat message as the widgets get it, without the rules and without the time at which it was written. */
  tapChatForTest(event: unknown, messageId: string): void {
    this.requireTestMode();
    if (!isRecord(event)) throw new TypeError("invalid_event_fixture");
    this.tapChat(event, messageId, null, Date.now());
  }

  /** Only what `timing` names is different, and only in this object until it restarts. `Infinity` switches the timer off. */
  setWidgetTimingForTest(timing: Partial<WidgetTiming>): void {
    this.requireTestMode();
    if (!isRecord(timing) || !Object.entries(timing).every(([key, ms]) =>
      key in HOT_WORDS_TIMING && typeof ms === "number" && ms >= 0)) throw new TypeError("invalid_widget_timing_fixture");
    const { runtime } = this.widgetContext();
    runtime.timing = { ...runtime.timing, ...timing };
  }

  /** Lets the alarm fetch the emotes of 7TV. Without fixtures for both lists that reaches the network. */
  fetchSevenTvForTest(): void {
    this.requireTestMode();
    this.writeKv(SEVENTV_TEST_KEY, "true");
  }

  /** The emotes of the channel, in the form of 7TV, as if they had been fetched. */
  setSevenTvForTest(emotes: unknown): void {
    this.requireTestMode();
    storeSevenTv(this.widgetContext(), SEVENTV_CHANNEL_KEY, parseSevenTvEmotes(emotes));
  }

  /** `bodyIncludes`: Die Antwort gilt nur für eine Anfrage, deren Inhalt diesen Text enthält. */
  async setFetchFixturesForTest(responses: Array<{ path?: string; bodyIncludes?: string; status?: number; body?: unknown;
    headers?: Record<string, string>; text?: string; error?: string; delayMs?: number }>): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(responses) || !responses.every((item) => isRecord(item) &&
        (item.path === undefined || typeof item.path === "string" && /^\/[a-z0-9/_-]+$/u.test(item.path)) &&
        (item.bodyIncludes === undefined || typeof item.bodyIncludes === "string" && item.bodyIncludes !== "") &&
        (item.status === undefined || Number.isSafeInteger(item.status) && item.status >= 100 && item.status <= 599) &&
        (item.headers === undefined || isRecord(item.headers) && Object.values(item.headers).every((value) => typeof value === "string")) &&
        (item.text === undefined || typeof item.text === "string" && item.text.length <= MAX_TOPFI_RESPONSE_BYTES) &&
        (item.error === undefined || typeof item.error === "string") &&
        (item.delayMs === undefined || Number.isSafeInteger(item.delayMs) && item.delayMs >= 0 && item.delayMs <= 10_000))) {
      throw new TypeError("invalid_fetch_fixture");
    }
    this.fetchFixtures = responses.map((item) => ({ ...item }));
    this.fetchCalls.length = 0;
  }

  async runFxForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    await this.processFx(now, now + 8_000);
  }

  async processPendingEvaluationsForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    await this.processPendingEvaluations(now);
  }

  async expireFxDeadlineForTest(messageId: string): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.sql.exec("UPDATE event SET fx_due_at = ? WHERE message_id = ? AND fx_pending = 1",
      Date.now() - 1, messageId);
  }

  async markFxActionRunningForTest(messageId: string, index: number): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(index) || index < 0) {
      throw new TypeError("invalid_fx_fixture");
    }
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ?", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan) || !Array.isArray(plan.actions) || !isRecord(plan.actions[index])) {
      throw new TypeError("invalid_fx_fixture");
    }
    this.saveFxAction(row.seq, index, { state: "running", attempt_at: Date.now() }, Date.now() - 1);
  }

  async setGeneratedChatTextForTest(messageId: string, index: number, text: string): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(index) || index < 0 ||
        typeof text !== "string" || text.length < 1 || text.length > 300) throw new TypeError("invalid_fx_fixture");
    const row = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE message_id = ?", messageId
    ).toArray()[0];
    const plan = parseJson(row?.plan ?? null);
    if (!row || !isRecord(plan) || !Array.isArray(plan.actions) || !isRecord(plan.actions[index]) ||
        plan.actions[index].type !== "chat_reply" || plan.actions[index].mode !== "claude") {
      throw new TypeError("invalid_fx_fixture");
    }
    this.saveFxAction(row.seq, index, { generated_text: text });
  }

  async fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string;
    redirect?: RequestRedirect; topfiApiKeyMatchesSecret?: boolean }>> {
    this.requireTestMode();
    return this.fetchCalls.map((call) => ({ ...call, headers: { ...call.headers } }));
  }

  async topfiPostsForTest(): Promise<number[]> {
    this.requireTestMode();
    const stored = parseJson(this.readKv("topfi_posts"));
    return Array.isArray(stored) ? stored.filter((at): at is number => Number.isSafeInteger(at)) : [];
  }

  async lastTickRequestCountForTest(): Promise<number> {
    this.requireTestMode();
    return this.lastTickRequestCount;
  }

  async tokenRequestsForTest(): Promise<number> {
    this.requireTestMode();
    return this.testTokenRequestCount;
  }

  async clearAppTokenForTest(): Promise<void> {
    this.requireTestMode();
    this.writeKv("app_token", "null");
  }

  async setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void> {
    this.requireTestMode();
    if (!isRecord(patch) || Object.values(patch).some((value) => value !== null && typeof value !== "string")) {
      throw new TypeError("invalid_action_environment_fixture");
    }
    this.actionEnvOverrides = { ...this.actionEnvOverrides, ...patch };
  }

  async setUserAccessTokenForTest(token: string): Promise<void> {
    this.requireTestMode();
    if (typeof token !== "string" || !token) throw new TypeError("invalid_user_token_fixture");
    this.userAccessTokenOverrideForTest = token;
  }

  async setThrowNextFxActionForTest(): Promise<void> {
    this.requireTestMode();
    this.throwNextFxActionForTest = true;
  }

  async setThrowCounterActionAfterValueForTest(): Promise<void> {
    this.requireTestMode();
    this.throwCounterActionAfterValueForTest = true;
  }

  async setCounterValueForTest(name: string, value: number): Promise<void> {
    this.requireTestMode();
    if (!isCounterName(name) || !Number.isSafeInteger(value)) throw new TypeError("invalid_counter_fixture");
    this.ctx.storage.sql.exec(
      `INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      name, name, value, Date.now()
    );
  }

  async simulateDeletedCounterWithPendingPlanForTest(name: string): Promise<void> {
    this.requireTestMode();
    if (!isCounterName(name) || !this.readCounter(name)) throw new TypeError("invalid_counter_fixture");
    this.ctx.storage.transactionSync(() => {
      this.reserveCounterName(name);
      this.ctx.storage.sql.exec("DELETE FROM counter WHERE name = ?", name);
    });
  }

  async setEventStatusForTest(messageId: string, status: EventStatus): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !["done", "failed", "expired", "queued", "ignored"].includes(status)) {
      throw new TypeError("invalid_event_status_fixture");
    }
    this.ctx.storage.sql.exec("UPDATE event SET status = ? WHERE message_id = ?", status, messageId);
  }

  async setLegacyAttemptsForTest(messageId: string, attempts: number, topfiAttempts?: number): Promise<void> {
    this.requireTestMode();
    if (typeof messageId !== "string" || !Number.isSafeInteger(attempts) || attempts < 0 ||
        topfiAttempts !== undefined && (!Number.isSafeInteger(topfiAttempts) || topfiAttempts < 0)) {
      throw new TypeError("invalid_attempts_fixture");
    }
    const row = this.ctx.storage.sql.exec<{ seq: number; render: string | null }>(
      "SELECT seq, render FROM event WHERE message_id = ?", messageId).toArray()[0];
    if (!row) throw new TypeError("event_fixture_missing");
    const parsedRender = parseJson(row.render);
    const render = isRecord(parsedRender) ? { ...parsedRender } : {};
    if (topfiAttempts !== undefined) {
      const currentTopfi = isRecord(render.topfi) ? { ...render.topfi } : {};
      render.topfi = { ...currentTopfi, attempts: topfiAttempts };
    }
    this.ctx.storage.sql.exec("UPDATE event SET attempts = ?, render = ? WHERE seq = ?",
      attempts, JSON.stringify(render), row.seq);
  }

  async setWebhookTargetFixtureForTest(id: string, url: string): Promise<void> {
    this.requireTestMode();
    const channelId = this.readKv("channel_id");
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)[0];
    if (!channelId || !key || !/^[A-Za-z0-9_-]{1,64}$/u.test(id)) throw new TypeError("invalid_webhook_fixture");
    const envelope = await encryptAesGcm(key.bytes, url, `${channelId}|webhook|${id}`);
    this.ctx.storage.transactionSync(() => {
      const current = this.readWebhookTargetRows().filter((target) => target.id !== id);
      current.push({ id, name: "Fixture target", host: "discord.com", kid: key.kid, ...envelope });
      this.writeKv("webhook_targets", JSON.stringify(current));
    });
  }

  async setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices: unknown[] = []): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(ruleId) || ruleId < 1 || !Array.isArray(alwaysActions) || !Array.isArray(choices)) {
      throw new TypeError("invalid_legacy_rule_fixture");
    }
    this.ctx.storage.sql.exec("UPDATE rule SET always_actions = ?, choices = ? WHERE id = ?",
      JSON.stringify(alwaysActions), JSON.stringify(choices), ruleId);
    this.invalidateRuleCache();
  }

  async setLegacyRuleConditionsForTest(ruleId: number, conditions: RuleConditions): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(ruleId) || ruleId < 1 || !isRecord(conditions) || conditions.v !== 1 ||
        !Array.isArray(conditions.all)) throw new TypeError("invalid_legacy_rule_fixture");
    this.ctx.storage.sql.exec("UPDATE rule SET conditions = ?, needs_remote = 1 WHERE id = ?",
      JSON.stringify(conditions), ruleId);
    this.invalidateRuleCache();
  }

  async setCooldownForTest(ruleId: number, scopeKey: string, untilMs: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(ruleId) || ruleId < 1 || typeof scopeKey !== "string" ||
        !Number.isSafeInteger(untilMs)) throw new TypeError("invalid_cooldown_fixture");
    this.writeCooldown({ ruleId, scopeKey, untilMs });
  }

  async installVersion11RuleFixtureForTest(rows: Array<Record<string, unknown>>, counters: string[] = []): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(rows) || !Array.isArray(counters) || rows.some((row) => !isRecord(row) ||
        !["channel.subscribe", "channel.subscription.message"].includes(String(row.event_type)) ||
        !Number.isSafeInteger(row.position) || typeof row.name !== "string" || !isRecord(row.conditions) ||
        !Array.isArray(row.always_actions) || !Array.isArray(row.choices))) throw new TypeError("invalid_rule_migration_fixture");
    this.ctx.storage.transactionSync(() => {
      this.dropAlertMediaColumnsForTest();
      this.dropRuleIncludeGiftsForTest();
      this.dropMediaTrimColumnsForTest();
      this.dropSchema17ForTest();
      this.dropSchema18ForTest();
      this.dropSchema19ForTest();
      const ruleColumns = this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(rule)").toArray();
      if (ruleColumns.some((column) => column.name === "is_legacy_fallback")) {
        this.ctx.storage.sql.exec("ALTER TABLE rule DROP COLUMN is_legacy_fallback");
      }
      this.ctx.storage.sql.exec("DELETE FROM rule WHERE event_type IN ('alertwerk.sub', 'channel.subscribe', 'channel.subscription.message')");
      for (const row of rows) this.ctx.storage.sql.exec(
        `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
           cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, updated_at,
           record_id)
         VALUES (?, ?, 1, ?, ?, NULL, ?, ?, 0, ?, ?, ?, 0, NULL, ?, ?)`,
        row.event_type, row.position, row.name, JSON.stringify(row.conditions),
        Number.isSafeInteger(row.cooldown_s) ? row.cooldown_s : 0,
        row.cooldown_scope === "user" ? "user" : "rule", row.is_fallback === true ? 1 : 0,
        JSON.stringify(row.always_actions), JSON.stringify(row.choices), Date.now(), crypto.randomUUID()
      );
      for (const counter of counters) this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, NULL, ?)",
        counter, counter, Date.now()
      );
      this.writeKv("schema_version", "11");
    });
    this.invalidateRuleCache();
  }

  async rulesForTest(eventType: string): Promise<Array<Record<string, unknown>>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE event_type = ? ORDER BY position, id", eventType)
      .toArray().map((row) => this.ruleFromRow(row) as unknown as Record<string, unknown>);
  }

  async failNextIngestAfterEventForTest(): Promise<void> {
    this.requireTestMode();
    this.shouldFailNextIngestAfterEventForTest = true;
  }

  async followWaveForTest(): Promise<{ active: boolean; ignored: number; started_at: number; below_since: number | null }> {
    this.requireTestMode();
    return this.readFollowWave();
  }

  async scheduleAlarmForTest(at: number): Promise<void> {
    this.requireTestMode();
    await this.ctx.storage.setAlarm(at);
  }

  async runAlarmForTest(deadlineMs = 8_000): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 8_000) {
      throw new TypeError("invalid_alarm_deadline_fixture");
    }
    await this.runAlarmWithDeadline(deadlineMs);
  }

  async deferFetchRequestForTest(path: string): Promise<void> {
    this.requireTestMode();
    if (!path.startsWith("/")) throw new TypeError("invalid_fetch_gate_path");
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => { resolveEntered = resolve; });
    let resolveRelease!: () => void;
    const release = new Promise<void>((resolve) => { resolveRelease = resolve; });
    this.testFetchRequestGates.push({ path, entered, resolveEntered, enteredState: false, release, resolveRelease });
    if (this.testFetchRequestGates.length === 1) this.testFetchRequestGateAborted = false;
  }

  async waitForFetchRequestForTest(): Promise<void> {
    this.requireTestMode();
    const gate = this.testFetchRequestGates.find((candidate) => !candidate.enteredState) ??
      this.testFetchRequestGates.at(-1);
    if (!gate) throw new Error("fetch_gate_not_configured");
    await gate.entered;
  }

  async fetchRequestAbortedForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.testFetchRequestGateAborted;
  }

  async alarmSuppressedForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.readKv("test_alarm_suppressed") === "true";
  }

  async resumeFetchRequestForTest(): Promise<void> {
    this.requireTestMode();
    for (const gate of this.testFetchRequestGates) gate.resolveRelease();
  }

  async getAlarmForTest(): Promise<number | null> {
    this.requireTestMode();
    return this.ctx.storage.getAlarm();
  }

  async nextWakeForTest(now: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(now)) throw new TypeError("invalid_alarm_time_fixture");
    await this.nextWake(now);
  }

  async deleteAlarmForTest(): Promise<void> {
    this.requireTestMode();
    await this.ctx.storage.deleteAlarm();
  }

  async cancelAndDrainAlarmForTest(): Promise<void> {
    this.requireTestMode();
    this.activeAlarmController?.abort(new Error("test_cleanup"));
    this.resumeTestPauses();
    const work = this.activeAlarmWork;
    if (work) await work.catch(() => undefined);
    await this.ctx.storage.deleteAlarm();
  }

  closeSocketsForTest(): void {
    this.requireTestMode();
    for (const socket of this.ctx.getWebSockets()) {
      closeSocket(socket, "test_cleanup");
      this.webSocketClose(socket);
    }
  }

  private resumeTestPauses(): void {
    this.topfiConnectionSaturatedForTest = false;
    for (const budget of this.topfiConnectionBudgetsForTest) {
      this.releaseTestPauseResolvers(budget.connectionWaiters);
    }
    this.topfiPostSecretPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiPostSecretPauseResolversForTest);
    this.pendingEvalGapPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.pendingEvalGapPauseResolversForTest);
    this.topfiConfigurationSecretPauseEnabledForTest = false;
    for (const gate of this.testFetchRequestGates.splice(0)) {
      gate.resolveEntered();
      gate.resolveRelease();
    }
    this.releaseTestPauseResolvers(this.topfiConfigurationSecretPauseResolversForTest);
    this.topfiPostSendPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiPostSendPauseResolversForTest);
    this.topfiStatusPauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiStatusPauseResolversForTest);
    this.topfiPostResponsePauseEnabledForTest = false;
    this.releaseTestPauseResolvers(this.topfiPostResponsePauseResolversForTest);
  }

  private releaseTestPauseResolvers(resolvers: Array<() => void>): void {
    for (const resolve of resolvers.splice(0)) resolve();
  }

  private startManualTestWork<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const work = operation(controller.signal);
    this.pendingManualTestWork.add(work);
    this.manualTestAbortControllers.set(work, controller);
    const forget = (): void => {
      this.pendingManualTestWork.delete(work);
      this.manualTestAbortControllers.delete(work);
    };
    void work.then(forget, forget);
    return work;
  }

  private createManualTestFetcher(signal: AbortSignal): ActionFetcher {
    return (input, init, beforeDispatch) => this.fetcher(input,
      this.withManualTestSignal(input, init, signal), beforeDispatch);
  }

  private withManualTestSignal(input: RequestInfo | URL, init: RequestInit | undefined,
    signal: AbortSignal): RequestInit {
    const sourceSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return { ...init, signal: sourceSignal ? AbortSignal.any([sourceSignal, signal]) : signal };
  }

  async drainBackgroundWorkForTest(): Promise<void> {
    this.requireTestMode();
    while (this.pendingBackgroundWork.size > 0) {
      await Promise.allSettled([...this.pendingBackgroundWork]);
    }
  }

  async drainManualOperationsForTest(): Promise<void> {
    this.requireTestMode();
    for (const controller of this.manualTestAbortControllers.values()) {
      controller.abort(new Error("test_cleanup"));
    }
    this.resumeTestPauses();
    while (this.pendingManualTestWork.size > 0) {
      await Promise.allSettled([...this.pendingManualTestWork]);
    }
  }

  async suppressPendingEvalAlarmForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    this.writeKv("test_pending_eval_alarm_suppressed", suppress ? "true" : "false");
  }

  async suppressFxAlarmForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    this.writeKv("test_fx_alarm_suppressed", suppress ? "true" : "false");
  }

  async suppressAlarmsForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    await this.setAlarmSuppressionForTest(suppress);
    if (suppress) await this.cancelAndDrainAlarmForTest();
  }

  async setAlarmSuppressionForTest(suppress: boolean): Promise<void> {
    this.requireTestMode();
    if (suppress !== this.testAlarmSuppressionSetForTest) {
      this.testAlarmSuppressionSetForTest = suppress;
      this.testAlarmSuppressionCount = Math.max(0, this.testAlarmSuppressionCount + (suppress ? 1 : -1));
    }
    this.writeKv("test_alarm_suppressed", this.testAlarmSuppressionCount > 0 ? "true" : "false");
  }

  async expireCategoryCacheForTest(): Promise<void> {
    this.requireTestMode();
    const state = parseJson(this.readKv("channel_state"));
    if (!isRecord(state) || !isRecord(state.category)) throw new TypeError("category_cache_missing");
    this.writeKv("channel_state", JSON.stringify({ ...state, category_fetched_at: Date.now() - CATEGORY_CACHE_TTL_MS - 1 }));
  }

  async expireAccountAgeCacheForTest(userId: string): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId)) throw new TypeError("invalid_user_id_fixture");
    const result = this.ctx.storage.sql.exec(
      "UPDATE user_cache SET account_age_fetched_at = ? WHERE user_id = ?",
      Date.now() - ACCOUNT_AGE_CACHE_TTL_MS - 1, userId);
    if (result.rowsWritten === 0) throw new TypeError("account_age_cache_missing");
  }

  ownerHelloAtForTest(role: SocketAttachment["role"]): number | null {
    this.requireTestMode();
    this.getOwner(role);
    const owner = this.findOwner(role);
    return owner ? readAttachment(owner).helloAt : null;
  }

  /** Replaces the scenes every alert is in; null restores the real ones. */
  setDeliveryOverlaysForTest(overlays: DeliveryOverlay[] | null): void {
    this.requireTestMode();
    this.deliveryOverlaysOverrideForTest = overlays;
  }

  /**
   * Creates a further scene, with an alert switched on in it if one is named; with `onlyHere` that alert is switched off
   * in the first scene. The Worker signs its link.
   */
  async addOverlayForTest(input: { name: string; w: number; h: number; alertId: number | null; onlyHere: boolean }):
      Promise<{ key: string; linkId: string }> {
    this.requireTestMode();
    const [key, linkId] = [crypto.randomUUID(), createLinkId()];
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("INSERT INTO overlay (record_id, name, w, h, link_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        key, input.name, input.w, input.h, linkId, Date.now());
      if (input.alertId === null) return;
      const added = this.ctx.storage.sql.exec(`INSERT INTO overlay_alert (overlay, alert_record_id, "on")
        SELECT ?, record_id, 1 FROM alert WHERE id = ?`, key, input.alertId);
      if (added.rowsWritten === 0) throw new TypeError("alert_fixture_missing");
      if (input.onlyHere) {
        this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO overlay_alert (overlay, alert_record_id, "on")
          SELECT ?, record_id, 0 FROM alert WHERE id = ?`, MAIN_OVERLAY, input.alertId);
      }
    });
    await this.refreshOverlayTokens();
    await this.nextWake();
    return { key, linkId };
  }

  /** Puts the open page with this `helloAt` into a scene. */
  setSocketOverlayForTest(helloAt: number, overlay: string): void {
    this.requireTestMode();
    const socket = this.getWebSockets("overlay").find((candidate) => readAttachment(candidate).helloAt === helloAt);
    if (!socket) throw new TypeError("overlay_socket_missing");
    socket.serializeAttachment({ ...readAttachment(socket), overlay });
  }

  async setAutoResponseFreshnessForTest(helloAt: number, fresh: boolean): Promise<void> {
    this.requireTestMode();
    this.autoResponseTimestampsForTest.set(helloAt, new Date(Date.now() - (fresh ? 0 : 90_001)));
  }

  async userCacheCleanupRowsExaminedForTest(): Promise<number> {
    this.requireTestMode();
    return this.userCacheCleanupRowsExamined;
  }

  async comboWindowReadsForTest(): Promise<number> {
    this.requireTestMode();
    return this.comboWindowReadCount;
  }

  async inspectSchema(): Promise<{
    tables: string[];
    indexes: string[];
    indexDefinitions: Record<string, string>;
    fallbackCounts: Record<string, number>;
    alertNames: string[];
    schemaVersion: string | null;
    seededAlerts: Array<{ name: string; doc: string }>;
    soundMetadata: { mime: string; duration_ms: number | null } | null;
    eventColumns: string[];
    ruleColumns: string[];
    mediaColumns: string[];
  }> {
    this.requireTestMode();
    const tables = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name"
    ).toArray().map((row) => row.name);
    const indexes = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).toArray().map((row) => row.name);
    const indexDefinitions = Object.fromEntries(this.ctx.storage.sql.exec<{ name: string; sql: string }>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).toArray().map((row) => [row.name, row.sql]));
    const fallbackRows = this.ctx.storage.sql.exec<{ event_type: string; count: number }>(
      "SELECT event_type, COUNT(*) AS count FROM rule WHERE is_fallback = 1 GROUP BY event_type ORDER BY event_type"
    ).toArray();
    return {
      tables,
      indexes,
      indexDefinitions,
      fallbackCounts: Object.fromEntries(fallbackRows.map((row) => [row.event_type, row.count])),
      alertNames: this.ctx.storage.sql.exec<{ name: string }>("SELECT name FROM alert ORDER BY id")
        .toArray().map((row) => row.name),
      schemaVersion: this.readKv("schema_version"),
      seededAlerts: this.ctx.storage.sql.exec<{ name: string; doc: string }>(
        "SELECT name, doc FROM alert ORDER BY id"
      ).toArray(),
      soundMetadata: this.ctx.storage.sql.exec<{ mime: string; duration_ms: number | null }>(
        "SELECT mime, duration_ms FROM media WHERE r2_key = 'default/standard.mp3'"
      ).toArray()[0] ?? null,
      eventColumns: this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(event)")
        .toArray().map((row) => row.name),
      ruleColumns: this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(rule)")
        .toArray().map((row) => row.name),
      mediaColumns: this.ctx.storage.sql.exec<{ name: string }>("PRAGMA table_info(media)")
        .toArray().map((row) => row.name)
    };
  }

  async runMigrationsForTest(scheduleAuxReconcile = true): Promise<void> {
    this.requireTestMode();
    this.runMigrations();
    const channelId = this.readKv("channel_id");
    if (scheduleAuxReconcile && channelId && this.isActivated() && !this.isSuspended()) {
      await this.schedulePendingAuxEventSubReconcile();
    }
  }

  async setSubStateForTest(rows: Array<{ user_id: string; login?: string | null; tier: "1000" | "2000" | "3000";
    source: "paid" | "gift" | "prime"; ended_at?: number | null; updated_at: number; source_event_at?: number;
    baseline_generation?: number }>): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(rows) || !rows.every((row) => isRecord(row) && isTwitchId(row.user_id) &&
        ["1000", "2000", "3000"].includes(row.tier) && ["paid", "gift", "prime"].includes(row.source) &&
        (row.ended_at === undefined || row.ended_at === null || Number.isSafeInteger(row.ended_at)) &&
        Number.isSafeInteger(row.updated_at) &&
        (row.source_event_at === undefined || Number.isSafeInteger(row.source_event_at)) &&
        (row.baseline_generation === undefined || Number.isSafeInteger(row.baseline_generation) &&
          row.baseline_generation >= 0))) {
      throw new TypeError("invalid_sub_state_fixture");
    }
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM sub_state");
      this.ctx.storage.sql.exec("DELETE FROM sub_transition");
      for (const row of rows) this.ctx.storage.sql.exec(
        `INSERT INTO sub_state
         (user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        row.user_id, typeof row.login === "string" ? row.login : null, row.tier, row.source,
        row.ended_at ?? null, row.updated_at, row.source_event_at ?? row.updated_at, row.baseline_generation ?? 0
      );
    });
  }

  async setSubMergeForTest(userId: string, firstReceivedAt: number, messageId: string): Promise<void> {
    this.requireTestMode();
    if (!isTwitchId(userId) || !Number.isSafeInteger(firstReceivedAt) || typeof messageId !== "string" ||
        messageId.length < 1 || messageId.length > 128) throw new TypeError("invalid_sub_merge_fixture");
    this.ctx.storage.sql.exec(
      `INSERT INTO sub_merge (user_id, first_received_at, message_id) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET first_received_at = excluded.first_received_at,
        message_id = excluded.message_id`, userId, firstReceivedAt, messageId
    );
  }

  async subStateForTest(): Promise<Array<{ user_id: string; login: string | null; tier: string; source: string;
    ended_at: number | null; updated_at: number; source_event_at: number; baseline_generation: number }>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ user_id: string; login: string | null; tier: string; source: string;
      ended_at: number | null; updated_at: number; source_event_at: number; baseline_generation: number }>(
      "SELECT user_id, login, tier, source, ended_at, updated_at, source_event_at, baseline_generation " +
        "FROM sub_state ORDER BY user_id"
    ).toArray();
  }

  async subSnapshotForTest(): Promise<Record<string, unknown> | null> {
    this.requireTestMode();
    const snapshot = parseJson(this.readKv("sub_snapshot"));
    return isRecord(snapshot) ? snapshot : null;
  }

  async refreshSubSnapshotForTest(now = Date.now(), deadlineAt = now + 8_000): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt, activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    await this.refreshSubSnapshot(now, fetcher, budget, true);
    this.lastTickRequestCount = budget.requestCount;
  }

  async processSubscriptionEndReconciliationsForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt: now + 8_000,
      activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    await this.processSubscriptionEndReconciliations(now, fetcher, budget);
    this.lastTickRequestCount = budget.requestCount;
  }

  async processSubscriptionMessageReconciliationsForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt: now + 8_000,
      activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    await this.processSubscriptionMessageReconciliations(now, fetcher, budget);
    this.lastTickRequestCount = budget.requestCount;
  }

  async scheduleSubSnapshotForTest(now = Date.now(), deadlineAt = now + 8_000): Promise<void> {
    this.requireTestMode();
    const budget: TickFetchBudget = { requestCount: 0, deadlineAt, activeConnections: 0, connectionWaiters: [] };
    const fetcher: typeof fetch = (input, init) => this.fetchActionNetwork(input, init, budget);
    this.scheduleSubSnapshotRefresh(now, fetcher, budget, true);
  }

  async waitForSubSnapshotForTest(): Promise<void> {
    this.requireTestMode();
    await this.subSnapshotTask;
  }

  async setConfigForTest(patch: Record<string, unknown>): Promise<void> {
    this.requireTestMode();
    if (!isRecord(patch)) throw new TypeError("invalid_config_fixture");
    const current = parseJson(this.readKv("config"));
    this.writeKv("config", JSON.stringify({ ...(isRecord(current) ? current : {}), ...patch }));
  }

  async setMediaUsageForTest(count: number, bytes: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(count) || count < 0 || count > 100 || !Number.isSafeInteger(bytes) || bytes < 0) {
      throw new TypeError("invalid_media_usage_fixture");
    }
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM media WHERE r2_key NOT LIKE 'default/%'");
      for (let index = 0; index < count; index += 1) {
        const allocated = index === count - 1 ? bytes - Math.floor(bytes / count) * (count - 1) : Math.floor(bytes / count);
        this.ctx.storage.sql.exec(
          `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
           VALUES (?, 'image', 'image/png', ?, NULL, NULL, NULL, ?, ?)`,
          `c/fixture/media/quota-${String(index)}`, allocated, `Quota fixture ${String(index)}`, Date.now()
        );
      }
    });
  }

  async rowCountsForTest(): Promise<Record<string, number>> {
    this.requireTestMode();
    const tables = ["event", "seen_id", "recent", "stat", "cooldown", "sub_seen", "sub_merge",
      "sub_message_reconcile", "sub_state",
      "sub_notice", "sub_transition", "raider", "list_member"];
    return Object.fromEntries(tables.map((table) => [table, this.ctx.storage.sql.exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM ${table}`
    ).one().count]));
  }

  async seenSequencesForTest(): Promise<Array<{ message_id: string; arrival_seq: number }>> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ message_id: string; arrival_seq: number }>(
      "SELECT message_id, arrival_seq FROM seen_id ORDER BY seen_at, message_id"
    ).toArray();
  }

  async migration10SeenBackfillPlanForTest(): Promise<string[]> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ detail: string }>(
      `EXPLAIN QUERY PLAN ${MIGRATION10_SEEN_ID_BACKFILL_SQL}`
    ).toArray().map((row) => row.detail);
  }

  async barrierEdgesForTest(): Promise<Array<{ dependentSeq: number; predecessorSeq: number }>> {
    this.requireTestMode();
    const edges: Array<{ dependentSeq: number; predecessorSeq: number }> = [];
    const events = this.ctx.storage.sql.exec<{ seq: number; plan: string | null }>(
      "SELECT seq, plan FROM event WHERE plan IS NOT NULL"
    ).toArray();
    for (const event of events) {
      const plan = parseJson(event.plan);
      if (!isRecord(plan)) continue;
      for (const key of ["defer_until_seq", "merge_blocked_seq", "cooldown_blocked_seq",
        "defer_until_end_seq"]) {
        if (Number.isSafeInteger(plan[key])) {
          edges.push({ dependentSeq: event.seq, predecessorSeq: plan[key] as number });
        }
      }
    }
    const endReconciliations = this.ctx.storage.sql.exec<{ seq: number; defer_until_seq: number | null }>(
      "SELECT seq, defer_until_seq FROM sub_end_reconcile WHERE defer_until_seq IS NOT NULL"
    ).toArray();
    for (const reconciliation of endReconciliations) {
      edges.push({ dependentSeq: reconciliation.seq, predecessorSeq: reconciliation.defer_until_seq! });
    }
    const messageReconciliations = this.ctx.storage.sql.exec<{ arrival_seq: number; defer_until_seq: number | null }>(
      "SELECT arrival_seq, defer_until_seq FROM sub_message_reconcile WHERE defer_until_seq IS NOT NULL"
    ).toArray();
    for (const reconciliation of messageReconciliations) {
      edges.push({ dependentSeq: reconciliation.arrival_seq, predecessorSeq: reconciliation.defer_until_seq! });
    }
    return edges;
  }

  async arrivalSequencesForTest(): Promise<{ seen: number[]; events: number[]; reconciliations: number[];
    invalidEventReferences: number }> {
    this.requireTestMode();
    const seenRows = this.ctx.storage.sql.exec<{ arrival_seq: number }>(
      "SELECT arrival_seq FROM seen_id"
    ).toArray();
    const eventRows = this.ctx.storage.sql.exec<{ seq: number }>("SELECT seq FROM event").toArray();
    const reconcileRows = this.ctx.storage.sql.exec<{ seq: number }>(
      `SELECT seq FROM sub_end_reconcile UNION ALL
       SELECT arrival_seq AS seq FROM sub_message_reconcile UNION ALL
       SELECT arrival_seq AS seq FROM sub_notice`
    ).toArray();
    const invalidEventReferences = this.ctx.storage.sql.exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM seen_id
       JOIN event ON event.message_id = seen_id.message_id
       WHERE seen_id.arrival_seq <> event.seq`
    ).one().count;
    return { seen: seenRows.map((row) => row.arrival_seq), events: eventRows.map((row) => row.seq),
      reconciliations: reconcileRows.map((row) => row.seq), invalidEventReferences };
  }

  async totalSqlRowsWrittenForTest(): Promise<number> {
    this.requireTestMode();
    return this.ctx.storage.sql.exec<{ total: number }>("SELECT total_changes() AS total").one().total;
  }

  async eventSubRetryForTest(): Promise<Record<string, unknown> | null> {
    this.requireTestMode();
    const retry = parseJson(this.readKv("eventsub_reconcile_retry"));
    return isRecord(retry) ? retry : null;
  }

  async migrationAuxEventSubReconcilePendingForTest(): Promise<boolean> {
    this.requireTestMode();
    return this.readKv(MIGRATION10_AUX_RECONCILE_KEY) === "true";
  }

  async setEventSubRetryForTest(attempt: number, delayMs: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(attempt) || attempt < 0 || attempt > EVENTSUB_RECONCILE_DELAYS.length ||
        !Number.isSafeInteger(delayMs) || delayMs < 0) throw new TypeError("invalid_eventsub_retry_fixture");
    const generation = readGeneration(this.readKv("eventsub_retry_generation")) + 1;
    this.writeKv("eventsub_retry_generation", String(generation));
    this.writeKv("eventsub_reconcile_retry", JSON.stringify({ attempt, nextAt: Date.now() + delayMs,
      reason: "fixture", generation }));
    await this.nextWake();
  }

  async queueEventSubReconcileForTest(): Promise<void> {
    this.requireTestMode();
    await this.queueEventSubReconcile();
  }

  forgetEventSubLeaseOwnerForTest(): void {
    this.requireTestMode();
    this.eventSubReconcileOwner = null;
  }

  async insertFixtureEvents(options: FixtureEventOptions): Promise<{ seqs: number[]; rejected: boolean }> {
    this.requireTestMode();
    if (!Number.isInteger(options.count) || options.count < 0 || options.count > 1_000 ||
        (options.priority !== undefined && options.priority !== 0 && options.priority !== 1)) {
      throw new RangeError("fixture_count");
    }
    const seqs: number[] = [];
    try {
      this.ctx.storage.transactionSync(() => {
        for (let index = 0; index < options.count; index += 1) {
          const nextSeq = this.nextArrivalSequence();
          const messageId = `fixture-${nextSeq}`;
          this.ctx.storage.sql.exec(
          `INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, phase,
              started_seen, deadline_at, next_try_at, fx_pending, fx_due_at, payload, priority)
             VALUES (?, ?, 'alertwerk.test', '1', ?, 0, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
            nextSeq, messageId, options.receivedAt ?? 0, options.status, options.phase ?? null,
            options.startedSeen ? 1 : 0, options.deadlineAt ?? null, options.nextTryAt ?? null,
            options.fxPending ? 1 : 0, options.fxDueAt ?? null, options.priority ?? 0
          );
          if (options.seen) this.ctx.storage.sql.exec(
            "INSERT INTO seen_id (message_id, seen_at, arrival_seq) VALUES (?, ?, ?)",
            messageId, options.seenAt ?? options.receivedAt ?? Date.now(), nextSeq
          );
          seqs.push(nextSeq);
        }
      });
      return { seqs, rejected: false };
    } catch {
      return { seqs: [], rejected: true };
    }
  }

  async refreshUserAccessTokenForTest(force = false): Promise<UserToken> {
    this.requireTestMode();
    return this.refreshUserAccessToken(force);
  }

  async refreshUserAccessTokenAfterRejectionForTest(accessToken: string): Promise<UserToken> {
    this.requireTestMode();
    return this.refreshUserAccessTokenForRejection(accessToken);
  }
}
