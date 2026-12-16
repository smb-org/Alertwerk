import {
  EVENT_TYPES,
  RULE_EVENT_TYPES,
  type AlertDocument,
  type EventStatus,
  type EventType,
  type Rule,
  type RuleConditions,
  type RuleEventType
} from "./shared/types";
import { resolveScene, validateComposition } from "./shared/compose";
import {
  CONTEXT_FIELDS, EVENT_FIELDS, fieldsForEvent, fieldsForRuleEvent,
  uncoveredLeaves
} from "./shared/catalog";
import { parseEvent, parsePersistedEvent } from "./events";
import {
  evaluate, matchesCondition, ruleNeedsRemote, validateRule,
  type DecisionTrace, type EvalEnv
} from "./rules";
import { fixtureFor } from "./fixtures";
import { concreteSubType } from "./shared/subscription";
import { isCounterName } from "./actions/counter";
import { validateDiscordWebhookUrl } from "./actions/webhook";
import { speak, speakPolicy } from "./voice";
import { DEFAULT_GOOGLE_TTS_VOICE, GOOGLE_TTS_VOICES, isGoogleTtsVoice } from "./shared/voice";
import { deleteMediaObject, exceedsChannelMediaQuota, MEDIA_RESERVATION_TTL_MS, mediaKindsForValidation,
  persistMediaMetadata, storeMediaUpload } from "./media";
import { matchesBlockTerms } from "./text-policy";
import { topfiScenePlacement, type TopfiEmbed } from "./stage";
import { STARTER_COMPOSITIONS, createRaidAlertDocument } from "./composition-presets";
import { decryptAesGcm, encryptAesGcm, verifyLink, type LinkRole } from "./crypto";
import { MAX_TOPFI_RESPONSE_BYTES, isValidTopfiJobId } from "./topfi";
import { getUsers, type UserToken } from "./twitch";
import type {
  EventSqlRow, RuleSqlRow, AlarmWork, SocketAttachment,
  LinkGenerations, TickFetchBudget, ActionFetcher,
  WebhookTargetInput
} from "./channel/types";
import {
  isRecord, parseJson, isTwitchId, isSocketRole, isEventType, numberInRange,
  readGeneration, eventSubTypesChanged, subscriptionUpgradeTestStamp, getEventActor, standardDocument,
  closeSocket, readAttachment, parseTokenEncryptionKeys,
  reboundStoredDecisionTrace
} from "./channel/helpers";
import {
  QUEUE_TTL_MS, EVENT_VERSIONS, ALERT_LIMIT, USER_LIST_LIMIT, LIST_MEMBER_LIMIT,
  EVENTSUB_RECONCILE_DELAYS, CLEANUP_INTERVAL_MS, TOKEN_REVALIDATION_INTERVAL_MS,
  REMOTE_FETCH_CONCURRENCY, SUB_NOTICE_TTL_MS,
  PENDING_EVAL_WAKE_SQL, CATEGORY_CACHE_TTL_MS, ACCOUNT_AGE_CACHE_TTL_MS,
  PENDING_EVAL_TTL_MS, LIVE_STATE_REFRESH_MS, SEEN_ID_TTL_MS, USER_CACHE_TTL_MS, ROLE_CACHE_TTL_MS
} from "./channel/constants";
import {
  MIGRATION10_SEEN_ID_BACKFILL_SQL, MIGRATION10_AUX_RECONCILE_KEY, SCHEMA_VERSION,
  runVersionedMigrations, MIGRATIONS
} from "./channel/schema";
import { ChannelIngest } from "./channel/ingest";
export { SUB_NOTICE_HOLD_MS, SUB_NOTICE_TTL_MS, EVENT_VERSIONS } from "./channel/constants";
export { runVersionedMigrations } from "./channel/schema";
export type { AlarmWork } from "./channel/types";
export { parseAllowedHttpsOrigin } from "./channel/helpers";
export { retryEpochInvalidation } from "./channel/base";
export type { StageHolderRow } from "./channel/base";
export { socketAutoResponseIsFresh, decryptTopfiSecret } from "./channel/topfi";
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
const LIST_MEMBER_LOOKUP_CHUNK_SIZE = 99;
export const SUB_STATE_ENDED_TTL_MS = 60 * 60_000;
const EVENT_TYPES_TO_SEED: RuleEventType[] = [...RULE_EVENT_TYPES];

function slugCounterLabel(label: string): string {
  const slug = label.toLocaleLowerCase("de-DE").replace(/ß/gu, "ss").normalize("NFKD")
    .replace(/\p{M}/gu, "").replace(/[^a-z0-9_-]+/gu, "-").replace(/-+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "");
  return slug || "zaehler";
}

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

interface StoredWebhookTarget {
  id: string;
  name: string;
  host: string;
  kid: string;
  iv: string;
  ct: string;
}

export function computeNextAlarm(now: number, work: AlarmWork): number | null {
  const candidates: number[] = [];
  addCandidate(candidates, work.holderDeadline);
  addCandidate(candidates, work.followWaveEnd);
  addCandidate(candidates, work.retryAt);
  addCandidate(candidates, work.fxAt);
  addCandidate(candidates, work.cleanupAt);
  if (work.hasPendingEval) candidates.push(now);
  if (work.queued?.oldestReceivedAt != null) {
    if (work.queued.deliverable) candidates.push(now);
    candidates.push(work.queued.oldestReceivedAt + QUEUE_TTL_MS);
  }
  return candidates.length === 0 ? null : Math.max(now, Math.min(...candidates));
}

export class ChannelObject extends ChannelIngest {
  protected readonly appTokenOnly: boolean;
  private readonly handledWebSocketCloses = new WeakSet<WebSocket>();
  private userCacheCleanupRowsExamined = 0;
  private lastTickRequestCount = 0;
  private activeAlarmController: AbortController | null = null;
  private activeAlarmWork: Promise<void> | null = null;
  private topfiConnectionSaturatedForTest = false;
  private readonly topfiConnectionBudgetsForTest = new Set<TickFetchBudget>();
  private readonly pendingManualTestWork = new Set<Promise<unknown>>();
  private readonly manualTestAbortControllers = new Map<Promise<unknown>, AbortController>();
  private testAlarmSuppressionCount = 0;
  private testAlarmSuppressionSetForTest = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.appTokenOnly = ctx.id.name === "application";
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.runMigrations();
      if (this.appTokenOnly) return;
      await this.ensureSeeded();
      this.invalidateRuleCache();
      const channelId = this.readKv("channel_id");
      if (channelId) await this.refreshOverlayMediaToken(channelId);
      if (channelId && this.isActivated() && !this.isSuspended()) await this.schedulePendingAuxEventSubReconcile();
      await this.nextWake();
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return this.handleRulesCrud(request);
    }
    const url = new URL(request.url);
    const role = url.searchParams.get("r");
    if (!isSocketRole(role) || !await this.requestHasRoleCredential(request, role)) return new Response(null, { status: 404 });
    const counter = role === "goal" ? url.searchParams.get("c") : null;
    if (counter !== null && !isCounterName(counter)) return new Response(null, { status: 404 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, helloAt: 0, ownerGen: 0, counter } satisfies SocketAttachment);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "alertwerk.v1" }
    });
  }

  private async handleRulesCrud(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/events" && request.method === "GET") return this.listEventLog(url);
    const eventDetailMatch = path.match(/^\/events\/([1-9][0-9]*)$/u);
    if (eventDetailMatch && request.method === "GET") return this.readEventDetail(Number(eventDetailMatch[1]));
    const replayMatch = path.match(/^\/events\/([1-9][0-9]*)\/replay$/u);
    if (replayMatch && request.method === "POST") {
      if (request.body) {
        const parsed = await readApiJson(request, 1_024);
        if (!parsed.ok) return apiError(parsed.error, parsed.status);
        if (Object.keys(parsed.value).length > 0) return apiError("invalid_replay_request", 400);
      }
      return this.replayEvent(Number(replayMatch[1]), request.headers.get("x-alertwerk-actor-id"));
    }
    if (path === "/catalog" && request.method === "GET") {
      const fields_by_event = Object.fromEntries(EVENT_TYPES.map((type) => [type, fieldsForEvent(type)]));
      const rule_fields_by_event = Object.fromEntries(RULE_EVENT_TYPES.map((type) => [type, fieldsForRuleEvent(type)]));
      return apiJson({ event_types: EVENT_TYPES, rule_event_types: RULE_EVENT_TYPES, fields: EVENT_FIELDS,
        context_fields: CONTEXT_FIELDS, fields_by_event, rule_fields_by_event, uncovered_leaves: uncoveredLeaves });
    }
    if (path === "/config" && request.method === "GET") {
      return apiJson({ config: parseJson(this.readKv("config")), block_terms: parseJson(this.readKv("block_terms")) ?? [],
        revision: Number(this.readKv("settings_revision") ?? 1) });
    }
    if (path === "/config" && request.method === "PUT") return this.updateSettingsConfig(await readApiJson(request, 16 * 1024));
    if (path === "/voices" && request.method === "GET") {
      const voice = parseJson(this.readKv("voice_default"));
      return apiJson({ provider: "google", voice: isRecord(voice) && isGoogleTtsVoice(voice.voice)
        ? voice.voice : DEFAULT_GOOGLE_TTS_VOICE, voices: GOOGLE_TTS_VOICES });
    }
    if (path === "/voices" && request.method === "PUT") {
      const parsed = await readApiJson(request, 2_048);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      if (Object.keys(parsed.value).some((key) => key !== "voice") || typeof parsed.value.voice !== "string" ||
          !isGoogleTtsVoice(parsed.value.voice)) return apiValidation([{ field: "voice", code: "voice" }]);
      this.writeKv("voice_default", JSON.stringify({ provider: "google", voice: parsed.value.voice }));
      return apiJson({ provider: "google", voice: parsed.value.voice });
    }
    if (path === "/voices/preview" && request.method === "POST") return this.previewVoice(await readApiJson(request, 2_048));
    if (path === "/topfi" && request.method === "GET") {
      const value = parseJson(this.readKv("topfi"));
      const embed = isRecord(value) && isRecord(value.embed) ? value.embed as unknown as TopfiEmbed
        : { x: 1245, foot: 818, size: 510, subtitles: true };
      const previewMediaId = isRecord(value) && typeof value.preview_media_id === "number" &&
        Number.isSafeInteger(value.preview_media_id) && value.preview_media_id > 0
        ? value.preview_media_id as number : null;
      const previewKind = previewMediaId === null ? null : this.ctx.storage.sql.exec<{ kind: string }>(
        "SELECT kind FROM media WHERE id = ? AND pending_deletion = 0", previewMediaId
      ).toArray()[0]?.kind;
      return apiJson({ enabled: isRecord(value) && value.enabled === true, embed,
        preview_media_id: previewKind === "image" ? previewMediaId : null,
        scene_place: topfiScenePlacement(embed, this.sceneSize()) });
    }
    if (path === "/topfi" && request.method === "PUT") return await this.updateTopfiSettings(await readApiJson(request, 2_048));
    if (path === "/rules" && request.method === "GET") {
      const eventType = url.searchParams.get("event_type");
      if (eventType && !(RULE_EVENT_TYPES as readonly string[]).includes(eventType)) return apiError("invalid_event_type", 400);
      const rules = this.readRules(eventType as RuleEventType | null);
      return apiJson({ rules });
    }
    if (path === "/rules/counts" && request.method === "GET") {
      return apiJson({ counts: this.enabledRuleCounts() });
    }
    if (path === "/rules" && request.method === "POST") {
      const parsed = await readApiJson(request, 64 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.createRule(parsed.value);
    }
    if (path === "/rules/reorder" && request.method === "POST") {
      const parsed = await readApiJson(request, 16 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.reorderRules(parsed.value);
    }
    const ruleMatch = path.match(/^\/rules\/([1-9][0-9]*)$/u);
    const previewMatch = path.match(/^\/rules\/([1-9][0-9]*)\/preview$/u);
    if (previewMatch && request.method === "POST") {
      const parsed = await readApiJson(request, 16 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.previewRule(Number(previewMatch[1]), parsed.value);
    }
    if (ruleMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 64 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateRule(Number(ruleMatch[1]), parsed.value);
    }
    if (ruleMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteRule(Number(ruleMatch[1]), parsed.value);
    }
    if (path === "/alerts" && request.method === "GET") {
      return apiJson({ alerts: this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
        "SELECT id, record_id, name, doc, revision FROM alert ORDER BY id"
      ).toArray().map((row) => ({ id: row.id, record_id: row.record_id, name: row.name,
        doc: parseJson(row.doc), revision: row.revision })) });
    }
    if (path === "/alerts" && request.method === "POST") {
      const parsed = await readApiJson(request, 72 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.createAlert(parsed.value);
    }
    const alertMatch = path.match(/^\/alerts\/([1-9][0-9]*)$/u);
    if (alertMatch && request.method === "GET") {
      const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
        "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", Number(alertMatch[1])
      ).toArray()[0];
      return row ? apiJson({ ...row, doc: parseJson(row.doc) }) : apiError("alert_not_found", 404);
    }
    if (alertMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 72 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateAlert(Number(alertMatch[1]), parsed.value);
    }
    if (alertMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteAlert(Number(alertMatch[1]), parsed.value);
    }
    if (path === "/media" && request.method === "GET") return this.readMedia();
    if (path === "/media" && request.method === "POST") return this.createMedia(request);
    const mediaMatch = path.match(/^\/media\/([1-9][0-9]*)$/u);
    if (mediaMatch && request.method === "PATCH") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateMedia(Number(mediaMatch[1]), parsed.value);
    }
    if (mediaMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteMedia(Number(mediaMatch[1]), parsed.value);
    }
    if (path === "/lists" && request.method === "GET") {
      return apiJson({ lists: this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
        "SELECT id, record_id, name, system, revision FROM user_list ORDER BY system DESC, name COLLATE NOCASE"
      ).toArray().map((row) => ({ id: row.id, record_id: row.record_id, name: row.name,
        system: row.system === 1, revision: row.revision })) });
    }
    if (path === "/lists" && request.method === "POST") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.createList(parsed.value);
    }
    const listMembersMatch = path.match(/^\/lists\/([1-9][0-9]*)\/members$/u);
    if (listMembersMatch && request.method === "GET") return this.readListMembers(Number(listMembersMatch[1]), url);
    if (listMembersMatch && request.method === "POST") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      const unknown = Object.keys(parsed.value).find((key) => ![
        "logins", "user_ids", "user_id", "login", "display_name", "expected_revision", "expected_record_id"
      ].includes(key));
      if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
      if ((parsed.value.logins !== undefined ? 1 : 0) + (parsed.value.user_ids !== undefined ? 1 : 0) +
          (parsed.value.user_id !== undefined ? 1 : 0) > 1) {
        return apiValidation([{ field: "logins", code: "ambiguous_shape" }]);
      }
      if (Array.isArray(parsed.value.logins)) {
        const logins = parsed.value.logins;
        if (logins.length < 1 || logins.length > 100 ||
            !logins.every((login) => typeof login === "string" && isLogin(login)) ||
            new Set((logins as string[]).map((login) => login.toLowerCase())).size !== logins.length) {
          return apiValidation([{ field: "logins", code: "members" }]);
        }
        try {
          const resolved = await this.getUsersByLogins(logins as string[]);
          const byLogin = new Map(resolved.filter(isHelixUserRecord).map((user) => [user.login.toLowerCase(), user]));
          const members = (logins as string[]).map((login) => byLogin.get(login.toLowerCase())).filter(
            (user): user is HelixUserRecord => user !== undefined
          ).map((user) => ({ user_id: user.id, login: user.login, display_name: user.display_name }));
          const missing = (logins as string[]).filter((login) => !byLogin.has(login.toLowerCase()));
          if (members.length === 0) return apiJson({ error: "validation_failed",
            fields: [{ field: "logins", code: "user_not_found", values: missing }] }, 400);
          return this.addResolvedListMembers(Number(listMembersMatch[1]), parsed.value, members, missing);
        } catch {
          return apiError("helix_unavailable", 502);
        }
      }
      if (Array.isArray(parsed.value.user_ids)) {
        const userIds = parsed.value.user_ids;
        if (userIds.length < 1 || userIds.length > 100 ||
            !userIds.every((userId) => typeof userId === "string" && isTwitchId(userId)) ||
            new Set(userIds as string[]).size !== userIds.length) {
          return apiValidation([{ field: "user_ids", code: "members" }]);
        }
        try {
          const resolved = await this.withAppAccessToken((token) => getUsers(token, this.env.TWITCH_CLIENT_ID!,
            userIds as string[]));
          const byId = new Map(resolved.filter(isHelixUserRecord).map((user) => [user.id, user]));
          const members = (userIds as string[]).map((userId) => byId.get(userId)).filter(
            (user): user is HelixUserRecord => user !== undefined
          ).map((user) => ({ user_id: user.id, login: user.login, display_name: user.display_name }));
          const missing = (userIds as string[]).filter((userId) => !byId.has(userId));
          if (members.length === 0) return apiJson({ error: "validation_failed",
            fields: [{ field: "user_ids", code: "user_not_found", values: missing }] }, 400);
          return this.addResolvedListMembers(Number(listMembersMatch[1]), parsed.value, members, missing, "user_ids");
        } catch {
          return apiError("helix_unavailable", 502);
        }
      }
      return this.addListMember(Number(listMembersMatch[1]), parsed.value);
    }
    const listMemberMatch = path.match(/^\/lists\/([1-9][0-9]*)\/members\/([0-9]{1,25})$/u);
    if (listMemberMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteListMember(Number(listMemberMatch[1]), listMemberMatch[2]!, parsed.value);
    }
    const listMatch = path.match(/^\/lists\/([1-9][0-9]*)$/u);
    if (listMatch && request.method === "GET") {
      const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
        "SELECT id, record_id, name, system, revision FROM user_list WHERE id = ?", Number(listMatch[1])
      ).toArray()[0];
      return row ? apiJson({ ...row, system: row.system === 1 }) : apiError("list_not_found", 404);
    }
    if (listMatch && request.method === "PUT") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.updateList(Number(listMatch[1]), parsed.value);
    }
    if (listMatch && request.method === "DELETE") {
      const parsed = await readApiJson(request, 4 * 1024);
      if (!parsed.ok) return apiError(parsed.error, parsed.status);
      return this.deleteList(Number(listMatch[1]), parsed.value);
    }
    return apiError("not_found", 404);
  }

  private listEventLog(url: URL): Response {
    const allowed = new Set(["type", "status", "test", "from", "to", "user", "before", "limit"]);
    if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) return apiError("invalid_event_filter", 400);
    const type = url.searchParams.get("type");
    const status = url.searchParams.get("status");
    const origin = url.searchParams.get("test") ?? "all";
    const from = parseEventFilterNumber(url.searchParams.get("from"));
    const to = parseEventFilterNumber(url.searchParams.get("to"));
    const before = parseEventFilterNumber(url.searchParams.get("before"));
    const limitValue = parseEventFilterNumber(url.searchParams.get("limit"));
    const limit = limitValue ?? 50;
    const user = url.searchParams.get("user")?.trim() ?? "";
    if ((type !== null && !isEventType(type)) || (status !== null && !isEventStatus(status)) ||
        !["all", "test", "real"].includes(origin) || from === null && url.searchParams.has("from") ||
        to === null && url.searchParams.has("to") || before === null && url.searchParams.has("before") ||
        limitValue === null && url.searchParams.has("limit") || limit < 1 || limit > 100 ||
        from !== null && to !== null && from > to || user.length > 80) return apiError("invalid_event_filter", 400);
    const completed = "status NOT IN ('queued','playing','pending_eval','delegating') " +
      "AND deadline_at IS NULL AND next_try_at IS NULL AND fx_pending = 0";
    const where = [`(seq IN (SELECT seq FROM event WHERE ${completed} AND json_extract(plan, '$.replay_of') IS NULL
      ORDER BY seq DESC LIMIT 500) OR seq IN (SELECT seq FROM event WHERE ${completed} AND
      json_extract(plan, '$.replay_of') IS NOT NULL ORDER BY seq DESC LIMIT 50) OR
      status IN ('queued','playing','pending_eval','delegating') OR deadline_at IS NOT NULL OR next_try_at IS NOT NULL OR fx_pending = 1)`];
    const values: Array<string | number> = [];
    if (type) { where.push("event_type = ?"); values.push(type); }
    if (status) { where.push("status = ?"); values.push(status); }
    if (origin === "test") where.push("is_test = 1");
    if (origin === "real") where.push("is_test = 0");
    if (from !== null) { where.push("received_at >= ?"); values.push(from); }
    if (to !== null) { where.push("received_at <= ?"); values.push(to); }
    if (before !== null) { where.push("seq < ?"); values.push(before); }
    if (user) {
      const like = `%${user.replace(/[\\%_]/gu, "\\$&")}%`;
      where.push(`(user_id = ? OR lower(COALESCE(user_login, '')) LIKE lower(?) ESCAPE '\\' ` +
        `OR lower(COALESCE(user_name, '')) LIKE lower(?) ESCAPE '\\')`);
      values.push(user, like, like);
    }
    const rows = this.ctx.storage.sql.exec<EventSqlRow>(
      `SELECT * FROM event WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`, ...values, limit + 1
    ).toArray();
    const hasMore = rows.length > limit;
    const visible = rows.slice(0, limit);
    return apiJson({ events: visible.map((row) => this.eventListItem(row)),
      next_before: hasMore ? visible.at(-1)?.seq ?? null : null, limit });
  }

  private eventListItem(row: EventSqlRow): Record<string, unknown> {
    const plan = parseJson(row.plan);
    const trace = parseJson(row.trace);
    const matched = isRecord(trace) && Array.isArray(trace.rules)
      ? trace.rules.filter(isRecord).find((rule) => rule.id === row.rule_id) : null;
    return {
      seq: row.seq, message_id: row.message_id, type: row.event_type, version: row.event_version,
      user_id: row.user_id, user_login: row.user_login, user_name: row.user_name,
      summary: eventLogSummary(row.event_type, row.event_version, row.payload), received_at: row.received_at, occurred_at: row.occurred_at,
      status: row.status, phase: row.phase, rule_id: row.rule_id,
      rule_name: isRecord(matched) && typeof matched.name === "string" ? matched.name : null,
      choice_index: row.choice_index, blocked: row.blocked === 1, is_test: row.is_test === 1,
      delivery_id: row.delivery_id, replay_of: isRecord(plan) && Number.isSafeInteger(plan.replay_of) ? plan.replay_of : null
    };
  }

  private readEventDetail(seq: number): Response {
    if (!Number.isSafeInteger(seq)) return apiError("event_not_found", 404);
    const row = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", seq).toArray()[0];
    if (!row) return apiError("event_not_found", 404);
    const blocked = row.blocked === 1;
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const renderValue = parseJson(row.render);
    const render = isRecord(renderValue) ? renderValue : {};
    const topfiDiagnostic = isRecord(render.topfi) ? render.topfi : {};
    const traceValue = parseJson(row.trace);
    const trace = isRecord(traceValue) ? structuredClone(traceValue) : null;
    if (trace && blocked) maskDecisionTrace(trace);
    const payload = parseJson(row.payload);
    const historyValue = parseJson(row.history);
    const storedHistory = Array.isArray(historyValue) ? historyValue.filter(isRecord) : [];
    const terminalPlayback = ["done", "delegated", "failed", "expired"].includes(row.status)
      ? [...storedHistory].reverse().find((entry) => entry.status === row.status && entry.phase === null)
      : undefined;
    const playbackAt = typeof terminalPlayback?.at === "number" ? terminalPlayback.at : null;
    const actions: Array<Record<string, unknown>> = Array.isArray(plan.actions) ? plan.actions.filter(isRecord).map((action, index) => {
      const fx = Array.isArray(render.fx) ? render.fx.filter(isRecord).find((item) => item.i === index) : null;
      const isPlaybackAction = action.type === "alert" || action.type === "topfi";
      const playbackState = row.status === "done" || row.status === "delegated" ? "done" :
        row.status === "failed" || row.status === "expired" ? "failed" :
          row.status === "playing" || row.status === "delegating" ? "running" : "pending";
      const actionState = fx?.state ?? (isPlaybackAction ? playbackState : action.state ?? "unknown");
      return {
        index, type: action.type, state: actionState === "pending" || actionState === "running" ? "unknown" : actionState,
        source: action.source ?? null,
        reason: fx?.drop_reason ?? fx?.error ?? fx?.reason ?? action.drop_reason ?? action.error ??
          (action.type === "topfi" ? topfiDiagnostic.reason : null) ?? null,
        http_status: fx?.http_status ?? fx?.status ?? action.http_status ?? action.status ??
          (action.type === "topfi" ? topfiDiagnostic.status : null) ?? null,
        ...(action.type === "topfi" ? { fallback: topfiDiagnostic.fallback === true } : {}),
        at: isPlaybackAction ? playbackAt : fx?.at ?? action.updated_at ?? null
      };
    }) : [];
    const ttsDiagnostics = Array.isArray(render.fx) ? render.fx.filter(isRecord)
      .filter((entry) => entry.type === "tts" && !Number.isSafeInteger(entry.i))
      .map((entry) => ({ index: null, type: "tts", state: "failed",
        reason: typeof entry.reason === "string" ? entry.reason : null,
        http_status: null, at: typeof entry.at === "number" ? entry.at : null })) : [];
    actions.push(...ttsDiagnostics);
    const history = storedHistory.map((entry) => ({
      status: entry.status, phase: entry.phase, state: eventHistoryState(entry.status, entry.phase), at: entry.at,
      ...(typeof entry.reason === "string" ? { reason: entry.reason } : {})
    }));
    const playback = {
      scene: sanitizeSceneUrls(render.scene), ai_origin: render.ai_origin ?? "template",
      tts_text: blocked && typeof render.tts_text === "string" ? "[maskiert]" : render.tts_text ?? null,
      tts_voice: render.tts_voice ?? null, cache_hit: render.cache_hit ?? null,
      deadline_ms: render.deadline_ms ?? null, delivery_id: row.delivery_id
    };
    return apiJson({ event: {
      seq: row.seq, message_id: row.message_id, type: row.event_type, version: row.event_version,
      received_at: row.received_at, occurred_at: row.occurred_at,
      user_id: row.user_id, user_login: row.user_login, user_name: row.user_name,
      status: row.status, phase: row.phase, blocked, is_test: row.is_test === 1,
      rule_id: row.rule_id, choice_index: row.choice_index, delivery_id: row.delivery_id,
      replay_of: Number.isSafeInteger(plan.replay_of) ? plan.replay_of : null,
      replayed_by: isTwitchId(plan.replayed_by) ? plan.replayed_by : null,
      payload: maskEventPayload(payload, row.event_type, blocked)
    }, trace, history, playback, actions });
  }

  private async replayEvent(sourceSeq: number, replayedBy: string | null): Promise<Response> {
    if (!Number.isSafeInteger(sourceSeq)) return apiError("event_not_found", 404);
    const source = this.ctx.storage.sql.exec<EventSqlRow>("SELECT * FROM event WHERE seq = ?", sourceSeq).toArray()[0];
    if (!source) return apiError("event_not_found", 404);
    const sourceRenderValue = parseJson(source.render);
    const savedSpeech = isRecord(sourceRenderValue) && typeof sourceRenderValue.tts_text === "string"
      ? sourceRenderValue.tts_text : null;
    if (this.isBlockedActor({ id: source.user_id, login: source.user_login, name: source.user_name }) ||
        savedSpeech !== null && matchesBlockTerms(savedSpeech, this.blockTerms())) {
      return apiError("replay_blocked", 409);
    }
    if (!isRecord(sourceRenderValue) || !isRecord(sourceRenderValue.scene)) {
      return apiError("replay_scene_unavailable", 409);
    }
    const now = Date.now();
    const rate = parseJson(this.readKv("event_replay_rate"));
    const rateTimestamps = Array.isArray(rate) ? rate.filter((at): at is number => Number.isSafeInteger(at) &&
      at > now - 60_000 && at <= now) : [];
    const messageId = `replay-${crypto.randomUUID()}`;
    const render: Record<string, unknown> = { ...sourceRenderValue, replay_of: source.seq, fx: [] };
    delete render.reason;
    delete render.at;
    const plan = { replay_of: source.seq, rule_id: source.rule_id, choice_index: source.choice_index,
      replayed_by: replayedBy && isTwitchId(replayedBy) ? replayedBy : null,
      ctx: {}, actions: [], text_override: null };
    const trace: DecisionTrace = { v: 1, checked_at: now, blocked: source.blocked === 1, rules: [], reason: "replay" };
    const result = this.ctx.storage.transactionSync(() => {
      const currentRate = rateTimestamps.filter((at) => at > now - 60_000);
      if (currentRate.length >= 5) return { error: "replay_rate_limited" as const };
      const config = parseJson(this.readKv("config"));
      const queueMax = isRecord(config) && numberInRange(config.queue_max, 1, 100)
        ? Math.floor(config.queue_max) : 20;
      const queued = this.ctx.storage.sql.exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM event WHERE status = 'queued'").one().n;
      if (queued >= queueMax) return { error: "replay_queue_full" as const };
      currentRate.push(now);
      this.writeKv("event_replay_rate", JSON.stringify(currentRate));
      const next = this.nextArrivalSequence();
      this.ctx.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, user_id, user_login, user_name,
          received_at, occurred_at, status, phase, rule_id, choice_index, blocked, is_test, opts, priority,
          delivery_id, owner_gen, started_seen, deadline_at, attempts, next_try_at, fx_pending, fx_due_at,
          payload, plan, render, trace, history)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, ?, ?, ?, ?, NULL, ?, NULL, NULL, 0, NULL, 0, NULL,
          0, NULL, ?, ?, ?, ?, ?)` ,
        next, messageId, source.event_type, source.event_version, source.user_id, source.user_login, source.user_name,
        now, now, source.rule_id, source.choice_index, source.blocked, source.is_test, 0,
        source.payload, JSON.stringify(plan), JSON.stringify(render), JSON.stringify(trace),
        JSON.stringify([{ status: "queued", phase: null, at: now }])
      );
      return { seq: next };
    });
    if ("error" in result && result.error !== undefined) {
      return apiError(result.error, result.error === "replay_rate_limited" ? 429 : 409);
    }
    await this.nextWake(now);
    return apiJson({ seq: result.seq, message_id: messageId, replay_of: source.seq }, 202);
  }

  private enabledRuleCounts(): Record<RuleEventType, number> {
    const counts = Object.fromEntries(RULE_EVENT_TYPES.map((type) => [type, 0])) as Record<RuleEventType, number>;
    const rows = this.ctx.storage.sql.exec<{ event_type: string; count: number }>(
      "SELECT event_type, COUNT(*) AS count FROM rule WHERE enabled = 1 GROUP BY event_type"
    ).toArray();
    for (const row of rows) {
      if ((RULE_EVENT_TYPES as readonly string[]).includes(row.event_type)) counts[row.event_type as RuleEventType] = row.count;
    }
    return counts;
  }

  private createRule(value: Record<string, unknown>): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    if (!(RULE_EVENT_TYPES as readonly unknown[]).includes(value.event_type)) {
      return apiValidation([{ field: "event_type", code: "event_type" }]);
    }
    const eventType = value.event_type as RuleEventType;
    const draft: Record<string, unknown> = { ...value, is_fallback: false };
    const errors = validateRule(draft, eventType);
    if (errors.length > 0) return apiValidation(errors);
    const conditions = draft.conditions as RuleConditions;
    const referenceError = this.validateRuleReferences(eventType, conditions, value.always_actions, value.choices);
    if (referenceError) return apiValidation([referenceError]);
    const count = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM rule WHERE event_type = ?", eventType).one().n;
    if (count >= 100) return apiError("rule_limit", 409);
    const now = Date.now();
    const beforeTypes = this.eventSubTypes();
    const fallbackPosition = this.ctx.storage.sql.exec<{ position: number | null }>(
      `SELECT MIN(position) AS position FROM rule WHERE event_type = ?
       AND (is_fallback = 1 OR is_legacy_fallback = 1)`, eventType
    ).toArray()[0]?.position ?? count;
    const id = this.applySubscriptionCoverageChange(now, () => {
      this.ctx.storage.sql.exec(
        "UPDATE rule SET position = position + 1 WHERE event_type = ? AND position >= ?",
        eventType, fallbackPosition);
      this.ctx.storage.sql.exec(
        `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
           cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, updated_at, record_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
        eventType, fallbackPosition, value.enabled === false ? 0 : 1, String(value.name).trim(),
        JSON.stringify(conditions), typeof value.text_override === "string" ? value.text_override : null,
        value.cooldown_s, value.cooldown_scope, value.priority,
        JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(eventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, crypto.randomUUID()
      );
      return this.ctx.storage.sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id;
    });
    this.invalidateRuleCache();
    const afterTypes = this.eventSubTypes();
    if (eventSubTypesChanged(beforeTypes, afterTypes)) this.trackBackgroundWork(this.queueEventSubReconcile());
    if (beforeTypes.includes("channel.chat.message") !== afterTypes.includes("channel.chat.message")) {
      this.bumpChatRuleRevision();
    }
    return apiJson({ ...this.readRule(id), revision: 1 }, 201);
  }

  private updateRule(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    if (row.is_fallback === 1 && value.enabled === false) return apiError("fallback_always_on", 400);
    if (row.is_fallback === 1 && (!isRecord(value.conditions) || !Array.isArray(value.conditions.all) ||
        value.conditions.all.length !== 0)) return apiError("fallback_conditions_empty", 400);
    if (value.event_type !== row.event_type) return apiValidation([{ field: "event_type", code: "immutable" }]);
    const draft: Record<string, unknown> = { ...value, is_fallback: row.is_fallback === 1 };
    const errors = validateRule(draft, row.event_type as RuleEventType);
    if (errors.length > 0) return apiValidation(errors);
    const conditions = draft.conditions as RuleConditions;
    const referenceError = this.validateRuleReferences(row.event_type as RuleEventType, conditions, value.always_actions, value.choices);
    if (referenceError) return apiValidation([referenceError]);
    const beforeTypes = this.eventSubTypes();
    const nextRevision = row.revision + 1;
    const now = Date.now();
    this.applySubscriptionCoverageChange(now, () => this.ctx.storage.sql.exec(
        `UPDATE rule SET enabled = ?, name = ?, conditions = ?, text_override = ?, cooldown_s = ?, cooldown_scope = ?,
           priority = ?, always_actions = ?, choices = ?, needs_remote = ?, tts_user_text = ?, updated_at = ?,
           revision = ?
         WHERE id = ? AND revision = ? AND record_id = ?`,
        row.is_fallback === 1 ? 1 : value.enabled === false ? 0 : 1, String(value.name).trim(), JSON.stringify(conditions),
        typeof value.text_override === "string" ? value.text_override : null, value.cooldown_s, value.cooldown_scope,
        value.priority, JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(row.event_type as RuleEventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, nextRevision,
        id, row.revision, row.record_id
      ));
    this.invalidateRuleCache();
    const afterTypes = this.eventSubTypes();
    if (eventSubTypesChanged(beforeTypes, afterTypes)) this.trackBackgroundWork(this.queueEventSubReconcile());
    if (beforeTypes.includes("channel.chat.message") !== afterTypes.includes("channel.chat.message")) {
      this.bumpChatRuleRevision();
    }
    return apiJson(this.readRule(id));
  }

  private deleteRule(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; event_type: string; position: number; is_fallback: number; revision: number }>(
      "SELECT id, record_id, event_type, position, is_fallback, revision FROM rule WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    if (row.is_fallback === 1) return apiError("fallback_protected", 403);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const beforeTypes = this.eventSubTypes();
    this.applySubscriptionCoverageChange(Date.now(), () => {
      this.ctx.storage.sql.exec("DELETE FROM rule WHERE id = ? AND revision = ? AND record_id = ?",
        id, row.revision, row.record_id);
      this.ctx.storage.sql.exec(
        "UPDATE rule SET position = position - 1 WHERE event_type = ? AND position > ?",
        row.event_type, row.position);
    });
    this.invalidateRuleCache();
    const afterTypes = this.eventSubTypes();
    if (eventSubTypesChanged(beforeTypes, afterTypes)) this.trackBackgroundWork(this.queueEventSubReconcile());
    if (beforeTypes.includes("channel.chat.message") !== afterTypes.includes("channel.chat.message")) {
      this.bumpChatRuleRevision();
    }
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private reorderRules(value: Record<string, unknown>): Response {
    const unknown = Object.keys(value).find((key) =>
      !["event_type", "ids", "expected_revisions", "expected_record_ids"].includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    if (!(RULE_EVENT_TYPES as readonly unknown[]).includes(value.event_type) || !Array.isArray(value.ids) ||
        !isRecord(value.expected_revisions) ||
        !isRecord(value.expected_record_ids)) {
      return apiValidation([{ field: "ids", code: "shape" }]);
    }
    const rows = this.ctx.storage.sql.exec<{ id: number; record_id: string; is_fallback: number;
      is_legacy_fallback: number; revision: number }>(
      "SELECT id, record_id, is_fallback, is_legacy_fallback, revision FROM rule WHERE event_type = ? ORDER BY position, id",
      value.event_type
    ).toArray();
    const movable = rows.filter((row) => row.is_fallback === 0 && row.is_legacy_fallback === 0);
    const ids = value.ids.filter((item): item is number => Number.isSafeInteger(item));
    if (ids.length !== movable.length || new Set(ids).size !== ids.length || movable.some((row) => !ids.includes(row.id))) {
      return apiValidation([{ field: "ids", code: "order_mismatch" }]);
    }
    for (const row of rows) {
      if (value.expected_revisions[String(row.id)] !== row.revision) return apiError("revision_conflict", 409, { revision: row.revision });
      if (value.expected_record_ids[String(row.id)] !== row.record_id) return apiError("record_identity_conflict", 409,
        { revision: row.revision, record_id: row.record_id });
    }
    this.ctx.storage.transactionSync(() => {
      ids.forEach((id, position) => {
        const row = rows.find((candidate) => candidate.id === id);
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?", id)
          .toArray()[0]?.position;
        if (row && current !== position) this.ctx.storage.sql.exec(
          "UPDATE rule SET position = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
          position, Date.now(), id
        );
      });
      const legacyFallback = rows.find((row) => row.is_legacy_fallback === 1);
      if (legacyFallback) {
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?",
          legacyFallback.id).toArray()[0]?.position;
        if (current !== ids.length) this.ctx.storage.sql.exec(
          "UPDATE rule SET position = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
          ids.length, Date.now(), legacyFallback.id);
      }
      const fallback = rows.find((row) => row.is_fallback === 1);
      if (fallback) {
        const current = this.ctx.storage.sql.exec<{ position: number }>("SELECT position FROM rule WHERE id = ?", fallback.id)
          .toArray()[0]?.position;
        const fallbackPosition = ids.length + (legacyFallback ? 1 : 0);
        if (current !== fallbackPosition) this.ctx.storage.sql.exec(
          "UPDATE rule SET position = ?, revision = revision + 1, updated_at = ? WHERE id = ?",
          fallbackPosition, Date.now(), fallback.id);
      }
    });
    this.invalidateRuleCache();
    return apiJson({ rules: this.readRules(value.event_type as RuleEventType) });
  }

  private readRule(id: number): Record<string, unknown> {
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) throw new Error("rule_not_found");
    return this.ruleFromRow(row) as unknown as Record<string, unknown>;
  }

  private previewRule(id: number, value: Record<string, unknown>): Response {
    const unknown = Object.keys(value).find((key) => !["event", "fields", "force_choice"].includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    const type = row.event_type as RuleEventType;
    if (value.event !== undefined && value.fields !== undefined) {
      return apiValidation([{ field: "event", code: "mutually_exclusive" }]);
    }
    if (value.event !== undefined && !isRecord(value.event)) return apiValidation([{ field: "event", code: "object_required" }]);
    if (value.fields !== undefined && !isRecord(value.fields)) return apiValidation([{ field: "fields", code: "object_required" }]);
    const channelId = this.readKv("channel_id") ?? "1";
    const storedConditions = parseJson(row.conditions);
    const incomingType: EventType = type === "alertwerk.sub"
      ? concreteSubType(value.event !== undefined
        ? { payload: value.event as Record<string, unknown> }
        : { fields: isRecord(value.fields) ? value.fields : {},
          conditions: isRecord(storedConditions) && Array.isArray(storedConditions.all)
            ? storedConditions as unknown as RuleConditions : { v: 1, all: [] } })
      : type as EventType;
    const previewFields = isRecord(value.fields) ? { ...value.fields } : {};
    if (type === "alertwerk.sub") {
      delete previewFields["ctx.sub_kind"];
      if (incomingType === "channel.subscription.message") {
        const hasExplicitCumulativeMonths = Object.hasOwn(previewFields, "cumulative_months") ||
          Object.hasOwn(previewFields, "twitch.cumulative_months");
        const hasExplicitStreakMonths = Object.hasOwn(previewFields, "streak_months") ||
          Object.hasOwn(previewFields, "twitch.streak_months");
        if (typeof previewFields["ctx.sub_months"] === "number" &&
            !hasExplicitCumulativeMonths) {
          previewFields.cumulative_months = previewFields["ctx.sub_months"];
        }
        if (typeof previewFields["ctx.sub_streak_months"] === "number" &&
            !hasExplicitStreakMonths) {
          previewFields.streak_months = previewFields["ctx.sub_streak_months"];
        }
      }
      delete previewFields["ctx.sub_months"];
      delete previewFields["ctx.sub_streak_months"];
    }
    let rawEvent = isRecord(value.event) ? value.event : mergeFixtureFields(fixtureFor(incomingType, {
      broadcasterId: channelId, actorId: "preview-user", message: "Preview"
    }), previewFields);
    if (incomingType === "channel.subscribe") {
      rawEvent = { ...rawEvent, alertwerk_sub: subscriptionUpgradeTestStamp(
        isRecord(value.fields) ? value.fields : {}) };
    }
    const parsed = parseEvent(incomingType, EVENT_VERSIONS[incomingType], rawEvent);
    if (!parsed.ok) return apiValidation([{ field: parsed.field, code: "event_shape" }]);
    const forceChoice = value.force_choice;
    try {
      const rule = this.ruleFromRow(row);
      if (forceChoice !== undefined && (!Number.isInteger(forceChoice) || (forceChoice as number) < 0 ||
          (forceChoice as number) >= rule.choices.length)) {
        return apiValidation([{ field: "force_choice", code: "range" }]);
      }
      const actor = getEventActor(rawEvent, incomingType);
      const now = Date.now();
      const blocked = actor !== null && (this.isBlockedActor(actor));
      const snapshot = this.captureContext(parsed.event, actor, blocked, now, true, [rule], true);
      const env: EvalEnv = {
        now,
        rulesFor: () => [rule],
        random: () => 0,
        snapshot: () => snapshot,
        inBlocklist: (userId) => this.isBlocklistedId(userId),
        nameHitsTerms: (candidate) => this.nameHitsBlockTerms(candidate),
        listContains: (listId, userId) => this.ctx.storage.sql.exec<{ user_id: string }>(
          "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", listId, userId
        ).toArray().length > 0,
        cooldownUntil: () => 0,
        comboWindow: (minutes) => {
          if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1_440) return undefined;
          const key = String(minutes);
          const existing = snapshot.combo?.by_minutes?.[key];
          if (existing) return existing;
          const cutoff = now - minutes * 60_000;
          const active = incomingType === "channel.chat.message" ? this.chatRecent.filter((entry) => entry.at >= cutoff) : null;
          const rowCount = active ? null : this.ctx.storage.sql.exec<{ n: number; same_user: number }>(
            `SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END), 0) AS same_user
             FROM recent WHERE event_type = ? AND at_ms >= ?`, actor.id, incomingType, cutoff
          ).toArray()[0];
          const count = active ? { any: active.length + 1, same_user: (actor.id
            ? active.filter((entry) => entry.userId === actor.id).length : 0) + (actor.id ? 1 : 0) } :
            { any: (rowCount?.n ?? 0) + 1, same_user: (rowCount?.same_user ?? 0) + (actor.id ? 1 : 0) };
          snapshot.combo ??= { any: count.any, same_user: count.same_user, by_minutes: {} };
          snapshot.combo.by_minutes ??= {};
          snapshot.combo.by_minutes[key] = count;
          return count;
        },
        remote: (target) => this.remoteConditionValues(target, parsed.event, now, true, new Set(), {}, undefined,
          isRecord(value.fields) ? value.fields : {})
      };
      const remoteValues = env.remote(rule, parsed.event);
      const conditionResults = rule.conditions.all.map((condition) => ({ field: condition.field,
        op: condition.op, matched: matchesCondition(condition, parsed.event, snapshot, env,
          remoteValues.state === "ok" ? remoteValues.values : {}) }));
      const decision = evaluate(parsed.event, env, { allowRemote: false, snapshot, isTest: true, forceRuleId: id,
        skipConditions: false, ...(typeof forceChoice === "number" ? { forceChoice } : {}) });
      const previewAction = decision.kind === "match"
        ? decision.plan.actions.find((action) => action.type === "alert" || action.type === "topfi")
        : undefined;
      const delegatedToTopfi = previewAction?.type === "topfi";
      const alertId = previewAction?.type === "alert" ? previewAction.alert_id :
        previewAction?.type === "topfi" ? previewAction.fallback_alert_id : undefined;
      const alertRow = Number.isSafeInteger(alertId) ? this.ctx.storage.sql.exec<{ doc: string }>(
        "SELECT doc FROM alert WHERE id = ?", alertId as number
      ).toArray()[0] : undefined;
      let text: string | null = null;
      if (alertRow) {
        const doc = parseJson(alertRow.doc) as AlertDocument;
        const scene = resolveScene(doc, "normal", {
          type: parsed.event.type, phrase: parsed.event.phrase, placeholders: parsed.event.placeholders,
          blocked, isAnonymous: rawEvent.is_anonymous === true
        }, { textOverride: rule.text_override });
        const mainTextIds = new Set(doc.layers.filter((layer) => layer.type === "text" && layer.role === "main")
          .map((layer) => layer.id));
        const visibleText = scene.layers.filter((layer) => layer.type === "text");
        const main = visibleText.find((layer) => mainTextIds.has(layer.id)) ?? visibleText[0];
        text = main?.text ?? null;
      }
      return apiJson({ matched: decision.kind === "match", conditions: conditionResults, decision,
        ...(decision.kind === "match" ? { plan: decision.plan, delegated_to_topfi: delegatedToTopfi } : {}), text });
    } catch (error) {
      if (error instanceof RangeError && error.message === "force_choice_range") {
        return apiValidation([{ field: "force_choice", code: "range" }]);
      }
      throw error;
    }
  }

  private validateRuleReferences(type: RuleEventType, conditions: RuleConditions, always: unknown, choices: unknown):
    { field: string; code: string } | null {
    for (const [index, condition] of conditions.all.entries()) {
      if (condition.op === "in_list" || condition.op === "not_in_list") {
        const listId = isRecord(condition.value) ? condition.value.list_id : null;
        if (!Number.isSafeInteger(listId) || !this.ctx.storage.sql.exec<{ id: number }>(
          "SELECT id FROM user_list WHERE id = ?", listId as number
        ).toArray()[0]) return { field: `conditions.all[${index}].value.list_id`, code: "reference" };
      }
    }
    const groups = [Array.isArray(always) ? always : [], ...(Array.isArray(choices) ? choices.map((item) =>
      isRecord(item) && Array.isArray(item.actions) ? item.actions : []) : [])];
    for (const [groupIndex, actions] of groups.entries()) for (const [actionIndex, action] of actions.entries()) {
      if (!isRecord(action)) continue;
      const actionPath = groupIndex === 0 ? `always_actions[${actionIndex}]`
        : `choices[${groupIndex - 1}].actions[${actionIndex}]`;
      const counterName = action.type === "counter" ? action.counter
        : action.type === "ignore" ? action.count_as : null;
      if (typeof counterName === "string" && this.counterNameIsReserved(counterName)) {
        return { field: `${actionPath}.${action.type === "counter" ? "counter" : "count_as"}`,
          code: "counter_deleted" };
      }
      const alertId = action.type === "alert" ? action.alert_id : action.type === "topfi" ? action.fallback_alert_id : null;
      if (alertId !== null && !this.ctx.storage.sql.exec<{ id: number }>(
        "SELECT id FROM alert WHERE id = ?", alertId as number
      ).toArray()[0]) return { field: actionPath, code: "alert_reference" };
      if (action.type === "webhook" && (typeof action.target_id !== "string" ||
          !this.readWebhookTargetRows().some((target) => target.id === action.target_id))) {
        return { field: `${actionPath}.target_id`, code: "webhook_target_reference" };
      }
    }
    return null;
  }

  private createAlert(value: Record<string, unknown>): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    const nameIssue = validateAlertName(value.name);
    if (nameIssue) return apiValidation([nameIssue]);
    const count = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM alert").one().n;
    if (count >= ALERT_LIMIT) return apiError("alert_limit", 409);
    const validation = this.validateAlertDocument(value.doc);
    if (!validation.valid) return apiValidation(validation.errors.map((issue) => ({ field: issue.path, code: issue.code })));
    try {
      this.ctx.storage.sql.exec("INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)",
        String(value.name).trim(), JSON.stringify(value.doc), Date.now(), crypto.randomUUID());
    } catch { return apiError("alert_name_exists", 409); }
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE name = ?", String(value.name).trim()
    ).one();
    return apiJson({ ...row, doc: parseJson(row.doc) }, 201);
  }

  private updateAlert(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("alert_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const nameIssue = validateAlertName(value.name);
    if (nameIssue) return apiValidation([nameIssue]);
    const validation = this.validateAlertDocument(value.doc);
    if (!validation.valid) return apiValidation(validation.errors.map((issue) => ({ field: issue.path, code: issue.code })));
    try {
      this.ctx.storage.sql.exec(
        "UPDATE alert SET name = ?, doc = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
        String(value.name).trim(), JSON.stringify(value.doc), Date.now(), id, row.revision, row.record_id
      );
    } catch { return apiError("alert_name_exists", 409); }
    const updated = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; doc: string; revision: number }>(
      "SELECT id, record_id, name, doc, revision FROM alert WHERE id = ?", id
    ).one();
    return apiJson({ ...updated, doc: parseJson(updated.doc) });
  }

  private deleteAlert(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ revision: number; record_id: string }>(
      "SELECT revision, record_id FROM alert WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("alert_not_found", 404);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const usedBy: Array<Record<string, unknown>> = [];
    for (const rule of this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule").toArray()) {
      const actions = parseJson(rule.always_actions);
      const choices = parseJson(rule.choices);
      const mentions = (items: unknown): boolean => Array.isArray(items) && items.some((item) => isRecord(item) &&
        (item.type === "alert" && item.alert_id === id || item.type === "topfi" && item.fallback_alert_id === id));
      if (mentions(actions) || (Array.isArray(choices) && choices.some((choice) => isRecord(choice) && mentions(choice.actions)))) {
        usedBy.push({ kind: "rule", id: rule.id, name: rule.name });
      }
    }
    for (const event of this.ctx.storage.sql.exec<{ seq: number; plan: string | null; status: string }>(
      `SELECT seq, plan, status FROM event
       WHERE status IN ('queued','playing','pending_eval','delegating') OR deadline_at IS NOT NULL`
    ).toArray()) {
      const plan = parseJson(event.plan);
      if (isRecord(plan) && Array.isArray(plan.actions) && plan.actions.some((action) => isRecord(action) &&
          (action.type === "alert" && action.alert_id === id || action.type === "topfi" && action.fallback_alert_id === id))) {
        usedBy.push({ kind: "event", id: event.seq, name: event.status });
      }
    }
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    this.ctx.storage.sql.exec("DELETE FROM alert WHERE id = ? AND revision = ? AND record_id = ?",
      id, row.revision, row.record_id);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private validateAlertDocument(doc: unknown): ReturnType<typeof validateComposition> {
    const mediaKinds = mediaKindsForValidation(this.ctx.storage.sql.exec<{
      id: number; kind: string; pending_deletion: number;
    }>("SELECT id, kind, pending_deletion FROM media").toArray());
    return validateComposition(doc, mediaKinds);
  }

  private updateSettingsConfig(parsed: Awaited<ReturnType<typeof readApiJson>>): Response {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    const value = parsed.value;
    const allowed = ["expected_revision", "alert_box", "timezone", "follow_wave", "block_terms", "scene_bg",
      "platform_gift_user_id", "suppress_anonymous_gifts"];
    const unknown = Object.keys(value).find((key) => !allowed.includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const currentRevision = Number(this.readKv("settings_revision") ?? 1);
    const conflict = checkRevision(value.expected_revision, currentRevision);
    if (conflict) return conflict;
    const current = parseJson(this.readKv("config"));
    const next = isRecord(current) ? { ...current } : {};
    const previousScene = this.sceneSize();
    if (value.alert_box !== undefined) {
      if (!isRecord(value.alert_box) || typeof value.alert_box.preset !== "string" ||
          !["16:9", "4:1", "3:1", "1:1", "9:16", "custom"].includes(value.alert_box.preset) ||
          !Number.isInteger(value.alert_box.w) || (value.alert_box.w as number) < 200 ||
          (value.alert_box.w as number) > 4096 || !Number.isInteger(value.alert_box.h) ||
          (value.alert_box.h as number) < 200 || (value.alert_box.h as number) > 4096) {
        return apiValidation([{ field: "alert_box", code: "shape" }]);
      }
      next.alert_box = { preset: value.alert_box.preset, w: value.alert_box.w, h: value.alert_box.h };
    }
    const nextAlertBox = isRecord(value.alert_box) ? value.alert_box : null;
    const sceneSizeChanged = nextAlertBox !== null &&
      (previousScene.w !== nextAlertBox.w || previousScene.h !== nextAlertBox.h);
    if (value.scene_bg !== undefined) {
      const background = value.scene_bg;
      const validSolid = isRecord(background) && typeof background.kind === "string" &&
        ["checker", "black", "white"].includes(background.kind) &&
        Object.keys(background).length === 1;
      const validImageShape = isRecord(background) && background.kind === "image" &&
        Object.keys(background).length === 2 && Number.isSafeInteger(background.media_id) &&
        (background.media_id as number) > 0;
      const imageKind = validImageShape ? this.ctx.storage.sql.exec<{ kind: string }>(
        "SELECT kind FROM media WHERE id = ? AND pending_deletion = 0", background.media_id as number
      ).toArray()[0]?.kind : null;
      if (!validSolid && (!validImageShape || imageKind !== "image")) {
        return apiValidation([{ field: "scene_bg", code: "shape" }]);
      }
      next.scene_bg = validImageShape ? { kind: "image", media_id: background.media_id } :
        { kind: background.kind };
    }
    if (value.timezone !== undefined) {
      if (typeof value.timezone !== "string" || value.timezone.length > 80) {
        return apiValidation([{ field: "timezone", code: "timezone" }]);
      }
      try { new Intl.DateTimeFormat("de-DE", { timeZone: value.timezone }); }
      catch { return apiValidation([{ field: "timezone", code: "timezone" }]); }
      next.timezone = value.timezone;
    }
    if (value.follow_wave !== undefined) {
      if (!isRecord(value.follow_wave) || !Number.isSafeInteger(value.follow_wave.threshold) ||
          (value.follow_wave.threshold as number) < 1 || (value.follow_wave.threshold as number) > 1_000 ||
          !Number.isSafeInteger(value.follow_wave.window_s) || (value.follow_wave.window_s as number) < 1 ||
          (value.follow_wave.window_s as number) > 3_600) {
        return apiValidation([{ field: "follow_wave", code: "shape" }]);
      }
      next.follow_wave = { threshold: value.follow_wave.threshold, window_s: value.follow_wave.window_s };
    }
    if (value.platform_gift_user_id !== undefined) {
      if (value.platform_gift_user_id !== null && !isTwitchId(value.platform_gift_user_id)) {
        return apiValidation([{ field: "platform_gift_user_id", code: "twitch_id" }]);
      }
      next.platform_gift_user_id = value.platform_gift_user_id;
    }
    if (value.suppress_anonymous_gifts !== undefined) {
      if (typeof value.suppress_anonymous_gifts !== "boolean") {
        return apiValidation([{ field: "suppress_anonymous_gifts", code: "boolean" }]);
      }
      next.suppress_anonymous_gifts = value.suppress_anonymous_gifts;
    }
    let terms: string[] | null = null;
    if (value.block_terms !== undefined) {
      if (!Array.isArray(value.block_terms) || value.block_terms.length > 100 ||
          !value.block_terms.every((term) => typeof term === "string" && term.trim().length > 0 &&
            term.trim().length <= 100 && !hasControlCharacters(term))) {
        return apiValidation([{ field: "block_terms", code: "terms" }]);
      }
      terms = [...new Set(value.block_terms.map((term) => term.trim()))];
    }
    this.ctx.storage.transactionSync(() => {
      this.writeKv("config", JSON.stringify(next));
      if (terms) this.writeKv("block_terms", JSON.stringify(terms));
      this.writeKv("settings_revision", String(currentRevision + 1));
      if (sceneSizeChanged) this.bumpTopfiOverlayConfigVersion();
    });
    if (sceneSizeChanged) this.notifyTopfiOverlayConfigChanged();
    return apiJson({ config: next, block_terms: terms ?? this.blockTerms(), revision: currentRevision + 1 });
  }

  private async previewVoice(parsed: Awaited<ReturnType<typeof readApiJson>>): Promise<Response> {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    if (Object.keys(parsed.value).some((key) => !["text", "voice"].includes(key)) ||
        typeof parsed.value.text !== "string" || parsed.value.text.trim().length < 1 ||
        parsed.value.text.length > 200 || !isGoogleTtsVoice(parsed.value.voice)) {
      return apiValidation([{ field: "text", code: "preview" }]);
    }
    const text = speakPolicy({ template: parsed.value.text, placeholders: {}, literal: true, readUserText: false,
      blockTerms: this.blockTerms() });
    if (!text.ok) return apiError("voice_policy_rejected", 400);
    const channelId = this.readKv("channel_id");
    const mediaToken = this.readKv("overlay_media_token");
    if (!channelId || !mediaToken) return apiError("channel_unavailable", 503);
    if (!this.claimVoicePreviewSlot(Date.now())) return apiError("rate_limited", 429);
    const result = await speak({ text: text.text, channelId, voice: parsed.value.voice, mediaToken,
      env: this.actionEnvironment(), bucket: this.env.MEDIA, fetcher: this.fetchActionNetwork.bind(this) });
    return result ? apiJson(result) : apiError("voice_preview_failed", 502);
  }

  private async updateTopfiSettings(parsed: Awaited<ReturnType<typeof readApiJson>>): Promise<Response> {
    if (!parsed.ok) return apiError(parsed.error, parsed.status);
    const value = parsed.value;
    const validPlace = (place: unknown): place is Record<string, number> => isRecord(place) && Object.keys(place).length === 3 &&
      numberInRange(place.x, 0, 100) && numberInRange(place.y, (0 - 1920) / 1080 * 100, (1080 - 100) / 1080 * 100) &&
      numberInRange(place.sw, 100 / 1920 * 100, 100);
    const validPlacePatch = (place: unknown): place is Partial<Record<"x" | "y" | "sw", number>> =>
      isRecord(place) && Object.keys(place).length > 0 && Object.keys(place).every((key) => key === "x" || key === "y" || key === "sw") &&
      (!Object.hasOwn(place, "x") || numberInRange(place.x, 0, 100)) &&
      (!Object.hasOwn(place, "y") || numberInRange(place.y, (0 - 1920) / 1080 * 100, (1080 - 100) / 1080 * 100)) &&
      (!Object.hasOwn(place, "sw") || numberInRange(place.sw, 100 / 1920 * 100, 100));
    if (Object.keys(value).some((key) => !["enabled", "embed", "scene_place", "expected_scene_place", "preview_media_id"].includes(key)) ||
        (Object.hasOwn(value, "enabled") && typeof value.enabled !== "boolean") ||
        (Object.hasOwn(value, "expected_scene_place") &&
          (!Object.hasOwn(value, "scene_place") || !validPlace(value.expected_scene_place))) ||
        (Object.hasOwn(value, "preview_media_id") && value.preview_media_id !== null &&
          (!Number.isSafeInteger(value.preview_media_id) || (value.preview_media_id as number) < 1)) ||
        (Object.hasOwn(value, "embed") && (!isRecord(value.embed) || Object.keys(value.embed).some((key) =>
          !["x", "foot", "size", "subtitles"].includes(key)))) ||
        (isRecord(value.embed) && ((Object.hasOwn(value.embed, "x") && (!Number.isSafeInteger(value.embed.x) ||
          (value.embed.x as number) < 0 || (value.embed.x as number) > 1920)) ||
          (Object.hasOwn(value.embed, "foot") && (!Number.isSafeInteger(value.embed.foot) ||
            (value.embed.foot as number) < 0 || (value.embed.foot as number) > 1080)) ||
          (Object.hasOwn(value.embed, "size") && (!Number.isSafeInteger(value.embed.size) ||
            (value.embed.size as number) < 100 || (value.embed.size as number) > 1920)) ||
          (Object.hasOwn(value.embed, "subtitles") && typeof value.embed.subtitles !== "boolean")))) {
      return apiValidation([{ field: "topfi", code: "shape" }]);
    }
    const explicitlyEnabled = Object.hasOwn(value, "enabled") && value.enabled === true;
    const secret = explicitlyEnabled ? await this.readTopfiSecret(true) : null;
    if (explicitlyEnabled && !secret) return apiError("topfi_not_configured", 409);
    const stored = parseJson(this.readKv("topfi"));
    const storedEmbed = isRecord(stored) && isRecord(stored.embed) ? stored.embed : {};
    const currentEmbed = {
      x: Number.isSafeInteger(storedEmbed.x) && (storedEmbed.x as number) >= 0 && (storedEmbed.x as number) <= 1920
        ? storedEmbed.x as number : 1245,
      foot: Number.isSafeInteger(storedEmbed.foot) && (storedEmbed.foot as number) >= 0 && (storedEmbed.foot as number) <= 1080
        ? storedEmbed.foot as number : 818,
      size: Number.isSafeInteger(storedEmbed.size) && (storedEmbed.size as number) >= 100 && (storedEmbed.size as number) <= 1920
        ? storedEmbed.size as number : 510,
      subtitles: typeof storedEmbed.subtitles === "boolean" ? storedEmbed.subtitles : true
    };
    let x = isRecord(value.embed) && Object.hasOwn(value.embed, "x") ? value.embed.x as number : currentEmbed.x;
    let foot = isRecord(value.embed) && Object.hasOwn(value.embed, "foot") ? value.embed.foot as number : currentEmbed.foot;
    let size = isRecord(value.embed) && Object.hasOwn(value.embed, "size") ? value.embed.size as number : currentEmbed.size;
    const subtitles = isRecord(value.embed) && Object.hasOwn(value.embed, "subtitles")
      ? value.embed.subtitles as boolean : currentEmbed.subtitles;
    if (Object.hasOwn(value, "scene_place")) {
      const patch = value.scene_place;
      if (!validPlacePatch(patch)) {
        return apiValidation([{ field: "topfi", code: "shape" }]);
      }
      const currentPlace = topfiScenePlacement(currentEmbed, this.sceneSize());
      const expectedPlace = value.expected_scene_place as Record<string, number> | undefined;
      if (expectedPlace && (expectedPlace.x !== currentPlace.x || expectedPlace.y !== currentPlace.y ||
          expectedPlace.sw !== currentPlace.sw)) return apiError("revision_conflict", 409);
      const place = { x: patch.x ?? currentPlace.x, y: patch.y ?? currentPlace.y, sw: patch.sw ?? currentPlace.sw };
      if (!validPlace(place)) return apiValidation([{ field: "topfi", code: "shape" }]);
      x = Math.round(place.x / 100 * 1920);
      size = Math.round(place.sw / 100 * 1920);
      foot = Math.round(place.y / 100 * 1080) + size;
      if (x < 0 || x > 1920 || foot < 0 || foot > 1080 || size < 100 || size > 1920) {
        return apiValidation([{ field: "topfi", code: "shape" }]);
      }
    }
    const enabled = Object.hasOwn(value, "enabled") ? value.enabled as boolean
      : isRecord(stored) && stored.enabled === true;
    const storedPreviewMediaId = isRecord(stored) && typeof stored.preview_media_id === "number" &&
      Number.isSafeInteger(stored.preview_media_id) && stored.preview_media_id > 0
      ? stored.preview_media_id as number : null;
    const previewMediaId = Object.hasOwn(value, "preview_media_id")
      ? value.preview_media_id as number | null : storedPreviewMediaId;
    const previewKind = previewMediaId === null ? null : this.ctx.storage.sql.exec<{ kind: string }>(
      "SELECT kind FROM media WHERE id = ? AND pending_deletion = 0", previewMediaId
    ).toArray()[0]?.kind;
    if (previewMediaId !== null && previewKind !== "image") return apiValidation([{ field: "preview_media_id", code: "media" }]);
    const embed = { x, foot, size, subtitles };
    const config = { enabled, embed, preview_media_id: previewMediaId,
      scene_place: topfiScenePlacement(embed, this.sceneSize()) };
    const embedChanged = currentEmbed.x !== x || currentEmbed.foot !== foot || currentEmbed.size !== size ||
      currentEmbed.subtitles !== subtitles;
    this.ctx.storage.transactionSync(() => {
      this.writeKv("topfi", JSON.stringify(config));
      if (embedChanged) this.bumpTopfiOverlayConfigVersion();
    });
    if (embedChanged) this.notifyTopfiOverlayConfigChanged();
    await this.nextWake();
    return apiJson(config);
  }

  private readMedia(): Response {
    const rows = this.ctx.storage.sql.exec<{
      id: number; r2_key: string; kind: "image" | "video" | "audio"; mime: string; bytes: number;
      duration_ms: number | null; width: number | null; height: number | null; name: string; created_at: number;
    }>("SELECT id, r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at FROM media WHERE pending_deletion = 0 ORDER BY created_at DESC, id DESC")
      .toArray();
    const references = this.mediaReferences();
    return apiJson({ media: rows.map((row) => ({
      id: row.id, kind: row.kind, mime: row.mime, bytes: row.bytes, duration_ms: row.duration_ms,
      width: row.width, height: row.height, name: row.name, created_at: row.created_at,
      url: `/media/${encodeURIComponent(row.r2_key)}`, used_by: references.get(row.id) ?? []
    })) });
  }

  private async createMedia(request: Request): Promise<Response> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !isTwitchId(channelId)) return apiError("channel_unavailable", 503);
    let reservationId: string | null = null;
    try {
      const result = await storeMediaUpload(request, this.env, channelId, (bytes) => {
        const id = crypto.randomUUID();
        if (!this.reserveMediaQuota(id, bytes)) return false;
        reservationId = id;
        return true;
      });
      if (!result.ok) return apiError(result.error, result.status);
      const persisted = await persistMediaMetadata(result.media, this.env.MEDIA, () => {
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec(
            `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
             VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
            result.media.key, result.media.kind, result.media.mime, result.media.bytes, result.media.durationMs,
            result.media.name, Date.now()
          );
          if (reservationId) this.ctx.storage.sql.exec(
            "DELETE FROM media_upload_reservation WHERE reservation_id = ?", reservationId);
        });
        reservationId = null;
      });
      if (!persisted) return apiError("media_metadata_failed", 500);
      const row = this.ctx.storage.sql.exec<{
        id: number; kind: string; mime: string; bytes: number; duration_ms: number | null; name: string; created_at: number;
      }>("SELECT id, kind, mime, bytes, duration_ms, name, created_at FROM media WHERE r2_key = ?", result.media.key).one();
      return apiJson({ ...row, url: `/media/${encodeURIComponent(result.media.key)}`, used_by: [] }, 201);
    } finally {
      if (reservationId) this.ctx.storage.sql.exec(
        "DELETE FROM media_upload_reservation WHERE reservation_id = ?", reservationId);
    }
  }

  private reserveMediaQuota(reservationId: string, bytes: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.ctx.storage.sql.exec("DELETE FROM media_upload_reservation WHERE created_at < ?", now - MEDIA_RESERVATION_TTL_MS);
      const usage = this.ctx.storage.sql.exec<{ count: number; bytes: number }>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media WHERE r2_key NOT LIKE 'default/%'").one();
      const reservations = this.ctx.storage.sql.exec<{ count: number; bytes: number }>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media_upload_reservation").one();
      if (exceedsChannelMediaQuota(usage.count + reservations.count, usage.bytes + reservations.bytes, bytes)) return false;
      this.ctx.storage.sql.exec(
        "INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, ?, ?)",
        reservationId, bytes, now);
      return true;
    });
  }

  private updateMedia(id: number, value: Record<string, unknown>): Response {
    const unknown = Object.keys(value).find((key) => key !== "name");
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const name = typeof value.name === "string" ? value.name.trim() : "";
    if (!name || name.length > 120 || hasControlCharacters(name)) {
      return apiValidation([{ field: "name", code: "name" }]);
    }
    const result = this.ctx.storage.sql.exec("UPDATE media SET name = ? WHERE id = ?", name, id);
    if (result.rowsWritten === 0) return apiError("media_not_found", 404);
    const row = this.ctx.storage.sql.exec<{ id: number; name: string; kind: string; bytes: number }>(
      "SELECT id, name, kind, bytes FROM media WHERE id = ?", id).one();
    return apiJson(row);
  }

  private async deleteMedia(id: number, value: Record<string, unknown>): Promise<Response> {
    if (Object.keys(value).length > 0) return apiValidation([{ field: Object.keys(value)[0]!, code: "unknown_key" }]);
    const row = this.ctx.storage.sql.exec<{ r2_key: string; pending_deletion: number }>(
      "SELECT r2_key, pending_deletion FROM media WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("media_not_found", 404);
    if (row.r2_key.startsWith("default/")) return apiError("system_media_protected", 403);
    if (row.pending_deletion === 1) return apiError("media_delete_pending", 409);
    const usedBy = this.mediaReferences().get(id) ?? [];
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    try {
      await deleteMediaObject(row.r2_key, this.env.MEDIA, () => {
        this.ctx.storage.sql.exec("DELETE FROM media WHERE id = ? AND pending_deletion = 1", id);
      }, () => {
        this.ctx.storage.sql.exec("UPDATE media SET pending_deletion = 1 WHERE id = ? AND pending_deletion = 0", id);
      }, () => {
        this.ctx.storage.sql.exec("UPDATE media SET pending_deletion = 0 WHERE id = ?", id);
      });
    } catch { return apiError("media_delete_failed", 503); }
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private mediaReferences(): Map<number, Array<{ kind: "alert" | "topfi" | "scene"; id: number; name: string; layer?: string }>> {
    type MediaReference = { kind: "alert" | "topfi" | "scene"; id: number; name: string; layer?: string };
    const references = new Map<number, MediaReference[]>();
    const add = (id: unknown, reference: MediaReference): void => {
      if (!Number.isSafeInteger(id)) return;
      const entries = references.get(id as number) ?? [];
      entries.push(reference);
      references.set(id as number, entries);
    };
    for (const alert of this.ctx.storage.sql.exec<{ id: number; name: string; doc: string }>(
      "SELECT id, name, doc FROM alert").toArray()) {
      const doc = parseJson(alert.doc);
      if (!isRecord(doc)) continue;
      const base = { kind: "alert" as const, id: alert.id, name: alert.name };
      add(doc.sound_media_id, { ...base, layer: "sound" });
      if (Array.isArray(doc.layers)) for (const layer of doc.layers) {
        if (isRecord(layer)) add(layer.media_id, { ...base, ...(typeof layer.name === "string" ? { layer: layer.name } : {}) });
      }
    }
    const config = parseJson(this.readKv("config"));
    if (isRecord(config) && isRecord(config.scene_bg) && config.scene_bg.kind === "image") {
      add(config.scene_bg.media_id, { kind: "scene", id: 0, name: "Szene", layer: "Hintergrund" });
    }
    const topfi = parseJson(this.readKv("topfi"));
    if (isRecord(topfi) && typeof topfi.preview_media_id === "number" && Number.isSafeInteger(topfi.preview_media_id) &&
        topfi.preview_media_id > 0) {
      add(topfi.preview_media_id, { kind: "topfi", id: 0, name: "Topfi", layer: "Vorschaubild" });
    }
    return references;
  }

  private createList(value: Record<string, unknown>): Response {
    if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
    const name = typeof value.name === "string" ? value.name.trim() : "";
    if (!isListName(name)) return apiValidation([{ field: "name", code: "name" }]);
    if (name.toLowerCase() === "blocklist") return apiError("system_list_protected", 403);
    const count = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM user_list WHERE system = 0").one().n;
    if (count >= USER_LIST_LIMIT) return apiError("list_limit", 409);
    try { this.ctx.storage.sql.exec("INSERT INTO user_list (name, system, record_id) VALUES (?, 0, ?)",
      name, crypto.randomUUID()); }
    catch { return apiError("list_name_exists", 409); }
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; revision: number }>(
      "SELECT id, record_id, name, revision FROM user_list WHERE name = ?", name
    ).one();
    return apiJson({ ...row, system: false }, 201);
  }

  private updateList(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
      "SELECT id, record_id, name, system, revision FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("list_not_found", 404);
    if (row.system === 1) return apiError("system_list_protected", 403);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const name = typeof value.name === "string" ? value.name.trim() : "";
    if (!isListName(name)) return apiValidation([{ field: "name", code: "name" }]);
    if (name.toLowerCase() === "blocklist") return apiError("system_list_protected", 403);
    try { this.ctx.storage.sql.exec("UPDATE user_list SET name = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
      name, id, row.revision, row.record_id); }
    catch { return apiError("list_name_exists", 409); }
    return apiJson({ id, record_id: row.record_id, name, system: false, revision: row.revision + 1 });
  }

  private deleteList(id: number, value: Record<string, unknown>): Response {
    const row = this.ctx.storage.sql.exec<{ system: number; revision: number; record_id: string }>(
      "SELECT system, revision, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!row) return apiError("list_not_found", 404);
    if (row.system === 1) return apiError("system_list_protected", 403);
    const conflict = checkRevision(value.expected_revision, row.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
      { revision: row.revision, record_id: row.record_id });
    const usedBy: Array<Record<string, unknown>> = [];
    for (const rule of this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule").toArray()) {
      const conditions = parseJson(rule.conditions);
      if (isRecord(conditions) && Array.isArray(conditions.all) && conditions.all.some((condition) => isRecord(condition) &&
          (condition.op === "in_list" || condition.op === "not_in_list") && isRecord(condition.value) &&
          condition.value.list_id === id)) usedBy.push({ kind: "rule", id: rule.id, name: String(rule.name) });
    }
    if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
    this.ctx.storage.sql.exec("DELETE FROM user_list WHERE id = ? AND revision = ? AND record_id = ?",
      id, row.revision, row.record_id);
    return new Response(null, { status: 204, headers: noStoreHeaders() });
  }

  private readListMembers(id: number, url: URL): Response {
    const list = this.ctx.storage.sql.exec<{ id: number }>("SELECT id FROM user_list WHERE id = ?", id).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
    const offset = Number(url.searchParams.get("after") ?? 0);
    const search = (url.searchParams.get("search") ?? "").trim();
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100 ||
        !Number.isSafeInteger(offset) || offset < 0 || search.length > 64) return apiValidation([{ field: "pagination", code: "range" }]);
    const pattern = `%${search.replace(/[\\%_]/gu, "\\$&")}%`;
    const filter = search ? " AND (LOWER(login) LIKE LOWER(?) ESCAPE '\\' OR LOWER(display_name) LIKE LOWER(?) ESCAPE '\\')" : "";
    const parameters = search ? [id, pattern, pattern] : [id];
    const total = this.ctx.storage.sql.exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?${filter}`, ...parameters).one().n;
    const rows = this.ctx.storage.sql.exec<{ user_id: string; login: string; display_name: string; added_at: number }>(
      `SELECT user_id, login, display_name, added_at FROM list_member WHERE list_id = ?${filter}
       ORDER BY display_name COLLATE NOCASE, user_id LIMIT ? OFFSET ?`,
      ...parameters, requestedLimit + 1, offset
    ).toArray();
    const hasMore = rows.length > requestedLimit;
    return apiJson({ members: rows.slice(0, requestedLimit), next_cursor: hasMore ? String(offset + requestedLimit) : null, total });
  }

  private addListMember(id: number, value: Record<string, unknown>): Response {
    const list = this.ctx.storage.sql.exec<{ revision: number; system: number; record_id: string }>(
      "SELECT revision, system, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const conflict = checkRevision(value.expected_revision, list.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
      { revision: list.revision, record_id: list.record_id });
    if (!isTwitchId(value.user_id) || typeof value.login !== "string" || !isLogin(value.login) ||
        typeof value.display_name !== "string" || !isDisplayName(value.display_name)) {
      return apiValidation([{ field: "user_id", code: "member" }]);
    }
    const existing = this.ctx.storage.sql.exec<{ user_id: string }>(
      "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", id, value.user_id).toArray().length > 0;
    const count = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", id).one().n;
    if (!existing && count >= LIST_MEMBER_LIMIT) return apiError("list_member_limit", 409);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, list_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name,
           added_at = excluded.added_at`, value.user_id, id, String(value.login).toLowerCase(), value.display_name, Date.now()
      );
      this.ctx.storage.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
        id, list.revision, list.record_id);
    });
    return apiJson({ ok: true, revision: list.revision + 1 }, 201);
  }

  private addResolvedListMembers(id: number, value: Record<string, unknown>, members: Array<{
    user_id: string; login: string; display_name: string
  }>, missing: string[] = [], source: "logins" | "user_ids" = "logins"): Response {
    const list = this.ctx.storage.sql.exec<{ revision: number; system: number; record_id: string }>(
      "SELECT revision, system, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const conflict = checkRevision(value.expected_revision, list.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
      { revision: list.revision, record_id: list.record_id });
    if (members.length < 1 || members.length > 100 || members.some((member) =>
      !isTwitchId(member.user_id) || !isLogin(member.login) || !isDisplayName(member.display_name))) {
      return apiValidation([{ field: "logins", code: "members" }]);
    }
    const uniqueIds = [...new Set(members.map((member) => member.user_id))];
    const existingIds = new Set<string>();
    for (let offset = 0; offset < uniqueIds.length; offset += LIST_MEMBER_LOOKUP_CHUNK_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + LIST_MEMBER_LOOKUP_CHUNK_SIZE);
      for (const row of this.ctx.storage.sql.exec<{ user_id: string }>(
        `SELECT user_id FROM list_member WHERE list_id = ? AND user_id IN (${chunk.map(() => "?").join(",")})`,
        id, ...chunk).toArray()) existingIds.add(row.user_id);
    }
    const total = this.ctx.storage.sql.exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", id).one().n;
    if (total + uniqueIds.filter((userId) => !existingIds.has(userId)).length > LIST_MEMBER_LIMIT) {
      return apiError("list_member_limit", 409);
    }
    this.ctx.storage.transactionSync(() => {
      for (const member of members) this.ctx.storage.sql.exec(
        `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, list_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name,
           added_at = excluded.added_at`, member.user_id, id, member.login.toLowerCase(), member.display_name, Date.now()
      );
      this.ctx.storage.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
        id, list.revision, list.record_id);
    });
    return apiJson({ ok: true, added: members.length, revision: list.revision + 1,
      ...(missing.length > 0 ? { not_found: { field: source, values: missing } } : {}) }, 201);
  }

  private deleteListMember(id: number, userId: string, value: Record<string, unknown>): Response {
    const list = this.ctx.storage.sql.exec<{ revision: number; record_id: string }>(
      "SELECT revision, record_id FROM user_list WHERE id = ?", id
    ).toArray()[0];
    if (!list) return apiError("list_not_found", 404);
    const conflict = checkRevision(value.expected_revision, list.revision);
    if (conflict) return conflict;
    if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
      { revision: list.revision, record_id: list.record_id });
    const removed = this.ctx.storage.transactionSync(() => {
      const count = this.ctx.storage.sql.exec("DELETE FROM list_member WHERE list_id = ? AND user_id = ?", id, userId).rowsWritten;
      if (count > 0) this.ctx.storage.sql.exec(
        "UPDATE user_list SET revision = revision + 1 WHERE id = ? AND record_id = ?", id, list.record_id);
      return count;
    });
    if (removed === 0) return apiError("member_not_found", 404);
    return apiJson({ ok: true, revision: list.revision + 1 });
  }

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

  override async alarm(): Promise<void> {
    await this.runAlarmWithDeadline(8_000);
  }

  private runAlarmWithDeadline(deadlineMs: number): Promise<void> {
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
    const invalidationComplete = await this.retryPendingEpochInvalidation();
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
      if (this.isSuspensionCleanupPending()) await this.ctx.storage.setAlarm(Date.now() + EVENTSUB_RECONCILE_DELAYS[0]!);
      else if (invalidationComplete) await this.ctx.storage.deleteAlarm();
      else await this.ctx.storage.setAlarm(now + CLEANUP_INTERVAL_MS);
      return;
    }
    const actionDeadlineAt = budget.deadlineAt;
    try {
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
        const validatedAt = Number(this.readKv("user_token_validated_at")) || 0;
        const cleanupAt = tokenCheckCompleted && validatedAt > 0
          ? Math.max(Date.now(), validatedAt + TOKEN_REVALIDATION_INTERVAL_MS)
          : Date.now() + CLEANUP_INTERVAL_MS;
        this.writeKv("cleanup_next_at", String(cleanupAt));
      };
      await Promise.allSettled([
        Promise.resolve().then(() => this.processPendingEvaluations(Date.now(), fetcher, budget)),
        Promise.resolve().then(() => this.processFx(Date.now(), actionDeadlineAt, fetcher, budget)),
        Promise.resolve().then(() => this.processQueuedAlert(Date.now(), actionDeadlineAt, fetcher)),
        Promise.resolve().then(() => this.processTopfi(Date.now(), fetcher)),
        Promise.resolve().then(maintenance)
      ]);
      this.scheduleSubSnapshotRefresh(Date.now(), fetcher, budget);
    } finally {
      await this.nextWake(Date.now());
    }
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
        if (!this.isOwner(socket, attachment.role)) {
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
    const wasOwner = this.isOwner(socket, attachment.role);
    const previousOverlayOwner = attachment.role === "overlay" && !wasOwner ? this.getOwner("overlay") : null;
    attachment.helloAt = Math.max(Date.now(), latestHello + 1);
    const persistedGeneration = Number(this.readKv(`${attachment.role}_owner_gen`)) || 0;
    if (!wasOwner) attachment.ownerGen = Math.max(latestGeneration, persistedGeneration) + 1;
    this.writeKv(`${attachment.role}_owner_gen`, String(attachment.ownerGen));
    socket.serializeAttachment(attachment);
    if (attachment.role === "overlay" && this.isOwner(socket, "overlay", false)) {
      this.sendTopfiState(socket);
      this.trackBackgroundWork(this.sendTopfiConfig(socket));
    }
    if (attachment.role === "goal" && attachment.counter) this.sendCounterToSocket(socket, attachment.counter);
    if (attachment.role === "overlay" && !wasOwner) this.stopPreviousPlayback(previousOverlayOwner);
    this.trackBackgroundWork(this.nextWake());
  }

  override webSocketClose(socket: WebSocket): void {
    if (this.handledWebSocketCloses.has(socket)) return;
    this.handledWebSocketCloses.add(socket);
    const attachment = readAttachment(socket);
    this.autoResponseTimestampsForTest.delete(attachment.helloAt);
    if (attachment.role === "overlay") this.requeueStoppedPlayback(attachment.ownerGen);
    if (attachment.role === "overlay") this.getOwner("overlay");
    this.trackBackgroundWork(this.nextWake());
  }

  override webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "socket_error"); } catch { /* The socket may already be closed. */ }
    this.trackBackgroundWork(this.nextWake());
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

  async processQueuedAlertForTest(now = Date.now()): Promise<void> {
    this.requireTestMode();
    await this.processQueuedAlert(now, now + 8_000);
  }

  async deleteAlertForTest(alertId: number): Promise<void> {
    this.requireTestMode();
    if (!Number.isSafeInteger(alertId) || alertId < 1) throw new TypeError("invalid_alert_fixture");
    this.ctx.storage.sql.exec("DELETE FROM alert WHERE id = ?", alertId);
  }

  async prepareSchema8ForTest(): Promise<void> {
    this.requireTestMode();
    this.ctx.storage.transactionSync(() => {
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
      this.ctx.storage.sql.exec("ALTER TABLE event DROP COLUMN delivery_attempts");
      this.writeKv("schema_version", "10");
    });
  }

  /**
   * Lets an invited channel be configured before its owner authorizes it: stores the channel id (needed for
   * media keys and the overlay media token) and keeps the channel inactive. No EventSub, no token use.
   * `activate` later keeps all prepared data.
   */
  async prepare(channelId: string): Promise<boolean> {
    if (!isTwitchId(channelId)) throw new TypeError("invalid_channel_id");
    if (this.isSuspended()) return false;
    const current = this.readKv("channel_id");
    if (current) {
      if (current !== channelId) throw new Error("channel_id_mismatch");
      return true;
    }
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
    this.applySubscriptionCoverageChange(Date.now(), () => this.writeKv("channel_active", "true"),
      { forceStale: wasReactivated });
    if (this.readKv("link_gen") === null) {
      this.writeKv("link_gen", JSON.stringify({ overlay: 0, goal: 0 } satisfies LinkGenerations));
    }
    await this.refreshOverlayMediaToken(channelId);
    if (storedToken) await this.refreshLiveState(Date.now());
    await this.nextWake();
    return true;
  }

  async rotateLink(role: SocketAttachment["role"]): Promise<number | null> {
    const channelId = this.readKv("channel_id");
    if (!channelId || !isSocketRole(role) || this.isSuspended()) return null;
    const generations = this.readLinkGenerations();
    generations[role] += 1;
    this.writeKv("link_gen", JSON.stringify(generations));
    for (const socket of this.ctx.getWebSockets(role)) closeSocket(socket, "link_rotated");
    if (role === "overlay") await this.refreshOverlayMediaToken(channelId);
    return generations[role];
  }

  async actionStatus(): Promise<{ configured: Record<string, boolean>; unconfigured: string[];
    last_greet: { at: number; kind: string; reason: string | null } | null; greet_failure_reason: string | null;
    live_since: number | null; overlay_socket: { connected: boolean; count: number }; queue_size: number;
    last_alert: { at: number; type: string } | null }> {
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
    const recentEvents = this.ctx.storage.sql.exec<{ event_type: string; received_at: number; plan: string | null; render: string | null }>(
      `SELECT event_type, received_at, plan, render FROM event
       WHERE is_test = 0 AND event_type NOT IN ('stream.online', 'stream.offline')
         AND status IN ('queued', 'playing', 'done', 'failed', 'delegating', 'delegated')
       ORDER BY received_at DESC, seq DESC`
    ).toArray();
    const latestAlert = recentEvents.find((candidate) => {
      const plan = parseJson(candidate.plan);
      const actions = isRecord(plan) && Array.isArray(plan.actions) ? plan.actions.filter(isRecord) : [];
      const hasAlertAction = actions.some((action) =>
        action.type === "alert" && Number.isSafeInteger(action.alert_id) && (action.alert_id as number) > 0 ||
        action.type === "topfi" && Number.isSafeInteger(action.fallback_alert_id) &&
          (action.fallback_alert_id as number) > 0);
      const render = parseJson(candidate.render);
      return hasAlertAction || isRecord(render) && isRecord(render.scene);
    }) ?? null;
    return {
      configured,
      unconfigured: Object.entries(configured).filter(([, ready]) => !ready).map(([key]) => key),
      last_greet: lastGreet,
      greet_failure_reason: lastGreet?.reason ?? null,
      live_since: liveSince,
      overlay_socket: { connected: overlaySocketCount > 0, count: overlaySocketCount },
      queue_size: queueSize,
      last_alert: latestAlert ? { at: latestAlert.received_at, type: latestAlert.event_type } : null
    };
  }

  async listWebhookTargets(): Promise<Array<{ target_id: string; name: string; host: string }>> {
    return this.readWebhookTargetRows().map(({ id, name, host }) => ({ target_id: id, name, host }));
  }

  async addWebhookTarget(name: string, rawUrl: string): Promise<{ ok: boolean; targetId?: string; error?: string }> {
    if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 80 ||
        !validateDiscordWebhookUrl(rawUrl)) return { ok: false, error: "invalid_webhook_target" };
    const channelId = this.readKv("channel_id");
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)[0];
    if (!channelId || !key) return { ok: false, error: "token_encryption_not_configured" };
    const id = crypto.randomUUID().replace(/-/gu, "");
    const host = new URL(rawUrl).hostname;
    let result: { ok: boolean; targetId?: string; error?: string } = { ok: false, error: "webhook_target_limit" };
    try {
      const envelope = await encryptAesGcm(key.bytes, rawUrl, `${channelId}|webhook|${id}`);
      this.ctx.storage.transactionSync(() => {
        const current = this.readWebhookTargetRows();
        if (current.length >= 20) return;
        current.push({ id, name: name.trim(), host, kid: key.kid, ...envelope });
        this.writeKv("webhook_targets", JSON.stringify(current));
        result = { ok: true, targetId: id };
      });
    } catch { return { ok: false, error: "webhook_target_unavailable" }; }
    return result;
  }

  deleteWebhookTarget(id: string): { ok: boolean; error?: string } {
    const targets = this.readWebhookTargetRows();
    if (!targets.some((target) => target.id === id)) return { ok: false, error: "webhook_target_not_found" };
    if (this.webhookTargetIsReferenced(id)) return { ok: false, error: "webhook_target_in_use" };
    this.writeKv("webhook_targets", JSON.stringify(targets.filter((target) => target.id !== id)));
    return { ok: true };
  }

  async listCounters(): Promise<Array<{ name: string; label: string; value: number; goal: number | null }>> {
    return this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter ORDER BY name"
    ).toArray();
  }

  async createCounter(label: string): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    const cleanedLabel = typeof label === "string" ? label.trim() : "";
    if (cleanedLabel.length < 1 || cleanedLabel.length > 50) return { ok: false, error: "invalid_counter" };
    const base = slugCounterLabel(cleanedLabel);
    let name = "";
    let labelTaken = false;
    this.ctx.storage.transactionSync(() => {
      if (this.counterLabelIsTaken(cleanedLabel)) {
        labelTaken = true;
        return;
      }
      for (let suffix = 1; name.length === 0; suffix += 1) {
        const tail = suffix === 1 ? "" : `-${String(suffix)}`;
        if (tail.length >= 32) return;
        const candidate = `${base.slice(0, 32 - tail.length)}${tail}`;
        const exists = this.ctx.storage.sql.exec<{ name: string }>(
          "SELECT name FROM counter WHERE name = ?", candidate
        ).toArray()[0];
        if (exists || this.counterNameIsReserved(candidate)) continue;
        name = candidate;
        this.ctx.storage.sql.exec(
          "INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, NULL, ?)",
          name, cleanedLabel, Date.now()
        );
        break;
      }
    });
    if (labelTaken) return { ok: false, error: "counter_label_taken" };
    if (!name) return { ok: false, error: "counter_limit" };
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  async updateCounter(name: string, input: { label?: string; goal?: number | null }): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    if (!isCounterName(name) || (input.label !== undefined &&
        (typeof input.label !== "string" || input.label.trim().length < 1 || input.label.length > 50)) ||
        (input.goal !== undefined && input.goal !== null &&
          (!Number.isSafeInteger(input.goal) || input.goal < 1 || input.goal > 1_000_000_000))) {
      return { ok: false, error: "invalid_counter" };
    }
    const label = input.label?.trim();
    let labelTaken = false;
    let nameReserved = false;
    this.ctx.storage.transactionSync(() => {
      const current = this.readCounter(name);
      if (!current && this.counterNameIsReserved(name)) {
        nameReserved = true;
        return;
      }
      const nextLabel = label ?? current?.label ?? name;
      if ((!current || label !== undefined) && this.counterLabelIsTaken(nextLabel, name)) {
        labelTaken = true;
        return;
      }
      this.ctx.storage.sql.exec(
        `INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, 0, ?, ?)
         ON CONFLICT(name) DO UPDATE SET label = COALESCE(?, counter.label),
           goal = CASE WHEN ? = 1 THEN ? ELSE counter.goal END, updated_at = excluded.updated_at`,
        name, nextLabel, input.goal ?? null, Date.now(),
        label ?? null, input.goal !== undefined ? 1 : 0, input.goal ?? null
      );
    });
    if (labelTaken) return { ok: false, error: "counter_label_taken" };
    if (nameReserved) return { ok: false, error: "counter_not_found" };
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  async patchCounter(name: string, input: { label?: string; goal?: number | null }): Promise<{
    ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null }; error?: string
  }> {
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    if (!this.readCounter(name)) return { ok: false, error: "counter_not_found" };
    return this.updateCounter(name, input);
  }

  resetCounter(name: string): { ok: boolean; counter?: { name: string; label: string; value: number; goal: number | null };
    error?: string } {
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    if (!this.readCounter(name)) return { ok: false, error: "counter_not_found" };
    this.ctx.storage.sql.exec("UPDATE counter SET value = 0, updated_at = ? WHERE name = ?", Date.now(), name);
    const counter = this.readCounter(name);
    if (counter) this.broadcastCounter(counter);
    return counter ? { ok: true, counter } : { ok: false, error: "counter_unavailable" };
  }

  deleteCounter(name: string): { ok: boolean; error?: string; rules?: string[] } {
    if (!isCounterName(name)) return { ok: false, error: "invalid_counter" };
    let error: string | undefined;
    let rules: string[] = [];
    this.ctx.storage.transactionSync(() => {
      if (!this.readCounter(name)) {
        error = "counter_not_found";
        return;
      }
      rules = this.counterRules(name);
      if (rules.length > 0 || this.pendingEventReferencesCounter(name)) {
        error = "counter_in_use";
        return;
      }
      this.reserveCounterName(name);
      this.ctx.storage.sql.exec("DELETE FROM counter WHERE name = ?", name);
    });
    if (error) return { ok: false, error, ...(error === "counter_in_use" ? { rules } : {}) };
    this.broadcastCounterRemoved(name);
    return { ok: true };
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

  async setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
    headers?: Record<string, string>; text?: string; error?: string; delayMs?: number }>): Promise<void> {
    this.requireTestMode();
    if (!Array.isArray(responses) || !responses.every((item) => isRecord(item) &&
        (item.path === undefined || typeof item.path === "string" && /^\/[a-z0-9/_-]+$/u.test(item.path)) &&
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
    const owner = this.getOwner(role);
    return owner ? readAttachment(owner).helloAt : null;
  }

  async setAutoResponseFreshnessForTest(helloAt: number, fresh: boolean): Promise<void> {
    this.requireTestMode();
    this.autoResponseTimestampsForTest.set(helloAt, new Date(Date.now() - (fresh ? 0 : 90_001)));
  }

  async trim(now: number): Promise<number> {
    return this.trimRows(now);
  }

  async userCacheCleanupRowsExaminedForTest(): Promise<number> {
    this.requireTestMode();
    return this.userCacheCleanupRowsExamined;
  }

  async comboWindowReadsForTest(): Promise<number> {
    this.requireTestMode();
    return this.comboWindowReadCount;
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

  private runMigrations(): boolean {
    const kvExists = this.ctx.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'"
    ).toArray().length > 0;
    const storedVersion = Number(kvExists ? this.readKv("schema_version") ?? 0 : 0);
    if (!Number.isSafeInteger(storedVersion) || storedVersion < 0 || storedVersion > SCHEMA_VERSION) {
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

  protected async nextWake(now = Date.now()): Promise<void> {
    if (this.env.TEST_MODE === "1" && this.readKv("test_alarm_suppressed") === "true") {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    if (this.isSuspended()) {
      if (this.isSuspensionCleanupPending()) await this.ctx.storage.setAlarm(now + EVENTSUB_RECONCILE_DELAYS[0]!);
      else if (this.hasPendingEpochInvalidation()) await this.ctx.storage.setAlarm(now + CLEANUP_INTERVAL_MS);
      else await this.ctx.storage.deleteAlarm();
      return;
    }
    const holder = this.readStageHolder();
    const queue = this.queuedWork();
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
    const stateRefreshAt = Math.max(fetchedAt === null ? now + CLEANUP_INTERVAL_MS : fetchedAt + LIVE_STATE_REFRESH_MS,
      Number(this.readKv("channel_state_refresh_retry_at")) || 0);
    const snapshotAt = this.subSnapshotTask ? null : this.subSnapshotNextAt(now);
    const cleanupAt = Math.min(Number(this.readKv("cleanup_next_at")) || now + CLEANUP_INTERVAL_MS,
      typeof pendingExpiry === "number" ? pendingExpiry : Number.POSITIVE_INFINITY,
      typeof pendingDue === "number" && pendingDue > now ? pendingDue : Number.POSITIVE_INFINITY,
      snapshotAt ?? Number.POSITIVE_INFINITY, stateRefreshAt);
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
      topfiCheckAt ?? Number.POSITIVE_INFINITY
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
      cleanupAt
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

  private readWebhookTargetRows(): StoredWebhookTarget[] {
    const stored = parseJson(this.readKv("webhook_targets"));
    if (!Array.isArray(stored)) return [];
    return stored.filter((value): value is StoredWebhookTarget => isRecord(value) &&
      typeof value.id === "string" && /^[A-Za-z0-9_-]{1,64}$/u.test(value.id) &&
      typeof value.name === "string" && typeof value.host === "string" &&
      typeof value.kid === "string" && typeof value.iv === "string" && typeof value.ct === "string");
  }

  protected async readWebhookTarget(id: string): Promise<WebhookTargetInput | null> {
    const stored = this.readWebhookTargetRows().find((target) => target.id === id);
    const channelId = this.readKv("channel_id");
    if (!stored || !channelId) return null;
    const key = parseTokenEncryptionKeys(this.actionEnvironment().TOKEN_ENC_KEYS)
      .find((candidate) => candidate.kid === stored.kid);
    if (!key) return null;
    try {
      const url = await decryptAesGcm(key.bytes, { iv: stored.iv, ct: stored.ct }, `${channelId}|webhook|${stored.id}`);
      if (!validateDiscordWebhookUrl(url)) return null;
      return { id: stored.id, name: stored.name, host: new URL(url).hostname, url };
    } catch { return null; }
  }

  private webhookTargetIsReferenced(id: string): boolean {
    const mentions = (value: unknown): boolean => Array.isArray(value) && value.some((action) =>
      isRecord(action) && action.type === "webhook" && action.target_id === id);
    const rules = this.ctx.storage.sql.exec<{ always_actions: string; choices: string }>(
      "SELECT always_actions, choices FROM rule"
    ).toArray();
    for (const rule of rules) {
      const choices = parseJson(rule.choices);
      if (mentions(parseJson(rule.always_actions)) || Array.isArray(choices) && choices.some((choice) =>
        isRecord(choice) && mentions(choice.actions))) return true;
    }
    const events = this.ctx.storage.sql.exec<{ plan: string | null }>(
      "SELECT plan FROM event WHERE fx_pending = 1 AND plan IS NOT NULL"
    ).toArray();
    return events.some((event) => {
      const plan = parseJson(event.plan);
      return isRecord(plan) && mentions(plan.actions);
    });
  }

  private counterRules(name: string): string[] {
    const mentions = (value: unknown): boolean => Array.isArray(value) && value.some((action) => isRecord(action) && (
      action.type === "counter" && action.counter === name || action.type === "ignore" && action.count_as === name));
    const rows = this.ctx.storage.sql.exec<{
      id: number; name: string; always_actions: string; choices: string
    }>("SELECT id, name, always_actions, choices FROM rule ORDER BY id").toArray();
    return rows.flatMap((rule) => {
      const choices = parseJson(rule.choices);
      const referenced = mentions(parseJson(rule.always_actions)) || Array.isArray(choices) && choices.some((choice) =>
        isRecord(choice) && mentions(choice.actions));
      return referenced ? [rule.name] : [];
    });
  }

  private counterLabelIsTaken(label: string, exceptName?: string): boolean {
    const normalized = label.trim().toLowerCase();
    return this.ctx.storage.sql.exec<{ name: string; label: string }>(
      "SELECT name, label FROM counter WHERE name <> ?", exceptName ?? ""
    ).toArray().some((counter) => counter.label.trim().toLowerCase() === normalized);
  }

  private pendingEventReferencesCounter(name: string): boolean {
    const mentions = (value: unknown): boolean => Array.isArray(value) && value.some((action) =>
      isRecord(action) && (action.type === "counter" && action.counter === name ||
        action.type === "ignore" && action.count_as === name));
    const events = this.ctx.storage.sql.exec<{ plan: string | null }>(
      "SELECT plan FROM event WHERE (fx_pending = 1 OR status = 'pending_eval') AND plan IS NOT NULL"
    ).toArray();
    return events.some((event) => {
      const plan = parseJson(event.plan);
      return isRecord(plan) && mentions(plan.actions);
    });
  }

  protected counterReferencesFromRules(rules: Rule[], forceRuleId?: number): string[] {
    const references = new Set<string>();
    for (const rule of rules) {
      if (!rule.enabled && rule.id !== forceRuleId) continue;
      const actions = [...rule.always_actions, ...rule.choices.flatMap((choice) => choice.actions)];
      for (const action of actions) {
        const name = action.type === "counter" ? action.counter
          : action.type === "ignore" ? action.count_as : null;
        if (typeof name === "string" && isCounterName(name)) references.add(name);
      }
    }
    return [...references];
  }

  protected counterNameIsReserved(name: string): boolean {
    const stored = parseJson(this.readKv("counter_name_tombstones"));
    return Array.isArray(stored) && stored.includes(name);
  }

  private reserveCounterName(name: string): void {
    const stored = parseJson(this.readKv("counter_name_tombstones"));
    const names = new Set(Array.isArray(stored) ? stored.filter(isCounterName) : []);
    names.add(name);
    this.writeKv("counter_name_tombstones", JSON.stringify([...names].sort()));
  }

  protected automaticCounterLabel(name: string): string {
    if (!this.counterLabelIsTaken(name)) return name;
    const base = `${name} (automatisch)`;
    if (!this.counterLabelIsTaken(base)) return base;
    for (let suffix = 2; ; suffix += 1) {
      const tail = ` ${String(suffix)}`;
      const candidate = `${base.slice(0, 50 - tail.length)}${tail}`;
      if (!this.counterLabelIsTaken(candidate)) return candidate;
    }
  }

  private readCounter(name: string): { name: string; label: string; value: number; goal: number | null } | null {
    return this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter WHERE name = ?", name
    ).toArray()[0] ?? null;
  }

  async refreshUserAccessTokenForTest(force = false): Promise<UserToken> {
    this.requireTestMode();
    return this.refreshUserAccessToken(force);
  }

  async refreshUserAccessTokenAfterRejectionForTest(accessToken: string): Promise<UserToken> {
    this.requireTestMode();
    return this.refreshUserAccessTokenForRejection(accessToken);
  }

  private claimVoicePreviewSlot(now: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const stored = parseJson(this.readKv("voice_preview_rate"));
      const window = isRecord(stored) && Number.isSafeInteger(stored.startedAt) &&
        Number.isSafeInteger(stored.count) && (stored.count as number) >= 0
        ? { startedAt: stored.startedAt as number, count: stored.count as number }
        : { startedAt: now, count: 0 };
      const current = now - window.startedAt >= 60_000 ? { startedAt: now, count: 0 } : window;
      if (current.count >= 3) return false;
      this.writeKv("voice_preview_rate", JSON.stringify({ startedAt: current.startedAt, count: current.count + 1 }));
      return true;
    });
  }

  private async requestHasRoleCredential(request: Request, role: SocketAttachment["role"]): Promise<boolean> {
    const requested = request.headers.get("Sec-WebSocket-Protocol")?.split(",").map((part) => part.trim()) ?? [];
    if (!requested.includes("alertwerk.v1")) return false;
    const token = requested.find((part) => part.startsWith("tok."))?.slice(4);
    if (!this.env.LINK_KEY || this.env.LINK_KEY.length < 32 || !token) return false;
    const roleCode = linkRoleCode(role);
    const verified = await verifyLink(this.env.LINK_KEY, token, roleCode);
    return verified !== null && this.checkLink(verified.channelId, verified.role, verified.generation);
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
  if (!Number.isSafeInteger(value.w) || !Number.isSafeInteger(value.h) ||
      (value.w as number) < 1 || (value.w as number) > 4_096 ||
      (value.h as number) < 1 || (value.h as number) > 4_096) return false;
  return true;
}

function addCandidate(values: number[], value: number | null | undefined): void {
  if (typeof value === "number" && Number.isFinite(value)) values.push(value);
}

function parseEventFilterNumber(value: string | null): number | null {
  if (value === null || !/^(?:0|[1-9][0-9]*)$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function isEventStatus(value: string): value is EventStatus {
  return ["pending_eval", "queued", "playing", "done", "failed", "expired", "ignored", "cooldown",
    "delegating", "delegated"].includes(value);
}

function eventLogSummary(type: EventType, version: string, payload: string): string {
  const raw = parseJson(payload);
  const parsed = parsePersistedEvent(type, version, raw);
  if (!parsed.ok) return "Ungültiges Ereignis";
  const placeholders = parsed.event.placeholders;
  const amount = typeof placeholders.amount === "number" || typeof placeholders.amount === "string"
    ? String(placeholders.amount) : "";
  if (type === "channel.raid") return `${String(placeholders.viewers ?? 0)} Zuschauer`;
  if (type === "channel.cheer" || type === "channel.bits.use") return amount ? `${amount} Bits` : "Bits";
  if (type === "channel.subscription.gift") return amount ? `${amount} Abos` : "Verschenkte Abos";
  if (type === "channel.subscription.message") return `${String(placeholders.months ?? "")} Monate`;
  if (type === "channel.channel_points_custom_reward_redemption.add") return `${String(placeholders.cost ?? "")} Punkte`;
  if (type.startsWith("channel.hype_train.")) return `Level ${String(placeholders.level ?? "")}`;
  if (type === "channel.chat.message") return "Chatnachricht";
  return placeholders.event?.toString() || type;
}

function maskEventPayload(value: unknown, type: EventType, blocked: boolean): unknown {
  if (!blocked || !isRecord(value)) return value;
  const masked = structuredClone(value);
  if (type === "channel.cheer" && typeof masked.message === "string") masked.message = "[maskiert]";
  if (type === "channel.channel_points_custom_reward_redemption.add" && typeof masked.user_input === "string") {
    masked.user_input = "[maskiert]";
  }
  if (["channel.chat.message", "channel.subscription.message", "channel.bits.use"].includes(type)) {
    if (typeof masked.message === "string") masked.message = "[maskiert]";
    else if (isRecord(masked.message)) {
      if (typeof masked.message.text === "string") masked.message.text = "[maskiert]";
      if (Array.isArray(masked.message.fragments)) {
        masked.message.fragments = masked.message.fragments.map((fragment) => isRecord(fragment) &&
          typeof fragment.text === "string" ? { ...fragment, text: "[maskiert]" } : fragment);
      }
    }
  }
  return masked;
}

function maskDecisionTrace(value: Record<string, unknown>): void {
  if (!Array.isArray(value.rules)) return;
  for (const rule of value.rules.filter(isRecord)) {
    if (!Array.isArray(rule.conditions)) continue;
    for (const condition of rule.conditions.filter(isRecord)) {
      const field = typeof condition.field === "string" ? condition.field : "";
      if (field === "ctx.message" || field === "ctx.command" || field === "ctx.command_args" ||
          field === "twitch.message" || field.startsWith("twitch.message.") || field === "twitch.user_input") {
        condition.actual = "[maskiert]";
      }
    }
  }
}

function sanitizeSceneUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeSceneUrls);
  if (!isRecord(value)) {
    if (typeof value !== "string" || !value.startsWith("/media/")) return value;
    const url = new URL(value, "https://alertwerk.invalid");
    url.searchParams.delete("t");
    return `${url.pathname}${url.search}${url.hash}`;
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeSceneUrls(item)]));
}

function eventHistoryState(status: unknown, phase: unknown): string {
  if (typeof status !== "string") return "unknown";
  if (phase === "sent") return "sent";
  return typeof phase === "string" ? `${status}/${phase}` : status;
}

function mergeFixtureFields(base: Record<string, unknown>, fields: Record<string, unknown>): Record<string, unknown> {
  const merged = structuredClone(base);
  for (const [rawPath, value] of Object.entries(fields)) {
    const path = rawPath.startsWith("twitch.") ? rawPath.slice("twitch.".length) : rawPath;
    const segments = path.split(".");
    if (segments.some((segment) => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(segment) ||
        ["__proto__", "prototype", "constructor"].includes(segment))) continue;
    let target: Record<string, unknown> = merged;
    for (const segment of segments.slice(0, -1)) {
      if (!isRecord(target[segment])) target[segment] = {};
      target = target[segment] as Record<string, unknown>;
    }
    target[segments.at(-1)!] = value;
  }
  return merged;
}

function linkRoleCode(role: SocketAttachment["role"]): LinkRole {
  return role === "overlay" ? "o" : "g";
}

function isLogin(value: string): boolean { return /^[a-z0-9_]{1,25}$/iu.test(value); }
function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 31 || code === 127;
  });
}
function isDisplayName(value: string): boolean { return value.trim().length > 0 && value.length <= 50; }
function isListName(value: string): boolean { return /^[\p{L}\p{N}_ -]{1,40}$/u.test(value); }

function noStoreHeaders(): HeadersInit { return { "Cache-Control": "no-store" }; }

function apiJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: noStoreHeaders() });
}

function apiError(error: string, status: number, extra: Record<string, unknown> = {}): Response {
  return apiJson({ error, ...extra }, status);
}

function apiValidation(fields: Array<{ field: string; code: string }>): Response {
  return apiJson({ error: "validation_failed", fields }, 400);
}

function checkRevision(expected: unknown, current: number): Response | null {
  if (!Number.isSafeInteger(expected) || (expected as number) < 0) return apiError("invalid_expected_revision", 400);
  return expected === current ? null : apiError("revision_conflict", 409, { revision: current });
}

function validateAlertName(value: unknown): { field: string; code: string } | null {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 80
    ? null : { field: "name", code: "text" };
}

async function readApiJson(request: Request, maxBytes: number): Promise<
  { ok: true; value: Record<string, unknown> } | { ok: false; status: number; error: string }
> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && (!/^\d+$/u.test(contentLength) || Number(contentLength) > maxBytes)) {
    return { ok: false, status: 413, error: "body_too_large" };
  }
  if (!request.body) return { ok: false, status: 400, error: "invalid_json" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let value: unknown;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) {
        try { await reader.cancel(); } catch { /* Keep the size rejection. */ }
        return { ok: false, status: 413, error: "body_too_large" };
      }
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    try { await reader.cancel(); } catch { /* Body may already be closed. */ }
    return { ok: false, status: 400, error: "invalid_json" };
  } finally { reader.releaseLock(); }
  return isRecord(value) ? { ok: true, value } : { ok: false, status: 400, error: "object_required" };
}

interface HelixUserRecord { id: string; login: string; display_name: string }

function isHelixUserRecord(value: unknown): value is HelixUserRecord {
  return isRecord(value) && isTwitchId(value.id) && typeof value.login === "string" && isLogin(value.login) &&
    typeof value.display_name === "string" && isDisplayName(value.display_name);
}

function isRulePlaybackAction(value: unknown): boolean {
  return isRecord(value) && (value.type === "alert" || value.type === "topfi");
}
