import {
  EVENT_TYPES,
  RULE_EVENT_TYPES,
  type AlertDocument,
  type EventStatus,
  type EventType,
  type Rule,
  type RuleConditions,
  type RuleEventType
} from "../shared/types";
import { resolveScene, validateComposition } from "../shared/compose";
import {
  CONTEXT_FIELDS, EVENT_FIELDS, fieldsForEvent, fieldsForRuleEvent,
  uncoveredLeaves
} from "../shared/catalog";
import { parseEvent, parsePersistedEvent } from "../events";
import {
  evaluate, matchesCondition, ruleNeedsRemote, validateRule,
  type DecisionTrace, type EvalEnv
} from "../rules";
import { fixtureFor } from "../fixtures";
import { concreteSubType } from "../shared/subscription";
import { isCounterName } from "../actions/counter";
import { validateDiscordWebhookUrl } from "../actions/webhook";
import { speak, speakPolicy } from "../voice";
import { DEFAULT_GOOGLE_TTS_VOICE, GOOGLE_TTS_VOICES, isGoogleTtsVoice } from "../shared/voice";
import { deleteMediaObject, exceedsChannelMediaQuota, MEDIA_RESERVATION_TTL_MS, mediaKindsForValidation,
  persistMediaMetadata, storeMediaUpload } from "../media";
import { matchesBlockTerms } from "../text-policy";
import { topfiScenePlacement, type TopfiEmbed } from "../stage";
import { decryptAesGcm, encryptAesGcm } from "../crypto";
import { getUsers } from "../twitch";
import type { EventSqlRow, RuleSqlRow, WebhookTargetInput } from "./types";
import {
  isRecord, parseJson, isTwitchId, isEventType, numberInRange, eventSubTypesChanged,
  subscriptionUpgradeTestStamp, getEventActor, parseTokenEncryptionKeys, hasControlCharacters
} from "./helpers";
import { EVENT_VERSIONS, ALERT_LIMIT, USER_LIST_LIMIT, LIST_MEMBER_LIMIT } from "./constants";
import { hasStoredTopfiSecret, recordTopfiSwitch } from "./topfi-credentials";
import { listedMediaIds, playedMedia, summaryWithMedia } from "./media-choice";
import { updateMediaRecord } from "./media-update";
import { readMediaUsage } from "./media-usage";
import { ChannelIngest } from "./ingest";
import {
  docMediaIds, EXPORT_FORMAT, EXPORT_KEYS, EXPORT_VERSION, mapRuleActions, remapDocMedia, type TransferResult
} from "./config-transfer";
import { giftPreviewFields, normalizeGiftPayload, resolvePreviewAs } from "./rule-preview";

const LIST_MEMBER_LOOKUP_CHUNK_SIZE = 99;
const RULE_EXPORT_KEYS = ["id", "event_type", "position", "enabled", "name", "conditions", "text_override", "cooldown_s",
  "cooldown_scope", "priority", "is_fallback", "is_legacy_fallback", "include_gifts", "always_actions", "choices",
  "tts_user_text"];

/** Aborts the import transaction; the fields tell what was wrong. */
class ImportAbort extends Error {
  constructor(readonly fields: Array<{ field: string; code: string }>) { super("import_aborted"); }
}

function slugCounterLabel(label: string): string {
  const slug = label.toLocaleLowerCase("de-DE").replace(/ß/gu, "ss").normalize("NFKD")
    .replace(/\p{M}/gu, "").replace(/[^a-z0-9_-]+/gu, "-").replace(/-+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "");
  return slug || "zaehler";
}

/** A row of the event list: the scalar columns, payload and trace, and two fields from plan and render as JSON. */
type EventListRow = Pick<EventSqlRow, "seq" | "message_id" | "event_type" | "event_version" | "user_id" | "user_login" |
  "user_name" | "received_at" | "occurred_at" | "status" | "phase" | "rule_id" | "choice_index" | "blocked" |
  "is_test" | "delivery_id" | "payload" | "trace"> & { replay_of: string | null; media_choice: string | null };

interface StoredWebhookTarget {
  id: string;
  name: string;
  host: string;
  kid: string;
  iv: string;
  ct: string;
}

export abstract class ChannelAdmin extends ChannelIngest {
  protected async handleRulesCrud(request: Request): Promise<Response> {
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
    const replayOf = "(CASE WHEN json_valid(plan) THEN json_extract(plan, '$.replay_of') END)";
    const where = [`(seq IN (SELECT seq FROM event WHERE ${completed} AND ${replayOf} IS NULL
      ORDER BY seq DESC LIMIT 500) OR seq IN (SELECT seq FROM event WHERE ${completed} AND
      ${replayOf} IS NOT NULL ORDER BY seq DESC LIMIT 50) OR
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
    // Only the fields of the list: a stored scene can be large, and broken JSON in plan or render yields NULL.
    const rows = this.ctx.storage.sql.exec<EventListRow>(
      `SELECT seq, message_id, event_type, event_version, user_id, user_login, user_name, received_at, occurred_at,
         status, phase, rule_id, choice_index, blocked, is_test, delivery_id, payload, trace,
         CASE WHEN json_valid(plan) THEN plan -> '$.replay_of' END AS replay_of,
         CASE WHEN json_valid(render) THEN render -> '$.media_choice' END AS media_choice
       FROM event WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`, ...values, limit + 1
    ).toArray();
    const hasMore = rows.length > limit;
    const visible = rows.slice(0, limit);
    return apiJson({ events: visible.map((row) => this.eventListItem(row)),
      next_before: hasMore ? visible.at(-1)?.seq ?? null : null, limit });
  }

  private eventListItem(row: EventListRow): Record<string, unknown> {
    const replayOf = parseJson(row.replay_of);
    const trace = parseJson(row.trace);
    const matched = isRecord(trace) && Array.isArray(trace.rules)
      ? trace.rules.filter(isRecord).find((rule) => rule.id === row.rule_id) : null;
    return {
      seq: row.seq, message_id: row.message_id, type: row.event_type, version: row.event_version,
      user_id: row.user_id, user_login: row.user_login, user_name: row.user_name,
      summary: summaryWithMedia(eventLogSummary(row.event_type, row.event_version, row.payload),
        { media_choice: parseJson(row.media_choice) }),
      received_at: row.received_at, occurred_at: row.occurred_at,
      status: row.status, phase: row.phase, rule_id: row.rule_id,
      rule_name: isRecord(matched) && typeof matched.name === "string" ? matched.name : null,
      choice_index: row.choice_index, blocked: row.blocked === 1, is_test: row.is_test === 1,
      delivery_id: row.delivery_id, replay_of: Number.isSafeInteger(replayOf) ? replayOf : null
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
      deadline_ms: render.deadline_ms ?? null, delivery_id: row.delivery_id,
      media_choice: playedMedia(render)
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
    const draft: Record<string, unknown> = { ...value, is_fallback: false, is_legacy_fallback: false };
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
           cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, updated_at, record_id,
           include_gifts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        eventType, fallbackPosition, value.enabled === false ? 0 : 1, String(value.name).trim(),
        JSON.stringify(conditions), typeof value.text_override === "string" ? value.text_override : null,
        value.cooldown_s, value.cooldown_scope, value.priority,
        JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(eventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, crypto.randomUUID(),
        value.include_gifts === true ? 1 : 0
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
    const draft: Record<string, unknown> = { ...value, is_fallback: row.is_fallback === 1,
      is_legacy_fallback: row.is_legacy_fallback === 1 };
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
           revision = ?, include_gifts = ?
         WHERE id = ? AND revision = ? AND record_id = ?`,
        row.is_fallback === 1 ? 1 : value.enabled === false ? 0 : 1, String(value.name).trim(), JSON.stringify(conditions),
        typeof value.text_override === "string" ? value.text_override : null, value.cooldown_s, value.cooldown_scope,
        value.priority, JSON.stringify(value.always_actions), JSON.stringify(value.choices),
        ruleNeedsRemote(row.event_type as RuleEventType, conditions) ? 1 : 0,
        value.tts_user_text === true ? 1 : value.tts_user_text === false ? 0 : null, now, nextRevision,
        typeof value.include_gifts === "boolean" ? (value.include_gifts ? 1 : 0) : row.include_gifts,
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
    const unknown = Object.keys(value).find((key) => !["event", "fields", "force_choice", "as"].includes(key));
    if (unknown) return apiValidation([{ field: unknown, code: "unknown_key" }]);
    const row = this.ctx.storage.sql.exec<RuleSqlRow>("SELECT * FROM rule WHERE id = ?", id).toArray()[0];
    if (!row) return apiError("rule_not_found", 404);
    const type = row.event_type as RuleEventType;
    const previewAs = resolvePreviewAs(value.as, row);
    if (typeof previewAs === "object") return apiValidation([previewAs]);
    if (value.event !== undefined && value.fields !== undefined) {
      return apiValidation([{ field: "event", code: "mutually_exclusive" }]);
    }
    if (value.event !== undefined && !isRecord(value.event)) return apiValidation([{ field: "event", code: "object_required" }]);
    if (value.fields !== undefined && !isRecord(value.fields)) return apiValidation([{ field: "fields", code: "object_required" }]);
    const channelId = this.readKv("channel_id") ?? "1";
    const storedConditions = parseJson(row.conditions);
    const givenFields = isRecord(value.fields)
      ? (previewAs === "gift" ? giftPreviewFields(value.fields) : value.fields) : undefined;
    const incomingType: EventType = previewAs === "gift" ? "channel.subscription.gift" : type === "alertwerk.sub"
      ? concreteSubType(value.event !== undefined
        ? { payload: value.event as Record<string, unknown> }
        : { fields: isRecord(value.fields) ? value.fields : {},
          conditions: isRecord(storedConditions) && Array.isArray(storedConditions.all)
            ? storedConditions as unknown as RuleConditions : { v: 1, all: [] } })
      : type as EventType;
    const previewFields = givenFields ? { ...givenFields } : {};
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
    if (previewAs === "gift") rawEvent = normalizeGiftPayload(rawEvent);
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
          givenFields ?? {})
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
    // A saved edit may change the entry that is already loaded ahead; the scheduler decides whether to load again.
    this.trackBackgroundWork(this.nextWake());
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
      "platform_gift_user_id", "suppress_anonymous_gifts", "queue_max", "chat_global_cap_per_min"];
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
    for (const [key, max] of [["queue_max", 100], ["chat_global_cap_per_min", 1_000]] as const) {
      const limit = value[key];
      if (limit === undefined) continue;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > max) {
        return apiValidation([{ field: key, code: "range" }]);
      }
      next[key] = limit;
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
    /* The credentials may have been removed while they were decrypted. */
    if (explicitlyEnabled && (!secret || !hasStoredTopfiSecret(this.readKv("topfi_secret")))) {
      return apiError("topfi_not_configured", 409);
    }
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
    const enabledChanged = enabled !== this.topfiDelegationEnabled();
    const overlayChanged = embedChanged || enabledChanged;
    this.ctx.storage.transactionSync(() => {
      this.writeKv("topfi", JSON.stringify(config));
      if (enabledChanged) recordTopfiSwitch(this.topfiCredentialContext());
      if (overlayChanged) this.bumpTopfiOverlayConfigVersion();
    });
    if (overlayChanged) this.notifyTopfiOverlayConfigChanged();
    await this.nextWake();
    return apiJson(config);
  }

  private readMedia(): Response {
    const rows = this.ctx.storage.sql.exec<{
      id: number; r2_key: string; kind: "image" | "video" | "audio"; mime: string; bytes: number;
      duration_ms: number | null; width: number | null; height: number | null; name: string; created_at: number;
      trim_start_ms: number | null; trim_end_ms: number | null;
    }>("SELECT id, r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at, trim_start_ms, trim_end_ms FROM media WHERE pending_deletion = 0 ORDER BY created_at DESC, id DESC")
      .toArray();
    const references = this.mediaReferences();
    return apiJson({ media: rows.map((row) => ({
      id: row.id, kind: row.kind, mime: row.mime, bytes: row.bytes, duration_ms: row.duration_ms,
      width: row.width, height: row.height, name: row.name, created_at: row.created_at,
      trim_start_ms: row.trim_start_ms, trim_end_ms: row.trim_end_ms,
      url: `/media/${encodeURIComponent(row.r2_key)}`, used_by: references.get(row.id) ?? []
    })), usage: readMediaUsage(this.ctx.storage.sql) });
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
      return apiJson({ ...row, trim_start_ms: null, trim_end_ms: null,
        url: `/media/${encodeURIComponent(result.media.key)}`, used_by: [] }, 201);
    } finally {
      if (reservationId) this.ctx.storage.sql.exec(
        "DELETE FROM media_upload_reservation WHERE reservation_id = ?", reservationId);
    }
  }

  private reserveMediaQuota(reservationId: string, bytes: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.ctx.storage.sql.exec("DELETE FROM media_upload_reservation WHERE created_at < ?", now - MEDIA_RESERVATION_TTL_MS);
      const usage = readMediaUsage(this.ctx.storage.sql);
      const reservations = this.ctx.storage.sql.exec<{ count: number; bytes: number }>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM media_upload_reservation").one();
      if (exceedsChannelMediaQuota(usage.count + reservations.count, usage.bytes + reservations.bytes, bytes)) return false;
      this.ctx.storage.sql.exec(
        "INSERT INTO media_upload_reservation (reservation_id, bytes, created_at) VALUES (?, ?, ?)",
        reservationId, bytes, now);
      return true;
    });
  }

  private async updateMedia(id: number, value: Record<string, unknown>): Promise<Response> {
    const result = updateMediaRecord(this.ctx.storage.sql, id, value);
    if (!result.ok) return result.status === 404 ? apiError(result.error, 404) : apiValidation(result.fields);
    if (result.trimChanged) await this.nextWake();
    return apiJson(result.media);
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
      for (const id of listedMediaIds(doc)) {
        if (!references.get(id)?.some((reference) => reference.kind === "alert" && reference.id === alert.id)) {
          add(id, { ...base, layer: "Medienliste" });
        }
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

  protected readWebhookTargetRows(): StoredWebhookTarget[] {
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

  protected reserveCounterName(name: string): void {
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

  protected readCounter(name: string): { name: string; label: string; value: number; goal: number | null } | null {
    return this.ctx.storage.sql.exec<{ name: string; label: string; value: number; goal: number | null }>(
      "SELECT name, label, value, goal FROM counter WHERE name = ?", name
    ).toArray()[0] ?? null;
  }

  /**
   * Backup of the channel configuration. No secrets (Topfi credentials, webhook URLs, tokens), no files, no event
   * log, queue, statistics, sessions or members. Webhook targets and media appear only as references.
   */
  async exportConfig(): Promise<{ status: number; json: string }> {
    const result = this.buildExport();
    return { status: result.status, json: JSON.stringify(result.body) };
  }

  async importConfig(body: Record<string, unknown>, allowMissing: boolean): Promise<{ status: number; json: string }> {
    const result = this.applyImport(body, allowMissing);
    return { status: result.status, json: JSON.stringify(result.body) };
  }

  private buildExport(): TransferResult {
    if (this.readKv("seeded") !== "true") return { status: 409, body: { error: "channel_not_activated" } };
    const sql = this.ctx.storage.sql;
    const config = parseJson(this.readKv("config"));
    const settings: Record<string, unknown> = {};
    if (isRecord(config)) {
      for (const key of ["alert_box", "timezone", "follow_wave", "scene_bg", "platform_gift_user_id",
        "suppress_anonymous_gifts", "queue_max", "chat_global_cap_per_min"]) if (config[key] !== undefined) settings[key] = config[key];
    }
    const voice = parseJson(this.readKv("voice_default"));
    settings.block_terms = this.blockTerms();
    settings.voice = isRecord(voice) && isGoogleTtsVoice(voice.voice) ? voice.voice : DEFAULT_GOOGLE_TTS_VOICE;
    const lists = sql.exec<{ id: number; name: string; system: number }>(
      "SELECT id, name, system FROM user_list ORDER BY id").toArray().map((list) => ({
      id: list.id, name: list.name, system: list.system === 1,
      members: sql.exec<{ user_id: string; login: string; display_name: string }>(
        "SELECT user_id, login, display_name FROM list_member WHERE list_id = ? ORDER BY user_id", list.id).toArray()
    }));
    return { status: 200, body: {
      format: EXPORT_FORMAT, version: EXPORT_VERSION,
      rules: this.readRules(null).map((rule) => ({
        id: rule.id, event_type: rule.event_type, position: rule.position, enabled: rule.enabled, name: rule.name,
        conditions: rule.conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
        cooldown_scope: rule.cooldown_scope, priority: rule.priority, is_fallback: rule.is_fallback,
        is_legacy_fallback: rule.is_legacy_fallback, include_gifts: rule.include_gifts,
        always_actions: rule.always_actions, choices: rule.choices, tts_user_text: rule.tts_user_text
      })),
      alerts: sql.exec<{ id: number; name: string; doc: string }>("SELECT id, name, doc FROM alert ORDER BY id")
        .toArray().map((alert) => ({ id: alert.id, name: alert.name, doc: parseJson(alert.doc) })),
      lists,
      counters: sql.exec("SELECT name, label, value, goal FROM counter ORDER BY name").toArray(),
      webhook_targets: this.readWebhookTargetRows().map((target) => ({ id: target.id, name: target.name })),
      media: sql.exec("SELECT id, name, kind, mime, bytes FROM media WHERE pending_deletion = 0 ORDER BY id").toArray(),
      settings
    } };
  }

  /**
   * Replaces the configuration with an export. Everything is validated with the validators of the normal API and
   * written in one transaction; any error leaves the channel untouched. Media and webhook targets are matched in
   * this channel (media by name, kind and size; targets by name). References without a match reject the import
   * with a list, unless `allowMissing` is set: then the sound of an alert is cleared, layers with such a media and
   * webhook actions are dropped.
   */
  private applyImport(body: Record<string, unknown>, allowMissing: boolean): TransferResult {
    const fail = (error: string, status: number, extra: Record<string, unknown> = {}): TransferResult =>
      ({ status, body: { error, ...extra } });
    if (body.format !== EXPORT_FORMAT) return fail("unsupported_format", 400);
    if (body.version !== EXPORT_VERSION) return fail("unsupported_version", 400, { supported: [EXPORT_VERSION] });
    const unknownKey = Object.keys(body).find((key) => !(EXPORT_KEYS as readonly string[]).includes(key));
    if (unknownKey) return fail("validation_failed", 400, { fields: [{ field: unknownKey, code: "unknown_key" }] });
    if (this.readKv("seeded") !== "true") return fail("channel_not_activated", 409);
    const sql = this.ctx.storage.sql;
    // Queued alerts and pending actions point at ids that the import replaces.
    if (sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM event WHERE status IN
      ('pending_eval','queued','playing','delegating') OR deadline_at IS NOT NULL OR fx_pending = 1`).one().n > 0) {
      return fail("channel_busy", 409);
    }
    const errors: Array<{ field: string; code: string }> = [];
    const section = (key: string): unknown[] => {
      const value = body[key];
      if (Array.isArray(value)) return value;
      errors.push({ field: key, code: "array_required" });
      return [];
    };
    const settingsInput = isRecord(body.settings) ? body.settings : (errors.push({ field: "settings", code: "object_required" }), {});
    const rulesInput = section("rules");
    const alertsInput = section("alerts");
    const listsInput = section("lists");
    const countersInput = section("counters");
    const mediaInput = section("media");
    const webhooksInput = section("webhook_targets");
    if (errors.length > 0) return fail("validation_failed", 400, { fields: errors });

    // References: export id to id in this channel.
    const exportedMedia = new Map<number, { name: string; kind: string; bytes: number }>();
    mediaInput.forEach((item, index) => {
      if (!isRecord(item) || !Number.isSafeInteger(item.id) || (item.id as number) < 1 || typeof item.name !== "string" ||
          typeof item.kind !== "string" || !Number.isSafeInteger(item.bytes)) {
        errors.push({ field: `media[${String(index)}]`, code: "shape" });
        return;
      }
      exportedMedia.set(item.id as number, { name: item.name, kind: item.kind, bytes: item.bytes as number });
    });
    const targetMedia = sql.exec<{ id: number; name: string; kind: string; bytes: number }>(
      "SELECT id, name, kind, bytes FROM media WHERE pending_deletion = 0 ORDER BY id").toArray();
    const mediaMap = new Map<number, number>();
    const usedMedia = new Set<number>();
    for (const [id, meta] of [...exportedMedia].sort((a, b) => a[0] - b[0])) {
      const match = targetMedia.find((candidate) => !usedMedia.has(candidate.id) && candidate.name === meta.name &&
        candidate.kind === meta.kind && candidate.bytes === meta.bytes);
      if (match) { mediaMap.set(id, match.id); usedMedia.add(match.id); }
    }
    const exportedWebhooks = new Map<string, string>();
    webhooksInput.forEach((item, index) => {
      if (!isRecord(item) || typeof item.id !== "string" || typeof item.name !== "string") {
        errors.push({ field: `webhook_targets[${String(index)}]`, code: "shape" });
        return;
      }
      exportedWebhooks.set(item.id, item.name);
    });
    const targetWebhooks = this.readWebhookTargetRows();
    const webhookMap = new Map<string, string>();
    for (const [id, name] of exportedWebhooks) {
      const match = targetWebhooks.find((target) => target.name === name);
      if (match) webhookMap.set(id, match.id);
    }

    // Alerts.
    const alertNames = new Set<string>();
    const alertIds = new Set<unknown>();
    if (alertsInput.length > ALERT_LIMIT) errors.push({ field: "alerts", code: "alert_limit" });
    const alerts = alertsInput.flatMap((item, index) => {
      const path = `alerts[${String(index)}]`;
      if (!isRecord(item) || !Number.isSafeInteger(item.id) || (item.id as number) < 1 || alertIds.has(item.id)) {
        errors.push({ field: `${path}.id`, code: "id" });
        return [];
      }
      alertIds.add(item.id);
      const nameIssue = validateAlertName(item.name);
      if (nameIssue) errors.push({ field: `${path}.name`, code: nameIssue.code });
      else if (alertNames.has((item.name as string).trim())) errors.push({ field: `${path}.name`, code: "duplicate" });
      else alertNames.add((item.name as string).trim());
      const doc = remapDocMedia(item.doc, mediaMap);
      const validation = this.validateAlertDocument(doc);
      if (!validation.valid) for (const issue of validation.errors) errors.push({ field: `${path}.doc.${issue.path}`, code: issue.code });
      return [{ id: item.id as number, name: String(item.name).trim(), doc }];
    });

    // Lists and counters.
    const listIds = new Set<unknown>();
    const listNames = new Set<string>();
    const lists = listsInput.flatMap((item, index) => {
      const path = `lists[${String(index)}]`;
      if (!isRecord(item) || !Number.isSafeInteger(item.id) || (item.id as number) < 1 || listIds.has(item.id) ||
          typeof item.name !== "string" || !isListName(item.name.trim()) || typeof item.system !== "boolean" ||
          listNames.has(item.name.trim().toLowerCase()) || !Array.isArray(item.members) ||
          item.members.length > LIST_MEMBER_LIMIT || item.system !== (item.name.trim().toLowerCase() === "blocklist")) {
        errors.push({ field: path, code: "list" });
        return [];
      }
      listIds.add(item.id);
      listNames.add(item.name.trim().toLowerCase());
      const memberIds = new Set<string>();
      const members = item.members.flatMap((member: unknown, memberIndex) => {
        if (!isRecord(member) || !isTwitchId(member.user_id) || typeof member.login !== "string" ||
            !isLogin(member.login) || typeof member.display_name !== "string" || !isDisplayName(member.display_name) ||
            memberIds.has(member.user_id)) {
          errors.push({ field: `${path}.members[${String(memberIndex)}]`, code: "member" });
          return [];
        }
        memberIds.add(member.user_id);
        return [{ user_id: member.user_id, login: member.login.toLowerCase(), display_name: member.display_name }];
      });
      return [{ id: item.id as number, name: item.name.trim(), system: item.system, members }];
    });
    if (lists.filter((list) => !list.system).length > USER_LIST_LIMIT) errors.push({ field: "lists", code: "list_limit" });
    const counterNames = new Set<string>();
    const counterLabels = new Set<string>();
    const counters = countersInput.flatMap((item, index) => {
      const label = isRecord(item) && typeof item.label === "string" ? item.label.trim() : "";
      if (!isRecord(item) || !isCounterName(item.name) || counterNames.has(item.name) || label.length < 1 ||
          label.length > 50 || counterLabels.has(label.toLowerCase()) || !Number.isSafeInteger(item.value) ||
          (item.goal !== null && (!Number.isSafeInteger(item.goal) || (item.goal as number) < 1 ||
            (item.goal as number) > 1_000_000_000))) {
        errors.push({ field: `counters[${String(index)}]`, code: "counter" });
        return [];
      }
      counterNames.add(item.name);
      counterLabels.add(label.toLowerCase());
      return [{ name: item.name, label, value: item.value as number, goal: item.goal as number | null }];
    });

    // Settings: the part the settings route knows, plus the TTS voice.
    const { voice, ...configInput } = settingsInput;
    if (voice !== undefined && !isGoogleTtsVoice(voice)) errors.push({ field: "settings.voice", code: "voice" });
    const backgroundMedia = isRecord(configInput.scene_bg) && configInput.scene_bg.kind === "image" &&
      Number.isSafeInteger(configInput.scene_bg.media_id) ? configInput.scene_bg.media_id as number : null;
    if (backgroundMedia !== null) {
      const target = mediaMap.get(backgroundMedia);
      configInput.scene_bg = target === undefined ? { kind: "checker" } : { kind: "image", media_id: target };
    }

    // Rules. Webhook targets are resolved here; alert and list ids need the new rows and follow in the transaction.
    const missingWebhooks = new Map<string, { id: string; name: string | null }>();
    const ruleCounts = new Map<string, number>();
    const rules = rulesInput.flatMap((item, index) => {
      const path = `rules[${String(index)}]`;
      const unknown = isRecord(item) ? Object.keys(item).find((key) => !RULE_EXPORT_KEYS.includes(key)) : "$";
      if (!isRecord(item) || unknown || !(RULE_EVENT_TYPES as readonly unknown[]).includes(item.event_type)) {
        errors.push({ field: path, code: unknown ? "unknown_key" : "shape" });
        return [];
      }
      const type = item.event_type as RuleEventType;
      const draft: Record<string, unknown> = {};
      for (const key of RULE_EXPORT_KEYS) if (key !== "id" && key !== "position" && item[key] !== undefined) draft[key] = structuredClone(item[key]);
      mapRuleActions(draft as { always_actions: unknown; choices: unknown }, (action) => {
        if (action.type !== "webhook" || typeof action.target_id !== "string") return action;
        const target = webhookMap.get(action.target_id);
        if (target) return { ...action, target_id: target };
        missingWebhooks.set(action.target_id, { id: action.target_id, name: exportedWebhooks.get(action.target_id) ?? null });
        return null;
      });
      for (const issue of validateRule(draft, type)) errors.push({ field: `${path}.${issue.field}`, code: issue.code });
      ruleCounts.set(type, (ruleCounts.get(type) ?? 0) + 1);
      return [{ path, type, position: Number.isFinite(item.position) ? item.position as number : index, index, draft }];
    });
    for (const [type, count] of ruleCounts) if (count > 100) errors.push({ field: "rules", code: `rule_limit:${type}` });
    for (const type of RULE_EVENT_TYPES) {
      if (rules.filter((rule) => rule.type === type && rule.draft.is_fallback === true).length > 1) {
        errors.push({ field: "rules", code: `fallback_unique:${type}` });
      }
    }
    if (rules.some((rule) => rule.draft.is_fallback === true && rule.draft.enabled === false)) {
      errors.push({ field: "rules", code: "fallback_always_on" });
    }

    const referencedMedia = new Set<number>([...alertsInput.flatMap((item) => isRecord(item) ? docMediaIds(item.doc) : []),
      ...(backgroundMedia === null ? [] : [backgroundMedia])]);
    const missingMedia = [...referencedMedia].filter((id) => !mediaMap.has(id)).sort((a, b) => a - b)
      .map((id) => ({ id, name: exportedMedia.get(id)?.name ?? null, kind: exportedMedia.get(id)?.kind ?? null,
        bytes: exportedMedia.get(id)?.bytes ?? null }));
    const missing = { missing_media: missingMedia, missing_webhook_targets: [...missingWebhooks.values()] };
    if (errors.length > 0) return fail("validation_failed", 400, { fields: errors.slice(0, 100), ...missing });
    if (!allowMissing && (missingMedia.length > 0 || missingWebhooks.size > 0)) {
      return fail("missing_references", 409, missing);
    }

    const now = Date.now();
    const beforeTypes = this.eventSubTypes();
    const removedCounters = this.ctx.storage.sql.exec<{ name: string }>("SELECT name FROM counter").toArray()
      .map((row) => row.name).filter((name) => !counterNames.has(name));
    try {
      this.ctx.storage.transactionSync(() => {
        const abort = (fields: Array<{ field: string; code: string }>): never => { throw new ImportAbort(fields); };
        const alertMap = new Map<number, number>();
        sql.exec("DELETE FROM alert");
        for (const alert of alerts) {
          sql.exec("INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, ?, ?)",
            alert.name, JSON.stringify(alert.doc), now, crypto.randomUUID());
          alertMap.set(alert.id, sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id);
        }
        const listMap = new Map<number, number>();
        sql.exec("DELETE FROM list_member");
        sql.exec("DELETE FROM user_list WHERE system = 0");
        for (const list of lists) {
          if (list.system) {
            const row = sql.exec<{ id: number }>("SELECT id FROM user_list WHERE system = 1 AND name = ?", list.name)
              .toArray()[0];
            if (!row) abort([{ field: "lists", code: "system_list_unknown" }]);
            sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ?", row!.id);
            listMap.set(list.id, row!.id);
          } else {
            sql.exec("INSERT INTO user_list (name, system, record_id) VALUES (?, 0, ?)", list.name, crypto.randomUUID());
            listMap.set(list.id, sql.exec<{ id: number }>("SELECT last_insert_rowid() AS id").one().id);
          }
          for (const member of list.members) sql.exec(
            "INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)",
            member.user_id, listMap.get(list.id)!, member.login, member.display_name, now);
        }
        sql.exec("DELETE FROM counter");
        for (const counter of counters) sql.exec(
          "INSERT INTO counter (name, label, value, goal, updated_at) VALUES (?, ?, ?, ?, ?)",
          counter.name, counter.label, counter.value, counter.goal, now);
        const tombstones = parseJson(this.readKv("counter_name_tombstones"));
        if (Array.isArray(tombstones)) this.writeKv("counter_name_tombstones",
          JSON.stringify(tombstones.filter((name) => !counterNames.has(name as string))));
        const settingsResponse = this.updateSettingsConfig({ ok: true, value: { ...configInput,
          expected_revision: Number(this.readKv("settings_revision") ?? 1) } });
        if (settingsResponse.status !== 200) abort([{ field: "settings", code: "invalid" }]);
        if (voice !== undefined) this.writeKv("voice_default", JSON.stringify({ provider: "google", voice }));

        this.applySubscriptionCoverageChange(now, () => {
          sql.exec("DELETE FROM cooldown");
          sql.exec("DELETE FROM rule");
          const ordered = [...rules].sort((a, b) => a.position - b.position || a.index - b.index);
          const next = new Map<string, number>();
          for (const rule of ordered) {
            const draft = rule.draft;
            const issues: Array<{ field: string; code: string }> = [];
            const conditions = draft.conditions as RuleConditions;
            for (const [conditionIndex, condition] of conditions.all.entries()) {
              if ((condition.op === "in_list" || condition.op === "not_in_list") && isRecord(condition.value)) {
                const target = listMap.get(condition.value.list_id as number);
                if (target === undefined) issues.push({ field: `${rule.path}.conditions.all[${String(conditionIndex)}]`, code: "reference" });
                else condition.value = { ...condition.value, list_id: target };
              }
            }
            mapRuleActions(draft as { always_actions: unknown; choices: unknown }, (action, actionPath) => {
              const key = action.type === "alert" ? "alert_id" : action.type === "topfi" ? "fallback_alert_id" : null;
              if (key === null) return action;
              const target = alertMap.get(action[key] as number);
              if (target === undefined) issues.push({ field: `${rule.path}.${actionPath}`, code: "alert_reference" });
              return { ...action, [key]: target ?? action[key] };
            });
            const referenceError = this.validateRuleReferences(rule.type, conditions, draft.always_actions, draft.choices);
            if (referenceError) issues.push({ field: `${rule.path}.${referenceError.field}`, code: referenceError.code });
            if (issues.length > 0) abort(issues);
            const position = next.get(rule.type) ?? 0;
            next.set(rule.type, position + 1);
            sql.exec(
              `INSERT INTO rule (event_type, position, enabled, name, conditions, text_override, cooldown_s,
                 cooldown_scope, priority, is_fallback, is_legacy_fallback, always_actions, choices, needs_remote,
                 tts_user_text, updated_at, record_id, include_gifts)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              rule.type, position, draft.enabled === false ? 0 : 1, String(draft.name).trim(), JSON.stringify(conditions),
              typeof draft.text_override === "string" ? draft.text_override : null, draft.cooldown_s, draft.cooldown_scope,
              draft.priority, draft.is_fallback === true ? 1 : 0, draft.is_legacy_fallback === true ? 1 : 0,
              JSON.stringify(draft.always_actions), JSON.stringify(draft.choices),
              ruleNeedsRemote(rule.type, conditions) ? 1 : 0,
              draft.tts_user_text === true ? 1 : draft.tts_user_text === false ? 0 : null, now, crypto.randomUUID(),
              draft.include_gifts === true ? 1 : 0);
          }
        });
      });
    } catch (error) {
      if (error instanceof ImportAbort) return fail("validation_failed", 400, { fields: error.fields, ...missing });
      throw error;
    }
    this.invalidateRuleCache();
    const afterTypes = this.eventSubTypes();
    if (eventSubTypesChanged(beforeTypes, afterTypes)) this.trackBackgroundWork(this.queueEventSubReconcile());
    if (beforeTypes.includes("channel.chat.message") !== afterTypes.includes("channel.chat.message")) {
      this.bumpChatRuleRevision();
    }
    for (const name of removedCounters) this.broadcastCounterRemoved(name);
    for (const counter of counters) this.broadcastCounter(counter);
    this.trackBackgroundWork(this.nextWake());
    return { status: 200, body: { ok: true, imported: { rules: rules.length, alerts: alerts.length, lists: lists.length,
      counters: counters.length }, ...missing } };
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
  if (type === "channel.subscription.gift") {
    return amount ? `${amount} ${placeholders.amount === 1 ? "Abo" : "Abos"}` : "Verschenkte Abos";
  }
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

function isLogin(value: string): boolean { return /^[a-z0-9_]{1,25}$/iu.test(value); }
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
